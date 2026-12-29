// Tunnels over the device link (machines/linkTunnel.js, devices/tunnels.js, devices/tunnelPipes.js): what ssh -R and
// ssh -L did for a machine reached over SSH, for a machine paired by code. A real hub (createGateway) and a real app
// (createDeviceClient) on one machine, paired by code; one frozen clock for both (as devices-route-list.test.mjs), so a
// busy test run never misses a heartbeat.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import { createGateway } from '../src/core/gateway.js';
import { createDeviceClient } from '../src/devices/client.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { FakePlaceHost, FakeClock } from '../src/machines/placeHostFake.js';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';
import { DEVICES_TUNNEL_CHUNK_BYTES } from '../src/constants/devices.js';
import { HEALTH_PING_TIMEOUT_MS } from '../src/constants/health.js';
import { TRANSFER_RELAY_TOKEN_HEADER, TRANSFER_RELAY_TOKEN_SECRET_NAME } from '../src/constants/transfer.js';
import { endLeftoverChildren, mockMachine, testDeps, tmpDir, waitFor, MOCK } from './helpers.mjs';

// A failed test once left the app's mock Studio MCP running and the check hung on it (2026-12-11): end any left.
after(() => { endLeftoverChildren('devices-tunnel.test.mjs'); });

const CODE = '424242';
// Requests get 20 s, not 3: the hub and the app share this process, and a test run busy enough to stall it 3 s (two mock
// Studio MCPs spawning as the app connects) timed out the first tunnel.listen ("did not answer tunnel.listen within
// 3 s", then 'up' on the retry) and the hub's mcp.open, whose retry the app ran after its stop: the leftover above.
const REQUEST_TIMEOUT_MS = 20_000;
const LINK_CLOCK = new FakeClock();
const SAID = { up: () => 'up', dropped: (e) => `dropped (${e})`, failed: (e) => `failed: ${e}` };
/** Bigger than several pieces, so the bytes cross in more than one tunnel-data each way. */
const PAYLOAD_BYTES = DEVICES_TUNNEL_CHUNK_BYTES * 5 + 123;

/** A free port on loopback (taken and let go). */
async function freePort() {
  const s = net.createServer();
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  const { port } = /** @type {*} */ (s.address());
  await new Promise((resolve) => s.close(resolve));
  return port;
}

/** A TCP echo server on loopback that counts its open connections. */
async function echoServer() {
  const open = new Set();
  const server = net.createServer((c) => {
    open.add(c);
    c.on('close', () => open.delete(c));
    c.on('error', () => {});
    c.pipe(c);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: /** @type {*} */ (server.address()).port, open, close: () => new Promise((resolve) => { for (const c of open) c.destroy(); server.close(resolve); }) };
}

/** Sends `bytes` to a port and reads as many back; resolves with them and the still-open socket. @param {number} port @param {Buffer} bytes */
async function roundTrip(port, bytes) {
  const socket = net.connect(port, '127.0.0.1');
  const got = [];
  let size = 0;
  await new Promise((resolve, reject) => {
    socket.on('error', reject);
    socket.on('data', (c) => { got.push(c); size += c.length; if (size >= bytes.length) resolve(undefined); });
    socket.on('close', () => reject(new Error(`closed after ${size} of ${bytes.length} bytes`)));
    socket.write(bytes);
  });
  socket.removeAllListeners('close');
  socket.removeAllListeners('error');
  socket.on('error', () => {});
  return { back: Buffer.concat(got), socket };
}

/** A hub and a paired app ('laptop') on this machine, connected. @param {{tunnels?: *}} [o] */
async function linked({ tunnels } = {}) {
  const gw = await createGateway({
    machines: [mockMachine('win')], dataDir: tmpDir(), port: 0, devicePort: 0, mode: 'full',
    deps: testDeps({ addMachines: { randomCode: () => CODE }, devices: { timing: { heartbeatMs: 100, missedHeartbeats: 3, helloTimeoutMs: 500, requestTimeoutMs: REQUEST_TIMEOUT_MS }, now: LINK_CLOCK.now } }),
  });
  const base = gw.url.replace(/\/mcp$/, '');
  const lines = [];
  const client = createDeviceClient({
    secrets: new MemorySecretStore(), placeHost: /** @type {*} */ (new FakePlaceHost({ machine: 'laptop', os: 'windows', remote: false, clock: new FakeClock() })),
    version: '3.0.0-test', hostname: 'laptop', platform: 'win32', log: (l) => lines.push(l),
    timing: { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 400, missedHeartbeats: 8 }, now: LINK_CLOCK.now,
    studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'laptop-studio' } },
    ...(tunnels ? { tunnels } : {}),
  });
  const res = await fetch(`${base}/api/devices/pairing`, { method: 'POST', headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() } });
  assert.equal(res.status, 201);
  await client.pair({ hubUrl: `http://127.0.0.1:${gw.devices.listening.port}`, code: CODE });
  client.start();
  await waitFor(() => gw.devices.describe('laptop').connected, 15000, 'the app to connect');
  return { gw, client, lines, close: async () => { await client.stop(); await gw.close(); } };
}

test('R: a server on the hub\'s loopback is reached at the app\'s loopback port, both ways in many pieces; L: a server on the app\'s machine is reached at the hub\'s port', async () => {
  const { gw, client, close } = await linked();
  const hubEcho = await echoServer();
  const appEcho = await echoServer();
  try {
    assert.equal(gw.devices.canTunnel('laptop'), true, 'its hello offers tunnel.listen and tunnel.connect');
    assert.equal(gw.devices.canTunnel('win'), false, 'never a machine the hub reaches another way');
    assert.ok(gw.devices.describe('laptop').capabilities.includes('tunnel.listen'));

    // R: the app listens on its loopback; each connection reaches the hub's echo server.
    const appPort = await freePort();
    const lines = [];
    const r = gw.devices.tunnel('laptop', { direction: 'R', port: hubEcho.port, remotePort: appPort, said: SAID, retryMinMs: 50, retryMaxMs: 200, log: (l) => lines.push(l) });
    r.start();
    await waitFor(() => r.state() === 'up', 5000, 'the R tunnel to come up');
    assert.deepEqual(lines, ['up']);
    assert.deepEqual(client.tunnels().listening, [appPort]);
    const bytes = crypto.randomBytes(PAYLOAD_BYTES);
    const out = await roundTrip(appPort, bytes);
    assert.equal(out.back.length, bytes.length);
    assert.ok(out.back.equals(bytes), 'every byte came back in order');
    assert.equal(hubEcho.open.size, 1, "the hub's server got one connection");
    out.socket.destroy();
    await waitFor(() => hubEcho.open.size === 0, 5000, 'the close to reach the hub side');

    // L: the hub listens on its loopback; each connection reaches the echo server on the app's machine.
    const hubPort = await freePort();
    const l = gw.devices.tunnel('laptop', { direction: 'L', port: hubPort, remotePort: appEcho.port, said: SAID, retryMinMs: 50, retryMaxMs: 200 });
    l.start();
    await waitFor(() => l.state() === 'up', 5000, 'the L tunnel to come up');
    const back = await roundTrip(hubPort, bytes);
    assert.ok(back.back.equals(bytes), 'every byte came back through L');
    assert.equal(appEcho.open.size, 1);
    back.socket.end();
    await waitFor(() => appEcho.open.size === 0, 5000, 'the end to reach the app side');

    // Stopping a tunnel stops the app's listener there.
    r.stop();
    assert.equal(r.state(), 'stopped');
    await waitFor(() => client.tunnels().listening.length === 0, 5000, 'the app to stop listening');
    l.stop();
    await assert.rejects(roundTrip(hubPort, Buffer.from('x')), /ECONNREFUSED|closed/);
  } finally {
    await hubEcho.close();
    await appEcho.close();
    await close();
  }
});

test('the app refuses any address but loopback, and ids or ports the hub would never send', async () => {
  const { gw, close } = await linked();
  const appEcho = await echoServer();
  try {
    const port = await freePort();
    await assert.rejects(gw.devices.call('laptop', 'tunnel.listen', { id: '00112233aabbccdd', port, host: '0.0.0.0' }), /uses only 127\.0\.0\.1, never '0\.0\.0\.0'/);
    await assert.rejects(gw.devices.call('laptop', 'tunnel.listen', { id: '00112233aabbccdd', port, host: '192.168.1.5' }), /uses only 127\.0\.0\.1/);
    await assert.rejects(gw.devices.call('laptop', 'tunnel.connect', { conn: 'h900', port: appEcho.port, host: '192.168.1.5' }), /uses only 127\.0\.0\.1, never '192\.168\.1\.5'/);
    await assert.rejects(gw.devices.call('laptop', 'tunnel.connect', { conn: 'h901', port: appEcho.port, host: 'localhost' }), /uses only 127\.0\.0\.1/);
    await assert.rejects(gw.devices.call('laptop', 'tunnel.listen', { id: '../x', port }), /not a tunnel id/);
    await assert.rejects(gw.devices.call('laptop', 'tunnel.listen', { id: '00112233aabbccdd', port: 0 }), /not a port/);
    await assert.rejects(gw.devices.call('laptop', 'tunnel.connect', { conn: 'a1', port: appEcho.port }), /not a connection id/);
    assert.equal(appEcho.open.size, 0, 'nothing was connected');
    // Nothing on a port: the connect fails with why, it never hangs.
    await assert.rejects(gw.devices.call('laptop', 'tunnel.connect', { conn: 'h902', port }), /nothing answers on 127\.0\.0\.1/);
  } finally {
    await appEcho.close();
    await close();
  }
});

test('every connection closes when the link drops; the tunnel comes back up with the app', async () => {
  const { gw, client, close } = await linked();
  const hubEcho = await echoServer();
  try {
    const appPort = await freePort();
    const lines = [];
    const r = gw.devices.tunnel('laptop', { direction: 'R', port: hubEcho.port, remotePort: appPort, said: SAID, retryMinMs: 50, retryMaxMs: 200, log: (l) => lines.push(l) });
    r.start();
    await waitFor(() => r.state() === 'up', 5000, 'the R tunnel to come up');
    const out = await roundTrip(appPort, Buffer.from('hello'));
    assert.equal(out.back.toString(), 'hello');
    const closed = new Promise((resolve) => out.socket.once('close', resolve));
    assert.equal(hubEcho.open.size, 1);

    client.reconnect();
    await closed;
    await waitFor(() => hubEcho.open.size === 0, 5000, "the hub side's connection to close");
    await waitFor(() => r.state() !== 'up', 5000, 'the tunnel to go down');
    assert.ok(lines.some((l) => /^dropped \(the device link to 'laptop' closed/.test(l)), lines.join('\n'));

    // The app is back: the tunnel is set up again on the new connection.
    await waitFor(() => gw.devices.describe('laptop').connected, 15000, 'the app to reconnect');
    await waitFor(() => r.state() === 'up', 5000, 'the tunnel to come back');
    assert.equal((await roundTrip(appPort, Buffer.from('again'))).back.toString(), 'again');
    r.stop();
  } finally {
    await hubEcho.close();
    await close();
  }
});

test("transfer: a machine paired by code gets the relay at its own 127.0.0.1 through its app's tunnel", async () => {
  // The hub's relay and the app share this machine in the test: the app's end of the tunnel goes to another port here.
  const appSide = await freePort();
  /** @type {number|null} */
  let relayPort = null;
  const { gw, close } = await linked({ tunnels: { localPort: (/** @type {number} */ p) => (p === relayPort ? appSide : p) } });
  try {
    const transfer = gw.features.transfer;
    relayPort = transfer.port;
    // The first ask starts the forward; it is offered once the app listens.
    transfer.relayUrlsFor('laptop');
    await waitFor(() => transfer.relayUrlsFor('laptop')[0] === `http://127.0.0.1:${relayPort}`, 5000, 'the relay forward over the app link');
    const forward = transfer.summary().machines.find((m) => m.name === 'laptop').forward;
    assert.deepEqual({ state: forward.state, via: forward.via }, { state: 'up', via: 'app' });
    // A Studio there reaches the hub's relay at its own loopback.
    const token = await gw.secrets.get(TRANSFER_RELAY_TOKEN_SECRET_NAME);
    const res = await fetch(`http://127.0.0.1:${appSide}/transfer/ping`, { headers: { [TRANSFER_RELAY_TOKEN_HEADER]: token } });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).ok, true);
    assert.ok(gw.activity.list().some((e) => e.machine === 'laptop' && /relay forward up: laptop's 127\.0\.0\.1:\d+ reaches this PC's relay/.test(e.message ?? '')));
  } finally {
    await close();
  }
});

test('a sync that sends faster than the route carries leaves room for a ping: what waits ahead of it on a slow link is sent well within its time limit', async () => {
  const { createPipes } = await import('../src/devices/tunnelPipes.js');
  const SLOW_ROUTE_BYTES_PER_S = 5_000_000 / 8;
  let buffered = 0;
  let most = 0;
  const pipes = createPipes({ send: (m) => { buffered += JSON.stringify(m).length; most = Math.max(most, buffered); }, buffered: () => buffered });
  // Rojo serving a whole project: always more to read, until it is paused. Nothing leaves the link meanwhile.
  const socket = Object.assign(new EventEmitter(), { destroyed: false, paused: false, pause() { this.paused = true; }, resume() { this.paused = false; }, destroy() { this.destroyed = true; } });
  pipes.add('c1', /** @type {*} */ (socket));
  for (let i = 0; i < 1000 && !socket.paused; i++) socket.emit('data', Buffer.alloc(64 * 1024));
  assert.ok(socket.paused, 'the sync waits for the link');
  assert.ok((most / SLOW_ROUTE_BYTES_PER_S) * 1000 < HEALTH_PING_TIMEOUT_MS / 2, `a ping would wait ${(most / SLOW_ROUTE_BYTES_PER_S).toFixed(1)} s behind it`);
  pipes.close('c1');
});

test('backpressure: a connection stops reading while the link\'s send buffer is over the mark, and while the far end asks it to pause', async () => {
  const { createPipes } = await import('../src/devices/tunnelPipes.js');
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const accepted = new Promise((resolve) => server.once('connection', resolve));
  const far = net.connect(/** @type {*} */ (server.address()).port, '127.0.0.1');
  const near = /** @type {net.Socket} */ (await accepted);
  const sent = [];
  let buffered = 0;
  const pipes = createPipes({ send: (m) => sent.push(m), buffered: () => buffered, chunkBytes: 4, highWater: 10, drainCheckMs: 5 });
  try {
    pipes.add('a1', near);
    buffered = 11;
    far.write('0123456789');
    await waitFor(() => sent.filter((m) => m.type === 'tunnel-data').length >= 3, 2000, 'the bytes in pieces');
    assert.deepEqual(sent.filter((m) => m.type === 'tunnel-data').map((m) => Buffer.from(m.data, 'base64').toString()).join(''), '0123456789');
    assert.ok(sent.filter((m) => m.type === 'tunnel-data').every((m) => Buffer.from(m.data, 'base64').length <= 4), 'no piece over chunkBytes');
    await waitFor(() => near.isPaused(), 2000, 'reading to stop while the link is full');
    buffered = 0;
    await waitFor(() => !near.isPaused(), 2000, 'reading to go on once it drained');

    // The far end asks this one to pause, then to go on.
    pipes.message({ type: 'tunnel-pause', conn: 'a1' });
    assert.equal(near.isPaused(), true);
    pipes.message({ type: 'tunnel-resume', conn: 'a1' });
    assert.equal(near.isPaused(), false);

    // Bytes for a connection this end no longer has are answered with tunnel-end.
    pipes.message({ type: 'tunnel-data', conn: 'a9', data: 'eA==' });
    assert.deepEqual(sent.at(-1), { type: 'tunnel-end', conn: 'a9' });

    // The link goes: the connection closes without a word (nobody to tell).
    const before = sent.length;
    const closed = new Promise((resolve) => far.once('close', resolve));
    pipes.closeAll();
    await closed;
    assert.equal(pipes.size, 0);
    assert.equal(sent.length, before);
  } finally {
    far.destroy();
    near.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});
