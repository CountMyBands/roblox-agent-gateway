// @ts-check
// Everything the app does on a Mac that macOS guards with a privacy
// permission: screenshots, and keeping test copies out of the way (the focus
// guard, which uses Accessibility to give the front back). There is no mouse
// or keyboard input on purpose (OS_INPUT_BLOCKED). This process runs the tool
// that ships in the bundle (Contents/MacOS/rag-mac-control, built from
// mac/mac-control.swift) or /usr/sbin/screencapture as its own children.
// macOS holds the responsible app accountable for its children, so System
// Settings lists only "Roblox Agent Gateway", with its icon, and two switches
// cover everything:
//
//   Privacy & Security > Screen & System Audio Recording > Roblox Agent Gateway
//   Privacy & Security > Accessibility > Roblox Agent Gateway
//
// The Permissions window (showPermissions) asks for both and says exactly
// that; it comes forward at every start until both are on
// (MAC_PERMISSIONS_PROMPT_AT_START). Nothing here is ever started over ssh:
// sshd would be the responsible process (SCREENSHOTS_VIA_APP_ONLY).
//
// One-shot tools start through the injected runner (src/machines/hosts/run.js),
// the long-lived focus guard through the injected spawn; main.js passes the
// real ones.
// v2: electron/mac-access.cjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { signatureStatus } from './macSigning.js';
import { APP_ID } from '../src/constants/app.js';
import {
  FOCUS_GUARD_RESTART_MAX_MS, FOCUS_GUARD_RESTART_MIN_MS, FOCUS_GUARD_STEADY_MS, MAC_PERMISSIONS_ACCESSIBILITY_PANE,
  MAC_PERMISSIONS_CHECK_TIMEOUT_MS, MAC_PERMISSIONS_HELPER_TIMEOUT_MS, MAC_PERMISSIONS_PROMPT_AT_START, MAC_PERMISSIONS_REFRESH_MS,
  MAC_PERMISSIONS_REQUEST_TIMEOUT_MS, MAC_PERMISSIONS_SCREEN_RECORDING_PANE, MAC_PERMISSIONS_WINDOW_HEIGHT, MAC_PERMISSIONS_WINDOW_WIDTH,
  SCREENSHOTS_JPEG_MAX_SIDE_PX, SCREENSHOTS_JPEG_QUALITY, SCREENSHOTS_PNG_MAX_MB, SCREENSHOTS_VIA_APP_ONLY,
} from '../src/constants/capture.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MB = 1024 * 1024; // not-a-rule: bytes per MB
const RATIO = 100; // not-a-rule: two decimals for the capture scale
/** The System Settings panes, by permission. */
export const PANES = Object.freeze({ screen: MAC_PERMISSIONS_SCREEN_RECORDING_PANE, accessibility: MAC_PERMISSIONS_ACCESSIBILITY_PANE });
/** macOS's names for them (tccutil). */
export const TCC_SERVICES = Object.freeze({ screen: 'ScreenCapture', accessibility: 'Accessibility' });

/** The last line of a tool's output that is a JSON object. @param {string} text @returns {*} */
export function lastJson(text) {
  for (const line of String(text || '').trim().split('\n').reverse()) {
    try { const value = JSON.parse(line); if (value && typeof value === 'object') return value; } catch { /* not JSON */ }
  }
  return null;
}

/**
 * @param {{
 *   electron: {app: *, shell: *, systemPreferences: *, BrowserWindow: *, ipcMain: *},
 *   dataDir: string,
 *   run: import('../src/machines/hosts/common.js').Run,
 *   spawn: typeof import('node:child_process').spawn,
 *   log?: (line: string) => void, icon?: string|null, restart?: (() => *)|null,
 * }} o
 *   restart(): quits cleanly and starts the app again (the Permissions window's Relaunch)
 */
export function createMacAccess({ electron, dataDir, run, spawn, log = () => {}, icon = null, restart = null }) {
  if (!SCREENSHOTS_VIA_APP_ONLY) throw new Error('screenshots outside the app are not built');
  const { app, shell, systemPreferences, BrowserWindow, ipcMain } = electron;
  /** @type {*} */ let window = null;
  /** @type {string|null} */ let reason = null;
  /** @type {*} */ let lastStatus = null;
  /** @type {Set<(s: *) => void>} */ const listeners = new Set();

  /** @param {string} name */
  const toolPath = (name) => (app.isPackaged ? path.join(path.dirname(process.execPath), name) : path.join(app.getAppPath(), 'bin', 'mac-tools', name));
  /** @param {string[]} args @param {number} [timeoutMs] */
  const control = async (args, timeoutMs = MAC_PERMISSIONS_HELPER_TIMEOUT_MS) => {
    try { return await run(toolPath('rag-mac-control'), args, { timeoutMs }); } catch (e) { return { code: -1, stdout: '', stderr: '', error: /** @type {*} */ (e) }; }
  };

  async function permissions() {
    const result = /** @type {*} */ (await control(['permissions'], MAC_PERMISSIONS_CHECK_TIMEOUT_MS));
    const parsed = lastJson(result.stdout);
    if (parsed?.ok) return { screenRecording: parsed.screenRecording === true, accessibility: parsed.accessibility === true || parsed.postEvents === true, tool: true };
    // Without the tool (a dev run), this process's own view.
    return {
      screenRecording: systemPreferences.getMediaAccessStatus('screen') === 'granted',
      accessibility: systemPreferences.isTrustedAccessibilityClient(false),
      tool: false,
      toolError: result.error?.code === 'ENOENT' ? `${toolPath('rag-mac-control')} is missing` : String(result.stderr || result.error?.message || '').trim() || null,
    };
  }

  async function status() {
    const [granted, signature] = await Promise.all([permissions(), signatureStatus({ dataDir, run }).catch((e) => ({ stable: false, detail: e.message }))]);
    lastStatus = {
      ...granted, allGranted: granted.screenRecording && granted.accessibility, signature,
      app: { version: app.getVersion(), bundle: /** @type {*} */ (signature).bundle ?? null }, reason, refreshMs: MAC_PERMISSIONS_REFRESH_MS,
    };
    for (const listener of listeners) { try { listener(lastStatus); } catch { /* a listener's problem */ } }
    return lastStatus;
  }

  /**
   * Asks macOS for one permission (which also lists the app in System Settings), then opens that list.
   * An Off permission's old entry is cleared first (tccutil reset, this app only) when the signature is stable: macOS
   * neither asks again nor lets the old switch work while an entry made for another signature is there, so without
   * this the button did nothing and the switch in System Settings looked on. With an unstable signature
   * the entry is kept: the restart that re-signs the app makes it work again.
   * @param {string} kind
   */
  async function request(kind) {
    if (!PANES[/** @type {'screen'|'accessibility'} */ (kind)]) throw new Error(`unknown permission '${kind}'`);
    const before = await status();
    const on = kind === 'screen' ? before.screenRecording : before.accessibility;
    if (!on && before.signature?.stable) {
      const r = await run('/usr/bin/tccutil', ['reset', TCC_SERVICES[/** @type {'screen'|'accessibility'} */ (kind)], APP_ID], { timeoutMs: MAC_PERMISSIONS_HELPER_TIMEOUT_MS }).catch((/** @type {Error} */ e) => ({ code: -1, stderr: e.message }));
      log(`permissions: cleared the old ${kind} entry (tccutil ${r.code === 0 ? 'ok' : `failed: ${String(/** @type {*} */ (r).stderr || '').trim()}`})`);
    }
    if (kind === 'screen') await control(['permissions', '--request', 'screen'], MAC_PERMISSIONS_REQUEST_TIMEOUT_MS);
    else {
      systemPreferences.isTrustedAccessibilityClient(true);
      await control(['permissions', '--request', 'accessibility'], MAC_PERMISSIONS_REQUEST_TIMEOUT_MS);
    }
    await shell.openExternal(PANES[kind]);
    return status();
  }

  /**
   * Opened by the person (no reason, the tray), it comes forward with focus. Opened by the app itself ('start', an
   * agent's screenshot, the hub) it appears without taking the keyboard: the person is working on this Mac.
   * @param {string|null} [why]
   */
  function showPermissions(why = null) {
    if (why) reason = why;
    const focus = !why;
    const reveal = () => { if (focus) { window.show(); window.focus(); app.focus?.({ steal: true }); } else window.showInactive(); };
    if (window && !window.isDestroyed()) { if (focus || !window.isVisible()) reveal(); window.webContents.send('rag-permissions:changed'); return; }
    window = new BrowserWindow({
      width: MAC_PERMISSIONS_WINDOW_WIDTH, height: MAC_PERMISSIONS_WINDOW_HEIGHT, useContentSize: true, resizable: false, minimizable: false, fullscreenable: false,
      title: 'Roblox Agent Gateway Permissions', backgroundColor: '#18191e', show: false, ...(icon ? { icon } : {}),
      webPreferences: { preload: path.join(HERE, 'permissionsPreload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (/** @type {*} */ event) => event.preventDefault());
    window.once('ready-to-show', reveal);
    window.on('closed', () => { window = null; reason = null; });
    void window.loadFile(path.join(HERE, 'permissions.html'));
  }

  let ipcReady = false;
  function registerIpc() {
    if (ipcReady) return;
    ipcReady = true;
    ipcMain.handle('rag-permissions:status', () => status());
    ipcMain.handle('rag-permissions:request', (/** @type {*} */ _event, /** @type {string} */ kind) => request(kind));
    ipcMain.handle('rag-permissions:relaunch', () => {
      if (restart) { void restart(); return; }
      app.relaunch({ args: ['--hidden'] });
      app.exit(0);
    });
    ipcMain.handle('rag-permissions:close', () => { if (window && !window.isDestroyed()) window.close(); });
    // The app's own mark (assets/icon.svg beside the window icon), so the window always shows the current logo.
    ipcMain.handle('rag-permissions:icon', () => {
      try { return icon ? `data:image/svg+xml;base64,${fs.readFileSync(path.join(path.dirname(icon), 'icon.svg')).toString('base64')}` : null; } catch { return null; }
    });
  }

  /** Every start until both are on: the window (MAC_PERMISSIONS_PROMPT_AT_START). */
  async function checkAtStart() {
    const current = await status();
    if (!current.allGranted) {
      log(`permissions needed: screen recording ${current.screenRecording ? 'on' : 'off'}, accessibility ${current.accessibility ? 'on' : 'off'}`);
      if (MAC_PERMISSIONS_PROMPT_AT_START) showPermissions('start');
    }
    return current;
  }

  // ---------------------------------------------------------- screenshots

  /** @param {string} file */
  async function imageSize(file) {
    const out = String((await run('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', file], { timeoutMs: MAC_PERMISSIONS_HELPER_TIMEOUT_MS })).stdout);
    const w = /pixelWidth:\s*(\d+)/.exec(out);
    const h = /pixelHeight:\s*(\d+)/.exec(out);
    return { width: w ? Number(w[1]) : null, height: h ? Number(h[1]) : null };
  }

  /**
   * {pid} (that app's main window) or {display: true} (the main display) → {ok, mimeType, data (base64), width, height, window}.
   * @param {{pid?: number|string, display?: boolean}} params
   */
  async function capture(params = {}) {
    const args = ['-x'];
    let win = null;
    if (params.pid !== undefined) {
      const pid = Number(params.pid);
      if (!Number.isInteger(pid) || pid <= 0) throw new Error(`not a process id: ${params.pid}`);
      const listed = lastJson(String((await control(['windows', '--pid', String(pid)])).stdout));
      if (!listed?.ok) return { ok: false, code: listed?.code || 'tool_failed', error: listed?.error || 'rag-mac-control could not list windows' };
      win = listed.windows?.[0] || null;
      if (!win) return { ok: false, code: 'no_window', error: `process ${pid} has no window to capture (is it open, and not minimized?)` };
      args.push('-o', '-l', String(win.id));
    } else if (params.display !== true) {
      throw new Error('capture needs a pid or display: true');
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-shot-'));
    try {
      const png = path.join(dir, 'shot.png');
      const shot = await run('/usr/sbin/screencapture', [...args, png], { timeoutMs: MAC_PERMISSIONS_HELPER_TIMEOUT_MS });
      if (shot.code !== 0 || !fs.existsSync(png) || fs.statSync(png).size === 0) {
        const granted = await permissions();
        if (!granted.screenRecording) { showPermissions('screen'); return { ok: false, code: 'screen_recording_permission', error: 'macOS has not allowed Roblox Agent Gateway to record the screen' }; }
        return { ok: false, code: 'capture_failed', error: String(shot.stderr || shot.problem || 'screencapture made no image').trim() };
      }
      let file = png;
      let mimeType = 'image/png';
      if (fs.statSync(png).size > SCREENSHOTS_PNG_MAX_MB * MB) {
        const jpg = path.join(dir, 'shot.jpg');
        await run('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', String(SCREENSHOTS_JPEG_QUALITY), '-Z', String(SCREENSHOTS_JPEG_MAX_SIDE_PX), png, '--out', jpg], { timeoutMs: MAC_PERMISSIONS_HELPER_TIMEOUT_MS });
        if (fs.existsSync(jpg)) { file = jpg; mimeType = 'image/jpeg'; }
      }
      const size = await imageSize(file);
      /** @type {*} */
      const out = { ok: true, mimeType, data: fs.readFileSync(file).toString('base64'), ...size, window: win };
      if (win && size.width) out.scale = Math.round((size.width / win.width) * RATIO) / RATIO;
      return out;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // ---------------------------------------------------------- focus guard

  // rag-mac-control keep-back, for as long as the app runs and capture.focusGuard is on for this Mac (setFocusGuard): test copies open in the background,
  // and when one takes the front by itself (starting or stopping play does), the person's app gets it back. It exits
  // when its stdin closes, so it never outlives the app. A guard that stops is restarted after
  // FOCUS_GUARD_RESTART_MIN_MS, doubling to FOCUS_GUARD_RESTART_MAX_MS; one that ran FOCUS_GUARD_STEADY_MS starts over.
  const focusGuard = (() => {
    /** @type {*} */ let child = null;
    let stopped = false;
    let wanted = true;
    let failures = 0;
    function start() {
      if (stopped || child || !wanted) return;
      const tool = toolPath('rag-mac-control');
      if (!fs.existsSync(tool)) return;
      const started = Date.now();
      child = spawn(tool, ['keep-back'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      child.stdin.on('error', () => {});
      let buffered = '';
      child.stdout.on('data', (/** @type {Buffer} */ chunk) => {
        buffered += chunk;
        const lines = buffered.split('\n');
        buffered = lines.pop() ?? '';
        for (const line of lines) {
          const event = lastJson(line);
          if (event?.event === 'returned') log(`focus guard: Studio ${event.from} took the front, gave it back to ${event.to}`);
          else if (event?.event === 'watching' && !event.accessibility) log('focus guard: running without Accessibility, so it may not get the front back');
        }
      });
      child.stderr.on('data', (/** @type {Buffer} */ chunk) => log(`focus guard: ${String(chunk).trim()}`));
      const mine = child;
      const again = () => {
        if (child !== mine) return; // "error" and "exit" can both come
        child = null;
        if (stopped) return;
        failures = Date.now() - started > FOCUS_GUARD_STEADY_MS ? 0 : failures + 1;
        setTimeout(start, Math.min(FOCUS_GUARD_RESTART_MAX_MS, FOCUS_GUARD_RESTART_MIN_MS * 2 ** failures)).unref?.();
      };
      child.once('error', (/** @type {Error} */ e) => { log(`focus guard did not start: ${e.message}`); again(); });
      child.once('exit', again);
    }
    /** capture.focusGuard: on starts it, off stops it (an exit while off is not restarted). @param {boolean} on */
    function set(on) {
      if (on === wanted) return;
      wanted = on;
      log(`focus guard ${on ? 'on' : 'off'} (capture.focusGuard)`);
      if (on) { failures = 0; start(); return; }
      const running = child;
      child = null;
      running?.kill();
    }
    return { start, set, stop() { stopped = true; child?.kill(); } };
  })();
  focusGuard.start();
  app.once('will-quit', () => focusGuard.stop());

  /** What the hub may ask the device client for (machine_screenshot; the device client answers them through capture, status and showPermissions). */
  function methods() {
    return {
      'permissions.status': () => status(),
      'permissions.show': async () => { showPermissions('hub'); return status(); },
      'screen.capture': (/** @type {*} */ params) => capture(params),
    };
  }

  registerIpc();
  return {
    methods, status, request, showPermissions, checkAtStart, capture,
    /** capture.focusGuard for this Mac, from the app shell. @param {boolean} on */
    setFocusGuard: (on) => focusGuard.set(on),
    get lastStatus() { return lastStatus; },
    /** @param {(s: *) => void} listener */
    onStatus(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}
