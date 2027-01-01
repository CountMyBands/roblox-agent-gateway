// The hub's LAN listener follows this PC's LAN address (deviceLink.js followLan), and failed device dials reach the
// hub's log: the app reports each failed route with its cause (route-results), the hub writes one line per cause.
// 2026-12-12: the hub's Wi-Fi address went away, the hub kept listening on it until its next start, and a machine
// whose Tailscale route was blocked looped with nothing in the hub's log.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
import WebSocket from 'ws';
import { createDeviceLink } from '../src/machines/deviceLink.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { makeSelfSignedCert } from '../src/tls/hubCert.js';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME, DEVICES_LINK_PATH, DEVICES_PROTOCOL_VERSION } from '../src/constants/devices.js';
import { closing, createDeviceClient, createGateway } from './closing.mjs';
import { MOCK, endLeftoverChildren, mockMachine, testDeps, tmpDir, waitFor } from './helpers.mjs';

after(() => { endLeftoverChildren('devices-lan-follow.test.mjs'); });

/** Whether a TCP connection to host:port is taken. @param {string} host @param {number} port */
const opens = (host, port) => new Promise((resolve) => {
  const s = net.connect(port, host, () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false));
});

/** Whether a TLS handshake with host:port completes. @param {string} host @param {number} port */
const shakes = (host, port) => new Promise((resolve) => {
  const s = tls.connect({ host, port, rejectUnauthorized: false }, () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false));
});

/**
 * One hub device link on a LAN address the test moves, with one connected app ('laptop') on loopback.
 * @param {{routesWorkedFile?: string, said?: (port: number) => string}} [o] said: the route URL the app's hello names (default its loopback one)
 */
async function linkWithApp(o = {}) {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const box = { lan: /** @type {string|null} */ ('127.0.0.2') };
  const machines = new Map([['laptop', { id: 'laptop', enabled: false, state: 'disabled', machine: { id: 'laptop', transport: { kind: 'device' } } }]]);
  const link = closing(createDeviceLink({
    machines: () => machines, activity, rules, lanAt: () => box.lan, hubTls: async () => makeSelfSignedCert(),
    authorize: async (req) => (req.headers.authorization === 'Bearer laptop-token' ? { device: 'laptop' } : null),
    timing: { heartbeatMs: 40, missedHeartbeats: 1000, helloTimeoutMs: 20_000, requestTimeoutMs: 2000, infoTimeoutMs: 200 },
    routesWorkedFile: o.routesWorkedFile ?? null,
  }));
  const at = await link.listen({ port: 0, lan: false });
  await link.setLan(true);
  const ws = closing(new WebSocket(`ws://127.0.0.1:${at.port}${DEVICES_LINK_PATH}`, { headers: { authorization: 'Bearer laptop-token' } }), 'terminate');
  /** @type {*[]} */
  const got = [];
  ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.type === 'ping') ws.send(JSON.stringify({ type: 'pong', t: m.t })); got.push(m); });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const routeUrl = o.said ? o.said(at.port) : `ws://127.0.0.1:${at.port}${DEVICES_LINK_PATH}`;
  ws.send(JSON.stringify({ type: 'hello', protocol: DEVICES_PROTOCOL_VERSION, machine: 'laptop', route: 'manual', routeUrl, hostname: 'laptop', os: 'win32', client: { version: '3.0.0-test' }, capabilities: [] }));
  await waitFor(() => got.some((m) => m.type === 'welcome'), 3000, 'the welcome');
  const lines = () => activity.list().filter((e) => e.kind === 'event').map((e) => String(e.message));
  return { link, port: at.port, box, ws, got, lines, activity, close: async () => { ws.terminate(); await link.close({ quitting: true }); } };
}

test('the LAN listener follows this PC\'s LAN address: it moves at the next beat, connected apps get the new route, and it closes when there is none', async () => {
  const h = await linkWithApp();
  try {
    const welcome = h.got.find((m) => m.type === 'welcome');
    assert.deepEqual(welcome.routes.filter((r) => r.kind === 'lan').map((r) => r.url), [`ws://127.0.0.2:${h.port}${DEVICES_LINK_PATH}`], 'the welcome names the address it listens on');
    assert.equal(await shakes('127.0.0.2', h.port), true, 'TLS on the first address');

    // The address changes (Wi-Fi gone, a new DHCP server): no restart, no settings change.
    h.box.lan = '127.0.0.3';
    await waitFor(() => h.link.listening.lan === '127.0.0.3', 3000, 'the listener on the new address');
    assert.equal(await shakes('127.0.0.3', h.port), true, 'TLS on the new address');
    assert.equal(await opens('127.0.0.2', h.port), false, 'the old address is closed');
    assert.ok(h.lines().some((l) => l === "this PC's LAN address changed (127.0.0.2 → 127.0.0.3): the device port follows it"), h.lines().join('\n'));
    await waitFor(() => h.got.some((m) => m.type === 'routes' && m.routes.some((r) => r.url === `ws://127.0.0.3:${h.port}${DEVICES_LINK_PATH}`)), 3000, 'the connected app told its new route');
    assert.deepEqual(h.link.routes().filter((r) => r.kind === 'lan').map((r) => r.url), [`ws://127.0.0.3:${h.port}${DEVICES_LINK_PATH}`]);

    // Unchanged: nothing moves and nothing more is said.
    const said = h.got.filter((m) => m.type === 'routes').length;
    const logged = h.lines().length;
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(h.got.filter((m) => m.type === 'routes').length, said, 'no routes message while the address stays');
    assert.equal(h.lines().filter((l) => /LAN address changed/.test(l)).length, 1);
    assert.ok(h.lines().length >= logged);

    // No LAN address at all: the listener closes and the LAN route leaves the list.
    h.box.lan = null;
    await waitFor(() => h.link.listening.lan === null, 3000, 'the LAN listener closed');
    assert.equal(await opens('127.0.0.3', h.port), false);
    assert.deepEqual(h.link.routes().filter((r) => r.kind === 'lan'), []);
    // DEVICES_ROUTES_HOLD_UNFOUND: the app is told the LAN entry has no address now, so it keeps the one it had.
    await waitFor(() => h.got.some((m) => m.type === 'routes' && m.routesComplete === true && m.routes.some((r) => r.kind === 'lan' && r.url === null)), 3000, 'the app told the LAN route has no address now');

    // Back: it opens again.
    h.box.lan = '127.0.0.2';
    await waitFor(() => h.link.listening.lan === '127.0.0.2', 3000, 'open again');
    assert.equal(await shakes('127.0.0.2', h.port), true);
    assert.equal(await opens('127.0.0.1', h.port), true, 'this PC\'s port was never touched');
  } finally { await h.close(); }
});

test('the LAN switched off is never reopened by an address change', async () => {
  const h = await linkWithApp();
  try {
    await h.link.setLan(false);
    assert.equal(h.link.listening.lan, null);
    h.box.lan = '127.0.0.3';
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(h.link.listening.lan, null, 'devices.allowLan off: no listener');
    assert.equal(await opens('127.0.0.3', h.port), false);
    assert.ok(!h.lines().some((l) => /LAN address changed/.test(l)));
  } finally { await h.close(); }
});

test('an app that fell back to a lower route starts on the top one once it answers again, never on the route it was on last (after a hub restart every app stayed on Tailscale, 2026-12-14)', async () => {
  const dataDir = tmpDir();
  const code = '636363';
  const gw = await createGateway({
    machines: [mockMachine('win')], dataDir, port: 0, devicePort: 0, mode: 'full',
    deps: testDeps({ addMachines: { randomCode: () => code }, devices: { timing: { heartbeatMs: 100, missedHeartbeats: 200, helloTimeoutMs: 20_000, requestTimeoutMs: 20_000, infoTimeoutMs: 20_000 } } }),
  });
  const base = gw.url.replace(/\/mcp$/, '');
  const made = await fetch(`${base}/api/devices/pairing`, { method: 'POST', headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() } });
  assert.equal(made.status, 201);
  const port = gw.devices.listening.port;
  // The top route: a second address of the same hub (a relay to its device port) that the test takes down and back up.
  const top = { down: true, dials: 0 };
  const relay = net.createServer((s) => {
    top.dials += 1;
    if (top.down) { s.destroy(); return; }
    const up = net.connect(port, '127.0.0.1');
    s.pipe(up).pipe(s);
    up.on('error', () => s.destroy());
    s.on('error', () => up.destroy());
  });
  await new Promise((r) => relay.listen(0, '127.0.0.1', r));
  const relayPort = /** @type {*} */ (relay.address()).port;
  const topUrl = `ws://127.0.0.1:${relayPort}${DEVICES_LINK_PATH}`;
  const lower = `ws://127.0.0.1:${port}${DEVICES_LINK_PATH}`;

  const secrets = new MemorySecretStore();
  const make = () => createDeviceClient({
    secrets, placeHost: /** @type {*} */ (new FakePlaceHost({ machine: 'laptop-l', os: 'mac', remote: false, clock: new FakeClock() })),
    version: '3.0.0-test', hostname: 'laptop-l', platform: 'darwin', log: () => {},
    timing: { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 5000, missedHeartbeats: 200 },
    studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'laptop-l-studio', MOCK_STUDIOS: JSON.stringify([]) } },
  });
  let client = make();
  const inUse = () => gw.devices.routeList('laptop_l').find((r) => r.state === 'inUse')?.url;
  try {
    await client.pair({ hubUrl: `http://127.0.0.1:${port}`, code });
    const p = JSON.parse(String(await secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME)));
    await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ ...p, routes: [{ kind: 'manual', url: topUrl }, { kind: 'manual', url: lower }], routesOrdered: true }));
    // The hub's list for this machine names the same two, in that order (each welcome sends it and the app keeps it).
    gw.store.set({ by: 'test', rule: 'devices.routes', scope: 'machine', target: 'laptop_l', value: [`127.0.0.1:${relayPort}`, `127.0.0.1:${port}`] });
    client.start();
    await waitFor(() => client.state.state === 'connected' && inUse() === lower, 8000, 'fallen back to the lower route');
    assert.ok(top.dials >= 1, 'the top route was tried first');
    await client.stop();

    // The top route answers again; the app starts (an update, a restart). A pairing from 3.0.218 that names the lower
    // route as its last one changes nothing.
    top.down = false;
    const kept = JSON.parse(String(await secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME)));
    await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ ...kept, lastRoute: lower }));
    client = make();
    client.start();
    await waitFor(() => client.state.state === 'connected' && inUse() === topUrl, 8000, `on the top route at the start (in use: ${inUse()})`);
    assert.deepEqual(JSON.parse(String(await secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME))).routes.map((/** @type {*} */ r) => r.url), [topUrl, lower], 'the list order itself is unchanged');
  } finally {
    await client.stop();
    await new Promise((r) => relay.close(r));
    await gw.close();
  }
});
