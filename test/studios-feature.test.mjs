// The studios feature against fake machines behind the real Router: the
// list_roblox_studios fields v2 gives (place, agentPlay, testCopy, autoPick,
// unresponsive details, notes, compact flags), place reads, naming Studios
// that cannot be asked, the call guard (fail fast, synthetic state, strikes),
// re-checks, the all-stuck restart, Studios leaving the list, and the
// lookups other features use. Nothing touches a real machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Router } from '../src/core/router.js';
import { createFeature } from '../src/features/studios/index.js';
import { HEALTH_QUARANTINE_RECHECK_MS } from '../src/constants/health.js';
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
