// What an app keeps of the hub's addresses, and the hub's ports as settings. An app never loses a route because one
// message left it out (DEVICES_ROUTES_HOLD_UNFOUND): 2026-12-12 21:24Z, the hub welcomed every app ~1 s before
// `tailscale serve` returned, so each was told the LAN was its only route; the apps kept that and skipped the corrected
// list, and one off the home network could not reach the hub after its next start. The ports (the user, 2026-12-08):
// devices.port applies at the next start, and the apps connected when it changes learn it at once (nextPort) and find the
// hub there after the restart; the agents' endpoint on a paired machine takes the hub's gateway port (network.port, the
// welcome's agentPort). Everything listens on loopback (127.0.0.1, and 127.0.0.2 for the "LAN") on free ports; the hubs
// the apps reach are small fakes that welcome any token.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import WebSocket, { WebSocketServer } from 'ws';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { createDeviceLink } from '../src/machines/deviceLink.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { makeSelfSignedCert } from '../src/tls/hubCert.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME, DEVICES_LINK_PATH, DEVICES_PROTOCOL_VERSION } from '../src/constants/devices.js';
import { closing, createDeviceClient, startDevice } from './closing.mjs';
import { MOCK, waitFor } from './helpers.mjs';

const CLIENT_TIMING = { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 5000 };
const STUDIO_MCP = { kind: 'local', command: process.execPath, args: [MOCK], env: {} };
const TAIL = 'ws://hub.tail1234.ts.net:4760/devices';
const NOWHERE = 'ws://nowhere.invalid:9/devices';
const RESERVED = new Set([4747, 4748, 4750, 4760, 5747, 5750, 5760, 5761, 5871, 34871]);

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

/** A free loopback port, never one a real gateway uses. @returns {Promise<number>} */
async function freePort() {
  for (;;) {
    const s = net.createServer();
    await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
    const port = /** @type {*} */ (s.address()).port;
    await new Promise((resolve) => s.close(resolve));
    if (!RESERVED.has(port)) return port;
  }
}

/**
 * A hub that welcomes any app, on 127.0.0.1:port (0: a free one). fields: of the welcome; for the nth welcome (from 0), made with its own URL.
 * then: what it sends 50 ms after the nth welcome, once the app has had time to write that one's list (the order of 21:24Z).
 * @param {number} port @param {Record<string, *>|((url: string, n: number) => Record<string, *>)} fields @param {(url: string, n: number) => Record<string, *>[]} [then]
 */
async function fakeHub(port, fields, then = () => []) {
  const wss = new WebSocketServer({ port, host: '127.0.0.1', path: DEVICES_LINK_PATH });
  await new Promise((resolve) => wss.on('listening', resolve));
  const at = /** @type {*} */ (wss.address()).port;
  const url = `ws://127.0.0.1:${at}${DEVICES_LINK_PATH}`;
  /** @type {*[]} */
  const hellos = [];
  wss.on('connection', (ws) => ws.on('message', (d) => {
    const m = JSON.parse(String(d));
    if (m.type !== 'hello') return;
    const n = hellos.push(m) - 1;
    ws.send(JSON.stringify({ type: 'welcome', protocol: DEVICES_PROTOCOL_VERSION, hub: { name: 'fake' }, machine: m.machine, heartbeatMs: 60000, routes: [], agents: true, ...(typeof fields === 'function' ? fields(url, n) : fields) }));
    setTimeout(() => { for (const step of then(url, n)) ws.send(JSON.stringify(step)); }, 50);
  }));
  return closing({ url, port: at, hellos, close: () => new Promise((resolve) => { for (const c of wss.clients) c.terminate(); wss.close(resolve); }) });
}

/** A secret store holding a pairing with the hub at port. @param {number} port @param {Record<string, *>} [extra] */
async function paired(port, extra = {}) {
  const secrets = new MemorySecretStore();
  await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ hubUrl: `http://127.0.0.1:${port}`, machine: 'mac', token: 't', routes: [], ...extra }));
  return secrets;
}
const pairingOf = async (secrets) => JSON.parse(String(await secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME)));

/** A paired app. ports: the agents' ports the hub said. @param {MemorySecretStore} secrets */
function pairedApp(secrets) {
  /** @type {string[]} */
  const lines = [];
  /** @type {*[]} */
  const ports = [];
  const client = createDeviceClient({ secrets, studioMcp: STUDIO_MCP, hostname: 'mac', platform: 'darwin', timing: CLIENT_TIMING, formFactor: async () => null, log: (l) => lines.push(l), onAgentPort: (p) => ports.push(p) });
  return { client, lines, ports };
}

// ------------------------------------------------------------------ routes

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
  const quit = link.close({ quitting: true });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(!calls.some((a) => a.includes('off')), 'nothing unpublished while the publish is still going');
  release();
  await quit;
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

test('the app keeps the saved address of a route the welcome names without one, and a routes message that puts a route back is kept, even when it matches the list the connection started with', async () => {
  // The 21:24Z order: saved [hub, tailnet]; the welcome says [hub] only; the routes message a moment later says
  // [hub, tailnet] again. Before, that second list equalled the stale one in hand and was never saved.
  const list = (/** @type {*[]} */ ...routes) => ({ routes, ordered: true, routesComplete: true });
  const manual = (/** @type {string} */ url) => ({ kind: 'manual', url });
  const tail = { kind: 'tailscale', url: TAIL };
  const unfound = { kind: 'tailscale', url: null };
  const hub = await fakeHub(0,
    (url, n) => (n ? list(manual(url), unfound) : list(manual(url))),
    // On its next link the tailnet has no address yet; a route more at the end, so the test sees that welcome was read.
    (url, n) => [{ type: 'routes', ...(n ? list(manual(url), unfound, manual(NOWHERE)) : list(manual(url), tail)) }]);
  const both = [manual(hub.url), tail];
  const secrets = await paired(hub.port, { routes: both, routesOrdered: true });
  const { client, lines } = pairedApp(secrets);
  const kept = () => lines.filter((l) => l.startsWith("kept the hub's routes"));
  try {
    client.start();
    await waitFor(() => kept().length >= 2, 5000, 'both lists written in turn');
    assert.deepEqual(kept(), ["kept the hub's routes: manual", "kept the hub's routes: manual, tailscale"]);
    assert.deepEqual((await pairingOf(secrets)).routes, both);
    client.reconnect();
    await waitFor(() => kept().length >= 3, 5000, 'the last list written');
    assert.deepEqual(kept().slice(2), ["kept the hub's routes: manual, tailscale, manual"], 'the tailnet route never left the list');
    assert.deepEqual((await pairingOf(secrets)).routes, [...both, manual(NOWHERE)], 'its saved address stays while the hub has not published it');
  } finally { await client.stop(); await hub.close(); }
});

// ------------------------------------------------------------------ ports

test('a new device port is told to connected apps at once (routes and nextPort), and in every welcome until the restart', async () => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  let next = /** @type {number|null} */ (null);
  const link = createDeviceLink({
    machines: () => new Map([['mac', { id: 'mac', enabled: false, state: 'down', machine: { transport: { kind: 'device' } } }]]),
    activity, rules, authorize: async () => ({ device: 'mac' }), lanAt: () => '127.0.0.2', hubTls: async () => makeSelfSignedCert(),
    nextPort: () => next, agentPort: () => rules.get('network.port'),
  });
  try {
    const at = await link.listen({ port: 0, lan: false });
    await link.setLan(true);
    next = at.port; // the rule says the port open now: nothing moves
    const app = await rawApp(/** @type {string} */ (link.url));
    assert.equal(app.welcome().nextPort, undefined);
    assert.equal(app.welcome().agentPort, 4747, "the hub's gateway port, for the agents' endpoint");
    // The tailnet is not published here: its entry comes without an address (DEVICES_ROUTES_HOLD_UNFOUND).
    assert.deepEqual(app.welcome().routes, [{ kind: 'lan', url: `ws://127.0.0.2:${at.port}${DEVICES_LINK_PATH}` }, { kind: 'tailscale', url: null }]);

    // The setting changes: the connected app is told at once, with the LAN route on both ports, the open one first.
    next = await freePort();
    link.portChanged();
    await waitFor(() => app.got.some((m) => m.type === 'routes'), 5000, 'the routes message');
    const told = app.got.find((m) => m.type === 'routes');
    assert.equal(told.nextPort, next);
    assert.equal(told.agentPort, 4747);
    assert.deepEqual(told.routes.map((r) => r.url), [`ws://127.0.0.2:${at.port}${DEVICES_LINK_PATH}`, `ws://127.0.0.2:${next}${DEVICES_LINK_PATH}`, null]);
    assert.ok(activity.list().some((e) => e.kind === 'event' && e.message.includes(`device port moves to ${next} at the next start`)));
    // An app that connects before the restart hears it in its welcome.
    const later = await rawApp(/** @type {string} */ (link.url));
    assert.equal(later.welcome().nextPort, next);
    app.ws.close();
    later.ws.close();
  } finally { await link.close({ quitting: true }); }
});

test('the app keeps a new device port, finds the hub there after its restart, and its paired address moves with it', async () => {
  const [oldPort, newPort] = [await freePort(), await freePort()];
  const secrets = await paired(oldPort);
  const before = await fakeHub(oldPort, { nextPort: newPort, agentPort: 4747 });
  const { client, lines, ports } = pairedApp(secrets);
  /** @type {Awaited<ReturnType<typeof fakeHub>>|null} */
  let after = null;
  try {
    client.start();
    await waitFor(async () => (await pairingOf(secrets)).nextPort === newPort, 5000, 'the app to keep the next port');
    assert.equal((await pairingOf(secrets)).hubUrl, `http://127.0.0.1:${oldPort}`, 'the paired address stays until the hub has moved');
    assert.equal((await pairingOf(secrets)).agentPort, 4747);
    assert.deepEqual(ports, [4747]);

    // The hub restarts on the new port.
    await before.close();
    after = await fakeHub(newPort, { agentPort: 4747 });
    await waitFor(() => after?.hellos.length, 10000, 'the app to find the hub on its new port');
    await waitFor(async () => (await pairingOf(secrets)).hubUrl === `http://127.0.0.1:${newPort}`, 5000, 'the paired address to move');
    assert.equal((await pairingOf(secrets)).nextPort, null);
    assert.ok(lines.some((l) => l.includes(`the hub moved to http://127.0.0.1:${newPort}`)), lines.join('\n'));
    assert.equal(client.state.state, 'connected');
  } finally {
    await client.stop();
    await before.close().catch(() => {});
    await after?.close();
  }
});

test("the agents' endpoint opens on the hub's gateway port kept with the pairing, and moves when the hub says another", async () => {
  const [hubPort, kept, moved] = [await freePort(), await freePort(), await freePort()];
  const secrets = await paired(hubPort, { agentPort: kept });
  const hub = await fakeHub(hubPort, { agentPort: moved });
  const device = await startDevice({ secrets, studioMcp: STUDIO_MCP, hostname: 'mac', platform: 'darwin', timing: CLIENT_TIMING, formFactor: async () => null });
  /** @param {number} port */
  const answers = (port) => fetch(`http://127.0.0.1:${port}/mcp`).then((r) => r.status, () => 'refused');
  try {
    await waitFor(() => device.agentMcp?.port === moved, 10000, 'the endpoint to move to the port the hub said');
    assert.equal(await answers(moved), 405, 'the endpoint answers there');
    assert.equal(await answers(kept), 'refused', 'and no longer on the old port');
    await waitFor(async () => (await pairingOf(secrets)).agentPort === moved, 5000, 'the port to be kept for the next start');
    await waitFor(() => hub.hellos.some((h) => h.agentMcp === `http://127.0.0.1:${moved}/mcp`), 5000, 'the hub to hear the new address');
  } finally {
    await device.stop();
    await hub.close();
  }
});
