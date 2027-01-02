// TLS on the device port (DEVICES_LINK_TLS; src/machines/deviceLink.js listenOn,
// src/devices/client.js dial, src/devices/hubTls.js), and the hub certificate's
// pin, which travels only with pairing (src/tls/hubCert.js, src/machines/pairing.js;
// ROJO_LINKS_LAN_ENCRYPTED). The hub is the full gateway on loopback ports the OS
// picks, one for the file; the device is the real device client. TLS is
// for the LAN only (never loopback or the tailnet), so the device reaches the
// hub as "hub.lan", which the test's connect functions map to 127.0.0.1.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import WebSocket from 'ws';
import { onLan, pinnedFetch } from '../src/devices/hubTls.js';
import { createDeviceLink } from '../src/machines/deviceLink.js';
import { createGateway } from '../src/core/gateway.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { createHubCert, makeSelfSignedCert, pinOf } from '../src/tls/hubCert.js';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';
import { MemorySecretStore, SecretsUnavailable } from '../src/secrets/index.js';
import { NETWORK_ADMIN_TOKEN_HEADER, NETWORK_HUB_CERT_FILE, NETWORK_HUB_CERT_KEY_SECRET_NAME } from '../src/constants/network.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME, DEVICES_LINK_PATH, DEVICES_PROTOCOL_VERSION } from '../src/constants/devices.js';
import { closing, createDeviceClient } from './closing.mjs';
import { MOCK, endLeftoverChildren, mockMachine, testDeps, patientFetch, tmpDir, waitFor } from './helpers.mjs';

const CODE = '515151';
// Requests get 20 s, not 3, as in devices-tunnel.test.mjs: a stalled run timed out the hub's mcp.open, and the app ran
// its retry after it stopped (a mock left running, the file never ended).
const HEARTBEAT = { heartbeatMs: 100, missedHeartbeats: 30, helloTimeoutMs: 20_000, requestTimeoutMs: 20_000, infoTimeoutMs: 20_000 };
const CLIENT_TIMING = { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 5000, missedHeartbeats: 8 };
const LAN = 'hub.lan';
// One frozen clock for the hub's and the app's link (as devices-tunnel.test.mjs): both run in this one process, so an
// event-loop stall past the app's watchdog (missedHeartbeats x heartbeatMs, 800 ms) fired it before the hub's queued ping
// was read, and it cut a healthy link ("the hub stopped answering", then the ping below failed: about 1 run in 7 on a
// busy machine). What these tests check is TLS, never the heartbeat.
const LINK_CLOCK = new FakeClock();

/** The file's hub. @type {{gw: Awaited<ReturnType<typeof createGateway>>, pin: string, port: number, dataDir: string, loopback: string, code: () => Promise<void>}} */
let h;
before(async () => {
  const dataDir = tmpDir();
  const gw = await createGateway({
    machines: [mockMachine('win')], dataDir, port: 0, devicePort: 0, mode: 'full',
    deps: testDeps({ addMachines: { randomCode: () => CODE }, devices: { timing: HEARTBEAT, now: LINK_CLOCK.now } }),
  });
  const port = gw.devices.listening.port;
  h = {
    gw, port, dataDir, loopback: `http://127.0.0.1:${port}`, pin: pinOf(fs.readFileSync(path.join(dataDir, NETWORK_HUB_CERT_FILE), 'utf8')),
    /** A new pairing code waits (CODE). */
    code: async () => {
      const res = await fetch(`${gw.url.replace(/\/mcp$/, '')}/api/devices/pairing`, { method: 'POST', headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() } });
      assert.equal(res.status, 201);
    },
  };
});
after(async () => { await h?.gw.close(); endLeftoverChildren('devices-link-tls.test.mjs'); });

/** The real device client, reaching "hub.lan" on loopback; every plain and TLS dial is recorded. */
function device(name) {
  const secrets = new MemorySecretStore();
  const host = /** @type {*} */ (new FakePlaceHost({ machine: name, os: 'mac', remote: false, clock: new FakeClock() }));
  const lines = [];
  const dials = [];
  const client = createDeviceClient({
    secrets, placeHost: host, version: '3.0.0-test', hostname: name, platform: 'darwin', timing: CLIENT_TIMING, log: (l) => lines.push(l), now: LINK_CLOCK.now, formFactor: async () => null,
    studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: `${name}-studio`, MOCK_STUDIOS: JSON.stringify([]) } },
    connect: (url, options) => {
      dials.push({ url, tls: Boolean(options.createConnection) });
      return new WebSocket(options.createConnection ? url : url.replace(LAN, '127.0.0.1'), options);
    },
    tlsConnect: (o) => { dials.push({ tlsTo: o.host }); return tls.connect({ ...o, host: '127.0.0.1', servername: undefined }); },
    fetch: (url, init) => patientFetch(String(url).replace(LAN, '127.0.0.1'), init),
  });
  const stored = async () => JSON.parse(await secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME));
  /** The pairing as if it had been made over the LAN at "hub.lan". */
  const onLan = async (port, extra = {}) => {
    const p = await stored();
    await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ ...p, hubUrl: `http://${LAN}:${port}`, routes: [], ...extra }));
  };
  return { client, secrets, lines, dials, stored, onLan };
}

test('one device port, both ways: plain HTTP as before, TLS with the hub\'s certificate; a pinned fetch gets through, a wrong pin sends nothing', async () => {
  const { pin, port, loopback } = h;
  // Plain, as older apps, v2's and Tailscale's serve use it.
  const plain = await fetch(`${loopback}/api/connect`);
  assert.equal(plain.status, 401, 'the plain port still answers (no token, refused)');
  // TLS on the same port, pinned.
  const mapTo = (o) => tls.connect({ ...o, host: '127.0.0.1', servername: undefined });
  const pinned = pinnedFetch({ pin: () => pin, connect: mapTo, fallback: () => { throw new Error('an https hub address never falls back'); } });
  const res = await pinned(`https://${LAN}:${port}/api/connect`, { headers: { authorization: 'Bearer nope' } });
  assert.equal(res.status, 401);
  assert.match(await res.text(), /NETWORK_GUARD_DASHBOARD_TOKEN/, 'the device port itself answered, over TLS');
  // A big body both ways (the first chunk is peeked and handed on, never lost).
  const big = 'x'.repeat(200_000);
  const viaTls = await pinned(`https://${LAN}:${port}/api/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: '000000', pad: big }) });
  const viaPlain = await fetch(`${loopback}/api/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: '000000', pad: big }) });
  assert.equal(viaTls.status, viaPlain.status, 'the same answer over TLS and plain');
  // The wrong pin: refused before a byte of the request goes out.
  let seen = 0;
  const spy = (o) => { const s = mapTo(o); const write = s.write.bind(s); s.write = (...a) => { seen++; return write(...a); }; return s; };
  const wrong = pinnedFetch({ pin: () => pinOf(makeSelfSignedCert().cert), connect: spy });
  await assert.rejects(wrong(`https://${LAN}:${port}/api/connect`, { headers: { authorization: 'Bearer secret-token' } }), /not the one this machine was paired with/);
  assert.equal(seen, 0, 'nothing was written to a hub with the wrong certificate');
  // A broken TLS handshake (a scanner): that connection ends, the port stays up for everyone else.
  await new Promise((resolve) => {
    const raw = net.connect(port, '127.0.0.1', () => raw.end(Buffer.from([0x16, 0x03, 0x01, 0x00, 0x05, 1, 2, 3, 4, 5])));
    raw.on('close', resolve); raw.on('error', resolve); raw.resume();
  });
  assert.equal((await fetch(`${loopback}/api/connect`)).status, 401, 'still answering');

  // A timeout that fires during the pinned connect fails that fetch, and nothing reaches the process
  // (it threw the TimeoutError as uncaught: the Mac's 2026-12-05 errors, 3.0.74's error box).
  const uncaught = [];
  const hear = (e) => uncaught.push(e);
  process.on('uncaughtException', hear);
  try {
    const slow = (o) => { const s = mapTo(o); const emit = s.emit.bind(s); s.emit = (ev, ...a) => (ev === 'secureConnect' ? (setTimeout(() => emit(ev, ...a), 150), true) : emit(ev, ...a)); return s; };
    const late = pinnedFetch({ pin: () => pin, connect: slow });
    await assert.rejects(late(`https://${LAN}:${port}/api/connect`, { signal: AbortSignal.timeout(20) }), (e) => e.name === 'TimeoutError');
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(uncaught.map(String), [], 'no uncaught error');
  } finally { process.off('uncaughtException', hear); }
});

test('a pinned app on the LAN dials TLS from the first try (the hub takes only TLS there), and stays there', async () => {
  await h.code();
  const d = device('mac-tls');
  await d.client.pair({ hubUrl: h.loopback, code: CODE });
  await d.onLan(h.port);
  d.client.start();
  await waitFor(() => d.lines.some((l) => /connected to the hub via manual \(TLS, pinned\)/.test(l)), 8000, 'the link over TLS');
  assert.ok(!d.dials.some((x) => x.url && !x.tls && x.url.includes(LAN)), `never a plain dial to the LAN: ${JSON.stringify(d.dials)}`);
  assert.equal((await d.stored()).hubTls, undefined, 'the pin alone is enough: nothing more is kept');
  assert.equal(d.client.state.state, 'connected');
  assert.equal(d.client.state.origin, `https://${LAN}:${h.port}`, "the app's own hub requests (updates) take the same TLS address");
  // It works over TLS: the hub asks the device something and gets the answer.
  const info = await h.gw.devices.call('mac_tls', 'ping', {});
  assert.equal(info.pong, true);
  assert.equal(h.gw.devices.describe('mac_tls').tls, true, 'the hub sees the link as TLS');
  assert.equal(h.gw.devices.describe('mac_tls').pinned, true, 'its hello says it holds the pin');
  const deviceLog = path.join(h.dataDir, 'logs', 'devices.jsonl');
  await waitFor(() => fs.existsSync(deviceLog) && /app connected/.test(fs.readFileSync(deviceLog, 'utf8')), 3000, 'the device log on disk');

  // A reconnect goes straight to TLS: no plain dial to the LAN again.
  const before = d.dials.length;
  d.client.reconnect();
  await waitFor(() => d.dials.length > before && d.client.state.state === 'connected', 8000, 'connected again');
  assert.ok(d.dials.slice(before).every((x) => x.tlsTo === LAN || x.tls === true), `every dial after is TLS: ${JSON.stringify(d.dials.slice(before))}`);
});

test('a hub that shows another certificate is never sent the link in the clear: the LAN route is given up', async () => {
  await h.code();
  const d = device('mac-mitm');
  await d.client.pair({ hubUrl: h.loopback, code: CODE });
  // This pairing trusts a different certificate.
  await d.onLan(h.port, { hubPin: pinOf(makeSelfSignedCert().cert) });
  d.client.start();
  // Twice: once it has given the route up, the next round must not fall back to plain either.
  await waitFor(() => d.lines.filter((l) => /never the LAN in the clear/.test(l)).length >= 2, 8000, 'the TLS refusal');
  assert.ok(!d.dials.some((x) => x.url && !x.tls), `no plain dial: ${JSON.stringify(d.dials)}`);
  assert.notEqual(d.client.state.state, 'connected');
  assert.ok(d.lines.some((l) => /not the one this machine was paired with/.test(l)));
});

test('pairing on the LAN goes over TLS, and keeps the pin only when the hub answers with the certificate it showed', async () => {
  await h.code();
  const d = device('mac-lan-pair');
  const out = await d.client.pair({ hubUrl: `http://${LAN}:${h.port}`, code: CODE });
  assert.equal(out.machine, 'mac_lan_pair');
  assert.ok(d.dials.some((x) => x.tlsTo === LAN), `the code went over TLS: ${JSON.stringify(d.dials)}`);
  assert.equal((await d.stored()).hubPin, h.pin, "the pin is the certificate the hub showed");

  // A hub (or something in between) that shows one certificate and answers with another pin: not paired.
  const other = makeSelfSignedCert();
  const fake = tls.createServer({ key: other.key, cert: other.cert }, (socket) => {
    socket.once('data', () => {
      const body = JSON.stringify({ token: 't'.repeat(48), machine: 'x', hubCert: { sha256: 'b'.repeat(64) } });
      socket.end(`HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`);
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const e = device('mac-lan-mitm');
  try {
    await assert.rejects(e.client.pair({ hubUrl: `http://${LAN}:${/** @type {*} */ (fake.address()).port}`, code: CODE }), /another certificate than the one it showed/);
    assert.equal(await e.secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME), null, 'nothing kept');
  } finally {
    await e.client.stop();
    await new Promise((r) => fake.close(r));
  }
});

test('the device port on the LAN takes only TLS: a plain connection is closed unanswered (an Activity line), TLS is served; without a certificate it stays off the LAN', async () => {
  const rules = createRegistry();
  const cert = makeSelfSignedCert();
  const activity = new Activity(rules);
  // A paired machine's token names it; any other is no one's.
  const authorize = async (req) => (req.headers.authorization === 'Bearer laptop-token' ? { device: 'laptop' } : null);
  const link = createDeviceLink({ machines: () => new Map(), activity, rules, authorize, lanAt: () => '127.0.0.2', hubTls: async () => cert });
  try {
    const at = await link.listen({ port: 0, lan: false });
    const on = await link.setLan(true);
    assert.equal(on.lan, '127.0.0.2');
    // Unanswered, not a 403: an app from before this took 401/403 as "refused" and any answer as "the LAN is back".
    const plainLan = await new Promise((resolve) => {
      http.get({ host: '127.0.0.2', port: at.port, path: '/api/connect?x=1' }, (res) => { res.resume(); resolve(`answered ${res.statusCode}`); })
        .on('error', (e) => resolve(e.code));
    });
    assert.ok(['ECONNRESET', 'ECONNABORTED', 'EPIPE'].includes(plainLan), `closed unanswered: ${plainLan}`);
    const closed = () => activity.list().filter((e) => e.kind === 'event' && /^closed a plain connection on the LAN/.test(e.message));
    await waitFor(() => closed().length === 1, 3000, 'the Activity line for the closed connection');
    assert.match(closed()[0].message, /from 127\.0\.0\.\d+ \(no paired machine's token\), GET \/api\/connect: the device port takes only TLS on the LAN/);
    assert.equal(closed()[0].machine, undefined);
    // An app's link with its token: the line names the machine and the route, never the token.
    const ws = new WebSocket(`ws://127.0.0.2:${at.port}${DEVICES_LINK_PATH}`, { headers: { authorization: 'Bearer laptop-token' } });
    await new Promise((resolve) => { ws.on('error', resolve); ws.on('close', resolve); ws.on('open', () => resolve('open')); });
    await waitFor(() => closed().length === 2, 3000, "the Activity line naming the app's machine");
    const named = closed()[1];
    assert.equal(named.machine, 'laptop');
    assert.equal(named.route, 'lan');
    assert.match(named.message, /from 'laptop' \(127\.0\.0\.\d+\), the device link: the device port takes only TLS on the LAN .*update it, or pair it again/);
    assert.ok(!JSON.stringify(closed()).includes('laptop-token'), 'the token is never logged');
    const pinned = pinnedFetch({ pin: () => cert.pin, connect: (o) => tls.connect({ ...o, host: '127.0.0.2', servername: undefined }) });
    assert.equal((await pinned(`https://${LAN}:${at.port}/api/connect`)).status, 401, 'TLS on the LAN is served (no token: refused by the route)');
    const plainHere = await fetch(`http://127.0.0.1:${at.port}/api/connect`);
    assert.equal(plainHere.status, 401, 'this PC (and Tailscale serve, which comes in here) keeps plain HTTP');
  } finally { await link.close({ quitting: true }); }

  const bare = createDeviceLink({ machines: () => new Map(), activity: new Activity(rules), rules, authorize: async () => null, lanAt: () => '127.0.0.2', hubTls: async () => null });
  try {
    await bare.listen({ port: 0, lan: false });
    const off = await bare.setLan(true);
    assert.equal(off.lan, null, 'no certificate: the LAN gets no port at all, never plain');
  } finally { await bare.close({ quitting: true }); }
});

test('a hub without TLS (an older one), or a pairing that holds no pin: the LAN route is left alone, never dialled in the clear', async () => {
  // A plain WebSocket "hub" that would accept anything.
  const server = http.createServer();
  const plainHits = [];
  server.on('upgrade', (req, socket) => { plainHits.push(req.url); socket.destroy(); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = /** @type {*} */ (server.address()).port;
  try {
    for (const [name, hubPin, says] of /** @type {[string, string|null, RegExp][]} */ ([['mac-old-hub', pinOf(makeSelfSignedCert().cert), /never the LAN in the clear/], ['mac-no-pin', null, /takes only TLS on the LAN and this pairing holds no pin/]])) {
      const d = device(name);
      await d.secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ hubUrl: `http://${LAN}:${port}`, machine: name, token: 'fake-token', routes: [{ kind: 'lan', url: `ws://${LAN}:${port}${DEVICES_LINK_PATH}` }], ...(hubPin ? { hubPin } : {}) }));
      d.client.start();
      await waitFor(() => d.lines.filter((l) => says.test(l)).length >= 2, 8000, `${name}: the LAN route given up, twice`);
      await d.client.stop();
      assert.ok(!d.dials.some((x) => x.url && !x.tls), `${name}: no plain dial: ${JSON.stringify(d.dials)}`);
    }
    assert.deepEqual(plainHits, [], 'nothing reached the old hub in the clear');
  } finally { await new Promise((r) => server.close(r)); }
});

test('the hub\'s certificate is made once: its key only in the secret store, the same pin after a restart', async () => {
  const dataDir = tmpDir();
  const secrets = new MemorySecretStore();
  const events = [];
  const first = createHubCert({ dataDir, secrets, activity: { event: (e) => events.push(e) } });
  assert.equal(first.pin(), null, 'nothing is made before it is needed');
  const a = await first.ensure();
  assert.equal(first.pin(), a.pin);
  assert.equal(await first.ensure(), a, 'made once');
  const file = fs.readFileSync(path.join(dataDir, NETWORK_HUB_CERT_FILE), 'utf8');
  assert.match(file, /^-----BEGIN CERTIFICATE-----/);
  assert.doesNotMatch(file, /PRIVATE KEY/, 'the key never goes in the file');
  assert.equal(await secrets.get(NETWORK_HUB_CERT_KEY_SECRET_NAME), a.key);
  assert.equal(pinOf(file), a.pin);

  // The next gateway loads the same certificate: no rotation by itself.
  const again = await createHubCert({ dataDir, secrets }).ensure();
  assert.equal(again.pin, a.pin);
  assert.equal(events.length, 1);

  // A key that is gone makes a new one, and says the paired machines must pair again.
  await secrets.delete(NETWORK_HUB_CERT_KEY_SECRET_NAME);
  const said = [];
  const fresh = await createHubCert({ dataDir, secrets, activity: { event: (e) => said.push(e.message) } }).ensure();
  assert.notEqual(fresh.pin, a.pin);
  assert.match(said[0], /must be paired again/);

  // A store that can't be used: a certificate for this run only, nothing written.
  const locked = { get: async () => { throw new SecretsUnavailable('locked'); }, set: async () => { throw new SecretsUnavailable('locked'); } };
  const empty = tmpDir();
  const temp = await createHubCert({ dataDir: empty, secrets: /** @type {*} */ (locked) }).ensure();
  assert.ok(temp.pin);
  assert.equal(fs.existsSync(path.join(empty, NETWORK_HUB_CERT_FILE)), false);
});

test('an old pairing (no pin) is never given the pin by the welcome; a different pin later is never taken; pairing again takes it', async () => {
  await h.code();
  const d = device('imac');
  await d.client.pair({ hubUrl: h.loopback, code: CODE });
  // As a pairing made before pins: no hubPin.
  const old = await d.stored();
  delete old.hubPin;
  await d.secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify(old));
  d.client.start();
  await waitFor(() => d.lines.some((l) => /holds no pin for the hub's certificate/.test(l)), 15000, 'the app to notice');
  assert.equal((await d.stored()).hubPin, undefined, 'never given one by the link');
  assert.equal(d.client.pinned, false);

  // The pairing now holds a pin the hub's welcome does not match: it stays, and the app says so.
  const other = makeSelfSignedCert().pin;
  await d.secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ ...(await d.stored()), hubPin: other }));
  d.client.reconnect();
  await waitFor(() => d.lines.some((l) => /not the one this machine was paired with/.test(l)), 15000, 'the app to notice');
  assert.equal((await d.stored()).hubPin, other, 'never replaced by the link');

  // Pairing again takes the hub's pin.
  await h.code();
  await d.client.pair({ hubUrl: h.loopback, code: CODE });
  assert.equal((await d.stored()).hubPin, h.pin);
});

// ------------------------------------------------------------------ the LAN listener follows this PC's LAN address
// (deviceLink.js followLan). 2026-12-12: the hub's Wi-Fi address went away and the hub kept listening on it until its next start.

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
 */
async function linkWithApp() {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const box = { lan: /** @type {string|null} */ ('127.0.0.2') };
  const machines = new Map([['laptop', { id: 'laptop', enabled: false, state: 'disabled', machine: { id: 'laptop', transport: { kind: 'device' } } }]]);
  const link = closing(createDeviceLink({
    machines: () => machines, activity, rules, lanAt: () => box.lan, hubTls: async () => makeSelfSignedCert(),
    authorize: async (req) => (req.headers.authorization === 'Bearer laptop-token' ? { device: 'laptop' } : null),
    timing: { heartbeatMs: 40, missedHeartbeats: 1000, helloTimeoutMs: 20_000, requestTimeoutMs: 2000, infoTimeoutMs: 200 },
  }));
  const at = await link.listen({ port: 0, lan: false });
  await link.setLan(true);
  const ws = closing(new WebSocket(`ws://127.0.0.1:${at.port}${DEVICES_LINK_PATH}`, { headers: { authorization: 'Bearer laptop-token' } }), 'terminate');
  /** @type {*[]} */
  const got = [];
  ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.type === 'ping') ws.send(JSON.stringify({ type: 'pong', t: m.t })); got.push(m); });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.send(JSON.stringify({ type: 'hello', protocol: DEVICES_PROTOCOL_VERSION, machine: 'laptop', route: 'manual', routeUrl: `ws://127.0.0.1:${at.port}${DEVICES_LINK_PATH}`, hostname: 'laptop', os: 'win32', client: { version: '3.0.0-test' }, capabilities: [] }));
  await waitFor(() => got.some((m) => m.type === 'welcome'), 3000, 'the welcome');
  const lines = () => activity.list().filter((e) => e.kind === 'event').map((e) => String(e.message));
  return { link, port: at.port, box, got, lines, close: async () => { ws.terminate(); await link.close({ quitting: true }); } };
}

test('the LAN listener follows this PC\'s LAN address: it moves at the next beat, connected apps get the new route, it closes when there is none, and switched off it stays off', async () => {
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
    const still = h.got.filter((m) => m.type === 'ping').length;
    await waitFor(() => h.got.filter((m) => m.type === 'ping').length >= still + 3, 3000, 'a few beats');
    assert.equal(h.got.filter((m) => m.type === 'routes').length, said, 'no routes message while the address stays');
    assert.equal(h.lines().filter((l) => /LAN address changed/.test(l)).length, 1);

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

    // The LAN switched off (devices.allowLan) is never reopened by an address change.
    await h.link.setLan(false);
    const moved = h.lines().filter((l) => /LAN address changed/.test(l)).length;
    const beats = h.got.filter((m) => m.type === 'ping').length;
    h.box.lan = '127.0.0.3';
    await waitFor(() => h.got.filter((m) => m.type === 'ping').length >= beats + 3, 3000, 'a few beats');
    assert.equal(h.link.listening.lan, null);
    assert.equal(await opens('127.0.0.3', h.port), false);
    assert.equal(h.lines().filter((l) => /LAN address changed/.test(l)).length, moved);
  } finally { await h.close(); }
});
