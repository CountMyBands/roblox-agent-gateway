// The Tailscale/LAN relay (src/features/rojo/relay.js, links.js): Rojo stays
// on loopback, and a sync over the LAN reaches it through the gateway's relay,
// which lets in only the plugin secret of the machine whose window holds the
// project's lease (ROJO_LINKS_RELAY_KNOWN_MACHINES_ONLY), over HTTP and
// WebSocket. A fake Rojo (HTTP + a WebSocket that echoes) and the relay both
// listen on 127.0.0.1 on free ports (port 0); no real Rojo, Studio or LAN
// address is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { createRelay } from '../src/features/rojo/relay.js';
import { ROJO_PLUGIN_SECRET_HEADER } from '../src/constants/rojo.js';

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

/** @param {number} port @param {string|null} secret @param {string} [path] */
function get(port, secret, path = '/api/rojo') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, headers: secret ? { [ROJO_PLUGIN_SECRET_HEADER]: secret } : {} }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** A WebSocket upgrade through the relay; on success sends `hello` and resolves with the echo. @param {number} port @param {string|null} secret */
function socket(port, secret) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: '/api/socket/0',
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

/** Hollow Game on the hub, synced over the LAN into the Mac's Studio; the relay really listens (on loopback, port 0) in front of the fake Rojo. */
async function lanWorld(t) {
  const rojo = await fakeRojo(t);
  /** @type {import('../src/features/rojo/relay.js').Relay[]} */
  const made = [];
  const w = await createRojoWorld({
    values: { global: { 'rojo.links.allowed': ['thisPC', 'lan'] }, machines: { agent: { 'rojo.maySync': 'yes' } } },
    gatewayWindows: ['agent:mac'], addresses: { tailscale: null, lan: LAN_IP },
    // Where it listens and what it forwards to are moved to loopback test ports; who it lets in is the real check.
    deps: { relay: (o) => { const r = createRelay({ ...o, address: '127.0.0.1', port: 0, targetPort: rojo.port }); made.push(r); return r; } },
  });
  t.after(() => w.feature.stop());
  w.studios.add('agent:mac', { name: 'Hollow Game', placeId: 555 }).add('win:copy', { name: 'Hollow Game copy', placeId: 555, testCopy: true });
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [555] }) }).project;
  const secrets = { agent: await w.feature.pluginSecrets.issue('agent'), win: await w.feature.pluginSecrets.issue('win') };
  assert.equal((await w.call('rojo_project', { action: 'start', project: 'Hollow Game' })).isError, false);
  const r = await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  assert.equal(r.isError, false, r.text);
  const relay = made.at(-1);
  assert.equal(relay.state(), 'listening');
  return { ...w, rojo, harbor, secrets, relay, port: relay.address().port };
}

test('LAN relay, HTTP: no secret and an unknown one get 401, another machine\'s 403, only the lease holder\'s reaches Rojo', async (t) => {
  const w = await lanWorld(t);
  assert.equal(w.feature.api.list()[0].host, LAN_IP, 'the plugin is pointed at the LAN address');
  assert.deepEqual(w.procs.spawned.map((p) => p.args.slice(2, 4)), [['--address', '127.0.0.1']], 'Rojo itself stays on loopback');

  const none = await get(w.port, null);
  assert.equal(none.status, 401);
  assert.doesNotMatch(none.text, /Hollow Game/);
  assert.equal((await get(w.port, 'ab'.repeat(32))).status, 401);
  const other = await get(w.port, w.secrets.win);
  assert.equal(other.status, 403);
  assert.match(other.text, /'win' does not hold this project's sync \('agent' does\)/);
  assert.equal(w.rojo.hits.length, 0, 'Rojo saw none of them');

  const ok = await get(w.port, w.secrets.agent, '/api/read/1,2');
  assert.equal(ok.status, 200);
  assert.match(ok.text, /"projectName":"Hollow Game"/);
  assert.deepEqual(w.rojo.hits.map((h) => [h.method, h.url]), [['GET', '/api/read/1,2']]);
  assert.equal(w.rojo.hits[0].headers[ROJO_PLUGIN_SECRET_HEADER], undefined, 'the secret stays with the relay');

  const refused = w.decisions().filter((d) => d.constant === 'rojo.ROJO_LINKS_RELAY_KNOWN_MACHINES_ONLY');
  assert.deepEqual(refused.map((d) => d.detail.status).sort(), [401, 403], 'one Decision per kind of refusal, not per request');
  assert.ok(refused.every((d) => d.action === 'refuse' && d.detail.link === 'lan'));
});

test('LAN relay, WebSocket: only the lease holder\'s secret is passed through, byte for byte', async (t) => {
  const w = await lanWorld(t);
  assert.deepEqual(await socket(w.port, null), { status: 401, echo: null });
  assert.deepEqual(await socket(w.port, 'cd'.repeat(32)), { status: 401, echo: null });
  assert.deepEqual(await socket(w.port, w.secrets.win), { status: 403, echo: null });
  assert.equal(w.rojo.upgrades.length, 0, 'Rojo saw none of them');
  assert.deepEqual(await socket(w.port, w.secrets.agent), { status: 101, echo: 'hello' });
  assert.equal(w.rojo.upgrades.length, 1);
  assert.equal(w.rojo.upgrades[0].url, '/api/socket/0');
  assert.equal(w.rojo.upgrades[0].headers[ROJO_PLUGIN_SECRET_HEADER], undefined);
});

test('LAN relay: a machine no longer in the gateway gets 401; when the lease moves to the hub the relay closes', async (t) => {
  const w = await lanWorld(t);
  // The Mac leaves the gateway: its secret names no machine any more.
  const mac = w.router.backends.get('agent');
  w.router.backends.delete('agent');
  assert.equal((await get(w.port, w.secrets.agent)).status, 401);
  w.router.backends.set('agent', mac);
  assert.equal((await get(w.port, w.secrets.agent)).status, 200);

  // The project moves to the hub's test copy: no LAN sync needs the relay.
  const moved = await w.call('rojo_connect', { target_studio_id: 'win:copy', project: 'Hollow Game', takeover: true });
  assert.equal(moved.isError, false, moved.text);
  await new Promise((r) => setImmediate(r));
  assert.equal(w.relay.state(), 'closed');
  await assert.rejects(get(w.port, w.secrets.agent));
  assert.equal(w.feature.api.list()[0].host, 'localhost');
});
