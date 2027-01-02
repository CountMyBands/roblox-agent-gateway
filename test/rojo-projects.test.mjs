// Rojo servers (src/features/rojo/projects.js through the feature): one
// `rojo serve` per project on its own port, found by id/name/label/path,
// restarted with backoff after a crash, adopted across gateway restarts,
// stopped on quit. The plugin API that serves their list (manager.js, on a free
// port, never ROJO_MANAGER_PORT), and the "Host a Rojo project here" picker
// (picker.js): which folders it lists and which git links it clones. Every
// process is a fake (src/features/rojo/fakes.js): nothing is started. An app's
// own end of hosting is test/devices-rojo-host.test.mjs.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Activity } from '../src/core/activity.js';
import { createRojoWorld, FakeRojoProcesses } from '../src/features/rojo/fakes.js';
import { createPicker, isGitUrl, repoName } from '../src/features/rojo/picker.js';
import { ROJO_MANAGER_PORT, ROJO_PLUGIN_SECRET_HEADER, ROJO_PORTS_FIRST } from '../src/constants/rojo.js';
import { tmpDir } from './helpers.mjs';

test('a broken project list survives startup and an attempted addition', async () => {
  const w = await createRojoWorld();
  const file = w.feature.servers.configPath;
  fs.writeFileSync(file, '{"projects":');
  await w.feature.servers.start({ schedule: false });
  assert.ok(w.activity.list().some((e) => /rojo-projects.json.*will not overwrite/.test(e.message)));
  assert.throws(() => w.feature.servers.add(w.project('hollow')), /restore.*restart/);
  assert.deepEqual(w.feature.api.list(), []);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"projects":');
});

test('start serves on loopback at its port from its folder, waits for an answer; stop kills only Rojo', async () => {
  const w = await createRojoWorld();
  const file = w.project('hollow', { name: 'Hollow Game' });
  const { project } = w.feature.api.add({ projectPath: file });
  const r = await w.call('rojo_project', { action: 'start', project: 'Hollow Game' });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.value.project.state, 'running');
  const [proc] = w.procs.spawned;
  assert.deepEqual(proc.args, ['serve', file, '--address', '127.0.0.1', '--port', String(project.port)]);
  assert.equal(proc.cwd, path.dirname(file));
  assert.equal(proc.command, 'rojo-fake');
  assert.equal(JSON.parse(fs.readFileSync(path.join(w.dataDir, 'rojo-projects.json'), 'utf8')).projects[0].pid, proc.pid, 'the pid is saved for the next gateway');

  // A pid that is no longer Rojo is never killed.
  proc.rojo = false;
  const stopped = await w.call('rojo_project', { action: 'stop', project: 'Hollow Game' });
  assert.equal(stopped.value.project.state, 'stopped');
  assert.deepEqual(w.procs.killed, []);
  assert.ok(w.decisions().some((d) => d.constant === 'rojo.ROJO_KILL_ONLY_REAL_ROJO' && d.action === 'skip'));

  await w.call('rojo_project', { action: 'start', project: 'Hollow Game' });
  const second = w.procs.spawned[1];
  await w.call('rojo_project', { action: 'stop', project: 'Hollow Game' });
  assert.deepEqual(w.procs.killed, [second.pid]);

  const removed = await w.call('rojo_project', { action: 'remove', project: 'Hollow Game' });
  assert.equal(removed.value.removed, project.id);
  assert.ok(fs.existsSync(file), 'remove leaves the files');
  assert.equal(w.feature.api.list().length, 0);
});

test('a gateway restart adopts running servers; a reused pid is forgotten; quitting stops them', async () => {
  const procs = new FakeRojoProcesses();
  const w1 = await createRojoWorld({ procs });
  w1.feature.api.add({ projectPath: w1.project('hollow') });
  w1.feature.api.add({ projectPath: w1.project('sim') });
  await w1.call('rojo_project', { action: 'start', project: 'hollow' });
  await w1.call('rojo_project', { action: 'start', project: 'sim' });
  const [harborProc, simProc] = procs.spawned;
  await w1.feature.stop(); // a restart: servers keep running
  assert.deepEqual(procs.killed, []);

  // sim's pid now belongs to another program.
  simProc.rojo = false;
  const w2 = await createRojoWorld({ procs, dataDir: w1.dataDir });
  await w2.feature.servers.start({ schedule: false });
  const adopted = w2.decisions().filter((d) => d.constant === 'rojo.ROJO_ADOPT_ACROSS_RESTARTS');
  assert.deepEqual(adopted.map((d) => d.detail.pid), [harborProc.pid]);
  const forgot = w2.decisions().find((d) => d.constant === 'rojo.ROJO_KILL_ONLY_REAL_ROJO');
  assert.equal(forgot.detail.pid, simProc.pid);
  const hollow = w2.feature.api.list().find((p) => p.name === 'hollow');
  assert.equal(hollow.state, 'running');
  assert.equal(hollow.pid, harborProc.pid);
  // sim wanted to run, so it is started again (its port still answers from the other program here only if serving).
  simProc.serving = false;
  await w2.feature.servers.refresh();
  assert.equal(procs.spawned.length, 3, 'sim relaunched');

  await w2.feature.shutdown({ quit: true });
  assert.deepEqual(procs.killed.sort(), [harborProc.pid, procs.spawned[2].pid].sort());
  assert.equal(w2.decisions().filter((d) => d.constant === 'rojo.ROJO_STOP_ON_QUIT').length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(w1.dataDir, 'rojo-projects.json'), 'utf8')).projects.every((p) => p.desiredRunning), true, 'they start again next launch');
});

test("projects.find and list say which machine a project's files are on and the places it serves (test copies and run_playtest read no other machine's path on the hub)", async () => {
  const dataDir = (await createRojoWorld()).dataDir;
  const here = path.join(dataDir, 'repos', 'game', 'default.project.json');
  fs.mkdirSync(path.dirname(here), { recursive: true });
  fs.writeFileSync(here, JSON.stringify({ name: 'Hollow Game', servePlaceIds: [555], tree: {} }));
  fs.writeFileSync(path.join(dataDir, 'rojo-projects.json'), JSON.stringify({ projects: [
    { id: 'here', name: 'Hollow Game', projectPath: here, port: ROJO_PORTS_FIRST },
    // The same path as a file on the hub: its places still come from its own machine.
    { id: 'there', name: 'Jungle Base', projectPath: here, port: ROJO_PORTS_FIRST + 1, host: 'agent', placeIds: [777] },
    { id: 'unknown', name: 'Sim', projectPath: '/Users/tester/sim/default.project.json', port: ROJO_PORTS_FIRST + 2, host: 'agent' },
  ] }));
  const w = await createRojoWorld({ machines: [{ id: 'win' }, { id: 'agent', remote: true }], dataDir });
  await w.feature.start?.();
  try {
    assert.deepEqual(w.feature.projects.list().map((p) => [p.id, p.host, p.placeIds]).sort(), [['here', null, [555]], ['there', 'agent', [777]], ['unknown', 'agent', null]]);
    assert.deepEqual(w.feature.projects.find('there').project, { id: 'there', name: 'Jungle Base', projectPath: here, host: 'agent', placeIds: [777] });
  } finally { await w.feature.stop?.(); }
});

test("a project's name or path means the one on the caller's PC, however it is spelled, and never quietly another PC's", async () => {
  const dataDir = (await createRojoWorld()).dataDir;
  const at = (...to) => path.join(dataDir, 'repos', ...to, 'default.project.json');
  const shared = at('Hollow-Game');
  const rows = [
    // The hub's answers to 'Hollow Game' by its folder alone; the other PC's by its very name, and it has another at the same path.
    { id: 'hubs', name: 'Arena', projectPath: shared }, { id: 'theirs', name: 'Hollow Game', projectPath: at('elsewhere'), host: 'agent' },
    { id: 'theirs-too', name: 'Jungle Base', projectPath: shared, host: 'agent' }, { id: 'hub-only', name: 'Sim', projectPath: at('sim') },
  ];
  for (const { projectPath, name, host } of rows) if (!host) { fs.mkdirSync(path.dirname(projectPath), { recursive: true }); fs.writeFileSync(projectPath, JSON.stringify({ name, tree: {} })); }
  fs.writeFileSync(path.join(dataDir, 'rojo-projects.json'), JSON.stringify({ projects: rows.map((r, i) => ({ ...r, port: ROJO_PORTS_FIRST + i })) }));
  const w = await createRojoWorld({ machines: [{ id: 'win' }, { id: 'agent', remote: true }], dataDir });
  await w.feature.start?.();
  try {
    const idOf = (query, near) => { const found = w.feature.projects.find(query, near); return found.project?.id ?? found.error; };
    assert.deepEqual([idOf('Hollow Game', null), idOf('Hollow Game', 'agent')], ['hubs', 'theirs']);
    assert.deepEqual([idOf(shared, null), idOf(shared, 'agent')], ['hubs', 'theirs-too']);
    assert.deepEqual([idOf('theirs', null), idOf('hubs', 'agent')], ['theirs', 'hubs'], 'an id is always that one');
    assert.deepEqual([idOf('Sim', 'agent'), idOf('Jungle Base', null)], ['hub-only', 'theirs-too'], 'a name only one PC has');
    assert.match(idOf(at('sim'), 'agent'), /No Rojo project matches .* on 'agent', the PC this agent runs on/, "the hub's path is not its own");
  } finally { await w.feature.stop?.(); }
});

// ------------------------------------------------------------ the plugin API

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

// ------------------------------------------------------------ the picker

/** Writes files below a root. @param {string} root @param {string[]} rels */
function files(root, rels) {
  for (const rel of rels) {
    const f = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ name: 'x', tree: { $className: 'DataModel' } }));
  }
}

/** A Rules registry stand-in Activity's Decisions need (constants only). */
const rulesStub = /** @type {*} */ ({ def: () => { throw new Error('no rules here'); }, effective: () => ({}) });

test('the hub: one folder at a time for autocomplete, inside the home folder or a known project only (one Decision per folder)', async () => {
  const home = tmpDir();
  files(path.join(home, 'Documents', 'GitHub'), ['Hollow-Game/default.project.json', 'Prairie-Fort/game.project.json', 'Prairie-Fort/lobby.project.json', 'UI/_skill_work/lab.project.json']);
  fs.writeFileSync(path.join(home, 'Documents', 'GitHub', 'Prairie-Fort', 'notes.txt'), 'x');
  const outsideProject = path.join(tmpDir(), 'Elsewhere', 'default.project.json');
  files(path.dirname(path.dirname(outsideProject)), ['Elsewhere/default.project.json']);
  const activity = new Activity(rulesStub);
  const known = [{ id: 'else', name: 'Elsewhere', projectPath: outsideProject, folderPath: path.dirname(outsideProject), machine: 'win' }];
  const picker = createPicker({ hub: () => 'win', host: () => ({ kind: 'local', os: 'windows', home }), projects: () => known, activity, dataDir: tmpDir() });

  const gh = /** @type {*} */ (await picker.list('win', path.join(home, 'Documents', 'GitHub')));
  assert.deepEqual(gh.entries.map((e) => `${e.kind}:${e.name}`), ['dir:Hollow-Game', 'dir:Prairie-Fort', 'dir:UI']);
  assert.equal(gh.parent, path.join(home, 'Documents'));
  const orchard = /** @type {*} */ (await picker.list('win', '~/Documents/GitHub/Prairie-Fort'));
  assert.deepEqual(orchard.entries.map((e) => `${e.kind}:${e.name}`), ['project:game.project.json', 'project:lobby.project.json'], '~ is the home folder; only project files, not other files');
  assert.equal((/** @type {*} */ (await picker.list('win', path.join(home, 'nope')))).missing, true);

  const root = /** @type {*} */ (await picker.list('win', 'C:\\Windows'));
  assert.deepEqual([root.refused, root.reason, root.outside], [true, 'rojo.ROJO_PICKER_HOME_ONLY', true]);
  await picker.list('win', 'C:\\Windows');
  assert.equal(activity.list().filter((e) => e.kind === 'decision' && e.constant === 'rojo.ROJO_PICKER_HOME_ONLY').length, 1, 'one Decision per folder, not per keystroke');
  const elsewhere = /** @type {*} */ (await picker.list('win', path.dirname(outsideProject)));
  assert.deepEqual(elsewhere.entries.map((e) => e.name), ['default.project.json'], "a known project's folder outside home may be listed");
  assert.match(String((/** @type {*} */ (await picker.list('win', 'relative/dir'))).error), /Not a full path/);
});

test('git links: https, ssh and git@ only, never one carrying a password or token, and never anything a shell or git would read as an option', () => {
  for (const ok of ['https://github.com/alex/Hollow-Game.git', 'https://github.com/alex/Hollow-Game', 'git@github.com:alex/Hollow-Game.git', 'ssh://git@github.com/alex/harbor.git']) assert.ok(isGitUrl(ok), ok);
  for (const bad of ['https://alex:ghp_abc@github.com/alex/x.git', 'https://ghp_abc@github.com/alex/x.git', '--upload-pack=touch /tmp/x', 'ext::sh -c touch', "git@github.com:alex/x'; rm -rf ~", 'file:///etc', 'C:\\Users\\alex', 'http://github.com/a/b']) assert.equal(isGitUrl(bad), false, bad);
  assert.equal(repoName('https://github.com/alex/Hollow-Game.git'), 'Hollow-Game');
  assert.equal(repoName('git@github.com:alex/protect.git/'), 'protect');
});
