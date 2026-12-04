const { app, BrowserWindow, Menu, Notification, Tray, ipcMain, nativeImage, session, shell, systemPreferences } = require("electron");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createUpdater } = require("./updater.cjs");
const { DASHBOARD_HEADER, signDashboardRequests: signWindowRequests } = require("./dashboard-signing.cjs");
const { createDoorwayWatchdog } = require("./doorway-watchdog.cjs");
// A Mac: screenshots and the focus guard run here, under this app's own
// privacy permissions (electron/mac-access.cjs), signed so they last.
const macAccessModule = process.platform === "darwin" ? require("./mac-access.cjs") : null;
const macSigning = process.platform === "darwin" ? require("./mac-signing.cjs") : null;

const hiddenAtLaunch = process.argv.includes("--hidden");
// The dashboard is tables and text; drawing it in software keeps Chromium's
// GPU process from holding ~200 MB for the life of the app.
app.disableHardwareAcceleration();
// Lifecycle flags, sent to the running instance by launching the exe again:
//   --restart  drain, exit, start again; the doorway holds requests meanwhile
//   --stop     drain and exit, leaving the doorway up (used by `npm run update`)
//   --quit     drain and exit, and close the doorway too
const LIFECYCLE = ["--restart", "--stop", "--quit"];
const lifecycleFlag = (argv) => LIFECYCLE.find((flag) => argv.includes(flag)) || null;

// The app was called Studio MCP Gateway until 2026-10-29 and kept its state in
// %APPDATA%\studio-mcp-gateway. The first packaged run under the new name
// moves that state into its own data folder. This runs before Chromium and the
// single-instance lock write anything there, and only while nothing else holds
// the old folder (npm run update and --quit stop the doorway and Rojo first).
function migrateLegacyDataRoot() {
  if (!app.isPackaged) return;
  const legacy = path.join(app.getPath("appData"), "studio-mcp-gateway");
  const current = app.getPath("userData");
  if (!fs.existsSync(path.join(legacy, "config.json")) || fs.existsSync(path.join(current, "config.json"))) return;
  const notes = [];
  try {
    fs.mkdirSync(current, { recursive: true });
    for (const name of fs.readdirSync(legacy)) {
      const from = path.join(legacy, name);
      const to = path.join(current, name);
      if (fs.existsSync(to)) { notes.push(`kept the existing ${name}`); continue; }
      try { fs.renameSync(from, to); } catch (error) { notes.push(`could not move ${name}: ${error.message}`); }
    }
    try { fs.rmdirSync(legacy); } catch { notes.push(`left ${legacy} (not empty)`); }
  } catch (error) {
    notes.push(`migration failed: ${error.message}`);
  }
  const line = `[${new Date().toISOString()}] moved the data folder from ${legacy} to ${current}${notes.length ? `; ${notes.join("; ")}` : ""}\n`;
  try { fs.appendFileSync(path.join(current, "desktop.log"), line); } catch {}
}
migrateLegacyDataRoot();

// Device mode: on every machine but the hub PC the app is a window onto the
// hub. It shows the hub's dashboard (tools, machines, approvals) and keeps
// this machine's RAG client connected to the hub. `npm run install:device`
// on the hub PC writes device.json ({ hubUrl, device, token, routes }) into
// the data folder; without it the app is the hub.
function readDeviceConfig() {
  const file = process.env.RAG_DEVICE_CONFIG || path.join(app.getPath("userData"), "device.json");
  try {
    const config = JSON.parse(fs.readFileSync(file, "utf8"));
    if (config.hubUrl && config.device && config.token) return { ...config, hubOrigin: new URL(config.hubUrl).origin };
  } catch {}
  return null;
}
const device = readDeviceConfig();
let deviceClient = null;
let deviceUpdater = null;
let deviceState = { state: "starting" };
let macAccess = null;

const hasLock = app.requestSingleInstanceLock();

let mainWindow = null;
let tray = null;
let trayTimer = null;
let gatewayModule = null;
let ownsGateway = false;
let startingGateway = null;
let isQuitting = false;
let shutdownComplete = false;
let dataRoot = null;
// gatewayOrigin is where this process talks to its own gateway; windowOrigin
// is the public address (the doorway's, when there is one) the window loads.
let gatewayOrigin = null;
let windowOrigin = null;
let doorway = null; // ports and options; doorway.active once it fronts the gateway
let doorwayWatch = null; // the doorway's watchdog (electron/doorway-watchdog.cjs), while it fronts the gateway
let doorwayDown = null; // its snapshot while a respawn has failed, else null
let approvalsWaiting = 0; // asset requests waiting on the user's decision
let badge = null; // the app icon's current badge (pickBadge)
let signedOut = []; // machines whose Studio is signed out: [{ machine, label, since, fix }]
let windowAllowed = false; // set once startup knows the dashboard's address
const dashboardUrl = () => `${windowOrigin}/`;

if (!hasLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    const flag = lifecycleFlag(argv);
    if (flag === "--restart") void quitApp("restart");
    else if (flag === "--stop") void quitApp("stop");
    else if (flag === "--quit") void quitApp("quit");
    else showWindow();
  });
}

function appendDesktopLog(message) {
  if (!dataRoot) return;
  const line = `[${new Date().toISOString()}] ${String(message).trim()}\n`;
  try { fs.appendFileSync(path.join(dataRoot, "desktop.log"), line); } catch {}
}

function prepareDataRoot() {
  const appRoot = app.getAppPath();
  dataRoot = app.isPackaged ? app.getPath("userData") : appRoot;
  fs.mkdirSync(dataRoot, { recursive: true });

  const configPath = path.join(dataRoot, "config.json");
  if (!fs.existsSync(configPath)) {
    fs.copyFileSync(path.join(appRoot, "config.json"), configPath);
  }

  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const port = Number(config.port) || 4747;
  const relayPort = Number(config.transfer?.port) || port + 3;
  const options = config.doorway || {};
  doorway = {
    enabled: options.enabled !== false,
    active: false,
    port,
    relayPort,
    gatewayPort: Number(options.gatewayPort) || port + 1,
    relayUpstreamPort: Number(options.relayPort) || relayPort + 1,
    holdMs: (Number(options.holdSeconds) || 120) * 1000,
  };
  gatewayOrigin = windowOrigin = `http://127.0.0.1:${port}`;
}

// ---------------------------------------------------------------- doorway
//
// The doorway (lib/doorway.mjs) owns the public ports and outlives this
// process, so restarting or updating the app never refuses an agent. It runs
// on plain `node` from a copy in the data folder: Windows will not let an
// update replace a running exe, so it must not run from the package.

const DOORWAY_ENV = ["ELECTRON_RUN_AS_NODE", "ELECTRON_NO_ATTACH_CONSOLE", "NODE_OPTIONS", "STUDIO_GATEWAY_DATA_DIR", "STUDIO_GATEWAY_EMBEDDED", "STUDIO_GATEWAY_LISTEN_PORT", "STUDIO_GATEWAY_RELAY_LISTEN_PORT"];
const doorwayDir = () => path.join(dataRoot, "doorway");
const doorwayStatePath = () => path.join(doorwayDir(), "doorway.json");

function findNode() {
  const exe = process.platform === "win32" ? "node.exe" : "node";
  const candidates = [];
  if (process.env.STUDIO_GATEWAY_NODE) candidates.push(process.env.STUDIO_GATEWAY_NODE);
  for (const dir of (process.env.PATH || "").split(path.delimiter)) if (dir) candidates.push(path.join(dir, exe));
  if (process.platform === "win32") candidates.push(path.join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", "node.exe"));
  else candidates.push("/usr/local/bin/node", "/opt/homebrew/bin/node", "/usr/bin/node");
  return candidates.find((file) => { try { return fs.statSync(file).isFile(); } catch { return false; } }) || null;
}

async function fetchJson(url, options = {}, timeoutMs = 1500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const doorwayHealth = async () => {
  const health = await fetchJson(`http://127.0.0.1:${doorway.port}/__doorway`);
  return health?.doorway ? health : null;
};

async function until(check, timeoutMs, stepMs = 200) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await wait(stepMs);
  }
  return null;
}

async function stopDoorway() {
  let token = null;
  try { token = JSON.parse(fs.readFileSync(doorwayStatePath(), "utf8")).token; } catch {}
  if (!token) return false;
  await fetchJson(`http://127.0.0.1:${doorway.port}/__doorway/stop`, { method: "POST", headers: { "x-doorway-token": token } });
  return Boolean(await until(async () => !(await doorwayHealth()), 15000));
}

// Returns true when a doorway this version is serving the public ports.
async function ensureDoorway() {
  if (!doorway.enabled) return false;
  let source;
  try { source = fs.readFileSync(path.join(app.getAppPath(), "lib", "doorway.mjs")); }
  catch (error) { appendDesktopLog(`Doorway source missing (${error.message}); running without it.`); return false; }
  const version = crypto.createHash("sha256").update(source).digest("hex").slice(0, 12);
  const routes = [
    { name: "gateway", listenPort: doorway.port, upstreamPort: doorway.gatewayPort, gated: true },
    { name: "relay", listenPort: doorway.relayPort, upstreamPort: doorway.relayUpstreamPort },
  ];
  const shape = (list) => JSON.stringify(list.map(({ name, listenPort, upstreamPort }) => ({ name, listenPort, upstreamPort })));

  const running = await doorwayHealth();
  if (running) {
    if (running.version === version && shape(running.routes) === shape(routes)) return true;
    appendDesktopLog(`Replacing doorway ${running.version} (pid ${running.pid}) with ${version}.`);
    if (!(await stopDoorway())) { appendDesktopLog("The old doorway would not stop; running without one."); return false; }
  } else if (await fetchJson(`http://127.0.0.1:${doorway.port}/api/status`)) {
    // A gateway from before the doorway (or `npm run server`) owns the port.
    appendDesktopLog(`Port ${doorway.port} is held by a gateway without a doorway; using it directly.`);
    return false;
  }

  const node = findNode();
  if (!node) { appendDesktopLog("Node.js was not found, so there is no doorway: restarts will refuse agents briefly. Install Node or set STUDIO_GATEWAY_NODE."); return false; }

  fs.mkdirSync(doorwayDir(), { recursive: true });
  // Put back if this one does not start: a doorway that is alive but not
  // answering still holds the ports and only answers its own token.
  let previousState = null;
  try { previousState = fs.readFileSync(doorwayStatePath()); } catch {}
  const script = path.join(doorwayDir(), "doorway.mjs");
  fs.writeFileSync(script, source);
  fs.writeFileSync(doorwayStatePath(), JSON.stringify({ routes, token: crypto.randomBytes(24).toString("hex"), holdMs: doorway.holdMs }, null, 2));
  const logDir = path.join(dataRoot, "logs");
  fs.mkdirSync(logDir, { recursive: true });
  const out = fs.openSync(path.join(logDir, "doorway.log"), "a");
  const env = { ...process.env };
  for (const key of DOORWAY_ENV) delete env[key];
  try {
    const child = spawn(node, [script, "--config", doorwayStatePath()], { cwd: doorwayDir(), detached: true, windowsHide: true, stdio: ["ignore", out, out], env });
    child.on("error", (error) => appendDesktopLog(`Doorway failed to start: ${error.message}`));
    child.unref();
  } finally {
    fs.closeSync(out);
  }
  const started = await until(doorwayHealth, 8000);
  appendDesktopLog(started ? `Doorway ${version} started with ${node} (pid ${started.pid}).` : "Doorway did not start; see logs/doorway.log. Running without it.");
  if (!started && previousState) { try { fs.writeFileSync(doorwayStatePath(), previousState); } catch {} }
  return Boolean(started);
}

// The doorway is its own process, so it can die while the app runs (a crash,
// low memory). The tray timer checks it; when it has gone, ensureDoorway
// starts a new one on the same ports, with no gateway restart. A respawn that
// fails badges the icon, alerts the dashboard, and moves an open window onto
// the gateway's own port so the alert can be seen.
function startDoorwayWatch(pid) {
  doorwayWatch = createDoorwayWatchdog({
    pid,
    health: doorwayHealth,
    respawn: () => (isQuitting ? false : ensureDoorway()),
    log: (message) => {
      appendDesktopLog(message);
      if (ownsGateway) { try { gatewayModule?.gateway?.log({ type: "doorway", message }); } catch {} }
    },
    onChange: (snapshot) => {
      const failed = snapshot.state === "failed" || (snapshot.state === "respawning" && snapshot.failures > 0);
      const wasDown = doorwayDown;
      doorwayDown = failed ? snapshot : null;
      if (gatewayModule?.gateway) gatewayModule.gateway.desktop = { doorway: doorwayDown ? { state: "failed", port: doorway.port, since: wasDown?.since || snapshot.since, failures: snapshot.failures, lastError: snapshot.lastError } : null };
      if (failed && !wasDown) {
        announceDoorwayDown();
        useWindowOrigin(gatewayOrigin);
      } else if (!failed && wasDown) {
        useWindowOrigin(`http://127.0.0.1:${doorway.port}`);
      }
      if (Boolean(failed) !== Boolean(wasDown)) void refreshTray();
    },
  });
}

function announceDoorwayDown() {
  if (Notification.isSupported()) {
    const notification = new Notification({
      title: "Agents can't reach the gateway",
      body: `Port ${doorway.port} is down and would not restart. Quit and reopen Roblox Agent Gateway.`,
      urgency: "critical",
      icon: assetPath("icon.png"),
    });
    notification.on("click", showWindow);
    notification.show();
  }
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused()) mainWindow.flashFrame(true);
}

// Point the window at another of this app's addresses, reloading it if open.
function useWindowOrigin(origin) {
  if (!origin || origin === windowOrigin) return;
  appendDesktopLog(`The window now loads ${origin}.`);
  windowOrigin = origin;
  if (mainWindow && !mainWindow.isDestroyed()) void mainWindow.loadURL(dashboardUrl());
}

function readConfig() {
  try { return JSON.parse(fs.readFileSync(path.join(dataRoot, "config.json"), "utf8")); }
  catch { return {}; }
}

async function request(pathname, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(`${gatewayOrigin}${pathname}`, {
      ...options,
      signal: controller.signal,
      headers: { "content-type": "application/json", ...(device ? { authorization: `Bearer ${device.token}` } : {}), ...dashboardHeaders(), ...(options.headers || {}) },
    });
    if (!response.ok) throw new Error(`Gateway returned HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

// The gateway's per-launch dashboard token (lib/dashboard-auth.js), when this
// app runs the gateway. Only this process and its window's requests carry it:
// it is added on the way out, so the page's scripts never see it.
const dashboardToken = () => (ownsGateway && typeof gatewayModule?.dashboardToken === "function" ? gatewayModule.dashboardToken() : null);
const dashboardHeaders = () => { const token = dashboardToken(); return token ? { [DASHBOARD_HEADER]: token } : {}; };

function signDashboardRequests() {
  signWindowRequests(session.defaultSession, { origin: () => windowOrigin, token: dashboardToken });
  if (!dashboardToken()) appendDesktopLog("This app did not start the gateway (another one holds the port), so the window can look but not approve or change anything.");
}

async function readStatus() {
  try { return await request("/api/status"); }
  catch { return null; }
}

// The tray needs only backend states and the pending count; /api/tray is that
// much (a hub from before it existed answers 404, so ask for the full status).
let trayEndpoint = "/api/tray";
async function readTrayStatus() {
  try { return await request(trayEndpoint); }
  catch (error) {
    if (trayEndpoint !== "/api/status" && /HTTP 404/.test(error.message)) { trayEndpoint = "/api/status"; return readStatus(); }
    return null;
  }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForGateway(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = await readStatus();
    if (status) return status;
    await wait(250);
  }
  return null;
}

async function ensureGateway() {
  if (isQuitting) return null;
  // A device never runs a gateway; the hub is somewhere else.
  if (device) return await readStatus();
  const existing = await readStatus();
  if (existing) return existing;
  if (startingGateway) return startingGateway;

  startingGateway = (async () => {
    const serverPath = path.join(app.getAppPath(), "server.js");
    appendDesktopLog(`Starting embedded gateway from ${serverPath}`);
    process.env.STUDIO_GATEWAY_DATA_DIR = dataRoot;
    process.env.STUDIO_GATEWAY_EMBEDDED = "1";
    if (doorway.active) {
      process.env.STUDIO_GATEWAY_LISTEN_PORT = String(doorway.gatewayPort);
      process.env.STUDIO_GATEWAY_RELAY_LISTEN_PORT = String(doorway.relayUpstreamPort);
    }
    gatewayModule = await import(pathToFileURL(serverPath).href);
    gatewayModule.events?.on("request", announce);
    gatewayModule.events?.on("changed", () => void refreshTray());
    ownsGateway = true;
    return await waitForGateway();
  })();

  try { return await startingGateway; }
  finally { startingGateway = null; }
}

// A new approval request is the one thing worth interrupting for, so it
// always announces itself: a notification, and the taskbar button flashing
// until the window is looked at.
function announce(pendingRequest) {
  const notify = readConfig().assets?.notify || {};
  if (Notification.isSupported()) {
    const notification = new Notification({
      title: "Approval needed",
      body: `${pendingRequest.title}\n${pendingRequest.project?.name || pendingRequest.target || ""}`.trim(),
      silent: notify.sound === false,
      urgency: "critical",
      icon: assetPath("icon.png"),
    });
    notification.on("click", showWindow);
    notification.show();
  }
  if (notify.bringToFront) showWindow();
  else if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused()) mainWindow.flashFrame(true);
  void refreshTray();
}

function fallbackIcon(color) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><circle cx="16" cy="16" r="11" fill="${color}"/><circle cx="16" cy="16" r="12" fill="none" stroke="white" stroke-opacity=".35" stroke-width="2"/></svg>`;
  return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`).resize({ width: 20, height: 20 });
}

function assetPath(name) {
  return app.isPackaged
    ? path.join(process.resourcesPath, "assets", name)
    : path.join(app.getAppPath(), "electron", "assets", name);
}

const STATE_COLORS = { good: "#0ca30c", warning: "#fab219", critical: "#d03b3b", off: "#898781" };

// The tray icon for a gateway state, with the badge's mark in its corner when
// one is showing. The badged icons are drawn at each display scale
// (status-good-approval@1.25x.png and so on), so they load unscaled.
function trayIcon(state, badgeKind = null) {
  if (badgeKind) {
    const badged = nativeImage.createFromPath(assetPath(`status-${state}-${badgeKind}.png`));
    if (!badged.isEmpty()) return badged;
  }
  const icon = nativeImage.createFromPath(assetPath(`status-${state}.png`));
  return icon.isEmpty() ? fallbackIcon(STATE_COLORS[state]) : icon.resize({ width: 20, height: 20, quality: "best" });
}

const icons = Object.fromEntries(Object.keys(STATE_COLORS).map((state) => [state, () => trayIcon(state)]));

// The taskbar overlay for a badge (badge-approval.png and its @Nx sizes).
function overlayIcon(badgeKind) {
  const icon = nativeImage.createFromPath(assetPath(`badge-${badgeKind}.png`));
  return icon.isEmpty() ? fallbackIcon("#e0241b") : icon;
}

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

// The one badge the app icon shows: the most urgent thing that needs the user
// to act, or null. Candidates are in priority order and the first one wins:
//   1. the doorway is down and would not restart (no agent gets in)
//   2. Studio signed out on a machine (nothing works until someone signs in)
//   3. uploads waiting for approval
// Uploads still being screened, running or finished need nobody, so they show
// nothing. Each badge has art in electron/assets: badge-<art>.png for the
// taskbar overlay and status-<state>-<art>.png for the tray
// (scripts/generate-icons.mjs draws both); art is the kind unless it borrows
// another kind's mark.
function pickBadge({ approvals = 0, signIn = [], doorwayPort = null } = {}) {
  const candidates = [
    doorwayPort && { kind: "doorway", art: "signin", count: null, text: `Agents can't reach the gateway: port ${doorwayPort} is down and would not restart` },
    signIn.length > 0 && { kind: "signin", count: null, text: `Sign in needed: Studio on ${signIn.map((m) => m.machine).join(", ")} is signed out` },
    approvals > 0 && { kind: "approval", count: approvals, text: `${plural(approvals, "upload")} waiting for your approval` },
  ];
  return candidates.find(Boolean) || null;
}

// A hub from before needsYou counts every pending request.
const approvalsFrom = (status) => status?.assets?.needsYou ?? status?.assets?.pending ?? 0;

// Signed-out machines: /api/tray lists them; /api/status has a per-machine map.
function signInFrom(status) {
  const signIn = status?.signIn;
  if (Array.isArray(signIn)) return signIn;
  if (!signIn || typeof signIn !== "object") return [];
  return Object.entries(signIn).filter(([, s]) => s?.state === "signed_out").map(([machine, s]) => ({ machine, label: machine, since: s.since, fix: s.fix }));
}

// A machine that has just signed out: a desktop notification, and the
// taskbar button flashing until the window is looked at. The badge and the
// dashboard's alert stay until Studio there has signed in again.
function announceSignIn(machine) {
  if (Notification.isSupported()) {
    const notification = new Notification({
      title: "Sign in needed",
      body: `Studio on ${machine.machine}${machine.label && machine.label !== machine.machine ? ` (${machine.label})` : ""} is signed out. ${machine.fix || "Open Roblox Studio there and sign in."}`,
      urgency: "critical",
      icon: assetPath("icon.png"),
    });
    notification.on("click", showWindow);
    notification.show();
  }
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused()) mainWindow.flashFrame(true);
}

const signInMenuItems = () => signedOut.length
  ? [...signedOut.map((m) => ({ label: `Sign in needed: Studio on ${m.machine} is signed out`, click: showWindow })), { type: "separator" }]
  : [];

function showBadge(next) {
  badge = next;
  if (process.platform === "win32" && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setOverlayIcon(badge ? overlayIcon(badge.art || badge.kind) : null, badge ? badge.text : "");
  }
  if (process.platform === "darwin") app.dock?.setBadge(badge ? (badge.count ? String(badge.count) : "!") : "");
}

function loginSettings() {
  if (app.isPackaged) return { path: process.execPath, args: ["--hidden"] };
  return { path: process.execPath, args: [app.getAppPath(), "--hidden"] };
}

function isOpenAtLogin() {
  const settings = loginSettings();
  return app.getLoginItemSettings(settings).openAtLogin;
}

function setOpenAtLogin(openAtLogin) {
  app.setLoginItemSettings({ ...loginSettings(), openAtLogin });
  buildTrayMenu();
}

function deviceLine() {
  const via = deviceState.route ? ` via ${deviceState.route === "tailscale" ? "Tailscale" : deviceState.route === "lan" ? "LAN" : deviceState.route}` : "";
  if (deviceState.state === "connected") return `${device.device}: connected to the hub${via}`;
  if (deviceState.state === "rejected") return `${device.device}: refused by the hub (${deviceState.reason})`;
  if (deviceState.state === "connecting") return `${device.device}: connecting to the hub${via}…`;
  return `${device.device}: not connected to the hub`;
}

function buildTrayMenu() {
  if (!tray) return;
  if (device) {
    tray.setContextMenu(Menu.buildFromTemplate([
      ...signInMenuItems(),
      { label: approvalsWaiting ? `${plural(approvalsWaiting, "asset request")} waiting for you` : "No asset requests waiting for you", enabled: false },
      { label: deviceLine(), enabled: false },
      { type: "separator" },
      { label: "Open Roblox Agent Gateway", click: showWindow },
      ...(macAccess ? [{ label: macAccess.lastStatus && !macAccess.lastStatus.allGranted ? "Permissions… (needs you)" : "Permissions…", click: () => macAccess.showPermissions() }] : []),
      { label: "Reload", click: () => { if (mainWindow && !mainWindow.isDestroyed()) void mainWindow.loadURL(dashboardUrl()); } },
      { label: `Check for Updates (this is ${app.getVersion()})`, click: () => void deviceUpdater?.check() },
      { type: "separator" },
      { label: "Quit", click: () => void quitApp() },
    ]));
    return;
  }
  tray.setContextMenu(Menu.buildFromTemplate([
    ...signInMenuItems(),
    { label: approvalsWaiting ? `${plural(approvalsWaiting, "asset request")} waiting for you` : "No asset requests waiting for you", enabled: false },
    { type: "separator" },
    { label: "Open Roblox Agent Gateway", click: showWindow },
    {
      label: doorway?.active ? "Restart Gateway (agents wait)" : "Restart Gateway",
      click: () => void quitApp("restart"),
    },
    {
      label: "Restart All Backends",
      click: async () => {
        try { await request("/api/backends/restart-all", { method: "POST", body: "{}" }); }
        catch (error) { appendDesktopLog(`Restart failed: ${error.message}`); }
      },
    },
    { type: "separator" },
    // A dev run would register node_modules\electron\dist\electron.exe, which
    // Task Manager and Startup apps list as "Electron".
    app.isPackaged
      ? { label: "Launch at Login", type: "checkbox", checked: isOpenAtLogin(), click: (item) => setOpenAtLogin(item.checked) }
      : { label: "Launch at Login (packaged app only)", enabled: false },
    { type: "separator" },
    { label: "Quit", click: () => void quitApp() },
  ]));
}

// The window exists only while it is open. Closing it destroys it, so a
// dashboard nobody is looking at holds no renderer memory and does not poll
// the gateway (or every machine's Studio list) in the background.
function showWindow() {
  if (!windowAllowed || isQuitting) return;
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow({ showWhenReady: true });
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  mainWindow.flashFrame(false);
}

function createWindow({ showWhenReady }) {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 940,
    minHeight: 620,
    title: "Roblox Agent Gateway",
    backgroundColor: "#18191e",
    autoHideMenuBar: true,
    show: false,
    icon: assetPath("icon.ico"),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(`${windowOrigin}/`)) event.preventDefault();
  });
  mainWindow.webContents.on("did-fail-load", (_event, errorCode, _description, url, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || isQuitting || !url.startsWith(windowOrigin)) return;
    // A device waits for the hub (it may be restarting or asleep).
    setTimeout(async () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (device) await useHubOrigin(await pickHubOrigin());
      await ensureGateway();
      void mainWindow.loadURL(dashboardUrl());
    }, device ? 5000 : 1000);
  });
  const window = mainWindow;
  window.on("closed", () => { if (mainWindow === window) mainWindow = null; });
  window.once("ready-to-show", () => {
    if (showWhenReady && mainWindow === window) showWindow();
  });
  if (process.platform === "win32" && badge) window.setOverlayIcon(overlayIcon(badge.art || badge.kind), badge.text);
  void window.loadURL(dashboardUrl());
}

async function refreshTray() {
  if (!tray || isQuitting) return;
  let status = await readTrayStatus();
  if (!status && device) {
    tray.setImage(icons.critical());
    tray.setToolTip(`Roblox Agent Gateway - cannot reach the hub at ${device.hubOrigin}`.slice(0, 127));
    return;
  }
  if (!status) {
    tray.setImage(icons.off());
    tray.setToolTip("Roblox Agent Gateway - starting...");
    status = await ensureGateway();
    if (!status) return;
  }

  const enabled = status.backends.filter((backend) => backend.enabled);
  const connected = enabled.filter((backend) => backend.state === "connected");
  const connecting = enabled.filter((backend) => backend.state === "connecting");
  const state = enabled.length === 0
    ? "off"
    : connected.length === enabled.length
      ? "good"
      : connected.length > 0 || connecting.length > 0
        ? "warning"
        : "critical";
  const previous = approvalsWaiting;
  approvalsWaiting = approvalsFrom(status);
  const wasSignedOut = signedOut;
  signedOut = signInFrom(status);
  for (const machine of signedOut) if (!wasSignedOut.some((m) => m.machine === machine.machine)) announceSignIn(machine);
  const signInChanged = signedOut.map((m) => m.machine).join() !== wasSignedOut.map((m) => m.machine).join();
  showBadge(pickBadge({ approvals: approvalsWaiting, signIn: signedOut, doorwayPort: doorwayDown ? doorway.port : null }));
  tray.setImage(trayIcon(state, badge ? badge.art || badge.kind : null));
  const summary = status.backends.map((backend) => `${backend.name}: ${backend.state}`).join(", ");
  // The badge leads the tooltip: it is why the user is looking.
  tray.setToolTip(`Roblox Agent Gateway${badge ? ` - ${badge.text}` : ""}${summary ? ` - ${summary}` : ""}`.slice(0, 127));
  // The hub announces new requests itself; a device learns of them here.
  if (device && approvalsWaiting > previous) {
    announce({ title: `${plural(approvalsWaiting, "asset request")} waiting`, target: "Review it in Roblox Agent Gateway" });
  }
  if (previous !== approvalsWaiting || signInChanged) buildTrayMenu();
}

function createTray() {
  tray = new Tray(icons.off());
  tray.setToolTip("Roblox Agent Gateway - starting...");
  tray.on("click", showWindow);
  tray.on("double-click", showWindow);
  buildTrayMenu();
  void refreshTray();
  trayTimer = setInterval(() => {
    void refreshTray();
    if (doorwayWatch && !isQuitting) void doorwayWatch.check().catch((error) => appendDesktopLog(`Doorway check failed: ${error.message}`));
  }, 5000);
}

async function stopOwnedGateway(options) {
  if (!ownsGateway || !gatewayModule) return;
  try { await gatewayModule.shutdown(false, options); }
  catch (error) { appendDesktopLog(`Gateway shutdown failed: ${error.message}`); }
  ownsGateway = false;
}

// mode: "quit" closes everything, the doorway included. "restart" and "stop"
// leave the doorway holding requests for the next process; "restart" also
// starts that process.
async function quitApp(mode = "quit") {
  if (isQuitting) return;
  isQuitting = true;
  appendDesktopLog(`${mode} requested`);
  if (trayTimer) clearInterval(trayTimer);
  deviceClient?.stop();
  deviceUpdater?.stop();
  if (tray) tray.setToolTip(`Roblox Agent Gateway - ${mode === "quit" ? "quitting" : "restarting"}, finishing calls in progress...`);
  const keepDoorway = mode !== "quit" && doorway?.active;
  // Behind a doorway that stays up, the relay port stays published too.
  await stopOwnedGateway({ unpublish: !keepDoorway });
  if (mode === "quit" && doorway?.active) {
    if (!(await stopDoorway())) appendDesktopLog("The doorway did not confirm it stopped.");
  }
  if (mode === "restart") app.relaunch({ args: loginSettings().args });
  shutdownComplete = true;
  app.quit();
  // A quit that began outside the app (SIGTERM, macOS's "Quit & Reopen")
  // was cancelled by before-quit so this could drain first, and Electron then
  // ignores this app.quit(): the process stayed up for good. Everything is
  // finished by now, so leave anyway.
  setTimeout(() => app.exit(0), 3000);
}

// The device's RAG client runs inside this process. Its saved state
// (client.json) starts from device.json and keeps the routes the hub sends.
async function startDeviceClient() {
  const configDir = path.join(dataRoot, "client");
  const clientPath = path.join(configDir, "client.json");
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(clientPath, "utf8")); } catch {}
  if (saved.token !== device.token || saved.device !== device.device) {
    const routes = (device.routes || []).map((route) => ({ ...route, pinned: true }));
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(clientPath, JSON.stringify({ device: device.device, token: device.token, routes }, null, 2), { mode: 0o600 });
  }
  const client = await import(pathToFileURL(path.join(app.getAppPath(), "client", "rag-client.mjs")).href);
  deviceClient = client.startDevice({
    configDir,
    app: app.getVersion(),
    logger: (line) => appendDesktopLog(`[client] ${line}`),
    // The hub's Updates page: check for a release now instead of within 15
    // minutes. Answered before the check starts, since installing quits the app.
    methods: {
      ...(macAccess ? macAccess.methods() : {}),
      update: async () => {
        setTimeout(() => void deviceUpdater?.check(), 500);
        return { version: app.getVersion(), checking: Boolean(deviceUpdater) && app.isPackaged };
      },
    },
    onState: (next) => {
      const changed = next.state !== deviceState.state || next.route !== deviceState.route;
      deviceState = next;
      if (changed) buildTrayMenu();
    },
  });
}

// The hub's addresses, best first: those of the client's routes (the hub
// lists the LAN before Tailscale), then device.json's.
function hubOrigins() {
  let routes = device.routes || [];
  try { routes = JSON.parse(fs.readFileSync(path.join(dataRoot, "client", "client.json"), "utf8")).routes || routes; } catch {}
  const origins = routes.map((route) => {
    try { const url = new URL(route.url); return `${url.protocol === "wss:" ? "https:" : "http:"}//${url.host}`; } catch { return null; }
  });
  return [...new Set([...origins.filter(Boolean), device.hubOrigin])];
}

// The first of them that answers as this device's hub.
async function pickHubOrigin() {
  for (const origin of hubOrigins()) {
    try {
      const response = await fetch(`${origin}/api/devices`, { headers: { authorization: `Bearer ${device.token}` }, signal: AbortSignal.timeout(2500) });
      if (response.ok) return origin;
    } catch {}
  }
  return device.hubOrigin;
}

async function useHubOrigin(origin) {
  if (origin === windowOrigin) return false;
  appendDesktopLog(`Device mode: ${device.device} using the hub at ${origin}`);
  gatewayOrigin = windowOrigin = origin;
  return true;
}

async function startDevice() {
  dataRoot = app.getPath("userData");
  fs.mkdirSync(dataRoot, { recursive: true });
  if (macSigning) {
    // Before anything runs: an app still ad-hoc signed has itself signed with
    // this Mac's identity and comes back, so its permissions survive updates.
    const signing = await macSigning.ensureStableSignature({ app, dataRoot, log: (line) => appendDesktopLog(`[signing] ${line}`) });
    if (signing.restarting) { shutdownComplete = true; app.quit(); return; }
    macAccess = macAccessModule.createMacAccess({
      electron: { app, shell, systemPreferences, BrowserWindow, ipcMain },
      dataRoot,
      log: (line) => appendDesktopLog(`[mac] ${line}`),
      icon: assetPath("icon.png"),
      restart: () => quitApp("restart"),
    });
    let granted = null;
    macAccess.onStatus((next) => { if (next.allGranted !== granted) { granted = next.allGranted; buildTrayMenu(); } });
  }
  await useHubOrigin(await pickHubOrigin());
  // Every request to one of the hub's addresses carries this device's token.
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ["*://*/*"] }, (details, callback) => {
    if (hubOrigins().some((origin) => details.url.startsWith(`${origin}/`))) details.requestHeaders.Authorization = `Bearer ${device.token}`;
    callback({ requestHeaders: details.requestHeaders });
  });
  windowAllowed = true;
  if (!hiddenAtLaunch) createWindow({ showWhenReady: true });
  createTray();
  await startDeviceClient();
  // First start (and every start until both are on): the Permissions window.
  if (macAccess) void macAccess.checkAtStart().catch((error) => appendDesktopLog(`[mac] permissions check failed: ${error.message}`));
  // Move the window to a better address (back on the LAN) while nobody is
  // looking at it, so a reload never interrupts.
  setInterval(async () => {
    if (isQuitting || (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused())) return;
    if (await useHubOrigin(await pickHubOrigin())) void mainWindow?.loadURL(dashboardUrl());
  }, 2 * 60 * 1000);
  // New releases come through the hub (electron/updater.cjs).
  deviceUpdater = createUpdater({
    app,
    hubOrigin: () => gatewayOrigin,
    token: device.token,
    dataRoot,
    log: (line) => appendDesktopLog(`[update] ${line}`),
    quit: () => quitApp(),
    // A Mac signs each new version with its own identity before opening it.
    signApp: macSigning && app.isPackaged ? { script: macSigning.installSignScript(dataRoot), dir: macSigning.signingDir(dataRoot) } : null,
    onUpdate: ({ version }) => {
      if (Notification.isSupported()) new Notification({ title: "Roblox Agent Gateway is updating", body: `Installing ${version}; it restarts by itself.`, icon: assetPath("icon.png") }).show();
    },
  });
  deviceUpdater.start();
}

// macOS needs an application menu for copy and paste to work in the window.
function applicationMenu() {
  if (process.platform !== "darwin") return null;
  return Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" }]);
}

if (hasLock) {
  app.whenReady().then(async () => {
    app.setAppUserModelId("com.robloxagentgateway.app");
    Menu.setApplicationMenu(applicationMenu());
    // Asked to stop an instance that is not running: there is nothing to do.
    const flag = lifecycleFlag(process.argv);
    if (flag === "--stop" || flag === "--quit") { shutdownComplete = true; app.quit(); return; }
    if (device) { await startDevice(); return; }
    prepareDataRoot();
    doorway.active = await ensureDoorway();
    if (doorway.active) gatewayOrigin = `http://127.0.0.1:${doorway.gatewayPort}`;
    await ensureGateway();
    if (doorway.active) startDoorwayWatch((await doorwayHealth())?.pid ?? null);
    signDashboardRequests();
    windowAllowed = true;
    if (!hiddenAtLaunch) createWindow({ showWhenReady: true });
    createTray();
  }).catch((error) => {
    appendDesktopLog(`Desktop startup failed: ${error.stack || error.message}`);
    app.quit();
  });

  app.on("activate", showWindow);
  app.on("window-all-closed", () => {});
  app.on("before-quit", (event) => {
    if (shutdownComplete || isQuitting) return;
    event.preventDefault();
    void quitApp();
  });
}
