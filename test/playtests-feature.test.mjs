// The playtests feature against fake machines behind the real Router:
// wait_for_playtest (turns, release, picking a Studio, refusals), agent Play
// off, start_stop_play's warm-up hold, READY polling and the async-start
// answer, datamodel hints, the close-your-copy note, the enforced queue, and
// get_console_output's filters. Nothing touches a real machine.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Router } from '../src/core/router.js';
import { createFeature as createStudios } from '../src/features/studios/index.js';
import { createFeature as createPlaytests } from '../src/features/playtests/index.js';
import { windowRefusal } from '../src/features/playtests/agentPlay.js';
import { realClock } from '../src/features/studios/health.js';
import { PLAYTESTS_QUEUE_GRANT_TTL_MS, PLAYTESTS_READY_FIRST_POLL_MS, PLAYTESTS_READY_MAX_MS, PLAYTESTS_READY_POLL_MS, PLAYTESTS_SCRIPTED_WARMUP_MAX_SECONDS, PLAYTESTS_WARMUP_STARTUP_GRACE_MS } from '../src/constants/playtests.js';

const text = (value, isError = false) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], isError });
const textOf = (r) => (r?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const STUDIO_TOOLS = ['list_roblox_studios', 'get_studio_state', 'execute_luau', 'start_stop_play', 'get_console_output'];
const place = (placeId, name = `Place ${placeId}`) => ({ placeId, universeId: placeId * 10, creatorId: 7, creatorType: 'User', name });

/** A fake Studio MCP server: studios {id, name, place, mode, asyncStart?, console?, logs?}. */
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
          return args.is_start && s.asyncStart ? text("Start play hasn't finished yet", true) : text(args.is_start ? 'Started play' : 'Stopped play');
        case 'get_console_output':
          return text(s.console ?? 'line one\nError: attempt to index nil\nline three\nWarning: deprecated call');
        case 'execute_luau':
          if (String(args.code).includes('gateway:place-info')) return text(JSON.stringify(s.place ?? { placeId: 0 }));
          if (String(args.code).includes('LogService')) {
            const since = Number(/entry\.timestamp >= ([\d.]+)/.exec(String(args.code))?.[1] ?? 0);
            return text(JSON.stringify((s.logs?.[args.datamodel_type] ?? []).filter((e) => e.t >= since)));
          }
          if (s.mode !== 'Play' && args.datamodel_type === 'Server') return text('Target is not reachable (the Server datamodel is not available)', true);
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
  const slept = [];
  const sleep = async (ms) => { slept.push(ms); };
  const studiosFeature = createStudios({ rules, activity, router, deps: { clock, hooks } });
  const feature = createPlaytests({ rules, activity, router, deps: { studios: studiosFeature.studios, clock, sleep, hooks } });
  const tool = (name) => feature.tools.find((t) => t.name === name);
  const call = async (name, args) => tool(name).handler(args, {});
  const json = async (name, args) => JSON.parse(textOf(await call(name, args)));
  const decisions = (reason) => activity.list().filter((e) => e.kind === 'decision' && (e.rule === reason || e.constant === reason));
  return { rules, activity, router, feature, studios: studiosFeature.studios, tool, call, json, decisions, slept, stop: () => { feature.stop(); studiosFeature.stop(); } };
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

test("grantOwn: a run's own copy gets its Play turn at once when nobody holds or waits for one there, else null (wait_for_playtest as before; 10x plan E4)", async (t) => {
  const mac = fakeBackend('mac', [{ id: 'a', name: 'A', place: place(1) }, { id: 'b', name: 'B', place: place(2) }]);
  const s = setup([mac]);
  t.after(s.stop);
  const owner = { kind: 'run', id: 'run_1' };
  const own = s.feature.playtests.grantOwn('mac:a', 'run_playtest Game', owner);
  assert.match(own.ticket, /^pt_/);
  assert.equal(s.feature.playtests.holderOf('mac:a').state, 'granted');
  assert.equal(s.feature.playtests.grantOwn('mac:a', 'again', owner), null, 'held: no second turn');
  assert.equal(s.feature.playtests.endTurnsOf('run', 'run_1'), 1, "the run's turn ends with the run");
  assert.equal(s.feature.playtests.holderOf('mac:a'), null);

  // Someone waiting there: no jumping the line.
  const first = await s.json('wait_for_playtest', { target_studio_id: 'mac:b', label: 'agent one', wait_seconds: 0 });
  assert.equal(first.status, 'granted');
  assert.equal(s.feature.playtests.grantOwn('mac:b', 'run_playtest Game', owner), null);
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
  assert.match(body.error, /turn start_stop_play back on for 'mac' \(Settings › 'mac' › Tools\)/, 'P25: names where the setting is');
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

test('auto-pick: with no Studio named the gateway picks the shortest wait, only where playtests are on ("Playtests here"), and refuses to guess the game', async (t) => {
  const pc = fakeBackend('pc', [{ id: 'own', name: 'Mine', place: place(1, 'Hollow') }]);
  const mac = fakeBackend('mac', [{ id: 'x', name: 'X', place: place(1, 'Hollow') }, { id: 'y', name: 'Y', place: place(1, 'Hollow'), mode: 'Play' }], { remote: true });
  const s = setup([pc, mac], { values: { machines: { mac: { 'machines.mode': 'both' } } } });
  t.after(s.stop);
  const picked = await s.json('wait_for_playtest', { wait_seconds: 0, label: 'auto' });
  assert.equal(picked.status, 'granted');
  assert.equal(picked.target_studio_id, 'mac:x');
  assert.equal(picked.picked_by, 'gateway');
  assert.match(picked.picked.why, /^idle in Edit mode with nobody queued - the shortest wait of 2 eligible Studios$/);
  assert.match(picked.next, /The gateway picked 'mac:x' for you/);

  // A second game open on the Mac: no guessing.
  mac.studios.push({ id: 'z', name: 'Z', place: place(2, 'Obby') });
  const ambiguous = await s.call('wait_for_playtest', { wait_seconds: 0 });
  const body = JSON.parse(textOf(ambiguous));
  assert.equal(body.reason, 'ambiguous_place');
  assert.deepEqual(body.places.map((p) => p.place_id).sort(), [1, 2]);
  assert.match(body.error, /\(fixed in code: playtests\.PLAYTESTS_AUTO_PICK_REFUSE_AMBIGUOUS_PLACE\)$/);
  const obby = await s.json('wait_for_playtest', { wait_seconds: 0, place_id: 2 });
  assert.equal(obby.target_studio_id, 'mac:z');

  // Nothing fits: no_studio, with why each Studio was passed over.
  const none = JSON.parse(textOf(await s.call('wait_for_playtest', { wait_seconds: 0, place_id: 99 })));
  assert.equal(none.reason, 'no_studio');
  const own = none.studios.find((x) => x.target_studio_id === 'pc:own');
  assert.match(own.excluded, /^Kept out of automatic picks: playtests are off on machine 'pc'/);
  assert.equal(none.studios.find((x) => x.target_studio_id === 'mac:x').excluded, 'holds another place than the one asked for');
});

test('start_stop_play holds a start on a window that just connected, says so, and the Decision names the rule', async (t) => {
  let now = 1_700_000_000_000;
  const mac = fakeBackend('mac', [{ id: 'a', name: 'A' }]);
  const s = setup([mac], { now: () => now });
  t.after(s.stop);
  now += PLAYTESTS_WARMUP_STARTUP_GRACE_MS + 1000; // listed well after the gateway started
  await s.studios.list();
  now += 5000;
  const result = await s.call('start_stop_play', { target_studio_id: 'mac:a', is_start: true });
  assert.equal(s.slept[0], 25_000, 'held until the window is 30 s old');
  assert.match(textOf(result), /The gateway held this start for 25s so the window that just connected could finish loading its place.*\(rule: Play warm-up after a window opens\)/s);
  assert.equal(s.decisions('playtests.warmupSeconds')[0].action, 'hold');

  // A window open before the gateway started, or the rule at 0, is not held.
  const old = setup([fakeBackend('pc', [{ id: 'b', name: 'B' }])], { now: () => now });
  t.after(old.stop);
  await old.studios.list();
  await old.call('start_stop_play', { target_studio_id: 'pc:b', is_start: true });
  assert.equal(old.decisions('playtests.warmupSeconds').length, 0);
  // A launch record counts too, and per-machine values apply.
  const launched = setup([fakeBackend('mac', [{ id: 'c', name: 'C' }])], { now: () => now, values: { machines: { mac: { 'playtests.warmupSeconds': 10 } } }, hooks: { openedAs: () => ({ launched: true, connectedAt: now - 4000 }) } });
  t.after(launched.stop);
  await launched.call('start_stop_play', { target_studio_id: 'mac:c', is_start: true });
  assert.equal(launched.slept[0], 6000);
});

test("run_playtest's own copy waits at most PLAYTESTS_SCRIPTED_WARMUP_MAX_SECONDS; a shorter setting still counts", async (t) => {
  const now = 1_700_000_000_000;
  const start = async (/** @type {number|undefined} */ setting) => {
    const s = setup([fakeBackend('mac', [{ id: 'c', name: 'C' }])], {
      now: () => now, hooks: { openedAs: () => ({ launched: true, connectedAt: now - 4000 }) },
      ...(setting === undefined ? {} : { values: { machines: { mac: { 'playtests.warmupSeconds': setting } } } }),
    });
    t.after(s.stop);
    assert.ok(s.feature.playtests.grantOwn('mac:c', 'a run', { kind: 'run', id: 'run_1' }), 'the run holds the turn');
    await s.call('start_stop_play', { target_studio_id: 'mac:c', is_start: true });
    return { slept: s.slept[0], holds: s.decisions('playtests.warmupSeconds').length };
  };
  assert.deepEqual(await start(undefined), { slept: (PLAYTESTS_SCRIPTED_WARMUP_MAX_SECONDS - 4) * 1000, holds: 1 });
  assert.equal((await start(6)).slept, 2000);
  assert.equal((await start(0)).holds, 0);
});

test('start_stop_play: an async start is answered as accepted once Play is READY; a slow one says it is still settling', async (t) => {
  const mac = fakeBackend('mac', [{ id: 'a', name: 'A', asyncStart: true }]);
  const s = setup([mac]);
  t.after(s.stop);
  const result = await s.call('start_stop_play', { target_studio_id: 'mac:a', is_start: true });
  assert.equal(result.isError, false);
  assert.match(textOf(result), /^start_stop_play accepted; Studio reported the transition as in progress and the gateway waited for it\. Play mode is READY/);
  assert.equal(s.slept[0], PLAYTESTS_READY_FIRST_POLL_MS, 'the first look comes at PLAYTESTS_READY_FIRST_POLL_MS (10x plan E2)');

  // Never ready: the answer says so after PLAYTESTS_READY_MAX_MS of polling.
  let now = 1_700_000_000_000;
  const slow = fakeBackend('pc', [{ id: 'b', name: 'B' }]);
  const original = slow.call;
  slow.call = async (tool, args) => (tool === 'get_studio_state' ? text('- Current Studio Mode: Edit\n- Available DataModels: Edit') : original(tool, args));
  // Replace sleep with one that moves the clock, so the poll loop ends.
  const s3 = (() => {
    const rules = createRegistry();
    const activity = new Activity(rules);
    const router = new Router({ rules, activity, backends: [slow], mode: 'full' });
    const clock = { ...realClock, now: () => now };
    const st = createStudios({ rules, activity, router, deps: { clock } });
    const waits = [];
    const pt = createPlaytests({ rules, activity, router, deps: { studios: st.studios, clock, sleep: async (ms) => { waits.push(ms); now += ms; } } });
    return { pt, st, activity, waits };
  })();
  t.after(() => { s3.pt.stop(); s3.st.stop(); });
  const settling = await s3.pt.tools.find((x) => x.name === 'start_stop_play').handler({ target_studio_id: 'pc:b', is_start: true }, {});
  assert.match(textOf(settling), /Note: the transition is still settling after ~100s \(latest get_studio_state: - Current Studio Mode: Edit/);
  assert.ok(s3.activity.list().some((e) => e.kind === 'decision' && e.constant === 'playtests.PLAYTESTS_READY_MAX_MS'));
  assert.ok(PLAYTESTS_READY_MAX_MS >= 4000);
  // Each wait doubles from the first look up to the poll interval, then stays there.
  const ready = s3.waits.filter((ms) => ms <= PLAYTESTS_READY_POLL_MS);
  const doubling = [0, 1, 2, 3, 4].map((n) => Math.min(PLAYTESTS_READY_POLL_MS, PLAYTESTS_READY_FIRST_POLL_MS * 2 ** n));
  assert.deepEqual(ready.slice(0, 5), doubling);
});

test('stopping Play in a test copy reminds the agent to close it; a start without a turn is not refused (PLAYTESTS_QUEUE_ENFORCED)', async (t) => {
  const mac = fakeBackend('mac', [{ id: 'a', name: 'A', mode: 'Play' }, { id: 'b', name: 'B' }]);
  const s = setup([mac], { hooks: { testCopyOf: (id) => (id === 'mac:a' ? {} : null) } });
  t.after(s.stop);
  const stopped = await s.call('start_stop_play', { target_studio_id: 'mac:a', is_start: false });
  assert.match(textOf(stopped), /This is your test copy\. If you are done testing, close it now with close_studio \{ target_studio_id: 'mac:a' \}\./);
  assert.match(textOf(stopped), /Edit mode is READY/);

  const unqueued = await s.call('start_stop_play', { target_studio_id: 'mac:b', is_start: true });
  assert.equal(unqueued.isError, false, textOf(unqueued));
});

test('RECORDINGS_HOLD_PLAY_STARTS: start_stop_play waits on beforePlayStart before Studio is asked, and afterPlayStart follows once Play is ready (also when it fails)', async (t) => {
  const mac = fakeBackend('mac', [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  const order = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const s = setup([mac], { hooks: {
    beforePlayStart: async (id) => { order.push(`before ${id}`); if (id === 'mac:a') await gate; },
    afterPlayStart: (id) => { order.push(`after ${id}`); },
  } });
  t.after(s.stop);
  const play = s.call('start_stop_play', { target_studio_id: 'mac:a', is_start: true });
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  assert.equal(mac.calls.some((c) => c.tool === 'start_stop_play'), false, 'Studio is not asked while the hold waits');
  release();
  await play;
  assert.deepEqual(order, ['before mac:a', 'after mac:a']);
  assert.ok(mac.calls.some((c) => c.tool === 'start_stop_play'));
  await s.call('start_stop_play', { target_studio_id: 'mac:a', is_start: false });
  assert.deepEqual(order, ['before mac:a', 'after mac:a'], 'stopping Play is never held');
  mac.studios[1].id = 'gone';
  await s.call('start_stop_play', { target_studio_id: 'mac:b', is_start: true });
  assert.deepEqual(order.slice(2), ['before mac:b', 'after mac:b'], 'a start Studio refuses still ends the hold');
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

test("guardedStart: a Play the gateway starts another way (run_playtest's multi-client test) gets start_stop_play's refusal, warm-up and recordings hold", async (t) => {
  const order = [];
  let now = Date.parse('2026-12-06T10:00:00Z');
  const s = setup([fakeBackend('mac', [{ id: 'a', name: 'A' }])], {
    now: () => now, values: { machines: { mac: { 'playtests.warmupSeconds': 10 } } },
    hooks: {
      openedAs: () => ({ launched: true, connectedAt: now - 4000 }),
      beforePlayStart: async (id) => { order.push(`before ${id}`); },
      afterPlayStart: (id) => { order.push(`after ${id}`); },
    },
  });
  t.after(s.stop);
  const started = await s.feature.playtests.play.guardedStart('mac:a', async () => { order.push('start'); return 'STARTED'; });
  assert.deepEqual(started, { ok: true, value: 'STARTED' });
  assert.deepEqual(s.slept, [6000], 'held until the window is playtests.warmupSeconds old');
  assert.deepEqual(order, ['before mac:a', 'start', 'after mac:a']);
  // A start that throws still ends the hold.
  await assert.rejects(s.feature.playtests.play.guardedStart('mac:a', async () => { throw new Error('no'); }), /no/);
  assert.deepEqual(order.slice(3), ['before mac:a', 'after mac:a']);
  // Where agents may not play, nothing starts.
  const off = setup([fakeBackend('mac', [{ id: 'a', name: 'A' }])], { values: { machines: { mac: { 'tools.disabled': ['start_stop_play'] } } } });
  t.after(off.stop);
  let ran = false;
  const refused = await off.feature.playtests.play.guardedStart('mac:a', async () => { ran = true; });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /^Play is turned off for agents on 'mac:a'/);
  assert.equal(ran, false);
});

test('a call that fails mid transition gets a hint saying which mode Studio settled in', async (t) => {
  const mac = fakeBackend('mac', [{ id: 'a', name: 'A' }]);
  const s = setup([mac]);
  t.after(s.stop);
  const failed = text('Target is not reachable (the Server datamodel is not available)', true);
  const hinted = await s.feature.playtests.decorateResult({ fullId: 'mac:a', args: { datamodel_type: 'Server' }, result: failed });
  assert.match(textOf(hinted), /EDIT MODE: no playtest is running \(datamodels: Edit\), so there is no Server datamodel\./);
  mac.studios[0].mode = 'Play';
  const retry = await s.feature.playtests.decorateResult({ fullId: 'mac:a', args: { datamodel_type: 'Server' }, result: text('datamodel is not available', true) });
  assert.match(textOf(retry), /Studio has settled in Play mode and the Server datamodel is available now/);
  const transient = await s.feature.playtests.decorateResult({ fullId: 'mac:a', result: text("Start play hasn't finished yet", true) });
  assert.match(textOf(transient), /^Start play hasn't finished yet\nTRANSIENT: Studio is mid play-mode transition/);
  const fine = text('ok');
  assert.equal(await s.feature.playtests.decorateResult({ fullId: 'mac:a', result: fine }), fine);
});

test('get_console_output: tail trims, errors_only reads typed logs and picks errors out of Studio\'s console, and the schema gains the filters', async (t) => {
  const mac = fakeBackend('mac', [{ id: 'a', name: 'A', logs: { Edit: [{ t: 1700000000, k: 'E', m: 'boom' }] } }]);
  const s = setup([mac]);
  t.after(s.stop);
  const plain = await s.call('get_console_output', { target_studio_id: 'mac:a' });
  assert.equal(textOf(plain).split('\n').length, 4);
  const tail = await s.call('get_console_output', { target_studio_id: 'mac:a', tail: 2 });
  assert.equal(textOf(tail), 'line three\nWarning: deprecated call');
  assert.equal(mac.calls.filter((c) => c.tool === 'get_console_output').every((c) => !('tail' in c.args)), true, 'filters are never sent to Studio');

  const errors = textOf(await s.call('get_console_output', { target_studio_id: 'mac:a', errors_only: true }));
  assert.deepEqual(errors.split('\n'), ['[Edit E 22:13:20] boom', '[Console] Error: attempt to index nil']);
  const warn = textOf(await s.call('get_console_output', { target_studio_id: 'mac:a', errors_only: true, warnings: true }));
  assert.match(warn, /\[Console\] Warning: deprecated call/);
  const bad = await s.call('get_console_output', { target_studio_id: 'mac:a', since: 'yesterday-ish' });
  assert.match(textOf(bad), /since must be an ISO time or Unix seconds, not 'yesterday-ish'\./);
  const none = await s.call('get_console_output', { target_studio_id: 'mac:a', since: '1800000000' });
  assert.match(textOf(none), /^No output in Edit since 2027-01-15T08:00:00\.000Z\.$/);

  const described = s.tool('get_console_output').describe(mac.tools.find((x) => x.name === 'get_console_output'));
  assert.deepEqual(Object.keys(described.inputSchema.properties), ['studio_id', 'errors_only', 'warnings', 'since', 'tail']);
  assert.match(s.tool('start_stop_play').describe(mac.tools.find((x) => x.name === 'start_stop_play')).description, /^Studio's start_stop_play\. Queue with wait_for_playtest before starting\./);
  assert.equal(s.tool('get_console_output').readOnly, true);
  assert.equal(s.tool('start_stop_play').readOnly, false);

  // Observe mode never sends the execute_luau the typed read needs.
  const o = setup([fakeBackend('pc', [{ id: 'b', name: 'B' }])], { mode: 'observe' });
  t.after(o.stop);
  const refused = await o.call('get_console_output', { target_studio_id: 'pc:b', errors_only: true });
  assert.match(textOf(refused), /\(fixed in code: tools\.GATEWAY_MODE\)$/);
});

test('a Studio that leaves the list ends its playtest turn', async (t) => {
  const mac = fakeBackend('mac', [{ id: 'a', name: 'A' }]);
  const s = setup([mac]);
  t.after(s.stop);
  await s.studios.list();
  const granted = await s.json('wait_for_playtest', { target_studio_id: 'mac:a', wait_seconds: 0 });
  assert.equal(granted.status, 'granted');
  mac.studios = [];
  await s.studios.list();
  assert.equal(s.feature.playtests.holderOf('mac:a'), null);
  assert.equal(s.decisions('playtests.PLAYTESTS_STUDIO_GONE_ENDS_TURN')[0].action, 'close');
  const after = JSON.parse(textOf(await s.call('wait_for_playtest', { target_studio_id: 'mac:a', ticket: granted.ticket, release: true })));
  assert.match(after.note, /Nothing to release: 'mac:a' is no longer open/);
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

test('an unused Play turn does not end while a call runs in any Studio of its multi-client test', async (t) => {
  let now = Date.parse('2026-12-09T19:03:00Z');
  const mac = fakeBackend('mac', [{ id: 'a', name: 'A' }, { id: 'server', name: 'A server' }]);
  const s = setup([mac], { now: () => now });
  t.after(s.stop);
  s.studios.sessionOf = () => ['mac:a', 'mac:server'];
  await s.json('wait_for_playtest', { target_studio_id: 'mac:a', label: 'duel', wait_seconds: 0 });
  await s.call('start_stop_play', { target_studio_id: 'mac:a', is_start: true });
  now += 11 * 60 * 1000;
  await s.studios.busyWhile('mac:server', async () => {
    await s.feature.playtests.queue.sweep();
    assert.equal(s.feature.playtests.holderOf('mac:a').state, 'playing', "a call runs in the test's server");
  });
  await s.feature.playtests.queue.sweep();
  assert.equal(s.feature.playtests.holderOf('mac:a'), null, 'nothing runs in any of them: unused');
});

test("Places agents can't playtest: no turn, no Play and no automatic pick in a window an agent opened of a listed place; stopping still works", async (t) => {
  const mac = fakeBackend('mac', [{ id: 'map', name: 'Big Map', place: place(1, 'Big Map') }, { id: 'game', name: 'Guns', place: place(2, 'Guns') }]);
  const s = setup([mac], { values: { global: { 'playtests.placesAgentsCantPlaytest': ['1'] }, machines: { mac: { 'machines.mode': 'both' } } }, hooks: { openedAs: () => ({ launched: true }) } });
  t.after(s.stop);
  await s.studios.list();
  const waited = await s.json('wait_for_playtest', { target_studio_id: 'mac:map', wait_seconds: 0 });
  assert.deepEqual([waited.ok, waited.reason, waited.place_id], [false, 'place_off_limits', 1]);
  assert.match(waited.error, /^Place 1 is on the Places agents can't playtest list in Settings/);
  const played = await s.call('start_stop_play', { target_studio_id: 'mac:map', is_start: true });
  assert.deepEqual([played.isError, played.structuredContent.reason], [true, 'place_off_limits']);
  assert.notEqual((await s.call('start_stop_play', { target_studio_id: 'mac:map', is_start: false })).structuredContent?.reason, 'place_off_limits');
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

test('DEVICES_UPDATES_WAIT_FOR_TESTS: wait_for_playtest never picks a Studio on a machine whose app is about to update', async (t) => {
  const s = setup([fakeBackend('mac', [{ id: 'a', name: 'A', place: place(1) }])]);
  t.after(s.stop);
  s.router.use({ hooks: { hostUpdating: () => ({ version: '3.2.0' }) } });
  const refused = await s.json('wait_for_playtest', { wait_seconds: 0 });
  assert.equal(refused.reason, 'no_studio');
  assert.match(refused.studios[0].excluded, /'mac' is about to update its app to 3\.2\.0/);
  s.router.use({ hooks: { hostUpdating: () => null } });
  assert.doesNotMatch(JSON.stringify(await s.json('wait_for_playtest', { wait_seconds: 0 })), /about to update/);
});
