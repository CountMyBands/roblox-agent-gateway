// The user's own window buttons (src/features/launch/userActions.js, POST
// /api/studio-action): Save, Stop and Restart on the fake world, each recorded
// in Activity as the user's, and the route's guard (hub only, full mode).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { mockMachine, startGateway } from './helpers.mjs';
import { STUDIO_LAUNCH_CONNECT_TIMEOUT_MS, STUDIO_USER_RESTART_SHOW_FAILED_MS } from '../src/constants/launches.js';

const GAP = 15000;

// A second PC, 2026-12-08: the new window connected, but the launch could not tell it was its own, so Devices kept
// "Restarting…" (then "Didn't reopen") for up to ~13 min.
test("STUDIO_USER_RESTART_CLEARS_ON_LIST: a restart is done once the machine's list shows a new window on its place, even when the launch never matched it", async () => {
  const s = await setup();
  const host = s.hosts.get('win');
  host.plan = { ...host.plan, connectAfterMs: null };
  s.studios.add('win', { id: 'late', name: 'its too soon for that (placeId: 7)', placeId: 7 });
  s.studios.add('win', { id: 'other', name: 'its too soon for that', placeId: 7 });
  host.addProcess({ placeId: 7 }, 600);
  // Listed before the click: an older window of the same place never counts as the reopened one.
  s.launch.userActions.listed('win', [{ id: 'late', name: 'its too soon for that (placeId: 7)' }, { id: 'other', name: 'its too soon for that' }]);
  s.clock.advance(1000);
  assert.equal((await s.run('win:late', 'restart')).ok, true);
  assert.equal(s.launch.userActions.restarting().length, 1);
  s.launch.userActions.listed('win', [{ id: 'other', name: 'its too soon for that' }]);
  assert.equal(s.launch.userActions.restarting().length, 1, 'the window that was already open is not it');
  // A test copy of the place, and a window on another place, are not it either.
  s.launch.userActions.listed('win', [{ id: 'other', name: 'its too soon for that' }, { id: 'sim', name: 'Sim (placeId: 8)' }]);
  assert.equal(s.launch.userActions.restarting().length, 1);
  // The new window, listed by its place's name alone (a Windows PC over SSH): done.
  s.clock.advance(1000);
  s.launch.userActions.listed('win', [{ id: 'other', name: 'its too soon for that' }, { id: 'new', name: 'its too soon for that' }]);
  assert.deepEqual(s.launch.userActions.restarting(), []);
});

test("STUDIO_USER_RESTART_CLEARS_ON_LIST: a \"Didn't reopen\" row goes when the window does come back; a file restart matches the file's name", async () => {
  const s = await setup();
  const host = s.hosts.get('win');
  host.plan = { ...host.plan, connectAfterMs: null };
  s.studios.add('win', { id: 'sim', name: 'Sim (placeId: 8)', placeId: 8 });
  host.addProcess({ placeId: 8 }, 700);
  assert.equal((await s.run('win:sim', 'restart')).ok, true);
  for (let i = 0; i < 40 && !s.launch.userActions.restarting()[0]?.error; i++) await s.clock.sleep(STUDIO_LAUNCH_CONNECT_TIMEOUT_MS / 10);
  assert.match(String(s.launch.userActions.restarting()[0]?.error), /could not open it again/);
  s.clock.advance(1000);
  s.launch.userActions.listed('win', [{ id: 'back', name: 'Sim (placeId: 8)' }]);
  assert.deepEqual(s.launch.userActions.restarting(), []);
});


async function setup(o = {}, deps = {}) {
  const w = await createFakeWorld(o);
  w.router.mode = 'full';
  const holders = new Map();
  const launch = createLaunch({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, studios: w.studios, sleep: w.clock.sleep, findUniverse: async (id) => id, playtestHolder: (id) => holders.get(id) ?? null, ...deps } });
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

test("the relaunch cooldown never holds the user's own Restart: the place reopens although an agent's launch of it just failed (the user, 2026-12-08)", async () => {
  const s = await setup({ plan: { kind: 'none' }, values: { global: { 'studio.launch.relaunchCooldownMinutes': 1440 } } });
  const host = s.hosts.get('win');
  assert.equal((await s.launch.launcher.open({ machine: 'win', place_id: 9 })).status, 'failed', 'the launch never showed a process');
  const held = await s.launch.launcher.open({ machine: 'win', place_id: 9 });
  assert.equal(held.status, 'refused', 'agents wait out the cooldown');
  const refusals = () => s.decisions().filter((d) => d.rule === 'studio.launch.relaunchCooldownMinutes').length;
  assert.equal(refusals(), 1);
  // The user's own window of that place; the reopen will show a process.
  host.plan.kind = 'process';
  s.studios.add('win', { id: 'mine', name: 'Hollow Game (placeId: 9)', placeId: 9 });
  host.addProcess({ placeId: 9 }, 600);
  const r = await s.run('win:mine', 'restart');
  assert.equal(r.ok, true, r.error);
  assert.equal(host.launches.length, 2, 'reopened through the launcher');
  assert.deepEqual(host.launches[1].spec, { placeId: 9, universeId: 9 });
  assert.equal(refusals(), 1, 'no cooldown refusal for the click');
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

test("STUDIO_USER_RESTART_ANSWER_MS: Restart answers once the window is closed; Devices lists it as restarting until the reopened window connects, or with why it didn't (Alex 2026-12-06: \"it didn't disappear\")", async () => {
  const s = await setup();
  const host = s.hosts.get('win');
  s.studios.add('win', { id: 'late', name: 'its too soon for that (placeId: 7)', placeId: 7 });
  host.addProcess({ placeId: 7 }, 600);
  // The reopened window takes a minute to connect: the click is not held for it.
  host.plan = { ...host.plan, connectAfterMs: 60_000 };
  const r = await s.run('win:late', 'restart');
  assert.equal(r.ok, true, r.error);
  assert.equal(r.message, 'Restarting its too soon for that');
  assert.deepEqual(s.launch.userActions.restarting().map((x) => [x.id, x.machine, x.name, x.error]), [['win:late', 'win', 'its too soon for that', null]]);
  // It connects: the row goes, the new window takes its place.
  const again = await s.launch.launcher.open({ machine: 'win', place_id: 7 });
  assert.equal(again.status, 'connected', again.message);
  assert.deepEqual(s.launch.userActions.restarting(), []);

  // A reopen that never connects: the row says why, Activity has the line, and it goes after STUDIO_USER_RESTART_SHOW_FAILED_MS.
  s.studios.add('win', { id: 'sim', name: 'Sim (placeId: 8)', placeId: 8 });
  host.addProcess({ placeId: 8 }, 700);
  host.plan = { ...host.plan, connectAfterMs: null };
  assert.equal((await s.run('win:sim', 'restart')).ok, true);
  // Studio never lists it: past STUDIO_LAUNCH_CONNECT_TIMEOUT_MS the launch gives up.
  for (let i = 0; i < 40 && !s.launch.userActions.restarting()[0]?.error; i++) await s.clock.sleep(STUDIO_LAUNCH_CONNECT_TIMEOUT_MS / 10);
  const failed = s.launch.userActions.restarting();
  assert.equal(failed.length, 1);
  assert.match(String(failed[0].error), /^Stopped Sim but could not open it again: /);
  assert.equal(s.mine().at(-1).message, failed[0].error);
  assert.equal(s.mine().at(-1).failed, true);
  s.clock.advance(STUDIO_USER_RESTART_SHOW_FAILED_MS + 1);
  assert.deepEqual(s.launch.userActions.restarting(), []);
});

test("STUDIO_CLOSE_MATCH_BY_LOG: Restart on a Windows PC whose Studios show no title or place (Kim's PC over SSH) finds the window by each process's own log", async () => {
  const s = await setup();
  const host = s.hosts.get('win');
  // 2026-12-06, Kim's PC: two Studios opened from the Start Page, empty command lines, no titles over SSH.
  s.studios.add('win', { id: 'late', name: 'its too soon for that', placeId: 100000000000001 });
  s.studios.add('win', { id: 'branch', name: 'Jungle Base', placeId: 100000000000002 });
  const late = host.addProcess({ pid: 18420 }, 138629);
  const branch = host.addProcess({ pid: 40212 }, 95840);

  // Without logs nothing can tell them apart: one plain line that names the action, every pid under Technical and in Activity.
  const blind = await s.run('win:late', 'restart');
  assert.equal(blind.ok, false);
  assert.equal(blind.error, "Could not restart its too soon for that: the gateway can't tell which Studio on that machine is this window");
  assert.doesNotMatch(blind.error, /close it/i, 'it never tells him to close a window he asked to restart');
  assert.match(blind.technical, /pid 18420: no place or title; pid 40212: no place or title/);
  const refused = s.activity.list().filter((e) => e.kind === 'decision' && e.constant === 'launches.STUDIO_CLOSE_EXACT_PROCESS_ONLY').at(-1);
  assert.match(refused.summary, /pid 18420: no place or title; pid 40212: no place or title/, 'the log says why');
  assert.equal(s.mine().at(-1).detail.technical, blind.technical);
  const stop = await s.run('win:late', 'stop');
  assert.equal(stop.error, "Could not stop its too soon for that: the gateway can't tell which Studio on that machine is this window");
  assert.equal(host.stops.length, 0);

  // Each process's own log names the place it opened: the right one ends (reopening is the test above's).
  host.logPlaces = [
    { pid: late, log: '0.749.0.7491426_20261204T115110Z_Studio_3165C_last.log', placeId: 100000000000001, file: null },
    { pid: branch, log: '0.749.0.7491426_20261204T234419Z_Studio_E613E_last.log', placeId: 100000000000002, file: null },
  ];
  const r = await s.run('win:late', 'restart');
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(host.stops.map((x) => x.pid), [late], "only that window's Studio, never Jungle Base");
  assert.ok(host.processes.has(branch));
  assert.equal(r.message, 'Restarting its too soon for that');
  assert.match(s.activity.list().filter((e) => e.type === 'close-studio').at(-1).message, /closed pid 18420 \(place 100000000000001\)/);
});

test('STUDIO_CLOSE_MATCH_BY_LOG: a log read that fails is named in the reason; two processes on one place are still refused', async () => {
  const s = await setup();
  const host = s.hosts.get('win');
  s.studios.add('win', { id: 'late', name: 'its too soon for that', placeId: 77 });
  host.addProcess({ pid: 1 }, 60);
  host.addProcess({ pid: 2 }, 50);
  host.failures.studioLogPlaces = new Error('ssh: connect timed out');
  const failed = await s.run('win:late', 'stop');
  assert.match(failed.technical, /its Studio logs could not be read \(ssh: connect timed out\)/);
  delete host.failures.studioLogPlaces;
  host.logPlaces = [{ pid: 1, log: 'a', placeId: 77, file: null }, { pid: 2, log: 'b', placeId: 77, file: null }];
  const two = await s.run('win:late', 'stop');
  assert.equal(two.ok, false);
  assert.match(two.technical, /2 Studio processes on that machine show this window's place/);
  assert.equal(host.stops.length, 0);
});

test("Restart on Kim's PC: a window listed by name alone reopens the place it reported (the place Devices shows), and Jungle Base the same way", async () => {
  const s = await setup();
  const host = s.hosts.get('win');
  // 3.0.184, 2026-12-06: "Could not restart its too soon for that: the gateway does not know which place or file it has open".
  s.studios.add('win', { id: 'late', name: 'its too soon for that', placeId: 100000000000001, listedWithoutPlaceId: true });
  s.studios.add('win', { id: 'branch', name: 'Jungle Base', placeId: 100000000000002, listedWithoutPlaceId: true });
  const late = host.addProcess({ pid: 18420 }, 138629);
  const branch = host.addProcess({ pid: 40212 }, 95840);
  host.logPlaces = [
    { pid: late, log: 'a_20261204T115110Z_Studio_3165C_last.log', placeId: 100000000000001, file: null },
    { pid: branch, log: 'b_20261204T234419Z_Studio_E613E_last.log', placeId: 100000000000002, file: null },
  ];
  assert.deepEqual((await s.launch.userActions.check('win:late')).restart, { off: null }, 'Restart is offered');
  const opens = [];
  const open = s.launch.launcher.open;
  s.launch.launcher.open = (args, o = {}) => { opens.push(o.byUser === true); return open(args, o); };
  const r = await s.run('win:late', 'restart');
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(host.stops.map((x) => x.pid), [late]);
  assert.deepEqual(host.launches.at(-1).spec, { placeId: 100000000000001, universeId: 100000000000001 }, 'the same place, on the same machine');
  const b = await s.run('win:branch', 'restart');
  assert.equal(b.ok, true, b.error);
  assert.deepEqual(host.stops.map((x) => x.pid), [late, branch]);
  // The click is answered once the window is closed (STUDIO_USER_RESTART_ANSWER_MS), before the launch gap after the
  // first reopen ends; the reopen follows.
  for (const by = Date.now() + 60_000; host.launches.length < 2 && Date.now() < by;) await new Promise((r) => setImmediate(r));
  assert.deepEqual(host.launches.at(-1).spec, { placeId: 100000000000002, universeId: 100000000000002 });
  // Restarted by Alex, they stay the user's own windows: never "opened by an agent".
  assert.deepEqual(opens, [true, true], "both reopened as the user's (byUser)");
});

test('STUDIO_USER_RESTART_START_PAGE: Restart on a window whose place is unknown closes it and opens Studio on its Start Page', async () => {
  // The window panel's process (the studios feature) is how Close finds it: nothing it shows names a place.
  const s = await setup({}, { processOf: async (id) => (id === 'win:blank' ? { pid: 33260 } : { problem: 'no' }) });
  s.studios.add('win', { id: 'blank', name: 'Untitled' });
  s.hosts.get('win').addProcess({ pid: 33260 }, 600);
  // Restart is offered there; the confirm says Studio comes back on its Start Page.
  assert.deepEqual((await s.launch.userActions.check('win:blank')).restart, { off: null, startPage: true });
  const r = await s.run('win:blank', 'restart');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.message, 'Closed Untitled; Studio is opening on its Start Page');
  const host = s.hosts.get('win');
  for (const by = Date.now() + 60_000; host.launches.length < 1 && Date.now() < by;) await new Promise((r) => setImmediate(r));
  assert.deepEqual(host.launches.at(-1).spec, { startPage: true });
  assert.equal(host.launches.length, 1);
  assert.ok(!host.processes.has(33260), 'the window closed first');
});

test('Restart and Publish read the place the window\'s process shows when Studio cannot be asked (processPlaceOf)', async () => {
  // As the gateway wires both: the window panel's process, and what that process shows (its log here).
  const s = await setup({}, {
    processPlaceOf: async (id) => (id === 'win:fromlog' ? { placeId: 5023, file: null } : id === 'win:file' ? { placeId: null, file: 'C:/Games/A.rbxl' } : null),
    processOf: async (id) => (id === 'win:fromlog' ? { pid: 41 } : { problem: 'no' }),
  });
  s.studios.add('win', { id: 'fromlog', name: 'Untitled Place' });
  s.studios.add('win', { id: 'file', name: 'A' });
  s.hosts.get('win').addProcess({ pid: 41 }, 600);
  assert.deepEqual((await s.launch.userActions.check('win:fromlog')).restart, { off: null });
  assert.deepEqual((await s.launch.userActions.check('win:file')).restart, { off: null });
  const r = await s.run('win:fromlog', 'restart');
  assert.equal(r.ok, true, JSON.stringify(r));
  const host = s.hosts.get('win');
  for (const by = Date.now() + 60_000; host.launches.length < 1 && Date.now() < by;) await new Promise((r) => setImmediate(r));
  assert.equal(host.launches.at(-1).spec.placeId, 5023, 'the place its process showed is reopened, not the Start Page');
});

test('a button on a window that has just closed says so plainly (QA 2026-12-06: "does not know which place")', async () => {
  const s = await setup();
  s.studios.add('win', { id: 'mine', name: 'Hollow Game (placeId: 5)', placeId: 5 });
  for (const action of ['restart', 'save', 'stop', 'publish']) {
    const r = await s.run('win:gone', action);
    assert.deepEqual(r, { ok: false, error: 'That window has already closed' }, action);
  }
  assert.deepEqual(s.mine(), [], 'nothing was done, so nothing is recorded as the user\'s');
  assert.equal((await s.run('win:mine', 'save')).ok, true, 'an open window still saves');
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
