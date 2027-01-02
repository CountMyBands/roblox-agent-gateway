// open_place (src/features/launch): never opens a place twice, spaces launches
// on a machine, cools down after a launch that never connected, refuses a
// signed-out machine, persists its launches. Everything runs on the fake
// world (src/machines/placeHostFake.js): no processes, no Studio, virtual time.
import './temp.mjs';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { createFeature as createSignIn } from '../src/features/signIn/index.js';
import { faultOf } from '../src/core/fault.js';
import { STUDIO_LAUNCH_CONNECT_TIMEOUT_MS, STUDIO_LAUNCH_IDENTIFY_TIMEOUT_MS, STUDIO_LAUNCH_START_PAGE_CLOSE_WITHIN_MS, STUDIO_LAUNCH_START_PAGE_FAIL_MS } from '../src/constants/launches.js';

const GAP = 15000;
const COOLDOWN = 600000;
const MINUTE = 60_000;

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

test('two calls at once for one place make one launch', async () => {
  const s = await setup({ plan: { connectAfterMs: 20000 } });
  const [a, b] = await Promise.all([s.open({ machine: 'agent', place_id: 7 }), s.open({ machine: 'agent', place_id: 7 })]);
  assert.equal(a.status, 'connected');
  assert.equal(b.target_studio_id, a.target_studio_id);
  assert.equal(s.hosts.get('agent').launches.length, 1);
  assert.deepEqual(s.hosts.get('agent').launches[0].spec, { placeId: 7, universeId: 70 });
  assert.deepEqual(s.universes, [7], 'the universe is looked up once');
});

test('a place already running without MCP is watched, not launched, and ends open_without_mcp', async () => {
  const s = await setup();
  s.hosts.get('win').addProcess({ placeId: 42 }, 30);
  const r = await s.open({ machine: 'win', place_id: 42, wait_seconds: 0 });
  assert.equal(r.status, 'starting');
  assert.match(r.message, /never opens a second window/);
  assert.ok(s.decisions().some((d) => d.constant === 'launches.STUDIO_LAUNCH_NEVER_OPEN_TWICE' && d.action === 'skip'));
  s.clock.advance(STUDIO_LAUNCH_CONNECT_TIMEOUT_MS);
  const later = await s.open({ machine: 'win', place_id: 42 });
  assert.equal(later.status, 'open_without_mcp');
  assert.equal(later.ok, false);
  assert.match(later.message, /not connected to Studio MCP/);
  assert.equal(s.hosts.get('win').launches.length, 0);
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

test('onLaunched comes once the launch is done, after the gap, before the wait for the connection (run_playtest frees its open chain there)', async () => {
  const s = await setup({ plan: { connectAfterMs: 20000 } });
  const t0 = s.clock.now();
  /** @type {number[]} */
  const at = [];
  const both = await Promise.all([1, 2].map((id) => s.launch.launcher.open({ machine: 'agent', place_id: id }, { testCopy: true, onLaunched: () => at.push(s.clock.now() - t0) })));
  for (const r of both) assert.equal(r.status, 'connected', r.message);
  const launches = s.hosts.get('agent').launches.map((l) => l.at - t0);
  assert.equal(at.length, 2, 'once per call');
  assert.ok(at[1] - at[0] >= GAP, 'the second came after the gap');
  for (let i = 0; i < 2; i++) assert.ok(at[i] >= launches[i] && at[i] < launches[i] + 20000, `launch ${i}: onLaunched at ${at[i]} ms, launched at ${launches[i]} ms, connected 20 s later`);
  // A place already open launches nothing; onLaunched still comes, at once.
  let again = 0;
  await s.launch.launcher.open({ machine: 'agent', place_id: 1 }, { onLaunched: () => { again++; } });
  assert.equal(again, 1);
});

test('the gap is per machine: 0 on one machine means no wait there', async () => {
  const s = await setup({ values: { machines: { win: { 'studio.launch.gapMs': 0 } } } });
  const t0 = s.clock.now();
  await s.open({ machine: 'win', place_id: 1 });
  await s.open({ machine: 'win', place_id: 2 });
  const [a, b] = s.hosts.get('win').launches.map((l) => l.at - t0);
  assert.ok(b - a < GAP);
});

test('a launch that never showed a process fails, and is not relaunched until the cooldown passes', async () => {
  const s = await setup({ plan: { kind: 'none' } });
  const r = await s.open({ machine: 'agent', place_id: 5 });
  assert.equal(r.status, 'failed');
  assert.match(r.message, new RegExp(`no new Studio process appeared within ${STUDIO_LAUNCH_IDENTIFY_TIMEOUT_MS / 1000}s`));
  assert.match(r.message, /do not retry/);
  const refused = await s.open({ machine: 'agent', place_id: 5 });
  assert.equal(refused.status, 'refused');
  assert.match(refused.message, /never connected \(failed: [^)]*no new Studio process appeared[^)]*\)\. It will not launch it again for another \d+s/, 'P24: v2 says why: (outcome: message)');
  assert.match(refused.message, /\(rule: Wait before reopening a place that never connected\)$/);
  assert.equal(s.decisions().at(-1).rule, 'studio.launch.relaunchCooldownMinutes');
  s.clock.advance(COOLDOWN);
  s.hosts.get('agent').plan.kind = 'process';
  const ok = await s.open({ machine: 'agent', place_id: 5 });
  assert.equal(ok.status, 'connected');
});

test('a refusal by the relaunch cooldown carries the fault of the launch that failed, else its own (a setting: the user)', async () => {
  // As History records each answer (faultOf over the tool result).
  const call = async (s, args) => s.launch.tools.find((t) => t.name === 'open_place').handler(args);
  for (const [plan, fault] of [[{ kind: 'none' }, 'gateway'], [{ connectAfterMs: null, exitAfterMs: 5000 }, 'roblox'], [{ loginDialog: true }, 'user']]) {
    const s = await setup({ plan });
    const failed = await call(s, { machine: 'agent', place_id: 5 });
    assert.equal(failed.structuredContent.status, 'failed', JSON.stringify(plan));
    if (plan.loginDialog) s.hosts.get('agent').logSignIn('success');
    s.hosts.get('agent').processes.clear();
    s.clock.advance(MINUTE);
    const refused = await call(s, { machine: 'agent', place_id: 5 });
    assert.equal(refused.structuredContent.status, 'refused', refused.structuredContent.message);
    assert.equal(s.decisions().at(-1).rule, 'studio.launch.relaunchCooldownMinutes');
    assert.equal(faultOf(failed), fault, JSON.stringify(plan));
    assert.equal(faultOf(refused), fault, `the same as the launch that failed: ${JSON.stringify(plan)}`);
  }
  // Nothing says why it failed (a record without its message): the refusal's own fault, the setting's.
  const s = await setup({ plan: { kind: 'none' } });
  await call(s, { machine: 'agent', place_id: 5 });
  s.launch.stop();
  const file = path.join(s.dataDir, 'launches.json');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/"message":\s*"[^"]*"/g, '"message": null'));
  const again = createLaunch({ ...s, now: s.clock.now, deps: { placeHost: s.placeHost, studios: s.studios, sleep: s.clock.sleep, findUniverse: async (id) => id } });
  const refused = await call({ launch: again }, { machine: 'agent', place_id: 5 });
  assert.match(refused.structuredContent.message, /never connected \(failed\)/);
  assert.equal(faultOf(refused), 'user');
});

test('studio.launch.relaunchCooldownMinutes is read on each launch, per machine: 2 min there holds agents 2 min; 0 lets them retry at once (the user, 2026-12-08)', async () => {
  const s = await setup({ plan: { kind: 'none' }, values: { machines: { agent: { 'studio.launch.relaunchCooldownMinutes': 2 } } } });
  assert.equal((await s.open({ machine: 'agent', place_id: 5 })).status, 'failed');
  const held = await s.open({ machine: 'agent', place_id: 5 });
  assert.equal(held.status, 'refused');
  assert.match(held.message, /It will not launch it again for another (\d+)s/);
  assert.ok(Number(/another (\d+)s/.exec(held.message)?.[1]) <= 120, held.message);
  s.clock.advance(2 * 60_000);
  assert.equal((await s.open({ machine: 'agent', place_id: 5 })).status, 'failed', 'launched again after 2 min, not 10');
  assert.equal(s.hosts.get('agent').launches.length, 2);
  // 0: no cooldown at all.
  s.rules.useValues({ machines: { agent: { 'studio.launch.relaunchCooldownMinutes': 0 } } });
  assert.equal((await s.open({ machine: 'agent', place_id: 5 })).status, 'failed');
  assert.equal(s.hosts.get('agent').launches.length, 3);
  // Other machines keep the All machines value (10 min).
  assert.equal((await s.open({ machine: 'win', place_id: 6 })).status, 'failed');
  assert.equal((await s.open({ machine: 'win', place_id: 6 })).status, 'refused');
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

test('STUDIO_LAUNCH_MATCH_UNTITLED_BY_PID: a file launch whose window Studio MCP lists by its id alone connects by its process; an untitled window of another process is never taken (home, 2026-12-07)', async () => {
  /** @type {*} */
  let world = null;
  const asked = [];
  const processOf = async (/** @type {string} */ fullId) => {
    asked.push(fullId);
    const [machine, id] = fullId.split(':');
    const pid = world.hosts.get(machine).windowPids.get(id);
    return pid ? { pid } : id === 'theirs' ? { pid: 4242 } : { problem: 'no Studio process matches it' };
  };
  const s = await setup({ plan: { connectAfterMs: 5000, untitled: true, windowId: 'ours' }, deps: { processOf } });
  world = s;
  s.hosts.get('win').files.set(FILE, Buffer.from('x'));
  // Someone else's Studio, also listed with no title yet.
  s.studios.add('win', { id: 'theirs', name: 'theirs' });
  const r = await s.open({ machine: 'win', file: FILE });
  assert.equal(r.status, 'connected', r.message);
  assert.equal(r.target_studio_id, 'win:ours');
  const d = s.decisions().find((x) => x.constant === 'launches.STUDIO_LAUNCH_MATCH_UNTITLED_BY_PID');
  assert.ok(d, 'the match is a decision naming the constant');
  assert.equal(d.studio, 'win:ours');
  assert.ok(asked.includes('win:theirs'), 'the other untitled window was asked about, and not taken');
  assert.equal(s.launch.launcher.openedAs('win:ours')?.launched, true);
});

test('STUDIO_LAUNCH_MATCH_UNTITLED_BY_PID: an untitled window whose process is not the launch\'s never connects it', async () => {
  const s = await setup({ plan: { connectAfterMs: 5000, untitled: true }, deps: { processOf: async () => ({ pid: 4242 }) } });
  s.hosts.get('win').files.set(FILE, Buffer.from('x'));
  const r = await s.open({ machine: 'win', file: FILE, wait_seconds: 30 });
  assert.equal(r.status, 'starting');
  s.clock.advance(STUDIO_LAUNCH_CONNECT_TIMEOUT_MS);
  const later = await s.open({ machine: 'win', file: FILE });
  assert.notEqual(later.status, 'connected');
  const failed = s.decisions().find((x) => /not listed in MCP/.test(String(x.summary ?? '')));
  assert.match(String(failed?.summary ?? ''), /Studio MCP listed untitled windows there whose process was not this launch's \(pid \d+\): win:\S+ \(pid 4242\)/, 'the timeout says what each untitled window read as');
});

test('STUDIO_LAUNCH_MATCH_UNTITLED_BY_PID: a window first read as another process is asked again, and connects once it reads as the launch\'s (home, 2026-12-07)', async () => {
  /** @type {*} */
  let world = null;
  let answers = 0;
  const processOf = async (/** @type {string} */ fullId) => {
    answers += 1;
    const [machine, id] = fullId.split(':');
    // The machine's process list lags the window: the first answers name an older Studio.
    return answers < 3 ? { pid: 4242 } : { pid: world.hosts.get(machine).windowPids.get(id) };
  };
  const s = await setup({ plan: { connectAfterMs: 5000, untitled: true, windowId: 'late' }, deps: { processOf } });
  world = s;
  s.hosts.get('win').files.set(FILE, Buffer.from('x'));
  const r = await s.open({ machine: 'win', file: FILE });
  assert.equal(r.status, 'connected', r.message);
  assert.equal(r.target_studio_id, 'win:late');
  assert.ok(answers >= 3);
});

test('a window that closes before connecting fails; a window close_studio ended may reopen at once', async () => {
  const s = await setup({ plan: { connectAfterMs: null, exitAfterMs: 5000 } });
  const r = await s.open({ machine: 'win', place_id: 9 });
  assert.equal(r.status, 'failed');
  assert.match(r.message, /closed before its MCP connection came up/);
  // Mark the newest record closed, as close_studio does: no cooldown.
  s.hosts.get('win').plan = { ...s.hosts.get('win').plan, connectAfterMs: 0, exitAfterMs: null };
  s.clock.advance(COOLDOWN);
  const ok = await s.open({ machine: 'win', place_id: 9 });
  assert.equal(ok.status, 'connected');
  s.launch.launcher.markClosed(ok.target_studio_id);
  s.studios.remove(ok.target_studio_id);
  for (const pid of s.hosts.get('win').processes.keys()) s.hosts.get('win').processes.delete(pid);
  const reopened = await s.open({ machine: 'win', place_id: 9 });
  assert.equal(reopened.status, 'connected');
  assert.notEqual(reopened.target_studio_id, ok.target_studio_id, 'the closed window is never handed back');
});

test('a signed-out machine is refused before anything launches (signIn.refuseLaunches)', async () => {
  const s = await setup();
  s.hosts.get('agent').logSignIn('dialog');
  const r = await s.open({ machine: 'agent', place_id: 3 });
  assert.equal(r.status, 'refused');
  assert.equal(r.signed_out, true);
  assert.match(r.message, /^Studio on agent is signed out: sign in\. Nothing was launched/);
  assert.match(r.message, /agent label/);
  assert.equal(s.hosts.get('agent').launches.length, 0);
});

test('a launch that lands on the login dialog fails within seconds and its test copy is closed', async () => {
  const s = await setup({ plan: { loginDialog: true, connectAfterMs: null } });
  const copy = `${s.hosts.get('agent').placesDir}/harbor-20261204-120000.v3.rbxl`;
  s.hosts.get('agent').files.set(copy, Buffer.from('x'));
  const t0 = s.clock.now();
  const r = await s.open({ machine: 'agent', file: copy });
  assert.equal(r.status, 'failed');
  assert.equal(r.signed_out, true);
  assert.match(r.message, /opened 'harbor-20261204-120000\.v3\.rbxl' on its login dialog/);
  assert.match(r.message, /The gateway closed that window/);
  assert.ok(s.clock.now() - t0 < STUDIO_LAUNCH_CONNECT_TIMEOUT_MS, 'did not wait out the connect timeout');
  assert.equal(s.hosts.get('agent').processes.size, 0);
  assert.equal(s.hosts.get('agent').files.has(copy), false, 'the copy file is deleted');
  assert.ok(s.decisions().some((d) => d.constant === 'testCopies.TEST_COPIES_CLOSE_ABANDONED'));
});

test('bad arguments are refused naming the constant, before any machine is touched', async () => {
  const s = await setup();
  for (const [args, re] of [
    [{}, /exactly one of place_id/],
    [{ machine: 'win' }, /exactly one of place_id/],
    [{ machine: 'win', place_id: 1, file: FILE }, /exactly one of place_id/],
    [{ machine: 'win', place_id: -3 }, /positive integer/],
    [{ machine: 'win', file: 'Hollow.rbxl' }, /absolute path/],
    [{ machine: 'win', file: 'C:\\x\\Hollow.exe' }, /ending in \.rbxl or \.rbxlx/],
    [{ machine: 'win', file: 'C:\\x\\"; calc".rbxl' }, /characters a path cannot/],
  ]) {
    const r = await s.open(args);
    assert.equal(r.status, 'refused', JSON.stringify(args));
    assert.match(r.message, re);
    assert.match(r.message, /fixed in code: launches\.STUDIO_LAUNCH_VALIDATE_ARGS/);
  }
  const missing = await s.open({ machine: 'win', file: 'C:\\nowhere\\Gone.rbxl' });
  assert.match(missing.message, /There is no file at/);
  assert.equal(s.hosts.get('win').launches.length, 0);
});

test("an unknown place and a turned-off machine are refused; a machine's open_place switch does not stop the gateway's own launches", async () => {
  // The router refuses agents' open_place there (test/router.test.mjs); the launcher itself, as the gateway's relaunches use it, still opens.
  const s = await setup({ values: { machines: { agent: { 'tools.disabled': ['open_place', 'open_test_copy'] } } } });
  const none = await s.open({ machine: 'win', place_id: 404 });
  assert.match(none.message, /Roblox has no place 404/);
  const own = await s.open({ machine: 'agent', place_id: 1 });
  assert.equal(own.status, 'connected', own.message);
  const unknown = await s.open({ machine: 'mars', place_id: 1 });
  assert.match(unknown.message, /Machine 'mars' is not enabled in the gateway\. Machines: 'win', 'agent'/);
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

test('the description states the relaunch cooldown as set, and leaves it out at 0', async () => {
  const s = await setup();
  assert.match(s.launch.tools[0].description, /not retried for 10 min/);
  s.rules.useValues({ global: { 'studio.launch.relaunchCooldownMinutes': 3 } });
  assert.match(s.launch.tools[0].description, /not retried for 3 min/);
  s.rules.useValues({ global: { 'studio.launch.relaunchCooldownMinutes': 0 } });
  assert.doesNotMatch(s.launch.tools[0].description, /not retried/);
  s.rules.useValues({});
});

test("STUDIO_LAUNCH_START_PAGE_CLOSE_WITHIN_MS: a place the gateway launched that came up on its Start Page closes too while the launch is young; found later, or Alex's own, it stays; close_studio may close one that stayed (pid 57698, 2026-12-06)", async () => {
  let after = STUDIO_LAUNCH_START_PAGE_FAIL_MS;
  const s = await setup({ plan: { connectAfterMs: null }, deps: { startPageOf: async (machine, since) => (s.clock.now() - since >= after ? `${machine}:startpage` : null) } });
  const host = s.hosts.get('agent');
  const alive = async (pid) => (await host.listStudioProcesses()).some((p) => p.pid === pid);
  const t0 = s.clock.now();
  const r = await s.open({ machine: 'agent', place_id: 7 });
  assert.equal(r.status, 'failed', r.message);
  assert.equal(r.start_page, true);
  assert.match(r.message, /The gateway closed that window \(pid \d+\)/);
  assert.equal(await alive(r.pid), false, 'not a test copy, closed all the same');
  assert.ok(s.clock.now() - t0 <= STUDIO_LAUNCH_START_PAGE_CLOSE_WITHIN_MS);
  const d = s.decisions().find((x) => x.constant === 'launches.STUDIO_LAUNCH_START_PAGE_CLOSE_WITHIN_MS');
  assert.equal(d.action, 'close');
  assert.match(d.summary, /came up on its Start Page \d+ s after launching, with no place loaded/);

  // Found only after the window: someone may be using it by then, so it stays.
  after = STUDIO_LAUNCH_START_PAGE_CLOSE_WITHIN_MS + 1;
  const late = await s.open({ machine: 'agent', place_id: 8 });
  assert.equal(late.start_page, true);
  assert.doesNotMatch(late.message, /closed that window/);
  assert.equal(await alive(late.pid), true);

  // Alex opened it from the dashboard (byUser): his window, never closed.
  after = STUDIO_LAUNCH_START_PAGE_FAIL_MS;
  const his = await s.launch.launcher.open({ machine: 'agent', place_id: 9 }, { byUser: true });
  assert.equal(his.start_page, true);
  assert.equal(await alive(his.pid), true);

  // close_studio knows a failed launch's Start Page window as the gateway's, with nothing unsaved in it.
  s.studios.add('agent', { id: 'startpage', name: 'Studio Start Page', noPlace: true });
  const lateRecord = s.launch.launcher.openedAs('agent:startpage');
  assert.equal(lateRecord.startPage, true);
  assert.equal(lateRecord.launched, false, "the newest launch with that window is Alex's: not the gateway's");
  const refused = (await s.launch.tools.find((t) => t.name === 'close_studio').handler({ target_studio_id: 'agent:startpage' })).structuredContent;
  assert.equal(refused.reason, 'not_opened_by_gateway');
});

test('studio.launch.closeStartPage off: a window an agent opened that came up on its Start Page stays open (the user, 2026-12-08)', async () => {
  const s = await setup({ plan: { connectAfterMs: null }, values: { global: { 'studio.launch.closeStartPage': false } }, deps: { startPageOf: async (machine, since) => (s.clock.now() - since >= STUDIO_LAUNCH_START_PAGE_FAIL_MS ? `${machine}:startpage` : null) } });
  const host = s.hosts.get('agent');
  const r = await s.open({ machine: 'agent', place_id: 7 });
  assert.equal(r.status, 'failed', r.message);
  assert.equal(r.start_page, true);
  assert.doesNotMatch(r.message, /closed that window/);
  assert.equal((await host.listStudioProcesses()).some((p) => p.pid === r.pid), true, 'left open');
  assert.equal(s.decisions().some((x) => x.constant === 'launches.STUDIO_LAUNCH_START_PAGE_CLOSE_WITHIN_MS'), false);
});

test('close_studio closes a Start Page window a failed gateway launch left open: it is the gateway\'s and Studio says no place is open', async () => {
  const s = await setup({ plan: { connectAfterMs: null }, deps: { startPageOf: async (machine, since) => (s.clock.now() - since >= STUDIO_LAUNCH_START_PAGE_CLOSE_WITHIN_MS + 1 ? `${machine}:startpage` : null) } });
  const host = s.hosts.get('agent');
  const late = await s.open({ machine: 'agent', place_id: 8 });
  assert.equal(late.start_page, true);
  s.studios.add('agent', { id: 'startpage', name: 'Studio Start Page', noPlace: true });
  const closed = (await s.launch.tools.find((t) => t.name === 'close_studio').handler({ target_studio_id: 'agent:startpage' })).structuredContent;
  assert.equal(closed.closed, true, JSON.stringify(closed));
  assert.equal(closed.pid, late.pid);
  assert.equal(closed.unsaved_work, 'none');
  assert.equal((await host.listStudioProcesses()).some((p) => p.pid === late.pid), false);
});

test('STUDIO_LAUNCH_START_PAGE_FAIL_MS: a copy whose Studio came up on the Start Page fails within a minute and is closed; two in a row raise one alert', async () => {
  const asked = [];
  const s = await setup({ plan: { connectAfterMs: null }, deps: { startPageOf: async (machine, since) => { asked.push(machine); return s.clock.now() - since >= STUDIO_LAUNCH_START_PAGE_FAIL_MS ? `${machine}:startpage` : null; } } });
  const dir = s.hosts.get('agent').placesDir;
  const copies = [`${dir}/harbor-20261205-120000.v3.rbxl`, `${dir}/harbor-20261205-120500.v3.rbxl`, `${dir}/harbor-20261205-121000.v3.rbxl`];
  for (const c of copies) s.hosts.get('agent').files.set(c, Buffer.from('x'));
  const t0 = s.clock.now();
  const r = await s.open({ machine: 'agent', file: copies[0] });
  assert.equal(r.status, 'failed', r.message);
  assert.equal(r.start_page, true);
  assert.match(r.message, /came up on its Start Page instead of opening 'harbor-20261205-120000\.v3\.rbxl'/);
  assert.match(r.message, /The gateway closed that window/);
  assert.ok(s.clock.now() - t0 < 2 * STUDIO_LAUNCH_START_PAGE_FAIL_MS, `failed after ${s.clock.now() - t0} ms`);
  assert.equal(s.hosts.get('agent').files.has(copies[0]), false, 'the copy file is deleted');
  assert.ok(s.decisions().some((d) => d.constant === 'launches.STUDIO_LAUNCH_START_PAGE_FAIL_MS'));
  assert.equal(s.launch.copyStreaks.alertOf('agent'), null, 'one failed copy is not an alert');
  // A second copy fails the same way: one alert, naming the likely cause.
  await s.open({ machine: 'agent', file: copies[1] });
  const alert = s.launch.copyStreaks.alertOf('agent');
  assert.equal(alert.id, 'copiesNotConnecting');
  assert.equal(alert.text, "agent label: test copies aren't connecting");
  assert.match(alert.cause, /Start Page/);
  assert.equal(s.decisions().filter((d) => d.constant === 'testCopies.TEST_COPIES_NOT_CONNECTING_AFTER').length, 1);
  // The next copy that connects clears it.
  s.hosts.get('agent').plan = { ...s.hosts.get('agent').plan, connectAfterMs: 0 };
  const ok = await s.open({ machine: 'agent', file: copies[2] });
  assert.equal(ok.status, 'connected', ok.message);
  assert.equal(s.launch.copyStreaks.alertOf('agent'), null);
});

test('setBeforeLaunch runs under the machine lock right before each launch there, after the gap (run_playtest network); one that fails never stops the launch', async () => {
  const s = await setup();
  const seen = [];
  s.launch.launcher.setBeforeLaunch(async (machine) => { seen.push([machine, s.hosts.get(machine).launches.length]); });
  await s.open({ machine: 'win', place_id: 1 });
  await s.launch.launcher.quietWindow('win', async () => { seen.push(['window', s.hosts.get('win').launches.length]); });
  await s.open({ machine: 'win', place_id: 2 });
  assert.deepEqual(seen, [['win', 0], ['window', 1], ['win', 1]], 'before each launch; the window waits its turn like a launch');
  s.launch.launcher.setBeforeLaunch(async () => { throw new Error('file unreadable'); });
  const third = await s.open({ machine: 'win', place_id: 3 });
  assert.equal(third.status, 'connected', third.message);
  assert.ok(s.activity.list().some((e) => /before launching on 'win': file unreadable/.test(e.message ?? '')));
});

test('quietWindow waits studio.launch.gapMs after the machine\'s last launch, as a hold Decision', async () => {
  const s = await setup();
  await s.open({ machine: 'win', place_id: 1 });
  const t0 = s.clock.now();
  const launchedAt = s.hosts.get('win').launches[0].at;
  let ranAt = 0;
  await s.launch.launcher.quietWindow('win', async () => { ranAt = s.clock.now(); }, 'run_playtest Game');
  assert.ok(ranAt - launchedAt >= GAP, `ran ${ranAt - launchedAt} ms after the launch`);
  if (ranAt > t0) assert.ok(s.decisions().some((d) => d.rule === 'studio.launch.gapMs' && /run_playtest Game: waiting .* before changing Studio's settings there/.test(d.summary)));
});

test('STUDIO_LAUNCH_GAP_COUNTS_TEST_STARTS: a multi-client test\'s starts wait studio.launch.gapMs after a launch on their machine, and the next launch waits it after them, each a hold Decision with the run', async () => {
  const s = await setup();
  await s.open({ machine: 'win', place_id: 1 });
  const launchedAt = s.hosts.get('win').launches[0].at;
  let startedAt = 0;
  let endedAt = 0;
  // The test's server and players start, then join (some seconds).
  await s.launch.launcher.quietWindow('win', async () => { startedAt = s.clock.now(); s.clock.advance(7000); endedAt = s.clock.now(); }, 'run_playtest Duel', { starts: true });
  assert.ok(startedAt - launchedAt >= GAP, `the test started ${startedAt - launchedAt} ms after the launch`);
  const before = s.decisions().find((d) => d.rule === 'studio.launch.gapMs' && /^run_playtest Duel: waiting \d+s to start the multi-client test's server and players on 'win': a Studio was launched there \d+s ago/.test(d.summary));
  if (startedAt > launchedAt + 1) assert.ok(before, JSON.stringify(s.decisions().map((d) => d.summary)));
  // A copy launched right after waits the gap from when the test's Studios finished starting, not from its own last launch.
  await s.open({ machine: 'win', place_id: 2 });
  const second = s.hosts.get('win').launches[1].at;
  assert.ok(second - endedAt >= GAP, `launched ${second - endedAt} ms after the test's starts`);
  assert.ok(s.decisions().some((d) => d.rule === 'studio.launch.gapMs' && /waiting \d+s after a multi-client test's server and players started on 'win' \(run_playtest Duel\)/.test(d.summary)));
  // Another machine is not held by it.
  await s.open({ machine: 'agent', place_id: 3 });
  assert.ok(!s.decisions().some((d) => d.machine === 'agent' && /multi-client test/.test(d.summary)), 'another machine is not held by it');
});

test("STUDIO_LAUNCH_START_PAGE_HOLDS_NO_PLACE: a place that closed in the window the gateway launched for it opens again in a new window, and that Start Page window is closed (hub 2026-12-12 10:01Z: the user was asked to close it)", async () => {
  /** @type {number|null} */
  let onStartPage = null;
  const s = await setup({ deps: { startPageWindowOf: async (machine, pid) => (pid === onStartPage ? `${machine}:startpage` : null) } });
  const host = s.hosts.get('agent');
  const first = await s.open({ machine: 'agent', place_id: 7 });
  assert.equal(first.status, 'connected', first.message);
  const [proc] = await host.listStudioProcesses();
  // The place closes in that window: it falls back to its Start Page; its process still names the place.
  s.studios.remove(first.target_studio_id);
  s.studios.add('agent', { id: 'startpage', name: 'Studio Start Page', noPlace: true });
  onStartPage = proc.pid;
  s.clock.advance(STUDIO_LAUNCH_CONNECT_TIMEOUT_MS * 2);

  const again = await s.open({ machine: 'agent', place_id: 7 });
  assert.equal(again.status, 'connected', again.message);
  assert.notEqual(again.target_studio_id, first.target_studio_id);
  assert.equal(host.launches.length, 2, 'opened in a new window');
  assert.equal((await host.listStudioProcesses()).some((p) => p.pid === proc.pid), false, 'the Start Page window the gateway launched is closed');
  const d = s.decisions().find((x) => x.constant === 'launches.STUDIO_LAUNCH_REOPEN_CLOSES_OWN_START_PAGE');
  assert.equal(d.action, 'close');
  assert.match(d.summary, /its place had closed and it sat on its Start Page/);
  assert.ok(!s.decisions().some((x) => x.constant === 'launches.STUDIO_LAUNCH_NEVER_OPEN_TWICE'), 'never counted as the place\'s window');
});

test('STUDIO_LAUNCH_START_PAGE_HOLDS_NO_PLACE: a Start Page window the user opened, or with studio.launch.closeStartPage off, stays open beside the place\'s new window', async () => {
  for (const variant of ['byUser', 'settingOff']) {
    /** @type {number|null} */
    let onStartPage = null;
    const s = await setup({
      ...(variant === 'settingOff' ? { values: { global: { 'studio.launch.closeStartPage': false } } } : {}),
      deps: { startPageWindowOf: async (machine, pid) => (pid === onStartPage ? `${machine}:startpage` : null) },
    });
    const host = s.hosts.get('agent');
    const first = variant === 'byUser' ? await s.launch.launcher.open({ machine: 'agent', place_id: 7 }, { byUser: true }) : await s.open({ machine: 'agent', place_id: 7 });
    assert.equal(first.status, 'connected', first.message);
    const [proc] = await host.listStudioProcesses();
    s.studios.remove(first.target_studio_id);
    s.studios.add('agent', { id: 'startpage', name: 'Studio Start Page', noPlace: true });
    onStartPage = proc.pid;
    s.clock.advance(STUDIO_LAUNCH_CONNECT_TIMEOUT_MS * 2);

    const again = await s.open({ machine: 'agent', place_id: 7 });
    assert.equal(again.status, 'connected', `${variant}: ${again.message}`);
    assert.equal(host.launches.length, 2, `${variant}: opened in a new window`);
    assert.equal((await host.listStudioProcesses()).some((p) => p.pid === proc.pid), true, `${variant}: left open`);
    const d = s.decisions().find((x) => x.constant === 'launches.STUDIO_LAUNCH_START_PAGE_HOLDS_NO_PLACE');
    assert.match(d.summary, /sits on its Start Page \(Place is not open\); opening place 7 in a new window and leaving that one open/, variant);
    assert.ok(!s.decisions().some((x) => x.constant === 'launches.STUDIO_LAUNCH_REOPEN_CLOSES_OWN_START_PAGE'), variant);
  }
});

test("a refused open_place says whose fault it is: a missing file the caller's, a signed-out machine the user's", async () => {
  const s = await setup();
  assert.equal((await s.open({ machine: 'win' })).fault, 'yours', 'no place named');
  assert.equal((await s.open({ machine: 'win', file: FILE })).fault, 'yours', 'no such file');
  assert.equal((await s.open({ machine: 'win', place_id: 404 })).fault, 'yours', 'no such place');
  const out = await setup({ deps: { signIn: { problemNow: async () => 'Studio on win is signed out.' } } });
  const r = await out.open({ machine: 'win', place_id: 7 });
  assert.deepEqual([r.status, r.signed_out, r.fault], ['refused', true, 'user']);
  const down = await setup({ deps: { findUniverse: async () => { throw new Error('HTTP 503'); } } });
  assert.equal((await down.open({ machine: 'win', place_id: 7 })).fault, 'roblox', 'the lookup failed, not the place id');
});

test('STUDIO_LAUNCH_OPEN_IN_START_PAGE: a launched Studio that lands on its Start Page opens the place in place when Studio supports open_place', async () => {
  const s = await setup({
    plan: { connectAfterMs: null },
    deps: { startPageOf: async (machine, since) => (s.clock.now() - since >= STUDIO_LAUNCH_START_PAGE_FAIL_MS ? `${machine}:startpage` : null) },
  });
  const opened = [];
  s.studios.onOpenInStartPage = async (fullId, spec) => {
    opened.push({ fullId, spec });
    s.studios.add('agent', { id: 'opened-7', name: `Place 7 (placeId: ${spec.placeId})`, placeId: spec.placeId });
    return { supported: true, ok: true };
  };
  const host = s.hosts.get('agent');
  const r = await s.open({ machine: 'agent', place_id: 7 });
  assert.equal(r.status, 'connected', r.message);
  assert.equal(r.target_studio_id, 'agent:opened-7');
  assert.equal(host.launches.length, 1, 'no second OS launch');
  assert.equal(host.stops.length, 0, 'Start Page process was not killed');
  assert.equal(opened.length, 1);
  assert.equal(opened[0].fullId, 'agent:startpage');
  assert.equal(opened[0].spec.placeId, 7);
  const d = s.decisions().find((x) => x.constant === 'launches.STUDIO_LAUNCH_OPEN_IN_START_PAGE');
  assert.ok(d, 'recorded as a STUDIO_LAUNCH_OPEN_IN_START_PAGE Decision');
  assert.match(d.summary, /without launching a new Studio/);
});

test('STUDIO_LAUNCH_OPEN_IN_START_PAGE: reopening a place whose gateway-launched window sits on its Start Page reuses it without killing or waiting gapMs; byUser stays untouched; failure falls back', async () => {
  /** @type {number|null} */
  let onStartPage = null;
  const s = await setup({ deps: { startPageWindowOf: async (machine, pid) => (pid === onStartPage ? `${machine}:startpage` : null) } });
  const host = s.hosts.get('agent');
  const first = await s.open({ machine: 'agent', place_id: 7 });
  assert.equal(first.status, 'connected', first.message);
  const [proc] = await host.listStudioProcesses();
  s.studios.remove(first.target_studio_id);
  s.studios.add('agent', { id: 'startpage', name: 'Studio Start Page', noPlace: true });
  onStartPage = proc.pid;

  s.studios.onOpenInStartPage = async (fullId, spec) => {
    s.studios.remove(fullId);
    s.studios.add('agent', { id: 'reused-7', name: `Place 7 (placeId: ${spec.placeId})`, placeId: spec.placeId });
    return { supported: true, ok: true };
  };

  // Immediately reopen (no clock advance past studio.launch.gapMs): reuses Start Page window with zero OS kill or spawn.
  const again = await s.open({ machine: 'agent', place_id: 7 });
  assert.equal(again.status, 'connected', again.message);
  assert.equal(again.target_studio_id, 'agent:reused-7');
  assert.equal(host.launches.length, 1, 'reused without launching a second Studio');
  assert.equal(host.stops.length, 0, 'original Studio process kept alive');
  assert.equal(s.launch.launcher.openedAs('agent:reused-7')?.pid, proc.pid, 'reused window still owned by gateway with original pid');
  assert.ok(s.decisions().some((x) => x.constant === 'launches.STUDIO_LAUNCH_OPEN_IN_START_PAGE'));

  // Failure falls back cleanly to close + new OS launch.
  s.studios.remove('agent:reused-7');
  s.studios.add('agent', { id: 'startpage', name: 'Studio Start Page', noPlace: true });
  s.studios.onOpenInStartPage = async () => ({ supported: true, ok: false, error: 'Studio busy' });
  const fallback = await s.open({ machine: 'agent', place_id: 7 });
  assert.equal(fallback.status, 'connected', fallback.message);
  assert.equal(host.launches.length, 2, 'fell back to OS launch');
  assert.equal(host.stops.some((st) => st.pid === proc.pid), true, 'closed old Start Page window on fallback');

  // A user-opened Start Page window (byUser) is never reused by open_place.
  const sUser = await setup({ deps: { startPageWindowOf: async (machine, pid) => (pid === userPid ? `${machine}:user-sp` : null) } });
  let userPid = null;
  let calledOnUser = false;
  sUser.studios.onOpenInStartPage = async () => { calledOnUser = true; return { supported: true, ok: true }; };
  const uFirst = await sUser.launch.launcher.open({ machine: 'agent', place_id: 9 }, { byUser: true });
  const [uProc] = await sUser.hosts.get('agent').listStudioProcesses();
  userPid = uProc.pid;
  sUser.studios.remove(uFirst.target_studio_id);
  sUser.studios.add('agent', { id: 'user-sp', name: 'Studio Start Page', noPlace: true });
  sUser.clock.advance(STUDIO_LAUNCH_CONNECT_TIMEOUT_MS * 2);
  const uAgain = await sUser.open({ machine: 'agent', place_id: 9 });
  assert.equal(uAgain.status, 'connected', uAgain.message);
  assert.equal(calledOnUser, false, 'never calls open_place inside a user-opened Start Page window');
  assert.equal(sUser.hosts.get('agent').launches.length, 2);
});
