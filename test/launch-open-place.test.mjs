// open_place (src/features/launch): never opens a place twice, spaces launches
// on a machine, cools down after a launch that never connected, refuses a
// signed-out machine, persists its launches. Everything runs on the fake
// world (src/machines/placeHostFake.js): no processes, no Studio, virtual time.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { createFeature as createSignIn } from '../src/features/signIn/index.js';

const GAP = 15000;

async function setup(o = {}) {
  const w = await createFakeWorld(o);
  w.router.mode = o.mode ?? 'full'; // these tests are about what the gateway does in full mode; observe mode: test/testcopies-observe.test.mjs
  const signIn = createSignIn({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost } });
  const universes = [];
  const launch = createLaunch({
    ...w, now: w.clock.now,
    deps: { placeHost: w.placeHost, studios: w.studios, signIn: signIn.watch, sleep: w.clock.sleep, findUniverse: async (id) => { universes.push(id); return id === 404 ? null : id * 10; }, ...o.deps },
  });
  const open = async (args) => (await launch.tools.find((t) => t.name === 'open_place').handler(args)).structuredContent;
  return { ...w, signIn, launch, open, universes };
}

const FILE = 'C:\\Games\\Hollow.rbxl';

test('opens a file in the background, answers connected, and a second call never launches again', async () => {
  const s = await setup();
  s.hosts.get('win').files.set(FILE, Buffer.from('x'));
  const first = await s.open({ machine: 'win', file: FILE });
  assert.equal(first.status, 'connected', first.message);
  assert.equal(first.ok, true);
  assert.match(first.target_studio_id, /^win:/);
  assert.equal(s.hosts.get('win').launches.length, 1);
  assert.equal(s.hosts.get('win').launches[0].background, true, 'STUDIO_LAUNCH_IN_BACKGROUND');
  const again = await s.open({ machine: 'win', file: 'c:/games/hollow.rbxl'.replace(/\//g, '\\') });
  assert.equal(again.status, 'connected');
  assert.equal(again.target_studio_id, first.target_studio_id);
  assert.equal(s.hosts.get('win').launches.length, 1, 'never a second window');
  const opened = s.launch.launcher.openedAs(first.target_studio_id);
  assert.equal(opened.launched, true);
  assert.equal(opened.undoBaseline, '', 'the undo baseline is taken before open_place answers');
});

test('launches on one machine are spaced by studio.launch.gapMs; other machines are not held', async () => {
  const s = await setup();
  const t0 = s.clock.now();
  await Promise.all([s.open({ machine: 'win', place_id: 1 }), s.open({ machine: 'win', place_id: 2 }), s.open({ machine: 'agent', place_id: 3 })]);
  const win = s.hosts.get('win').launches.map((l) => l.at - t0);
  assert.equal(win.length, 2);
  assert.ok(win[1] - win[0] >= GAP, `second launch on win after ${win[1] - win[0]} ms`);
  assert.ok(s.hosts.get('agent').launches[0].at - t0 < GAP, 'agent did not wait for win');
  const hold = s.decisions().find((d) => d.rule === 'studio.launch.gapMs');
  assert.equal(hold.action, 'hold');
  assert.equal(hold.machine, 'win');
});

test("studio.launch.placesAgentsCantOpen: agents' open_place refuses a listed place on that machine only, even when it is open there; the user's clicks and test copies still open it (the user, 2026-12-13)", async () => {
  const s = await setup({ values: { machines: { agent: { 'studio.launch.placesAgentsCantOpen': ['7'] } } } });
  const held = await s.open({ machine: 'agent', place_id: 7 });
  assert.equal(held.status, 'refused');
  assert.equal(held.ok, false);
  assert.match(held.message, /^Place 7 is on .+'s Places agents can't open list in Settings, so open_place does not open it there\. \(rule: Places agents can't open\)$/);
  assert.doesNotMatch(held.message, /\{|\}/, 'every placeholder filled');
  assert.equal(s.decisions().at(-1).rule, 'studio.launch.placesAgentsCantOpen');
  assert.equal(s.hosts.get('agent').launches.length, 0, 'nothing launched');
  // Another place there, and the same place on another machine, open as before.
  assert.equal((await s.open({ machine: 'agent', place_id: 8 })).status, 'connected');
  assert.equal((await s.open({ machine: 'win', place_id: 7 })).status, 'connected');
  // The user's own Open click opens it; once open, an agent's open_place is still refused (no target_studio_id handed out).
  const mine = await s.launch.launcher.open({ machine: 'agent', place_id: 7 }, { byUser: true, userClick: true });
  assert.equal(mine.status, 'connected', mine.message);
  const again = await s.open({ machine: 'agent', place_id: 7 });
  assert.equal(again.status, 'refused');
  assert.equal(again.target_studio_id, undefined);
  // A test copy is never held by it.
  assert.equal((await s.launch.launcher.open({ machine: 'agent', place_id: 7 }, { testCopy: true })).status, 'connected');
  // Read on each call: emptied, the place opens for agents again.
  s.rules.useValues({ machines: { agent: { 'studio.launch.placesAgentsCantOpen': [] } } });
  assert.equal((await s.open({ machine: 'agent', place_id: 7 })).status, 'connected');
});

test("machines.mode: agents' open_place opens nothing on a machine in Playtest or Off mode; Developer and Both open; the user's clicks and test copies are never held (the user 2026-12-19)", async () => {
  const s = await setup({ values: { machines: { agent: { 'machines.mode': 'playtest' } } } });
  const held = await s.open({ machine: 'agent', place_id: 7 });
  assert.equal(held.status, 'refused');
  assert.match(held.message, /^.+ is in Playtest mode, so agents' open_place does not open Studio there\. Open it on .+ instead\./);
  assert.doesNotMatch(held.message, /\{|\}/, 'every placeholder filled');
  assert.equal(s.decisions().at(-1).rule, 'machines.mode');
  assert.equal(s.hosts.get('agent').launches.length, 0, 'nothing launched');
  // The user's own click and a test copy still open there.
  assert.equal((await s.launch.launcher.open({ machine: 'agent', place_id: 7 }, { byUser: true, userClick: true })).status, 'connected');
  assert.equal((await s.launch.launcher.open({ machine: 'agent', place_id: 8 }, { testCopy: true })).status, 'connected');
  // Off holds agents too; Developer and Both open, read on each call.
  s.rules.useValues({ machines: { agent: { 'machines.mode': 'off' } } });
  assert.match((await s.open({ machine: 'agent', place_id: 9 })).message, /is in Off mode/);
  for (const mode of ['developer', 'both']) {
    s.rules.useValues({ machines: { agent: { 'machines.mode': mode } } });
    assert.equal((await s.open({ machine: 'agent', place_id: mode === 'both' ? 10 : 11 })).status, 'connected', mode);
  }
});

test('launches are persisted: a restarted launcher still knows the windows it opened and keeps the gap', async () => {
  const s = await setup();
  const r = await s.open({ machine: 'win', place_id: 11 });
  s.launch.stop();
  const again = createLaunch({ ...s, now: s.clock.now, deps: { placeHost: s.placeHost, studios: s.studios, sleep: s.clock.sleep, findUniverse: async (id) => id } });
  const opened = again.launcher.openedAs(r.target_studio_id);
  assert.equal(opened.launched, true);
  assert.equal(opened.machine, 'win');
  const t0 = s.clock.now();
  await (await again.tools.find((t) => t.name === 'open_place').handler({ machine: 'win', place_id: 12 }));
  const second = s.hosts.get('win').launches[1].at;
  assert.ok(second - s.hosts.get('win').launches[0].at >= GAP, 'the gap holds across a restart');
  assert.ok(second >= t0);
});
