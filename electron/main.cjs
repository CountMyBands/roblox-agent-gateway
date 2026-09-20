const { app, BrowserWindow, Menu, Tray, nativeImage, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const hiddenAtLaunch = process.argv.includes("--hidden");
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
let gatewayOrigin = null;

if (!hasLock) {
  app.quit();
} else {
  app.on("second-instance", () => showWindow());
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
  gatewayOrigin = `http://127.0.0.1:${port}`;
}

async function request(pathname, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(`${gatewayOrigin}${pathname}`, {
      ...options,
      signal: controller.signal,
      headers: { "content-type": "application/json", ...(options.headers || {}) },
    });
    if (!response.ok) throw new Error(`Gateway returned HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function readStatus() {
  try { return await request("/api/status"); }
  catch { return null; }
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
  const existing = await readStatus();
  if (existing) return existing;
  if (startingGateway) return startingGateway;

  startingGateway = (async () => {
    const serverPath = path.join(app.getAppPath(), "server.js");
    appendDesktopLog(`Starting embedded gateway from ${serverPath}`);
    process.env.STUDIO_GATEWAY_DATA_DIR = dataRoot;
    process.env.STUDIO_GATEWAY_EMBEDDED = "1";
    gatewayModule = await import(pathToFileURL(serverPath).href);
    ownsGateway = true;
    return await waitForGateway();
  })();

  try { return await startingGateway; }
  finally { startingGateway = null; }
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

function trayIcon(name, fallbackColor) {
  const icon = nativeImage.createFromPath(assetPath(`status-${name}.png`));
  return icon.isEmpty() ? fallbackIcon(fallbackColor) : icon.resize({ width: 20, height: 20, quality: "best" });
}

const icons = {
  good: () => trayIcon("good", "#0ca30c"),
  warning: () => trayIcon("warning", "#fab219"),
  critical: () => trayIcon("critical", "#d03b3b"),
  off: () => trayIcon("off", "#898781"),
};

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

function buildTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open Studio MCP Gateway", click: showWindow },
    {
      label: "Restart All Backends",
      click: async () => {
        try { await request("/api/backends/restart-all", { method: "POST", body: "{}" }); }
        catch (error) { appendDesktopLog(`Restart failed: ${error.message}`); }
      },
    },
    { type: "separator" },
    { label: "Launch at Login", type: "checkbox", checked: isOpenAtLogin(), click: (item) => setOpenAtLogin(item.checked) },
    { type: "separator" },
    { label: "Quit", click: () => void quitApp() },
  ]));
}

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 940,
    minHeight: 620,
    title: "Studio MCP Gateway",
    backgroundColor: "#f4f3ef",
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
    if (!url.startsWith(`${gatewayOrigin}/`)) event.preventDefault();
  });
  mainWindow.webContents.on("did-fail-load", (_event, errorCode, _description, url, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || isQuitting || !url.startsWith(gatewayOrigin)) return;
    setTimeout(async () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      await ensureGateway();
      void mainWindow.loadURL(`${gatewayOrigin}/`);
    }, 1000);
  });
  mainWindow.on("close", (event) => {
    if (isQuitting) return;
    event.preventDefault();
    mainWindow.hide();
  });
  mainWindow.on("closed", () => { mainWindow = null; });
  mainWindow.once("ready-to-show", () => {
    if (!hiddenAtLaunch) showWindow();
  });
  void mainWindow.loadURL(`${gatewayOrigin}/`);
}

async function refreshTray() {
  if (!tray || isQuitting) return;
  let status = await readStatus();
  if (!status) {
    tray.setImage(icons.off());
    tray.setToolTip("Studio MCP Gateway - starting...");
    status = await ensureGateway();
    if (!status) return;
  }

  const enabled = status.backends.filter((backend) => backend.enabled);
  const connected = enabled.filter((backend) => backend.state === "connected");
  const connecting = enabled.filter((backend) => backend.state === "connecting");
  const icon = enabled.length === 0
    ? icons.off()
    : connected.length === enabled.length
      ? icons.good()
      : connected.length > 0 || connecting.length > 0
        ? icons.warning()
        : icons.critical();
  tray.setImage(icon);
  const summary = status.backends.map((backend) => `${backend.name}: ${backend.state}`).join(", ");
  tray.setToolTip(`Studio MCP Gateway${summary ? ` - ${summary}` : ""}`.slice(0, 127));
}

function createTray() {
  tray = new Tray(icons.off());
  tray.setToolTip("Studio MCP Gateway - starting...");
  tray.on("click", showWindow);
  tray.on("double-click", showWindow);
  buildTrayMenu();
  void refreshTray();
  trayTimer = setInterval(() => void refreshTray(), 5000);
}

async function stopOwnedGateway() {
  if (!ownsGateway || !gatewayModule) return;
  try { await gatewayModule.shutdown(false); }
  catch (error) { appendDesktopLog(`Gateway shutdown failed: ${error.message}`); }
  ownsGateway = false;
}

async function quitApp() {
  if (isQuitting) return;
  isQuitting = true;
  if (trayTimer) clearInterval(trayTimer);
  await stopOwnedGateway();
  shutdownComplete = true;
  app.quit();
}

if (hasLock) {
  app.whenReady().then(async () => {
    app.setAppUserModelId("com.studiomcp.gateway");
    Menu.setApplicationMenu(null);
    prepareDataRoot();
    await ensureGateway();
    createWindow();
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
