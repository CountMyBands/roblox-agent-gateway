// Everything the app does on a Mac that macOS guards with a privacy
// permission: recording a Studio window, screenshots, and keeping test
// copies out of the way (the focus guard, which uses Accessibility to give the
// front back). There is no mouse or keyboard input on purpose. The hub asks for them over this device's connection (methods(),
// advertised like the client's own), and this process runs the tools that
// ship in the bundle (Contents/MacOS: rag-window-recorder, rag-mac-control)
// or /usr/sbin/screencapture as its own children. macOS holds the responsible
// app accountable for its children, so System Settings lists only "Roblox
// Agent Gateway", with its icon, and two switches cover everything:
//
//   Privacy & Security > Screen & System Audio Recording > Roblox Agent Gateway
//   Privacy & Security > Accessibility > Roblox Agent Gateway
//
// The Permissions window (showPermissions) asks for both and says exactly
// that. Nothing here is ever started over ssh: sshd would be the responsible
// process, and macOS would ask about "sshd-keygen-wrapper" instead.
const { execFile, spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { signatureStatus } = require("./mac-signing.cjs");

const RECORDING_ID = /^rec_[a-f0-9]{12}$/;
const RECORDINGS = path.join(os.homedir(), ".rag", "recordings");
const PANES = {
  screen: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
};
// Screenshots bigger than this go back as JPEG, so they fit a device message.
const PNG_LIMIT = 4 * 1024 * 1024;

// ps etime: [[dd-]hh:]mm:ss -> seconds.
function etimeSeconds(text) {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(String(text).trim());
  if (!match) return 0;
  const [, d = 0, h = 0, m, s] = match;
  return Number(d) * 86400 + Number(h) * 3600 + Number(m) * 60 + Number(s);
}

// Recorders still running well past their own --max. A recorder always
// exits by then (it gives up 30 s past --max), so one still here is hung, and
// a hung one knocks every later recorder off replayd (-3805). Input:
// `ps -axo pid=,etime=,command=`.
function staleRecorders(psOutput) {
  const stale = [];
  for (const line of String(psOutput || "").split("\n")) {
    // The executable's path may hold spaces ("Roblox Agent Gateway.app").
    const match = /^\s*(\d+)\s+(\S+)\s+(\/.*?\/rag-window-recorder(?:-rec_[a-f0-9]{12})?)(?:\s|$)(.*)$/.exec(line);
    if (!match) continue;
    const max = /--max\s+(\d+(?:\.\d+)?)/.exec(match[4]);
    if (etimeSeconds(match[2]) > (max ? Number(max[1]) : 3600) + 90) stale.push(Number(match[1]));
  }
  return stale;
}

function run(file, args, { timeout = 30_000 } = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === "number" ? error.code : -1) : 0, error, stdout: String(stdout || ""), stderr: String(stderr || "") });
    });
  });
}

// The last line of a tool's output that is a JSON object.
function lastJson(text) {
  const lines = String(text || "").trim().split("\n").reverse();
  for (const line of lines) {
    try { const value = JSON.parse(line); if (value && typeof value === "object") return value; } catch {}
  }
  return null;
}

// electron: { app, shell, systemPreferences, BrowserWindow, ipcMain }.
// dataRoot: the data folder. log(line). icon: the window's icon. restart():
// quits cleanly and starts the app again.
function createMacAccess({ electron, dataRoot, log = () => {}, icon = null, restart = null }) {
  const { app, shell, systemPreferences, BrowserWindow, ipcMain } = electron;
  let window = null;
  let reason = null;
  let lastStatus = null;
  const listeners = new Set();

  const toolPath = (name) => app.isPackaged
    ? path.join(path.dirname(process.execPath), name)
    : path.join(app.getAppPath(), "bin", "mac-tools", name);
  const control = (args, options) => run(toolPath("rag-mac-control"), args, options);

  async function permissions() {
    const result = await control(["permissions"], { timeout: 10_000 });
    const parsed = lastJson(result.stdout);
    if (parsed?.ok) return { screenRecording: parsed.screenRecording === true, accessibility: parsed.accessibility === true || parsed.postEvents === true, tool: true };
    // Without the tool (a dev run), this process's own view.
    return {
      screenRecording: systemPreferences.getMediaAccessStatus("screen") === "granted",
      accessibility: systemPreferences.isTrustedAccessibilityClient(false),
      tool: false,
      toolError: result.error?.code === "ENOENT" ? `${toolPath("rag-mac-control")} is missing` : (result.stderr || result.error?.message || "").trim().slice(0, 300) || null,
    };
  }

  async function status() {
    const [granted, signature] = await Promise.all([permissions(), signatureStatus({ dataRoot }).catch((error) => ({ stable: false, detail: error.message }))]);
    lastStatus = {
      ...granted,
      allGranted: granted.screenRecording && granted.accessibility,
      signature,
      app: { version: app.getVersion(), bundle: signature.bundle || null },
      reason,
    };
    for (const listener of listeners) { try { listener(lastStatus); } catch {} }
    return lastStatus;
  }

  // Ask macOS for one permission (which also puts the app in that list in
  // System Settings, so the user only flips its switch), then open the list.
  async function request(kind) {
    if (kind === "screen") await control(["permissions", "--request", "screen"], { timeout: 60_000 });
    else if (kind === "accessibility") {
      systemPreferences.isTrustedAccessibilityClient(true);
      await control(["permissions", "--request", "accessibility"], { timeout: 60_000 });
    } else throw new Error(`unknown permission '${kind}'`);
    await shell.openExternal(PANES[kind]);
    return status();
  }

  // ------------------------------------------------------------ the window

  function showPermissions(why = null) {
    if (why) reason = why;
    if (window && !window.isDestroyed()) {
      window.show();
      window.focus();
      window.webContents.send("rag-permissions:changed");
      return;
    }
    window = new BrowserWindow({
      width: 620,
      height: 660,
      resizable: false,
      minimizable: false,
      fullscreenable: false,
      title: "Roblox Agent Gateway Permissions",
      backgroundColor: "#18191e",
      show: false,
      ...(icon ? { icon } : {}),
      webPreferences: { preload: path.join(__dirname, "permissions-preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.once("ready-to-show", () => { window.show(); window.focus(); app.focus?.({ steal: true }); });
    window.on("closed", () => { window = null; reason = null; });
    void window.loadFile(path.join(__dirname, "permissions.html"));
  }

  let ipcReady = false;
  function registerIpc() {
    if (ipcReady) return;
    ipcReady = true;
    ipcMain.handle("rag-permissions:status", () => status());
    ipcMain.handle("rag-permissions:request", (_event, kind) => request(kind));
    ipcMain.handle("rag-permissions:relaunch", () => {
      if (restart) return void restart();
      app.relaunch({ args: ["--hidden"] });
      app.exit(0);
    });
    ipcMain.handle("rag-permissions:close", () => { if (window && !window.isDestroyed()) window.close(); });
  }

  // Every start until both are on: show the window.
  async function checkAtStart() {
    const current = await status();
    if (!current.allGranted) {
      log(`permissions needed: screen recording ${current.screenRecording ? "on" : "off"}, accessibility ${current.accessibility ? "on" : "off"}`);
      showPermissions("start");
    }
    return current;
  }

  // ---------------------------------------------------------- recordings

  async function reapRecorders() {
    const ps = await run("/bin/ps", ["-axo", "pid=,etime=,command="]);
    for (const pid of staleRecorders(ps.stdout)) {
      try { process.kill(pid, "SIGKILL"); log(`killed hung recorder ${pid}`); } catch {}
    }
  }

  function readRecordingStatus(id) {
    try { return JSON.parse(fs.readFileSync(path.join(RECORDINGS, `${id}.json`), "utf8")); } catch { return null; }
  }

  async function awaitRecordingStatus(id, states, ms) {
    const deadline = Date.now() + ms;
    for (;;) {
      const current = readRecordingStatus(id);
      if (current && states.includes(current.state)) return current;
      if (Date.now() > deadline) return current || { state: "timeout", error: `the recorder wrote no status within ${Math.round(ms / 1000)}s` };
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  // { id, pid, maxSeconds, fps } -> the recorder's status once it records or
  // fails. The files are the hub's to collect (over ssh: they are only files).
  async function startRecording(params = {}) {
    const id = String(params.id || "");
    if (!RECORDING_ID.test(id)) throw new Error(`not a recording id: ${id}`);
    const pid = Number(params.pid);
    if (!Number.isInteger(pid) || pid <= 0) throw new Error(`not a process id: ${params.pid}`);
    const maxSeconds = Math.max(1, Math.min(3600, Number(params.maxSeconds) || 600));
    const fps = Math.max(1, Math.min(60, Math.round(Number(params.fps) || 30)));
    fs.mkdirSync(RECORDINGS, { recursive: true });
    const dayAgo = Date.now() - 86_400_000;
    for (const name of fs.readdirSync(RECORDINGS)) {
      const file = path.join(RECORDINGS, name);
      try { if (fs.statSync(file).mtimeMs < dayAgo) fs.rmSync(file, { force: true }); } catch {}
    }
    const file = (ext) => path.join(RECORDINGS, `${id}.${ext}`);
    for (const ext of ["mp4", "json", "stop", "log"]) fs.rmSync(file(ext), { force: true });
    await reapRecorders();

    const recorder = toolPath("rag-window-recorder");
    if (!fs.existsSync(recorder)) return { state: "error", code: "not_installed", error: `${recorder} is missing from the app; update Roblox Agent Gateway on this Mac` };
    const err = fs.openSync(file("log"), "a");
    try {
      // Detached so an app restart (an update) leaves the recording running;
      // it stays the app's responsibility either way.
      const child = spawn(recorder, ["--pid", String(pid), "--out", file("mp4"), "--status", file("json"), "--stop", file("stop"), "--max", String(maxSeconds), "--fps", String(fps)], { detached: true, stdio: ["ignore", "ignore", err] });
      child.once("error", (error) => {
        try { fs.writeFileSync(file("json"), JSON.stringify({ state: "error", code: "spawn_failed", error: error.message })); } catch {}
      });
      child.unref();
    } finally {
      fs.closeSync(err);
    }
    const result = await awaitRecordingStatus(id, ["recording", "error", "done"], 15_000);
    log(`recording ${id} of pid ${pid}: ${result.state}${result.code ? ` (${result.code})` : ""}`);
    if (result.code === "screen_recording_permission") showPermissions("screen");
    return result;
  }

  // ---------------------------------------------------------- screenshots

  async function imageSize(file) {
    const out = (await run("/usr/bin/sips", ["-g", "pixelWidth", "-g", "pixelHeight", file])).stdout;
    const w = /pixelWidth:\s*(\d+)/.exec(out);
    const h = /pixelHeight:\s*(\d+)/.exec(out);
    return { width: w ? Number(w[1]) : null, height: h ? Number(h[1]) : null };
  }

  // { pid } (that app's main window) or { display: true } (the main
  // display) -> { ok, mimeType, data (base64), width, height, window }.
  async function capture(params = {}) {
    const args = ["-x"];
    let win = null;
    if (params.pid !== undefined) {
      const pid = Number(params.pid);
      if (!Number.isInteger(pid) || pid <= 0) throw new Error(`not a process id: ${params.pid}`);
      const listed = lastJson((await control(["windows", "--pid", String(pid)])).stdout);
      if (!listed?.ok) return { ok: false, code: listed?.code || "tool_failed", error: listed?.error || "rag-mac-control could not list windows" };
      win = listed.windows?.[0] || null;
      if (!win) return { ok: false, code: "no_window", error: `process ${pid} has no window to capture (is it open, and not minimized?)` };
      args.push("-o", "-l", String(win.id));
    } else if (params.display !== true) {
      throw new Error("capture needs a pid or display: true");
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rag-shot-"));
    try {
      const png = path.join(dir, "shot.png");
      const shot = await run("/usr/sbin/screencapture", [...args, png], { timeout: 30_000 });
      if (shot.code !== 0 || !fs.existsSync(png) || fs.statSync(png).size === 0) {
        const granted = await permissions();
        if (!granted.screenRecording) { showPermissions("screen"); return { ok: false, code: "screen_recording_permission", error: "macOS has not allowed Roblox Agent Gateway to record the screen" }; }
        return { ok: false, code: "capture_failed", error: (shot.stderr || shot.error?.message || "screencapture made no image").trim().slice(0, 300) };
      }
      let file = png;
      let mimeType = "image/png";
      if (fs.statSync(png).size > PNG_LIMIT) {
        const jpg = path.join(dir, "shot.jpg");
        await run("/usr/bin/sips", ["-s", "format", "jpeg", "-s", "formatOptions", "80", "-Z", "2560", png, "--out", jpg]);
        if (fs.existsSync(jpg)) { file = jpg; mimeType = "image/jpeg"; }
      }
      const size = await imageSize(file);
      const out = { ok: true, mimeType, data: fs.readFileSync(file).toString("base64"), ...size, window: win };
      if (win && size.width) out.scale = Math.round((size.width / win.width) * 100) / 100;
      return out;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // ---------------------------------------------------------- focus guard

  // rag-mac-control keep-back, for as long as the app runs: test copies open
  // in the background, and when one takes the front by itself (starting or
  // stopping play does), the user's app gets it back. It exits when its stdin
  // closes, so it never outlives the app.
  const focusGuard = (() => {
    let child = null;
    let stopped = false;
    let failures = 0;
    function start() {
      if (stopped || child) return;
      const tool = toolPath("rag-mac-control");
      if (!fs.existsSync(tool)) return;
      const started = Date.now();
      child = spawn(tool, ["keep-back"], { stdio: ["pipe", "pipe", "pipe"] });
      child.stdin.on("error", () => {});
      let buffered = "";
      child.stdout.on("data", (chunk) => {
        buffered += chunk;
        const lines = buffered.split("\n");
        buffered = lines.pop();
        for (const line of lines) {
          const event = lastJson(line);
          if (event?.event === "returned") log(`focus guard: Studio ${event.from} took the front, gave it back to ${event.to}`);
          else if (event?.event === "watching" && !event.accessibility) log("focus guard: running without Accessibility, so it may not get the front back");
        }
      });
      child.stderr.on("data", (chunk) => log(`focus guard: ${String(chunk).trim().slice(0, 300)}`));
      const mine = child;
      const restart = () => {
        if (child !== mine) return; // "error" and "exit" can both come
        child = null;
        if (stopped) return;
        failures = Date.now() - started > 60_000 ? 0 : failures + 1;
        setTimeout(start, Math.min(5 * 60_000, 2000 * 2 ** Math.min(failures, 8))).unref?.();
      };
      child.once("error", (error) => { log(`focus guard did not start: ${error.message}`); restart(); });
      child.once("exit", restart);
    }
    return {
      start,
      stop() { stopped = true; child?.kill(); },
    };
  })();
  focusGuard.start();
  app.once("will-quit", () => focusGuard.stop());

  // What the device client advertises to the hub.
  function methods() {
    return {
      "permissions.status": () => status(),
      "permissions.show": async () => { showPermissions("hub"); return status(); },
      "screen.record": (params) => startRecording(params),
      "screen.capture": (params) => capture(params),
    };
  }

  registerIpc();
  return {
    methods, status, request, showPermissions, checkAtStart,
    get lastStatus() { return lastStatus; },
    onStatus(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}

module.exports = { createMacAccess, staleRecorders, etimeSeconds, lastJson, PANES };
