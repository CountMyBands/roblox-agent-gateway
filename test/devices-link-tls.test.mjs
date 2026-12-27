// TLS on the device port (DEVICES_LINK_TLS; src/machines/deviceLink.js listenOn,
// src/devices/client.js dial, src/devices/hubTls.js). The hub is the full gateway
// on loopback ports the OS picks; the device is the real device client. TLS is
// for the LAN only (never loopback or the tailnet), so the device reaches the
// hub as "hub.lan", which the test's connect functions map to 127.0.0.1.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import WebSocket from 'ws';
import { createGateway } from '../src/core/gateway.js';
import { createDeviceClient } from '../src/devices/client.js';
import { onLan, pinnedFetch, secureUrl, tlsFor } from '../src/devices/hubTls.js';
import { createDeviceLink } from '../src/machines/deviceLink.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { makeSelfSignedCert, pinOf } from '../src/tls/hubCert.js';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { NETWORK_ADMIN_TOKEN_HEADER, NETWORK_HUB_CERT_FILE } from '../src/constants/network.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME, DEVICES_LINK_PATH } from '../src/constants/devices.js';
import { MOCK, endLeftoverChildren, mockMachine, testDeps, tmpDir, waitFor } from './helpers.mjs';

after(() => { endLeftoverChildren('devices-link-tls.test.mjs'); });

const CODE = '515151';
// Requests get 20 s, not 3, as in devices-tunnel.test.mjs: a stalled run timed out the hub's mcp.open, and the app ran
// its retry after it stopped (a mock left running, the file never ended).
const HEARTBEAT = { heartbeatMs: 100, missedHeartbeats: 30, helloTimeoutMs: 500, requestTimeoutMs: 20_000, infoTimeoutMs: 1000 };
const CLIENT_TIMING = { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 600, missedHeartbeats: 8 };
const LAN = 'hub.lan';
// One frozen clock for the hub's and the app's link (as devices-tunnel.test.mjs): both run in this one process, so an
// event-loop stall past the app's watchdog (missedHeartbeats x heartbeatMs, 800 ms) fired it before the hub's queued ping
// was read, and it cut a healthy link ("the hub stopped answering", then the ping below failed: about 1 run in 7 on a
// busy machine). What these tests check is TLS, never the heartbeat.
const LINK_CLOCK = new FakeClock();

async function hub() {
  const dataDir = tmpDir();
  const gw = await createGateway({
    machines: [mockMachine('win')], dataDir, port: 0, devicePort: 0, mode: 'full',
    deps: testDeps({ addMachines: { randomCode: () => CODE }, devices: { timing: HEARTBEAT, now: LINK_CLOCK.now } }),
  });
  const base = gw.url.replace(/\/mcp$/, '');
  const res = await fetch(`${base}/api/devices/pairing`, { method: 'POST', headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() } });
  assert.equal(res.status, 201);
  const pin = pinOf(fs.readFileSync(path.join(dataDir, NETWORK_HUB_CERT_FILE), 'utf8'));
  const port = gw.devices.listening.port;
  return { gw, pin, port, dataDir, loopback: `http://127.0.0.1:${port}` };
}

/** The real device client, reaching "hub.lan" on loopback; every plain and TLS dial is recorded. */
function device(name) {
  const secrets = new MemorySecretStore();
  const host = /** @type {*} */ (new FakePlaceHost({ machine: name, os: 'mac', remote: false, clock: new FakeClock() }));
  const lines = [];
  const dials = [];
  const client = createDeviceClient({
    secrets, placeHost: host, version: '3.0.0-test', hostname: name, platform: 'darwin', timing: CLIENT_TIMING, log: (l) => lines.push(l), now: LINK_CLOCK.now,
    studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: `${name}-studio`, MOCK_STUDIOS: JSON.stringify([]) } },
    connect: (url, options) => {
      dials.push({ url, tls: Boolean(options.createConnection) });
      return new WebSocket(options.createConnection ? url : url.replace(LAN, '127.0.0.1'), options);
    },
    tlsConnect: (o) => { dials.push({ tlsTo: o.host }); return tls.connect({ ...o, host: '127.0.0.1', servername: undefined }); },
    fetch: (url, init) => fetch(String(url).replace(LAN, '127.0.0.1'), init),
  });
  const stored = async () => JSON.parse(await secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME));
  /** The pairing as if it had been made over the LAN at "hub.lan". */
  const onLan = async (port, extra = {}) => {
    const p = await stored();
    await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ ...p, hubUrl: `http://${LAN}:${port}`, routes: [], ...extra }));
  };
  return { client, secrets, lines, dials, stored, onLan };
}

test('tlsFor: the LAN only, whenever a pin is kept; never loopback or the tailnet', () => {
  const p = { hubPin: 'a'.repeat(64) };
  assert.equal(tlsFor('ws://192.168.50.11:4760/x', p), true);
  assert.equal(tlsFor('http://hub.lan:4760', p), true);
  assert.equal(tlsFor('ws://127.0.0.1:4760/x', p), false, 'loopback');
  assert.equal(tlsFor('ws://localhost:4760/x', p), false);
  assert.equal(tlsFor('ws://work-pc.tail0a1b2c.ts.net:4760/x', p), false, 'the tailnet is encrypted already');
  assert.equal(tlsFor('ws://100.88.12.34:4760/x', p), false, 'a Tailscale address');
  assert.equal(tlsFor('wss://192.168.50.11:4760/x', p), false, 'already TLS');
  assert.equal(tlsFor('ws://192.168.50.11:4760/x', {}), false, 'no pin, no TLS (and no CA in its place)');
  assert.equal(onLan('http://192.168.50.11:4760'), true, 'pairing there goes over TLS');
  assert.equal(onLan('http://127.0.0.1:4760'), false);
  assert.equal(onLan('http://work-pc.tail0a1b2c.ts.net:4760'), false);
  assert.equal(secureUrl('ws://h:1/x'), 'wss://h:1/x');
  assert.equal(secureUrl('http://h:1'), 'https://h:1');
});

test('one device port, both ways: plain HTTP as before, TLS with the hub\'s certificate; a pinned fetch gets through, a wrong pin sends nothing', async () => {
  const { gw, pin, port, loopback } = await hub();
  try {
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
  } finally { await gw.close(); }
});

test('a pinned fetch\'s time limit covers the whole answer: a body that stops halfway ends with it; a finished one is not cut later', async () => {
  const made = makeSelfSignedCert();
  /** @type {import('node:tls').TLSSocket[]} */
  const open = [];
  const server = tls.createServer({ cert: made.cert, key: made.key }, (s) => {
    open.push(s);
    s.on('error', () => {});
    s.once('data', (d) => {
      const whole = String(d).startsWith('GET /whole');
      s.write(`HTTP/1.1 200 OK\r\ncontent-length: ${whole ? 4 : 100}\r\n\r\nhalf`);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  const uncaught = [];
  const hear = (e) => uncaught.push(e);
  process.on('uncaughtException', hear);
  try {
    const get = pinnedFetch({ pin: () => pinOf(made.cert), connect: (o) => tls.connect({ ...o, host: '127.0.0.1', servername: undefined }) });
    const stuck = await get(`https://${LAN}:${port}/stuck`, { signal: AbortSignal.timeout(500) });
    assert.equal(stuck.status, 200, 'the headers came in time');
    await assert.rejects(stuck.text(), (e) => e.name === 'TimeoutError');
    const done = await get(`https://${LAN}:${port}/whole`, { signal: AbortSignal.timeout(500) });
    assert.equal(await done.text(), 'half');
    await new Promise((r) => setTimeout(r, 600));
    assert.deepEqual(uncaught, []);
  } finally {
    process.off('uncaughtException', hear);
    for (const s of open) s.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('a pinned app on the LAN dials TLS from the first try (the hub takes only TLS there), and stays there', async () => {
  const h = await hub();
  const d = device('mac-tls');
  try {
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
  } finally {
    await d.client.stop();
    await h.gw.close();
  }
});

test('a hub that shows another certificate is never sent the link in the clear: the LAN route is given up', async () => {
  const h = await hub();
  const d = device('mac-mitm');
  try {
    await d.client.pair({ hubUrl: h.loopback, code: CODE });
    // This pairing trusts a different certificate.
    await d.onLan(h.port, { hubPin: pinOf(makeSelfSignedCert().cert) });
    d.client.start();
    await waitFor(() => d.lines.some((l) => /never the LAN in the clear/.test(l)), 8000, 'the TLS refusal');
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(!d.dials.some((x) => x.url && !x.tls), `no plain dial: ${JSON.stringify(d.dials)}`);
    assert.notEqual(d.client.state.state, 'connected');
    assert.ok(d.lines.some((l) => /not the one this machine was paired with/.test(l)));
  } finally {
    await d.client.stop();
    await h.gw.close();
  }
});

test('loopback stays plain HTTP, pin or not', async () => {
  const h = await hub();
  const d = device('mac-welcome');
  try {
    await d.client.pair({ hubUrl: h.loopback, code: CODE });
    d.client.start();
    await waitFor(() => d.client.state.state === 'connected', 8000, 'connected');
    assert.ok(d.dials.every((x) => !x.tls && !x.tlsTo), 'loopback stays plain');
    assert.ok(d.lines.some((l) => /connected to the hub via manual as/.test(l)));
  } finally {
    await d.client.stop();
    await h.gw.close();
  }
});

test('pairing on the LAN goes over TLS, and keeps the pin only when the hub answers with the certificate it showed', async () => {
  const h = await hub();
  const d = device('mac-lan-pair');
  try {
    const out = await d.client.pair({ hubUrl: `http://${LAN}:${h.port}`, code: CODE });
    assert.equal(out.machine, 'mac_lan_pair');
    assert.ok(d.dials.some((x) => x.tlsTo === LAN), `the code went over TLS: ${JSON.stringify(d.dials)}`);
    assert.equal((await d.stored()).hubPin, h.pin, "the pin is the certificate the hub showed");
  } finally {
    await d.client.stop();
    await h.gw.close();
  }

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

test('a hub without TLS (an older one) leaves a TLS-pinned app on its next route, never plain on the LAN', async () => {
  // A plain WebSocket "hub" that would accept anything.
  const server = http.createServer();
  const plainHits = [];
  server.on('upgrade', (req, socket) => { plainHits.push(req.url); socket.destroy(); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = /** @type {*} */ (server.address()).port;
  const d = device('mac-old-hub');
  try {
    const pin = pinOf(makeSelfSignedCert().cert);
    await d.secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ hubUrl: `http://${LAN}:${port}`, machine: 'mac-old-hub', token: 'fake-token', routes: [{ kind: 'lan', url: `ws://${LAN}:${port}${DEVICES_LINK_PATH}` }], hubPin: pin }));
    d.client.start();
    await waitFor(() => d.lines.filter((l) => /never the LAN in the clear/.test(l)).length >= 2, 8000, 'TLS tried and given up');
    assert.deepEqual(plainHits, [], 'nothing reached the old hub in the clear');
  } finally {
    await d.client.stop();
    await new Promise((r) => server.close(r));
  }
});

test('a pairing with no pin skips its LAN routes (the hub takes only TLS there) and connects on the next one, never plain on the LAN', async () => {
  const h = await hub();
  const d = device('mac-no-pin');
  try {
    await d.client.pair({ hubUrl: h.loopback, code: CODE });
    const p = await d.stored();
    await d.secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ ...p, hubPin: null, routes: [{ kind: 'lan', url: `ws://${LAN}:${h.port}${DEVICES_LINK_PATH}` }] }));
    d.client.start();
    await waitFor(() => d.client.state.state === 'connected', 8000, 'connected on the next route');
    assert.ok(d.lines.some((l) => /lan ws:\/\/hub\.lan:\d+\/devices: skipped, the hub takes only TLS on the LAN and this pairing holds no pin/.test(l)), d.lines.join('\n'));
    assert.ok(!d.dials.some((x) => (x.url ?? '').includes(LAN) || x.tlsTo === LAN), `never dialled the LAN: ${JSON.stringify(d.dials)}`);
    assert.equal(h.gw.devices.describe('mac_no_pin').pinned, false, 'its hello says it holds no pin (list_devices shows it)');
  } finally {
    await d.client.stop();
    await h.gw.close();
  }
});
