// The device link (src/machines/deviceLink.js, src/devices/client.js): a
// machine paired by code is reached through the gateway app on it. Everything
// runs in-process on loopback ports the OS picks: the hub is the full
// gateway, the "device" is the real device client with the mock Studio MCP
// server and a FakePlaceHost, and raw WebSockets play misbehaving apps. A
// small TCP proxy between them drops traffic to fake a network loss.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import WebSocket from 'ws';
import { createReleases } from '../app/releases.js';
import { VERSION } from '../src/core/gateway.js';
import { hubBase } from '../src/devices/client.js';
import { lanAddress, resolveDevicePort } from '../src/machines/deviceLink.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';
import {
  DEVICES_CLIENT_PAIRING_SECRET_NAME, DEVICES_HUB_DRIVEN_ONLY_TEXT, DEVICES_LINK_APP_MACHINES_ONLY_TEXT, DEVICES_LINK_CHUNK_BYTES, DEVICES_LINK_NEEDS_TOKEN_TEXT,
  DEVICES_LINK_PATH, DEVICES_MAX_MESSAGE_MB, DEVICES_PROTOCOL_VERSION, DEVICES_UPDATES_CHECK_MINUTES,
} from '../src/constants/devices.js';
import { MACHINES_DEVICE_LINK_WAITING_MESSAGE } from '../src/constants/machines.js';
import { fill } from '../src/core/text.js';
import { closing, createDeviceClient, createGateway } from './closing.mjs';
import { MOCK, mockMachine, testDeps, tmpDir, waitFor } from './helpers.mjs';

const CODE = '424242';
// No infoTimeoutMs: the hub's system-info request keeps its default (DEVICES_INFO_TIMEOUT_MS); the tests wait for its
// answer, and a 1 s limit in real time gave up on a busy machine before the in-process app could answer.
const HEARTBEAT = { heartbeatMs: 100, missedHeartbeats: 3, helloTimeoutMs: 20_000, requestTimeoutMs: 20_000 };
// The app waits longer than the hub before it gives up on a silent link, so the hub's heartbeat check is the one that acts here.
const CLIENT_TIMING = { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 5000, missedHeartbeats: 8 };
// The link's clock on both sides: heartbeats are judged on it, and it moves only when a test moves it, so a busy
// machine (a pause longer than the 300 ms the beats allow) never drops a link the test did not cut.
const LINK_CLOCK = new FakeClock();
/** A dial into a silenced network ends this soon, so the next one can work. */
const SHORT_DIAL_MS = 400;
const RESERVED = new Set([4747, 4748, 4750, 4760, 5747, 5760, 34871]);

/** A TCP proxy in front of the device port; blackhole drops every byte both ways. @param {number} target */
async function proxy(target) {
  const sockets = new Set();
  const state = { blackhole: false };
  const server = net.createServer((c) => {
    const up = net.connect(target, '127.0.0.1');
    sockets.add(c); sockets.add(up);
    c.on('data', (d) => { if (!state.blackhole) up.write(d); });
    up.on('data', (d) => { if (!state.blackhole) c.write(d); });
    const end = () => { c.destroy(); up.destroy(); sockets.delete(c); sockets.delete(up); };
    for (const s of [c, up]) { s.on('close', end); s.on('error', end); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = /** @type {*} */ (server.address()).port;
  return closing({
    state, port, base: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => { for (const s of sockets) s.destroy(); server.close(resolve); }),
  });
}

/**
 * A hub (the full gateway with its device port on a free port) with this PC
 * 'win', and a code waiting. mode: GATEWAY_MODE unless given.
 * @param {{mode?: 'observe'|'full', shell?: object, timing?: object}} [o] timing: over HEARTBEAT
 */
async function hub({ mode = 'full', shell = {}, timing = {} } = {}) {
  const gw = await createGateway({
    machines: [mockMachine('win')], dataDir: tmpDir(), port: 0, devicePort: 0, mode,
    deps: testDeps({ addMachines: { randomCode: () => CODE }, devices: { timing: { ...HEARTBEAT, ...timing }, now: LINK_CLOCK.now } }),
  }, shell);
  await waitFor(() => gw.backends.get('win')?.state === 'connected', 20000, 'the hub machine');
  const base = gw.url.replace(/\/mcp$/, '');
  /** @param {string} method @param {string} route @param {*} [body] */
  const api = async (method, route, body) => {
    const res = await fetch(`${base}/api${route}`, { method, headers: { 'content-type': 'application/json', [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  assert.equal((await api('POST', '/devices/pairing')).status, 201);
  const port = gw.devices.listening.port;
  assert.ok(port && !RESERVED.has(port), 'a free port, never a reserved one');
  return { gw, api, port };
}

/**
 * The app on the "device": the real client, the mock Studio MCP, a fake place host.
 * formFactor: its laptop-or-desktop probe (default: answers at once, can't tell).
 * @param {string} name @param {{formFactor?: () => Promise<string|null>, timing?: object}} [o] timing: over CLIENT_TIMING
 */
function device(name = 'macbook', { formFactor = async () => null, timing = {} } = {}) {
  const secrets = new MemorySecretStore();
  const host = /** @type {*} */ (new FakePlaceHost({ machine: name, os: 'mac', remote: false, clock: new FakeClock() }));
  host.captures = new Map();
  host.readCapture = async (/** @type {string} */ rel) => { const b = host.captures.get(String(rel)); if (!b) throw new Error('no such capture'); return b; };
  host.addProcess({ placeId: 77, commandLine: 'RobloxStudio -placeId 77' }, 30);
  const lines = [];
  const client = createDeviceClient({
    secrets, placeHost: host, version: '3.0.0-test', hostname: name, platform: 'darwin', timing: { ...CLIENT_TIMING, ...timing }, now: LINK_CLOCK.now, log: (l) => lines.push(l), formFactor,
    studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: `${name}-studio`, MOCK_STUDIOS: JSON.stringify([{ id: 'harbor', name: 'Hollow Game' }]) } },
  });
  return { client, secrets, host, lines };
}

/** A raw app connection with a token (or none), and what came back. @param {string} url @param {string|null} token */
function raw(url, token) {
  const ws = new WebSocket(url, token ? { headers: { authorization: `Bearer ${token}` } } : {});
  const got = [];
  /** @type {{status: number|null, body: *, code: number|null}} */
  const out = { status: null, body: null, code: null };
  ws.on('message', (d) => got.push(JSON.parse(String(d))));
  ws.on('error', () => {});
  ws.on('unexpected-response', (_req, res) => {
    let text = '';
    res.on('data', (c) => { text += c; });
    res.on('end', () => { out.status = res.statusCode ?? null; out.body = JSON.parse(text); ws.terminate(); });
  });
  const closed = new Promise((resolve) => ws.on('close', (code) => { out.code = code; resolve(code); }));
  const opened = new Promise((resolve) => ws.on('open', resolve));
  return { ws, got, out, closed, opened, hello: (extra = {}) => ws.send(JSON.stringify({ type: 'hello', protocol: DEVICES_PROTOCOL_VERSION, hostname: 'raw', os: 'darwin', client: { version: 'raw' }, ...extra })) };
}

/** Pairs a raw app's machine directly with the code; its token. @param {string} base */
async function pairRaw(base, hostname = 'rawbox', os = 'mac') {
  const res = await fetch(`${base}/api/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: CODE, hostname, os }) });
  assert.equal(res.status, 201);
  return /** @type {{machine: string, token: string}} */ (await res.json());
}

const decisions = (gw, constant) => gw.activity.list().filter((e) => e.kind === 'decision' && e.constant === constant);

// ------------------------------------------------------------------ the whole way

test('pair, connect, list its Studios, forward a call, use its place host, lose it, get it back, unpair it', async () => {
  const { gw, api } = await hub();
  const net1 = await proxy(gw.devices.listening.port);
  const d = device('macbook', { timing: { connectTimeoutMs: SHORT_DIAL_MS } });
  try {
    // Pairing: through the device port (the proxy stands for the network); the token goes to the secret store only.
    const paired = await d.client.pair({ hubUrl: net1.base, code: CODE });
    assert.equal(paired.machine, 'macbook');
    const kept = JSON.parse(String(await d.secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME)));
    assert.equal(kept.machine, 'macbook');
    assert.match(kept.token, /^[0-9a-f]{64}$/);
    const backend = gw.backends.get('macbook');
    assert.ok(backend, 'the machine joined the list');
    assert.equal(backend.machine.transport.kind, 'device');
    assert.equal(backend.state, 'down');
    assert.equal(backend.lastError, fill(MACHINES_DEVICE_LINK_WAITING_MESSAGE, { machine: 'macbook' }));
    // The doorway keeps a call that names it a little longer after a restart: its app has not come back yet.
    const awaited = () => gw.router.status().machines.find((m) => m.name === 'macbook')?.awaited;
    assert.equal(awaited(), true);

    // The app connects: the machine comes up with the tools of the StudioMCP it runs.
    d.client.start();
    await waitFor(() => backend.state === 'connected', 15000, 'the paired machine to come up');
    assert.equal(d.client.state.state, 'connected');
    assert.equal(awaited(), undefined);
    // The app's window follows the route the link is on (routes.js): its http origin, in the state and from hubOrigin().
    assert.equal(d.client.hubOrigin(), net1.base);
    assert.equal(d.client.state.origin, net1.base);
    assert.ok(backend.tools.some((t) => t.name === 'execute_luau'));
    assert.ok(gw.devices.connected('macbook'));
    await waitFor(() => gw.devices.status().macbook?.info, 5000, 'system info');
    assert.equal(gw.devices.status().macbook.app.hostname, 'macbook');
    // An app with no Mac access (devices/client.js mac) offers no screenshots; its hello names the route it dialled.
    assert.ok(!gw.devices.describe('macbook').capabilities.includes('screen.capture'));
    assert.equal(gw.devices.describe('macbook').route, 'manual');
    assert.ok(!('win' in gw.devices.status()), 'only machines paired by code have a link');

    // Its Studios are listed with the rest, and a tool call is forwarded and answered there.
    const listed = await gw.router.call('list_roblox_studios', {});
    assert.match(JSON.stringify(listed), /macbook:harbor/);
    const ran = await gw.router.call('execute_luau', { target_studio_id: 'macbook:harbor', code: 'return 1', intent: 'test' });
    assert.ok(!ran.isError, JSON.stringify(ran));
    assert.match(JSON.stringify(ran), /macbook-studio/);
    assert.equal(await backend.answersPing(), true);

    // Its place host, through the link: processes, a place file in pieces, a capture in pieces.
    const reach = gw.features.launch.hostFor('macbook');
    assert.ok('host' in reach, JSON.stringify(reach));
    const { host } = /** @type {*} */ (reach);
    assert.equal(host.os, 'mac');
    assert.deepEqual((await host.listStudioProcesses()).map((p) => p.placeId), [77]);
    // DEVICES_UNANSWERED_SKIPS_PLAYTESTS: a request it lets time out is remembered until it answers one again.
    assert.equal(gw.devices.unanswered('macbook'), null);
    const list0 = d.host.listStudioProcesses.bind(d.host);
    d.host.listStudioProcesses = () => new Promise(() => {});
    await assert.rejects(gw.devices.call('macbook', 'host.listStudioProcesses', {}, { timeoutMs: 200 }), /'macbook' did not answer host.listStudioProcesses within 0 s/);
    assert.equal(gw.devices.unanswered('macbook')?.method, 'host.listStudioProcesses');
    d.host.listStudioProcesses = list0;
    await gw.devices.call('macbook', 'host.listStudioProcesses', {});
    assert.equal(gw.devices.unanswered('macbook'), null, 'it answered again');
    // Nothing else asks a machine that is passed over: the link's heartbeat does, until it answers.
    d.host.listStudioProcesses = () => new Promise(() => {});
    await assert.rejects(gw.devices.call('macbook', 'host.listStudioProcesses', {}, { timeoutMs: 200 }), /did not answer/);
    d.host.listStudioProcesses = list0;
    await waitFor(() => gw.devices.unanswered('macbook') === null, 10000, 'the heartbeat to hear it answer');
    const place = Buffer.alloc(DEVICES_LINK_CHUNK_BYTES * 2 + 5, 7);
    const written = await host.writePlace('hollow-game-20261204-120000.rbxl', place);
    assert.equal(written.path, '/Users/tester/.rag/places/hollow-game-20261204-120000.rbxl');
    assert.equal(d.host.files.get(written.path).length, place.length);
    assert.equal(await host.fileExists(written.path), true);
    // From a file: read a piece at a time, the same bytes on the other side; its last piece is shorter.
    const onDisk = path.join(tmpDir(), 'hollow-game.rbxl');
    fs.writeFileSync(onDisk, crypto.randomBytes(DEVICES_LINK_CHUNK_BYTES * 2 + 5));
    const fromFile = await host.writePlace('hollow-game-20261204-120001.rbxl', { file: onDisk });
    assert.equal(Buffer.compare(d.host.files.get(fromFile.path), fs.readFileSync(onDisk)), 0);
    await assert.rejects(host.writePlace('hollow-game-20261204-120002.rbxl', { file: `${onDisk}.gone` }), /ENOENT/);
    // keepAs: kept there by its content, so the next copy of it is made there and the file is not read here.
    const keepAs = crypto.createHash('sha256').update(fs.readFileSync(onDisk)).digest('hex');
    assert.equal((await host.writePlace('hollow-game-20261204-120003.rbxl', { file: onDisk }, { keepAs })).reused, undefined);
    const fromKept = await host.writePlace('hollow-game-20261204-120004.rbxl', { file: `${onDisk}.gone` }, { keepAs });
    assert.equal(fromKept.reused, true);
    assert.equal(Buffer.compare(d.host.files.get(fromKept.path), fs.readFileSync(onDisk)), 0);
    const reuse = d.host.reusePlace.bind(d.host);
    d.host.reusePlace = async () => { throw new Error('its disk is full'); };
    assert.equal((await host.writePlace('hollow-game-20261204-120005.rbxl', { file: onDisk }, { keepAs })).reused, undefined, 'sent, whatever went wrong there');
    d.host.reusePlace = reuse;
    d.host.captures.set('mcp/a/b.mp4', Buffer.alloc(DEVICES_LINK_CHUNK_BYTES + 3, 9));
    assert.equal((await host.readCapture('mcp/a/b.mp4')).length, DEVICES_LINK_CHUNK_BYTES + 3);
    const launched = await host.launch({ placeId: 88 }, { background: true });
    assert.ok(Number.isInteger(launched.pid));
    assert.deepEqual(d.host.launches.map((l) => [l.spec.placeId, l.background]), [[88, true]]);

    // Heartbeat loss: the network goes silent; the hub marks it down after its missed beats.
    net1.state.blackhole = true;
    LINK_CLOCK.advance(HEARTBEAT.heartbeatMs * HEARTBEAT.missedHeartbeats + 1);
    await waitFor(() => backend.state !== 'connected', 5000, 'the machine to go down');
    assert.equal(decisions(gw, 'devices.DEVICES_MISSED_HEARTBEATS').length >= 1, true);
    await waitFor(() => backend.lastError === fill(MACHINES_DEVICE_LINK_WAITING_MESSAGE, { machine: 'macbook' }), 5000, 'the waiting reason');
    const refused = await gw.router.call('execute_luau', { target_studio_id: 'macbook:harbor', code: 'return 1', intent: 'test' });
    assert.equal(refused.isError, true);

    // The network comes back: the app reconnects and the machine is up again, with no gateway restart.
    net1.state.blackhole = false;
    await waitFor(() => backend.state === 'connected', 15000, 'the machine to come back');
    const again = await gw.router.call('execute_luau', { target_studio_id: 'macbook:harbor', code: 'return 2', intent: 'test' });
    assert.ok(!again.isError, JSON.stringify(again));

    // Unpairing drops the link at once, and the token no longer connects.
    const unpaired = await api('DELETE', '/devices/macbook/tokens');
    assert.equal(unpaired.status, 200);
    assert.ok(unpaired.body.revoked >= 1);
    await waitFor(() => backend.state !== 'connected', 5000, 'the unpaired machine to go down');
    assert.equal(gw.devices.connected('macbook'), false);
    await waitFor(() => d.client.state.state === 'refused', 5000, 'the app to be refused');
    assert.equal(d.client.state.origin, net1.base, 'the hub that refused it, which it still asks for its update');
    assert.equal(d.client.hubOrigin(), null, 'no route while the link is down');
    assert.equal(d.client.state.reason, DEVICES_LINK_NEEDS_TOKEN_TEXT);
    const update = d.client.testsEnded('3.2.0');
    assert.deepEqual([update.waits, await update.done], [false, true], 'an app the hub refuses waits for nothing');
    const old = raw(gw.devices.url, kept.token);
    await old.closed;
    assert.equal(old.out.status, 401);
    assert.equal(old.out.body.reason, 'devices.DEVICES_LINK_NEEDS_TOKEN');
    // The app keeps trying (every refused pause); Activity records the refusal once.
    await waitFor(() => d.lines.filter((l) => l.startsWith('the hub refused this machine')).length >= 3, 5000, 'a few more tries');
    assert.equal(decisions(gw, 'devices.DEVICES_LINK_NEEDS_TOKEN').length, 1);
    assert.ok(gw.backends.has('macbook'), 'the machine stays listed');
    // Nothing logged the token, on either side.
    assert.ok(!JSON.stringify(gw.activity.list()).includes(kept.token));
    assert.ok(!d.lines.join('\n').includes(kept.token));
  } finally {
    await d.client.stop();
    await net1.close();
    await gw.close();
  }
});

test('DEVICES_UPDATES_WAIT_FOR_TESTS: a machine whose app has an update ready takes no new copies, is told to install when its playtests end, and never waits for a hub that is gone', async () => {
  const { gw, api } = await hub();
  const net1 = await proxy(gw.devices.listening.port);
  const d = device();
  // What the features say runs there, as the hub's own pieces answer it.
  /** @type {Record<string, *>} */ let queues = {};
  gw.features.playtests.playtests.summary = () => queues;
  const copies = gw.features.testCopies.copies;
  /** @type {*[]} */ let making = [];
  copies.comingCount = (/** @type {string} */ machine) => making.filter((c) => c.machine === machine).length;
  let launching = 0;
  gw.features.launch.launcher.openingOn = (/** @type {string} */ machine) => (machine === 'macbook' ? launching : 0);
  const at = new Date().toISOString();
  const copy = { machine: 'macbook', kind: 'test', openedAt: at, lastUsedAt: at };
  copies.list = () => [{ ...copy, target: 'macbook:harbor', file: 'a.rbxl', state: 'open' }];
  const turn = { 'macbook:harbor': { holder: { label: 'agent one', since: at }, waiting: [] } };
  const row = async () => (await api('GET', '/devices-map')).body.machines.find((/** @type {*} */ m) => m.id === 'macbook');
  const listed = async () => (await api('GET', '/devices')).body.devices.find((/** @type {*} */ m) => m.name === 'macbook');
  const pick = () => gw.router.pickPlaytestMachines({ asked: 'macbook' });
  const why = () => pick().skipped.map((s) => s.reason).join();
  /** The hub looks again with each message from the app; its heartbeats bring one. */
  const settled = async (/** @type {Promise<boolean>} */ done) => { let out; void done.then((v) => { out = v; }); await waitFor(() => out !== undefined, 10000, 'the update to be answered'); return out; };
  try {
    await d.client.pair({ hubUrl: net1.base, code: CODE });
    d.client.start();
    await waitFor(() => gw.backends.get('macbook')?.state === 'connected', 15000, 'the paired machine to come up');
    assert.equal((await api('POST', '/settings', { rule: 'machines.mode', scope: 'machine', target: 'macbook', value: 'both' })).status, 200);
    assert.deepEqual(pick().candidates, ['macbook']);

    // A playtest there: it waits, and says so everywhere.
    queues = turn;
    const first = d.client.testsEnded('3.2.0');
    assert.equal(first.waits, true);
    await waitFor(() => gw.devices.updateOf('macbook')?.version === '3.2.0', 5000, 'the hub to hear of it');
    assert.deepEqual(gw.devices.updateOf('macbook')?.waitingFor, ['agent one in macbook:harbor']);
    assert.match(why(), /'macbook' is about to update its app to 3\.2\.0/);
    assert.equal(pick().passing, true);
    const { since: _since, ...note } = (await row()).appUpdate;
    assert.deepEqual(note, { card: 'Updates after playtests', version: '3.2.0', waitingFor: ['agent one in macbook:harbor'] });
    assert.equal((await listed()).note, 'Its app updates to 3.2.0 when the playtests there end; new test copies go to other machines until then.');
    const holds = () => decisions(gw, 'devices.DEVICES_UPDATES_WAIT_FOR_TESTS').filter((e) => e.action === 'hold').length;
    assert.equal(holds(), 1);

    // The link drops and comes back (the hub's session is a new one): asked again, still waiting.
    d.client.reconnect();
    await waitFor(() => holds() === 2, 10000, 'the app to ask again');
    assert.equal(gw.devices.updateOf('macbook')?.version, '3.2.0');
    await waitFor(() => gw.backends.get('macbook')?.state === 'connected', 15000, 'its Studio link to come back');

    // The turn ends while a copy is being made there, then nothing is left but an open copy nobody uses.
    making = [{ ...copy, target: '', file: '', state: 'starting' }];
    queues = {};
    await waitFor(() => gw.devices.updateOf('macbook')?.waitingFor.join() === 'test copies being opened: 1', 10000, 'the copy being opened to be waited for');
    // A Studio waiting for its launch turn there is waited for the same way.
    launching = 1;
    making = [];
    await waitFor(() => gw.devices.updateOf('macbook')?.waitingFor.join() === 'Studios opening: 1', 10000, 'the Studio being opened to be waited for');
    assert.ok(!gw.activity.list().some((/** @type {*} */ e) => /installs update 3\.2\.0 now/.test(e.message ?? '')), 'not told to install meanwhile');
    launching = 0;
    assert.equal(await settled(first.done), true);
    assert.match(why(), /about to update/, 'nothing new goes there while it restarts');
    // It could not install: it takes copies again.
    d.client.updateOff();
    await waitFor(() => gw.devices.updateOf('macbook') === null, 5000, 'the hub to hear it');
    await waitFor(() => pick().candidates.length === 1, 10000, 'the machine to be picked again');
    assert.equal((await row()).appUpdate, null);

    // The hub goes away for good: nobody can say when, so it does not wait.
    queues = turn;
    const second = d.client.testsEnded('3.2.0');
    await waitFor(() => gw.devices.updateOf('macbook'), 5000, 'the hub to hear of it again');
    await net1.close();
    assert.equal(await settled(second.done), true);
  } finally {
    await d.client.stop();
    await net1.close().catch(() => {});
    await gw.close();
  }
});

// ------------------------------------------------------------------ who may connect

test('the link needs a device token of a machine paired by code; the admin header and other tokens are refused', async () => {
  const { gw, api } = await hub();
  try {
    // No header at all is refused before the socket opens (v2's app, with its token in the hello, is no longer taken).
    const none = raw(gw.devices.url, null);
    await none.closed;
    assert.equal(none.out.status, 401);
    assert.deepEqual([none.out.body.error, none.out.body.reason, none.got.length], [DEVICES_LINK_NEEDS_TOKEN_TEXT, 'devices.DEVICES_LINK_NEEDS_TOKEN', 0]);
    assert.equal(decisions(gw, 'devices.DEVICES_LINK_NEEDS_TOKEN').length, 1);

    const admin = new WebSocket(gw.devices.url, { headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() } });
    const adminStatus = await new Promise((resolve) => { admin.on('unexpected-response', (_q, res) => { resolve(res.statusCode); admin.terminate(); }); admin.on('error', () => {}); });
    assert.equal(adminStatus, 401, 'the admin header opens nothing on the device port');

    const wrong = raw(gw.devices.url, 'f'.repeat(64));
    await wrong.closed;
    assert.equal(wrong.out.status, 401);

    // A dashboard token of this PC (not paired by code) opens no link.
    const hubToken = (await api('POST', '/devices/win/tokens')).body.token;
    const other = raw(gw.devices.url, hubToken);
    await other.closed;
    assert.equal(other.out.status, 403);
    assert.equal(other.out.body.error, fill(DEVICES_LINK_APP_MACHINES_ONLY_TEXT, { machine: 'win' }));

    // Only the link path upgrades; the dashboard's API there takes a device token, never the admin header
    // (devices-agents.test.mjs has the dashboard on the device port).
    const elsewhere = await fetch(`${gw.devices.base}/api/settings`, { headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() } });
    assert.equal(elsewhere.status, 401);
    const upgradeOnly = await fetch(`${gw.devices.base}/elsewhere`);
    assert.equal(upgradeOnly.status, 404);
    // The same refusal from the same address in a row is recorded once (no header, the admin header and a wrong token).
    assert.equal(decisions(gw, 'devices.DEVICES_LINK_NEEDS_TOKEN').length, 1);
    assert.equal(decisions(gw, 'devices.DEVICES_LINK_APP_MACHINES_ONLY').length, 1);
  } finally { await gw.close(); }
});

test("APP_ERRORS_TO_ACTIVITY: a paired machine's app errors, kept while its link was down, reach the hub's Activity once it connects", async () => {
  const { gw } = await hub();
  const d = device();
  try {
    await d.client.pair({ hubUrl: gw.devices.base, code: CODE });
    d.client.reportError('Uncaught error (logged, no dialog; the app keeps running): TimeoutError: The operation was aborted due to timeout');
    const got = () => gw.activity.list().filter((e) => e.type === 'app-error');
    assert.equal(got().length, 0, 'nothing is sent before the link is up');
    d.client.start();
    await waitFor(() => got().length === 1, 15000, 'the kept error to reach Activity');
    assert.equal(got()[0].machine, 'macbook');
    assert.match(got()[0].message, /^The app on 'macbook' hit an error: Uncaught error .*TimeoutError/);
    d.client.reportError('window renderer gone: crashed (exit code 5)');
    await waitFor(() => got().length === 2, 5000, 'a live error');
    // An older app sends its errors uncut (3.0.202 quoted the window's URL with its token): the hub cuts tokens out.
    const leaked = 'ab12'.repeat(16);
    d.client.reportError(`Unhandled rejection: ERR_ABORTED (-3) loading 'https://hub.test:4760/#device=${leaked}' (Bearer ${leaked} sent)`);
    await waitFor(() => got().length === 3, 5000, 'an uncut error');
    assert.match(got()[2].message, /#device=\[hidden\]' \(Bearer \[hidden\] sent\)/);
    assert.ok(!got()[2].message.includes(leaked), 'the token never reaches Activity or the device log');
  } finally {
    await d.client.stop();
    await gw.close();
  }
});

test('the Devices map says when a paired machine is down because of its pairing: pairingMissing, then pairingRejected, gone once it connects', async () => {
  const { gw, api } = await hub();
  const machineOf = async (id) => (await api('GET', '/devices-map')).body.machines.find((m) => m.id === id);
  try {
    const paired = await pairRaw(gw.devices.base);
    // Paired, not connected yet: down for the usual reason, nothing about its pairing.
    assert.equal((await machineOf(paired.machine)).reason, undefined);
    const first = raw(gw.devices.url, paired.token);
    await first.opened;
    first.hello({ route: 'tailscale' });
    await waitFor(() => gw.devices.connected(paired.machine), 5000, 'the raw app to connect');
    const connected = await machineOf(paired.machine);
    assert.equal(connected.reason, undefined, 'never while connected');
    assert.equal(connected.reach.via, 'tailscale', "the map line's App · Tailscale: the route its hello says it dialled");

    // Unpaired: the hub keeps no token for it.
    assert.equal((await api('DELETE', `/devices/${paired.machine}/tokens`)).status, 200);
    await first.closed;
    const missing = await machineOf(paired.machine);
    assert.deepEqual([missing.reason, missing.reasonSince], ['pairingMissing', null]);

    // Its app tries again with the old token, from the address it last came from: refused, and Devices names it.
    const again = raw(gw.devices.url, paired.token);
    await again.closed;
    assert.equal(again.out.status, 401);
    const rejected = await machineOf(paired.machine);
    assert.equal(rejected.reason, 'pairingRejected');
    assert.ok(Date.parse(rejected.reasonSince) > 0);
    assert.equal((await machineOf('win')).reason, undefined, 'this PC is never named');

    // A new token for it (the hub's re-pair): it connects and the reason goes.
    const token = (await api('POST', `/devices/${paired.machine}/tokens`)).body.token;
    const back = raw(gw.devices.url, token);
    await back.opened;
    back.hello();
    await waitFor(() => gw.devices.connected(paired.machine), 5000, 'the re-paired app to connect');
    assert.equal((await machineOf(paired.machine)).reason, undefined);
    back.ws.close();
  } finally { await gw.close(); }
});

test('an app on another protocol is refused with a line that says to update', async () => {
  const { gw, api } = await hub({ timing: { helloTimeoutMs: 5000 } }); // what closes the silent app at the end
  try {
    const { token } = await pairRaw(gw.devices.base);
    const old = raw(gw.devices.url, token);
    await old.opened;
    old.hello({ protocol: DEVICES_PROTOCOL_VERSION + 1 });
    assert.equal(await old.closed, 1008);
    assert.equal(old.got[0].type, 'reject');
    assert.equal(old.got[0].reason, `This app speaks device protocol ${DEVICES_PROTOCOL_VERSION + 1}; the hub speaks ${DEVICES_PROTOCOL_VERSION}. Update the app.`);
    assert.equal(decisions(gw, 'devices.DEVICES_PROTOCOL_VERSION').length, 1);
    // Devices health status: the machine shows appTooOld with "Update the app" until its app connects.
    assert.equal(gw.devices.protocolRefusedOf('rawbox').theirs, String(DEVICES_PROTOCOL_VERSION + 1));
    gw.features.deviceHealth.refresh();
    const health = gw.features.deviceHealth.machineOf('rawbox');
    assert.equal(health?.reason, 'appTooOld', 'the refused app leads: it is why the link is down, and Update app fixes it');
    assert.deepEqual(health?.also, ['mcpDisconnected']);
    assert.deepEqual(gw.features.deviceHealth.problemsOf('rawbox').map((p) => [p.key, p.fix]), [['appTooOld', 'updateApp'], ['mcpDisconnected', null]]);
    // Update app without the desktop app's update relay: a plain 409 that says to install it by hand.
    const noRelay = await api('POST', '/machines/rawbox/app-update');
    assert.equal(noRelay.status, 409);
    assert.match(noRelay.body.error, /isn't running in the app, so it has no update relay for .*Install version \S+ on .* by hand\.$/);

    // Something that never says hello is closed too.
    const silent = raw(gw.devices.url, token);
    assert.equal(await silent.closed, 1008);
    assert.equal(decisions(gw, 'devices.DEVICES_HELLO_TIMEOUT_MS').length, 1);
    assert.equal(gw.devices.connected('rawbox'), false);
  } finally { await gw.close(); }
});

test("Update app (health fix updateApp): the hub can't push to an app it refused, so it makes its own version ready on the update relay for that app's next check", async () => {
  // The relay with a fake release source: the hub's own version (UPDATES_DEVICES_MATCH_HUB), one file.
  const relayDir = tmpDir();
  const body = 'zip of the hub version';
  const name = `Roblox-Agent-Gateway-${VERSION}-darwin-arm64.zip`;
  const manifest = { version: VERSION, assets: [{ platform: 'darwin-arm64', name, size: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex') }] };
  const asked = [];
  const source = {
    async latest() { return { tag: `v${VERSION}`, manifest }; },
    async release(/** @type {string} */ tag) { asked.push(tag); if (tag !== `v${VERSION}`) throw new Error(`no ${tag}`); return { tag, manifest }; },
    async download(/** @type {string} */ _tag, /** @type {string} */ file, /** @type {string} */ dir) { fs.writeFileSync(path.join(dir, file), body); },
  };
  const releases = createReleases({ dataDir: relayDir, releases: source, enabled: true, hubVersion: VERSION });
  const { gw, api } = await hub({ shell: { releases } });
  try {
    assert.equal((await api('POST', '/machines/nope/app-update')).status, 404);
    const { token } = await pairRaw(gw.devices.base, 'rawbox', 'windows');
    await waitFor(() => gw.backends.has('rawbox'), 5000, 'the paired machine');
    const notYet = await api('POST', '/machines/rawbox/app-update');
    assert.equal(notYet.status, 409, 'not refused: nothing to update from here');
    assert.match(notYet.body.error, /isn't refused for its protocol/);
    assert.equal(asked.length, 0);

    const old = raw(gw.devices.url, token);
    await old.opened;
    old.hello({ protocol: DEVICES_PROTOCOL_VERSION + 1 });
    assert.equal(await old.closed, 1008);
    assert.equal(old.got[0].constant, 'devices.DEVICES_PROTOCOL_VERSION', "the reject names its rule, so a newer app checks for the hub's version at once");
    const done = await api('POST', '/machines/rawbox/app-update');
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.deepEqual([done.body.ok, done.body.version, done.body.withinMinutes], [true, VERSION, DEVICES_UPDATES_CHECK_MINUTES]);
    assert.match(done.body.text, new RegExp(`^Version ${VERSION.replace(/\./g, '\\.')} is ready for .*installs it by itself within ${DEVICES_UPDATES_CHECK_MINUTES} minutes`));
    assert.deepEqual(asked, [`v${VERSION}`], "the hub's exact version, never the newest");
    assert.ok(gw.activity.list().some((e) => e.type === 'updates' && e.machine === 'rawbox' && e.message === done.body.text));
    // What the refused app then sees with its own token: that version and its file.
    const offered = await fetch(`${gw.devices.base}/api/updates`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal((await offered.json()).latest.version, VERSION);
  } finally { await gw.close(); fs.rmSync(relayDir, { recursive: true, force: true }); }
});

test('a message over the size limit closes the link', async () => {
  const { gw } = await hub();
  try {
    const { token, machine } = await pairRaw(gw.devices.base);
    const app = raw(gw.devices.url, token);
    await app.opened;
    app.hello();
    await waitFor(() => gw.devices.connected(machine), 5000, 'the raw app to connect');
    app.ws.send('x'.repeat(DEVICES_MAX_MESSAGE_MB * 1024 * 1024 + 1));
    assert.equal(await app.closed, 1009);
    await waitFor(() => !gw.devices.connected(machine), 5000, 'the link to drop');
    assert.equal(decisions(gw, 'devices.DEVICES_MAX_MESSAGE_MB').length, 1);
  } finally { await gw.close(); }
});

test('a second connection for the same machine replaces the first (the newest wins, as in v2); the app cannot ask the hub', async () => {
  const { gw } = await hub();
  try {
    const { token, machine } = await pairRaw(gw.devices.base);
    const first = raw(gw.devices.url, token);
    await first.opened;
    first.hello();
    await waitFor(() => first.got.some((m) => m.type === 'welcome'), 5000, 'the first welcome');
    const welcome = first.got.find((m) => m.type === 'welcome');
    assert.equal(welcome.machine, machine);
    assert.equal(welcome.heartbeatMs, HEARTBEAT.heartbeatMs);

    // The hub drives: a request from the app is answered with a refusal.
    first.ws.send(JSON.stringify({ type: 'request', id: 1, method: 'listMachines' }));
    await waitFor(() => first.got.some((m) => m.type === 'response' && m.id === 1), 5000, 'the refusal');
    assert.equal(first.got.find((m) => m.type === 'response' && m.id === 1).error.message, DEVICES_HUB_DRIVEN_ONLY_TEXT);
    assert.equal(decisions(gw, 'devices.DEVICES_HUB_DRIVEN_ONLY').length, 1);

    const second = raw(gw.devices.url, token);
    await second.opened;
    second.hello();
    assert.equal(await first.closed, 1000, 'the older connection is closed');
    assert.ok(second.got.some((m) => m.type === 'welcome'));
    assert.ok(gw.devices.connected(machine));
    assert.equal(decisions(gw, 'devices.DEVICES_ONE_CONNECTION_PER_DEVICE').length, 1);
    second.ws.close();
  } finally { await gw.close(); }
});

// ------------------------------------------------------------------ observe mode

test('observe mode: the link carries reads, and the router still refuses changes on the paired machine', async () => {
  const { gw } = await hub({ mode: 'observe' });
  const d = device('laptop');
  try {
    await d.client.pair({ hubUrl: gw.devices.base, code: CODE });
    d.client.start();
    const backend = gw.backends.get('laptop');
    await waitFor(() => backend?.state === 'connected', 15000, 'the paired machine');
    const read = await gw.router.call('get_studio_state', { target_studio_id: 'laptop:harbor', intent: 'test' });
    assert.ok(!read.isError, JSON.stringify(read));
    assert.match(JSON.stringify(read), /laptop-studio/);
    const change = await gw.router.call('execute_luau', { target_studio_id: 'laptop:harbor', code: 'return 1', intent: 'test' });
    assert.equal(change.isError, true);
    assert.ok(decisions(gw, 'tools.GATEWAY_MODE').length >= 1);
  } finally {
    await d.client.stop();
    await gw.close();
  }
});

// ------------------------------------------------------------------ small parts

test('ports, addresses and hub URLs', () => {
  const rules = createRegistry();
  assert.equal(resolveDevicePort(rules), 4760, 'the devices.port rule, 4760 by default');
  rules.useValues({ global: { 'devices.port': 4800 } });
  assert.equal(resolveDevicePort(rules), 4800);
  assert.equal(hubBase('192.168.1.10:5760'), 'http://192.168.1.10:5760');
  assert.equal(hubBase(`ws://hub.tail.ts.net:5760${DEVICES_LINK_PATH}`), 'http://hub.tail.ts.net:5760');
  assert.equal(hubBase('https://hub.example'), 'https://hub.example');
  const nic = (address, internal = false) => [{ address, family: 'IPv4', internal, netmask: '', mac: '', cidr: null }];
  assert.equal(lanAddress(/** @type {*} */ ({ 'vEthernet (WSL)': nic('172.20.0.1'), Tailscale: nic('100.101.1.2'), Ethernet: nic('192.168.1.40'), lo: nic('127.0.0.1', true) })), '192.168.1.40');
  assert.equal(lanAddress(/** @type {*} */ ({ 'Some adapter': nic('10.0.0.5'), 'Wi-Fi': nic('192.168.0.9') })), '192.168.0.9', 'Wi-Fi first');
  assert.equal(lanAddress(/** @type {*} */ ({ eth0: nic('8.8.8.8') })), null, 'public addresses never count');
});

test('a gateway without a device port opens none, and a paired machine just waits', async () => {
  const gw = await createGateway({ machines: [mockMachine('win')], dataDir: tmpDir(), port: 0, mode: 'full', deps: testDeps() });
  try {
    assert.equal(gw.devices.listening.port, null);
    assert.equal(gw.devices.url, null);
    assert.equal(gw.devices.transport('win'), null);
  } finally { await gw.close(); }
});

test('an app that still says its machine\'s old id (renamed on the hub) is let in by its token and told the new id; another name is refused', async () => {
  const { gw } = await hub();
  try {
    const { token, machine } = await pairRaw(gw.devices.base);
    // As after a start that renamed 'oldbox' to this machine (machines/rename.js): its old id is kept, however old.
    gw.backends.get(machine).machine.formerIds = [{ id: 'oldbox', at: new Date(Date.now() - 1000).toISOString() }];
    const app = raw(gw.devices.url, token);
    await app.opened;
    app.hello({ machine: 'oldbox' });
    await waitFor(() => app.got.some((m) => m.type === 'welcome'), 5000, 'the welcome');
    assert.equal(app.got.find((m) => m.type === 'welcome').machine, machine, 'the welcome names the new id');
    app.ws.close();
    await app.closed;

    const other = raw(gw.devices.url, token);
    await other.opened;
    other.hello({ machine: 'somebody-else' });
    await other.closed;
    assert.deepEqual(other.got.map((m) => [m.type, m.constant]), [['reject', 'devices.DEVICES_LINK_NEEDS_TOKEN']]);
  } finally { await gw.close(); }
});

test('the app keeps the id the hub welcomes it with: after a rename its next hello says the new id', async () => {
  const { gw } = await hub();
  const d = device('studio-mac');
  try {
    const paired = await d.client.pair({ hubUrl: gw.devices.base, code: CODE });
    // The pairing says the old id; the hub knows the machine by its new one, with the old one kept.
    const kept = JSON.parse(String(await d.secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME)));
    await d.secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ ...kept, machine: 'old_mac' }));
    gw.backends.get(paired.machine).machine.formerIds = [{ id: 'old_mac', at: new Date(Date.now() - 1000).toISOString() }];
    d.client.start();
    await waitFor(() => gw.backends.get(paired.machine)?.state === 'connected', 15000, 'the renamed machine to come up');
    await waitFor(async () => JSON.parse(String(await d.secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME))).machine === paired.machine, 5000, 'the pairing to keep the new id');
    assert.ok(d.lines.some((l) => l.includes(`renamed this machine 'old_mac' → '${paired.machine}'`)), d.lines.join('\n'));
  } finally {
    await d.client.stop();
    await gw.close();
  }
});

test("an app connects while its laptop-or-desktop probe has no answer yet, and the hub hears the answer without a reconnect", async () => {
  const { gw, api } = await hub();
  /** @type {(v: string|null) => void} */
  let answer = () => {};
  const probe = new Promise((resolve) => { answer = resolve; });
  const d = device('laptop-mac', { formFactor: () => probe });
  try {
    const paired = await d.client.pair({ hubUrl: gw.devices.base, code: CODE });
    d.client.start();
    await waitFor(() => gw.backends.get(paired.machine)?.state === 'connected', 15000, 'the machine to come up');
    const { connectedAt, client } = gw.devices.describe(paired.machine);
    assert.equal(client.formFactor, undefined, 'the probe still runs');
    answer('laptop');
    await waitFor(() => gw.devices.describe(paired.machine)?.client.formFactor === 'laptop', 15000, 'the hub to hear the type');
    assert.equal(gw.devices.describe(paired.machine).connectedAt, connectedAt, 'on the same link');
    const shown = (await api('GET', '/devices-map')).body?.machines?.find((m) => m.id === paired.machine);
    assert.equal(shown?.formFactorReported, 'laptop', JSON.stringify(shown));
  } finally {
    await d.client.stop();
    await gw.close();
  }
});
