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
import { ROJO_PORTS_FIRST } from '../src/constants/rojo.js';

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
