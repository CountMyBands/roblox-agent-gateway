// The desktop app shell (app/shell.js) driven with a fake Electron and fake deps: no window opens, no process starts,
// and the data folder is a temp folder. Covers the hub's start with and without the doorway, the doorway's alert, the
// restart an update makes, a paired device's start and its window, and the first start's pairing window. Only the TLS
// test listens, on a free loopback port.
import './temp.mjs';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import https from 'node:https';
import path from 'node:path';
import tls from 'node:tls';
import { createShell, thisPc, refusedForProtocol } from '../app/shell.js';
import { doorwayPorts } from '../app/doorwayControl.js';
import { DATA_FOLDER_NAME, DATA_MACHINES_FILE } from '../src/constants/data.js';
import { APP_DESKTOP_LOG_FILE, APP_RUN_RECORD_FILE, APP_STARTUP_GATEWAY_WAIT_MS } from '../src/constants/app.js';
import { NETWORK_GATEWAY_DRAIN_MS } from '../src/constants/network.js';
import { DEVICES_APP_RELOAD_AFTER_FAIL_MS, DEVICES_CLIENT_PAIRING_SECRET_NAME } from '../src/constants/devices.js';
import { makeSelfSignedCert } from '../src/tls/hubCert.js';
import { routeOrigin } from '../src/devices/routes.js';

/** The fake device link comes up on a route (as the real client's onState says it): the window follows its origin. */
const linkUp = (o, origin, route = 'manual') => o.onState?.({ state: 'connected', route, machine: 'laptop', origin });

const TOKEN = 'fake/admin+token';
const tick = () => new Promise((resolve) => setImmediate(resolve));
const tempDirs = [];
after(() => { for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true }); });

function fakeElectron() {
  const calls = [];
  const notes = [];
  const windows = [];
  const appEvents = new EventEmitter();
  // ipcMain.handle, as Electron: one handler per channel, called with (event, ...args).
  const ipcMain = { handlers: new Map(), handle(name, fn) { assert.ok(!this.handlers.has(name), `a second handler for ${name}`); this.handlers.set(name, fn); } };
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-v3-shell-'));
  tempDirs.push(appData);
  const app = {
    isPackaged: false,
    getPath: (name) => { assert.equal(name, 'appData'); return appData; },
    setPath: (name, value) => calls.push(['setPath', name, value]),
    getAppPath: () => '/app',
    disableHardwareAcceleration: () => calls.push(['noGpu']),
    requestSingleInstanceLock: () => true,
    on: (event, fn) => appEvents.on(event, fn),
    setAppUserModelId: (id) => calls.push(['appId', id]),
    quit: () => calls.push(['quit']),
    exit: () => calls.push(['exit']),
    relaunch: (o) => calls.push(['relaunch', o]),
    setLoginItemSettings: (o) => calls.push(['loginItem', o]),
  };
  class BrowserWindow {
    constructor(options) {
      this.options = options; this.urls = []; this.events = new EventEmitter();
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
    isVisible() { return true; }
    isFocused() { return false; }
    show() { this.visible = true; }
    focus() {} hide() {} restore() {} flashFrame() {}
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

function fakeGateway() {
  const order = [];
  const events = new EventEmitter();
  const activity = { entries: [], event(e) { this.entries.push(e); } };
  const gw = {
    order, activity,
    server: { port: 0 },
    adminToken: () => TOKEN,
    router: {
      mode: 'full', hub: () => 'win',
      backends: new Map([['win', { id: 'win', label: 'This PC', enabled: true, state: 'connected', restart: async () => {} }]]),
    },
    rules: { get: () => undefined },
    store: { set: () => {} },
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

async function startHub({ active = true, proc = null } = {}) {
  const e = fakeElectron();
  const gw = fakeGateway();
  const doorway = fakeDoorway({ active });
  const { deps, seen } = hubDeps({ gw, doorway });
  const timers = fakeTimers();
  const shell = createShell({ electron: e.electron, deps, argv: asHub([]), platform: 'win32', assetsDir: '/assets', version: '3.0.0-test', env: {}, timers, proc });
  assert.equal(shell.prepare(), true);
  await shell.start();
  await tick();
  return { e, gw, doorway, seen, timers, shell, ports: doorwayPorts(4747) };
}

const logOf = (e) => { try { return fs.readFileSync(path.join(e.dataDir, APP_DESKTOP_LOG_FILE), 'utf8'); } catch { return ''; } };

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

test('hub start behind the doorway: seeded machines file, gateway on the inner port, window on #admin, and no token in the log or Activity', async () => {
  const proc = new EventEmitter();
  const { e, gw, seen, shell, ports, timers } = await startHub({ proc });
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

  // An error that quotes a dashboard URL, and one on the window's console.
  proc.emit('unhandledRejection', new Error("loading 'https://hub:4760/#admin=feedface99'"));
  const messages = gw.activity.entries.filter((x) => x.type === 'app-error').map((x) => x.message).join(' | ');
  assert.match(messages, /#admin=\[hidden\]/);
  const wc = e.windows[0].webContents;
  wc.emit('console-message', { level: 'error', message: 'TypeError: x is undefined at #admin=feedface99', lineNumber: 12, sourceId: 'http://127.0.0.1:4747/views/uploads.js?v=1#admin=feedface99' });
  wc.emit('console-message', {}, 3, 'legacy error Bearer feedface99', 4, 'http://127.0.0.1:4747/app.js');
  assert.match(logOf(e), /window console error: TypeError: x is undefined at #admin=\[hidden\] \(http:\/\/127\.0\.0\.1:4747\/views\/uploads\.js:12\)/);
  assert.match(logOf(e), /window console error: legacy error Bearer \[hidden\]/);
  assert.doesNotMatch(messages + logOf(e), /feedface99/);
});

test('hub start without a doorway: the gateway takes the public port, no relay override, no watchdog', async () => {
  const { e, seen, ports, shell } = await startHub({ active: false });
  assert.equal(seen.gatewayOptions.port, ports.public);
  assert.equal(seen.gatewayOptions.deps.features.transfer, undefined);
  assert.equal(e.windows[0].urls[0].startsWith(`http://127.0.0.1:${ports.public}/#admin=`), true);
  assert.equal(await shell.checkDoorway(), null, 'no watchdog');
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

test('restart: Rojo and the doorway stay up for the next process, which is relaunched', async () => {
  const { e, gw, doorway, shell } = await startHub();
  await shell.quit('restart');
  assert.deepEqual(gw.order, [['close', { quitting: false, drainMs: NETWORK_GATEWAY_DRAIN_MS }]]);
  assert.equal(doorway.stops, 0);
  assert.ok(e.calls.some((c) => c[0] === 'relaunch'));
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

/** What a page the app made itself says (a data: address). @param {string} url */
const pageText = (url) => (String(url).startsWith('data:text/html') ? decodeURIComponent(String(url).slice(String(url).indexOf(',') + 1)).replace(/<[^>]*>/g, ' ') : '');

/**
 * A window whose pages load as Electron loads them: an HTTP error page counts as loaded (did-navigate names its status,
 * then did-finish-load).
 * @param {*} e @param {{status: number}} hub what the hub answers now
 */
function windowThatLoads(e, hub) {
  e.electron.BrowserWindow = class extends e.electron.BrowserWindow {
    constructor(options) { super(options); this.webContents.getURL = () => this.urls.at(-1) ?? ''; this.webContents.executeJavaScript = async () => []; }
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
  /** @type {*[]} */ const started = [];
  const deps = deviceDeps({ secrets: { get: async (name) => (name === DEVICES_CLIENT_PAIRING_SECRET_NAME ? JSON.stringify(pairing) : null) }, started });
  deps.startDevice = async (o) => { started.push(o); return { client: { pair: async () => ({}) }, stop: async () => {} }; };
  deps.fetch = async (url) => {
    if (String(url).includes('/api/')) return { ok: false, status: 401 };
    return { status: hub.status };
  };
  const timeouts = [];
  const timers = { ...fakeTimers(), setTimeout: (fn, ms) => { timeouts.push({ fn, ms }); return { unref() {} }; } };
  const shell = createShell({ electron: e.electron, deps, argv: [], platform: 'darwin', assetsDir: '/a', version: '3.0.0-test', timers });
  shell.prepare();
  await shell.start();
  started[0].onState({ state: 'connected', route: 'lan', machine: 'laptop', origin: 'http://lan.test:4760' });
  await settle();
  /** The wait ends: the newest retry runs. */
  const retry = async () => { const t = timeouts.pop(); assert.ok(t, 'a retry is waiting'); assert.equal(t.ms, DEVICES_APP_RELOAD_AFTER_FAIL_MS); await t.fn(); await settle(); };
  return { e, shell, timeouts, retry, win: e.windows[0], page: `http://lan.test:4760/#device=${pairing.token}` };
}

test('a window the hub answered with an error page (2027-01-01: a device stayed blank after a 404) says it is trying again and opens the dashboard by itself once the hub serves it', async () => {
  const hub = { status: 404 };
  const { e, shell, timeouts, retry, win, page } = await deviceWindow(hub);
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
  assert.equal(timeouts.length, 0, 'nothing left waiting');
  assert.ok(!logOf(e).includes('fake-device-token'));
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

// ---------------------------------------------------------------- a first start: the pairing window (DEVICES_APP_FIRST_START_PAIRS)

/**
 * A freshly unzipped app: no machines file, no pairing. Its device client's pair() keeps the pairing in the
 * store like the real one; an error in refusal.now makes it fail instead. Starting a hub fails the test.
 */
function freshDeps() {
  const refusal = { now: /** @type {Error|null} */ (null) };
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
            if (refusal.now) throw refusal.now;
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
  return { deps, started, pairs, refusal };
}

/** Calls the pairing window's IPC as that window would (or as another window, with from). */
const ipcCall = (e, channel, args, from) => e.electron.ipcMain.handlers.get(channel)({ sender: from ?? e.windows[0].webContents }, args);

test('a first start with no pairing and no v2 hub config shows the pairing window, never a second hub; pairing there opens the dashboard at #device=', async () => {
  const e = fakeElectron();
  const { deps, started, pairs, refusal } = freshDeps();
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

  // A code the hub refuses: one line, and the window stays.
  const expired = 'That code has expired. Make a new one on the hub.';
  refusal.now = Object.assign(new Error(expired), { status: 403 });
  assert.deepEqual(await ipcCall(e, 'rag-pairing:pair', { hub: 'work-pc', code: '654321' }), { ok: false, field: 'code', error: expired });
  assert.equal(shell.state.pairingWanted, true);
  assert.equal(win.isDestroyed(), false);
  refusal.now = null;
  pairs.length = 0;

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
  assert.doesNotMatch(log, /123 ?456|654321/, 'the code is never logged');
  assert.ok(!log.includes('fake-device-token'));
  await shell.quit('quit');
});

test('a --pair start that fails opens the pairing window with the address and why, never the code', async () => {
  const e = fakeElectron();
  const { deps, refusal } = freshDeps();
  refusal.now = new TypeError('fetch failed');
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
