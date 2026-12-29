// run_playtest (src/features/scripted) against fakes: a game repo in a temp
// dir, a fake test-copies feature, a fake playtests feature and a fake
// forward that answers the harness protocol. Covers v2's run order (open,
// inject, units in Edit, queue, Play, ready, suites, console errors, stop,
// close), units only, spreading suites over copies, the open gap and copy
// cap, failures, a harness that never boots, a copy that won't open, no
// harness / no tests, 'all' (one per repo), reports, recent runs and the
// harness helpers. Nothing touches a real machine or file outside a temp dir.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../src/rules/catalog/index.js';
import playtestRules from '../src/rules/catalog/playtests.js';

/** The settings' defaults: copies one run spreads over, players in a multiplayer test, and the slots such a test holds. */
const defaultOf = (/** @type {string} */ id) => Number(playtestRules.find((r) => r.id === id)?.default);
const MAX_COPIES = defaultOf('playtests.scripted.maxCopiesPerRun');
const MAX_CLIENTS = defaultOf('playtests.scripted.maxClients');
const MULTI_SLOTS = MAX_CLIENTS + 1;
import { Activity } from '../src/core/activity.js';
import { createFeature } from '../src/features/scripted/index.js';
import { createRecordings } from '../src/features/images/recordings.js';
import {
  caseKind, caseLine, discoverTests, injectLuau, injectSteps, logLuau, luauLongString, mergeReports, multiCleanLuau, multiPollLuau, multiStartLuau, partition, pollLuau, readyLuau, requestLuau,
  omittedLine, salvageCases, suiteClients, suiteNames, summarize, unitLuau, unitPollLuau, overridesLuau, OVERRIDES_HEAD, suiteManual, suiteWire, wireLine, wireReadLuau, wireSampleLuau, wireStateLuau,
} from '../src/features/scripted/harness.js';
import { answerLines, compactAnswer } from '../src/features/scripted/answer.js';
import { parseOverrides, resolveModule } from '../src/features/scripted/overrides.js';
import {
  PLAYTESTS_SCRIPTED_COPY_OPEN_WAIT_SECONDS, PLAYTESTS_SCRIPTED_NOT_RUN_TEXT, PLAYTESTS_SCRIPTED_CLIENTS_NEVER_CONNECTED_TEXT,
  PLAYTESTS_SCRIPTED_OPEN_GAP_MS, PLAYTESTS_SCRIPTED_RECENT_RUNS, PLAYTESTS_SCRIPTED_TURN_WAIT_SECONDS,
  PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS, PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS, 
  PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_GRACE_MS, PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_POLL_MS,
  PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS, PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS, PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_TRIES, PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS,
  PLAYTESTS_SCRIPTED_STRANDED_GIVE_UP_MS, PLAYTESTS_SCRIPTED_STRANDED_RETRY_MS, PLAYTESTS_SCRIPTED_UNIT_REPORT_MAX_CHARS, PLAYTESTS_SCRIPTED_UNIT_REPORT_MESSAGE_CHARS,
  PLAYTESTS_SCRIPTED_NO_MACHINE_WAIT_MS, PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES, PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS,
  PLAYTESTS_SCRIPTED_QUOTE_CHARS, PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS, PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS, PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS,
  PLAYTESTS_SCRIPTED_ASSET_FAULT_PATTERN,
  PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES, PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES, PLAYTESTS_SCRIPTED_COPY_LOST_TEXT, PLAYTESTS_SCRIPTED_COPY_LOST_NOT_RUN_TEXT,
  PLAYTESTS_SCRIPTED_UNITS_ONLY_WHEN_ASKED_TEXT,
} from '../src/constants/playtests.js';
import { HEALTH_END_CALLS_ON_STUDIO_DISCONNECT_TEXT, HEALTH_MARKED_UNRESPONSIVE_TEXT } from '../src/constants/health.js';
import { AGENT_TEXT_REFUSALS_CALL_TIMED_OUT } from '../src/constants/agentText.js';
import { fill } from '../src/core/text.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-scripted-'));
const text = (value, isError = false) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], isError });
const textOf = (r) => (r?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');

/** A game repo with the harness, two units (and a .server script that is skipped), server and client suites. */
function makeRepo(root, { units = ['Alpha', 'Beta'], serverSuites = ['Round'], clientSuites = ['Hud'], harness = true, runnerLinked = false } = {}) {
  const server = path.join(root, 'src/Server/Services/Core/PlayTest');
  const client = path.join(root, 'src/Client/Controllers/Core/PlayTest');
  for (const d of [path.join(server, 'Units'), path.join(server, 'Suites'), path.join(client, 'Suites')]) fs.mkdirSync(d, { recursive: true });
  if (harness) {
    fs.writeFileSync(path.join(server, 'Service.lua'), 'return "service"');
    fs.writeFileSync(path.join(client, 'Controller.lua'), 'return "controller"');
    if (!runnerLinked) fs.writeFileSync(path.join(client, 'Runner.lua'), 'return "runner ]]"');
  }
  for (const u of units) fs.writeFileSync(path.join(server, 'Units', `${u}.lua`), `return "${u}"`);
  fs.writeFileSync(path.join(server, 'Units', 'Boot.server.lua'), 'print("skipped")');
  for (const s of serverSuites) fs.writeFileSync(path.join(server, 'Suites', `${s}.lua`), `return "${s}"`);
  for (const s of clientSuites) fs.writeFileSync(path.join(client, 'Suites', `${s}.luau`), `return "${s}"`);
  fs.writeFileSync(path.join(root, 'default.project.json'), '{}');
  return { server, client, projectPath: path.join(root, 'default.project.json') };
}

/**
 * Fakes for every dep. studio(target, code, datamodel) may override an
 * execute_luau answer (return undefined for the default).
 */
function setup({ projects, open, studio, now, turn, dataDir, place, children, sessions, close, stopPlay, startPlay, machines, values, allowed, others, clients, hostFor, quietWindow, resync, saveFirst, pipeline, studioAccount } = {}) {
  const rules = createRegistry();
  // machines(): the machines a copy may go to now (testCopies' playtestMachines); values: rule values (testCopies.maxPerMachine).
  if (values) rules.useValues(values);
  const activity = new Activity(rules);
  const calls = [];
  const touches = [];
  const syncs = []; // warm copies synced from disk before reuse (testCopies syncCopy), kept apart from calls
  const playing = new Map(); // target -> pids of its multi-client test's server and players, while the test runs
  let copyN = 0;
  const sent = new Map(); // target -> {id, names}
  const multi = new Map(); // target -> the multi-client test's request {Id, Names, Clients, BootSeconds, SuiteSeconds}
  const unitRuns = new Map(); // unit run id -> the answer its polls read (studio('units') or the default report)
  // place: () => {sha256, unsure?}: what a fresh copy would be made from (warm copies); without it, copies carry no hash and are never kept.
  const testCopies = {
    copies: {
      async open(args, callCtx) {
        calls.push({ tool: 'open_test_copy', args, callCtx });
        if (open) { const r = await open(args, copyN, callCtx); if (r) return r; }
        // After its room and download, the launch waits its turn in run_playtest's launch chain (Room.beforeLaunch), as copies.open does.
        await callCtx?.room?.beforeLaunch?.();
        callCtx?.room?.onLaunched?.();
        const target = `${args.machine ?? 'agent'}:copy${++copyN}`;
        return { ok: true, purpose: args.purpose, ...(place ? { snapshot: { place_id: 555, sha256: place().sha256 } } : {}), opened: { ok: true, status: 'connected', target_studio_id: target } };
      },
      ...(place ? { placeState: async (projectId) => { calls.push({ tool: 'placeState', projectId }); return { ok: true, ...place() }; } } : {}),
      // resync(target): what a warm copy's sync from disk answers (default: synced, nothing changed).
      syncCopy: async (args) => {
        syncs.push({ target: args.target_studio_id, at: calls.length });
        return resync ? resync(args.target_studio_id) : { ok: true, rojo_sync: { synced: true, method: 'once', changes: { added: 0, updated: 0, removed: 0, unapplied: 0 } } };
      },
      // touches: kept apart from calls (whose order tests compare), each with how many calls came before it.
      touch: (target) => { touches.push({ target, at: calls.length }); },
      // children(target): the multi-client test Studios beside a copy. Default: a started test's server and players
      // run until it reports (playing), then close by themselves.
      playChildren: async (target) => { calls.push({ tool: 'playChildren', target }); return { ok: true, pids: children ? children(target) : (playing.get(target) ?? []) }; },
      stopPlayChildren: async (target) => { const pids = children ? children(target) : (playing.get(target) ?? []); playing.delete(target); calls.push({ tool: 'stopPlayChildren', target, pids }); return { ok: true, stopped: pids }; },
      ...(machines ? { playtestMachines: () => machines() } : {}),
      // others(machine): copies agents opened there (openCount others), which run_playtest's slots leave room for.
      ...(others ? { openCount: (m, o) => (o?.others ? others(m) : 0) } : {}),
      // saveFirst(project): the hub save a run starts as it joins the line (copies.saveFirst).
      ...(saveFirst ? { saveFirst: (project) => { calls.push({ tool: 'saveFirst', project }); return saveFirst(project); } } : {}),
    },
  };
  const playtests = {
    tools: [
      { name: 'wait_for_playtest', async handler(args) { calls.push({ tool: 'wait_for_playtest', args }); return turn ? turn(args) : text({ ok: true, status: 'granted', ticket: 'pt_1' }); } },
      { name: 'set_emulated_device', async handler(args) { calls.push({ tool: 'set_emulated_device', args }); return text({ ok: true }); } },
      { name: 'start_stop_play', async handler(args, callCtx) {
        calls.push({ tool: 'start_stop_play', args, hasForward: typeof callCtx?.forward === 'function' });
        // stopPlay(target): a stop's own answer (a dropped machine link, say); undefined is the default answer.
        // startPlay(target): a start's own answer (Studio crashed as Play started, say).
        const own = !args.is_start && stopPlay ? stopPlay(args.target_studio_id) : args.is_start && startPlay ? startPlay(args.target_studio_id) : undefined;
        if (own !== undefined) return own;
        return text(args.is_start ? 'Started play. READY: Play mode is up.' : 'Stopped play. READY: Edit mode.');
      } },
    ],
  };
  const forward = async (name, args, o) => {
    const { target_studio_id: target, code = '', datamodel_type: dm } = args;
    const kind = name !== 'execute_luau' ? name
      : code.includes('settings().Network.IncomingReplicationLag') ? 'lag'
      : code.includes('PLAYERS_CONNECTED') ? 'players'
      : code.includes('OVERRIDES_ERROR') ? 'overrides'
      : code.includes('ExecuteMultiplayerTestAsync') ? 'multiStart'
      : code.includes('ServerStatsItem') ? 'wireSample'
      : code.includes('"NONE"') ? 'wireRead'
      : code.includes('local WANT =') ? 'wireState'
      : code.includes('"WAITING"') ? 'multiPoll'
      : code.includes('"CLEAN "') ? 'multiClean'
      : code.includes('Instance.new("ModuleScript")') ? 'inject'
      : code.includes('"ACKED"') ? 'unitsAck'
      : code.includes('UNITS_NOT_STARTED') ? 'unitsPoll'
      : code.includes('RunUnits') ? 'units'
      : code.includes('"READY"') ? 'ready'
      : code.includes('SetAttribute("Request"') ? 'request'
      : code.includes('"PENDING"') ? 'poll'
      : code.includes('LogService') ? 'log' : 'luau';
    calls.push({ tool: kind, target, datamodel: dm, timeoutMs: o?.timeoutMs, args });
    // studio may also answer later (a promise); undefined, now or later, is the default answer.
    let own = studio?.(kind, target, code, dm);
    if (own instanceof Promise) own = await own;
    // A unit start keeps studio('units')'s answer (or the default report) under its id for the polls and answers
    // STARTED; an error answer is the start's own (its answer lost, or it never arrived). A poll reads the kept answer.
    const unitId = /__RAGUnits_" \.\. "([^"]+)"/.exec(code)?.[1];
    if (kind === 'units') {
      if (own !== undefined && typeof own !== 'string' && own.isError) return own;
      unitRuns.set(unitId, own ?? text(JSON.stringify({ Ok: true, Seconds: 0.4, Cases: [{ Suite: 'Alpha', Case: 'adds', Status: 'pass', Seconds: 0.01, Side: 'Edit' }, { Suite: 'Beta', Case: 'subtracts', Status: 'pass', Seconds: 0.02, Side: 'Edit' }] })));
      return text('STARTED');
    }
    // The report stays until the gateway acks it (units-poll.luau, units-ack.luau).
    if (kind === 'unitsAck') { if (own === undefined) return text(unitRuns.delete(unitId) ? 'ACKED' : 'GONE'); }
    if (kind === 'unitsPoll' && own === undefined) {
      if (!unitRuns.has(unitId)) return text('UNITS_NOT_STARTED');
      const kept = unitRuns.get(unitId);
      if (typeof kept === 'string') return text(kept);
      return kept.isError ? text(`UNITS_ERROR ${textOf(kept)}`) : kept;
    }
    // A test that answered has ended: its Studios close by themselves.
    if (kind === 'multiPoll' && (own === undefined || (typeof own === 'string' ? own : textOf(own)) !== 'WAITING')) playing.delete(target);
    if (own !== undefined) return typeof own === 'string' ? text(own) : own;
    switch (kind) {
      // Each key was false before (the wrapped module's Edit require answers the old values).
      case 'overrides': return text(`OVERRIDES ${JSON.stringify([...code.matchAll(/"Key":"([^"]+)"/g)].map((m) => ({ Key: m[1], Old: false })))}`);
      // A part before the last stages its modules; the last swaps them in (injectSteps).
      case 'inject': return code.includes('local LAST = false') ? text(`STAGED ${(code.match(/\},\n\{/g) || []).length + 1}`) : text(`OK ${(code.match(/ModuleScript/g) || []).length} Game.PlayTest Game.PlayTest`);
      case 'ready': return text('READY');
      case 'request': {
        const id = /Id = "([^"]+)"/.exec(code)?.[1];
        const names = JSON.parse(/\[(=*)\[\n([\s\S]*?)\]\1\]/.exec(code)?.[2] ?? 'null');
        sent.set(target, { id, names });
        return text('SENT');
      }
      case 'poll': {
        const { id, names } = sent.get(target);
        return text(JSON.stringify({ Id: id, Ok: true, Result: { Ok: true, Seconds: 3.2, Cases: names.map((n) => ({ Suite: n, Case: 'works', Status: 'pass', Seconds: 1, Side: n === 'Hud' ? 'Client' : 'Server' })) } }));
      }
      case 'log': return text(JSON.stringify(dm === 'Server' ? [{ t: 1, k: 'E', m: 'boom' }] : []));
      case 'multiStart': {
        const request = JSON.parse(/\{"Id":"mc_[\s\S]*?\}(?=\]=*\])/.exec(code)[0]);
        multi.set(target, request);
        playing.set(target, Array.from({ length: request.Clients + 1 }, (_, i) => 9000 + i));
        return text('STARTED');
      }
      case 'multiPoll': {
        const { Names, Clients } = multi.get(target);
        const sides = ['Server', ...Array.from({ length: Clients }, (_, i) => `Client ${i + 1}`)];
        return text(JSON.stringify({ Ok: true, Seconds: 4, Clients, Cases: Names.flatMap((n) => sides.map((side) => ({ Suite: n, Case: 'sees the other player', Status: 'pass', Seconds: 1, Side: side, Clients }))), Errors: ['Client 2: oops'] }));
      }
      // The test's server: every player connected (any number at least the test's).
      case 'players': return text(String(MAX_CLIENTS));
      // run_playtest network: the copy's Studio reads back what it was set to.
      case 'lag': return text(String(Number(/IncomingReplicationLag = ([0-9.]+)/.exec(code)[1])));
      case 'multiClean': return text('CLEAN 2');
      case 'video_capture': return text(args.is_start ? 'recording' : 'stopped {"artifacts":{"video":"C:/clips/a.mp4"}}');
      default: return text(`unexpected ${kind}`, true);
    }
  };
  const closed = [];
  // close(target): close_studio's own answer (a refusal or a dropped link); undefined closes it.
  const closeStudio = async (args) => {
    calls.push({ tool: 'close_studio', args });
    const own = close ? close(args.target_studio_id) : undefined;
    if (own !== undefined) return own;
    closed.push(args.target_studio_id);
    return { ok: true, closed: true };
  };
  const sleeps = [];
  const reportDir = tmp();
  const feature = createFeature({
    rules, activity, router: { forward: () => { throw new Error('the fake forward should be used'); }, ...(allowed ? { playtestMachines: () => allowed() } : {}), ...(clients ? { clients } : {}) }, ...(now ? { now } : {}), ...(dataDir ? { dataDir } : {}),
    deps: {
      testCopies, playtests, forward, closeStudio, projects, reportDir,
      // pipeline: the lines the run writes to logs/playtest-pipeline.jsonl ([kind, fields]).
      ...(pipeline ? { pipelineLog: { record: (kind, fields) => { pipeline.push([kind, fields]); }, file: '', flush: async () => {} } } : {}),
      ...(hostFor ? { hostFor } : {}), ...(quietWindow ? { quietWindow } : {}), ...(studioAccount ? { studioAccount } : {}),
      // sessions(target): the play sessions the Studio list shows beside a copy (the wire meter finds its test's Studios there).
      ...(sessions ? { studios: { list: async () => ({ studios: ['agent:copy1', 'agent:copy2', 'agent:copy3'].map((id) => ({ target_studio_id: id, playSessions: sessions(id) })) }) } } : {}),
      sleep: async (ms) => { sleeps.push(ms); },
      git: async (_cwd, args) => (args[0] === 'rev-parse' ? 'abcdef1234567\n' : ' M src/Server/Game.lua\n?? src/Server/Services/Core/PlayTest/Units/New.lua\n'),
      randomId: (() => { let n = 0; return () => `id${++n}`; })(),
    },
  });
  const run = async (args, callCtx = { intent: 'Check the round flow' }) => {
    // Existing cases wait for the whole run in the call (async: false); the background cases pass async themselves.
    const r = await feature.tools[0].handler(args.result_of || 'async' in args ? args : { ...args, async: false }, callCtx);
    const shown = JSON.parse(textOf(r));
    // The run answers before its copies' Play stops and closes (E1): the cases look at the state after them.
    if (!args.async) await feature.idle();
    // The agent reads a compact answer (shown, answer.js); these cases check the whole answer the run keeps.
    const whole = shown.verdict && shown.verdict !== 'refused' && shown.run ? feature.runs.answer(shown.run) : null;
    return { result: r, value: whole ? { ...whole, state: shown.state } : shown, shown };
  };
  return { feature, activity, rules, calls, touches, syncs, closed, sleeps, reportDir, run, sent, multi };
}

function oneProject(root, opts) {
  const repo = makeRepo(root, opts);
  const project = { id: 'p1', name: 'Game', projectPath: repo.projectPath };
  return { repo, project, projects: { find: (q) => (q === 'Game' || q === 'p1' ? { project } : { error: `No Rojo project '${q}'.` }), list: () => [{ id: 'p1' }] } };
}

test('run_playtest: units in Edit, then suites in Play, in a fresh copy that is closed after', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({ projects });
  const { result, value } = await s.run({ project: 'Game' });
  assert.equal(result.isError, false, textOf(result));
  assert.equal(value.ok, true);
  assert.deepEqual(value.project, { id: 'p1', name: 'Game' });
  assert.equal(value.units.passed, 2);
  assert.equal(value.units.failed, 0);
  assert.equal(value.units.lines, undefined, 'lines only with verbose');
  assert.equal(value.suites.passed, 2);
  assert.deepEqual(value.errors, ['Server: boom']);
  assert.deepEqual(value.code, { commit: 'abcdef1', uncommitted_files: 1, note: "Game code is the copy's (the saved place); the harness and tests were written in from disk." });
  assert.equal(value.copies.length, 1);
  assert.equal(value.copies[0].target_studio_id, 'agent:copy1');
  for (const k of ['open', 'inject', 'units', 'boot', 'suites']) assert.equal(typeof value.copies[0].timing[k], 'number', k);
  assert.equal(value.copies[0].timing.stop, undefined, 'the last Play stop runs after the answer (E1)');

  const order = s.calls.map((c) => c.tool);
  assert.deepEqual(order, ['open_test_copy', 'inject', 'units', 'unitsPoll', 'unitsAck', 'wait_for_playtest', 'start_stop_play', 'ready', 'request', 'poll', 'request', 'poll', 'log', 'log', 'start_stop_play', 'close_studio']);
  // One request per suite in the Play session (PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS is each suite's own).
  assert.deepEqual(s.calls.filter((c) => c.tool === 'request').map((c) => JSON.parse(/\[(=*)\[\n([\s\S]*?)\]\1\]/.exec(c.args.code)[2])), [['Hud'], ['Round']]);
  const open = s.calls[0];
  // The copy is named with the agent's intent (Alex, 2026-12-05), never "run_playtest Game".
  assert.deepEqual(open.args, { project: 'p1', purpose: 'Check the round flow', wait_seconds: PLAYTESTS_SCRIPTED_COPY_OPEN_WAIT_SECONDS });
  assert.equal(open.callCtx.intent, 'Check the round flow');
  assert.equal(s.calls.find((c) => c.tool === 'inject').datamodel, 'Edit');
  assert.equal(s.calls.find((c) => c.tool === 'units').datamodel, 'Edit');
  assert.equal(s.calls.find((c) => c.tool === 'ready').datamodel, 'Server');
  assert.deepEqual(s.calls.filter((c) => c.tool === 'log').map((c) => c.datamodel), ['Server', 'Client']);
  assert.deepEqual(s.calls.find((c) => c.tool === 'wait_for_playtest').args, { target_studio_id: 'agent:copy1', label: 'run_playtest Game', wait_seconds: PLAYTESTS_SCRIPTED_TURN_WAIT_SECONDS });
  assert.ok(s.calls.filter((c) => c.tool === 'start_stop_play').every((c) => c.hasForward), 'start_stop_play gets a forward');
  assert.deepEqual(s.sent.get('agent:copy1').names, ['Round'], 'the last request: the session\'s last suite');
  assert.deepEqual(s.closed, ['agent:copy1']);
  assert.ok(s.calls.find((c) => c.tool === 'inject').timeoutMs > 0, 'each luau call carries its own limit');

  // The close is an Activity line; no copy is ever kept or handed on.
  const close = s.activity.list().find((e) => e.kind === 'event' && /^Closing agent:copy1/.test(e.message ?? ''));
  assert.equal(close.studio, 'agent:copy1');
  assert.equal(value.kept_warm, undefined);
  assert.equal(s.feature.summary().running, 0, 'its slot is free once the close is confirmed');
});

test('run_playtest: suites [] runs units only; unit: false with suites skips units', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({ projects });
  const { value } = await s.run({ project: 'Game', suites: [] });
  assert.equal(value.ok, true);
  assert.equal(value.units.passed, 2);
  assert.equal(value.suites, undefined);
  assert.ok(!s.calls.some((c) => c.tool === 'wait_for_playtest' || c.tool === 'start_stop_play'), 'no Play for units only');

  const t = setup({ projects });
  const r = await t.run({ project: 'Game', suites: ['Round'], unit: false });
  assert.equal(r.value.units, undefined);
  assert.equal(r.value.suites.passed, 1);
  assert.ok(!t.calls.some((c) => c.tool === 'units'));
  assert.deepEqual(t.sent.get('agent:copy1').names, ['Round']);

  // Naming suites without unit: true leaves the units out (v2), and the answer says so (10x plan C1).
  const u = setup({ projects });
  const named = await u.run({ project: 'Game', suites: 'Hud' });
  assert.ok(!u.calls.some((c) => c.tool === 'units'));
  assert.deepEqual(u.sent.get('agent:copy1').names, ['Hud']);
  assert.equal(named.value.units_skipped, PLAYTESTS_SCRIPTED_UNITS_ONLY_WHEN_ASKED_TEXT);
  assert.equal(r.value.units_skipped, undefined, 'unit: false asked for no units: nothing to say');
  assert.equal((await setup({ projects }).run({ project: 'Game' })).value.units_skipped, undefined, "suites 'all' runs them");
});

test('run_playtest: copies spreads suites, units on the first copy only, launches spaced by the open gap', async () => {
  const { projects } = oneProject(tmp(), { serverSuites: ['A', 'B', 'C'], clientSuites: ['D'] });
  const s = setup({ projects });
  const { value } = await s.run({ project: 'Game', copies: 9 });
  assert.equal(value.ok, true);
  assert.equal(value.copies.length, MAX_COPIES, 'capped at the most copies at once');
  assert.equal(s.calls.filter((c) => c.tool === 'open_test_copy').length, MAX_COPIES);
  assert.equal(s.calls.filter((c) => c.tool === 'units').length, 1);
  assert.equal(s.calls.find((c) => c.tool === 'units').target, 'agent:copy1');
  assert.deepEqual(s.calls.filter((c) => c.tool === 'request').map((c) => JSON.parse(/\[(=*)\[\n([\s\S]*?)\]\1\]/.exec(c.args.code)[2])).flat().sort(), ['A', 'B', 'C', 'D']);
  assert.equal(value.suites.passed, 4);
  assert.equal(s.closed.length, MAX_COPIES);
  // Every launch after the first waited out the gap, as a hold Decision.
  assert.equal(s.sleeps.length, MAX_COPIES - 1);
  assert.ok(s.sleeps.every((ms) => ms > 0 && ms <= PLAYTESTS_SCRIPTED_OPEN_GAP_MS));
  const holds = s.activity.list().filter((e) => e.kind === 'decision' && e.constant === 'playtests.PLAYTESTS_SCRIPTED_OPEN_GAP_MS');
  assert.equal(holds.length, MAX_COPIES - 1);
  assert.equal(s.feature.summary().running, 0, 'every slot given back');
});

test('run_playtest: failing cases make ok false and keep their lines; console errors and timings come back', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({
    projects,
    studio: (kind, target) => {
      if (kind !== 'poll') return undefined;
      const { id, names: [name] } = s.sent.get(target);
      return JSON.stringify({ Id: id, Ok: true, Result: name === 'Round'
        ? { Ok: true, Seconds: 1, Cases: [{ Suite: 'Round', Case: 'starts', Status: 'pass', Seconds: 1 }] }
        : { Ok: false, Seconds: 1, Cases: [{ Suite: 'Hud', Case: 'shows timer', Status: 'fail', Seconds: 0.5, Side: 'Client', Message: 'expected 10\nstack line', Metrics: { Phase: 'Intermission' } }] } });
    },
  });
  const { result, value, shown } = await s.run({ project: 'Game' });
  // D1: a run whose tests failed is the tests' answer, not an error; the agent reads the failing line first.
  assert.equal(result.isError, false);
  assert.equal(shown.verdict, 'failed');
  assert.match(shown.lines[0], /^FAIL Hud > shows timer \[Client\] \(0\.5s\) Phase=Intermission: expected 10\nexpected 10\nstack line$/);
  assert.equal(value.ok, false);
  assert.equal(value.suites.failed, 1);
  assert.equal(value.suites.failures[0].line, 'FAIL Hud > shows timer [Client] (0.5s) Phase=Intermission: expected 10');
  assert.equal(value.suites.failures[0].trace, 'expected 10\nstack line');
  assert.equal(value.suites.lines.length, 2, 'a failing part keeps every line');
  assert.deepEqual(s.closed, ['agent:copy1']);
});

test('run_playtest: a harness that never gets ready fails the suites, still stops Play and closes the copy', async () => {
  const { projects } = oneProject(tmp());
  let t = Date.parse('2026-12-04T10:00:00Z');
  const s = setup({ projects, now: () => (t += 30_000), studio: (kind) => (kind === 'ready' ? 'WAITING folder=true player=false ready=nil character=false' : undefined) });
  const { value } = await s.run({ project: 'Game', suites: ['Round'], unit: false });
  assert.equal(value.ok, false);
  assert.equal(value.suites.failed, 1);
  assert.match(value.suites.failures[0].line, /\(harness\) > \(boot\).*not ready.*WAITING folder=true/);
  const order = s.calls.map((c) => c.tool);
  assert.ok(!order.includes('request'), 'no suite request without a ready harness');
  assert.equal(order.at(-2), 'start_stop_play');
  assert.equal(s.calls.at(-2).args.is_start, false);
  assert.equal(order.at(-1), 'close_studio');
  assert.ok(s.activity.list().some((e) => e.kind === 'decision' && e.constant === 'playtests.PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS'));
});

test('run_playtest: a turn not granted, a Play start that fails and a bad inject end the run with an error', async () => {
  const { projects } = oneProject(tmp());
  const waiting = setup({ projects, turn: () => text({ ok: true, status: 'waiting', ticket: 'pt_9', position: 2 }) });
  const w = await waiting.run({ project: 'Game', suites: ['Round'], unit: false });
  assert.equal(w.value.ok, false);
  assert.match(w.value.error, /playtest turn was not granted/);
  assert.equal(waiting.calls.filter((c) => c.tool === 'wait_for_playtest').length, 4, 'the first ask and three more');
  assert.equal(waiting.calls[2].args.ticket, undefined);
  assert.equal(waiting.calls[3].args.ticket, 'pt_9');
  assert.deepEqual(waiting.closed, ['agent:copy1']);

  const badInject = setup({ projects, studio: (kind) => (kind === 'inject' ? 'ERROR no PlayTest folder with a Service module' : undefined) });
  const b = await badInject.run({ project: 'Game' });
  assert.equal(b.value.ok, false);
  assert.match(b.value.error, /writing the tests into the copy failed: ERROR no PlayTest folder/);
  assert.ok(!badInject.calls.some((c) => c.tool === 'units'));
  assert.deepEqual(badInject.closed, ['agent:copy1']);
});

/** Lets background work (a stranded copy's retries, on the tests' instant sleep) run until cond holds. @param {() => boolean} cond */
async function settled(cond) {
  for (let i = 0; i < 500 && !cond(); i++) await new Promise((resolve) => setImmediate(resolve)); // not-a-rule: test polling bound
  return cond();
}

test('run_playtest: a copy its run could not stop and close (the machine link dropped) is stopped and closed once the link is back, not left in Play', async () => {
  const { projects } = oneProject(tmp());
  // The link drops during the suites; it is back after the run has given up on the copy twice more.
  let linkUp = false;
  let closeTries = 0;
  const dropped = text("Target 'agent:copy1' on machine 'agent' could not run 'start_stop_play': MCP error -32000: Connection closed", true);
  const s = setup({
    projects,
    machines: () => ['agent', 'spare'],
    // Only the first copy's machine drops; its suite runs again in a copy on the other (PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES).
    studio: (kind, target) => (kind === 'poll' && target === 'agent:copy1' ? text("could not run 'execute_luau': MCP error -32000: Connection closed", true) : undefined),
    stopPlay: (target) => (linkUp || target !== 'agent:copy1' ? undefined : dropped),
    close: (target) => {
      if (target !== 'agent:copy1') return undefined;
      closeTries += 1;
      if (closeTries >= 3) linkUp = true; // the machine reconnects while the run keeps trying
      return linkUp ? undefined : { ok: false, status: 'refused', reason: 'playtest_running', error: 'An agent (run_playtest Game) holds a playtest turn there' };
    },
  });
  const { value } = await s.run({ project: 'Game', unit: false });
  assert.equal(value.ok, true, 'the suite ran again on the other machine');
  assert.ok((value.notes ?? []).some((n) => /ran again on 'spare' after the copy on 'agent' stopped answering .*Connection closed/.test(n)), JSON.stringify(value.notes));
  // The close fake refuses until the link is back, so a close of agent:copy1 can only land once it is.
  assert.ok(s.activity.list().some((e) => e.type === 'run-playtest' && /agent:copy1 .*could not be stopped and closed.*trying again every 30 s/.test(e.message)));

  assert.ok(await settled(() => s.closed.includes('agent:copy1')), 'closed once the link was back');
  // No Play stop as the copy is lost (it can't answer one); every retry after stops Play first, then closes: the copy
  // can't close while a playtest turn is held there.
  const tail = s.calls.filter((c) => (c.tool === 'start_stop_play' || c.tool === 'close_studio') && c.args.target_studio_id === 'agent:copy1').map((c) => (c.tool === 'close_studio' ? 'close' : c.args.is_start ? 'start' : 'stop'));
  assert.deepEqual(tail, ['start', 'close', 'stop', 'close', 'stop', 'close']);
  assert.ok(s.sleeps.filter((ms) => ms === PLAYTESTS_SCRIPTED_STRANDED_RETRY_MS).length >= 2);
  const done = s.activity.list().find((e) => e.kind === 'decision' && e.constant === 'playtests.PLAYTESTS_SCRIPTED_STRANDED_RETRY_MS');
  assert.ok(done, 'the late close is recorded');
  assert.match(done.summary, /Closed agent:copy1 .* on try 2: the run could not stop and close it when it ended/);
});

test('run_playtest: a stranded copy nobody can reach is given up on after PLAYTESTS_SCRIPTED_STRANDED_GIVE_UP_MS, recorded', async () => {
  const { projects } = oneProject(tmp());
  let t = Date.parse('2026-12-06T21:00:00Z');
  const s = setup({
    projects,
    now: () => t,
    stopPlay: () => text('MCP error -32000: Connection closed', true),
    close: () => { t += PLAYTESTS_SCRIPTED_STRANDED_GIVE_UP_MS / 2; return { ok: false, status: 'failed', error: "Could not list the Studios on 'agent': not connected" }; },
  });
  await s.run({ project: 'Game', unit: false });
  assert.ok(await settled(() => s.activity.list().some((e) => e.kind === 'decision' && e.constant === 'playtests.PLAYTESTS_SCRIPTED_STRANDED_GIVE_UP_MS')));
  const gaveUp = s.activity.list().find((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_STRANDED_GIVE_UP_MS');
  assert.match(gaveUp.summary, /Gave up closing agent:copy1 .* after 2 tries: Could not list the Studios on 'agent'/);
  const closes = s.calls.filter((c) => c.tool === 'close_studio').length;
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve)); // not-a-rule: settle
  assert.equal(s.calls.filter((c) => c.tool === 'close_studio').length, closes, 'no more tries after giving up');
});

test('run_playtest: a copy whose Play stop fails after the run answered is still closed, and its slot freed only then', async () => {
  const { projects } = oneProject(tmp());
  let stops = 0;
  // The stop after the answer fails (link blip): a passing run whose copy could not leave Play.
  const s = setup({ projects, stopPlay: () => (++stops === 1 ? text('MCP error -32001: Request timed out', true) : undefined) });
  const { value } = await s.run({ project: 'Game', unit: false });
  assert.equal(value.ok, true, 'the answer went before the stop');
  assert.deepEqual(s.closed, ['agent:copy1']);
  assert.ok(s.activity.list().some((e) => e.kind === 'event' && /Play could not be stopped in agent:copy1 after the run answered/.test(e.message ?? '')));
  assert.equal(s.feature.summary().running, 0);
});

test('run_playtest: a copy that does not open is reported and nothing is closed', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({ projects, open: async () => ({ ok: false, error: "Playtests are not allowed on 'win'." }) });
  const { value } = await s.run({ project: 'Game' });
  assert.equal(value.ok, false);
  assert.match(value.error, /could not open a test copy: Playtests are not allowed/);
  assert.deepEqual(s.closed, []);
  assert.equal(s.feature.summary().running, 0);

  const starting = setup({ projects, open: async () => ({ ok: false, opened: { ok: false, status: 'starting', target_studio_id: 'agent:slow', message: 'still loading' } }) });
  const r = await starting.run({ project: 'Game' });
  assert.match(r.value.error, /still loading/);
  assert.deepEqual(starting.closed, ['agent:slow'], 'a window the run cannot use is closed at once, never left behind');
});

test('run_playtest: every progress message names the run; result_of gives a cut-off caller its answer; report: true is written even when the run breaks', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({ projects });
  const said = [];
  const { value } = await s.run({ project: 'Game', report: true }, { intent: 'x', session: 'sess-A', progress: (t) => said.push(t) });
  assert.match(value.run, /^run_id\d+$/);
  assert.ok(said.length >= 5, said.join('\n'));
  for (const line of said) assert.ok(line.startsWith(`${value.run}: `), line);
  assert.ok(said.some((l) => /waiting for a Play turn on agent:copy1/.test(l)));
  assert.ok(said.every((l) => l.endsWith(`(report: ${value.report.markdown})`)), 'the report path is known from the start');

  // The caller dropped: the same session asks for its last run, or anyone asks by id.
  const last = await s.run({ project: 'Game', result_of: 'last' }, { session: 'sess-A' });
  assert.equal(last.value.run, value.run);
  assert.equal(last.value.state, 'passed');
  assert.equal(last.value.suites.passed, 2);
  assert.equal(last.result.isError, false);
  const byId = await s.run({ project: 'p1', result_of: value.run }, {});
  assert.equal(byId.value.run, value.run);
  const unknown = await s.run({ project: 'Game', result_of: 'run_nope' }, {});
  assert.equal(unknown.result.isError, true);
  assert.match(unknown.value.error, new RegExp(`Recent runs: ${value.run} \\(passed`));
  assert.equal(s.calls.filter((c) => c.tool === 'open_test_copy').length, 1, 'result_of never starts a run');

  // A run that breaks before any copy still writes its report.
  const broken = setup({ projects: { find: () => { throw new Error('projects exploded'); }, list: () => [] } });
  const b = await broken.run({ project: 'Game', report: true });
  assert.equal(b.value.ok, false);
  assert.ok(!b.value.report || fs.existsSync(b.value.report.markdown));
});

test('unreadable run history stays intact and a keyed call cannot start a duplicate', async () => {
  const { projects } = oneProject(tmp());
  const dataDir = tmp();
  const file = path.join(dataDir, 'playtest-runs.json');
  fs.writeFileSync(file, '{broken');
  const s = setup({ projects, dataDir });
  const keyed = await s.run({ project: 'Game', idempotency_key: 'saved' });
  assert.match(keyed.value.error, /will not overwrite/);
  await s.run({ project: 'Game' });
  await s.feature.stop();
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
});

test('run_playtest: result_of finds a run after a gateway restart (PLAYTESTS_SCRIPTED_RUNS_FILE); a run cut off by the restart, or one not kept, says to re-run it', async () => {
  const { projects } = oneProject(tmp());
  const dataDir = tmp();
  const before = setup({ projects, dataDir });
  const { value } = await before.run({ project: 'Game' }, { intent: 'x', session: 'sess-A' });
  assert.equal(value.ok, true);
  // Written in the background (never holding the gateway up); stop() waits for it.
  await before.feature.stop();
  const file = path.join(dataDir, 'playtest-runs.json');
  assert.ok(fs.existsSync(file), 'the runs are saved in the data folder');

  // A run still going when the gateway stopped, as the file would hold it.
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  saved.runs.unshift({ ...saved.runs[0], id: 'run_cut', state: 'running', finishedAt: null });
  fs.writeFileSync(file, JSON.stringify(saved));

  const after = setup({ projects, dataDir });
  assert.equal(after.feature.runs.list()[0].state, 'untested', 'the dashboard lists it as untested, not failed');
  await after.feature.flushRuns();
  const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual([kept.runs[0].id, kept.runs[0].state, typeof kept.runs[0].finishedAt], ['run_cut', 'untested', 'string'], 'and saved so');
  assert.match(kept.answers.run_cut.error, /cut off: the gateway restarted/);
  const byId = await after.run({ project: 'Game', result_of: value.run }, {});
  assert.equal(byId.result.isError, false);
  assert.equal(byId.value.run, value.run);
  assert.equal(byId.value.state, 'passed');
  assert.equal(byId.value.suites.passed, 2, 'the whole answer survives the restart');
  const cut = await after.run({ project: 'Game', result_of: 'run_cut' }, {});
  assert.equal(cut.result.isError, true);
  assert.equal(cut.value.state, 'untested', 'cut off: it could not test');
  assert.equal(cut.shown.fault, 'gateway');
  assert.match(cut.value.error, /cut off: the gateway restarted at .* while it ran\. Re-run it\./);
  const missing = await after.run({ project: 'Game', result_of: 'run_gone' }, {});
  assert.equal(missing.result.isError, true);
  assert.match(missing.value.error, /No run_playtest run_gone is kept: it ran before the gateway restarted at .*, or it is older than the last \d+ runs\. Re-run it\./);
  assert.equal(after.calls.filter((c) => c.tool === 'open_test_copy').length, 0, 'result_of never starts a run');
});

test("run 'last' of a project is that project's, never one with the same name's; an older run without an id goes by name", async () => {
  const [a, b] = [makeRepo(tmp()), makeRepo(tmp())];
  const list = { p1: { id: 'p1', name: 'Game', projectPath: a.projectPath }, p2: { id: 'p2', name: 'Game', projectPath: b.projectPath } };
  const projects = { find: (q) => (list[q] ? { project: list[q] } : { error: `'${q}' matches more than one project.` }), list: () => Object.values(list) };
  const dataDir = tmp();
  const s = setup({ projects, dataDir });
  const first = await s.run({ project: 'p1', suites: [] }, { session: 'sess-A' });
  const second = await s.run({ project: 'p2', suites: [] }, { session: 'sess-A' });
  assert.deepEqual(s.feature.runs.list().map((r) => r.projectId), ['p2', 'p1']);
  assert.equal((await s.run({ project: 'p1', result_of: 'last' }, { session: 'sess-A' })).value.run, first.value.run);
  assert.equal((await s.run({ project: 'p2', result_of: 'last' }, { session: 'sess-A' })).value.run, second.value.run);
  const result = s.feature.tools.find((t) => t.name === 'playtest_result');
  for (const cancel of [false, true]) {
    const either = JSON.parse(textOf(await result.handler({ run: 'last', project: 'Game', cancel }, { session: 'sess-A' })));
    assert.equal(either.verdict, 'refused');
    assert.match(either.error, new RegExp(`More than one project is named 'Game'.*${second.value.run} \\(project p2.*${first.value.run} \\(project p1`));
  }
  await s.feature.stop();

  // A file from before runs kept their project's id.
  const file = path.join(dataDir, 'playtest-runs.json');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const r of saved.runs) delete r.projectId;
  fs.writeFileSync(file, JSON.stringify(saved));
  const after = setup({ projects, dataDir });
  assert.equal((await after.run({ project: 'p1', result_of: 'last' }, {})).value.run, second.value.run, 'only its name is known');
});

test('run_playtest: result_of while the run is still going says so and names the run', async () => {
  const { projects } = oneProject(tmp());
  let release;
  const gate = new Promise((r) => { release = r; });
  const s = setup({ projects, turn: async () => { await gate; return text({ ok: true, status: 'granted', ticket: 'pt_1' }); } });
  const said = [];
  const going = s.run({ project: 'Game' }, { session: 'sess-B', progress: (t) => said.push(t) });
  while (!said.some((l) => /Play turn/.test(l))) await new Promise((r) => setTimeout(r, 5));
  const mid = await s.run({ project: 'Game', result_of: 'last' }, { session: 'sess-B' });
  assert.equal(mid.value.state, 'running');
  assert.match(mid.value.next, /^Running in the background\. Do your other work first\. When you have nothing else to do, block on playtest_result \{run: 'run_id\d+'\}: it waits up to 300 s and answers the moment the run ends\. Never poll it in a loop or set sleep timers\.$/);
  assert.match(mid.value.doing, /waiting for a Play turn on agent:copy1/);
  assert.equal(mid.result.isError, false);
  release();
  const done = await going;
  assert.equal(done.value.ok, true);
  assert.equal((await s.run({ project: 'Game', result_of: done.value.run }, {})).value.state, 'passed');
});

test('run_playtest: when an update starts waiting, a run still queued for its first copy ends at once (PLAYTESTS_SCRIPTED_QUEUED_END_ON_UPDATE); runs in a copy go on', async () => {
  const { projects } = oneProject(tmp());
  let release;
  const gate = new Promise((r) => { release = r; });
  let pending = false;
  const s = setup({ projects, turn: async () => { await gate; return text({ ok: true, status: 'granted', ticket: 'pt_1' }); } });
  s.feature.setHooks({ updatePending: () => pending });
  const said = [[], [], [], []];
  const going = [0, 1, 2].map((i) => s.run({ project: 'Game', copies: 1 }, { intent: `run ${i}`, progress: (t) => said[i].push(t) }));
  while (s.feature.summary().running < 3) await new Promise((r) => setTimeout(r, 5));
  const queued = s.run({ project: 'Game', copies: 1 }, { intent: 'queued', progress: (t) => said[3].push(t) });
  while (!said[3].some((l) => /waiting in line for a test copy: next, about 3 min/.test(l))) await new Promise((r) => setTimeout(r, 5));

  pending = true;
  s.feature.updateHeld();
  const ended = await queued;
  assert.equal(ended.result.isError, true);
  assert.equal(ended.value.error, 'The gateway is updating; nothing ran. Re-run in a few minutes.');
  assert.equal(s.calls.filter((c) => c.tool === 'open_test_copy').length, 3, 'the queued run never opened a copy');
  assert.ok(s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_QUEUED_END_ON_UPDATE'), 'a Decision says why');

  release();
  for (const r of await Promise.all(going)) assert.equal(r.value.ok, true, 'runs already in a copy finish');
  assert.equal(s.feature.summary().running, 0);
});

test('run_playtest: a drain hold (APP_UPDATE_DRAIN) keeps a queued run, which opens its copy and finishes; once the hold is the normal one, a run still queued ends (Jungle Base, 2026-12-07)', async () => {
  const { projects } = oneProject(tmp());
  // The first four runs (three in copies, then the one queued before the hold) each wait for their own release.
  /** @type {(() => void)[]} */
  const waits = [];
  /** @type {'none'|'drain'|'normal'} */
  let hold = 'none';
  const s = setup({ projects, turn: async () => { if (waits.length < 4) await new Promise((r) => { waits.push(() => r(undefined)); }); return text({ ok: true, status: 'granted', ticket: 'pt_1' }); } });
  s.feature.setHooks({ updatePending: () => hold !== 'none', updateEndsQueued: () => hold === 'normal' });
  const said = [[], [], [], [], []];
  const going = [0, 1, 2].map((i) => s.run({ project: 'Game', copies: 1 }, { intent: `run ${i}`, progress: (t) => said[i].push(t) }));
  while (s.feature.summary().running < 3) await new Promise((r) => setTimeout(r, 5));
  const kept = s.run({ project: 'Game', copies: 1 }, { intent: 'queued before the hold', progress: (t) => said[3].push(t) });
  const late = s.run({ project: 'Game', copies: 1 }, { intent: 'queued behind it', progress: (t) => said[4].push(t) });
  while (!said[4].some((l) => /waiting in line for a test copy/.test(l))) await new Promise((r) => setTimeout(r, 5));

  hold = 'drain';
  s.feature.updateHeld();
  await new Promise((r) => setTimeout(r, 20)); // not-a-rule: a moment for anything the hold would end
  assert.ok(!s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_QUEUED_END_ON_UPDATE'), 'a drain hold ends no queued run');

  // One copy frees up: the run queued before the hold takes it while the update waits.
  while (waits.length < 3) await new Promise((r) => setTimeout(r, 5));
  waits[0]();
  assert.equal((await going[0]).value.ok, true);
  while (waits.length < 4) await new Promise((r) => setTimeout(r, 5));
  assert.equal(s.calls.filter((c) => c.tool === 'open_test_copy').length, 4, 'it opened its own copy during the drain');

  // The drain ran out: the normal hold ends the run still queued; the one in a copy goes on.
  hold = 'normal';
  s.feature.updateHeld();
  const second = await late;
  assert.equal(second.value.error, 'The gateway is updating; nothing ran. Re-run in a few minutes.');
  assert.equal(s.calls.filter((c) => c.tool === 'open_test_copy').length, 4, 'the late run never opened a copy');
  waits[1](); waits[2](); waits[3]();
  for (const r of await Promise.all(going)) assert.equal(r.value.ok, true, 'runs already in a copy finish');
  assert.equal((await kept).value.ok, true, 'the run queued before the hold ran to the end');
  assert.equal(s.feature.summary().running, 0);
});

test('run_playtest: no harness, no tests and an unknown project answer as v2', async () => {
  const none = oneProject(tmp(), { harness: false });
  const a = setup({ projects: none.projects });
  const r1 = await a.run({ project: 'Game' });
  assert.equal(r1.value.ok, false);
  assert.match(r1.value.error, /no PlayTest harness with a Runner/);
  assert.equal(a.calls.length, 0, 'no copy for a repo without the harness');

  const empty = oneProject(tmp(), { units: [], serverSuites: [], clientSuites: [] });
  const b = setup({ projects: empty.projects });
  const r2 = await b.run({ project: 'Game' });
  assert.equal(r2.value.ok, true);
  assert.match(r2.value.untested, /no PlayTest\/Units or PlayTest\/Suites modules/);
  assert.deepEqual(r2.value.available, { units: [], suites: [] });

  const c = setup({ projects: empty.projects });
  const r3 = await c.run({ project: 'Nope' });
  assert.equal(r3.result.isError, true);
  assert.equal(r3.value.error, "No Rojo project 'Nope'.");
  const r4 = await c.run({});
  assert.equal(r4.value.error, "Name the project (see rojo_projects), or 'all'.");
});

test("run_playtest: 'all' runs one project per repo and summarises; report writes .md and .json", async () => {
  const rootA = tmp();
  const rootB = tmp();
  const a = makeRepo(rootA);
  const b = makeRepo(rootB, { units: [], serverSuites: [], clientSuites: [] });
  const list = {
    p1: { id: 'p1', name: 'Alpha', projectPath: a.projectPath },
    p2: { id: 'p2', name: 'Alpha Lobby', projectPath: path.join(rootA, 'lobby.project.json') }, // same repo
    p3: { id: 'p3', name: 'Beta', projectPath: b.projectPath },
  };
  const projects = { find: (q) => (list[q] ? { project: list[q] } : { error: 'no' }), list: () => Object.keys(list).map((id) => ({ id })) };
  const s = setup({ projects });
  const { value } = await s.run({ project: 'all', report: true });
  assert.equal(value.ok, true);
  assert.deepEqual(value.no_tests, ['Beta']);
  assert.equal(value.passing.length, 1);
  assert.equal(value.passing[0].project, 'Alpha');
  assert.equal(value.passing[0].units, '2/2, 0 skipped, 0 known red');
  assert.equal(value.passing[0].suites, '2/2, 0 skipped, 0 known red');
  assert.ok(value.report.markdown.startsWith(s.reportDir));
  assert.match(path.basename(value.report.markdown), /^all-\d{4}-\d{2}-\d{2}-\d{4}-[0-9a-z]+\.md$/, 'the run id keeps two runs in one minute apart');
  const md = fs.readFileSync(value.report.markdown, 'utf8');
  assert.match(md, /\*\*All 2 game\(s\) passed\.\*\*/);
  assert.match(md, /## PASS: Alpha/);
  assert.match(md, /No tests yet: no PlayTest/);
  assert.equal(JSON.parse(fs.readFileSync(value.report.json, 'utf8')).length, 2);
  // 'all' spreads over the most copies by default: 2 suites -> 2 copies.
  assert.equal(s.calls.filter((c) => c.tool === 'open_test_copy').length, 2);
});

test('run_playtest: recent runs for /api/playtests, newest first, capped', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({ projects });
  await s.run({ project: 'Game', suites: [] });
  await s.run({ project: 'Nope' });
  const failing = setup({ projects, studio: (kind) => (kind === 'units' ? 'not json' : undefined) });
  await failing.run({ project: 'Game', suites: [] }, {});

  const [first] = s.feature.runs.list();
  assert.equal(first.state, 'passed');
  assert.equal(first.project, 'Game');
  assert.equal(first.label, 'run_playtest Game');
  assert.equal(first.intent, 'Check the round flow');
  assert.deepEqual(first.copies, ['agent:copy1']);
  assert.deepEqual(first.games, [{ project: 'Game', ok: true, units: { passed: 2, failed: 0, skipped: 0, known_red: 0 }, suites: null, failures: [] }]);
  assert.ok(Date.parse(first.startedAt) <= Date.parse(first.finishedAt));
  assert.equal(typeof first.seconds, 'number');
  assert.equal(first.report, null);
  assert.equal(s.feature.runs.list().length, 1, 'an unknown project is answered before a run starts');

  const [bad] = failing.feature.runs.list();
  assert.equal(bad.state, 'failed');
  assert.equal(bad.intent, null);
  assert.equal(failing.calls.find((c) => c.tool === 'open_test_copy').args.purpose, 'run_playtest Game', 'a run with no intent names its copy with the run label');
  assert.deepEqual(bad.games[0].failures, ['FAIL (units) > (run) (?s): not json']);

  // Running runs show as running; the list is capped.
  let release;
  const gate = new Promise((r) => { release = r; });
  const slow = setup({ projects, open: async () => { await gate; } });
  const pending = slow.run({ project: 'Game', suites: [] });
  await new Promise((r) => setImmediate(r));
  assert.equal(slow.feature.runs.list()[0].state, 'running');
  assert.equal(slow.feature.summary().runs, 1);
  release();
  await pending;
  for (let i = 0; i < PLAYTESTS_SCRIPTED_RECENT_RUNS + 2; i++) await slow.run({ project: 'Game', suites: [] });
  assert.equal(slow.feature.runs.list().length, PLAYTESTS_SCRIPTED_RECENT_RUNS);
});

test('run_playtest: clip and device go through forward; the clip path comes back', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({ projects });
  const { value } = await s.run({ project: 'Game', suites: ['Round'], clip: true, device: 'iPhone 14', orientation: 'portrait' });
  assert.equal(value.ok, true);
  assert.equal(value.clip, 'C:/clips/a.mp4');
  const device = s.calls.find((c) => c.tool === 'set_emulated_device');
  assert.deepEqual(device.args, { target_studio_id: 'agent:copy1', device: 'iPhone 14', orientation: 'portrait' });
  assert.deepEqual(s.calls.filter((c) => c.tool === 'video_capture').map((c) => c.args.is_start), [true, false]);
});

test("run_playtest: a clip of a multi-client test records its first player's own Studio until its report is in (run_a7f24904 got none)", async () => {
  const { projects } = duelProject(tmp());
  const s = setup({
    projects,
    sessions: (id) => (id === 'agent:copy1' ? [{ target_studio_id: 'agent:srv1', role: 'server' }, { target_studio_id: 'agent:cl2', role: 'client', playerNumber: 2 }, { target_studio_id: 'agent:cl1', role: 'client', playerNumber: 1 }] : []),
  });
  const { value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false, clip: true });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(value.clip, 'C:/clips/a.mp4');
  const filmed = s.calls.filter((c) => c.tool === 'video_capture');
  assert.deepEqual(filmed.map((c) => [c.args.target_studio_id, c.args.is_start, c.args.datamodel_type]), [['agent:cl1', true, 'Client'], ['agent:cl1', false, 'Client']]);
  const order = s.calls.map((c) => c.tool);
  assert.ok(order.indexOf('multiStart') < order.indexOf('video_capture'), 'after the test started');
  assert.ok(order.lastIndexOf('video_capture') < order.indexOf('multiClean'), 'stopped before its Studios close');
});

test('run_playtest: a multi-client clip whose first player never shows in the list says so (clip_error), and the suites stand', async () => {
  const { projects } = duelProject(tmp());
  let t = Date.parse('2026-12-10T11:30:00Z');
  const s = setup({ projects, now: () => t, sessions: () => { t += PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS; return []; } });
  const { value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false, clip: true });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(value.clip, undefined);
  assert.match(value.copies[0].clip_error, /first player was not in the gateway's list in time/);
  assert.equal(s.calls.filter((c) => c.tool === 'video_capture').length, 0);
});

test("run_playtest: a clip is copied to the hub as video_capture's are (recordings/<id>/), and the answer and report give the hub path", async () => {
  const { projects } = oneProject(tmp());
  const dataDir = tmp();
  const rules = createRegistry();
  const MAC = '/Users/x/Library/Roblox/tmp-capture-storage/mcp/59ed9b3d';
  const make = (hostFor) => createRecordings({ rules, activity: new Activity(rules), dataDir, hostFor });
  // The router's recordings hook, as the gateway runs it on every video_capture stop (Studio's answer has words before its JSON).
  const viaHook = (rec) => {
    let n = 0;
    return (kind, target) => (kind !== 'video_capture' ? undefined
      : n++ === 0 ? 'recording'
      : rec.collect({ fullId: target, machine: 'agent' }, text(`stopped ${JSON.stringify({ recording_id: '59ed9b3d', artifacts: { video: `${MAC}/wob-1.mp4`, manifest: `${MAC}/manifest.json` } })}`)));
  };

  const s = setup({ projects, studio: viaHook(make(() => ({ host: { readCapture: async (seg) => Buffer.from(`bytes of ${seg.join('/')}`) } }))) });
  const { value } = await s.run({ project: 'Game', suites: ['Round'], clip: true, report: true });
  const hubClip = path.join(dataDir, 'recordings', '59ed9b3d', 'wob-1.mp4');
  assert.equal(value.clip, hubClip);
  assert.equal(fs.readFileSync(hubClip, 'utf8'), 'bytes of mcp/59ed9b3d/wob-1.mp4');
  assert.equal(value.copies[0].clip_warning, undefined);
  assert.ok(fs.readFileSync(value.report.markdown, 'utf8').includes(`Clip: ${hubClip}`), 'the report names the hub copy');
  assert.equal(JSON.parse(fs.readFileSync(value.report.json, 'utf8'))[0].clip, hubClip);

  // A machine the hub cannot read from: the Mac path comes back, with why, in the answer and the report.
  const down = setup({ projects, studio: viaHook(make(() => ({ problem: "the device link to 'agent' is down" }))) });
  const left = (await down.run({ project: 'Game', suites: ['Round'], clip: true, report: true })).value;
  assert.equal(left.clip, `${MAC}/wob-1.mp4`);
  assert.match(left.copies[0].clip_warning, /stayed on 'agent'.*device link to 'agent' is down/);
  assert.match(fs.readFileSync(left.report.markdown, 'utf8'), /Clip problem: the clip stayed on 'agent'/);
});

test('run_playtest: not wired is an error, never a crash; the tool is not read-only', async () => {
  const rules = createRegistry();
  const f = createFeature({ rules, activity: new Activity(rules), router: {}, deps: {} });
  const r = await f.tools[0].handler({ project: 'Game' }, {});
  assert.equal(r.isError, true);
  assert.match(textOf(r), /not wired: the gateway gave it no projects/);
  assert.equal(f.tools[0].readOnly, false);
  assert.equal('maximum' in f.tools[0].inputSchema.properties.copies, false, 'the Copies per run setting caps it, not the schema');
  assert.equal('maximum' in f.tools[0].inputSchema.properties.clients, false, 'the Players setting caps it, not the schema');
  assert.match(f.tools[0].description, /PlayTest\/Units in Edit mode, then PlayTest\/Suites in Play/);
  await f.stop();
});

// ------------------------------------------------------------ background runs (async)

test('run_playtest runs in the background by default: the call answers once a copy is opening, the run goes on, result_of collects it', async () => {
  const { projects } = oneProject(tmp());
  let release;
  const gate = new Promise((r) => { release = r; });
  // result_of's wait is the test's clock: it ends when the test says so.
  let tick;
  const s = setup({ projects, turn: async () => { await gate; return text({ ok: true, status: 'granted', ticket: 'pt_1' }); } });
  s.feature.setHooks({ sleep: () => new Promise((r) => { tick = r; }) });
  const said = [];
  const started = await s.feature.tools[0].handler({ project: 'Game' }, { intent: 'Check the round flow', session: 'sess-C', progress: (t) => said.push(t) });
  const first = JSON.parse(textOf(started));
  assert.equal(started.isError, false);
  assert.match(first.run, /^run_id\d+$/);
  assert.equal(first.state, 'opening', 'answered as soon as the copy started opening');
  assert.match(first.next, /^Running in the background\. Do your other work first\. When you have nothing else to do, block on playtest_result \{run: 'run_id\d+'\}: it waits up to 300 s/);
  assert.deepEqual(s.feature.detached(), [`run_playtest Game (${first.run}, started ${s.feature.runs.list()[0].startedAt.slice(11, 16)}Z)`], 'a pending update waits for it by name');

  // The run went on without its caller: it reached the Play turn. Its progress no longer goes to the call that answered.
  while (!s.calls.some((c) => c.tool === 'wait_for_playtest')) await new Promise((r) => setTimeout(r, 5));
  const before = said.length;
  const mid = s.feature.tools[0].handler({ project: 'Game', result_of: first.run }, { progress: (t) => said.push(`collect: ${t}`) });
  while (!tick) await new Promise((r) => setTimeout(r, 5));
  assert.ok(said.slice(before).every((l) => l.startsWith('collect: ')), 'a waiting collect call gets the run\'s progress, the finished call none');
  tick();
  const waited = JSON.parse(textOf(await mid));
  assert.equal(waited.state, 'running', 'after its wait, result_of answers the state');
  assert.match(waited.doing, /waiting for a Play turn on agent:copy1/);

  // Collecting while it ends: the answer comes back as soon as the run is done.
  tick = null;
  const last = s.feature.tools[0].handler({ project: 'Game', result_of: 'last' }, { session: 'sess-C' });
  while (!tick) await new Promise((r) => setTimeout(r, 5));
  release();
  const done = await last;
  const value = JSON.parse(textOf(done));
  assert.equal(done.isError, false);
  assert.equal(value.run, first.run);
  assert.equal(value.state, 'passed');
  assert.equal(value.suites.passed, 2);
  assert.deepEqual(s.closed, ['agent:copy1'], 'the copy was closed by the run itself');
  assert.deepEqual(s.feature.detached(), []);
});

test('run_playtest async: a run that ends before any copy answers whole; async: false waits for the run; the schema offers async', async () => {
  const none = oneProject(tmp(), { units: [], serverSuites: [], clientSuites: [] });
  const a = setup({ projects: none.projects });
  const r = await a.feature.tools[0].handler({ project: 'Game' }, {});
  const v = JSON.parse(textOf(r));
  // D1: nothing to test is untested (an error), with the reason; the answer itself, not a running state.
  assert.equal(r.isError, true);
  assert.equal(v.verdict, 'untested');
  assert.match(v.reason, /no PlayTest\/Units or PlayTest\/Suites modules/);
  assert.equal(v.state, 'untested');

  const { projects } = oneProject(tmp());
  const s = setup({ projects });
  const whole = JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', async: false }, {})));
  assert.equal(whole.ok, true);
  assert.equal(whole.suites.passed, 2);
  const schema = s.feature.tools[0].inputSchema.properties;
  assert.equal(schema.async.type, 'boolean');
  assert.match(s.feature.tools[0].description, /Runs in the background: it answers at once with a run id\. Do your other work first, then block on playtest_result \{run\}: it answers the moment the run ends, or after 300 s with the state \(then call it again\)\. Never poll it in a loop or set sleep timers\./);
  assert.deepEqual([schema.wait_seconds.type, schema.wait_seconds.minimum, schema.wait_seconds.maximum], ['integer', 0, 900]);
  assert.equal(schema.notify_thread, undefined, 'notify_thread is gone: the gateway posts into no chat app');
});

// ------------------------------------------------------------ collecting without polling (wait_seconds)

test('run_playtest result_of: one call blocks for the whole run (wait_seconds; default playtests.scripted.collectWaitSeconds, 300) and answers the moment it ends; wait_seconds 0 answers the state at once', async () => {
  const { projects } = oneProject(tmp());
  let release;
  const gate = new Promise((r) => { release = r; });
  const s = setup({ projects, turn: async () => { await gate; return text({ ok: true, status: 'granted', ticket: 'pt_1' }); } });
  const asked = [];
  // The wait's clock: never runs out unless the test says so, and records how long it was asked for.
  s.feature.setHooks({ sleep: (ms) => { asked.push(ms); return new Promise(() => {}); } });
  const first = JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game' }, { session: 'sess-W' })));
  await until(() => s.calls.some((c) => c.tool === 'wait_for_playtest'));

  const now = JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', result_of: first.run, wait_seconds: 0 }, {})));
  assert.equal(now.state, 'running', 'wait_seconds 0: the state, no wait');
  assert.deepEqual(asked, []);

  const long = s.feature.tools[0].handler({ project: 'Game', result_of: first.run }, {});
  const capped = s.feature.tools[0].handler({ project: 'Game', result_of: first.run, wait_seconds: 5000 }, {});
  await until(() => asked.length === 2);
  assert.deepEqual(asked, [300_000, 900_000], 'default 300 s (the setting); more is cut to 900 s');
  release();
  const [a, b] = await Promise.all([long, capped].map(async (p) => JSON.parse(textOf(await p))));
  assert.equal(a.state, 'passed', 'answered as soon as the run ended');
  assert.equal(b.state, 'passed');

  const bad = await s.feature.tools[0].handler({ project: 'Game', result_of: first.run, wait_seconds: -1 }, {});
  assert.equal(bad.isError, true);
  assert.match(textOf(bad), /wait_seconds is 0 to 900/);
});

test('run_playtest result_of: while it waits, progress goes out on the call every PLAYTESTS_SCRIPTED_RESULT_OF_PROGRESS_MS (state, what it plays, cases so far); a cancelled call stops waiting at once and the run goes on', async () => {
  const { projects } = oneProject(tmp());
  let release;
  const gate = new Promise((r) => { release = r; });
  // The suites' Play turn waits on the gate, after the units (2 passed) ran.
  const s = setup({ projects, turn: async () => { await gate; return text({ ok: true, status: 'granted', ticket: 'pt_1' }); } });
  /** @type {(() => void)[]} */
  const ticks = [];
  const every = [];
  s.feature.setHooks({ sleep: () => new Promise(() => {}), every: (fn, ms) => { every.push(ms); ticks.push(fn); return { unref() {} }; } });
  const first = JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game' }, { session: 'sess-P' })));
  await until(() => s.calls.some((c) => c.tool === 'wait_for_playtest'));

  const pushed = [];
  const ac = new AbortController();
  const waiting = s.feature.tools[0].handler({ project: 'Game', result_of: first.run }, { push: (t) => pushed.push(t), signal: ac.signal });
  await until(() => pushed.length === 1);
  assert.deepEqual(every, [5000], 'a progress line every 5 s');
  assert.match(pushed[0], new RegExp(`^${first.run} running \\| waiting for a Play turn on agent:copy1 \\| so far 2 passed, 0 failed$`));
  ticks[0]();
  assert.equal(pushed.length, 2, 'each tick sends one');
  // The caller cancels (notifications/cancelled): the wait ends now, with the state; the run is not touched.
  ac.abort();
  const answered = JSON.parse(textOf(await waiting));
  assert.equal(answered.state, 'running');
  assert.deepEqual(answered.soFar, { passed: 2, failed: 0, skipped: 0, known_red: 0 });
  ticks[0]();
  assert.equal(pushed.length, 2, 'no progress after the call ended');
  assert.equal(s.feature.runs.list()[0].state, 'running', 'the run goes on');

  // An already-cancelled call waits not at all; the run still finishes for the next collect.
  const pre = new AbortController();
  pre.abort();
  assert.equal(JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', result_of: first.run }, { signal: pre.signal }))).state, 'running');
  release();
  await until(() => s.feature.runs.list()[0].state !== 'running');
  assert.equal(JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', result_of: first.run }, {}))).state, 'passed');
});

// ------------------------------------------------------------ the line for a copy

const until = async (fn) => { while (!fn()) await new Promise((r) => setTimeout(r, 5)); };

test('run_playtest waits its turn: a freed slot passes to the first run in line, and each queued run shows its place and an estimated wait', async () => {
  const { projects } = oneProject(tmp());
  const gates = [];
  let free = false;
  const s = setup({ projects, turn: async () => { if (!free) await new Promise((r) => gates.push(r)); return text({ ok: true, status: 'granted', ticket: 'pt_1' }); } });
  const going = [0, 1, 2].map((i) => s.run({ project: 'Game', copies: 1 }, { intent: `run ${i}` }));
  await until(() => gates.length === 3);
  const start = async (intent) => JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game' }, { intent })));
  const a = await start('A');
  const b = await start('B');
  assert.equal(a.state, 'queued');
  assert.deepEqual(a.queue, { position: 1, estimatedWaitSeconds: 180 }, 'next in line: one round of copies, 180 s before any copy finished');
  assert.deepEqual(b.queue, { position: 2, estimatedWaitSeconds: 180 });
  assert.match(b.doing, /^waiting in line for a test copy: 1 ahead, about 3 min; 3 of 3 in use \(3 open\)$/);
  assert.equal(s.feature.summary().inLine, 2);

  // Run 0 ends: its slot goes to A, the first in line, never to a run arriving later.
  gates[0]();
  await until(() => s.calls.filter((c) => c.tool === 'open_test_copy').length === 4);
  assert.equal(s.calls.filter((c) => c.tool === 'open_test_copy')[3].args.purpose, 'A');
  const bNow = JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', result_of: b.run }, {})));
  assert.equal(bNow.state, 'queued');
  assert.equal(bNow.queue.position, 1, 'B moved up');
  assert.equal(s.feature.summary().running, 3, 'the slot passed on: still three copies at once');

  free = true;
  for (const g of gates.splice(0)) g();
  for (const r of await Promise.all(going)) assert.equal(r.value.ok, true);
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  assert.equal(s.feature.summary().running, 0);
  assert.deepEqual(s.feature.runs.list().slice(0, 2).map((r) => [r.intent, r.state]), [['B', 'passed'], ['A', 'passed']]);
});

test('run_playtest on a full Mac waits in the test copies\' line with no give-up, shows its place there, and ends if an update starts while it has no copy', async () => {
  const { projects } = oneProject(tmp());
  let room;
  let let_in;
  const gate = new Promise((r) => { let_in = r; });
  const s = setup({
    projects,
    open: async (_args, _n, callCtx) => {
      room = callCtx.room;
      room.onWait({ position: 2, machine: 'agent', open: 4, limit: 4 });
      await gate;
      const why = room.giveUp();
      if (why) return { ok: false, error: why, ended: true };
      room.onClaimed();
      return undefined;
    },
  });
  let pending = false;
  s.feature.setHooks({ updatePending: () => pending });
  const first = JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game' }, { intent: 'waits for room' })));
  assert.equal(room.waitMs, Infinity, 'never gives up after TEST_COPIES_ROOM_WAIT_MS');
  assert.equal(first.state, 'queued');
  assert.deepEqual(first.queue, { position: 2, estimatedWaitSeconds: 180 });
  assert.match(first.doing, /waiting in line for a test copy: 1 ahead/);
  let_in();
  const done = JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', result_of: first.run, async: false }, {})));
  await until(() => s.feature.runs.list()[0].state !== 'running');
  assert.equal(s.feature.runs.list()[0].state, 'passed', JSON.stringify(done));

  // An update while a run waits for room with no copy: it ends at once with the update's words (3bc00f7).
  const t = setup({ projects, open: async (_args, _n, callCtx) => { room = callCtx.room; room.onWait({ position: 1, machine: 'agent', open: 4, limit: 4 }); await new Promise((r) => setTimeout(r, 20)); const why = room.giveUp(); return why ? { ok: false, error: why, ended: true } : undefined; } });
  t.feature.setHooks({ updatePending: () => true });
  const ended = await t.run({ project: 'Game' });
  assert.equal(ended.value.error, 'The gateway is updating; nothing ran. Re-run in a few minutes.');
  assert.ok(t.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_QUEUED_END_ON_UPDATE'));
});

test('time in line is timing.queue, never part of timing.open (live check 2026-12-06: open 1785 s was half an hour in line)', async () => {
  const { projects } = oneProject(tmp());
  let t = Date.parse('2026-12-06T04:10:00Z');
  const s = setup({
    projects, now: () => t,
    open: async (_args, _n, callCtx) => {
      callCtx.room.onWait({ position: 3, machine: 'agent', open: 4, limit: 4 });
      t += 600_000;
      callCtx.room.onClaimed();
      t += 30_000;
      return undefined;
    },
  });
  const { value } = await s.run({ project: 'Game', suites: ['Round'], unit: false });
  assert.equal(value.ok, true);
  assert.equal(value.copies[0].timing.queue, 600);
  assert.equal(value.copies[0].timing.open, 30);
});

// ------------------------------------------------------------ warm copies

test('copies: n spreads suites only over slots free now; while anyone waits in line a game\'s suites share one copy, with a longer suite limit (PLAYTESTS_SCRIPTED_SPLIT_ONLY_INTO_FREE_SLOTS)', async () => {
  const { projects } = oneProject(tmp(), { serverSuites: ['A', 'B', 'C'], clientSuites: ['D'] });
  const gates = new Map();
  let free = false;
  const s = setup({ projects, turn: async (args) => { if (!free) await new Promise((r) => gates.set(args.target_studio_id, r)); return text({ ok: true, status: 'granted', ticket: 'pt_1' }); } });
  const start = async (args, intent) => JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', unit: false, ...args }, { intent })));
  // One copy busy, two slots free: copies: 3 gets two.
  await start({ suites: ['A'] }, 'busy');
  await until(() => gates.size === 1);
  const two = await start({ copies: 3 }, 'two');
  await until(() => gates.size === 3);
  assert.equal(s.feature.summary().running, 3);
  // Every slot taken: the next asks for 3 and gets 1 (it waits for it); one more, with that one in line, gets 1 too.
  const full = await start({ copies: 3 }, 'full');
  const behind = await start({ copies: 3 }, 'behind');
  assert.equal(full.state, 'queued');
  const packs = s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_SPLIT_ONLY_INTO_FREE_SLOTS');
  assert.deepEqual(packs.map((e) => [e.detail.asked, e.detail.copies]), [[3, 2], [3, 1], [3, 1]]);
  assert.match(packs[0].summary, /4 suites in 2 copies, not the 3 asked, each copy's share in a Play session of its own: only 2 of 3 scripted copy slots were free$/);
  assert.match(packs[2].summary, /4 suites in 1 copy, not the 3 asked, each copy's share in a Play session of its own: the playtest machines were busy \(1 waiting in line\)$/);

  free = true;
  for (const go of gates.values()) go();
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  const answer = async (run) => JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', result_of: run.run }, {})));
  const a2 = await answer(two);
  assert.equal(a2.copies.length, 2);
  assert.equal(a2.suites.passed, 4);
  const a3 = await answer(behind);
  assert.equal(a3.copies.length, 1);
  assert.equal(a3.suites.passed, 4, 'every suite ran, in one copy');
  assert.equal(a3.packed, true);
  assert.equal(a3.packed_note, 'Ran in 1 copy instead of 3 because the playtest machines were busy (1 waiting in line); the suites meant for each of the 3 copies still ran in a fresh Play session of their own, one after another.');
  // Jungle Base keeps stateful suites apart with copies: each share got a Play session of its own (started, then stopped).
  const behindTarget = a3.copies[0].target_studio_id;
  const plays = s.calls.filter((c) => c.tool === 'start_stop_play' && c.args.target_studio_id === behindTarget).map((c) => (c.args.is_start ? 'start' : 'stop'));
  assert.deepEqual(plays, ['start', 'stop', 'start', 'stop', 'start', 'stop']);
  const requested = s.calls.filter((c) => c.tool === 'request' && c.target === behindTarget).map((c) => JSON.parse(/\[(=*)\[\n([\s\S]*?)\]\1\]/.exec(c.args.code)[2]));
  assert.deepEqual(requested, [['A'], ['D'], ['B'], ['C']], 'the suites each of the 3 copies would have run, one session each (A and D together), one request per suite');
  assert.equal((await answer(full)).copies.length, 1);
  // Line empty and slots free: as many copies as asked.
  const t = setup({ projects });
  const { value } = await t.run({ project: 'Game', copies: 3, unit: false });
  assert.equal(value.copies.length, 3);
  assert.equal(value.packed, undefined);
});

test('a packed copy waits for its suites as long as the copies it stands for would have', async () => {
  const { projects } = oneProject(tmp(), { serverSuites: ['A', 'B', 'C'], clientSuites: [] });
  let t = Date.parse('2026-12-06T05:00:00Z');
  const gates = new Map();
  let free = false;
  const s = setup({
    projects, now: () => t,
    turn: async (args) => { if (!free) await new Promise((r) => gates.set(args.target_studio_id, r)); return text({ ok: true, status: 'granted', ticket: 'pt_1' }); },
    // The packed run's copy (the 4th) never answers; each poll is a minute.
    studio: (kind, target) => (kind === 'poll' && target === 'agent:copy4' ? (t += 60_000, 'PENDING') : undefined),
  });
  const start = async (args, intent) => JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', unit: false, ...args }, { intent })));
  for (let i = 0; i < MAX_COPIES; i++) await start({ suites: ['A'] }, `busy ${i}`);
  await until(() => gates.size === MAX_COPIES);
  const packed = await start({ copies: 3 }, 'packed');
  free = true;
  for (const go of gates.values()) go();
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  // Its whole answer (the compact one leaves out each copy's timing).
  const a = s.feature.runs.answer(packed.run);
  assert.deepEqual(a.copies.map((c) => c.target_studio_id), ['agent:copy4']);
  // Three Play sessions, each with the limit of the copy it stands for.
  const timeouts = s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS');
  assert.deepEqual(timeouts.map((e) => [e.detail.suite, e.detail.suiteTimeoutMs]), [['A', PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS], ['B', PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS], ['C', PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS]]);
  assert.ok(a.copies[0].timing.suites >= 3 * PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS / 1000, `the sessions' times add up: ${a.copies[0].timing.suites} s`);
  assert.deepEqual(a.suites.failures.map((f) => f.line), ['A', 'B', 'C'].map((n) => `FAIL ${n} > (run) (?s): no answer within ${PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS / 1000}s`), 'each hung suite failed by name');
});

// run_5d159e76 (2026-12-08): a whole-game run packed into one copy gave each Play session about 60 suites and one
// PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS for all of them; every session ran out and no suite there reported.
test('a Play session of many suites sends one request per suite, each with its own limit: suites that together take far longer than the limit all report', async () => {
  const names = ['A', 'B', 'C', 'D', 'E', 'F'];
  const { projects } = oneProject(tmp(), { serverSuites: names, clientSuites: [] });
  const LIMIT = PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS;
  let t = Date.parse('2026-12-08T07:00:00Z');
  const asked = new Map(); // target -> when its request was sent and how many suites it named
  const s = setup({
    projects, now: () => t,
    // The game runs a request's suites one after another, each half the limit; a poll waits a quarter of it.
    studio: (kind, target, code) => {
      if (kind === 'request') { asked.set(target, { at: t, count: JSON.parse(/\[(=*)\[\n([\s\S]*?)\]\1\]/.exec(code)[2]).length }); return undefined; }
      if (kind !== 'poll') return undefined;
      t += LIMIT / 4;
      const { at, count } = asked.get(target);
      return t - at < count * LIMIT / 2 ? 'PENDING' : undefined;
    },
  });
  const { value } = await s.run({ project: 'Game', unit: false });
  assert.equal(value.ok, true, JSON.stringify(value.suites));
  assert.equal(value.suites.passed, names.length, 'every suite reported');
  assert.equal(s.calls.filter((c) => c.tool === 'request').length, names.length);
  assert.equal(s.calls.filter((c) => c.tool === 'start_stop_play' && c.args.is_start).length, 1, 'all in one Play session');
  assert.ok(value.copies[0].timing.suites > 2 * LIMIT / 1000, `the session took ${value.copies[0].timing.suites} s, longer than one limit`);
  assert.ok(!s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS'), 'no suite ran out');
});

test('a suite that never answers fails by name; the ones before it keep their results, the ones after it in that Play session are named as not run and never sent', async () => {
  const { projects } = oneProject(tmp(), { serverSuites: ['A', 'B', 'C', 'D'], clientSuites: [] });
  let t = Date.parse('2026-12-08T07:00:00Z');
  const s = setup({
    projects, now: () => t,
    studio: (kind, target) => {
      if (kind !== 'poll' || s.sent.get(target).names[0] !== 'B') return undefined;
      t += 60_000;
      return 'PENDING';
    },
  });
  const { value } = await s.run({ project: 'Game', unit: false });
  assert.equal(value.ok, false);
  assert.equal(value.suites.passed, 1, 'A');
  const limit = PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS / 1000;
  assert.deepEqual(value.suites.failures.map((f) => f.line), [
    `FAIL B > (run) (?s): no answer within ${limit}s`,
    `FAIL C > (not run) (?s): ${fill(PLAYTESTS_SCRIPTED_NOT_RUN_TEXT, { suite: 'B', seconds: limit })}`,
    `FAIL D > (not run) (?s): ${fill(PLAYTESTS_SCRIPTED_NOT_RUN_TEXT, { suite: 'B', seconds: limit })}`,
  ]);
  assert.deepEqual(s.calls.filter((c) => c.tool === 'request').map((c) => JSON.parse(/\[(=*)\[\n([\s\S]*?)\]\1\]/.exec(c.args.code)[2])), [['A'], ['B']], 'nothing sent beside the hung suite');
  const timeout = s.activity.list().find((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS');
  assert.deepEqual(timeout.detail, { suite: 'B', suiteTimeoutMs: PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS, notRun: ['C', 'D'] });
  assert.match(timeout.summary, /B gave no answer within \d+ s; the 2 after it in this Play session are reported as not run$/);
  assert.deepEqual(s.closed, ['agent:copy1'], 'Play stopped and the copy closed as usual');
});

test('mergeReports: one report stands; several become one with every case, the seconds added up, Ok only when all were', () => {
  const one = { Ok: true, Seconds: 2, Cases: [{ Suite: 'A' }], Suites: ['A'] };
  assert.equal(mergeReports([one]), one);
  assert.deepEqual(mergeReports([one, { Ok: false, Seconds: 1.5, Cases: [{ Suite: 'B' }] }]), { Ok: false, Seconds: 3.5, Cases: [{ Suite: 'A' }, { Suite: 'B' }] });
  assert.equal(mergeReports([one, one]).Ok, true);
  assert.equal(mergeReports([]).Ok, false, 'nothing ran: not Ok');
});

test('the next scripted copy opens once the previous one is launched, not connected; the open gap still spaces them (PLAYTESTS_SCRIPTED_OPEN_CHAIN_UNTIL_LAUNCHED)', async () => {
  const { projects } = oneProject(tmp(), { serverSuites: ['A', 'B', 'C'], clientSuites: [] });
  const connect = [];
  const s = setup({
    projects,
    open: async (_args, _n, callCtx) => {
      callCtx.room.onClaimed();
      await callCtx.room.beforeLaunch();
      callCtx.room.onLaunched();
      await new Promise((r) => connect.push(r)); // the copy connects about a minute later
      return undefined;
    },
  });
  const going = s.run({ project: 'Game', copies: 3, unit: false });
  await until(() => connect.length === 3);
  assert.equal(s.calls.filter((c) => c.tool === 'open_test_copy').length, 3, 'all three launched while none had connected');
  assert.equal(s.sleeps.length, 2, 'each after the open gap');
  assert.ok(s.sleeps.every((ms) => ms > 0 && ms <= PLAYTESTS_SCRIPTED_OPEN_GAP_MS));
  for (const go of connect) go();
  const { value } = await going;
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(value.copies.length, 3);

  // A copies feature that never says it launched: the launch turn is held until that open ends.
  const held = [];
  const t = setup({ projects, open: async (_args, _n, callCtx) => { await callCtx.room.beforeLaunch(); await new Promise((r) => held.push(r)); return undefined; } });
  const slow = t.run({ project: 'Game', copies: 3, unit: false });
  await until(() => held.length === 1);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(held.length, 1, 'the second launch waits for the first open to end');
  const opens = () => t.calls.filter((c) => c.tool === 'open_test_copy').length;
  while (opens() < 3 || held.length) {
    if (held.length) held.shift()();
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal((await slow).value.ok, true);
});

// ------------------------------------------------------------ harness helpers

test('harness: discovers the layout from disk, skips .server/.client scripts, falls back to a linked Runner', () => {
  const root = tmp();
  const repo = makeRepo(root, { runnerLinked: true });
  // A Controller linked from the Framework, whose folder holds the Runner.
  const framework = tmp();
  fs.writeFileSync(path.join(framework, 'Controller.lua'), 'return "fw controller"');
  fs.writeFileSync(path.join(framework, 'Runner.lua'), 'return "fw runner"');
  fs.rmSync(path.join(repo.client, 'Controller.lua'));
  const files = {
    exists: (p) => fs.existsSync(p),
    readFile: (p) => (p === path.join(repo.client, 'Controller.lua') ? 'return "fw controller"' : (fs.existsSync(p) && fs.statSync(p).isFile() ? fs.readFileSync(p, 'utf8') : null)),
    list: (d) => { try { return fs.readdirSync(d); } catch { return []; } },
    realpath: (p) => (p === path.join(repo.client, 'Controller.lua') ? path.join(framework, 'Controller.lua') : p),
  };
  const tests = discoverTests(root, files);
  assert.equal(tests.harness.Runner, 'return "fw runner"');
  assert.deepEqual(tests.units.map((u) => u.name), ['Alpha', 'Beta']);
  assert.deepEqual(tests.serverSuites.map((u) => u.name), ['Round']);
  assert.deepEqual(tests.clientSuites.map((u) => u.name), ['Hud']);
});

/** A game whose Duel suite asks for two clients (its client half's clients line) beside a solo Round suite. */
function duelProject(root) {
  const made = oneProject(root, { serverSuites: ['Round', 'Duel'], clientSuites: ['Duel'] });
  fs.writeFileSync(path.join(made.repo.client, 'Suites', 'Duel.luau'), '-- Two players: one shoots, the other sees it.\n-- clients = 2\nreturn function(t) end');
  return made;
}

test('a suite with a "-- clients = 2" line plays in a multiplayer test of its own, in a copy of its own, and each case line names its side', async () => {
  const { projects } = duelProject(tmp());
  const s = setup({ projects });
  const { value } = await s.run({ project: 'Game', unit: false, verbose: true });
  assert.equal(value.ok, true, JSON.stringify(value));
  // Round plays solo in the first copy; Duel in a second copy, with a server and two clients.
  assert.deepEqual(value.copies.map((c) => [c.target_studio_id, c.clients ?? 1]), [['agent:copy1', 1], ['agent:copy2', 2]]);
  assert.deepEqual(s.calls.filter((c) => c.tool === 'start_stop_play' && c.args.is_start).map((c) => c.args.target_studio_id), ['agent:copy1']);
  assert.equal(s.calls.filter((c) => c.tool === 'wait_for_playtest' && c.args.target_studio_id === 'agent:copy2').length, 0, 'the copy itself never plays');
  const { Id, ...request } = s.multi.get('agent:copy2');
  assert.match(Id, /^mc_/);
  assert.deepEqual(request, { Names: ['Duel'], Clients: 2, BootSeconds: PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS / 1000, SuiteSeconds: PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS / 1000 });
  // In Edit: start, (its server and players up) collect, then (its Studios gone) the gateway's scripts out again.
  assert.deepEqual(s.calls.filter((c) => c.target === 'agent:copy2' && /^multi|^playChildren/.test(c.tool)).map((c) => [c.tool, c.datamodel]), [['multiStart', 'Edit'], ['playChildren', undefined], ['multiPoll', 'Edit'], ['playChildren', undefined], ['multiClean', 'Edit']]);
  assert.equal(s.calls.filter((c) => c.tool === 'stopPlayChildren').length, 0, 'they closed by themselves');
  assert.deepEqual(value.suites.lines.filter((l) => l.includes('Duel')), [
    'PASS Duel > sees the other player [Server] (1s)', 'PASS Duel > sees the other player [Client 1] (1s)', 'PASS Duel > sees the other player [Client 2] (1s)',
  ]);
  assert.ok(value.suites.lines.includes('PASS Round > works (1s)'), 'solo lines stay as they were');
  assert.ok(value.errors.includes('Client 2: oops'), 'each client\'s console errors come back');
  assert.deepEqual(s.closed.sort(), ['agent:copy1', 'agent:copy2']);
  // It waited for all its slots: the solo copy held one.
  assert.ok(s.activity.list().some((e) => e.rule === 'playtests.scripted.maxClients' && e.action === 'hold' && e.action === 'hold'));
});

test('a multi-client copy holds MULTI_SLOTS slots while its test runs, then gives them back', async () => {
  const { projects } = duelProject(tmp());
  let release;
  const gate = new Promise((r) => { release = r; });
  const s = setup({ projects, studio: (kind) => (kind === 'multiPoll' ? gate.then(() => undefined) : undefined) });
  // The gate answers undefined, so the default report follows; the fake's default branch runs after it.
  const start = async (args, intent) => JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', unit: false, ...args }, { intent })));
  const duel = await start({ suites: ['Duel'] }, 'duel');
  await until(() => s.calls.some((c) => c.tool === 'multiPoll'));
  assert.equal(MULTI_SLOTS, MAX_COPIES, 'two clients take every scripted slot');
  const round = await start({ suites: ['Round'] }, 'round');
  await until(() => s.activity.list().some((e) => e.rule === 'testCopies.maxPerMachine' && e.action === 'hold'));
  assert.equal(s.calls.filter((c) => c.tool === 'open_test_copy').length, 1, 'no second copy while the server and clients run');
  release();
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  for (const run of [duel, round]) {
    const a = JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', result_of: run.run }, {})));
    assert.equal(a.ok, true, JSON.stringify(a));
  }
  const order = s.calls.map((c) => c.tool);
  assert.ok(order.indexOf('playChildren') < order.lastIndexOf('open_test_copy'), 'the next copy opened once the test Studios were gone');
});

// 2026-12-06 12:57Z: the test copies' idle sweep closed a NetTest copy "unused for 10 min" mid-run: nothing held Play
// in a multi-client copy and the run's own execute_luau polls did not count as use.
test('every call a run makes in its copy restarts the copy\'s idle clock, before and after, so a long multi-client test is never idle-closed', async () => {
  const { projects } = duelProject(tmp());
  let t = Date.parse('2026-12-06T10:00:00Z');
  const s = setup({ projects, now: () => t, studio: (kind) => (kind === 'multiPoll' ? (t += 60_000, 'WAITING') : undefined) });
  await s.run({ project: 'Game', suites: ['Duel'], unit: false });
  const luau = s.calls.map((c, i) => ({ ...c, i })).filter((c) => c.target === 'agent:copy1' && c.args?.code !== undefined);
  const polls = luau.filter((c) => c.tool === 'multiPoll').length;
  assert.ok(polls > 5, `the test ran long enough to be idle-closed (${polls} polls of a minute)`);
  // calls[i] is pushed as the call goes out: a touch with at === i came just before it, one with at === i + 1 just after.
  const mine = s.touches.filter((x) => x.target === 'agent:copy1').map((x) => x.at);
  for (const c of luau) {
    assert.ok(mine.includes(c.i), `a touch before ${c.tool} (call ${c.i})`);
    assert.ok(mine.includes(c.i + 1), `a touch after ${c.tool} (call ${c.i}), before the next call`);
  }
});

// 2026-12-06 12:46Z: NetTest's test server stalled opening the place, started no players, and the copy held every
// scripted slot for 11 minutes. The gateway gives the players PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS, ends the
// test, tries once more, then fails plainly.
/** A copy whose multi-client test stalls (only its server runs) on the tries listed, until its Studios are ended. */
function stallSetup(stallOn) {
  const { projects } = duelProject(tmp());
  let t = Date.parse('2026-12-06T12:46:00Z');
  let starts = 0;
  let stalled = false;
  const ended = '{"Ok":false,"Cases":[{"Suite":"(harness)","Case":"(run)","Side":"Server","Status":"fail","Message":"the multiplayer test ended without a report"}]}';
  const s = setup({
    projects, now: () => t,
    studio: (kind) => {
      if (kind === 'multiStart') { starts++; stalled = stallOn.includes(starts); }
      // Its Studios were ended: the test ends with no report.
      if (kind === 'multiPoll' && stallOn.includes(starts)) { stalled = false; return ended; }
      return undefined;
    },
    // A stalled test: its server alone, a look every PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS. Otherwise the server and both players until it reports.
    children: () => (stalled ? (t += PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS, [701]) : (s.calls.filter((c) => c.tool === 'multiPoll').length < starts ? [801, 802, 803] : [])),
  });
  return { s, starts: () => starts };
}

test('a multi-client test whose players never join is ended after PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS and tried once more', async () => {
  const { s, starts } = stallSetup([1]);
  const { value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(starts(), 2, 'started twice');
  assert.deepEqual(s.calls.filter((c) => c.tool === 'stopPlayChildren').map((c) => c.pids), [[701]], 'the lone server is ended');
  const join = s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS');
  assert.equal(join.length, 1);
  assert.equal(join[0].action, 'other');
  assert.match(join[0].summary, new RegExp(`Duel: the 2 test players never joined: 1 of the test's 3 Studios \\(a server and 2 players\\) were running ${PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS} s after it started; ended it, trying once more`));
  assert.ok(s.sleeps.includes(PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS));
  assert.equal(s.feature.summary().running, 0, 'every slot back');
});

test('a multi-client test whose players never join on either try is untested and says so, its Studios ended and its slots free', async () => {
  const { s, starts } = stallSetup([1, 2]);
  const { value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false });
  assert.equal(value.ok, false);
  assert.equal(starts(), PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_TRIES);
  assert.equal(value.suites.failed, 0, 'no test ran, so none failed');
  assert.match(value.suites.not_run[0].line, /^NOT RUN \(harness\) > \(join\) \[Server\] .*the 2 test players never joined: 1 of the test's 3 Studios .* after it started \(2 tries\)/);
  assert.deepEqual([value.verdict, value.fault], ['untested', 'roblox']);
  assert.match(value.reason, /^the 2 test players never joined/);
  assert.deepEqual(s.calls.filter((c) => c.tool === 'stopPlayChildren').map((c) => c.pids), [[701], [701]]);
  const join = s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS').map((e) => e.action);
  assert.deepEqual(join, ['other', 'skip']);
  assert.ok(!s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS'), 'no wait for the suite time limit');
  assert.deepEqual(s.closed, ['agent:copy1']);
  assert.equal(s.feature.summary().running, 0, 'every slot back');
});

test('a multi-client test whose players join is never ended early', async () => {
  const { projects } = duelProject(tmp());
  const s = setup({ projects });
  const { value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false });
  assert.equal(value.ok, true);
  assert.equal(s.calls.filter((c) => c.tool === 'multiStart').length, 1);
  assert.ok(!s.calls.some((c) => c.tool === 'stopPlayChildren'));
  assert.ok(!s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS'));
  assert.ok(!s.sleeps.includes(PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS), 'its server and players were up at the first look');
});

// run_5d159e76 (2026-12-08): ActionsTwoPlayers' two player Studios opened in Edit and never joined; three Studios
// ran, so the join check called the test joined and it failed 120 s later as "0 of 2 clients had the harness ready".
function connectSetup(answers) {
  const { projects } = duelProject(tmp());
  let t = Date.parse('2026-12-08T07:27:19Z');
  const ended = '{"Ok":false,"Cases":[{"Suite":"(harness)","Case":"(run)","Side":"Server","Status":"fail","Message":"the multiplayer test ended without a report"}]}';
  const looks = [];
  const s = setup({
    projects, now: () => t,
    // The copy's test: its server and two players, as the Studio list shows them (their Studios run either way).
    sessions: (id) => (id === 'agent:copy1' ? [{ target_studio_id: 'agent:srv1', role: 'server' }, { target_studio_id: 'agent:cl1', role: 'client' }, { target_studio_id: 'agent:cl2', role: 'client' }] : []),
    studio: (kind, target) => {
      if (kind === 'players') { looks.push(target); t += PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS; return answers(looks.length); }
      // Its Studios were ended: the test ends with no report.
      if (kind === 'multiPoll' && s.calls.some((c) => c.tool === 'stopPlayChildren')) return ended;
      return undefined;
    },
  });
  return { s, looks };
}

test('a multi-client test whose player Studios run but never connect to its server is untested as never connected, at the join limit, with no second try', async () => {
  const c = connectSetup(() => '0');
  const { value } = await c.s.run({ project: 'Game', suites: ['Duel'], unit: false });
  assert.equal(value.ok, false);
  assert.equal(c.s.calls.filter((x) => x.tool === 'multiStart').length, 1, 'never started again');
  assert.ok(c.looks.every((target) => target === 'agent:srv1'), 'the test\'s server was asked');
  const text = fill(PLAYTESTS_SCRIPTED_CLIENTS_NEVER_CONNECTED_TEXT, { connected: 0, clients: 2, seconds: PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS });
  assert.equal(value.suites.not_run[0].line, `NOT RUN (harness) > (join) [Server] (?s): ${text}`);
  assert.deepEqual([value.verdict, value.reason], ['untested', text]);
  const join = c.s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS');
  assert.deepEqual(join.map((e) => [e.action, e.detail.connected]), [['skip', 0]]);
  assert.match(join[0].summary, /opened but never connected \(opened in Edit\); ended it, so its slots are free$/);
  assert.equal(c.s.calls.filter((x) => x.tool === 'stopPlayChildren').length >= 1, true, 'its Studios ended');
  assert.deepEqual(c.s.closed, ['agent:copy1']);
  assert.equal(c.s.feature.summary().running, 0, 'every slot back');
});

test('a multi-client test whose players connect a few looks after their Studios start runs as usual', async () => {
  const c = connectSetup((n) => (n < 3 ? String(n - 1) : '2'));
  const { value } = await c.s.run({ project: 'Game', suites: ['Duel'], unit: false });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(c.looks.length, 3);
  assert.ok(!c.s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS'));
  assert.equal(c.s.calls.filter((x) => x.tool === 'multiStart').length, 1);
});

// 2026-12-03 09:20Z: a two-player test's player Studio on the MacBook crashed 3 s after it started (the Play-start
// segfault, PLAYTESTS_SCRIPTED_PLAY_CRASH_PATTERN); its test could never have every player join.
test('a multi-client test one of whose Studios crashes before every player joined is ended at once, not after PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS, and tried once more', async () => {
  const { projects } = duelProject(tmp());
  let t = Date.parse('2026-12-03T09:19:47Z');
  let starts = 0;
  let looks = 0;
  const ended = '{"Ok":false,"Cases":[{"Suite":"(harness)","Case":"(run)","Side":"Server","Status":"fail","Message":"the multiplayer test ended without a report"}]}';
  const s = setup({
    projects, now: () => t,
    studio: (kind) => {
      if (kind === 'multiStart') starts++;
      if (kind === 'multiPoll' && starts === 1) return ended;
      return undefined;
    },
    // First try: the server and one player, then the player crashes. Second try: all three until it reports.
    children: () => {
      if (starts === 1) { t += PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS; looks++; return looks === 1 ? [801, 802] : [801]; }
      return s.calls.filter((c) => c.tool === 'multiPoll').length < starts ? [901, 902, 903] : [];
    },
  });
  const { value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(starts, 2, 'started twice');
  assert.equal(s.sleeps.filter((ms) => ms === PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS).length, 1, 'ended at the first look that found a Studio gone');
  const join = s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS');
  assert.equal(join.length, 1);
  assert.match(join[0].summary, /Duel: one of the test's Studios went away \(crashed\) before its 2 players joined: 2 of its 3 Studios \(a server and 2 players\) had started, then 1; ended it, trying once more/);
  assert.equal(s.feature.summary().running, 0, 'every slot back');
});

test('PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES: a multi-client copy whose own Studio goes away before its test reports goes back in line for a fresh copy', async () => {
  const { projects } = duelProject(tmp());
  const s = setup({
    projects,
    studio: (kind, target) => (kind === 'multiPoll' && target === 'agent:copy1' ? text(fill(HEALTH_END_CALLS_ON_STUDIO_DISCONNECT_TEXT, { target, machine: 'agent', tool: 'execute_luau', seconds: 3 }), true) : undefined),
  });
  const { value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(value.copies[0].target_studio_id, 'agent:copy2');
  assert.ok(s.closed.includes('agent:copy1'), 'the copy that went away is closed');
  const back = s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES');
  assert.equal(back.length, 1);
  assert.match(back[0].summary, /went away during the multi-client test/);
  assert.equal(s.feature.summary().running, 0, 'every slot back');
});

// 2026-12-07 01:56-02:15Z: a two-player run at the front of the line waited for all 3 slots behind one long copy, and
// strictly first come, first served, two slots sat empty while nineteen runs waited.
test('while a multi-client run at the front waits for all its slots, PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS one-slot runs take the free ones, then the line drains for it', async () => {
  const { projects } = duelProject(tmp());
  let release;
  const gate = new Promise((r) => { release = r; });
  // Every solo copy plays until released; the multi-client test reports at once.
  const s = setup({ projects, studio: (kind) => (kind === 'poll' ? gate.then(() => undefined) : undefined) });
  const start = async (suite, intent) => JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', unit: false, suites: [suite] }, { intent })));
  const opened = () => s.calls.filter((c) => c.tool === 'open_test_copy').length;
  const a = await start('Round', 'solo a');
  await until(() => s.calls.some((c) => c.tool === 'poll'));
  const duel = await start('Duel', 'duel');
  await until(() => s.activity.list().some((e) => e.rule === 'playtests.scripted.maxClients' && e.action === 'hold' && e.action === 'hold'));
  const b = await start('Round', 'solo b');
  const c = await start('Round', 'solo c');
  await until(() => opened() === 3);
  const d = await start('Round', 'solo d');
  await until(() => s.activity.list().filter((e) => e.rule === 'testCopies.maxPerMachine' && e.action === 'hold').length >= 1);
  const backfills = s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS');
  assert.equal(backfills.length, PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS);
  // Each names both runs by id, so the order can be followed in Activity (orchestrator, 2026-12-07).
  assert.deepEqual(backfills.map((e) => e.summary), [b, c].map((run, i) => `run_playtest Game (${run.run}) ran ahead of the multi-client run run_playtest Game (${duel.run}) while it waited for 3 slots, in a slot that would have sat free (${i + 1} of at most 2 runs let ahead of it)`));
  // Holds name the run too.
  assert.ok(s.activity.list().some((e) => e.rule === 'playtests.scripted.maxClients' && e.action === 'hold' && e.summary.startsWith(`run_playtest Game (${duel.run}) waits in line for 3 copy slots`)));
  assert.equal(s.feature.summary().running, 3, 'the free slots are used');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(opened(), 3, 'no fourth copy: the line drains for the multi-client run');
  release();
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  for (const run of [a, duel, b, c, d]) {
    const answer = JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', result_of: run.run }, {})));
    assert.equal(answer.ok, true, JSON.stringify(answer));
  }
  // The multi-client run got the next copy, before the run that came after the backfill was used up.
  assert.deepEqual(s.calls.filter((x) => x.tool === 'multiStart').map((x) => x.target), ['agent:copy4']);
  assert.equal(opened(), 5);
});

test('a multi-client run at the front lets nobody ahead into slots warm copies are giving up for it', async () => {
  const { projects } = duelProject(tmp());
  const s = setup({ projects });
  const { value } = await s.run({ project: 'Game', unit: false });
  assert.equal(value.ok, true);
  assert.ok(!s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS'), 'one run of one solo share and one multi-client share: nothing to let ahead');
});

test('a multi-client test that never reports is ended: every Studio it started is closed, and the case fails', async () => {
  const { projects } = duelProject(tmp());
  let t = Date.parse('2026-12-06T10:00:00Z');
  const s = setup({
    projects, now: () => t,
    // The test hangs: no report, and its server and clients never close by themselves.
    studio: (kind) => (kind === 'multiPoll' ? (t += 60_000, 'WAITING') : undefined),
    children: () => [501, 502, 503],
  });
  const { value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false });
  assert.equal(value.ok, false);
  assert.match(value.suites.failures[0].line, /^FAIL \(harness\) > \(run\) \[Server\] .*no report from the multi-client test within \d+s/);
  assert.deepEqual(s.calls.filter((c) => c.tool === 'stopPlayChildren').map((c) => c.pids), [[501, 502, 503]]);
  assert.equal(s.sleeps.filter((ms) => ms === PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_POLL_MS).length, Math.ceil(PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_GRACE_MS / PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_POLL_MS));
  const ended = s.activity.list().find((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_GRACE_MS');
  assert.equal(ended.action, 'close');
  assert.match(ended.summary, /ended the 3 test Studios \(pids 501, 502, 503\)/);
  assert.ok(s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS' && /multi-client test of Duel gave no report/.test(e.summary)));
  assert.ok(s.calls.some((c) => c.tool === 'multiClean'), 'the gateway\'s scripts come out of the copy');
  assert.deepEqual(s.closed, ['agent:copy1']);
});

test('clients: n plays every suite asked with n clients; clients: 1 plays them solo; more than MAX_CLIENTS plays with the most', async () => {
  let { projects } = duelProject(tmp());
  let s = setup({ projects });
  let { value } = await s.run({ project: 'Game', suites: ['Round', 'Duel'], unit: false, clients: 2 });
  assert.deepEqual(value.copies.map((c) => c.clients), [2]);
  assert.deepEqual([...s.calls.filter((c) => c.tool === 'multiStart')].length, 2, 'each suite in a test of its own');
  ({ projects } = duelProject(tmp()));
  s = setup({ projects });
  ({ value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false, clients: 1 }));
  assert.deepEqual(value.copies.map((c) => c.clients ?? 1), [1]);
  assert.equal(s.calls.filter((c) => c.tool === 'multiStart').length, 0);
  ({ projects } = duelProject(tmp()));
  s = setup({ projects });
  ({ value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false, clients: MAX_CLIENTS + 2 }));
  assert.deepEqual(value.copies.map((c) => c.clients), [MAX_CLIENTS]);
  assert.ok(s.activity.list().some((e) => e.rule === 'playtests.scripted.maxClients' && e.action === 'other'));
});

/** A game with a solo Round suite and a manual Bench suite (its server half's `-- manual` line). */
function benchProject(root, { onlyBench = false } = {}) {
  const made = oneProject(root, { serverSuites: onlyBench ? ['Bench'] : ['Round', 'Bench'], clientSuites: [] });
  fs.writeFileSync(path.join(made.repo.server, 'Suites', 'Bench.lua'), '-- A long bench, run by name.\n-- manual\nreturn function(t) end');
  return made;
}

test('a "-- manual" suite runs only when named: suites all leaves it out and says so, in the answer and the release-check report', async () => {
  let { projects } = benchProject(tmp());
  let s = setup({ projects });
  let { value } = await s.run({ project: 'Game', unit: false, report: true, verbose: true });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.deepEqual(s.sent.get('agent:copy1').names, ['Round']);
  assert.deepEqual(value.manual_skipped, ['Bench']);
  assert.equal(value.manual_note, '1 manual suite skipped: Bench (it runs only when named in suites)');
  assert.match(fs.readFileSync(value.report.markdown, 'utf8'), /\n1 manual suite skipped: Bench \(it runs only when named in suites\)\n/);
  // Named, it runs.
  ({ projects } = benchProject(tmp()));
  s = setup({ projects });
  ({ value } = await s.run({ project: 'Game', unit: false, suites: ['Bench'] }));
  assert.deepEqual(s.sent.get('agent:copy1').names, ['Bench']);
  assert.equal(value.manual_skipped, undefined);
  // A game whose only suite is manual opens no copy for an 'all' pass.
  ({ projects } = benchProject(tmp(), { onlyBench: true }));
  s = setup({ projects });
  ({ value } = await s.run({ project: 'Game', unit: false }));
  assert.equal(value.ok, true);
  assert.deepEqual(value.manual_skipped, ['Bench']);
  assert.equal(value.untested, undefined, 'it has tests, they just run by name');
  assert.equal(s.calls.filter((c) => c.tool === 'open_test_copy').length, 0);
});

test('a "-- helper" module goes into the copy but is never a suite or a unit: not listed, not run, refused when named', async () => {
  const made = () => {
    const m = oneProject(tmp(), { serverSuites: ['Round', 'Bodies', 'Tools'], clientSuites: ['Hud', 'Bodies'] });
    // Only the client half of one says so; the other says it in the server half. A line that says more is no such line.
    fs.writeFileSync(path.join(m.repo.client, 'Suites', 'Bodies.luau'), '-- Shared by the suites.\n  --  helper  \nreturn {}');
    fs.writeFileSync(path.join(m.repo.server, 'Suites', 'Tools.lua'), '-- helper\nreturn {}');
    fs.writeFileSync(path.join(m.repo.server, 'Suites', 'Round.lua'), '-- helper functions are in Tools\nreturn function(t) end');
    fs.writeFileSync(path.join(m.repo.server, 'Units', 'Shapes.lua'), '-- helper\nreturn {}');
    return m;
  };
  let s = setup({ projects: made().projects });
  let { value } = await s.run({ project: 'Game' });
  const asked = s.calls.filter((c) => c.tool === 'request').flatMap((c) => JSON.parse(/\[(=*)\[\n([\s\S]*?)\]\1\]/.exec(c.args.code)[2]));
  assert.deepEqual(asked.sort(), ['Hud', 'Round']);
  assert.equal(value.manual_skipped, undefined);
  const written = s.calls.find((c) => c.tool === 'inject').args.code;
  for (const name of ['Bodies', 'Tools', 'Shapes']) assert.match(written, new RegExp(`"${name}"`), `${name} is still there to require`);
  // The harness lists the unit modules itself: it is handed the folder without the helpers.
  assert.match(s.calls.find((c) => c.tool === 'units').args.code, /local HELPERS = \{\["Shapes"\] = true\}/);

  s = setup({ projects: made().projects });
  ({ value } = await s.run({ project: 'Game', suites: ['Round', 'Tools', 'Bodies'] }));
  assert.equal(value.ok, false);
  assert.match(value.error, /^Tools, Bodies are helpers, not suites: .*-- helper/);
  assert.equal(value.fault, 'yours');
  assert.equal(s.calls.filter((c) => c.tool === 'open_test_copy').length, 0, 'nothing opens');
});

/** duelProject whose Duel also asks for the wire meter. */
function wiredDuel(root) {
  const made = duelProject(root);
  fs.writeFileSync(path.join(made.repo.server, 'Suites', 'Duel.lua'), '-- wire = true\nreturn function(t) end');
  return made;
}

test('a "-- wire = true" multi-client suite is metered: a sampler in each client Studio, in step with the test server, rows back as [Client n] lines', async () => {
  const { projects } = wiredDuel(tmp());
  /** @type {string} */
  let state = '';
  let collected;
  const collectedSet = new Promise((r) => { collected = r; });
  const row = (phase, rx) => ({
    Phase: phase, Seconds: 42, SteadyRx: rx, SteadyTx: 0.8, SteadySeconds: 38.5, BurstRx: 120, BurstTx: 4, BurstSeconds: 3, Peak: 45.12, PeakAt: 12.5,
    SteadyRxPackets: 29.04, SteadyTxPackets: 23.96, BurstRxPackets: 41, BurstTxPackets: 30.02,
  });
  const s = setup({
    projects,
    sessions: (id) => (id === 'agent:copy1' ? [
      { target_studio_id: 'agent:srv', role: 'server', playerNumber: null },
      { target_studio_id: 'agent:p2', role: 'client', playerNumber: 2 },
      { target_studio_id: 'agent:p1', role: 'client', playerNumber: 1 },
    ] : []),
    studio: (kind, target, code) => {
      // The test's server: ready once its clients are numbered; done after the suites; it ends once the rows are collected.
      if (kind === 'wireState') {
        const set = /local SET = "(\w+)"/.exec(code)?.[1];
        if (set) { state = set; if (set === 'collected') collected(); return state; }
        return /local WANT = "(\w+)"/.exec(code)[1];
      }
      if (kind === 'wireSample') return 'SAMPLING';
      if (kind === 'wireRead') return JSON.stringify({ Client: target === 'agent:p1' ? 1 : 2, Closed: true, Rows: [row('Start', 1.04), row('Street', target === 'agent:p1' ? 3.21 : 2.5)] });
      if (kind === 'multiPoll') return collectedSet.then(() => undefined);
      return undefined;
    },
  });
  const { value } = await s.run({ project: 'Game', unit: false, suites: ['Duel'] });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(s.multi.get('agent:copy1').Wire, true);
  // In step: server ready, a sampler in each client, go, done, each client's rows, collected.
  assert.deepEqual(s.calls.filter((c) => /^wire/.test(c.tool)).map((c) => [c.tool, c.target, c.datamodel]), [
    ['wireState', 'agent:srv', 'Server'], ['wireSample', 'agent:p2', 'Client'], ['wireSample', 'agent:p1', 'Client'], ['wireState', 'agent:srv', 'Server'],
    ['wireState', 'agent:srv', 'Server'], ['wireRead', 'agent:p2', 'Client'], ['wireRead', 'agent:p1', 'Client'], ['wireState', 'agent:srv', 'Server'],
  ]);
  assert.equal(state, 'collected');
  assert.deepEqual(value.wire, [
    '[Client 1] Duel Start 42.0s: steady rx 1.0 KB/s 29.0 pkt/s, tx 0.8 KB/s 24.0 pkt/s over 38.5s; burst rx 120.0 KB 41.0 pkt/s, tx 4.0 KB 30.0 pkt/s in 3.0s; peak 45.1 KB/s at +12.5s',
    '[Client 1] Duel Street 42.0s: steady rx 3.2 KB/s 29.0 pkt/s, tx 0.8 KB/s 24.0 pkt/s over 38.5s; burst rx 120.0 KB 41.0 pkt/s, tx 4.0 KB 30.0 pkt/s in 3.0s; peak 45.1 KB/s at +12.5s',
    '[Client 2] Duel Start 42.0s: steady rx 1.0 KB/s 29.0 pkt/s, tx 0.8 KB/s 24.0 pkt/s over 38.5s; burst rx 120.0 KB 41.0 pkt/s, tx 4.0 KB 30.0 pkt/s in 3.0s; peak 45.1 KB/s at +12.5s',
    '[Client 2] Duel Street 42.0s: steady rx 2.5 KB/s 29.0 pkt/s, tx 0.8 KB/s 24.0 pkt/s over 38.5s; burst rx 120.0 KB 41.0 pkt/s, tx 4.0 KB 30.0 pkt/s in 3.0s; peak 45.1 KB/s at +12.5s',
  ]);
});

test('a wire row without packet counts (an older sampler) reads as before, with no pkt/s', () => {
  const row = { Phase: 'Floor', Seconds: 10, SteadyRx: 1, SteadyTx: 2, SteadySeconds: 9, BurstRx: 3, BurstTx: 4, BurstSeconds: 1, Peak: 5, PeakAt: 0.5 };
  assert.equal(wireLine('NetTest', 1, row), '[Client 1] NetTest Floor 10.0s: steady rx 1.0 KB/s, tx 2.0 KB/s over 9.0s; burst rx 3.0 KB, tx 4.0 KB in 1.0s; peak 5.0 KB/s at +0.5s');
});

test('a multi-client test of a harness without client pairing (Framework v1) says so in the answer and the report', async () => {
  const { projects } = duelProject(tmp());
  const s = setup({
    projects,
    studio: (kind) => (kind === 'multiPoll'
      ? JSON.stringify({ Ok: true, Seconds: 1, Clients: 2, Cases: [{ Suite: 'Duel', Case: 'hits', Status: 'pass', Seconds: 1, Side: 'Server', Clients: 2 }], Note: 'no client pairing', Errors: [] })
      : undefined),
  });
  const { value } = await s.run({ project: 'Game', unit: false, suites: ['Duel'], report: true });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.deepEqual(value.notes, ['Duel: no client pairing']);
  assert.match(fs.readFileSync(value.report.markdown, 'utf8'), /Notes:\n- Duel: no client pairing/);
});

test('the wire meter never holds a test up: a test that ends before its clients are found reports so, and an unmetered suite has no meter', async () => {
  let { projects } = wiredDuel(tmp());
  let s = setup({ projects, sessions: () => [] });
  let { value } = await s.run({ project: 'Game', unit: false, suites: ['Duel'] });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.deepEqual(value.wire, ['Duel: the test ended before its clients were found']);
  assert.equal(s.calls.filter((c) => c.tool === 'wireSample').length, 0);
  ({ projects } = duelProject(tmp()));
  s = setup({ projects, sessions: () => [] });
  ({ value } = await s.run({ project: 'Game', unit: false, suites: ['Duel'] }));
  assert.equal(value.wire, undefined);
  assert.equal(s.multi.get('agent:copy1').Wire, undefined);
});

test('harness: modules in folders under Suites and Units go in as Rojo syncs them (a kit in Suites/Kit/), and only the top-level ones are suites', () => {
  const repo = makeRepo(tmp());
  const suites = path.join(repo.server, 'Suites');
  fs.mkdirSync(path.join(suites, 'Kit', 'Deep'), { recursive: true });
  fs.writeFileSync(path.join(suites, 'Kit', 'Handshake.lua'), 'return "handshake"');
  fs.writeFileSync(path.join(suites, 'Kit', 'Deep', 'Wire.luau'), 'return "wire"');
  fs.writeFileSync(path.join(suites, 'Kit', 'notes.md'), 'not a module');
  fs.mkdirSync(path.join(suites, 'Gear'));
  fs.writeFileSync(path.join(suites, 'Gear', 'init.lua'), 'return function(t) end');
  fs.writeFileSync(path.join(suites, 'Gear', 'Part.lua'), 'return "part"');
  fs.mkdirSync(path.join(repo.server, 'Units', 'Helpers'));
  fs.writeFileSync(path.join(repo.server, 'Units', 'Helpers', 'Math.lua'), 'return "math"');
  // Deeper than PLAYTESTS_SCRIPTED_LAYOUT_MODULE_DEPTH: left out.
  const deep = path.join(suites, 'Kit', 'A', 'B', 'C', 'D');
  fs.mkdirSync(deep, { recursive: true });
  fs.writeFileSync(path.join(deep, 'TooDeep.lua'), 'return 1');
  const tests = discoverTests(path.dirname(repo.projectPath));
  assert.deepEqual(tests.serverSuites.map((s) => s.name), ['Gear', 'Round'], 'a folder with an init module is a suite; a plain folder is not');
  assert.deepEqual(suiteNames(tests), ['Gear', 'Hud', 'Round']);
  assert.deepEqual(tests.units.map((u) => u.name), ['Alpha', 'Beta']);
  assert.deepEqual(tests.inner.map((m) => `${m.side} ${m.folder}/${[...m.path, m.name].join('/')} ${m.source === null ? 'Folder' : 'Module'}`), [
    'Server Units/Helpers Folder', 'Server Units/Helpers/Math Module',
    'Server Suites/Gear/Part Module',
    'Server Suites/Kit Folder', 'Server Suites/Kit/A Folder', 'Server Suites/Kit/A/B Folder', 'Server Suites/Kit/A/B/C Folder',
    'Server Suites/Kit/Deep Folder', 'Server Suites/Kit/Deep/Wire Module', 'Server Suites/Kit/Handshake Module',
  ]);
  const code = injectLuau(tests);
  assert.match(code, /\{"Server","Suites","Kit",nil,\{\}\}/);
  assert.match(code, /\{"Server","Suites","Handshake",\[=*\[\nreturn "handshake"\]=*\],\{"Kit"\}\}/);
  assert.match(code, /\{"Server","Suites","Wire",\[=*\[\nreturn "wire"\]=*\],\{"Kit","Deep"\}\}/);
  assert.ok(code.indexOf('"Kit",nil') < code.indexOf('"Handshake"'), 'a folder before what it holds');
  assert.doesNotMatch(code, /TooDeep/);
  assert.match(code, /for _, name in entry\[5\] or \{\} do/);
});

test('harness: multi-client Luau is filled with nothing left open; a suite asks for clients in either half', () => {
  const { repo } = duelProject(tmp());
  const tests = discoverTests(path.dirname(repo.projectPath));
  assert.equal(suiteClients(tests, 'Duel'), 2);
  assert.equal(suiteClients(tests, 'Round'), 1);
  const start = multiStartLuau({ id: 'mc_1', names: ['Duel'], clients: 2, bootSeconds: 120, suiteSeconds: 600 });
  for (const code of [start, multiPollLuau('mc_1'), multiCleanLuau()]) {
    assert.doesNotMatch(code, /__[A-Z_]+__/, code.slice(0, 80));
    assert.doesNotMatch(code, /--@include/);
  }
  assert.match(start, /ExecuteMultiplayerTestAsync, StudioTestService, 2, \{ \["GatewayRunPlaytest"\] = request \}/);
  assert.match(start, /local function findFolders\(\)/, 'the server script finds the harness as inject does');
  assert.match(start, /:FindFirstChild\("ClientAPI"\)/);
  assert.match(start, /SetAttribute\("PlayTestClient", i\)/);
  // A harness whose server module runs suites for a list of players pairs the halves itself: it gets the clients, 1 first.
  assert.match(start, /pcall\(require, roots\.Server\["Service"\]\)/);
  assert.match(start, /type\(Service\.RunSuites\) == "function"/);
  assert.match(start, /pcall\(Service\.RunSuites, Service, names, table\.clone\(ready\), clientAPI\)/);
  // Only a pairing harness (Runner:Meet, Framework v2) gets the list; v1's RunSuites takes one Player.
  assert.match(start, /type\(PairingRunner\.Meet\) == "function"/);
  assert.match(start, /if pairing and gotService/);
  assert.match(start, /Note = note/);
  assert.match(start, /"\^Client%s\*\(%d\+\)\$"/, 'its "Client1" sides read as "Client 1"');
  assert.match(start, /StudioTestService:EndTest\(json\)/);
  assert.match(start, /"Id":"mc_1","Names":\["Duel"\],"Clients":2,"BootSeconds":120,"SuiteSeconds":600/);
  assert.match(multiPollLuau('mc_1'), /_G\["GatewayMultiClient"\]/);
  // The wire meter's Luau.
  const wired = multiStartLuau({ id: 'mc_1', names: ['Duel'], clients: 2, bootSeconds: 120, suiteSeconds: 600, wire: true });
  assert.match(wired, /"Wire":true,"WireSeconds":\d+/);
  assert.match(wired, /SetAttribute\("GatewayWire", "ready"\)/);
  for (const code of [wireSampleLuau('mc_1'), wireReadLuau('mc_1'), wireStateLuau({ set: 'go' }), wireStateLuau({ want: 'done' })]) {
    assert.doesNotMatch(code, /__[A-Z_]+__/, code.slice(0, 80));
  }
  assert.match(wireSampleLuau('mc_1'), /local KEY = "GatewayMultiClientWire_mc_1"/);
  // Only the kit's own names are read (the user, 2026-12-08): the first sampler's names are gone.
  assert.match(wireSampleLuau('mc_1'), /workspace:GetAttribute\("GatewayWirePhase"\)/);
  assert.match(wireSampleLuau('mc_1'), /workspace:GetAttribute\("GatewayWireMoved"\)/);
  assert.doesNotMatch(wireSampleLuau('mc_1'), /Bench/);
  assert.match(wireStateLuau({ set: 'go' }), /local SET = "go"\n[\s\S]*local WANT = nil/);
  assert.match(wireStateLuau({ want: 'done' }), /local SET = nil\n[\s\S]*local WANT = "done"/);
  assert.equal(suiteWire(tests, 'Duel'), false);
  assert.equal(suiteManual(tests, 'Duel'), false);
  assert.equal(caseLine({ Suite: 'Duel', Case: 'hits', Side: 'Server', Clients: 2, Status: 'pass', Seconds: 1 }), 'PASS Duel > hits [Server] (1s)');
  assert.equal(caseLine({ Suite: 'Duel', Case: 'hits', Side: 'Client 2', Clients: 2, Status: 'fail', Seconds: 1, Message: 'missed' }), 'FAIL Duel > hits [Client 2] (1s): missed');
  assert.equal(caseLine({ Suite: 'Round', Case: 'works', Side: 'Server', Status: 'pass', Seconds: 1 }), 'PASS Round > works (1s)');
});

test('harness: Luau is filled from the constants with nothing left open', () => {
  const tests = discoverTests(makeRepo(tmp()).projectPath.replace(/[\\/]default\.project\.json$/, ''));
  for (const code of [injectLuau(tests), unitLuau('ru_1', 'Al'), unitLuau('ru_1', null), unitPollLuau('ru_1'), readyLuau(), requestLuau('rp_1', ['A']), requestLuau('rp_1', null), pollLuau('rp_1'), logLuau(12.5)]) {
    assert.doesNotMatch(code, /__[A-Z_]+__/, code.slice(0, 80));
    assert.doesNotMatch(code, /--@include/);
  }
  assert.match(injectLuau(tests), /local function findFolders\(\)/);
  assert.match(unitLuau('ru_1', 'Al'), /RunUnits\(withoutHelpers\(roots\.Server:FindFirstChild\("Units"\)\), "Al"\)/);
  assert.match(unitLuau('ru_1', null), /FindFirstChild\("Units"\)\), nil\)\n/);
  assert.match(readyLuau(), /GetAttribute\("PlayTestReady"\)/);
  assert.match(readyLuau(), /game:GetService\("ReplicatedStorage"\)/);
  assert.match(logLuau(12.5), /entry\.timestamp >= 12\.5/);
  // A module source ending in "]]" stays inside its long string.
  assert.match(injectLuau(tests), /return "runner \]\]"\]=\]/);
});

// ------------------------------------------------------------ what counts as a pass (the result contract, 2026-12-28)

/** A run whose suites answer with cases[name] (default: one pass); units with unitReport. */
const answering = (root, cases, { unitReport, repo } = {}) => {
  const { projects } = oneProject(root, repo);
  /** @type {*} */
  const s = setup({
    projects,
    studio: (kind, target) => {
      if (kind === 'units' && unitReport) return JSON.stringify(unitReport);
      if (kind !== 'poll') return undefined;
      const { id, names: [name] } = s.sent.get(target);
      const list = (cases[name] ?? [{ Case: 'works', Status: 'pass', Checks: 1 }]).map((c) => ({ Suite: name, Seconds: 1, ...c }));
      return JSON.stringify({ Id: id, Ok: true, Result: { Ok: true, Seconds: 1, Cases: list } });
    },
  });
  return s;
};

test('a known red is never a pass, in the old shape (pass with KnownRed) or the new; skips and known reds are counted beside the passes', () => {
  const cases = [
    { Suite: 'A', Case: 'ok', Status: 'pass', Seconds: 1 },
    { Suite: 'A', Case: 'old', Status: 'pass', Seconds: 1, KnownRed: 'issue 12', Message: 'known red, still red (issue 12): expected 1, got 2' },
    { Suite: 'A', Case: 'new', Status: 'known red', Seconds: 1, KnownRed: 'issue 13', Message: 'issue 13: expected 1, got 3' },
    { Suite: 'A', Case: 'later', Status: 'skip', Seconds: 0, Message: 'needs a second player' },
    { Suite: 'A', Case: 'slow', Status: 'timeout', Seconds: 15, Message: 'still running after 15s' },
    { Suite: 'A', Case: 'lays the map out', Status: 'pass', Seconds: 1, Checks: 0 },
  ];
  assert.deepEqual(cases.map(caseKind), ['pass', 'known red', 'known red', 'skipped', 'fail', 'setup']);
  const sum = summarize([{ Seconds: 1, PassedOmitted: 4, Cases: cases }]);
  assert.deepEqual([sum.passed, sum.failed, sum.skipped, sum.known_red], [5, 1, 1, 2]);
  assert.deepEqual(sum.failures?.map((f) => f.line), ['TIMEOUT A > slow (15s): still running after 15s']);
  assert.deepEqual(sum.set_aside, [
    { line: 'KNOWN RED A > old (1s): known red, still red (issue 12): expected 1, got 2' }, { line: 'KNOWN RED A > new (1s): issue 13: expected 1, got 3' },
    { line: 'SKIP A > later (0s): needs a second player' },
  ]);
  assert.equal(caseLine(cases[5]), 'SETUP A > lays the map out (1s)');
});

test('a suite asked for with no passing case leaves the run untested though the others passed, each named with why; a failure still wins', async () => {
  const cases = {
    Round: [{ Case: 'a', Status: 'skip', Message: 'needs a second player' }, { Case: 'b', Status: 'pass', KnownRed: 'issue 12', Message: 'known red, still red (issue 12): x' }],
    Shop: [], Setup: [{ Case: 'lays the map out', Status: 'pass', Checks: 0 }],
  };
  const repo = { serverSuites: ['Round', 'Shop', 'Setup'], clientSuites: ['Hud'] };
  const s = answering(tmp(), cases, { repo });
  const { result, value, shown } = await s.run({ project: 'Game', report: true });
  assert.equal(shown.verdict, 'untested');
  assert.equal(result.isError, true);
  assert.equal(value.ok, false);
  assert.equal(shown.reason, 'Round has no passing case: 1 skipped (needs a second player), 1 known red (known red, still red (issue 12): x); Setup has no passing case: only setup cases ran; Shop has no passing case: no case ran');
  assert.equal(shown.fault, 'yours');
  assert.deepEqual([shown.suites.passed, shown.suites.failed, shown.suites.skipped, shown.suites.known_red], [1, 0, 1, 1]);
  assert.deepEqual([shown.units.passed, shown.units.skipped, shown.units.known_red], [2, 0, 0]);
  // The kept run and the report say the same.
  const [kept] = s.feature.runs.list();
  assert.equal(kept.state, 'untested');
  assert.deepEqual(kept.games[0].suites, { passed: 1, failed: 0, skipped: 1, known_red: 1 });
  const md = fs.readFileSync(value.report.markdown, 'utf8');
  assert.match(md, /## UNTESTED: Game/);
  assert.match(md, /Suites: 1 passed, 0 failed, 1 skipped, 1 known red, /);
  assert.match(md, /- SKIP Round > a \(1s\): needs a second player/);
  // One failing case anywhere: failed.
  const f = answering(tmp(), { ...cases, Hud: [{ Case: 'timer', Status: 'timeout', Message: 'still running after 15s' }] }, { repo });
  assert.equal((await f.run({ project: 'Game' })).shown.verdict, 'failed');
});

test('the unit pass asked for with no passing case leaves the run untested: every case known red, none matching the filter, or no unit modules', async () => {
  const red = answering(tmp(), {}, { unitReport: { Ok: true, Seconds: 1, Cases: [{ Suite: 'Alpha', Case: 'adds', Status: 'pass', KnownRed: 'issue 9', Message: 'known red, still red (issue 9): x' }] } });
  assert.equal((await red.run({ project: 'Game' })).shown.reason, 'the unit pass has no passing case: 1 known red (known red, still red (issue 9): x)');
  const none = answering(tmp(), {}, { unitReport: { Ok: true, Seconds: 0, Modules: 0, Cases: [] } });
  const n = (await none.run({ project: 'Game', suites: [], filter: 'Nope' })).shown;
  assert.deepEqual([n.verdict, n.reason], ['untested', "the unit pass has no passing case: no unit module's name contains 'Nope'"]);
  const empty = answering(tmp(), {}, { repo: { units: [] } });
  const e = (await empty.run({ project: 'Game', suites: ['Round'], unit: true })).shown;
  assert.deepEqual([e.verdict, e.reason], ['untested', 'the unit pass has no passing case: PlayTest/Units has no modules']);
  // Not asked for: a game with no units passes on its suites.
  assert.equal((await answering(tmp(), {}, { repo: { units: [] } }).run({ project: 'Game' })).shown.verdict, 'passed');
});

test('a suite whose copy could not play it is named beside what passed; where nothing ran at all, the one reason stands', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({ projects, startPlay: () => text('Play is not available', true) });
  const half = (await s.run({ project: 'Game' })).shown;
  assert.equal(half.verdict, 'untested');
  assert.match(half.reason, /^Play did not start: .*; Hud, Round have no passing case: no case ran$/);
  assert.match((await s.run({ project: 'Game', unit: false })).shown.reason, /^Play did not start: [^;]*$/);
});

// ------------------------------------------------------------ a copy without the project's current code

/** open_test_copy's answer with this rojo_sync. */
const syncedAs = (rojoSync) => (args, n) => ({ ok: true, purpose: args.purpose, rojo_sync: rojoSync, ...(rojoSync.error ? { stale_source: true, warning: 'may be old' } : {}), opened: { ok: true, status: 'connected', target_studio_id: `${args.machine ?? 'agent'}:sync${n}` } });

test('a copy its Rojo sync left without the current code is closed untested, with the reason; nothing is written or run in it', async () => {
  const { projects } = oneProject(tmp());
  const cases = [
    [{ synced: false, skipped: "Game's Rojo server is stopped" }, /was skipped: Game's Rojo server is stopped/],
    [{ synced: true, method: 'once', changes: { added: 1, updated: 2, removed: 0, unapplied: 3 }, not_applied: 'ServerStorage.Server.Main' }, /3 of its changes could not be applied: ServerStorage\.Server\.Main/],
    [{ synced: false, error: 'Timed out connecting' }, /did not finish: Timed out connecting/],
  ];
  for (const [sync, why] of cases) {
    const s = setup({ projects, open: syncedAs(sync) });
    const { shown, result } = await s.run({ project: 'Game' });
    assert.equal(shown.verdict, 'untested', JSON.stringify(sync));
    assert.equal(result.isError, true);
    assert.match(shown.reason, why);
    assert.ok(!s.calls.some((c) => ['inject', 'units', 'start_stop_play'].includes(c.tool)), 'nothing ran in it');
    assert.ok(s.closed.length >= 1 && s.closed.length === s.calls.filter((c) => c.tool === 'open_test_copy').length, 'closed at once');
    assert.equal(s.feature.summary().running, 0);
  }
});

test("a failed sync sends the share to another machine by the machine-fault rules; a skip or a change that won't apply is the same everywhere and does not", async () => {
  const { projects } = oneProject(tmp());
  const bad = syncedAs({ synced: false, error: 'the plugin is not running in this Studio' });
  const s = setup({ projects, machines: () => ['mac', 'win'], open: (args, n) => (args.machine === 'mac' ? bad(args, n) : undefined) });
  const { shown } = await s.run({ project: 'Game' });
  assert.equal(shown.verdict, 'passed', shown.reason);
  assert.equal(shown.requeued, 1);
  const t = setup({ projects, machines: () => ['mac', 'win'], open: syncedAs({ synced: false, skipped: "Game's Rojo server is stopped" }) });
  assert.equal((await t.run({ project: 'Game' })).shown.verdict, 'untested');
  assert.equal(t.calls.filter((c) => c.tool === 'open_test_copy').length, 1, 'no other machine would do better');
});

test('a copy whose project maps no files, or a gateway with no Rojo feature, has nothing to sync: the run goes on', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({ projects, open: syncedAs({ synced: false, skipped: 'Game maps no files', nothing_to_sync: true }) });
  assert.equal((await s.run({ project: 'Game' })).shown.verdict, 'passed');
  assert.equal((await setup({ projects }).run({ project: 'Game' })).shown.verdict, 'passed');
});

test("the harness's own CaseHook module goes into the copy with the suites and is never asked for as one", async () => {
  const s = answering(tmp(), { CaseHook: [] }, { repo: { serverSuites: ['CaseHook', 'Round'], clientSuites: ['CaseHook'] } });
  const { shown } = await s.run({ project: 'Game' });
  assert.equal(shown.verdict, 'passed', shown.reason);
  assert.deepEqual(s.calls.filter((c) => c.tool === 'request').length, 1);
  assert.match(s.calls.find((c) => c.tool === 'inject').args.code, /"CaseHook"/);
});

test('a long unit report keeps its known reds and setup cases instead of counting them as passing; the multi-client report counts each kind apart', () => {
  assert.match(unitLuau('ru_1', null), /case\.Status == "pass" and not case\.KnownRed and case\.Checks ~= 0/);
  const code = multiStartLuau({ id: 'mc_1', names: ['Duel'], clients: 2, bootSeconds: 60, suiteSeconds: 60 });
  assert.match(code, /Ok = failed == 0 and passed > 0, Passed = passed, Failed = failed, Skipped = skipped, KnownRed = knownRed,/);
  assert.match(code, /result\.Status == "known red" or \(result\.Status == "pass" and result\.KnownRed\)/);
});

test('harness: long strings, partition, case lines and summaries', () => {
  assert.equal(luauLongString('a'), '[[\na]]');
  assert.equal(luauLongString('x]]y'), '[=[\nx]]y]=]');
  assert.equal(luauLongString('ends]'), '[=[\nends]]=]');
  assert.deepEqual(partition(['a', 'b', 'c', 'd', 'e'], 2), [['a', 'c', 'e'], ['b', 'd']]);
  assert.deepEqual(partition([], 3), [[]]);
  assert.deepEqual(partition(['a'], 3), [['a']]);
  assert.equal(caseLine({ Suite: 'Round', Case: 'reports a known phase', Status: 'pass', Seconds: 0.01, Metrics: { Phase: 'Intermission' } }), 'PASS Round > reports a known phase (0.01s) Phase=Intermission');
  const s = summarize([{ Seconds: 1.234, Cases: [{ Suite: 'A', Case: 'x', Status: 'pass' }] }, { Seconds: 2.06, Cases: [{ Suite: 'B', Case: 'y', Status: 'error', Message: 'bad' }] }, null]);
  assert.equal(s.passed, 1);
  assert.equal(s.failed, 1);
  assert.equal(s.seconds, 2.1);
  assert.equal(s.failures[0].line, 'ERROR B > y (?s): bad');
});

// ------------------------------------------------------------ long unit reports (PLAYTESTS_SCRIPTED_UNIT_REPORT_MAX_CHARS)

test('a unit report too long to send whole keeps its failures and counts the rest: units.luau is filled with the caps', () => {
  const code = unitLuau('ru_1', null);
  assert.match(code, new RegExp(`#text <= ${PLAYTESTS_SCRIPTED_UNIT_REPORT_MAX_CHARS} `));
  assert.match(code, new RegExp(`> ${PLAYTESTS_SCRIPTED_UNIT_REPORT_MESSAGE_CHARS} then`));
  assert.match(code, /report\.PassedOmitted = omitted/);
  assert.match(code, /case\.Status == "pass"/);
  // summarize counts the omitted passing cases and says they are not listed.
  const sum = summarize([{ Ok: false, Seconds: 5.4, PassedOmitted: 812, Cases: [{ Suite: 'OwnerSwap', Case: 'hands the NPC back', Side: 'Edit', Status: 'fail', Seconds: 0, Message: 'expected 1, got 2' }] }]);
  assert.equal(sum.passed, 812);
  assert.equal(sum.failed, 1);
  assert.equal(sum.failures?.[0].line, 'FAIL OwnerSwap > hands the NPC back (0s): expected 1, got 2');
  assert.equal(sum.lines?.at(-1), omittedLine(812));
  assert.equal(omittedLine(1), '1 passing case not listed: the unit report was too long to send whole');
});

test('salvageCases reads the cases that did not pass out of a cut report; a pass is never one', () => {
  const pass = (n) => ({ Seconds: 0, Side: 'Edit', Status: 'pass', Suite: 'ActionMachine', Case: `case ${n}` });
  const whole = JSON.stringify({ Modules: 77, Ok: false, Cases: [pass(1), { Seconds: 0.1, Side: 'Edit', Status: 'fail', Suite: 'EngineSoak', Case: 'one owner', Message: 'expected 1, got 2' }, pass(2), { Status: 'error', Suite: 'Pose', Case: 'masks', Message: 'Pose:12: attempt to index nil' }, pass(3)] });
  const cut = whole.slice(0, whole.indexOf('case 3') - 20); // not-a-rule: cuts inside the last case
  assert.throws(() => JSON.parse(cut));
  const found = salvageCases(cut);
  assert.deepEqual(found.map((c) => `${c.Suite} > ${c.Case}`), ['EngineSoak > one owner', 'Pose > masks']);
  assert.deepEqual(salvageCases('not json'), []);
});

test('run_playtest: a unit answer cut short names its failing case and says why, not just "(units) > (run)" (JB Engine, 2026-12-07)', async () => {
  const { projects } = oneProject(tmp());
  const pass = (n) => ({ Seconds: 0, Side: 'Edit', Status: 'pass', Suite: 'ActionMachine', Case: `phase ${n}` });
  const cases = [...Array.from({ length: 40 }, (_, i) => pass(i)), { Seconds: 0, Side: 'Edit', Status: 'fail', Suite: 'OwnerSwap', Case: 'hands the NPC back', Message: 'OwnerSwap:41: expected 1, got 2' }, ...Array.from({ length: 40 }, (_, i) => pass(i + 40))]; // not-a-rule: passing cases around one failure
  const whole = JSON.stringify({ Modules: 77, Seconds: 5.4, Version: 1, Ok: false, Cases: cases });
  const cut = whole.slice(0, Math.floor(whole.length * 0.8)); // not-a-rule: execute_luau cut the answer
  const s = setup({ projects, studio: (kind) => (kind === 'units' ? cut : undefined) });
  await s.run({ project: 'Game', suites: [] }, {});
  const [run] = s.feature.runs.list();
  assert.equal(run.state, 'failed');
  const failures = run.games[0].failures;
  assert.equal(failures[0], 'FAIL OwnerSwap > hands the NPC back (0s): OwnerSwap:41: expected 1, got 2', 'the failing unit is named');
  assert.equal(failures[1], `FAIL (units) > (run) (?s): the unit report could not be read: its ${cut.length}-character answer was cut short (execute_luau cuts long answers) or is not JSON; the cases that did not pass, as far as it got, are listed`);
  assert.equal(failures.length, 2);
});

// ------------------------------------------------------------ long suite reports (PLAYTESTS_SCRIPTED_REPORT_PART_BYTES)

const ANSWER_LIMIT = 100_000; // not-a-rule: about where execute_luau cuts an answer
/** What Studio answers a poll for this report: as report-part.luau does it (whole when the poll asks for no part), cut at execute_luau's limit. */
function studioAnswer(report, code) {
  const from = Number(/local from = (\d+)/.exec(code)?.[1] ?? 0);
  const most = Number(/#raw <= (\d+) then return raw/.exec(code)?.[1] ?? 0);
  const bytes = Buffer.from(report);
  if (!from || (from === 1 && bytes.length <= most)) return report.slice(0, ANSWER_LIMIT);
  let to = Math.min(from + most - 1, bytes.length);
  while (to < bytes.length && (bytes[to] & 0xC0) === 0x80) to--; // not-a-rule: a UTF-8 continuation byte
  return `PART ${to < bytes.length ? to + 1 : 0} ${bytes.length}\n${bytes.subarray(from - 1, to).toString('utf8')}`.slice(0, ANSWER_LIMIT);
}
/** A suite's cases whose metrics make the report longer than two answers, with characters of several bytes in them. */
const longCases = (suite, extra = {}) => Array.from({ length: 50 }, (_, i) => ({ Suite: suite, Case: `case ${i}`, Status: 'pass', Seconds: 0.1, Side: 'Server', Metrics: { trace: 'é→x'.repeat(1000 + i) }, ...extra })); // not-a-rule: a long report

test('run_playtest: a suite whose report is longer than one answer is read in parts, every case of it, and passes', async () => {
  const { projects } = oneProject(tmp(), { clientSuites: [] });
  const s = setup({ projects });
  const long = setup({ projects, studio: (kind, target, code) => (kind === 'poll' ? studioAnswer(JSON.stringify({ Id: long.sent.get(target).id, Ok: true, Result: { Ok: true, Seconds: 5, Cases: longCases('Round') } }), code) : undefined) });
  const { value } = await long.run({ project: 'Game', suites: ['Round'] });
  assert.equal(value.ok, true, JSON.stringify(value.suites?.failures ?? value).slice(0, 400));
  assert.equal(value.suites.passed, 50);
  assert.ok(long.calls.filter((c) => c.tool === 'poll').length > 2, 'one poll per part');
  await s.run({ project: 'Game', suites: ['Round'] });
  assert.equal(s.calls.filter((c) => c.tool === 'poll').length, 1, 'a report that fits is one poll, as before');
});

test('run_playtest: a multi-client test\'s report longer than one answer is read in parts too', async () => {
  const { projects } = duelProject(tmp());
  const s = setup({ projects, studio: (kind, target, code) => (kind === 'multiPoll' ? studioAnswer(JSON.stringify({ Ok: true, Seconds: 5, Clients: 2, Cases: longCases('Duel', { Clients: 2 }), Errors: [] }), code) : undefined) });
  const { value } = await s.run({ project: 'Game', suites: ['Duel'] });
  assert.equal(value.ok, true, JSON.stringify(value.suites?.failures ?? value).slice(0, 400));
  assert.equal(value.suites.passed, 50);
});

test('run_playtest: a suite report that still comes cut or loses a part is not run and the run untested, never failed', async () => {
  const { projects } = oneProject(tmp(), { clientSuites: [] });
  const whole = (id) => JSON.stringify({ Id: id, Ok: true, Result: { Ok: true, Cases: longCases('Round') } });
  for (const [what, answer] of [
    ['cut', (id) => whole(id).slice(0, ANSWER_LIMIT)],
    ['a part gone', (id, code) => (/local from = 1\n/.test(code) ? studioAnswer(whole(id), code) : 'PENDING')],
    ['a part cut', (id, code) => studioAnswer(whole(id), code).slice(0, 20_000)],
  ]) {
    const s = setup({ projects, studio: (kind, target, code) => (kind === 'poll' ? answer(s.sent.get(target).id, code) : undefined) });
    const { value, shown } = await s.run({ project: 'Game', suites: ['Round'] });
    assert.equal(value.state, 'untested', `${what}: ${JSON.stringify(shown).slice(0, 400)}`);
    assert.match(JSON.stringify(shown), /the report could not be read \(/, what);
  }
});

test('run_playtest cancel: only the session that started a run may cancel it; a queued run leaves the line at once and never opens a copy (PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY, run_8b24923c 2026-12-07)', async () => {
  const { projects } = oneProject(tmp());
  const gates = [];
  let free = false;
  const s = setup({ projects, turn: async () => { if (!free) await new Promise((r) => gates.push(r)); return text({ ok: true, status: 'granted', ticket: 'pt_1' }); } });
  const going = [0, 1, 2].map((i) => s.run({ project: 'Game', copies: 1 }, { intent: `run ${i}`, session: `s${i}` }));
  await until(() => gates.length === 3);
  const call = async (args, callCtx) => { const r = await s.feature.tools[0].handler(args, callCtx); return { isError: r.isError, value: JSON.parse(textOf(r)) }; };
  const queued = (await call({ project: 'Game' }, { intent: 'accidental all-suites run', session: 'owner' })).value;
  assert.equal(queued.state, 'queued');
  assert.equal(s.feature.summary().inLine, 1);

  // Another agent, or a call with no session, may not.
  for (const ctx of [{ session: 'someone-else' }, {}]) {
    const refused = await call({ project: 'Game', cancel: queued.run }, ctx);
    assert.equal(refused.isError, true);
    assert.equal(refused.value.error, `Only the session that started ${queued.run} may cancel it.`);
  }
  assert.equal(s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY' && e.action === 'refuse').length, 2, 'each refusal is a Decision');
  assert.equal(s.feature.summary().inLine, 1, 'still in line');

  const done = await call({ project: 'Game', cancel: queued.run }, { session: 'owner' });
  assert.equal(done.isError, false);
  assert.equal(done.value.cancelled, 'queued');
  assert.equal(s.feature.summary().inLine, 0, 'it left the line at once');
  const decision = s.activity.list().find((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY' && e.action === 'other');
  assert.equal(decision.summary, `run_playtest Game (${queued.run}) cancelled by the session that started it: it left the line before it had a copy`);
  const answer = await call({ project: 'Game', result_of: queued.run }, { session: 'owner' });
  assert.deepEqual([answer.isError, answer.value.state, answer.value.cancelled, answer.value.error], [true, 'untested', true, 'Cancelled by the session that started it (run_playtest cancel).']);
  const again = await call({ project: 'Game', cancel: queued.run }, { session: 'owner' });
  assert.equal(again.value.error, `${queued.run} already ended (untested).`);

  free = true;
  for (const g of gates.splice(0)) g();
  for (const r of await Promise.all(going)) assert.equal(r.value.ok, true, 'the other runs are untouched');
  assert.equal(s.calls.filter((c) => c.tool === 'open_test_copy').length, 3, 'the cancelled run never opened a copy');
  assert.equal(s.feature.summary().running, 0);
});

test('run_playtest cancel: a running run has Play stopped and its copy closed once, starts no further Play session, and answers cancelled', async () => {
  const { projects } = oneProject(tmp(), { serverSuites: ['Round', 'Shop', 'Bank'], clientSuites: [] });
  let polls = 0;
  // The suites never answer: only the cancel ends the run (each poll yields to timers, as a real call does).
  const s = setup({ projects, studio: (kind) => (kind === 'poll' ? new Promise((r) => { polls += 1; setTimeout(() => r('PENDING'), 2); }) : undefined) });
  const call = async (args, callCtx) => { const r = await s.feature.tools[0].handler(args, callCtx); return { isError: r.isError, value: JSON.parse(textOf(r)) }; };
  const started = (await call({ project: 'Game', copies: 1 }, { intent: 'all suites by mistake', session: 'owner' })).value;
  await until(() => polls > 0);
  const out = await call({ project: 'Game', cancel: started.run }, { session: 'owner' });
  assert.deepEqual([out.isError, out.value.cancelled, out.value.closing], [false, 'running', ['agent:copy1']]);

  await until(() => s.feature.runs.list()[0].state !== 'running');
  const answer = await call({ project: 'Game', result_of: started.run }, { session: 'owner' });
  assert.equal(answer.value.cancelled, true);
  assert.equal(answer.value.state, 'untested');
  assert.match(answer.value.error, /Cancelled by the session that started it/);
  await until(() => s.closed.includes('agent:copy1'));
  await new Promise((r) => setTimeout(r, 20)); // not-a-rule: anything still closing has its chance
  assert.equal(s.calls.filter((c) => c.tool === 'close_studio').length, 1, 'closed once, by the cancel');
  assert.ok(s.calls.some((c) => c.tool === 'start_stop_play' && c.args.is_start === false), 'Play stopped');
  assert.equal(s.calls.filter((c) => c.tool === 'start_stop_play' && c.args.is_start === true).length, 1, 'no further Play session started');
  assert.ok(!s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS'), 'not reported as a suite timeout');
  const decision = s.activity.list().find((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY' && e.action === 'close');
  assert.match(decision.summary, /cancelled by the session that started it: Play stops and agent:copy1 closes$/);
  assert.equal(s.feature.summary().running, 0, 'its slot is free');
});

test('run_playtest cancel during Play start: the run answers cancelled with the step it was at, never the not-connected error the closed copy gave (PLAYTESTS_SCRIPTED_CANCEL_AT_TEXT, EDU 2026-12-12)', async () => {
  const { projects } = oneProject(tmp(), { serverSuites: ['Round'], clientSuites: [] });
  /** @type {() => void} */
  let release = () => {};
  let starting = false;
  // Play start hangs until the cancel lands, then answers as StudioMCP did once the cancel had closed the copy.
  const s = setup({
    projects,
    startPlay: () => { starting = true; return new Promise((r) => { release = () => r(text('No Roblox Studio instances are connected. Ask the user to confirm that Studio is running.', true)); }); },
  });
  const call = async (args, callCtx) => { const r = await s.feature.tools[0].handler(args, callCtx); return { isError: r.isError, value: JSON.parse(textOf(r)) }; };
  const started = (await call({ project: 'Game', suites: ['Round'] }, { intent: 'one suite', session: 'owner' })).value;
  await until(() => starting);
  const out = await call({ project: 'Game', cancel: started.run }, { session: 'owner' });
  assert.equal(out.value.cancelled, 'running');
  release();

  await until(() => s.feature.runs.list()[0].state !== 'running');
  const answer = await call({ project: 'Game', result_of: started.run }, { session: 'owner' });
  assert.equal(answer.value.cancelled, true);
  const said = JSON.stringify(answer.value);
  assert.doesNotMatch(said, /No Roblox Studio instances are connected|Play did not start/);
  const record = s.feature.runs.list()[0];
  assert.equal(record.games[0].error, 'Cancelled by the session that started it (run_playtest cancel), while playing suites Round in agent:copy1.');
});

// ------------------------------------------------------------ several playtest machines
// Alex 2026-12-07: "im gonna use the home pc for playtests too i got another windows laptop coming. make sure theres no
// bugs with assigning playtests across multiple machines". Each machine with Playtests here on has its own scripted
// slots (testCopies.maxPerMachine); a copy, and all of a multi-client copy's slots, stay on one machine.
const perMachine = (slots) => ({ machines: Object.fromEntries(Object.entries(slots).map(([m, n]) => [m, { 'testCopies.maxPerMachine': n }])) });
/** Solo copies that play until their target's gate opens (release(target), or release() for all). */
function gated() {
  const gates = new Map();
  const gate = (target) => { if (!gates.has(target)) { let open; const p = new Promise((r) => { open = r; }); gates.set(target, { p, open }); } return gates.get(target); };
  let all = false;
  return {
    studio: (kind, target) => (kind === 'poll' && !all ? gate(target).p.then(() => undefined) : undefined),
    release: (target) => { if (target) gate(target).open(); else { all = true; for (const g of gates.values()) g.open(); } },
  };
}
const opens = (s) => s.calls.filter((c) => c.tool === 'open_test_copy');
const startRun = (s, args, intent) => s.feature.tools[0].handler({ project: 'Game', unit: false, ...args }, { intent }).then((r) => JSON.parse(textOf(r)));
const answerOf = (s, run) => s.feature.tools[0].handler({ project: 'Game', result_of: run.run }, {}).then((r) => JSON.parse(textOf(r)));

test('several machines: each copy goes to the machine with the most scripted slots free, none past its own testCopies.maxPerMachine, and the line holds the rest', async () => {
  const { projects } = oneProject(tmp());
  const g = gated();
  const s = setup({ projects, machines: () => ['agent', 'home', 'edu'], values: perMachine({ home: 2, edu: 2 }), studio: g.studio });
  const runs = [];
  for (let i = 0; i < 8; i++) runs.push(await startRun(s, { suites: ['Round'] }, `run ${i}`));
  await until(() => opens(s).length === 7 && s.calls.filter((c) => c.tool === 'poll').length === 7);
  // The Mac's 3 (the default) and each PC's 2: a tie goes to the machine listed first.
  assert.deepEqual(opens(s).map((c) => c.args.machine), ['agent', 'agent', 'home', 'edu', 'agent', 'home', 'edu']);
  assert.deepEqual(s.feature.summary().machines, [{ machine: 'agent', running: 3, slots: 3 }, { machine: 'home', running: 2, slots: 2 }, { machine: 'edu', running: 2, slots: 2 }]);
  assert.equal(s.feature.summary().maxCopies, 7);
  const hold = s.activity.list().find((e) => e.rule === 'testCopies.maxPerMachine' && e.action === 'hold');
  assert.equal(hold.summary, `run_playtest Game (${runs[7].run}) waits in line for a copy slot: agent 3 of 3 in use (3 open), home 2 of 2 in use (2 open), edu 2 of 2 in use (2 open), and 0 runs wait ahead`);
  // home's first copy finishes: the run waiting takes that slot, on home.
  g.release('home:copy3');
  await until(() => opens(s).length === 8);
  assert.equal(opens(s)[7].args.machine, 'home');
  g.release();
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  for (const run of runs) assert.equal((await answerOf(s, run)).ok, true);
  assert.equal(s.feature.summary().running, 0);
  assert.ok(s.feature.summary().machines.every((m) => m.running === 0));
});

test('playtests.order (Alex 2026-12-07: "like i can pick where playtests go?"): copies fill the first machine in the order before the next, overflow to the next only when it is full, and each pick is a Decision', async () => {
  const { projects } = oneProject(tmp());
  const g = gated();
  const values = { global: { 'playtests.order': ['home', 'agent', 'edu'] }, ...perMachine({ home: 2, edu: 2 }) };
  const s = setup({ projects, machines: () => ['agent', 'home', 'edu'], values, studio: g.studio });
  const runs = [];
  for (let i = 0; i < 8; i++) runs.push(await startRun(s, { suites: ['Round'] }, `run ${i}`));
  await until(() => opens(s).length === 7 && s.calls.filter((c) => c.tool === 'poll').length === 7);
  // home (2) first, then the Mac (3), then edu (2): not spread by room.
  assert.deepEqual(opens(s).map((c) => c.args.machine), ['home', 'home', 'agent', 'agent', 'agent', 'edu', 'edu']);
  const picks = s.activity.list().filter((e) => e.rule === 'playtests.order').map((e) => e.summary.replace(/^.*: picked/, 'picked'));
  assert.deepEqual(picks, [
    'picked home (priority 1, 2 of 2 free)', 'picked home (priority 1, 1 of 2 free)',
    'picked agent (priority 2, 3 of 3 free)', 'picked agent (priority 2, 2 of 3 free)', 'picked agent (priority 2, 1 of 3 free)',
    'picked edu (priority 3, 2 of 2 free)', 'picked edu (priority 3, 1 of 2 free)',
  ]);
  // The run waiting takes the first slot that frees (the Mac's), first come first served.
  g.release('agent:copy3');
  await until(() => opens(s).length === 8);
  assert.equal(opens(s)[7].args.machine, 'agent');
  // A slot free on the Mac and on home alike: the next run goes to home, first in the order (spread evenly, a tie
  // would go to the Mac, listed first).
  g.release('agent:copy4');
  g.release('home:copy1');
  await until(() => s.feature.summary().machines.find((m) => m.machine === 'home').running === 1 && s.feature.summary().machines.find((m) => m.machine === 'agent').running === 2);
  runs.push(await startRun(s, { suites: ['Round'] }, 'run 8'));
  await until(() => opens(s).length === 9);
  assert.equal(opens(s)[8].args.machine, 'home');
  g.release();
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  for (const run of runs) assert.equal((await answerOf(s, run)).ok, true);
  assert.ok(s.feature.summary().machines.every((m) => m.running === 0));
});

test('playtests.order: a two-player test goes to the first machine in the order with 3 slots free; one left off the list comes last; empty, copies spread as before', async () => {
  const { projects } = duelProject(tmp());
  const s = setup({ projects, machines: () => ['agent', 'home', 'edu'], values: { global: { 'playtests.order': ['edu', 'agent'] }, ...perMachine({ edu: 2 }) } });
  const { value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false });
  assert.equal(value.ok, true, JSON.stringify(value));
  // edu has only 2: the Mac, next in the order, takes all 3 (home is off the list: last).
  assert.deepEqual(opens(s).map((c) => c.args.machine), ['agent']);

  const solo = oneProject(tmp()).projects;
  const g = gated();
  const t = setup({ projects: solo, machines: () => ['agent', 'home', 'edu'], values: { global: { 'playtests.order': ['edu'] }, ...perMachine({ edu: 1 }) }, studio: g.studio });
  for (let i = 0; i < 3; i++) await startRun(t, { suites: ['Round'] }, `solo ${i}`);
  await until(() => opens(t).length === 3);
  // edu first, then the rest in machine order (agent before home: neither is listed).
  assert.deepEqual(opens(t).map((c) => c.args.machine), ['edu', 'agent', 'agent']);
  assert.equal(t.activity.list().find((e) => e.rule === 'playtests.order' && e.machine === 'agent').summary.replace(/^.*: picked/, 'picked'), 'picked agent (not in Playtest order, 3 of 3 free)');
  g.release();

  const even = setup({ projects: solo, machines: () => ['agent', 'home'] });
  await even.run({ project: 'Game', suites: ['Round'], unit: false });
  assert.equal(even.activity.list().filter((e) => e.rule === 'playtests.order').length, 0, 'no order: no pick Decisions');
});

test('several machines: a multi-client copy takes all its slots on one machine, waits while no single machine has them free, and never splits', async () => {
  const { projects } = duelProject(tmp());
  const g = gated();
  /** @type {*} */
  let s;
  const atStart = [];
  s = setup({
    projects, machines: () => ['agent', 'home'],
    studio: (kind, target) => { if (kind === 'multiStart') atStart.push([target, s.feature.summary().machines, s.feature.holds()]); return g.studio(kind, target); },
  });
  const a = await startRun(s, { suites: ['Round'] }, 'solo on agent');
  const b = await startRun(s, { suites: ['Round'] }, 'solo on home');
  await until(() => s.calls.filter((c) => c.tool === 'poll').length === 2);
  assert.deepEqual(opens(s).map((c) => c.args.machine), ['agent', 'home']);
  // 4 slots are free across the two, but neither has 3: the two-player run waits.
  const duel = await startRun(s, { suites: ['Duel'] }, 'duel');
  await until(() => s.activity.list().some((e) => e.rule === 'playtests.scripted.maxClients' && e.action === 'hold' && e.action === 'hold'));
  assert.match(s.activity.list().find((e) => e.rule === 'playtests.scripted.maxClients' && e.action === 'hold').summary, /waits in line for 3 copy slots on one machine .*: agent 1 of 3 in use \(1 open\), home 1 of 3 in use \(1 open\), and/);
  assert.equal(opens(s).length, 2);
  g.release('home:copy2');
  await until(() => s.calls.some((c) => c.tool === 'multiStart'));
  // home emptied first: the whole test goes there, its 3 slots on home.
  assert.equal(atStart[0][0], 'home:copy3');
  assert.deepEqual(atStart[0][1], [{ machine: 'agent', running: 1, slots: 3 }, { machine: 'home', running: 3, slots: 3 }]);
  // What holds them, as Devices lists it (holds): the solo copy on agent, and on home the duel's copy with room for its server and players.
  assert.deepEqual(atStart[0][2].map((h) => [h.machine, h.target, h.weight]).sort(), [['agent', 'agent:copy1', 1], ['home', 'home:copy3', 3]]);
  assert.ok(atStart[0][2].every((h) => h.id && h.since && h.project && h.purpose && h.run), JSON.stringify(atStart[0][2]));
  g.release();
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  for (const run of [a, b, duel]) assert.equal((await answerOf(s, run)).ok, true);
  assert.equal(s.feature.summary().running, 0);
  assert.deepEqual(s.feature.holds(), [], 'every share let its slots go as it ended');
});

test('several machines: with no machine of 3 slots, a two-player test takes every slot of one machine (the most any has)', async () => {
  const { projects } = duelProject(tmp());
  /** @type {*} */
  let s;
  const atStart = [];
  s = setup({ projects, machines: () => ['agent', 'home'], values: perMachine({ agent: 2, home: 2 }), studio: (kind, target) => { if (kind === 'multiStart') atStart.push([target, s.feature.summary().machines]); } });
  const { value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.deepEqual(atStart, [['agent:copy1', [{ machine: 'agent', running: 2, slots: 2 }, { machine: 'home', running: 0, slots: 2 }]]]);
  assert.equal(s.feature.summary().running, 0);
});

test('several machines: a machine that leaves mid-run takes no one from the line; the runs waiting go to the machines left, each in a fresh copy', async () => {
  const { projects } = oneProject(tmp());
  const g = gated();
  let here = ['agent', 'home'];
  const s = setup({ projects, machines: () => here, values: perMachine({ agent: 1, home: 1 }), studio: g.studio });
  const a = await startRun(s, { suites: ['Round'] }, 'a');
  const b = await startRun(s, { suites: ['Round'] }, 'b');
  await until(() => s.calls.filter((c) => c.tool === 'poll').length === 2);
  const c = await startRun(s, { suites: ['Round'] }, 'c');
  await until(() => s.activity.list().some((e) => e.rule === 'testCopies.maxPerMachine' && e.action === 'hold'));
  here = ['agent'];
  g.release('home:copy2');
  await until(() => s.closed.includes('home:copy2'));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(opens(s).length, 2, "the run waiting did not go to home's freed slot");
  // agent's copy closes; the run waiting gets a fresh copy there (no copy is ever handed on).
  g.release('agent:copy1');
  await until(() => opens(s).length === 3);
  g.release('agent:copy3');
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  await s.feature.idle();
  for (const run of [a, b, c]) assert.equal((await answerOf(s, run)).ok, true);
  assert.equal((await answerOf(s, c)).copies[0].target_studio_id, 'agent:copy3');
  assert.equal(opens(s).length, 3);
  assert.deepEqual(s.closed.sort(), ['agent:copy1', 'agent:copy3', 'home:copy2']);
  await s.feature.stop();
});

test('several machines: while no machine can take a copy the line waits; a machine that joins takes it; past PLAYTESTS_SCRIPTED_NO_MACHINE_WAIT_MS each run is told why', async () => {
  const { projects } = oneProject(tmp());
  let t = Date.parse('2026-12-07T12:00:00Z');
  let here = [];
  const s = setup({
    projects, now: () => t, machines: () => here, allowed: () => ['home'],
    open: (args) => (args.machine ? undefined : { ok: false, error: "No machine that allows playtests can take a test copy right now: 'home' is not connected." }),
  });
  const run = await startRun(s, { suites: ['Round'] }, 'waits for home');
  await until(() => s.activity.list().some((e) => e.action === 'hold'));
  assert.match(s.activity.list().find((e) => e.action === 'hold').summary, /waits in line for a copy slot: no machine in Playtest or Both mode can take a copy now, and 0 runs wait ahead/);
  assert.equal(opens(s).length, 0);
  // home connects: the line looks again (its recheck, or machinesChanged) and the run opens its copy there.
  here = ['home'];
  s.feature.machinesChanged();
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  assert.equal((await answerOf(s, run)).ok, true);
  assert.equal(opens(s)[0].args.machine, 'home');

  // Gone again, for longer than the wait: the run goes on to open its copy, which says why.
  here = [];
  const late = await startRun(s, { suites: ['Round'] }, 'home stays down');
  await until(() => s.activity.list().filter((e) => e.action === 'hold').length === 2);
  t += PLAYTESTS_SCRIPTED_NO_MACHINE_WAIT_MS;
  s.feature.machinesChanged();
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  const answer = await answerOf(s, late);
  assert.equal(answer.ok, false);
  assert.match(JSON.stringify(answer), /'home' is not connected/);
  assert.equal(opens(s)[1].args.machine, undefined, 'open() picked, and refused');
  assert.ok(s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_NO_MACHINE_WAIT_MS'));
  assert.equal(s.feature.summary().running, 0);
});

test('several machines: with agents\' Play off on every one a run is refused at once, never left waiting for a machine', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({
    projects, machines: () => [], allowed: () => ['home'], values: { global: { 'tools.disabled': ['start_stop_play'] } },
    open: () => ({ ok: false, error: "Agents may not press Play on 'home'", fault: 'user' }),
  });
  const { value } = await s.run({ project: 'Game', suites: ['Round'] });
  assert.equal(value.verdict, 'untested');
  assert.equal(value.fault, 'user');
  assert.match(value.reason, /may not press Play on 'home'/);
  assert.ok(!s.activity.list().some((e) => e.action === 'hold'), 'it never waited in line');
});

test('several machines: with Playtests here off everywhere a run is refused at once, never sent to the hub', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({
    projects, machines: () => [], allowed: () => [],
    open: (args) => (args.machine ? undefined : { ok: false, error: 'No machine has Playtests here on, so no test copy was opened.' }),
  });
  const { value } = await s.run({ project: 'Game', suites: ['Round'] });
  assert.equal(value.ok, false);
  assert.match(JSON.stringify(value), /No machine has Playtests here on/);
  assert.ok(!s.activity.list().some((e) => e.action === 'hold'), 'no wait in line');
  assert.equal(opens(s).length, 1);
  assert.equal(opens(s)[0].args.machine, undefined);
});

// 2026-12-07: two Jungle Base NpcHeadSpin runs (run_92acd447, run_2237809e) failed at 50 s of suites on one
// "Target is not reachable" from the play server, though the gateway's own hint said the Server was back: retry it.
const UNREACHABLE = 'Network action ExecuteLuau.runCode sent to DMN_ID_PLAYSERVER failed - Target is not reachable (ExecuteLuau.runCode, DMN_ID_PLAYSERVER). No OnInvoke handler responded for this action. Sender: DMN_ID_STANDALONE.\nStudio has settled in Play mode and the Server datamodel is available now (datamodels: Client, Server). Retry the call.';

test('a suite poll the play server fails with a transient error is tried again (PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES), and the suites still pass', async () => {
  const { projects } = oneProject(tmp());
  let polls = 0;
  const s = setup({ projects, studio: (kind) => (kind === 'poll' && ++polls <= 2 ? text(UNREACHABLE, true) : undefined) });
  const { value } = await s.run({ project: 'Game', unit: false });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(polls, 4, "two hiccups, then the first suite's report; the second suite's first poll answers");
  const tries = s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES');
  assert.deepEqual(tries.map((e) => e.summary.replace(/^.*?: /, '')), [1, 2].map((n) => `the play server did not answer a suite poll (Network action ExecuteLuau.runCode sent to DMN_ID_PLAYSERVER failed - Target is not reachable (ExecuteLuau.runCode, DMN_ID_PLAYSERVER). No OnInvoke handler responded for this action. Sender: DMN_ID_STANDALONE.); trying again in ${PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS / 1000} s (${n} of at most ${PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES})`));
  assert.equal(s.sleeps.filter((ms) => ms === PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS).length, 2);
});

test('a play server that stays unreachable leaves the suites not run after PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES tries, with its message; an error of the game\'s own fails at once', async () => {
  const { projects } = oneProject(tmp());
  let polls = 0;
  const s = setup({ projects, studio: (kind) => (kind === 'poll' ? (polls++, text(UNREACHABLE, true)) : undefined) });
  const { value } = await s.run({ project: 'Game', unit: false });
  assert.equal(value.ok, false);
  assert.equal(polls, 2 * (PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES + 1), 'each of the 2 suites, tried that often');
  assert.deepEqual(value.suites.not_run.map((f) => f.line.replace(/ \(\?s\).*/, '')), ['NOT RUN Hud > (run)', 'NOT RUN Round > (run)']);
  assert.match(value.suites.not_run[0].line, /Target is not reachable/);
  assert.equal(value.suites.failed, 0);
  assert.equal(value.verdict, 'untested');
  assert.match(value.reason, /^Hud, Round gave no result: .*Target is not reachable/, 'one reason, naming both suites');

  let other = 0;
  const t = setup({ projects, studio: (kind) => (kind === 'poll' ? (other++, text('Server.PlayTest:12: attempt to index nil', true)) : undefined) });
  const r = (await t.run({ project: 'Game', unit: false })).value;
  assert.equal(r.verdict, 'failed');
  assert.equal(other, 2, 'not a transient error: no retry (one poll for each of the 2 suites)');
  assert.ok(!t.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES'));
});

// 2026-12-07: Jungle Base's full runs failed 5-8 s into the units on edu (4 of 4) and home (1 of 3) with "Target is
// not reachable" from the Edit datamodel: one long call that ran every unit lost its answer. Units now start in a
// thread of their own and polls read the report, each tried again on a transient error, never run twice.
const EDIT_UNREACHABLE = 'Network action ExecuteLuau.runCode sent to DMN_ID_EDIT failed - Target is not reachable (ExecuteLuau.runCode, DMN_ID_EDIT). No OnInvoke handler responded for this action. Sender: DMN_ID_STANDALONE.';
const unitTries = (s) => s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES').map((e) => e.summary.replace(/^.*?: /, ''));
const quoted = EDIT_UNREACHABLE.split('\n')[0].slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS);

test('units: a short start, then polls read the report under the run id (start and poll each with their own limit)', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({ projects });
  const { value } = await s.run({ project: 'Game', suites: [] });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(value.units.passed, 2);
  const start = s.calls.find((c) => c.tool === 'units');
  const poll = s.calls.find((c) => c.tool === 'unitsPoll');
  assert.equal(start.timeoutMs, PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS);
  assert.equal(poll.timeoutMs, PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS);
  assert.deepEqual([start.datamodel, poll.datamodel], ['Edit', 'Edit']);
  const ids = [start, poll].map((c) => /"__RAGUnits_" \.\. "([^"]+)"/.exec(c.args.code)?.[1]);
  assert.ok(ids[0] && ids[0] === ids[1], 'the poll reads the run the start began');
  assert.deepEqual(unitTries(s), []);
});

test('units: a start whose answer was lost is not sent again when the poll finds it running (never run twice)', async () => {
  const { projects } = oneProject(tmp());
  let starts = 0;
  let polls = 0;
  const report = JSON.stringify({ Ok: true, Seconds: 9, Cases: [{ Suite: 'Npc', Case: 'spins', Status: 'pass', Seconds: 9, Side: 'Edit' }] });
  const s = setup({
    projects,
    studio: (kind) => {
      if (kind === 'units') { starts++; return text(EDIT_UNREACHABLE, true); } // it ran; only its answer was lost
      if (kind === 'unitsPoll') return ++polls === 1 ? 'UNITS_PENDING' : report;
      return undefined;
    },
  });
  const { value } = await s.run({ project: 'Game', suites: [] });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(starts, 1, 'the units started once');
  assert.equal(polls, 2);
  assert.deepEqual(unitTries(s), [`the Edit datamodel did not answer the unit start (${quoted}); checking whether they started in ${PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS / 1000} s (1 of at most ${PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES})`]);
  assert.equal(s.sleeps.filter((ms) => ms === PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS).length, 1);
});

test('units: a start that never arrived is sent again once a poll finds no run under its id', async () => {
  const { projects } = oneProject(tmp());
  let starts = 0;
  // The fake keeps no run for a start that answers an error: the poll after it says UNITS_NOT_STARTED.
  const s = setup({ projects, studio: (kind) => (kind === 'units' && ++starts === 1 ? text(EDIT_UNREACHABLE, true) : undefined) });
  const { value } = await s.run({ project: 'Game', suites: [] });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(starts, 2);
  assert.deepEqual(s.calls.filter((c) => c.tool === 'units' || c.tool === 'unitsPoll').map((c) => c.tool), ['units', 'unitsPoll', 'units', 'unitsPoll']);
  const ids = s.calls.filter((c) => c.tool === 'units').map((c) => /"__RAGUnits_" \.\. "([^"]+)"/.exec(c.args.code)?.[1]);
  assert.equal(ids[0], ids[1], 'sent again under the same id, so a late first start cannot run them twice');
  assert.deepEqual(unitTries(s), [
    `the Edit datamodel did not answer the unit start (${quoted}); checking whether they started in 3 s (1 of at most ${PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES})`,
    `the unit tests had not started; starting them again in 3 s (2 of at most ${PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES})`,
  ]);
});

test('units: a poll the Edit datamodel fails with a transient error is asked again; one that keeps failing leaves the units not run, with its message', async () => {
  const { projects } = oneProject(tmp());
  let polls = 0;
  const s = setup({ projects, studio: (kind) => (kind === 'unitsPoll' && ++polls <= 2 ? text(EDIT_UNREACHABLE, true) : undefined) });
  const { value } = await s.run({ project: 'Game', suites: [] });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(polls, 3);
  assert.equal(s.calls.filter((c) => c.tool === 'units').length, 1);
  assert.deepEqual(unitTries(s), [1, 2].map((n) => `the Edit datamodel did not answer the unit poll (${quoted}); asking again in 3 s (${n} of at most ${PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES})`));

  let stuck = 0;
  const t = setup({ projects, studio: (kind) => (kind === 'unitsPoll' ? (stuck++, text(EDIT_UNREACHABLE, true)) : undefined) });
  const r = (await t.run({ project: 'Game', suites: [] })).value;
  assert.equal(r.ok, false);
  assert.equal(stuck, PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES + 1);
  assert.equal(t.calls.filter((c) => c.tool === 'units').length, 1, 'never started twice');
  assert.match(r.units.not_run[0].line, /^NOT RUN \(units\) > \(run\) .*Target is not reachable/);
  assert.equal(r.verdict, 'untested');
  assert.match(r.reason, /^the unit tests gave no result: .*Target is not reachable/);
});

/** The router's answer when a machine's link closed under a call. */
const linkClosed = (target) => text(`${target} on '${target.split(':')[0]}': could not run 'execute_luau': MCP error -32000: Connection closed`, true);

test('units: a copy that is lost while they run sends them to another machine; lost there too, the run is untested, never failed', async () => {
  const { projects } = oneProject(tmp());
  // The link closes under the first copy's poll; the second copy answers.
  const s = setup({ projects, machines: () => ['de', 'agent'], studio: (kind, target) => (kind === 'unitsPoll' && target.endsWith('copy1') ? linkClosed(target) : undefined) });
  const { value } = await s.run({ project: 'Game' });
  assert.equal(value.verdict, 'passed', JSON.stringify(value));
  assert.deepEqual([value.units.passed, value.suites.passed], [2, 2]);
  assert.equal(opens(s).length, 2);
  assert.match(value.notes.join(), /the unit tests, Hud, Round ran again on/);

  const t = setup({ projects, machines: () => ['de', 'agent'], studio: (kind, target) => (kind === 'unitsPoll' ? linkClosed(target) : undefined) });
  const { value: gone, result } = await t.run({ project: 'Game', report: true });
  assert.match(fs.readFileSync(gone.report.markdown, 'utf8'), /\*\*1 of 1 game\(s\) untested\.\*\*[\s\S]*## UNTESTED: Game/);
  assert.deepEqual([gone.verdict, gone.fault, gone.requeued, result.isError], ['untested', 'gateway', 1, true]);
  assert.equal(opens(t).length, 1 + PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES);
  assert.match(gone.reason, /^the unit tests gave no report: .*Connection closed/);
  assert.equal(gone.units, undefined);
  assert.deepEqual([gone.suites.failed, gone.suites.not_run.length], [0, 2], 'the suites that never got their turn are named');
  assert.equal(t.feature.runs.list()[0].state, 'untested');
});

test("units: a Studio that takes the call and never answers is not called a lost connection: the units may have frozen it", async () => {
  const { projects } = oneProject(tmp());
  const s = setup({ projects, machines: () => ['de', 'agent'], studio: (kind, target) => (kind === 'unitsPoll' ? timedOut(target) : undefined) });
  const { value } = await s.run({ project: 'Game', suites: [] });
  assert.deepEqual([value.verdict, value.fault], ['untested', 'roblox']);
  assert.match(value.reason, /Studio did not answer while they ran \(.*got no answer from.*\)\. A unit test that never yields freezes Studio like this too/);
  assert.doesNotMatch(value.reason, /connection|link/i);
});

test('a real failing case keeps the run failed when its copy is lost after it', async () => {
  const { projects } = oneProject(tmp());
  /** @type {*} */
  let s;
  s = setup({
    projects,
    machines: () => ['de', 'agent'],
    studio: (kind, target) => {
      if (kind !== 'poll') return undefined;
      const { id, names } = s.sent.get(target);
      if (names.includes('Hud')) return linkClosed(target);
      return JSON.stringify({ Id: id, Ok: true, Result: { Ok: false, Seconds: 1, Cases: [{ Suite: 'Round', Case: 'works', Status: 'fail', Message: 'expected 1, got 2', Side: 'Server' }] } });
    },
  });
  const { value, result } = await s.run({ project: 'Game', suites: ['Round', 'Hud'], unit: false });
  assert.deepEqual([value.verdict, result.isError, value.fault], ['failed', false, undefined]);
  assert.deepEqual([value.suites.failed, value.suites.not_run.length], [1, 1]);
});

test('a harness Studio never let answer is untested; one that says what it waits for fails', async () => {
  const { projects } = oneProject(tmp());
  let t = Date.parse('2026-12-04T10:00:00Z');
  const s = setup({ projects, now: () => (t += 30_000), studio: (kind) => (kind === 'ready' ? text(UNREACHABLE, true) : undefined) });
  const { value } = await s.run({ project: 'Game', suites: ['Round'], unit: false });
  assert.equal(value.verdict, 'untested');
  assert.match(value.reason, /harness was not ready .*Target is not reachable/);
  assert.match(value.suites.not_run[0].line, /^NOT RUN \(harness\) > \(boot\)/);
});

test('a multi-client test whose copy stops answering goes to another machine; one Studio cannot read is untested', async () => {
  const { projects } = duelProject(tmp());
  const s = setup({ projects, machines: () => ['de', 'agent'], studio: (kind, target) => (kind === 'multiPoll' && target.endsWith('copy1') ? linkClosed(target) : undefined) });
  s.rules.useValues({ 'testCopies.maxPerMachine': 4 });
  const { value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false });
  assert.equal(value.verdict, 'passed', JSON.stringify(value));
  assert.equal(opens(s).length, 2);

  const t = setup({ projects, studio: (kind) => (kind === 'multiPoll' ? text(EDIT_UNREACHABLE, true) : undefined) });
  const unread = (await t.run({ project: 'Game', suites: ['Duel'], unit: false })).value;
  assert.equal(unread.verdict, 'untested');
  assert.match(unread.reason, /Target is not reachable/);
  assert.match(multiStartLuau({ id: 'x', names: ['Duel'], clients: 2, bootSeconds: 1, suiteSeconds: 1, wire: false }), /Status = "not run", Fault = "roblox"/, 'a test Studio ended with no report answered nothing');
});

test('units: a run that threw (UNITS_ERROR) or another error fails the units at once, with no retry', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({ projects, studio: (kind) => (kind === 'units' ? text('Units.Npc:4: attempt to call a nil value', true) : undefined) });
  const { value } = await s.run({ project: 'Game', suites: [] });
  assert.equal(value.ok, false);
  assert.equal(s.calls.filter((c) => c.tool === 'units').length, 1);
  assert.equal(s.calls.filter((c) => c.tool === 'unitsPoll').length, 0);
  assert.deepEqual(unitTries(s), []);
  assert.match(value.units.failures[0].line, /attempt to call a nil value/);

  const t = setup({ projects, studio: (kind) => (kind === 'unitsPoll' ? 'UNITS_ERROR Runner:88: boom' : undefined) });
  const r = (await t.run({ project: 'Game', suites: [] })).value;
  assert.equal(r.ok, false);
  assert.match(r.units.failures[0].line, /: Runner:88: boom$/);
  assert.deepEqual(unitTries(t), []);
});

test('units: polls that stay UNITS_PENDING stop at PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS', async () => {
  const { projects } = oneProject(tmp());
  let clock = 1_000_000;
  const s = setup({ projects, now: () => clock, studio: (kind) => { if (kind === 'unitsPoll') { clock += PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS / 4; return 'UNITS_PENDING'; } return undefined; } });
  const { value } = await s.run({ project: 'Game', suites: [] });
  assert.equal(value.ok, false);
  assert.ok(s.calls.filter((c) => c.tool === 'unitsPoll').length <= 4);
  assert.match(value.units.failures[0].line, new RegExp(`the unit tests gave no report within ${PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS / 1000} s; Studio still answered and they were still running, so a unit test may never end`));
  assert.equal(value.verdict, 'failed', 'Studio answered: what does not end is the game\'s');
});

test('PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES: a copy on a machine without execute_luau goes back to the front of the line for another machine, not reported as a test failure (home, 2026-12-07)', async () => {
  const { projects } = oneProject(tmp());
  let homeHasTools = true;
  const s = setup({
    projects,
    // The guard (PLAYTESTS_MACHINE_NEEDS_TOOL) passes home over once its missing tools are known.
    machines: () => (homeHasTools ? ['home', 'agent'] : ['agent']),
    studio: (kind, target) => {
      if (kind === 'inject' && target.startsWith('home:')) { homeHasTools = false; return { content: [{ type: 'text', text: "Tool 'execute_luau' is not provided by machine 'home' (home). Choose a target_studio_id on a machine that provides it." }], isError: true }; }
      return undefined;
    },
  });
  const { value } = await s.run({ project: 'Game', suites: ['Round'] });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(value.error, undefined);
  assert.deepEqual(opens(s).map((c) => c.args.machine), ['home', 'agent']);
  assert.equal(value.copies.length, 1);
  assert.equal(value.copies[0].target_studio_id, 'agent:copy2');
  assert.ok(s.closed.includes('home:copy1'), 'the copy on home is closed');
  const back = s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES');
  assert.equal(back.length, 1);
  assert.equal(back[0].machine, 'home');
  assert.match(back[0].summary, /'home' could not run it before any test ran \(writing the tests into the copy failed: Tool 'execute_luau' is not provided by machine 'home'.*back to the front of the line for another machine \(1 of at most 2\)/);
  assert.equal(s.feature.summary().running, 0);
  assert.ok(s.feature.summary().machines.every((m) => m.running === 0), 'every slot is given back');
});

test('PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES: Playtests here turned off between the turn and the copy sends it to another machine; a machine that keeps failing ends the run after two tries; a test that fails is never sent again', async () => {
  const { projects } = oneProject(tmp());
  let homeOn = true;
  const off = setup({
    projects,
    machines: () => (homeOn ? ['home', 'agent'] : ['agent']),
    open: async (args) => { if (args.machine === 'home') { homeOn = false; return { ok: false, error: "Playtests are not allowed on 'home'. They go to 'agent'." }; } return undefined; },
  });
  const moved = (await off.run({ project: 'Game', suites: ['Round'] })).value;
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.deepEqual(opens(off).map((c) => c.args.machine), ['home', 'agent']);

  // Still listed, still failing: two more tries, then the error is reported.
  const stuck = setup({
    projects,
    machines: () => ['home'],
    studio: (kind) => (kind === 'inject' ? { content: [{ type: 'text', text: "Tool 'execute_luau' is not provided by machine 'home' (home)." }], isError: true } : undefined),
  });
  const failed = (await stuck.run({ project: 'Game', suites: ['Round'] })).value;
  assert.equal(failed.ok, false);
  assert.match(failed.error, /is not provided by machine 'home'/);
  assert.equal(opens(stuck).length, 1 + 2);
  assert.equal(stuck.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES').length, 2);
  assert.equal(stuck.feature.summary().running, 0);

  // DEVICES_UNANSWERED_SKIPS_PLAYTESTS (DE, 2026-12-12: run_4502bc14, run_9d1a55c1): a paired machine that did not answer
  // a host call while its copy was made sends the run to another machine, not reported untested.
  for (const error of [
    "Could not check the Studios open on 'home': 'home' did not answer host.listStudioProcesses within 30 s (rule: Test copies at once)",
    "Could not deliver the copy to 'home': 'home' did not answer host.writePlaceChunk within 30 s",
    "Could not check 'home' for 'game-20261225-212122.v3.rbxl': Unable to reach Roblox Studio right now. Nothing was launched.",
  ]) {
    let homeUp = true;
    const flaky = setup({ projects, machines: () => (homeUp ? ['home', 'agent'] : ['agent']), open: async (args) => { if (args.machine === 'home') { homeUp = false; return { ok: false, error }; } return undefined; } });
    const went = (await flaky.run({ project: 'Game', suites: ['Round'] })).value;
    assert.equal(went.ok, true, JSON.stringify(went));
    assert.deepEqual(opens(flaky).map((c) => c.args.machine), ['home', 'agent'], error);
  }

  // Any other failure, or one after the tests were written in, is the run's answer at once.
  const broken = setup({ projects, machines: () => ['home', 'agent'], studio: (kind) => (kind === 'inject' ? { content: [{ type: 'text', text: 'Edit datamodel crashed' }], isError: true } : undefined) });
  const once = (await broken.run({ project: 'Game', suites: ['Round'] })).value;
  assert.equal(once.ok, false);
  assert.equal(opens(broken).length, 1);
  assert.equal(broken.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES').length, 0);
});

test("PLAYTESTS_SCRIPTED_MACHINE_FAULT_PATTERN: a machine whose Studio link is out of date (edu, 2026-12-07) still listed: the share goes to another machine, never back to the one that failed it", async () => {
  const { projects } = oneProject(tmp());
  const s = setup({
    projects,
    // edu stays listed, with the most room: without the avoid set the line would pick it again.
    machines: () => ['edu', 'agent'],
    studio: (kind, target) => (kind === 'inject' && target.startsWith('edu:') ? { content: [{ type: 'text', text: 'MCP error -32603: Client proxy is out of date, restart to update' }], isError: true } : undefined),
  });
  const { value } = await s.run({ project: 'Game', suites: ['Round'] });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.deepEqual(opens(s).map((c) => c.args.machine), ['edu', 'agent']);
  const back = s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES');
  assert.equal(back.length, 1);
  assert.equal(back[0].machine, 'edu');
  assert.ok(s.feature.summary().machines.every((m) => m.running === 0), 'every slot is given back');
});

/** Studio MCP's answer when a Studio drops mid-call (backend.js), as an error result. */
const droppedMidCall = (target, tool) => text(fill(HEALTH_END_CALLS_ON_STUDIO_DISCONNECT_TEXT, { target, machine: target.split(':')[0], tool, seconds: 3 }), true);

test("PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES: a copy whose Studio crashes as Play starts (the MacBook's 'quit unexpectedly', 2026-12-07 run_4f93f313) goes back to the front of the line for a fresh copy on any machine, not reported as a failure", async () => {
  const { projects } = oneProject(tmp());
  const s = setup({
    projects,
    machines: () => ['agent'],
    startPlay: (target) => (target === 'agent:copy1' ? droppedMidCall(target, 'start_stop_play') : undefined),
  });
  const { value } = await s.run({ project: 'Game', suites: ['Round'] });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(value.error, undefined);
  // The same machine again: the crash is Studio's, not the machine's.
  assert.deepEqual(opens(s).map((c) => c.args.machine), ['agent', 'agent']);
  assert.equal(value.copies.length, 1);
  assert.equal(value.copies[0].target_studio_id, 'agent:copy2');
  assert.ok(s.closed.includes('agent:copy1'), 'the crashed copy is closed');
  // No stop sent to the Studio that went away.
  assert.equal(s.calls.filter((c) => c.tool === 'start_stop_play' && !c.args.is_start && c.args.target_studio_id === 'agent:copy1').length, 0);
  const back = s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES');
  assert.equal(back.length, 1);
  assert.equal(back[0].machine, 'agent');
  assert.equal(back[0].studio, 'agent:copy1');
  assert.match(back[0].summary, new RegExp(`the copy's Studio on 'agent' went away as Play started, before any suite ran \\(Play did not start: Studio agent:copy1 disconnected .*back to the front of the line for a fresh copy \\(1 of at most ${PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES}\\)`));
  assert.equal(s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES').length, 0);
  assert.equal(s.feature.summary().running, 0);
  assert.ok(s.feature.summary().machines.every((m) => m.running === 0), 'every slot is given back');
});

test('PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES: a Studio that goes away during the harness-ready wait is not waited out to the boot limit; a game that crashes Studio every time is reported after one retry; other Play errors are never retried', async () => {
  const { projects } = oneProject(tmp());
  // Play started, then the first ready check's Studio dropped.
  const ready = setup({
    projects,
    machines: () => ['agent'],
    studio: (kind, target) => (kind === 'ready' && target === 'agent:copy1' ? droppedMidCall(target, 'execute_luau') : undefined),
  });
  const moved = (await ready.run({ project: 'Game', suites: ['Round'] })).value;
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.equal(moved.copies[0].target_studio_id, 'agent:copy2');
  assert.equal(ready.calls.filter((c) => c.tool === 'ready' && c.target === 'agent:copy1').length, 1, 'one ready check, not a loop to the boot limit');
  assert.equal(ready.calls.filter((c) => c.tool === 'start_stop_play' && !c.args.is_start && c.args.target_studio_id === 'agent:copy1').length, 0);
  assert.equal(ready.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES').length, 1);

  // Every copy crashes: one retry, then the error is the run's answer.
  const always = setup({ projects, machines: () => ['agent'], startPlay: (target) => droppedMidCall(target, 'start_stop_play') });
  const failed = (await always.run({ project: 'Game', suites: ['Round'] })).value;
  assert.equal(failed.ok, false);
  assert.match(failed.error, /Play did not start: Studio agent:copy2 disconnected/);
  assert.equal(opens(always).length, 1 + PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES);
  assert.equal(always.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES').length, PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES);
  assert.equal(always.feature.summary().running, 0);

  // A refusal from a Studio that is still there is the run's answer at once.
  const refused = setup({ projects, machines: () => ['agent'], startPlay: () => text('Play could not start: the place has errors', true) });
  const once = (await refused.run({ project: 'Game', suites: ['Round'] })).value;
  assert.equal(once.ok, false);
  assert.equal(opens(refused).length, 1);
  assert.equal(refused.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES').length, 0);
});

/** The router's answer when a call to a copy got no answer in time (its machine went down mid-run), as an error result. */
const timedOut = (target) => text(fill(AGENT_TEXT_REFUSALS_CALL_TIMED_OUT, { tool: 'execute_luau', target, seconds: 40, marked: HEALTH_MARKED_UNRESPONSIVE_TEXT }), true);

test("PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES: a copy whose machine stops answering mid-run (a machine's crash, run_5374b721, 2026-12-09) keeps what answered; the suites left run again on another machine, with a note, not as failures", async () => {
  const { projects } = oneProject(tmp());
  /** @type {*} */
  let s;
  let lostOn = null;
  s = setup({
    projects,
    machines: () => ['de', 'agent'],
    // The first copy answers Round, then its machine goes down while Hud runs.
    studio: (kind, target) => {
      if (kind !== 'poll') return undefined;
      lostOn ??= target;
      return target === lostOn && s.sent.get(target)?.names?.includes('Hud') ? timedOut(target) : undefined;
    },
  });
  const { value } = await s.run({ project: 'Game', suites: ['Round', 'Hud'], unit: true, copies: 1 });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(value.error, undefined);
  assert.deepEqual([value.suites.passed, value.suites.failed], [2, 0], 'Round from the lost copy, Hud from the new one');
  assert.equal(value.units.passed, 2, 'the units that ran in the lost copy keep their results');
  const [first, second] = opens(s);
  assert.equal(opens(s).length, 2);
  const from = lostOn.split(':')[0];
  const to = second.args.machine ?? 'agent';
  assert.notEqual(to, from, 'never back to the machine that lost it while another can take playtests');
  // Only what was left runs again: no units, only Hud.
  const again = second.args.machine ? `${second.args.machine}:copy2` : 'agent:copy2';
  assert.equal(s.calls.filter((c) => c.tool === 'units' && c.target === again).length, 0);
  assert.deepEqual(s.calls.filter((c) => c.tool === 'request' && c.target === again).map((c) => JSON.parse(/\[(=*)\[\n([\s\S]*?)\]\1\]/.exec(c.args.code)[2])), [['Hud']]);
  // No Play stop sent to a copy that stopped answering.
  assert.equal(s.calls.filter((c) => c.tool === 'start_stop_play' && !c.args.is_start && c.args.target_studio_id === lostOn).length, 0);
  assert.ok(first);
  const note = (value.notes ?? []).find((n) => /ran again on/.test(n));
  assert.ok(note, JSON.stringify(value.notes));
  assert.ok(note.startsWith(fill(PLAYTESTS_SCRIPTED_COPY_LOST_TEXT, { suites: 'Hud', to, from, why: 'X' }).split(' (X)')[0]), note);
  assert.match(note, /got no answer from/);
  const back = s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES');
  assert.equal(back.length, 1);
  assert.equal(back[0].machine, from);
  assert.match(back[0].summary, new RegExp(`the copy on '${from}' stopped answering mid-run .*Hud go back to the front of the line for another machine \\(1 of at most ${PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES}\\)`));
  assert.equal(s.feature.summary().running, 0);
  assert.ok(s.feature.summary().machines.every((m) => m.running === 0), 'every slot is given back');
});

test('PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES: lost again on the second machine, the suites left are not run (said why) and the run is untested; a suite that fails in a copy that still answers is never run again', async () => {
  const { projects } = oneProject(tmp());
  /** @type {*} */
  let s;
  s = setup({
    projects,
    machines: () => ['de', 'agent'],
    studio: (kind, target) => (kind === 'poll' && s.sent.get(target)?.names?.includes('Hud') ? timedOut(target) : undefined),
  });
  const { value } = await s.run({ project: 'Game', suites: ['Round', 'Hud'], unit: false, copies: 1 });
  assert.equal(value.ok, false);
  assert.equal(opens(s).length, 1 + PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES);
  assert.equal(s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES').length, PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES);
  assert.deepEqual([value.suites.passed, value.suites.failed], [1, 0], 'Round kept from the first copy; Hud never answered, so it did not fail');
  assert.deepEqual([value.verdict, value.fault], ['untested', 'roblox']);
  const prefix = fill(PLAYTESTS_SCRIPTED_COPY_LOST_NOT_RUN_TEXT, { machine: 'M', why: 'W' }).split("'M'")[0];
  assert.ok(value.suites.not_run.some((c) => c.line.startsWith('NOT RUN Hud > (not run)') && c.line.includes(prefix)), JSON.stringify(value.suites));
  assert.ok(!(value.notes ?? []).some((n) => /ran again on/.test(n)), 'no "ran again" note when it did not');
  assert.equal(s.feature.summary().running, 0);

  // A suite that fails in a copy that still answers is the test's answer: one copy, no requeue.
  const failing = setup({
    projects,
    machines: () => ['de', 'agent'],
    studio: (kind) => (kind === 'poll' ? text(JSON.stringify({ Id: 'x', Ok: true, Result: { Ok: false, Seconds: 1, Cases: [{ Suite: 'Round', Case: 'works', Status: 'fail', Message: 'expected 1, got 2', Side: 'Server' }] } })) : undefined),
  });
  const failed = (await failing.run({ project: 'Game', suites: ['Round'], unit: false })).value;
  assert.equal(failed.ok, false);
  assert.equal(opens(failing).length, 1);
  assert.equal(failing.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES').length, 0);
});

// Alex 2026-12-07: "Remove A game's assets won't load there." Asset load failures never stop a machine taking copies
// (the per-game fault of a8ba7de/6850e27 and e35ce04's account blocks are gone); the run still says what didn't load.
test('PLAYTESTS_SCRIPTED_ASSET_FAULT_PATTERN: assets a copy failed to load are reported on the run (asset_warning, audio_warning), never held against its machine', async () => {
  const pattern = new RegExp(PLAYTESTS_SCRIPTED_ASSET_FAULT_PATTERN, 'i');
  for (const line of [
    'Client: Failed to fetch TexturePack in Workspace.Pedestrians.Pedestrian28.Head.FaceGrillLineup. (0)',
    'Failed to load SurfaceAppearance rbxassetid://12',
    'Failed to load package rbxassetid://34',
    'InsertService:LoadAsset() failed: User is not authorized to access Asset 56',
    'Failed to load animation with sanitized ID rbxassetid://9: Animation failed to load',
    'Failed to load sound rbxassetid://7: User is not authorized to access Asset.',
  ]) assert.match(line, pattern, line);
  for (const line of ['Server.Round:12: attempt to index nil', 'HttpService is not allowed to access ROBLOX resources']) assert.doesNotMatch(line, pattern, line);

  const { projects } = oneProject(tmp());
  const ANIM = (id) => ({ t: 1, k: 'E', m: `Failed to load animation with sanitized ID rbxassetid://${id}: Animation failed to load` });
  const SOUND = (id) => ({ t: 1, k: 'E', m: `Failed to load sound rbxassetid://${id}: User is not authorized to access Asset.` });
  let here = ['agent'];
  let eduFails = true;
  // edu fails four animations (one twice, both sides) and three sounds; agent loads everything.
  const s = setup({
    projects, machines: () => here,
    studio: (kind, target, code, dm) => (kind !== 'log' ? undefined : JSON.stringify(target.startsWith('edu:') && eduFails ? (dm === 'Client' ? [101, 102, 103, 104, 101].map(ANIM).concat([1, 2, 3].map(SOUND)) : [ANIM(104)]) : [])),
    studioAccount: (m) => (m === 'edu' ? '@other_acct' : null),
  });
  await s.run({ project: 'Game', suites: ['Round'], unit: false });
  here = ['edu', 'agent'];
  const r = (await s.run({ project: 'Game', suites: ['Round'], unit: false })).value;
  assert.equal(r.copies[0].target_studio_id.split(':')[0], 'edu', 'edu (listed first, as much room) still takes it');
  assert.match(r.asset_warning, /^Assets aren't loading on edu \(Studio signed in as @other_acct\): 4 of Game's assets did not load in this copy \(.*rbxassetid:\/\/10[1-4].*\); checks that need them may be off/);
  // Devices shows it for that machine (information only), the account it was read under with it.
  assert.deepEqual(s.feature.assetWarnings().map((w) => [w.machine, w.game, w.account, w.text]), [['edu', 'Game', '@other_acct', r.asset_warning]]);
  assert.match(r.audio_warning, /^3 of Game's sounds did not load in this copy on 'edu' \(.*Failed to load sound rbxassetid:\/\/1/);
  assert.equal(r.copies[0].asset_warning, r.asset_warning);
  assert.equal(r.copies[0].audio_warning, r.audio_warning);
  assert.match(s.feature.runs.list().find((x) => x.id === r.run).games[0].asset_warning, /^Assets aren't loading on edu/);
  // It failed them, and the next runs still go there: no fault, no block, no skip Decision.
  const next = (await s.run({ project: 'Game', suites: ['Round'], unit: false })).value;
  assert.equal(next.copies[0].target_studio_id.split(':')[0], 'edu');
  assert.equal(s.feature.assetFaults, undefined, 'no per-machine asset faults any more');
  assert.equal(s.activity.list().filter((e) => /ASSET/.test(e.constant ?? '')).length, 0);
  // The agent run before reads clean, and its answer was never stamped.
  assert.equal(s.feature.runs.list().find((x) => x.copies.some((c) => c.startsWith('agent:'))).games[0].asset_warning, undefined);
  // A later copy of the game there that loads them clears the Devices line.
  eduFails = false;
  await s.run({ project: 'Game', suites: ['Round'], unit: false });
  assert.deepEqual(s.feature.assetWarnings(), []);
});

test('PLAYTESTS_SCRIPTED_ASSETS_REFUSED_TEXT: a run with failed cases says right before them which machine and account were refused assets, and keeps the ids; a passing run and other load failures say nothing', async () => {
  const { projects } = oneProject(tmp());
  const refused = (/** @type {number} */ id) => ({ t: 1, k: 'E', m: `Failed to load sound rbxassetid://${id}: User is not authorized to access Asset.` });
  const other = { t: 1, k: 'E', m: 'Failed to load animation with sanitized ID rbxassetid://9: Animation failed to load' };
  let log = [refused(71), refused(72), refused(71), other];
  let status = 'fail';
  const s = setup({
    projects, machines: () => ['edu'], studioAccount: () => '@other_acct',
    studio: (kind, target, code, dm) => (kind === 'log' ? JSON.stringify(dm === 'Client' ? log : [])
      : kind === 'poll' ? JSON.stringify({ Id: s.sent.get(target).id, Ok: true, Result: { Ok: status === 'pass', Seconds: 1, Cases: [{ Suite: 'Round', Case: 'plays its sound', Status: status, Seconds: 1, Side: 'Client', Message: 'silent' }] } }) : undefined),
  });
  const run = async () => (await s.run({ project: 'Game', suites: ['Round'], unit: false })).value;
  const r = await run();
  assert.equal(r.assets_refused.length, 1);
  assert.match(r.assets_refused[0], /^ASSETS REFUSED on edu \(Studio signed in as @other_acct\): Roblox gave that account no permission for 2 of the assets/);
  assert.deepEqual([r.copies[0].assets_refused.count, r.copies[0].assets_refused.ids], [2, ['71', '72']]);
  const answer = compactAnswer(r, { run: r.run, budget: 3000, verbose: false });
  assert.equal(answer.verdict, 'failed', 'the verdict stays the tests\' own');
  assert.equal(answer.lines[0], r.assets_refused[0]);
  assert.match(answer.lines[1], /^FAIL Round > plays its sound/);
  assert.equal(answer.copies[0].assets_refused, undefined, 'the ids are in the whole answer only');
  assert.deepEqual(s.feature.runs.list().find((x) => x.id === r.run).games[0].assets_refused, r.assets_refused);

  // Nothing refused (another load failure), then nothing failed: no line.
  log = [other];
  assert.equal((await run()).assets_refused, undefined);
  log = [refused(71)];
  status = 'pass';
  const passed = await run();
  assert.equal(passed.ok, true, JSON.stringify(passed));
  assert.equal(passed.assets_refused, undefined);
  assert.deepEqual(answerLines(passed, false).filter((l) => /REFUSED/.test(l)), []);
});

test('PLAYTESTS_SCRIPTED_ASSET_FAULT_MIN_ERRORS: fewer different assets than the minimum give no warning', async () => {
  const { projects } = oneProject(tmp());
  const ANIM = { t: 1, k: 'E', m: 'Failed to load animation with sanitized ID rbxassetid://9: Animation failed to load' };
  const s = setup({ projects, machines: () => ['edu'], studio: (kind, target, code, dm) => (kind === 'log' ? JSON.stringify(dm === 'Client' ? [ANIM, ANIM, ANIM] : []) : undefined) });
  const r = (await s.run({ project: 'Game', suites: ['Round'], unit: false })).value;
  assert.equal(r.asset_warning, undefined, 'one asset three times is one');
  assert.equal(r.audio_warning, undefined);
});

test("several machines: one cap for every copy (testCopies.maxPerMachine): a machine's run_playtest slots are its Test copies at once less the copies agents opened there (Alex 2026-12-07)", async () => {
  const { projects } = oneProject(tmp());
  const g = gated();
  let agentCopies = 2;
  const s = setup({ projects, machines: () => ['agent', 'home'], values: perMachine({ home: 2 }), others: (m) => (m === 'agent' ? agentCopies : 0), studio: g.studio });
  const runs = [];
  for (let i = 0; i < 4; i++) runs.push(await startRun(s, { suites: ['Round'] }, `run ${i}`));
  await until(() => opens(s).length === 3);
  // agent: 3 less the agents' 2 = 1; home: 2.
  assert.deepEqual(s.feature.summary().machines, [{ machine: 'agent', running: 1, slots: 1 }, { machine: 'home', running: 2, slots: 2 }]);
  assert.deepEqual(opens(s).map((c) => c.args.machine).sort(), ['agent', 'home', 'home']);
  // An agent closes theirs: the run waiting gets the room on agent.
  agentCopies = 1;
  s.feature.machinesChanged();
  await until(() => opens(s).length === 4);
  assert.equal(opens(s)[3].args.machine, 'agent');
  g.release();
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  for (const run of runs) assert.equal((await answerOf(s, run)).ok, true);
});

// ------------------------------------------------------------ overrides (PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY)
// 2026-12-07: Jungle Base's "dry flips" (one unfinished switch on for a full pass) staged on disk tainted other runs.

test('overrides: checked before any copy opens (keys, values, overrides_module, one game)', () => {
  assert.equal(parseOverrides(undefined, undefined), null);
  assert.deepEqual(parseOverrides({ 'Body.Machine': true, Speed: 12, 'Npc.Parts': ['A', 'B'], Look: { Hair: 'swap' } }, 'src/Shared/Settings'), {
    overrides: [
      { key: 'Body.Machine', path: ['Body', 'Machine'], value: true },
      { key: 'Speed', path: ['Speed'], value: 12 },
      { key: 'Npc.Parts', path: ['Npc', 'Parts'], value: ['A', 'B'] },
      { key: 'Look', path: ['Look'], value: { Hair: 'swap' } },
    ],
  });
  assert.match(parseOverrides({ 'Body.Machine': true }, undefined).error, /needs overrides_module/);
  assert.match(parseOverrides(undefined, 'src/Shared/Settings').error, /without overrides/);
  assert.match(parseOverrides({}, 'M').error, /empty/);
  assert.match(parseOverrides([true], 'M').error, /must be an object/);
  assert.match(parseOverrides({ 'Body..Machine': true }, 'M').error, /not a dotted path/);
  assert.match(parseOverrides({ 'Body.Machine': null }, 'M').error, /no null/);
  assert.match(parseOverrides({ Parts: ['A', null] }, 'M').error, /no null/);
  // No cap on how many keys one run sets (the user, 2026-12-08).
  const many = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`K${i}`, i]));
  assert.equal(/** @type {*} */ (parseOverrides(many, 'M')).overrides.length, 500);
});

test('overrides_module: a repo path is found through the Rojo tree; a DataModel path is taken as given', () => {
  const root = tmp();
  const projectPath = path.join(root, 'default.project.json');
  fs.writeFileSync(projectPath, JSON.stringify({ name: 'G', tree: { $className: 'DataModel', ReplicatedStorage: { Common: { $path: 'src/Common' } }, ServerScriptService: { $path: 'src/Server' } } }));
  assert.deepEqual(resolveModule(projectPath, 'src/Common/Shared/Settings'), { path: ['ReplicatedStorage', 'Common', 'Shared', 'Settings'] });
  assert.deepEqual(resolveModule(projectPath, 'src/Common/Shared/Settings.lua'), { path: ['ReplicatedStorage', 'Common', 'Shared', 'Settings'] });
  assert.deepEqual(resolveModule(projectPath, 'src\\Common\\Shared\\Settings.luau'), { path: ['ReplicatedStorage', 'Common', 'Shared', 'Settings'] });
  assert.deepEqual(resolveModule(projectPath, 'src/Common/Shared/Settings/init.lua'), { path: ['ReplicatedStorage', 'Common', 'Shared', 'Settings'] });
  assert.deepEqual(resolveModule(projectPath, 'src/Server/Config.lua'), { path: ['ServerScriptService', 'Config'] });
  assert.match(resolveModule(projectPath, 'lib/Other/Settings.lua').error, /under no \$path/);
  assert.deepEqual(resolveModule(projectPath, 'ReplicatedStorage.Common.Shared.Settings'), { path: ['ReplicatedStorage', 'Common', 'Shared', 'Settings'] });
  assert.deepEqual(resolveModule(projectPath, 'game.ServerStorage.Settings'), { path: ['ServerStorage', 'Settings'] });
  assert.match(resolveModule(projectPath, 'ReplicatedStorage..Settings').error, /not a DataModel path/);
  fs.writeFileSync(projectPath, '{}');
  assert.match(resolveModule(projectPath, 'src/Common/Shared/Settings').error, /no Rojo tree/);
});

test('overrides: the Luau wraps the module once and leaves nothing unfilled', () => {
  const code = overridesLuau(['ReplicatedStorage', 'Common', 'Settings'], [{ key: 'Body.Machine', path: ['Body', 'Machine'], value: true }, { key: 'Note', path: ['Note'], value: 'ends ]]' }]);
  assert.doesNotMatch(code, /__[A-Z_]+__/);
  assert.match(code, /local path = \{"ReplicatedStorage", "Common", "Settings"\}/);
  assert.match(code, /module:GetAttribute\("__RAGOverrides"\) == nil/, 'a resend wraps it only once');
  assert.ok(code.includes(OVERRIDES_HEAD.split('\n')[1]), 'the head opens the function the module code runs in');
  assert.ok(code.includes('"\\nend)(...)\\nlocal __RAG_only = "'), 'the function closes after the module code; __RAG_only picks a folder child');
  assert.match(code, /local keys = \{"Body\.Machine", "Note"\}/, 'a settings Folder: each key\'s first name is its child module');
  assert.match(code, /elseif node:IsA\("Folder"\) then/);
  assert.match(code, /if p\[1\] ~= __RAG_only then continue end/);
  assert.ok(code.includes('"Key":"Body.Machine","Path":["Body","Machine"],"Value":true'));
  assert.ok(code.includes('"Value":"ends ]]"'), 'a value that closes a long string stays inside');
  assert.match(code, /table\.isfrozen\(holder\)/);
  assert.match(code, /does not resolve/);
});

test('overrides: in a settings Folder a key naming a whole module is refused, wherever it stands among the keys', () => {
  const code = overridesLuau(['ReplicatedStorage', 'Settings'], [{ key: 'Body.Machine', path: ['Body', 'Machine'], value: true }, { key: 'Body', path: ['Body'], value: 1 }]);
  const folder = code.slice(code.indexOf('elseif node:IsA("Folder") then'), code.indexOf('local rows = {}'));
  const check = folder.indexOf('if not string.find(key, ".", 1, true) then');
  assert.ok(check > 0);
  assert.ok(check < folder.indexOf('if not seen[first] then'), 'checked for every key, not only the first one of its module');
});

test('overrides: set in the copy before the harness, echoed (key, old, new) in the answer, the run record and a Decision', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({ projects });
  assert.equal((await s.run({ project: 'Game', suites: [] })).value.ok, true);
  const { value } = await s.run({ project: 'Game', overrides: { 'Body.Machine': true, Speed: 12 }, overrides_module: 'ReplicatedStorage.Common.Shared.Settings' });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.deepEqual(value.overrides, [{ key: 'Body.Machine', old: false, new: true }, { key: 'Speed', old: false, new: 12 }]);
  assert.equal(value.copies[0].target_studio_id, 'agent:copy2', 'a fresh copy');
  assert.ok(s.closed.includes('agent:copy2'), 'closed after the run');
  const mine = s.calls.filter((c) => c.target === 'agent:copy2').map((c) => c.tool);
  assert.deepEqual(mine.slice(0, 3), ['overrides', 'inject', 'units'], 'before the harness and Units');
  assert.equal(s.calls.find((c) => c.tool === 'overrides').datamodel, 'Edit');
  assert.match(s.calls.find((c) => c.tool === 'overrides').args.code, /local path = \{"ReplicatedStorage", "Common", "Shared", "Settings"\}/);
  const d = s.activity.list().find((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY');
  assert.match(d.summary, /ReplicatedStorage\.Common\.Shared\.Settings set in agent:copy2 for this run only: Body\.Machine false -> true, Speed false -> 12$/);
  const record = s.feature.runs.list()[0];
  assert.deepEqual(record.overrides, value.overrides);
});

test('overrides: a key that does not resolve fails the run before Units and Play; a bad request answers before any copy opens', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({ projects, studio: (kind) => (kind === 'overrides' ? 'OVERRIDES_ERROR Body.Machin does not resolve: Body has no Machin' : undefined) });
  const { value } = await s.run({ project: 'Game', overrides: { 'Body.Machin': true }, overrides_module: 'ReplicatedStorage.Settings' });
  assert.equal(value.ok, false);
  assert.match(value.error, /the overrides could not be set in ReplicatedStorage\.Settings: Body\.Machin does not resolve: Body has no Machin/);
  for (const tool of ['inject', 'units', 'start_stop_play']) assert.ok(!s.calls.some((c) => c.tool === tool), tool);
  assert.deepEqual(s.closed, ['agent:copy1']);

  const t = setup({ projects });
  for (const [args, why] of [
    [{ project: 'Game', overrides: { 'Body.Machine': true } }, /needs overrides_module/],
    [{ project: 'all', overrides: { 'Body.Machine': true }, overrides_module: 'ReplicatedStorage.Settings' }, /not 'all'/],
    [{ project: 'Game', overrides: { 'Body.Machine': true }, overrides_module: 'src/Common/Settings' }, /no Rojo tree/],
  ]) {
    const r = await t.run(args);
    assert.equal(r.value.ok, false);
    assert.match(r.value.error, why);
  }
  assert.ok(!t.calls.some((c) => c.tool === 'open_test_copy'));
});

test('overrides: a transient Studio error sends them again (the module is wrapped only once)', async () => {
  const { projects } = oneProject(tmp());
  let tries = 0;
  const s = setup({ projects, studio: (kind) => (kind === 'overrides' && ++tries === 1 ? text(EDIT_UNREACHABLE, true) : undefined) });
  const { value } = await s.run({ project: 'Game', suites: [], overrides: { Speed: 3 }, overrides_module: 'ServerStorage.Settings' });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(tries, 2);
  assert.deepEqual(value.overrides, [{ key: 'Speed', old: false, new: 3 }]);
  assert.ok(s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES' && /did not answer the overrides/.test(e.summary)));
});

test('Copies per run and Players in a multiplayer test are settings: a run follows the values set (the user 2026-12-07)', async () => {
  let { projects } = duelProject(tmp());
  let s = setup({ projects, values: { global: { 'playtests.scripted.maxClients': 3 } } });
  let { value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false, clients: 5 });
  assert.deepEqual(value.copies.map((c) => c.clients), [3], 'three players when the setting says three');
  assert.ok(s.activity.list().some((e) => e.rule === 'playtests.scripted.maxClients' && e.action === 'other' && e.detail.most === 3));
  ({ projects } = duelProject(tmp()));
  s = setup({ projects, values: { global: { 'playtests.scripted.maxClients': 1 } } });
  ({ value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false, clients: 2 }));
  assert.deepEqual(value.copies.map((c) => c.clients ?? 1), [1], 'one: multiplayer suites play solo');
  assert.equal(s.calls.filter((c) => c.tool === 'multiStart').length, 0);

  ({ projects } = oneProject(tmp(), { serverSuites: ['A', 'B', 'C', 'D'], clientSuites: [] }));
  s = setup({ projects, values: { global: { 'playtests.scripted.maxCopiesPerRun': 2 } } });
  ({ value } = await s.run({ project: 'Game', copies: 4, unit: false }));
  assert.equal(value.copies.length, 2, 'at most the Copies per run setting');
});

test('2026-12-10 wedge: a copy waiting for room on a full machine frees the launch turn (copies behind it open on other machines), and once copies that would not close take that machine, it stops waiting and goes elsewhere', async () => {
  const { projects } = oneProject(tmp());
  let stuck = 0; // test-copy Studios on edu that would not close, as the test copies count them (openCount others)
  const waitedOnEdu = [];
  const open = async (args, _n, callCtx) => {
    if (args.machine !== 'edu') return undefined;
    // The test copies' claim on a full edu: waits for room (no end: waitMs Infinity) until giveUp says why.
    const room = callCtx.room;
    room.onWait({ position: 1, machine: 'edu', open: 2, limit: 2 });
    waitedOnEdu.push(room.waitMs);
    stuck = 2;
    for (;;) {
      const why = room.giveUp();
      if (why) return { ok: false, error: why, ended: true };
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const s = setup({ projects, open, machines: () => ['edu', 'agent'], values: perMachine({ edu: 2, agent: 2 }), others: (m) => (m === 'edu' ? stuck : 0) });
  const first = await startRun(s, { suites: ['Round'] }, 'first');
  await until(() => waitedOnEdu.length === 1);
  const second = await startRun(s, { suites: ['Round'] }, 'second');
  const a = await s.feature.tools[0].handler({ project: 'Game', result_of: second.run, wait_seconds: 30 }, {}).then((r) => JSON.parse(textOf(r)));
  assert.equal(a.ok, true, 'the second run opened and ran on agent while the first waited for room on edu');
  assert.equal(opens(s).find((c) => c.callCtx.intent === 'second').args.machine, 'agent');
  const b = await s.feature.tools[0].handler({ project: 'Game', result_of: first.run, wait_seconds: 30 }, {}).then((r) => JSON.parse(textOf(r)));
  assert.equal(b.ok, true, b.error);
  assert.deepEqual(opens(s).filter((c) => c.callCtx.intent === 'first').map((c) => c.args.machine), ['edu', 'agent'], 'it left edu for agent');
  assert.equal(waitedOnEdu[0], Infinity);
  const gone = s.activity.list().find((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_ROOM_GONE_TEXT');
  assert.match(gone.summary, /stopped waiting for room on 'edu': 'edu' has no room left for this copy: 0 of its test copies at once are left for run_playtest/);
  assert.ok(s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES' && e.machine === 'edu'), 'back to the front of the line for another machine');
  // Each copy gives its slot back once it has closed, just after its run answers.
  await until(() => s.feature.summary().running === 0);
  assert.deepEqual(s.feature.summary().machines.map((m) => [m.machine, m.running, m.slots]), [['edu', 0, 0], ['agent', 0, 2]]);
});

test('2026-12-10 regression: with every machine\'s slots taken by Studios run_playtest does not hold, runs wait in line (never fail); a copy waiting for room moves only once another machine has room', async () => {
  const { projects } = oneProject(tmp());
  let here = ['edu']; // the Mac signed out: only edu, whose 2 slots copies that would not close take
  let stuck = 2;
  const waits = [];
  const open = async (args, _n, callCtx) => {
    if (args.machine !== 'edu') return undefined;
    const room = callCtx.room;
    room.onWait({ position: 1, machine: 'edu', open: 2, limit: 2 });
    waits.push('edu');
    for (;;) {
      const why = room.giveUp();
      if (why) return { ok: false, error: why, ended: true };
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const s = setup({ projects, open, machines: () => here, values: perMachine({ edu: 2, mac: 2 }), others: (m) => (m === 'edu' ? stuck : 0) });
  const queued = await startRun(s, { suites: ['Round'] }, 'no room anywhere');
  await until(() => s.activity.list().some((e) => e.action === 'hold'));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(opens(s).length, 0, 'nobody is let in with no slot to hold');
  assert.equal(s.feature.runs.list().find((r) => r.id === queued.run).state, 'running', 'it waits in line');
  // The Mac signs back in: the line looks again and the run opens there.
  here = ['edu', 'mac'];
  s.feature.machinesChanged();
  await until(() => s.feature.runs.list().find((r) => r.id === queued.run).state !== 'running');
  assert.equal((await answerOf(s, queued)).ok, true);
  assert.deepEqual(opens(s).map((c) => c.args.machine), ['mac']);

  // A copy let onto edu while it had room, whose room copies that would not close then take, with no room elsewhere
  // (the Mac gone again): it keeps waiting on edu; once the Mac is back it goes there.
  stuck = 0;
  here = ['edu'];
  s.feature.machinesChanged();
  const moving = await startRun(s, { suites: ['Round'] }, 'edu then mac');
  await until(() => waits.length === 1);
  stuck = 2;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(s.feature.runs.list().find((r) => r.id === moving.run).state, 'running', 'still waiting on edu, not failed');
  assert.ok(!s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_ROOM_GONE_TEXT'));
  here = ['edu', 'mac'];
  s.feature.machinesChanged();
  await until(() => s.feature.runs.list().find((r) => r.id === moving.run).state !== 'running');
  assert.equal((await answerOf(s, moving)).ok, true);
  // It left edu (the first run's copy, kept warm on the Mac, may take it there).
  assert.match(s.activity.list().find((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_ROOM_GONE_TEXT').summary, /stopped waiting for room on 'edu'/);
  assert.equal(waits.length, 1, 'it never went back to edu');
  await until(() => s.feature.summary().running === 0);
});

test('PLAYTESTS_SCRIPTED_CANCEL_WHEN_OWNER_GONE: once the session that started a run has ended, another session may cancel it; while it is live, only it may', async () => {
  const { projects } = oneProject(tmp());
  const gates = [];
  const live = new Set(['owner', 'helper']);
  const clients = { sessions: { has: (id) => live.has(id) }, list: () => [] };
  const s = setup({ projects, clients, turn: async () => { await new Promise((r) => gates.push(r)); return text({ ok: true, status: 'granted', ticket: 'pt_1' }); } });
  const call = async (args, callCtx) => { const r = await s.feature.tools[0].handler(args, callCtx); return { isError: r.isError, value: JSON.parse(textOf(r)) }; };
  const started = (await call({ project: 'Game' }, { intent: 'a run whose agent goes away', session: 'owner' })).value;
  const refused = await call({ project: 'Game', cancel: started.run }, { session: 'helper' });
  assert.equal(refused.value.error, `Only the session that started ${started.run} may cancel it.`);
  live.delete('owner');
  const done = await call({ project: 'Game', cancel: started.run }, { session: 'helper' });
  assert.equal(done.isError, false, JSON.stringify(done.value));
  assert.ok(s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY' && /cancelled by another session \(the one that started it has ended\)/.test(e.summary)));
  for (const g of gates.splice(0)) g();
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
});

/** run_playtest network: the machine 'agent' (the fake copies' machine) with Studio's settings file as a value in memory. */
function lagMachine(fileValue = 0) {
  const machine = { value: fileValue, windows: 0 };
  const host = {
    async replicationLag(value = null) {
      const before = machine.value;
      if (value !== null) machine.value = value;
      return { found: true, value: before };
    },
  };
  return {
    machine,
    hostFor: () => ({ host }),
    quietWindow: async (_m, task) => { machine.windows++; return task(); },
  };
}

test('network: solo Play and a multi-client test play under the delay; the machine\'s Studio settings keep their value; echoed in the answer, each copy and the run record; copies never kept warm', async () => {
  const { projects } = duelProject(tmp());
  const net = lagMachine(0);
  /** @type {[string, number][]} */
  const seen = [];
  const s = setup({
    projects, hostFor: net.hostFor, quietWindow: net.quietWindow,
    studio: (kind, target, code) => {
      // Studio writes the setting to the machine's file the moment a Studio sets it.
      if (kind === 'lag') net.machine.value = Number(/IncomingReplicationLag = ([0-9.]+)/.exec(code)[1]);
      if (['lag', 'multiStart', 'multiPoll', 'start_stop_play', 'inject', 'close_studio'].includes(kind)) seen.push([`${kind} ${target}`, net.machine.value]);
      return undefined;
    },
  });
  const { value } = await s.run({ project: 'Game', unit: false, network: { incomingReplicationLag: 0.25 } });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.deepEqual(value.network, { incomingReplicationLag: 0.25 });
  const [solo, multi] = value.copies;
  // The restore runs after the answer (E1): its check is an Activity line, not part of the answer.
  assert.deepEqual(solo.network, { incomingReplicationLag: 0.25, machine: 'agent', machine_value: 0 });
  assert.deepEqual(multi.network, { incomingReplicationLag: 0.25, machine: 'agent', machine_value: 0 });
  assert.equal(s.activity.list().filter((e) => /network settings restored after the run/.test(e.message ?? '')).length, 2);
  assert.equal(net.machine.value, 0, 'the machine\'s Studio settings are back to their value');
  // Solo: the copy takes the delay before the harness and gets its own value back after the run.
  const soloLag = s.calls.filter((c) => c.tool === 'lag' && c.target === solo.target_studio_id);
  assert.deepEqual(soloLag.map((c) => [c.datamodel, /= ([0-9.]+)/.exec(c.args.code)[1]]), [['Edit', '0.25'], ['Edit', '0']]);
  const mine = s.calls.filter((c) => c.target === solo.target_studio_id).map((c) => c.tool);
  assert.ok(mine.indexOf('lag') < mine.indexOf('inject'), 'before the harness');
  // Multi: the file holds the delay only while its Studios start.
  assert.deepEqual(seen.find(([k]) => k === `multiStart ${multi.target_studio_id}`), [`multiStart ${multi.target_studio_id}`, 0.25]);
  assert.deepEqual(seen.find(([k]) => k === `multiPoll ${multi.target_studio_id}`), [`multiPoll ${multi.target_studio_id}`, 0]);
  assert.equal(s.calls.filter((c) => c.tool === 'lag' && c.target === multi.target_studio_id).length, 0, 'the multi copy itself never plays');
  assert.ok(net.machine.windows >= 3, 'each change inside the launcher\'s quiet window');
  assert.deepEqual(s.feature.runs.list()[0].network, { incomingReplicationLag: 0.25 });
  assert.ok(s.activity.list().some((e) => /started.*with 0\.25 s of incoming replication lag/.test(e.message ?? '')));
});

test('network: a run without it touches neither the copy\'s nor the machine\'s setting; a bad value answers before any copy opens', async () => {
  const { projects } = oneProject(tmp());
  const net = lagMachine(0);
  const s = setup({ projects, hostFor: net.hostFor, quietWindow: net.quietWindow });
  const { value } = await s.run({ project: 'Game', network: { incomingReplicationLag: 0 } });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(value.network, undefined);
  assert.equal(s.calls.filter((c) => c.tool === 'lag').length, 0);
  assert.equal(net.machine.windows, 0);
  for (const network of [{ incomingReplicationLag: 11 }, { packetLoss: 0.1 }, 'fast']) {
    const bad = await s.run({ project: 'Game', network });
    assert.equal(bad.result.isError, true);
    assert.match(bad.value.error, /network takes \{"incomingReplicationLag": seconds\}/);
  }
  assert.equal(s.calls.filter((c) => c.tool === 'open_test_copy').length, 1, 'no copy for the bad ones');
});

test('network: the machine\'s file written mid-run (the copy\'s Studio saving its settings) is put back before the copy closes, as a Decision', async () => {
  const { projects } = oneProject(tmp());
  const net = lagMachine(0);
  const atClose = [];
  const s = setup({
    projects, hostFor: net.hostFor, quietWindow: net.quietWindow,
    studio: (kind, _target, code) => {
      if (kind === 'lag') net.machine.value = Number(/IncomingReplicationLag = ([0-9.]+)/.exec(code)[1]);
      if (kind === 'poll') net.machine.value = 0.25;
      return undefined;
    },
    close: () => { atClose.push(net.machine.value); return undefined; },
  });
  const { value } = await s.run({ project: 'Game', network: { incomingReplicationLag: 0.25 } });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.ok(s.activity.list().some((e) => /network settings restored after the run \(\{"copy":0,"file":0,"repaired":true,"held":0\.25\}\)/.test(e.message ?? '')));
  assert.deepEqual(atClose, [0], 'back before the copy closed');
  assert.equal(net.machine.value, 0);
  assert.ok(s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE' && /held IncomingReplicationLag 0\.25 s after the run; put back to 0 s/.test(e.summary)));
});

test("network: Studio writing the delay to the machine's file again just after it was put back (mac_book 2026-12-10, run_f095fadb) doesn't fail the copy; the run puts the file and the copy back before it closes", async () => {
  const { projects } = oneProject(tmp());
  const net = lagMachine(0);
  // The copy's Studio writes its settings a moment late: the window's first put-back is overwritten with the delay.
  const host = net.hostFor().host;
  const write = host.replicationLag.bind(host);
  let copyLag = 0;
  let late = true;
  host.replicationLag = async (value = null) => { const r = await write(value); if (value !== null && late && copyLag > 0) { late = false; net.machine.value = copyLag; } return r; };
  const atClose = [];
  const s = setup({
    projects, hostFor: () => ({ host }), quietWindow: net.quietWindow,
    studio: (kind, _target, code) => {
      if (kind === 'lag') { copyLag = Number(/IncomingReplicationLag = ([0-9.]+)/.exec(code)[1]); net.machine.value = copyLag; }
      return undefined;
    },
    close: () => { atClose.push(net.machine.value); return undefined; },
  });
  const { value } = await s.run({ project: 'Game', network: { incomingReplicationLag: 0.2 } });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(value.error, undefined);
  assert.deepEqual(value.copies[0].network, { incomingReplicationLag: 0.2, machine: 'agent', machine_value: 0, });
  assert.ok(s.activity.list().some((e) => /network settings restored after the run \(\{"copy":0,"file":0,"repaired":true,"held":0\.2\}\)/.test(e.message ?? '')));
  assert.deepEqual(atClose, [0], 'back before the copy closed');
  assert.equal(copyLag, 0, 'the copy itself is back to 0');
  assert.ok(s.activity.list().some((e) => /still holds IncomingReplicationLag 0\.2, not 0 \(Studio wrote it again after it was put back\)/.test(e.message ?? '')));
});

test('network: a copy that cannot take the delay still gets its own value back and the file checked before it closes', async () => {
  const { projects } = oneProject(tmp());
  const net = lagMachine(0);
  let tries = 0;
  const s = setup({
    projects, hostFor: net.hostFor, quietWindow: net.quietWindow,
    // The first set reaches Studio (it writes the file) but its answer is lost.
    studio: (kind, _target, code) => {
      if (kind !== 'lag') return undefined;
      net.machine.value = Number(/IncomingReplicationLag = ([0-9.]+)/.exec(code)[1]);
      return ++tries === 1 ? text('MCP error -32001: Request timed out', true) : undefined;
    },
  });
  const { value } = await s.run({ project: 'Game', network: { incomingReplicationLag: 0.2 } });
  assert.equal(value.ok, false);
  assert.match(value.error, /could not set IncomingReplicationLag/);
  assert.ok(s.activity.list().some((e) => /network settings restored after the run \(\{"copy":0,"file":0,"repaired":false\}\)/.test(e.message ?? '')));
  assert.deepEqual(s.calls.filter((c) => c.tool === 'lag').map((c) => /= ([0-9.]+)/.exec(c.args.code)[1]), ['0.2', '0'], 'the copy set back to 0');
  assert.equal(net.machine.value, 0);
});


test('injectSteps: a write too big for one device-link message goes in parts at module boundaries, each at most the part size as sent; one module bigger than a part is named', () => {
  const { repo } = oneProject(tmp(), { units: ['Alpha', 'Beta', 'Gamma'], serverSuites: ['Round', 'Kit'] });
  for (const u of ['Alpha', 'Beta', 'Gamma']) fs.writeFileSync(path.join(repo.server, 'Units', `${u}.lua`), `-- ${'pad '.repeat(100)}\nreturn "${u}"`);
  const tests = discoverTests(path.dirname(repo.projectPath));
  const sent = (code) => Buffer.byteLength(JSON.stringify(code));
  const whole = injectLuau(tests);
  assert.match(whole, /local FIRST = true\nlocal LAST = true/, 'one part: first and last');
  assert.deepEqual(injectSteps(tests), [whole], 'small games still go in one message');
  const max = sent(injectLuau({ ...tests, units: [], serverSuites: [], clientSuites: [], inner: [] })) + 500;
  const parts = injectSteps(tests, max);
  assert.ok(parts.length >= 3, `${parts.length} parts`);
  for (const p of parts) assert.ok(sent(p) <= max, `${sent(p)} > ${max}`);
  assert.match(parts[0], /local FIRST = true\nlocal LAST = false/);
  for (const p of parts.slice(1, -1)) assert.match(p, /local FIRST = false\nlocal LAST = false/);
  assert.match(parts.at(-1), /local FIRST = false\nlocal LAST = true/);
  const entriesOf = (code) => /local entries = \{([\s\S]*?)\}\nlocal roots/.exec(code)[1].split(',\n').filter(Boolean);
  assert.deepEqual(parts.flatMap(entriesOf), entriesOf(whole), 'the same modules, in the same order');
  for (const p of parts) assert.doesNotMatch(p, /__[A-Z_]+__/);
  assert.throws(() => injectSteps({ ...tests, units: [{ name: 'Huge', source: 'x'.repeat(max) }] }, max), /the test module Server\/Units\/Huge is [0-9.]+ MB as sent, more than one part of the write/);
});

/** A game whose tests are bigger than one part of the write (DEVICES_LINK_CHUNK_BYTES, 4 MB): three 1.5 MB suites. */
function bigProject(root) {
  const made = oneProject(root, { serverSuites: ['Round', 'Kit', 'Gear'] });
  for (const s of ['Round', 'Kit', 'Gear']) fs.writeFileSync(path.join(made.repo.server, 'Suites', `${s}.lua`), `-- ${'pad '.repeat(400_000)}\nreturn "${s}"`);
  return made;
}

test('a game whose tests are bigger than one device-link message is written in parts, then plays (Jungle Base 8.1 MB, 2026-12-11)', async () => {
  const { projects } = bigProject(tmp());
  const s = setup({ projects });
  const { value } = await s.run({ project: 'Game', unit: false });
  assert.equal(value.ok, true, JSON.stringify(value));
  const parts = s.calls.filter((c) => c.tool === 'inject');
  assert.equal(parts.length, 2);
  for (const p of parts) assert.ok(Buffer.byteLength(JSON.stringify(p.args.code)) <= 4 * 1024 * 1024, 'each part at most the link\'s piece size');
  assert.deepEqual(parts.map((p) => p.datamodel), ['Edit', 'Edit']);
  assert.equal(value.suites.passed, 4);
});

test('a part of the write that fails fails the run before Units and Play, saying which part (the copy\'s harness is left as it was)', async () => {
  const { projects } = bigProject(tmp());
  let n = 0;
  const s = setup({ projects, studio: (kind) => (kind === 'inject' && ++n === 2 ? text('the copy stopped answering', true) : undefined) });
  const { value } = await s.run({ project: 'Game' });
  assert.equal(value.ok, false);
  assert.match(JSON.stringify(value), /writing the tests into the copy failed: part 2 of 2: the copy stopped answering/);
  assert.equal(s.calls.filter((c) => c.tool === 'units' || c.tool === 'start_stop_play').length, 0, 'no Units, no Play');
});

// ------------------------------------------------------------ 10x plan batch 1: the pipeline
// B2: the hub save runs while a run waits in line, holding no slot. E1/E5: the answer comes at results; Play stops and
// the copy closes after it, and the slot is given back only once the close is confirmed. F1: a units report stays in
// its box until the gateway acks it, so a lost poll answer never runs the units again.

test('hub save while in line: a run whose save has not settled keeps its place while a ready run behind it takes the slot; one save per game per run, handed to open()', async () => {
  const { projects } = oneProject(tmp());
  let saveA;
  const saves = [new Promise((r) => { saveA = r; }), Promise.resolve({ status: 'saved', seconds: 1, windows: [] })];
  const g = gated();
  const s = setup({ projects, machines: () => ['agent'], values: perMachine({ agent: 1 }), studio: g.studio, saveFirst: () => saves.shift() });
  const a = await startRun(s, { suites: ['Round'] }, 'A');
  const b = await startRun(s, { suites: ['Round'] }, 'B');
  await until(() => opens(s).length === 1);
  assert.equal(opens(s)[0].callCtx.intent, 'B', 'B, ready, went first');
  assert.equal((await answerOf(s, { run: a.run })).state, 'queued', 'A keeps its place');
  assert.deepEqual(await opens(s)[0].callCtx.saved, { status: 'saved', seconds: 1, windows: [] }, "open() gets the run's save and saves nothing again");
  saveA({ status: 'failed', seconds: 2, windows: [], error: 'Studio busy' });
  g.release();
  await until(() => opens(s).length === 2);
  assert.equal(opens(s)[1].callCtx.intent, 'A');
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running' && r.state !== 'queued'));
  assert.equal(s.calls.filter((c) => c.tool === 'saveFirst').length, 2, 'one save per run');
  const answerA = await answerOf(s, { run: a.run });
  assert.equal(answerA.ok, true, 'a failed hub save still runs the copy');
  assert.deepEqual(answerA.copies[0].hub_save, { status: 'failed', seconds: 2 });
  assert.equal((await answerOf(s, { run: b.run })).ok, true);
});

test('answer at results: Play stops and the copy closes after the answer; a slow close holds the slot until it is confirmed (E1, E5)', async () => {
  const { projects } = oneProject(tmp());
  let closeNow;
  const closeGate = new Promise((r) => { closeNow = r; });
  const pipeline = [];
  const s = setup({ projects, pipeline, close: () => closeGate.then(() => ({ ok: true, closed: true })) });
  const value = JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', async: false }, { intent: 'slow close' })));
  assert.equal(value.ok, true);
  assert.equal(s.feature.summary().running, 1, 'the slot is held while the copy closes');
  await until(() => s.calls.some((c) => c.tool === 'close_studio'));
  assert.equal(s.calls.filter((c) => c.tool === 'start_stop_play').length, 2, 'Play stopped after the answer');
  assert.ok(s.feature.detached().length > 0, 'an update waits for the wrap-up');
  closeNow();
  await s.feature.idle();
  assert.equal(s.feature.summary().running, 0, 'given back once the close is confirmed');
  const slot = pipeline.find(([k]) => k === 'slot')?.[1];
  assert.equal(slot.holder, 'run');
  assert.equal(slot.closed, true);
  assert.equal(slot.target, 'agent:copy1');
  for (const k of ['queue_seconds', 'opening_seconds', 'running_seconds', 'stop_seconds', 'closing_seconds', 'held_seconds']) assert.equal(typeof slot[k], 'number', k);
});

test('a failed close strands the copy: its slot is held until a retry closes it, never given back unconfirmed while it may still run (E5)', async () => {
  const { projects } = oneProject(tmp());
  let tries = 0;
  const pipeline = [];
  let freeAt = null;
  const s = setup({ projects, pipeline, close: () => (++tries === 1 ? { ok: false, error: 'the link dropped' } : undefined) });
  const { value } = await s.run({ project: 'Game', suites: ['Round'], unit: false });
  assert.equal(value.ok, true);
  await until(() => pipeline.some(([k]) => k === 'slot'));
  freeAt = tries;
  assert.equal(freeAt, 2, 'the slot came back only after the retry closed it');
  assert.equal(s.feature.summary().running, 0);
  assert.equal(pipeline.find(([k]) => k === 'slot')[1].closed, false, 'the first close was not confirmed');
  assert.ok(s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_STRANDED_RETRY_MS' && e.action === 'close'));
  assert.deepEqual(s.closed, ['agent:copy1']);
});

test('units: a poll whose answer was lost after it read the report reads it again; the units never run twice and the report is acked once (F1)', async () => {
  const { projects } = oneProject(tmp());
  let polls = 0;
  const pipeline = [];
  const s = setup({ projects, pipeline, studio: (kind) => (kind === 'unitsPoll' && ++polls === 1 ? text(EDIT_UNREACHABLE, true) : undefined) });
  const { value } = await s.run({ project: 'Game', suites: [] });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(value.units.passed, 2);
  assert.deepEqual(s.calls.filter((c) => /^units/.test(c.tool)).map((c) => c.tool), ['units', 'unitsPoll', 'unitsPoll', 'unitsAck']);
  const answer = pipeline.find(([k]) => k === 'units-answer')?.[1];
  assert.deepEqual({ starts: answer.starts, lost: answer.lost_answers, outcome: answer.outcome }, { starts: 1, lost: 1, outcome: answer.outcome });

  // An ack that fails is only logged: the run goes on (the copy closes anyway).
  const t = setup({ projects, studio: (kind) => (kind === 'unitsAck' ? text(EDIT_UNREACHABLE, true) : undefined) });
  const r = await t.run({ project: 'Game', suites: [] });
  assert.equal(r.value.ok, true);
  assert.equal(t.calls.filter((c) => c.tool === 'units').length, 1);
});

// ------------------------------------------------------------ answers (10x plan D1, D3, D4)

test('playtest_result: {run} collects the compact answer, {run, from} pages its lines, the whole answer is on disk (full_answer)', async () => {
  const { projects } = oneProject(tmp(), { serverSuites: ['Round'], clientSuites: [] });
  const dataDir = tmp();
  const s = setup({
    projects, dataDir,
    studio: (kind, target) => {
      if (kind !== 'poll') return undefined;
      const { id } = s.sent.get(target);
      const Cases = Array.from({ length: 120 }, (_, i) => ({ Suite: 'Round', Case: `case ${i}`, Status: 'fail', Seconds: 1, Message: `expected ${i} but the round never reached that phase` }));
      return JSON.stringify({ Id: id, Ok: true, Result: { Ok: false, Seconds: 1, Cases } });
    },
  });
  const result = s.feature.tools.find((t) => t.name === 'playtest_result');
  assert.ok(result, 'playtest_result is a tool');
  const started = JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', unit: false }, { intent: 'x', session: 'sess-R' })));
  await until(() => s.feature.runs.list().every((x) => x.state !== 'running'));
  const r = await result.handler({ run: started.run }, { session: 'sess-R' });
  const a = JSON.parse(textOf(r));
  assert.equal(r.isError, false, 'failing tests are an answer, not an error');
  assert.equal(a.verdict, 'failed');
  assert.ok(textOf(r).length < 4000, `compact: ${textOf(r).length} characters`);
  assert.ok(a.more.from > 0 && a.more.from < 120);
  assert.ok(fs.existsSync(a.full_answer), 'the whole answer is written on the hub');
  assert.equal(JSON.parse(fs.readFileSync(a.full_answer, 'utf8')).suites.failed, 120);
  const page = JSON.parse(textOf(await result.handler({ run: started.run, from: a.more.from }, {})));
  assert.equal(page.from, a.more.from);
  assert.match(page.lines[0], new RegExp(`^FAIL Round > case ${a.more.from} `));
  // 'last' needs the game; the old names still work.
  assert.equal((await result.handler({ run: 'last' }, {})).isError, true);
  assert.equal(JSON.parse(textOf(await result.handler({ run: 'last', project: 'Game' }, { session: 'sess-R' }))).run, started.run);
  assert.equal(JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', result_of: started.run }, {}))).verdict, 'failed');
  await s.feature.stop();
});

test('idempotency_key: a resent call gets the run it started, never a second one; other arguments under the key are refused; the key is saved before the run joins the line', async () => {
  const { projects } = oneProject(tmp());
  const dataDir = tmp();
  let release;
  const gate = new Promise((r) => { release = r; });
  const s = setup({ projects, dataDir, turn: async () => { await gate; return text({ ok: true, status: 'granted', ticket: 'pt_1' }); } });
  const call = async (args) => { const r = await s.feature.tools[0].handler(args, { intent: 'x' }); return { isError: r.isError, value: JSON.parse(textOf(r)) }; };
  const first = await call({ project: 'Game', idempotency_key: 'k-1' });
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'playtest-runs.json'), 'utf8'));
  assert.equal(saved.runs[0].idempotencyKey, 'k-1', 'on disk before it opened a copy');
  const again = await call({ project: 'Game', idempotency_key: 'k-1', async: true });
  assert.deepEqual([again.isError, again.value.run, again.value.resent], [false, first.value.run, true]);
  const other = await call({ project: 'Game', suites: ['Round'], idempotency_key: 'k-1' });
  assert.deepEqual([other.isError, other.value.verdict, other.value.run], [true, 'refused', first.value.run]);
  assert.match(other.value.error, /already names run_id\d+, started with other arguments/);
  release();
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  const after = await call({ project: 'Game', idempotency_key: 'k-1' });
  assert.deepEqual([after.isError, after.value.run, after.value.verdict, after.value.resent], [false, first.value.run, 'passed', true]);
  assert.equal(s.calls.filter((c) => c.tool === 'open_test_copy').length, 1, 'one run, one copy');
  await s.feature.stop();
});

test('idempotency_key: a run that could not be saved says a resend after a restart is not safe; no full_answer is named that was not written', async () => {
  const { projects } = oneProject(tmp());
  // A file where the data folder should be: nothing can be written in it.
  const dataDir = path.join(tmp(), 'data');
  fs.writeFileSync(dataDir, '');
  let release;
  const gate = new Promise((r) => { release = r; });
  const s = setup({ projects, dataDir, turn: async () => { await gate; return text({ ok: true, status: 'granted', ticket: 'pt_1' }); } });
  const call = async (args) => JSON.parse(textOf(await s.feature.tools[0].handler(args, { intent: 'x' })));
  const started = await call({ project: 'Game', idempotency_key: 'k-1' });
  assert.match(started.not_saved, /^This run could not be saved on the hub \(.+\)\. Its idempotency_key returns it only until the gateway restarts/);
  assert.equal((await call({ project: 'Game', idempotency_key: 'k-1' })).run, started.run, 'the key still works while the gateway runs');
  const plain = await call({ project: 'Game', suites: [], async: false });
  assert.equal(plain.verdict, 'passed');
  assert.equal(plain.not_saved, undefined, 'a run without a key was promised nothing');
  assert.equal(plain.full_answer, undefined);
  release();
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  const ended = await call({ project: 'Game', idempotency_key: 'k-1' });
  assert.deepEqual([ended.run, ended.verdict, ended.resent, ended.full_answer], [started.run, 'passed', true, undefined]);
  assert.match(ended.not_saved, /could not be saved/);

  // The folder can be written again: the next save holds the run, and the warning goes.
  fs.rmSync(dataDir);
  await call({ project: 'Game', suites: [], async: false });
  await s.feature.flushRuns();
  assert.equal((await call({ project: 'Game', idempotency_key: 'k-1' })).not_saved, undefined);
  await s.feature.stop();
});

test('refused: a call that starts nothing answers verdict refused, the caller\'s to fix', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({ projects });
  const r = await s.feature.tools[0].handler({ project: 'Nope' }, { intent: 'x' });
  const v = JSON.parse(textOf(r));
  assert.deepEqual([r.isError, v.verdict, v.fault], [true, 'refused', 'yours']);
});

// 2026-12-12 and 2026-12-13 on the MacBook: Studio started a multi-client test's two players a second apart as its
// sign-in token ran out; the second, holding the old token, was refused and logged the account out, and Studio switched
// the machine to the next account in its own list (PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN).
test('PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN: a multi-client test that would start as the sign-in token runs out waits until it has, with a Decision', async () => {
  const P = await import('../src/constants/playtests.js');
  const { projects } = duelProject(tmp());
  const t = Date.parse('2026-12-13T14:07:50Z');
  const renewed = t - (P.PLAYTESTS_SCRIPTED_TOKEN_RENEW_EARLIEST_MS - 10_000);
  const asked = [];
  const host = { async tokenRenewedAt() { asked.push('agent'); return new Date(renewed).toISOString(); } };
  const s = setup({ projects, now: () => t, hostFor: (m) => (m === 'agent' ? { host } : { problem: 'no' }) });
  const { value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(s.calls.filter((c) => c.tool === 'multiStart').length, 1);
  assert.deepEqual(asked, ['agent'], 'read once, right before the start');
  const turn = s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN');
  assert.equal(turn.length, 1);
  assert.equal(turn[0].action, 'hold');
  assert.equal(turn[0].machine, 'agent');
  const wait = renewed + P.PLAYTESTS_SCRIPTED_TOKEN_RENEW_LATEST_MS - t;
  assert.ok(s.sleeps.includes(wait), `slept ${wait} ms: ${JSON.stringify(s.sleeps)}`);
  assert.match(turn[0].summary, new RegExp(`waiting ${Math.ceil(wait / 1000)}s to start the multi-client test on 'agent': Studio's sign-in token there runs out about now \\(renewed 13:54:\\d\\dZ\\)`));
});

test('STUDIO_LAUNCH_GAP_COUNTS_TEST_STARTS: a multi-client test starts its server and players inside the launcher\'s window for its machine, counted as a launch there', async () => {
  const { projects } = duelProject(tmp());
  /** @type {{machine: string, label: string, o: *, starts: number[]}[]} */
  const windows = [];
  const s = setup({
    projects,
    quietWindow: async (machine, task, label, o) => {
      const w = { machine, label, o, starts: [s.calls.filter((c) => c.tool === 'multiStart').length] };
      windows.push(w);
      const out = await task();
      w.starts.push(s.calls.filter((c) => c.tool === 'multiStart').length);
      return out;
    },
  });
  const { value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false });
  assert.equal(value.ok, true, JSON.stringify(value));
  const spaced = windows.filter((w) => w.o?.starts === true);
  assert.equal(spaced.length, 1, JSON.stringify(windows));
  assert.equal(spaced[0].machine, 'agent');
  assert.match(spaced[0].label, /Game/);
  assert.deepEqual(spaced[0].starts, [0, 1], 'the test was started inside it');
});

test('PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN: a fresh token, a token long run out, an app that cannot tell or a failed read start at once', async () => {
  const P = await import('../src/constants/playtests.js');
  const t = Date.parse('2026-12-13T14:07:50Z');
  const cases = [
    ['fresh', { async tokenRenewedAt() { return new Date(t - 60_000).toISOString(); } }],
    ['run out', { async tokenRenewedAt() { return new Date(t - P.PLAYTESTS_SCRIPTED_TOKEN_RENEW_LATEST_MS - 1).toISOString(); } }],
    ['none lately', { async tokenRenewedAt() { return null; } }],
    ['older app', {}],
    ['read fails', { async tokenRenewedAt() { throw new Error('link down'); } }],
  ];
  for (const [name, host] of cases) {
    const { projects } = duelProject(tmp());
    const s = setup({ projects, now: () => t, hostFor: () => ({ host }) });
    const { value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false });
    assert.equal(value.ok, true, `${name}: ${JSON.stringify(value)}`);
    assert.equal(s.calls.filter((c) => c.tool === 'multiStart').length, 1, name);
    assert.ok(!s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN'), name);
  }
});

test('PLAYTESTS_SCRIPTED_ACCOUNT_WARNING_TEXT: a copy on another account than its machine\'s copy before it is an account_warning on the run and for Devices, never a hold', async () => {
  const { projects } = oneProject(tmp());
  let account = '@usual';
  const s = setup({ projects, studioAccount: (m) => (m === 'agent' ? account : null) });
  const first = (await s.run({ project: 'Game', suites: ['Round'], unit: false })).value;
  assert.equal(first.account_warning, undefined, 'the first copy there: nothing to compare');
  account = '@other';
  const r = (await s.run({ project: 'Game', suites: ['Round'], unit: false })).value;
  assert.equal(r.ok, true);
  assert.match(r.account_warning, /^Studio on agent ran this copy signed in as @other, not @usual as for its copies before: checks that need that account/);
  assert.equal(r.copies[0].account_warning, r.account_warning);
  assert.equal(s.feature.runs.list().find((x) => x.id === r.run).games[0].account_warning, r.account_warning);
  assert.deepEqual(s.feature.accountWarnings().map((w) => [w.machine, w.account, w.previous]), [['agent', '@other', '@usual']]);
  const next = (await s.run({ project: 'Game', suites: ['Round'], unit: false })).value;
  assert.equal(next.copies[0].target_studio_id.split(':')[0], 'agent', 'the machine still takes copies');
  assert.equal(next.account_warning, undefined, 'the same account as the copy before');
  assert.equal(s.feature.accountWarnings().length, 1, 'Devices keeps it while Studio there runs as that account');
});

test("a project hosted on another machine is refused, and the hub's folder of the same path is never tested for it", async () => {
  const { project } = oneProject(tmp());
  const away = { ...project, id: 'p9', name: 'Hollow Game', host: 'igloo' };
  const list = { p9: away, p1: project };
  const projects = { find: (q) => { const p = Object.values(list).find((x) => x.id === q || x.name === q); return p ? { project: p } : { error: 'no' }; }, list: () => Object.keys(list).map((id) => ({ id })) };
  const s = setup({ projects });
  for (const extra of [{}, { overrides: { 'Body.Machine': true }, overrides_module: 'src/Settings.lua' }]) {
    const r = await s.run({ project: 'Hollow Game', ...extra });
    assert.equal(r.value.verdict, 'refused');
    assert.match(r.value.error, /^Hollow Game was not tested: its files are on 'igloo'/);
  }
  const harness = await s.feature.injectHarness('p9', 'agent:x');
  assert.equal(harness.ok, false);
  assert.match(harness.error, /its files are on 'igloo'/);
  assert.equal(s.calls.length, 0, 'no copy opened, nothing written into one');

  // 'all': listed first, it does not hide the hub's project of the same path, and the answer and report name it.
  const { value } = await s.run({ project: 'all', report: true });
  assert.equal(value.verdict, 'passed', JSON.stringify(value));
  assert.equal(value.hosted_elsewhere.length, 1);
  assert.match(value.hosted_elsewhere[0], /^Hollow Game was not tested/);
  const md = fs.readFileSync(value.report.markdown, 'utf8');
  assert.match(md, /## PASS: Game/);
  assert.match(md, /- Hollow Game was not tested: its files are on 'igloo'/);

  delete list.p1;
  const none = await s.run({ project: 'all' });
  assert.equal(none.value.verdict, 'refused');
  assert.match(none.value.error, /Hollow Game was not tested/);
});
