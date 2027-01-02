// Fakes for run_playtest's tests (src/features/scripted): a game repo in a temp folder, a fake test-copies feature, a
// fake playtests feature and a forward that answers the harness protocol. Nothing here reaches a real machine.
import './temp.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { createFeature } from '../src/features/scripted/index.js';
import { allThere } from './copy-code.mjs';

export const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-scripted-'));
export const text = (value, isError = false) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], isError });
/** Waits for something, at most a minute (a busy PC), so a run that never gets there fails its test instead of hanging the file. */
export async function until(ready, what = '') {
  for (const by = Date.now() + 60_000; !ready();) {
    if (Date.now() > by) throw new Error(`never came: ${what || ready}`);
    await new Promise((r) => { setTimeout(r, 3); });
  }
}
export const textOf = (r) => (r?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');

/** A game repo with the harness, two units (and a .server script that is skipped), server and client suites. */
export function makeRepo(root, { units = ['Alpha', 'Beta'], serverSuites = ['Round'], clientSuites = ['Hud'], harness = true, runnerLinked = false } = {}) {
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
export function setup({ ids = 'id', projects, open, studio, now, turn, dataDir, place, children, sessions, close, stopPlay, startPlay, machines, values, allowed, others, fits, away, clients, hostFor, quietWindow, resync, saveFirst, pipeline, studioAccount, exports, models, overloaded, devices } = {}) {
  const rules = createRegistry();
  // machines(): the machines a copy may go to now (testCopies' playtestMachines); values: rule values (testCopies.maxPerMachine).
  if (values) rules.useValues(values);
  const activity = new Activity(rules);
  const calls = [];
  const touches = [];
  const checks = []; // the code checks (codeCheck.js), kept apart from calls: {target, datamodel, at}
  const syncs = []; // warm copies synced from disk before reuse (testCopies syncCopy), kept apart from calls
  const playing = new Map(); // target -> pids of its multi-client test's server and players, while the test runs
  let copyN = 0;
  const sent = new Map(); // target -> {id, names}
  const multi = new Map(); // target -> the multi-client test's request {Id, Names, Clients, BootSeconds, SuiteSeconds}
  const unitRuns = new Map(); // unit run id -> the answer its polls read (studio('units') or the default report)
  // place: () => {sha256}: the place a fresh copy is made from; without it, copies carry no hash, and every run opens its own.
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
      // place(): what a fresh copy would be made from now, so a run can tell whether an earlier one tested the same place.
      ...(place ? { placeHash: async () => place().sha256 } : {}),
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
      // fits(machine): the copies its memory has room for, null when not known.
      ...(fits ? { fits } : {}),
      ...(others ? { openCount: (m, o) => (o?.others ? others(m) : 0) } : {}),
      // away(): the machines in Playtests or Both mode that take no copy now, and why (copies.machinesAway).
      ...(away ? { machinesAway: () => away() } : {}),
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
  const besides = (id) => [{ target_studio_id: `${id}-server`, role: 'server' }, ...Array.from({ length: multi.get(id).Clients }, (_, i) => ({ target_studio_id: `${id}-client${i + 1}`, role: 'client', playerNumber: i + 1 }))];
  const forward = async (name, args, o) => {
    const { target_studio_id: target, code = '', datamodel_type: dm } = args;
    const kind = name !== 'execute_luau' ? name
      : code.includes('settings().Network.IncomingReplicationLag') ? 'lag'
      : code.includes('MODELS_STAGED') ? 'modelsStage'
      : code.includes('MODELS_PLACED') ? 'modelsPlace'
      : code.includes('PLAYERS_CONNECTED') ? 'players'
      : code.includes('SOURCES_CHECK') ? 'checkSources'
      : code.includes('"GatewayCode"') && !code.includes('ExecuteMultiplayerTestAsync') ? 'codeState'
      : code.includes('SETTINGS_ERROR') ? 'readSettings'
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
    if (kind === 'checkSources' || kind === 'codeState') checks.push({ tool: kind, target, datamodel: dm, code, at: calls.length });
    else calls.push({ tool: kind, target, datamodel: dm, timeoutMs: o?.timeoutMs, args });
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
      case 'overrides': return text(`OVERRIDES ${JSON.stringify([...code.matchAll(/"Key":"([^"]+)"/g)].map((m) => ({ Key: m[1], Old: false })))}\nWRAPPED []`);
      // The copy holds exactly the run's code, on every side; a multi-client test's server waits for the check.
      case 'checkSources': return text(allThere(code));
      // The staged models' boxes, then each model where its list says.
      case 'modelsStage': return text(`MODELS_STAGED ${/for i = 1, (\d+) do/.exec(code)[1]}`);
      case 'modelsPlace': return text(`MODELS_PLACED ${JSON.stringify(JSON.parse(/\[(=*)\[\n([\s\S]*?)\]\1\]/.exec(code)[2]).map((m) => ({ File: m.File, Parent: m.Parent.join('.'), Replaced: m.Replace ? 1 : 0 })))}`);
      case 'codeState': return text(/local SET = "([^"]+)"/.exec(code)?.[1] ?? 'ready');
      // A part before the last stages its modules; the last swaps them in (injectSteps).
      case 'inject': return code.includes('local LAST = false') ? text(`STAGED ${(code.match(/\},\n\{/g) || []).length + 1}`) : text(`OK ${(code.match(/ModuleScript/g) || []).length} Game.PlayTest Game.PlayTest AT {"Server":["ServerScriptService","PlayTest"],"Client":["ReplicatedStorage","PlayTest"]} LOADQ 0`);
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
      // The test's server: every player connected.
      case 'players': return text(String(multi.get(target)?.Clients ?? 8));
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
    rules, activity, router: { forward: () => { throw new Error('the fake forward should be used'); }, ...(allowed ? { playtestMachines: () => allowed() } : {}), ...(clients ? { clients } : {}), ...(overloaded ? { overloaded: (m) => overloaded.includes(m) } : {}) }, ...(now ? { now } : {}), ...(dataDir ? { dataDir } : {}),
    deps: {
      testCopies, playtests, forward, closeStudio, projects, reportDir, ...(exports ? { exports } : {}), ...(models ? { models } : {}), ...(devices ? { devices } : {}),
      // pipeline: the lines the run writes to logs/playtest-pipeline.jsonl ([kind, fields]).
      ...(pipeline ? { pipelineLog: { record: (kind, fields) => { pipeline.push([kind, fields]); }, file: '', flush: async () => {} } } : {}),
      ...(hostFor ? { hostFor } : {}), ...(quietWindow ? { quietWindow } : {}), ...(studioAccount ? { studioAccount } : {}),
      // sessions(target): the play sessions the Studio list shows beside a copy (the wire meter finds its test's Studios there).
      // By default a running test's own server and players, once it was started.
      studios: { list: async () => ({ studios: (sessions ? ['agent:copy1', 'agent:copy2', 'agent:copy3'] : [...multi.keys()]).map((id) => ({ target_studio_id: id, playSessions: (sessions ?? besides)(id) })) }) },
      sleep: async (ms) => { sleeps.push(ms); },
      randomId: (() => { let n = 0; return () => `${ids}${++n}`; })(),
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
  return { feature, activity, rules, calls, checks, touches, syncs, closed, sleeps, reportDir, run, sent, multi };
}

export function oneProject(root, opts) {
  const repo = makeRepo(root, opts);
  const project = { id: 'p1', name: 'Game', projectPath: repo.projectPath };
  return { repo, project, projects: { find: (q) => (q === 'Game' || q === 'p1' ? { project } : { error: `No Rojo project '${q}'.` }), list: () => [{ id: 'p1' }] } };
}
