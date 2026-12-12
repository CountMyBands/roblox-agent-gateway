// The hub's LAN listener follows this PC's LAN address (deviceLink.js followLan), and failed device dials reach the
// hub's log: the app reports each failed route with its cause (route-results), the hub writes one line per cause.
// 2026-12-12: the hub's Wi-Fi address went away, the hub kept listening on it until its next start, and a machine
// whose Tailscale route was blocked looped with nothing in the hub's log.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
import WebSocket from 'ws';
import { createGateway } from '../src/core/gateway.js';
import { createDeviceClient } from '../src/devices/client.js';
import { createDeviceLink } from '../src/machines/deviceLink.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { makeSelfSignedCert } from '../src/tls/hubCert.js';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME, DEVICES_LINK_PATH, DEVICES_PROTOCOL_VERSION } from '../src/constants/devices.js';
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

/** One hub device link on a LAN address the test moves, with one connected app ('laptop') on loopback. */
async function linkWithApp() {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const box = { lan: /** @type {string|null} */ ('127.0.0.2') };
  const machines = new Map([['laptop', { id: 'laptop', enabled: false, state: 'disabled', machine: { id: 'laptop', transport: { kind: 'device' } } }]]);
  const link = createDeviceLink({
    machines: () => machines, activity, rules, lanAt: () => box.lan, hubTls: async () => makeSelfSignedCert(),
    authorize: async (req) => (req.headers.authorization === 'Bearer laptop-token' ? { device: 'laptop' } : null),
    timing: { heartbeatMs: 40, missedHeartbeats: 1000, helloTimeoutMs: 2000, requestTimeoutMs: 2000, infoTimeoutMs: 200 },
  });
  const at = await link.listen({ port: 0, lan: false });
  await link.setLan(true);
  const ws = new WebSocket(`ws://127.0.0.1:${at.port}${DEVICES_LINK_PATH}`, { headers: { authorization: 'Bearer laptop-token' } });
  /** @type {*[]} */
  const got = [];
  ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.type === 'ping') ws.send(JSON.stringify({ type: 'pong', t: m.t })); got.push(m); });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const routeUrl = `ws://127.0.0.1:${at.port}${DEVICES_LINK_PATH}`;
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
    await waitFor(() => h.got.some((m) => m.type === 'routes' && !m.routes.some((r) => r.kind === 'lan')), 3000, 'the app told the LAN route is gone');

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

test('a failed route the app reports is one Activity line per machine, route and cause; again only once it answered or the cause changed', async () => {
  const h = await linkWithApp();
  try {
    const dead = 'ws://10.9.9.9:4760/devices';
    const report = (results) => h.ws.send(JSON.stringify({ type: 'route-results', results }));
    const failed = () => h.lines().filter((l) => l.startsWith("the app on 'laptop' could not reach the hub via ws://10.9.9.9"));
    report([{ url: dead, ok: false, reason: 'connect ETIMEDOUT 10.9.9.9:4760' }]);
    await waitFor(() => failed().length === 1, 3000, 'the first line');
    assert.match(failed()[0], /via ws:\/\/10\.9\.9\.9:4760\/devices \(connect ETIMEDOUT 10\.9\.9\.9:4760\); it is connected via manual \(ws:\/\/127\.0\.0\.1:\d+\/devices\)$/);
    assert.equal(h.activity.list().filter((e) => e.kind === 'event' && /could not reach/.test(e.message))[0].machine, 'laptop', 'the line names the machine');
    // The same cause again, and a probe that gives no cause (the app's better-route check): nothing new.
    report([{ url: dead, ok: false, reason: 'connect ETIMEDOUT 10.9.9.9:4760' }]);
    report([{ url: dead, ok: false }]);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(failed().length, 1);
    // Another cause: a new line.
    report([{ url: dead, ok: false, reason: 'getaddrinfo ENOTFOUND' }]);
    await waitFor(() => failed().length === 2, 3000, 'a new cause');
    // It answered, then failed again the same way: a new line.
    report([{ url: dead, ok: true }]);
    report([{ url: dead, ok: false, reason: 'getaddrinfo ENOTFOUND' }]);
    await waitFor(() => failed().length === 3, 3000, 'failing again after it answered');
    // An app from before reasons: one line without a cause.
    report([{ url: 'ws://10.8.8.8:4760/devices', ok: false }]);
    await waitFor(() => h.lines().some((l) => /could not reach the hub via ws:\/\/10\.8\.8\.8:4760\/devices; it is connected/.test(l)), 3000, 'no cause given');
  } finally { await h.close(); }
});

test('a failed TLS handshake on the device port is one Activity line per address and cause in a row', async () => {
  const h = await linkWithApp();
  try {
    const broken = () => new Promise((resolve) => {
      const raw = net.connect(h.port, '127.0.0.2', () => raw.end(Buffer.from([0x16, 0x03, 0x01, 0x00, 0x05, 1, 2, 3, 4, 5])));
      raw.on('close', resolve); raw.on('error', resolve); raw.resume();
    });
    await broken();
    await broken();
    const tlsLines = () => h.lines().filter((l) => /^a TLS connection to the device port on 127\.0\.0\.2:\d+ from 127\.0\.0\.1 failed before the link opened/.test(l));
    await waitFor(() => tlsLines().length === 1, 3000, 'the line');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(tlsLines().length, 1, 'once in a row');
    assert.equal(await shakes('127.0.0.2', h.port), true, 'the port still serves TLS');
  } finally { await h.close(); }
});

test('the app reports each route that failed with its cause, and the hub logs it once the app gets through', async () => {
  const dataDir = tmpDir();
  const code = '616161';
  const gw = await createGateway({
    machines: [mockMachine('win')], dataDir, port: 0, devicePort: 0, mode: 'full',
    deps: testDeps({ addMachines: { randomCode: () => code }, devices: { timing: { heartbeatMs: 100, missedHeartbeats: 30, helloTimeoutMs: 500, requestTimeoutMs: 20_000, infoTimeoutMs: 1000 } } }),
  });
  const base = gw.url.replace(/\/mcp$/, '');
  const made = await fetch(`${base}/api/devices/pairing`, { method: 'POST', headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() } });
  assert.equal(made.status, 201);
  const port = gw.devices.listening.port;
  // A port nothing listens on: the dial fails before it reaches any hub.
  const closed = net.createServer();
  await new Promise((r) => closed.listen(0, '127.0.0.1', r));
  const deadPort = /** @type {*} */ (closed.address()).port;
  await new Promise((r) => closed.close(r));

  const secrets = new MemorySecretStore();
  const lines = [];
  const client = createDeviceClient({
    secrets, placeHost: /** @type {*} */ (new FakePlaceHost({ machine: 'laptop-r', os: 'mac', remote: false, clock: new FakeClock() })),
    version: '3.0.0-test', hostname: 'laptop-r', platform: 'darwin', log: (l) => lines.push(l),
    timing: { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 600, missedHeartbeats: 30 },
    studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'laptop-r-studio', MOCK_STUDIOS: JSON.stringify([]) } },
  });
  try {
    await client.pair({ hubUrl: `http://127.0.0.1:${port}`, code });
    const p = JSON.parse(String(await secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME)));
    const deadUrl = `ws://127.0.0.1:${deadPort}${DEVICES_LINK_PATH}`;
    await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ ...p, routes: [{ kind: 'manual', url: deadUrl }, { kind: 'manual', url: `ws://127.0.0.1:${port}${DEVICES_LINK_PATH}` }], routesOrdered: true }));
    client.start();
    await waitFor(() => client.state.state === 'connected', 8000, 'connected on the second route');
    const hubLines = () => gw.activity.list().filter((e) => e.kind === 'event' && e.machine === 'laptop_r').map((e) => String(e.message));
    await waitFor(() => hubLines().some((l) => l.includes(`could not reach the hub via ${deadUrl} (`)), 3000, `the hub's line: ${hubLines().join(' | ')}`);
    assert.match(hubLines().find((l) => l.includes(deadUrl)), /\(connect ECONNREFUSED 127\.0\.0\.1:\d+\); it is connected via manual/);
  } finally {
    await client.stop();
    await gw.close();
  }
});
