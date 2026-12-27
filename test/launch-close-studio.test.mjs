// close_studio (src/features/launch/closer.js): only windows the gateway
// opened (or user_studio), never during a playtest, never with unsaved edits
// unless discard_unsaved, and test copies through the test-copies feature.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { assessUnsaved, undoStep } from '../src/features/launch/unsaved.js';
import { claimsProcess } from '../src/features/launch/processMatch.js';
import { parseStudioState, placeIdInName } from '../src/features/launch/studios.js';

async function setup(o = {}) {
  const w = await createFakeWorld(o);
  w.router.mode = o.mode ?? 'full'; // these tests are about what the gateway does in full mode; observe mode: test/testcopies-observe.test.mjs
  const holders = new Map();
  const launch = createLaunch({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, studios: w.studios, sleep: w.clock.sleep, findUniverse: async (id) => id, playtestHolder: (id) => holders.get(id) ?? null } });
  const tool = (name) => launch.tools.find((t) => t.name === name);
  const close = async (args) => (await tool('close_studio').handler(args)).structuredContent;
  const open = async (args) => (await tool('open_place').handler(args)).structuredContent;
  return { ...w, launch, close, open, holders, tool };
}

test('a window the gateway did not open is left alone unless user_studio', async () => {
  const s = await setup();
  s.studios.add('win', { id: 'mine', name: 'Hollow (placeId: 5)', placeId: 5 });
  const pid = s.hosts.get('win').addProcess({ placeId: 5 }, 600);
  const r = await s.close({ target_studio_id: 'win:mine' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'not_opened_by_gateway');
  assert.match(r.error, /was not opened by the gateway.*fixed in code: launches\.STUDIO_CLOSE_GATEWAY_OPENED_ONLY/);
  const ok = await s.close({ target_studio_id: 'win:mine', user_studio: true });
  assert.equal(ok.closed, true, JSON.stringify(ok));
  assert.equal(ok.pid, pid);
  assert.equal(ok.opened_by_gateway, false);
  assert.equal(ok.unsaved_work, 'none');
});

test("the user's own window with undo history can't be judged, so it needs discard_unsaved", async () => {
  const s = await setup();
  s.studios.add('win', { id: 'mine', name: 'Hollow (placeId: 5)', placeId: 5, undo: 'Move' });
  s.hosts.get('win').addProcess({ placeId: 5 }, 600);
  const r = await s.close({ target_studio_id: 'win:mine', user_studio: true });
  assert.equal(r.reason, 'unsaved_changes');
  assert.equal(r.unsaved_work, 'unknown');
  assert.match(r.error, /^Not closed: the window has undo history \(last change: 'Move'\)/);
  assert.match(r.error, /fixed in code: launches.STUDIO_CLOSE_UNSAVED_CHECK/);
  const d = await s.close({ target_studio_id: 'win:mine', user_studio: true, discard_unsaved: true });
  assert.equal(d.closed, true);
  assert.equal(d.unsaved_work, 'discarded');
  assert.match(d.unsaved_note, /Why it was risky/);
});

test('a window the gateway opened: nothing edited since its baseline closes; an edit is refused', async () => {
  const s = await setup();
  const opened = await s.open({ machine: 'win', place_id: 8 });
  const w = s.studios.get(opened.target_studio_id);
  // Studio's load-time step after the baseline was taken counts as no edit only when it equals the baseline.
  w.undo = 'Insert Part';
  const r = await s.close({ target_studio_id: opened.target_studio_id });
  assert.equal(r.reason, 'unsaved_changes');
  assert.equal(r.unsaved_work, 'edited');
  w.undo = null;
  const ok = await s.close({ target_studio_id: opened.target_studio_id });
  assert.equal(ok.closed, true);
  assert.equal(ok.opened_by_gateway, true);
  assert.equal(ok.unsaved_work, 'none');
  assert.equal(s.launch.launcher.openedAs(opened.target_studio_id).outcome, 'closed');
});

test('Team Create edits are already saved; other edits are always refused (STUDIO_CLOSE_UNSAVED_CHECK)', async () => {
  const s = await setup();
  const a = await s.open({ machine: 'win', place_id: 8 });
  Object.assign(s.studios.get(a.target_studio_id), { undo: 'Move', editors: 2 });
  const tc = await s.close({ target_studio_id: a.target_studio_id });
  assert.equal(tc.unsaved_work, 'team_create');

  const b = await s.open({ machine: 'win', place_id: 9 });
  s.studios.get(b.target_studio_id).undo = 'Move';
  const r = await s.close({ target_studio_id: b.target_studio_id });
  assert.equal(r.closed, false);
  assert.ok(s.decisions().some((x) => x.constant === 'launches.STUDIO_CLOSE_UNSAVED_CHECK' && x.action === 'refuse'));
});

test('never during a playtest: Play mode or a held turn', async () => {
  const s = await setup();
  const a = await s.open({ machine: 'win', place_id: 8 });
  s.studios.get(a.target_studio_id).mode = 'Play';
  const play = await s.close({ target_studio_id: a.target_studio_id });
  assert.equal(play.reason, 'playtest_running');
  assert.match(play.error, /is in Play mode/);
  s.studios.get(a.target_studio_id).mode = 'Edit';
  s.holders.set(a.target_studio_id, { state: 'granted', label: 'agent 7' });
  const held = await s.close({ target_studio_id: a.target_studio_id });
  assert.equal(held.reason, 'playtest_running');
  assert.match(held.error, /An agent \(agent 7\) holds a playtest turn/);
});

test('a window that stopped answering cannot be judged; a gone window is reported closed', async () => {
  const s = await setup();
  const a = await s.open({ machine: 'win', place_id: 8 });
  s.studios.get(a.target_studio_id).answers = false;
  const r = await s.close({ target_studio_id: a.target_studio_id });
  assert.equal(r.unsaved_work, 'unknown');
  const gone = await setup();
  const b = await gone.open({ machine: 'win', place_id: 8 });
  gone.studios.remove(b.target_studio_id);
  for (const pid of gone.hosts.get('win').processes.keys()) gone.hosts.get('win').processes.delete(pid);
  const g = await gone.close({ target_studio_id: b.target_studio_id, discard_unsaved: true });
  assert.equal(g.ok, true);
  assert.equal(g.closed, false);
  assert.match(g.message, /already closed/);
});

test('two processes showing the same place are never guessed between', async () => {
  const s = await setup();
  s.studios.add('win', { id: 'u', name: 'Hollow (placeId: 5)', placeId: 5 });
  s.hosts.get('win').addProcess({ placeId: 5 }, 100);
  s.hosts.get('win').addProcess({ placeId: 5 }, 200);
  const r = await s.close({ target_studio_id: 'win:u', user_studio: true });
  assert.equal(r.status, 'failed');
  assert.match(r.error, /2 Studio processes on that machine show this window's place/);
  assert.equal(s.hosts.get('win').stops.length, 0);
});

test('several processes on one gateway copy file are that copy: all of them close (agent:af92694c, 2026-12-05)', async () => {
  const s = await setup();
  const file = '/Users/j/.rag/places/jungle-base-20261205-064810.v3.rbxl';
  s.studios.add('win', { id: 'stray', name: 'jungle-base-20261205-064810.v3.rbxl', placeId: null });
  const a = s.hosts.get('win').addProcess({ file }, 300);
  const b = s.hosts.get('win').addProcess({ file }, 200);
  const r = await s.close({ target_studio_id: 'win:stray', user_studio: true, discard_unsaved: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.pid, ...r.also_closed].sort(), [a, b].sort());
  assert.equal(s.hosts.get('win').stops.length, 2);
});

test('a copy-like file without the gateway\'s own ending (no .v3) is not a copy: two processes on it are refused (the user, 2026-12-08)', async () => {
  const s = await setup();
  const file = '/Users/j/.rag/places/jungle-base-20261205-064810.rbxl';
  s.studios.add('win', { id: 'stray', name: 'jungle-base-20261205-064810.rbxl', placeId: null });
  s.hosts.get('win').addProcess({ file }, 300);
  s.hosts.get('win').addProcess({ file }, 200);
  const r = await s.close({ target_studio_id: 'win:stray', user_studio: true, discard_unsaved: true });
  assert.equal(r.status, 'failed');
  assert.equal(s.hosts.get('win').stops.length, 0);
});

test("a Windows copy folder counts too; the user's own file with a copy-like name in another folder never does", async () => {
  const win = await setup();
  const copy = 'C:\\Users\\j\\AppData\\Local\\RAG\\places\\hollow-game-20261205-063412.v3.rbxl';
  win.studios.add('win', { id: 'c', name: 'hollow-game-20261205-063412.v3.rbxl', placeId: null });
  win.hosts.get('win').addProcess({ file: copy }, 300);
  win.hosts.get('win').addProcess({ file: copy }, 200);
  assert.equal((await win.close({ target_studio_id: 'win:c', user_studio: true, discard_unsaved: true })).ok, true);
  const mine = await setup();
  const own = '/Users/j/Documents/jungle-base-20261205-064810.rbxl';
  mine.studios.add('win', { id: 'm', name: 'jungle-base-20261205-064810.rbxl', placeId: null });
  mine.hosts.get('win').addProcess({ file: own }, 300);
  mine.hosts.get('win').addProcess({ file: own }, 200);
  const r = await mine.close({ target_studio_id: 'win:m', user_studio: true, discard_unsaved: true });
  assert.equal(r.status, 'failed');
  assert.equal(mine.hosts.get('win').stops.length, 0);
});

test('bad targets are refused; close_test_copy, the old name, is gone (the user, 2026-12-08)', async () => {
  const s = await setup();
  assert.equal((await s.close({ target_studio_id: 'nocolon' })).reason, 'bad_target');
  assert.equal(s.launch.tools.some((t) => t.name === 'close_test_copy'), false);
});

test('a test copy is closed through the test-copies feature', async () => {
  const s = await setup();
  const closed = [];
  s.launch.attach({ testCopies: { testCopyOf: (id) => (id === 'agent:c1' ? { machine: 'agent' } : null), closeCopy: async (id, why) => { closed.push([id, why]); return { ok: true, target_studio_id: id, closed: true, pid: 1 }; } } });
  const r = await s.close({ target_studio_id: 'agent:c1' });
  assert.deepEqual(closed, [['agent:c1', 'close_studio']]);
  assert.equal(r.kind, 'test_copy');
  assert.equal(r.unsaved_work, 'test_copy');
});

test('undo baselines: housekeeping moves the baseline only when nothing was edited before', async () => {
  const s = await setup();
  const a = await s.open({ machine: 'win', place_id: 8 });
  const w = s.studios.get(a.target_studio_id);
  await s.launch.keepingUndoBaseline(a.target_studio_id, async () => { w.undo = 'Change HttpEnabled'; });
  assert.equal(s.launch.launcher.openedAs(a.target_studio_id).undoBaseline, 'Change HttpEnabled');
  assert.equal((await s.close({ target_studio_id: a.target_studio_id })).unsaved_work, 'none');
});

test('pure helpers: undo steps, assessments, process matching, Studio state parsing', () => {
  assert.equal(undoStep({ report: { undoKnown: true, edited: false } }), '');
  assert.equal(undoStep({ report: { undoKnown: false } }), null);
  assert.equal(undoStep({ error: 'x' }), null);
  assert.equal(assessUnsaved({ report: { undoKnown: true, edited: true, lastChange: 'A' } }, 'A').unsaved, 'none');
  assert.equal(assessUnsaved({ report: { undoKnown: true, edited: true, lastChange: 'B' } }, 'A').unsaved, 'edited');
  assert.equal(claimsProcess({ names: ['Hollow'] }, { pid: 1, age: 1, placeId: null, file: null, title: 'Hollow - Roblox Studio' }), true);
  assert.equal(claimsProcess({ file: 'a.rbxl' }, { pid: 1, age: 1, placeId: null, file: 'C:\\x\\A.rbxl' }), true);
  assert.equal(claimsProcess({ placeId: 3 }, { pid: 1, age: 1, placeId: 4, file: null }), false);
  assert.deepEqual(parseStudioState('- Current Studio Mode: Play\n- Available DataModels: Client, Server'), { mode: 'Play', available: ['Client', 'Server'] });
  assert.equal(placeIdInName('Hollow (placeId: 123)'), 123);
});

test("a refused close_studio says whose fault it is: the user's window the caller's, unsaved work the user's", async () => {
  const s = await setup();
  s.studios.add('win', { id: 'mine', name: 'Hollow (placeId: 5)', placeId: 5, undo: 'Move' });
  s.hosts.get('win').addProcess({ placeId: 5 }, 600);
  assert.equal((await s.close({ target_studio_id: 'win:mine' })).fault, 'yours');
  assert.equal((await s.close({ target_studio_id: 'win:mine', user_studio: true })).fault, 'user');
});
