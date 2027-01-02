// open_place (src/features/launch): never opens a place twice, spaces launches
// on a machine, cools down after a launch that never connected, opens only
// where agents may, and persists its launches: one a restart left unfinished is
// watched by the next gateway process (STUDIO_LAUNCH_RESUME_AFTER_RESTART).
// Everything runs on the fake world (src/machines/placeHostFake.js): no
// processes, no Studio, virtual time.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { createStudioAccess } from '../src/features/launch/studios.js';
import { createFeature as createSignIn } from '../src/features/signIn/index.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { STUDIO_LAUNCH_CONNECT_TIMEOUT_MS, STUDIO_LAUNCH_START_PAGE_FAIL_MS } from '../src/constants/launches.js';

const GAP = 15000;
const COOLDOWN = 600000;

async function setup(o = {}) {
  const w = await createFakeWorld(o);
  w.router.mode = o.mode ?? 'full'; // these tests are about what the gateway does in full mode; observe mode: test/testcopies-sweep.test.mjs
  const signIn = createSignIn({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost } });
  /** A launch feature on this world: the first, and the one a restarted gateway makes on the same files. */
  const make = () => createLaunch({
    ...w, now: w.clock.now,
    deps: { placeHost: w.placeHost, studios: w.studios, signIn: signIn.watch, sleep: w.clock.sleep, findUniverse: async (id) => id * 10, ...(typeof o.deps === 'function' ? o.deps(w) : o.deps) },
  });
  const launch = make();
  const open = async (args) => (await launch.tools.find((t) => t.name === 'open_place').handler(args)).structuredContent;
  return { ...w, launch, open, make };
}

const FILE = 'C:\\Games\\Hollow.rbxl';

test('opens a file in the background, answers connected, and a second call never launches again, at the same moment or later', async () => {
  const s = await setup();
  s.hosts.get('win').files.set(FILE, Buffer.from('x'));
  const [first, twin] = await Promise.all([s.open({ machine: 'win', file: FILE }), s.open({ machine: 'win', file: FILE })]);
  assert.equal(first.status, 'connected', first.message);
  assert.equal(twin.target_studio_id, first.target_studio_id);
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

/** Three machines: the hub someone works on, closed to agents' places, and two others. now: what is known of each (machineNow). */
async function fleet(now = {}, o = {}) {
  const known = { connected: true, person: false, freeBytes: 32 * 1024 ** 3, taken: 0 };
  const s = await setup({
    machines: [{ id: 'win' }, { id: 'agent', os: 'mac', remote: true }, { id: 'igloo', remote: true }],
    values: { machines: { win: { 'machines.mode': 'developer', 'studio.launch.agentsMayOpen': false }, agent: { 'machines.mode': 'playtest' }, igloo: { 'machines.mode': 'developer' } } },
    deps: { machineNow: (id) => ({ ...known, ...(id === 'win' ? { person: true } : {}), ...now[id] }) }, ...o,
  });
  return { ...s, opened: () => ['win', 'agent', 'igloo'].filter((id) => s.hosts.get(id).launches.length) };
}

test('open_place without a machine opens where nobody works, hands back a place that is already open, and never turns to a PC in use (the user 2027-01-01)', async () => {
  const s = await fleet();
  const r = await s.open({ place_id: 7 });
  assert.deepEqual([r.status, r.machine], ['connected', 'agent'], r.message);
  const again = await s.open({ place_id: 7 });
  assert.equal(again.target_studio_id, r.target_studio_id, 'the same window, not a second one');
  assert.deepEqual(s.opened(), ['agent']);
  // Someone sits down there: the next place goes to the other one.
  const two = await fleet({ agent: { person: true } });
  assert.equal((await two.open({ place_id: 7 })).machine, 'igloo');
  // Nobody is free: it says so and opens nothing, above all not on the hub.
  const none = await fleet({ agent: { taken: 9 }, igloo: { person: true } });
  const busy = await none.open({ place_id: 7, wait_seconds: 20 });
  assert.deepEqual([busy.ok, busy.status], [false, 'busy']);
  assert.match(busy.message, /'agent': 9 of 3 in use; 'igloo': someone is using it/);
  assert.deepEqual(none.opened(), []);
});

test('open_place waits for a machine to get free, and two calls at once do not take the same last room', async () => {
  const igloo = { person: true };
  const s = await fleet({ agent: { connected: false }, igloo });
  const waiting = s.open({ place_id: 7 });
  setImmediate(() => { igloo.person = false; });
  assert.equal((await waiting).machine, 'igloo');
  const tight = await fleet({ agent: { freeBytes: 8 * 1024 ** 3 }, igloo: { freeBytes: 8 * 1024 ** 3 } });
  const both = await Promise.all([tight.open({ place_id: 7 }), tight.open({ place_id: 8 })]);
  assert.deepEqual(both.map((r) => r.machine).sort(), ['agent', 'igloo']);
});

test('a PC that is off for agents, or that someone uses, opens a place only with the user\'s own words; the user\'s clicks and test copies are never held', async () => {
  const s = await fleet({ igloo: { person: true } });
  for (const machine of ['win', 'igloo']) {
    const held = await s.open({ machine, place_id: 7 });
    assert.equal(held.status, 'refused');
    assert.match(held.message, /Leave out machine/);
    assert.doesNotMatch(held.message, /\{|\}/, 'every placeholder filled');
  }
  assert.deepEqual(s.opened(), []);
  assert.equal((await s.open({ machine: 'win', place_id: 7, user_asked: 'open it on my PC' })).status, 'connected');
  assert.ok(s.activity.list().some((e) => /because the user asked, the agent says: "open it on my PC"/.test(e.message)), 'Activity has the words');
  assert.equal((await s.open({ machine: 'win', place_id: 7 })).status, 'connected', 'open already: nothing new opens');
  assert.equal((await s.launch.launcher.open({ machine: 'win', place_id: 8 }, { byUser: true, userClick: true })).status, 'connected');
  assert.equal((await s.launch.launcher.open({ machine: 'win', place_id: 9 }, { testCopy: true })).status, 'connected');
  s.rules.useValues({ machines: { win: { 'machines.mode': 'off' } } });
  assert.match((await s.open({ machine: 'win', place_id: 10, user_asked: 'open it on my PC' })).message, /is in Off mode/);
});

test('a place closed to agents on one machine is not opened on another by itself', async () => {
  const s = await fleet();
  s.rules.useValues({ machines: { win: { 'studio.launch.agentsMayOpen': false, 'studio.launch.placesAgentsCantOpen': ['7'] } } });
  assert.match((await s.open({ place_id: 7 })).message, /Places agents can't open list/);
  assert.deepEqual(s.opened(), []);
});

test('a file on the hub is sent to the machine that was picked, once per version, and the answer says it is a copy', async () => {
  const s = await fleet();
  const file = path.join(s.dataDir, 'My Bench (r4).rbxl');
  fs.writeFileSync(file, 'one');
  const r = await s.open({ file });
  assert.deepEqual([r.status, r.machine], ['connected', 'agent'], r.message);
  assert.match(r.note, /copy of .*My Bench \(r4\)\.rbxl on 'agent'\. Saving there does not change your file/);
  const sent = s.hosts.get('agent').launches[0].spec.file;
  assert.match(sent, /rag-open-my-bench-r4-[0-9a-f]{12}\.rbxl$/);
  assert.equal(String(s.hosts.get('agent').files.get(sent)), 'one');
  assert.equal((await s.open({ file: file.replace(/\\/g, '/') })).target_studio_id, r.target_studio_id);
  assert.match((await s.open({ file: path.join(s.dataDir, 'gone.rbxl') })).message, /There is no file at/);
  assert.equal(s.hosts.get('agent').launches.length, 1);
});

test('a one-PC install opens places on that PC, whoever is at it', async () => {
  const s = await setup({ machines: [{ id: 'win' }], deps: { machineNow: () => ({ connected: true, person: true, overloaded: true, freeBytes: 1, taken: 3 }) } });
  assert.deepEqual([(await s.open({ place_id: 7 })).machine, (await s.open({ machine: 'win', place_id: 8 })).status], ['win', 'connected']);
});

test('launches are persisted: a restarted launcher still knows the windows it opened and keeps the gap', async () => {
  const s = await setup();
  const r = await s.open({ machine: 'win', place_id: 11 });
  s.launch.stop();
  const again = s.make();
  const opened = again.launcher.openedAs(r.target_studio_id);
  assert.equal(opened.launched, true);
  assert.equal(opened.machine, 'win');
  const t0 = s.clock.now();
  await (await again.tools.find((t) => t.name === 'open_place').handler({ machine: 'win', place_id: 12 }));
  const second = s.hosts.get('win').launches[1].at;
  assert.ok(second - s.hosts.get('win').launches[0].at >= GAP, 'the gap holds across a restart');
  assert.ok(second >= t0);
});

/** Opens a test copy on agent and stops the launcher while the window is still starting, as a deploy does. */
async function startThenRestart(s) {
  const copy = `${s.hosts.get('agent').placesDir}/harbor-20261205-094733.v3.rbxl`;
  s.hosts.get('agent').files.set(copy, Buffer.from('x'));
  const first = s.launch;
  const r = await first.launcher.open({ machine: 'agent', file: copy, wait_seconds: 0 }, { testCopy: true });
  assert.equal(r.status, 'starting', r.message);
  first.launcher.drain();
  first.stop();
  return { copy, next: s.make() };
}

test('a window still starting at a restart is adopted by the next process, and a caller coming back gets it with no second launch', async () => {
  const s = await setup({ plan: { connectAfterMs: 60_000 } });
  const { copy, next } = await startThenRestart(s);
  await s.clock.sleep(90_000);
  const listed = (await s.studios.listOn('agent'))[0];
  assert.ok(listed, 'the window connected while nobody watched it');
  assert.equal(next.launcher.openedAs(listed.target_studio_id), null, 'unidentified until it is picked up');

  assert.deepEqual(next.launcher.resumeLeftover((m) => m === 'agent').length, 1);
  assert.deepEqual(next.launcher.resumeLeftover(), [], 'picked up once');
  await s.clock.sleep(10_000);
  const opened = next.launcher.openedAs(listed.target_studio_id);
  assert.equal(opened?.outcome, 'connected');
  assert.equal(opened?.testCopy, true);
  assert.equal(next.launcher.stateOf('agent', copy)?.outcome, 'connected');
  const back = await next.launcher.open({ machine: 'agent', file: copy, wait_seconds: 120 }, { testCopy: true });
  assert.deepEqual([back.status, back.target_studio_id], ['connected', listed.target_studio_id], back.message);
  assert.equal(s.hosts.get('agent').launches.length, 1);
});

test('a test copy that never connects after the restart is closed and its file deleted', async () => {
  const s = await setup({ plan: { connectAfterMs: null } });
  const { copy, next } = await startThenRestart(s);
  assert.equal(s.hosts.get('agent').processes.size, 1);
  assert.deepEqual(next.launcher.resumeLeftover((m) => m !== 'agent'), [], 'not before its machine is ready');
  assert.equal(next.launcher.resumeLeftover().length, 1);
  await s.clock.sleep(STUDIO_LAUNCH_CONNECT_TIMEOUT_MS + 10_000);
  assert.equal(s.hosts.get('agent').processes.size, 0, 'the abandoned copy is closed');
  assert.equal(s.hosts.get('agent').files.has(copy), false, 'and its file deleted');
  assert.ok(s.decisions().some((d) => d.constant === 'testCopies.TEST_COPIES_CLOSE_ABANDONED'));
  assert.notEqual(next.launcher.stateOf('agent', copy)?.outcome, 'starting', 'its slot is no longer held');
});

test('a place Alex opens from Projects is his own Studio (openedAs launched: false), with the same gap and never-twice', async () => {
  const s = await setup();
  const mine = await s.launch.launcher.open({ machine: 'win', place_id: 7 }, { byUser: true });
  assert.equal(mine.status, 'connected', mine.message);
  assert.equal(s.hosts.get('win').launches.length, 1);
  const opened = s.launch.launcher.openedAs(mine.target_studio_id);
  assert.deepEqual([opened.launched, opened.byUser], [false, true], 'agents treat it as the user\'s own Studio');
  // An agent's open_place finds it open: no second window.
  const agent = await s.open({ machine: 'win', place_id: 7 });
  assert.equal(agent.target_studio_id, mine.target_studio_id);
  assert.equal(s.hosts.get('win').launches.length, 1);
  // close_studio refuses it for agents, as any window the gateway did not open.
  const closed = (await s.launch.tools.find((t) => t.name === 'close_studio').handler({ target_studio_id: mine.target_studio_id })).structuredContent;
  assert.equal(closed.ok, false);
  assert.equal(closed.reason, 'not_opened_by_gateway');
});

test('a launch that never connected is not repeated until the cooldown passes', async () => {
  const s = await setup({ plan: { kind: 'none' } });
  const failed = await s.open({ machine: 'agent', place_id: 5 });
  assert.equal(failed.status, 'failed');
  assert.match(failed.message, /do not retry/);
  const refused = await s.open({ machine: 'agent', place_id: 5 });
  assert.equal(refused.status, 'refused');
  assert.match(refused.message, /\(rule: Wait before reopening a place that never connected\)$/);
  assert.equal(s.hosts.get('agent').launches.length, 1);
  s.clock.advance(COOLDOWN);
  s.hosts.get('agent').plan.kind = 'process';
  assert.equal((await s.open({ machine: 'agent', place_id: 5 })).status, 'connected');
});

test('STUDIO_LAUNCH_START_PAGE_FAIL_MS: a copy whose Studio came up on its Start Page fails within a minute and is closed, never left to pile up (2026-12-06)', async () => {
  const s = await setup({ plan: { connectAfterMs: null }, deps: (/** @type {*} */ w) => ({ startPageOf: async (/** @type {string} */ machine, /** @type {number} */ since) => (w.clock.now() - since >= STUDIO_LAUNCH_START_PAGE_FAIL_MS ? `${machine}:startpage` : null) }) });
  const host = s.hosts.get('agent');
  const copy = `${host.placesDir}/harbor-20261205-120000.v3.rbxl`;
  host.files.set(copy, Buffer.from('x'));
  const t0 = s.clock.now();
  const r = await s.open({ machine: 'agent', file: copy });
  assert.deepEqual([r.status, r.start_page], ['failed', true], r.message);
  assert.match(r.message, /The gateway closed that window/);
  assert.ok(s.clock.now() - t0 < 2 * STUDIO_LAUNCH_START_PAGE_FAIL_MS, `failed after ${s.clock.now() - t0} ms`);
  assert.deepEqual([host.processes.size, host.files.has(copy)], [0, false]);
});

test('a machine that lists no tools and answers its Studio list with an error has no Studio open; with tools listed the error stands (2026-12-25)', async () => {
  const backend = { tools: /** @type {*[]} */ ([]), call: async () => ({ content: [{ type: 'text', text: 'Unable to reach Roblox Studio right now.' }], isError: true }) };
  const studios = createStudioAccess({ router: /** @type {*} */ ({ backends: new Map([['home', backend]]) }), rules: createRegistry() });
  assert.deepEqual(await studios.listOn('home'), []);
  backend.tools = [{ name: 'execute_luau' }];
  await assert.rejects(studios.listOn('home'), /Unable to reach Roblox Studio/);
});
