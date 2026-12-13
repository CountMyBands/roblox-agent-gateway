// An app never loses a route because one message left it out (DEVICES_ROUTES_HOLD_UNFOUND), and the hub's log says
// why each link closed. 2026-12-12 21:24Z: the hub welcomed every app ~1 s before `tailscale serve` returned, so each
// was told the LAN was its only route; the apps kept that and skipped the corrected list (compared with the routes
// their connection started with), and DE, off the home network, could not reach the hub after its next start.
// GUALA's link dropped every 61 s with only "connection closed" in the hub's log.
import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket, { WebSocketServer } from 'ws';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { closeCause, createDeviceLink } from '../src/machines/deviceLink.js';
import { createDeviceClient } from '../src/devices/client.js';
import { mergeRoutes } from '../src/devices/routes.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME, DEVICES_LINK_PATH, DEVICES_PROTOCOL_VERSION } from '../src/constants/devices.js';
import { MOCK, waitFor } from './helpers.mjs';

const CLIENT_TIMING = { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 400 };
const STUDIO_MCP = { kind: 'local', command: process.execPath, args: [MOCK], env: {} };
const LAN = 'ws://192.168.1.71:4760/devices';
const TAIL = 'ws://hub.tail1234.ts.net:4760/devices';
const NOWHERE = 'ws://nowhere.invalid:9/devices';

test('mergeRoutes: a complete list keeps the saved address of an entry the hub can\'t find now, in its place', () => {
  const saved = [{ kind: 'lan', url: LAN }, { kind: 'tailscale', url: TAIL }];
  assert.deepEqual(mergeRoutes(saved, [{ kind: 'lan', url: LAN }, { kind: 'tailscale', url: null }], true), saved, 'not published yet: kept');
  assert.deepEqual(mergeRoutes(saved, [{ kind: 'tailscale', url: null }, { kind: 'lan', url: LAN }], true), [saved[1], saved[0]], 'in the hub\'s order');
  assert.deepEqual(mergeRoutes(saved, [{ kind: 'lan', url: LAN }], true), [saved[0]], 'an entry taken off the list goes');
  const moved = 'ws://hub2.tail1234.ts.net:4760/devices';
  assert.deepEqual(mergeRoutes(saved, [{ kind: 'lan', url: LAN }, { kind: 'tailscale', url: moved }], true), [saved[0], { kind: 'tailscale', url: moved }], 'a new address replaces the old');
  assert.deepEqual(mergeRoutes([], [{ kind: 'lan', url: LAN }, { kind: 'tailscale', url: null }], true), [saved[0]], 'nothing saved for it: nothing to keep');
});

test('mergeRoutes: an older hub\'s shorter list never drops a saved route (it goes last)', () => {
  const saved = [{ kind: 'lan', url: LAN }, { kind: 'tailscale', url: TAIL }];
  assert.deepEqual(mergeRoutes(saved, [{ kind: 'lan', url: LAN }], false), saved);
  assert.deepEqual(mergeRoutes(saved, [{ kind: 'tailscale', url: TAIL }], false), [saved[1], saved[0]]);
  assert.deepEqual(mergeRoutes(saved, [{ kind: 'lan', url: 'http://not-a-link' }, { kind: 'tailscale', url: null }], false), saved, 'unusable entries are skipped');
});

test('closeCause says why a link closed: the app\'s words, a cut, or the code', () => {
  assert.equal(closeCause(1000, Buffer.from('the app is quitting (the tray menu)')), 'the app closed it: the app is quitting (the tray menu)');
  assert.match(closeCause(1006, Buffer.alloc(0)), /^connection cut with no goodbye/);
  assert.equal(closeCause(1005, ''), 'the app closed it without a reason');
  assert.equal(closeCause(4000, ''), 'connection closed (code 4000)');
});

/**
 * A device link whose Tailscale CLI answers only when release() is called (a slow `tailscale serve`).
 * @param {string|null} [kept] the tailnet name kept from the last start (DEVICES_TAILNET_HOST_FILE)
 */
function slowTailscaleLink(kept = null) {
  const rules = createRegistry();
  const activity = new Activity(rules);
  /** @type {() => void} */
  let release = () => {};
  /** @type {string[]} */
  const written = [];
  const gate = new Promise((resolve) => { release = () => resolve(undefined); });
  /** @type {string[][]} every Tailscale command, in order */
  const calls = [];
  const run = async (/** @type {string} */ _command, /** @type {string[]} */ args) => {
    calls.push(args);
    await gate;
    if (args[0] === 'status') return { code: 0, stdout: JSON.stringify({ Self: { DNSName: 'hub.tail1234.ts.net.' } }), stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const link = createDeviceLink({
    machines: () => new Map([['mac', { id: 'mac', enabled: false, state: 'down', machine: { transport: { kind: 'device' } } }]]),
    activity, rules, authorize: async () => ({ device: 'mac' }), tailscale: { run },
    tailnetHost: { read: () => kept, write: (host) => { written.push(host); } },
  });
  return { link, activity, release, written, calls };
}

/** An app's raw link with a token, and every message it got. @param {string} url */
async function rawApp(url) {
  const ws = new WebSocket(url, { headers: { authorization: 'Bearer t' } });
  /** @type {*[]} */
  const got = [];
  ws.on('message', (d) => got.push(JSON.parse(String(d))));
  ws.on('error', () => {});
  await new Promise((resolve) => ws.on('open', resolve));
  ws.send(JSON.stringify({ type: 'hello', protocol: DEVICES_PROTOCOL_VERSION, machine: 'mac', hostname: 'mac', os: 'darwin', client: { version: 'test' } }));
  await waitFor(() => got.some((m) => m.type === 'welcome'), 5000, 'the welcome');
  return { ws, got, welcome: () => got.find((m) => m.type === 'welcome') };
}

test('a welcome before the tailnet is published names its entry without an address; the publish then sends it', async () => {
  const { link, release } = slowTailscaleLink();
  const listening = link.listen({ port: 0 });
  try {
    await waitFor(() => Boolean(link.url), 5000, 'the device port');
    const app = await rawApp(/** @type {string} */ (link.url));
    const w = app.welcome();
    assert.equal(w.routesComplete, true);
    assert.deepEqual(w.routes.filter((r) => r.kind === 'tailscale'), [{ kind: 'tailscale', url: null }], 'the tailnet entry, address not known yet');
    release();
    await listening;
    await waitFor(() => app.got.some((m) => m.type === 'routes' && m.routes.some((r) => r.kind === 'tailscale' && r.url)), 5000, 'the published route');
    const told = app.got.find((m) => m.type === 'routes');
    assert.equal(told.routesComplete, true);
    assert.ok(told.routes.some((r) => r.url === `ws://hub.tail1234.ts.net:${link.listening.port}${DEVICES_LINK_PATH}`));
    app.ws.close();
  } finally { release(); await listening.catch(() => {}); await link.close({ quitting: true }); }
});

test('DEVICES_TAILNET_PUBLISH_IN_BACKGROUND: listen() returns while tailscale serve hangs; a quit lets the publish end, then unpublishes', async () => {
  // 2026-12-13 17:02Z: the new hub listened and took the held calls, but tailscale serve outlasted the app's start limit and the app quit.
  const { link, release, calls } = slowTailscaleLink();
  const at = await link.listen({ port: 0 });
  assert.ok(at.port > 0, 'the device port is open');
  assert.equal(link.tailnet.state, 'pending', 'the publish is still going');
  const closing = link.close({ quitting: true });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(!calls.some((a) => a.includes('off')), 'nothing unpublished while the publish is still going');
  release();
  await closing;
  assert.deepEqual(calls.map((a) => a[0]), ['status', 'serve', 'serve']);
  assert.deepEqual(calls.at(-1).slice(-1), ['off'], 'unpublished after the publish ended');
});

test('while this start publishes, the welcome names the tailnet name published last (the tailnet stays published across a restart)', async () => {
  // An app made before mergeRoutes drops an entry without an address and skips the corrected list, so at a deploy
  // only the hub can keep the tailnet in its list (DEVICES_TAILNET_LAST_HOST_WHILE_PUBLISHING).
  const { link, release, written } = slowTailscaleLink('hub.tail1234.ts.net');
  const listening = link.listen({ port: 0 });
  try {
    await waitFor(() => Boolean(link.url), 5000, 'the device port');
    const app = await rawApp(/** @type {string} */ (link.url));
    const port = link.listening.port;
    assert.deepEqual(app.welcome().routes.filter((r) => r.kind === 'tailscale'), [{ kind: 'tailscale', url: `ws://hub.tail1234.ts.net:${port}${DEVICES_LINK_PATH}` }]);
    release();
    await listening;
    assert.deepEqual(written, [], 'the same name: nothing written');
    app.ws.close();
  } finally { release(); await listening.catch(() => {}); await link.close({ quitting: true }); }
  // A first start with nothing kept writes the name it published.
  const first = slowTailscaleLink(null);
  first.release();
  await first.link.listen({ port: 0 });
  await first.link.tailnetSettled();
  assert.deepEqual(first.written, ['hub.tail1234.ts.net']);
  await first.link.close({ quitting: true });
});

/**
 * A hub that welcomes any app with these fields, then sends each of `then` (a routes message, or 'close:<reason>' to
 * close the link with that reason). @param {Record<string, *>} fields @param {(string|Record<string, *>)[]} [then]
 */
async function fakeHub(fields, then = []) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1', path: DEVICES_LINK_PATH });
  await new Promise((resolve) => wss.on('listening', resolve));
  /** @type {*[]} */
  const hellos = [];
  /** @type {*[]} */
  const said = [];
  let n = 0;
  wss.on('connection', (ws) => ws.on('message', (d) => {
    const m = JSON.parse(String(d));
    if (m.type !== 'hello') { said.push(m); return; }
    hellos.push(m);
    ws.send(JSON.stringify({ type: 'welcome', protocol: DEVICES_PROTOCOL_VERSION, hub: { name: 'fake' }, machine: m.machine, heartbeatMs: 60000, agents: false, ...fields }));
    if (n++ > 0) return;
    for (const step of then) {
      if (typeof step === 'string') ws.close(1000, step.slice('close:'.length));
      else ws.send(JSON.stringify(step));
    }
  }));
  const port = /** @type {*} */ (wss.address()).port;
  return { url: `ws://127.0.0.1:${port}${DEVICES_LINK_PATH}`, port, hellos, said, close: () => new Promise((resolve) => { for (const c of wss.clients) c.terminate(); wss.close(resolve); }) };
}

/** A paired app whose saved routes are these (the hub's own address first, so it is the one that answers). @param {number} port @param {{kind: string, url: string}[]} routes */
async function pairedApp(port, routes) {
  const secrets = new MemorySecretStore();
  await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ hubUrl: `http://127.0.0.1:${port}`, machine: 'mac', token: 't', routes, routesOrdered: true }));
  /** @type {string[]} */
  const lines = [];
  const client = createDeviceClient({ secrets, studioMcp: STUDIO_MCP, hostname: 'mac', platform: 'darwin', timing: CLIENT_TIMING, log: (l) => lines.push(l), onAgentPort: () => {} });
  const kept = async () => JSON.parse(String(await secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME))).routes;
  return { client, lines, kept };
}

test('the app keeps the saved address of a route the welcome names without one', async () => {
  const hub = await fakeHubWith((url) => ({ welcome: { routes: [{ kind: 'manual', url }, { kind: 'tailscale', url: null }], ordered: true, routesComplete: true }, then: [] }));
  const saved = [{ kind: 'manual', url: hub.url }, { kind: 'tailscale', url: NOWHERE }];
  const { client, lines, kept } = await pairedApp(hub.port, saved);
  try {
    client.start();
    await waitFor(() => lines.some((l) => l.startsWith('connected to the hub')), 5000, 'the welcome');
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(await kept(), saved, 'the tailnet route stays while the hub has not published it');
    assert.ok(!lines.some((l) => l.startsWith("kept the hub's routes")), 'nothing changed, nothing written');
  } finally { await client.stop(); await hub.close(); }
});

test('a routes message that puts a route back is kept, even when it matches the list the connection started with', async () => {
  // The 21:24Z order: saved [hub, tailnet]; the welcome says [hub] only; the routes message a moment later says
  // [hub, tailnet] again. Before, that second list equalled the stale one in hand and was never saved.
  const hub = await fakeHubWith((url) => ({
    welcome: { routes: [{ kind: 'manual', url }], ordered: true, routesComplete: true },
    then: [{ type: 'routes', routes: [{ kind: 'manual', url }, { kind: 'tailscale', url: TAIL }], ordered: true, routesComplete: true }],
  }));
  const both = [{ kind: 'manual', url: hub.url }, { kind: 'tailscale', url: TAIL }];
  const { client, lines, kept } = await pairedApp(hub.port, both);
  try {
    client.start();
    await waitFor(() => lines.filter((l) => l.startsWith("kept the hub's routes")).length >= 2, 5000, 'both lists written in turn');
    assert.deepEqual(lines.filter((l) => l.startsWith("kept the hub's routes")), ["kept the hub's routes: manual", "kept the hub's routes: manual, tailscale"]);
    assert.deepEqual(await kept(), both);
  } finally { await client.stop(); await hub.close(); }
});

/**
 * A hub whose welcome and follow-up messages are made from its own URL. @param {(url: string) => {welcome: Record<string, *>, then: Record<string, *>[]}} make
 */
async function fakeHubWith(make) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1', path: DEVICES_LINK_PATH });
  await new Promise((resolve) => wss.on('listening', resolve));
  const port = /** @type {*} */ (wss.address()).port;
  const url = `ws://127.0.0.1:${port}${DEVICES_LINK_PATH}`;
  const { welcome, then } = make(url);
  const state = { url, port, hellos: /** @type {*[]} */ ([]), welcomed: 0, sentThen: false, close: () => new Promise((resolve) => { for (const c of wss.clients) c.terminate(); wss.close(resolve); }) };
  wss.on('connection', (ws) => ws.on('message', (d) => {
    const m = JSON.parse(String(d));
    if (m.type !== 'hello') return;
    state.hellos.push(m);
    ws.send(JSON.stringify({ type: 'welcome', protocol: DEVICES_PROTOCOL_VERSION, hub: { name: 'fake' }, machine: m.machine, heartbeatMs: 60000, agents: false, ...welcome }));
    state.welcomed++;
    if (state.sentThen) return;
    // The routes message comes after the app has had time to write the welcome's list (the order of 21:24Z).
    setTimeout(() => { for (const step of then) ws.send(JSON.stringify(step)); state.sentThen = true; }, 100);
  }));
  return state;
}

test('the next hello says why the last link ended, from the app\'s side; a stopping app says why to the hub', async () => {
  const hub = await fakeHub({ routes: [], ordered: true, routesComplete: true }, ['close:the hub is stopping']);
  const { client, lines } = await pairedApp(hub.port, [{ kind: 'manual', url: hub.url }]);
  try {
    client.start();
    await waitFor(() => hub.hellos.length >= 2, 5000, 'the app to come back');
    assert.equal(hub.hellos[0].lastClose, undefined, 'the first hello has nothing to tell');
    assert.equal(hub.hellos[1].lastClose.reason, 'the hub closed it: the hub is stopping');
    assert.equal(hub.hellos[1].lastClose.route, 'manual');
    assert.ok(lines.some((l) => l.includes('the link via manual ended: the hub closed it: the hub is stopping')));
    await client.stop('the app is quitting (the test)');
    await waitFor(() => hub.said.some((m) => m.type === 'bye'), 5000, 'the bye');
    assert.equal(hub.said.find((m) => m.type === 'bye').reason, 'the app is quitting (the test)');
  } finally { await client.stop(); await hub.close(); }
});

test('the hub\'s Activity says why an app left (its bye), and what the app said about its last link', async () => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const link = createDeviceLink({
    machines: () => new Map([['mac', { id: 'mac', enabled: false, state: 'down', machine: { transport: { kind: 'device' } } }]]),
    activity, rules, authorize: async () => ({ device: 'mac' }),
  });
  try {
    await link.listen({ port: 0 });
    const ws = new WebSocket(/** @type {string} */ (link.url), { headers: { authorization: 'Bearer t' } });
    ws.on('error', () => {});
    /** @type {*[]} */
    const got = [];
    ws.on('message', (d) => got.push(JSON.parse(String(d))));
    await new Promise((resolve) => ws.on('open', resolve));
    ws.send(JSON.stringify({ type: 'hello', protocol: DEVICES_PROTOCOL_VERSION, machine: 'mac', client: { version: 'test' }, lastClose: { reason: 'the hub sent nothing for 60 s (3 heartbeats missed)', at: '2026-12-12T21:27:51.000Z', route: 'lan' } }));
    await waitFor(() => got.some((m) => m.type === 'welcome'), 5000, 'the welcome');
    assert.ok(activity.list().some((e) => e.kind === 'event' && /app connected .*; its last link ended at 2026-12-12T21:27:51.000Z because the hub sent nothing for 60 s/.test(e.message)));
    ws.send(JSON.stringify({ type: 'bye', reason: 'the app is quitting (the self-updater, to install 3.0.215)' }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    ws.terminate();
    await waitFor(() => activity.list().some((e) => e.kind === 'event' && e.message === 'app disconnected (the app closed it: the app is quitting (the self-updater, to install 3.0.215))'), 5000, 'the disconnect line with the bye');
  } finally { await link.close({ quitting: true }); }
});
