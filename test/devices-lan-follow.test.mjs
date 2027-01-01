// The hub's LAN listener follows this PC's LAN address (deviceLink.js followLan), and failed device dials reach the
// hub's log: the app reports each failed route with its cause (route-results), the hub writes one line per cause.
// 2026-12-12: the hub's Wi-Fi address went away, the hub kept listening on it until its next start, and a machine
// whose Tailscale route was blocked looped with nothing in the hub's log.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import WebSocket from 'ws';
import { createDeviceLink } from '../src/machines/deviceLink.js';
import { dialOrder } from '../src/devices/routes.js';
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
    deps: testDeps({ addMachines: { randomCode: () => code }, devices: { timing: { heartbeatMs: 100, missedHeartbeats: 200, helloTimeoutMs: 20_000, requestTimeoutMs: 20_000, infoTimeoutMs: 20_000 } } }),
  });
  const base = gw.url.replace(/\/mcp$/, '');
  const made = await fetch(`${base}/api/devices/pairing`, { method: 'POST', headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() } });
  assert.equal(made.status, 201);
  const port = gw.devices.listening.port;
  // A port nothing listens on: the dial fails before it reaches any hub (Windows takes up to ~2 s to refuse a closed
  // loopback port, so the dial's limit is above that, or a busy run reads a time-out instead).
  const closed = net.createServer();
  await new Promise((r) => closed.listen(0, '127.0.0.1', r));
  const deadPort = /** @type {*} */ (closed.address()).port;
  await new Promise((r) => closed.close(r));

  const secrets = new MemorySecretStore();
  const lines = [];
  const client = createDeviceClient({
    secrets, placeHost: /** @type {*} */ (new FakePlaceHost({ machine: 'laptop-r', os: 'mac', remote: false, clock: new FakeClock() })),
    version: '3.0.0-test', hostname: 'laptop-r', platform: 'darwin', log: (l) => lines.push(l),
    timing: { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 5000, missedHeartbeats: 200 },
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

test("the route list carries why an offline route failed (Devices' grey line), kept through a later try that gives no cause; and every address a new device may be given", async () => {
  const h = await linkWithApp();
  try {
    // The welcome named LAN (127.0.0.2) and nothing else here (no tailnet); a route added by hand to this machine's list.
    h.link.routesChanged();
    const lanUrl = `ws://127.0.0.2:${h.port}${DEVICES_LINK_PATH}`;
    h.ws.send(JSON.stringify({ type: 'route-results', results: [{ url: lanUrl, ok: false, reason: 'connect ETIMEDOUT 127.0.0.2:1' }] }));
    await waitFor(() => (h.link.routeList('laptop') ?? []).some((r) => r.kind === 'lan' && r.state === 'offline'), 3000, 'the LAN route offline');
    assert.equal(h.link.routeList('laptop').find((r) => r.kind === 'lan').reason, 'connect ETIMEDOUT 127.0.0.2:1');
    // The app's better-route check gives no cause: the last one stays.
    h.ws.send(JSON.stringify({ type: 'route-results', results: [{ url: lanUrl, ok: false }] }));
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(h.link.routeList('laptop').find((r) => r.kind === 'lan').reason, 'connect ETIMEDOUT 127.0.0.2:1');
    // It answers: no cause any more.
    h.ws.send(JSON.stringify({ type: 'route-results', results: [{ url: lanUrl, ok: true }] }));
    await waitFor(() => h.link.routeList('laptop').find((r) => r.kind === 'lan').state === 'standby', 3000, 'standby');
    assert.equal(h.link.routeList('laptop').find((r) => r.kind === 'lan').reason, undefined);

    // The addresses a new device may be given: what is open now, following the LAN address.
    assert.deepEqual(h.link.hubUrls(), [{ kind: 'lan', url: `http://127.0.0.2:${h.port}` }]);
    h.box.lan = '127.0.0.3';
    await waitFor(() => h.link.hubUrls()[0]?.url === `http://127.0.0.3:${h.port}`, 3000, 'the new LAN address offered');
    assert.deepEqual(h.link.hubUrl(), { kind: 'lan', url: `http://127.0.0.3:${h.port}` });
  } finally { await h.close(); }
});

test('the app tries the routes below the one in use too, only to report them with their cause (never moves there); the pairing window gets every address', async () => {
  const dataDir = tmpDir();
  const code = '626262';
  const gw = await createGateway({
    machines: [mockMachine('win')], dataDir, port: 0, devicePort: 0, mode: 'full',
    deps: testDeps({ addMachines: { randomCode: () => code }, devices: { timing: { heartbeatMs: 100, missedHeartbeats: 200, helloTimeoutMs: 20_000, requestTimeoutMs: 20_000, infoTimeoutMs: 20_000 } } }),
  });
  const base = gw.url.replace(/\/mcp$/, '');
  const made = await fetch(`${base}/api/devices/pairing`, { method: 'POST', headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() } });
  assert.equal(made.status, 201);
  const body = await made.json();
  assert.ok(Array.isArray(body.hubs), 'the window gets the list (empty here: the device port is on this PC only)');
  const port = gw.devices.listening.port;
  const closed = net.createServer();
  await new Promise((r) => closed.listen(0, '127.0.0.1', r));
  const deadPort = /** @type {*} */ (closed.address()).port;
  await new Promise((r) => closed.close(r));

  const secrets = new MemorySecretStore();
  const lines = [];
  const client = createDeviceClient({
    secrets, placeHost: /** @type {*} */ (new FakePlaceHost({ machine: 'laptop-b', os: 'mac', remote: false, clock: new FakeClock() })),
    version: '3.0.0-test', hostname: 'laptop-b', platform: 'darwin', log: (l) => lines.push(l),
    timing: { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 5000, missedHeartbeats: 200, betterRouteCheckMs: 150, betterRouteProbeMs: 3000 }, // probe above Windows' ~2 s refusal
    studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'laptop-b-studio', MOCK_STUDIOS: JSON.stringify([]) } },
  });
  try {
    await client.pair({ hubUrl: `http://127.0.0.1:${port}`, code });
    const p = JSON.parse(String(await secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME)));
    const good = `ws://127.0.0.1:${port}${DEVICES_LINK_PATH}`;
    const dead = `ws://127.0.0.1:${deadPort}${DEVICES_LINK_PATH}`;
    // The one in use first, a dead one below it: the app never dials the dead one to connect.
    await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ ...p, routes: [{ kind: 'manual', url: good }, { kind: 'manual', url: dead }], routesOrdered: true }));
    client.start();
    await waitFor(() => client.state.state === 'connected', 8000, 'connected on the first route');
    // The hub's own welcome lists none of these (devices.routes names lan and tailscale; neither is open in a test), so the
    // app keeps that list: put ours back as the hub's, through a routes message, for the check to walk.
    const hubLines = () => gw.activity.list().filter((e) => e.kind === 'event' && e.machine === 'laptop_b').map((e) => String(e.message));
    gw.store.set({ by: 'test', rule: 'devices.routes', scope: 'machine', target: 'laptop_b', value: [`127.0.0.1:${port}`, `127.0.0.1:${deadPort}`] });
    gw.devices.routesChanged();
    await waitFor(() => hubLines().some((l) => l.includes(`could not reach the hub via ${dead} (`)), 8000, `the lower route's try reported: ${hubLines().join(' | ')}`);
    assert.match(hubLines().find((l) => l.includes(dead)), /\(connect ECONNREFUSED 127\.0\.0\.1:\d+\)/);
    const list = gw.devices.routeList('laptop_b');
    assert.equal(list.find((r) => r.url === dead)?.state, 'offline');
    assert.match(String(list.find((r) => r.url === dead)?.reason), /ECONNREFUSED/);
    assert.equal(list.find((r) => r.url === good)?.state, 'inUse', 'it stays on the route in use');
    assert.equal(client.state.state, 'connected');
  } finally {
    await client.stop();
    await gw.close();
  }
});

test("a route counts as one that has worked from a machine once it carried the link or answered there, kept on disk across the hub's restarts (only then is its failing on Devices' card)", async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'device-routes.json');
  const h = await linkWithApp({ routesWorkedFile: file });
  try {
    h.link.routesChanged();
    const lanUrl = `ws://127.0.0.2:${h.port}${DEVICES_LINK_PATH}`;
    const lanOf = () => h.link.routeList('laptop').find((r) => r.kind === 'lan');
    // The app came in on another address: the LAN route has never worked from it, and failing it stays so.
    assert.equal(lanOf().worked, false);
    h.ws.send(JSON.stringify({ type: 'route-results', results: [{ url: lanUrl, ok: false, reason: 'connect ETIMEDOUT 127.0.0.2:1' }] }));
    await waitFor(() => lanOf().state === 'offline', 3000, 'the LAN route offline');
    assert.equal(lanOf().worked, false, 'never worked from here: no card line');
    assert.equal(fs.existsSync(file), false, 'nothing kept yet');
    // It answers once: kept; failing later is news.
    h.ws.send(JSON.stringify({ type: 'route-results', results: [{ url: lanUrl, ok: true }] }));
    await waitFor(() => lanOf().state === 'standby', 3000, 'standby');
    assert.equal(lanOf().worked, true);
    const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.ok(kept.machines.laptop.lan.since, 'kept per machine and route');
    assert.equal(kept.machines.laptop.tailscale, undefined);
    h.ws.send(JSON.stringify({ type: 'route-results', results: [{ url: lanUrl, ok: false, reason: 'connect ETIMEDOUT 127.0.0.2:1' }] }));
    await waitFor(() => lanOf().state === 'offline', 3000, 'offline again');
    assert.equal(lanOf().worked, true, 'it worked before: its failing is on the card');
  } finally { await h.close(); }

  // The hub's next start reads it back, before the app says anything.
  const again = createDeviceLink({ machines: () => new Map(), activity: new Activity(createRegistry()), rules: createRegistry(), authorize: async () => null, routesWorkedFile: file });
  try {
    assert.equal(again.routeList('laptop').find((r) => r.id === 'lan')?.worked, true);
    assert.equal(again.routeList('laptop').find((r) => r.id === 'tailscale')?.worked, false);
    assert.equal(again.routeList('other').find((r) => r.id === 'lan')?.worked, false, 'per machine');
  } finally { await again.close({ quitting: true }); }
});

test('the route an app came in on has worked from it (its hello names it); a file the hub cannot read is one Activity line and none worked', async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'device-routes.json');
  const h = await linkWithApp({ routesWorkedFile: file, said: (port) => `ws://127.0.0.2:${port}${DEVICES_LINK_PATH}` });
  try {
    await waitFor(() => fs.existsSync(file), 3000, 'kept at the hello');
    assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).machines.laptop.lan);
    assert.equal(h.link.routeList('laptop').find((r) => r.kind === 'lan').worked, true);
  } finally { await h.close(); }

  fs.writeFileSync(file, '{ not json');
  const activity = new Activity(createRegistry());
  const bad = createDeviceLink({ machines: () => new Map(), activity, rules: createRegistry(), authorize: async () => null, routesWorkedFile: file });
  try {
    assert.equal(bad.routeList('laptop').find((r) => r.id === 'lan')?.worked, false);
    assert.ok(activity.list().some((e) => String(e.message).includes('could not read the routes machines have used')));
  } finally { await bad.close({ quitting: true }); }
  const next = await linkWithApp({ routesWorkedFile: file, said: (port) => `ws://127.0.0.2:${port}${DEVICES_LINK_PATH}` });
  try {
    assert.equal(next.link.routeList('laptop').find((r) => r.kind === 'lan').worked, true);
    assert.equal(fs.readFileSync(file, 'utf8'), '{ not json');
  } finally { await next.close(); }
});

test('the app dials its routes in list order; only a higher route the route check just found answering goes first', () => {
  const list = [{ kind: 'lan', url: 'ws://a' }, { kind: 'tailscale', url: 'ws://b' }, { kind: 'manual', url: 'ws://c' }];
  assert.deepEqual(dialOrder(list, 'ws://b').map((r) => r.url), ['ws://b', 'ws://a', 'ws://c']);
  assert.equal(dialOrder(list, 'ws://a'), list, 'already first');
  assert.equal(dialOrder(list, 'ws://gone'), list, 'no longer listed: list order');
  assert.equal(dialOrder(list, null), list, 'nothing found by the check: list order');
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
