// The user's own window buttons (src/features/launch/userActions.js, POST
// /api/studio-action): Save, Stop and Restart on the fake world, each recorded
// in Activity as the user's, and the route's guard (hub only, full mode).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';

async function setup(o = {}, deps = {}) {
  const w = await createFakeWorld(o);
  w.router.mode = 'full';
  const holders = new Map();
  const launch = createLaunch({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, studios: w.studios, sleep: w.clock.sleep, findUniverse: async (id) => id, playtestHolder: (id) => holders.get(id) ?? null, ...deps } });
  const run = (id, action) => launch.userActions.run(id, action);
  const mine = () => w.activity.list().filter((e) => e.type === 'studio-action');
  return { ...w, launch, run, holders, mine };
}

test("Stop closes the user's own window even with edits and during a playtest (the dashboard confirmed); an agent's close_studio is still refused", async () => {
  const s = await setup();
  s.studios.add('win', { id: 'mine', name: 'Hollow Game (placeId: 5)', placeId: 5, undo: 'Move' });
  const pid = s.hosts.get('win').addProcess({ placeId: 5 }, 600);
  s.holders.set('win:mine', { state: 'playing', label: 'tester' });
  s.studios.get('win:mine').mode = 'Play';
  const agent = (await s.launch.tools.find((t) => t.name === 'close_studio').handler({ target_studio_id: 'win:mine', user_studio: true, discard_unsaved: true, byUser: true })).structuredContent;
  assert.equal(agent.reason, 'playtest_running', 'STUDIO_CLOSE_NOT_DURING_PLAYTEST: no argument gets an agent past it');
  assert.ok(s.hosts.get('win').processes.has(pid));
  const r = await s.run('win:mine', 'stop');
  assert.equal(r.ok, true, r.error);
  assert.equal(r.unsaved_work, 'discarded');
  assert.ok(!s.hosts.get('win').processes.has(pid), 'its process ended');
  assert.equal(s.mine().at(-1).message, 'Stopped Hollow Game');
});

test('Restart during a playtest ends it with the window and reopens the place', async () => {
  const s = await setup();
  s.studios.add('win', { id: 'mine', name: 'Hollow Game (placeId: 5)', placeId: 5, mode: 'Play' });
  s.hosts.get('win').addProcess({ placeId: 5 }, 600);
  s.holders.set('win:mine', { state: 'playing', label: 'tester' });
  const r = await s.run('win:mine', 'restart');
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(s.hosts.get('win').launches[0].spec, { placeId: 5, universeId: 5 });
});

test('Save and Publish during a playtest ask first, then stop Play and go on; a Play that will not stop is said', async () => {
  const stops = [];
  let sticks = false;
  const s = await setup({}, {
    stopPlay: async (id) => { stops.push(id); if (sticks) return { ok: false, error: 'Studio is still in Play mode' }; s.studios.get(id).mode = 'Edit'; return { ok: true }; },
    publisher: { whyNot: async () => null, publish: async () => ({ ok: true, version: 3 }) },
  });
  s.studios.add('win', { id: 'mine', name: 'Hollow Game (placeId: 5)', placeId: 5 });
  for (const action of ['save', 'publish']) {
    s.studios.get('win:mine').mode = 'Play';
    s.studios.saved.length = 0;
    stops.length = 0;
    assert.deepEqual(await s.run('win:mine', action), { ok: false, needsConfirm: true, reason: 'playtest_running', error: 'A playtest is running in Hollow Game' });
    assert.deepEqual([stops, s.studios.saved], [[], []], 'nothing happens before the yes');
    const r = await s.launch.userActions.run('win:mine', action, { stopPlaytest: true });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual([stops, s.studios.saved], [['win:mine'], ['win:mine']]);
  }
  s.studios.get('win:mine').mode = 'Play';
  sticks = true;
  const stuck = await s.launch.userActions.run('win:mine', 'save', { stopPlaytest: true });
  assert.equal(stuck.error, 'Could not stop the playtest in Hollow Game: Studio is still in Play mode');
  // A turn handed out but not started yet (Edit mode) is nothing to ask about.
  s.studios.get('win:mine').mode = 'Edit';
  s.holders.set('win:mine', { state: 'granted', label: 'tester' });
  assert.equal((await s.run('win:mine', 'save')).ok, true);
});

test("ROJO_CONNECT_CARRY_ON_RESTART: Restart hands the window's Rojo syncs to the reopened window once it connects", async () => {
  /** @type {*[]} */
  const carried = [];
  const s = await setup({}, {
    rojoSyncsOf: (id) => (id === 'win:mine' ? [{ project: 'hollow-game', by: 'user' }] : []),
    carrySyncs: async (...a) => { carried.push(a); },
  });
  s.studios.add('win', { id: 'mine', name: 'Hollow Game (placeId: 5)', placeId: 5 });
  s.studios.add('win', { id: 'plain', name: 'Sim (placeId: 6)', placeId: 6 });
  s.hosts.get('win').addProcess({ placeId: 5 }, 600);
  s.hosts.get('win').addProcess({ placeId: 6 }, 700);
  const r = await s.run('win:mine', 'restart');
  assert.equal(r.ok, true, r.error);
  // The reopened window connects (open_place for the same place waits for that launch).
  const again = await s.launch.launcher.open({ machine: 'win', place_id: 5 });
  assert.equal(again.status, 'connected', again.message);
  await new Promise((res) => setImmediate(res));
  assert.deepEqual(carried, [['win:mine', again.target_studio_id, [{ project: 'hollow-game', by: 'user' }]]]);
  // A window with no sync carries nothing.
  assert.equal((await s.run('win:plain', 'restart')).ok, true);
  await s.launch.launcher.open({ machine: 'win', place_id: 6 });
  await new Promise((res) => setImmediate(res));
  assert.equal(carried.length, 1);
});
