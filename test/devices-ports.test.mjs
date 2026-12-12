// The hub's ports as settings (the user, 2026-12-08): devices.port applies at
// the next start, and the apps connected when it changes learn it at once
// (nextPort) and find the hub there after the restart; the agents' endpoint on
// a paired machine takes the hub's gateway port (network.port, the welcome's
// agentPort). Everything listens on loopback (127.0.0.1, and 127.0.0.2 for the
// "LAN") on free ports; the hubs the app reaches after a "restart" are small
// fakes that welcome any token.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import WebSocket, { WebSocketServer } from 'ws';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { createRulesApplier } from '../src/core/rulesApplied.js';
import { createDeviceLink } from '../src/machines/deviceLink.js';
import { createDeviceClient } from '../src/devices/client.js';
import { startDevice } from '../src/devices/index.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { makeSelfSignedCert } from '../src/tls/hubCert.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME, DEVICES_LINK_PATH, DEVICES_PROTOCOL_VERSION } from '../src/constants/devices.js';
import { MOCK, waitFor } from './helpers.mjs';

const RESERVED = new Set([4747, 4748, 4750, 4760, 5747, 5750, 5760, 5761, 5871, 34871]);
const CLIENT_TIMING = { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 400 };
const STUDIO_MCP = { kind: 'local', command: process.execPath, args: [MOCK], env: {} };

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

/** An app's raw link with a token, and every message it got. @param {string} url */
async function rawApp(url) {
  const ws = new WebSocket(url, { headers: { authorization: 'Bearer t' } });
  const got = [];
  ws.on('message', (d) => got.push(JSON.parse(String(d))));
  ws.on('error', () => {});
  await new Promise((resolve) => ws.on('open', resolve));
  ws.send(JSON.stringify({ type: 'hello', protocol: DEVICES_PROTOCOL_VERSION, machine: 'mac', hostname: 'mac', os: 'darwin', client: { version: 'test' } }));
  await waitFor(() => got.some((m) => m.type === 'welcome'), 5000, 'the welcome');
  return { ws, got, welcome: () => got.find((m) => m.type === 'welcome') };
}

/** A hub that welcomes any app with these fields, on 127.0.0.1:port. @param {number} port @param {Record<string, *>} fields */
async function fakeHub(port, fields) {
  const wss = new WebSocketServer({ port, host: '127.0.0.1', path: DEVICES_LINK_PATH });
  await new Promise((resolve) => wss.on('listening', resolve));
  const hellos = [];
  wss.on('connection', (ws) => ws.on('message', (d) => {
    const m = JSON.parse(String(d));
    if (m.type !== 'hello') return;
    hellos.push(m);
    ws.send(JSON.stringify({ type: 'welcome', protocol: DEVICES_PROTOCOL_VERSION, hub: { name: 'fake' }, machine: m.machine, heartbeatMs: 60000, routes: [], agents: true, ...fields }));
  }));
  return { hellos, close: () => new Promise((resolve) => { for (const c of wss.clients) c.terminate(); wss.close(resolve); }) };
}

/** A secret store holding a pairing with the hub at port. @param {number} port @param {Record<string, *>} [extra] */
async function paired(port, extra = {}) {
  const secrets = new MemorySecretStore();
  await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ hubUrl: `http://127.0.0.1:${port}`, machine: 'mac', token: 't', routes: [], ...extra }));
  return secrets;
}
const pairingOf = async (secrets) => JSON.parse(String(await secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME)));

test('devices.port is a hub-only safety rail that applies at the next start; network.port is the agents\' port on every machine', () => {
  const r = createRegistry();
  const def = r.def('devices.port');
  assert.equal(def.default, 4760);
  assert.equal(def.safetyRail, true, 'agents cannot change it');
  assert.equal(def.applies, 'app-restart');
  assert.deepEqual(def.scopes, ['global']);
  assert.equal(r.def('network.port').default, 4747);
});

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

test('a hub on a dev or test port (nextPort null) never says its port moves', async () => {
  const rules = createRegistry();
  const link = createDeviceLink({ machines: () => new Map([['mac', { id: 'mac', enabled: false, state: 'down', machine: { transport: { kind: 'device' } } }]]), activity: new Activity(rules), rules, authorize: async () => ({ device: 'mac' }) });
  try {
    await link.listen({ port: 0 });
    const app = await rawApp(/** @type {string} */ (link.url));
    assert.equal(app.welcome().nextPort, undefined);
    assert.equal(app.welcome().agentPort, undefined, 'not said: the app keeps what it has');
    app.ws.close();
  } finally { await link.close({ quitting: true }); }
});

test('devices.port changing tells the device link at once; the same value again does nothing', async () => {
  const rules = createRegistry();
  const calls = [];
  const apply = createRulesApplier({ rules, activity: new Activity(rules), backends: () => [], devices: { setLan: async () => {}, portChanged: () => calls.push('port') } });
  await apply();
  assert.deepEqual(calls, []);
  rules.useValues({ global: { 'devices.port': 4800 } });
  await apply();
  await apply();
  assert.deepEqual(calls, ['port']);
});

test('the app keeps a new device port, finds the hub there after its restart, and its paired address moves with it', async () => {
  const [oldPort, newPort] = [await freePort(), await freePort()];
  const secrets = await paired(oldPort);
  const before = await fakeHub(oldPort, { nextPort: newPort, agentPort: 4747 });
  const ports = [];
  const lines = [];
  const client = createDeviceClient({ secrets, studioMcp: STUDIO_MCP, hostname: 'mac', platform: 'darwin', timing: CLIENT_TIMING, log: (l) => lines.push(l), onAgentPort: (p) => ports.push(p) });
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
  const device = await startDevice({ secrets, studioMcp: STUDIO_MCP, hostname: 'mac', platform: 'darwin', timing: CLIENT_TIMING });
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
