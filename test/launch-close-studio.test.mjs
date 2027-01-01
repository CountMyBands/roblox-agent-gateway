// close_studio (src/features/launch/closer.js): only windows the gateway
// opened (or user_studio), never during a playtest, never with unsaved edits
// unless discard_unsaved, and test copies through the test-copies feature.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';

async function setup(o = {}) {
  const w = await createFakeWorld(o);
  if (o.launches) fs.writeFileSync(path.join(w.dataDir, 'launches.json'), JSON.stringify({ version: 1, records: o.launches(w.clock.now()) }));
  w.router.mode = o.mode ?? 'full'; // these tests are about what the gateway does in full mode; observe mode: test/testcopies-observe.test.mjs
  const holders = new Map();
  const launch = createLaunch({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, studios: w.studios, sleep: w.clock.sleep, findUniverse: async (id) => id, playtestHolder: (id) => holders.get(id) ?? null, ...(o.stillOpen ? { stillOpen: o.stillOpen } : {}) } });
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

/** An agent's save_place, as the router tells the launch feature of it. */
const savePlace = (s, id, status = 'Saved') => s.launch.placeSaved(id, { content: [{ type: 'text', text: `${status}: said Studio.` }] });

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
