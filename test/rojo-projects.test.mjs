// Rojo servers (src/features/rojo/projects.js through the feature): one
// `rojo serve` per project on its own port, found by id/name/label/path,
// restarted with backoff after a crash, adopted across gateway restarts,
// stopped on quit, and only ever served where rojo.mayHost allows. Every
// process is a fake (src/features/rojo/fakes.js): nothing is started.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRojoWorld, FakeRojoProcesses } from '../src/features/rojo/fakes.js';
import { ROJO_PORTS_FIRST, ROJO_RESTART_MAX_MS, ROJO_RESTART_MIN_MS, ROJO_START_TIMEOUT_MS } from '../src/constants/rojo.js';

test('rojo_project add validates the file, gives each project its own port, and saves v2\'s file shape', async () => {
  const w = await createRojoWorld();
  const bad = await w.call('rojo_project', { action: 'add', project_path: path.join(w.dataDir, 'nope.json') });
  assert.equal(bad.isError, true);
  assert.match(bad.value.error, /\.project\.json or \.project\.jsonc/);
  const missing = await w.call('rojo_project', { action: 'add', project_path: path.join(w.dataDir, 'gone.project.json') });
  assert.match(missing.value.error, /There is no project file/);
  const broken = w.project('broken', { raw: '{ not json' });
  assert.match((await w.call('rojo_project', { action: 'add', project_path: broken })).value.error, /not valid JSON/);

  const hollow = w.project('hollow', { name: 'Hollow Game', servePlaceIds: [555] });
  const sim = w.project('sim', { file: 'game.project.jsonc', raw: '{\n // comments are fine\n "name": "Sim",\n "tree": {},\n}' });
  const a = await w.call('rojo_project', { action: 'add', project_path: hollow });
  assert.equal(a.isError, false);
  assert.deepEqual({ name: a.value.project.name, port: a.value.project.port, state: a.value.project.state, host: a.value.project.host, machine: a.value.project.machine, placeIds: a.value.project.placeIds, label: a.value.project.label },
    { name: 'Hollow Game', port: ROJO_PORTS_FIRST, state: 'stopped', host: 'localhost', machine: 'win', placeIds: [555], label: 'hollow/Hollow Game' });
  assert.match(a.value.project.id, /^hollow-game-[0-9a-f]{7}$/);
  const b = await w.call('rojo_project', { action: 'add', project_path: sim });
  assert.equal(b.value.project.port, ROJO_PORTS_FIRST + 1);
  const again = await w.call('rojo_project', { action: 'add', project_path: hollow });
  assert.equal(again.value.existing, true);

  const saved = JSON.parse(fs.readFileSync(path.join(w.dataDir, 'rojo-projects.json'), 'utf8'));
  assert.deepEqual(saved.projects.map((p) => [p.name, p.port, p.desiredRunning]), [['Hollow Game', ROJO_PORTS_FIRST, false], ['Sim', ROJO_PORTS_FIRST + 1, false]]);
  assert.equal(w.procs.spawned.length, 0, 'adding does not start');

  const list = await w.call('rojo_projects');
  assert.equal(list.isError, false);
  assert.deepEqual({ configured: list.value.configured, running: list.value.running, machines: list.value.machines, rojo: list.value.rojo }, { configured: 2, running: 0, machines: ['win', 'agent'], rojo: 'rojo-fake' });
  // What the dashboard's Technical fold showed is the agents' (the user 2026-12-15: "remove technical stuff").
  assert.equal(list.value.syncLogPath, path.join(w.dataDir, 'logs', 'rojo-sync.jsonl'));
  const hollowRow = list.value.projects.find((p) => p.name === 'Hollow Game');
  assert.ok(path.isAbsolute(hollowRow.logPath) && hollowRow.logPath.endsWith(`${hollowRow.id}.log`), "its server log on the hub");
  assert.equal(hollowRow.syncDown, null, 'no dropped sync');
  for (const key of ['folderPath', 'projectPath', 'port', 'pid', 'detail', 'id']) assert.ok(key in hollowRow, key);
});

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

test('projects are found by id, name, folder/name label, path or file stem, and ambiguity is named', async () => {
  const w = await createRojoWorld();
  const one = w.project('hollow', { name: 'Hollow Game' });
  const two = w.project('hollow-copy', { name: 'Hollow Game' });
  w.feature.api.add({ projectPath: one });
  w.feature.api.add({ projectPath: two });
  const find = (q) => w.feature.projects.find(q);
  assert.match(find('Hollow Game').error, /matches more than one project \(hollow\/Hollow Game, hollow-copy\/Hollow Game\)/);
  assert.equal(find('hollow/hollow game').project.projectPath, one);
  assert.equal(find('HOLLOW-COPY / Hollow Game').project.projectPath, two);
  assert.equal(find(one).project.projectPath, one);
  assert.match(find('hollow-copy/default').project.projectPath, /hollow-copy/);
  const id = find('hollow/Hollow Game').project.id;
  assert.deepEqual(Object.keys(find(id).project), ['id', 'name', 'projectPath', 'host', 'placeIds']);
  assert.match(find('').error, /Name the project/);
  assert.match(find('nothing').error, /No Rojo project matches 'nothing'\. Projects: hollow\/Hollow Game, hollow-copy\/Hollow Game/);
  // Looser spellings (case, spaces, hyphens ignored), then the folder alone; ambiguity still named.
  assert.equal(find('Hollow-copy').project.projectPath, two, 'the folder alone');
  assert.match(find('HollowGame').error, /matches more than one project/);
  const w2 = await createRojoWorld();
  const solo = w2.project('Hollow-Game', { name: 'Hollow Game' });
  w2.feature.api.add({ projectPath: solo });
  assert.equal(w2.feature.projects.find('Hollow-Game').project.projectPath, solo);
  assert.equal(w2.feature.projects.find('hollow_game').project.projectPath, solo);
  assert.match(w2.feature.projects.find('Hollow Gamez').error, /No Rojo project matches/);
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

/** The app has started Rojo but has not sent its pid to the hub yet. */
async function pendingStart() {
  const started = Promise.withResolvers();
  const killed = [];
  const devices = {
    offers: () => ({ ok: true }),
    call: async (_machine, method, p) => {
      if (method === 'rojo.read') return { text: '{"name":"Hollow Game","servePlaceIds":[555]}' };
      if (method === 'rojo.start') return started.promise;
      if (method === 'rojo.isRojo') return { alive: true, rojo: true };
      if (method === 'rojo.kill') { killed.push(p.pid); return { ok: true }; }
      if (method === 'rojo.check') return { alive: true, server: { expectedPlaceIds: [777] } };
      throw new Error(method);
    },
  };
  const w = await createRojoWorld({ values: { machines: { agent: { 'rojo.mayHost': 'yes' } } }, deps: { devices } });
  const { project } = await w.feature.api.add({ machine: 'agent', projectPath: '/Hollow/default.project.json', start: true });
  return { ...w, id: project.id, started, killed, devices };
}

test('Stop, Remove and quit wait for the remote pid before stopping the server', async () => {
  for (const action of ['stop', 'remove', 'quit']) {
    const { feature, id, started, killed } = await pendingStart();
    const pending = action === 'remove' ? feature.api.remove(id) : action === 'quit' ? feature.shutdown({ quit: true }) : feature.api.act(id, 'stop');
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(feature.api.list().length, 1, 'the port is still reserved');
    started.resolve({ pid: 9100 });
    await pending;
    assert.deepEqual(killed, [9100], action);
    assert.equal(feature.api.list().length, action === 'remove' ? 0 : 1);
    if (action !== 'remove') assert.equal(feature.api.list()[0].pid, null);
  }
});

test('Remove during a remote restart cancels the replacement server', async () => {
  const { feature, id, started, killed, devices } = await pendingStart();
  const restart = feature.api.act(id, 'restart');
  const remove = feature.api.remove(id);
  const call = devices.call;
  let launches = 0;
  devices.call = (...args) => {
    if (args[1] === 'rojo.start') launches++;
    return call(...args);
  };
  started.resolve({ pid: 9100 });
  assert.match((await restart).error, /stopped while restarting/);
  assert.equal((await remove).removed, id);
  assert.deepEqual(killed, [9100]);
  assert.equal(launches, 0);
});

test('a failed remote stop reaches the tool and dashboard and keeps the pid for Stop or Remove', async () => {
  const { feature, id, started, devices, call } = await pendingStart();
  started.resolve({ pid: 9100 });
  await feature.servers.find(id).project.launching;
  await feature.servers.refresh();
  assert.deepEqual(feature.api.list()[0].placeIds, [777], 'an older app reports places through its server');
  devices.call = async () => { throw new Error('link down'); };
  for (const action of ['stop', 'restart', 'remove']) {
    const out = await call('rojo_project', { action, project: id });
    assert.equal(out.isError, true);
    assert.match(out.value.error, /Could not stop Rojo .*link down/);
    const result = action === 'remove' ? await feature.api.remove(id) : await feature.api.act(id, action);
    assert.match(result.error, /Could not stop Rojo .*link down/);
    assert.equal(feature.api.list()[0].pid, 9100);
  }
});

test('a running Rojo server times out from its last answer and recovers between outages', async () => {
  const w = await createRojoWorld();
  w.feature.api.add({ projectPath: w.project('hollow'), start: true });
  const [proc] = w.procs.spawned;
  const check = async () => { await w.feature.servers.refresh(); return w.feature.api.list()[0].state; };
  const failures = () => w.decisions().filter((d) => d.constant === 'rojo.ROJO_START_TIMEOUT_MS').length;
  for (let outage = 1; outage <= 2; outage++) {
    w.clock.advance(ROJO_START_TIMEOUT_MS);
    proc.serving = true;
    assert.equal(await check(), 'running');
    proc.serving = false;
    w.clock.advance(ROJO_START_TIMEOUT_MS - 1);
    assert.equal(await check(), 'running');
    assert.equal(failures(), outage - 1);
    w.clock.advance(1);
    assert.equal(await check(), 'error');
    assert.equal(failures(), outage);
  }
});

test('a server that never answers is reported, and start says why with its log', async () => {
  const w = await createRojoWorld({ serveOnSpawn: false });
  w.feature.api.add({ projectPath: w.project('hollow') });
  const r = await w.call('rojo_project', { action: 'start', project: 'hollow', wait_seconds: 1 });
  assert.equal(r.isError, true);
  assert.match(r.value.error, /^hollow is starting: .*Recent log: .*\[gateway\] Starting: rojo-fake serve/);
  w.clock.advance(ROJO_START_TIMEOUT_MS);
  await w.feature.servers.refresh();
  await w.feature.servers.refresh();
  const p = w.feature.api.list()[0];
  assert.equal(p.state, 'error');
  assert.match(p.detail, /running \(pid \d+\) but not answering on port/);
  assert.equal(w.decisions().filter((d) => d.constant === 'rojo.ROJO_START_TIMEOUT_MS').length, 1, 'decided once');
});

test('a crashed server is restarted with a doubling gap, each restart a Decision', async () => {
  const w = await createRojoWorld();
  w.feature.api.add({ projectPath: w.project('hollow') });
  await w.call('rojo_project', { action: 'start', project: 'hollow' });
  w.procs.crash(w.procs.spawned[0].pid);
  await w.feature.servers.refresh();
  let p = w.feature.api.list()[0];
  assert.equal(p.state, 'error');
  assert.match(p.detail, /^Rojo exited.*Retrying in 1s\.$/);
  const [d1] = w.decisions().filter((d) => d.constant === 'rojo.ROJO_RESTART_CRASHED');
  assert.equal(d1.action, 'restart');
  assert.equal(d1.detail.delayMs, ROJO_RESTART_MIN_MS);

  w.clock.advance(ROJO_RESTART_MIN_MS - 1);
  await w.feature.servers.refresh();
  assert.equal(w.procs.spawned.length, 1, 'not before the gap');
  w.clock.advance(1);
  await w.feature.servers.refresh();
  assert.equal(w.procs.spawned.length, 2, 'restarted');
  await w.feature.servers.refresh();
  assert.equal(w.feature.api.list()[0].state, 'running');

  // Keeps crashing: the gap doubles up to ROJO_RESTART_MAX_MS. An answer resets it.
  w.procs.crash(w.procs.spawned[1].pid);
  await w.feature.servers.refresh();
  assert.match(w.feature.api.list()[0].detail, /Retrying in 1s/, 'a server that answered starts over');
  for (let i = 0; i < 8; i++) {
    w.clock.advance(ROJO_RESTART_MAX_MS);
    await w.feature.servers.refresh(); // relaunch
    w.procs.crash(w.procs.onPort(w.feature.api.list()[0].port).pid);
    await w.feature.servers.refresh(); // notices the crash
  }
  const delays = w.decisions().filter((d) => d.constant === 'rojo.ROJO_RESTART_CRASHED').map((d) => d.detail.delayMs);
  assert.deepEqual(delays.slice(1, 7), [1000, 2000, 4000, 8000, 16000, 30000]);
  assert.ok(delays.every((ms) => ms <= ROJO_RESTART_MAX_MS));

  // Stopped on purpose: no restart.
  await w.call('rojo_project', { action: 'stop', project: 'hollow' });
  const before = w.procs.spawned.length;
  w.clock.advance(ROJO_RESTART_MAX_MS);
  await w.feature.servers.refresh();
  assert.equal(w.procs.spawned.length, before);
  p = w.feature.api.list()[0];
  assert.equal(p.state, 'stopped');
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

test('a project is served only where rojo.mayHost allows: a refusal names the rule and nothing starts', async () => {
  const w = await createRojoWorld({ values: { machines: { win: { 'rojo.mayHost': 'no' } } } });
  w.feature.api.add({ projectPath: w.project('hollow') });
  const r = await w.call('rojo_project', { action: 'start', project: 'hollow' });
  assert.equal(r.isError, true);
  assert.match(r.text, /'win' does not host Rojo projects\. Projects are hosted on none\. \(rule: Machine may host Rojo projects\)/);
  const added = await w.call('rojo_project', { action: 'add', project_path: w.project('sim'), start: true });
  assert.equal(added.isError, true);
  assert.match(added.text, /does not host Rojo projects/);
  assert.equal(w.procs.spawned.length, 0);
  const api = await w.feature.api.act(w.feature.api.list()[0].id, 'start');
  assert.equal(api.refused, true);
  assert.equal(api.reason, 'rojo.mayHost');
  assert.ok(w.decisions().every((d) => d.rule === 'rojo.mayHost' && d.action === 'refuse'));
});

test('a server that cannot be launched says so', async () => {
  const w = await createRojoWorld();
  w.feature.api.add({ projectPath: w.project('hollow') });
  w.procs.failNext = new Error('spawn rojo-fake ENOENT');
  w.feature.servers.setRunning(w.feature.servers.find('hollow').project, true);
  await new Promise((r) => setImmediate(r));
  const p = w.feature.api.list()[0];
  assert.equal(p.state, 'error');
  assert.equal(p.detail, 'Could not launch Rojo (rojo-fake): spawn rojo-fake ENOENT');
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
