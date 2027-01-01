// The test-copy sweeps (src/features/testCopies/copies.js closeIdle/sweep):
// copies left unused, unresponsive or open with no Studio connected are
// closed and their files deleted; never an active copy, never the user's own
// window, and strays only on machines whose Studio list came back.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { placeFromCommandLine } from '../src/machines/hosts/common.js';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { createFeature as createTestCopies } from '../src/features/testCopies/index.js';
import { TEST_COPIES_STRAY_CLOSE_MINUTES, TEST_COPIES_STRAY_MIN_AGE_MINUTES, TEST_COPIES_UNRESPONSIVE_CLOSE_MINUTES } from '../src/constants/testCopies.js';

const MIN = 60000;

async function setup(o = {}) {
  const w = await createFakeWorld({ values: { machines: { agent: { 'machines.mode': 'both', ...o.agent } } } });
  w.router.mode = o.mode ?? 'full'; // these tests are about what the gateway does in full mode; observe mode: test/testcopies-observe.test.mjs
  const active = new Set();
  if (o.broken) fs.writeFileSync(path.join(w.dataDir, 'test-copies.json'), '{broken');
  const unresponsive = [];
  const launch = createLaunch({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, studios: w.studios, sleep: w.clock.sleep, findUniverse: async (id) => id } });
  const tc = createTestCopies({
    ...w, now: w.clock.now,
    deps: {
      launch, projects: { find: () => ({ project: { id: 'harbor', name: 'Hollow' } }) }, gitState: async () => null,
      fetch: async (url) => (String(url).startsWith('https://cdn') ? new Response('<roblox place bytes here>') : Response.json({ location: 'https://cdn/x' })),
      credentials: () => ({ apiKey: 'K' }), isActive: (id) => active.has(id), unresponsive: () => unresponsive,
    },
  });
  const openCopy = async (purpose = 'sweep test') => {
    const r = (await tc.tools[0].handler({ project: 'harbor', place_id: 1, purpose })).structuredContent;
    assert.equal(r.opened?.status, 'connected', JSON.stringify(r));
    w.clock.advance(1000);
    return r;
  };
  return { ...w, launch, tc, openCopy, active, unresponsive, sweep: () => tc.copies.sweep() };
}

test('opening a copy leaves an unreadable registry intact', async () => {
  const s = await setup({ broken: true });
  await s.openCopy();
  const file = path.join(s.dataDir, 'test-copies.json');
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
  assert.ok(s.activity.list().some((e) => e.message?.includes(file)));
});

test('a copy no tool touched for testCopies.idleCloseMinutes is closed and its file deleted; a touch resets the clock', async () => {
  const s = await setup();
  const r = await s.openCopy();
  const id = r.opened.target_studio_id;
  s.clock.advance(9 * MIN);
  assert.deepEqual(await s.sweep(), []);
  s.tc.copies.touch(id);
  s.clock.advance(9 * MIN);
  assert.deepEqual(await s.sweep(), []);
  s.clock.advance(2 * MIN);
  const closed = await s.sweep();
  assert.equal(closed.length, 1);
  assert.equal(closed[0].target_studio_id, id);
  assert.equal(s.hosts.get('agent').files.has(r.file), false);
  assert.deepEqual(s.tc.copies.list(), []);
  const d = s.decisions().find((x) => x.rule === 'testCopies.idleCloseMinutes');
  assert.equal(d.action, 'close');
  assert.match(d.summary, /"sweep test".*unused for 11 min/);
});

test('testCopies.idleCloseMinutes is read on each sweep, per machine: 3 min on that machine closes sooner, 0 never closes (the user, 2026-12-08)', async () => {
  const s = await setup({ agent: { 'testCopies.idleCloseMinutes': 3 } });
  const r = await s.openCopy();
  const id = r.opened.target_studio_id;
  s.clock.advance(2 * MIN);
  assert.deepEqual(await s.sweep(), []);
  s.clock.advance(2 * MIN);
  const closed = await s.sweep();
  assert.deepEqual(closed.map((c) => c.target_studio_id), [id], 'closed after 4 min, well before the default 10');
  const d = s.decisions().find((x) => x.rule === 'testCopies.idleCloseMinutes');
  assert.equal(d.value, 3, "the decision carries the machine's value");

  const never = await setup({ agent: { 'testCopies.idleCloseMinutes': 0 } });
  await never.openCopy();
  never.clock.advance(120 * MIN);
  assert.deepEqual(await never.sweep(), [], '0: never closed for being unused');
  assert.equal(never.tc.copies.list().length, 1);
});

test('an active copy is never closed, and the reason is recorded once', async () => {
  const s = await setup();
  const r = await s.openCopy();
  s.active.add(r.opened.target_studio_id);
  s.clock.advance(30 * MIN);
  assert.deepEqual(await s.sweep(), []);
  s.clock.advance(MIN);
  assert.deepEqual(await s.sweep(), []);
  assert.equal(s.decisions().filter((x) => x.constant === 'testCopies.TEST_COPIES_NEVER_CLOSE_ACTIVE').length, 1);
  s.active.clear();
  assert.equal((await s.sweep()).length, 1);
});

test('a copy unresponsive long enough is closed; one held active is spared', async () => {
  const s = await setup();
  const a = await s.openCopy('a');
  const b = await s.openCopy('b');
  const since = new Date(s.clock.now() - TEST_COPIES_UNRESPONSIVE_CLOSE_MINUTES * MIN).toISOString();
  s.unresponsive.push({ targetStudioId: a.opened.target_studio_id, since, quarantined: true }, { targetStudioId: b.opened.target_studio_id, since, quarantined: true });
  s.active.add(b.opened.target_studio_id);
  const closed = await s.sweep();
  assert.deepEqual(closed.map((c) => c.target_studio_id), [a.opened.target_studio_id]);
  assert.ok(s.decisions().some((x) => x.constant === 'testCopies.TEST_COPIES_UNRESPONSIVE_CLOSE_MINUTES' && x.action === 'close'));
});

test('a copy process with no listed Studio is closed after the stray time, once old enough, on every second sweep', async () => {
  const s = await setup();
  const agent = s.hosts.get('agent');
  const file = `${agent.placesDir}/harbor-20261204-100000.v3.rbxl`;
  agent.files.set(file, Buffer.from('x'));
  const pid = agent.addProcess({ file }, 0);
  const user = agent.addProcess({ file: '/Users/tester/Games/Mine.rbxl' }, 0);
  await s.sweep(); // first seen
  s.clock.advance(TEST_COPIES_STRAY_CLOSE_MINUTES * MIN);
  assert.deepEqual(await s.sweep(), [], 'strays are judged on every second sweep');
  assert.deepEqual(await s.sweep(), [], 'not old enough yet');
  s.clock.advance((TEST_COPIES_STRAY_MIN_AGE_MINUTES - TEST_COPIES_STRAY_CLOSE_MINUTES) * MIN);
  await s.sweep();
  const closed = await s.sweep();
  assert.deepEqual(closed, [{ ok: true, machine: 'agent', pid, closed: true }]);
  assert.equal(agent.files.has(file), false);
  assert.ok(agent.processes.has(user), "the user's own window is never touched");
  assert.ok(s.decisions().some((x) => x.constant === 'testCopies.TEST_COPIES_STRAY_CLOSE_MINUTES'));
});

test('strays are not judged on a machine whose Studio list failed', async () => {
  const s = await setup();
  const agent = s.hosts.get('agent');
  agent.addProcess({ file: `${agent.placesDir}/harbor-20261204-100000.v3.rbxl` }, 3600);
  s.studios.failing.add('agent');
  for (let i = 0; i < 6; i++) { await s.sweep(); s.clock.advance(5 * MIN); }
  assert.equal(agent.processes.size, 1);
  assert.equal(agent.stops.length, 0);
});

test('the feature starts and stops its timers', async () => {
  const s = await setup();
  s.tc.start();
  s.tc.start();
  s.tc.stop();
  await s.tc.sweep();
});

test('P23: once the feature is stopped (the gateway shutting down), a sweep that comes due does nothing', async () => {
  const s = await setup();
  const r = await s.openCopy();
  s.clock.advance(30 * MIN);
  let swept = 0;
  const real = s.tc.copies.sweep;
  s.tc.copies.sweep = async (...a) => { swept++; return real(...a); };
  s.tc.stop();
  await s.tc.sweep();
  assert.equal(swept, 0, 'no machine is asked while stopping');
  assert.ok(s.hosts.get('agent').files.has(r.file), 'the copy is left for the next start');
});

test('TEST_COPIES_COUNT_UNTRACKED_PROCESSES: a test-copy process with no copy (one that would not close) takes room in run_playtest slots (openCount others) until it is gone', async () => {
  const s = await setup();
  const agent = s.hosts.get('agent');
  const file = `${agent.placesDir}/harbor-20261210-000437.v3.rbxl`;
  agent.files.set(file, Buffer.from('x'));
  assert.equal(s.tc.copies.openCount('agent', { others: true }), 0);
  const pid = agent.addProcess({ file }, 3600);
  await s.sweep(); // a sweep that judges strays lists the machine's Studio processes
  assert.equal(s.tc.copies.openCount('agent', { others: true }), 1);
  assert.ok(s.activity.list().some((e) => e.type === 'test-copy' && /1 test-copy Studio process on 'agent' with no copy of the gateway's \(pid \d+\)/.test(e.message)));
  agent.processes.delete(pid);
  await s.sweep();
  await s.sweep();
  assert.equal(s.tc.copies.openCount('agent', { others: true }), 0, 'gone: the room is free again');
});

// A frozen test: its Edit Studio is gone, its players still run and never list. They named their file with / on Windows,
// so the room check counted them, run_playtest's slots did not, and nothing closed them: runs waited there with no end.
const PLAYER = (editPid, file, i) => {
  const commandLine = `RobloxStudioBeta.exe -task StartClient -localProjectFile ${file.replaceAll('\\', '/')} -editpid ${editPid} -instanceId StudioPlayer_${i}`;
  return { file: placeFromCommandLine(commandLine).file, commandLine };
};

test("players left by a test whose Studio is gone take room in run_playtest's slots, and are closed as strays", async () => {
  const s = await setup();
  const agent = s.hosts.get('agent');
  const file = 'C:\\Users\\me\\AppData\\Local\\RAG\\places\\harbor-20261230-020746.v3.rbxl';
  const pids = [0, 1].map((i) => agent.addProcess(PLAYER(99, file, i), 3600));
  await s.sweep();
  assert.equal(s.tc.copies.openCount('agent', { others: true }), 2, 'the slots see what the room check counts');
  s.clock.advance(TEST_COPIES_STRAY_CLOSE_MINUTES * MIN);
  await s.sweep();
  const closed = await s.sweep();
  assert.deepEqual(closed.map((c) => c.pid).sort(), [...pids].sort());
  await s.sweep();
  await s.sweep();
  assert.equal(s.tc.copies.openCount('agent', { others: true }), 0);
});

test("an open copy's own players are never strays; once its Studio is gone, the copy is over and they are", async () => {
  const s = await setup();
  const agent = s.hosts.get('agent');
  const copy = await s.openCopy('duel');
  const edit = [...agent.processes.values()].find((p) => p.file === copy.file);
  const pids = [0, 1].map((i) => agent.addProcess(PLAYER(edit.pid, copy.file, i), 3600));
  const rounds = async (n) => { for (let i = 0; i < n; i++) { s.tc.copies.touch(copy.opened.target_studio_id); await s.sweep(); s.clock.advance(MIN); } };
  await rounds(8);
  assert.ok(pids.every((p) => agent.processes.has(p)), 'its players are left alone');
  assert.equal(s.tc.copies.openCount('agent', { others: true }), 1, 'and are not counted as copies of their own');
  agent.processes.delete(edit.pid);
  s.tc.copies.windowGone(copy.opened.target_studio_id);
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  assert.deepEqual(s.tc.copies.list(), [], "players do not keep a gone copy's place");
});
