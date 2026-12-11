// @ts-check
// run_playtest: a game's whole scripted check in one tool call, with no agent
// turns in between. For one game (or "all") it
//   1. takes a test copy: a warm one this game's last run left open, when a
//      fresh copy would be made from the very same place file (its sha256
//      hash, checked after saving the hub's Studios: the place changes in
//      Studio without the repo knowing), else a fresh one through the
//      test-copies feature, named by the run's intent, after waiting its turn
//      in line when the Mac is full;
//   2. writes the game's test harness and its unit modules and suites from
//      the repo on disk into it (harness.js), so the tests are always the
//      files on disk, synced or not;
//   3. runs the unit modules in Edit (one execute_luau call);
//   4. queues for Play (wait_for_playtest), starts Play (start_stop_play),
//      both through the playtests feature, waits for the harness, runs the
//      suites through its Request/Response attributes, reads console errors,
//      records one clip if asked, and stops Play;
//   5. keeps the copy warm for the next run of the game for a while, or
//      closes it, and answers JSON (or, in the background, keeps it for
//      result_of).
// Suites can be spread over up to playtests.scripted.maxCopiesPerRun copies at
// once (one agent's calls in one message run one after another, so this is
// how a batch runs in parallel). Results can be written as a release-check
// report. Recent runs are kept for the dashboard (runs.list(), README.md).
// The game code under test is the copy's (the saved place); only the
// harness and the tests come from disk.
// v2: lib/scripted-playtests.js; server.js:2888-2897, 3345-3346.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fill, textOf, errorText } from '../../core/text.js';
import {
  PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY, PLAYTESTS_SCRIPTED_CANCEL_TEXT,
  PLAYTESTS_SCRIPTED_ALL_MEANS_ONE_PER_REPO, PLAYTESTS_SCRIPTED_BOOT_PROBLEMS_SHOWN, PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS, PLAYTESTS_SCRIPTED_CLOSE_FAILURE_CHARS, PLAYTESTS_SCRIPTED_STRANDED_GIVE_UP_MS, PLAYTESTS_SCRIPTED_STRANDED_RETRY_MS,
  PLAYTESTS_SCRIPTED_COPY_OPEN_WAIT_SECONDS, PLAYTESTS_SCRIPTED_DEFAULT_COPIES, PLAYTESTS_SCRIPTED_DESCRIPTION_HINT, PLAYTESTS_SCRIPTED_ERRORS_FROM_BEFORE_PLAY_SECONDS,
  PLAYTESTS_SCRIPTED_FAILURE_MESSAGE_CHARS, PLAYTESTS_SCRIPTED_INJECT_FAILURE_CHARS, PLAYTESTS_SCRIPTED_INJECT_TIMEOUT_MS, PLAYTESTS_SCRIPTED_LOGS_TIMEOUT_MS,
  PLAYTESTS_SCRIPTED_MAX_ERRORS, PLAYTESTS_SCRIPTED_OPEN_GAP_MS, PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS, PLAYTESTS_SCRIPTED_QUOTE_CHARS,
  PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES, PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS, PLAYTESTS_TRANSIENT_ERROR_PATTERN,
  PLAYTESTS_SCRIPTED_MACHINE_FAULT_PATTERN, PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES, PLAYTESTS_SCRIPTED_PLAY_CRASH_PATTERN, PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES,
  PLAYTESTS_SCRIPTED_COPY_LOST_PATTERN, PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES, PLAYTESTS_SCRIPTED_COPY_LOST_TEXT, PLAYTESTS_SCRIPTED_COPY_LOST_NOT_RUN_TEXT,
  PLAYTESTS_SCRIPTED_ASSET_FAULT_PATTERN, PLAYTESTS_SCRIPTED_ASSET_FAULT_MIN_ERRORS,
  PLAYTESTS_SCRIPTED_READY_CHECK_TIMEOUT_MS, PLAYTESTS_SCRIPTED_QUEUED_END_ON_UPDATE, PLAYTESTS_SCRIPTED_RECENT_RUNS, PLAYTESTS_SCRIPTED_REPORT_DATA_SUBDIR, PLAYTESTS_SCRIPTED_RUNS_FILE, PLAYTESTS_SCRIPTED_UPDATE_TEXT, PLAYTESTS_SCRIPTED_RUN_LABEL, PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS,
  PLAYTESTS_SCRIPTED_SHUTDOWN_WAIT_MS, PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS, PLAYTESTS_SCRIPTED_NOT_RUN_TEXT, PLAYTESTS_SCRIPTED_CLIENTS_NEVER_CONNECTED_TEXT, PLAYTESTS_SCRIPTED_TURN_RETRIES, PLAYTESTS_SCRIPTED_TURN_WAIT_SECONDS,
  PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS, PLAYTESTS_SCRIPTED_UNITS_ON_FIRST_COPY_ONLY, PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY, PLAYTESTS_SCRIPTED_ASSET_AUDIO_PATTERN, PLAYTESTS_SCRIPTED_UNITS_WITH_ALL_SUITES,
  PLAYTESTS_SCRIPTED_ASYNC_DEFAULT, PLAYTESTS_SCRIPTED_COLLECT_TEXT, PLAYTESTS_SCRIPTED_RESULT_OF_WAIT_SECONDS, PLAYTESTS_SCRIPTED_RESULT_OF_PROGRESS_MS,
  PLAYTESTS_SCRIPTED_ESTIMATE_DEFAULT_SECONDS, PLAYTESTS_SCRIPTED_ESTIMATE_SAMPLES, PLAYTESTS_SCRIPTED_WAIT_FOR_ROOM,
  PLAYTESTS_SCRIPTED_WARM_MAX_RUNS, PLAYTESTS_SCRIPTED_WARM_SAME_SNAPSHOT_ONLY,
  PLAYTESTS_SCRIPTED_WARM_HANDOFF, PLAYTESTS_SCRIPTED_WARM_HANDOFF_MAX_PASSED, PLAYTESTS_SCRIPTED_SPLIT_ONLY_INTO_FREE_SLOTS,
  PLAYTESTS_SCRIPTED_OPEN_CHAIN_UNTIL_LAUNCHED, PLAYTESTS_SCRIPTED_PACKED_TEXT, PLAYTESTS_SCRIPTED_ROOM_WAIT_FREES_LAUNCH_TURN, PLAYTESTS_SCRIPTED_ROOM_GONE_TEXT,
  PLAYTESTS_SCRIPTED_CANCEL_WHEN_OWNER_GONE,
  PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_GRACE_MS, PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_POLL_MS,
  PLAYTESTS_SCRIPTED_MULTI_CLIENT_LOG_WAIT_SECONDS, PLAYTESTS_SCRIPTED_WIRE_WAIT_SECONDS,
  PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS, PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS, PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_TRIES,
  PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS, PLAYTESTS_SCRIPTED_MACHINE_RECHECK_MS, PLAYTESTS_SCRIPTED_NO_MACHINE_WAIT_MS,
  PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE, PLAYTESTS_SCRIPTED_NETWORK_LAG_MAX_SECONDS,
} from '../../constants/playtests.js';
import {
  codeInfo, discoverTests, hasHarness, injectSteps, logLuau, mergeReports, playersLuau, multiCleanLuau, multiPollLuau, multiStartLuau, nodeFiles, nodeGit, partition, pollLuau, readyLuau,
  reportMarkdown, requestLuau, round, salvageCases, suiteClients, suiteNames, summarize, unitLuau, unitPollLuau, overridesLuau, SERVER_MODULE, CLIENT_MODULE, RUNNER_MODULE, UNITS_FOLDER, SUITES_FOLDER,
  manualSkippedText, suiteManual, suiteWire, wireLine, wireReadLuau, wireSampleLuau, wireStateLuau,
} from './harness.js';
import { parseOverrides, resolveModule } from './overrides.js';
import { createNetwork, parseNetwork } from './network.js';
import { pickedText, playtestOrder } from '../../core/playtestPick.js';
import { purposeFrom } from '../../core/testCopy.js';
import playtestRules from '../../rules/catalog/playtests.js';
import { parseStopResult } from '../images/recordings.js';
import { sleep as realSleep } from '../../core/sleep.js';
import { TEST_COPIES_ROJO_SYNC } from '../../constants/testCopies.js';

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('../../core/text.js').ToolResult} ToolResult
 * @typedef {import('./harness.js').Files} Files
 * @typedef {import('./harness.js').Git} Git
 * @typedef {import('./harness.js').Tests} Tests
 * @typedef {{id: string, name: string, projectPath: string}} Project
 * @typedef {(name: string, args: Record<string, *>, o?: {timeoutMs?: number}) => Promise<ToolResult>} Forward
 *
 * @typedef {object} Deps  everything Studio- or disk-bound (tests pass fakes); read at call time, so setHooks may fill them later
 * @property {{copies: {open: (args: Record<string, *>, callCtx?: {intent?: string, rawArgs?: Record<string, *>}) => Promise<*>, touch?: (target: string) => void, playChildren?: (target: string) => Promise<{ok: true, pids: number[]}|{ok: false, error: string}>, stopPlayChildren?: (target: string) => Promise<{ok: true, stopped: number[]}|{ok: false, error: string}>}}} [testCopies]
 *   the test-copies feature (required to run); playChildren/stopPlayChildren: a copy's multi-client test Studios
 * @property {{tools: {name: string, handler: (args: Record<string, *>, callCtx?: *) => Promise<ToolResult>}[], playtests?: {play?: {guardedStart?: <T>(fullId: string, start: () => Promise<T>) => Promise<{ok: true, value: T}|{ok: false, error: string}>}, endTurnsOf?: (kind: 'run', id: string) => number}}} [playtests]
 *   the playtests feature: its wait_for_playtest and start_stop_play (required to run), the holds before a Play it does not start (guardedStart), and ending the turns a finished run still holds (endTurnsOf)
 * @property {{list: () => Promise<{studios: {target_studio_id: string, playSessions?: {target_studio_id: string, role: string, playerNumber?: number|null}[]}[]}>}} [studios]
 *   the gateway's Studio list: a metered multi-client test's server and client Studios (the wire meter)
 * @property {(args: {target_studio_id: string}) => Promise<*>} [closeStudio]  close_studio's work (the launch feature's closer.close); answers v2's {ok, ...} or a tool result
 * @property {{find: (q: string) => {project: Project}|{error: string}, list?: () => {id: string}[]}} [projects]  the Rojo projects (required to run)
 * @property {Forward} [forward]   execute_luau and video_capture as the router forwards Studio tools; o.timeoutMs is the call's own limit. Default: ctx.router.forward
 * @property {Files} [files]       the hub's disk (default: node fs)
 * @property {Git} [git]           read-only git for the report (default: execFile git)
 * @property {string} [reportDir]  release-check reports (default: playtests.scripted.reportDir; empty: PLAYTESTS_SCRIPTED_REPORT_DATA_SUBDIR in the data folder)
 * @property {string} [homeDir]
 * @property {(ms: number) => Promise<void>} [sleep]
 * @property {(fn: () => void, ms: number) => *} [every]  a repeating timer (tests' clock); default setInterval, unref'd
 * @property {() => string} [randomId]
 * @property {() => boolean} [updatePending]  an update waits to stop the app (the router's updateHold): runs still waiting for their first copy end (PLAYTESTS_SCRIPTED_QUEUED_END_ON_UPDATE)
 * @property {() => boolean} [updateEndsQueued]  the update waiting ends queued runs (a normal hold, not a drain one: APP_UPDATE_DRAIN); unset: updatePending
 * @property {(machine: string) => {host?: *, problem?: *}} [hostFor]  a machine's OS side (its Studio settings file: network)
 * @property {<T>(machine: string, task: () => Promise<T>, label?: string) => Promise<T>} [quietWindow]  runs task while no
 *   Studio launches on machine (the launcher's; network)
 *
 * @typedef {object} RunGame  one game of a run, as the dashboard lists it
 * @property {string} project
 * @property {boolean} ok
 * @property {string} [untested]
 * @property {{passed: number, failed: number}|null} units
 * @property {{passed: number, failed: number}|null} suites
 * @property {string[]} failures   failing case lines
 * @property {string} [error]
 * @property {string} [asset_warning]  its copy failed to load some of the game's assets (PLAYTESTS_SCRIPTED_ASSET_FAULT_PATTERN)
 *
 * @typedef {{module: string, path: string[], overrides: import('./overrides.js').Override[]}} OverridePlan  run_playtest overrides: the
 *   overrides_module as given, its path from game, and the keys to set (PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY)
 *
 * @typedef {object} TestRun  GET /api/playtests testRuns[]
 * @property {string} id
 * @property {string} label            the run's label (its copies' purpose)
 * @property {string} project          the project asked for, or 'all'
 * @property {'running'|'passed'|'failed'|'untested'} state
 * @property {string} startedAt        ISO
 * @property {string|null} finishedAt  ISO
 * @property {number|null} seconds
 * @property {string|null} intent      the call's intent
 * @property {string[]} copies         target_studio_ids of the copies it opened
 * @property {RunGame[]} games
 * @property {{markdown: string, json: string}|null} report
 * @property {{key: string, old?: *, new: *}[]} [overrides]  run_playtest overrides, set in its copies only (old once a copy applied them)
 * @property {{incomingReplicationLag: number}} [network]  run_playtest network: the delay its copies played under
 *
 * @typedef {object} Group  one copy's share of a running run, as result_of shows it
 * @property {'queued'|'opening'|'running'|'done'} phase
 * @property {string} doing     its latest progress line
 * @property {string|null} target
 * @property {string[]} suites
 * @property {number|null} room   its place in the test copies' line for room on its machine, while it waits there
 * @property {{passed: number, failed: number}} [tally]  cases passed and failed so far (a waiting result_of's progress)
 *
 * @typedef {object} RunCallCtx  a run's context, handed down from the call that started it
 * @property {string} [intent]
 * @property {Record<string, *>} [rawArgs]
 * @property {string} [session]
 * @property {string} [runId]  the run's id: the line's decisions name it, so their order can be followed run by run
 * @property {(text: string) => void} [progress]  the run's progress line (the caller's keep-alive while anyone waits on it)
 * @property {(text: string) => void} [push]  a line sent on the caller's stream at once (result_of's progress, PLAYTESTS_SCRIPTED_RESULT_OF_PROGRESS_MS)
 * @property {AbortSignal} [signal]  aborted when the caller cancels its call (notifications/cancelled): a waiting result_of stops waiting
 * @property {() => boolean} [started]  the run has a copy (it no longer ends for an update)
 * @property {() => void} [placed]      a copy's share is queued or opening: an async call may answer now
 * @property {Group[]} [groups]
 *
 * @typedef {object} Live  a running run's state, in memory only
 * @property {Promise<{value: Record<string, *>, isError: boolean}>} done
 * @property {boolean} finished
 * @property {boolean} detached          its starting call answered already (async): the update waits for it by name
 * @property {Set<(text: string) => void>} sinks  the keep-alives of calls waiting on it
 * @property {Group[]} groups
 * @property {string} doing
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND; // not-a-rule: unit
const REQUEST_ID_BYTES = 4; // not-a-rule: request id length, protocol only
const pad = (/** @type {number} */ n) => String(n).padStart(2, '0'); // not-a-rule: two-digit date parts

/** A tool's answer as a value: v2's {ok, ...} objects pass through; a tool result is parsed. @param {*} r */
function valueOf(r) {
  if (!r || !Array.isArray(r.content)) return r ?? null;
  if (r.structuredContent) return r.structuredContent;
  try { return JSON.parse(textOf(r)); } catch { return null; }
}

/** @param {*} r */
const errorOf = (r) => (r?.content ? Boolean(r.isError) : r?.ok === false);

/**
 * @param {{rules: Registry, activity: Activity, router: *, machines?: *, dataDir?: string, now?: () => number, deps?: Deps}} ctx
 */
export function createFeature(ctx) {
  const { activity, router } = ctx;
  /** @type {Deps} */
  const deps = { ...(ctx.deps ?? {}) };
  const now = ctx.now ?? Date.now;
  const sleep = deps.sleep ?? realSleep;
  const files = deps.files ?? nodeFiles;
  const git = deps.git ?? nodeGit;
  const randomId = deps.randomId ?? (() => crypto.randomBytes(REQUEST_ID_BYTES).toString('hex'));

  // Release-check reports: playtests.scripted.reportDir (~ = the home folder), else release-checks in the data folder.
  const reportDir = () => {
    if (deps.reportDir) return deps.reportDir;
    const set = String(ctx.rules.get('playtests.scripted.reportDir') ?? '').trim();
    if (set) return set.replace(/^~(?=[\\/]|$)/, deps.homeDir ?? os.homedir());
    return path.join(ctx.dataDir ?? os.tmpdir(), PLAYTESTS_SCRIPTED_REPORT_DATA_SUBDIR);
  };

  /** @param {keyof Deps} name */
  const need = (name) => {
    const d = deps[name];
    if (!d) throw new Error(`run_playtest is not wired: the gateway gave it no ${name}`);
    return /** @type {*} */ (d);
  };
  /** @type {Forward} */
  const forward = (name, args, o) => (deps.forward ? deps.forward(name, args, o) : router.forward(name, args, o));
  /**
   * A playtests-feature tool, run as the router runs it.
   * @param {string} name @param {Record<string, *>} args @param {{turnOwner?: {kind: 'run', id: string}}} [extra] turnOwner: the run, so its turns end with it (PLAYTESTS_RUN_END_ENDS_TURN)
   */
  const playtestTool = async (name, args, extra = {}) => {
    const tool = need('playtests').tools.find((/** @type {{name: string}} */ t) => t.name === name);
    if (!tool) throw new Error(`run_playtest is not wired: the playtests feature has no ${name}`);
    return /** @type {ToolResult} */ (await tool.handler(args, { ...extra, forward: (/** @type {string} */ n, /** @type {Record<string, *>} */ a) => forward(n, a) }));
  };
  /** @param {ToolResult} result */
  const answer = (result) => ({ result, text: textOf(result), isError: Boolean(result?.isError) });
  /** Studio's own "still starting or settling" errors (PLAYTESTS_TRANSIENT_ERROR_PATTERN). */
  const TRANSIENT_ERROR = new RegExp(PLAYTESTS_TRANSIENT_ERROR_PATTERN, 'i');
  /** The copy's machine could not run a playtest at all (PLAYTESTS_SCRIPTED_MACHINE_FAULT_PATTERN). */
  const MACHINE_FAULT = new RegExp(PLAYTESTS_SCRIPTED_MACHINE_FAULT_PATTERN, 'i');
  /** The copy's Studio went away mid-call (PLAYTESTS_SCRIPTED_PLAY_CRASH_PATTERN): as Play starts, Studio crashed. */
  const PLAY_CRASH = new RegExp(PLAYTESTS_SCRIPTED_PLAY_CRASH_PATTERN, 'i');
  /** An error that says the copy's Studio went away in Play (runInCopy marks the share for PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES). @param {string} message */
  const playCrashError = (message) => Object.assign(new Error(message), { playCrash: true });
  /** The copy stopped answering or its machine dropped (PLAYTESTS_SCRIPTED_COPY_LOST_PATTERN): its unanswered suites go back in line (runShare). */
  const COPY_LOST = new RegExp(PLAYTESTS_SCRIPTED_COPY_LOST_PATTERN, 'i');
  /**
   * An error that says the copy stopped answering mid-session, with what the session's suites answered before it.
   * @param {string} message @param {Record<string, *>[]} results the answered suites' results @param {string[]} answered their names
   */
  const copyLostError = (message, results, answered) => Object.assign(new Error(message), { copyLost: true, partial: results.length ? mergeReports(results) : null, answered });
  /** @param {string} name @param {Record<string, *>} args @param {{turnOwner?: {kind: 'run', id: string}}} [extra] */
  const callPlay = async (name, args, extra) => answer(await playtestTool(name, args, extra));
  /** @param {string} name @param {Record<string, *>} args */
  const call = async (name, args) => answer(await forward(name, args));
  /** @param {string} target @param {string} code @param {'Edit'|'Server'|'Client'} datamodel @param {number} timeoutMs */
  const luau = async (target, code, datamodel, timeoutMs) => {
    // The run's own calls are use of its copy: the test copies' idle sweep (testCopies.idleCloseMinutes) closed a
    // multi-client copy mid-run, "unused for 10 min", while its polls went on, as nothing held Play there (2026-12-06).
    const touch = () => deps.testCopies?.copies?.touch?.(target);
    touch();
    try { return answer(await forward('execute_luau', { target_studio_id: target, code, datamodel_type: datamodel }, { timeoutMs })); } finally { touch(); }
  };
  /**
   * Writes the harness and tests into a copy, in as many parts as the device link needs (injectSteps,
   * PLAYTESTS_SCRIPTED_INJECT_STAGING_SERVICE). Answers the last part's answer (OK ...), or the first that failed, its
   * text saying which part; tooBig: a module bigger than a part (never sent; another copy would fail the same).
   * @param {string} target @param {Tests} tests @param {(text: string) => void} [say]
   * @returns {Promise<{text: string, isError: boolean, tooBig?: boolean}>}
   */
  async function writeTests(target, tests, say = () => {}) {
    /** @type {string[]} */
    let parts;
    try { parts = injectSteps(tests); } catch (e) { return { text: e instanceof Error ? e.message : String(e), isError: true, tooBig: true }; }
    if (parts.length > 1) say(`writing the tests into ${target} in ${parts.length} parts`);
    /** @type {{text: string, isError: boolean}} */
    let answer = { text: '', isError: true };
    for (const [i, code] of parts.entries()) {
      answer = await luau(target, code, 'Edit', PLAYTESTS_SCRIPTED_INJECT_TIMEOUT_MS);
      const last = i === parts.length - 1;
      if (answer.isError || !(last ? /^OK / : /^STAGED /).test(answer.text)) {
        return parts.length > 1 ? { ...answer, isError: true, text: `part ${i + 1} of ${parts.length}: ${answer.text}` } : answer;
      }
    }
    return answer;
  }

  // run_playtest network (PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE): the delay in the run's copies, never in the
  // machine's Studio settings; what a stopped gateway left is put back as machines connect (machinesChanged).
  const network = createNetwork({
    activity,
    hostFor: (machine) => (deps.hostFor ? deps.hostFor(machine) : { problem: 'this gateway gives run_playtest no access to its machines' }),
    quietWindow: (machine, task, label) => (deps.quietWindow ? deps.quietWindow(machine, task, label) : task()),
    luau: (target, code, datamodel, timeoutMs) => luau(target, code, datamodel, timeoutMs),
    ...(ctx.dataDir ? { dataDir: ctx.dataDir } : {}),
  });
  /**
   * A unit run's answer that is not a whole report: its failing cases when they can still be read (an answer cut at
   * execute_luau's limit), each named, plus one (run) case saying why the report could not be read and how long it was.
   * @param {string} text
   */
  const unreadableUnits = (text) => {
    const suite = `(${UNITS_FOLDER.toLowerCase()})`;
    // Not a report at all (a Luau error, say): the text itself is the reason.
    if (!/^\s*\{/.test(text)) return { Ok: false, Cases: [{ Suite: suite, Case: '(run)', Status: 'fail', Message: text.slice(0, PLAYTESTS_SCRIPTED_FAILURE_MESSAGE_CHARS) }] };
    const found = salvageCases(text);
    const what = found.length ? 'the cases that did not pass, as far as it got, are listed' : 'no case that did not pass is in the part that came back';
    const message = `the unit report could not be read: its ${text.length}-character answer was cut short (execute_luau cuts long answers) or is not JSON; ${what}`;
    return { Ok: false, Cases: [...found, { Suite: suite, Case: '(run)', Status: 'fail', Message: message }] };
  };
  /** @param {string} target */
  const machineOf = (target) => target.slice(0, Math.max(0, target.indexOf(':')));
  /**
   * Sets the run's overrides in this copy's settings module (PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY) and answers each
   * key's old and new value, a Decision; throws when one does not resolve. A transient Studio error sends it again (it
   * wraps the module only once), as runUnits does.
   * @param {string} target @param {OverridePlan} plan @param {string} label @param {RunCallCtx} callCtx
   * @returns {Promise<{key: string, old: *, new: *}[]>}
   */
  async function applyOverrides(target, plan, label, callCtx) {
    for (let hiccups = 0; ; hiccups++) {
      halt(callCtx);
      const ran = await luau(target, overridesLuau(plan.path, plan.overrides), 'Edit', PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS);
      if (ran.isError && TRANSIENT_ERROR.test(ran.text) && hiccups < PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES) {
        activity.decide({
          constant: 'playtests.PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES', action: 'other', machine: machineOf(target), studio: target,
          summary: `${label}: the Edit datamodel did not answer the overrides (${ran.text.split('\n')[0].slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}); sending them again in ${Math.round(PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS / SECOND)} s (${hiccups + 1} of at most ${PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES})`,
          detail: { step: 'overrides', hiccups: hiccups + 1 },
        });
        await sleep(PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS);
        continue;
      }
      /** @type {{Key: string, Old?: *, OldText?: string}[]|null} */
      let rows = null;
      if (!ran.isError && ran.text.startsWith('OVERRIDES ')) { try { rows = JSON.parse(ran.text.slice('OVERRIDES '.length)); } catch { /* not an answer */ } }
      if (!Array.isArray(rows)) throw new Error(`the overrides could not be set in ${plan.module}: ${ran.text.replace(/^OVERRIDES_ERROR /, '').slice(0, PLAYTESTS_SCRIPTED_INJECT_FAILURE_CHARS)}`);
      const applied = plan.overrides.map((o) => {
        const row = /** @type {{Key: string, Old?: *, OldText?: string}[]} */ (rows).find((r) => r.Key === o.key);
        return { key: o.key, old: row && 'Old' in row ? row.Old : (row?.OldText ?? null), new: o.value };
      });
      const shown = (/** @type {*} */ v) => JSON.stringify(v).slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS);
      activity.decide({
        constant: 'playtests.PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY', action: 'other', machine: machineOf(target), studio: target,
        summary: `${label}: ${plan.module} set in ${target} for this run only: ${applied.map((a) => `${a.key} ${shown(a.old)} -> ${shown(a.new)}`).join(', ')}`,
        detail: { module: plan.module, path: plan.path.join('.'), applied },
      });
      return applied;
    }
  }
  /**
   * Runs the unit modules in Edit and answers their report (PLAYTESTS_SCRIPTED_UNITS_BOX_PREFIX): one short call starts
   * them in a thread of their own, then polls read the report, within PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS. A start or
   * poll that fails with a transient Studio error is tried again after PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS, up to
   * PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES in a row, each a Decision. A start whose answer was lost is followed by a
   * poll, and sent again only when the poll finds no run under its id: the units never run twice.
   * @param {string} target @param {string|null|undefined} filter @param {string} label @param {RunCallCtx} callCtx
   * @returns {Promise<Record<string, *>>}
   */
  async function runUnits(target, filter, label, callCtx) {
    const id = `ru_${randomId()}`;
    const deadline = now() + PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS;
    /** @type {'start'|'poll'} */
    let step = 'start';
    let hiccups = 0;
    for (;;) {
      halt(callCtx);
      if (now() >= deadline) return unreadableUnits(`the unit tests gave no report within ${Math.round(PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS / SECOND)} s`);
      const ran = step === 'start'
        ? await luau(target, unitLuau(id, filter), 'Edit', PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS)
        : await luau(target, unitPollLuau(id), 'Edit', PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS);
      const text = ran.text;
      // Studio lost the call's answer, or the Edit datamodel was briefly unreachable: ask again, never run twice.
      const lost = ran.isError && TRANSIENT_ERROR.test(text);
      const restart = !ran.isError && step === 'poll' && text === 'UNITS_NOT_STARTED';
      if (lost || restart) {
        if (hiccups >= PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES) return unreadableUnits(lost ? text : 'the unit tests did not start in the copy');
        hiccups++;
        const why = lost ? `the Edit datamodel did not answer the unit ${step === 'start' ? 'start' : 'poll'} (${text.split('\n')[0].slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)})` : 'the unit tests had not started';
        // A lost start may have started them: a poll finds out. No run under the id: start it (again).
        const next = lost && step === 'start' ? 'checking whether they started' : restart ? 'starting them again' : 'asking again';
        activity.decide({
          constant: 'playtests.PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES', action: 'other', machine: machineOf(target), studio: target,
          summary: `${label}: ${why}; ${next} in ${Math.round(PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS / SECOND)} s (${hiccups} of at most ${PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES})`,
          detail: { step, hiccups, id },
        });
        step = restart ? 'start' : 'poll';
        await sleep(PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS);
        continue;
      }
      if (ran.isError) return unreadableUnits(text);
      if (step === 'start') { if (text !== 'STARTED') return unreadableUnits(text); step = 'poll'; hiccups = 0; continue; }
      if (text === 'UNITS_PENDING') { hiccups = 0; continue; }
      if (text.startsWith('UNITS_ERROR ')) return unreadableUnits(text.slice('UNITS_ERROR '.length));
      let report = null;
      try { report = JSON.parse(text); } catch { /* not a report */ }
      return report || unreadableUnits(text);
    }
  }
  /**
   * Waits for promise, at most ms, or until signal aborts. deps.sleep (tests' clock) when given, else a timer that never holds the process open.
   * @template T @param {Promise<T>} promise @param {number} ms @param {AbortSignal} [signal] @returns {Promise<T|undefined>}
   */
  const waitAtMost = async (promise, ms, signal) => {
    if (signal) {
      if (signal.aborted) return undefined;
      /** @type {() => void} */
      let off = () => {};
      const aborted = new Promise((resolve) => { const on = () => resolve(undefined); signal.addEventListener('abort', on, { once: true }); off = () => signal.removeEventListener('abort', on); });
      try { return await Promise.race([waitAtMost(promise, ms), aborted]); } finally { off(); }
    }
    if (deps.sleep) return Promise.race([promise, deps.sleep(ms).then(() => undefined)]);
    /** @type {NodeJS.Timeout|undefined} */
    let timer;
    try {
      return await Promise.race([promise, new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), ms); timer.unref?.(); })]);
    } finally { clearTimeout(timer); }
  };

  // ------------------------------------------------------------ copies at once

  // Slots are per machine (testCopies.maxPerMachine, "Test copies at once", on each machine with "Playtests here" on,
  // less the copies others opened there): a copy's slot, and every slot of a multi-client copy, is on the machine its copy opens on.
  /** @type {Map<string, number>} scripted copy slots in use per machine (copies opening, running or kept warm) */
  const busy = new Map();
  /** The most copies one run spreads over ("Copies per run", playtests.scripted.maxCopiesPerRun). */
  const maxCopies = () => wholeRule('playtests.scripted.maxCopiesPerRun');
  /** The most players in a multiplayer test ("Players in a multiplayer test", playtests.scripted.maxClients). */
  const maxClients = () => wholeRule('playtests.scripted.maxClients');
  /** A whole-number setting, or its catalog default when it is unset or unreadable. @param {string} id */
  function wholeRule(id) {
    const n = Number(ctx.rules.get(id));
    return Number.isInteger(n) && n > 0 ? n : Number(playtestRules.find((r) => r.id === id)?.default);
  }
  /** Slots in use on every machine. */
  const runningNow = () => [...busy.values()].reduce((a, b) => a + b, 0);
  /** Slots in use on one machine. @param {string} machine */
  const busyOn = (machine) => busy.get(machine) ?? 0;
  /** @param {string} machine @param {number} n */
  const take = (machine, n) => { busy.set(machine, busyOn(machine) + n); };
  /**
   * The machines a scripted copy may go to now, with their slots: "Playtests here" on, enabled, connected, signed in,
   * open_test_copy on (testCopies' playtestMachines). A machine's slots are its "Test copies at once"
   * (testCopies.maxPerMachine, the one cap for every copy there) less the copies agents opened there with open_test_copy
   * (with their server and players), so the two never add up past it. Without that list (a gateway without the test
   * copies feature's machine list), one pool of maxCopies() slots, machine ''.
   * @returns {{id: string, slots: number}[]}
   */
  function machinesNow() {
    const copies = deps.testCopies?.copies;
    const listed = copies?.playtestMachines?.();
    if (!listed) return [{ id: '', slots: maxCopies() }];
    return listed.map((id) => {
      const set = Number(ctx.rules.get('testCopies.maxPerMachine', { machine: id }));
      const cap = Number.isInteger(set) && set > 0 ? set : maxCopies();
      const others = Number(copies?.openCount?.(id, { others: true }) ?? 0) || 0;
      return { id, slots: Math.max(0, cap - others) };
    });
  }
  /** Slots on every machine there is now. */
  const slotsNow = () => machinesNow().reduce((a, m) => a + m.slots, 0);
  /** Warm copies kept on a machine (their slots free up for someone waiting there). @param {string} machine */
  const warmOn = (machine) => warm.filter((w) => w.machine === machine).length;
  /**
   * Where a copy needing weight slots goes now, or null: with a Playtest order set (playtests.order), the first machine
   * in it with that many slots free (fill in order: the next one only once it is full); without one, the machine with
   * the most slots free (spread evenly).
   * @param {number} weight @param {{id: string, slots: number}[]} machines
   */
  function pickFor(weight, machines) {
    const order = /** @type {string[]} */ (ctx.rules.get('playtests.order') ?? []);
    const at = playtestOrder(ctx.rules);
    let best = null;
    let bestKey = Infinity;
    for (const m of machines) {
      const free = m.slots - busyOn(m.id);
      if (free < weight) continue;
      // Lower is better: the place in the order, else fewer free slots loses.
      const key = order.length ? at(m.id) : -free;
      if (key < bestKey) { best = m.id; bestKey = key; }
    }
    return best;
  }
  /**
   * With a Playtest order set, each pick is a Decision: "picked home (priority 1, 2 of 4 free)" (before it takes them).
   * @param {string} label @param {string} machine @param {{id: string, slots: number}[]} machines
   */
  function pickedDecision(label, machine, machines) {
    const order = /** @type {string[]} */ (ctx.rules.get('playtests.order') ?? []);
    const m = machines.find((x) => x.id === machine);
    if (!order.length || !m) return;
    const free = m.slots - busyOn(machine);
    activity.decide({ rule: 'playtests.order', action: 'other', machine, summary: `${label}: ${pickedText(machine, order, free, m.slots)}`, detail: { label, machine, order, free, slots: m.slots } });
  }
  /**
   * A share may go to this machine: not one that already failed it (runShare's avoid), unless every machine there is
   * now did (then any, as before). @param {Set<string>|undefined} avoid @param {string} id @param {{id: string}[]} machines
   */
  const allows = (avoid, id, machines) => !avoid?.size || !avoid.has(id) || machines.every((m) => avoid.has(m.id));
  /** The machines a share may go to (allows). @param {Set<string>|undefined} avoid @param {{id: string, slots: number}[]} machines */
  const usableFor = (avoid, machines) => (avoid?.size ? machines.filter((m) => allows(avoid, m.id, machines)) : machines);

  // ------------------------------------------------------------ assets a copy failed to load
  // PLAYTESTS_SCRIPTED_ASSET_FAULT_PATTERN: what a copy's Play logged failing to load is reported on the run, never held
  // against its machine: a machine takes copies whatever its copies failed to load (the user 2026-12-07).
  const ASSET_FAULT = new RegExp(PLAYTESTS_SCRIPTED_ASSET_FAULT_PATTERN, 'i');
  const ASSET_AUDIO = new RegExp(PLAYTESTS_SCRIPTED_ASSET_AUDIO_PATTERN, 'i');
  /**
   * Which asset a failure line is about: its asset id, else the instance it names (TexturePack lines), else the line
   * without its side, so one asset failing on both sides counts once.
   * @param {string} line
   */
  const assetKey = (line) => /(?:rbxassetid:\/\/|[?&]id=|Asset\s+)(\d+)/i.exec(line)?.[1]
    ?? /\bin\s+(\S+?)\.?\s*(?:\(\d+\))?$/.exec(line)?.[1]
    ?? line.replace(/^(Server|Client[^:]*):\s*/, '');
  /**
   * What a copy's Play failed to load, for its run's answer: an asset_warning for other assets and an audio_warning for
   * sounds (PLAYTESTS_SCRIPTED_ASSET_AUDIO_PATTERN), each once PLAYTESTS_SCRIPTED_ASSET_FAULT_MIN_ERRORS different ones failed.
   * @param {Project} project @param {string|null} machine @param {string[]} errors
   * @returns {{asset: string|null, audio: string|null}}
   */
  function reportAssetLoads(project, machine, errors) {
    const matched = errors.filter((e) => ASSET_FAULT.test(e));
    const where = machine ? ` on '${machine}'` : '';
    /** @param {string[]} lines @param {string} what @param {string} tail */
    const say = (lines, what, tail) => {
      const n = new Set(lines.map(assetKey)).size;
      return n >= PLAYTESTS_SCRIPTED_ASSET_FAULT_MIN_ERRORS ? `${n} of ${project.name}'s ${what} did not load in this copy${where} (${lines[0].slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}): ${tail}` : null;
    };
    return {
      asset: say(matched.filter((e) => !ASSET_AUDIO.test(e)), 'assets', 'checks that need them may be off (Studio there may be signed in as an account without access to them)'),
      audio: say(matched.filter((e) => ASSET_AUDIO.test(e)), 'sounds', 'checks that need them may be off; private audio fails in an unpublished copy on every machine'),
    };
  }
  /** Each machine's slots in use, for texts: "agent 3 of 3, home-pc 1 of 2". */
  const slotsText = () => machinesNow().map((m) => `${m.id ? `${m.id} ` : ''}${busyOn(m.id)} of ${m.slots}`).join(', ');
  /** @type {number|null} since when no machine could take a scripted copy (PLAYTESTS_SCRIPTED_NO_MACHINE_WAIT_MS) */
  let noMachineSince = null;
  /** @type {NodeJS.Timeout|null} looks again while runs wait: a machine may join, come back or have its setting changed */
  let recheck = null;
  let lastOpenAt = 0;
  /** @type {Promise<unknown>} */
  let openChain = Promise.resolve();
  /** @type {Set<string>} copies open right now, for stop() */
  const openCopies = new Set();

  // ------------------------------------------------------------ the line for a copy
  // One line, first come first served, in three parts, front to back:
  //   1. waiting for room on the Mac (test copies' own line, which open_test_copy shares): copies.waitingForRoom();
  //   2. waiting for the open chain (one scripted launch at a time, PLAYTESTS_SCRIPTED_OPEN_GAP_MS apart): openQueue;
  //   3. waiting for a scripted copy slot (testCopies.maxPerMachine): slotQueue.
  // A slot that frees passes straight to the first in slotQueue, so nobody arriving later takes it. A copy a run is
  // done with may go, slot and all, to the first in slotQueue running the same game (PLAYTESTS_SCRIPTED_WARM_HANDOFF).

  /**
   * @typedef {object} SlotWaiter
   * @property {Group} group
   * @property {string} label
   * @property {string} project   its game's project id (hand-offs)
   * @property {string} setup     its emulated device (setupOf)
   * @property {number} weight    slots it needs at once (a multi-client copy: its server and players, clients + 1; else 1)
   * @property {number} passed    hand-offs that went to someone behind it (PLAYTESTS_SCRIPTED_WARM_HANDOFF_MAX_PASSED)
   * @property {number} backfilled  runs let ahead of it into free slots while it waits for its weight (PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS)
   * @property {Set<string>} [avoid]  machines that could not run it before (runShare, PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES)
   * @property {() => boolean} queued
   * @property {(got: Slot) => void} resolve
   * @property {(e: Error) => void} reject
   * @property {() => void} moved
   */
  /**
   * @typedef {object} Slot  what a run gets from the line
   * @property {string|null} machine  where its slots are ('' in one pool; null: no machine can take a copy, open() says why)
   * @property {Warm|null} warm      a copy another run of the same game handed on, its slot with it
   * @property {number} weight       slots it holds there
   */
  /** @type {SlotWaiter[]} */
  const slotQueue = [];
  /** @type {{group: Group, moved: () => void}[]} groups waiting for their turn to open (openChain) */
  const openQueue = [];
  /** @type {number[]} how long each recent copy held its slot (ms), newest last, for the wait estimate */
  const holds = [];

  const roomWaiting = () => /** @type {number} */ (deps.testCopies?.copies?.waitingForRoom?.() ?? 0);
  /** Runs their owner cancelled (PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY), by run id: each copy's share ends at its next step. @type {Set<string>} */
  const cancelled = new Set();
  /** Why this run's share must stop now (its owner cancelled it), or null. @param {RunCallCtx} callCtx */
  const cancelledWhy = (callCtx) => (callCtx.runId && cancelled.has(callCtx.runId) ? PLAYTESTS_SCRIPTED_CANCEL_TEXT : null);
  /** Throws once the run is cancelled. @param {RunCallCtx} callCtx */
  const halt = (callCtx) => { const why = cancelledWhy(callCtx); if (why) throw new Error(why); };
  /** The update waiting ends queued runs: a normal hold, not a drain one (APP_UPDATE_DRAIN). */
  const endsQueued = () => Boolean(deps.updateEndsQueued ? deps.updateEndsQueued() : deps.updatePending?.());
  /** A queued group's place in the whole line (1 = next), or null when it is not waiting. @param {Group} group */
  function positionOf(group) {
    if (group.phase !== 'queued') return null;
    if (group.room) return group.room;
    const o = openQueue.findIndex((w) => w.group === group);
    if (o >= 0) return roomWaiting() + o + 1;
    const s = slotQueue.findIndex((w) => w.group === group);
    if (s >= 0) return roomWaiting() + openQueue.length + s + 1;
    return null;
  }
  /** About how long the one at this place waits (s): whole rounds of every machine's slots, each as long as recent copies held their slot. @param {number} position */
  function estimateSeconds(position) {
    const recentHolds = holds.length ? holds.reduce((a, b) => a + b, 0) / holds.length / SECOND : PLAYTESTS_SCRIPTED_ESTIMATE_DEFAULT_SECONDS;
    return Math.round(Math.ceil(position / Math.max(1, slotsNow())) * recentHolds);
  }
  /** The progress line for a queued group. @param {Group} group */
  function lineText(group) {
    const position = positionOf(group);
    if (position === null) return 'waiting for a copy';
    const minutes = Math.max(1, Math.round(estimateSeconds(position) / 60)); // not-a-rule: seconds to minutes
    return `waiting in line for a test copy: ${position === 1 ? 'next' : `${position - 1} ahead`}, about ${minutes} min`;
  }
  /** Everyone still in line hears their new place. */
  const moved = () => { for (const w of [...openQueue, ...slotQueue]) w.moved(); };
  /** Some machine has Playtests here on (down or not): without one, nothing will ever take a copy. */
  const anyAllowed = () => (typeof router?.playtestMachines === 'function' ? router.playtestMachines().length > 0 : true);
  /** Looks at the line again in a while (PLAYTESTS_SCRIPTED_MACHINE_RECHECK_MS) while anyone waits in it. */
  function armRecheck() {
    if (recheck || stopping) return;
    recheck = setTimeout(() => { recheck = null; if (admit()) moved(); }, PLAYTESTS_SCRIPTED_MACHINE_RECHECK_MS);
    recheck.unref?.();
  }

  /**
   * Takes scripted copy slots on one machine, waiting in line for them (testCopies.maxPerMachine per machine). Answers
   * the machine and the slots held there, with the copy another run of the same game handed on, its slot with it
   * (PLAYTESTS_SCRIPTED_WARM_HANDOFF), or warm null for a fresh copy there.
   * @param {string} label @param {() => boolean} queued the run has no copy yet (it may end for an update) @param {Group} group @param {() => void} onMove
   * @param {string} project the game's project id @param {string} setup its emulated device (setupOf)
   * @param {number} [weight] slots needed at once on one machine (a multi-client copy: clients + 1)
   * @param {boolean} [front] it waited its turn once already (PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES): it goes first in line
   * @param {Set<string>} [avoid] machines that could not run it before (runShare): another one takes it while there is one
   * @returns {Promise<Slot>}
   */
  async function takeSlot(label, queued, group, onMove, project, setup, weight = 1, front = false, avoid = undefined) {
    if (!slotQueue.length) {
      const machines = machinesNow();
      // Playtests here off everywhere: straight on to open(), which refuses and says so.
      if (!machines.length && !anyAllowed()) return { machine: null, warm: null, weight: 0 };
      const w = Math.min(weight, Math.max(0, ...machines.map((m) => m.slots)));
      // Every machine's slots taken by Studios run_playtest does not hold: it waits in line (w 0 would take none).
      const m = machines.length && w > 0 ? pickFor(w, usableFor(avoid, machines)) : null;
      if (m !== null) { pickedDecision(label, m, machines); take(m, w); return { machine: m, warm: null, weight: w }; }
    }
    if (PLAYTESTS_SCRIPTED_QUEUED_END_ON_UPDATE && queued() && endsQueued()) endForUpdate(label);
    const needs = weight > 1 ? `${weight} copy slots on one machine (a server and its players count as copies)` : 'a copy slot';
    const taken = slotsText();
    activity.decide({
      rule: weight > 1 ? 'playtests.scripted.maxClients' : 'testCopies.maxPerMachine', action: 'hold',
      summary: `${label} waits in line for ${needs}: ${taken ? `${taken} scripted copy slots are taken` : 'no machine with Playtests here on can take a copy now'}, and ${front ? 0 : slotQueue.length} ${!front && slotQueue.length === 1 ? 'run waits' : 'runs wait'} ahead${front ? ' (it goes first: its last copy was on a machine that could not run it)' : ''}`,
      detail: { running: runningNow(), slots: Object.fromEntries(busy), label, ahead: front ? 0 : slotQueue.length, weight },
    });
    return new Promise((resolve, reject) => {
      if (!slotQueue.length) noMachineSince = null;
      const waiter = { group, label, project, setup, weight, passed: 0, backfilled: 0, avoid, queued, resolve, reject, moved: onMove };
      if (front) slotQueue.unshift(waiter); else slotQueue.push(waiter);
      onMove();
      // A multi-client run at the front may let this one into a free slot (PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS);
      // a machine may have room the line has not looked at yet; warm copies give up their slots for it.
      if (admit()) moved();
    });
  }
  /** Gives back n slots on a machine: the first in line takes them once its whole weight fits there (first come, first served). @param {string|null} machine @param {number} [n] */
  function giveSlot(machine, n = 1) {
    if (machine !== null && n > 0) {
      const left = busyOn(machine) - n;
      if (left > 0) busy.set(machine, left); else busy.delete(machine);
    }
    admit();
    moved();
  }
  /**
   * Lets the first in line in while its weight fits on some machine (the one with the most slots free); while it fits
   * nowhere, warm copies on the machine closest to fitting it give up their slots for it, and a bounded number of runs
   * behind it needing one slot take slots that would sit free (backfill). A machine whose slots could never hold the
   * first in line takes runs behind it freely: that takes nothing from it.
   * @returns {boolean} anyone was let in
   */
  function admit() {
    // Nobody waits: a later wait for a machine starts its own clock.
    if (!slotQueue.length) { noMachineSince = null; return false; }
    const machines = machinesNow();
    let any = false;
    if (!machines.length) {
      // No machine can take a copy now (down, signed out, open_test_copy off): wait for one to come (back), then each
      // goes on to open its copy, which refuses with the reason (PLAYTESTS_SCRIPTED_NO_MACHINE_WAIT_MS).
      noMachineSince ??= now();
      if (anyAllowed() && now() - noMachineSince < PLAYTESTS_SCRIPTED_NO_MACHINE_WAIT_MS) { armRecheck(); return false; }
      const gone = slotQueue.splice(0);
      activity.decide({
        constant: 'playtests.PLAYTESTS_SCRIPTED_NO_MACHINE_WAIT_MS', action: 'other',
        summary: `${gone.length} ${gone.length === 1 ? 'run' : 'runs'} in line went on to open a copy with no machine able to take one for ${Math.round((now() - noMachineSince) / SECOND)} s: each is told why`,
        detail: { runs: gone.map((w) => w.label) },
      });
      noMachineSince = null;
      for (const w of gone) w.resolve({ machine: null, warm: null, weight: 0 });
      return true;
    }
    noMachineSince = null;
    const most = Math.max(...machines.map((m) => m.slots));
    // No machine has a slot left for run_playtest (Studios it does not hold take them all): everyone waits in line,
    // looked at again while they wait, as with a machine down. Nobody is let in with no slot to hold.
    if (most <= 0) { armRecheck(); return false; }
    while (slotQueue.length) {
      const w = Math.min(slotQueue[0].weight, most);
      const m = pickFor(w, usableFor(slotQueue[0].avoid, machines));
      if (m === null) break;
      const next = /** @type {SlotWaiter} */ (slotQueue.shift());
      pickedDecision(next.label, m, machines);
      take(m, w);
      next.resolve({ machine: m, warm: null, weight: w });
      any = true;
    }
    const head = slotQueue[0];
    if (!head) return any;
    const w = Math.min(head.weight, most);
    // PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS: only slots that would sit free, not ones warm copies are giving up for it.
    while (w > 1) {
      const i = slotQueue.findIndex((x) => x.weight === 1);
      if (i < 0) break;
      const open = machines.filter((m) => busyOn(m.id) < m.slots && allows(slotQueue[i].avoid, m.id, machines));
      const never = open.find((m) => m.slots < w);
      const bounded = head.backfilled < PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS ? open.find((m) => busyOn(m.id) - warmOn(m.id) + w > m.slots) : undefined;
      const m = never ?? bounded;
      if (!m) break;
      const [next] = slotQueue.splice(i, 1);
      pickedDecision(next.label, m.id, machines);
      take(m.id, 1);
      if (!never) {
        head.backfilled++;
        activity.decide({
          constant: 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS', action: 'other', ...(m.id ? { machine: m.id } : {}),
          summary: `${next.label} ran ahead of the multi-client run ${head.label} while it waited for ${w} slots${m.id ? ` on one machine` : ''}, in a slot that would have sat free${m.id ? ` on '${m.id}'` : ''} (${head.backfilled} of at most ${PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS} runs let ahead of it)`,
          detail: { label: next.label, ahead: head.label, backfilled: head.backfilled, running: runningNow(), machine: m.id },
        });
      }
      next.resolve({ machine: m.id, warm: null, weight: 1 });
      any = true;
    }
    // The machine closest to fitting the first in line: its warm copies close for it, one at a time.
    const room = (/** @type {{id: string, slots: number}} */ m) => m.slots - busyOn(m.id) + warmOn(m.id);
    const target = machines.filter((m) => m.slots >= w).sort((a, b) => room(b) - room(a))[0];
    if (slotQueue.length && target && warmOn(target.id)) void makeRoom(target.id);
    if (slotQueue.length) armRecheck();
    return any;
  }
  /**
   * Where in slotQueue a copy of this game on this setup may go (PLAYTESTS_SCRIPTED_WARM_HANDOFF): the first run of
   * the same game and setup, unless someone ahead of it was passed over too often already. -1: nobody.
   * @param {string} project @param {string} setup @param {string} machine the copy's machine
   */
  function handOnTo(project, setup, machine) {
    if (!PLAYTESTS_SCRIPTED_WARM_HANDOFF) return -1;
    const machines = machinesNow();
    for (let i = 0; i < slotQueue.length; i++) {
      const w = slotQueue[i];
      // A multi-client copy needs more slots than a handed-on copy brings; a run that machine failed goes elsewhere.
      if (w.weight === 1 && w.project === project && w.setup === setup && allows(w.avoid, machine, machines)) return i;
      if (w.passed >= PLAYTESTS_SCRIPTED_WARM_HANDOFF_MAX_PASSED) return -1;
    }
    return -1;
  }
  /** Hands the copy, and its slot, to the run at slotQueue[i]; anyone ahead of it was passed over once more. @param {Warm} entry @param {number} i */
  function handOn(entry, i) {
    const [taker] = slotQueue.splice(i, 1);
    for (const w of slotQueue.slice(0, i)) w.passed++;
    need('testCopies').copies.touch?.(entry.target);
    activity.decide({
      constant: 'playtests.PLAYTESTS_SCRIPTED_WARM_HANDOFF', action: 'other', machine: machineOf(entry.target), studio: entry.target,
      summary: `Handed ${entry.target} straight to ${taker.label}, waiting in line${i ? ` (${i} ${i === 1 ? 'run' : 'runs'} of other games ahead of it wait on)` : ''}: no close and reopen (run ${entry.runs + 1} of at most ${PLAYTESTS_SCRIPTED_WARM_MAX_RUNS})`,
      detail: { project: entry.project, runs: entry.runs, skipped: i },
    });
    taker.resolve({ machine: entry.machine, warm: entry, weight: 1 });
    moved();
  }
  /**
   * How many copies a game's suites spread over now (PLAYTESTS_SCRIPTED_SPLIT_ONLY_INTO_FREE_SLOTS): one while anyone
   * waits in line, else no more than the slots free now (warm copies give way, so theirs count as free).
   * @param {number} asked @param {string} label @param {number} suiteCount
   * @returns {{copies: number, why: string|null}} why: why fewer than asked
   */
  function copiesNow(asked, label, suiteCount) {
    if (!PLAYTESTS_SCRIPTED_SPLIT_ONLY_INTO_FREE_SLOTS || asked <= 1) return { copies: asked, why: null };
    const waiting = slotQueue.length + openQueue.length + roomWaiting();
    const slots = slotsNow();
    const free = slots - runningNow() + warm.length;
    const copies = waiting > 0 ? 1 : Math.max(1, Math.min(asked, free));
    if (copies >= asked) return { copies, why: null };
    const why = waiting > 0
      ? `the playtest machines were busy (${waiting} waiting in line)`
      : `only ${Math.max(0, free)} of ${slots} scripted copy slots ${free === 1 ? 'was' : 'were'} free`;
    const packed = `${suiteCount} suites in ${copies} ${copies === 1 ? 'copy' : 'copies'}, not the ${asked} asked, each copy's share in a Play session of its own: ${why}`;
    activity.decide({
      constant: 'playtests.PLAYTESTS_SCRIPTED_SPLIT_ONLY_INTO_FREE_SLOTS', action: 'other',
      summary: `${label}: ${packed}`, detail: { asked, copies, waiting, free },
    });
    return { copies, why };
  }
  /** @param {string} label @returns {never} */
  function endForUpdate(label) {
    activity.decide({
      constant: 'playtests.PLAYTESTS_SCRIPTED_QUEUED_END_ON_UPDATE', action: 'refuse',
      summary: `${label} ended before it started: an update is waiting and the run had no copy yet`, detail: { label },
    });
    throw new Error(PLAYTESTS_SCRIPTED_UPDATE_TEXT);
  }
  /**
   * An update started waiting: every run still in line with no copy yet ends (PLAYTESTS_SCRIPTED_QUEUED_END_ON_UPDATE),
   * unless it is a drain hold (APP_UPDATE_DRAIN): then they run, and warm copies stay for them.
   */
  function updateHeld() {
    if (!PLAYTESTS_SCRIPTED_QUEUED_END_ON_UPDATE || !endsQueued()) return;
    for (const w of [...slotQueue]) {
      if (!w.queued()) continue;
      slotQueue.splice(slotQueue.indexOf(w), 1);
      try { endForUpdate(w.label); } catch (e) { w.reject(/** @type {Error} */ (e)); }
    }
    // Warm copies give up their places: the update waits for nothing they hold.
    for (const entry of [...warm]) void closeWarm(entry, 'an update is waiting');
    // Runs waiting for room on the Mac look again now, and end the same way (their giveUp).
    deps.testCopies?.copies?.wakeWaiters?.();
    moved();
  }
  /** Room for someone in line: closes a warm copy nobody is using (on that machine; null: any). Set with the warm copies below. */
  let makeRoom = async (/** @type {string|null} */ _machine) => {};

  /**
   * Opens a fresh copy. Launches are spaced out: several within a few
   * seconds can leave one without its MCP connection. On a full Mac it waits
   * in the test copies' line until room frees (PLAYTESTS_SCRIPTED_WAIT_FOR_ROOM).
   * @param {Project} project @param {string} label @param {RunCallCtx} callCtx @param {Group} group @param {(p: Group['phase']) => void} phase @param {() => void} onMove
   * @param {string|null} machine where its slot is ('' or null: open() picks)
   * @param {number} [weight] Studios it runs at once there (a multi-client copy's server and players: the room holds them too)
   * @returns {Promise<{target: string, copy: Record<string, *>}>}
   */
  function openCopy(project, label, callCtx, group, phase, onMove, machine, weight = 1) {
    const waiter = { group, moved: onMove };
    // The next copy's turn: once this one is launched (PLAYTESTS_SCRIPTED_OPEN_CHAIN_UNTIL_LAUNCHED), else once it has opened.
    /** @type {() => void} */
    let launched = () => {};
    const isLaunched = new Promise((resolve) => { launched = () => resolve(undefined); });
    openQueue.push(waiter);
    if (openQueue.length > 1 || roomWaiting() > 0) { phase('queued'); onMove(); }
    const run = openChain.then(async () => {
      openQueue.splice(openQueue.indexOf(waiter), 1);
      moved();
      // Cancelled while it waited for its turn to launch: it never opens a copy.
      halt(callCtx);
      phase('opening');
      const wait = lastOpenAt + PLAYTESTS_SCRIPTED_OPEN_GAP_MS - now();
      if (lastOpenAt && wait > 0) {
        activity.decide({
          constant: 'playtests.PLAYTESTS_SCRIPTED_OPEN_GAP_MS', action: 'hold',
          summary: `Held a scripted copy of ${project.name} ${Math.round(wait / SECOND)} s: copies launched seconds apart lose their connection`, detail: { waitMs: wait, label },
        });
        await sleep(wait);
      }
      // The copy is named with the agent's own words, its intent (the user, 2026-12-05: "I want to see the
      // text the agent set the name of the playtest to"), as open_test_copy's copies are; the run's label without one.
      lastOpenAt = now();
      const purpose = purposeFrom({ intent: callCtx.intent }) ?? label;
      /** Why its machine can no longer hold it (PLAYTESTS_SCRIPTED_ROOM_GONE_TEXT), once seen while it waits for room. @type {string|null} */
      let roomGone = null;
      /**
       * Its machine's slots all taken by Studios outside run_playtest's (copies that would not close, agents' copies)
       * while another machine has room for it now: it goes there. With room nowhere else it keeps waiting here.
       */
      const noRoomLeft = () => {
        if (!machine) return null;
        const machines = machinesNow();
        const here = machines.find((m) => m.id === machine);
        if (!here || here.slots >= Math.min(weight, Math.max(1, ...machines.map((m) => m.slots)))) return null;
        const elsewhere = machines.some((m) => m.id !== machine && m.slots > 0 && m.slots - busyOn(m.id) >= Math.min(weight, m.slots));
        if (!elsewhere) return null;
        return fill(PLAYTESTS_SCRIPTED_ROOM_GONE_TEXT, { machine, why: `${here.slots} of its test copies at once are left for run_playtest (Studios it does not hold take the rest)` });
      };
      /** @type {import('../testCopies/copies.js').Room} */
      const room = {
        ...(PLAYTESTS_SCRIPTED_WAIT_FOR_ROOM ? { waitMs: Infinity } : {}),
        giveUp: () => cancelledWhy(callCtx) ?? (PLAYTESTS_SCRIPTED_QUEUED_END_ON_UPDATE && !callCtx.started?.() && endsQueued() ? PLAYTESTS_SCRIPTED_UPDATE_TEXT : null) ?? (roomGone = noRoomLeft()),
        onWait: (at) => {
          // PLAYTESTS_SCRIPTED_ROOM_WAIT_FREES_LAUNCH_TURN: the copies behind it open meanwhile.
          if (PLAYTESTS_SCRIPTED_ROOM_WAIT_FREES_LAUNCH_TURN) launched();
          const was = group.room;
          group.room = at.position;
          if (group.phase !== 'queued') phase('queued');
          if (was !== at.position) onMove();
        },
        // The launch goes now: the gap counts from here, not from when the wait for room began.
        onClaimed: () => { lastOpenAt = now(); group.room = null; phase('opening'); },
        ...(PLAYTESTS_SCRIPTED_OPEN_CHAIN_UNTIL_LAUNCHED ? { onLaunched: launched } : {}),
        makeRoom: (machine) => makeRoom(machine),
        ...(weight > 1 ? { weight } : {}),
        // The copies one run spreads over (Copies per run) read as parts of it on Devices.
        ...(callCtx.runId ? { run: callCtx.runId } : {}),
      };
      const reply = await need('testCopies').copies.open(
        { project: project.id, purpose, wait_seconds: PLAYTESTS_SCRIPTED_COPY_OPEN_WAIT_SECONDS, ...(machine ? { machine } : {}) },
        { ...(callCtx.intent ? { intent: callCtx.intent } : {}), rawArgs: { ...(callCtx.rawArgs ?? {}), purpose }, room },
      );
      group.room = null;
      const value = valueOf(reply);
      if (value?.ended) {
        halt(callCtx);
        if (!roomGone) endForUpdate(label);
        activity.decide({
          constant: 'playtests.PLAYTESTS_SCRIPTED_ROOM_GONE_TEXT', action: 'skip', ...(machine ? { machine } : {}),
          summary: `${label}: stopped waiting for room on '${machine}': ${roomGone}`, detail: { label, run: callCtx.runId ?? null },
        });
        throw new Error(`could not open a test copy: ${roomGone}`);
      }
      const target = value?.opened?.target_studio_id;
      // A run_playtest copy is a playtest by making (TEST_COPIES_FLAG_UNPLAYED).
      if (target) need('testCopies').copies.notePlaytest?.(String(target));
      if (!value?.ok || !target || value.opened?.status !== 'connected') {
        // A window that opened but is no use to the run is closed now, not left for the idle sweep.
        if (target) await closeCopy(String(target), label).catch(() => {});
        const why = value?.error || value?.opened?.error || value?.opened?.message || (reply?.content ? textOf(reply) : JSON.stringify(reply ?? null));
        throw new Error(`could not open a test copy: ${String(why).slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`);
      }
      return { target: String(target), copy: value };
    });
    openChain = Promise.race([run.catch(() => {}), isLaunched]);
    return run;
  }

  /** @param {string} target @param {string} label @param {string} [why] why it closes (default: the run is done with it and does not keep it) */
  /**
   * TEST_COPIES_ROJO_SYNC on a warm copy before it is reused: the project's files on disk now, synced in the same way as
   * a copy's first sync (testCopies syncCopy, the plugin's SyncOnce), so a reused copy runs the agent's current code.
   * {ok: false} when it cannot be synced: the caller closes it and opens a fresh copy (never old code, no other retry).
   * @param {string} target @returns {Promise<{ok: boolean, rojo_sync?: Record<string, *>, error?: string}>}
   */
  async function resyncWarm(target) {
    if (!TEST_COPIES_ROJO_SYNC) return { ok: true };
    const sync = deps.testCopies?.copies?.syncCopy;
    if (!sync) return { ok: false, error: 'this gateway cannot sync a warm copy' };
    return sync({ target_studio_id: target }).catch((/** @type {unknown} */ e) => ({ ok: false, error: errorText(e) }));
  }

  async function closeCopy(target, label, why) {
    activity.decide({
      rule: 'playtests.scripted.keepWarmMinutes', action: 'close', machine: machineOf(target), studio: target,
      summary: `Closing ${target}: ${why ?? `${label} is done with it`}`, detail: { label },
    });
    const failed = await tryClose(target);
    openCopies.delete(target);
    if (failed) {
      activity.event({ type: 'run-playtest', machine: machineOf(target), studio: target, message: `closing the copy failed: ${failed.slice(0, PLAYTESTS_SCRIPTED_CLOSE_FAILURE_CHARS)}` });
      strand(target, label, failed);
    }
  }

  /** Closes a copy; answers why it failed, or null once it closed. @param {string} target @returns {Promise<string|null>} */
  async function tryClose(target) {
    let reply;
    try { reply = await need('closeStudio')({ target_studio_id: target }); } catch (e) { reply = { ok: false, error: errorText(e) }; }
    if (!errorOf(reply)) return null;
    return (reply?.content ? textOf(reply) : String(reply?.error ?? '')) || 'no answer';
  }

  // ------------------------------------------------------------ stranded copies
  // A copy the run could not stop or close (its machine's link dropped mid-run) is tried again every
  // PLAYTESTS_SCRIPTED_STRANDED_RETRY_MS: stop Play, then close, until it closes or PLAYTESTS_SCRIPTED_STRANDED_GIVE_UP_MS
  // passes. Left alone it held Play and its turn for hours, and every gateway update waited on it (2026-12-06).

  /** @type {Map<string, {label: string, since: number, tries: number}>} */
  const stranded = new Map();
  /** @param {string} target @param {string} label @param {string} why */
  function strand(target, label, why) {
    if (stranded.has(target) || stopping) return;
    const entry = { label, since: now(), tries: 0 };
    stranded.set(target, entry);
    activity.event({
      type: 'run-playtest', machine: machineOf(target), studio: target,
      message: `${target} (${label}) could not be stopped and closed (${why.slice(0, PLAYTESTS_SCRIPTED_CLOSE_FAILURE_CHARS)}); trying again every ${PLAYTESTS_SCRIPTED_STRANDED_RETRY_MS / SECOND} s`,
    });
    void (async () => {
      while (stranded.get(target) === entry && !stopping) {
        await sleep(PLAYTESTS_SCRIPTED_STRANDED_RETRY_MS);
        if (stranded.get(target) !== entry || stopping) return;
        entry.tries += 1;
        // Play first: the copy can't close while a playtest turn is held there (STUDIO_CLOSE_NOT_DURING_PLAYTEST).
        await callPlay('start_stop_play', { target_studio_id: target, is_start: false }).catch(() => null);
        const failed = await tryClose(target);
        if (!failed) {
          stranded.delete(target);
          activity.decide({
            constant: 'playtests.PLAYTESTS_SCRIPTED_STRANDED_RETRY_MS', action: 'close', machine: machineOf(target), studio: target,
            summary: `Closed ${target} (${label}) on try ${entry.tries}: the run could not stop and close it when it ended`,
            detail: { label, tries: entry.tries, strandedMs: now() - entry.since },
          });
          return;
        }
        if (now() - entry.since >= PLAYTESTS_SCRIPTED_STRANDED_GIVE_UP_MS) {
          stranded.delete(target);
          activity.decide({
            constant: 'playtests.PLAYTESTS_SCRIPTED_STRANDED_GIVE_UP_MS', action: 'skip', machine: machineOf(target), studio: target,
            summary: `Gave up closing ${target} (${label}) after ${entry.tries} tries: ${failed.slice(0, PLAYTESTS_SCRIPTED_CLOSE_FAILURE_CHARS)}`,
            detail: { label, tries: entry.tries },
          });
          return;
        }
      }
    })();
  }

  // ------------------------------------------------------------ warm copies
  // A run's copy may stay open for the next run of the same game (playtests.scripted.keepWarmMinutes). It keeps its
  // scripted slot and its place under the Mac's cap, and is reused only when a fresh copy would hold the very same
  // place (PLAYTESTS_SCRIPTED_WARM_SAME_SNAPSHOT_ONLY). It is closed after that long unused, at once when anyone is
  // waiting in line (makeRoom), when an update is waiting, or after PLAYTESTS_SCRIPTED_WARM_MAX_RUNS runs. With a line,
  // a run's copy is not kept but handed straight to a waiting run of the same game (handOn), else closed.

  /** @typedef {{project: string, name: string, target: string, machine: string, sha256: string, setup: string, runs: number, since: number, timer: NodeJS.Timeout|null}} Warm  machine: where its slot is (the slot's machine) */
  /** @type {Warm[]} oldest first */
  const warm = [];
  let stopping = false;
  /** The emulated device a copy was left on: only a run asking for the same one may reuse it. @param {string} [device] @param {string} [orientation] */
  const setupOf = (device, orientation) => `${device ?? ''}|${orientation ?? ''}`;
  const someoneWaits = () => slotQueue.length > 0 || openQueue.length > 0 || roomWaiting() > 0;
  /** How long a finished run's copy is kept warm, read on each use (playtests.scripted.keepWarmMinutes); 0: never kept. */
  const keepWarmMs = () => Math.max(0, Number(ctx.rules.get('playtests.scripted.keepWarmMinutes')) || 0) * MINUTE;

  /** Closes a warm copy and frees its slot. @param {Warm} entry @param {string} why */
  async function closeWarm(entry, why) {
    const i = warm.indexOf(entry);
    if (i < 0) return;
    warm.splice(i, 1);
    if (entry.timer) clearTimeout(entry.timer);
    if (openCopies.has(entry.target)) await closeCopy(entry.target, `the warm copy of ${entry.name}`, why).catch(() => {});
    giveSlot(entry.machine);
  }
  /** Room for someone in line: the oldest warm copy (on machine, or anywhere: null or '') closes. @param {string|null} machine */
  makeRoom = async (machine) => {
    const entry = warm.find((w) => !machine || w.machine === machine || machineOf(w.target) === machine);
    if (entry) await closeWarm(entry, 'a run or copy is waiting in line, so the warm copy gives up its place');
  };
  /**
   * The newest warm copy of the project left on the same setup, taken out of the pool (its slot goes with it).
   * @param {string} projectId @param {string} setup @param {Set<string>} [avoid] machines that could not run this share (runShare)
   */
  function takeWarm(projectId, setup, avoid) {
    // Only on a machine that may still take playtests (Playtests here still on, connected, signed in): one that left
    // keeps its warm copy until the copy's timer closes it.
    const here = new Set(usableFor(avoid, machinesNow()).map((m) => m.id));
    for (let i = warm.length - 1; i >= 0; i--) {
      const entry = warm[i];
      if (entry.project !== projectId || entry.setup !== setup || !here.has(entry.machine)) continue;
      warm.splice(i, 1);
      if (entry.timer) clearTimeout(entry.timer);
      return entry;
    }
    return null;
  }
  /** Leaves the copy open, holding its slot, for the next run of the project. @param {Omit<Warm, 'since'|'timer'>} o */
  function keepWarm(o) {
    /** @type {Warm} */
    const entry = { ...o, since: now(), timer: null };
    warm.push(entry);
    const keepMs = keepWarmMs();
    entry.timer = setTimeout(() => { void closeWarm(entry, `kept warm ${Math.round(keepMs / SECOND)} s and no run of ${o.name} came`); }, keepMs);
    entry.timer.unref?.();
    // Its idle clock restarts now, so the test copies' sweep (testCopies.idleCloseMinutes) leaves it to this timer.
    need('testCopies').copies.touch?.(o.target);
    activity.decide({
      rule: 'playtests.scripted.keepWarmMinutes', action: 'other', machine: machineOf(o.target), studio: o.target,
      summary: `Kept ${o.target} open for the next run of ${o.name}, up to ${Math.round(keepMs / SECOND)} s (run ${o.runs} of at most ${PLAYTESTS_SCRIPTED_WARM_MAX_RUNS})`, detail: { project: o.project, runs: o.runs },
    });
  }
  /**
   * Why the copy a run used is not kept warm, or null when it is.
   * @param {{sha256: string|null, runs: number, out: Record<string, *>}} o @returns {string|null}
   */
  function warmRefusal({ sha256, runs, out }) {
    if (!(keepWarmMs() > 0)) return 'warm copies are off';
    if (stopping) return 'the gateway is stopping';
    if (out.error) return 'the run broke';
    if (out.playNotStopped) return 'Play could not be stopped in it';
    if (out.overrides && PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY) return 'its settings carry the overrides of the run that used it';
    if (out.network && PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE) return 'it played with network delay';
    if (out.suiteReport?.Cases?.some((/** @type {{Suite?: string}} */ c) => c.Suite === '(harness)')) return 'its harness did not answer';
    if (!sha256) return 'what it was made from is unknown';
    if (runs >= PLAYTESTS_SCRIPTED_WARM_MAX_RUNS) return `it served ${runs} runs, the most`;
    // A drain hold keeps copies warm for the runs still queued (APP_UPDATE_DRAIN).
    if (endsQueued()) return 'an update is waiting';
    return null;
  }
  /** Why a warm copy can't be reused now (null: it can). @param {Project} project @param {Warm} entry @returns {Promise<string|null>} */
  async function staleWhy(project, entry) {
    if (!PLAYTESTS_SCRIPTED_WARM_SAME_SNAPSHOT_ONLY) return null;
    const check = need('testCopies').copies.placeState;
    if (!check) return 'the gateway cannot check what a fresh copy would hold';
    const state = await check(project.id).catch((/** @type {unknown} */ e) => ({ ok: false, error: errorText(e) }));
    if (!state.ok) return `could not check the place: ${state.error}`;
    if (state.unsure) return `the place may lag Rojo: ${state.unsure}`;
    if (state.sha256 !== entry.sha256) return `${project.name}'s place changed since the copy was made`;
    return null;
  }

  // ------------------------------------------------------------ multi-client sessions
  // A suite asking for clients (`-- clients = N`, or clients: N) plays in a Studio multiplayer test started from the
  // copy's Edit: a server process and N client processes beside the copy. The gateway's own script in the test server
  // (luau/multi-server.luau) waits for every client's harness, runs the server halves there and the client halves on
  // every client at once, and ends the test with one report, which the copy's Edit keeps for multiPollLuau. The test's
  // Studios close with it; any left after PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_GRACE_MS (a hang, a timeout) are ended.

  /**
   * Waits for a copy's multi-client test Studios to close by themselves, then ends any still there.
   * @param {string} target @param {string} label
   */
  async function endPlayChildren(target, label) {
    const copies = deps.testCopies?.copies;
    if (!copies?.playChildren || !copies.stopPlayChildren) return;
    let left = await copies.playChildren(target);
    for (let i = 0; i < Math.ceil(PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_GRACE_MS / PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_POLL_MS) && left.ok && left.pids.length; i++) {
      await sleep(PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_POLL_MS);
      left = await copies.playChildren(target);
    }
    if (left.ok && !left.pids.length) return;
    const stopped = await copies.stopPlayChildren(target);
    const grace = round(PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_GRACE_MS / SECOND);
    activity.decide({
      constant: 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_GRACE_MS', action: 'close', machine: machineOf(target), studio: target,
      summary: stopped.ok
        ? `${label}: ended the ${stopped.stopped.length} test ${stopped.stopped.length === 1 ? 'Studio' : 'Studios'} (pids ${stopped.stopped.join(', ')}) the multi-client test left beside ${target} after ${grace} s`
        : `${label}: could not end the multi-client test's Studios beside ${target}: ${stopped.error}`,
      detail: stopped.ok ? { pids: stopped.stopped } : { error: stopped.error, ...(left.ok ? { pids: left.pids } : {}) },
    });
  }

  /**
   * Waits up to PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS for a just-started multi-client test's server and all its
   * players to be running beside the copy. joined: null when this machine cannot list a Studio's children (no check).
   * lost: one of them went away before all were up (it crashed), so it answers at once with the most that ran.
   * With every Studio running, the test's server is asked how many players it has connected (connectedCheck): a
   * player's Studio can run without ever joining (run_5d159e76's ActionsTwoPlayers: both opened in Edit), so running
   * Studios alone are not joined players. unconnected: the server answered, with fewer players than the test's.
   * @param {string} target @param {number} clients
   * @returns {Promise<{joined: boolean|null, running: number, lost?: number, connected?: number, unconnected?: boolean}>}
   */
  async function joinCheck(target, clients) {
    const copies = deps.testCopies?.copies;
    if (!copies?.playChildren) return { joined: null, running: 0 };
    const deadline = now() + PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS * SECOND;
    let running = 0;
    let most = 0;
    for (;;) {
      const seen = await copies.playChildren(target);
      if (!seen.ok) return { joined: null, running };
      running = seen.pids.length;
      // The server and every player: one Studio more than there are clients; then the players the server has.
      if (running >= clients + 1) return connectedCheck(target, clients, running, deadline);
      // One of the test's Studios went away before every player was up (Studio crashed as it started Play): the rest
      // can never all join, so no waiting out the limit.
      if (running < most) return { joined: false, running, lost: most };
      most = Math.max(most, running);
      if (now() >= deadline) return { joined: false, running };
      await sleep(PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS);
    }
  }

  /**
   * joinCheck's second half: the players the test's server (its play session beside the copy, in the Studio list)
   * has connected, looked at until they are all there or the same join limit passes. A machine whose Studio list
   * shows no server for the copy can't be asked, and the running Studios stand (joined, as before).
   * @param {string} target @param {number} clients @param {number} running @param {number} deadline
   * @returns {Promise<{joined: boolean, running: number, connected?: number, unconnected?: boolean}>}
   */
  async function connectedCheck(target, clients, running, deadline) {
    const list = deps.studios?.list;
    if (!list) return { joined: true, running };
    /** @type {number|null} the server's last answer */
    let connected = null;
    for (;;) {
      const copy = (await list().catch(() => ({ studios: [] }))).studios.find((/** @type {*} */ s) => s.target_studio_id === target);
      const sessions = copy?.playSessions ?? [];
      const server = sessions.find((/** @type {*} */ k) => k.role === 'server')?.target_studio_id;
      if (!server && !sessions.length) return { joined: true, running };
      if (server) {
        const answer = await luau(server, playersLuau(), 'Server', PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS).catch(() => null);
        const n = answer && !answer.isError && /^\d+$/.test(answer.text) ? Number(answer.text) : null;
        if (n !== null) {
          connected = n;
          if (n >= clients) return { joined: true, running, connected: n };
        }
      }
      if (now() >= deadline) return connected === null ? { joined: true, running } : { joined: false, running, connected, unconnected: true };
      await sleep(PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS);
    }
  }

  /**
   * The wire meter of one metered multi-client test (`-- wire = true`): finds the test's server and client Studios in
   * the gateway's list, waits for the server's "ready", starts a sampler in every client (its own Studio, so with the
   * plugin capability the byte counters need), says "go", waits for "done" after the suites, reads every client's rows
   * and says "collected" so the test can end. Gives up quietly when the test ends first (ended()).
   * @param {{target: string, id: string, clients: number, suite: string, suiteTimeoutMs: number, label: string, ended: () => boolean}} o
   * @returns {Promise<{lines: string[], note: string|null}>}
   */
  async function wireMeter({ target, id, clients, suite, suiteTimeoutMs, label, ended }) {
    const list = deps.studios?.list;
    if (!list) return { lines: [], note: 'the gateway has no Studio list to find the test clients in' };
    const waitSeconds = PLAYTESTS_SCRIPTED_WIRE_WAIT_SECONDS;
    // 1. The test's Studios, and its server ready for the samplers (it waits waitSeconds for them after the clients boot).
    /** @type {{server: string, clients: string[]}|null} */
    let found = null;
    const readyBy = now() + PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS + waitSeconds * SECOND;
    while (!found && !ended() && now() < readyBy) {
      const copy = (await list().catch(() => ({ studios: [] }))).studios.find((s) => s.target_studio_id === target);
      const kids = copy?.playSessions ?? [];
      const server = kids.find((k) => k.role === 'server')?.target_studio_id;
      const players = kids.filter((k) => k.role === 'client').map((k) => k.target_studio_id);
      if (server && players.length >= clients && (await luau(server, wireStateLuau({ want: 'ready' }), 'Server', PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS)).text === 'ready') found = { server, clients: players };
      else await sleep(PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_POLL_MS);
    }
    if (!found) {
      if (ended()) return { lines: [], note: 'the test ended before its clients were found' };
      const d = activity.decide({
        constant: 'playtests.PLAYTESTS_SCRIPTED_WIRE_WAIT_SECONDS', action: 'skip', machine: machineOf(target), studio: target,
        summary: `${label}: ${suite} ran unmetered: its test's server and ${clients} clients were not all ready in the gateway's list in time`, detail: { suite, clients },
      });
      return { lines: [], note: `ran unmetered: the test's server and ${clients} clients were not all ready in the gateway's list in time (${d.constant})` };
    }
    // 2. A sampler in every client, then go.
    /** @type {string[]} */
    const sampling = [];
    /** @type {string[]} */
    const problems = [];
    for (const player of found.clients) {
      const started = await luau(player, wireSampleLuau(id), 'Client', PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS);
      if (started.text === 'SAMPLING') sampling.push(player);
      else problems.push(`${player}: ${started.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`);
    }
    await luau(found.server, wireStateLuau({ set: 'go' }), 'Server', PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS);
    // 3. The suites run; the server says done, and the samplers close their last rows.
    let state = 'go';
    const doneBy = now() + suiteTimeoutMs + waitSeconds * SECOND;
    while (state !== 'done' && !ended() && now() < doneBy) state = (await luau(found.server, wireStateLuau({ want: 'done' }), 'Server', PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS)).text;
    // 4. Every client's rows, then the test may end.
    /** @type {{client: number, line: string}[]} */
    const rows = [];
    for (const player of sampling) {
      const read = await luau(player, wireReadLuau(id), 'Client', PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS);
      /** @type {*} */
      let meter = null;
      try { meter = JSON.parse(read.text); } catch { /* not JSON */ }
      if (!meter || !Array.isArray(meter.Rows)) { problems.push(`${player}: ${read.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`); continue; }
      const client = Number(meter.Client) || 0;
      for (const row of meter.Rows) rows.push({ client, line: wireLine(suite, client, row) });
    }
    await luau(found.server, wireStateLuau({ set: 'collected' }), 'Server', PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS).catch(() => null);
    rows.sort((a, b) => a.client - b.client);
    return { lines: rows.map((r) => r.line), note: problems.length ? `no rows from ${problems.join('; ')}` : null };
  }

  /**
   * Stops the clip a Studio is recording in its Play client and reads where it went. Through the router, so the
   * recordings hook copies the clip to <data>/recordings/<id>/ on the hub as it does for video_capture.
   * @param {string} studio @returns {Promise<{clip: string, clipWarning?: string}>}
   */
  async function stopClip(studio) {
    const stopped = await call('video_capture', { target_studio_id: studio, is_start: false, datamodel_type: 'Client' });
    const parsed = stopped.isError ? null : parseStopResult(stopped.result);
    const video = typeof parsed?.artifacts?.video === 'string' ? parsed.artifacts.video : null;
    const clip = video || stopped.text.slice(0, PLAYTESTS_SCRIPTED_FAILURE_MESSAGE_CHARS);
    if (video && !parsed?.machine_artifacts) return { clip, clipWarning: `the clip was not copied to the hub; it is on '${machineOf(studio)}' at ${video}, and Studio clears that folder later` };
    if (video && parsed?.machine_artifacts?.video === video) return { clip, clipWarning: `the clip stayed on '${machineOf(studio)}': ${(parsed.gateway_warnings ?? []).join(' ').slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}` };
    return { clip };
  }

  /**
   * A multi-client test's first player's Studio (the play session beside the copy in the gateway's list), once it is
   * there: what a clip of the test records. Null when the list never shows it before the test ends.
   * @param {string} target @param {() => boolean} ended @returns {Promise<string|null>}
   */
  async function firstPlayer(target, ended) {
    const list = deps.studios?.list;
    if (!list) return null;
    const by = now() + PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS;
    while (!ended() && now() < by) {
      const copy = (await list().catch(() => ({ studios: [] }))).studios.find((/** @type {*} */ s) => s.target_studio_id === target);
      const players = (copy?.playSessions ?? []).filter((/** @type {*} */ k) => k.role === 'client');
      const first = players.find((/** @type {*} */ k) => k.playerNumber === 1) ?? players[0];
      if (first) return first.target_studio_id;
      await sleep(PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_POLL_MS);
    }
    return null;
  }

  /**
   * One multi-client Play session in a copy: start the test from Edit (through the playtests feature's holds), wait for
   * its report (metering its clients' wire alongside when asked, recording its first player when clip), then make sure
   * its Studios are gone and the gateway's scripts are out of the copy.
   * @param {{target: string, session: string[], clients: number, suiteTimeoutMs: number, label: string, of: string, say: (text: string) => void, lap: (key: string) => void, wire?: boolean, lag?: number, clip?: boolean}} o
   *   lag: run_playtest network's delay: the test's server and players start with it (network.withSpawn)
   * @returns {Promise<{report: Record<string, *>, errors: string[], wire: string[], notes: string[], clip?: string, clipError?: string, clipWarning?: string}>}
   */
  async function multiSession({ target, session, clients, suiteTimeoutMs, label, of, say, lap, wire = false, lag = 0, clip = false }) {
    say(`playing suites ${session.join(', ')} in ${target} with a server and ${clients} clients${wire ? ', metering their wire' : ''}${of}`);
    const suite = session.join(', ');
    // The test's server waits for the clients (boot), for the wire samplers (metered), runs the suites, waits for the
    // rows to be read (metered), then asks each client for its errors.
    const waitMs = PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS + suiteTimeoutMs + clients * PLAYTESTS_SCRIPTED_MULTI_CLIENT_LOG_WAIT_SECONDS * SECOND + PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_GRACE_MS
      + (wire ? 2 * PLAYTESTS_SCRIPTED_WIRE_WAIT_SECONDS * SECOND : 0);
    let raw = 'WAITING';
    let ended = false;
    /** @type {Promise<{lines: string[], note: string|null}>|null} */
    let metering = null;
    /** @type {string|null} why the test's players never joined (PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS), on its last try */
    let neverJoined = null;
    /** @type {{studio: string|null, error?: string, clip?: string, clipWarning?: string}|null} the clip of the test's first player */
    let filming = null;
    try {
      const guard = deps.playtests?.playtests?.play?.guardedStart;
      for (let attempt = 1; ; attempt++) {
        const id = `mc_${randomId()}`;
        const code = multiStartLuau({ id, names: session, clients, bootSeconds: round(PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS / SECOND), suiteSeconds: round(suiteTimeoutMs / SECOND), wire });
        const start = () => luau(target, code, 'Edit', PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS);
        // The test's Studios start and join (they read Studio's settings file as they start): with network delay, inside
        // its window, the file holding the delay; without, never inside another run's window (PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE).
        const spawn = async () => {
          const began = guard ? await guard(target, start) : { ok: /** @type {const} */ (true), value: await start() };
          // PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS: a server that stalls opening the place starts no players and
          // never runs the gateway's script that would give up on them; the copy would hold the Mac's slots for nothing.
          const join = began.ok && !began.value.isError && began.value.text === 'STARTED' ? await joinCheck(target, clients) : null;
          return { began, join };
        };
        const at = machineOf(target);
        const { began, join: joined } = lag > 0
          ? (await network.withSpawn({ machine: at, lag, label, copy: target }, spawn)).value
          : PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE && at ? await network.starting(at, spawn) : await spawn();
        if (!began.ok) throw new Error(`the multi-client test was not started: ${began.error}`);
        if (began.value.isError && PLAY_CRASH.test(began.value.text)) throw playCrashError(`the multi-client test did not start: ${began.value.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`);
        if (began.value.text !== 'STARTED') throw new Error(`the multi-client test did not start: ${began.value.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`);
        const join = /** @type {Awaited<ReturnType<typeof joinCheck>>} */ (joined);
        if (join.joined === false) {
          const why = join.unconnected
            ? fill(PLAYTESTS_SCRIPTED_CLIENTS_NEVER_CONNECTED_TEXT, { connected: join.connected ?? 0, clients, seconds: PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS })
            : join.lost
            ? `one of the test's Studios went away (crashed) before its ${clients} players joined: ${join.lost} of its ${clients + 1} Studios (a server and ${clients} players) had started, then ${join.running}`
            : `the ${clients} test players never joined: ${join.running} of the test's ${clients + 1} Studios (a server and ${clients} players) were running ${PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS} s after it started`;
          // Ending its Studios ends the test: the copy's Edit answers this id at once and can start another.
          await deps.testCopies?.copies?.stopPlayChildren?.(target).catch(() => null);
          const after = (await luau(target, multiPollLuau(id), 'Edit', PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS)).text;
          /** @type {*} */
          let ending = null;
          try { ending = JSON.parse(after); } catch { /* not a report */ }
          // Only the test's own "ended without a report" (or a failed start) is an ended stall; a real report stands.
          const stalled = after === 'WAITING' || (Array.isArray(ending?.Cases) && ending.Cases.length === 1 && ending.Cases[0]?.Case === '(run)');
          if (!stalled) { raw = after; break; }
          // Players whose Studios run but never connected: a wrong start, reported, never tried again (orchestrator, 2026-12-08).
          const again = !join.unconnected && attempt < PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_TRIES && after !== 'WAITING';
          activity.decide({
            constant: 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS', action: again ? 'other' : 'skip', machine: machineOf(target), studio: target,
            summary: `${label}: ${suite}: ${why}; ended it${again ? ', trying once more' : join.unconnected ? ', so its slots are free' : ` (try ${attempt} of ${PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_TRIES}), so its slots are free`}`,
            detail: { suites: session, clients, running: join.running, attempt, ...(join.unconnected ? { connected: join.connected } : {}) },
          });
          if (again) { say(`${why}; starting the test again in ${target}${of}`); continue; }
          neverJoined = join.unconnected ? why : `${why} (${attempt === 1 ? 'one try' : `${attempt} tries`})`;
          break;
        }
        if (wire) metering = wireMeter({ target, id, clients, suite, suiteTimeoutMs, label, ended: () => ended }).catch((e) => ({ lines: [], note: errorText(e) }));
        // A clip: the test's first player, its own Studio, recorded from now until its report is in.
        if (clip) {
          const studio = await firstPlayer(target, () => ended);
          if (!studio) filming = { studio: null, error: "the test's first player was not in the gateway's list in time" };
          else {
            const recording = await call('video_capture', { target_studio_id: studio, is_start: true, datamodel_type: 'Client' });
            filming = recording.isError ? { studio: null, error: `${studio}: ${recording.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}` } : { studio };
          }
        }
        const deadline = now() + waitMs;
        while (raw === 'WAITING' && now() < deadline) {
          const polled = await luau(target, multiPollLuau(id), 'Edit', PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS);
          raw = polled.text;
          // The copy itself went away (PLAYTESTS_SCRIPTED_PLAY_CRASH_PATTERN): no report can come.
          if (polled.isError && PLAY_CRASH.test(raw)) throw playCrashError(`the copy's Studio went away during the multi-client test: ${raw.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`);
        }
        break;
      }
      lap('suites');
    } finally {
      ended = true;
      // Before its Studios close: a player's Studio that is gone has no clip to give.
      if (filming?.studio) {
        const studio = filming.studio;
        filming = await stopClip(studio).then((c) => ({ studio, ...c })).catch((e) => ({ studio, error: errorText(e) }));
      }
      say(`closing the multi-client test's Studios beside ${target}${of}`);
      await endPlayChildren(target, label).catch(() => {});
      await luau(target, multiCleanLuau(), 'Edit', PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS).catch(() => null);
      lap('stop');
    }
    const metered = metering ? await metering : null;
    /** What the clip of the test's first player gave (a clip asked for that never started says why). */
    const film = !clip ? {} : filming?.clip ? { clip: filming.clip, ...(filming.clipWarning ? { clipWarning: filming.clipWarning } : {}) } : { clipError: filming?.error ?? 'the test ended before its first player could be recorded' };
    const wireLines = metered ? [...metered.lines, ...(metered.note ? [`${session.join(', ')}: ${metered.note}`] : [])] : [];
    if (neverJoined) return { report: { Ok: false, Cases: [{ Suite: '(harness)', Case: '(join)', Side: 'Server', Clients: clients, Status: 'fail', Message: neverJoined }] }, errors: [], wire: wireLines, notes: [], ...film };
    /** @type {Record<string, *>|null} */
    let report = null;
    try { report = JSON.parse(raw); } catch { /* not JSON */ }
    if (raw === 'WAITING') {
      activity.decide({
        constant: 'playtests.PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS', action: 'skip', machine: machineOf(target), studio: target,
        summary: `${label}: the multi-client test of ${session.join(', ')} gave no report within ${round(waitMs / SECOND)} s`, detail: { suites: session, clients, waitMs },
      });
    }
    const errors = Array.isArray(report?.Errors) ? report.Errors.map(String) : [];
    if (report && Array.isArray(report.Cases)) {
      delete report.Errors;
      delete report.Metered;
      // A harness without client pairing (Framework v1) ran with the gateway's own context: the answer says so.
      const notes = typeof report.Note === 'string' ? [`${session.join(', ')}: ${report.Note}`] : [];
      delete report.Note;
      return { report, errors, wire: wireLines, notes, ...film };
    }
    const message = raw === 'WAITING' ? `no report from the multi-client test within ${round(waitMs / SECOND)}s` : String(report?.Error ?? raw).slice(0, PLAYTESTS_SCRIPTED_FAILURE_MESSAGE_CHARS);
    return { report: { Ok: false, Cases: [{ Suite: '(harness)', Case: '(run)', Side: 'Server', Clients: clients, Status: 'fail', Message: message }] }, errors, wire: wireLines, notes: [], ...film };
  }

  // ------------------------------------------------------------ one Play session's suites

  /**
   * A Play session's suites, one request each (PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS is each suite's own limit, so a
   * session of many suites never runs out of time as a whole; see that constant for the run that did). A suite that gives no answer in its time fails by name; the suites after it in that session
   * are reported as not run (it may still be running in the game), never sent beside it.
   * @param {{target: string, session: string[], suiteTimeoutMs: number, label: string, of: string, say: (text: string) => void, callCtx: RunCallCtx, onReport?: (report: *) => void}} o
   *   onReport: each suite's report as it comes (the run's cases so far)
   * @returns {Promise<Record<string, *>>} one report for the session (mergeReports)
   */
  async function playSuites({ target, session, suiteTimeoutMs, label, of, say, callCtx, onReport = () => {} }) {
    /** @type {Record<string, *>[]} */
    const results = [];
    /** @type {string|null} the suite still running when its time ran out */
    let hung = null;
    for (const [k, name] of session.entries()) {
      if (hung) {
        results.push({ Ok: false, Cases: [{ Suite: name, Case: '(not run)', Side: 'Server', Status: 'fail', Message: fill(PLAYTESTS_SCRIPTED_NOT_RUN_TEXT, { suite: hung, seconds: round(suiteTimeoutMs / SECOND) }) }] });
        onReport(results.at(-1));
        continue;
      }
      if (cancelledWhy(callCtx)) break;
      if (session.length > 1) say(`playing suite ${name} (${k + 1} of ${session.length}) in ${target}${of}`);
      const id = `rp_${randomId()}`;
      const sent = await luau(target, requestLuau(id, [name]), 'Server', PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS);
      if (sent.isError && COPY_LOST.test(sent.text)) throw copyLostError(`sending ${name} failed: ${sent.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`, results, session.slice(0, k));
      if (sent.text !== 'SENT') throw new Error(`sending the suite request failed: ${sent.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`);
      let raw = 'PENDING';
      const deadline = now() + suiteTimeoutMs;
      // A transient error from the play server (PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES) is tried again, not taken as the answer.
      let hiccups = 0;
      while (raw === 'PENDING' && now() < deadline && !cancelledWhy(callCtx)) {
        const polled = await luau(target, pollLuau(id), 'Server', PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS);
        raw = polled.text;
        if (raw === 'PENDING') { hiccups = 0; continue; }
        // The copy stopped answering, or its machine dropped (PLAYTESTS_SCRIPTED_COPY_LOST_PATTERN): no answer can come from it.
        if (polled.isError && COPY_LOST.test(raw)) throw copyLostError(`${name} got no answer: ${raw.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`, results, session.slice(0, k));
        if (!polled.isError || !TRANSIENT_ERROR.test(raw) || hiccups >= PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES || now() >= deadline) break;
        hiccups++;
        activity.decide({
          constant: 'playtests.PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES', action: 'other', machine: machineOf(target), studio: target,
          summary: `${label}: the play server did not answer a suite poll (${raw.split('\n')[0].slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}); trying again in ${round(PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS / SECOND)} s (${hiccups} of at most ${PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES})`,
          detail: { suites: [name], hiccups },
        });
        await sleep(PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS);
        raw = 'PENDING';
      }
      halt(callCtx);
      let response = null;
      try { response = JSON.parse(raw); } catch { /* not JSON */ }
      if (raw === 'PENDING') {
        hung = name;
        activity.decide({
          constant: 'playtests.PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS', action: 'skip', machine: machineOf(target), studio: target,
          summary: `${label}: ${name} gave no answer within ${round(suiteTimeoutMs / SECOND)} s${k + 1 < session.length ? `; the ${session.length - k - 1} after it in this Play session are reported as not run` : ''}`,
          detail: { suite: name, suiteTimeoutMs, notRun: session.slice(k + 1) },
        });
      }
      results.push(response?.Ok ? response.Result
        : { Ok: false, Cases: [{ Suite: name, Case: '(run)', Side: 'Server', Status: 'fail', Message: response?.Error || (raw === 'PENDING' ? `no answer within ${round(suiteTimeoutMs / SECOND)}s` : raw.slice(0, PLAYTESTS_SCRIPTED_FAILURE_MESSAGE_CHARS)) }] });
      onReport(results.at(-1));
    }
    return mergeReports(results);
  }

  // ------------------------------------------------------------ one copy's share

  /**
   * A copy (warm, or fresh), inject, units (when asked), suites (when any), clip, then close or keep warm.
   * @param {Project} project @param {Tests} tests @param {string} label @param {RunCallCtx} callCtx
   * @param {{unit: boolean, filter?: string, suites: string[], sessions: string[][], suiteTimeoutMs: number, device?: string, orientation?: string, clip: boolean, onOpened: (target: string) => void, clients?: number, wired?: string[], front?: boolean, avoid?: Set<string>, overrides?: OverridePlan|null, lag?: number}} o
   *   sessions: the suites in Play sessions of their own, one after another (a packed copy has one per copy it stands for)
   *   clients: more than 1: each session is a Studio multiplayer test with a server and this many clients (multiSession)
   *   wired: suites whose multi-client test is metered (`-- wire = true`)
   *   overrides: set in the copy's settings before the harness, Units and Play (PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY)
   *   lag: run_playtest network's delay (seconds; 0: none), in this copy's Play only (PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE)
   */
  async function runInCopy(project, tests, label, callCtx, { unit, filter, suites, sessions, suiteTimeoutMs, device, orientation, clip, onOpened, clients = 1, wired = [], front = false, avoid = undefined, overrides = null, lag = 0 }) {
    // A copy whose sessions start a server and clients holds a slot for each of them (clients + 1) while they run.
    // All of them on one machine, at most as many as the machine with the most slots has (takeSlot).
    const weight = clients > 1 ? clients + 1 : 1;
    /** @type {Record<string, number>} */
    const timing = {};
    /** @type {Record<string, *>} */
    const out = {};
    let mark = now();
    // A copy running several Play sessions (a packed copy) adds their boot, suites and stop up.
    const lap = (/** @type {string} */ key) => { timing[key] = round((timing[key] ?? 0) + (now() - mark) / SECOND); mark = now(); };
    /** @type {Group} this copy's share of the run, as result_of shows it */
    const group = { phase: 'opening', doing: '', target: null, suites, room: null };
    callCtx.groups?.push(group);
    const say = (/** @type {string} */ text) => { group.doing = text; callCtx.progress?.(text); };
    /** Counts a report's cases into the share's so far (result_of's progress). @param {*} report */
    const tally = (report) => {
      const cases = Array.isArray(report?.Cases) ? report.Cases : [];
      const failed = cases.filter((/** @type {*} */ c) => c.Status !== 'pass').length;
      const t = group.tally ?? { passed: 0, failed: 0 };
      group.tally = { passed: t.passed + cases.length - failed + (Number(report?.PassedOmitted) || 0), failed: t.failed + failed };
    };
    // Time spent in line is its own timing (queue), never part of open's.
    let inLineMs = 0;
    /** @type {number|null} */
    let lineSince = null;
    const phase = (/** @type {Group['phase']} */ p) => {
      if (p === 'queued' && group.phase !== 'queued') lineSince = now();
      if (p !== 'queued' && lineSince !== null) { inLineMs += now() - lineSince; lineSince = null; }
      group.phase = p;
      callCtx.placed?.();
    };
    // In line: each move is a progress line with the place and the wait (positionOf, estimateSeconds).
    const inLine = () => { if (group.phase !== 'queued') phase('queued'); say(lineText(group)); };
    const onMove = () => { if (group.phase === 'queued') say(lineText(group)); };
    // A copy with overrides is this run's only (PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY): its own setup, which no warm
    // copy has and none is ever kept with, so it takes no warm copy and none is handed to it.
    // A copy with network delay likewise (PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE).
    const playsLagged = lag > 0 && sessions.some((x) => x.length);
    const setup = `${setupOf(device, orientation)}${overrides ? '|overrides' : ''}${playsLagged ? '|network' : ''}`;
    // A warm copy of this game brings its slot along; otherwise the run waits in line for one.
    // A run of the same game may hand its copy over while this one waits (PLAYTESTS_SCRIPTED_WARM_HANDOFF).
    // A multi-client copy needs all its slots at once, more than a warm copy brings: it takes a fresh one.
    let reuse = keepWarmMs() > 0 && weight === 1 ? takeWarm(project.id, setup, avoid) : null;
    // In line, the run is named with its id: many runs of one game wait at once, and the line's decisions (holds,
    // runs let ahead, hand-offs) must say which one moved.
    const who = callCtx.runId ? `${label} (${callCtx.runId})` : label;
    // Where this copy's slots are: a warm copy's own machine (it is reused only there), else the line's pick.
    /** @type {Slot} */
    const slot = reuse ? { machine: reuse.machine, warm: reuse, weight: 1 } : await takeSlot(who, () => !callCtx.started?.(), group, inLine, project.id, setup, weight, front, avoid);
    reuse = slot.warm;
    const slotAt = now();
    /** @type {string|null} */
    let target = null;
    /** @type {string|null} the snapshot the copy in use was made from */
    let sha256 = null;
    let runs = 1;
    // No test ran yet: a failure now that is the machine's (MACHINE_FAULT) sends the share back in line (runShare).
    let testsBegan = false;
    // Studio went away as Play started, before any suite was sent: the share goes back in line for a fresh copy (runShare).
    let playCrashed = false;
    // The copy stopped answering mid-run (PLAYTESTS_SCRIPTED_COPY_LOST_PATTERN): no Play stop is sent to it.
    let lost = false;
    /** @type {{machine: string, value: number, solo: boolean}|null} what network.restore puts back after the run */
    let lagged = null;
    /** @type {Record<string, *>[]} each Play session's report, as it answers */
    const reports = [];
    /** @type {Set<string>} the suites that answered (passed, failed or reported not run), in this copy */
    const answered = new Set();
    /** A fresh copy: open it, mark it the run's. */
    const openFresh = async () => {
      say(`opening a test copy of ${project.name}`);
      phase('opening');
      const opened = await openCopy(project, label, callCtx, group, phase, onMove, slot.machine, weight);
      target = opened.target;
      // No machine could take it when it left the line, and one came since: its slots are counted there now.
      if (slot.machine === null) { slot.machine = machineOf(target); slot.weight = weight; take(slot.machine, weight); }
      sha256 = typeof opened.copy.snapshot?.sha256 === 'string' ? opened.copy.snapshot.sha256 : null;
      runs = 1;
      openCopies.add(target);
      onOpened(target);
      if (opened.copy.warning) out.warning = opened.copy.warning;
      // TEST_COPIES_STALE_SOURCE_TEXT: the copy may lack code changed since its saved place (its Rojo sync is down or paused).
      if (opened.copy.stale_source) out.stale_source = true;
      // TEST_COPIES_ROJO_SYNC: how its first sync went (SyncOnce or an older plugin's Connect, its changes), as open_test_copy answers it.
      if (opened.copy.rojo_sync) out.rojo_sync = opened.copy.rojo_sync;
    };
    try {
      // Cancelled while it waited in line (PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY): the slot goes straight back.
      halt(callCtx);
      if (reuse) {
        phase('opening');
        say(`checking that the warm copy ${reuse.target} still holds ${project.name}'s latest place`);
        const stale = await staleWhy(project, reuse);
        // TEST_COPIES_ROJO_SYNC: the files on disk now, synced into it before it is reused.
        const resync = stale ? null : (say(`syncing ${project.name}'s files on disk into the warm copy ${reuse.target}`), await resyncWarm(reuse.target));
        const why = stale ?? (resync && !resync.ok ? `its sync from disk failed (${resync.error ?? 'unknown'})` : null);
        if (why) {
          await closeCopy(reuse.target, label, `not reused: ${why}`).catch(() => {});
          reuse = null;
        } else {
          if (resync?.rojo_sync) out.resynced = resync.rojo_sync;
          target = reuse.target;
          sha256 = reuse.sha256;
          runs = reuse.runs + 1;
          out.warm = true;
          onOpened(target);
          activity.event({ type: 'run-playtest', machine: machineOf(target), studio: target, message: `${label} reuses the warm copy ${target} (run ${runs}): the place is unchanged${out.resynced ? ', its code synced from disk' : ''}` });
        }
      }
      if (!target) await openFresh();
      group.target = target;
      phase('running');
      out.target_studio_id = target;
      if (inLineMs > 0) timing.queue = round(inLineMs / SECOND);
      mark += inLineMs;
      lap('open');

      // Before the harness, Units and Play, so whatever reads the settings at boot sees the overrides.
      if (overrides) {
        say(`setting ${overrides.module} in ${target} for this run only`);
        out.overrides = await applyOverrides(/** @type {string} */ (target), overrides, label, callCtx);
        lap('overrides');
      }

      // run_playtest network: before the harness, so a machine that cannot emulate it (a machine fault) sends the share
      // elsewhere before any test ran. Solo Play: the copy's Studio takes the delay now; a multi-client test's Studios
      // take it as they start (multiSession).
      if (playsLagged) {
        const at = machineOf(/** @type {string} */ (target));
        out.network = { incomingReplicationLag: lag, machine: at };
        if (clients > 1) {
          lagged = { machine: at, value: await network.ready(at), solo: false };
        } else {
          say(`setting ${lag} s of incoming replication lag in ${target}`);
          try {
            lagged = { machine: at, value: (await network.applySolo({ target: /** @type {string} */ (target), machine: at, lag, label })).machineValue, solo: true };
          } catch (e) {
            // The copy may hold the delay already: restored after the run all the same (its machineValue says so).
            const value = /** @type {*} */ (e)?.machineValue;
            if (typeof value === 'number') lagged = { machine: at, value, solo: true };
            throw e;
          }
        }
        out.network.machine_value = lagged.value;
        lap('network');
      }

      say(`writing the tests into ${target}`);
      let injected = await writeTests(/** @type {string} */ (target), tests, say);
      if (out.warm && !injected.tooBig && (injected.isError || !/^OK /.test(injected.text))) {
        // The warm copy stopped answering (closed by hand, crashed): a fresh one instead, in the same slot.
        await closeCopy(/** @type {string} */ (target), label, `not reused: writing the tests into the warm copy failed (${injected.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)})`).catch(() => {});
        delete out.warm;
        target = null;
        await openFresh();
        group.target = target;
        phase('running');
        out.target_studio_id = target;
        injected = await writeTests(/** @type {string} */ (target), tests, say);
      }
      if (injected.isError || !/^OK /.test(injected.text)) throw new Error(`writing the tests into the copy failed: ${injected.text.slice(0, PLAYTESTS_SCRIPTED_INJECT_FAILURE_CHARS)}`);
      lap('inject');
      testsBegan = true;

      halt(callCtx);
      if (unit) {
        say(`running the unit tests in ${target}`);
        out.unitReport = await runUnits(/** @type {string} */ (target), filter, label, callCtx);
        tally(out.unitReport);
        lap('units');
      }

      /** @type {string[]} */
      const logged = [];
      /** @type {string[]|null} errors logged in Play (null: the copy never played), for the game's asset loads there */
      let playErrors = null;
      /** @type {string[]} */
      const wireLines = [];
      const playable = sessions.filter((x) => x.length);
      for (const [n, session] of playable.entries()) {
        // A cancelled run starts no further Play session (an all-suites run may have many).
        halt(callCtx);
        const of = playable.length > 1 ? ` (Play session ${n + 1} of ${playable.length})` : '';
        if (clients > 1) {
          const wire = session.some((name) => wired.includes(name));
          let played;
          try {
            played = await multiSession({ target: /** @type {string} */ (target), session, clients, suiteTimeoutMs, label, of, say, lap, wire, lag: lagged ? lag : 0, clip: clip && n === 0 });
          } catch (e) {
            // The copy went away before any suite answered: the share goes back in line (runShare).
            if (/** @type {*} */ (e)?.playCrash) playCrashed = reports.length === 0;
            throw e;
          }
          reports.push(played.report);
          tally(played.report);
          for (const name of session) answered.add(name);
          logged.push(...played.errors);
          playErrors = [...(playErrors ?? []), ...played.errors];
          wireLines.push(...played.wire);
          if (wireLines.length) out.wire = wireLines;
          if (played.notes.length) out.notes = [...(out.notes ?? []), ...played.notes];
          if (played.clip) { out.clip = played.clip; if (played.clipWarning) out.clipWarning = played.clipWarning; }
          if (played.clipError) out.clipError = played.clipError;
          continue;
        }
        say(`waiting for a Play turn on ${target}${of}`);
        const owned = callCtx.runId ? { turnOwner: { kind: /** @type {const} */ ('run'), id: callCtx.runId } } : {};
        let turn = await callPlay('wait_for_playtest', { target_studio_id: target, label, wait_seconds: PLAYTESTS_SCRIPTED_TURN_WAIT_SECONDS }, owned);
        const ticket = valueOf(turn.result)?.ticket;
        let granted = valueOf(turn.result)?.status === 'granted';
        for (let i = 0; !granted && i < PLAYTESTS_SCRIPTED_TURN_RETRIES && !turn.isError && ticket; i++) {
          turn = await callPlay('wait_for_playtest', { target_studio_id: target, ticket, wait_seconds: PLAYTESTS_SCRIPTED_TURN_WAIT_SECONDS }, owned);
          granted = valueOf(turn.result)?.status === 'granted';
        }
        if (!granted) throw new Error(`the copy's playtest turn was not granted: ${turn.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`);
        if (device) {
          const set = await callPlay('set_emulated_device', { target_studio_id: target, device, ...(orientation ? { orientation } : {}) });
          if (set.isError) out.deviceError = set.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS);
        }
        const playStart = now() / SECOND;
        say(`playing suites ${session.join(', ')} in ${target}${of}`);
        const started = await callPlay('start_stop_play', { target_studio_id: target, is_start: true });
        if (started.isError && !/READY/.test(started.text)) {
          playCrashed = PLAY_CRASH.test(started.text) && reports.length === 0;
          throw new Error(`Play did not start: ${started.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`);
        }
        try {
          let ready = '';
          const bootDeadline = now() + PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS;
          while (now() < bootDeadline && !cancelledWhy(callCtx)) {
            const checked = await luau(target, readyLuau(), 'Server', PLAYTESTS_SCRIPTED_READY_CHECK_TIMEOUT_MS);
            ready = checked.text;
            if (ready === 'READY') break;
            // Studio went away (PLAYTESTS_SCRIPTED_PLAY_CRASH_PATTERN): no answer can come, so no waiting out the boot limit.
            if (checked.isError && PLAY_CRASH.test(ready)) {
              playCrashed = reports.length === 0;
              throw new Error(`the copy's Studio went away as Play started: ${ready.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`);
            }
            if (checked.isError && COPY_LOST.test(ready)) { lost = true; throw copyLostError(`the copy stopped answering as Play started: ${ready.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`, [], []); }
          }
          lap('boot');
          halt(callCtx);
          if (ready !== 'READY') {
            const d = activity.decide({
              constant: 'playtests.PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS', action: 'skip', machine: machineOf(target), studio: target,
              summary: `${label}: the test harness was not ready ${round(PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS / SECOND)} s after Play started; suites not run`, detail: { last: ready },
            });
            reports.push({ Ok: false, Cases: [{ Suite: '(harness)', Case: '(boot)', Side: 'Server', Status: 'fail', Message: `the PlayTest harness was not ready ${round(PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS / SECOND)}s after Play started: ${ready} (${d.constant})` }] });
            tally(reports.at(-1));
            for (const name of session) answered.add(name);
          } else {
            if (clip && n === 0) {
              const recording = await call('video_capture', { target_studio_id: target, is_start: true, datamodel_type: 'Client' });
              if (recording.isError) out.clipError = recording.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS);
            }
            try {
              reports.push(await playSuites({ target: /** @type {string} */ (target), session, suiteTimeoutMs, label, of, say, callCtx, onReport: tally }));
            } catch (e) {
              // What answered before the copy was lost keeps its results.
              const gone = /** @type {*} */ (e);
              if (gone?.copyLost) {
                lost = true;
                if (gone.partial) reports.push(gone.partial);
                for (const name of gone.answered ?? []) answered.add(name);
              }
              throw e;
            }
            for (const name of session) answered.add(name);
            if (clip && n === 0 && !out.clipError) Object.assign(out, await stopClip(/** @type {string} */ (target)));
            lap('suites');
          }
          // Errors either side logged since Play started.
          /** @type {string[]} */
          const errors = [];
          for (const side of /** @type {const} */ (['Server', 'Client'])) {
            const read = await luau(target, logLuau(playStart - PLAYTESTS_SCRIPTED_ERRORS_FROM_BEFORE_PLAY_SECONDS), side, PLAYTESTS_SCRIPTED_LOGS_TIMEOUT_MS);
            try { for (const e of JSON.parse(read.text)) errors.push(`${side}: ${e.m}`); } catch { /* unreadable log */ }
          }
          logged.push(...errors);
          playErrors = [...(playErrors ?? []), ...errors];
        } finally {
          // A Studio that went away has no Play to stop.
          const stopped = playCrashed || lost ? null : await callPlay('start_stop_play', { target_studio_id: target, is_start: false }).catch(() => null);
          // Still in Play (the machine's link dropped): never kept warm; closing it retries the stop (strand).
          if (!playCrashed && (!stopped || stopped.isError)) out.playNotStopped = true;
          lap('stop');
        }
      }
      // One report for the copy: every session's cases.
      if (reports.length) out.suiteReport = mergeReports(reports);
      if (logged.length) out.errors = logged.slice(-PLAYTESTS_SCRIPTED_MAX_ERRORS);
      // PLAYTESTS_SCRIPTED_ASSET_FAULT_PATTERN: what this game's assets did in Play on this machine (reported only).
      if (playErrors) {
        const noted = reportAssetLoads(project, target ? machineOf(target) : slot.machine, playErrors);
        if (noted.asset) out.asset_warning = noted.asset;
        if (noted.audio) out.audio_warning = noted.audio;
      }
      out.timing = timing;
      return out;
    } catch (e) {
      out.error = errorText(e);
      out.timing = timing;
      if (!testsBegan && !cancelledWhy(callCtx) && MACHINE_FAULT.test(out.error)) out.machineFault = (target ? machineOf(target) : slot.machine) || '?';
      if (playCrashed && !cancelledWhy(callCtx)) out.playCrash = (target ? machineOf(target) : slot.machine) || '?';
      // The copy stopped answering or its machine dropped after the tests were written in (PLAYTESTS_SCRIPTED_COPY_LOST_PATTERN):
      // what answered keeps its results; the rest go back in line (runShare), or fail as not run if they don't.
      if (testsBegan && !playCrashed && !cancelledWhy(callCtx) && (/** @type {*} */ (e)?.copyLost || COPY_LOST.test(out.error))) {
        const machine = (target ? machineOf(target) : slot.machine) || '?';
        const why = out.error.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS);
        const left = suites.filter((name) => !answered.has(name));
        out.copyLost = { machine, why, suites: left, units: Boolean(unit && !out.unitReport) };
        out.partial = reports.length ? mergeReports(reports) : null;
        const notRun = left.length ? [{ Ok: false, Cases: left.map((name) => ({ Suite: name, Case: '(not run)', Side: 'Server', Status: 'fail', Message: fill(PLAYTESTS_SCRIPTED_COPY_LOST_NOT_RUN_TEXT, { machine, why }) })) }] : [];
        if (reports.length || notRun.length) out.suiteReport = mergeReports([...reports, ...notRun]);
      }
      return out;
    } finally {
      // run_playtest network: the copy's own value back and the machine's settings file checked (put back if anything
      // wrote it since), before the copy closes; a copy that went away is only checked from its machine.
      if (lagged && out.network) {
        try {
          out.network.check = await network.restore({ target: lost || playCrashed ? null : target, copy: /** @type {string} */ (target), machine: lagged.machine, value: lagged.value, label, solo: lagged.solo });
        } catch (e) { out.network.restore_error = e instanceof Error ? e.message : String(e); }
      }
      // How long a copy holds its slot, for the wait estimate (only copies that opened: a failed open says nothing about it).
      if (target) { holds.push(now() - slotAt); holds.splice(0, Math.max(0, holds.length - PLAYTESTS_SCRIPTED_ESTIMATE_SAMPLES)); }
      // A multi-client copy's test Studios are gone (multiSession): it goes on as any copy, with one slot, and gives back
      // the room it held for them under its machine's test copies.
      if (weight > 1 && target) need('testCopies').copies.reserve?.(target, 0);
      if (slot.weight > 1) giveSlot(slot.machine, slot.weight - 1);
      // stop() may have closed it already.
      const open = target !== null && openCopies.has(target);
      // A copy on a machine that no longer takes playtests (it dropped, signed out, or Playtests here went off) is not kept.
      const left = slot.machine !== null && slot.machine !== '' && !machinesNow().some((m) => m.id === slot.machine);
      const notKept = !open ? null : left ? `'${slot.machine}' no longer takes playtests` : warmRefusal({ sha256, runs, out });
      // With runs waiting in line, the copy goes on to one of the same game (handOn), else closes for them.
      const taker = open && !notKept ? handOnTo(project.id, setup, /** @type {string} */ (slot.machine)) : -1;
      const reusable = { project: project.id, name: project.name, target: /** @type {string} */ (target), machine: /** @type {string} */ (slot.machine), sha256: /** @type {string} */ (sha256), setup, runs };
      if (taker >= 0) {
        say(`handing ${target} to the next run of ${project.name} in line`);
        handOn({ ...reusable, since: now(), timer: null }, taker);
        out.handed_on = true;
      } else if (open && !notKept && !someoneWaits()) {
        say(`keeping ${target} warm for the next run of ${project.name}`);
        keepWarm(reusable);
        out.kept_warm = true;
      } else {
        say(target ? `closing ${target}` : 'done');
        if (open) await closeCopy(/** @type {string} */ (target), label, `${label} is done with it (not kept warm: ${notKept ?? 'someone is waiting in line for a copy'})`).catch(() => {});
        giveSlot(slot.machine, Math.min(1, slot.weight));
      }
      group.phase = 'done';
    }
  }

  /**
   * One copy's share of a run (runInCopy). A copy whose machine could not run a playtest before any test ran (its Studio
   * tools missing or not listed, or Playtests here turned off meanwhile: PLAYTESTS_SCRIPTED_MACHINE_FAULT_PATTERN) is not
   * a test failure: the share goes back to the front of the line for another machine (never one that failed it, while
   * another can take playtests), at most PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES times, each a Decision. A copy whose
   * Studio went away as Play started, before any suite was sent (PLAYTESTS_SCRIPTED_PLAY_CRASH_PATTERN), goes back to
   * the front of the line too, any machine (the crash is Studio's), at most PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES times.
   * @param {Project} project @param {*} tests @param {string} label @param {RunCallCtx} callCtx @param {*} opts runInCopy's options
   * @returns {Promise<Record<string, *>>}
   */
  async function runShare(project, tests, label, callCtx, opts) {
    /** @type {Set<string>} machines that could not run this share */
    const avoid = new Set();
    let crashes = 0;
    let losses = 0;
    /** @type {{from: string, why: string, suites: string[], units: boolean, partial: Record<string, *>|null, r: Record<string, *>}|null} the copy lost mid-run (PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES) */
    let carried = null;
    let share = opts;
    const who = callCtx.runId ? `${label} (${callCtx.runId})` : label;
    /** The answer: with a lost copy's results ahead of the copy that ran its suites again. @param {Record<string, *>} r @param {boolean} again */
    const answer = (r, again) => {
      if (!carried) return r;
      const c = carried;
      const errors = [...(c.r.errors ?? []), ...(r.errors ?? [])];
      const what = [...(c.units ? ['the unit tests'] : []), ...c.suites].join(', ');
      return {
        ...r,
        ...(c.r.unitReport ? { unitReport: c.r.unitReport } : {}),
        ...(c.partial || r.suiteReport ? { suiteReport: mergeReports([c.partial, r.suiteReport].filter(Boolean)) } : {}),
        ...(errors.length ? { errors: errors.slice(-PLAYTESTS_SCRIPTED_MAX_ERRORS) } : {}),
        notes: [...(c.r.notes ?? []), ...(r.notes ?? []), ...(again ? [fill(PLAYTESTS_SCRIPTED_COPY_LOST_TEXT, { suites: what, to: r.target_studio_id ? machineOf(r.target_studio_id) : '?', from: c.from, why: c.why })] : [])],
      };
    };
    for (let tries = 0; ; ) {
      const { machineFault, playCrash, copyLost, partial, ...r } = await runInCopy(project, tests, label, callCtx, { ...share, front: tries + crashes + losses > 0, avoid });
      if (cancelledWhy(callCtx) || stopping) return answer(r, false);
      if (copyLost && !copyLost.suites.length && !copyLost.units) {
        // Lost after every suite had answered (reading its logs, stopping Play): the results stand.
        activity.decide({
          constant: 'playtests.PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES', action: 'skip', machine: copyLost.machine, ...(r.target_studio_id ? { studio: r.target_studio_id } : {}),
          summary: `${who}: the copy on '${copyLost.machine}' stopped answering after every suite had answered (${copyLost.why}); their results stand, nothing runs again`,
          detail: { label, run: callCtx.runId ?? null, machine: copyLost.machine, error: r.error },
        });
        const kept = { ...r };
        delete kept.error;
        return answer(kept, false);
      }
      if (copyLost && losses < PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES) {
        losses++;
        avoid.add(copyLost.machine);
        carried = { from: copyLost.machine, why: copyLost.why, suites: copyLost.suites, units: copyLost.units, partial: carried ? mergeReports([carried.partial, partial].filter(Boolean)) : partial, r: carried ? answer(r, false) : r };
        activity.decide({
          constant: 'playtests.PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES', action: 'other', machine: copyLost.machine, ...(r.target_studio_id ? { studio: r.target_studio_id } : {}),
          summary: `${who}: the copy on '${copyLost.machine}' stopped answering mid-run (${copyLost.why}); ${[...(copyLost.units ? ['the unit tests'] : []), ...copyLost.suites].join(', ')} go back to the front of the line for another machine (${losses} of at most ${PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES}); what answered keeps its results`,
          detail: { label, run: callCtx.runId ?? null, machine: copyLost.machine, studio: r.target_studio_id ?? null, suites: copyLost.suites, units: copyLost.units, error: r.error },
        });
        share = { ...share, unit: copyLost.units, suites: copyLost.suites, sessions: share.sessions.map((/** @type {string[]} */ x) => x.filter((name) => copyLost.suites.includes(name))).filter((/** @type {string[]} */ x) => x.length), clip: false };
        continue;
      }
      if (playCrash && crashes < PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES) {
        crashes++;
        activity.decide({
          constant: 'playtests.PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES', action: 'other', machine: playCrash, ...(r.target_studio_id ? { studio: r.target_studio_id } : {}),
          summary: `${callCtx.runId ? `${label} (${callCtx.runId})` : label}: the copy's Studio on '${playCrash}' went away as Play started, before any suite ran (${String(r.error).slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}); back to the front of the line for a fresh copy (${crashes} of at most ${PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES})`,
          detail: { label, run: callCtx.runId ?? null, machine: playCrash, studio: r.target_studio_id ?? null, error: r.error },
        });
        continue;
      }
      if (!machineFault || tries >= PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES) return answer(r, !r.error);
      tries++;
      avoid.add(machineFault);
      activity.decide({
        constant: 'playtests.PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES', action: 'other', machine: machineFault,
        summary: `${callCtx.runId ? `${label} (${callCtx.runId})` : label}: '${machineFault}' could not run it before any test ran (${String(r.error).slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}); back to the front of the line for another machine (${tries} of at most ${PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES})`,
        detail: { label, run: callCtx.runId ?? null, machine: machineFault, error: r.error },
      });
    }
  }

  // ------------------------------------------------------------ one game

  /**
   * @param {Project} project @param {Record<string, *>} args @param {RunCallCtx} callCtx
   * @param {(target: string) => void} onOpened
   */
  async function runProject(project, args, callCtx, onOpened) {
    const started = now();
    const label = fill(PLAYTESTS_SCRIPTED_RUN_LABEL, { project: project.name });
    const repoDir = path.dirname(project.projectPath);
    const tests = discoverTests(repoDir, files);
    const available = suiteNames(tests);
    const base = { project: { id: project.id, name: project.name } };
    const allSuites = args.suites == null || args.suites === 'all';
    const wantUnits = args.unit !== false && (args.unit === true || (allSuites && PLAYTESTS_SCRIPTED_UNITS_WITH_ALL_SUITES)) && tests.units.length > 0;
    /** @type {string[]} */
    let suites = allSuites ? available : (Array.isArray(args.suites) ? args.suites : [args.suites]).map(String);
    if (args.unit === true && args.suites == null) suites = [];
    // `-- manual` suites run only when named (PLAYTESTS_SCRIPTED_MANUAL_LINE): a suites 'all' pass leaves them out.
    const manual = allSuites ? suites.filter((name) => suiteManual(tests, name)) : [];
    if (manual.length) suites = suites.filter((name) => !manual.includes(name));
    const manualOut = manual.length ? { manual_skipped: manual, manual_note: manualSkippedText(manual) } : {};
    if (!hasHarness(tests)) {
      return { ...base, ok: false, error: `${project.name} has no PlayTest harness with a ${RUNNER_MODULE} (looked for PlayTest/${SERVER_MODULE}.lua, ${CLIENT_MODULE}.lua and ${RUNNER_MODULE}.lua under ${repoDir}/src).` };
    }
    if (!wantUnits && !suites.length && manual.length) return { ...base, ok: true, ...manualOut };
    if (!wantUnits && !suites.length) {
      return { ...base, ok: true, untested: `no PlayTest/${UNITS_FOLDER} or PlayTest/${SUITES_FOLDER} modules${args.unit === true ? ` (unit: true, but PlayTest/${UNITS_FOLDER} is empty)` : ''}`, available: { units: tests.units.map((u) => u.name), suites: available } };
    }
    const code = await codeInfo(repoDir, git);
    // Multi-client suites (`-- clients = N`, or clients: N for every suite asked) play apart from the rest: in a copy of
    // their own, each in a multiplayer test of its own (never packed with others), at most maxClients() clients.
    const askedClients = args.clients == null ? null : Math.max(1, Math.trunc(Number(args.clients)) || 1);
    const wantsClients = (/** @type {string} */ name) => askedClients ?? suiteClients(tests, name);
    const most = maxClients();
    const over = suites.filter((name) => wantsClients(name) > most);
    if (over.length) {
      activity.decide({
        rule: 'playtests.scripted.maxClients', action: 'other',
        summary: `${label}: ${over.join(', ')} asked for more than ${most} clients; they play with ${most}`, detail: { suites: over, most },
      });
    }
    /** @type {Map<number, string[]>} multi-client suites by their number of clients */
    const multi = new Map();
    for (const name of suites) {
      const n = Math.min(wantsClients(name), most);
      if (n > 1) multi.set(n, [...(multi.get(n) ?? []), name]);
    }
    const solo = suites.filter((name) => Math.min(wantsClients(name), most) <= 1);
    const asked = Math.max(1, Math.min(Number(args.copies) || PLAYTESTS_SCRIPTED_DEFAULT_COPIES, maxCopies(), Math.max(1, solo.length)));
    // From here to taking the slots (runInCopy, up to its first wait) nothing waits, so the count holds.
    const { copies, why } = solo.length > 1 ? copiesNow(asked, label, solo.length) : { copies: asked, why: null };
    // The suites each asked-for copy would run; a packed copy runs those of several, each in a Play session of its own.
    const wanted = solo.length ? partition(solo, asked) : (multi.size ? [] : [[]]);
    /** @type {string[][][]} */
    const buckets = Array.from({ length: Math.min(copies, wanted.length) }, () => []);
    wanted.forEach((g, i) => buckets[i % buckets.length].push(g));
    const packed = why ? fill(PLAYTESTS_SCRIPTED_PACKED_TEXT, { copies: `${buckets.length} ${buckets.length === 1 ? 'copy' : 'copies'}`, asked, why }) : null;
    // Each copy's share: the solo copies first (they take their slots before a multi-client copy waits for its), then one
    // copy per number of clients with each of its suites in a multiplayer test of its own.
    /** @type {{sessions: string[][], clients: number}[]} */
    const shares = [...buckets.map((sessions) => ({ sessions, clients: 1 })), ...[...multi].map(([clients, names]) => ({ sessions: names.map((name) => [name]), clients }))];
    const first = (/** @type {number} */ i) => i === 0 || !PLAYTESTS_SCRIPTED_UNITS_ON_FIRST_COPY_ONLY;
    const runs = await Promise.all(shares.map((share, i) => runShare(project, tests, label, callCtx, {
      unit: wantUnits && first(i), filter: args.filter, overrides: args.overridePlan ?? null, lag: Number(args.networkLag) || 0, suites: share.sessions.flat(), sessions: share.sessions, suiteTimeoutMs: PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS,
      // Emulated devices are the copy's own Play client's; a multi-client test's clients are Studios of their own (its clip
      // records its first player's Studio).
      // `-- wire = true` meters a multi-client suite's clients (PLAYTESTS_SCRIPTED_WIRE_LINE); a suite without clients has no meter.
      ...(share.clients > 1 ? { clients: share.clients, clip: args.clip === true && first(i), wired: share.sessions.flat().filter((name) => suiteWire(tests, name)) } : { device: args.device, orientation: args.orientation, clip: args.clip === true && first(i) }), onOpened,
    }).then((r) => (share.clients > 1 ? { ...r, clients: share.clients } : r))));
    const unitReports = runs.map((r) => r.unitReport).filter(Boolean);
    const suiteReports = runs.map((r) => r.suiteReport).filter(Boolean);
    /** @type {Record<string, *>} */
    const out = {
      ...base,
      // TEST_COPIES_ROJO_SYNC: a copy synced as it opened (or re-synced when reused warm) holds the project's files on disk.
      code: { commit: code.commit, uncommitted_files: code.uncommitted, note: runs.length && runs.every((r) => r.rojo_sync?.synced || r.resynced?.synced)
        ? "Game code is the project's files on disk, synced into each copy before it ran; the harness and tests were written in from disk."
        : "Game code is the copy's (the saved place); the harness and tests were written in from disk." },
      ...(unitReports.length ? { units: summarize(unitReports) } : {}),
      ...(unitReports[0]?.BootProblems ? { boot_problems: unitReports[0].BootProblems.slice(0, PLAYTESTS_SCRIPTED_BOOT_PROBLEMS_SHOWN) } : {}),
      ...(suiteReports.length ? { suites: summarize(suiteReports) } : {}),
      ...(runs.some((r) => r.wire) ? { wire: runs.flatMap((r) => r.wire || []) } : {}),
      ...(runs.some((r) => r.notes) ? { notes: runs.flatMap((r) => r.notes || []) } : {}),
      ...manualOut,
      ...(runs.some((r) => r.errors) ? { errors: runs.flatMap((r) => r.errors || []).slice(0, PLAYTESTS_SCRIPTED_MAX_ERRORS) } : {}),
      ...(runs.some((r) => r.error) ? { error: runs.filter((r) => r.error).map((r) => r.error).join('; ') } : {}),
      // PLAYTESTS_SCRIPTED_ASSET_FAULT_PATTERN: assets a copy failed to load (checks that need them may be off).
      ...(runs.some((r) => r.asset_warning) ? { asset_warning: runs.filter((r) => r.asset_warning).map((r) => r.asset_warning).join('; ') } : {}),
      // TEST_COPIES_STALE_SOURCE_TEXT: a copy built while the project's sync was down: its results may test old code.
      ...(runs.some((r) => r.stale_source) ? { stale_source: true } : {}),
      ...(runs.some((r) => r.overrides) ? { overrides: /** @type {*} */ (runs.find((r) => r.overrides)).overrides } : {}),
      // run_playtest network: the delay, and per copy where it played and what its machine's Studio settings held after.
      ...(args.networkLag ? { network: { incomingReplicationLag: args.networkLag } } : {}),
      ...(runs.some((r) => r.audio_warning) ? { audio_warning: /** @type {*} */ (runs.find((r) => r.audio_warning)).audio_warning } : {}),
      ...(runs.some((r) => r.kept_warm) ? { kept_warm: runs.filter((r) => r.kept_warm).map((r) => r.target_studio_id) } : {}),
      ...(runs.some((r) => r.handed_on) ? { handed_on: runs.filter((r) => r.handed_on).map((r) => r.target_studio_id) } : {}),
      copies: runs.map((r) => ({ target_studio_id: r.target_studio_id, ...(r.clients ? { clients: r.clients } : {}), ...(r.warm ? { warm: 'reused' } : {}), ...(r.resynced ? { resynced: r.resynced } : {}), timing: r.timing, ...(r.warning ? { warning: r.warning } : {}), ...(r.stale_source ? { stale_source: true } : {}), ...(r.rojo_sync ? { rojo_sync: r.rojo_sync } : {}), ...(r.deviceError ? { device_error: r.deviceError } : {}), ...(r.clipError ? { clip_error: r.clipError } : {}), ...(r.clipWarning ? { clip_warning: r.clipWarning } : {}), ...(r.asset_warning ? { asset_warning: r.asset_warning } : {}), ...(r.audio_warning ? { audio_warning: r.audio_warning } : {}), ...(r.network ? { network: r.network } : {}) })),
      ...(runs.find((r) => r.clip) ? { clip: runs.find((r) => r.clip)?.clip } : {}),
      ...(packed ? { packed: true, packed_note: packed } : {}),
      seconds: round((now() - started) / SECOND),
    };
    out.ok = !out.error && !(out.units?.failed) && !(out.suites?.failed);
    if (!args.verbose) {
      if (out.units) delete out.units.lines;
      if (out.suites && out.suites.failed === 0) delete out.suites.lines;
    }
    return out;
  }

  /**
   * Where a run's report goes, fixed when the run starts so it can be named while the run is going.
   * @param {string} game the project's name, or 'all' @param {number} startedAt @param {string} id the run's id
   */
  function reportBase(game, startedAt, id) {
    const when = new Date(startedAt);
    const stamp = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}-${pad(when.getHours())}${pad(when.getMinutes())}`;
    const name = String(game || 'game').replace(/[^A-Za-z0-9-]+/g, '-'); // not-a-rule: file-name pattern
    return path.join(reportDir(), `${name}-${stamp}-${id.replace(/^run_/, '')}`);
  }

  /** @param {Record<string, *>[]} results @param {string} base from reportBase */
  function writeReport(results, base) {
    const when = new Date(now());
    files.mkdir(path.dirname(base));
    files.writeFile(`${base}.md`, reportMarkdown(results, { when }));
    files.writeFile(`${base}.json`, `${JSON.stringify(results, null, 2)}\n`);
    return { markdown: `${base}.md`, json: `${base}.json` };
  }

  /** Every Rojo project whose repo holds tests, one per repo (PLAYTESTS_SCRIPTED_ALL_MEANS_ONE_PER_REPO). @returns {Project[]} */
  function allProjects() {
    const projects = need('projects');
    const seen = new Set();
    /** @type {Project[]} */
    const out = [];
    for (const listed of projects.list?.() ?? []) {
      const found = projects.find(listed.id);
      const project = 'project' in found ? found.project : null;
      if (!project?.projectPath) continue;
      const repo = path.dirname(project.projectPath).toLowerCase();
      if (PLAYTESTS_SCRIPTED_ALL_MEANS_ONE_PER_REPO && seen.has(repo)) continue;
      seen.add(repo);
      out.push(project);
    }
    return out;
  }

  // ------------------------------------------------------------ recent runs

  /** @type {TestRun[]} newest first */
  const recent = [];
  /** @type {Map<string, Record<string, *>>} a recent run's whole answer, by run id (result_of) */
  const answers = new Map();
  /** @type {Map<string, string>} the MCP session that started a recent run, by run id (result_of: 'last') */
  const sessions = new Map();
  /** Forgets answers and sessions of runs no longer in recent. */
  const prune = () => {
    const keep = new Set(recent.map((r) => r.id));
    for (const id of [...answers.keys()]) if (!keep.has(id)) answers.delete(id);
    for (const id of [...sessions.keys()]) if (!keep.has(id)) sessions.delete(id);
  };
  // The recent runs and their answers are kept in the data folder (PLAYTESTS_SCRIPTED_RUNS_FILE), so result_of finds them after a restart.
  const runsFile = ctx.dataDir ? path.join(ctx.dataDir, PLAYTESTS_SCRIPTED_RUNS_FILE) : null;
  const bootAt = new Date(now()).toISOString();
  // Written without holding the gateway up: the file is over a megabyte with its kept answers, and writing it in one
  // go took about 60 ms at every run's start and end (a burst of runs froze the app, 2026-12-06). One write at a time;
  // a save asked for while one is written writes the latest state once it is done.
  /** @type {Promise<void>|null} */
  let saving = null;
  let saveAgain = false;
  const saveRuns = () => {
    if (!runsFile) return Promise.resolve();
    if (saving) { saveAgain = true; return saving; }
    saving = (async () => {
      do {
        saveAgain = false;
        try {
          const kept = Object.fromEntries(recent.filter((r) => answers.has(r.id)).map((r) => [r.id, answers.get(r.id)]));
          const text = `${JSON.stringify({ runs: recent, answers: kept })}\n`;
          await fs.promises.mkdir(path.dirname(runsFile), { recursive: true });
          await fs.promises.writeFile(`${runsFile}.tmp`, text, 'utf8');
          await fs.promises.rename(`${runsFile}.tmp`, runsFile);
        } catch (e) {
          activity.event({ type: 'run-playtest', message: `could not save ${PLAYTESTS_SCRIPTED_RUNS_FILE}: ${errorText(e)}` });
        }
      } while (saveAgain);
    })().finally(() => { saving = null; });
    return saving;
  };
  /** The write in flight, if any (stop() waits for it: the last state reaches the file). */
  const flushRuns = () => saving ?? Promise.resolve();
  if (runsFile) {
    try {
      const saved = JSON.parse(fs.readFileSync(runsFile, 'utf8'));
      for (const r of (Array.isArray(saved?.runs) ? saved.runs : []).slice(0, PLAYTESTS_SCRIPTED_RECENT_RUNS)) {
        if (!r?.id) continue;
        if (r.state === 'running') {
          // Still going when the gateway stopped: its copies were closed with it.
          r.state = 'failed';
          r.finishedAt = bootAt;
          answers.set(r.id, { ok: false, error: `This run was cut off: the gateway restarted at ${bootAt} while it ran. Re-run it.` });
        } else if (saved.answers?.[r.id]) answers.set(r.id, saved.answers[r.id]);
        recent.push(r);
      }
    } catch { /* none kept yet */ }
  }

  /**
   * open_test_copy's harness option: writes the game's PlayTest harness and its unit modules and suites from the repo
   * on disk into an open copy, as run_playtest does (an existing Runner is replaced), so a hand-driven playtest has the
   * Runner too. Never throws: the answer says what went in or why not.
   * @param {string} projectRef @param {string} target
   * @returns {Promise<{ok: true, units: number, suites: string[], note: string}|{ok: false, error: string}>}
   */
  async function injectHarness(projectRef, target) {
    const found = deps.projects?.find(projectRef);
    if (!found || !('project' in found)) return { ok: false, error: found && 'error' in found ? found.error : `No Rojo project '${projectRef}'.` };
    const project = found.project;
    const repoDir = path.dirname(project.projectPath);
    const tests = discoverTests(repoDir, files);
    if (!hasHarness(tests)) return { ok: false, error: `${project.name} has no PlayTest harness with a ${RUNNER_MODULE} (looked for PlayTest/${SERVER_MODULE}.lua, ${CLIENT_MODULE}.lua and ${RUNNER_MODULE}.lua under ${repoDir}/src).` };
    try {
      const injected = await writeTests(target, tests);
      if (injected.isError || !/^OK /.test(injected.text)) return { ok: false, error: `writing the harness into the copy failed: ${injected.text.slice(0, PLAYTESTS_SCRIPTED_INJECT_FAILURE_CHARS)}` };
    } catch (e) {
      return { ok: false, error: `writing the harness into the copy failed: ${e instanceof Error ? e.message : e}` };
    }
    activity.event({ type: 'run-playtest', machine: machineOf(target), studio: target, message: `wrote ${project.name}'s PlayTest harness and tests into ${target} (open_test_copy harness: true)` });
    return { ok: true, units: tests.units.length, suites: suiteNames(tests), note: "The harness and tests were written in from disk; the game code is the copy's (the saved place)." };
  }

  /**
   * A running run's state for its caller: queued, opening or running, what each copy is doing, and how to collect it.
   * @param {TestRun} run @returns {Record<string, *>}
   */
  function stateAnswer(run) {
    const entry = live.get(run.id);
    const going = (entry?.groups ?? []).filter((g) => g.phase !== 'done');
    const state = going.some((g) => g.phase === 'running') ? 'running' : going.length && going.every((g) => g.phase === 'queued') ? 'queued' : 'opening';
    const doing = going.length ? going.map((g) => g.doing).filter(Boolean).join('; ') : entry?.doing ?? '';
    // The front-most of its copies still in line: its place and about how long until it gets a copy.
    const places = going.map(positionOf).filter((p) => p !== null);
    const position = places.length ? Math.min(...places) : null;
    const soFar = (entry?.groups ?? []).reduce((t, g) => ({ passed: t.passed + (g.tally?.passed ?? 0), failed: t.failed + (g.tally?.failed ?? 0) }), { passed: 0, failed: 0 });
    return {
      ok: true, run: run.id, state, project: run.project, startedAt: run.startedAt,
      ...(doing ? { doing } : {}), ...(position !== null ? { queue: { position, estimatedWaitSeconds: estimateSeconds(position) } } : {}), copies: run.copies,
      ...(soFar.passed + soFar.failed ? { soFar } : {}),
      ...(run.report ? { report: run.report } : {}),
      next: fill(PLAYTESTS_SCRIPTED_COLLECT_TEXT, { project: run.project, run: run.id, seconds: collectWaitSeconds() }),
    };
  }

  /** result_of's wait when the agent gives no wait_seconds (playtests.scripted.collectWaitSeconds, at most PLAYTESTS_SCRIPTED_RESULT_OF_WAIT_SECONDS). */
  const collectWaitSeconds = () => Math.min(PLAYTESTS_SCRIPTED_RESULT_OF_WAIT_SECONDS, Math.max(0, Number(ctx.rules.get('playtests.scripted.collectWaitSeconds') ?? PLAYTESTS_SCRIPTED_RESULT_OF_WAIT_SECONDS)));

  /**
   * One progress line for a waiting result_of (PLAYTESTS_SCRIPTED_RESULT_OF_PROGRESS_MS): state, place in line and wait,
   * what each copy is doing (suite, Play session), cases so far.
   * @param {TestRun} run
   */
  function progressLine(run) {
    const a = stateAnswer(run);
    const parts = [`${run.id} ${a.state}`];
    if (a.queue) parts.push(`${a.queue.position === 1 ? 'next in line' : `${a.queue.position - 1} ahead in line`}, about ${Math.max(1, Math.round((a.queue.estimatedWaitSeconds * SECOND) / MINUTE))} min`);
    if (a.doing) parts.push(a.doing);
    if (a.soFar) parts.push(`so far ${a.soFar.passed} passed, ${a.soFar.failed} failed`);
    return parts.join(' | ');
  }

  /**
   * result_of: an earlier run's answer, for a background run (async) or an agent whose call was cut off before it came back.
   * A run id, or 'last': the newest run of the project from this agent's session (else anyone's). A run still going is
   * waited for up to waitSeconds (wait_seconds, at most PLAYTESTS_SCRIPTED_RESULT_OF_WAIT_SECONDS; else
   * playtests.scripted.collectWaitSeconds) and answered the moment it ends, else its state. While it waits, a progress
   * line goes out on the call's stream every PLAYTESTS_SCRIPTED_RESULT_OF_PROGRESS_MS; the caller cancelling the call
   * (notifications/cancelled) ends the wait at once, and the run goes on.
   * @param {string} which @param {string} query the project asked for @param {RunCallCtx} callCtx @param {number} waitSeconds
   * @returns {Promise<{value: Record<string, *>, isError: boolean}>}
   */
  async function resultOf(which, query, callCtx, waitSeconds) {
    // Runs are kept under the project's name (or 'all'); the agent may have named it by id or label.
    const found = query.toLowerCase() === 'all' ? null : deps.projects?.find(query);
    const name = (found && 'project' in found ? found.project.name : query).toLowerCase();
    const ofProject = (/** @type {TestRun} */ r) => r.project.toLowerCase() === name;
    /** @type {TestRun|undefined} */
    let run;
    if (which === 'last') {
      const mine = recent.filter((r) => ofProject(r));
      run = mine.find((r) => callCtx.session && sessions.get(r.id) === callCtx.session) ?? mine[0];
    } else run = recent.find((r) => r.id === which);
    if (!run) {
      const known = recent.filter((r) => ofProject(r)).map((r) => `${r.id} (${r.state}, started ${r.startedAt})`);
      return { value: { ok: false, error: `No run_playtest ${which === 'last' ? `of ${query}` : which} is kept: it ran before the gateway restarted at ${bootAt}, or it is older than the last ${PLAYTESTS_SCRIPTED_RECENT_RUNS} runs. Re-run it.${known.length ? ` Recent runs: ${known.join('; ')}.` : ''}` }, isError: true };
    }
    const entry = live.get(run.id);
    if (run.state === 'running' && entry && waitSeconds > 0) {
      const sink = callCtx.progress;
      if (sink) { entry.sinks.add(sink); sink(`${run.id}: ${entry.doing || 'running'}`); }
      const push = callCtx.push;
      let waitingNow = true;
      const report = () => { if (waitingNow && run.state === 'running') push?.(progressLine(run)); };
      report();
      const timer = push ? (deps.every ?? setInterval)(report, PLAYTESTS_SCRIPTED_RESULT_OF_PROGRESS_MS) : null;
      timer?.unref?.();
      try { await waitAtMost(entry.done, waitSeconds * SECOND, callCtx.signal); } finally { waitingNow = false; if (timer) clearInterval(timer); if (sink) entry.sinks.delete(sink); }
    }
    if (run.state === 'running') return { value: stateAnswer(run), isError: false };
    const value = answers.get(run.id) ?? { ok: run.state !== 'failed', games: run.games };
    return { value: { ...value, run: run.id, state: run.state }, isError: !value.ok };
  }
  /**
   * cancel: ends a run for the agent session that started it (PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY). Its shares still in
   * line leave it now; a copy it is using has Play stopped (and a multi-client test's Studios ended) and closes. Each
   * share stops at its next step, and the run answers PLAYTESTS_SCRIPTED_CANCEL_TEXT to whoever collects it.
   * @param {string} id @param {RunCallCtx} callCtx @returns {{value: Record<string, *>, isError: boolean}}
   */
  function cancelRun(id, callCtx) {
    const run = recent.find((r) => r.id === id);
    if (!run) return { value: { ok: false, error: `No run_playtest ${id} is kept: it ran before the gateway restarted at ${bootAt}, or it is older than the last ${PLAYTESTS_SCRIPTED_RECENT_RUNS} runs.` }, isError: true };
    // PLAYTESTS_SCRIPTED_CANCEL_WHEN_OWNER_GONE: a run whose session has ended may be cancelled by any session.
    const owner = sessions.get(id);
    const clients = /** @type {*} */ (router)?.clients;
    clients?.list?.(); // drops sessions silent past NETWORK_MCP_CLIENT_STALE_MINUTES first
    const ownerGone = PLAYTESTS_SCRIPTED_CANCEL_WHEN_OWNER_GONE && Boolean(owner) && Boolean(clients?.sessions) && !clients.sessions.has(owner);
    const byOwner = Boolean(callCtx.session) && owner === callCtx.session;
    if (PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY && (!callCtx.session || (!byOwner && !ownerGone))) {
      activity.decide({
        constant: 'playtests.PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY', action: 'refuse',
        summary: `Refused to cancel ${run.label} (${id}): only the agent session that started it may cancel it`, detail: { run: id, project: run.project },
      });
      return { value: { ok: false, run: id, error: `Only the session that started ${id} may cancel it.` }, isError: true };
    }
    const entry = live.get(id);
    if (run.state !== 'running' || !entry) return { value: { ok: false, run: id, state: run.state, error: `${id} already ended (${run.state}).` }, isError: true };
    cancelled.add(id);
    // Its shares still waiting for a slot leave the line; those waiting for room or their launch turn end at their next look.
    let dropped = 0;
    for (const w of [...slotQueue]) {
      if (!entry.groups.includes(w.group)) continue;
      slotQueue.splice(slotQueue.indexOf(w), 1);
      w.reject(new Error(PLAYTESTS_SCRIPTED_CANCEL_TEXT));
      dropped += 1;
    }
    deps.testCopies?.copies?.wakeWaiters?.();
    // The copies it is using: taken from the run now (it closes none of them again), Play stopped, then closed.
    const targets = run.copies.filter((t) => openCopies.has(t));
    for (const t of targets) openCopies.delete(t);
    const why = byOwner ? 'its run was cancelled by the session that started it' : 'its run was cancelled by another session: the one that started it has ended';
    activity.decide({
      constant: 'playtests.PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY', action: targets.length ? 'close' : 'other',
      summary: targets.length
        ? `${run.label} (${id}) cancelled by ${byOwner ? 'the session that started it' : 'another session (the one that started it has ended)'}: Play stops and ${targets.join(', ')} ${targets.length === 1 ? 'closes' : 'close'}${dropped ? `; ${dropped} of its copies still in line left it` : ''}`
        : `${run.label} (${id}) cancelled by ${byOwner ? 'the session that started it' : 'another session (the one that started it has ended)'}: it left the line before it had a copy`,
      detail: { run: id, project: run.project, copies: targets.join(', '), dropped },
    });
    for (const t of targets) {
      void (async () => {
        await callPlay('start_stop_play', { target_studio_id: t, is_start: false }).catch(() => null);
        await deps.testCopies?.copies?.stopPlayChildren?.(t).catch(() => null);
        await closeCopy(t, run.label, why).catch(() => {});
      })();
    }
    admit();
    moved();
    return { value: { ok: true, run: id, cancelled: targets.length ? 'running' : 'queued', ...(targets.length ? { closing: targets } : {}), next: `It ends at its next step; result_of: '${id}' gives its answer.` }, isError: false };
  }

  /** @param {Record<string, *>} r @returns {RunGame} */
  const gameOf = (r) => ({
    project: String(r.project?.name ?? r.project ?? ''), ok: Boolean(r.ok), ...(r.untested ? { untested: String(r.untested) } : {}),
    units: r.units ? { passed: r.units.passed, failed: r.units.failed } : null,
    suites: r.suites ? { passed: r.suites.passed, failed: r.suites.failed } : null,
    failures: [...(r.units?.failures ?? []), ...(r.suites?.failures ?? [])].map((f) => f.line),
    ...(r.error ? { error: String(r.error) } : {}),
    ...(r.asset_warning ? { asset_warning: String(r.asset_warning) } : {}),
  });

  /** @type {Map<string, Live>} runs still going, by id */
  const live = new Map();

  /**
   * @param {Record<string, *>} args @param {RunCallCtx} callCtx
   * @returns {Promise<{value: Record<string, *>, isError: boolean}>}
   */
  async function toolRun(args, callCtx) {
    const query = String(args.project ?? '').trim();
    if (!query) return { value: { ok: false, error: "Name the project (see rojo_projects), or 'all'." }, isError: true };
    if (typeof args.cancel === 'string' && args.cancel.trim()) return cancelRun(args.cancel.trim(), callCtx);
    if (typeof args.result_of === 'string' && args.result_of.trim()) {
      const asked = args.wait_seconds == null ? collectWaitSeconds() : Number(args.wait_seconds);
      if (!Number.isFinite(asked) || asked < 0) return { value: { ok: false, error: `wait_seconds is 0 to ${PLAYTESTS_SCRIPTED_RESULT_OF_WAIT_SECONDS}.` }, isError: true };
      return resultOf(args.result_of.trim(), query, callCtx, Math.min(asked, PLAYTESTS_SCRIPTED_RESULT_OF_WAIT_SECONDS));
    }
    /** @type {Project[]} */
    let projects;
    if (query.toLowerCase() === 'all') projects = allProjects();
    else {
      const found = need('projects').find(query);
      if ('error' in found) return { value: { ok: false, error: found.error }, isError: true };
      projects = [found.project];
    }
    // overrides (PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY): checked and found now, so a bad one answers before any copy opens.
    const asked = parseOverrides(args.overrides, args.overrides_module);
    if (asked && 'error' in asked) return { value: { ok: false, error: asked.error }, isError: true };
    if (asked) {
      if (query.toLowerCase() === 'all' || projects.length !== 1) return { value: { ok: false, error: "overrides name one game's settings: run one project, not 'all'." }, isError: true };
      const where = resolveModule(projects[0].projectPath, String(args.overrides_module), files);
      if ('error' in where) return { value: { ok: false, error: where.error }, isError: true };
      args = { ...args, overridePlan: { module: String(args.overrides_module).trim(), path: where.path, overrides: asked.overrides } };
    }
    // network (PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE): checked now, so a bad value answers before any copy opens.
    if (args.network !== undefined && args.network !== null) {
      const lagAsked = parseNetwork(args.network);
      if ('error' in lagAsked) return { value: { ok: false, error: lagAsked.error }, isError: true };
      args = { ...args, networkLag: lagAsked.lag };
    }
    const background = typeof args.async === 'boolean' ? args.async : PLAYTESTS_SCRIPTED_ASYNC_DEFAULT;
    /** @type {() => void} */
    let placed = () => {};
    const isPlaced = new Promise((resolve) => { placed = () => resolve(undefined); });
    const { record, entry } = startRun(projects, args, callCtx, placed);
    if (!background) return entry.done;
    // In the background: answer once a copy is queued or opening (a run that ends before, such as one with no tests, answers whole).
    await Promise.race([entry.done, isPlaced]);
    if (entry.finished) return entry.done;
    entry.detached = true;
    if (callCtx.progress) entry.sinks.delete(callCtx.progress);
    return { value: stateAnswer(record), isError: false };
  }

  /**
   * Starts a run; it goes on to the end whoever waits for it.
   * @param {Project[]} projects @param {Record<string, *>} args @param {RunCallCtx} callCtx @param {() => void} placed
   * @returns {{record: TestRun, entry: Live}}
   */
  function startRun(projects, args, callCtx, placed) {
    const startedAt = now();
    /** @type {TestRun} */
    const record = {
      id: `run_${randomId()}`, label: projects.length === 1 ? fill(PLAYTESTS_SCRIPTED_RUN_LABEL, { project: projects[0].name }) : fill(PLAYTESTS_SCRIPTED_RUN_LABEL, { project: 'all' }),
      project: projects.length === 1 ? projects[0].name : 'all', state: 'running', startedAt: new Date(startedAt).toISOString(), finishedAt: null, seconds: null,
      intent: callCtx.intent ?? null, copies: [], games: [], report: null,
      ...(args.overridePlan ? { overrides: args.overridePlan.overrides.map((/** @type {*} */ o) => ({ key: o.key, new: o.value })) } : {}),
      ...(args.networkLag ? { network: { incomingReplicationLag: args.networkLag } } : {}),
    };
    // The report's name is fixed now, so the run can say where it will be while it runs.
    const base = args.report === true ? reportBase(record.project, startedAt, record.id) : null;
    if (base) record.report = { markdown: `${base}.md`, json: `${base}.json` };
    recent.unshift(record);
    recent.splice(PLAYTESTS_SCRIPTED_RECENT_RUNS);
    if (callCtx.session) sessions.set(record.id, callCtx.session);
    prune();
    saveRuns();
    // Every keep-alive names the run, so an agent whose call is cut off can ask for it (result_of). The lines go to
    // whoever waits on the run now: the call that started it until it answers, then each result_of call while it waits.
    const tail = base ? ` (report: ${base}.md)` : '';
    /** @type {Live} */
    const entry = { done: /** @type {*} */ (null), finished: false, detached: false, sinks: new Set(), groups: [], doing: '' };
    if (callCtx.progress) entry.sinks.add(callCtx.progress);
    live.set(record.id, entry);
    const progress = (/** @type {string} */ text) => {
      entry.doing = text;
      for (const sink of [...entry.sinks]) { try { sink(`${record.id}: ${text}${tail}`); } catch { /* a caller gone */ } }
    };
    progress('starting');
    const runCtx = { ...callCtx, runId: record.id, progress, started: () => record.copies.length > 0, placed, groups: entry.groups };
    activity.event({ type: 'run-playtest', message: `${record.label} started${record.intent ? ` (${record.intent})` : ''}${record.network ? `, with ${record.network.incomingReplicationLag} s of incoming replication lag` : ''}` });
    const onOpened = (/** @type {string} */ target) => { record.copies.push(target); };
    const go = async () => {
      /** @type {Record<string, *>[]} */
      let results = [];
      /** @type {Record<string, *>} */
      let value;
      try {
        if (projects.length === 1) {
          const result = await runProject(projects[0], args, runCtx, onOpened);
          results = [result];
          if (base) result.report = writeReport([result], base);
          value = result;
        } else {
          results = await Promise.all(projects.map((project) => runProject(project, { ...args, copies: args.copies || maxCopies() }, runCtx, onOpened)
            .catch((e) => ({ project: { id: project.id, name: project.name }, ok: false, error: errorText(e) }))));
          const tested = results.filter((r) => !r.untested);
          value = {
            ok: tested.every((r) => r.ok),
            seconds: round((now() - startedAt) / SECOND),
            failing: tested.filter((r) => !r.ok),
            passing: tested.filter((r) => r.ok).map((r) => ({ project: r.project.name, units: r.units ? `${r.units.passed}/${r.units.passed + r.units.failed}` : null, suites: r.suites ? `${r.suites.passed}/${r.suites.passed + r.suites.failed}` : null, seconds: r.seconds, ...(r.manual_note ? { manual_note: r.manual_note } : {}), ...(r.wire ? { wire: r.wire } : {}), ...(r.notes ? { notes: r.notes } : {}) })),
            no_tests: results.filter((r) => r.untested).map((r) => r.project.name),
          };
          if (base) value.report = writeReport(results, base);
        }
      } catch (e) {
        value = { ok: false, error: errorText(e) };
        results = [{ project: { name: record.project }, ...value }];
        // report: true writes one even for a run that broke, so the agent finds an answer there.
        if (base) { try { value.report = writeReport(results, base); } catch { /* the error answer still goes back */ } }
      }
      value.run = record.id;
      if (cancelled.delete(record.id)) { value.ok = false; value.cancelled = true; value.error = value.error ?? PLAYTESTS_SCRIPTED_CANCEL_TEXT; }
      answers.set(record.id, value);
      record.games = results.map(gameOf);
      record.finishedAt = new Date(now()).toISOString();
      record.seconds = round((now() - startedAt) / SECOND);
      record.report = value.report ?? null;
      if (value.overrides) record.overrides = value.overrides;
      record.state = !value.ok ? 'failed' : results.length && results.every((r) => r.untested) ? 'untested' : 'passed';
      entry.finished = true;
      live.delete(record.id);
      // A turn the run still holds (its copy lost, Play not stopped) has no one left to end it.
      try { deps.playtests?.playtests?.endTurnsOf?.('run', record.id); } catch { /* the answer still goes back */ }
      saveRuns();
      activity.event({ type: 'run-playtest', message: `${record.label} ${record.state} in ${record.seconds} s` });
      return { value, isError: !value.ok };
    };
    entry.done = go();
    return { record, entry };
  }

  const tool = {
    name: 'run_playtest',
    description: `Run a game's scripted tests in your own test copy: PlayTest/${UNITS_FOLDER} in Edit mode, then PlayTest/${SUITES_FOLDER} in Play, then the copy closes. Runs in the background: it answers at once with a run id. Do your other work first, then block on result_of: it answers the moment the run ends, or after ${collectWaitSeconds()} s with the state (then call it again). Never poll result_of in a loop or set sleep timers. When every playtest machine is full it waits its turn in line, so never retry. ${PLAYTESTS_SCRIPTED_DESCRIPTION_HINT}.`,
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: "Rojo project (rojo_projects), or 'all'." },
        suites: { description: "Suite names, or 'all' (default; leaves out suites with a '-- manual' line, which run only when named). [] runs units only.", anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }] },
        unit: { type: 'boolean', description: `Run PlayTest/${UNITS_FOLDER} first. Default: when suites is 'all'.` },
        filter: { type: 'string', description: 'Only unit modules whose name contains this.' },
        copies: { type: 'integer', minimum: 1, description: `Copies to spread suites over at once, at most the Copies per run setting; fewer while others wait in line, each share still in its own Play session. Default ${PLAYTESTS_SCRIPTED_DEFAULT_COPIES}.` },
        clients: { type: 'integer', minimum: 1, description: `Play every suite asked with a server and this many clients (at most the Players in a multiplayer test setting), each suite in its own test. A suite can ask itself with a '-- clients = N' line, and for its clients' network KB/s per phase with '-- wire = true'.` },
        device: { type: 'string', description: 'Emulated device during Play, as set_emulated_device.' },
        orientation: { type: 'string', enum: ['portrait', 'landscape'] },
        clip: { type: 'boolean', description: 'Record one clip of the suite run.' },
        report: { type: 'boolean', description: 'Also write a release-check report (.md and .json).' },
        verbose: { type: 'boolean', description: 'Every case line, not only failures.' },
        cancel: { type: 'string', description: 'Instead of running: end one of your own runs by its run id, or a run whose agent session has ended (queued: leaves the line; running: Play stops and its copies close).' },
        result_of: { type: 'string', description: `Instead of running: a run's answer by its run id, or 'last' for your newest run of project. Blocks until the run ends (up to wait_seconds), sending progress (place in line, the suite playing, passes and fails so far) every few seconds, else answers its state. Cancelling the call stops the wait; the run goes on.` },
        wait_seconds: { type: 'integer', minimum: 0, maximum: PLAYTESTS_SCRIPTED_RESULT_OF_WAIT_SECONDS, description: `With result_of: how long to wait for the run to end, answering the moment it does. Default ${collectWaitSeconds()} (the gateway's setting); 0 answers its state at once.` },
        async: { type: 'boolean', description: 'Default true. false: wait for the whole run in this call.' },
        overrides: { type: 'object', description: 'This run only: settings to change in its own copies before Units and Play, as dotted keys into the table overrides_module returns, e.g. {"Body.Machine": true}. Values: JSON, no null. A key that does not resolve fails the run before Play. Nothing on disk or in other runs changes.', additionalProperties: true },
        overrides_module: { type: 'string', description: 'The settings ModuleScript overrides change, or a Folder of them (each key starting with its child module): a repo path (src/Common/Shared/Settings) or a DataModel path (ReplicatedStorage.Common.Shared.Settings).' },
        network: {
          type: 'object',
          description: `This run only: play its suites under network delay. incomingReplicationLag: seconds (0-${PLAYTESTS_SCRIPTED_NETWORK_LAG_MAX_SECONDS}) Studio adds to everything each Studio of the test receives: the server and every player alike (Studio has no per-player, packet loss, jitter or bandwidth setting). Default 0: none. Set in the run's own copies only; the machine's Studio settings keep their value.`,
          properties: { incomingReplicationLag: { type: 'number', minimum: 0, maximum: PLAYTESTS_SCRIPTED_NETWORK_LAG_MAX_SECONDS } },
          additionalProperties: false,
        },
      },
      required: ['project'],
      additionalProperties: false,
    },
    readOnly: false,
    /** @param {Record<string, *>} args @param {{intent?: string, rawArgs?: Record<string, *>, session?: string, progress?: (text: string) => void}} [callCtx] @returns {Promise<ToolResult>} */
    async handler(args, callCtx) {
      const normalized = { ...(args ?? {}) };
      if (Array.isArray(normalized.suites) && normalized.suites.length === 0) normalized.unit = normalized.unit !== false;
      /** @type {{value: Record<string, *>, isError: boolean}} */
      let out;
      try { out = await toolRun(normalized, callCtx ?? {}); } catch (e) { out = { value: { ok: false, error: errorText(e) }, isError: true }; }
      const { value, isError } = out;
      return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError };
    },
  };

  return {
    name: 'scripted',
    tools: [tool],
    runs: {
      /** GET /api/playtests testRuns: running and finished runs, newest first (TestRun, README.md). @returns {TestRun[]} */
      list: () => structuredClone(recent),
    },
    injectHarness,
    /** run_playtest network: beforeStart for the launcher (each launch on a machine where a run plays with delay). */
    network: { beforeStart: (/** @type {string} */ machine) => network.beforeStart(machine), active: () => network.active(), pending: () => network.pending() },
    /** For gateway_status (runPlaytest): copies in use or opening, and the cap. */
    summary: () => ({
      running: runningNow(), maxCopies: slotsNow(), runs: recent.filter((r) => r.state === 'running').length, inLine: slotQueue.length + openQueue.length + roomWaiting(), warm: warm.length,
      // Each machine's scripted slots (testCopies.maxPerMachine, less others' copies), with copies still holding slots on one that left.
      machines: [...new Set([...machinesNow().map((m) => m.id), ...busy.keys()])].map((id) => ({ machine: id, running: busyOn(id), slots: machinesNow().find((m) => m.id === id)?.slots ?? 0 })),
    }),
    /** A machine joined, left, or had Playtests here or its slots changed: the line looks again now, not at its next recheck (PLAYTESTS_SCRIPTED_MACHINE_RECHECK_MS). */
    machinesChanged: () => { if (admit()) moved(); void network.recover().catch(() => {}); },
    /** Room on a full machine for someone waiting (test copies' claim, for open_test_copy too): the oldest warm copy there closes. @param {string|null} machine */
    makeRoom: (machine) => makeRoom(machine),
    /** Warm copies now, oldest first: {project, target, runs, since}. */
    warm: () => warm.map((w) => ({ project: w.name, target: w.target, machine: w.machine, runs: w.runs, since: new Date(w.since).toISOString() })),
    /**
     * Background runs still going whose call has answered, for a pending update (the router's playtestsRunning): the update
     * waits for them by name, as it waits for a run_playtest call in flight. A queued one ends at once (PLAYTESTS_SCRIPTED_QUEUED_END_ON_UPDATE).
     * @returns {string[]}
     */
    detached: () => recent.filter((r) => r.state === 'running' && live.get(r.id)?.detached).map((r) => `${r.label} (${r.id}, started ${r.startedAt.slice(11, 16)}Z)`), // not-a-rule: the time part of an ISO string
    /** The router's hook when an update starts waiting (npm run update): queued runs with no copy end. */
    updateHeld,
    /** Fills deps after creation (hooks are read at call time). @param {Partial<Deps>} more */
    setHooks(more) { Object.assign(deps, more); },
    /** Resolves once the recent runs on disk are up to date (PLAYTESTS_SCRIPTED_RUNS_FILE). */
    flushRuns,
    /** Closes the copies runs still have open, never holding the quit longer than PLAYTESTS_SCRIPTED_SHUTDOWN_WAIT_MS. */
    async stop() {
      stopping = true;
      if (recheck) { clearTimeout(recheck); recheck = null; }
      for (const entry of warm.splice(0)) if (entry.timer) clearTimeout(entry.timer);
      await flushRuns();
      const left = [...openCopies, ...stranded.keys()];
      stranded.clear();
      if (!left.length || !deps.closeStudio) return;
      const closing = Promise.all(left.map((target) => closeCopy(target, 'run_playtest (gateway stopping)').catch(() => {})));
      /** @type {NodeJS.Timeout|undefined} */
      let timer;
      await Promise.race([closing, new Promise((resolve) => { timer = setTimeout(resolve, PLAYTESTS_SCRIPTED_SHUTDOWN_WAIT_MS); timer.unref?.(); })]);
      clearTimeout(timer);
    },
  };
}
