// The playtests feature against fake machines behind the real Router:
// wait_for_playtest (turns, release, what ends a turn), agent Play off, the
// Studios and places agents may not play in, and start_stop_play's warm-up
// hold. Nothing touches a real machine.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Router } from '../src/core/router.js';
import { createFeature as createStudios } from '../src/features/studios/index.js';
import { createFeature as createPlaytests } from '../src/features/playtests/index.js';
import { windowRefusal } from '../src/features/playtests/agentPlay.js';
import { realClock } from '../src/features/studios/health.js';
import { PLAYTESTS_QUEUE_GRANT_TTL_MS } from '../src/constants/playtests.js';

const text = (value, isError = false) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], isError });
const textOf = (r) => (r?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const STUDIO_TOOLS = ['list_roblox_studios', 'get_studio_state', 'execute_luau', 'start_stop_play'];
const place = (placeId, name = `Place ${placeId}`) => ({ placeId, universeId: placeId * 10, creatorId: 7, creatorType: 'User', name });

/** A fake Studio MCP server: studios {id, name, place, mode}. */
function fakeBackend(id, studios, { remote = false } = {}) {
  const b = {
    id, label: `${id} label`, enabled: true, state: 'connected', remote, generation: 0, calls: [], studios,
    tools: STUDIO_TOOLS.map((name) => ({ name, description: `Studio's ${name}.`, inputSchema: { type: 'object', properties: name === 'list_roblox_studios' ? {} : { studio_id: { type: 'string' }, ...(name === 'start_stop_play' ? { is_start: { type: 'boolean' } } : {}) } } })),
    async call(tool, args) {
      b.calls.push({ tool, args });
      if (tool === 'list_roblox_studios') return text({ studios: b.studios.map((s) => ({ id: s.id, name: s.name })) });
      const s = b.studios.find((x) => x.id === args.studio_id);
      if (!s) return text(`Studio ${args.studio_id} not found`, true);
      switch (tool) {
        case 'get_studio_state':
          return text(`- Current Studio Mode: ${s.mode ?? 'Edit'}\n- Available DataModels: ${(s.mode ?? 'Edit') === 'Play' ? 'Client, Server' : 'Edit'}`);
        case 'start_stop_play':
          s.mode = args.is_start ? 'Play' : 'Edit';
          return text(args.is_start ? 'Started play' : 'Stopped play');
        case 'execute_luau':
          if (String(args.code).includes('gateway:place-info')) return text(JSON.stringify(s.place ?? { placeId: 0 }));
          return text({ ran: true });
        default:
          return text(`unknown ${tool}`, true);
      }
    },
    async answersPing() { return true; },
    async restartIfSilent() { return 'answers'; },
    async restart() { return true; },
    async connect() { return true; },
    summary() { return { name: id }; },
  };
  return b;
}

function setup(backends, { values = {}, now, hooks = {}, mode = 'full' } = {}) {
  // Agents start Play only in windows the gateway opened (PLAYTESTS_ONLY_GATEWAY_WINDOWS): these tests' windows are.
  hooks = { openedAs: () => ({ launched: true }), ...hooks };
  const rules = createRegistry();
  rules.useValues({ global: values.global ?? {}, machines: values.machines ?? {} });
  const activity = new Activity(rules);
  // The gateway acts (mode full), as v2 always did; GATEWAY_MODE is observe until the cut-over.
  const router = new Router({ rules, activity, backends, mode });
  const clock = now ? { ...realClock, now } : realClock;
  const sleep = async () => {};
  const studiosFeature = createStudios({ rules, activity, router, deps: { clock, hooks } });
  const feature = createPlaytests({ rules, activity, router, deps: { studios: studiosFeature.studios, clock, sleep, hooks } });
  const tool = (name) => feature.tools.find((t) => t.name === name);
  const call = async (name, args) => tool(name).handler(args, {});
  const json = async (name, args) => JSON.parse(textOf(await call(name, args)));
  const decisions = (reason) => activity.list().filter((e) => e.kind === 'decision' && (e.rule === reason || e.constant === reason));
  return { rules, activity, router, feature, studios: studiosFeature.studios, tool, call, json, decisions, stop: () => { feature.stop(); studiosFeature.stop(); } };
}

test('wait_for_playtest: the first agent gets the turn, the next waits behind it, and stopping Play hands the turn on', async (t) => {
  const mac = fakeBackend('mac', [{ id: 'a', name: 'A', place: place(1) }]);
  const s = setup([mac]);
  t.after(s.stop);
  const first = await s.json('wait_for_playtest', { target_studio_id: 'mac:a', label: 'agent one', wait_seconds: 0 });
  assert.equal(first.status, 'granted');
  assert.equal(first.start_within_seconds, 120);
  assert.match(first.next, /^YOUR TURN: 'mac:a' is in Edit mode/);
  const second = await s.json('wait_for_playtest', { target_studio_id: 'mac:a', label: 'agent two', wait_seconds: 0 });
  assert.equal(second.status, 'waiting');
  assert.equal(second.position, 1);
  assert.equal(second.holder.label, 'agent one');
  assert.match(second.next, /^STILL WAITING: call wait_for_playtest again with ticket 'pt_/);

  const started = await s.call('start_stop_play', { target_studio_id: 'mac:a', is_start: true });
  assert.equal(started.isError, false);
  assert.match(textOf(started), /Play mode is READY - get_studio_state reports: - Current Studio Mode: Play/);
  assert.equal(s.feature.playtests.holderOf('mac:a').state, 'playing');
  assert.equal(s.studios.inUse('mac:a'), true);

  await s.call('start_stop_play', { target_studio_id: 'mac:a', is_start: false });
  const again = await s.json('wait_for_playtest', { target_studio_id: 'mac:a', ticket: second.ticket, wait_seconds: 0 });
  assert.equal(again.status, 'granted', 'the turn passed on once Studio was back in Edit');
  const released = await s.json('wait_for_playtest', { target_studio_id: 'mac:a', ticket: second.ticket, release: true });
  assert.equal(released.status, 'released');
  assert.equal(s.feature.playtests.holderOf('mac:a'), null);
});

test('agent Play off (start_stop_play turned off): wait_for_playtest and start_stop_play refuse at once with play_disabled, naming the switch', async (t) => {
  const mac = fakeBackend('mac', [{ id: 'a', name: 'A' }]);
  const s = setup([mac], { values: { machines: { mac: { 'tools.disabled': ['start_stop_play'] } } } });
  t.after(s.stop);
  const refused = await s.call('wait_for_playtest', { target_studio_id: 'mac:a' });
  assert.equal(refused.isError, true);
  const body = JSON.parse(textOf(refused));
  assert.equal(body.reason, 'play_disabled');
  assert.equal(body.status, 'refused');
  assert.match(body.error, /^Play is turned off for agents on 'mac:a': start_stop_play is disabled on machine 'mac' \(mac label\) in Roblox Agent Gateway.*This is final.*\(rule: Tools turned off\)$/s);
  assert.match(body.error, /turn start_stop_play back on for 'mac' \(Settings, search for tools\)/, 'P25: names where the setting is');
  const play = await s.call('start_stop_play', { target_studio_id: 'mac:a', is_start: true });
  assert.equal(JSON.parse(textOf(play)).reason, 'play_disabled');
  assert.equal(mac.calls.some((c) => c.tool === 'start_stop_play'), false, 'nothing was sent');
  assert.equal(s.decisions('tools.disabled').length, 2);
  // Stopping is never refused.
  const stop = await s.call('start_stop_play', { target_studio_id: 'mac:a', is_start: false });
  assert.equal(stop.isError, false);

  // Turned off while an agent waits: its ticket ends and it is told on its next poll.
  const open = setup([fakeBackend('pc', [{ id: 'b', name: 'B', mode: 'Play' }])]);
  t.after(open.stop);
  const waiting = await open.json('wait_for_playtest', { target_studio_id: 'pc:b', wait_seconds: 0 });
  assert.equal(waiting.status, 'waiting');
  open.rules.useValues({ global: { 'tools.disabled': ['start_stop_play'] } });
  open.feature.playtests.rulesChanged();
  const told = JSON.parse(textOf(await open.call('wait_for_playtest', { target_studio_id: 'pc:b', ticket: waiting.ticket, wait_seconds: 0 })));
  assert.equal(told.reason, 'play_disabled');
  assert.match(told.error, /start_stop_play is disabled on every machine/);
  assert.match(told.note, /was dropped: Play was turned off/);
});

test("a turn never expires while the gateway itself holds its Play (warm-up, a recording): the turn after it waits; a hold that fails gives the turn its limit back", async (t) => {
  const mac = fakeBackend('mac', [{ id: 'a', name: 'A', place: place(1) }]);
  let now = Date.parse('2026-12-06T10:00:00Z');
  let release = () => {};
  /** @type {*} */
  let hold = new Promise((r) => { release = () => r(undefined); });
  const s = setup([mac], { now: () => now, hooks: { beforePlayStart: async () => { await hold; } } });
  t.after(s.stop);
  const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
  assert.equal((await s.json('wait_for_playtest', { target_studio_id: 'mac:a', label: 'one', wait_seconds: 0 })).status, 'granted');
  const behind = await s.json('wait_for_playtest', { target_studio_id: 'mac:a', label: 'two', wait_seconds: 0 });
  const play = s.call('start_stop_play', { target_studio_id: 'mac:a', is_start: true });
  await settle();
  now += PLAYTESTS_QUEUE_GRANT_TTL_MS + 1000;
  await s.feature.playtests.queue.sweep();
  assert.equal(s.feature.playtests.holderOf('mac:a')?.label, 'one', 'still its turn');
  assert.equal(s.decisions('playtests.PLAYTESTS_QUEUE_GRANT_TTL_MS').length, 0);
  release();
  assert.equal((await play).isError, false);
  assert.equal(s.feature.playtests.holderOf('mac:a').state, 'playing');
  await s.call('start_stop_play', { target_studio_id: 'mac:a', is_start: false });
  // The next agent's hold fails: nothing started, so its turn can run out again.
  assert.equal((await s.json('wait_for_playtest', { target_studio_id: 'mac:a', ticket: behind.ticket, wait_seconds: 0 })).status, 'granted');
  hold = Promise.reject(new Error('the hold failed'));
  await assert.rejects(s.call('start_stop_play', { target_studio_id: 'mac:a', is_start: true }), /the hold failed/);
  now += PLAYTESTS_QUEUE_GRANT_TTL_MS + 1000;
  await s.feature.playtests.queue.sweep();
  assert.equal(s.feature.playtests.holderOf('mac:a'), null);
});

test('PLAYTESTS_MACHINE_DOWN_ENDS_TURN: a turn in Play ends when its machine goes down, with a Decision saying why; nobody is granted over the running Play', async (t) => {
  const mac = fakeBackend('mac', [{ id: 'a', name: 'A' }]);
  const s = setup([mac]);
  t.after(s.stop);
  const first = await s.json('wait_for_playtest', { target_studio_id: 'mac:a', label: 'gun clips', wait_seconds: 0 });
  await s.call('start_stop_play', { target_studio_id: 'mac:a', is_start: true });
  const second = await s.json('wait_for_playtest', { target_studio_id: 'mac:a', label: 'next agent', wait_seconds: 0 });
  assert.equal(second.status, 'waiting');
  await s.feature.playtests.queue.sweep();
  assert.equal(s.feature.playtests.holderOf('mac:a').ticket, first.ticket, 'a connected machine keeps the turn');
  mac.state = 'down';
  await s.feature.playtests.queue.sweep();
  assert.equal(s.feature.playtests.holderOf('mac:a'), null);
  const [d] = s.decisions('playtests.PLAYTESTS_MACHINE_DOWN_ENDS_TURN');
  assert.equal(d.action, 'close');
  assert.match(d.summary, /\(gun clips\) on mac:a ended: its machine 'mac' \(mac label\) is down, so nothing can stop or read Play there/);
  // Back up and still in Play: the next agent waits for Edit, as it would behind any Play.
  mac.state = 'connected';
  await s.feature.playtests.queue.sweep();
  assert.equal(s.feature.playtests.holderOf('mac:a'), null, 'not granted while the Studio is in Play');
  mac.studios[0].mode = 'Edit';
  await s.feature.playtests.queue.sweep();
  assert.equal(s.feature.playtests.holderOf('mac:a').ticket, second.ticket);
});

test("PLAYTESTS_SESSION_END_ENDS_TURN / PLAYTESTS_RUN_END_ENDS_TURN: the turns a session or a run took end when it does, and no one else's", async (t) => {
  const mac = fakeBackend('mac', [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  const s = setup([mac]);
  t.after(s.stop);
  const wait = async (args, callCtx) => JSON.parse(textOf(await s.tool('wait_for_playtest').handler(args, callCtx)));
  const mine = await wait({ target_studio_id: 'mac:a', label: 'agent one', wait_seconds: 0 }, { session: 's1' });
  const run = await wait({ target_studio_id: 'mac:b', label: 'Game release check', wait_seconds: 0 }, { session: 's2', turnOwner: { kind: 'run', id: 'run_1' } });
  assert.equal(mine.status, 'granted');
  assert.equal(run.status, 'granted');
  await s.call('start_stop_play', { target_studio_id: 'mac:a', is_start: true });
  assert.equal(s.feature.playtests.endTurnsOf('session', 's2'), 0, 'the run owns its turn, not the session that started the run');
  assert.equal(s.feature.playtests.endTurnsOf('session', 's1'), 1);
  assert.equal(s.feature.playtests.holderOf('mac:a'), null);
  assert.match(s.decisions('playtests.PLAYTESTS_SESSION_END_ENDS_TURN')[0].summary, /\(agent one\) on mac:a ended: its agent's MCP session ended \(Play is still running there\)/);
  assert.equal(s.feature.playtests.holderOf('mac:b').label, 'Game release check');
  assert.equal(s.feature.playtests.endTurnsOf('run', 'run_1'), 1);
  assert.equal(s.feature.playtests.holderOf('mac:b'), null);
  const [d] = s.decisions('playtests.PLAYTESTS_RUN_END_ENDS_TURN');
  assert.match(d.summary, /its run_playtest run run_1 ended while still holding it/);
  assert.equal(d.detail.takenBy, 'run_1');
});

test('testCopies.idleCloseMinutes ends an unused Play turn too (the user 2026-12-10: one idle time): 10 min by default, the machine\'s own value where set, 0 never; run_playtest turns end with their run', async (t) => {
  let now = Date.parse('2026-12-09T19:03:00Z');
  const mac = fakeBackend('mac', [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  const d = setup([mac], { now: () => now });
  t.after(d.stop);
  const wait = async (args, callCtx) => JSON.parse(textOf(await d.tool('wait_for_playtest').handler(args, callCtx)));
  await wait({ target_studio_id: 'mac:a', label: 'gun clips', wait_seconds: 0 }, { session: 's1' });
  await wait({ target_studio_id: 'mac:b', label: 'Game release check', wait_seconds: 0 }, { turnOwner: { kind: 'run', id: 'run_1' } });
  await d.call('start_stop_play', { target_studio_id: 'mac:a', is_start: true });
  await d.call('start_stop_play', { target_studio_id: 'mac:b', is_start: true });
  now += 5 * 60 * 1000;
  d.feature.playtests.touch('mac:a');
  now += 9 * 60 * 1000;
  await d.feature.playtests.queue.sweep();
  assert.equal(d.feature.playtests.holderOf('mac:a').state, 'playing', 'a call 9 min ago keeps it');
  now += 60 * 1000;
  await d.feature.playtests.queue.sweep();
  assert.equal(d.feature.playtests.holderOf('mac:a'), null);
  const [ended] = d.decisions('testCopies.idleCloseMinutes');
  assert.match(ended.summary, /\(gun clips\) on mac:a ended: no agent called into its Studio for 10 min \(Play is still running there\)/);
  assert.equal(ended.detail.minutes, 10);
  assert.equal(d.feature.playtests.holderOf('mac:b').state, 'playing', "run_playtest's turn ends with its run instead");
  d.stop();

  // The machine's own value wins; 0 on another machine never ends one.
  now = Date.parse('2026-12-09T19:03:00Z');
  const mac2 = fakeBackend('mac', [{ id: 'a', name: 'A' }]);
  const pc = fakeBackend('pc', [{ id: 'a', name: 'A' }]);
  const s = setup([mac2, pc], { now: () => now, values: { machines: { mac: { 'testCopies.idleCloseMinutes': 30 }, pc: { 'testCopies.idleCloseMinutes': 0 } } } });
  t.after(s.stop);
  for (const id of ['mac:a', 'pc:a']) {
    await s.json('wait_for_playtest', { target_studio_id: id, label: 'clips', wait_seconds: 0 });
    await s.call('start_stop_play', { target_studio_id: id, is_start: true });
  }
  now += 29 * 60 * 1000;
  await s.feature.playtests.queue.sweep();
  assert.equal(s.feature.playtests.holderOf('mac:a').state, 'playing', '30 min on the mac');
  now += 60 * 1000;
  await s.feature.playtests.queue.sweep();
  assert.equal(s.feature.playtests.holderOf('mac:a'), null);
  now += 2 * 60 * 60 * 1000;
  await s.feature.playtests.queue.sweep();
  assert.equal(s.feature.playtests.holderOf('pc:a').state, 'playing', '0: held until Play stops');
});

test("Places agents can't playtest: no turn, no Play and no automatic pick in a window an agent opened of a listed place; stopping still works", async (t) => {
  const mac = fakeBackend('mac', [{ id: 'map', name: 'Big Map', place: place(1, 'Big Map') }, { id: 'game', name: 'Guns', place: place(2, 'Guns') }]);
  const s = setup([mac], { values: { global: { 'playtests.placesAgentsCantPlaytest': ['1'] }, machines: { mac: { 'machines.mode': 'both' } } } });
  t.after(s.stop);
  await s.studios.list();
  assert.equal((await s.json('wait_for_playtest', { target_studio_id: 'mac:map', wait_seconds: 0 })).reason, 'place_off_limits');
  const play = async (is_start) => (await s.call('start_stop_play', { target_studio_id: 'mac:map', is_start })).structuredContent?.reason;
  assert.equal(await play(true), 'place_off_limits');
  assert.notEqual(await play(false), 'place_off_limits');
  assert.equal((await s.json('wait_for_playtest', { wait_seconds: 0 })).target_studio_id, 'mac:game', 'the other one is picked');
});

test("PLAYTESTS_ONLY_GATEWAY_WINDOWS: no turn, no Play and no automatic pick in the user's own Studio or a Start Page window", async (t) => {
  const mac = fakeBackend('mac', [{ id: 'mine', name: 'Guns', place: place(1, 'Guns') }, { id: 'copy', name: 'Guns copy', place: place(1, 'Guns') }]);
  const s = setup([mac], { values: { machines: { mac: { 'machines.mode': 'both' } } }, hooks: { openedAs: (id) => (id === 'mac:copy' ? { launched: true } : null) } });
  t.after(s.stop);
  await s.studios.list();
  const waited = await s.json('wait_for_playtest', { target_studio_id: 'mac:mine', wait_seconds: 0 });
  assert.equal(waited.ok, false);
  assert.equal(waited.reason, 'not_a_test_copy');
  assert.match(waited.error, /^'mac:mine' is the user's own Studio, not a test copy you opened, so agents may not start Play in it\. .*do not use another window\..*\(fixed in code: playtests\.PLAYTESTS_ONLY_GATEWAY_WINDOWS\)$/);
  const played = await s.call('start_stop_play', { target_studio_id: 'mac:mine', is_start: true });
  assert.equal(played.isError, true);
  assert.equal(played.structuredContent.reason, 'not_a_test_copy');
  assert.equal(s.decisions('playtests.PLAYTESTS_ONLY_GATEWAY_WINDOWS').length, 2);
  // The automatic pick passes it over and takes the copy.
  const picked = await s.json('wait_for_playtest', { wait_seconds: 0, label: 'auto' });
  assert.equal(picked.target_studio_id, 'mac:copy');
  // A window on its Start Page is refused the same way; one whose owner can't be told is not.
  assert.match(windowRefusal({ fullId: 'mac:sp', owner: 'startPage' }).refusal.error, /is a Studio on its Start Page \(no place open\), not a test copy you opened/);
  assert.equal(windowRefusal({ fullId: 'mac:x', owner: 'unknown' }), null);
  assert.equal(windowRefusal({ fullId: 'mac:x', owner: 'testCopy' }), null);
});
