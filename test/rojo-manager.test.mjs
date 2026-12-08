// The Rojo plugin API (src/features/rojo/manager.js) on a free port (port 0,
// never ROJO_MANAGER_PORT), the plugin install, the server probe and its
// MessagePack decoder (against a local test server on a free port), and the
// feature's start/stop. No Rojo is started and no Studio touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { decodeMsgpack, pluginsFolder, probe, resolveRojoCommand } from '../src/features/rojo/adapters.js';
import { ROJO_MANAGER_PORT, ROJO_PLUGIN_SECRET_HEADER } from '../src/constants/rojo.js';

/** The machine secret requests carry (a test issues one per world). */
let secret = '';

/** @param {number} port @param {string} method @param {string} route @param {{body?: object, headers?: Record<string, string>}} [o] */
function request(port, method, route, { body, headers = { [ROJO_PLUGIN_SECRET_HEADER]: secret } } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path: route, headers: { ...(data ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, headers: res.headers, body: json }); });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

test('the plugin API serves the project list and v2\'s project actions on loopback only', async (t) => {
  const w = await createRojoWorld({ managerPort: 0 });
  w.project('harbor', { name: 'Hollow Game', servePlaceIds: [555] });
  await w.feature.start();
  t.after(() => w.feature.stop());
  const port = w.feature.manager.port();
  assert.ok(port && port !== ROJO_MANAGER_PORT);

  // Only a request with a machine's plugin secret is answered (ROJO_PLUGIN_API_REQUIRES_SECRET), one Decision per kind.
  secret = await w.feature.pluginSecrets.issue('win');
  assert.equal((await request(port, 'GET', '/api/projects', { headers: {} })).status, 401);
  assert.equal((await request(port, 'GET', '/api/projects', { headers: { [ROJO_PLUGIN_SECRET_HEADER]: 'ab'.repeat(32) } })).status, 401);
  assert.equal((await request(port, 'POST', '/api/projects', { headers: {}, body: { projectPath: 'x', start: true } })).status, 401, 'G2: no project is added or started without one');
  assert.equal(w.decisions().filter((d) => d.constant === 'rojo.ROJO_PLUGIN_API_REQUIRES_SECRET').length, 2);
  assert.equal((await request(port, 'OPTIONS', '/api/projects', { headers: {} })).status, 204, 'a preflight needs none');

  const added = await request(port, 'POST', '/api/projects', { body: { projectPath: path.join(w.dataDir, 'repos', 'harbor', 'default.project.json') } });
  assert.equal(added.status, 201);
  const id = added.body.project.id;
  const list = await request(port, 'GET', '/api/projects');
  assert.equal(list.status, 200);
  assert.equal(list.body.version, 1);
  assert.deepEqual(list.body.projects.map((p) => [p.id, p.host, p.placeIds]), [[id, 'localhost', [555]]]);
  assert.equal(list.headers['access-control-allow-origin'], '*');
  assert.equal(list.headers['cache-control'], 'no-store');
  assert.equal((await request(port, 'GET', '/api/status')).body.ok, true);
  assert.equal((await request(port, 'POST', '/api/projects', { body: { projectPath: path.join(w.dataDir, 'repos', 'harbor', 'default.project.json') } })).status, 200, 'already there');
  assert.equal((await request(port, 'POST', '/api/projects', { body: { projectPath: 'x.txt' } })).status, 400);

  const started = await request(port, 'POST', `/api/projects/${id}/start`);
  assert.equal(started.status, 200);
  assert.equal(started.body.project.desiredRunning, true);
  assert.equal(w.procs.spawned.length, 1);
  const logs = await request(port, 'GET', `/api/projects/${id}/logs`);
  assert.ok(logs.body.lines.some((l) => l.includes('Starting: rojo-fake serve')));
  assert.deepEqual((await request(port, 'DELETE', `/api/projects/${id}/logs`)).body, { ok: true, lines: [] });
  assert.equal((await request(port, 'POST', `/api/projects/${id}/restart`)).status, 200);
  assert.equal((await request(port, 'POST', `/api/projects/${id}/stop`)).body.project.state, 'stopped');
  assert.equal((await request(port, 'POST', '/api/projects/nope/start')).status, 404);
  assert.equal((await request(port, 'GET', `/api/projects/${id}/dance`)).status, 404);

  // A web page may read the list but not change it; another Host is refused.
  const page = await request(port, 'POST', `/api/projects/${id}/start`, { headers: { origin: 'https://evil.example', [ROJO_PLUGIN_SECRET_HEADER]: secret } });
  assert.equal(page.status, 403);
  assert.match(page.body.error, /NETWORK_GUARD_SAME_ORIGIN/);
  assert.equal((await request(port, 'GET', '/api/projects', { headers: { origin: 'https://evil.example', [ROJO_PLUGIN_SECRET_HEADER]: secret } })).status, 200);
  assert.equal((await request(port, 'POST', `/api/projects/${id}/stop`, { headers: { origin: 'http://localhost:4747', [ROJO_PLUGIN_SECRET_HEADER]: secret } })).status, 200);
  const rebound = await request(port, 'GET', '/api/projects', { headers: { host: 'evil.example', [ROJO_PLUGIN_SECRET_HEADER]: secret } });
  assert.equal(rebound.status, 403);
  assert.match(rebound.body.error, /NETWORK_GUARD_LOOPBACK_HOST/);
  assert.equal((await request(port, 'OPTIONS', '/api/projects')).status, 204);

  assert.deepEqual((await request(port, 'DELETE', `/api/projects/${id}`)).body, { removed: id });
  assert.deepEqual((await request(port, 'GET', '/api/projects')).body.projects, []);
});

test('a busy plugin port is retried, as a Decision, and closing stops the retry', async (t) => {
  const busy = http.createServer();
  await new Promise((r) => busy.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => busy.close(r)));
  const w = await createRojoWorld({ managerPort: busy.address().port });
  await w.feature.start();
  assert.equal(w.feature.manager.port(), null);
  const d = w.decisions().find((x) => x.constant === 'rojo.ROJO_MANAGER_RETRY_MS');
  assert.equal(d.action, 'retry');
  await w.feature.stop();
});

test("Studio's plugins folder on Windows comes from LOCALAPPDATA", () => {
  assert.equal(pluginsFolder({ LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' }), ['C:', 'Users', 'x', 'AppData', 'Local', 'Roblox', 'Plugins'].join(path.sep));
});

test("the Rojo program: RAG_ROJO first; v2's ROJO_MULTIPLEX_ROJO is not read (the user, 2026-12-08)", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rojo-cmd-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  assert.equal(resolveRojoCommand({ dataDir, env: { RAG_ROJO: 'C:\\tools\\rojo.exe', ROJO_MULTIPLEX_ROJO: 'old-rojo' } }), 'C:\\tools\\rojo.exe');
  assert.notEqual(resolveRojoCommand({ dataDir, env: { ROJO_MULTIPLEX_ROJO: 'old-rojo' } }), 'old-rojo');
});

test('the probe reads Rojo 7.7\'s MessagePack info and older JSON info; anything else is not Rojo', async (t) => {
  // {"projectName":"Hollow","serverVersion":"7.7.0","protocolVersion":5,"expectedPlaceIds":[555],"ok":true,"none":nil}
  const enc = (s) => Buffer.concat([Buffer.from([0xa0 | s.length]), Buffer.from(s)]);
  const msgpack = Buffer.concat([
    Buffer.from([0x86]),
    enc('projectName'), enc('Hollow'),
    enc('serverVersion'), enc('7.7.0'),
    enc('protocolVersion'), Buffer.from([0x05]),
    enc('expectedPlaceIds'), Buffer.from([0x91, 0xcd, 0x02, 0x2b]),
    enc('ok'), Buffer.from([0xc3]),
    enc('none'), Buffer.from([0xc0]),
  ]);
  assert.deepEqual(decodeMsgpack(msgpack), { projectName: 'Hollow', serverVersion: '7.7.0', protocolVersion: 5, expectedPlaceIds: [555], ok: true, none: null });
  assert.throws(() => decodeMsgpack(Buffer.from([0x92, 0x01])), /truncated/);

  let mode = 'msgpack';
  const server = http.createServer((req, res) => {
    if (req.url !== '/api/rojo') { res.writeHead(404); return res.end(); }
    if (mode === 'msgpack') { res.writeHead(200, { 'content-type': 'application/msgpack' }); return res.end(msgpack); }
    if (mode === 'json') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ projectName: 'Old', serverVersion: '7.4.0' })); }
    if (mode === 'garbage') { res.writeHead(200); return res.end('???'); }
    res.writeHead(500); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const port = server.address().port;
  assert.equal((await probe(port)).projectName, 'Hollow');
  mode = 'json';
  assert.equal((await probe(port)).serverVersion, '7.4.0');
  mode = 'garbage';
  assert.deepEqual(await probe(port), {}, 'a 200 that cannot be read is still a Rojo server');
  mode = 'fail';
  assert.equal(await probe(port), null);
});
