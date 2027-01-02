// close_studio (src/features/launch/closer.js): only windows the gateway
// opened (or user_studio), never during a playtest, never with unsaved edits
// unless discard_unsaved, and never a process it can't tell is that window's.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { launchedProcess } from '../src/features/launch/processMatch.js';
import { STUDIO_LAUNCH_PID_REUSE_SLACK_MS, STUDIO_LAUNCH_RECORD_TTL_MS } from '../src/constants/launches.js';

async function setup(o = {}) {
  const w = await createFakeWorld(o);
  if (o.launches) fs.writeFileSync(path.join(w.dataDir, 'launches.json'), JSON.stringify({ version: 1, records: o.launches(w.clock.now()) }));
  w.router.mode = o.mode ?? 'full'; // these tests are about what the gateway does in full mode; observe mode: test/testcopies-sweep.test.mjs
  const holders = new Map();
  const launch = createLaunch({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, studios: w.studios, sleep: w.clock.sleep, findUniverse: async (id) => id, playtestHolder: (id) => holders.get(id) ?? null, ...(o.stillOpen ? { stillOpen: o.stillOpen } : {}), ...(o.processOf ? { processOf: o.processOf } : {}) } });
  const tool = (name) => launch.tools.find((t) => t.name === name);
  const close = async (args) => (await tool('close_studio').handler(args)).structuredContent;
  const open = async (args) => (await tool('open_place').handler(args)).structuredContent;
  return { ...w, launch, close, open, holders, tool };
}

test('a window the gateway did not open is left alone unless user_studio, and with unsaved work needs discard_unsaved too', async () => {
  const s = await setup();
  s.studios.add('win', { id: 'mine', name: 'Hollow (placeId: 5)', placeId: 5 });
  const pid = s.hosts.get('win').addProcess({ placeId: 5 }, 600);
  const r = await s.close({ target_studio_id: 'win:mine' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'not_opened_by_gateway');
  assert.match(r.error, /was not opened by the gateway.*fixed in code: launches\.STUDIO_CLOSE_GATEWAY_OPENED_ONLY/);
  // Undo history in a window of theirs can't be judged: it counts as unsaved work.
  s.studios.get('win:mine').undo = 'Move';
  const edited = await s.close({ target_studio_id: 'win:mine', user_studio: true });
  assert.deepEqual([edited.reason, edited.unsaved_work], ['unsaved_changes', 'unknown']);
  assert.match(edited.error, /^Not closed: the window has undo history \(last change: 'Move'\)/);
  assert.equal(s.hosts.get('win').stops.length, 0);
  s.studios.get('win:mine').undo = null;
  const ok = await s.close({ target_studio_id: 'win:mine', user_studio: true });
  assert.equal(ok.closed, true, JSON.stringify(ok));
  assert.equal(ok.pid, pid);
  assert.equal(ok.opened_by_gateway, false);
  assert.equal(ok.unsaved_work, 'none');

  s.studios.add('win', { id: 'other', name: 'Hollow (placeId: 6)', placeId: 6, undo: 'Move' });
  s.hosts.get('win').addProcess({ placeId: 6 }, 600);
  const d = await s.close({ target_studio_id: 'win:other', user_studio: true, discard_unsaved: true });
  assert.deepEqual([d.closed, d.unsaved_work], [true, 'discarded']);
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

/** An agent's save_place, as the router tells the launch feature of it. */
const savePlace = (s, id, status = 'Saved') => s.launch.placeSaved(id, { content: [{ type: 'text', text: `${status}: said Studio.` }] });

test("a window the gateway opened closes once its edits are saved (the user 2026-12-30); a person's own edits after or under a save are as safe as before", async () => {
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

  // Saved with nothing done since: it closes, though its undo history stays.
  s.studios.get(id).saveStatus = 'NotNeeded';
  await savePlace(s, id, 'NotNeeded');
  const saved = await s.close({ target_studio_id: id });
  assert.deepEqual([saved.closed, saved.unsaved_work], [true, 'none'], JSON.stringify(saved));

  // Their own window is never judged by a save.
  s.studios.add('win', { id: 'mine', name: 'Hollow (placeId: 6)', placeId: 6, undo: 'Assistant 4' });
  s.hosts.get('win').addProcess({ placeId: 6 }, 600);
  await savePlace(s, 'win:mine');
  assert.equal((await s.close({ target_studio_id: 'win:mine', user_studio: true })).reason, 'unsaved_changes');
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

test('two processes are never guessed between, and a file that only looks like a test copy is the user\'s own; a real copy\'s processes all close', async () => {
  const two = async (/** @type {*} */ place, /** @type {string} */ name) => {
    const s = await setup();
    s.studios.add('win', { id: 'w', name, placeId: place.placeId ?? null });
    const pids = [300, 200].map((age) => s.hosts.get('win').addProcess(place, age));
    const r = await s.close({ target_studio_id: 'win:w', user_studio: true, discard_unsaved: true });
    return { r, pids, stops: s.hosts.get('win').stops };
  };
  for (const [place, name] of [
    [{ placeId: 5 }, 'Hollow (placeId: 5)'],
    // The user's own file with a copy's name, in another folder.
    [{ file: '/Users/j/Documents/jungle-base-20261205-064810.rbxl' }, 'jungle-base-20261205-064810.rbxl'],
    // In the copies' folder, but without the gateway's own ending (no .v3).
    [{ file: '/Users/j/.rag/places/jungle-base-20261205-064810.rbxl' }, 'jungle-base-20261205-064810.rbxl'],
  ]) {
    const { r, stops } = await two(place, name);
    assert.equal(r.status, 'failed', JSON.stringify(place));
    assert.match(r.error, /2 Studio processes on that machine show this window's place/);
    assert.equal(stops.length, 0, JSON.stringify(place));
  }
  const copy = 'C:\\Users\\j\\AppData\\Local\\RAG\\places\\hollow-game-20261205-063412.v3.rbxl';
  const { r, pids } = await two({ file: copy }, 'hollow-game-20261205-063412.v3.rbxl');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.pid, ...r.also_closed].sort(), pids.sort());
});

test('a window the gateway opened stays its own while it is open, however old its launch is (the user 2026-12-31)', async () => {
  const launch = (/** @type {string} */ id, /** @type {number} */ launchedAt, /** @type {number} */ placeId) => ({ key: `win:${placeId}`, machine: 'win', place: { place_id: placeId }, launched: true, pid: null, launchedAt, outcome: 'connected', outcomeAt: launchedAt, targetStudioId: `win:${id}`, undoBaseline: '' });
  const s = await setup({
    stillOpen: (/** @type {string} */ id) => id === 'win:old',
    launches: (/** @type {number} */ now) => [launch('old', now - STUDIO_LAUNCH_RECORD_TTL_MS - 1, 11), launch('gone', now - STUDIO_LAUNCH_RECORD_TTL_MS - 1, 12)],
  });
  for (const [id, placeId] of /** @type {[string, number][]} */ ([['old', 11], ['gone', 12]])) {
    s.studios.add('win', { id, name: `Hollow (placeId: ${placeId})`, placeId });
    s.hosts.get('win').addProcess({ placeId }, 600);
  }
  await s.open({ machine: 'win', place_id: 5 }); // one more launch: the list is cut down as it is saved
  assert.equal((await s.close({ target_studio_id: 'win:old' })).closed, true);
  assert.equal((await s.close({ target_studio_id: 'win:gone' })).reason, 'not_opened_by_gateway', 'one that closed is forgotten: the window there now is somebody else\'s');
});

test('STUDIO_CLOSE_EMPTY_ARE_ALIKE: with several empty Studios open, closing one ends one that is proven empty (2026-12-30: eleven on one Mac, every Close refused)', async () => {
  const s = await setup();
  const host = s.hosts.get('win');
  for (const id of ['a', 'b', 'c']) s.studios.add('win', { id, name: 'Studio Start Page', noPlace: true });
  // A Mac: no titles, no command lines. One has a place open that a person opened from its home screen; one has no readable log.
  const [mine, unread, newer, older] = [900, 901, 902, 903];
  for (const [pid, age] of [[mine, 9000], [unread, 8000], [newer, 600], [older, 700]]) host.addProcess({ pid }, age);
  host.logPlaces = [
    { pid: mine, log: 'l0', placeId: null, file: null, noPlace: false },
    { pid: newer, log: 'l2', placeId: null, file: null, noPlace: true },
    { pid: older, log: 'l3', placeId: null, file: null, noPlace: true },
  ];
  assert.equal((await s.close({ target_studio_id: 'win:a', user_studio: true })).pid, older);
  assert.equal((await s.close({ target_studio_id: 'win:b', user_studio: true })).pid, newer);
  // Only the ones not proven empty are left: neither is ever taken.
  assert.equal((await s.close({ target_studio_id: 'win:c', user_studio: true })).reason, 'no_process');
  assert.deepEqual(host.stops.map((/** @type {*} */ x) => x.pid), [older, newer]);
});

// One matcher for "which process is this Studio" (processMatch.js): close_studio's rules everywhere a launch's pid is
// trusted (the launcher's own closes and never-open-twice, restart, test copies, the window panel, screenshots).
test('launchedProcess: the recorded pid while it is still the launch, else null', () => {
  const now = 1_000_000_000;
  const launchedAt = now - 600_000; // ten minutes ago
  const launch = { pid: 7, launchedAt, place: { file: 'C:/x/copy.v3.rbxl' } };
  const old = { pid: 7, age: 600, placeId: null, file: 'C:/X/COPY.v3.rbxl' };
  assert.equal(launchedProcess([old], launch, now), old);
  assert.equal(launchedProcess([old], { ...launch, pid: null }, now), null, 'no pid recorded: nothing');
  assert.equal(launchedProcess([old], null, now), null);
  assert.equal(launchedProcess([{ ...old, pid: 8 }], launch, now), null, 'that pid is not listed');
  const young = (600_000 - STUDIO_LAUNCH_PID_REUSE_SLACK_MS) / 1000 - 5;
  assert.equal(launchedProcess([{ ...old, age: young }], launch, now), null, 'the OS gave the number to a younger process');
  assert.equal(launchedProcess([{ ...old, file: 'C:/x/other.rbxl' }], launch, now), null, 'it shows another file');
  const youngOld = { ...old, age: young };
  assert.equal(launchedProcess([youngOld], launch, Number.NaN), youngOld, 'no list time: the age is not judged');
});
