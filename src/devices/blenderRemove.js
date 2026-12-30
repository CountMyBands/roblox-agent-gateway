// @ts-check
// The Remove old versions button (Devices, Settings), on its machine: every Blender but the newest goes, each the way it
// came. One that is open, or that nobody here knows how to remove, stays and says why. A person's settings and add-ons
// are never touched. blenderInstall.js runs it (one install or removal at a time) and says how it goes.
//   put here by Install                 its folder goes
//   Blender's own installer, Windows    uninstalled by Windows; one administrator question covers all of them
//   an app on a Mac                     the app goes, when nothing was added inside it (its signature still holds)
//   anything else (Steam, a zip)        stays: it is removed where it came from
import fs from 'node:fs';
import path from 'node:path';
import { errorText } from '../core/text.js';
import { encodePowerShell } from '../machines/hosts/common.js';
import { STUDIO_HOST_POWERSHELL_ARGS } from '../constants/launches.js';
import { BLENDER_REMOVE_DECLINED_TEXT, BLENDER_REMOVE_OPEN_TEXT, BLENDER_REMOVE_UNKNOWN_TEXT } from '../constants/blender.js';

/**
 * @typedef {import('./blenderInstall.js').FoundBlender} FoundBlender
 * @typedef {{version: string, why: string}} Stayed
 */

const UNINSTALL_KEYS = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall';

/** The Windows installer's id of the program in each folder, from what `reg query` printed. @param {string} said @returns {{id: string, folder: string}[]} */
export function installedIn(said) {
  /** @type {{id: string, folder: string}[]} */
  const all = [];
  let id = '';
  for (const line of said.split(/\r?\n/)) {
    if (/^HKEY_/.test(line)) { id = /\\(\{[\dA-F-]+\})\s*$/i.exec(line)?.[1] ?? ''; continue; }
    const folder = /^\s+InstallLocation\s+REG_SZ\s+(.+?)[\\/]*\s*$/.exec(line)?.[1];
    if (id && folder) all.push({ id, folder });
  }
  return all;
}

/** Uninstalls programs in one go, with nothing on the screen but Windows' own question. Ids only: nothing else gets into the command. @param {string[]} ids */
export const uninstallScript = (ids) => `$ErrorActionPreference='Stop'
Start-Process -FilePath "$env:SystemRoot\\System32\\cmd.exe" -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList '/c ${ids.map((id) => `msiexec /x ${id} /qn /norestart`).join(' & ')}'`;

/** Whether all that is left in a folder is what Python wrote while Blender ran. @param {string} folder @returns {boolean} */
function onlyLeftovers(folder) {
  return fs.readdirSync(folder, { withFileTypes: true }).every((e) => (e.isDirectory() ? onlyLeftovers(path.join(folder, e.name)) : e.isFile() && e.name.endsWith('.pyc')));
}

/**
 * @param {{
 *   found: FoundBlender[], open: () => Promise<string[]>, placed: {folder: string, version: string}[], platform: string, env: NodeJS.ProcessEnv,
 *   run: import('./blenderInstall.js').Run, signal: AbortSignal, onStep: (version: string) => void,
 * }} o  found: the Blenders here, newest first; open: the programs running now; placed: the folders Install put here
 * @returns {Promise<{removed: string[], stayed: Stayed[]}>}
 */
export async function removeOldBlenders({ found, open, placed, platform, env, run, signal, onStep }) {
  const [newest, ...rest] = found;
  const at = platform === 'win32' ? path.win32 : path.posix;
  const same = (/** @type {string} */ a, /** @type {string} */ b) => (platform === 'linux' ? a === b : a.toLowerCase() === b.toLowerCase());
  // The same version twice stays: neither is old.
  const old = rest.filter((b) => b.version !== newest.version);
  const running = await open();
  /** @type {string[]} */
  const removed = [];
  /** @type {Stayed[]} */
  const stayed = [];
  /** @type {{b: FoundBlender, id: string, folder: string}[]} */
  const byWindows = [];
  const goes = (/** @type {FoundBlender} */ b) => { if (fs.existsSync(b.file)) return false; removed.push(b.version); return true; };
  /** A folder set aside first, so one in use stays whole. @param {FoundBlender} b @param {string} folder */
  const drop = async (b, folder) => {
    const aside = `${folder}.removing`;
    try { fs.renameSync(folder, aside); } catch (e) { stayed.push({ version: b.version, why: errorText(e) }); return; }
    await fs.promises.rm(aside, { recursive: true, force: true }).catch(() => {});
    removed.push(b.version);
  };
  /** @type {{id: string, folder: string}[]|null} */
  let installed = null;
  for (const b of old) {
    if (signal.aborted) break;
    onStep(b.version);
    if (running.some((f) => same(f, b.file))) { stayed.push({ version: b.version, why: BLENDER_REMOVE_OPEN_TEXT }); continue; }
    const app = platform === 'darwin' ? /^(.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(b.file)?.[1] : null;
    const folder = app ?? at.dirname(b.file);
    if (placed.some((p) => same(p.folder, folder))) { await drop(b, folder); continue; }
    if (app) {
      try { await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], signal); } catch { stayed.push({ version: b.version, why: BLENDER_REMOVE_UNKNOWN_TEXT }); continue; }
      await drop(b, app);
      continue;
    }
    if (platform === 'win32') {
      const reg = at.join(env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
      installed ??= installedIn(await run(reg, ['query', UNINSTALL_KEYS, '/s', '/f', 'Blender Foundation', '/d', '/reg:64'], signal).catch(() => ''));
      const id = installed.find((i) => same(i.folder, folder))?.id;
      if (id) { byWindows.push({ b, id, folder }); continue; }
    }
    stayed.push({ version: b.version, why: BLENDER_REMOVE_UNKNOWN_TEXT });
  }
  if (byWindows.length && !signal.aborted) {
    onStep(byWindows.map((x) => x.b.version).join(', '));
    let declined = false;
    try {
      await run(at.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [...STUDIO_HOST_POWERSHELL_ARGS, encodePowerShell(uninstallScript(byWindows.map((x) => x.id)))], signal);
    } catch { declined = true; }
    // Whether it worked is read from the disk, never from what the installer answered.
    for (const { b, folder } of byWindows) {
      if (!goes(b)) { stayed.push({ version: b.version, why: declined ? BLENDER_REMOVE_DECLINED_TEXT : 'Windows did not remove it' }); continue; }
      try { if (fs.existsSync(folder) && onlyLeftovers(folder)) fs.rmSync(folder, { recursive: true, force: true }); } catch { /* an empty folder is no Blender */ }
    }
  }
  return { removed, stayed };
}
