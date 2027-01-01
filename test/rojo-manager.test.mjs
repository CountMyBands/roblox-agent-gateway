// The Rojo plugin API (src/features/rojo/manager.js) on a free port (port 0,
// never ROJO_MANAGER_PORT), the plugin install, the server probe and its
// MessagePack decoder (against a local test server on a free port), and the
// feature's start/stop. No Rojo is started and no Studio touched.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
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

  const added = await request(port, 'POST', '/api/projects', { body: { projectPath: path.join(w.dataDir, 'repos', 'harbor', 'default.project.json') } });
  assert.equal(added.status, 201);
  const id = added.body.project.id;
  const list = await request(port, 'GET', '/api/projects');
  assert.equal(list.status, 200);
  assert.equal(list.body.version, 1);
  assert.deepEqual(list.body.projects.map((p) => [p.id, p.host, p.placeIds]), [[id, 'localhost', [555]]]);
  assert.equal(list.headers['access-control-allow-origin'], undefined, 'no CORS headers (ROJO_PLUGIN_API_STUDIO_ONLY)');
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

  // Another Host is refused.
  const rebound = await request(port, 'GET', '/api/projects', { headers: { host: 'evil.example', [ROJO_PLUGIN_SECRET_HEADER]: secret } });
  assert.equal(rebound.status, 403);
  assert.match(rebound.body.error, /NETWORK_GUARD_LOOPBACK_HOST/);

  assert.deepEqual((await request(port, 'DELETE', `/api/projects/${id}`)).body, { removed: id });
  assert.deepEqual((await request(port, 'GET', '/api/projects')).body.projects, []);
});
