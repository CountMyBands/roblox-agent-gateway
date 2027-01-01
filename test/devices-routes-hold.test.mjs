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
import { createDeviceLink } from '../src/machines/deviceLink.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME, DEVICES_LINK_PATH, DEVICES_PROTOCOL_VERSION } from '../src/constants/devices.js';
import { closing, createDeviceClient } from './closing.mjs';
import { MOCK, waitFor } from './helpers.mjs';

const CLIENT_TIMING = { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 5000 };
const STUDIO_MCP = { kind: 'local', command: process.execPath, args: [MOCK], env: {} };
const TAIL = 'ws://hub.tail1234.ts.net:4760/devices';
const NOWHERE = 'ws://nowhere.invalid:9/devices';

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
