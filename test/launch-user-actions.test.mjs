// The user's own window buttons (src/features/launch/userActions.js, POST
// /api/studio-action): Save, Stop and Restart on the fake world, each recorded
// in Activity as the user's, and the route's guard (hub only, full mode).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { mockMachine, startGateway } from './helpers.mjs';

const GAP = 15000;

async function setup(o = {}) {
  const w = await createFakeWorld(o);
  w.router.mode = 'full';
  const holders = new Map();
  const launch = createLaunch({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, studios: w.studios, sleep: w.clock.sleep, findUniverse: async (id) => id, playtestHolder: (id) => holders.get(id) ?? null } });
  const run = (id, action) => launch.userActions.run(id, action);
  const mine = () => w.activity.list().filter((e) => e.type === 'studio-action');
  return { ...w, launch, run, holders, mine };
}

test("Save saves that window; Activity records it as the user's", async () => {
  const s = await setup();
  s.studios.add('win', { id: 'mine', name: 'Hollow Game (placeId: 5)', placeId: 5 });
  const r = await s.run('win:mine', 'save');
  assert.deepEqual(r, { ok: true, message: 'Saved Hollow Game' });
  assert.deepEqual(s.studios.saved, ['win:mine']);
  assert.deepEqual(s.mine().map((e) => [e.by, e.machine, e.studio, e.message]), [['you', 'win', 'win:mine', 'Saved Hollow Game']]);
  s.studios.get('win:mine').saveStatus = 'NeedsUserAction';
  const held = await s.run('win:mine', 'save');
  assert.equal(held.ok, false);
  assert.match(held.error, /waiting for someone at that machine/);
  assert.equal(s.mine().at(-1).failed, true);
});

test("Stop closes the user's own window even with edits (the dashboard confirmed), never during a playtest", async () => {
  const s = await setup();
  s.studios.add('win', { id: 'mine', name: 'Hollow Game (placeId: 5)', placeId: 5, undo: 'Move' });
  const pid = s.hosts.get('win').addProcess({ placeId: 5 }, 600);
  s.holders.set('win:mine', { state: 'playing', label: 'tester' });
  const busy = await s.run('win:mine', 'stop');
  assert.equal(busy.ok, false);
  assert.match(busy.error, /^Could not stop Hollow Game: .*holds a playtest turn/);
  s.holders.clear();
  const r = await s.run('win:mine', 'stop');
  assert.equal(r.ok, true, r.error);
  assert.equal(r.unsaved_work, 'discarded');
  assert.ok(!s.hosts.get('win').processes.has(pid), 'its process ended');
  assert.equal(s.mine().at(-1).message, 'Stopped Hollow Game');
});

test('Restart closes the window and opens the same place on the same machine through the launch path', async () => {
  const s = await setup();
  s.studios.add('win', { id: 'mine', name: 'Hollow Game (placeId: 5)', placeId: 5, undo: 'Move' });
  s.hosts.get('win').addProcess({ placeId: 5 }, 600);
  const r = await s.run('win:mine', 'restart');
  assert.equal(r.ok, true, r.error);
  assert.equal(r.message, 'Restarting Hollow Game');
  const launches = s.hosts.get('win').launches;
  assert.equal(launches.length, 1);
  assert.deepEqual(launches[0].spec, { placeId: 5, universeId: 5 }, 'the same place, through open_place\'s launcher');
  // The launch gap holds: a second launch on win right after waits.
  await s.launch.launcher.open({ machine: 'win', place_id: 6, wait_seconds: 0 });
  assert.ok(launches[1].at - launches[0].at >= GAP, 'studio.launch.gapMs still spaces it');
});

test('Restart on a window whose place is unknown says so and changes nothing', async () => {
  const s = await setup();
  s.studios.add('win', { id: 'blank', name: 'Untitled' });
  const r = await s.run('win:blank', 'restart');
  assert.equal(r.ok, false);
  assert.match(r.error, /does not know which place or file it has open/);
  assert.equal(s.hosts.get('win').launches.length, 0);
});

test('an unknown action or target is refused', async () => {
  const s = await setup();
  assert.match((await s.run('win:mine', 'explode')).error, /Unknown action 'explode': save, publish, stop, restart/);
  assert.match((await s.run('nothing', 'save')).error, /Not a Studio window/);
});

test('POST /api/studio-action: hub only, refused in observe mode, a failure is a 409 with its reason', async () => {
  const g = await startGateway([mockMachine('win'), mockMachine('agent')]);
  try {
    const observe = await g.api('POST', '/studio-action', { id: 'win:alpha', action: 'save' });
    if (g.gw.router.mode !== 'full') assert.equal(observe.status, 409, 'observe mode refuses it');
    g.gw.router.mode = 'full';
    const token = (await g.api('POST', '/devices/agent/tokens')).body.token;
    assert.equal((await g.api('POST', '/studio-action', { id: 'win:alpha', action: 'stop' }, { as: token })).status, 403, 'a device may not');
    const bad = await g.api('POST', '/studio-action', { id: 'win:alpha', action: 'explode' });
    assert.equal(bad.status, 409);
    assert.match(bad.body.error, /Unknown action 'explode'/);
    // The panel's Publish check: hub only, one reason or null.
    assert.equal((await g.api('GET', '/studio-action/check?id=win:alpha', undefined, { as: token })).status, 403, 'a device may not');
    const check = await g.api('GET', '/studio-action/check?id=win:alpha');
    assert.equal(check.status, 200);
    assert.ok('off' in check.body.publish, JSON.stringify(check.body));
    // Roblox busy on a publish: a calm 409 the panel reads as busy, with Roblox's words for Technical.
    const ua = g.gw.features.launch.userActions;
    const run = ua.run;
    ua.run = async () => ({ ok: false, busy: true, error: 'Roblox was busy, so nothing was published. Try again in a few minutes.', technical: 'HTTP 409: Save failed. Server is busy' });
    const busy = await g.api('POST', '/studio-action', { id: 'win:alpha', action: 'publish' });
    ua.run = run;
    assert.equal(busy.status, 409);
    assert.deepEqual(busy.body, { error: 'Roblox was busy, so nothing was published. Try again in a few minutes.', busy: true, technical: 'HTTP 409: Save failed. Server is busy' });
  } finally {
    await g.close();
  }
});
