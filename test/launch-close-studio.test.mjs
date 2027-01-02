// close_studio (src/features/launch/closer.js): only windows the gateway
// opened (or user_studio), never during a playtest, never with unsaved edits
// unless discard_unsaved, and test copies through the test-copies feature.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { STUDIO_LAUNCH_RECORD_LIMIT, STUDIO_LAUNCH_RECORD_TTL_MS } from '../src/constants/launches.js';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { assessUnsaved, undoStep } from '../src/features/launch/unsaved.js';
import { claimsProcess, emptyStudio } from '../src/features/launch/processMatch.js';
import { parseStudioState, placeIdInName } from '../src/features/launch/studios.js';

async function setup(o = {}) {
  const w = await createFakeWorld(o);
  if (o.launches) fs.writeFileSync(path.join(w.dataDir, 'launches.json'), JSON.stringify({ version: 1, records: o.launches(w.clock.now()) }));
  w.router.mode = o.mode ?? 'full'; // these tests are about what the gateway does in full mode; observe mode: test/testcopies-observe.test.mjs
  const holders = new Map();
  const launch = createLaunch({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, studios: w.studios, sleep: w.clock.sleep, findUniverse: async (id) => id, playtestHolder: (id) => holders.get(id) ?? null, ...(o.stillOpen ? { stillOpen: o.stillOpen } : {}), ...(o.processOf ? { processOf: o.processOf } : {}) } });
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

test('a window the gateway opened stays its own while it is open, however many launches came after it (the user 2026-12-31)', async () => {
  const launch = (id, launchedAt, outcome, placeId) => ({ key: `win:${placeId}`, machine: 'win', place: { place_id: placeId }, launched: true, pid: null, launchedAt, outcome, outcomeAt: launchedAt, targetStudioId: `win:${id}`, undoBaseline: '' });
  const HOUR = 3_600_000;
  const open = new Set(['win:recent', 'win:old']);
  const s = await setup({
    stillOpen: (id) => open.has(id),
    launches: (now) => [
      launch('old', now - STUDIO_LAUNCH_RECORD_TTL_MS - HOUR, 'connected', 11), launch('oldgone', now - STUDIO_LAUNCH_RECORD_TTL_MS - HOUR, 'connected', 12),
      launch('recent', now - 3 * HOUR, 'connected', 13), launch('closed', now - 3 * HOUR, 'closed', 14),
      ...Array.from({ length: STUDIO_LAUNCH_RECORD_LIMIT }, (_, i) => launch(`n${i}`, now - 2 * HOUR + i, 'closed', 100 + i)),
    ],
  });
  for (const [id, placeId] of [['old', 11], ['oldgone', 12], ['recent', 13]]) {
    s.studios.add('win', { id, name: `Hollow (placeId: ${placeId})`, placeId });
    s.hosts.get('win').addProcess({ placeId }, 600);
  }
  await s.open({ machine: 'win', place_id: 5 }); // one more launch: the list is cut down as it is saved
  await s.launch.launcher.flush();
  const kept = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'launches.json'), 'utf8')).records;
  const ids = new Set(kept.map((r) => r.targetStudioId));
  assert.deepEqual(['win:old', 'win:oldgone', 'win:recent', 'win:closed', 'win:n0', 'win:n1'].map((id) => ids.has(id)), [true, false, true, false, true, true]);
  assert.equal(kept.length, STUDIO_LAUNCH_RECORD_LIMIT + 3, 'the finished ones up to the limit, the three open ones beside them');
  assert.equal((await s.close({ target_studio_id: 'win:recent' })).closed, true);
  assert.equal((await s.close({ target_studio_id: 'win:old' })).closed, true);
  assert.equal((await s.close({ target_studio_id: 'win:oldgone' })).reason, 'not_opened_by_gateway');
});

/** An agent's save_place, as the router tells the launch feature of it. */
const savePlace = (s, id, status = 'Saved') => s.launch.placeSaved(id, { content: [{ type: 'text', text: `${status}: said Studio.` }] });

test('a window the gateway opened closes once its edits are saved, though its undo history stays (the user 2026-12-30)', async () => {
  const s = await setup();
  const o = await s.open({ machine: 'win', place_id: 5 });
  const id = o.target_studio_id;
  await s.launch.baselines.pending(id);
  s.studios.get(id).undo = 'Assistant 85';
  const before = await s.close({ target_studio_id: id });
  assert.equal(before.reason, 'unsaved_changes');
  assert.match(before.error, /save it with save_place, then close it/);
  assert.equal(s.studios.saved.length, 0, 'closing saves nothing of its own accord');

  // A save that did not go through changes nothing.
  for (const status of ['Failed', 'Busy', 'NeedsUserAction']) {
    await savePlace(s, id, status);
    assert.equal((await s.close({ target_studio_id: id })).reason, 'unsaved_changes', status);
  }
  await savePlace(s, id);
  // A screenshot leaves an undo step: it can't be told from an edit, so it takes one more save, which finds nothing to do.
  s.studios.get(id).undo = 'Assistant 87';
  assert.equal((await s.close({ target_studio_id: id })).reason, 'unsaved_changes');
  assert.equal(s.studios.saved.length, 0);
  await savePlace(s, id, 'NotNeeded');
  s.studios.get(id).saveStatus = 'NotNeeded';
  const r = await s.close({ target_studio_id: id });
  assert.equal(r.closed, true, JSON.stringify(r));
  assert.equal(r.unsaved_work, 'none');
});

test('the step the gateway\'s own look after a save leaves is no edit: saved at "Assistant 6", closed at "Assistant 7" (2027-01-01)', async () => {
  const s = await setup();
  const id = (await s.open({ machine: 'win', place_id: 5 })).target_studio_id;
  await s.launch.baselines.pending(id);
  const w = s.studios.get(id);
  w.undo = 'Assistant 6';
  const look = s.studios.editState.bind(s.studios);
  s.studios.editState = async (fullId) => { const read = await look(fullId); w.undo = 'Assistant 7'; return read; };
  await savePlace(s, id);
  assert.equal((await s.close({ target_studio_id: id })).closed, true);
});

test("a person's own edits after or under a save are as safe as before", async () => {
  const s = await setup();
  const id = (await s.open({ machine: 'win', place_id: 5 })).target_studio_id;
  await s.launch.baselines.pending(id);
  // Their step is named alike each time: a second Move could not be told from the saved one.
  s.studios.get(id).undo = 'Move';
  await savePlace(s, id);
  assert.equal((await s.close({ target_studio_id: id })).reason, 'unsaved_changes');
  // Edited after the save.
  s.studios.get(id).undo = 'Assistant 3';
  await savePlace(s, id);
  s.studios.get(id).undo = 'Move';
  assert.equal((await s.close({ target_studio_id: id })).reason, 'unsaved_changes');
  // Saved over a step of theirs, then undone back to the agent's: that is not what was saved.
  await savePlace(s, id);
  s.studios.get(id).undo = 'Assistant 3';
  assert.equal((await s.close({ target_studio_id: id })).reason, 'unsaved_changes');
  assert.equal(s.studios.saved.length, 0);
  // Studio could not say that everything is saved.
  await savePlace(s, id);
  s.studios.get(id).saveStatus = 'NeedsUserAction';
  assert.equal((await s.close({ target_studio_id: id })).reason, 'unsaved_changes');

  // Their own window is never judged by a save.
  s.studios.add('win', { id: 'mine', name: 'Hollow (placeId: 6)', placeId: 6, undo: 'Assistant 4' });
  s.hosts.get('win').addProcess({ placeId: 6 }, 600);
  await savePlace(s, 'win:mine');
  assert.equal((await s.close({ target_studio_id: 'win:mine', user_studio: true })).reason, 'unsaved_changes');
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

test('a window that still answers is never called closed, whatever process it runs in now', async () => {
  let pid = 0;
  const s = await setup({ processOf: async () => (pid ? { pid } : { problem: 'unknown' }) });
  const a = await s.open({ machine: 'win', place_id: 5 });
  const { processes } = s.hosts.get('win');
  processes.clear();
  const other = s.hosts.get('win').addProcess({ placeId: 9 }, 100);
  const own = s.hosts.get('win').addProcess({}, 100);

  const r = await s.close({ target_studio_id: a.target_studio_id });
  assert.equal(r.status, 'failed', JSON.stringify(r));
  assert.equal((await s.open({ machine: 'win', place_id: 5 })).target_studio_id, a.target_studio_id, 'still its own open window');

  pid = other; // a process that shows another place is never ended for it
  assert.equal((await s.close({ target_studio_id: a.target_studio_id })).status, 'failed');
  pid = own;
  const done = await s.close({ target_studio_id: a.target_studio_id });
  assert.equal(done.closed, true, JSON.stringify(done));
  assert.deepEqual(s.hosts.get('win').stops.map((x) => x.pid), [own]);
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

/** Start-page windows on a machine: Studio answers "Place is not open" for each. @param {*} s @param {string[]} ids */
const startPages = (s, ids) => { for (const id of ids) s.studios.add('win', { id, name: 'Studio Start Page', noPlace: true }); };

test('STUDIO_CLOSE_EMPTY_ARE_ALIKE: with several empty Studios open, closing one ends one that is proven empty (2026-12-30: eleven on one Mac, every Close refused)', async () => {
  const s = await setup();
  const host = s.hosts.get('win');
  startPages(s, ['a', 'b', 'c']);
  // A Mac: no titles, no command lines. One has a place open that a person opened from its home screen; one has no readable log.
  const [mine, unread, newer, older] = [900, 901, 902, 903];
  for (const [pid, age] of [[mine, 9000], [unread, 8000], [newer, 600], [older, 700]]) host.addProcess({ pid }, age);
  host.logPlaces = [
    { pid: mine, log: 'l0', placeId: null, file: null, noPlace: false },
    { pid: newer, log: 'l2', placeId: null, file: null, noPlace: true },
    { pid: older, log: 'l3', placeId: null, file: null, noPlace: true },
  ];
  const r = await s.close({ target_studio_id: 'win:a', user_studio: true });
  assert.equal(r.closed, true, JSON.stringify(r));
  assert.equal(r.pid, older);
  assert.equal(r.unsaved_work, 'none', 'nothing is open in it, so no discard_unsaved is needed');
  assert.match(r.message, /Several were open/);
  assert.equal((await s.close({ target_studio_id: 'win:b', user_studio: true })).pid, newer);
  // Only the ones not proven empty are left: neither is ever taken.
  const last = await s.close({ target_studio_id: 'win:c', user_studio: true });
  assert.equal(last.reason, 'no_process');
  assert.deepEqual(host.stops.map((x) => x.pid), [older, newer]);
  assert.ok(host.processes.has(mine) && host.processes.has(unread));
});

test('STUDIO_CLOSE_EMPTY_ARE_ALIKE: only for a window with no place open, by its title on Windows, and still only when the user asked', async () => {
  const s = await setup();
  const host = s.hosts.get('win');
  startPages(s, ['a', 'b']);
  s.studios.add('win', { id: 'game', name: 'Hollow' });
  host.addProcess({ pid: 910, title: 'Roblox Studio' }, 50);
  host.addProcess({ pid: 911, title: 'Roblox Studio' }, 60);
  assert.equal((await s.close({ target_studio_id: 'win:a' })).reason, 'not_opened_by_gateway');
  const game = await s.close({ target_studio_id: 'win:game', user_studio: true, discard_unsaved: true });
  assert.equal(game.reason, 'no_process', 'a window with a place open is never closed by ending an empty one');
  assert.equal(host.stops.length, 0);
  assert.equal((await s.close({ target_studio_id: 'win:a', user_studio: true })).pid, 911);
});

test('emptyStudio: never one with a place, a play process, or one kept for the next test copy', () => {
  const home = { title: 'Roblox Studio' };
  const procs = [
    { pid: 1, age: 90, ...home, placeId: 5 }, { pid: 2, age: 80, ...home, file: 'C:/a.rbxl' }, { pid: 3, age: 70, title: 'Hollow - Roblox Studio', noPlace: true },
    { pid: 4, age: 60, ...home, commandLine: 'RobloxStudio -task StartServer' }, { pid: 5, age: 50 }, { pid: 6, age: 40, ...home }, { pid: 7, age: 30, noPlace: true },
  ];
  assert.equal(emptyStudio(procs)?.pid, 6);
  assert.equal(emptyStudio(procs, (pid) => pid === 6)?.pid, 7);
  assert.equal(emptyStudio(procs, (pid) => pid >= 6), null);
});
