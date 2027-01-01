// The desktop app shell (app/shell.js) driven with a fake Electron and fake
// deps: no window opens, nothing listens, no process starts, and the data
// folder is a temp folder. Covers the hub and device start, the doorway and
// its watchdog alert, the quit order, Start at login and the approval
// notification.
import './temp.mjs';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import https from 'node:https';
import path from 'node:path';
import tls from 'node:tls';
import { createShell, thisPc, lifecycleFlag, refusedForProtocol, pairingHubUrl, pairingCode, pairingFailure, releaseBuildFileOf } from '../app/shell.js';
import { releaseRequestsFolder } from '../src/machines/releaseBuild.js';
import { doorwayPorts } from '../app/doorwayControl.js';
import { DATA_FOLDER_NAME, DATA_MACHINES_FILE } from '../src/constants/data.js';
import { APP_ID, APP_STARTUP_GATEWAY_WAIT_MS, APP_MAIN_STALL_CHECK_MS, APP_MAIN_STALL_LOG_MS, APP_MAIN_STALL_STEP_MIN_MS, APP_RUN_RECORD_ALIVE_MS, APP_RUN_RECORD_FILE } from '../src/constants/app.js';
import { createStallWatch } from '../app/stallWatch.js';
import { timed } from '../src/core/blockingSteps.js';
import { APP_DESKTOP_LOG_FILE, APP_DESKTOP_LOG_KEEP, APP_DESKTOP_LOG_MAX_MB, APP_ERRORS_TO_ACTIVITY_PER_MINUTE, APP_REOPEN_WINDOW_FILE, APP_REOPEN_WINDOW_WITHIN_MS, APP_WINDOW_CONSOLE_ERRORS_PER_MINUTE, APP_WINDOW_RELOAD_AFTER_FAIL_MS } from '../src/constants/app.js';
import { NETWORK_GATEWAY_DRAIN_MS } from '../src/constants/network.js';
import { DEVICES_APP_RELOAD_AFTER_FAIL_MS, DEVICES_APP_REPICK_MS, DEVICES_CLIENT_PAIRING_SECRET_NAME } from '../src/constants/devices.js';

/** The words of a page the app draws itself (a data: URL), or '' for any other address. @param {string} url */
const pageText = (url) => (String(url).startsWith('data:text/html') ? decodeURIComponent(String(url).slice(String(url).indexOf(',') + 1)).replace(/<[^>]*>/g, ' ') : '');
import { makeSelfSignedCert } from '../src/tls/hubCert.js';
import { routeOrigin } from '../src/devices/routes.js';

/** The fake device link comes up on a route (as the real client's onState says it): the window follows its origin. */
const linkUp = (o, origin, route = 'manual') => o.onState?.({ state: 'connected', route, machine: 'laptop', origin });

const TOKEN = 'fake/admin+token';
const tick = () => new Promise((resolve) => setImmediate(resolve));
const tempDirs = [];
after(() => { for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true }); });

function fakeElectron({ isPackaged = false, lock = true, launchedHidden = false } = {}) {
  const calls = [];
  const notes = [];
  const windows = [];
  const appEvents = new EventEmitter();
  // ipcMain.handle, as Electron: one handler per channel, called with (event, ...args).
  const ipcMain = { handlers: new Map(), handle(name, fn) { assert.ok(!this.handlers.has(name), `a second handler for ${name}`); this.handlers.set(name, fn); } };
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-v3-shell-'));
  tempDirs.push(appData);
  const app = {
    isPackaged,
    getPath: (name) => { assert.equal(name, 'appData'); return appData; },
    setPath: (name, value) => calls.push(['setPath', name, value]),
    getAppPath: () => '/app',
    disableHardwareAcceleration: () => calls.push(['noGpu']),
    requestSingleInstanceLock: () => lock,
    on: (event, fn) => appEvents.on(event, fn),
    setAppUserModelId: (id) => calls.push(['appId', id]),
    quit: () => calls.push(['quit']),
    exit: () => calls.push(['exit']),
    relaunch: (o) => calls.push(['relaunch', o]),
    setLoginItemSettings: (o) => calls.push(['loginItem', o]),
  };
  class BrowserWindow {
    constructor(options) {
      this.options = options; this.urls = []; this.flashed = []; this.events = new EventEmitter(); this.focused = false;
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: () => {} });
      windows.push(this);
    }
    on(e, fn) { this.events.on(e, fn); }
    once(e, fn) { this.events.once(e, fn); }
    loadURL(url) { this.urls.push(url); return Promise.resolve(); }
    loadFile(file) { this.files = [...(this.files ?? []), file]; return Promise.resolve(); }
    close() { this.destroyed = true; this.events.emit('closed'); }
    isDestroyed() { return Boolean(this.destroyed); }
    isMinimized() { return false; }
    // launchedHidden: like Windows for a process started with windowsHide, the first show() leaves the window hidden.
    isVisible() { return launchedHidden ? Boolean(this.visible) : true; }
    isFocused() { return this.focused; }
    show() { this.shows = (this.shows ?? 0) + 1; if (!launchedHidden || this.shows > 1) this.visible = true; }
    focus() {} hide() {} restore() {}
    flashFrame(on) { this.flashed.push(on); }
    setOverlayIcon(_icon, text) { calls.push(['overlay', text]); }
  }
  class Notification {
    static isSupported() { return true; }
    constructor(o) { notes.push(o); }
    on() {} show() {}
  }
  class Tray {
    constructor() { this.tips = []; this.menus = []; }
    setToolTip(t) { this.tips.push(t); }
    setContextMenu(m) { this.menus.push(m); }
    setImage() {}
    on() {}
  }
  const image = { isEmpty: () => false, resize() { return this; } };
  const electron = {
    app, BrowserWindow, Notification, Tray, ipcMain,
    Menu: { setApplicationMenu: () => {}, buildFromTemplate: (t) => t },
    nativeImage: { createFromPath: () => image, createFromDataURL: () => image },
    shell: { openExternal: () => {} },
    safeStorage: { fake: true },
  };
  return { electron, calls, notes, windows, appEvents, appData, dataDir: path.join(appData, DATA_FOLDER_NAME) };
}

function fakeTimers() {
  const intervals = [];
  return {
    intervals,
    setInterval: (fn, ms) => { const t = { fn, ms }; intervals.push(t); return t; },
    clearInterval: (t) => { t.cleared = true; },
    setTimeout: () => ({ unref() {} }),
  };
}

function fakeGateway({ launchAtLogin = false, values = {} } = {}) {
  const order = [];
  const events = new EventEmitter();
  const activity = { entries: [], event(e) { this.entries.push(e); } };
  const gw = {
    order, activity, stored: [],
    server: { port: 0 },
    adminToken: () => TOKEN,
    router: {
      mode: 'full', hub: () => 'win',
      backends: new Map([['win', { id: 'win', label: 'This PC', enabled: true, state: 'connected', restart: async () => {} }]]),
    },
    rules: { get: (id) => (Object.hasOwn(values, id) ? values[id] : id === 'app.launchAtLogin' ? launchAtLogin : undefined) },
    store: { set: (o) => { gw.stored.push(o); launchAtLogin = o.value; } },
    features: {
      uploads: { api: { events, list: () => ({ needsYou: 0 }) } },
      signIn: { watch: { signedOut: () => [] } },
      rojo: { shutdown: async (o) => { order.push(['rojo.shutdown', o]); } },
    },
    close: async (o) => { order.push(['close', o]); },
  };
  return gw;
}

function fakeDoorway({ active = true } = {}) {
  const d = {
    active, alive: true, stops: 0, ensures: 0, respawnOk: true,
    control: null,
  };
  d.make = ({ ports }) => {
    d.control = {
      ports,
      ensure: async () => { d.ensures++; return d.ensures === 1 ? d.active : d.respawnOk; },
      health: async () => (d.alive ? { ok: true } : null),
      stop: async () => { d.stops++; return true; },
    };
    return d.control;
  };
  return d;
}

function hubDeps({ gw, doorway }) {
  const seen = { gatewayOptions: null, releases: [] };
  return {
    seen,
    deps: {
      createSecretStore: () => ({ get: async () => null }),
      createRegistry: () => ({ get: (id) => (id === 'network.port' ? 4747 : undefined) }),
      RuleStore: class {},
      doorwayControl: doorway.make,
      createReleases: () => ({ start: () => seen.releases.push('start'), stop: () => seen.releases.push('stop') }),
      loadMachines: (file) => JSON.parse(fs.readFileSync(file, 'utf8')).machines,
      resolveDevicePort: () => 0,
      run: async () => ({ code: 0, stdout: '', stderr: '' }),
      createGateway: async (o, shell) => {
        seen.gatewayOptions = o; seen.shell = shell;
        gw.server.port = o.port;
        return gw;
      },
    },
  };
}

/** A first start is the hub only with --hub (DEVICES_APP_FIRST_START_PAIRS). @param {string[]} argv */
const asHub = (argv) => [...argv, '--hub'];

/** The trays an app makes, for what their menus and tooltips said. @param {ReturnType<typeof fakeElectron>} e */
function watchTrays(e) {
  const trays = [];
  const { Tray } = e.electron;
  e.electron.Tray = class extends Tray { constructor() { super(); trays.push(this); } };
  return trays;
}

async function startHub({ active = true, platform = 'win32', isPackaged = false, launchAtLogin = false, values = {}, argv = [], proc = null, dialog = null } = {}) {
  const e = fakeElectron({ isPackaged });
  if (dialog) e.electron.dialog = dialog;
  const gw = fakeGateway({ launchAtLogin, values });
  const doorway = fakeDoorway({ active });
  const { deps, seen } = hubDeps({ gw, doorway });
  const timers = fakeTimers();
  const shell = createShell({ electron: e.electron, deps, argv: asHub(argv), platform, assetsDir: '/assets', version: '3.0.0-test', env: {}, timers, proc });
  assert.equal(shell.prepare(), true);
  await shell.start();
  await tick();
  return { e, gw, doorway, seen, timers, shell, ports: doorwayPorts(4747) };
}

const logOf = (e) => { try { return fs.readFileSync(path.join(e.dataDir, APP_DESKTOP_LOG_FILE), 'utf8'); } catch { return ''; } };

test('thisPc and lifecycle flags', () => {
  assert.equal(thisPc('win32', 'Office-PC.lan').id, 'office_pc', 'named after the computer, its id made from that name');
  assert.equal(thisPc('win32', 'Office-PC.lan').label, 'Office-PC');
  assert.equal(thisPc('darwin').transport.kind, 'local');
  assert.equal(thisPc('linux'), null);
  assert.equal(lifecycleFlag(['x', '--restart']), '--restart');
  assert.equal(lifecycleFlag(['x']), null);
});

test('prepare: v3 data folder, single instance; a second copy quits', () => {
  const e = fakeElectron({ lock: false });
  const shell = createShell({ electron: e.electron, deps: {}, argv: [], platform: 'win32', assetsDir: '/a', version: 'x', timers: fakeTimers() });
  assert.equal(shell.prepare(), false);
  assert.deepEqual(e.calls.find((c) => c[0] === 'setPath'), ['setPath', 'userData', e.dataDir]);
  assert.ok(e.calls.some((c) => c[0] === 'quit'));
});

test('--quit with no app running closes the doorway it left (the rollback finds 4747 free); --stop leaves it; none answering, nothing stopped', async () => {
  for (const [argv, alive, stops] of [[['app', '--quit'], true, 1], [['app', '--stop'], true, 0], [['app', '--quit'], false, 0]]) {
    const e = fakeElectron();
    const doorway = fakeDoorway();
    doorway.alive = alive;
    const { deps } = hubDeps({ gw: fakeGateway(), doorway });
    const shell = createShell({ electron: e.electron, deps, argv, platform: 'win32', assetsDir: '/a', version: 'x', env: {}, timers: fakeTimers() });
    assert.equal(shell.prepare(), true);
    await shell.start();
    assert.equal(doorway.stops, stops, `${argv[1]} with the doorway ${alive ? 'up' : 'gone'}`);
    assert.ok(e.calls.some((c) => c[0] === 'quit'), 'and the copy quits');
    if (stops) assert.match(logOf(e), /closed the doorway it left/);
  }
});

test('APP_UNCAUGHT_LOGGED: an error nothing caught goes to desktop.log with its stack, never to a blocking error box', () => {
  const e = fakeElectron();
  const proc = new EventEmitter();
  const shell = createShell({ electron: e.electron, deps: {}, argv: [], platform: 'darwin', assetsDir: '/a', version: 'x', timers: fakeTimers(), proc });
  assert.equal(shell.prepare(), true);
  assert.equal(proc.listenerCount('uncaughtException'), 1, 'a listener is what stops Electron opening its own modal box');
  proc.emit('uncaughtException', new Error('device link broke'));
  proc.emit('unhandledRejection', 'plain reason');
  assert.match(logOf(e), /Uncaught error \(logged, no dialog; the app keeps running\): Error: device link broke\n\s+at /);
  assert.match(logOf(e), /Unhandled rejection \(logged, no dialog; the app keeps running\): plain reason/);
  // A failed window load quotes its URL, which carries the device token (2026-12-08: a device's desktop.log had it).
  proc.emit('unhandledRejection', new Error("ERR_ABORTED (-3) loading 'https://192.168.0.2:4760/#device=0123abcdef'"));
  assert.match(logOf(e), /loading 'https:\/\/192\.168\.0\.2:4760\/#device=\[hidden\]'/);
  assert.doesNotMatch(logOf(e), /0123abcdef/, 'the token never reaches desktop.log');
});

test('APP_ERRORS_TO_ACTIVITY: an error that quotes a dashboard URL reaches Activity without its token', async () => {
  const proc = new EventEmitter();
  const { gw } = await startHub({ proc });
  proc.emit('unhandledRejection', new Error("loading 'https://hub:4760/#admin=feedface99'"));
  const messages = gw.activity.entries.filter((x) => x.type === 'app-error').map((x) => x.message);
  assert.ok(messages.some((m) => m.includes('#admin=[hidden]')), messages.join(' | '));
  assert.ok(!messages.some((m) => m.includes('feedface99')), 'the token never reaches Activity');
});

test('APP_ERRORS_TO_ACTIVITY: errors before and after the gateway is up reach Activity; helper deaths and box text are logged; a flood is capped', async () => {
  const proc = new EventEmitter();
  const shown = [];
  const dialog = { showErrorBox: (title, content) => shown.push([title, content]), showMessageBox: async (o) => { shown.push([o.title, o.message]); return { response: 0 }; } };
  const { e, gw } = await startHub({ proc, dialog });
  const errors = () => gw.activity.entries.filter((x) => x.type === 'app-error');
  proc.emit('uncaughtException', new Error('TimeoutError: The operation was aborted due to timeout'));
  assert.match(errors()[0].message, /^The app hit an error: Uncaught error \(logged, no dialog; the app keeps running\): Error: TimeoutError/);  e.appEvents.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed', exitCode: 11 });
  e.appEvents.emit('child-process-gone', {}, { type: 'Utility', name: 'Network Service', reason: 'clean-exit', exitCode: 0 });
  assert.match(logOf(e), /App helper process gone: GPU \(crashed, exit code 11\)/);
  assert.doesNotMatch(logOf(e), /Network Service/, 'a clean exit is not an error');
  e.electron.dialog.showErrorBox('A JavaScript error occurred in the main process', 'Uncaught Exception: boom');
  await e.electron.dialog.showMessageBox({ title: 'Update', message: 'Restart now?' });
  assert.deepEqual(shown.map((x) => x[0]), ['A JavaScript error occurred in the main process', 'Update'], 'the real box still opens');
  assert.match(logOf(e), /The app showed a box: A JavaScript error occurred in the main process \/ Uncaught Exception: boom/);
  assert.equal(errors().length, 4);
  for (let i = 0; i < APP_ERRORS_TO_ACTIVITY_PER_MINUTE * 2; i++) proc.emit('unhandledRejection', `again ${i}`);
  assert.equal(errors().length, APP_ERRORS_TO_ACTIVITY_PER_MINUTE, 'at most the cap a minute in Activity');
  assert.match(logOf(e), new RegExp(`again ${APP_ERRORS_TO_ACTIVITY_PER_MINUTE * 2 - 1}`), 'desktop.log keeps every one');
});

test('desktop.log rolls over at APP_DESKTOP_LOG_MAX_MB, keeping APP_DESKTOP_LOG_KEEP old files', () => {
  const e = fakeElectron();
  const proc = new EventEmitter();
  const shell = createShell({ electron: e.electron, deps: {}, argv: [], platform: 'darwin', assetsDir: '/a', version: 'x', timers: fakeTimers(), proc });
  assert.equal(shell.prepare(), true);
  const file = path.join(e.dataDir, APP_DESKTOP_LOG_FILE);
  for (let n = 1; n <= APP_DESKTOP_LOG_KEEP; n++) fs.writeFileSync(`${file}.${n}`, `old ${n}`);
  fs.writeFileSync(file, 'x'.repeat(APP_DESKTOP_LOG_MAX_MB * 1024 * 1024));
  proc.emit('unhandledRejection', 'after the roll');
  assert.match(fs.readFileSync(file, 'utf8'), /^\[[^\]]+\] Unhandled rejection .*after the roll\n$/);
  assert.equal(fs.statSync(`${file}.1`).size, APP_DESKTOP_LOG_MAX_MB * 1024 * 1024);
  assert.equal(fs.readFileSync(`${file}.2`, 'utf8'), 'old 1');
  assert.equal(fs.readFileSync(`${file}.${APP_DESKTOP_LOG_KEEP}`, 'utf8'), `old ${APP_DESKTOP_LOG_KEEP - 1}`);
  assert.ok(!fs.existsSync(`${file}.${APP_DESKTOP_LOG_KEEP + 1}`), 'the oldest went');
});

test('hub start behind the doorway: seeded machines file, gateway on the inner port, window on #admin', async () => {
  const { e, seen, shell, ports, timers } = await startHub();
  const machines = JSON.parse(fs.readFileSync(path.join(e.dataDir, DATA_MACHINES_FILE), 'utf8')).machines;
  assert.deepEqual(machines.map((m) => m.id), [thisPc('win32').id], 'seeded with this PC');
  assert.equal(seen.gatewayOptions.port, ports.gateway);
  assert.equal(seen.gatewayOptions.deps.features.transfer.relayListenPort, ports.relayUpstream);
  assert.equal(seen.gatewayOptions.deps.safeStorage, e.electron.safeStorage, 'the OS keychain is Electron safeStorage');
  assert.equal(typeof seen.shell.desktop, 'function');
  assert.equal(e.windows.length, 1);
  assert.equal(e.windows[0].urls[0], `http://127.0.0.1:${ports.public}/#admin=${encodeURIComponent(TOKEN)}`);
  assert.equal(shell.state.mode, 'hub');
  assert.equal(shell.state.doorwayActive, true);
  assert.deepEqual(seen.releases, ['start']);
  assert.ok(timers.intervals.length >= 2, 'tray and watchdog timers');
  assert.ok(!logOf(e).includes(TOKEN) && !logOf(e).includes(encodeURIComponent(TOKEN)), 'the token is never logged');
  assert.ok(e.calls.some((c) => c[0] === 'appId'));
});

test('hub start without a doorway: the gateway takes the public port, no relay override, no watchdog', async () => {
  const { e, seen, ports, shell } = await startHub({ active: false });
  assert.equal(seen.gatewayOptions.port, ports.public);
  assert.equal(seen.gatewayOptions.deps.features.transfer, undefined);
  assert.equal(e.windows[0].urls[0].startsWith(`http://127.0.0.1:${ports.public}/#admin=`), true);
  assert.equal(await shell.checkDoorway(), null, 'no watchdog');
});

test('a window whose first show is swallowed by a hidden launcher is shown again, so the next update still notes it open', async () => {
  const e = fakeElectron({ launchedHidden: true });
  const { deps } = hubDeps({ gw: fakeGateway(), doorway: fakeDoorway() });
  const shell = createShell({ electron: e.electron, deps, argv: asHub([]), platform: 'win32', assetsDir: '/assets', version: '3.0.0-test', env: {}, timers: fakeTimers() });
  assert.equal(shell.prepare(), true);
  await shell.start();
  await tick();
  const win = e.windows[0];
  win.events.emit('ready-to-show');
  assert.equal(win.shows, 2);
  assert.equal(win.isVisible(), true);
  assert.match(logOf(e), /did not show on the first try/);
  await shell.quit('stop');
  assert.ok(fs.existsSync(path.join(e.dataDir, APP_REOPEN_WINDOW_FILE)), 'noted as open for the next app');
});

test('--hidden starts without a window', async () => {
  const { e } = await startHub({ argv: ['--hidden'] });
  assert.equal(e.windows.length, 0);
});

test('an update stopping the app with its window open opens the window again in the next app, even with --hidden (APP_REOPEN_WINDOW_WITHIN_MS)', async () => {
  const { e, shell } = await startHub();
  assert.equal(e.windows.length, 1);
  await shell.quit('stop');
  const note = path.join(e.dataDir, APP_REOPEN_WINDOW_FILE);
  assert.ok(fs.existsSync(note), 'the stopping app noted its open window');

  // The next app, started hidden by npm run update, in the same data folder.
  const next = fakeElectron();
  fs.mkdirSync(next.dataDir, { recursive: true });
  fs.copyFileSync(note, path.join(next.dataDir, APP_REOPEN_WINDOW_FILE));
  const { deps } = hubDeps({ gw: fakeGateway(), doorway: fakeDoorway() });
  const shell2 = createShell({ electron: next.electron, deps, argv: asHub(['--hidden']), platform: 'win32', assetsDir: '/assets', version: '3.0.0-test', env: {}, timers: fakeTimers() });
  assert.equal(shell2.prepare(), true);
  await shell2.start();
  await tick();
  assert.equal(next.windows.length, 1, 'shown again');
  assert.equal(fs.existsSync(path.join(next.dataDir, APP_REOPEN_WINDOW_FILE)), false, 'the note is used up');

  // A plain quit, or a note too old, leaves --hidden hidden.
  const old = fakeElectron();
  fs.mkdirSync(old.dataDir, { recursive: true });
  fs.writeFileSync(path.join(old.dataDir, APP_REOPEN_WINDOW_FILE), JSON.stringify({ at: Date.now() - APP_REOPEN_WINDOW_WITHIN_MS - 1 }));
  const shell3 = createShell({ electron: old.electron, deps: hubDeps({ gw: fakeGateway(), doorway: fakeDoorway() }).deps, argv: asHub(['--hidden']), platform: 'win32', assetsDir: '/assets', version: '3.0.0-test', env: {}, timers: fakeTimers() });
  assert.equal(shell3.prepare(), true);
  await shell3.start();
  await tick();
  assert.equal(old.windows.length, 0);
});

test('APP_RUN_RECORD: a run killed from outside is named at the next start (desktop.log and Activity); a stop says who asked; an exit keeps its code', async () => {
  const e = fakeElectron();
  /** A start in the same data folder as `e`. @param {EventEmitter|null} [proc] */
  const startIn = async (proc = null) => {
    const gw = fakeGateway();
    const timers = fakeTimers();
    const shell = createShell({ electron: e.electron, deps: hubDeps({ gw, doorway: fakeDoorway() }).deps, argv: asHub(['--hidden']), platform: 'win32', assetsDir: '/assets', version: '3.0.0-test', env: {}, timers, proc });
    assert.equal(shell.prepare(), true);
    await shell.start();
    await tick();
    return { gw, timers, shell };
  };
  const record = () => JSON.parse(fs.readFileSync(path.join(e.dataDir, APP_RUN_RECORD_FILE), 'utf8'));
  const appErrors = (gw) => gw.activity.entries.filter((x) => x.type === 'app-error').map((x) => x.message);

  const first = await startIn();
  assert.equal(record().pid, process.pid);
  assert.equal(record().mode, 'hub');
  assert.ok(!record().stopped);
  assert.doesNotMatch(logOf(e), /ended without stopping/, 'a first start has nothing to say');
  const alive = first.timers.intervals.find((t) => t.ms === APP_RUN_RECORD_ALIVE_MS);
  assert.ok(alive, 'the sign of life runs every APP_RUN_RECORD_ALIVE_MS');
  const startedAt = record().startedAt;
  alive.fn();
  assert.equal(record().startedAt, startedAt);
  assert.equal(typeof record().memory.rssMb, 'number', 'the memory goes with each sign of life');

  // The first app is killed (nothing runs in it again): the next start says so, here and in Activity.
  const second = await startIn();
  assert.match(logOf(e), new RegExp(`The app before this one \\(pid ${process.pid}, 3\\.0\\.0-test, started ${startedAt.replace(/\./g, '\\.')}\\) ended without stopping\\. Its last sign of life was at `));
  assert.match(logOf(e), /something outside it ended the process/);
  assert.ok(appErrors(second.gw).some((m) => /ended without stopping/.test(m)), appErrors(second.gw).join(' | '));

  // A stop npm run update asks for: who asked is in desktop.log and the record, and the next start says nothing.
  await second.shell.quit('stop', { by: 'a second start of the app (--stop)' });
  assert.match(logOf(e), /stop requested by a second start of the app \(--stop\)/);
  assert.deepEqual({ how: record().stopped.how, by: record().stopped.by }, { how: 'stop', by: 'a second start of the app (--stop)' });
  const proc = new EventEmitter();
  const third = await startIn(proc);
  assert.deepEqual(appErrors(third.gw).filter((m) => /app before this one/.test(m)), [], 'a stopped run is not reported');

  // The process exits by itself (no quitApp): its code is kept, and the next start names it.
  proc.emit('exit', 3);
  assert.equal(record().exited.code, 3);
  assert.match(logOf(e), /the app's process is exiting \(code 3\)/);
  const fourth = await startIn();
  assert.ok(appErrors(fourth.gw).some((m) => /exited by itself with code 3/.test(m)), appErrors(fourth.gw).join(' | '));
});

test('APP_RUN_RECORD ready: a hub start that finished marks readyAt (npm run update waits for it); one that failed never does', async () => {
  const { e } = await startHub();
  const record = () => JSON.parse(fs.readFileSync(path.join(e.dataDir, APP_RUN_RECORD_FILE), 'utf8'));
  assert.equal(typeof record().readyAt, 'string');

  const failed = fakeElectron();
  const { deps } = hubDeps({ gw: fakeGateway(), doorway: fakeDoorway() });
  deps.createGateway = async () => { throw new Error('the gateway did not start within 15000 ms'); };
  const shell = createShell({ electron: failed.electron, deps, argv: asHub(['--hidden']), platform: 'win32', assetsDir: '/assets', version: '3.0.0-test', env: {}, timers: fakeTimers() });
  assert.equal(shell.prepare(), true);
  await shell.start();
  const rec = JSON.parse(fs.readFileSync(path.join(failed.dataDir, APP_RUN_RECORD_FILE), 'utf8'));
  assert.equal(rec.readyAt, undefined, 'a failed start is never marked ready');
  assert.match(logOf(failed), /Desktop startup failed: Error: the gateway did not start within 15000 ms/);
});

test('APP_STARTUP_LIMIT_TO_LISTENING: the start limit counts until the gateway takes calls; after that the start finishes as it goes, and before it the limit still fails the start', async () => {
  /** A start whose limit timer the test fires, with a gateway that listens (or not) and finishes when told. */
  const begin = ({ listens }) => {
    const e = fakeElectron();
    const gw = fakeGateway();
    const { deps } = hubDeps({ gw, doorway: fakeDoorway() });
    /** @type {() => void} */
    let finish = () => {};
    deps.createGateway = async (o, shell) => {
      gw.server.port = o.port;
      if (listens) shell.onListening?.(o.port);
      await new Promise((resolve) => { finish = () => resolve(undefined); });
      return gw;
    };
    /** @type {{fn: () => void, ms: number, cleared?: boolean}[]} */
    const timeouts = [];
    const timers = { ...fakeTimers(), setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false, unref() {} }; timeouts.push(t); return t; }, clearTimeout: (t) => { if (t) t.cleared = true; } };
    const shell = createShell({ electron: e.electron, deps, argv: asHub(['--hidden']), platform: 'win32', assetsDir: '/assets', version: '3.0.0-test', env: {}, timers });
    assert.equal(shell.prepare(), true);
    const starting = shell.start();
    const record = () => JSON.parse(fs.readFileSync(path.join(e.dataDir, APP_RUN_RECORD_FILE), 'utf8'));
    return { e, starting, timeouts, finish: () => finish(), record };
  };
  const limitOf = (/** @type {*[]} */ timeouts) => timeouts.find((t) => t.ms === APP_STARTUP_GATEWAY_WAIT_MS);

  // Listening, then the limit falls due while the device port opens: the app stays and finishes its start.
  const late = begin({ listens: true });
  await tick(); await tick();
  const timer = limitOf(late.timeouts);
  assert.ok(timer, 'the start limit was set');
  assert.equal(timer.cleared, true, 'cleared once the gateway took calls');
  late.finish();
  await late.starting;
  assert.doesNotMatch(logOf(late.e), /Desktop startup failed/);
  assert.equal(typeof late.record().readyAt, 'string', 'the start finished');

  // Never listening: the limit fails the start as before.
  const stuck = begin({ listens: false });
  await tick(); await tick();
  limitOf(stuck.timeouts).fn();
  await stuck.starting;
  assert.match(logOf(stuck.e), /Desktop startup failed: Error: the gateway did not start within 15000 ms/);
  assert.equal(stuck.record().readyAt, undefined);
});

test("the window's console errors and a crashed renderer go to desktop.log, tokens cut out and capped a minute (APP_WINDOW_CONSOLE_ERRORS_PER_MINUTE)", async () => {
  const { e } = await startHub();
  const wc = e.windows[0].webContents;
  wc.emit('console-message', { level: 'error', message: 'TypeError: x is undefined at #admin=SECRETVALUE1', lineNumber: 12, sourceId: 'http://127.0.0.1:4747/views/uploads.js?v=1#admin=SECRETVALUE2' });
  wc.emit('console-message', { level: 'warning', message: 'just a warning' });
  wc.emit('console-message', {}, 3, 'legacy error Bearer SECRETVALUE3', 4, 'http://127.0.0.1:4747/app.js');
  wc.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 5 });
  let log = logOf(e);
  assert.match(log, /window console error: TypeError: x is undefined at #admin=\[hidden\] \(http:\/\/127\.0\.0\.1:4747\/views\/uploads\.js:12\)/);
  assert.match(log, /window console error: legacy error Bearer \[hidden\] \(http:\/\/127\.0\.0\.1:4747\/app\.js:4\)/);
  assert.match(log, /window renderer gone: crashed \(exit code 5\)/);
  assert.doesNotMatch(log, /SECRETVALUE|just a warning/);
  for (let i = 0; i < APP_WINDOW_CONSOLE_ERRORS_PER_MINUTE + 5; i++) wc.emit('console-message', { level: 'error', message: `loop ${i}` });
  log = logOf(e);
  assert.equal((log.match(/window console error/g) ?? []).length, APP_WINDOW_CONSOLE_ERRORS_PER_MINUTE, 'capped within the minute');
});

test('APP_MAIN_STALL_LOG_MS (Alex, 2026-12-06: "the gateway just froze ... and it also lost its icon"): a late timer is a busy main process, logged with what Activity said meanwhile', async () => {
  // The watch itself: on time, nothing; a stretch at or past the limit, its length and start.
  let t = 1000;
  const stalls = [];
  const w = createStallWatch({ now: () => t, everyMs: 500, logAfterMs: 2000, onStall: (ms, at) => stalls.push([ms, at]) });
  t += 500; w.tick();
  t += 2400; w.tick();
  t += 2600; w.tick();
  assert.deepEqual(stalls, [[2100, 4400]], '1.9 s late is under the limit; 2.1 s late is logged, from when it began');

  // What the thread used during that stretch alone, not since the start.
  let used = { cpuMs: 900, faults: 50 };
  const during = [];
  const u = createStallWatch({ now: () => t, everyMs: 500, logAfterMs: 2000, used: () => used, onStall: (_ms, _at, d) => during.push(d) });
  used = { cpuMs: 1000, faults: 60 }; t += 500; u.tick();
  used = { cpuMs: 1300, faults: 9060 }; t += 5000; u.tick();
  assert.deepEqual(during, [{ cpuMs: 300, faults: 9000 }]);

  // In the app: desktop.log and Activity get one line naming the Activity lines logged during it (never the agents' calls).
  const { e, gw, timers } = await startHub();
  const watch = timers.intervals.find((x) => x.ms === APP_MAIN_STALL_CHECK_MS);
  assert.ok(watch, 'the stall watch runs');
  const realNow = Date.now;
  const late = realNow() + APP_MAIN_STALL_CHECK_MS + APP_MAIN_STALL_LOG_MS + 1500;
  gw.activity.list = () => [
    { kind: 'event', type: 'call', at: new Date(late - 1000).toISOString(), message: 'run_playtest' },
    { kind: 'event', type: 'test-copy', at: new Date(late - 1000).toISOString(), message: 'downloaded place 1 (28352461 bytes, Open Cloud key)' },
  ];
  try {
    Date.now = () => late - 1000;
    timed('writing launches.json', () => { const until = performance.now() + APP_MAIN_STALL_STEP_MIN_MS + 20; while (performance.now() < until); });
    timed('writing quick.json', () => {});
    Date.now = () => late;
    watch.fn();
  } finally { Date.now = realNow; }
  await new Promise((resolve) => { setImmediate(resolve); });
  const log = logOf(e);
  assert.match(log, /The app's main process was busy for [34]\.\d s from \S+: the window could not repaint or take clicks, and agents' calls waited\. Its thread computed for \d+\.\d s of it \(clearing memory took \d+\.\d s\) and \d+ memory pages were fetched\. It waited for: writing launches\.json 0\.\d s\. Logged meanwhile: downloaded place 1 \(28352461 bytes, Open Cloud key\)/);
  assert.doesNotMatch(log, /Logged meanwhile: run_playtest/);
  const said = gw.activity.entries.filter((x) => /main process was busy/.test(x.message));
  assert.deepEqual(said.map((x) => x.type), ['app-busy'], 'a slow moment, never an app error');
});

test("a quit from outside the app names the system it runs on, never Windows on a Mac", async () => {
  for (const [platform, by, never] of /** @type {const} */ ([['darwin', /quit requested by macOS/, /Windows/], ['win32', /quit requested by the system or another program/, /macOS/]])) {
    const { e } = await startHub({ platform });
    let held = false;
    e.appEvents.emit('before-quit', { preventDefault: () => { held = true; } });
    await tick(); await tick();
    assert.equal(held, true, 'calls in progress finish first');
    const line = logOf(e).split(/\r?\n/).find((l) => /quit requested by/.test(l)) ?? '';
    assert.match(line, by);
    assert.doesNotMatch(line, never);
  }
});

test('opened at login on a Mac (macOS drops --hidden from a login item): no window, and one opened by hand has its window', async () => {
  for (const [wasOpenedAtLogin, windows] of /** @type {const} */ ([[true, 0], [false, 1]])) {
    const e = fakeElectron();
    e.electron.app.getLoginItemSettings = () => ({ openAtLogin: true, wasOpenedAtLogin });
    const { deps } = hubDeps({ gw: fakeGateway(), doorway: fakeDoorway() });
    const shell = createShell({ electron: e.electron, deps, argv: asHub([]), platform: 'darwin', assetsDir: '/assets', version: '3.0.0-test', env: {}, timers: fakeTimers() });
    shell.prepare();
    await shell.start();
    assert.equal(e.windows.length, windows);
  }
});

/** A Mac's signing and Mac access (macSigning.js, macAccess.js), faked: what was asked of them, in order. */
function fakeMac({ restarting = false } = {}) {
  const did = [];
  return {
    did,
    mac: {
      signing: { ensureStableSignature: async () => { did.push('signing'); return { restarting }; }, installSignScript: () => '/d/sign.sh', signingDir: () => '/d' },
      access: {
        createMacAccess: () => ({
          lastStatus: { allGranted: false }, onStatus: () => {}, checkAtStart: async () => { did.push('checkAtStart'); },
          setFocusGuard: (on) => did.push(['focusGuard', on]), showPermissions: () => did.push('showPermissions'),
          capture: async (params) => { did.push(['capture', params]); return { ok: true }; },
        }),
      },
    },
  };
}

test('a Mac as the hub: signed first, its permissions checked, the focus guard set, Permissions in the tray and screenshots of itself', async () => {
  const start = async (/** @type {ReturnType<typeof fakeMac>} */ m) => {
    const e = fakeElectron();
    const trays = watchTrays(e);
    const { deps, seen } = hubDeps({ gw: fakeGateway({ values: { 'capture.focusGuard': false } }), doorway: fakeDoorway() });
    const shell = createShell({ electron: e.electron, deps: { ...deps, mac: m.mac }, argv: asHub(['--hidden']), platform: 'darwin', assetsDir: '/assets', version: '3.0.0-test', env: {}, timers: fakeTimers() });
    shell.prepare();
    await shell.start();
    await tick();
    return { e, trays, seen, shell };
  };
  const on = fakeMac();
  const { trays, seen, shell } = await start(on);
  assert.deepEqual(on.did.slice(0, 2), ['signing', 'checkAtStart']);
  await shell.syncLaunchAtLogin();
  assert.ok(on.did.some((d) => Array.isArray(d) && d[0] === 'focusGuard' && d[1] === false), 'capture.focusGuard for this Mac');
  const item = trays[0].menus.at(-1).find((i) => /^Permissions/.test(i.label ?? ''));
  assert.equal(item.label, 'Permissions… (needs you)');
  item.click();
  assert.equal(on.did.at(-1), 'showPermissions');
  assert.deepEqual(await seen.gatewayOptions.deps.features.devices.hubCapture({ display: true }), { ok: true });
  assert.deepEqual(on.did.at(-1), ['capture', { display: true }]);

  // An app that has itself signed quits before any gateway starts.
  const resign = await start(fakeMac({ restarting: true }));
  assert.equal(resign.seen.gatewayOptions, null);
  assert.ok(resign.e.calls.some((c) => c[0] === 'quit'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(resign.e.dataDir, APP_RUN_RECORD_FILE), 'utf8')).stopped.how, 'restart', 'on purpose: an update does not take it for an app that did not start');
});

test('a v2 data folder (config.json) is refused and the app quits', async () => {
  const e = fakeElectron();
  const { deps } = hubDeps({ gw: fakeGateway(), doorway: fakeDoorway() });
  const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'win32', assetsDir: '/a', version: 'x', timers: fakeTimers() });
  shell.prepare();
  fs.writeFileSync(path.join(e.dataDir, 'config.json'), '{}');
  await shell.start();
  assert.ok(e.calls.some((c) => c[0] === 'quit'));
  assert.match(logOf(e), /v2 data folder/);
});

test('doorway down and not coming back: dashboard alert, badge, notification, window on the gateway port; back when it answers', async () => {
  const { e, doorway, shell, ports } = await startHub();
  doorway.alive = false;
  doorway.respawnOk = false;
  const snap = await shell.checkDoorway();
  assert.equal(snap.state, 'failed');
  await tick();
  const alert = shell.state.desktop;
  assert.equal(alert.doorway.state, 'failed');
  assert.equal(alert.doorway.port, ports.public);
  assert.ok(e.notes.some((n) => /can't reach the gateway/.test(n.title)));
  assert.equal(e.windows[0].urls.at(-1), `http://127.0.0.1:${ports.gateway}/#admin=${encodeURIComponent(TOKEN)}`, 'the window moved to the gateway port');
  await shell.refreshTray();
  assert.equal(shell.state.badge?.art, 'signin', 'the doorway badge');
  assert.ok(e.calls.some((c) => c[0] === 'overlay'), 'the taskbar overlay is set');

  doorway.alive = true;
  const back = await shell.checkDoorway();
  assert.equal(back.state, 'up');
  assert.equal(shell.state.desktop, null);
  assert.equal(e.windows[0].urls.at(-1), `http://127.0.0.1:${ports.public}/#admin=${encodeURIComponent(TOKEN)}`);
});

test('quit: Rojo stops, the gateway closes as a quit with the drain, then the doorway stops', async () => {
  const { e, gw, doorway, shell } = await startHub();
  await shell.quit('quit');
  assert.deepEqual(gw.order, [['rojo.shutdown', { quit: true }], ['close', { quitting: true, drainMs: NETWORK_GATEWAY_DRAIN_MS }]]);
  assert.equal(doorway.stops, 1);
  assert.ok(e.calls.some((c) => c[0] === 'quit'));
  assert.ok(!e.calls.some((c) => c[0] === 'relaunch'));
});

test('restart: Rojo and the doorway stay up for the next process, which is relaunched', async () => {
  const { e, gw, doorway, shell } = await startHub();
  await shell.quit('restart');
  assert.deepEqual(gw.order, [['close', { quitting: false, drainMs: NETWORK_GATEWAY_DRAIN_MS }]]);
  assert.equal(doorway.stops, 0);
  assert.ok(e.calls.some((c) => c[0] === 'relaunch'));
});

test('restart without a doorway is a full quit for the gateway (nobody holds the port)', async () => {
  const { gw, shell } = await startHub({ active: false });
  await shell.quit('restart');
  assert.deepEqual(gw.order.map((x) => x[0]), ['rojo.shutdown', 'close']);
  assert.equal(gw.order[1][1].quitting, true);
});

test('a second start with --quit quits the running copy', async () => {
  const { e, gw } = await startHub();
  e.appEvents.emit('second-instance', {}, ['app', '--quit']);
  await tick(); await tick();
  assert.ok(gw.order.some((x) => x[0] === 'close'));
});

test('Start at login follows app.launchAtLogin, only for the installed app', async () => {
  const dev = await startHub({ launchAtLogin: true, isPackaged: false });
  await dev.shell.syncLaunchAtLogin();
  assert.ok(!dev.e.calls.some((c) => c[0] === 'loginItem'), 'a dev run never registers itself');
  assert.equal(dev.shell.state.wantLogin, true);

  const installed = await startHub({ launchAtLogin: true, isPackaged: true });
  await installed.shell.syncLaunchAtLogin();
  const items = installed.e.calls.filter((c) => c[0] === 'loginItem');
  assert.equal(items.length, 1, 'set once, not on every refresh');
  assert.equal(items[0][1].openAtLogin, true);
  installed.gw.store.set({ rule: 'app.launchAtLogin', scope: 'machine', target: 'win', value: false, by: 'test' });
  await installed.shell.syncLaunchAtLogin();
  assert.equal(installed.e.calls.filter((c) => c[0] === 'loginItem').at(-1)[1].openAtLogin, false);
});

test('Start Menu shortcut: the installed Windows app keeps it on its own exe with its id, never recreates a deleted one; dev runs and the Mac leave it alone', async () => {
  const lnkOf = (e) => path.join(e.appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Roblox Agent Gateway.lnk');
  const boot = async ({ platform = 'win32', isPackaged = true, existing = null } = {}) => {
    const e = fakeElectron({ isPackaged });
    const writes = [];
    e.electron.shell.readShortcutLink = (file) => { assert.equal(file, lnkOf(e)); return existing; };
    e.electron.shell.writeShortcutLink = (file, how, o) => { writes.push([file, how, o]); return true; };
    if (existing) { fs.mkdirSync(path.dirname(lnkOf(e)), { recursive: true }); fs.writeFileSync(lnkOf(e), 'lnk'); }
    const gw = fakeGateway();
    const { deps } = hubDeps({ gw, doorway: fakeDoorway({ active: true }) });
    const shell = createShell({ electron: e.electron, deps, argv: asHub([]), platform, assetsDir: '/assets', version: '3.0.0-test', env: {}, timers: fakeTimers() });
    assert.equal(shell.prepare(), true);
    await shell.start();
    await tick();
    return { e, writes };
  };

  // The blank taskbar icon: the shortcut carried the app's id but targeted a deleted side build.
  const stale = await boot({ existing: { target: 'C:\\x\\dist\\win-unpacked-1b6f485\\Roblox Agent Gateway.exe', icon: '', appUserModelId: APP_ID } });
  assert.equal(stale.writes.length, 1);
  const [file, how, o] = stale.writes[0];
  assert.equal(file, lnkOf(stale.e));
  assert.equal(how, 'replace');
  assert.deepEqual([o.target, o.icon, o.iconIndex, o.appUserModelId, o.cwd], [process.execPath, process.execPath, 0, APP_ID, path.dirname(process.execPath)]);
  assert.match(logOf(stale.e), /Start Menu shortcut pointed at .*win-unpacked-1b6f485.*; now /);

  const missing = await boot();
  assert.equal(missing.writes.length, 0, 'a shortcut the user deleted is never made again');

  const right = await boot({ existing: { target: process.execPath.toUpperCase(), icon: process.execPath, appUserModelId: APP_ID } });
  assert.equal(right.writes.length, 0, 'a shortcut already on this exe is left as it is');

  const wrongId = await boot({ existing: { target: process.execPath, icon: process.execPath, appUserModelId: 'com.studiomcp.gateway' } });
  assert.equal(wrongId.writes.length, 1);

  assert.equal((await boot({ isPackaged: false })).writes.length, 0, 'a dev run never writes it');
  assert.equal((await boot({ platform: 'darwin' })).writes.length, 0);
});

test('a new approval request: notification (silent when sound is off) and the taskbar flashes', async () => {
  const { e, gw } = await startHub();
  gw.features.uploads.api.events.emit('request', { request: { title: 'Sword mesh' }, notify: { sound: false, bringToFront: false } });
  await tick();
  const note = e.notes.find((n) => n.title === 'Approval needed');
  assert.ok(note);
  assert.equal(note.silent, true);
  assert.match(note.body, /Sword mesh/);
  assert.deepEqual(e.windows[0].flashed, [true]);
  gw.features.uploads.api.events.emit('request', { request: { title: 'Loud' }, notify: { sound: true } });
  assert.equal(e.notes.at(-1).silent, false);
});

test('app.notify.approval off for this machine: no notification for a new request, the taskbar still flashes', async () => {
  const { e, gw, shell } = await startHub({ values: { 'app.notify.approval': false } });
  await shell.syncLaunchAtLogin();
  gw.features.uploads.api.events.emit('request', { request: { title: 'Sword mesh' }, notify: { sound: true, bringToFront: false } });
  await tick();
  assert.equal(e.notes.some((n) => n.title === 'Approval needed'), false);
  assert.deepEqual(e.windows[0].flashed, [true]);
});

test('app.window.quitWhenClosed: closing the last window leaves the app in the tray; on for this machine, it quits (read when the window closes; the user, 2026-12-08)', async () => {
  const values = {};
  const { e, gw } = await startHub({ values });
  e.appEvents.emit('window-all-closed');
  await tick(); await tick();
  assert.ok(!gw.order.some((x) => x[0] === 'close'), 'off (the default): still running');
  values['app.window.quitWhenClosed'] = true;
  e.appEvents.emit('window-all-closed');
  await tick(); await tick(); await tick();
  assert.ok(gw.order.some((x) => x[0] === 'close'), 'on: quits');
});

test('devices.updates.autoInstall on a device: read from the hub at each check; off, the tray says an update is ready and installs it when picked; app.window.quitWhenClosed comes from the hub too (the user, 2026-12-08)', async () => {
  const e = fakeElectron();
  const trays = [];
  const BaseTray = e.electron.Tray;
  e.electron.Tray = class extends BaseTray { constructor() { super(); trays.push(this); } };
  const pairing = { hubUrl: 'http://hub.test:4760', machine: 'laptop', token: 'fake-device-token', routes: [] };
  const own = { 'devices.updates.autoInstall': false, 'app.window.quitWhenClosed': false };
  /** @type {*} */
  let given = null;
  const checks = [];
  const timers = steppedTimers();
  const deps = {
    createSecretStore: () => ({ get: async (name) => (name === DEVICES_CLIENT_PAIRING_SECRET_NAME ? JSON.stringify(pairing) : null) }),
    run: async () => ({ code: 0 }),
    startDevice: async (o) => { linkUp(o, 'http://hub.test:4760'); return { client: { pair: async () => ({}) }, stop: async () => {} }; },
    createPlaceHost: () => ({}),
    createUpdater: (o) => { given = o; return { start: () => {}, stop: () => {}, check: async (c) => { checks.push(c ?? {}); return null; } }; },
    fetch: async (url) => {
      if (url.includes('/api/settings?machine=laptop')) return { ok: true, json: async () => ({ rules: Object.entries(own).map(([id, value]) => ({ id, machines: { laptop: { value } } })) }) };
      if (url.includes('/api/tray')) return { ok: true, json: async () => ({ machines: [], approvals: 0, signIn: [] }) };
      return { ok: url.endsWith('/api/connect') };
    },
  };
  const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'win32', assetsDir: '/a', version: '3.0.0-test', timers });
  shell.prepare();
  await shell.start();
  await tick(); await tick();
  assert.equal(await given.autoInstall(), false, "this machine's setting, from the hub");
  own['devices.updates.autoInstall'] = true;
  assert.equal(await given.autoInstall(), true, 'read again at the next check');
  await shell.refreshTray();
  const menu = () => trays.at(-1).menus.at(-1);
  const item = (label) => menu().find((i) => String(i.label ?? '').startsWith(label));
  assert.ok(item('Check for Updates'), 'nothing ready yet');
  given.onAvailable({ version: '3.0.8', waiting: true });
  assert.ok(item('Install Update 3.0.8 now (it waits for playtests here)'));
  given.onAvailable({ version: '3.0.9' });
  assert.ok(item('Install Update 3.0.9'), 'the tray says an update is ready');
  assert.ok(!item('Check for Updates'));
  item('Install Update 3.0.9').click();
  await timers.runAll();
  assert.deepEqual(checks.at(-1), { install: true }, 'the pick installs it');
  // Closing the window: off keeps it in the tray; on for this machine (read from the hub), it quits.
  e.appEvents.emit('window-all-closed');
  await tick();
  assert.doesNotMatch(logOf(e), /quit requested/);
  own['app.window.quitWhenClosed'] = true;
  await shell.syncLaunchAtLogin();
  e.appEvents.emit('window-all-closed');
  await tick(); await tick(); await tick();
  assert.match(logOf(e), /quit requested/);
  await timers.runAll();
});

test('a device reads its notification switches again right before one would show, so turning one off counts at once (the user 2026-12-24)', async () => {
  const e = fakeElectron();
  const pairing = { hubUrl: 'http://hub.test:4760', machine: 'laptop', token: 'fake-device-token', routes: [] };
  /** @type {Record<string, boolean>} */
  const own = { 'app.notify.approval': true, 'app.notify.signIn': true };
  const status = { machines: [], approvals: 0, signIn: /** @type {*[]} */ ([]) };
  const timers = steppedTimers();
  const deps = {
    ...deviceDeps({ secrets: { get: async (/** @type {string} */ name) => (name === DEVICES_CLIENT_PAIRING_SECRET_NAME ? JSON.stringify(pairing) : null) }, started: [] }),
    fetch: async (/** @type {string} */ url) => {
      if (url.includes('/api/settings?machine=laptop')) return { ok: true, json: async () => ({ rules: Object.entries(own).map(([id, value]) => ({ id, machines: { laptop: { value } } })) }) };
      if (url.includes('/api/tray')) return { ok: true, json: async () => ({ ...status }) };
      return { ok: url.endsWith('/api/connect') };
    },
  };
  const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'win32', assetsDir: '/a', version: '3.0.0-test', timers });
  shell.prepare();
  await shell.start();
  await tick(); await tick();
  await shell.refreshTray();
  const said = (/** @type {RegExp} */ re) => e.notes.filter((n) => re.test(n.title)).length;
  own['app.notify.approval'] = false; own['app.notify.signIn'] = false;
  status.approvals = 1; status.signIn = [{ machine: 'igloo' }];
  await shell.refreshTray();
  assert.deepEqual([said(/Approval needed/), said(/Sign in needed/)], [0, 0], 'off since the last read: nothing shows');
  own['app.notify.approval'] = true; own['app.notify.signIn'] = true;
  status.approvals = 2; status.signIn = [{ machine: 'igloo' }, { machine: 'harbor' }];
  await shell.refreshTray();
  assert.deepEqual([said(/Approval needed/), said(/Sign in needed/)], [1, 1], 'on again: they show');
  await timers.runAll();
});

test('a serious failure notifies the user once, on the hub and on a device; app.notify.failure off says nothing, and turning it on again does not bring the old ones back', async () => {
  const failure = (/** @type {string} */ id) => ({ id, title: 'Out of memory', text: `${id} ran out of memory. Close Studios.` });
  /** @type {*[]} */
  let failures = [];
  const values = {};
  const hub = await startHub({ values });
  hub.gw.features.problems = { failures: () => failures };
  const said = (/** @type {*} */ e) => e.notes.filter((/** @type {*} */ n) => n.title === 'Out of memory').map((/** @type {*} */ n) => n.body);
  await hub.shell.refreshTray();
  failures = [failure('igloo')];
  await hub.shell.refreshTray(); await hub.shell.refreshTray();
  assert.deepEqual(said(hub.e), ['igloo ran out of memory. Close Studios.'], 'once, not at every look');
  values['app.notify.failure'] = false;
  failures = [failure('harbor'), ...failures];
  await hub.shell.refreshTray();
  values['app.notify.failure'] = true;
  await hub.shell.syncLaunchAtLogin(); await hub.shell.refreshTray();
  assert.equal(said(hub.e).length, 1);

  const e = fakeElectron();
  const pairing = { hubUrl: 'http://hub.test:4760', machine: 'laptop', token: 'fake-device-token', routes: [] };
  const own = { 'app.notify.failure': true };
  const timers = steppedTimers();
  const deps = {
    ...deviceDeps({ secrets: { get: async (/** @type {string} */ name) => (name === DEVICES_CLIENT_PAIRING_SECRET_NAME ? JSON.stringify(pairing) : null) }, started: [] }),
    fetch: async (/** @type {string} */ url) => {
      if (url.includes('/api/settings?machine=laptop')) return { ok: true, json: async () => ({ rules: Object.entries(own).map(([id, value]) => ({ id, machines: { laptop: { value } } })) }) };
      if (url.includes('/api/tray')) return { ok: true, json: async () => ({ machines: [], approvals: 0, signIn: [], failures }) };
      return { ok: url.endsWith('/api/connect') };
    },
  };
  const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'win32', assetsDir: '/a', version: '3.0.0-test', timers });
  shell.prepare();
  await shell.start();
  await tick(); await tick();
  await shell.refreshTray();
  assert.deepEqual(said(e), [], 'there before this machine joined');
  failures = [failure('orchard'), ...failures];
  await shell.refreshTray(); await shell.refreshTray();
  assert.equal(said(e).length, 1);
  own['app.notify.failure'] = false;
  failures = [failure('win'), ...failures];
  await shell.refreshTray();
  assert.equal(said(e).length, 1, 'off since the last read');
  await timers.runAll();
});

test('an overloaded machine is told of once, again only after it was seen fine, and never with its switch off', async () => {
  const e = fakeElectron();
  const pairing = { hubUrl: 'http://hub.test:4760', machine: 'laptop', token: 'fake-device-token', routes: [] };
  const own = { 'app.notify.overload': true };
  /** @type {*[]} */
  let loads = [];
  const over = (/** @type {string|null} */ what) => { loads = [{ machine: 'igloo', label: 'Igloo', overloaded: what }]; };
  const timers = steppedTimers();
  const deps = {
    ...deviceDeps({ secrets: { get: async (/** @type {string} */ name) => (name === DEVICES_CLIENT_PAIRING_SECRET_NAME ? JSON.stringify(pairing) : null) }, started: [] }),
    fetch: async (/** @type {string} */ url) => {
      if (url.includes('/api/settings?machine=laptop')) return { ok: true, json: async () => ({ rules: Object.entries(own).map(([id, value]) => ({ id, machines: { laptop: { value } } })) }) };
      if (url.includes('/api/tray')) return { ok: true, json: async () => ({ machines: [], approvals: 0, signIn: [], loads }) };
      return { ok: url.endsWith('/api/connect') };
    },
  };
  const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'win32', assetsDir: '/a', version: '3.0.0-test', timers });
  shell.prepare();
  await shell.start();
  await tick(); await tick();
  const said = () => e.notes.filter((/** @type {*} */ n) => /overloaded/.test(n.title)).map((/** @type {*} */ n) => [n.title, n.body]);
  over(null); await shell.refreshTray();
  assert.deepEqual(said(), []);
  over('memory 97%'); await shell.refreshTray(); await shell.refreshTray();
  assert.deepEqual(said(), [['Igloo is overloaded', 'Memory 97%']]);
  loads = []; await shell.refreshTray(); // it stopped answering
  over('memory 98%'); await shell.refreshTray();
  assert.equal(said().length, 1, 'not seen fine in between');
  over(null); await shell.refreshTray();
  over('processor 99%'); await shell.refreshTray();
  assert.equal(said().length, 2);
  own['app.notify.overload'] = false;
  over(null); await shell.refreshTray();
  over('processor 99%'); await shell.refreshTray();
  assert.equal(said().length, 2, 'off since the last read');
  await timers.runAll();
});

test('the hub marks as serious: running out of memory while it runs, and a run before that ended by itself, not one that went with a sign-out', async () => {
  const proc = new EventEmitter();
  const { gw } = await startHub({ proc });
  const serious = (/** @type {*} */ g) => g.activity.entries.filter((/** @type {*} */ x) => x.serious).map((/** @type {*} */ x) => x.serious);
  proc.emit('uncaughtException', new Error('device link broke'));
  assert.deepEqual(serious(gw), []);
  proc.emit('uncaughtException', new RangeError('Failed to allocate memory'));
  proc.emit('unhandledRejection', new RangeError('Failed to allocate memory'));
  const [first, second] = serious(gw);
  assert.equal(first.kind, 'memory');
  assert.equal(first.id, second.id, 'one run, one failure');

  const alive = Date.now() - 60_000;
  for (const [signedIn, kinds] of /** @type {[number, string[]][]} */ ([[alive - 3_600_000, ['ended']], [alive + 30_000, []]])) {
    const e = fakeElectron();
    fs.mkdirSync(e.dataDir, { recursive: true });
    fs.writeFileSync(path.join(e.dataDir, APP_RUN_RECORD_FILE), JSON.stringify({ pid: 1, version: '3.0.0', mode: 'hub', startedAt: new Date(alive - 60_000).toISOString(), aliveAt: new Date(alive).toISOString() }));
    const next = fakeGateway();
    const { deps } = hubDeps({ gw: next, doorway: fakeDoorway() });
    deps.run = async () => ({ code: 0, stdout: `${new Date(signedIn).toISOString()}\r\n`, stderr: '' });
    const shell = createShell({ electron: e.electron, deps, argv: asHub([]), platform: 'win32', assetsDir: '/a', version: 'x', env: {}, timers: fakeTimers() });
    shell.prepare();
    await shell.start();
    await tick();
    assert.ok(next.activity.entries.some((x) => /ended without stopping/.test(x.message)), 'Activity says it either way');
    assert.deepEqual(serious(next).map((s) => s.kind), kinds);
  }
});

test('a device that loses its hub drops the badge and the old alerts from its tray; back, they return without a second notification', async () => {
  const e = fakeElectron();
  const trays = watchTrays(e);
  const pairing = { hubUrl: 'http://hub.test:4760', machine: 'laptop', token: 'fake-device-token', routes: [] };
  let answers = true;
  const deps = {
    ...deviceDeps({ secrets: { get: async (/** @type {string} */ name) => (name === DEVICES_CLIENT_PAIRING_SECRET_NAME ? JSON.stringify(pairing) : null) }, started: [] }),
    fetch: async (/** @type {string} */ url) => {
      if (!answers) throw new Error('fetch failed');
      if (url.includes('/api/tray')) return { ok: true, json: async () => ({ machines: [], approvals: 2, signIn: [{ machine: 'igloo' }] }) };
      return { ok: false };
    },
  };
  const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'win32', assetsDir: '/a', version: '3.0.0-test', timers: fakeTimers() });
  shell.prepare();
  await shell.start();
  await tick(); await tick();
  await shell.refreshTray();
  const labels = () => trays[0].menus.at(-1).map((/** @type {*} */ i) => i.label).filter(Boolean);
  const overlay = () => e.calls.filter((c) => c[0] === 'overlay').at(-1)[1];
  assert.ok(labels().includes('2 uploads waiting for you') && labels().some((l) => /Sign in needed/.test(l)));
  assert.match(overlay(), /Sign in needed/);
  const told = e.notes.length;

  answers = false;
  await shell.refreshTray();
  assert.ok(!labels().some((l) => /Sign in needed|uploads? waiting/i.test(l)), `nothing said about what waits there: ${labels()}`);
  assert.equal(overlay(), '');
  assert.match(trays[0].tips.at(-1), /cannot reach the hub/);

  answers = true;
  await shell.refreshTray();
  assert.ok(labels().includes('2 uploads waiting for you') && labels().some((l) => /Sign in needed/.test(l)));
  assert.match(overlay(), /Sign in needed/);
  assert.equal(e.notes.length, told, 'nothing is announced twice');
});

test('a sign-out is announced once by its machine\'s name, not again when that machine\'s link drops and comes back; signed in and out again, it is', async () => {
  const e = fakeElectron();
  const pairing = { hubUrl: 'http://hub.test:4760', machine: 'laptop', token: 'fake-device-token', routes: [] };
  const out = [{ machine: 'igloo', label: 'Igloo PC' }];
  let now = { state: 'connected', signIn: out };
  const deps = {
    ...deviceDeps({ secrets: { get: async (/** @type {string} */ name) => (name === DEVICES_CLIENT_PAIRING_SECRET_NAME ? JSON.stringify(pairing) : null) }, started: [] }),
    fetch: async (/** @type {string} */ url) => (url.includes('/api/tray')
      ? { ok: true, json: async () => ({ machines: [{ name: 'igloo', label: 'Igloo PC', enabled: true, state: now.state }], approvals: 0, signIn: now.signIn }) }
      : { ok: false }),
  };
  const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'win32', assetsDir: '/a', version: '3.0.0-test', timers: fakeTimers() });
  shell.prepare();
  await shell.start();
  await tick(); await tick();
  const said = () => e.notes.filter((n) => /Sign in needed/.test(n.title));
  const look = async (/** @type {string} */ state, /** @type {*[]} */ signIn) => { now = { state, signIn }; await shell.refreshTray(); return said().length; };
  assert.equal(await look('connected', out), 1);
  assert.match(said()[0].body, /Studio on Igloo PC is signed out/);
  assert.equal(await look('down', []), 1);
  assert.equal(await look('connected', out), 1, 'the same sign-out, back with its link');
  assert.equal(await look('connected', []), 1);
  assert.equal(await look('connected', out), 2, 'signed in between: a new sign-out');
});

/** Timers whose timeouts run only when the test says so. */
function steppedTimers() {
  const pending = [];
  return {
    pending, intervals: [],
    setInterval: (fn, ms) => ({ fn, ms }),
    clearInterval: () => {},
    setTimeout: (fn, ms) => { pending.push({ fn, ms }); return { unref() {} }; },
    async runAll() { const due = pending.splice(0); for (const t of due) t.fn(); await tick(); await tick(); await tick(); },
  };
}

/** A paired machine's secret store whose keychain won't open (as on the Mac 2026-12-05) until `open()`. */
function lockedStore(pairing) {
  let locked = true;
  return {
    open: () => { locked = false; },
    store: {
      has: async (name) => name === DEVICES_CLIENT_PAIRING_SECRET_NAME,
      get: async (name) => {
        if (locked) throw new Error('The OS keychain is not available to this process');
        return name === DEVICES_CLIENT_PAIRING_SECRET_NAME ? JSON.stringify(pairing) : null;
      },
    },
  };
}

function deviceDeps({ secrets, started }) {
  return {
    createSecretStore: () => secrets,
    run: async () => ({ code: 0 }),
    startDevice: async (o) => { started.push(o); linkUp(o, 'http://hub.test:4760'); return { client: { pair: async () => ({}) }, stop: async () => {} }; },
    createPlaceHost: () => ({}),
    createUpdater: () => ({ start: () => started.push('updater'), stop: () => {}, check: async () => {} }),
    fetch: async () => ({ ok: false }),
    // Starting a hub here is the bug: these fail the test.
    createGateway: async () => { throw new Error('a paired machine started as a hub'); },
  };
}

test('a paired machine whose keychain will not open never starts as a hub: it waits as a device, says so, and starts once the pairing reads', async () => {
  const e = fakeElectron();
  const pairing = { hubUrl: 'http://hub.test:4760', machine: 'agent', token: 'fake-device-token' };
  const { store, open } = lockedStore(pairing);
  const started = [];
  const timers = steppedTimers();
  fs.mkdirSync(e.dataDir, { recursive: true });
  // What the rogue start left behind: a machines file of its own. A paired machine ignores it.
  const rogue = JSON.stringify({ machines: [{ id: 'mac' }] });
  fs.writeFileSync(path.join(e.dataDir, DATA_MACHINES_FILE), rogue);
  const shell = createShell({ electron: e.electron, deps: deviceDeps({ secrets: store, started }), argv: [], platform: 'darwin', assetsDir: '/a', version: '3.0.0-test', timers });
  shell.prepare();
  const running = shell.start();
  await tick(); await tick(); await tick();
  assert.equal(shell.state.mode, 'device', 'a device, never the hub');
  assert.equal(started.length, 0, 'the device side waits for the pairing');
  assert.match(e.windows[0].urls[0], /^data:text\/html/, 'the window shows the message from the app itself');
  assert.match(decodeURIComponent(e.windows[0].urls[0]), /Allow keychain access/);
  assert.ok(e.notes.some((n) => /Allow keychain access/.test(n.body)), 'one notification says what to do');
  assert.ok(e.calls.some((c) => c[0] === 'quit') === false, 'it keeps running');
  assert.equal(fs.readFileSync(path.join(e.dataDir, DATA_MACHINES_FILE), 'utf8'), rogue, 'the machines file is left as it was, and ignored');
  assert.match(logOf(e), /runs as a device; the machines\.json in its data folder is ignored/);
  assert.match(logOf(e), /waiting for keychain access, never starting as a hub/);
  assert.ok(!logOf(e).includes(pairing.token));

  await timers.runAll();
  assert.equal(started.length, 0, 'still locked: still waiting');
  open();
  await timers.runAll();
  await running;
  assert.equal(started.length >= 1 && typeof started[0] === 'object', true, 'the device side starts once the pairing can be read');
  assert.equal(e.windows.length, 1, 'the same window moves to the hub dashboard');
  assert.equal(e.windows[0].urls.at(-1), `http://hub.test:4760/#device=${encodeURIComponent(pairing.token)}`);
  await shell.quit('quit');
});

test('device mode over the LAN to a hub that speaks TLS: https only, its requests and its window pinned to the hub certificate (DEVICES_LINK_TLS)', async () => {
  const e = fakeElectron();
  let verify = null;
  e.electron.session = { defaultSession: { setCertificateVerifyProc: (fn) => { verify = fn; } } };
  const cert = makeSelfSignedCert();
  // The hub: a TLS server with its certificate, on loopback; the app reaches it as hub.test:4760.
  const seen = [];
  const server = https.createServer({ key: cert.key, cert: cert.cert }, (req, res) => {
    seen.push([req.url, req.headers.authorization]);
    res.writeHead(req.url === '/api/connect' ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ machines: [], approvals: 0, signIn: [] }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const pairing = { hubUrl: 'http://hub.test:4760', machine: 'laptop', token: 'fake-device-token', routes: [], hubPin: cert.pin };
    const plain = [];
    const deps = {
      createSecretStore: () => ({ has: async () => true, get: async (name) => (name === DEVICES_CLIENT_PAIRING_SECRET_NAME ? JSON.stringify(pairing) : null) }),
      run: async () => ({ code: 0 }),
      // The link is on the LAN route: its origin (routes.js) is https, the hub's port taking only TLS there.
      startDevice: async (o) => { linkUp(o, routeOrigin('ws://hub.test:4760/devices', pairing), 'lan'); return { client: { pair: async () => ({}) }, stop: async () => {} }; },
      createPlaceHost: () => ({}),
      createUpdater: (o) => { deps.updaterFetch = o.fetch; return { start: () => {}, stop: () => {}, check: async () => {} }; },
      fetch: async (url) => { plain.push(String(url)); return { ok: false }; },
      tlsConnect: (o) => tls.connect({ ...o, host: '127.0.0.1', port, servername: undefined }),
    };
    const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'win32', assetsDir: '/a', version: '3.0.0-test', timers: fakeTimers() });
    shell.prepare();
    await shell.start();
    await tick(); await tick();
    assert.equal(shell.state.gatewayOrigin, 'https://hub.test:4760', 'the LAN address over TLS');
    assert.equal(e.windows[0].urls[0], `https://hub.test:4760/#device=${encodeURIComponent(pairing.token)}`);
    await shell.refreshTray();
    assert.deepEqual(seen[0], ['/api/tray', `Bearer ${pairing.token}`], 'the token went over the pinned TLS connection');
    assert.deepEqual(plain, [], 'nothing to the hub in the clear');
    assert.equal(deps.updaterFetch !== undefined, true, 'the updater fetches through the same pinned path');
    // The window: the hub's certificate is trusted by its pin, another one refused, other hosts left to Chromium.
    const answer = (request) => new Promise((resolve) => verify(request, resolve));
    assert.equal(await answer({ hostname: 'hub.test', certificate: { data: cert.cert } }), 0);
    assert.equal(await answer({ hostname: 'hub.test', certificate: { data: makeSelfSignedCert().cert } }), -2);
    assert.equal(await answer({ hostname: 'example.com', certificate: { data: makeSelfSignedCert().cert } }), -3);
    await shell.quit('quit');
  } finally { await new Promise((r) => server.close(r)); }
});

test('device mode: a pairing starts the device side and opens the hub dashboard at #device=', async () => {
  const e = fakeElectron();
  const pairing = { hubUrl: 'http://hub.test:4760', machine: 'laptop', token: 'fake-device-token', routes: [{ kind: 'lan', url: 'http://lan.test:4760' }] };
  const fetched = [];
  const started = [];
  const deps = {
    createSecretStore: () => ({ get: async (name) => (name === DEVICES_CLIENT_PAIRING_SECRET_NAME ? JSON.stringify(pairing) : null) }),
    run: async () => ({ code: 0 }),
    startDevice: async (o) => { started.push(o); linkUp(o, 'http://lan.test:4760', 'lan'); return { client: { pair: async () => ({}) }, stop: async () => started.push('stopped') }; },
    createPlaceHost: () => ({}),
    createUpdater: () => ({ start: () => started.push('updater'), stop: () => {}, check: async () => {} }),
    fetch: async (url, o) => {
      fetched.push([url, o.headers.authorization]);
      if (url.endsWith('/api/connect')) return { ok: url.startsWith('http://lan.test') };
      if (url.includes('/api/tray')) return { ok: true, json: async () => ({ machines: [], approvals: 2, signIn: [] }) };
      return { ok: false };
    },
  };
  const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'win32', assetsDir: '/a', version: '3.0.0-test', timers: fakeTimers() });
  shell.prepare();
  await shell.start();
  await tick(); await tick();
  assert.equal(shell.state.mode, 'device');
  assert.equal(started[0].secrets !== undefined, true);
  assert.ok(started.includes('updater'));
  assert.equal(shell.state.gatewayOrigin, 'http://lan.test:4760', 'the route the link is on');
  assert.ok(!fetched.some(([url]) => url.endsWith('/api/connect')), 'the window never probes the hub on its own');
  assert.equal(e.windows[0].urls[0], `http://lan.test:4760/#device=${encodeURIComponent(pairing.token)}`);
  assert.ok(fetched.every(([, auth]) => auth === `Bearer ${pairing.token}`));
  await shell.refreshTray();
  assert.ok(e.notes.some((n) => n.title === 'Approval needed'), 'a device learns of approvals from the hub');
  assert.ok(!fs.existsSync(path.join(e.dataDir, DATA_MACHINES_FILE)), 'a device never seeds a hub config');
  assert.ok(!logOf(e).includes(pairing.token));
  await shell.quit('quit');
  assert.ok(started.includes('stopped'));
});

/** Timers that keep every interval and timeout for the test to run by its ms. */
function heldTimers() {
  const intervals = [];
  const timeouts = [];
  return {
    intervals, timeouts,
    setInterval: (fn, ms) => { const t = { fn, ms }; intervals.push(t); return t; },
    clearInterval: () => {},
    setTimeout: (fn, ms) => { timeouts.push({ fn, ms }); return { unref() {} }; },
  };
}

/** A paired device whose fake link comes up only when the test says (o.onState). */
function followDeps(pairing) {
  const started = [];
  const fetched = [];
  const deps = {
    createSecretStore: () => ({ get: async (name) => (name === DEVICES_CLIENT_PAIRING_SECRET_NAME ? JSON.stringify(pairing) : null) }),
    run: async () => ({ code: 0 }),
    startDevice: async (o) => { started.push(o); return { client: { pair: async () => ({}) }, stop: async () => {} }; },
    createPlaceHost: () => ({}),
    createUpdater: () => ({ start: () => {}, stop: () => {}, check: async () => {} }),
    fetch: async (url) => { fetched.push(String(url)); return { ok: false }; },
  };
  return { deps, started, fetched };
}

test('the device window follows the device link\'s route (src/devices/routes.js): it waits for the link at start, moves with it only while not in use, and never probes the hub itself', async () => {
  const e = fakeElectron();
  const pairing = { hubUrl: 'http://hub.test:4760', machine: 'laptop', token: 'fake-device-token', routes: [] };
  const { deps, started, fetched } = followDeps(pairing);
  const timers = heldTimers();
  const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'win32', assetsDir: '/a', version: '3.0.0-test', timers });
  shell.prepare();
  const running = shell.start();
  await running;
  await tick(); await tick(); await tick();
  const win = e.windows[0];
  assert.ok(win, 'the window opens at once');
  assert.match(pageText(win.urls.at(-1)), /Connecting to the hub/, 'with what the link is doing: it has no hub address yet');
  assert.equal(timers.timeouts.length, 0, 'no timer: it waits for the link, never for a clock');
  const { onState } = started[0];
  onState({ state: 'connecting', route: 'lan', machine: 'laptop' });
  await tick(); await tick();
  assert.match(pageText(win.urls.at(-1)), /Trying the LAN/, 'the route it is trying');
  const TAILNET = 'http://hub.tail0a1b2c.ts.net:4760';
  onState({ state: 'connected', route: 'tailscale', machine: 'laptop', origin: TAILNET });
  await tick(); await tick();
  assert.equal(win.urls.at(-1), `${TAILNET}/#device=${encodeURIComponent(pairing.token)}`, 'the route the link connected through');

  // Home again: the link moves to the LAN. The window is in use, so it stays; the repick moves it once it is not.
  win.focused = true;
  const loads = win.urls.length;
  onState({ state: 'connected', route: 'lan', machine: 'laptop', origin: 'http://lan.test:4760' });
  await tick();
  assert.equal(win.urls.length, loads, 'never reloaded under the person');
  const repick = timers.intervals.find((t) => t.ms === DEVICES_APP_REPICK_MS);
  await repick.fn();
  assert.equal(win.urls.length, loads, 'the repick waits while the window is in use');
  win.focused = false;
  await repick.fn();
  assert.equal(win.urls.at(-1), `http://lan.test:4760/#device=${encodeURIComponent(pairing.token)}`);
  assert.equal(shell.state.gatewayOrigin, 'http://lan.test:4760', 'the app\'s own requests follow too');
  // Not in use: a move of the link moves the window at once.
  onState({ state: 'connected', route: 'tailscale', machine: 'laptop', origin: TAILNET });
  assert.equal(win.urls.at(-1), `${TAILNET}/#device=${encodeURIComponent(pairing.token)}`);
  // A dropped link leaves the window where it is.
  onState({ state: 'disconnected', reason: 'connection closed', machine: 'laptop' });
  await repick.fn();
  assert.equal(shell.state.gatewayOrigin, TAILNET);
  assert.ok(!fetched.some((url) => url.endsWith('/api/connect')), 'the window never probes the hub on its own');
  await shell.quit('quit');
});

test("the device window at start: the link's page, then one dashboard load once the link is up; a replaced load is handled, and each page shown or failed is a log line", async () => {
  const e = fakeElectron();
  const Base = e.electron.BrowserWindow;
  e.electron.BrowserWindow = class extends Base {
    loadURL(url) {
      this.urls.push(url);
      // As Electron: a load still going when a newer one starts is rejected with ERR_ABORTED, naming the newer page.
      this.pending?.reject(Object.assign(new Error(`ERR_ABORTED (-3) loading '${url}'`), { errno: -3, code: 'ERR_ABORTED', url }));
      return new Promise((resolve, reject) => { this.pending = { resolve, reject }; });
    }
    finish() { this.pending?.resolve(); this.pending = null; this.webContents.emit('did-finish-load'); }
  };
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  try {
    const pairing = { hubUrl: 'http://hub.test:4760', machine: 'laptop', token: 'fake-device-token', routes: [] };
    const { deps, started } = followDeps(pairing);
    const timers = heldTimers();
    const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'darwin', assetsDir: '/a', version: '3.0.0-test', timers });
    shell.prepare();
    await shell.start();
    await tick(); await tick(); await tick();
    const win = e.windows[0];
    assert.equal(win.urls.length, 1, 'one load at start: the link page');
    assert.match(pageText(win.urls[0]), /Connecting to the hub/);
    const LAN = 'https://lan.test:4760';
    started[0].onState({ state: 'connected', route: 'lan', machine: 'laptop', origin: LAN });
    await tick(); await tick(); await tick();
    assert.deepEqual(win.urls.slice(1), [`${LAN}/#device=${encodeURIComponent(pairing.token)}`], 'then exactly one dashboard load');
    win.finish();
    await tick(); await tick();
    assert.deepEqual(unhandled, [], 'the replaced link-page load is handled, never an unhandled rejection');
    assert.ok(logOf(e).includes(`window: showing the dashboard at ${LAN}`), logOf(e));
    assert.ok(!/window: showing the page "Connecting/.test(logOf(e)), 'the replaced page never finished, so it is not logged as shown');

    // A load that fails says why, without the token, and that it tries again.
    win.webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', `${LAN}/#device=${encodeURIComponent(pairing.token)}`, true);
    assert.ok(logOf(e).includes(`window: the dashboard at ${LAN} didn't load: ERR_CONNECTION_REFUSED (-102); trying again in `), logOf(e));
    assert.ok(!logOf(e).includes(pairing.token), 'no token in the log');
    // A replaced load (ERR_ABORTED) is not a failure line.
    win.webContents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', `${LAN}/`, true);
    assert.ok(!logOf(e).includes("didn't load: ERR_ABORTED"));
    await shell.quit('quit');
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test("a window in use follows the link at once when its own address stops answering (the hub stopped taking that route), and waits while it still answers", async () => {
  const e = fakeElectron();
  const pairing = { hubUrl: 'http://hub.test:4760', machine: 'laptop', token: 'fake-device-token', routes: [] };
  const { deps, started, fetched } = followDeps(pairing);
  const LAN = 'http://lan.test:4760';
  const TAILNET = 'http://hub.tail0a1b2c.ts.net:4760';
  let lanGone = false;
  // Any HTTP answer counts as answering, even an error status; a connection closed unanswered does not.
  deps.fetch = async (url) => {
    fetched.push(String(url));
    if (lanGone && String(url).startsWith(LAN)) throw new TypeError('fetch failed: other side closed');
    return { ok: false, status: 401 };
  };
  const timers = heldTimers();
  const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'win32', assetsDir: '/a', version: '3.0.0-test', timers });
  shell.prepare();
  await shell.start();
  await tick(); await tick(); await tick();
  const win = e.windows[0];
  const { onState } = started[0];
  onState({ state: 'connected', route: 'lan', machine: 'laptop', origin: LAN });
  await tick(); await tick();
  assert.equal(win.urls.at(-1), `${LAN}/#device=${encodeURIComponent(pairing.token)}`);

  // In use, and the window's address still answers: the link's move waits, as before.
  win.focused = true;
  const loads = win.urls.length;
  onState({ state: 'connected', route: 'tailscale', machine: 'laptop', origin: TAILNET });
  await tick(); await tick(); await tick();
  assert.equal(win.urls.length, loads, 'never reloaded under the person while its address answers');
  assert.ok(fetched.some((u) => u.startsWith(`${LAN}/api/`)), 'it asked the address it is on');
  // The interval fires repickHub without waiting for it, as the real timer does.
  const repick = timers.intervals.find((t) => t.ms === DEVICES_APP_REPICK_MS);
  repick.fn();
  await tick(); await tick(); await tick();
  assert.equal(win.urls.length, loads, 'the repick waits too');

  // The hub stops taking the LAN: the next check moves the window to the link's route though it is in use.
  lanGone = true;
  repick.fn();
  await tick(); await tick(); await tick();
  assert.equal(win.urls.at(-1), `${TAILNET}/#device=${encodeURIComponent(pairing.token)}`, 'it follows the link');
  assert.equal(shell.state.gatewayOrigin, TAILNET);
  assert.ok(logOf(e).includes(`the window's hub address ${LAN} stopped answering`), logOf(e));

  // The same at once when the link moves (no wait for the repick): back to the LAN, which is gone again.
  lanGone = false;
  win.focused = false;
  onState({ state: 'connected', route: 'lan', machine: 'laptop', origin: LAN });
  assert.equal(shell.state.gatewayOrigin, LAN);
  win.focused = true;
  lanGone = true;
  onState({ state: 'connected', route: 'tailscale', machine: 'laptop', origin: TAILNET });
  await tick(); await tick(); await tick();
  assert.equal(shell.state.gatewayOrigin, TAILNET, 'a link move follows at once when the address is gone');
  assert.equal(timers.timeouts.length, 0, 'no new timer');
  await shell.quit('quit');
});

test("the device window never opens on a second address: while the link can't reach the hub it says so, and it opens the dashboard when the link is up (the user 2026-12-08)", async () => {
  const e = fakeElectron();
  const pairing = { hubUrl: 'http://hub.test:4760', machine: 'laptop', token: 'fake-device-token', routes: [] };
  const { deps, started } = followDeps(pairing);
  const timers = heldTimers();
  const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'win32', assetsDir: '/a', version: '3.0.0-test', timers });
  shell.prepare();
  await shell.start();
  await tick(); await tick(); await tick();
  started[0].onState({ state: 'disconnected', reason: 'no route answered', machine: 'laptop' });
  await tick(); await tick();
  const win = e.windows[0];
  assert.match(pageText(win.urls.at(-1)), /Can't reach the hub\.\s+no route answered/);
  assert.ok(!win.urls.some((u) => u.startsWith('http://hub.test')), 'never the paired address');
  assert.equal(shell.state.gatewayOrigin, null);
  started[0].onState({ state: 'refused', reason: 'protocol 2', machine: 'laptop' });
  await tick(); await tick();
  assert.match(pageText(win.urls.at(-1)), /The hub refused this machine\.\s+protocol 2/);
  // The link comes up later: the window opens the dashboard on its route at once (there was nothing to interrupt).
  win.focused = true;
  started[0].onState({ state: 'connected', route: 'lan', machine: 'laptop', origin: 'http://lan.test:4760' });
  await tick(); await tick();
  assert.equal(win.urls.at(-1), `http://lan.test:4760/#device=${encodeURIComponent(pairing.token)}`);
  await shell.quit('quit');
});

/**
 * A window whose pages load as Electron loads them: an HTTP error page counts as loaded (did-navigate names its status,
 * then did-finish-load), and the page tells which of its own files it did not get (app/pageFiles.js).
 * @param {*} e @param {{status: number, missing?: {file: string, status: number}[]}} hub what the hub answers now
 */
function windowThatLoads(e, hub) {
  e.electron.BrowserWindow = class extends e.electron.BrowserWindow {
    constructor(options) { super(options); this.webContents.getURL = () => this.urls.at(-1) ?? ''; this.webContents.executeJavaScript = async () => hub.missing ?? []; }
    loadURL(url) {
      this.urls.push(url);
      const status = url.startsWith('data:') ? 200 : hub.status;
      setImmediate(() => {
        if (this.urls.at(-1) !== url) return;
        this.webContents.emit('did-navigate', {}, url, status, '');
        // Electron says this of the error page too, though the app asked for another page meanwhile.
        this.webContents.emit('did-finish-load');
      });
      return Promise.resolve();
    }
  };
}
const settle = async () => { for (let i = 0; i < 8; i++) await tick(); };
const WAITING = /The dashboard isn't opening yet\.\s+Trying again…/;

/** A paired device with its link up, its window loading what `hub` answers. */
async function deviceWindow(hub) {
  const e = fakeElectron();
  windowThatLoads(e, hub);
  const pairing = { hubUrl: 'http://hub.test:4760', machine: 'laptop', token: 'fake-device-token', routes: [] };
  const { deps, started } = followDeps(pairing);
  const asked = [];
  deps.fetch = async (url) => {
    if (String(url).includes('/api/')) return { ok: false, status: 401 };
    asked.push(String(url));
    if (hub.gone) throw new TypeError('fetch failed', { cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }) });
    const file = (hub.missing ?? []).find((m) => String(url).endsWith(m.file));
    return { status: file ? file.status : hub.status };
  };
  const timers = heldTimers();
  const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'darwin', assetsDir: '/a', version: '3.0.0-test', timers });
  shell.prepare();
  await shell.start();
  started[0].onState({ state: 'connected', route: 'lan', machine: 'laptop', origin: 'http://lan.test:4760' });
  await settle();
  /** The wait ends: the newest retry runs. */
  const retry = async () => { const t = timers.timeouts.pop(); assert.ok(t, 'a retry is waiting'); assert.equal(t.ms, DEVICES_APP_RELOAD_AFTER_FAIL_MS); await t.fn(); await settle(); };
  return { e, shell, timers, asked, retry, win: e.windows[0], onState: started[0].onState, page: `http://lan.test:4760/#device=${pairing.token}` };
}

test('a window the hub answered with an error page (2027-01-01: a device stayed blank after a 404) says it is trying again and opens the dashboard by itself once the hub serves it', async () => {
  const hub = { status: 404 };
  const { e, shell, timers, retry, win, page } = await deviceWindow(hub);
  assert.ok(logOf(e).includes("window: the dashboard at http://lan.test:4760 didn't load: it answered HTTP 404; trying again in 5 s"), logOf(e));
  assert.ok(!logOf(e).includes('showing the dashboard'), 'an error page is never logged as the dashboard');
  assert.match(pageText(win.urls.at(-1)), WAITING);

  // Still failing: the page the person reads stays as it is, and the log does not repeat itself.
  const loads = win.urls.length;
  await retry(); await retry();
  assert.equal(win.urls.length, loads, 'no page load while the hub still answers with an error');
  assert.equal(logOf(e).split('HTTP 404').length - 1, 1, 'one line for the same reason');
  hub.status = 500;
  await retry();
  assert.match(logOf(e), /still doesn't load: it answered HTTP 500/, 'another reason is another line');

  hub.status = 200;
  await retry();
  assert.equal(win.urls.length, loads + 1);
  assert.equal(win.urls.at(-1), page);
  assert.ok(logOf(e).includes('window: showing the dashboard at http://lan.test:4760'));
  assert.equal(timers.timeouts.length, 0, 'nothing left waiting');
  assert.ok(!logOf(e).includes('fake-device-token'));
  await shell.quit('quit');
});

test("the hub's own window recovers from an error page the same way, after its own wait", async () => {
  const hub = { status: 404 };
  const e = fakeElectron();
  windowThatLoads(e, hub);
  const { deps } = hubDeps({ gw: fakeGateway(), doorway: fakeDoorway() });
  deps.fetch = async () => ({ status: hub.status });
  const timers = heldTimers();
  const shell = createShell({ electron: e.electron, deps, argv: asHub([]), platform: 'win32', assetsDir: '/a', version: '3.0.0-test', env: {}, timers });
  shell.prepare();
  await shell.start();
  await settle();
  const win = e.windows[0];
  assert.match(pageText(win.urls.at(-1)), WAITING);
  hub.status = 200;
  const retry = timers.timeouts.find((t) => t.ms === APP_WINDOW_RELOAD_AFTER_FAIL_MS);
  assert.ok(retry, 'the wait it already had');
  await retry.fn();
  await settle();
  assert.ok(win.urls.at(-1).includes('/#admin='));
  assert.match(logOf(e), /didn't load: it answered HTTP 404; trying again in 1 s/);
  await shell.quit('quit');
});

test('a window closed while it waits loads nothing and asks nothing more; one that opened the dashboard meanwhile is not loaded a second time', async () => {
  const closed = await deviceWindow({ status: 404 });
  const loads = closed.win.urls.length;
  closed.win.close();
  await closed.retry();
  assert.equal(closed.win.urls.length, loads);
  assert.equal(closed.asked.length, 0, 'the hub is not asked either');
  assert.equal(closed.timers.timeouts.length, 0, 'and the tries end');
  assert.equal(closed.e.windows.length, 1, 'no window comes back');
  await closed.shell.quit('quit');

  // The link moved meanwhile and the window opened there: the old wait must not reload it.
  const hub = { status: 404 };
  const moved = await deviceWindow(hub);
  hub.status = 200;
  moved.onState({ state: 'connected', route: 'tailscale', machine: 'laptop', origin: 'http://hub.tail0a1b2c.ts.net:4760' });
  await settle();
  const now = moved.win.urls.length;
  assert.ok(moved.win.urls.at(-1).startsWith('http://hub.tail0a1b2c.ts.net:4760/#device='));
  await moved.retry();
  assert.equal(moved.win.urls.length, now, 'the dashboard the person is using is left alone');
  await moved.shell.quit('quit');
});

test('a dashboard whose own script or stylesheet got an error is tried again too, and only once those files load', async () => {
  const hub = { status: 200, missing: [{ file: '/app.js', status: 404 }, { file: '/theme.css', status: 0 }] };
  const { e, shell, asked, retry, win, page } = await deviceWindow(hub);
  assert.match(logOf(e), /didn't load: \/app\.js answered HTTP 404, \/theme\.css didn't arrive; trying again in 5 s/);
  assert.ok(!logOf(e).includes('showing the dashboard'));
  assert.match(pageText(win.urls.at(-1)), WAITING);
  const loads = win.urls.length;
  await retry();
  assert.equal(win.urls.length, loads, 'the page itself loads, its script still does not: no blank page in between');
  assert.ok(asked.some((u) => u.endsWith('/app.js')));
  hub.missing = [];
  await retry();
  assert.equal(win.urls.at(-1), page);
  assert.match(logOf(e), /window: showing the dashboard at/);
  await shell.quit('quit');
});

test('a hub that does not answer at all leaves the same page up, and the window opens once it answers', async () => {
  const hub = { status: 200 };
  const { e, shell, retry, win, page } = await deviceWindow(hub);
  assert.equal(win.urls.at(-1), page);
  hub.gone = true;
  win.webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', page, true);
  await settle();
  assert.match(pageText(win.urls.at(-1)), WAITING);
  const loads = win.urls.length;
  await retry(); await retry();
  assert.equal(win.urls.length, loads);
  assert.match(logOf(e), /still doesn't load: no answer \(ECONNREFUSED\)/);
  hub.gone = false;
  await retry();
  assert.equal(win.urls.at(-1), page);
  await shell.quit('quit');
});

test('DEVICES_APP_UNPAIR: a paired machine leaves its hub from the tray in two clicks, then restarts to the pairing window', async () => {
  const e = fakeElectron();
  const trays = [];
  const BaseTray = e.electron.Tray;
  e.electron.Tray = class extends BaseTray { constructor() { super(); trays.push(this); } };
  const pairing = { hubUrl: 'http://hub.test:4760', machine: 'laptop', token: 'fake-device-token', routes: [] };
  let forgot = 0;
  const deps = {
    createSecretStore: () => ({ get: async (name) => (name === DEVICES_CLIENT_PAIRING_SECRET_NAME ? JSON.stringify(pairing) : null) }),
    run: async () => ({ code: 0 }),
    startDevice: async (o) => { linkUp(o, 'http://hub.test:4760'); return { client: { pair: async () => ({}), forget: async () => { forgot++; } }, stop: async () => {} }; },
    createPlaceHost: () => ({}),
    createUpdater: () => ({ start: () => {}, stop: () => {}, check: async () => {} }),
    fetch: async (url) => (url.includes('/api/tray') ? { ok: true, json: async () => ({ machines: [], approvals: 0, signIn: [] }) } : { ok: url.endsWith('/api/connect') }),
  };
  const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'win32', assetsDir: '/a', version: '3.0.0-test', timers: fakeTimers() });
  shell.prepare();
  await shell.start();
  await tick(); await tick();
  await shell.refreshTray();
  const menu = () => trays.at(-1).menus.at(-1);
  const item = (label) => menu().find((i) => String(i.label ?? '').startsWith(label));
  assert.ok(item('Unpair from hub'), 'the tray offers it');
  item('Unpair from hub').click();
  assert.equal(forgot, 0, 'one click only arms it');
  assert.ok(item('Keep paired'));
  item('Keep paired').click();
  assert.ok(item('Unpair from hub'), 'Keep paired puts it back');
  item('Unpair from hub').click();
  item('Unpair now').click();
  await tick(); await tick();
  assert.equal(forgot, 1);
  assert.match(logOf(e), /Unpaired from the hub \(tray\)/);
  await shell.quit('quit');
});

test("DEVICES_UPDATES_CHECK_ON_PROTOCOL_REFUSAL: refused for its device protocol, the app checks for the hub's version at once, at most once per gap", async () => {
  /** @type {*} */ let updaterGiven = null;
  const e = fakeElectron();
  const pairing = { hubUrl: 'http://hub.test:4760', machine: 'laptop', token: 'fake-device-token' };
  const started = [];
  let checks = 0;
  const deps = {
    createSecretStore: () => ({ get: async (name) => (name === DEVICES_CLIENT_PAIRING_SECRET_NAME ? JSON.stringify(pairing) : null) }),
    run: async () => ({ code: 0 }),
    // The link's first try found no route: the window opens on the paired address at once.
    startDevice: async (o) => { started.push(o); o.onState({ state: 'disconnected', reason: 'no route answered', machine: 'laptop' }); return { client: { pair: async () => ({}) }, stop: async () => {} }; },
    createPlaceHost: () => ({}),
    createUpdater: (o) => (updaterGiven = o, { start: () => {}, stop: () => {}, check: async () => { checks++; return null; } }),
    fetch: async (url) => ({ ok: url.endsWith('/api/connect') }),
  };
  const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'darwin', assetsDir: '/a', version: '3.0.0-test', timers: fakeTimers() });
  shell.prepare();
  await shell.start();
  await tick();
  const { onState } = started[0];
  onState({ state: 'refused', reason: 'This machine was unpaired.', constant: 'devices.DEVICES_LINK_NEEDS_TOKEN', machine: 'laptop' });
  assert.equal(checks, 0, 'another refusal is not an update matter');
  onState({ state: 'refused', reason: 'This app speaks device protocol 2; the hub speaks 3. Update the app.', constant: 'devices.DEVICES_PROTOCOL_VERSION', machine: 'laptop' });
  assert.equal(checks, 1);
  onState({ state: 'connecting', route: 'lan' });
  onState({ state: 'refused', reason: 'This app speaks device protocol 2; the hub speaks 3. Update the app.', constant: 'devices.DEVICES_PROTOCOL_VERSION', machine: 'laptop' });
  assert.equal(checks, 1, 'the next retry inside DEVICES_UPDATES_PROTOCOL_REFUSAL_CHECK_GAP_MS does not ask again');
  // Never connected since the start: the update comes from where the hub refused it.
  assert.equal(updaterGiven.hubOrigin(), null, 'no address known yet');
  onState({ state: 'refused', reason: 'This app speaks device protocol 2; the hub speaks 3. Update the app.', constant: 'devices.DEVICES_PROTOCOL_VERSION', machine: 'laptop', origin: 'http://hub.test:4760' });
  onState({ state: 'connecting', route: 'lan' });
  assert.equal(updaterGiven.hubOrigin(), 'http://hub.test:4760');
  assert.equal(shell.state.gatewayOrigin, null, 'the window still waits for a link that is up');
  assert.match(logOf(e), /refused this app for its device protocol; checking for the hub's version now/);
  // A hub from before the reject named its rule: its sentence still counts.
  assert.equal(refusedForProtocol({ state: 'refused', reason: 'This app speaks device protocol 2; the hub speaks 3. Update the app.' }), true);
  assert.equal(refusedForProtocol({ state: 'refused', reason: 'pairing rejected' }), false);
  assert.equal(refusedForProtocol({ state: 'connected', constant: 'devices.DEVICES_PROTOCOL_VERSION' }), false);
  await shell.quit('quit');
});

test("DEVICES_UPDATES_CHECK_ON_RECONNECT: when the link comes back after a drop (a deploy restarted the hub), the app checks for the hub's version at once", async () => {
  const e = fakeElectron();
  const pairing = { hubUrl: 'http://hub.test:4760', machine: 'laptop', token: 'fake-device-token' };
  const started = [];
  let checks = 0;
  const deps = {
    createSecretStore: () => ({ get: async (name) => (name === DEVICES_CLIENT_PAIRING_SECRET_NAME ? JSON.stringify(pairing) : null) }),
    run: async () => ({ code: 0 }),
    // The link's first try found no route: the window opens on the paired address at once.
    startDevice: async (o) => { started.push(o); o.onState({ state: 'disconnected', reason: 'no route answered', machine: 'laptop' }); return { client: { pair: async () => ({}) }, stop: async () => {} }; },
    createPlaceHost: () => ({}),
    createUpdater: () => ({ start: () => {}, stop: () => {}, check: async () => { checks++; return null; } }),
    fetch: async (url) => ({ ok: url.endsWith('/api/connect') }),
  };
  const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'darwin', assetsDir: '/a', version: '3.0.0-test', timers: fakeTimers() });
  shell.prepare();
  await shell.start();
  await tick();
  const { onState } = started[0];
  onState({ state: 'connecting', route: 'lan' });
  onState({ state: 'connected', route: 'lan', machine: 'laptop' });
  assert.equal(checks, 0, 'the first connection is the start: the scheduled first check covers it');
  onState({ state: 'connected', route: 'tailnet', machine: 'laptop' });
  assert.equal(checks, 0, 'a new route while connected is no drop');
  onState({ state: 'disconnected', reason: 'no route answered', machine: 'laptop' });
  onState({ state: 'connecting', route: 'lan' });
  assert.equal(checks, 0);
  onState({ state: 'connected', route: 'lan', machine: 'laptop' });
  assert.equal(checks, 1);
  assert.match(logOf(e), /link to the hub is back; checking for the hub's version now/);
  await shell.quit('quit');
});

test("the app's own hub requests (updates) take the device link's route at once, even while the window waits to follow it", async () => {
  const e = fakeElectron();
  const pairing = { hubUrl: 'http://hub.lan.test:4760', machine: 'laptop', token: 'fake-device-token', routes: [{ kind: 'tailscale', url: 'ws://hub.tail.ts.net:4760/devices' }] };
  const started = [];
  /** @type {*} */ let given = null;
  const deps = {
    createSecretStore: () => ({ get: async (name) => (name === DEVICES_CLIENT_PAIRING_SECRET_NAME ? JSON.stringify(pairing) : null) }),
    run: async () => ({ code: 0 }),
    startDevice: async (o) => { started.push(o); return { client: { pair: async () => ({}) }, stop: async () => {} }; },
    createPlaceHost: () => ({}),
    createUpdater: (o) => { given = o; return { start: () => {}, stop: () => {}, check: async () => null }; },
    fetch: async () => { throw new Error('fetch failed'); },
  };
  const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'win32', assetsDir: '/a', version: '3.0.0-test', timers: fakeTimers() });
  shell.prepare();
  const running = shell.start();
  await tick();
  const { onState } = started[0];
  const TAILNET = 'http://hub.tail.ts.net:4760';
  onState({ state: 'connected', route: 'tailscale', origin: TAILNET, machine: 'laptop' });
  await running;
  await tick();
  const origin = () => (typeof given.hubOrigin === 'function' ? given.hubOrigin() : given.hubOrigin);
  assert.equal(origin(), TAILNET, "the link's route");
  // Home again while the person uses the window: it stays on the tailnet, the update check goes over the LAN (TLS).
  e.windows[0].focused = true;
  onState({ state: 'connected', route: 'lan', origin: 'https://hub.lan.test:4760', machine: 'laptop' });
  assert.equal(shell.state.gatewayOrigin, TAILNET, 'the window waits');
  assert.equal(origin(), 'https://hub.lan.test:4760', 'updates do not wait');
  onState({ state: 'disconnected', reason: 'no route answered', machine: 'laptop' });
  assert.equal(origin(), TAILNET, "link down: the window's address");
  await shell.quit('quit');
});

// ---------------------------------------------------------------- a first start: the pairing window (DEVICES_APP_FIRST_START_PAIRS)

/**
 * A freshly unzipped app: no machines file, no pairing. Its device client's pair() keeps the pairing in the
 * store like the real one; pairResult makes it refuse instead. Starting a hub fails the test.
 */
function freshDeps({ pairResult = null } = {}) {
  const store = new Map();
  const started = [];
  const pairs = [];
  const deps = {
    createSecretStore: () => ({
      has: async (name) => store.has(name),
      get: async (name) => store.get(name) ?? null,
      set: async (name, value) => { store.set(name, value); },
    }),
    run: async () => ({ code: 0 }),
    startDevice: async (o) => {
      started.push(o);
      return {
        client: {
          pair: async ({ hubUrl, code }) => {
            pairs.push({ hubUrl, code });
            if (pairResult) throw pairResult;
            store.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ hubUrl, machine: 'laptop', token: 'fake-device-token', routes: [] }));
            linkUp(o, hubUrl);
            return { machine: 'laptop', label: 'LAPTOP', os: 'windows' };
          },
        },
        stop: async () => started.push('stopped'),
      };
    },
    createPlaceHost: () => ({}),
    createUpdater: () => ({ start: () => started.push('updater'), stop: () => {}, check: async () => {} }),
    fetch: async (url) => ({ ok: url.endsWith('/api/connect') }),
    createGateway: async () => { throw new Error('a fresh machine started as a hub'); },
  };
  return { deps, store, started, pairs };
}

/** Calls the pairing window's IPC as that window would (or as another window, with from). */
const ipcCall = (e, channel, args, from) => e.electron.ipcMain.handlers.get(channel)({ sender: from ?? e.windows[0].webContents }, args);

test('pairing helpers: a bare host gets the device port, the code is digits only, a failure is one plain line', () => {
  assert.equal(pairingHubUrl('work-pc'), 'http://work-pc:4760');
  assert.equal(pairingHubUrl(' work-pc.tail0a1b2c.ts.net:4760 '), 'http://work-pc.tail0a1b2c.ts.net:4760');
  assert.equal(pairingHubUrl('100.90.10.20'), 'http://100.90.10.20:4760');
  assert.equal(pairingHubUrl('http://hub.test'), 'http://hub.test', 'a typed scheme keeps its own port');
  assert.equal(pairingHubUrl('https://hub.test:9000/x'), 'https://hub.test:9000');
  assert.equal(pairingHubUrl(''), null);
  assert.equal(pairingHubUrl('two words'), null);
  assert.equal(pairingCode('123 456'), '123456');
  assert.equal(pairingCode('123-456'), '123456');
  assert.equal(pairingCode('12345'), null);
  assert.equal(pairingCode('12345a'), null);
  assert.equal(pairingFailure(Object.assign(new Error('That code has expired. Make a new one on the hub.'), { status: 403 }), 'http://hub.test:4760'), 'That code has expired. Make a new one on the hub.');
  assert.equal(pairingFailure(Object.assign(new Error('pairing failed (HTTP 404)'), { status: 404 }), 'http://hub.test:4760'), 'No network answered at hub.test:4760.');
  assert.equal(pairingFailure(new TypeError('fetch failed'), 'http://hub.test:4760'), "Can't reach hub.test:4760.");
});

test('a first start with no pairing and no v2 hub config shows the pairing window, never a second hub; pairing there opens the dashboard at #device=', async () => {
  const e = fakeElectron();
  const { deps, started, pairs } = freshDeps();
  const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'win32', assetsDir: '/a', version: '3.0.0-test', timers: fakeTimers() });
  assert.equal(shell.prepare(), true);
  const running = shell.start();
  await tick(); await tick(); await tick();
  assert.equal(shell.state.mode, 'device');
  assert.equal(shell.state.pairingWanted, true);
  assert.ok(!fs.existsSync(path.join(e.dataDir, DATA_MACHINES_FILE)), 'no machines file is seeded');
  assert.equal(started.length, 1, 'the device side runs, unpaired');
  const win = e.windows[0];
  assert.equal(e.windows.length, 1, 'only the pairing window');
  assert.match(win.files[0], /pairing\.html$/);
  assert.match(win.options.webPreferences.preload, /pairingPreload\.cjs$/);
  assert.equal(win.options.webPreferences.sandbox, true);
  assert.equal(win.options.webPreferences.nodeIntegration, false);
  win.events.emit('ready-to-show');
  assert.equal(win.visible, true);
  assert.match(shell.state.tray.tips.at(-1), /not paired with a hub yet/);
  assert.match(logOf(e), /starting as a device waiting to be paired/);

  // Another window (the hub's dashboard has no preload, but still) gets nothing.
  assert.equal(await ipcCall(e, 'rag-pairing:info', undefined, {}), null);
  assert.equal((await ipcCall(e, 'rag-pairing:pair', { hub: 'work-pc', code: '123456' }, {})).ok, false);
  assert.equal(pairs.length, 0);
  const info = await ipcCall(e, 'rag-pairing:info');
  assert.equal(info.digits, 6);
  assert.equal(info.hub, '');
  // A short code never reaches the hub (a wrong code costs an attempt there).
  assert.deepEqual(await ipcCall(e, 'rag-pairing:pair', { hub: 'work-pc', code: '12345' }), { ok: false, field: 'code', error: 'Enter the 6-digit code.' });
  assert.equal((await ipcCall(e, 'rag-pairing:pair', { hub: '', code: '123456' })).field, 'hub');
  assert.equal(pairs.length, 0);

  const r = await ipcCall(e, 'rag-pairing:pair', { hub: 'work-pc', code: '123 456' });
  assert.deepEqual(r, { ok: true, machine: 'laptop' });
  assert.deepEqual(pairs, [{ hubUrl: 'http://work-pc:4760', code: '123456' }], 'the short address dials the device port');
  await running;
  await tick();
  assert.equal(shell.state.pairingWanted, false);
  assert.equal(win.isDestroyed(), true, 'the pairing window closes');
  assert.equal(e.windows.length, 2);
  assert.equal(e.windows[1].urls[0], `http://work-pc:4760/#device=${encodeURIComponent('fake-device-token')}`, 'the dashboard at #device=');
  assert.ok(started.includes('updater'));
  assert.ok(!fs.existsSync(path.join(e.dataDir, DATA_MACHINES_FILE)), 'still no hub config');
  const log = logOf(e);
  assert.match(log, /Paired with http:\/\/work-pc:4760 as 'laptop' \(pairing window\)/);
  assert.ok(!log.includes('123456') && !log.includes('123 456'), 'the code is never logged');
  assert.ok(!log.includes('fake-device-token'));
  await shell.quit('quit');
});

test('the pairing window: a refused code is one line and the window stays; a tray click brings it back', async () => {
  const e = fakeElectron();
  const { deps, pairs } = freshDeps({ pairResult: Object.assign(new Error('That code has expired. Make a new one on the hub.'), { status: 403 }) });
  const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'darwin', assetsDir: '/a', version: '3.0.0-test', timers: fakeTimers() });
  shell.prepare();
  void shell.start();
  await tick(); await tick(); await tick();
  const r = await ipcCall(e, 'rag-pairing:pair', { hub: 'hub.test:4760', code: '654321' });
  assert.deepEqual(r, { ok: false, field: 'code', error: 'That code has expired. Make a new one on the hub.' });
  assert.equal(pairs.length, 1);
  assert.equal(shell.state.pairingWanted, true);
  assert.equal(e.windows[0].isDestroyed(), false);
  e.windows[0].close();
  e.appEvents.emit('second-instance', {}, ['app']);
  assert.equal(e.windows.length, 2, 'starting the app again opens the pairing window again');
  assert.match(e.windows[1].files[0], /pairing\.html$/);
  assert.ok(!logOf(e).includes('654321'), 'the code is never logged');
  await shell.quit('quit');
});

test('a --pair start that fails opens the pairing window with the address and why, never the code', async () => {
  const e = fakeElectron();
  const { deps } = freshDeps({ pairResult: new TypeError('fetch failed') });
  const shell = createShell({ electron: e.electron, deps, argv: ['app', '--pair', 'work-pc', '--code', '111222'], platform: 'win32', assetsDir: '/a', version: '3.0.0-test', timers: fakeTimers() });
  shell.prepare();
  void shell.start();
  await tick(); await tick(); await tick();
  assert.equal(shell.state.mode, 'device');
  assert.equal(shell.state.pairingWanted, true);
  const info = await ipcCall(e, 'rag-pairing:info');
  assert.equal(info.hub, 'work-pc');
  assert.equal(info.error, "Can't reach work-pc:4760.");
  assert.ok(!logOf(e).includes('111222'), 'the code is never logged');
  await shell.quit('quit');
});

test('"Create a network" in the pairing window: the hub first run seeds this PC, then the app restarts as the hub on Add a machine', async () => {
  const e = fakeElectron();
  const { deps } = freshDeps();
  const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'win32', assetsDir: '/a', version: '3.0.0-test', timers: fakeTimers() });
  shell.prepare();
  const running = shell.start();
  await tick(); await tick(); await tick();
  e.windows[0].events.emit('ready-to-show');
  assert.deepEqual(await ipcCall(e, 'rag-pairing:make-hub'), { ok: true });
  await running;
  await tick();
  const machines = JSON.parse(fs.readFileSync(path.join(e.dataDir, DATA_MACHINES_FILE), 'utf8')).machines;
  assert.deepEqual(machines.map((m) => m.id), [thisPc('win32').id]);
  assert.ok(e.calls.some((c) => c[0] === 'relaunch'), 'restarted');
  const note = JSON.parse(fs.readFileSync(path.join(e.dataDir, APP_REOPEN_WINDOW_FILE), 'utf8'));
  assert.equal(note.route, '/add-machine/code', 'the hub opens its window after the restart, on Add a machine (the code)');
  assert.match(logOf(e), /Create a network \(pairing window\): restarting as the hub/);
});

test('the new hub after "Create a network" opens its window once on Add a machine, where the code is', async () => {
  const e = fakeElectron();
  fs.mkdirSync(e.dataDir, { recursive: true });
  fs.writeFileSync(path.join(e.dataDir, APP_REOPEN_WINDOW_FILE), JSON.stringify({ at: Date.now(), route: '/add-machine/code' }));
  const { deps } = hubDeps({ gw: fakeGateway(), doorway: fakeDoorway() });
  const shell = createShell({ electron: e.electron, deps, argv: asHub(['--hidden']), platform: 'win32', assetsDir: '/assets', version: '3.0.0-test', env: {}, timers: fakeTimers() });
  assert.equal(shell.prepare(), true);
  await shell.start();
  await tick(); await tick();
  assert.equal(e.windows.length, 1, 'shown');
  assert.match(String(e.windows[0].urls.at(-1)), /#admin=[^&]+&\/add-machine\/code$/);
  await shell.quit('quit');
});

test('a first start becomes the hub with --hub', async () => {
  const flagged = await startHub({ argv: ['app'] });
  assert.equal(flagged.shell.state.mode, 'hub');
  assert.ok(fs.existsSync(path.join(flagged.e.dataDir, DATA_MACHINES_FILE)), '--hub seeds this PC');
  assert.equal(flagged.e.windows[0].urls[0].includes('#admin='), true);
});

// ---------------------------------------------------------------- npm run release's --release-build (src/machines/releaseBuild.js)

test('releaseBuildFileOf: the request file after --release-build, past the switches Chromium adds to a second start', () => {
  const FILE = 'C:\\data\\release-builds\\3.0.9-darwin-arm64.request.json';
  assert.equal(releaseBuildFileOf(['app.exe', '--release-build', FILE]), FILE);
  assert.equal(releaseBuildFileOf(['app.exe', '--release-build', '--allow-file-access-from-files', '--original-process-start-time=1', FILE]), FILE);
  assert.equal(releaseBuildFileOf(['app.exe', `--release-build=${FILE}`]), FILE);
  assert.equal(releaseBuildFileOf(['app.exe', '--release-build', '--hidden']), null);
  assert.equal(releaseBuildFileOf(['app.exe', '--hidden']), null);
});

test('a second start with --release-build: the running hub takes the request (no window) and writes its result; with no hub running, the result says so', async () => {
  const { e, gw, shell } = await startHub();
  // env {} (startHub): the release work folder is the temp folder's rag-release, never this PC's real one.
  fs.mkdirSync(path.join(os.tmpdir(), 'rag-release'), { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-release', 'shell-'));
  tempDirs.push(work);
  const tar = path.join(work, 'src.tar');
  fs.writeFileSync(tar, 'x');
  gw.backends = new Map([['book', { machine: { id: 'book', os: 'mac', transport: { kind: 'device', command: '', args: [] } } }]]);
  gw.devices = { offers: () => ({ ok: false, connected: false, problem: '' }), call: async () => { throw new Error('not asked'); } };
  const folder = releaseRequestsFolder(e.dataDir);
  fs.mkdirSync(folder, { recursive: true });
  const ask = (/** @type {string} */ name) => {
    const file = path.join(folder, `${name}.request.json`);
    fs.writeFileSync(file, JSON.stringify({ version: '3.0.9', sha: 'abcdef1', platform: 'darwin-arm64', machine: 'book', tar, zip: path.join(work, 'z.zip'), result: path.join(folder, `${name}.json`) }));
    return file;
  };
  const windowsBefore = e.windows.length;
  const file = ask('one');
  e.appEvents.emit('second-instance', {}, ['app', '--release-build', '--allow-file-access-from-files', file]);
  await waitForFile(path.join(folder, 'one.json'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, 'one.json'), 'utf8')), { ok: false, error: "the app on 'book' is not connected to the hub", unreachable: true });
  assert.equal(fs.existsSync(file), false, 'the request is used up');
  assert.equal(e.windows.length, windowsBefore, 'no window');
  assert.match(logOf(e), /release build 3\.0\.9 \(darwin-arm64\) on 'book' failed: the app on 'book' is not connected/);
  await shell.quit('quit');

  // No hub running: the start that carried the request writes why and quits; it starts nothing.
  const e2 = fakeElectron();
  const folder2 = releaseRequestsFolder(e2.dataDir);
  fs.mkdirSync(folder2, { recursive: true });
  const file2 = path.join(folder2, 'two.request.json');
  fs.writeFileSync(file2, JSON.stringify({ version: '3.0.9', sha: 'abcdef1', platform: 'darwin-arm64', machine: 'book', tar, zip: path.join(work, 'z.zip'), result: path.join(folder2, 'two.json') }));
  const created = [];
  const lone = createShell({ electron: e2.electron, deps: { createGateway: async () => { created.push('gateway'); } }, argv: ['--release-build', file2], platform: 'win32', assetsDir: '/a', version: '3.0.0-test', env: {}, timers: fakeTimers() });
  lone.prepare();
  await lone.start();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder2, 'two.json'), 'utf8')), { ok: false, error: "the hub cannot build on 'book': the hub app was not running" });
  assert.deepEqual(created, [], 'no gateway started');
  assert.equal(e2.windows.length, 0);
  assert.ok(e2.calls.some((c) => c[0] === 'quit'));
});

/** Waits (real time, a minute at most) for a file to appear. @param {string} file */
async function waitForFile(file) {
  for (const by = Date.now() + 60_000; !fs.existsSync(file) && Date.now() < by;) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(fs.existsSync(file), `${file} appeared`);
}
