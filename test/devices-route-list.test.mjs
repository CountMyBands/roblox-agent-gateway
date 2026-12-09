// A paired machine's route list (devices.routes, the user 2026-12-09, like T3's Environments): the setting's
// entries, the app dialling the hub's list in that order and nothing else, and the hub sending each app its own
// list, falling back down it when a route fails, and saying which one is in use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { checkValue, routeEntryOf, t } from '../src/rules/define.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { routesOf } from '../src/devices/routes.js';
import { DEVICES_LINK_PATH } from '../src/constants/devices.js';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';
import { createGateway } from '../src/core/gateway.js';
import { createDeviceClient } from '../src/devices/client.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { FakePlaceHost, FakeClock } from '../src/machines/placeHostFake.js';
import { mockMachine, testDeps, tmpDir, waitFor, MOCK } from './helpers.mjs';

const CODE = '424242';
// One frozen clock for the hub's link and the app's (as devices-link.test.mjs): a busy test run never misses heartbeats.
const LINK_CLOCK = new FakeClock();
const link = (host, port, scheme = 'ws') => `${scheme}://${host}:${port}${DEVICES_LINK_PATH}`;

test('devices.routes entries: lan, tailscale, or an address added by hand; anything else is refused with a plain line', () => {
  assert.deepEqual(routeEntryOf('lan'), { id: 'lan', kind: 'lan' });
  assert.deepEqual(routeEntryOf(' tailscale '), { id: 'tailscale', kind: 'tailscale' });
  assert.deepEqual(routeEntryOf('hub.example.com:4760'), { id: 'hub.example.com:4760', kind: 'manual', host: 'hub.example.com', port: 4760, secure: false });
  assert.deepEqual(routeEntryOf('https://10.0.0.5'), { id: 'https://10.0.0.5', kind: 'manual', host: '10.0.0.5', port: null, secure: true });
  for (const bad of ['', 'lan tailscale', 'user@host', 'host/path', 'host:99999', 'ftp://host', 42]) assert.equal(routeEntryOf(bad), null, String(bad));
  // As the Settings list writes them: objects, a hand-added route with its own name.
  assert.deepEqual(routeEntryOf({ kind: 'lan' }), { id: 'lan', kind: 'lan' });
  assert.deepEqual(routeEntryOf({ kind: 'manual', name: 'Office VPN', address: '10.8.0.4:4760' }), { id: '10.8.0.4:4760', kind: 'manual', name: 'Office VPN', host: '10.8.0.4', port: 4760, secure: false });
  for (const bad of [{ kind: 'lan', address: 'x' }, { kind: 'manual' }, { kind: 'manual', address: 'lan' }, { kind: 'manual', name: 'x\ny', address: 'h' }, { kind: 'manual', address: 'h', extra: 1 }]) assert.equal(routeEntryOf(bad), null, JSON.stringify(bad));
  assert.equal(checkValue(t.list('route'), [{ kind: 'lan' }, { kind: 'tailscale' }, { kind: 'manual', name: 'Office', address: '10.8.0.4' }]), null);
  assert.match(String(checkValue(t.list('route'), ['lan', { kind: 'lan' }])), /each route once/);
  const type = t.list('route');
  assert.equal(checkValue(type, ['lan', 'tailscale']), null);
  assert.equal(checkValue(type, ['tailscale', 'lan', '192.168.1.9:4760']), null, 'any order, an address added');
  assert.match(String(checkValue(type, ['lan', 'user@host'])), /must be routes/);
  assert.match(String(checkValue(type, ['lan', 'lan'])), /each route once/);
  const rule = createRegistry().list().find((r) => r.id === 'devices.routes');
  assert.deepEqual(rule?.default, ['lan', 'tailscale'], 'the LAN first, then Tailscale');
  assert.deepEqual(rule?.scopes, ['machine']);
});

test('routesOf: a list the hub orders for this machine is dialled as given and nothing else; without one, the old order and the paired address', () => {
  const LAN = link('192.168.1.40', 4760);
  const TAILNET = link('hub.tail0a1b2c.ts.net', 4760);
  const p = { hubUrl: 'http://hub.test:4760', routes: [{ kind: 'tailscale', url: TAILNET }, { kind: 'lan', url: LAN }] };
  assert.deepEqual(routesOf({ ...p, routesOrdered: true }), [{ kind: 'tailscale', url: TAILNET }, { kind: 'lan', url: LAN }], 'Tailscale moved up: dialled first');
  assert.deepEqual(routesOf({ ...p, routes: [{ kind: 'lan', url: LAN }], routesOrdered: true }), [{ kind: 'lan', url: LAN }], 'a route left out is never dialled, not even the paired address');
  assert.deepEqual(routesOf(p).map((r) => r.kind), ['lan', 'tailscale', 'manual'], 'an older hub: by kind, then the paired address');
  assert.deepEqual(routesOf({ ...p, routes: [], routesOrdered: true }).map((r) => r.kind), ['manual'], 'nothing named yet: the paired address');
});

/** A TCP proxy to the hub's device port that can be cut. @param {number} target */
async function proxy(target) {
  const sockets = new Set();
  const server = net.createServer((c) => {
    const up = net.connect(target, '127.0.0.1');
    sockets.add(c); sockets.add(up);
    c.pipe(up); up.pipe(c);
    const end = () => { c.destroy(); up.destroy(); };
    for (const s of [c, up]) { s.on('close', end); s.on('error', end); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = /** @type {*} */ (server.address()).port;
  return { port, base: `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => { for (const s of sockets) s.destroy(); server.close(resolve); }) };
}

test("the hub sends each app its own route list: a route added by hand is dialled, the link falls back down the list when one fails, and Devices says which one is in use", async () => {
  const gw = await createGateway({
    machines: [mockMachine('win')], dataDir: tmpDir(), port: 0, devicePort: 0, mode: 'full',
    deps: testDeps({ addMachines: { randomCode: () => CODE }, devices: { timing: { heartbeatMs: 100, missedHeartbeats: 3, helloTimeoutMs: 500, requestTimeoutMs: 3000 }, now: LINK_CLOCK.now } }),
  });
  const base = gw.url.replace(/\/mcp$/, '');
  /** @param {string} method @param {string} route @param {*} [body] */
  const api = async (method, route, body) => {
    const res = await fetch(`${base}/api${route}`, { method, headers: { 'content-type': 'application/json', [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const first = await proxy(gw.devices.listening.port);
  const second = await proxy(gw.devices.listening.port);
  const secrets = new MemorySecretStore();
  const lines = [];
  const client = createDeviceClient({
    secrets, placeHost: /** @type {*} */ (new FakePlaceHost({ machine: 'laptop', os: 'mac', remote: false, clock: new FakeClock() })),
    version: '3.0.0-test', hostname: 'laptop', platform: 'darwin', log: (l) => lines.push(l),
    timing: { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 400, missedHeartbeats: 8 }, now: LINK_CLOCK.now,
    studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'laptop-studio' } },
  });
  try {
    assert.equal((await api('POST', '/devices/pairing')).status, 201);
    await client.pair({ hubUrl: first.base, code: CODE });
    // Its list: the first address, then the second, both added by hand (this test hub has no LAN or tailnet).
    const set = await api('POST', '/settings', { rule: 'devices.routes', scope: 'machine', target: 'laptop', value: [`127.0.0.1:${first.port}`, `127.0.0.1:${second.port}`] });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    client.start();
    await waitFor(() => gw.devices.describe('laptop').connected, 15000, 'the app to connect');
    assert.equal(gw.devices.describe('laptop').routeUrl, link('127.0.0.1', first.port), 'the first route in the list');
    const map = async () => (await api('GET', '/devices-map')).body.machines.find((m) => m.id === 'laptop');
    await waitFor(async () => (await map())?.reach?.routes?.[0]?.state === 'inUse', 5000, 'the first route in use');
    let routes = (await map()).reach.routes;
    assert.deepEqual(routes.map((r) => [r.id, r.kind, r.found]), [[`127.0.0.1:${first.port}`, 'manual', 'hand'], [`127.0.0.1:${second.port}`, 'manual', 'hand']]);
    assert.equal(routes[0].url, link('127.0.0.1', first.port));

    // The first route fails: the link falls back to the next one in the list.
    await first.close();
    await waitFor(() => gw.devices.describe('laptop').routeUrl === link('127.0.0.1', second.port), 15000, 'the fall back to the second route');
    await waitFor(async () => (await map())?.reach?.routes?.[1]?.state === 'inUse', 5000, 'the second route in use');
    routes = (await map()).reach.routes;
    assert.equal(routes[0].state, 'offline', 'the first one failed');
    assert.equal((await map()).reach.via, 'manual');
  } finally {
    await client.stop();
    await second.close();
    await gw.close();
  }
});

test("the device link carries what SSH did: a Studio's play processes, its log places, the account and Studio's Assistant settings; it stops only a Studio's play processes", async () => {
  const gw = await createGateway({
    machines: [mockMachine('win')], dataDir: tmpDir(), port: 0, devicePort: 0, mode: 'full',
    deps: testDeps({ addMachines: { randomCode: () => CODE }, devices: { timing: { heartbeatMs: 100, missedHeartbeats: 3, helloTimeoutMs: 500, requestTimeoutMs: 3000 }, now: LINK_CLOCK.now } }),
  });
  const base = gw.url.replace(/\/mcp$/, '');
  const fake = /** @type {*} */ (new FakePlaceHost({ machine: 'laptop', os: 'windows', remote: false, clock: new FakeClock() }));
  const studio = fake.addProcess({ placeId: 77, commandLine: 'RobloxStudio -placeId 77' });
  const [server, ...players] = fake.addPlayTest(studio, 2);
  const other = fake.addProcess({ commandLine: 'notepad.exe' });
  fake.logPlaces = [{ pid: studio, placeId: 77, file: null }];
  fake.account = { userId: '123', settings: { 123: '{"a":1}' } };
  const client = createDeviceClient({
    secrets: new MemorySecretStore(), placeHost: fake, version: '3.0.0-test', hostname: 'laptop', platform: 'win32', log: () => {},
    timing: { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 400, missedHeartbeats: 8 }, now: LINK_CLOCK.now,
    studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'laptop-studio' } },
  });
  try {
    const res = await fetch(`${base}/api/devices/pairing`, { method: 'POST', headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() } });
    assert.equal(res.status, 201);
    await client.pair({ hubUrl: `http://127.0.0.1:${gw.devices.listening.port}`, code: CODE });
    client.start();
    await waitFor(() => gw.devices.describe('laptop').connected, 15000, 'the app to connect');
    const host = /** @type {*} */ (gw.devices.placeHost(gw.backends.get('laptop')));
    assert.deepEqual((await host.playChildren(studio)).sort(), [server, ...players].sort());
    assert.deepEqual((await host.studioLogPlaces()).map((l) => l.pid), [studio]);
    assert.deepEqual(await host.readStudioAccount(), { userId: '123', log: (await fake.readStudioAccount()).log, settings: '{"a":1}' });
    await host.writeAssistantSettings('123', '{"b":2}');
    assert.deepEqual(fake.settingsWrites.at(-1), { userId: '123', text: '{"b":2}' });
    await assert.rejects(host.writeAssistantSettings('../x', '{}'), /digits only/);
    await assert.rejects(host.stopProcesses([players[0], other]), new RegExp(`not a Studio's play process here: ${other}`), 'never a process outside a play test');
    assert.ok(fake.processes.has(players[0]), 'nothing stopped when one is refused');
    await host.stopProcesses([server, ...players]);
    assert.deepEqual(await host.playChildren(studio), []);
  } finally {
    await client.stop();
    await gw.close();
  }
});
