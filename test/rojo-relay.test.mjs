// Encrypted LAN sync, end to end (src/features/rojo/relay.js, links.js,
// src/devices/rojoForward.js, src/tls/hubCert.js; ROJO_LINKS_LAN_ENCRYPTED):
// Rojo stays on loopback; a sync over the LAN reaches it through the gateway's
// relay, which speaks only TLS with the hub's certificate and lets in only the
// plugin secret of the machine whose window holds the project's lease
// (ROJO_LINKS_RELAY_KNOWN_MACHINES_ONLY). On the machine paired by code, the
// app's forwarder listens on loopback and carries Studio's plain HTTP and
// WebSocket to the relay over TLS pinned to the hub's certificate.
// A fake Rojo (HTTP + a WebSocket that echoes), the relay and the forwarder
// all listen on 127.0.0.1 on free ports (port 0); no real Rojo, Studio, device
// or LAN address is used.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import tls from 'node:tls';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { createRelay } from '../src/features/rojo/relay.js';
import { createRojoForwards } from '../src/devices/rojoForward.js';
import { makeSelfSignedCert } from '../src/tls/hubCert.js';
import { ROJO_PLUGIN_SECRET_HEADER } from '../src/constants/rojo.js';
import { configSource } from '../src/features/rojo/plugin/model.js';

const LAN_IP = '192.168.1.20';

/** A stand-in Rojo on a free loopback port: answers HTTP, echoes a WebSocket's bytes, and records what reached it. */
async function fakeRojo(t) {
  const hits = [];
  const upgrades = [];
  const server = http.createServer((req, res) => {
    hits.push({ method: req.method, url: req.url, headers: req.headers });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ projectName: 'Hollow Game', serverVersion: '7.7.0' }));
  });
  const open = new Set();
  server.on('upgrade', (req, socket) => {
    upgrades.push({ url: req.url, headers: req.headers });
    open.add(socket);
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.on('data', (d) => socket.write(d));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  // An upgraded socket no longer belongs to the server: it is ended here, or close() would wait for it.
  t.after(() => { for (const s of open) s.destroy(); server.closeAllConnections(); return new Promise((r) => server.close(r)); });
  return { port: server.address().port, hits, upgrades };
}

/** Studio's plain HTTP request to its own machine. @param {number} port @param {string|null} secret @param {string} [path] */
function get(port, secret, path = '/api/rojo') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, agent: false, headers: secret ? { [ROJO_PLUGIN_SECRET_HEADER]: secret } : {} }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** A WebSocket upgrade; on success sends `hello` and resolves with the echo. @param {number} port @param {string|null} secret @param {string} [path] */
function socket(port, secret, path = '/api/socket/0') {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path, agent: false,
      headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', ...(secret ? { [ROJO_PLUGIN_SECRET_HEADER]: secret } : {}) },
    });
    req.on('upgrade', (res, s) => {
      s.once('data', (d) => { s.destroy(); resolve({ status: res.statusCode, echo: String(d) }); });
      s.write('hello');
    });
    req.on('response', (res) => { res.resume(); resolve({ status: res.statusCode, echo: null }); });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Hollow Game on the hub, synced over the LAN into a Studio on 'imac', a machine paired by code. The relay really
 * listens (TLS, on loopback, port 0) in front of the fake Rojo; the device link is a stand-in that hands the hub's
 * rojo.forwards straight to a real forwarder (on loopback, port 0) holding the given pin (default the hub's).
 */
async function lanWorld(t, { pin = null } = {}) {
  const rojo = await fakeRojo(t);
  const cert = makeSelfSignedCert();
  /** @type {import('../src/features/rojo/relay.js').Relay[]} */
  const made = [];
  const relayPort = () => made.at(-1)?.address()?.port;
  // The app: its LAN address (LAN_IP) is mapped to the loopback relay, as a LAN would route it.
  const tlsCalls = [];
  const forwards = createRojoForwards({
    pin: () => pin ?? cert.pin, localPort: () => 0,
    connect: (o) => { tlsCalls.push({ host: o.host, port: o.port }); return tls.connect({ ...o, host: '127.0.0.1', port: relayPort() }); },
  });
  t.after(() => forwards.close());
  const sent = [];
  const devices = { call: async (machine, method, params) => { sent.push({ machine, method, params }); return forwards.set(params.forwards); }, describe: () => ({ connected: true, connectedAt: 'once' }) };
  const w = await createRojoWorld({
    machines: [{ id: 'win' }, { id: 'imac', device: true }],
    values: { global: { 'rojo.links.allowed': ['thisPC', 'lan'] }, machines: { imac: { 'rojo.maySync': 'yes' } } },
    gatewayWindows: ['imac:one'], addresses: { tailscale: null, lan: LAN_IP },
    // Where it listens and what it forwards to are moved to loopback test ports; who it lets in, and TLS, are the real ones.
    deps: {
      devices, hubCert: { ensure: async () => cert, pin: () => cert.pin },
      relay: (o) => { const r = createRelay({ ...o, address: '127.0.0.1', port: 0, targetPort: rojo.port }); made.push(r); return r; },
    },
  });
  t.after(() => w.feature.stop());
  w.studios.add('imac:one', { name: 'Hollow Game', placeId: 555 }).add('win:copy', { name: 'Hollow Game copy', placeId: 555, testCopy: true });
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [555] }) }).project;
  const secrets = { imac: await w.feature.pluginSecrets.issue('imac'), win: await w.feature.pluginSecrets.issue('win') };
  assert.equal((await w.call('rojo_project', { action: 'start', project: 'Hollow Game' })).isError, false);
  const r = await w.call('rojo_connect', { target_studio_id: 'imac:one', project: 'Hollow Game' });
  const relay = made.at(-1);
  return { ...w, rojo, harbor, secrets, relay, connect: r, cert, forwards, sent, tlsCalls, relayPort: relay?.address()?.port, local: forwards.list()[0]?.listening };
}

test('LAN: Studio\'s plain HTTP on its own machine reaches Rojo through the forwarder and the TLS relay; secrets checked inside TLS', async (t) => {
  const w = await lanWorld(t);
  assert.equal(w.connect.isError, false, w.connect.text);
  assert.equal(w.relay.state(), 'listening');
  assert.equal(w.relay.secure(), true);
  assert.equal(w.feature.api.list()[0].host, 'localhost', 'Studio is pointed at its own machine');
  assert.deepEqual(w.procs.spawned.map((p) => p.args.slice(2, 4)), [['--address', '127.0.0.1']], 'Rojo itself stays on loopback');
  assert.deepEqual(w.sent.map((s) => s.params.forwards), [[{ port: w.harbor.port, host: LAN_IP, relayPort: w.harbor.port }]]);
  assert.equal(w.forwards.list()[0].error, undefined, 'the app checked the relay\'s certificate before Studio was told to connect');
  assert.ok(w.tlsCalls.every((c) => c.host === LAN_IP && c.port === w.harbor.port), 'the app dials the hub\'s LAN address at the project\'s port');

  const none = await get(w.local, null);
  assert.equal(none.status, 401);
  assert.doesNotMatch(none.text, /Hollow Game/);
  assert.equal((await get(w.local, 'ab'.repeat(32))).status, 401);
  const other = await get(w.local, w.secrets.win);
  assert.equal(other.status, 403);
  assert.match(other.text, /'win' does not hold this project's sync \('imac' does\)/);
  assert.equal(w.rojo.hits.length, 0, 'Rojo saw none of them');

  const ok = await get(w.local, w.secrets.imac, '/api/read/1,2');
  assert.equal(ok.status, 200);
  assert.match(ok.text, /"projectName":"Hollow Game"/);
  assert.deepEqual(w.rojo.hits.map((h) => [h.method, h.url]), [['GET', '/api/read/1,2']]);
  assert.equal(w.rojo.hits[0].headers[ROJO_PLUGIN_SECRET_HEADER], undefined, 'the secret stays with the relay');

  const refused = w.decisions().filter((d) => d.constant === 'rojo.ROJO_LINKS_RELAY_KNOWN_MACHINES_ONLY');
  assert.deepEqual(refused.map((d) => d.detail.status).sort(), [401, 403], 'one Decision per kind of refusal, not per request');
  assert.ok(refused.every((d) => d.action === 'refuse' && d.detail.link === 'lan'));
});

test('LAN: an app holding another pin refuses the hub\'s relay: the connect fails with why and nothing reaches Rojo', async (t) => {
  const w = await lanWorld(t, { pin: makeSelfSignedCert().pin });
  assert.equal(w.connect.isError, true);
  assert.match(w.connect.value.error, /^The gateway could not carry Hollow Game to 'imac' over the LAN, encrypted: port \d+: the hub at 192\.168\.1\.20:\d+ showed a certificate that is not the one this machine was paired with; pair this machine again\.$/);
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null);
  assert.equal(w.studios.scripts.length, 0, 'Studio was never pointed at it');
  assert.equal(w.rojo.hits.length + w.rojo.upgrades.length, 0);
  // The lease went, so the app is told to carry nothing.
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(w.sent.at(-1).params.forwards, []);
  assert.deepEqual(w.forwards.list(), []);
});

test('a LAN relay with no certificate does not start: the LAN is never served unencrypted', async () => {
  const r = createRelay({ address: '127.0.0.1', port: 0, targetPort: 1, check: async () => ({ ok: true }), tls: async () => null });
  const out = await r.start();
  assert.match(out.error, /never served unencrypted/);
  assert.equal(r.state(), 'failed');
  assert.equal(r.address(), null, 'nothing listens');
});

test('the plugin sends the secret only as a header: no URL carries it, and the install writes no query name', () => {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'features', 'rojo', 'plugin', 'src');
  const api = fs.readFileSync(path.join(dir, 'ApiContext.lua'), 'utf8');
  const ws = api.slice(api.indexOf('function ApiContext:connectWebSocket'));
  assert.match(ws, /local headers = GatewayAuth\.headers\(\)[\s\S]*CreateWebStreamClient[\s\S]*Headers = if next\(headers\) then headers else nil/, 'the header; no empty Headers table, which Studio refuses');
  assert.doesNotMatch(api, /GatewayAuth\.url/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'GatewayAuth.lua'), 'utf8'), /function GatewayAuth\.url|SECRET_QUERY/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'GatewayConfig.lua'), 'utf8'), /SECRET_QUERY/);
  assert.doesNotMatch(configSource({ port: 1, machine: 'm', secret: 'ab' }), /SECRET_QUERY|rag_plugin_secret/);
  // Every plugin source: the secret is read only in GatewayAuth, onto headers.
  for (const file of fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.lua'))) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    if (path.basename(file) !== 'GatewayAuth.lua' && path.basename(file) !== 'Loader.lua') assert.doesNotMatch(text, /GatewayConfig\.SECRET\b/, `${file} reads no secret`);
  }
});
