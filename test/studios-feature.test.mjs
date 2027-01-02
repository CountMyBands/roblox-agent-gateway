// The studios feature against fake machines behind the real Router: the
// list_roblox_studios fields v2 gives (place, agentPlay, testCopy, autoPick,
// unresponsive details, notes, compact flags), place reads, naming Studios
// that cannot be asked, the call guard (fail fast, synthetic state, strikes),
// re-checks, the all-stuck restart, Studios leaving the list, and the
// lookups other features use. Nothing touches a real machine.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Router } from '../src/core/router.js';
import { createFeature } from '../src/features/studios/index.js';
import { HEALTH_CLOSED_WINDOW_HIDE_MS, HEALTH_MAP_LIST_REFRESH_MS, HEALTH_MAP_PLAY_MODE_EVERY_MS, HEALTH_QUARANTINE_RECHECK_MS } from '../src/constants/health.js';
import { PLAYTESTS_WARMUP_STARTUP_GRACE_MS } from '../src/constants/playtests.js';
import { STUDIO_LAUNCH_START_PAGE_SETTLE_MS } from '../src/constants/launches.js';

const text = (value, isError = false) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], isError });
const timeout = () => new McpError(ErrorCode.RequestTimeout, 'Request timed out');
const textOf = (r) => (r?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const STUDIO_TOOLS = ['list_roblox_studios', 'get_studio_state', 'execute_luau', 'echo', 'start_stop_play', 'get_console_output'];

/**
 * A machine whose Studio MCP server is a function: studios are {id, name?,
 * place?, stuck?, mode?}; place is the report LUAU place-info returns.
 */
function fakeBackend(id, studios, { remote = false } = {}) {
  const b = {
    id, label: `${id} label`, enabled: true, state: 'connected', remote, generation: 0, restarts: [], calls: [],
    studios,
    tools: STUDIO_TOOLS.map((name) => ({ name, inputSchema: { type: 'object', properties: name === 'list_roblox_studios' ? {} : { studio_id: { type: 'string' } } } })),
    async call(tool, args) {
      b.calls.push({ tool, args });
      if (tool === 'list_roblox_studios') return text({ studios: b.studios.map((s) => ({ id: s.id, ...(s.name !== undefined ? { name: s.name } : {}) })) });
      const s = b.studios.find((x) => x.id === args.studio_id);
      if (!s) return text(`Studio ${args.studio_id} not found`, true);
      if (s.stuck) throw timeout();
      if (tool === 'get_studio_state') return text(`- Current Studio Mode: ${s.mode ?? 'Edit'}\n- Available DataModels: ${s.mode === 'Play' ? 'Client, Server' : 'Edit'}`);
      if (tool === 'execute_luau' && s.noPlaceOpen) return text('Place is not open', true);
      if (tool === 'execute_luau' && String(args.code).includes('gateway:place-info')) return s.place ? text(JSON.stringify(s.place)) : text('PLACE_ERROR: no place');
      return text({ ran: tool, studio: s.id });
    },
    async answersPing() { return true; },
    async restartIfSilent() { return 'answers'; },
    async restart(reason) { b.restarts.push(reason); return true; },
    async connect() { return true; },
    summary() { return { name: id }; },
  };
  return b;
}

const place = (placeId, name = `Place ${placeId}`) => ({ placeId, universeId: placeId * 10, creatorId: 7, creatorType: 'User', name });

function fakeClock(start = 1_700_000_000_000) {
  let t = start;
  let timers = [];
  return {
    now: () => t,
    set: (v) => { t = v; },
    setTimer(fn, ms) { const h = { at: t + ms, fn }; timers.push(h); return h; },
    clearTimer(h) { timers = timers.filter((x) => x !== h); },
    pending: () => timers.map((x) => x.at - t).sort((a, b) => a - b),
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((x) => x !== due);
        t = due.at;
        due.fn();
        for (let i = 0; i < 20; i++) await Promise.resolve();
      }
      t = end;
    },
  };
}

function setup(backends, { values = {}, deps = {}, mode = 'full' } = {}) {
  const rules = createRegistry();
  rules.useValues({ global: values.global ?? {}, machines: values.machines ?? {} });
  const activity = new Activity(rules);
  const router = new Router({ rules, activity, backends, mode });
  const clock = deps.clock ?? fakeClock();
  const feature = createFeature({ rules, activity, router, machines: router.backends, deps: { clock, ...deps } });
  // fresh: each list asks the machines now, as these cases change them between lists (HEALTH_LIST_FROM_MAP cases pass fresh: false).
  const list = async (args = {}) => JSON.parse(textOf(await feature.tools[0].handler({ fresh: true, ...args })));
  const decisions = (reason) => activity.list().filter((e) => e.kind === 'decision' && (e.rule === reason || e.constant === reason));
  return { rules, activity, router, clock, feature, studios: feature.studios, list, decisions };
}

test('list_roblox_studios gives v2\'s fields: place, agentPlay, autoPick, testCopy, and each note once', async () => {
  const pc = fakeBackend('pc', [{ id: 'a', name: 'Hollow Game', place: place(111, 'Hollow Game') }, { id: 'b', name: 'Obby', place: place(222, 'Obby') }]);
  const mac = fakeBackend('mac', [{ id: 'c', name: 'Copy', place: place(111, 'Hollow Game') }, { id: 'd', name: 'Mine', place: place(111) }], { remote: true });
  const s = setup([pc, mac], {
    values: { machines: { pc: { 'tools.disabled': ['start_stop_play'] }, mac: { 'machines.mode': 'both' } } },
    deps: { hooks: { testCopyOf: (id) => (id === 'mac:c' ? { purpose: 'test' } : null) } },
  });
  const out = await s.list();
  assert.deepEqual(out.machines.map((m) => [m.name, m.autoPick, m.hub ?? false]), [['pc', false, true], ['mac', true, false]]);
  const a = out.studios.find((x) => x.target_studio_id === 'pc:a');
  assert.deepEqual(a, { target_studio_id: 'pc:a', name: 'Hollow Game', state: 'ok', agentPlay: false, autoPick: false, userStudio: true, place: { placeId: 111, universeId: 1110, creatorType: 'User', creatorId: 7 } });
  const c = out.studios.find((x) => x.target_studio_id === 'mac:c');
  assert.equal(c.testCopy, true);
  assert.equal(c.agentPlay, true);
  assert.equal(out.studios.find((x) => x.target_studio_id === 'mac:d').testCopy, undefined);
  // PLAYTESTS_ONLY_GATEWAY_WINDOWS: the user's own Studios are marked, never the test copy.
  assert.equal(out.studios.find((x) => x.target_studio_id === 'mac:d').userStudio, true);
  assert.equal(c.userStudio, undefined);
  assert.deepEqual(Object.keys(out.notes).sort(), ['agentPlay: false', 'autoPick: false', 'testCopy: true', 'userStudio: true']);
  assert.match(out.notes['userStudio: true'], /^The user's own Studio: never a test copy, and agents may not start Play in it/);
  assert.match(out.notes['agentPlay: false'], /Play is turned off for agents here \(the tool start_stop_play, turned off for machine 'pc'\)/);
  assert.equal(out.problems, undefined);
  // The place reads went to each Studio's Edit datamodel.
  assert.ok(pc.calls.some((c2) => c2.tool === 'execute_luau' && c2.args.datamodel_type === 'Edit' && c2.args.studio_id === 'a'));

  const compact = await s.list({ compact: true });
  assert.deepEqual(compact.machines, ['pc:connected,hub,noAutoPick', 'mac:connected']);
  assert.deepEqual(compact.columns, ['target_studio_id', 'name', 'placeId', 'flags']);
  assert.deepEqual(compact.studios, [['pc:a', 'Hollow Game', 111, 'noPlay,noAutoPick,userStudio'], ['pc:b', 'Obby', 222, 'noPlay,noAutoPick,userStudio'], ['mac:c', 'Hollow Game (test copy): test', 111, 'testCopy'], ['mac:d', 'Mine', 111, 'userStudio']]);
});

test('places: an unpublished place is a problem, untitled windows are named by place or process, and observe mode reads nothing', async () => {
  const pc = fakeBackend('pc', [
    { id: 'u', name: 'Game', place: { placeId: 0, universeId: 0, creatorId: 0, creatorType: 'User', name: 'Game' } },
    { id: 'untitled', place: place(333, 'Tower') },
    { id: 'silent' },
  ]);
  const s = setup([pc], {
    deps: { listStudioProcesses: async () => [{ pid: 9, title: 'Lost.rbxl - Roblox Studio', file: 'C:\\Games\\Lost.rbxl', age: 120 }] },
  });
  const out = await s.list();
  const by = Object.fromEntries(out.studios.map((x) => [x.target_studio_id, x]));
  assert.match(by['pc:u'].placeProblem, /this place is not published \(PlaceId is 0\)/);
  assert.equal(by['pc:u'].place, null);
  assert.equal(by['pc:untitled'].name, 'Tower', 'an untitled window is named after the place it reported');
  assert.match(by['pc:silent'].placeProblem, /could not read the place from pc:silent: .*no place/);

  // requirePlace: a fresh validated place is used as is; an unpublished one throws.
  assert.equal((await s.studios.requirePlace('pc:untitled')).placeId, 333);
  await assert.rejects(s.studios.requirePlace('pc:u'), /not published/);

  const quiet = fakeBackend('pc', [{ id: 'a', name: 'A', place: place(1) }]);
  const o = setup([quiet], { mode: 'observe' });
  const listed = await o.list();
  assert.equal(listed.studios[0].place, null);
  assert.equal(quiet.calls.some((c) => c.tool === 'execute_luau'), false, 'observe mode sends no execute_luau of its own');
});

test('a Studio that cannot be named gets its process by elimination', async () => {
  const pc = fakeBackend('pc', [{ id: 'k', name: 'Hollow Game', place: place(111, 'Hollow Game') }, { id: 'x' }]);
  const s = setup([pc], {
    values: { global: { 'tools.disabled': ['execute_luau'] } },
    deps: { listStudioProcesses: async () => [{ pid: 1, title: 'Hollow Game - Roblox Studio', placeId: 111 }, { pid: 2, title: 'Roblox Studio', age: 50 }] },
  });
  const out = await s.list();
  const x = out.studios.find((r) => r.target_studio_id === 'pc:x');
  assert.deepEqual(x.identity, { pid: 2, title: 'Roblox Studio', processUptimeSeconds: 50 });
  assert.match(x.name, /^Unidentified Studio \(pid 2 "Roblox Studio" up 50s, listed for 0s\)$/);
});

test('guardCall: two timeouts quarantine a Studio; calls then fail fast, get_studio_state answers from what is known, and a re-check lifts it', async () => {
  const pc = fakeBackend('pc', [{ id: 'a', name: 'A', place: place(1) }, { id: 'b', name: 'B', place: place(2) }]);
  const s = setup([pc]);
  await s.list();
  const t = s.studios.parse('pc:a');
  const send = () => pc.call('echo', { studio_id: 'a' });
  pc.studios[0].stuck = true;
  await assert.rejects(s.studios.guardCall(t, 'echo', 1000, send), /timed out/);
  assert.equal(s.studios.markedText('pc:a'), ' It is now marked unresponsive and is being re-checked.');
  assert.equal(s.studios.status('pc:a'), 'unresponsive');
  await assert.rejects(s.studios.guardCall(t, 'echo', 1000, send), /timed out/);
  assert.equal(s.studios.isQuarantined('pc:a'), true);
  assert.equal(s.studios.markedText('pc:a'), ' It is now quarantined: further calls to it fail fast until it answers again.');

  const before = pc.calls.length;
  const fast = await s.studios.guardCall(t, 'echo', 1000, send);
  assert.equal(pc.calls.length, before, 'nothing was sent');
  assert.equal(fast.isError, true);
  assert.match(textOf(fast), /^Studio pc:a is not responding: likely loading, a modal dialog, or a busy main thread \(unresponsive since .*; last error: .*Request timed out\)\. Quarantined until .*rejoins by itself as soon as it answers\. The call was not sent\..*\(fixed in code: health\.HEALTH_QUARANTINE_AFTER\)$/s);
  const state = await s.studios.guardCall(t, 'get_studio_state', 1000, send);
  assert.match(textOf(state), /^- Current Studio Mode: Unknown \(not responding\)\n- Available DataModels: none\nStudio pc:a is connected \(listed by machine 'pc''s Studio MCP server since /);
  assert.equal(s.decisions('health.HEALTH_QUARANTINE_AFTER').filter((d) => d.action === 'refuse').length, 1);

  // The list shows it unresponsive, with its last place marked stale and the note.
  const row = (await s.list()).studios.find((r) => r.target_studio_id === 'pc:a');
  assert.equal(row.state, 'unresponsive');
  assert.equal(row.place.stale, true);
  assert.ok(row.quarantinedUntil && row.since && row.listedSince);
  assert.match(row.note, /Connected but not answering/);

  // It answers again: the background re-check lists it, asks its state, and lifts the quarantine.
  pc.studios[0].stuck = false;
  await s.clock.advance(HEALTH_QUARANTINE_RECHECK_MS);
  assert.equal(s.studios.isQuarantined('pc:a'), false);
  assert.equal(s.studios.status('pc:a'), 'idle');
});

test('a Studio still loading: the place read and its re-checks go unanswered, and the first call somebody makes is sent, not refused', async () => {
  const pc = fakeBackend('pc', [{ id: 'a', name: 'A', place: place(1), stuck: true }]);
  const s = setup([pc]);
  await s.list();
  await s.clock.advance(HEALTH_QUARANTINE_RECHECK_MS);
  assert.ok(pc.calls.filter((c) => c.tool === 'get_studio_state').length >= 2, 'it was re-checked');
  assert.equal(s.studios.status('pc:a'), 'unresponsive');
  assert.deepEqual(s.studios.stuckStudios().map((x) => x.targetStudioId), ['pc:a']);
  const reads = () => pc.calls.filter((c) => c.tool === 'execute_luau').length;
  const before = reads();
  await s.list();
  assert.equal(reads(), before, 'no place read is piled onto it');

  // A test copy's code sync: sent while the place is still loading, answered once it has loaded.
  let loaded = () => {};
  const loading = new Promise((resolve) => { loaded = () => resolve(undefined); });
  const sync = s.studios.guardCall(s.studios.parse('pc:a'), 'execute_luau', 80_000, async () => { await loading; return text('synced'); });
  await s.clock.advance(HEALTH_QUARANTINE_RECHECK_MS * 2);
  assert.equal(s.studios.isQuarantined('pc:a'), false);
  pc.studios[0].stuck = false;
  loaded();
  assert.equal(textOf(await sync), 'synced');
  assert.equal(s.studios.status('pc:a'), 'idle');
});

test('guardCall: a Play transition, or a timeout while another call runs, adds no strike; a full call timeout counts double', async () => {
  const pc = fakeBackend('pc', [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  const s = setup([pc]);
  await s.list();
  const t = s.studios.parse('pc:a');
  await assert.rejects(s.studios.guardCall(t, 'start_stop_play', 300000, async () => { throw timeout(); }));
  assert.equal(s.studios.isUnresponsive('pc:a'), false, 'transitions are slow on purpose');

  let release;
  const running = s.studios.guardCall(t, 'echo', 1000, () => new Promise((resolve) => { release = resolve; }));
  assert.equal(s.studios.busy('pc:a'), 1);
  assert.equal(s.studios.status('pc:a'), 'busy');
  await assert.rejects(s.studios.guardCall(t, 'echo', 1000, async () => { throw timeout(); }));
  assert.equal(s.studios.isUnresponsive('pc:a'), false, 'busy is not stuck');
  // A crashed window that several agents keep calling: nothing answers at all, so the next call does not wait too.
  await assert.rejects(s.studios.guardCall(t, 'echo', 300000, async () => { throw timeout(); }));
  assert.equal((await s.studios.guardCall(t, 'echo', 300000, async () => text('sent'))).isError, true);
  release(text('done'));
  await running;
  assert.equal(s.studios.isUnresponsive('pc:a'), false, 'the call that was open all along answered: not stuck after all');
  assert.ok(s.studios.lastCallAt('pc:a'));

  const b = s.studios.parse('pc:b');
  await assert.rejects(s.studios.guardCall(b, 'echo', 90000, async () => { throw timeout(); }));
  assert.equal(s.studios.isQuarantined('pc:b'), true, 'health.callTimeoutMs waited out counts as two strikes');
});

test('every Studio on a machine stuck: nothing restarts by itself; each window is "not answering" until the user restarts it (2026-12-07)', async () => {
  const pc = fakeBackend('pc', [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  const s = setup([pc]);
  await s.list();
  const fail = async () => { throw timeout(); };
  await assert.rejects(s.studios.guardCall(s.studios.parse('pc:a'), 'echo', 90000, fail));
  await assert.rejects(s.studios.guardCall(s.studios.parse('pc:b'), 'echo', 90000, fail));
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(pc.restarts.length, 0, 'no automatic restart');
  assert.equal(s.activity.list().some((e) => e.kind === 'decision' && e.action === 'restart'), false);
  assert.notEqual(s.studios.healthMonitor.state('pc:a').state, 'ok', 'the window shows it is not answering');
  assert.notEqual(s.studios.healthMonitor.state('pc:b').state, 'ok');
});

test('a Studio leaving its machine\'s list is forgotten and announced; lookups report machine, window age and status', async () => {
  const pc = fakeBackend('pc', [{ id: 'a', name: 'A', place: place(1) }, { id: 'b', name: 'B', place: place(2) }]);
  const s = setup([pc], { deps: { hooks: { openedAs: (id) => (id === 'pc:b' ? { launched: true, connectedAt: Date.UTC(2023, 10, 14) } : null) } } });
  const startedAt = s.clock.now();
  const gone = [];
  s.studios.onGone((id) => gone.push(id));
  await s.list();
  assert.equal(s.studios.machine('pc:a')?.id, 'pc');
  assert.equal(s.studios.machineOf('pc:a'), 'pc');
  assert.equal(s.studios.isIdle('pc:a'), true);
  assert.deepEqual(s.studios.windowOpenedAt('pc:a'), { at: startedAt, from: 'beforeGateway' });
  assert.equal(s.studios.windowOpenedAt('pc:b').from, 'launch');
  assert.equal(s.studios.windowAgeMs('pc:a'), 0);

  // A window first listed well after the gateway started is young.
  s.clock.set(startedAt + PLAYTESTS_WARMUP_STARTUP_GRACE_MS + 5000);
  pc.studios.push({ id: 'c', name: 'C' });
  await s.list();
  assert.equal(s.studios.windowOpenedAt('pc:c').from, 'listed');
  s.clock.set(s.clock.now() + 2000);
  assert.equal(s.studios.windowAgeMs('pc:c'), 2000);

  pc.studios = pc.studios.filter((x) => x.id !== 'a');
  await s.list();
  assert.deepEqual(gone, ['pc:a']);
  assert.equal(s.studios.status('pc:a'), 'gone');
  assert.deepEqual(s.studios.place('pc:a'), { place: null });
  assert.equal(await s.studios.studioClosed('pc:a'), true);
  assert.equal(await s.studios.studioClosed('pc:b'), false);
  assert.deepEqual(await s.studios.studioState('pc:b'), { mode: 'Edit', available: ['Edit'] });

  const snap = s.studios.snapshot();
  assert.deepEqual(snap.map((r) => r.target_studio_id), ['pc:b', 'pc:c']);
  assert.equal(snap[0].status, 'idle');
  assert.equal(snap[0].place.placeId, 2);
});

test('a machine that fails to list keeps its Studios; parse refuses unknown machines in v2\'s words', async () => {
  const pc = fakeBackend('pc', [{ id: 'a', name: 'A' }]);
  const s = setup([pc]);
  await s.list();
  const original = pc.call;
  pc.call = async (tool, args) => (tool === 'list_roblox_studios' ? text('boom', true) : original(tool, args));
  // HEALTH_LIST_FROM_MAP: fresh asks the machine now; its last Studios stay, with why its list failed.
  const out = await s.list({ fresh: true });
  assert.deepEqual(out.problems, ['pc: boom']);
  assert.deepEqual(out.studios.map((x) => x.target_studio_id), ['pc:a']);
  assert.equal(s.studios.isListed('pc:a'), true);
  assert.match(s.studios.parse('nope:a').problem, /Machine 'nope' from target_studio_id 'nope:a' is not enabled in the gateway\./);
  assert.match(s.studios.parse('a').problem, /Invalid target_studio_id 'a'\. Call list_roblox_studios and use the full machine-prefixed id, for example 'pc:<id>'\./);
  assert.match(s.feature.tools[0].description, /Open Studios on every machine \(pc\)/);
});

test('HEALTH_CLOSED_WINDOW_HIDE_MS and HEALTH_MAP_LIST_REFRESH_MS: a window the gateway closed leaves at once; one that closed on its own leaves at the next map refresh', async () => {
  const pc = fakeBackend('pc', [{ id: 'a', name: 'Hollow Game' }, { id: 'b', name: 'Obby' }, { id: 'c', name: 'Sim' }]);
  const s = setup([pc]);
  const gone = [];
  s.studios.onGone((id) => gone.push(id));
  await s.list();
  const ids = () => s.studios.snapshot().map((r) => r.target_studio_id).sort();
  assert.deepEqual(ids(), ['pc:a', 'pc:b', 'pc:c']);
  // Closed by the gateway: gone now, with its listeners told, though the machine still lists it for a moment.
  s.studios.closed('pc:a');
  assert.deepEqual(ids(), ['pc:b', 'pc:c']);
  assert.deepEqual(gone, ['pc:a']);
  await s.list();
  assert.deepEqual(ids(), ['pc:b', 'pc:c'], 'the stale listing is not believed');
  assert.equal((await s.list()).studios.some((x) => x.target_studio_id === 'pc:a'), false);
  // Past the hide time a window still listed is really open again.
  await s.clock.advance(HEALTH_CLOSED_WINDOW_HIDE_MS + 1);
  await s.list();
  assert.deepEqual(ids(), ['pc:a', 'pc:b', 'pc:c']);
  // b closes on its own: the map's read asks the machine again (at most every HEALTH_MAP_LIST_REFRESH_MS).
  pc.studios = pc.studios.filter((x) => x.id !== 'b');
  await s.clock.advance(HEALTH_MAP_LIST_REFRESH_MS);
  const before = pc.calls.filter((c) => c.tool === 'list_roblox_studios').length;
  s.studios.refreshListsInBackground();
  s.studios.refreshListsInBackground();
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.equal(pc.calls.filter((c) => c.tool === 'list_roblox_studios').length, before + 1, 'once per refresh period');
  assert.deepEqual(ids(), ['pc:a', 'pc:c']);
  assert.ok(gone.includes('pc:b'));
});

test('HEALTH_MAP_PLAY_MODE_EVERY_MS: while the map is read, each idle window\'s mode is read at most that often, a stuck one never counts against it, and a closed one is forgotten', async () => {
  const pc = fakeBackend('pc', [{ id: 'a', name: 'Hollow Game', mode: 'Play' }, { id: 'b', name: 'Obby' }, { id: 'c', name: 'Sim' }]);
  const s = setup([pc]);
  await s.list();
  pc.studios[2].stuck = true; // stops answering after it was listed
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const asks = () => pc.calls.filter((c) => c.tool === 'get_studio_state').length;
  s.studios.refreshPlayModesInBackground();
  s.studios.refreshPlayModesInBackground();
  await settle();
  assert.equal(asks(), 3, 'one read per window per period');
  assert.deepEqual([s.studios.playModeOf('pc:a'), s.studios.playModeOf('pc:b'), s.studios.playModeOf('pc:c')], ['Play', 'Edit', null]);
  assert.equal(s.studios.status('pc:c'), 'idle', 'a window that did not answer the read is not marked unresponsive');
  // Play stops: the next round reads Edit.
  pc.studios[0].mode = 'Edit';
  await s.clock.advance(HEALTH_MAP_PLAY_MODE_EVERY_MS);
  s.studios.refreshPlayModesInBackground();
  await settle();
  assert.equal(asks(), 6);
  assert.equal(s.studios.playModeOf('pc:a'), 'Edit');
  // Nobody reads the map: the last mode goes stale and says nothing.
  await s.clock.advance(HEALTH_MAP_PLAY_MODE_EVERY_MS * 3 + 1);
  assert.equal(s.studios.playModeOf('pc:a'), null);
  // A closed window is forgotten.
  s.studios.closed('pc:b');
  s.studios.refreshPlayModesInBackground();
  await settle();
  assert.equal(s.studios.playModeOf('pc:b'), null);
});

test('STUDIO_LAUNCH_START_PAGE_HOLDS_NO_PLACE: startPageWindowOfProcess names a process\'s window only while it answers "Place is not open"', async () => {
  const pc = fakeBackend('pc', [{ id: 'sp', name: 'map place (placeId: 111)', place: place(111, 'map place') }]);
  const launchedAt = Date.UTC(2026, 11, 12, 9, 57);
  const s = setup([pc], {
    deps: {
      // The window the gateway launched for place 111: its process still names the place on its command line.
      listStudioProcesses: async () => [{ pid: 63, placeId: 111, commandLine: 'RobloxStudioBeta.exe -task EditPlace -placeId 111', title: 'Roblox Studio', age: 600 }],
      hooks: { openedAs: (id) => (id === 'pc:sp' ? { launched: true, pid: 63, launchedAt, place: { place_id: 111 } } : null) },
    },
  });
  s.clock.set(launchedAt + 600_000);
  await s.list();
  assert.equal(await s.studios.startPageWindowOfProcess('pc', 63), null, 'its place is open');
  pc.studios.find((x) => x.id === 'sp').noPlaceOpen = true;
  assert.equal(await s.studios.startPageWindowOfProcess('pc', 63), 'pc:sp', 'the place closed: on its Start Page');
  assert.equal(await s.studios.startPageWindowOfProcess('pc', 64), null, 'another process');
  assert.equal(await s.studios.startPageWindowOfProcess('mac', 63), null, 'another machine');
});

test('a Studio with no window left that shows what it has open, by its title or its own log, never hides which process a new empty Studio is', async () => {
  // 62: a place opened from its home screen (no file on its command line), and its tool link never came back.
  const file = 'C:\\places\\harbor-20261230-122422.v3.rbxl';
  for (const [title, log, told] of [[`${file} - Roblox Studio`, null, true], [`${file} @ 30 Dec 2026 - Roblox Studio`, null, true], [null, file, true], ['Roblox Studio', null, false], [null, null, false]]) {
    const pc = fakeBackend('pc', [{ id: 'sp', noPlaceOpen: true }]);
    const s = setup([pc], { deps: {
      listStudioProcesses: async () => [{ pid: 62, age: 3000, title }, { pid: 63, age: 20, title: title && 'Roblox Studio' }],
      withLogPlaces: async (_machine, list) => ({ procs: log ? list.map((p) => (p.pid === 62 ? { ...p, file: log, placeFrom: 'log' } : p)) : list, logProblem: null }),
    } });
    await s.list();
    assert.equal(await s.studios.startPageWindowOfProcess('pc', 63), told ? 'pc:sp' : null, `${title} ${log}`);
    assert.equal(await s.studios.startPageWindowOfProcess('pc', 62), null, 'nothing says which of two home screens it is: never a guess');
  }
});

test('two empty Studios left open from before never hide which window a new empty Studio has', async () => {
  const pc = fakeBackend('pc', [{ id: 'old1', noPlaceOpen: true }, { id: 'old2', noPlaceOpen: true }]);
  const procs = [{ pid: 61, age: 3000 }, { pid: 62, age: 2990 }];
  const s = setup([pc], { deps: { listStudioProcesses: async () => procs.map((p) => ({ ...p })) } });
  await s.list();
  await s.clock.advance(600_000);
  for (const p of procs) p.age += 600;
  procs.push({ pid: 63, age: 20 });
  assert.equal(await s.studios.startPageWindowOfProcess('pc', 63), null, 'its window is not listed yet');
  pc.studios.push({ ...pc.studios[0], id: 'new' });
  await s.list();
  assert.equal(await s.studios.startPageWindowOfProcess('pc', 63), 'pc:new');
  assert.equal(await s.studios.startPageWindowOfProcess('pc', 61), null, 'which old one is which stays unknown');
});

test('STUDIO_LAUNCH_START_PAGE_SETTLE_MS: startPageWindow finds a window listed since a launch that keeps answering "Place is not open"', async () => {
  const pc = fakeBackend('pc', [{ id: 'old', noPlaceOpen: true }, { id: 'harbor', name: 'Hollow Game', place: place(111, 'Hollow Game') }]);
  // 70 is the launch; 71 is another home screen that came up later (e.g. opened by a person).
  const s = setup([pc], { deps: { listStudioProcesses: async () => [{ pid: 70, age: 5 }, { pid: 71, age: 5 }], hooks: { openedAs: (id) => ({ 'pc:sp': { launched: true, pid: 70 }, 'pc:other': { launched: true, pid: 71 } })[id] ?? null } } });
  await s.list();
  await s.clock.advance(1000);
  const launchedAt = s.clock.now();
  pc.studios.push({ id: 'copy', name: 'harbor-20261205-120000.v3.rbxl' }, { id: 'other', noPlaceOpen: true }, { id: 'sp' });
  await s.list();
  assert.equal(await s.studios.startPageWindow('pc', launchedAt, 70), null, 'too new to tell from a copy still loading');
  await s.clock.advance(STUDIO_LAUNCH_START_PAGE_SETTLE_MS);
  assert.equal(await s.studios.startPageWindow('pc', launchedAt, 70), null, 'it answers with a place, and the other home screen is not this launch\'s');
  pc.studios.find((x) => x.id === 'sp').noPlaceOpen = true;
  assert.equal(await s.studios.startPageWindow('pc', launchedAt, 70), 'pc:sp', 'a window on the Start Page since the launch');
  assert.equal(await s.studios.startPageWindow('pc', s.clock.now(), 70), null, 'never one listed before the launch (the user’s own Start Page)');
  // PLAYTESTS_ONLY_GATEWAY_WINDOWS: agents are told plainly a Start Page window is no copy, and Play there is refused.
  const out = await s.list();
  assert.equal(out.studios.find((x) => x.target_studio_id === 'pc:old').startPage, true);
  assert.match(out.notes['startPage: true'], /^Studio on its Start Page: no place is open, so it is no test copy/);
  assert.equal(s.studios.ownerOf('pc:old'), 'startPage');
  assert.equal(s.studios.ownerOf('pc:harbor'), 'user');
  assert.equal(s.studios.ownerOf('pc:nope'), 'unknown');
});

test('a test copy with no place of its own (PlaceId 0) is named by its project, else its source place, never "Unidentified Studio"', async () => {
  const mac = fakeBackend('mac', [{ id: 'jb', name: 'jungle-base-20261206-010203.v3.rbxl' }, { id: 'old', name: 'x-20261206-010203.v3.rbxl' }], { remote: true });
  const s = setup([mac], {
    values: { machines: { mac: { 'machines.mode': 'both' } } },
    deps: { hooks: { testCopyOf: (id) => (id === 'mac:jb' ? { purpose: 'Retry GunStore', project: 'Jungle Base', placeId: '777' } : id === 'mac:old' ? { purpose: 'check', placeId: '777' } : null) } },
  });
  const out = await s.list();
  assert.equal(out.studios.find((x) => x.target_studio_id === 'mac:jb').name, 'Jungle Base (test copy): Retry GunStore');
  assert.equal(out.studios.find((x) => x.target_studio_id === 'mac:old').name, 'Place 777 (test copy): check');
});

test("the gateway's own reads keep a Studio busy but never in use: Devices showed Kim's own windows as an agent working while they were read over SSH (2026-12-06)", async () => {
  const igloo = fakeBackend('igloo', [{ id: 'late', name: 'its too soon for that', place: place(100000000000001) }], { remote: true });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const call = igloo.call;
  igloo.call = async (tool, args) => { if (tool === 'get_studio_state') await gate; return call(tool, args); };
  const s = setup([igloo]);
  await s.list();
  const reading = s.studios.studioState('igloo:late');
  await Promise.resolve();
  assert.equal(s.studios.busy('igloo:late'), 1, 'other probes still leave it alone');
  assert.equal(s.studios.inUse('igloo:late'), false, 'but nobody is working in it');
  assert.equal(s.studios.status('igloo:late'), 'idle');
  release();
  await reading;
  // An agent's own call does make it in use (the router sends it through the studios feature's guard, as gateway.js wires it).
  s.router.hooks.guardCall = s.studios.guardCall;
  let agentRelease;
  const agentGate = new Promise((resolve) => { agentRelease = resolve; });
  igloo.call = async (tool, args) => { if (tool === 'echo') await agentGate; return call(tool, args); };
  const agentCall = s.router.call('echo', { target_studio_id: 'igloo:late' });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.equal(s.studios.inUse('igloo:late'), true);
  agentRelease();
  await agentCall;
  assert.equal(s.studios.inUse('igloo:late'), false);
});

test('HEALTH_LIST_FROM_MAP: list_roblox_studios answers from what each machine listed last, with as_of; fresh asks again', async () => {
  const pc = fakeBackend('pc', [{ id: 'a', name: 'Hollow Game', place: place(111, 'Hollow Game') }]);
  const s = setup([pc]);
  const listCalls = () => pc.calls.filter((c) => c.tool === 'list_roblox_studios').length;
  const first = await s.list({ fresh: false });
  assert.equal(listCalls(), 1, 'a machine not listed since its link came up is asked first');
  assert.match(first.as_of, /^\d{4}-\d\d-\d\dT/);
  assert.equal(first.machines[0].as_of, first.as_of);
  assert.deepEqual(first.studios.map((x) => x.target_studio_id), ['pc:a']);
  pc.studios = [{ id: 'a', name: 'Hollow Game', place: place(111, 'Hollow Game') }, { id: 'b', name: 'Obby', place: place(222, 'Obby') }];
  const second = await s.list({ fresh: false });
  assert.equal(listCalls(), 1, 'the second list answers from the map without asking');
  assert.deepEqual(second.studios.map((x) => x.target_studio_id), ['pc:a']);
  const compact = await s.list({ fresh: false, compact: true });
  assert.equal(compact.as_of, first.as_of);
  const fresh = await s.list({ fresh: true });
  assert.equal(listCalls(), 2);
  assert.deepEqual(fresh.studios.map((x) => x.target_studio_id), ['pc:a', 'pc:b']);
});

test('HEALTH_LIST_FROM_MAP: a failed call on a window that left the list names its replacement (replaced_by) or the Studios open now', async () => {
  const pc = fakeBackend('pc', [{ id: 'a', name: 'Hollow Game' }, { id: 'b', name: 'Obby' }]);
  const s = setup([pc]);
  s.router.use({ hooks: { targetGone: s.studios.targetGone } });
  await s.list({ fresh: false });
  assert.equal(await s.studios.targetGone('pc:a'), null, 'a listed window is not gone');
  // 'a' reconnected under a new id with the same name: replaced_by.
  pc.studios = [{ id: 'a2', name: 'Hollow Game' }, { id: 'b', name: 'Obby' }];
  const replaced = await s.studios.targetGone('pc:a');
  assert.equal(replaced?.replacedBy, 'pc:a2');
  assert.match(replaced?.text ?? '', /'pc:a' is no longer open on pc: the same window is listed as 'pc:a2' now \(replaced_by\)/);
  // 'b' closed: the Studios open now, with when the list came back.
  pc.studios = [{ id: 'a2', name: 'Hollow Game' }];
  const gone = await s.studios.targetGone('pc:b');
  assert.equal(gone?.replacedBy, null);
  assert.match(gone?.text ?? '', /'pc:b' is not open on pc \(its Studio list as of \d{4}-.+\)\. Open there now: 'pc:a2' \(Hollow Game\)/);
  // Through the router: the Studio's own error, then what the gateway knows, and the fault is the caller's.
  const r = await s.router.call('get_studio_state', { target_studio_id: 'pc:b', intent: 'Check a closed window answers with the open ones' });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /Studio b not found[\s\S]*'pc:b' is not open on pc/);
  const call = s.activity.list().filter((e) => e.kind === 'event' && e.type === 'call').at(-1);
  assert.equal(call?.fault, 'yours');
});

test('playtests.transitionWaitSeconds: execute_luau, search_game_tree and script_read wait while Play starts or stops in that Studio; 0 sends at once', async () => {
  const pc = fakeBackend('pc', [{ id: 'a', name: 'Hollow Game' }]);
  const s = setup([pc], { values: { global: { 'playtests.transitionWaitSeconds': 2 } } });
  s.router.use({ hooks: { transitionBarrier: s.studios.transitionBarrier } });
  await s.list();
  const sent = (code) => pc.calls.some((c) => c.tool === 'execute_luau' && c.args.code === code);
  const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  /** @type {() => void} */
  let release = () => {};
  const transition = s.studios.transitionWhile('pc:a', () => new Promise((r) => { release = () => r(undefined); }));
  const held = s.router.call('execute_luau', { target_studio_id: 'pc:a', code: 'held', intent: 'Read a value after Play starts' });
  const state = s.router.call('get_studio_state', { target_studio_id: 'pc:a', intent: 'Check the mode while Play starts' });
  await tick();
  assert.equal(sent('held'), false, 'held while Play starts');
  assert.equal((await state).isError, false, 'get_studio_state is not held');
  release();
  await transition;
  assert.equal((await held).isError, false);
  assert.ok(sent('held'));
  assert.match(s.decisions('playtests.transitionWaitSeconds').at(-1)?.summary ?? '', /Held 'execute_luau' on pc:a for 0 s until Play finished starting or stopping/);

  // A transition longer than the rule: sent after it, and the Decision says so.
  const long = s.studios.transitionWhile('pc:a', () => new Promise((r) => { release = () => r(undefined); }));
  const late = s.router.call('execute_luau', { target_studio_id: 'pc:a', code: 'late', intent: 'Read a value after Play starts' });
  await tick();
  assert.equal(sent('late'), false);
  await s.clock.advance(2000);
  await late;
  assert.ok(sent('late'));
  assert.match(s.decisions('playtests.transitionWaitSeconds').at(-1)?.summary ?? '', /Sent 'execute_luau' to pc:a after 2 s: Play was still starting or stopping/);
  // Off: sent at once.
  s.rules.useValues({ global: { 'playtests.transitionWaitSeconds': 0 }, machines: {} });
  await s.router.call('execute_luau', { target_studio_id: 'pc:a', code: 'off', intent: 'Read a value now' });
  assert.ok(sent('off'));
  release();
  await long;
});

test('get_studio_state that times out while Play starts or stops, or another call runs, answers that state (not an error); otherwise the unresponsive state', async () => {
  const pc = fakeBackend('pc', [{ id: 'a', name: 'Hollow Game' }]);
  const s = setup([pc]);
  s.router.use({ hooks: { guardCall: s.studios.guardCall, timeoutAnswer: s.studios.timeoutAnswer } });
  await s.list();
  pc.studios[0].stuck = true;
  /** @type {() => void} */
  let release = () => {};
  const transition = s.studios.transitionWhile('pc:a', () => new Promise((r) => { release = () => r(undefined); }));
  const during = await s.router.call('get_studio_state', { target_studio_id: 'pc:a', intent: 'Check the mode while Play starts' });
  assert.equal(during.isError, false);
  assert.equal(during.structuredContent?.state, 'transitioning');
  assert.match(textOf(during), /- State: transitioning\nStudio pc:a did not answer get_studio_state within \d+ s because Play is starting or stopping there/);
  const call = s.activity.list().filter((e) => e.kind === 'event' && e.type === 'call').at(-1);
  assert.equal(call?.fault, 'none');
  release();
  await transition;
  const busy = s.studios.busyWhile('pc:a', () => new Promise((r) => { release = () => r(undefined); }));
  const whileBusy = s.studios.timeoutAnswer('pc:a', 'get_studio_state', 15000);
  assert.equal(whileBusy?.isError, false);
  assert.match(textOf(whileBusy), /within 15 s because another call to it is still running/);
  release();
  await busy;
  assert.equal(s.studios.timeoutAnswer('pc:a', 'get_studio_state', 15000)?.isError, true);
  assert.equal(s.studios.timeoutAnswer('pc:a', 'execute_luau', 15000), null);
});
