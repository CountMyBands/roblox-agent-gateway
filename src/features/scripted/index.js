// @ts-check
// run_playtest: a game's whole scripted check in one tool call, with no agent
// turns in between. For one game (or "all") it
//   1. takes a fresh test copy through the test-copies feature, used once
//      (no copy is ever reused or handed on: the user, 2026-12-11), named by
//      the run's intent. The hub's Studios of the place are saved as the run
//      joins the line (copies.saveFirst), holding no slot and no launch turn;
//      it then waits its turn for a slot and a launch;
//   2. syncs the run's frozen code into it (sources.js: the project's files,
//      copied once before anything opened; every copy of the run gets the
//      same), writes the harness and tests in from there when the project
//      does not map them, and compares every script in the copy with the
//      run's list (scriptList.js) before anything runs;
//   3. runs the unit modules in Edit when asked (unit: true, or suites 'all');
//   4. takes the copy's Play turn (its own copy: granted at once), starts Play
//      (start_stop_play) through the playtests feature, waits for the
//      harness, has the server and every client compare their scripts with
//      the list too, runs the suites through its Request/Response attributes,
//      reads console errors, records one clip if asked;
//   5. answers JSON as soon as the results are read (or, in the background,
//      keeps it for result_of); stopping Play, restoring network settings and
//      closing the copy run after, and its slot frees once the close is
//      confirmed (an update waits for them: detached()).
// Suites can be spread over up to playtests.scripted.maxCopiesPerRun copies at
// once (one agent's calls in one message run one after another, so this is
// how a batch runs in parallel). Results can be written as a release-check
// report. Recent runs are kept for the dashboard (runs.list(), README.md).
// The code under test is the run's frozen code, never the place's saved code;
// a copy that does not hold exactly that code tests nothing.
// v2: lib/scripted-playtests.js; server.js:2888-2897, 3345-3346.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fill, textOf, errorText } from '../../core/text.js';
import { callerDevice, givenPath, made } from '../../core/callAtWork.js';
import { faultFromText, faultOf, isFault } from '../../core/fault.js';
import { readStore } from '../../core/files.js';
import {
  PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY, PLAYTESTS_SCRIPTED_CANCEL_TEXT, PLAYTESTS_SCRIPTED_CANCEL_AT_TEXT,
  PLAYTESTS_SCRIPTED_ALL_MEANS_ONE_PER_REPO, PLAYTESTS_SCRIPTED_ANSWER_BY_MS, PLAYTESTS_SCRIPTED_BOOT_PROBLEMS_SHOWN, PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS, PLAYTESTS_SCRIPTED_CLOSE_FAILURE_CHARS, PLAYTESTS_SCRIPTED_STRANDED_GIVE_UP_MS, PLAYTESTS_SCRIPTED_STRANDED_RETRY_MS,
  PLAYTESTS_SCRIPTED_DEFAULT_COPIES, PLAYTESTS_SCRIPTED_DESCRIPTION_HINT, PLAYTESTS_SCRIPTED_ERRORS_FROM_BEFORE_PLAY_SECONDS,
  PLAYTESTS_SCRIPTED_FAILURE_MESSAGE_CHARS, PLAYTESTS_SCRIPTED_INJECT_FAILURE_CHARS, PLAYTESTS_SCRIPTED_INJECT_TIMEOUT_MS, PLAYTESTS_SCRIPTED_LOGS_TIMEOUT_MS,
  PLAYTESTS_SCRIPTED_MAX_ERRORS, PLAYTESTS_SCRIPTED_OPEN_GAP_MS, PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS, PLAYTESTS_SCRIPTED_QUOTE_CHARS,
  PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES, PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS, PLAYTESTS_TRANSIENT_ERROR_PATTERN,
  PLAYTESTS_SCRIPTED_MACHINE_FAULT_PATTERN, PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES, PLAYTESTS_SCRIPTED_PLAY_CRASH_PATTERN, PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES,
  PLAYTESTS_SCRIPTED_COPY_LOST_PATTERN, PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES, PLAYTESTS_SCRIPTED_COPY_LOST_TEXT, PLAYTESTS_SCRIPTED_COPY_LOST_NOT_RUN_TEXT, PLAYTESTS_SCRIPTED_COPY_TAKEN_TEXT, PLAYTESTS_SCRIPTED_UNITS_SILENT_TEXT,
  PLAYTESTS_SCRIPTED_ASSET_FAULT_PATTERN, PLAYTESTS_SCRIPTED_ASSET_FAULT_MIN_ERRORS, PLAYTESTS_SCRIPTED_ASSET_WARNING_TEXT, PLAYTESTS_SCRIPTED_ASSET_REFUSED_PATTERN, PLAYTESTS_SCRIPTED_ASSETS_REFUSED_TEXT,
  PLAYTESTS_SCRIPTED_ACCOUNT_WARNING_TEXT, PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN, PLAYTESTS_SCRIPTED_TOKEN_RENEW_EARLIEST_MS, PLAYTESTS_SCRIPTED_TOKEN_RENEW_LATEST_MS,
  PLAYTESTS_SCRIPTED_TOKEN_START_SPREAD_MS, PLAYTESTS_SCRIPTED_TOKEN_TURN_TEXT,
  PLAYTESTS_SCRIPTED_READY_CHECK_TIMEOUT_MS, PLAYTESTS_SCRIPTED_RECENT_RUNS, PLAYTESTS_SCRIPTED_REPORT_DATA_SUBDIR, PLAYTESTS_SCRIPTED_REPEAT_TEXT, PLAYTESTS_SCRIPTED_RUNS_FILE, PLAYTESTS_SCRIPTED_RUNS_IN_ONE_COPY, PLAYTESTS_SCRIPTED_SESSION_MARK_CHARS, PLAYTESTS_SCRIPTED_SHARED_COPY_TEXT, PLAYTESTS_SCRIPTED_SHARING_COPY_TEXT, PLAYTESTS_SCRIPTED_RUN_LABEL, PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS,
  PLAYTESTS_SCRIPTED_SHUTDOWN_WAIT_MS, PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS, PLAYTESTS_SCRIPTED_NOT_RUN_TEXT, PLAYTESTS_SCRIPTED_CLIENTS_NEVER_CONNECTED_TEXT, PLAYTESTS_SCRIPTED_TURN_RETRIES, PLAYTESTS_SCRIPTED_TURN_WAIT_SECONDS,
  PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS, PLAYTESTS_SCRIPTED_UNITS_ON_FIRST_COPY_ONLY, PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY, PLAYTESTS_SCRIPTED_ASSET_AUDIO_PATTERN, PLAYTESTS_SCRIPTED_UNITS_WITH_ALL_SUITES,
  PLAYTESTS_SCRIPTED_ASYNC_DEFAULT, PLAYTESTS_SCRIPTED_COLLECT_TEXT, PLAYTESTS_SCRIPTED_RESULT_OF_WAIT_SECONDS, PLAYTESTS_SCRIPTED_RESULT_OF_PROGRESS_MS,
  PLAYTESTS_SCRIPTED_ESTIMATE_DEFAULT_SECONDS, PLAYTESTS_SCRIPTED_ESTIMATE_SAMPLES, PLAYTESTS_SCRIPTED_WAIT_FOR_ROOM,
  PLAYTESTS_SCRIPTED_SPLIT_ONLY_INTO_FREE_SLOTS, PLAYTESTS_SCRIPTED_UNITS_ACK_TIMEOUT_MS, PLAYTESTS_SCRIPTED_UNITS_ONLY_WHEN_ASKED_TEXT,
  PLAYTESTS_SCRIPTED_OPEN_CHAIN_UNTIL_LAUNCHED, PLAYTESTS_SCRIPTED_PACKED_TEXT, PLAYTESTS_SCRIPTED_ROOM_WAIT_FREES_LAUNCH_TURN, PLAYTESTS_SCRIPTED_ROOM_GONE_TEXT,
  PLAYTESTS_SCRIPTED_CANCEL_WHEN_OWNER_GONE,
  PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_GRACE_MS, PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_POLL_MS,
  PLAYTESTS_SCRIPTED_MULTI_CLIENT_LOG_WAIT_SECONDS, PLAYTESTS_SCRIPTED_WIRE_WAIT_SECONDS,
  PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS, PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS, PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_TRIES,
  PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS, PLAYTESTS_SCRIPTED_MACHINE_RECHECK_MS, PLAYTESTS_SCRIPTED_NO_MACHINE_WAIT_MS,
  PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE, PLAYTESTS_SCRIPTED_NETWORK_LAG_MAX_SECONDS, PLAYTESTS_SCRIPTED_HOSTED_ELSEWHERE_TEXT,
  PLAYTESTS_SCRIPTED_FOREIGN_PLACE_TEXT, PLAYTESTS_SCRIPTED_GAME_FILE, PLAYTESTS_SCRIPTED_MARKS_NOT_READ_TEXT, PLAYTESTS_SCRIPTED_OTHER_PLACE_TEXT, PLAYTESTS_SCRIPTED_OTHER_PROJECT_TEXT, PLAYTESTS_SCRIPTED_PLACE_LINES_UNUSED_TEXT, PLAYTESTS_SCRIPTED_PLACE_NEEDS_FILE_TEXT,
  PLAYTESTS_SCRIPTED_PLACE_NO_ROW_TEXT, PLAYTESTS_SCRIPTED_PLACE_ROW_NOT_SET_TEXT, PLAYTESTS_SCRIPTED_PLACE_UNSET, PLAYTESTS_SCRIPTED_SETTINGS_NOT_TAKEN_TEXT,
  PLAYTESTS_SCRIPTED_STAGED_LIST, PLAYTESTS_SCRIPTED_STAGED_MODEL_NOT_PLACED_TEXT, PLAYTESTS_SCRIPTED_STAGED_MODELS_NOT_IN_TEXT, PLAYTESTS_SCRIPTED_STAGED_NO_LIST_TEXT,
} from '../../constants/playtests.js';
import {
  countCases, discoverTests, hasHarness, injectSteps, logLuau, mergeReports, noPassReasons, notRunCase, notRunReasons, playersLuau, multiCleanLuau, multiPollLuau, multiStartLuau, multiTrialLuau, nodeFiles, partition, spread, pollLuau, readyLuau,
  REPORT_PART, reportMarkdown, requestLuau, round, salvageCases, suiteClients, suiteNames, summarize, unitLuau, unitPollLuau, unitAckLuau, overridesLuau, modelBox, placeModelsLuau, stageModelsLuau, readSettingsLuau, SERVER_MODULE, CLIENT_MODULE, RUNNER_MODULE, UNITS_FOLDER, UNITS_SUITE, SUITES_FOLDER,
  manualSkippedText, helperNamedText, suiteHelper, suiteManual, unitHelpers, unitModules, suiteWire, wireLine, wireReadLuau, wireSampleLuau, wireStateLuau,
} from './harness.js';
import { DEVICES_CODE_RESTARTED_TEXT, DEVICES_CODE_TWO_PCS_TEXT } from '../../constants/devices.js';
import { sha256 } from './layers.js';
import { parseOverrides, resolveModule } from './overrides.js';
import { gameFileOf, notRead, parsePlace, placeText, planPlaces, planSettings, readBack, readGameFile, refusedOverride, suitePlace } from './placeRows.js';
import { refArgs, refSchema } from './gitRefs.js';
import { createCodeThere } from './codeThere.js';
import { createSources, isKeptFormat } from './sources.js';
import { isIn } from './layers.js';
import { createCodeCheck, deliveryError } from './codeCheck.js';
import { createScriptList, eachScript, emptyRoot, namesText, shownPath, shownScript } from './scriptList.js';
import { placeFileFor } from './placeFile.js';
import { placeScriptEntries } from './placeScripts.js';
import { casesRan, compactAnswer, pageAnswer, verdictIsError, verdictOf } from './answer.js';
import {
  PLAYTESTS_SCRIPTED_CALL_CODE_UNKNOWN_TEXT, PLAYTESTS_SCRIPTED_HELD_CODE_TEXT, PLAYTESTS_SCRIPTED_HELD_IN_LINE_TEXT, PLAYTESTS_SCRIPTED_HELD_RESTART_TEXT, PLAYTESTS_SCRIPTED_HELD_TEXT, PLAYTESTS_SCRIPTED_HELD_UPDATE_TEXT, PLAYTESTS_SCRIPTED_KEPT_CODE_LOST_TEXT, PLAYTESTS_SCRIPTED_KEPT_FORMAT, PLAYTESTS_SCRIPTED_KEPT_FORMAT_PLAIN,
  PLAYTESTS_SCRIPTED_ASKED_CHANGED_TEXT, PLAYTESTS_SCRIPTED_PLACE_FILE_SUFFIX, PLAYTESTS_SCRIPTED_SOURCES_WRONG_TEXT, PLAYTESTS_SCRIPTED_DELIVERY_REQUEUES, PLAYTESTS_SCRIPTED_DELIVERY_TEXT, PLAYTESTS_SCRIPTED_CLIENT_SEES_TEXT, PLAYTESTS_SCRIPTED_NOTHING_MAPPED_TEXT, PLAYTESTS_SCRIPTED_PLACE_SCRIPTS_NO_LIST_TEXT, PLAYTESTS_SCRIPTED_REMOVED_TEXT, PLAYTESTS_SCRIPTED_SOURCES_WAIT_SECONDS,
  PLAYTESTS_MACHINE_GAME_FAULT_TEXT, PLAYTESTS_MACHINE_TRIAL_CLIENTS, PLAYTESTS_MACHINE_TRIAL_DID_TEXT, PLAYTESTS_MACHINE_VERDICT_TEXT, PLAYTESTS_SCRIPTED_ANSWERS_SUBDIR, PLAYTESTS_SCRIPTED_NOT_CURRENT_CODE_TEXT, PLAYTESTS_SCRIPTED_REPORT_UNREADABLE_TEXT, PLAYTESTS_SCRIPTED_IDEMPOTENCY_KEYS, PLAYTESTS_SCRIPTED_IDEMPOTENCY_KEYS_TEXT, PLAYTESTS_SCRIPTED_KEY_NOT_SAVED_TEXT,
} from '../../constants/playtests.js';
import { createAgentTests } from './agentTests.js';
import { bannedPlace, codeOn, fileNameOf, folderOfProject, servedPlaceIds } from '../testCopies/project.js';
import { sameFile } from '../../machines/placeHost.js';
import { createMachineHealth } from './machineHealth.js';
import { causeOf } from '../launch/copyStreaks.js';
import { createNetwork, parseNetwork } from './network.js';
import { pickedText, playtestOrder } from '../../core/playtestPick.js';
import { agentPlay } from '../playtests/agentPlay.js';
import { inBrackets, inUseText, purposeFrom } from '../../core/testCopy.js';
import playtestRules from '../../rules/catalog/playtests.js';
import { parseStopResult } from '../images/recordings.js';
import { sleep as realSleep } from '../../core/sleep.js';
import { noPipelineLog } from '../../core/pipelineLog.js';

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('../../core/text.js').ToolResult} ToolResult
 * @typedef {import('./harness.js').Files} Files
 * @typedef {import('./scriptList.js').ScriptNode} ScriptNode
 * @typedef {import('./scriptList.js').ScriptList} ScriptList
 * @typedef {import('./codeCheck.js').Side} Side
 * @typedef {{id: string, served: import('../rojo/exports.js').Served|null, list: () => ScriptList, placeFile: string, live?: () => Promise<{scripts: Set<string>, problem: string|null}>, models: import('./sources.js').Frozen['models'], place: import('../testCopies/copies.js').RunPlace|null}} RunCode  the run's frozen code:
 *   served: its Rojo server (null: the project maps no files); list: a copy's own list of scripts; placeFile: the name of the project's list of place-only scripts;
 *   live: looks at the live project folder now; answers every script it has had at any look of this run (none: the project maps no files); models: staged_dir's;
 *   place: the place file its copies are made from (placeFile.js), null for the published place
 * @typedef {import('./harness.js').Tests} Tests
 * @typedef {{id: string, name: string, projectPath: string, host?: string|null}} Project  host: the machine its files are on (none: the hub)
 * @typedef {(name: string, args: Record<string, *>, o?: {timeoutMs?: number}) => Promise<ToolResult>} Forward
 *
 * @typedef {object} Deps  everything Studio- or disk-bound (tests pass fakes); read at call time, so setHooks may fill them later
 * @property {{copies: {open: (args: Record<string, *>, callCtx?: {intent?: string, rawArgs?: Record<string, *>, saved?: *}) => Promise<*>, saveFirst?: (project: string) => Promise<*>, touch?: (target: string) => void, playChildren?: (target: string) => Promise<{ok: true, pids: number[]}|{ok: false, error: string}>, stopPlayChildren?: (target: string) => Promise<{ok: true, stopped: number[]}|{ok: false, error: string}>}}} [testCopies]
 *   the test-copies feature (required to run); saveFirst: the hub save a run starts as it joins the line (open() then
 *   uses it, never saving again); playChildren/stopPlayChildren: a copy's multi-client test Studios
 * @property {{tools: {name: string, handler: (args: Record<string, *>, callCtx?: *) => Promise<ToolResult>}[], playtests?: {play?: {guardedStart?: <T>(fullId: string, start: () => Promise<T>) => Promise<{ok: true, value: T}|{ok: false, error: string}>}, endTurnsOf?: (kind: 'run', id: string) => number, grantOwn?: (fullId: string, label: string, owner: {kind: 'run', id: string}) => {ticket: string}|null}}} [playtests]
 *   the playtests feature: its wait_for_playtest and start_stop_play (required to run), the holds before a Play it does not start (guardedStart), ending the turns a finished run still holds (endTurnsOf),
 *   and the turn on a run's own copy, granted at once when nobody else queues there (grantOwn; else wait_for_playtest as before)
 * @property {{list: () => Promise<{studios: {target_studio_id: string, playSessions?: {target_studio_id: string, role: string, playerNumber?: number|null}[]}[]}>, windowAgeMs?: (fullId: string) => number|null}} [studios]
 *   the gateway's Studio list: a metered multi-client test's server and client Studios (the wire meter); windowAgeMs: a copy's age at Play (the pipeline log)
 * @property {import('../../core/pipelineLog.js').PipelineLog} [pipelineLog]  measured steps (slot holders, Play starts, units answers): <data>/logs/playtest-pipeline.jsonl
 * @property {(args: {target_studio_id: string}) => Promise<*>} [closeStudio]  close_studio's work (the launch feature's closer.close); answers v2's {ok, ...} or a tool result
 * @property {{find: (q: string, near?: string|null) => {project: Project}|{error: string}, list?: () => {id: string}[]}} [projects]  the Rojo projects (required to run)
 * @property {(machine: string) => string|null} [studioAccount]  the Roblox account Studio there runs as, when read (signIn.studioMcp): named in asset warnings
 * @property {(machine: string) => string|null} [mcpCause]  why copies there can't connect, when Studio's MCP switch is the reason (signIn.studioMcp.causeOf): named on a machine out of the pool
 * @property {Forward} [forward]   execute_luau and video_capture as the router forwards Studio tools; o.timeoutMs is the call's own limit. Default: ctx.router.forward
 * @property {Files} [files]       the hub's disk (default: node fs)
 * @property {{open: (o: import('../rojo/exports.js').ExportInit) => import('../rojo/exports.js').Served, live?: (projectId: string) => Promise<ScriptNode[]>}} [exports]  serves a run's frozen code to its copies (the Rojo feature's; required for a project that maps files);
 *   live: what the live syncs into the project's place serve now
 * @property {import('./gitSources.js').RunGit} [git]  git for change, source_dir and staged_dir (default: git, off the main thread)
 * @property {Pick<import('../../machines/deviceLink.js').DeviceLink, 'call'|'offers'>} [devices]  the apps of paired PCs, for code there (codeThere.js)
 * @property {{readModelFile: (file: string, inside?: boolean) => {error: string}|{bytes?: Buffer}, insertModels: (target: string, models: {name: string, bytes: Buffer, parentPath: string}[]) => Promise<string|null>}} [models]
 *   staged_dir's models (the transfer feature's): reading a file, and bringing them into a copy (its answer: why it could not, or null)
 * @property {string} [reportDir]  release-check reports (default: playtests.scripted.reportDir; empty: PLAYTESTS_SCRIPTED_REPORT_DATA_SUBDIR in the data folder)
 * @property {string} [homeDir]
 * @property {(ms: number) => Promise<void>} [sleep]
 * @property {(fn: () => void, ms: number) => *} [every]  a repeating timer (tests' clock); default setInterval, unref'd
 * @property {() => string} [randomId]
 * @property {{closedPlaces: (from: string) => ReturnType<typeof import('../../devices/closedPlaces.js').createClosedPlaces>, mayRead: (from: string, on: string|null, path: string) => void, told: (machine: string) => Promise<void>}} [otherPcs]  what of each PC's disk agents on other PCs may have (core/callerFiles.js)
 * @property {() => boolean} [updatePending]  an update waits to stop the app (the router's updateHold): runs still waiting for their first copy take none, and go on in the next gateway (PLAYTESTS_SCRIPTED_KEPT_FORMAT)
 * @property {(machine: string) => {host?: *, problem?: *}} [hostFor]  a machine's OS side (its Studio settings file: network)
 * @property {<T>(machine: string, task: () => Promise<T>, label?: string, o?: {starts?: boolean}) => Promise<T>} [quietWindow]  runs task while no
 *   Studio launches on machine (the launcher's; network)
 *
 * @typedef {object} RunGame  one game of a run, as the dashboard lists it
 * @property {string} project
 * @property {boolean} ok
 * @property {string} [untested]
 * @property {{passed: number, failed: number, skipped?: number, known_red?: number}|null} units  skipped, known_red: beside passed, never in it (not on runs kept before they were counted)
 * @property {{passed: number, failed: number, skipped?: number, known_red?: number}|null} suites
 * @property {string[]} failures   failing case lines
 * @property {string} [error]
 * @property {string} [asset_warning]  its copy failed to load some of the game's assets (PLAYTESTS_SCRIPTED_ASSET_FAULT_PATTERN)
 * @property {string[]} [assets_refused]  a copy its cases failed in was refused assets (PLAYTESTS_SCRIPTED_ASSETS_REFUSED_TEXT)
 * @property {string} [account_warning]  a copy ran on another Roblox account than its machine's copy before it (PLAYTESTS_SCRIPTED_ACCOUNT_WARNING_TEXT)
 *
 * @typedef {{module: string, path: string[], overrides: import('./overrides.js').Override[]}} OverridePlan  run_playtest overrides: the
 *   overrides_module as given, its path from game, and the keys to set (PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY)
 *
 * @typedef {object} TestRun  GET /api/playtests testRuns[]
 * @property {string} id
 * @property {string} label            the run's label (its copies' purpose)
 * @property {string} project          the project asked for, or 'all'
 * @property {string} [projectId]      its id: two projects may share a name (not on 'all', nor on runs kept before ids were)
 * @property {'running'|'passed'|'failed'|'untested'} state  its verdict once it ended (answer.js verdictOf)
 * @property {string} [idempotencyKey]  run_playtest idempotency_key (PLAYTESTS_SCRIPTED_IDEMPOTENCY_KEYS)
 * @property {{what: string, own?: string[], place?: string|null}} [tested]  what it tests (sameTests) and the hash of the place its copies were, for a later run that asks the same
 * @property {string} [argsDigest]      what it was asked to run, to tell a resent call from another run under the same key
 * @property {string} startedAt        ISO
 * @property {string|null} finishedAt  ISO
 * @property {number|null} seconds
 * @property {string|null} intent      the call's intent
 * @property {string[]} copies         target_studio_ids of the copies it opened
 * @property {RunGame[]} games
 * @property {{markdown: string, json: string}|null} report
 * @property {{key: string, old?: *, new: *}[]} [overrides]  run_playtest overrides, set in its copies only (old once a copy applied them)
 * @property {string} [overridesModule]  the settings module those overrides change, for a next run that names none
 * @property {{incomingReplicationLag: number}} [network]  run_playtest network: the delay its copies played under
 *
 * @typedef {object} Group  one copy's share of a running run, as result_of shows it
 * @property {'queued'|'opening'|'running'|'done'} phase
 * @property {string} doing     its latest progress line
 * @property {string|null} target
 * @property {string[]} suites
 * @property {number|null} room   its place in the test copies' line for room on its machine, while it waits there
 * @property {ReturnType<typeof countCases>} [tally]  cases so far, by kind (a waiting result_of's progress)
 *
 * @typedef {object} RunCallCtx  a run's context, handed down from the call that started it
 * @property {import('../../core/callerFiles.js').CallFiles} [files]  whose disk its caller's paths are on
 * @property {string} [intent]
 * @property {Record<string, *>} [rawArgs]
 * @property {string} [session]
 * @property {string} [runId]  the run's id: the line's decisions name it, so their order can be followed run by run
 * @property {{askedAt: number, nth: number}} [turn]  the run's place in the line for every one of its copies (startRun sets it)
 * @property {(text: string) => void} [progress]  the run's progress line (the caller's keep-alive while anyone waits on it)
 * @property {(text: string) => void} [push]  a line sent on the caller's stream at once (result_of's progress, PLAYTESTS_SCRIPTED_RESULT_OF_PROGRESS_MS)
 * @property {AbortSignal} [signal]  aborted when the caller cancels its call (notifications/cancelled): a waiting result_of stops waiting
 * @property {() => boolean} [started]  the run has a copy
 * @property {() => boolean} [stays]    it has none yet and its request and code are on the disk: it waits through an update, and a restart
 * @property {(part: string) => void} [kept]  one of its games' code is on the disk
 * @property {() => boolean} [left]     the gateway is stopping and the next one goes on with this run: it must not end
 * @property {() => void} [going]       it got a slot: its wait for an update is over
 * @property {boolean} [resumed]        it goes on from before a restart
 * @property {() => boolean} [copyTaken] one copy's share: the user took its copy from the run (takeCopy)
 * @property {(what: string, projectId: string, saved: Promise<*>|null, ownCode: Record<string, *>) => Promise<Record<string, *>|null>} [sameTests]  the answer of an earlier run that tested the same (startRun)
 * @property {() => void} [placed]      a copy's share is queued or opening: an async call may answer now
 * @property {Group[]} [groups]
 * @property {Promise<void>[]} [wrapUps]  each copy's Play stop, network restore and close after the run answered (E1)
 *
 * @typedef {object} Live  a running run's state, in memory only
 * @property {Promise<{value: Record<string, *>, isError: boolean}>} done
 * @property {boolean} finished
 * @property {boolean} detached          its starting call answered already (async): the update waits for it by name
 * @property {Set<(text: string) => void>} sinks  the keep-alives of calls waiting on it
 * @property {Group[]} groups
 * @property {string} doing
 * @property {() => boolean} stays
 * @property {Set<() => void>} calls     run_playtest calls waiting for its end (async: false): answered with its state once it waits for an update
 * @property {Set<() => void>} collects  playtest_result calls waiting for it: answered so as the gateway stops
 * @property {number|null} heldSince     when its present wait for an update began
 * @property {number} heldMs             its waits for updates before that
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND; // not-a-rule: unit
/** The time in an ISO date (UTC), as answers say it. @param {string} iso */
const clockOf = (iso) => iso.slice(11, 19); // not-a-rule: where an ISO date has its time
const REQUEST_ID_BYTES = 4; // not-a-rule: request id length, protocol only
const pad = (/** @type {number} */ n) => String(n).padStart(2, '0'); // not-a-rule: two-digit date parts

/** A tool's answer as a value: v2's {ok, ...} objects pass through; a tool result is parsed. @param {*} r */
function valueOf(r) {
  if (!r || !Array.isArray(r.content)) return r ?? null;
  if (r.structuredContent) return r.structuredContent;
  try { return JSON.parse(textOf(r)); } catch { return null; }
}

/** @param {ReturnType<typeof countCases>} a @param {ReturnType<typeof countCases>} b */
const addCounts = (a, b) => ({ passed: a.passed + b.passed, failed: a.failed + b.failed, skipped: a.skipped + b.skipped, known_red: a.known_red + b.known_red });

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
  const randomId = deps.randomId ?? (() => crypto.randomBytes(REQUEST_ID_BYTES).toString('hex'));
  /** The pipeline log (read at call time: setHooks may fill deps later). */
  const pipelineLog = () => deps.pipelineLog ?? noPipelineLog;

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
  const answer = (result) => ({ result, text: textOf(result), isError: Boolean(result?.isError), fault: faultOf(result) });
  /** Studio's own "still starting or settling" errors (PLAYTESTS_TRANSIENT_ERROR_PATTERN). */
  const TRANSIENT_ERROR = new RegExp(PLAYTESTS_TRANSIENT_ERROR_PATTERN, 'i');
  /** The copy's machine could not run a playtest at all (PLAYTESTS_SCRIPTED_MACHINE_FAULT_PATTERN). */
  const MACHINE_FAULT = new RegExp(PLAYTESTS_SCRIPTED_MACHINE_FAULT_PATTERN, 'i');
  /** The copy's Studio went away mid-call (PLAYTESTS_SCRIPTED_PLAY_CRASH_PATTERN): as Play starts, Studio crashed. */
  const PLAY_CRASH = new RegExp(PLAYTESTS_SCRIPTED_PLAY_CRASH_PATTERN, 'i');
  /** An error that says the copy's Studio went away in Play (runInCopy marks the share for PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES). @param {string} message */
  const playCrashError = (message) => Object.assign(new Error(message), { playCrash: true, fault: 'roblox' });
  /** The copy stopped answering or its machine dropped (PLAYTESTS_SCRIPTED_COPY_LOST_PATTERN): its unanswered suites go back in line (runShare). */
  const COPY_LOST = new RegExp(PLAYTESTS_SCRIPTED_COPY_LOST_PATTERN, 'i');
  /**
   * An error that says the copy stopped answering mid-session, with what the session's suites answered before it.
   * @param {string} message @param {Record<string, *>[]} results the answered suites' results @param {string[]} answered their names
   * @param {string|null} fault whose fault the loss is (callFault)
   */
  const copyLostError = (message, results, answered, fault) => Object.assign(faulted(message, fault), { copyLost: true, partial: results.length ? mergeReports(results) : null, answered });
  /**
   * Why a copy that was to get the run's code did not (PLAYTESTS_SCRIPTED_NOT_CURRENT_CODE_TEXT), from open()'s
   * rojo_sync, or null: it did.
   * @param {Record<string, *>} copy @returns {string|null}
   */
  const notDelivered = (copy) => {
    const sync = copy.rojo_sync;
    if (!sync) return 'did not run';
    if (!sync.synced) return sync.skipped ? `was skipped: ${sync.skipped}` : `did not finish: ${sync.error ?? 'unknown'}`;
    const left = Number(sync.changes?.unapplied) || 0;
    return left ? `ran, but ${left} of its changes could not be applied${sync.not_applied ? `: ${sync.not_applied}` : ''}` : null;
  };
  /** An error that says whose fault it is, where that is known better than its text tells. @param {string} message @param {string|null|undefined} fault */
  const faulted = (message, fault) => Object.assign(new Error(message), fault ? { fault } : {});
  /**
   * Whose fault a failed call of the run's own is, when Studio, its machine or its link failed it: the tests gave no
   * answer. null: an error Studio raised from the Luau it ran, which is an answer about the game or its tests. The
   * router calls Studio's errors and refusals the caller's; the run's agent made none of these calls.
   * @param {{text: string, isError: boolean, fault?: string}} r @returns {string|null}
   */
  const callFault = (r) => {
    if (!r.isError) return null;
    if (r.fault && r.fault !== 'yours') return r.fault;
    if (![COPY_LOST, MACHINE_FAULT, TRANSIENT_ERROR].some((re) => re.test(r.text))) return null;
    const said = faultFromText(r.text);
    return said && said !== 'yours' ? said : 'gateway';
  };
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
   * One poll for a suite's report, read in as many parts as it is long (report-part.luau,
   * PLAYTESTS_SCRIPTED_REPORT_PART_BYTES). A poll with no report yet, or one that failed, is answered as it came. A
   * report that arrives cut or garbled is an error of the gateway's own: the suite answered, so it is not run, never failed.
   * @param {string} target @param {(from: number) => string} code the poll, from that byte of the report on
   * @param {'Edit'|'Server'} datamodel
   * @returns {Promise<{text: string, isError: boolean, fault?: string}>}
   */
  async function readReport(target, code, datamodel) {
    let text = '';
    /** @param {string} why */
    const unreadable = (why) => ({
      text: fill(PLAYTESTS_SCRIPTED_REPORT_UNREADABLE_TEXT, { why }), isError: true, fault: 'gateway',
    });
    for (let from = 1; from;) {
      const polled = await luau(target, code(from), datamodel, PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS);
      if (polled.isError) return polled;
      const head = REPORT_PART.exec(polled.text);
      if (!head) {
        if (from > 1) return unreadable(`its part from byte ${from} on did not come`);
        text = polled.text;
        break;
      }
      text += polled.text.slice(head[0].length);
      const next = Number(head[1]);
      const got = Buffer.byteLength(text);
      if (got !== (next ? next - 1 : Number(head[2]))) return unreadable(`${got} of its ${head[2]} bytes came`);
      from = next;
    }
    if (/^\s*\{/.test(text)) { try { JSON.parse(text); } catch { return unreadable(`its ${text.length}-character answer was cut short or is not JSON`); } }
    return { text, isError: false };
  }
  /**
   * Writes the harness and tests into a copy, in as many parts as the device link needs (injectSteps,
   * PLAYTESTS_SCRIPTED_INJECT_STAGING_SERVICE). Answers the last part's answer (OK ...), or the first that failed, its
   * text saying which part; tooBig: a module bigger than a part (never sent; another copy would fail the same).
   * @param {string} target @param {Tests} tests @param {(text: string) => void} [say]
   * @returns {Promise<{text: string, isError: boolean, fault?: string, tooBig?: boolean}>}
   */
  async function writeTests(target, tests, say = () => {}) {
    /** @type {string[]} */
    let parts;
    try { parts = injectSteps(tests); } catch (e) { return { text: e instanceof Error ? e.message : String(e), isError: true, tooBig: true, fault: 'yours' }; }
    if (parts.length > 1) say(`writing the tests into ${target} in ${parts.length} parts`);
    /** @type {{text: string, isError: boolean, fault?: string}} */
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

  // The code each run tests, frozen once (sources.js). A gateway without a data folder (tests) keeps it in a temp folder.
  /** @type {ReturnType<typeof createSources>|null} */
  let madeSources = null;
  const there = deps.devices ? createCodeThere({ rules: ctx.rules, devices: deps.devices, now, ...(deps.otherPcs ? { tellFiles: deps.otherPcs.told } : {}) }) : null;
  /** The PC of the agent that asks for code, when the code is on another one (null: the hub's own). @param {string|null} on @param {string|null} [device] */
  const elsewhere = (on, device = callerDevice()) => { const at = device ?? router?.hub?.() ?? null; return at === (on ?? router?.hub?.() ?? null) ? null : at; };
  const sources = () => (madeSources ??= createSources({ rules: ctx.rules, activity, there, ...(deps.otherPcs ? { closedPlaces: deps.otherPcs.closedPlaces, mayRead: deps.otherPcs.mayRead } : {}), dataDir: ctx.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-')), now, sleep, ...(deps.git ? { git: deps.git } : {}), ...(deps.models ? { readModelFile: (/** @type {string} */ file, /** @type {boolean|undefined} */ inside) => /** @type {NonNullable<Deps['models']>} */ (deps.models).readModelFile(file, inside) } : {}) }));
  const codeCheck = createCodeCheck({
    luau, callFault, activity, now, sleep, listStudios: () => deps.studios?.list,
    lostError: (r) => (COPY_LOST.test(r.text) ? copyLostError(`the copy stopped answering the code check: ${r.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`, [], [], callFault(r)) : null),
  });

  // run_playtest network (PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE): the delay in the run's copies, never in the
  // machine's Studio settings; what a stopped gateway left is put back as machines connect (machinesChanged).
  const network = createNetwork({
    activity,
    hostFor: (machine) => (deps.hostFor ? deps.hostFor(machine) : { problem: 'this gateway gives run_playtest no access to its machines' }),
    quietWindow: (machine, task, label, o) => (deps.quietWindow ? deps.quietWindow(machine, task, label, o) : task()),
    luau: (target, code, datamodel, timeoutMs) => luau(target, code, datamodel, timeoutMs),
    ...(ctx.dataDir ? { dataDir: ctx.dataDir } : {}),
  });
  /**
   * A unit run's answer that is not a whole report: its failing cases when they can still be read (an answer cut at
   * execute_luau's limit), each named, plus one (run) case saying why the report could not be read and how long it was.
   * For answers of the units themselves; when Studio or its machine failed the call, they are not run (notRunCase).
   * @param {string} text
   */
  const unreadableUnits = (text) => {
    const suite = UNITS_SUITE;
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
   * wraps the module only once), as runUnits does. wrapped: each settings module it wrapped, for the code check.
   * place: the place this copy plays as, when its key is in this module; row: the name of the row that gave it (placeRows.js).
   * @param {string} target @param {OverridePlan} plan @param {string} label @param {RunCallCtx} callCtx @param {import('./placeRows.js').PlacePlan|null} [place]
   * @returns {Promise<{applied: {key: string, old: *, new: *}[], row: string|null, wrapped: {Path: string[], Was: string, Now: string}[]}>}
   */
  async function applyOverrides(target, plan, label, callCtx, place = null) {
    for (let hiccups = 0; ; hiccups++) {
      halt(callCtx);
      const ran = await luau(target, overridesLuau(plan.path, plan.overrides, place), 'Edit', PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS);
      if (ran.isError && TRANSIENT_ERROR.test(ran.text) && hiccups < PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES) {
        activity.decide({
          constant: 'playtests.PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES', action: 'other', machine: machineOf(target), studio: target,
          summary: `${label}: the Edit datamodel did not answer the overrides (${ran.text.split('\n')[0].slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}); sending them again in ${Math.round(PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS / SECOND)} s (${hiccups + 1} of at most ${PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES})`,
          detail: { step: 'overrides', hiccups: hiccups + 1 },
        });
        await sleep(PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS);
        continue;
      }
      /** @type {{Key: string, Old?: *, OldText?: string, Names?: {Shipped: string, Now: string}}[]|null} */
      let rows = null;
      const [, said, wraps] = /^OVERRIDES (.*)\nWRAPPED (.*)$/s.exec(ran.isError ? '' : ran.text) ?? [];
      let wrapped = [];
      try { [rows, wrapped] = [JSON.parse(said ?? 'null'), JSON.parse(wraps ?? '[]')]; } catch { /* not an answer */ }
      if (!Array.isArray(rows)) throw faulted(`the overrides could not be set in ${plan.module}: ${ran.text.replace(/^OVERRIDES_ERROR /, '').slice(0, PLAYTESTS_SCRIPTED_INJECT_FAILURE_CHARS)}`, ran.isError ? callFault(ran) : 'yours');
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
      const names = place && rows.find((r) => r.Key === place.set.key)?.Names;
      // The place has no row of its own: the settings fell back to another one without saying so.
      if (place && names?.Shipped === names?.Now) throw faulted(fill(PLAYTESTS_SCRIPTED_PLACE_NO_ROW_TEXT, { place: String(place.place), row: names?.Now ?? '?' }), 'yours');
      return { applied: applied.filter((a) => a.key !== place?.set.key), row: names?.Now ?? null, wrapped };
    }
  }
  /**
   * Puts the run's staged models into a copy (staged.js): each file into a box of its own first, then, once checked there,
   * where its list says. A copy they could not be brought into is replaced by a fresh one; one whose place does not take
   * them is the caller's to fix.
   * @param {string} target @param {RunCode['models']} models @param {RunCallCtx} callCtx
   * @returns {Promise<{file: string, parent: string, replaced: number}[]>}
   */
  async function putModels(target, models, callCtx) {
    const notIn = (/** @type {string} */ why) => deliveryError(fill(PLAYTESTS_SCRIPTED_STAGED_MODELS_NOT_IN_TEXT, { why: why.slice(0, PLAYTESTS_SCRIPTED_INJECT_FAILURE_CHARS) }));
    halt(callCtx);
    const staged = await luau(target, stageModelsLuau(models.length), 'Edit', PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS);
    if (staged.isError || !/^MODELS_STAGED /.test(staged.text)) throw notIn(staged.text);
    const files = await Promise.all(models.map(async (m, i) => ({ name: path.posix.basename(m.file), bytes: await m.read(), parentPath: modelBox(i) })));
    const problem = await need('models').insertModels(target, files);
    if (problem) throw notIn(problem);
    halt(callCtx);
    const placed = await luau(target, placeModelsLuau(models), 'Edit', PLAYTESTS_SCRIPTED_INJECT_TIMEOUT_MS);
    const [, wrong] = /^MODELS_ERROR (.*)$/s.exec(placed.isError ? '' : placed.text) ?? [];
    if (wrong) throw faulted(fill(PLAYTESTS_SCRIPTED_STAGED_MODEL_NOT_PLACED_TEXT, { what: wrong.slice(0, PLAYTESTS_SCRIPTED_INJECT_FAILURE_CHARS) }), 'yours');
    const [, rows] = /^MODELS_PLACED (.*)$/s.exec(placed.isError ? '' : placed.text) ?? [];
    if (!rows) throw notIn(placed.text);
    return JSON.parse(rows).map((/** @type {{File: string, Parent: string, Replaced: number}} */ r) => ({ file: r.File, parent: r.Parent, replaced: r.Replaced }));
  }
  /**
   * Compares what the run set with what one side of a copy reads (read-settings.luau), and answers the name of the row in
   * play. Throws when a key does not hold its value there: nothing is tested with settings the run did not ask for.
   * @param {string} target @param {'Edit'|'Server'|'Client'} datamodel @param {string} side for people @param {import('./placeRows.js').SettingsPlan} plan
   * @param {string|null} row the row's name, once known @param {string} label @param {RunCallCtx} callCtx @returns {Promise<string|null>}
   */
  async function readSettings(target, datamodel, side, plan, row, label, callCtx) {
    const reads = readBack(plan, datamodel, row);
    if (!reads.length) return row;
    for (let hiccups = 0; ; hiccups++) {
      halt(callCtx);
      const ran = await luau(target, readSettingsLuau(reads), datamodel, PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS);
      const said = ran.text.split('\n')[0].slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS);
      if (ran.isError && TRANSIENT_ERROR.test(ran.text) && hiccups < PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES) {
        activity.decide({
          constant: 'playtests.PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES', action: 'other', machine: machineOf(target), studio: target,
          summary: `${label}: ${side} did not answer what its settings are (${said}); asking again in ${Math.round(PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS / SECOND)} s (${hiccups + 1} of at most ${PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES})`,
          detail: { step: 'settings', datamodel, hiccups: hiccups + 1 },
        });
        await sleep(PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS);
        continue;
      }
      if (ran.isError && datamodel !== 'Edit' && COPY_LOST.test(ran.text)) throw copyLostError(`the copy stopped answering what its settings are: ${said}`, [], [], callFault(ran));
      /** @type {{Wrong: {Key: string, Is: string}[], Read: Record<string, string>}|null} */
      let found = null;
      try { found = JSON.parse(/^SETTINGS (.*)$/s.exec(ran.isError ? '' : ran.text)?.[1] ?? 'null'); } catch { /* not an answer */ }
      const not = (/** @type {string} */ what) => fill(PLAYTESTS_SCRIPTED_SETTINGS_NOT_TAKEN_TEXT, { side, what });
      if (!found) throw faulted(not(ran.text.replace(/^SETTINGS_ERROR /, '').slice(0, PLAYTESTS_SCRIPTED_INJECT_FAILURE_CHARS)), ran.isError ? callFault(ran) : 'yours');
      const asked = new Map(reads.flatMap((r) => r.keys).map((k) => [k.Key, k.Value]));
      // An empty Luau table encodes as an object or a list alike.
      const wrong = Object.values(found.Wrong ?? []);
      if (wrong.length) throw faulted(not(wrong.map((w) => `${w.Key} is ${w.Is.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}, not ${JSON.stringify(asked.get(w.Key)).slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`).join('; ')), 'yours');
      return row ?? (plan.place ? found.Read?.[plan.place.name.key] ?? null : null);
    }
  }
  /**
   * Runs the unit modules in Edit and answers their report (PLAYTESTS_SCRIPTED_UNITS_BOX_PREFIX): one short call starts
   * them in a thread of their own, then polls read the report, within PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS. A start or
   * poll that fails with a transient Studio error is tried again after PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS, up to
   * PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES in a row, each a Decision. A start whose answer was lost is followed by a
   * poll, and sent again only when the poll finds no run under its id: the units never run twice. The report stays in
   * the copy until the gateway has read it and says so (unitAckLuau), so a poll whose answer was lost reads it again
   * rather than finding no run and starting the units over (units-poll.luau). A poll may wait as long as the units still
   * have: Studio answers nothing while one of them works without a pause (PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS). An ack
   * that is lost leaves it until the copy closes. A copy that stops answering throws copyLostError (the units go back in line, runShare); units Studio
   * kept from answering any other way are not run, never failed. Units still running at the limit fail: Studio answered,
   * so it is one of them that does not end.
   * @param {string} target @param {string|null|undefined} filter @param {string[]} helpers  the modules among them that are no units
   * @param {string} label @param {RunCallCtx} callCtx
   * @returns {Promise<Record<string, *>>}
   */
  async function runUnits(target, filter, helpers, label, callCtx) {
    const id = `ru_${randomId()}`;
    const deadline = now() + PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS;
    /** @type {'start'|'poll'} */
    let step = 'start';
    let hiccups = 0;
    let running = false;
    // The pipeline log's units-answer line: polls whose answer was lost, and starts sent again (never after one ran).
    let lostAnswers = 0;
    let starts = 0;
    /** The report was read: the copy may drop it now (best effort), and the line is logged. @param {string} outcome @template T @param {T} value @returns {Promise<T>} */
    const delivered = async (outcome, value) => {
      await luau(target, unitAckLuau(id), 'Edit', PLAYTESTS_SCRIPTED_UNITS_ACK_TIMEOUT_MS).catch(() => null);
      pipelineLog().record('units-answer', { run: callCtx.runId ?? null, target, machine: machineOf(target), outcome, lost_answers: lostAnswers, starts });
      return value;
    };
    for (;;) {
      halt(callCtx);
      if (now() >= deadline) return unreadableUnits(`the unit tests gave no report within ${Math.round(PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS / SECOND)} s${running ? '; Studio still answered and they were still running, so a unit test may never end' : ''}`);
      if (step === 'start') starts++;
      const ran = step === 'start'
        ? await luau(target, unitLuau(id, filter, helpers), 'Edit', PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS)
        : await luau(target, unitPollLuau(id), 'Edit', Math.max(PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS, deadline - now()));
      const text = ran.text;
      // Studio lost the call's answer, or the Edit datamodel was briefly unreachable: ask again, never run twice.
      const lost = ran.isError && TRANSIENT_ERROR.test(text);
      const restart = !ran.isError && step === 'poll' && text === 'UNITS_NOT_STARTED';
      if (lost || restart) {
        if (hiccups >= PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES) return { Ok: false, Cases: [notRunCase(UNITS_SUITE, '(run)', lost ? text.slice(0, PLAYTESTS_SCRIPTED_FAILURE_MESSAGE_CHARS) : 'the unit tests did not start in the copy', callFault(ran))] };
        hiccups++;
        if (lost && step === 'poll') lostAnswers++;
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
      if (ran.isError) {
        const fault = callFault(ran);
        const why = text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS);
        // Studio took the call and said nothing (not a dropped link): the units themselves may have frozen it.
        if (COPY_LOST.test(text)) throw copyLostError(fault === 'roblox' && !PLAY_CRASH.test(text) ? fill(PLAYTESTS_SCRIPTED_UNITS_SILENT_TEXT, { why }) : `the unit tests gave no report: ${why}`, [], [], fault);
        return fault ? { Ok: false, Cases: [notRunCase(UNITS_SUITE, '(run)', text.slice(0, PLAYTESTS_SCRIPTED_FAILURE_MESSAGE_CHARS), fault)] } : unreadableUnits(text);
      }
      if (step === 'start') { if (text !== 'STARTED') return unreadableUnits(text); step = 'poll'; hiccups = 0; continue; }
      if (text === 'UNITS_PENDING') { hiccups = 0; running = true; continue; }
      if (text.startsWith('UNITS_ERROR ')) return delivered('error', unreadableUnits(text.slice('UNITS_ERROR '.length)));
      let report = null;
      try { report = JSON.parse(text); } catch { /* not a report */ }
      return delivered(report ? 'report' : 'unreadable', report || unreadableUnits(text));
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
  /** @type {Map<string, number>} scripted copy slots in use per machine (copies opening, running, or closing until their close is confirmed) */
  const busy = new Map();
  /**
   * @typedef {object} Hold  one copy share's slots, as Devices and the "full" texts show them (holds)
   * @property {string} id        unique while the gateway runs (Devices' row ids)
   * @property {string} since     when it took its slots (ISO)
   * @property {string|null} machine  where its slots are ('' in one pool; null until a machine takes it)
   * @property {string} run       its run id ('' without one)
   * @property {string} project   its game's name
   * @property {string} purpose   what the copy is for (its agent's intent, else the run's label)
   * @property {string|null} target  its copy's window once it has one (null: still starting)
   * @property {boolean} [claimed]  the test copies' room took it (Room.onClaimed); before that it waits there for room and
   *   is no Studio: Devices and the "full" texts count it apart (waiting), never as a copy starting
   * @property {number} weight    slots it holds there (a multi-client copy's server and players count: clients + 1)
   * @property {number} clients   the clients its multi-client tests start; 0 for a solo copy, or once they are done
   */
  /** @type {Set<Hold>} every copy share holding slots now (busy counts the same slots, with warm copies') */
  const holdsNow = new Set();
  let holdCount = 0;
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
   * (with their server and players), so the two never add up past it. One whose memory fits fewer copies than that
   * (testCopies' fits) counts as that much smaller. Without that list (a gateway without the test
   * copies feature's machine list), one pool of maxCopies() slots, machine ''.
   * @returns {{id: string, slots: number, cap?: number, others?: number, blender?: number, most?: number}[]}  blender: the slots of others Blender jobs take; most: what the user set, when its memory fits fewer
   */
  function machinesNow() {
    const copies = deps.testCopies?.copies;
    const listed = copies?.playtestMachines?.();
    if (!listed) return [{ id: '', slots: maxCopies() }];
    return listed.map((id) => {
      const set = Number(ctx.rules.get('testCopies.maxPerMachine', { machine: id }));
      const most = Number.isInteger(set) && set > 0 ? set : maxCopies();
      const blender = Number(copies?.blenderSlots?.(id) ?? 0) || 0;
      const fits = copies?.fits?.(id) ?? null;
      const cap = fits === null ? most : Math.min(most, fits + blender);
      const others = Number(copies?.openCount?.(id, { others: true }) ?? 0) || 0;
      return { id, slots: Math.max(0, cap - others), cap, others, blender, ...(cap < most ? { most } : {}) };
    });
  }
  /** Why no machine takes a copy now, when they are only out until their trial passes (playtests.takeOutFailingMachines). @returns {string} */
  const outText = () => (machinesNow().length ? '' : (deps.testCopies?.copies?.machinesOut?.() ?? []).join('; '));
  /** A machine's size: its slots with nothing at all on it. What agents' copies hold there comes back as they close. @param {{slots: number, cap?: number}} m */
  const sizeOf = (m) => m.cap ?? m.slots;
  /**
   * The slots a share needs at once: its weight, or a whole machine when none there is now is that big. By the machines'
   * size, never by what is left of them just now: a share let in with fewer slots than its copy takes would hold them
   * while it waits for the rest.
   * @param {number} weight @param {{slots: number, cap?: number}[]} machines
   */
  const needOf = (weight, machines) => Math.min(weight, Math.max(0, ...machines.map(sizeOf)));
  /** Slots on every machine there is now. */
  const slotsNow = () => machinesNow().reduce((a, m) => a + m.slots, 0);
  /**
   * Where a copy needing weight slots goes now, or null: with a Playtest order set (playtests.order), the first machine
   * in it with that many slots free (fill in order: the next one only once it is full); without one, the machine with
   * the most slots free (spread evenly). Of machines in the same place, an overloaded one comes after the others. While a
   * multiplayer run waits in line, a copy needing one slot goes to a machine too small for that run first, whatever the
   * order says: on the bigger one it would only keep it waiting.
   * @param {number} weight @param {{id: string, slots: number, cap?: number}[]} machines
   */
  function pickFor(weight, machines) {
    const order = /** @type {string[]} */ (ctx.rules.get('playtests.order') ?? []);
    const at = playtestOrder(ctx.rules);
    const multi = weight > 1 ? undefined : slotQueue.find((w) => w.weight > 1 && goes(w));
    const small = multi ? machines.filter((m) => sizeOf(m) < needOf(multi.weight, machines) && m.slots - busyOn(m.id) >= weight) : [];
    /** @type {{id: string, key: number[]}|null} */
    let best = null;
    for (const m of small.length ? small : machines) {
      const free = m.slots - busyOn(m.id);
      if (free < weight) continue;
      // Lower is better: the place in the order (all the same without one), not overloaded, then without an order more
      // free slots. Still the same: the first listed (playtestMachines is best first).
      const key = [at(m.id), router?.overloaded?.(m.id) ? 1 : 0, order.length ? 0 : -free];
      const i = best ? key.findIndex((k, n) => k !== /** @type {{key: number[]}} */ (best).key[n]) : 0;
      if (!best || (i >= 0 && key[i] < best.key[i])) best = { id: m.id, key };
    }
    return best?.id ?? null;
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
   * now that is ever big enough for it did (then any, as before). Only smaller ones left is a wait with no end, for it
   * and for everyone behind it, with every machine empty.
   * @param {Set<string>|undefined} avoid @param {string} id @param {{id: string, slots: number, cap?: number}[]} machines @param {number} weight  slots it needs at once
   */
  const allows = (avoid, id, machines, weight) => {
    if (!avoid?.size || !avoid.has(id)) return true;
    const need = needOf(weight, machines);
    return !machines.some((m) => !avoid.has(m.id) && sizeOf(m) >= need);
  };
  /** The machines a share may go to (allows). @param {Set<string>|undefined} avoid @param {{id: string, slots: number, cap?: number}[]} machines @param {number} weight */
  const usableFor = (avoid, machines, weight) => (avoid?.size ? machines.filter((m) => allows(avoid, m.id, machines, weight)) : machines);
  /**
   * A run in line may go to this machine, now or once enough of it is free: it is big enough, and allowed (allows).
   * @param {Pick<SlotWaiter, 'weight'|'avoid'>} w @param {{id: string, slots: number, cap?: number}} m @param {{id: string, slots: number, cap?: number}[]} machines
   */
  const waitsFor = (w, m, machines) => sizeOf(m) >= needOf(w.weight, machines) && allows(w.avoid, m.id, machines, w.weight);
  /**
   * The one machine kept free for the first in line, as it starts on one only: where the slots it needs are expected
   * first, its copies taken to end in the order they took theirs. It stays that one, or the line would fill each in turn
   * and it never started, until agents' own copies there leave too few: nothing says when those close.
   * @param {SlotWaiter} head @param {{id: string, slots: number, cap?: number}[]} machines @returns {string|null}
   */
  function keptFor(head, machines) {
    const need = needOf(head.weight, machines);
    const able = machines.filter((m) => waitsFor(head, m, machines));
    const could = able.filter((m) => m.slots >= need);
    const among = could.length ? could : able;
    if (!among.some((m) => m.id === head.kept)) {
      /** When the last of the copies that must end there took its slots. @param {{id: string, slots: number}} m */
      const since = (m) => {
        let free = m.slots - busyOn(m.id);
        for (const h of [...holdsNow].filter((o) => o.machine === m.id).sort((a, b) => Date.parse(a.since) - Date.parse(b.since))) {
          free += h.weight;
          if (free >= need) return Date.parse(h.since);
        }
        return Infinity;
      };
      head.kept = among.map((m) => ({ id: m.id, at: since(m) })).sort((a, b) => (a.at === b.at ? 0 : a.at - b.at))[0]?.id;
    }
    return head.kept ?? null;
  }

  // ------------------------------------------------------------ assets a copy failed to load
  // PLAYTESTS_SCRIPTED_ASSET_FAULT_PATTERN: what a copy's Play logged failing to load is reported on the run, never held
  // against its machine: a machine takes copies whatever its copies failed to load (the user 2026-12-07).
  const ASSET_FAULT = new RegExp(PLAYTESTS_SCRIPTED_ASSET_FAULT_PATTERN, 'i');
  const ASSET_AUDIO = new RegExp(PLAYTESTS_SCRIPTED_ASSET_AUDIO_PATTERN, 'i');
  const ASSET_REFUSED = new RegExp(PLAYTESTS_SCRIPTED_ASSET_REFUSED_PATTERN, 'i');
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
    const count = (/** @type {string[]} */ lines) => new Set(lines.map(assetKey)).size;
    const assets = matched.filter((e) => !ASSET_AUDIO.test(e));
    const sounds = matched.filter((e) => ASSET_AUDIO.test(e));
    const account = machine ? studioAccountOf(machine) : null;
    return {
      asset: count(assets) >= PLAYTESTS_SCRIPTED_ASSET_FAULT_MIN_ERRORS ? fill(PLAYTESTS_SCRIPTED_ASSET_WARNING_TEXT, {
        machine: machine ? machineLabel(machine) : 'this machine', account: account ? ` (Studio signed in as ${account})` : '',
        count: count(assets), game: project.name, line: assets[0].slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS),
      }) : null,
      account,
      audio: count(sounds) >= PLAYTESTS_SCRIPTED_ASSET_FAULT_MIN_ERRORS ? `${count(sounds)} of ${project.name}'s sounds did not load in this copy${where} (${sounds[0].slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}): checks that need them may be off; private audio fails in an unpublished copy on every machine` : null,
    };
  }
  /**
   * The assets Roblox refused a copy's account in Play (PLAYTESTS_SCRIPTED_ASSET_REFUSED_PATTERN), or null: how many
   * different ones, the ids the lines name, and the text for beside its failed cases.
   * @param {string|null} machine @param {string[]} errors
   * @returns {{machine: string|null, account: string|null, count: number, ids: string[], text: string}|null}
   */
  function refusedAssets(machine, errors) {
    const keys = [...new Set(errors.filter((e) => ASSET_REFUSED.test(e)).map(assetKey))];
    if (!keys.length) return null;
    const account = machine ? studioAccountOf(machine) : null;
    return {
      machine, account, count: keys.length, ids: keys.filter((k) => /^\d+$/.test(k)),
      text: fill(PLAYTESTS_SCRIPTED_ASSETS_REFUSED_TEXT, { machine: machine ? machineLabel(machine) : 'this machine', account: account ? ` (Studio signed in as ${account})` : '', count: keys.length }),
    };
  }
  /** @param {string} machine */
  const studioAccountOf = (machine) => { try { return deps.studioAccount?.(machine) ?? null; } catch { return null; } };
  /** @param {string} machine */
  const machineLabel = (machine) => String(router?.backends?.get?.(machine)?.label || machine);
  /**
   * The last asset_warning per machine and game, for Devices: replaced by the next copy of that game there that played,
   * gone once it loads them. Information only: no pick reads it (PLAYTESTS_SCRIPTED_ASSET_WARNING_TEXT).
   * @type {Map<string, {machine: string, game: string, text: string, account: string|null, at: number}>}
   */
  const assetWarnings = new Map();
  /**
   * PLAYTESTS_SCRIPTED_ACCOUNT_WARNING_TEXT: per machine, the Roblox account its last copy ran on, and the newest warning
   * that a copy there ran on another account than the copy before it (for Devices, while Studio there runs as that
   * account). Information only: no pick reads either.
   * @type {Map<string, string>}
   */
  const lastCopyAccount = new Map();
  /** @type {Map<string, {machine: string, account: string, previous: string, text: string, at: number}>} */
  const accountWarnings = new Map();
  /**
   * A copy that ran on machine: its account_warning when Studio there runs as another account than for the copy before.
   * @param {string|null} machine @returns {string|null}
   */
  function noteCopyAccount(machine) {
    const account = machine ? studioAccountOf(machine) : null;
    if (!machine || !account) return null;
    const previous = lastCopyAccount.get(machine);
    lastCopyAccount.set(machine, account);
    if (!previous || previous === account) return null;
    const text = fill(PLAYTESTS_SCRIPTED_ACCOUNT_WARNING_TEXT, { machine: machineLabel(machine), account, previous });
    accountWarnings.set(machine, { machine, account, previous, text, at: now() });
    return text;
  }
  /**
   * Each machine's slots in use, for texts, out of its "Test copies at once" with what holds them:
   * "<machine> N of M in use (N open, N starting, N more for a multiplayer test's server and players), …".
   */
  const slotsText = () => machinesNow().map((m) => {
    const of = m.cap ?? m.slots;
    const used = busyOn(m.id) + (m.others ?? 0);
    return `${m.id ? `${m.id} ` : ''}${used} of ${of} in use${m.most ? ` (its memory fits ${of}, not ${m.most})` : ''}${used ? inBrackets(inUseText({ ...heldOn(m.id, (m.others ?? 0) - (m.blender ?? 0)), blender: m.blender })) : ''}`;
  }).join(', ');
  /**
   * What holds a machine's slots: open copies (run_playtest's and others'), copies still starting,
   * and the room a multi-client test keeps for its server and players. @param {string} machine @param {number} [others]
   * @returns {{open: number, starting: number, players: number, waiting: number}}
   */
  function heldOn(machine, others = 0) {
    let open = others;
    let starting = 0;
    let players = 0;
    let waiting = 0;
    for (const h of holdsNow) {
      if (h.machine !== machine) continue;
      // A share the test copies' room has not taken yet waits there: no Studio, never "starting" (Hold.claimed).
      if (h.target) open += 1; else if (h.claimed) starting += 1; else waiting += 1;
      players += Math.max(0, h.weight - 1);
    }
    return { open, starting, players, waiting };
  }
  /** @type {number|null} since when no machine could take a scripted copy (PLAYTESTS_SCRIPTED_NO_MACHINE_WAIT_MS) */
  let noMachineSince = null;
  /** @type {NodeJS.Timeout|null} looks again while runs wait: a machine may join, come back or have its setting changed */
  let recheck = null;
  /** @type {Map<string, number>} when each machine's last scripted copy was launched */
  const lastOpenAt = new Map();
  /** @type {Map<string, Promise<unknown>>} each machine's launch chain */
  const openChains = new Map();
  /** @type {Set<string>} copies open right now, for stop() */
  const openCopies = new Set();

  // ------------------------------------------------------------ the line for a copy
  // One line, in the order the runs were asked for, front to back. A run keeps that place for every one of its copies: the
  // later ones, and one that goes back in line because its copy or its machine failed (joinLine):
  //   1. waiting for a scripted copy slot (testCopies.maxPerMachine): slotQueue. A run joins it as its hub save starts
  //      (copies.saveFirst) and is let in only once that save has settled, keeping its place meanwhile: the save holds
  //      no slot and no launch turn, and runs behind it that are ready go first;
  //   2. waiting for room on its machine (test copies' own line, which open_test_copy shares): copies.waitingForRoom().
  // A machine's launch chain (one scripted launch there at a time, PLAYTESTS_SCRIPTED_OPEN_GAP_MS apart) is taken for the launch
  // alone (Room.beforeLaunch), after the copy's download and delivery, and released once it is launched.
  // A slot that frees passes straight to the first ready one in slotQueue, so nobody arriving later takes it. A copy's
  // slot frees only once its close is confirmed (finishCopy), never while its Studio may still run.

  /**
   * @typedef {{askedAt: number, nth: number}} Turn  a run's place in the order: when it was asked for (a restart keeps it), then
   *   which of those asked for at the same moment came first
   * @typedef {object} SlotWaiter
   * @property {Turn} turn
   * @property {Group} group
   * @property {string} label
   * @property {number} weight    slots it needs at once (a multi-client copy: its server and players, clients + 1; else 1)
   * @property {number} backfilled  runs let ahead of it into free slots while it waits for its weight (PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS)
   * @property {string} [kept]    the machine kept free for it while it is the first in line (keptFor)
   * @property {Set<string>} [avoid]  machines that could not run it before (runShare, PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES)
   * @property {() => boolean} ready  its hub save has settled: it may take a slot
   * @property {() => boolean} stays  it takes no slot while an update waits (RunCallCtx)
   * @property {(got: Slot) => void} resolve
   * @property {(e: Error) => void} reject
   * @property {() => void} moved
   */
  /**
   * @typedef {object} Slot  what a run gets from the line
   * @property {string|null} machine  where its slots are ('' in one pool; null: no machine can take a copy, open() says why)
   * @property {number} weight       slots it holds there
   */
  /** @type {SlotWaiter[]} */
  const slotQueue = [];
  /** Runs started since the gateway did (Turn.nth). */
  let runCount = 0;
  /** A call with no run of its own stands last. @param {RunCallCtx} callCtx @returns {Turn} */
  const turnOf = (callCtx) => callCtx.turn ?? { askedAt: Infinity, nth: 0 };
  /** How many in line were asked for before this run, its own other copies included. @param {Turn} turn */
  const aheadOf = (turn) => {
    const at = slotQueue.findIndex((w) => (w.turn.askedAt - turn.askedAt || w.turn.nth - turn.nth) > 0);
    return at < 0 ? slotQueue.length : at;
  };
  /** Joins the line at its run's place (Turn). @param {SlotWaiter} waiter @returns {boolean} others wait behind it: their place changed */
  function joinLine(waiter) {
    if (!slotQueue.length) noMachineSince = null;
    const at = aheadOf(waiter.turn);
    slotQueue.splice(at, 0, waiter);
    return at < slotQueue.length - 1;
  }
  /** Runs waiting for the launch chain (Room.beforeLaunch), for the line's length. */
  let launchWaiting = 0;
  /** @type {number[]} how long each recent copy held its slot (ms), newest last, for the wait estimate */
  const holds = [];

  const roomWaiting = () => /** @type {number} */ (deps.testCopies?.copies?.waitingForRoom?.() ?? 0);
  /** Runs their owner cancelled (PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY), by run id: each copy's share ends at its next step. @type {Set<string>} */
  const cancelled = new Set();
  /** Copies the user took from their run with a button on the dashboard (takeCopy): that share ends at its next step. @type {Set<string>} */
  const taken = new Set();
  /**
   * Why this run's share must stop now (its owner cancelled it, or the user took its copy), or null.
   * @param {RunCallCtx} callCtx @param {string} [step] what the share is doing, for the answer
   */
  const cancelledWhy = (callCtx, step) => {
    if (callCtx.runId && cancelled.has(callCtx.runId)) return step ? fill(PLAYTESTS_SCRIPTED_CANCEL_AT_TEXT, { step }) : PLAYTESTS_SCRIPTED_CANCEL_TEXT;
    return callCtx.copyTaken?.() ? fill(PLAYTESTS_SCRIPTED_COPY_TAKEN_TEXT, { step: step ?? 'running' }) : null;
  };
  /** Throws once the run is cancelled. @param {RunCallCtx} callCtx */
  const halt = (callCtx) => { const why = cancelledWhy(callCtx); if (why) throw new Error(why); };
  /** Told as their run is cancelled: its copies that are still opening. @type {Map<string, Set<() => void>>} */
  const onCancel = new Map();
  /**
   * What promise answers, or null as soon as the run is cancelled (promise goes on).
   * @template T @param {RunCallCtx} callCtx @param {Promise<T>} promise @returns {Promise<T|null>}
   */
  async function unlessCancelled({ runId }, promise) {
    if (!runId) return promise;
    /** @type {() => void} */
    let tell = () => {};
    const told = new Promise((/** @type {(v: null) => void} */ resolve) => { tell = () => resolve(null); });
    const waiting = onCancel.get(runId) ?? new Set();
    onCancel.set(runId, waiting.add(tell));
    try { return await Promise.race([promise, told]); } finally {
      waiting.delete(tell);
      if (!waiting.size) onCancel.delete(runId);
    }
  }
  const updateWaits = () => Boolean(deps.updatePending?.());
  /** It may take a slot now. @param {Pick<SlotWaiter, 'ready'|'stays'>} w */
  const goes = (w) => w.ready() && !(w.stays() && updateWaits());
  /**
   * Runs with no copy yet begin or end their wait for an update: how long is counted, and whoever waits on the call that
   * started one gets its state, as the update waits for that call.
   */
  function noteHeld() {
    const waits = updateWaits();
    let changed = false;
    for (const entry of live.values()) {
      if (waits && entry.stays()) {
        if (entry.heldSince === null) { entry.heldSince = now(); changed = true; }
        for (const tell of [...entry.calls]) tell();
      } else if (!waits && entry.heldSince !== null) {
        entry.heldMs += now() - entry.heldSince;
        entry.heldSince = null;
        changed = true;
      }
    }
    if (changed) void saveRuns();
  }
  /** A queued group's place in the whole line (1 = next), or null when it is not waiting. @param {Group} group */
  function positionOf(group) {
    if (group.phase !== 'queued') return null;
    if (group.room) return group.room;
    const s = slotQueue.findIndex((w) => w.group === group);
    if (s >= 0) return roomWaiting() + s + 1;
    return null;
  }
  /**
   * About how long a queued group waits (s), or null when nothing says: in rounds, each as long as recent copies held
   * their slot. The line is played through on the machines there are now, front to back: a slot in use frees after one
   * round, and each run takes the slots it needs on the machine of its size that has them first, so a multiplayer run
   * counts only the machines that can hold it and what goes there before it, and starts on none of them before an older
   * run that waits for it too (admit). Null: no machine can take a copy, or those its size wait for agents' copies and
   * Blender jobs to end, which nothing here can tell.
   * @param {Group} group @returns {number|null}
   */
  function estimateSeconds(group) {
    const recentHolds = holds.length ? holds.reduce((a, b) => a + b, 0) / holds.length / SECOND : PLAYTESTS_SCRIPTED_ESTIMATE_DEFAULT_SECONDS;
    const machines = machinesNow();
    // It has its slots and waits for room on their machine, in the test copies' line.
    if (group.room) return Math.round(Math.ceil(group.room / Math.max(1, slotsNow())) * recentHolds);
    const own = slotQueue.findIndex((w) => w.group === group);
    if (own < 0) return null;
    const frees = new Map(machines.map((m) => [m.id, Array.from({ length: m.slots }, (_, i) => (i < busyOn(m.id) ? 1 : 0))]));
    /** @type {{w: SlotWaiter, at: number}[]} the runs before it that may go now, and the round each starts in (Infinity: nothing says) */
    const older = [];
    /** The round it starts in, its slots taken from then on. @param {Pick<SlotWaiter, 'weight'|'avoid'>} w @returns {number|null} */
    const start = (w) => {
      const need = needOf(w.weight, machines);
      /** @type {{slots: number[], at: number}|null} */
      let best = null;
      for (const m of usableFor(w.avoid, machines, w.weight)) {
        const slots = (frees.get(m.id) ?? []).sort((a, b) => a - b);
        if (slots.length < need || need <= 0) continue;
        const at = Math.max(slots[need - 1], ...(w.weight > 1 ? older.filter((o) => waitsFor(o.w, m, machines)).map((o) => o.at) : []));
        if (at < (best?.at ?? Infinity)) best = { slots, at };
      }
      if (!best) return null;
      best.slots.fill(best.at + 1, 0, need);
      return best.at;
    };
    // Agents' copies waiting for room go first (positionOf counts them too); the runs waiting there have their slots.
    const runsThere = [...live.values()].flatMap((e) => e.groups).filter((g) => g.room).length;
    for (let i = roomWaiting() - runsThere; i > 0; i--) start({ weight: 1 });
    for (const w of slotQueue.slice(0, own)) {
      const at = start(w) ?? Infinity;
      // One that stays in line for an update is passed (goes).
      if (!(w.stays() && updateWaits())) older.push({ w, at });
    }
    const at = start(slotQueue[own]);
    return at === null ? null : Math.round(at * recentHolds);
  }
  /**
   * What a run that needs several slots on one machine waits for: which machines are big enough now, and why the others
   * its size take none. '' for a run needing one. @param {SlotWaiter|undefined} w
   */
  function needText(w) {
    const machines = machinesNow();
    if (!w || w.weight <= 1 || !machines.some((m) => m.id)) return '';
    const away = (deps.testCopies?.copies?.machinesAway?.() ?? [])
      .filter((/** @type {{machine: string}} */ a) => Number(ctx.rules.get('testCopies.maxPerMachine', { machine: a.machine }) ?? maxCopies()) >= w.weight)
      .map((/** @type {{reason: string}} */ a) => a.reason).join('; ');
    const why = away ? ` (${away})` : '';
    const needs = `needs ${w.weight} places on one machine`;
    const big = usableFor(w.avoid, machines, w.weight).filter((m) => sizeOf(m) >= w.weight);
    if (!big.length) return `${needs}; no machine that big can take one now${why}, so it takes all of a smaller one`;
    const names = big.map((m) => m.id).join(', ');
    const held = big.every((m) => m.slots < w.weight) ? `; it waits for agents' own copies or Blender jobs there to end (${big.map((m) => `${m.others} of ${sizeOf(m)} places on ${m.id}`).join(', ')})` : '';
    return `${needs}; big enough now: ${names}${why}${held}`;
  }
  /** The progress line for a queued group. @param {Group} group */
  function lineText(group) {
    const position = positionOf(group);
    if (position === null) return 'waiting for a copy';
    if (updateWaits() && slotQueue.find((w) => w.group === group)?.stays()) return PLAYTESTS_SCRIPTED_HELD_TEXT;
    const seconds = estimateSeconds(group);
    const about = seconds === null ? '' : `, about ${Math.max(1, Math.round((seconds * SECOND) / MINUTE))} min`;
    const needs = needText(slotQueue.find((w) => w.group === group));
    // Why it waits, as Devices counts it (the user saw an agent told "full" while Devices counted fewer).
    const taken = slotsText();
    const out = outText();
    if (out) return `waiting in line for a test copy: ${position === 1 ? 'next' : `${position - 1} ahead`}; no machine can take one now: ${out}`;
    return `waiting in line for a test copy: ${position === 1 ? 'next' : `${position - 1} ahead`}${about}${needs ? `; ${needs}` : ''}${taken ? `; ${taken}` : ''}`;
  }
  /** Everyone still in line hears their new place. */
  const moved = () => { for (const w of slotQueue) w.moved(); };
  /** Some machine has Playtests here on and lets agents press Play (down or not): without one, nothing will ever take a copy. */
  const anyAllowed = () => (typeof router?.playtestMachines === 'function' ? router.playtestMachines().some((/** @type {string} */ m) => agentPlay(ctx.rules, m)) : true);
  /** Looks at the line again in a while (PLAYTESTS_SCRIPTED_MACHINE_RECHECK_MS) while anyone waits in it. */
  function armRecheck() {
    if (slotQueue.some((w) => w.ready())) health.runsWait();
    if (recheck || stopping) return;
    recheck = setTimeout(() => { recheck = null; if (admit()) moved(); }, PLAYTESTS_SCRIPTED_MACHINE_RECHECK_MS);
    recheck.unref?.();
  }

  /**
   * Takes scripted copy slots on one machine, waiting in line for them (testCopies.maxPerMachine per machine), and
   * only once ready() (its hub save has settled). Answers the machine and the slots held there.
   * @param {string} label @param {() => boolean} stays it takes no slot while an update waits (RunCallCtx) @param {Group} group @param {() => void} onMove
   * @param {Turn} turn its run's place in the line
   * @param {number} [weight] slots needed at once on one machine (a multi-client copy: clients + 1)
   * @param {boolean} [again] it had a slot before (runShare): back at its run's place, never ahead of runs asked for earlier
   * @param {Set<string>} [avoid] machines that could not run it before (runShare): another one takes it while there is one
   * @param {() => boolean} [ready] its hub save has settled (default: at once)
   * @param {HeldPlace|null} [held] the place its run took while its folder was not quiet yet: this one stands there now
   * @returns {Promise<Slot>}
   */
  async function takeSlot(label, stays, group, onMove, turn, weight = 1, again = false, avoid = undefined, ready = () => true, held = null) {
    held?.handOver();
    if (!slotQueue.length && goes({ ready, stays })) {
      const machines = machinesNow();
      // Playtests here, or agents' Play, off everywhere: straight on to open(), which refuses and says so.
      if (!machines.length && !anyAllowed()) return { machine: null, weight: 0 };
      // Slots taken by Studios run_playtest does not hold count as taken: it waits in line for them.
      const w = needOf(weight, machines);
      const m = machines.length && w > 0 ? pickFor(w, usableFor(avoid, machines, weight)) : null;
      if (m !== null) { pickedDecision(label, m, machines); take(m, w); return { machine: m, weight: w }; }
    }
    const ahead = aheadOf(turn);
    // Only waiting on its own hub save, with nobody ahead: no hold to record.
    if (ready() || slotQueue.length) {
      const needs = weight > 1 ? `${weight} copy slots on one machine (a server and its players count as copies)` : 'a copy slot';
      const taken = slotsText();
      activity.decide({
        rule: weight > 1 ? 'playtests.scripted.maxClients' : 'testCopies.maxPerMachine', action: 'hold',
        summary: `${label} waits in line for ${needs}: ${taken || outText() || 'no machine in Playtests or Both mode can take a copy now'}, and ${ahead} ${ahead === 1 ? 'run waits' : 'runs wait'} ahead${again ? ' (back at the place its run was asked for: its last copy could not finish)' : ''}`,
        detail: { running: runningNow(), slots: Object.fromEntries(busy), label, ahead, weight },
      });
    }
    return new Promise((resolve, reject) => {
      const others = joinLine({ turn, group, label, weight, backfilled: 0, avoid, ready, stays, resolve, reject, moved: onMove });
      onMove();
      // A multi-client run at the front may let this one into a free slot (PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS);
      // a machine may have room the line has not looked at yet.
      if (admit() || others) moved();
    });
  }
  /**
   * A run's place in line while its project folder is not quiet yet (sources.js freeze). It would wait there anyway: it
   * keeps looking meanwhile, and its first copy goes on from the same place (takeSlot). Its turn coming while the folder
   * still changes is the last look's: the slot is held for that look alone.
   * @typedef {import('./sources.js').InLine & {group: Group, settled: () => void, handOver: () => boolean, leave: () => void}} HeldPlace  handOver: it left the line, where it stood
   * @param {Project} project @param {RunCallCtx} callCtx @returns {HeldPlace}
   */
  function heldPlace(project, callCtx) {
    const label = fill(PLAYTESTS_SCRIPTED_RUN_LABEL, { project: project.name });
    const who = callCtx.runId ? `${label} (${callCtx.runId})` : label;
    const stays = () => Boolean(callCtx.stays?.());
    /** @type {Group} */
    const group = { phase: 'queued', doing: '', target: null, suites: [], room: null };
    /** @type {SlotWaiter|null} */
    let waiter = null;
    /** @type {Slot|null} */
    let slot = null;
    /** @type {Error|null} it was cancelled */
    let ended = null;
    let joined = false;
    let why = '';
    let readyAt = Infinity;
    let wake = () => {};
    const ready = () => now() >= readyAt;
    const tell = () => { group.doing = `${why}; ${lineText(group)}`; callCtx.progress?.(group.doing); };
    const enter = () => {
      waiter = {
        turn: turnOf(callCtx), group, label: who, weight: 1, backfilled: 0, ready, stays, moved: tell,
        resolve: (got) => { slot = got; waiter = null; wake(); },
        reject: (e) => { ended = e; waiter = null; wake(); },
      };
      return joinLine(waiter);
    };
    const check = () => { if (ended) throw ended; };
    return {
      group,
      join(text, at) {
        check();
        readyAt = at;
        if (joined && text === why) return;
        why = text;
        if (!joined) {
          joined = true;
          callCtx.groups?.push(group);
          if (enter()) moved();
          callCtx.placed?.();
        }
        tell();
      },
      up() { check(); return slot !== null; },
      async rest(ms) {
        const woken = new Promise((/** @type {(v: void) => void} */ resolve) => { wake = resolve; });
        if (admit()) moved();
        if (!slot && !ended) await Promise.race([sleep(ms), woken]);
        check();
      },
      settled() {
        readyAt = Infinity;
        if (!slot) return;
        // Its code still has to be built before its copy: whoever is ready takes the slot meanwhile, and this run is back at its place.
        const { machine, weight } = slot;
        slot = null;
        enter();
        giveSlot(machine, weight);
      },
      handOver() {
        const mine = callCtx.groups?.indexOf(group) ?? -1;
        if (mine >= 0) callCtx.groups?.splice(mine, 1);
        const at = waiter ? slotQueue.indexOf(waiter) : -1;
        if (at >= 0) slotQueue.splice(at, 1);
        waiter = null;
        return at >= 0;
      },
      leave() {
        const left = this.handOver();
        if (slot) { const { machine, weight } = slot; slot = null; giveSlot(machine, weight); } else if (left) moved();
      },
    };
  }
  /** Gives back n slots on a machine: the first ready one in line takes them once its whole weight fits there (first come, first served). @param {string|null} machine @param {number} [n] */
  function giveSlot(machine, n = 1) {
    if (machine !== null && n > 0) {
      const left = busyOn(machine) - n;
      if (left > 0) busy.set(machine, left); else busy.delete(machine);
    }
    admit();
    moved();
  }
  /**
   * Lets the first ready one in line in while its weight fits on some machine (the one with the most slots free); while
   * it fits nowhere, a bounded number of ready runs behind it needing one slot take slots that would sit free
   * (backfill) on the one machine kept free for it (keptFor). Every other machine takes the runs needing one slot behind
   * it freely, and one it never goes to (its slots could never hold it, or it failed it) runs of any size. One needing several slots passes no older run that
   * waits for that machine, the first in line or not: it would take the slots that one is waiting for. Runs whose hub save is still going keep their place and are passed over until it settles.
   * @returns {boolean} anyone was let in
   */
  function admit() {
    // Nobody waits: a later wait for a machine starts its own clock.
    if (!slotQueue.length) { noMachineSince = null; return false; }
    noteHeld();
    // Every one of them waits for the update (or its hub save): looked at again, as nothing says when the update is called off.
    if (updateWaits() && !slotQueue.some(goes)) { noMachineSince = null; armRecheck(); return false; }
    const machines = machinesNow();
    let any = false;
    if (!machines.length && outText()) {
      // Only out of the playtest pool until a trial passes (playtests.takeOutFailingMachines): they wait on for it.
      noMachineSince = null;
      armRecheck();
      return false;
    }
    if (!machines.length) {
      // No machine can take a copy now (down, signed out, open_test_copy off): wait for one to come (back), then each
      // goes on to open its copy, which refuses with the reason (PLAYTESTS_SCRIPTED_NO_MACHINE_WAIT_MS).
      noMachineSince ??= now();
      if (anyAllowed() && now() - noMachineSince < PLAYTESTS_SCRIPTED_NO_MACHINE_WAIT_MS) { armRecheck(); return false; }
      const gone = slotQueue.filter((w) => !(w.stays() && updateWaits()));
      for (const w of gone) slotQueue.splice(slotQueue.indexOf(w), 1);
      activity.decide({
        constant: 'playtests.PLAYTESTS_SCRIPTED_NO_MACHINE_WAIT_MS', action: 'other',
        summary: `${gone.length} ${gone.length === 1 ? 'run' : 'runs'} in line went on to open a copy with no machine able to take one for ${Math.round((now() - noMachineSince) / SECOND)} s: each is told why`,
        detail: { runs: gone.map((w) => w.label) },
      });
      noMachineSince = null;
      for (const w of gone) w.resolve({ machine: null, weight: 0 });
      return true;
    }
    noMachineSince = null;
    // No machine has a slot left for run_playtest (Studios it does not hold take them all): everyone waits in line,
    // looked at again while they wait, as with a machine down. Nobody is let in with no slot to hold.
    if (machines.every((m) => m.slots <= 0)) { armRecheck(); return false; }
    for (;;) {
      const i = slotQueue.findIndex(goes);
      if (i < 0) break;
      const w = needOf(slotQueue[i].weight, machines);
      const m = pickFor(w, usableFor(slotQueue[i].avoid, machines, slotQueue[i].weight));
      if (m === null) break;
      const [next] = slotQueue.splice(i, 1);
      pickedDecision(next.label, m, machines);
      take(m, w);
      next.resolve({ machine: m, weight: w });
      any = true;
    }
    const head = slotQueue.find(goes);
    if (!head) return any;
    const w = needOf(head.weight, machines);
    /** Where a run needing several slots may go now: a machine none of the older ones waits for. @param {SlotWaiter} x */
    const largeFor = (x) => {
      const older = slotQueue.slice(0, slotQueue.indexOf(x)).filter(goes);
      const id = pickFor(needOf(x.weight, machines), usableFor(x.avoid, machines, x.weight).filter((m) => !older.some((o) => waitsFor(o, m, machines))));
      const m = machines.find((o) => o.id === id);
      return m ? { m, never: m } : null;
    };
    // Only slots that would sit free: on the machine kept free for the first in line, PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS
    // runs; on any other, every run behind it.
    const kept = keptFor(head, machines);
    /** Where a run behind the first in line may go now. @param {SlotWaiter} x */
    const spareFor = (x) => {
      if (x === head || !goes(x)) return null;
      if (x.weight !== 1) return largeFor(x);
      const open = machines.filter((m) => busyOn(m.id) < m.slots && allows(x.avoid, m.id, machines, 1));
      const never = open.find((m) => !waitsFor(head, m, machines)) ?? open.find((m) => m.id !== kept);
      const m = never ?? (head.backfilled < PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS ? open.find((o) => busyOn(o.id) + w > o.slots) : undefined);
      return m ? { m, never } : null;
    };
    for (;;) {
      // The first of them with somewhere to go: one that may not go to the only free machine holds nobody up.
      const i = slotQueue.findIndex((x) => spareFor(x) !== null);
      const spare = i < 0 ? null : spareFor(slotQueue[i]);
      if (!spare) break;
      const { m, never } = spare;
      const [next] = slotQueue.splice(i, 1);
      const need = needOf(next.weight, machines);
      pickedDecision(next.label, m.id, machines);
      take(m.id, need);
      if (!never) {
        head.backfilled++;
        activity.decide({
          constant: 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS', action: 'other', ...(m.id ? { machine: m.id } : {}),
          summary: `${next.label} ran ahead of the multi-client run ${head.label} while it waited for ${w} slots${m.id ? ` on one machine` : ''}, in a slot that would have sat free${m.id ? ` on '${m.id}'` : ''} (${head.backfilled} of at most ${PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS} runs let ahead of it)`,
          detail: { label: next.label, ahead: head.label, backfilled: head.backfilled, running: runningNow(), machine: m.id },
        });
      }
      next.resolve({ machine: m.id, weight: need });
      any = true;
    }
    if (slotQueue.length) armRecheck();
    return any;
  }
  /**
   * How many copies a game's suites spread over now (PLAYTESTS_SCRIPTED_SPLIT_ONLY_INTO_FREE_SLOTS): one while anyone
   * waits in line, else no more than the slots free now.
   * @param {number} asked @param {string} label @param {number} suiteCount @param {Group} own  the run's own held place in line, not counted
   * @returns {{copies: number, why: string|null}} why: why fewer than asked
   */
  function copiesNow(asked, label, suiteCount, own) {
    if (!PLAYTESTS_SCRIPTED_SPLIT_ONLY_INTO_FREE_SLOTS || asked <= 1) return { copies: asked, why: null };
    const waiting = slotQueue.filter((w) => w.group !== own).length + launchWaiting + roomWaiting();
    const slots = slotsNow();
    const free = slots - runningNow();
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
  /** An update started waiting: runs with no copy yet take none, and stay in line for the next gateway (PLAYTESTS_SCRIPTED_KEPT_FORMAT). */
  function updateHeld() {
    if (!updateWaits()) return;
    noteHeld();
    // Runs waiting for room on their machine look again now, and go back in line (their giveUp).
    deps.testCopies?.copies?.wakeWaiters?.();
    if (slotQueue.length) armRecheck();
    moved();
  }

  /**
   * Opens a fresh copy. Its launch waits its turn in its machine's launch chain (copies launched within a few seconds of each other
   * can lose their MCP connection), but its download and delivery do not. On a full machine it waits in the test copies'
   * line until room frees (PLAYTESTS_SCRIPTED_WAIT_FOR_ROOM).
   * @param {Project} project @param {string} label @param {RunCallCtx} callCtx @param {Group} group @param {(p: Group['phase']) => void} phase @param {() => void} onMove
   * @param {string|null} machine where its slot is ('' or null: open() picks)
   * @param {number} weight Studios it runs at once there (a multi-client copy's server and players: the room holds them too)
   * @param {*} saved the run's hub save (copies.saveFirst), settled: open() uses it and saves nothing again
   * @param {() => void} claimed the test copies' room took it (Room.onClaimed): its copy starts now
   * @param {RunCode} code the run's frozen code, synced into the copy as it opens; its Rojo server runs meanwhile
   * @returns {Promise<{target: string, copy: Record<string, *>}>}
   */
  async function openCopy(project, label, callCtx, group, phase, onMove, machine, weight, saved, claimed, code) {
    // Cancelled while it waited in line: it never opens a copy.
    halt(callCtx);
    phase('opening');
    // The copy is named with the agent's own words, its intent (the user, 2026-12-05: "I want to see the
    // text the agent set the name of the playtest to"), as open_test_copy's copies are; the run's label without one.
    const purpose = purposeFrom({ intent: callCtx.intent }) ?? label;
    /** Why its machine can no longer hold it (PLAYTESTS_SCRIPTED_ROOM_GONE_TEXT), once seen while it waits for room. @type {string|null} */
    let roomGone = null;
    /** Cancelled before its copy was open. Kept here: the run's own mark goes as it ends, maybe before the copy looks. @type {string|null} */
    let given = null;
    const givenUp = () => (given ??= cancelledWhy(callCtx));
    /**
     * Its machine's slots all taken by Studios outside run_playtest's (copies that would not close, agents' copies)
     * while another machine has room for it now: it goes there. With room nowhere else it keeps waiting here.
     */
    const noRoomLeft = () => {
      if (!machine) return null;
      const machines = machinesNow();
      const here = machines.find((m) => m.id === machine);
      const need = needOf(weight, machines);
      if (!here || here.slots >= need) return null;
      const elsewhere = machines.some((m) => m.id !== machine && m.slots - busyOn(m.id) >= need);
      if (!elsewhere) return null;
      return fill(PLAYTESTS_SCRIPTED_ROOM_GONE_TEXT, { machine, why: `${here.slots} of its test copies at once are left for run_playtest (Studios it does not hold take the rest)` });
    };
    // The launch chain: taken just before the launch (beforeLaunch), given back once launched (onLaunched) or when open() ends.
    /** @type {(() => void)|null} */
    let release = null;
    const launched = () => { const r = release; release = null; r?.(); };
    let tookTurn = false;
    /** @param {string} [on] the machine it launches on */
    const beforeLaunch = async (on = machine ?? '') => {
      if (tookTurn) return;
      tookTurn = true;
      /** @type {() => void} */
      let free = () => {};
      const mine = new Promise((resolve) => { free = () => resolve(undefined); });
      const previous = openChains.get(on) ?? Promise.resolve();
      openChains.set(on, previous.then(() => mine));
      launchWaiting++;
      try { await previous; } finally { launchWaiting--; }
      release = free;
      // PLAYTESTS_SCRIPTED_OPEN_CHAIN_UNTIL_LAUNCHED off: the turn is held until open() ends.
      const last = lastOpenAt.get(on);
      const wait = last === undefined ? 0 : last + PLAYTESTS_SCRIPTED_OPEN_GAP_MS - now();
      if (wait > 0) {
        activity.decide({
          constant: 'playtests.PLAYTESTS_SCRIPTED_OPEN_GAP_MS', action: 'hold', ...(on ? { machine: on } : {}),
          summary: `Held a scripted copy of ${project.name} ${Math.round(wait / SECOND)} s: copies launched seconds apart on one machine lose their connection`, detail: { waitMs: wait, label },
        });
        await sleep(wait);
      }
      lastOpenAt.set(on, now());
    };
    /** @type {Promise<() => Promise<void>>|undefined} this copy's use of the server */
    let use;
    const serving = () => (use ??= code.served?.use());
    /** @type {import('../testCopies/copies.js').Room} */
    const room = {
      ...(PLAYTESTS_SCRIPTED_WAIT_FOR_ROOM ? { waitMs: Infinity } : {}),
      giveUp: () => givenUp() ?? (callCtx.stays?.() && updateWaits() ? PLAYTESTS_SCRIPTED_HELD_TEXT : null) ?? (roomGone = noRoomLeft()),
      onWait: (at) => {
        const was = group.room;
        group.room = at.position;
        if (group.phase !== 'queued') phase('queued');
        if (was !== at.position) onMove();
      },
      // The code's Rojo server starts beside the copy, so the copy never waits for it.
      onClaimed: () => { group.room = null; phase('opening'); claimed(); void serving()?.catch(() => {}); },
      beforeLaunch,
      // A slow machine's copy is waited for until its launch connects or fails: a run is no call that must answer in time.
      wanted: () => !givenUp() && !stopping,
      ...(PLAYTESTS_SCRIPTED_OPEN_CHAIN_UNTIL_LAUNCHED ? { onLaunched: launched } : {}),
      ...(weight > 1 ? { weight } : {}),
      // The copies one run spreads over (Copies per run) read as parts of it on Devices.
      ...(callCtx.runId ? { run: callCtx.runId } : {}),
    };
    // Never launched (or the turn is held to the end): the next launch may go once it ends.
    const opening = need('testCopies').copies.open(
      { project: project.id, purpose, ...(machine ? { machine } : {}) },
      { ...(callCtx.intent ? { intent: callCtx.intent } : {}), rawArgs: { ...(callCtx.rawArgs ?? {}), purpose }, room, ...(saved ? { saved } : {}), ...(code.served ? { codeFrom: { id: code.served.id, ready: serving } } : {}), ...(code.place ? { runPlace: code.place } : {}) },
    ).finally(() => {
      launched();
      // A cancelled run's copy still opening keeps the code's server until it is done.
      void use?.then((done) => done()).catch(() => {});
    });
    let reply;
    try { reply = await unlessCancelled(callCtx, opening); } finally { group.room = null; }
    if (!reply && givenUp()) {
      // Cancelled while it opens (in an empty Studio kept there, say): the run ends now, and the copy closes once it is open.
      const closing = opening.then((late) => closeUnused(valueOf(late), label)).catch(() => {});
      tails.add(closing);
      void closing.finally(() => tails.delete(closing));
      halt(callCtx);
    }
    const value = valueOf(reply);
    if (value?.ended) {
      halt(callCtx);
      if (!roomGone) throw Object.assign(new Error(PLAYTESTS_SCRIPTED_HELD_TEXT), { held: true });
      activity.decide({
        constant: 'playtests.PLAYTESTS_SCRIPTED_ROOM_GONE_TEXT', action: 'skip', ...(machine ? { machine } : {}),
        summary: `${label}: stopped waiting for room on '${machine}': ${roomGone}`, detail: { label, run: callCtx.runId ?? null },
      });
      throw new Error(`could not open a test copy: ${roomGone}`);
    }
    const target = value?.opened?.target_studio_id;
    // The user closed or restarted it while it was still being made ready: theirs now, so nothing here closes it.
    if (target && taken.has(String(target))) throw Object.assign(new Error(PLAYTESTS_SCRIPTED_COPY_TAKEN_TEXT), { copyTaken: true });
    // A run_playtest copy is a playtest by making (TEST_COPIES_FLAG_UNPLAYED).
    if (target) need('testCopies').copies.notePlaytest?.(String(target));
    const connected = Boolean(value?.ok && target && value.opened?.status === 'connected');
    const stale = connected && code.served ? notDelivered(value) : null;
    if (stale) {
      activity.decide({
        constant: 'playtests.PLAYTESTS_SCRIPTED_NOT_CURRENT_CODE_TEXT', action: 'skip', machine: machineOf(String(target)), studio: String(target),
        summary: `${label}: nothing is tested in ${target}: its Rojo sync ${stale}`, detail: { label, run: callCtx.runId ?? null, why: stale },
      });
    }
    if (!connected || stale) {
      const why = stale ? null : value?.error || value?.opened?.error || value?.opened?.message || (reply?.content ? textOf(reply) : JSON.stringify(reply ?? null));
      // Whose fault the copies feature, or its launch, says it is.
      const fault = stale ? 'gateway' : [value?.fault, value?.opened?.fault].find(isFault);
      const said = stale ? fill(PLAYTESTS_SCRIPTED_NOT_CURRENT_CODE_TEXT, { why: stale }) : `could not open a test copy: ${String(why).slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`;
      const launchFailed = !connected && Boolean(value?.opened) && value.opened.status !== 'refused';
      const file = value?.opened?.status === 'starting' ? value.opened.place?.file : null;
      const at = value?.machine ?? machine;
      // Still starting: its launch is settled later (launchSettled), and may be the failure that sets off a check of its machine.
      const landed = file && at && health.nearCheck(at, 'copy') ? new Promise((/** @type {(v?: void) => void} */ resolve) => { landing.set(file, () => resolve()); }) : null;
      const error = Object.assign(faulted(said, fault), { deliveryFault: Boolean(stale), launchFailed, landed, closing: /** @type {Promise<void>|null} */ (null) });
      const closed = await closeUnused(value, label);
      if (closed && !closed.closed) error.closing = closed.settled;
      throw error;
    }
    return { target: String(target), copy: value };
  }

  /**
   * Closes a copy its run has no use for now, not left for the idle sweep; its slot frees once it has. One that still
   * starts is closed once it connects (launchSettled), or it would hold its room unused.
   * @param {Record<string, *>|null|undefined} value what copies.open answered @param {string} label
   */
  async function closeUnused(value, label) {
    const target = value?.opened?.target_studio_id;
    if (target) {
      openCopies.add(String(target));
      return closeCopy(String(target), label, `${label} could not use it`);
    }
    if (value?.opened?.status === 'starting' && value.opened.place?.file) late.set(value.opened.place.file, label);
    return null;
  }

  /**
   * Closes a copy the run is done with. closed: the close is confirmed. Otherwise the copy is stranded (retried in the
   * background) and settled resolves once it closed or the retries gave up: its slot is held until then (finishCopy).
   * @param {string} target @param {string} label @param {string} [why] why it closes (default: the run is done with it)
   * @returns {Promise<{closed: boolean, settled: Promise<void>}>}
   */
  function closeCopy(target, label, why) {
    const known = closes.get(target);
    if (known) return known;
    const closing = (async () => {
      activity.event({ type: 'run-playtest', machine: machineOf(target), studio: target, message: `Closing ${target}: ${why ?? `${label} is done with it`}` });
      const failed = await tryClose(target);
      openCopies.delete(target);
      if (!failed) return { closed: true, settled: Promise.resolve() };
      activity.event({ type: 'run-playtest', machine: machineOf(target), studio: target, message: `closing the copy failed: ${failed.slice(0, PLAYTESTS_SCRIPTED_CLOSE_FAILURE_CHARS)}` });
      return { closed: false, settled: strand(target, label, failed) };
    })();
    closes.set(target, closing);
    void closing.then((c) => c.settled).finally(() => { if (closes.get(target) === closing) closes.delete(target); });
    return closing;
  }
  /** @type {Map<string, Promise<{closed: boolean, settled: Promise<void>}>>} closes in flight (or stranded), by copy */
  const closes = new Map();

  /**
   * The user's own Close, Restart or Save on a copy (launch/userActions.js): the run using it lets go first, so its share
   * ends at its next step (PLAYTESTS_SCRIPTED_COPY_TAKEN_TEXT) and neither closes the copy nor opens another. Its slot
   * frees once work is done. A window no run uses: just the work.
   * @template T @param {string} target @param {() => Promise<T>} work @returns {Promise<T>}
   */
  async function takeCopy(target, work) {
    const copies = deps.testCopies?.copies;
    const run = copies?.runOf?.(target) ?? recent.find((r) => r.state === 'running' && r.copies.includes(target))?.id ?? null;
    if (!openCopies.has(target) && !(run && live.has(run))) return work();
    // Already closing: the run is done with it.
    if (closes.has(target)) return work();
    openCopies.delete(target);
    taken.add(target);
    copies?.leaveRun?.(target);
    activity.event({ type: 'run-playtest', by: 'you', machine: machineOf(target), studio: target, message: `Ended the playtest in ${target}${run ? ` (${run})` : ''} from the dashboard` });
    const working = work();
    const done = working.then(() => {}, () => {}).then(() => ({ closed: true, settled: Promise.resolve() }));
    closes.set(target, done);
    void done.then(() => { if (closes.get(target) === done) closes.delete(target); });
    return working;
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
  // passes. Left alone it held Play and its turn for hours, and every gateway update waited on it (2026-12-06). Its slot
  // stays held meanwhile (a copy that may still run takes room), and an update does not wait for it.

  /** @type {Map<string, {label: string, since: number, tries: number, settled: Promise<void>}>} */
  const stranded = new Map();
  /** @param {string} target @param {string} label @param {string} why @returns {Promise<void>} once it closed or the retries gave up */
  function strand(target, label, why) {
    const known = stranded.get(target);
    if (known) return known.settled;
    if (stopping) return Promise.resolve();
    /** @type {{label: string, since: number, tries: number, settled: Promise<void>}} */
    const entry = { label, since: now(), tries: 0, settled: Promise.resolve() };
    stranded.set(target, entry);
    activity.event({
      type: 'run-playtest', machine: machineOf(target), studio: target,
      message: `${target} (${label}) could not be stopped and closed (${why.slice(0, PLAYTESTS_SCRIPTED_CLOSE_FAILURE_CHARS)}); trying again every ${PLAYTESTS_SCRIPTED_STRANDED_RETRY_MS / SECOND} s, its copy slot held meanwhile`,
    });
    entry.settled = (async () => {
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
            summary: `Closed ${target} (${label}) on try ${entry.tries}: the run could not stop and close it when it ended; its copy slot is free`,
            detail: { label, tries: entry.tries, strandedMs: now() - entry.since },
          });
          return;
        }
        if (now() - entry.since >= PLAYTESTS_SCRIPTED_STRANDED_GIVE_UP_MS) {
          stranded.delete(target);
          activity.decide({
            constant: 'playtests.PLAYTESTS_SCRIPTED_STRANDED_GIVE_UP_MS', action: 'skip', machine: machineOf(target), studio: target,
            summary: `Gave up closing ${target} (${label}) after ${entry.tries} tries: ${failed.slice(0, PLAYTESTS_SCRIPTED_CLOSE_FAILURE_CHARS)}; its copy slot is given back unconfirmed (the test copies still count a Studio left running there)`,
            detail: { label, tries: entry.tries },
          });
          return;
        }
      }
    })();
    return entry.settled;
  }

  let stopping = false;
  /** Copies whose Play stop, network restore or close runs after their run answered (E1), for a pending update: target -> what. @type {Map<string, string>} */
  const wrappingUp = new Map();
  /** Every share's wrap-up still going (idle()). @type {Set<Promise<void>>} */
  const tails = new Set();

  // ------------------------------------------------------------ machines out of the playtest pool
  // playtests.takeOutFailingMachines (machineHealth.js): fed by the launches of test copies (launchSettled) and by
  // multiSession; tryOut says whether a machine that failed twice is taken out, and when one that was comes back.

  /** Copies a run gave up on while they still started, by their file: told once their launch settled. @type {Map<string, () => void>} */
  const landing = new Map();
  /** Copies whose run ended while they still started, by their file, and that run's label: closed as they connect. @type {Map<string, string>} */
  const late = new Map();
  /** Machines whose trial runs now, for a pending update. @type {Map<string, string>} */
  const trials = new Map();
  /**
   * One trial, in a copy of an empty place, of what the machine failed to bring up. A copy: it opens there, connects,
   * plays and stops. A multi-client test: it opens there, and a server and PLAYTESTS_MACHINE_TRIAL_CLIENTS players come up.
   * @param {string} machine @param {import('./machineHealth.js').Kind} kind @returns {Promise<import('./machineHealth.js').Trial>}
   */
  async function tryOut(machine, kind) {
    const copies = deps.testCopies?.copies;
    if (!copies?.openTrial || !copies.playtestMachines?.({ trial: true }).includes(machine)) return { notNow: 'it can take no test copy now' };
    if (deps.updatePending?.()) return { notNow: 'an update waits' };
    const label = `Playtest trial of ${machineLabel(machine)}`;
    const runId = `trial_${randomId()}`;
    trials.set(machine, `${label} (${runId})`);
    /** @type {string|null} */
    let target = null;
    try {
      const value = await copies.openTrial(machine, { purpose: label, run: runId, wanted: () => !stopping, ...(kind === 'session' ? { weight: PLAYTESTS_MACHINE_TRIAL_CLIENTS + 1 } : {}) });
      if (value.refused) return { notNow: String(value.error ?? value.opened?.message ?? 'refused'), started: value.opened?.signed_out === true };
      if (value.opened?.target_studio_id) target = String(value.opened.target_studio_id);
      if (!target || value.opened.status !== 'connected') return { ok: false, why: `the copy did not open: ${String(value.error ?? value.opened?.message ?? value.opened?.status).slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}` };
      openCopies.add(target);
      copies.notePlaytest?.(target);
      if (kind === 'session') return await trySession(target, label);
      await playTurn(target, label, { runId }, '', () => {});
      const started = await callPlay('start_stop_play', { target_studio_id: target, is_start: true });
      if (started.isError && !/READY/.test(started.text)) return { ok: false, why: `Play did not start: ${started.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}` };
      const ended = await callPlay('start_stop_play', { target_studio_id: target, is_start: false });
      return ended.isError ? { ok: false, why: `Play did not stop: ${ended.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}` } : { ok: true };
    } finally {
      if (target) {
        deps.playtests?.playtests?.endTurnsOf?.('run', runId);
        const closing = await closeCopy(target, label);
        if (!closing.closed) await closing.settled;
      }
      trials.delete(machine);
    }
  }
  /**
   * A trial's multi-client test: every player must join within PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS, at the first
   * try. The test's own server counts them and ends it.
   * @param {string} target @param {string} label @returns {Promise<import('./machineHealth.js').Trial>}
   */
  async function trySession(target, label) {
    const clients = PLAYTESTS_MACHINE_TRIAL_CLIENTS;
    const seconds = PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS;
    const id = `mt_${randomId()}`;
    try {
      const { began, after: raw } = await startTest({ target, label, code: multiTrialLuau({ id, clients, joinSeconds: seconds }) }, async () => {
        // The server waits as long itself, from its own start: its answer may come that much later.
        const deadline = now() + seconds * SECOND + PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS;
        for (;;) {
          const polled = await luau(target, multiPollLuau(id), 'Edit', PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS);
          if (polled.isError || polled.text !== 'WAITING' || now() >= deadline) return polled.text;
        }
      });
      if (!began.ok) return { notNow: began.error, started: true };
      if (raw === null) return { ok: false, why: `the multiplayer test did not start: ${began.value.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}` };
      /** @type {*} */
      let report = null;
      try { report = JSON.parse(raw); } catch { /* no report */ }
      const joined = Number(report?.Joined ?? NaN);
      if (joined >= clients) return { ok: true };
      const why = Number.isFinite(joined) ? `${joined} of ${clients} players joined within ${seconds} s` : raw === 'WAITING' ? `its server never answered` : String(report?.Cases?.[0]?.Message ?? raw);
      return { ok: false, why: why.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS) };
    } finally {
      await endPlayChildren(target, label).catch(() => {});
    }
  }
  const health = createMachineHealth({
    rules: ctx.rules, activity, now, trial: tryOut, label: machineLabel,
    ...(ctx.dataDir ? { dataDir: ctx.dataDir } : {}), ...(deps.sleep ? { sleep: deps.sleep } : {}),
    known: (machine) => router?.backends?.has?.(machine) !== false,
    waited: () => slotQueue.some((w) => w.ready()),
    copyCause: (machine) => deps.mcpCause?.(machine) ?? null,
    // Runs in line go on at once when a machine comes back, and hear why they wait when the last one leaves.
    changed: () => { admit(); moved(); },
  });
  const unsubscribeRules = ctx.rules.onValues?.(() => health.settingsChanged()) ?? (() => {});
  /**
   * A launch that settled (the launcher's onSettled): a test copy's says whether its machine opens and connects one.
   * @param {import('../launch/launcher.js').LaunchRecord} record
   */
  function launchSettled(record) {
    const file = String(record.place?.file ?? '');
    const landed = landing.get(file);
    landing.delete(file);
    // Once it is counted below.
    if (landed) queueMicrotask(landed);
    const nobody = late.get(file);
    late.delete(file);
    if (nobody && record.outcome === 'connected' && record.targetStudioId) {
      openCopies.add(record.targetStudioId);
      void closeCopy(record.targetStudioId, nobody, `it connected after ${nobody} had ended`);
    }
    if (!record.testCopy || !record.launched || record.byUser || record.signedOut) return;
    if (record.outcome === 'connected') health.note(record.machine, 'copy', true);
    else if (record.outcome === 'failed' || record.outcome === 'open_without_mcp') health.note(record.machine, 'copy', false, causeOf(record));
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
   * Starts a multi-client test in a copy (code: multiStartLuau or multiTrialLuau) when its machine may start Studios, and
   * runs `then` with that window still held: until the test's Studios are up. after: what it answered, null when the test
   * did not start.
   * @template T @param {{target: string, label: string, code: string, lag?: number}} o @param {() => Promise<T>} then
   * @returns {Promise<{began: {ok: true, value: Awaited<ReturnType<typeof luau>>}|{ok: false, error: string}, after: T|null}>}
   */
  async function startTest({ target, label, code, lag = 0 }, then) {
    const guard = deps.playtests?.playtests?.play?.guardedStart;
    // PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN: never as Studio's sign-in token there runs out.
    const start = async () => { await tokenTurn(machineOf(target), label); return luau(target, code, 'Edit', PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS); };
    // The test's Studios start and join (they read Studio's settings file as they start): with network delay, inside
    // its window, the file holding the delay; without, never inside another run's window (PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE).
    const spawn = async () => {
      const began = guard ? await guard(target, start) : { ok: /** @type {const} */ (true), value: await start() };
      return { began, after: began.ok && !began.value.isError && began.value.text === 'STARTED' ? await then() : null };
    };
    const at = machineOf(target);
    // STUDIO_LAUNCH_GAP_COUNTS_TEST_STARTS: the test's Studios start in the launcher's window for the machine (no launch
    // meanwhile, studio.launch.gapMs after the last one) and count as its last launch (withSpawn's window does both).
    const spaced = () => (at && deps.quietWindow ? deps.quietWindow(at, spawn, label, { starts: true }) : spawn());
    if (lag > 0) return (await network.withSpawn({ machine: at, lag, label, copy: target }, spawn)).value;
    return PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE && at ? network.starting(at, spaced) : spaced();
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
   * @param {string} studio @returns {Promise<{clip?: string, clipWarning?: string, clipError?: string}>}
   */
  async function stopClip(studio) {
    const stopped = await call('video_capture', { target_studio_id: studio, is_start: false, datamodel_type: 'Client' });
    const parsed = stopped.isError ? null : parseStopResult(stopped.result);
    const video = typeof parsed?.artifacts?.video === 'string' ? parsed.artifacts.video : null;
    if (!video) return { clipError: `Studio gave no clip: ${stopped.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}` };
    const clip = video;
    if (!parsed?.machine_artifacts) return { clip, clipWarning: `the clip was not copied to the hub; it is on '${machineOf(studio)}' at ${video}, and Studio clears that folder later` };
    if (parsed.machine_artifacts.video === video) return { clip, clipWarning: `the clip stayed on '${machineOf(studio)}': ${(parsed.gateway_warnings ?? []).join(' ').slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}` };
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
   * PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN: right before a multi-client test starts its server and players on
   * machine, waits while Studio's sign-in token there may run out as they start (then the test's server renews it
   * alone). Never throws: a machine that cannot tell (an older app, no recent log) starts at once.
   * @param {string|null} machine @param {string} label
   */
  async function tokenTurn(machine, label) {
    if (!PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN || !machine) return;
    /** @type {number} */
    let renewed;
    try {
      const host = deps.hostFor?.(machine)?.host;
      if (typeof host?.tokenRenewedAt !== 'function') return;
      const at = await host.tokenRenewedAt();
      renewed = at ? Date.parse(at) : NaN;
    } catch { return; }
    if (!Number.isFinite(renewed)) return;
    const t = now();
    const latest = renewed + PLAYTESTS_SCRIPTED_TOKEN_RENEW_LATEST_MS;
    if (t >= latest || t + PLAYTESTS_SCRIPTED_TOKEN_START_SPREAD_MS < renewed + PLAYTESTS_SCRIPTED_TOKEN_RENEW_EARLIEST_MS) return;
    const wait = latest - t;
    const iso = new Date(renewed).toISOString();
    activity.decide({
      constant: 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN', action: 'hold', machine,
      summary: fill(PLAYTESTS_SCRIPTED_TOKEN_TURN_TEXT, { label, seconds: Math.ceil(wait / SECOND), machine, renewed: `${iso.slice(iso.indexOf('T') + 1, iso.indexOf('.'))}Z` }),
      detail: { machine, renewedAt: iso, waitSeconds: Math.ceil(wait / SECOND) },
    });
    await sleep(wait);
  }

  // An agent's own multi-client test (PLAYTESTS_AGENT_TESTS_TAKE_TURN) starts as multiSession's does: never inside a run's
  // network window, and in the launcher's window for its machine, counted as a launch there.
  const agentTests = createAgentTests({
    tokenTurn, sleep, now,
    spaced: (machine, task, label) => {
      const spaced = () => (deps.quietWindow ? deps.quietWindow(machine, task, label, { starts: true }) : task());
      return PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE ? network.starting(machine, spaced) : spaced();
    },
    children: async (target) => (await deps.testCopies?.copies?.playChildren?.(target)) ?? { ok: false, error: 'no test copies here' },
  });

  /**
   * One multi-client Play session in a copy: start the test from Edit (through the playtests feature's holds), wait for
   * its report (metering its clients' wire alongside when asked, recording its first player when clip), then make sure
   * its Studios are gone and the gateway's scripts are out of the copy. Players that never joined, or a copy Studio
   * could not read the report from, are not run (notRunCase): no test answered. A test that gives no report in its time
   * while the copy still answers fails: what runs in it does not end.
   * @param {{target: string, session: string[], clients: number, suiteTimeoutMs: number, label: string, of: string, say: (text: string) => void, lap: (key: string) => void, cancelled: () => boolean, onNotUp: () => void, wanted: import('./codeCheck.js').Wanted, who: import('./codeCheck.js').Who, onChecked: (sides: {server: Side, clients: Side[]}) => void, wire?: boolean, lag?: number, clip?: boolean}} o
   *   wanted: the code its server and every client must run, checked before its suites (codeCheck.gate); onChecked: what they confirmed
   *   lag: run_playtest network's delay: the test's server and players start with it (network.withSpawn)
   * @returns {Promise<{report: Record<string, *>, errors: string[], wire: string[], notes: string[], clip?: string, clipError?: string, clipWarning?: string}>}
   */
  async function multiSession({ target, session, clients, suiteTimeoutMs, label, of, say, lap, cancelled, onNotUp, wanted, who, onChecked, wire = false, lag = 0, clip = false }) {
    say(`playing suites ${session.join(', ')} in ${target} with a server and ${clients} clients${wire ? ', metering their wire' : ''}${of}`);
    const suite = session.join(', ');
    // The test's server waits for the clients (boot), for the code check, for the wire samplers (metered), runs the suites, waits for the
    // rows to be read (metered), then asks each client for its errors.
    const waitMs = PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS + PLAYTESTS_SCRIPTED_SOURCES_WAIT_SECONDS * SECOND + suiteTimeoutMs + clients * PLAYTESTS_SCRIPTED_MULTI_CLIENT_LOG_WAIT_SECONDS * SECOND + PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_GRACE_MS
      + (wire ? 2 * PLAYTESTS_SCRIPTED_WIRE_WAIT_SECONDS * SECOND : 0);
    let raw = 'WAITING';
    let ended = false;
    /** @type {Promise<{lines: string[], note: string|null}>|null} */
    let metering = null;
    /** @type {ReturnType<typeof codeCheck.gate>|null} */
    let checking = null;
    /** @type {string|null} why the test's players never joined (PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS), on its last try */
    let neverJoined = null;
    /** @type {string|null} whose fault it is that the copy's last answer was no report (callFault) */
    let unread = null;
    /** @type {{studio: string|null, error?: string, clip?: string, clipWarning?: string, clipError?: string}|null} the clip of the test's first player */
    let filming = null;
    /** Whether its machine got the test's server and every player up (playtests.takeOutFailingMachines). @param {boolean} ok @param {string} [why] */
    const broughtUp = (ok, why = '') => {
      if (!ok && cancelled()) return;
      health.note(machineOf(target), 'session', ok, why.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS));
      if (!ok) onNotUp();
    };
    try {
      for (let attempt = 1; ; attempt++) {
        const id = `mc_${randomId()}`;
        const code = multiStartLuau({ id, names: session, clients, bootSeconds: round(PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS / SECOND), suiteSeconds: round(suiteTimeoutMs / SECOND), wire, check: true });
        // PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS: a server that stalls opening the place starts no players and
        // never runs the gateway's script that would give up on them; the copy would hold the Mac's slots for nothing.
        const { began, after: joined } = await startTest({ target, label, code, lag }, () => joinCheck(target, clients));
        if (!began.ok) throw new Error(`the multi-client test was not started: ${began.error}`);
        if (began.value.isError && (PLAY_CRASH.test(began.value.text) || callFault(began.value) === 'roblox')) broughtUp(false, 'Studio did not start the test');
        if (began.value.isError && PLAY_CRASH.test(began.value.text)) throw playCrashError(`the multi-client test did not start: ${began.value.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`);
        if (began.value.text !== 'STARTED') throw faulted(`the multi-client test did not start: ${began.value.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`, callFault(began.value));
        const join = /** @type {Awaited<ReturnType<typeof joinCheck>>} */ (joined);
        if (join.joined === false) {
          const why = join.unconnected
            ? fill(PLAYTESTS_SCRIPTED_CLIENTS_NEVER_CONNECTED_TEXT, { connected: join.connected ?? 0, clients, seconds: PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS })
            : join.lost
            ? `one of the test's Studios went away (crashed) before its ${clients} players joined: ${join.lost} of its ${clients + 1} Studios (a server and ${clients} players) had started, then ${join.running}`
            : `the ${clients} test players never joined: ${join.running} of the test's ${clients + 1} Studios (a server and ${clients} players) were running ${PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS} s after it started`;
          // Ending its Studios ends the test: the copy's Edit answers this id at once and can start another.
          await deps.testCopies?.copies?.stopPlayChildren?.(target).catch(() => null);
          const polled = await readReport(target, (from) => multiPollLuau(id, from), 'Edit');
          if (polled.isError && COPY_LOST.test(polled.text)) broughtUp(false, why);
          if (polled.isError && COPY_LOST.test(polled.text)) throw copyLostError(`${why}, and then the copy gave no answer: ${polled.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`, [], [], callFault(polled));
          const after = polled.text;
          unread = callFault(polled);
          /** @type {*} */
          let ending = null;
          try { ending = JSON.parse(after); } catch { /* not a report */ }
          // Only the test's own "ended without a report" (or a failed start) is an ended stall; a real report stands.
          const stalled = after === 'WAITING' || (Array.isArray(ending?.Cases) && ending.Cases.length === 1 && ending.Cases[0]?.Case === '(run)');
          if (!stalled) { broughtUp(true); raw = after; break; }
          // Players whose Studios run but never connected: a wrong start, reported, never tried again (orchestrator, 2026-12-08).
          const again = !join.unconnected && attempt < PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_TRIES && after !== 'WAITING';
          activity.decide({
            constant: 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS', action: again ? 'other' : 'skip', machine: machineOf(target), studio: target,
            summary: `${label}: ${suite}: ${why}; ended it${again ? ', trying once more' : join.unconnected ? ', so its slots are free' : ` (try ${attempt} of ${PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_TRIES}), so its slots are free`}`,
            detail: { suites: session, clients, running: join.running, attempt, ...(join.unconnected ? { connected: join.connected } : {}) },
          });
          if (again) { say(`${why}; starting the test again in ${target}${of}`); continue; }
          neverJoined = join.unconnected ? why : `${why} (${attempt === 1 ? 'one try' : `${attempt} tries`})`;
          broughtUp(false, why);
          break;
        }
        if (join.joined) broughtUp(true);
        checking = codeCheck.gate({ target, clients, wanted, who, ended: () => ended || raw !== 'WAITING' }).catch((e) => ({ error: e instanceof Error ? e : new Error(String(e)) }));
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
          const polled = await readReport(target, (from) => multiPollLuau(id, from), 'Edit');
          raw = polled.text;
          // The copy itself went away (PLAYTESTS_SCRIPTED_PLAY_CRASH_PATTERN): no report can come.
          if (polled.isError && PLAY_CRASH.test(raw)) throw playCrashError(`the copy's Studio went away during the multi-client test: ${raw.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`);
          if (polled.isError && COPY_LOST.test(raw)) throw copyLostError(`${suite} got no answer: ${raw.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`, [], [], callFault(polled));
          unread = callFault(polled);
        }
        break;
      }
      if (raw === 'WAITING') ended = true;
      // No suite started unless every side runs the run's code; a side that does not ends the test here.
      const checked = await checking;
      if (checked && 'error' in checked) throw checked.error;
      if (checked) onChecked(checked);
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
    const film = !clip ? {} : filming?.clip ? { clip: filming.clip, ...(filming.clipWarning ? { clipWarning: filming.clipWarning } : {}) } : { clipError: filming?.error ?? filming?.clipError ?? 'the test ended before its first player could be recorded' };
    const wireLines = metered ? [...metered.lines, ...(metered.note ? [`${session.join(', ')}: ${metered.note}`] : [])] : [];
    if (neverJoined) return { report: { Ok: false, Cases: [notRunCase('(harness)', '(join)', neverJoined, 'roblox', { Side: 'Server', Clients: clients })] }, errors: [], wire: wireLines, notes: [], ...film };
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
    const at = { Side: 'Server', Clients: clients };
    return { report: { Ok: false, Cases: [unread ? notRunCase('(harness)', '(run)', message, unread, at) : { Suite: '(harness)', Case: '(run)', ...at, Status: 'fail', Message: message }] }, errors, wire: wireLines, notes: [], ...film };
  }

  // ------------------------------------------------------------ one Play session's suites

  /**
   * A Play session's suites, one request each (PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS is each suite's own limit, so a
   * session of many suites never runs out of time as a whole; see that constant for the run that did). A suite that gives no answer in its time fails by name; the suites after it in that session
   * are reported as not run (it may still be running in the game), never sent beside it. A suite whose answer Studio
   * could not give (notRunCase) is not run, not failed.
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
      if (sent.isError && COPY_LOST.test(sent.text)) throw copyLostError(`sending ${name} failed: ${sent.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`, results, session.slice(0, k), callFault(sent));
      if (sent.text !== 'SENT') throw faulted(`sending the suite request failed: ${sent.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`, callFault(sent));
      let raw = 'PENDING';
      /** @type {string|null} whose fault it is that the last answer was no report (callFault) */
      let unread = null;
      const deadline = now() + suiteTimeoutMs;
      // A transient error from the play server (PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES) is tried again, not taken as the answer.
      let hiccups = 0;
      while (raw === 'PENDING' && now() < deadline && !cancelledWhy(callCtx)) {
        const polled = await readReport(target, (from) => pollLuau(id, from), 'Server');
        raw = polled.text;
        unread = callFault(polled);
        if (raw === 'PENDING') { hiccups = 0; continue; }
        // The copy stopped answering, or its machine dropped (PLAYTESTS_SCRIPTED_COPY_LOST_PATTERN): no answer can come from it.
        if (polled.isError && COPY_LOST.test(raw)) throw copyLostError(`${name} got no answer: ${raw.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`, results, session.slice(0, k), unread);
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
      // The user took the copy: what answered before it stands (runInCopy).
      if (callCtx.copyTaken?.()) break;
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
        : unread && raw !== 'PENDING' ? { Ok: false, Cases: [notRunCase(name, '(run)', raw.slice(0, PLAYTESTS_SCRIPTED_FAILURE_MESSAGE_CHARS), unread, { Side: 'Server' })] }
        : { Ok: false, Cases: [{ Suite: name, Case: '(run)', Side: 'Server', Status: 'fail', Message: response?.Error || (raw === 'PENDING' ? `no answer within ${round(suiteTimeoutMs / SECOND)}s` : raw.slice(0, PLAYTESTS_SCRIPTED_FAILURE_MESSAGE_CHARS)) }] });
      onReport(results.at(-1));
    }
    return mergeReports(results);
  }

  // ------------------------------------------------------------ one copy's share

  /**
   * A fresh copy, inject, units (when asked), suites (when any), clip. Answers as soon as the results are read; the
   * last Play stop, the network restore and the close run after (wrapUp), each copy listed for a pending update meanwhile
   * (detached()), and its slot frees only once the close is confirmed.
   * @param {Project} project @param {Tests} tests @param {string} label @param {RunCallCtx} callCtx
   * @param {{unit: boolean, filter?: string, suites: string[], sessions: string[][], suiteTimeoutMs: number, device?: string, orientation?: string, clip: boolean, onOpened: (target: string) => void, clientsOf?: (name: string) => number, wired?: string[], again?: boolean, avoid?: Set<string>, settings?: import('./placeRows.js').SettingsPlan|null, lag?: number, saved?: Promise<*>|null, code: RunCode, begin?: () => {unit: boolean, suites: string[], sessions: string[][]}}} o
   *   begin: asked once, as its tests begin: what it runs, with what other runs added to this copy (runShare)
   *   code: the run's frozen code: what this copy, like every copy of the run, is given and checked against
   *   sessions: the suites in Play sessions of their own, one after another (a packed copy has one per copy it stands for)
   *   clientsOf: how many clients a suite plays with; more than 1: its session is a Studio multiplayer test with a server
   *     and that many clients (multiSession). Sessions with the most clients come first: each gives back the slots no later one needs
   *   wired: suites whose multi-client test is metered (`-- wire = true`)
   *   settings: the place this copy plays as and the run's overrides, set in its settings before the harness, Units and Play
   *     (PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY; placeRows.js)
   *   lag: run_playtest network's delay (seconds; 0: none), in this copy's Play only (PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE)
   *   held: the run's place in line from when its folder was not quiet yet (heldPlace)
   *   saved: the run's hub save, started as it joined the line (copies.saveFirst); without it this share starts its own
   */
  async function runInCopy(project, tests, label, callCtx, { unit, filter, suites, sessions, suiteTimeoutMs, device, orientation, clip, onOpened, clientsOf = () => 1, wired = [], again = false, avoid = undefined, settings = null, lag = 0, saved = null, held = null, code, begin = undefined }) {
    /** How many clients the sessions left need at once (a session's suites all play with the same number). @param {string[][]} left */
    const clientsIn = (left) => Math.max(1, ...left.filter((x) => x.length).map((x) => clientsOf(x[0])));
    // A copy whose sessions start a server and clients holds a slot for each of them (clients + 1) while they run.
    // All of them on one machine, at most as many as the machine with the most slots has (takeSlot).
    const slotsFor = (/** @type {number} */ clients) => (clients > 1 ? clients + 1 : 1);
    const most = clientsIn(sessions);
    const weight = slotsFor(most);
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
      const more = countCases([report]);
      group.tally = group.tally ? addCounts(group.tally, more) : more;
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
    // The hub save (TEST_COPIES_SAVE_HUB_STUDIOS_FIRST) runs while the run waits in line, holding no slot and no launch
    // turn: the run keeps its place and takes a slot once it has settled (admit).
    const saveFirst = deps.testCopies?.copies?.saveFirst;
    // A place file is taken as it is on the disk: no Studio is saved for it.
    const saving = code.place ? null : saved ?? (saveFirst ? saveFirst(project.id).catch((/** @type {unknown} */ e) => ({ status: 'failed', windows: [], error: errorText(e) })) : null);
    let saveSettled = !saving;
    /** @type {{status?: string, seconds?: number}|null} the settled save, for the answer when open() does not echo it */
    let saveResult = null;
    if (saving) {
      say(`saving ${project.name}'s hub Studios before its copy`);
      void saving.then((r) => { saveResult = r ?? null; }, () => {}).finally(() => { saveSettled = true; if (admit()) moved(); });
    }
    // In line, the run is named with its id: many runs of one game wait at once, and the line's decisions (holds,
    // runs let ahead) must say which one moved.
    const who = callCtx.runId ? `${label} (${callCtx.runId})` : label;
    const joinedAt = now();
    /** @type {Slot} */
    const slot = await takeSlot(who, () => Boolean(callCtx.stays?.()), group, inLine, turnOf(callCtx), weight, again, avoid, () => saveSettled, held);
    const slotAt = now();
    // What its slots are for, as Devices lists them and the "full" texts count them (holdsNow): starting until its copy opens.
    /** @type {Hold} */
    const hold = { id: `hold${++holdCount}`, since: new Date(slotAt).toISOString(), machine: slot.machine, run: callCtx.runId ?? '', project: project.name, purpose: purposeFrom({ intent: callCtx.intent }) ?? label, target: null, weight: slot.weight, clients: most > 1 ? most : 0 };
    holdsNow.add(hold);
    /** Gives back the slots and the room no session left needs, as its bigger multiplayer tests are done. @param {number} clients what the sessions left need */
    const keepFor = (clients) => {
      const spare = slot.weight - slotsFor(clients);
      if (spare <= 0) return;
      if (target) need('testCopies').copies.reserve?.(target, slotsFor(clients) - 1);
      slot.weight -= spare;
      Object.assign(hold, { weight: slot.weight, clients: clients > 1 ? clients : 0 });
      giveSlot(slot.machine, spare);
    };
    callCtx.going?.();
    /** @type {string|null} */
    let target = null;
    callCtx = { ...callCtx, copyTaken: () => target !== null && taken.has(target) };
    /** @type {number|null} when the copy was open and connected */
    let openedAt = null;
    // No test ran yet: a failure now that is the machine's (MACHINE_FAULT) sends the share back in line (runShare).
    let testsBegan = false;
    // Studio went away as Play started, before any suite was sent: the share goes back in line for a fresh copy (runShare).
    let playCrashed = false;
    // The copy stopped answering mid-run (PLAYTESTS_SCRIPTED_COPY_LOST_PATTERN): no Play stop is sent to it.
    let lost = false;
    // The last solo Play session's stop waits until the answer is out (wrapUp).
    let stopPending = false;
    /** @type {Promise<void>|null} a failed open's window still closing: its slot frees once it has */
    let openClosing = null;
    /** @type {{machine: string, value: number, solo: boolean}|null} what network.restore puts back after the run */
    let lagged = null;
    /** @type {Record<string, *>[]} each Play session's report, as it answers */
    const reports = [];
    /** @type {Set<string>} the suites that answered (passed, failed or reported not run), in this copy */
    const answered = new Set();
    /** The suites with a case in those reports. */
    const reported = () => new Set(reports.flatMap((r) => (r.Cases ?? []).map((/** @type {*} */ c) => c.Suite)));
    /** What a copy's inject said about its place's loading (the pipeline log's play-start lines). @type {number|null} */
    let loadQueue = null;
    try {
      // Cancelled while it waited in line (PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY): the slot goes straight back.
      halt(callCtx);
      say(`opening a test copy of ${project.name}`);
      phase('opening');
      let opened;
      try {
        opened = await openCopy(project, label, callCtx, group, phase, onMove, slot.machine, weight, saving ? await saving : null, () => { hold.claimed = true; }, code);
      } catch (e) {
        openClosing = /** @type {*} */ (e)?.closing ?? null;
        if (/** @type {*} */ (e)?.launchFailed) Object.assign(out, { notUp: 'copy', notUpAt: now(), landed: /** @type {*} */ (e).landed });
        throw e;
      }
      target = opened.target;
      openedAt = now();
      // No machine could take it when it left the line, and one came since: its slots are counted there now.
      if (slot.machine === null) { slot.machine = machineOf(target); slot.weight = weight; take(slot.machine, weight); }
      Object.assign(hold, { machine: slot.machine, weight: slot.weight, target });
      openCopies.add(target);
      onOpened(target);
      if (opened.copy.warning) out.warning = opened.copy.warning;
      // TEST_COPIES_STALE_SOURCE_TEXT: the copy may lack code changed since its saved place (its Rojo sync is down or paused).
      if (opened.copy.stale_source) out.stale_source = true;
      // TEST_COPIES_ROJO_SYNC: how its first sync went (SyncOnce or an older plugin's Connect, its changes), as open_test_copy answers it.
      if (opened.copy.rojo_sync) out.rojo_sync = opened.copy.rojo_sync;
      // TEST_COPIES_SAVE_HUB_STUDIOS_FIRST: how the hub save before it went (its windows are in the pipeline log).
      const hubSave = opened.copy.hub_save ?? saveResult;
      if (hubSave?.status) out.hub_save = { status: hubSave.status, seconds: hubSave.seconds ?? null };
      if (opened.copy.snapshot?.sha256) out.place_file = opened.copy.snapshot.sha256;
      group.target = target;
      phase('running');
      out.target_studio_id = target;
      if (inLineMs > 0) timing.queue = round(inLineMs / SECOND);
      mark += inLineMs;
      lap('open');

      // staged_dir's models, before anything reads the place.
      if (code.models.length) {
        say(`putting ${code.models.length === 1 ? '1 staged model' : `${code.models.length} staged models`} into ${target}`);
        out.staged_models = await putModels(/** @type {string} */ (target), code.models, callCtx);
        lap('models');
      }

      const list = code.list();
      // Before the harness, Units and Play, so whatever reads the settings at boot sees the overrides.
      const playsAs = settings?.place ?? null;
      if (playsAs) out.place = { id: playsAs.place, row: null };
      for (const plan of settings?.modules ?? []) {
        say(`setting ${plan.module} in ${target} for this run only`);
        const set = await applyOverrides(/** @type {string} */ (target), plan, label, callCtx, playsAs?.place != null && plan.path === playsAs.path ? playsAs : null);
        if (set.applied.length) out.overrides = [...(out.overrides ?? []), ...set.applied];
        if (set.row !== null) out.place.row = set.row;
        // The one difference from the run's code there is meant to be.
        const wrong = set.wrapped.map((w) => list.overrode(w)).filter(Boolean);
        if (wrong.length) throw deliveryError(fill(PLAYTESTS_SCRIPTED_SOURCES_WRONG_TEXT, { what: `${wrong.length} different: ${wrong.join(', ')}` }));
        lap('overrides');
      }

      // run_playtest network: before the harness, so a machine that cannot emulate it (a machine fault) sends the share
      // elsewhere before any test ran. Solo Play: the copy's Studio takes the delay now; a multi-client test's Studios
      // take it as they start (multiSession).
      const playsLagged = lag > 0 && sessions.some((x) => x.length);
      if (playsLagged) {
        const at = machineOf(/** @type {string} */ (target));
        out.network = { incomingReplicationLag: lag, machine: at };
        if (most > 1) {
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

      // A project that maps its harness and tests has them synced in with everything else; any other gets them written in.
      if (!list.hasTests(tests)) {
        say(`writing the tests into ${target}`);
        const injected = await writeTests(/** @type {string} */ (target), tests, say);
        if (injected.isError || !/^OK /.test(injected.text)) throw faulted(`writing the tests into the copy failed: ${injected.text.slice(0, PLAYTESTS_SCRIPTED_INJECT_FAILURE_CHARS)}`, injected.tooBig || injected.fault === 'none' ? 'yours' : callFault(injected));
        // Where inject.luau put them, names from game.
        const at = JSON.parse(/ AT (\{.*\}) LOADQ /.exec(injected.text)?.[1] ?? '{}');
        if (!at.Server || !at.Client) throw faulted(`writing the tests into the copy did not say where they are: ${injected.text.slice(0, PLAYTESTS_SCRIPTED_INJECT_FAILURE_CHARS)}`, 'gateway');
        list.wroteTests(tests, at.Server, at.Client);
        lap('inject');
      }

      // Nothing runs before the copy is known to hold exactly the run's code (codeCheck.js).
      say(`checking every script in ${target}`);
      const asking = { label, halt: () => halt(callCtx) };
      const wanted = {
        list, stamp: `${code.id}:${list.summary().hash}`, placeFile: code.placeFile, live: code.live,
        // What the run set is read back beside every look at the code: in Edit before the units, on each side before the suites.
        settings: playsAs ? async (/** @type {string} */ at, /** @type {string} */ side, /** @type {'Edit'|'Server'|'Client'} */ datamodel) => {
          out.place.row = await readSettings(at, datamodel, side, /** @type {import('./placeRows.js').SettingsPlan} */ (settings), out.place.row, label, callCtx);
        } : null,
      };
      const inEdit = await codeCheck.beforePlay(/** @type {string} */ (target), wanted, asking);
      const { PlaceOnly: own, NotThere: gone, Removed: taken } = inEdit;
      out.code_check = {
        before_play: { confirmed: inEdit.Matched, seconds: inEdit.Seconds },
        ...(taken?.Count ? { removed: { count: taken.Count, names: taken.Scripts.map(shownScript) } } : {}),
        ...(own.Count || gone.Count ? { place_only: {
          count: own.Count, ...(own.Count ? { hash: own.Hash, names: own.Names.map(shownPath), scripts: placeScriptEntries(own.Scripts.map(shownPath)) } : {}),
          ...(gone.Count ? { not_there: { count: gone.Count, names: gone.Names.map(shownScript) } } : {}),
        } } : {}),
      };
      // A place still loading its assets as Play is about to start.
      if (typeof inEdit.LoadQueue === 'number') loadQueue = inEdit.LoadQueue;
      lap('check');
      if (begin) ({ unit, suites, sessions } = begin());
      group.suites = suites;
      testsBegan = true;
      const confirmed = (/** @type {{server: Side, clients: Side[]}} */ sides) => Object.assign(out.code_check, sides);

      halt(callCtx);
      if (unit) {
        say(`running the unit tests in ${target}`);
        out.unitReport = await runUnits(/** @type {string} */ (target), filter, unitHelpers(tests), label, callCtx);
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
      // The clip is of a solo session when there is one: its player is the copy's own.
      const clipAt = Math.max(0, playable.findIndex((x) => clientsIn([x]) === 1));
      for (const [n, session] of playable.entries()) {
        const clients = clientsIn([session]);
        keepFor(clientsIn(playable.slice(n)));
        // A cancelled run starts no further Play session (an all-suites run may have many).
        halt(callCtx);
        const of = playable.length > 1 ? ` (Play session ${n + 1} of ${playable.length})` : '';
        if (clients > 1) {
          const wire = session.some((name) => wired.includes(name));
          let played;
          try {
            played = await multiSession({ target: /** @type {string} */ (target), session, clients, suiteTimeoutMs, label, of, say, lap, cancelled: () => Boolean(cancelledWhy(callCtx)), onNotUp: () => { Object.assign(out, { notUp: 'session', notUpAt: now() }); }, wanted, who: asking, onChecked: confirmed, wire, lag: lagged ? lag : 0, clip: clip && n === clipAt });
          } catch (e) {
            // The copy went away before any suite answered: the share goes back in line (runShare).
            if (/** @type {*} */ (e)?.playCrash) playCrashed = reports.length === 0;
            if (/** @type {*} */ (e)?.copyLost) lost = true;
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
        await playTurn(/** @type {string} */ (target), label, callCtx, of, say);
        if (device) {
          const set = await callPlay('set_emulated_device', { target_studio_id: target, device, ...(orientation ? { orientation } : {}) });
          if (set.isError) out.deviceError = set.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS);
        }
        const playStart = now() / SECOND;
        const playAt = now();
        say(`playing suites ${session.join(', ')} in ${target}${of}`);
        /** The pipeline log's play-start line (E6): Play crashes against the copy's age and its place's loading. @param {boolean} crashed */
        const notePlay = (crashed) => pipelineLog().record('play-start', {
          run: callCtx.runId ?? null, target, machine: machineOf(/** @type {string} */ (target)), session: n + 1,
          window_age_seconds: ((a) => (a === null || a === undefined ? null : round(a / SECOND)))(deps.studios?.windowAgeMs?.(/** @type {string} */ (target))),
          load_queue: loadQueue, crashed, seconds: round((now() - playAt) / SECOND),
        });
        const started = await callPlay('start_stop_play', { target_studio_id: target, is_start: true });
        if (started.isError && !/READY/.test(started.text)) {
          playCrashed = PLAY_CRASH.test(started.text) && reports.length === 0;
          notePlay(PLAY_CRASH.test(started.text));
          throw faulted(`Play did not start: ${started.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`, callFault(started));
        }
        // Stopped now unless it is the last session and ended normally: that one stops after the answer (wrapUp).
        let sessionDone = false;
        try {
          let ready = '';
          /** @type {string|null} whose fault it is that the last look got no answer (callFault) */
          let unread = null;
          const bootDeadline = now() + PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS;
          while (now() < bootDeadline && !cancelledWhy(callCtx)) {
            const checked = await luau(target, readyLuau(), 'Server', PLAYTESTS_SCRIPTED_READY_CHECK_TIMEOUT_MS);
            ready = checked.text;
            unread = callFault(checked);
            if (ready === 'READY') break;
            // Studio went away (PLAYTESTS_SCRIPTED_PLAY_CRASH_PATTERN): no answer can come, so no waiting out the boot limit.
            if (checked.isError && PLAY_CRASH.test(ready)) {
              playCrashed = reports.length === 0;
              notePlay(true);
              throw faulted(`the copy's Studio went away as Play started: ${ready.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`, 'roblox');
            }
            if (checked.isError && COPY_LOST.test(ready)) { lost = true; throw copyLostError(`the copy stopped answering as Play started: ${ready.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`, [], [], unread); }
          }
          notePlay(false);
          lap('boot');
          halt(callCtx);
          if (ready !== 'READY') {
            const d = activity.decide({
              constant: 'playtests.PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS', action: 'skip', machine: machineOf(target), studio: target,
              summary: `${label}: the test harness was not ready ${round(PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS / SECOND)} s after Play started; suites not run`, detail: { last: ready },
            });
            const why = `the PlayTest harness was not ready ${round(PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS / SECOND)}s after Play started: ${ready} (${d.constant})`;
            // The harness said what it waits for: the game's to fix. Studio never let it say: not run.
            reports.push({ Ok: false, Cases: [unread ? notRunCase('(harness)', '(boot)', why, unread, { Side: 'Server' }) : { Suite: '(harness)', Case: '(boot)', Side: 'Server', Status: 'fail', Message: why }] });
            tally(reports.at(-1));
            for (const name of session) answered.add(name);
          } else {
            say(`checking the code the server and client run in ${target}`);
            try { confirmed(await codeCheck.inPlay(/** @type {string} */ (target), wanted, asking)); } catch (e) {
              if (/** @type {*} */ (e)?.copyLost) lost = true;
              throw e;
            }
            lap('confirm');
            say(`playing suites ${session.join(', ')} in ${target}${of}`);
            if (clip && n === clipAt) {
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
            if (clip && n === clipAt && !out.clipError) Object.assign(out, await stopClip(/** @type {string} */ (target)));
            lap('suites');
          }
          // Errors either side logged since Play started, both sides read at once.
          const sides = /** @type {const} */ (['Server', 'Client']);
          const reads = await Promise.all(sides.map((side) => luau(/** @type {string} */ (target), logLuau(playStart - PLAYTESTS_SCRIPTED_ERRORS_FROM_BEFORE_PLAY_SECONDS), side, PLAYTESTS_SCRIPTED_LOGS_TIMEOUT_MS).catch(() => null)));
          /** @type {string[]} */
          const errors = [];
          reads.forEach((read, i) => { try { for (const e of JSON.parse(read?.text ?? '')) errors.push(`${sides[i]}: ${e.m}`); } catch { /* unreadable log */ } });
          logged.push(...errors);
          playErrors = [...(playErrors ?? []), ...errors];
          sessionDone = true;
        } finally {
          // A Studio that went away has no Play to stop. The last session (or one that broke) stops after the answer.
          if (sessionDone && n < playable.length - 1) {
            const stopped = await callPlay('start_stop_play', { target_studio_id: target, is_start: false }).catch(() => null);
            if (!stopped || stopped.isError) out.playNotStopped = true;
            lap('stop');
          } else if (!playCrashed && !lost) stopPending = true;
        }
        // Play could not be stopped between sessions: the next one cannot start.
        if (out.playNotStopped) throw new Error(`Play could not be stopped in ${target} before its next Play session`);
      }
      // Taken by the user before every suite had answered.
      if (callCtx.copyTaken?.() && suites.some((name) => !reported().has(name))) halt(callCtx);
      // One report for the copy: every session's cases.
      if (reports.length) out.suiteReport = mergeReports(reports);
      if (logged.length) out.errors = logged.slice(-PLAYTESTS_SCRIPTED_MAX_ERRORS);
      // PLAYTESTS_SCRIPTED_ASSET_FAULT_PATTERN: what this game's assets did in Play on this machine (reported only).
      if (playErrors) {
        const machine = target ? machineOf(target) : slot.machine;
        const noted = reportAssetLoads(project, machine, playErrors);
        if (noted.asset) out.asset_warning = noted.asset;
        if (machine && noted.asset) assetWarnings.set(`${machine}|${project.name}`, { machine, game: project.name, text: noted.asset, account: noted.account, at: now() });
        else if (machine) assetWarnings.delete(`${machine}|${project.name}`);
        if (noted.audio) out.audio_warning = noted.audio;
        const refused = refusedAssets(machine, playErrors);
        if (refused) out.assets_refused = refused;
      }
      // PLAYTESTS_SCRIPTED_ACCOUNT_WARNING_TEXT: a copy that played on another account than its machine's copy before it.
      if (testsBegan) {
        const accountWarning = noteCopyAccount(target ? machineOf(target) : slot.machine);
        if (accountWarning) out.account_warning = accountWarning;
      }
      out.timing = timing;
      return out;
    } catch (e) {
      // A share of a cancelled run says so, at the step it was at, whatever the cancel broke there (a closed copy's
      // "not connected" is the cancel's doing, not the machine's): PLAYTESTS_SCRIPTED_CANCEL_AT_TEXT.
      const step = group.doing || group.phase;
      out.error = cancelledWhy(callCtx, step) ?? (/** @type {*} */ (e)?.copyTaken ? fill(PLAYTESTS_SCRIPTED_COPY_TAKEN_TEXT, { step }) : errorText(e));
      const fault = /** @type {*} */ (e)?.fault;
      if (isFault(fault) && !cancelledWhy(callCtx)) out.fault = fault;
      out.timing = timing;
      // The user took the copy: what answered keeps its results, the suites left are not run, and nothing goes back in line.
      if (/** @type {*} */ (e)?.copyTaken || callCtx.copyTaken?.()) {
        Object.assign(out, { copyTaken: true, fault: 'user' });
        const left = testsBegan ? suites.filter((name) => !reported().has(name)) : [];
        const notRun = left.length ? [{ Ok: false, Cases: left.map((name) => notRunCase(name, '(not run)', out.error, 'user', { Side: 'Server' })) }] : [];
        if (reports.length || notRun.length) out.suiteReport = mergeReports([...reports, ...notRun]);
        return out;
      }
      if (/** @type {*} */ (e)?.held && !cancelledWhy(callCtx)) { out.held = true; return out; }
      if (!testsBegan && !/** @type {*} */ (e)?.deliveryFault && !cancelledWhy(callCtx) && (/** @type {*} */ (e)?.machineFault || MACHINE_FAULT.test(out.error))) out.machineFault = (target ? machineOf(target) : slot.machine) || '?';
      // It did not hold the run's code: what answered before (on code that was checked) keeps its results.
      if (/** @type {*} */ (e)?.deliveryFault && !cancelledWhy(callCtx)) {
        out.delivery = { machine: (target ? machineOf(target) : slot.machine) || '?', why: out.error.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS), suites: suites.filter((name) => !answered.has(name)), units: Boolean(unit && !out.unitReport) };
        out.partial = reports.length ? mergeReports(reports) : null;
        if (reports.length) out.suiteReport = out.partial;
      }
      if (playCrashed && !cancelledWhy(callCtx)) out.playCrash = (target ? machineOf(target) : slot.machine) || '?';
      // The copy stopped answering or its machine dropped after the tests were written in (PLAYTESTS_SCRIPTED_COPY_LOST_PATTERN):
      // what answered keeps its results; the rest go back in line (runShare), or are listed as not run if they don't.
      if (testsBegan && !playCrashed && !cancelledWhy(callCtx) && (/** @type {*} */ (e)?.copyLost || COPY_LOST.test(out.error))) {
        const machine = (target ? machineOf(target) : slot.machine) || '?';
        const why = out.error.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS);
        const left = suites.filter((name) => !answered.has(name));
        out.copyLost = { machine, why, suites: left, units: Boolean(unit && !out.unitReport) };
        out.partial = reports.length ? mergeReports(reports) : null;
        const notRun = left.length ? [{ Ok: false, Cases: left.map((name) => notRunCase(name, '(not run)', fill(PLAYTESTS_SCRIPTED_COPY_LOST_NOT_RUN_TEXT, { machine, why }), out.fault ?? null, { Side: 'Server' })) }] : [];
        if (reports.length || notRun.length) out.suiteReport = mergeReports([...reports, ...notRun]);
      }
      return out;
    } finally {
      // A multi-client copy's test Studios are gone (multiSession): it goes on as any copy, with one slot, and gives back
      // the room it held for them under its machine's test copies.
      if (weight > 1 && target) need('testCopies').copies.reserve?.(target, 0);
      hold.weight = Math.min(1, slot.weight);
      hold.clients = 0;
      if (slot.weight > 1) giveSlot(slot.machine, slot.weight - 1);
      group.phase = 'done';
      // The answer goes now; Play stops, the network settings come back and the copy closes after, its slot freed once
      // the close is confirmed (E1, E5).
      const results = { at: now() };
      const copy = target;
      const wrapUp = async () => {
        let stopSeconds = 0;
        if (copy && stopPending && !playCrashed && !lost && openCopies.has(copy)) {
          const t0 = now();
          const stopped = await callPlay('start_stop_play', { target_studio_id: copy, is_start: false }).catch(() => null);
          stopSeconds = round((now() - t0) / SECOND);
          if (!stopped || stopped.isError) activity.event({ type: 'run-playtest', machine: machineOf(copy), studio: copy, message: `${label}: Play could not be stopped in ${copy} after the run answered; closing it retries the stop` });
        }
        // run_playtest network: the copy's own value back and the machine's settings file checked (put back if anything
        // wrote it since), before the copy closes; a copy that went away is only checked from its machine.
        if (lagged) {
          try {
            const check = await network.restore({ target: lost || playCrashed ? null : copy, copy: /** @type {string} */ (copy), machine: lagged.machine, value: lagged.value, label, solo: lagged.solo });
            activity.event({ type: 'run-playtest', machine: lagged.machine, ...(copy ? { studio: copy } : {}), message: `${label}: network settings restored after the run (${JSON.stringify(check).slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)})` });
          } catch (e) {
            activity.event({ type: 'run-playtest', machine: lagged.machine, message: `${label}: restoring the network settings after the run failed: ${errorText(e)}; they go back when '${lagged.machine}' can be reached again` });
          }
        }
        const t1 = now();
        /** @type {{closed: boolean, settled: Promise<void>}} */
        let closing = { closed: true, settled: Promise.resolve() };
        // stop() or a cancel may be closing it already: its slot waits for that close instead.
        if (copy && openCopies.has(copy)) closing = await closeCopy(copy, label);
        else if (copy && closes.has(copy)) closing = await /** @type {Promise<{closed: boolean, settled: Promise<void>}>} */ (closes.get(copy));
        else if (openClosing) closing = { closed: false, settled: openClosing };
        const closeSeconds = round((now() - t1) / SECOND);
        const release = () => {
          const held = now() - slotAt;
          if (copy) { holds.push(held); holds.splice(0, Math.max(0, holds.length - PLAYTESTS_SCRIPTED_ESTIMATE_SAMPLES)); }
          // C2: how long this run's slot was held, and by what part of its life.
          pipelineLog().record('slot', {
            holder: 'run', run: callCtx.runId ?? null, machine: slot.machine, target: copy, weight: slot.weight,
            queue_seconds: round((slotAt - joinedAt) / SECOND), opening_seconds: round(((openedAt ?? results.at) - slotAt) / SECOND),
            running_seconds: openedAt ? round((results.at - openedAt) / SECOND) : 0, stop_seconds: stopSeconds,
            closing_seconds: round((now() - results.at) / SECOND) - stopSeconds, close_seconds: closeSeconds, closed: closing.closed, held_seconds: round(held / SECOND),
          });
          holdsNow.delete(hold);
          if (copy) taken.delete(copy);
          giveSlot(slot.machine, Math.min(1, slot.weight));
        };
        if (closing.closed) release();
        else void closing.settled.then(release, release);
      };
      const tail = wrapUp().catch((e) => {
        activity.event({ type: 'run-playtest', message: `${label}: wrapping up ${copy ?? 'its share'} failed: ${errorText(e)}` });
        holdsNow.delete(hold);
        giveSlot(slot.machine, Math.min(1, slot.weight));
      });
      if (copy) {
        wrappingUp.set(copy, `${label}: stopping and closing ${copy}`);
        void tail.finally(() => wrappingUp.delete(copy));
      }
      // What its machine did not bring up (notUp), and when its copy has closed: runShare's say of whose fault it was.
      if (out.notUp) Object.assign(out, { notUpOn: target ? machineOf(target) : slot.machine, wrapped: tail });
      callCtx.wrapUps?.push(tail);
      tails.add(tail);
      void tail.finally(() => tails.delete(tail));
      if (copy) say(`closing ${copy}`);
    }
  }

  /**
   * The Play turn on a run's own copy (E4): granted at once when nobody else holds or waits for one there (grantOwn,
   * still the run's own turn, ended with it); else wait_for_playtest, as an agent would.
   * @param {string} target @param {string} label @param {RunCallCtx} callCtx @param {string} of @param {(text: string) => void} say
   */
  async function playTurn(target, label, callCtx, of, say) {
    const owner = callCtx.runId ? { kind: /** @type {const} */ ('run'), id: callCtx.runId } : null;
    if (owner && openCopies.has(target) && deps.playtests?.playtests?.grantOwn?.(target, label, owner)) return;
    say(`waiting for a Play turn on ${target}${of}`);
    const owned = owner ? { turnOwner: owner } : {};
    let turn = await callPlay('wait_for_playtest', { target_studio_id: target, label, wait_seconds: PLAYTESTS_SCRIPTED_TURN_WAIT_SECONDS }, owned);
    const ticket = valueOf(turn.result)?.ticket;
    let granted = valueOf(turn.result)?.status === 'granted';
    for (let i = 0; !granted && i < PLAYTESTS_SCRIPTED_TURN_RETRIES && !turn.isError && ticket; i++) {
      turn = await callPlay('wait_for_playtest', { target_studio_id: target, ticket, wait_seconds: PLAYTESTS_SCRIPTED_TURN_WAIT_SECONDS }, owned);
      granted = valueOf(turn.result)?.status === 'granted';
    }
    if (!granted) throw new Error(`the copy's playtest turn was not granted: ${turn.text.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}`);
  }

  /**
   * One copy's share of a run (runInCopy). A copy whose machine could not run a playtest before any test ran (its Studio
   * tools missing or not listed, or Playtests here turned off meanwhile: PLAYTESTS_SCRIPTED_MACHINE_FAULT_PATTERN) is not
   * a test failure: the share goes back in line, at the place its run was asked for, for another machine (never one that failed it, while
   * another can take playtests), at most PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES times, each a Decision. A copy whose
   * Studio went away as Play started, before any suite was sent (PLAYTESTS_SCRIPTED_PLAY_CRASH_PATTERN), goes back to
   * that place too, any machine (the crash is Studio's), at most PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES times.
   * So does one whose copy did not hold the run's code, for a fresh copy of the same code, at most
   * PLAYTESTS_SCRIPTED_DELIVERY_REQUEUES times.
   * @param {Project} project @param {*} tests @param {string} label @param {RunCallCtx} callCtx @param {*} opts runInCopy's options
   * @returns {Promise<Record<string, *>>}
   */
  async function runOwnShare(project, tests, label, callCtx, opts) {
    /** @type {Set<string>} machines that could not run this share */
    const avoid = new Set();
    let crashes = 0;
    let losses = 0;
    let machineTries = 0;
    let deliveries = 0;
    /** It gave its slot back for an update while it waited for room there: it goes on from its run's place in line. */
    let back = false;
    /** @type {{from: string, why: string, suites: string[], units: boolean, partial: Record<string, *>|null, r: Record<string, *>, text: string}|null} the copy whose results stand while the rest runs elsewhere (PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES, PLAYTESTS_SCRIPTED_DELIVERY_REQUEUES); text: the note about it */
    let carried = null;
    let share = opts;
    let begun = false;
    const begin = () => {
      if (!begun && opts.begin) share = { ...share, ...opts.begin() };
      begun = true;
      return share;
    };
    const who = callCtx.runId ? `${label} (${callCtx.runId})` : label;
    /** The answer, saying how often it went back in line (the verdict's requeued). @param {Record<string, *>} r @param {boolean} again */
    const answer = (r, again) => {
      const out = merged(r, again);
      const requeued = crashes + losses + machineTries + deliveries;
      return requeued ? { ...out, requeued } : out;
    };
    /** With a lost copy's results ahead of the copy that ran its suites again. @param {Record<string, *>} r @param {boolean} again */
    const merged = (r, again) => {
      if (!carried) return r;
      const c = carried;
      const errors = [...(c.r.errors ?? []), ...(r.errors ?? [])];
      const what = [...(c.units ? ['the unit tests'] : []), ...c.suites].join(', ');
      return {
        ...r,
        ...(c.r.unitReport ? { unitReport: c.r.unitReport } : {}),
        ...(c.r.clip && !r.clip ? { clip: c.r.clip } : {}),
        ...(c.partial || r.suiteReport ? { suiteReport: mergeReports([c.partial, r.suiteReport].filter(Boolean)) } : {}),
        ...(errors.length ? { errors: errors.slice(-PLAYTESTS_SCRIPTED_MAX_ERRORS) } : {}),
        notes: [...(c.r.notes ?? []), ...(r.notes ?? []), ...(again ? [fill(c.text, { suites: what, to: r.target_studio_id ? machineOf(r.target_studio_id) : '?', from: c.from, why: c.why })] : [])],
      };
    };
    /**
     * PLAYTESTS_MACHINE_VERDICT_TEXT: a run whose failure set off a check of its machine waits for that check's trial and
     * says whether the machine or the game is at fault. The trial has room once the run's own copy has closed.
     * @param {Record<string, *>} r @param {{kind?: import('./machineHealth.js').Kind, machine?: string|null, at?: number, closed?: Promise<void>, landed?: Promise<void>|null}} notUp
     */
    const blamed = async (r, { kind, machine, at = 0, closed, landed }) => {
      if (!kind || !machine) return r;
      if (landed) {
        callCtx.progress?.(`waiting to see whether the copy on '${machine}' still connects`);
        await landed;
      }
      if (health.outOf(machine)?.checking) {
        callCtx.progress?.(`checking '${machine}' with an empty place, to tell whether it or the game is at fault`);
        await closed;
      }
      const verdict = await health.verdict(machine, at);
      if (!verdict) return r;
      const text = fill(PLAYTESTS_MACHINE_VERDICT_TEXT[verdict], { machine, did: fill(PLAYTESTS_MACHINE_TRIAL_DID_TEXT[kind], { clients: PLAYTESTS_MACHINE_TRIAL_CLIENTS }), what: PLAYTESTS_MACHINE_GAME_FAULT_TEXT[kind] });
      const fault = verdict === 'passed' ? { fault: 'yours' } : verdict === 'failed' ? { fault: 'gateway' } : {};
      if (r.error) return { ...r, error: `${r.error}; ${text}`, ...fault };
      // Players that never joined are a case not run, whose message is the run's reason (notRunReasons).
      const join = (r.suiteReport?.Cases ?? []).findLast((/** @type {*} */ c) => c.Case === '(join)');
      if (join) Object.assign(join, { Message: `${join.Message}; ${text}` }, fault.fault ? { Fault: fault.fault } : {});
      return r;
    };
    /**
     * What a broken copy's tests answered stands; the share is what is left of it.
     * @param {{machine: string, why: string, suites: string[], units: boolean}} broken @param {Record<string, *>|null} partial @param {Record<string, *>} r @param {string} text
     */
    const carry = (broken, partial, r, text) => {
      carried = { from: broken.machine, why: broken.why, suites: broken.suites, units: broken.units, partial: carried ? mergeReports([carried.partial, partial].filter(Boolean)) : partial, r: carried ? merged(r, false) : r, text };
      share = { ...share, unit: broken.units, suites: broken.suites, sessions: share.sessions.map((/** @type {string[]} */ x) => x.filter((name) => broken.suites.includes(name))).filter((/** @type {string[]} */ x) => x.length), clip: share.clip && !r.clip };
    };
    for (let tries = 0; ; ) {
      const { machineFault, playCrash, copyLost, delivery, partial, notUp, notUpOn, notUpAt, landed, wrapped, held, copyTaken, ...r } = await runInCopy(project, tests, label, callCtx, { ...share, begin, again: back || tries + crashes + losses + deliveries > 0, avoid });
      // Why copies break, counted over the days (the pipeline log): each one costs another window.
      const broke = copyLost ? 'copy lost' : delivery ? 'code not delivered' : playCrash ? 'Play crashed' : machineFault ? 'machine' : null;
      if (broke) pipelineLog().record('copy-broke', { run: callCtx.runId ?? null, project: project.name, what: broke, machine: copyLost?.machine ?? delivery?.machine ?? playCrash ?? machineFault, target: r.target_studio_id ?? null, error: String(r.error ?? '').slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS) });
      // A share sent back in line saves the hub Studios again for its fresh copy: the run's first save is minutes old.
      share = { ...share, saved: null };
      if (cancelledWhy(callCtx) || stopping || copyTaken) return answer(r, false);
      if (held) { back = true; continue; }
      if (copyLost && !copyLost.suites.length && !copyLost.units) {
        // Lost after every suite had answered (reading its logs, stopping Play): the results stand.
        activity.decide({
          constant: 'playtests.PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES', action: 'skip', machine: copyLost.machine, ...(r.target_studio_id ? { studio: r.target_studio_id } : {}),
          summary: `${who}: the copy on '${copyLost.machine}' stopped answering after every suite had answered (${copyLost.why}); their results stand, nothing runs again`,
          detail: { label, run: callCtx.runId ?? null, machine: copyLost.machine, error: r.error },
        });
        const kept = { ...r };
        delete kept.error;
        delete kept.fault;
        return answer(kept, false);
      }
      if (copyLost && losses < PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES) {
        losses++;
        avoid.add(copyLost.machine);
        activity.decide({
          constant: 'playtests.PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES', action: 'other', machine: copyLost.machine, ...(r.target_studio_id ? { studio: r.target_studio_id } : {}),
          summary: `${who}: the copy on '${copyLost.machine}' stopped answering mid-run (${copyLost.why}); ${[...(copyLost.units ? ['the unit tests'] : []), ...copyLost.suites].join(', ')} go back to their place in line for another machine (${losses} of at most ${PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES}); what answered keeps its results`,
          detail: { label, run: callCtx.runId ?? null, machine: copyLost.machine, studio: r.target_studio_id ?? null, suites: copyLost.suites, units: copyLost.units, error: r.error },
        });
        carry(copyLost, partial, r, PLAYTESTS_SCRIPTED_COPY_LOST_TEXT);
        continue;
      }
      if (delivery && deliveries < PLAYTESTS_SCRIPTED_DELIVERY_REQUEUES) {
        deliveries++;
        avoid.add(delivery.machine);
        activity.decide({
          constant: 'playtests.PLAYTESTS_SCRIPTED_DELIVERY_REQUEUES', action: 'other', machine: delivery.machine, ...(r.target_studio_id ? { studio: r.target_studio_id } : {}),
          summary: `${who}: ${delivery.why}; back to its place in line for a fresh copy of the same code (${deliveries} of at most ${PLAYTESTS_SCRIPTED_DELIVERY_REQUEUES})`,
          detail: { label, run: callCtx.runId ?? null, machine: delivery.machine, studio: r.target_studio_id ?? null, error: r.error },
        });
        // What the copy answered while it held the run's code stands.
        if (partial || r.unitReport) {
          carry(delivery, partial, r, PLAYTESTS_SCRIPTED_DELIVERY_TEXT);
        }
        continue;
      }
      if (playCrash && crashes < PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES) {
        crashes++;
        activity.decide({
          constant: 'playtests.PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES', action: 'other', machine: playCrash, ...(r.target_studio_id ? { studio: r.target_studio_id } : {}),
          summary: `${callCtx.runId ? `${label} (${callCtx.runId})` : label}: the copy's Studio on '${playCrash}' went away as Play started, before any suite ran (${String(r.error).slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}); back to its place in line for a fresh copy (${crashes} of at most ${PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES})`,
          detail: { label, run: callCtx.runId ?? null, machine: playCrash, studio: r.target_studio_id ?? null, error: r.error },
        });
        continue;
      }
      if (!machineFault || tries >= PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES) return answer(await blamed(r, { kind: notUp, machine: notUpOn, at: notUpAt, closed: wrapped, landed }), !r.error);
      tries++;
      machineTries = tries;
      avoid.add(machineFault);
      activity.decide({
        constant: 'playtests.PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES', action: 'other', machine: machineFault,
        summary: `${callCtx.runId ? `${label} (${callCtx.runId})` : label}: '${machineFault}' could not run it before any test ran (${String(r.error).slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)}); back to its place in line for another machine (${tries} of at most ${PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES})`,
        detail: { label, run: callCtx.runId ?? null, machine: machineFault, error: r.error },
      });
    }
  }

  /**
   * What one run plays in a copy, its own or one it joined. gone: it was cancelled before the copy's tests began.
   * @typedef {{run: string, unit: boolean, suites: string[], sessions: string[][], gone?: boolean}} Part
   * @typedef {{run: string, clients: number, group: () => Group|undefined, add: (part: Part) => Promise<Record<string, *>|null>}} OpenShare
   */
  /** Whether the place a copy is made from can be told from another: only then can one run's copy stand in for another's. */
  const knowsPlace = () => Boolean(deps.testCopies?.copies?.placeHash);
  /** The copies whose tests have not begun, by the code and settings they test (joinKey). @type {Map<string, OpenShare>} */
  const openShares = new Map();

  /**
   * One run's own results from a copy several runs played in.
   * @param {Record<string, *>} r @param {Part} mine @param {Part[]} all
   */
  function partOf(r, mine, all) {
    const others = all.filter((p) => p !== mine);
    if (!others.length) return r;
    const theirs = new Set(others.flatMap((p) => p.suites).filter((name) => !mine.suites.includes(name)));
    const { unitReport, suiteReport, error, fault, ...rest } = r;
    const cases = (suiteReport?.Cases ?? []).filter((/** @type {*} */ c) => !theirs.has(c.Suite));
    // The copy broke in another run's suites, after every one of this run's had answered: nothing of it is missing.
    const answered = (!mine.unit || unitReport) && mine.suites.every((name) => cases.some((/** @type {*} */ c) => c.Suite === name)) && !notRunReasons([{ Cases: cases }]).length;
    return {
      ...rest, ...(mine.unit && unitReport ? { unitReport } : {}),
      ...(cases.length ? { suiteReport: { ...suiteReport, Ok: !countCases([{ Cases: cases }]).failed, Cases: cases } } : {}),
      ...(error && !answered ? { error, ...(fault ? { fault } : {}) } : {}),
      notes: [...(r.notes ?? []), fill(PLAYTESTS_SCRIPTED_SHARED_COPY_TEXT, { runs: namesText(others.map((p) => p.run)) })],
    };
  }

  /**
   * A run's part played in a copy another run is about to open (openShares); null when that copy never ran it.
   * @param {OpenShare} host @param {RunCallCtx} callCtx @param {Part} part @param {(target: string) => void} onOpened
   */
  async function joinShare(host, callCtx, part, onOpened) {
    const say = () => fill(PLAYTESTS_SCRIPTED_SHARING_COPY_TEXT, { run: host.run, doing: host.group()?.doing ?? '' });
    /** @type {Group} the host's, as it is now: cancelling this run leaves that one's place in line alone */
    const shown = { get phase() { const p = host.group()?.phase ?? 'opening'; return p === 'done' ? 'opening' : p; }, get doing() { return say(); }, target: null, suites: part.suites, room: null };
    callCtx.groups?.push(shown);
    callCtx.progress?.(say());
    callCtx.placed?.();
    const r = await unlessCancelled(callCtx, host.add(part));
    callCtx.groups?.splice(callCtx.groups.indexOf(shown), 1);
    const why = cancelledWhy(callCtx, callCtx.groups ? shown.phase : 'running');
    if (why) { part.gone = true; return { error: why, timing: {} }; }
    if (r?.target_studio_id) onOpened(r.target_studio_id);
    return r;
  }

  /**
   * One copy's share of a run, played in a copy of its own (runOwnShare) or, with the same code and settings as a run
   * whose copy has not begun its tests, in that one (PLAYTESTS_SCRIPTED_RUNS_IN_ONE_COPY).
   * @param {Project} project @param {*} tests @param {string} label @param {RunCallCtx} callCtx
   * @param {*} opts runInCopy's options; joinKey: the code and settings it tests (none: always a copy of its own)
   * @returns {Promise<Record<string, *>>}
   */
  async function runShare(project, tests, label, callCtx, { joinKey, ...opts }) {
    if (!joinKey) return runOwnShare(project, tests, label, callCtx, opts);
    /** @type {Part} */
    const mine = { run: callCtx.runId ?? label, unit: opts.unit, suites: opts.suites, sessions: opts.sessions };
    const clients = Math.max(1, ...opts.suites.map(opts.clientsOf));
    for (let host = openShares.get(joinKey); host && clients <= host.clients; host = openShares.get(joinKey)) {
      opts.held?.leave();
      opts.held = null;
      const r = await joinShare(host, callCtx, mine, opts.onOpened);
      if (r) return r;
    }
    /** @type {{part: Part, answer: (r: Record<string, *>|null) => void}[]} */
    const guests = [];
    /** @type {Part[]} whose tests the copy runs, once they begin */
    let all = [];
    /** @type {OpenShare} */
    const own = {
      run: mine.run, clients, group: () => callCtx.groups?.at(-1),
      add: (part) => new Promise((answer) => {
        guests.push({ part, answer });
        if (guests.length + 1 >= PLAYTESTS_SCRIPTED_RUNS_IN_ONE_COPY) close();
      }),
    };
    const close = () => { if (openShares.get(joinKey) === own) openShares.delete(joinKey); };
    if (!openShares.has(joinKey)) openShares.set(joinKey, own);
    const begin = () => {
      close();
      all = [mine, ...guests.map((g) => g.part).filter((p) => !p.gone)];
      const suites = [...new Set(all.flatMap((p) => p.suites))];
      /** @type {Set<string>} a suite two runs ask for plays once, for both */
      const once = new Set();
      const sessions = all.flatMap((p) => p.sessions.map((x) => x.filter((name) => !once.has(name) && once.add(name)))).filter((x) => x.length);
      return { unit: all.some((p) => p.unit), suites, sessions: sessions.sort((a, b) => opts.clientsOf(b[0]) - opts.clientsOf(a[0])) };
    };
    try {
      const r = await runOwnShare(project, tests, label, callCtx, { ...opts, begin });
      // Cancelled, or broken before any test began: that is this run's, and the others go on without it.
      if (!cancelledWhy(callCtx)) for (const g of guests) if (all.includes(g.part)) g.answer(partOf(r, g.part, all));
      return partOf(r, mine, all.length ? all : [mine]);
    } finally {
      close();
      for (const g of guests) g.answer(null);
    }
  }

  // ------------------------------------------------------------ one game

  /**
   * One game of a run: its code is frozen first (sources.js), and from there on everything, in every copy, is that code:
   * the tests, the harness, what Rojo syncs, and what each copy is checked against. A mistake in the source answers
   * before anything opens. The frozen code and its server go once the game's copies are done with them.
   * @param {Project} project @param {Record<string, *>} args @param {RunCallCtx} callCtx
   * @param {(target: string) => void} onOpened @param {string} id names the frozen code
   */
  async function runProject(project, args, callCtx, onOpened, id) {
    const started = now();
    // Said also when nothing could be tested: which PC's folder was looked at.
    const on = args.code_on ?? hostOf(project);
    const base = { project: { id: project.id, name: project.name }, ...codeOn(on, callCtx.files?.device, router?.hub?.(), args.source_dir ?? folderOfProject(project.projectPath)) };
    const halted = () => { halt(callCtx); if (stopping) throw Object.assign(new Error('the gateway is stopping'), { keep: callCtx.left?.() }); };
    // Fetching main, or another checkout's work, may take a while: the call has its answer meanwhile.
    // On another PC, its app opens only what a running call names: it has done that first (began).
    if (!on && (args.change || args.source_dir || args.staged_dir || args.ref)) callCtx.placed?.();
    // Many runs at once, as after an update, take longer than a call waits.
    if (!on) setTimeout(() => callCtx.placed?.(), PLAYTESTS_SCRIPTED_ANSWER_BY_MS).unref();
    const held = heldPlace(project, callCtx);
    /** @type {import('./sources.js').Frozen} */
    let frozen;
    try {
      /** @type {Awaited<ReturnType<ReturnType<typeof createSources>['revive']>>} */
      let kept = null;
      if (callCtx.resumed) {
        // Its place in line first, one after another as they were asked for, then its code; the slots go to those already read.
        held.join('reading the code kept for this run', Infinity);
        const read = reviving.then(() => sources().revive(id));
        reviving = read.then(() => {}, () => {});
        kept = await read;
        halted();
      }
      // Its app opened that folder for the call, which the restart ended (DEVICES_CODE_RESTARTED_TEXT).
      const folder = args.source_dir ?? args.staged_dir;
      if (callCtx.resumed && !kept && on && folder) throw Object.assign(new Error(fill(DEVICES_CODE_RESTARTED_TEXT, { folder, machine: on })), { fault: 'gateway' });
      // A project on another PC names its place file there, and its app freezes it with the code.
      const placeThere = hostOf(project) !== null && args.place_file == null;
      const local = (kept && 'code' in kept) || placeThere ? null : placeFileFor({ project, asked: args.place_file, files });
      if (local && 'error' in local) throw Object.assign(new Error(local.error), { fault: 'yours' });
      if (kept && 'code' in kept) { frozen = kept; callCtx.kept?.(id); } else frozen = await sources().freeze({ localPlace: local?.file ?? null, localPlaceAs: args.place_as ?? null, placeThere, earlier: kept?.atCall ?? null, onKept: () => callCtx.kept?.(id), id, project, on, inRepo: args.in_repo ?? null, began: () => callCtx.placed?.(), change: args.change ?? null, sourceDir: args.source_dir ?? null, stagedDir: args.staged_dir ?? null, stagedAs: args.staged_as ?? null, stagedInside: args.staged_inside, askedFrom: elsewhere(on, args.asked_from ?? null), ref: args.ref ?? null, linkedRefs: args.linked_refs ?? null, halt: halted, say: callCtx.progress, line: held });
      // Neither its code nor what the folder held at the call was on the disk yet when the gateway stopped.
      if (callCtx.resumed && !kept) frozen.code.changed_since_call = fill(PLAYTESTS_SCRIPTED_CALL_CODE_UNKNOWN_TEXT, { time: clockOf(frozen.code.taken_at) });
      placeTaken.add(id);
      held.settled();
    } catch (e) {
      held.leave();
      const { fault } = /** @type {*} */ (e) ?? {};
      return { ...base, ok: false, error: errorText(e), fault: isFault(fault) ? fault : 'gateway' };
    }
    /** @type {import('../rojo/exports.js').Served|null} */
    let served = null;
    try {
      if (frozen.mapsFiles) {
        served = /** @type {import('../rojo/exports.js').Served} */ (need('exports').open({
          id, from: { id: project.id, name: project.name, folderPath: hostOf(project) ? frozen.repoDir : path.dirname(project.projectPath) }, projectFile: frozen.projectFile, marker: frozen.marker,
          // A place file has no id: its copies sync as the one only this run's project file names.
          placeIds: frozen.place ? [...frozen.placeIds, frozen.marker] : frozen.placeIds,
        }));
      }
      return await runFrozen({ project, args, callCtx, onOpened, started, base, frozen, served, held, halted });
    } finally {
      held.leave();
      const done = (async () => {
        await served?.close();
        if (!callCtx.left?.()) await frozen.drop();
      })().catch((e) => { activity.event({ type: 'run-playtest', message: `could not put away the frozen code of ${id}: ${errorText(e)}` }); });
      callCtx.wrapUps?.push(done);
      tails.add(done);
      void done.finally(() => tails.delete(done));
    }
  }

  /**
   * PLAYTESTS_SCRIPTED_ASKED_CHANGED_TEXT, or null when nothing the run was asked for changed between the call and
   * code.taken_at: a suite it names, the unit tests, or the module it overrides (its file, or one in its folder).
   * @param {{frozen: import('./sources.js').Frozen, tests: Tests, suites: string[], wantUnits: boolean, module: string|null}} o
   */
  function askedChanged({ frozen, tests, suites, wantUnits, module }) {
    if (typeof frozen.code.changed_since_call === 'string') return frozen.code.changed_since_call;
    if (!frozen.changed.length) return null;
    const all = frozen.changed.map((name) => path.resolve(frozen.repoDir, name));
    /** The test modules of a folder that changed. @param {string|null} dir @param {string} folder */
    const modules = (dir, folder) => {
      const top = dir && path.join(dir, folder);
      return top ? all.map((at) => path.relative(top, at)).filter((rel) => rel && !rel.startsWith('..') && !path.isAbsolute(rel)).map((rel) => rel.split(path.sep)[0].replace(/(\.meta\.jsonc?|\.luau?)$/i, '')) : [];
    };
    const inSuites = new Set([...modules(tests.serverDir, SUITES_FOLDER), ...modules(tests.clientDir, SUITES_FOLDER)]);
    const names = suites.filter((name) => inSuites.has(name)).map((name) => `suite ${name}`);
    if (wantUnits && modules(tests.serverDir, UNITS_FOLDER).length) names.push('the unit tests');
    const where = module ? resolveModule(frozen.projectFile, module, files) : null;
    if (where && 'path' in where) {
      const changed = all.some((at) => {
        const found = /\.luau?$/i.test(at) ? resolveModule(frozen.projectFile, at, files) : null;
        return found && 'path' in found && where.path.every((name, i) => found.path[i] === name);
      });
      if (changed) names.push(`overrides_module ${module}`);
    }
    return names.length ? fill(PLAYTESTS_SCRIPTED_ASKED_CHANGED_TEXT, { what: namesText(names), time: clockOf(frozen.code.taken_at) }) : null;
  }

  /**
   * What the copies' checks said, as the answer has it: the least any copy confirmed, side by side with what it did not have.
   * @param {Record<string, *>[]} checks each copy's code_check
   */
  function checkedText(checks) {
    /** @param {Side[]} sides */
    const least = (sides) => { const [worst] = [...sides].sort((a, b) => a.confirmed - b.confirmed); return worst ? { confirmed: worst.confirmed, ...(worst.not_there ? { not_there: worst.not_there } : {}) } : null; };
    const server = least(checks.map((c) => c.server).filter(Boolean));
    const clients = least(checks.flatMap((c) => c.clients ?? []));
    const alone = checks.find((c) => c.place_only)?.place_only;
    // Copies are saved and opened at their own times, so one may have held more of it than another.
    const removed = [...new Set(checks.flatMap((c) => c.removed?.names ?? []))].sort();
    const most = Math.max(removed.length, ...checks.map((c) => c.removed?.count ?? 0));
    return {
      checked: { copies: checks.length, before_play: { confirmed: Math.min(...checks.map((c) => c.before_play.confirmed)) }, ...(server ? { server } : {}), ...(clients ? { clients } : {}), ...(clients?.not_there ? { note: PLAYTESTS_SCRIPTED_CLIENT_SEES_TEXT } : {}) },
      ...(most ? { removed: { count: most, names: namesText(removed, most), why: PLAYTESTS_SCRIPTED_REMOVED_TEXT } } : {}),
      // Every one of them, ready for the project's list, is in the whole answer (each copy's code_check).
      ...(alone ? { place_only: { ...alone, scripts: undefined } } : {}),
    };
  }

  /**
   * The other registered projects of this one's checkout, and the places each serves: those whose files are in the same
   * folder on the same PC. That folder is where a run finds its tests and the game's playtest file, so they have the same
   * suites; another worktree or PC with the same repo is another folder.
   * @param {Project} project @returns {import('./placeRows.js').OtherProject[]}
   */
  function besideProject(project) {
    const projects = need('projects');
    return (projects.list?.() ?? []).flatMap(({ id }) => {
      const found = projects.find(id);
      const p = 'project' in found ? found.project : null;
      if (!p?.projectPath || p.id === project.id || (p.host ?? null) !== (project.host ?? null) || !sameFile(folderOfProject(p.projectPath), folderOfProject(project.projectPath))) return [];
      return [{ id: p.id, name: p.name, placeIds: servedPlaceIds(p) }];
    });
  }

  /**
   * What each place's copies have set, and which suites play as it (placeRows.js), from the game's playtest file in the
   * run's frozen code. out: the answer's fields on suites left out, or to run in another project.
   * @param {{project: Project, tests: Tests, frozen: import('./sources.js').Frozen, args: Record<string, *>, suites: string[], wantUnits: boolean, allSuites: boolean, overrides: OverridePlan|null, out: Record<string, *>}} o
   * @returns {{groups: (import('./placeRows.js').PlaceGroup & {settings: import('./placeRows.js').SettingsPlan|null})[], badLines: {suite: string, why: string}[], notes: string[], error?: string}}
   */
  function placesFor({ project, tests, frozen, args, suites, wantUnits, allSuites, overrides, out }) {
    const none = { groups: [], badLines: [], notes: [] };
    const text = files.readFile(gameFileOf(frozen.repoDir));
    if (text === null) {
      if (args.playsAs != null) return { ...none, error: fill(PLAYTESTS_SCRIPTED_PLACE_NEEDS_FILE_TEXT, { file: PLAYTESTS_SCRIPTED_GAME_FILE }) };
      const lined = suites.filter((name) => { const line = suitePlace(tests, name); return 'error' in line || line.place !== null; });
      return {
        ...none, groups: [{ place: null, suites, units: wantUnits, settings: overrides ? { modules: [overrides], place: null } : null }],
        notes: lined.length ? [fill(PLAYTESTS_SCRIPTED_PLACE_LINES_UNUSED_TEXT, { suites: namesText(lined), file: PLAYTESTS_SCRIPTED_GAME_FILE })] : [],
      };
    }
    let game;
    try { game = readGameFile(text); } catch (e) { return { ...none, error: errorText(e) }; }
    const where = resolveModule(frozen.projectFile, game.settings, files);
    if ('error' in where) return { ...none, error: where.error };
    const belongs = (/** @type {{suite: string, place: number}[]} */ all) => namesText(all.map((s) => `${s.suite} belongs to place ${s.place}`));
    const split = planPlaces({ game, tests, suites, units: wantUnits, everySuite: allSuites, asked: args.playsAs, others: () => besideProject(project), project: { id: project.id, name: project.name, file: fileNameOf(project.projectPath), placeIds: frozen.placeIds } });
    if ('error' in split) return { ...none, error: split.error };
    if ('runIn' in split) {
      // Every suite by name, for the calls to make; the text has the first few.
      out.run_in = split.runIn;
      return { ...none, error: fill(PLAYTESTS_SCRIPTED_OTHER_PROJECT_TEXT, { suites: belongs(split.foreign), project: project.name, split: split.runIn.map((r) => `${playedText({ units: r.unit === true, suites: r.suites })} in ${r.name} (project '${r.project}')`).join('; ') }) };
    }
    if (split.leftOut.length) {
      const n = split.leftOut.length;
      out.other_place = fill(PLAYTESTS_SCRIPTED_OTHER_PLACE_TEXT, { count: `${n} ${n === 1 ? 'suite' : 'suites'}`, suites: belongs(split.leftOut) });
      // Every one of them, in the whole answer.
      out.other_place_suites = split.leftOut;
    }
    const groups = [];
    for (const group of split.groups) {
      const settings = planSettings({ game, settingsPath: where.path, place: group.place, overrides });
      if ('error' in settings) return { ...none, error: settings.error };
      groups.push({ ...group, settings });
    }
    const own = new Set([...frozen.placeIds, ...(game.alsoPlays[fileNameOf(project.projectPath)] ?? [])]);
    const notes = groups.filter((g) => g.place !== null && !own.has(g.place)).map((g) => fill(PLAYTESTS_SCRIPTED_FOREIGN_PLACE_TEXT, { suites: playedText(g), place: String(g.place), project: project.name }));
    return { groups, badLines: split.bad, notes };
  }
  /** "the units, Round, Hud", the first few @param {{units: boolean, suites: string[]}} g */
  const playedText = (g) => namesText([...(g.units ? ['the units'] : []), ...g.suites]);
  /**
   * The settings row the run played, by the name its settings gave: "Harbor (place 123)", or one line per place.
   * @param {{group: import('./placeRows.js').PlaceGroup & {settings: import('./placeRows.js').SettingsPlan|null}}[]} shares @param {Record<string, *>[]} runs each share's result
   */
  function placeRowText(shares, runs) {
    const groups = [...new Set(shares.map((s) => s.group))];
    const lines = groups.filter((g) => g.settings?.place).map((g) => {
      const row = runs.find((r, i) => shares[i].group === g && r.place?.row)?.place.row;
      return { text: row ? `${row} (${placeText(g.place)})` : `${placeText(g.place)}, whose row was not read`, plays: playedText(g) };
    });
    if (!lines.length) return PLAYTESTS_SCRIPTED_PLACE_ROW_NOT_SET_TEXT;
    return lines.length === 1 ? lines[0].text : lines.map((l) => `${l.text}: ${l.plays}`);
  }

  /**
   * @param {{project: Project, args: Record<string, *>, callCtx: RunCallCtx, onOpened: (target: string) => void, started: number, base: {project: {id: string, name: string}},
   *   frozen: import('./sources.js').Frozen, served: import('../rojo/exports.js').Served|null, held: HeldPlace, halted: () => void}} o
   */
  async function runFrozen({ project, args, callCtx, onOpened, started, base: game, frozen, served, held, halted }) {
    const label = fill(PLAYTESTS_SCRIPTED_RUN_LABEL, { project: project.name });
    const repoDir = path.dirname(project.projectPath);
    const tests = discoverTests(frozen.repoDir, files);
    const available = suiteNames(tests);
    const units = unitModules(tests);
    const allSuites = args.suites == null || args.suites === 'all';
    const wantUnits = args.unit !== false && (args.unit === true || (allSuites && PLAYTESTS_SCRIPTED_UNITS_WITH_ALL_SUITES)) && units.length > 0;
    // C1: units run only when asked (unit: true) or with every suite (a release check); named suites leave them out, and say so.
    const unitsSkipped = !wantUnits && args.unit == null && !allSuites && units.length > 0;
    /** @type {string[]} */
    let suites = allSuites ? available : (Array.isArray(args.suites) ? args.suites : [args.suites]).map(String);
    if (args.unit === true && args.suites == null) suites = [];
    const changedAsked = askedChanged({ frozen, tests, suites, wantUnits, module: args.overridePlan?.module ?? null });
    const base = { ...game, ...(changedAsked ? { asked_changed: changedAsked } : {}) };
    // `-- manual` suites run only when named (PLAYTESTS_SCRIPTED_MANUAL_LINE): a suites 'all' pass leaves them out.
    const manual = allSuites ? suites.filter((name) => suiteManual(tests, name)) : [];
    if (manual.length) suites = suites.filter((name) => !manual.includes(name));
    /** @type {Record<string, *>} what the answer says of suites left out and lines not read */
    const manualOut = manual.length ? { manual_skipped: manual, manual_note: manualSkippedText(manual) } : {};
    if (!hasHarness(tests)) {
      return { ...base, ok: false, fault: 'yours', error: `${project.name} has no PlayTest harness with a ${RUNNER_MODULE} (looked for PlayTest/${SERVER_MODULE}.lua, ${CLIENT_MODULE}.lua and ${RUNNER_MODULE}.lua under ${repoDir}/src).` };
    }
    // `-- helper` modules are no suites (PLAYTESTS_SCRIPTED_HELPER_LINE): 'all' never lists them (suiteNames), and one named is refused.
    const helpers = suites.filter((name) => suiteHelper(tests, name));
    if (helpers.length) return { ...base, ok: false, fault: 'yours', error: helperNamedText(helpers) };
    const lookLike = notRead(tests, [...suites, ...manual], wantUnits);
    if (lookLike.length) manualOut.marks_not_read = fill(PLAYTESTS_SCRIPTED_MARKS_NOT_READ_TEXT, { lines: lookLike.join('; ') });
    if (!wantUnits && !suites.length && manual.length) return { ...base, ok: true, ...manualOut };
    if (!wantUnits && !suites.length) {
      return { ...base, ok: true, untested: `no PlayTest/${UNITS_FOLDER} or PlayTest/${SUITES_FOLDER} modules${args.unit === true ? ` (unit: true, but PlayTest/${UNITS_FOLDER} is empty)` : ''}`, available: { units: units.map((u) => u.name), suites: available } };
    }
    // Multi-client suites (`-- clients = N`, or clients: N for every suite asked) play apart from the rest: each in a
    // multiplayer test of its own, in the copy the others play in too, at most maxClients() clients.
    const askedClients = args.clients == null ? null : Math.max(1, Math.trunc(Number(args.clients)) || 1);
    const wantsClients = (/** @type {string} */ name) => askedClients ?? suiteClients(tests, name);
    const most = maxClients();
    const clientsOf = (/** @type {string} */ name) => Math.min(wantsClients(name), most);
    const over = suites.filter((name) => wantsClients(name) > most);
    if (over.length) {
      activity.decide({
        rule: 'playtests.scripted.maxClients', action: 'other',
        summary: `${label}: ${over.join(', ')} asked for more than ${most} clients; they play with ${most}`, detail: { suites: over, most },
      });
    }
    /** @type {OverridePlan|null} the overrides, with their module's place in the frozen code */
    let overrides = null;
    if (args.overridePlan) {
      const where = resolveModule(frozen.projectFile, args.overridePlan.module, files);
      if ('error' in where) return { ...base, ok: false, fault: 'yours', error: where.error };
      overrides = { ...args.overridePlan, path: where.path };
    }
    // Which place each suite plays as, and what its copies have set for it (placeRows.js). Without the game's playtest
    // file no place is set: one group, as ever.
    const { groups, badLines, notes: placeNotes, error: placeError } = placesFor({ project, tests, frozen, args, suites, wantUnits, allSuites, overrides, out: manualOut });
    if (placeError) return { ...base, ok: false, fault: 'yours', error: placeError, ...manualOut };
    suites = groups.flatMap((g) => g.suites);
    if (!groups.length && !badLines.length) return { ...base, ok: true, untested: manualOut.other_place, ...manualOut };
    if (!groups.length) return { ...base, ok: false, fault: 'yours', error: badLines.map((b) => b.why).join('; '), ...manualOut };
    /** Each place's suites: those that play alone, and the multi-client ones, the most clients first. */
    const byPlace = groups.map((group) => ({
      ...group, solo: group.suites.filter((name) => clientsOf(name) <= 1),
      multi: group.suites.filter((name) => clientsOf(name) > 1).sort((a, b) => clientsOf(b) - clientsOf(a)),
    }));
    const solos = byPlace.map((g) => g.solo.length);
    const soloCount = solos.reduce((a, b) => a + b, 0);
    // One hub save for the game's copies in this run, started before they join the line (copies.saveFirst).
    const saveFirst = deps.testCopies?.copies?.saveFirst;
    const saved = saveFirst && !frozen.place ? saveFirst(project.id).catch((/** @type {unknown} */ e) => ({ status: 'failed', windows: [], error: errorText(e) })) : null;
    // What the live project folder has: looked at now, once the place is saved, and as each copy is checked, so a file that
    // was renamed or deleted since the save is still known as the folder's.
    /** @type {Set<string>} */
    const liveScripts = new Set();
    const live = async () => {
      /** @type {string|null} */
      let problem = null;
      try { for (const tree of await deps.exports?.live?.(project.id) ?? []) eachScript(tree, (key) => liveScripts.add(key)); } catch (e) { problem = errorText(e); }
      return { scripts: liveScripts, problem };
    };
    // One of the few that read code now: each of these keeps the whole game in memory for a moment.
    const rested = served ? await sources().turn(halted) : () => {};
    const looked = served ? live() : null;
    if (served) void saved?.then(live);
    // Every script a copy must hold, as Rojo builds the game from the frozen code; code Rojo cannot build opens no copy.
    const listAt = now();
    /** @type {ScriptNode} */
    let root;
    try { [root] = await Promise.all([served ? served.scripts() : emptyRoot(), frozen.whole]); await looked; } catch (e) {
      return { ...base, ok: false, error: `nothing was tested: ${errorText(e)}`, fault: /** @type {*} */ (e)?.fault ?? 'gateway' };
    } finally { rested(); }
    const listMs = now() - listAt;
    const { file: placeFile, list: placeList } = frozen.placeScripts;
    /** @type {RunCode} */
    const code = { id: frozen.id, served, list: () => createScriptList({ root: structuredClone(root), fileOf: frozen.fileOf, placeList }), placeFile, models: frozen.models, place: frozen.place && { ...frozen.place, syncAs: frozen.marker }, ...(served ? { live } : {}) };
    // What the run tests, in one line: a run already asked for with the same answers for both, unless this one says again.
    const sameCode = [project.id, frozen.code.hash, frozen.code.staged?.hash ?? null, Number(args.networkLag) || 0, args.device ?? null, args.orientation ?? null, args.filter ?? null];
    const what = frozen.place ? null : sha256(JSON.stringify([...sameCode, wantUnits, args.clip === true, groups.map((g) => [g.settings, [...g.suites].sort().map((name) => [name, clientsOf(name)])])]));
    // What an answer says of this call's own code: whose folder it is in, and what changed there.
    const ownCode = { ...frozen.code, ...(frozen.changed.length ? { changed_files: frozen.changed } : {}) };
    const before = what ? await callCtx.sameTests?.(what, project.id, saved, ownCode) : null;
    if (before) return { ...before, ...base };
    halted();
    const asked = Math.max(1, Math.min(Number(args.copies) || PLAYTESTS_SCRIPTED_DEFAULT_COPIES, maxCopies(), Math.max(1, soloCount)));
    // From here to taking the slots (runInCopy, up to its first wait) nothing waits, so the count holds.
    const { copies, why } = soloCount > 1 ? copiesNow(asked, label, soloCount, held.group) : { copies: asked, why: null };
    // A place's settings are written into its copies, so no copy is shared between places: each has at least one of its own.
    const [askedOf, copiesOf] = [spread(asked, solos), spread(copies, solos)];
    /** @type {{sessions: string[][], group: typeof byPlace[number]}[]} */
    const buckets = byPlace.flatMap((group, at) => {
      // The suites each asked-for copy would run; a packed copy runs those of several, each in a Play session of its own.
      const wanted = group.solo.length ? partition(group.solo, askedOf[at]) : (group.multi.length ? [] : [[]]);
      /** @type {string[][][]} */
      const mine = Array.from({ length: Math.min(group.solo.length ? copiesOf[at] : 1, wanted.length) }, () => []);
      wanted.forEach((g, i) => mine[i % mine.length].push(g));
      return mine.map((sessions) => ({ sessions, group }));
    });
    const packed = why ? fill(PLAYTESTS_SCRIPTED_PACKED_TEXT, { copies: `${buckets.length} ${buckets.length === 1 ? 'copy' : 'copies'}`, asked, why }) : null;
    // Each copy's share. A place's multi-client suites, each in a multiplayer test of its own, play in its last copy before
    // that one's solo suites: a second copy would only cost another Studio. A run with a network delay keeps the two apart,
    // as each sets it its own way.
    /** @type {{sessions: string[][], group: typeof byPlace[number]}[]} */
    const shares = byPlace.flatMap((group) => {
      const mine = buckets.filter((b) => b.group === group);
      if (!group.multi.length) return mine;
      const tests = group.multi.map((name) => [name]);
      const last = args.networkLag ? undefined : mine.pop();
      return [...mine, { sessions: [...tests, ...(last?.sessions ?? [])], group }];
    });
    const first = (/** @type {number} */ i) => i === 0 || !PLAYTESTS_SCRIPTED_UNITS_ON_FIRST_COPY_ONLY;
    // The units play as the run's own place, so in the first copy that does.
    const unitsIn = (/** @type {number} */ i) => shares[i].group.units && (shares.findIndex((s) => s.group.units) === i || !PLAYTESTS_SCRIPTED_UNITS_ON_FIRST_COPY_ONLY);
    const alone = !knowsPlace() || asked > 1 || args.clip === true || Boolean(frozen.place);
    const runs = await Promise.all(shares.map((share, i) => runShare(project, tests, label, callCtx, {
      joinKey: alone || shares.some((s) => s !== share && s.group === share.group) || share.sessions.flat().some((name) => suiteWire(tests, name)) ? null : JSON.stringify([...sameCode, share.group.settings]),
      code, unit: wantUnits && unitsIn(i), saved, held: i === 0 ? held : null, filter: args.filter, settings: share.group.settings, lag: Number(args.networkLag) || 0, suites: share.sessions.flat(), sessions: share.sessions, suiteTimeoutMs: PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS,
      // Emulated devices are the copy's own Play client's; a multi-client test's clients are Studios of their own (its clip
      // records its first player's Studio).
      // `-- wire = true` meters a multi-client suite's clients (PLAYTESTS_SCRIPTED_WIRE_LINE); a suite without clients has no meter.
      clientsOf, wired: share.sessions.flat().filter((name) => suiteWire(tests, name)), device: args.device, orientation: args.orientation, clip: args.clip === true && first(i), onOpened,
    }).then((r) => {
      const clients = Math.max(1, ...share.sessions.flat().map(clientsOf));
      return clients > 1 ? { ...r, clients } : r;
    })));
    const unitReports = runs.map((r) => r.unitReport).filter(Boolean);
    // A suite whose place line cannot be read did not run; the others did.
    const unread = badLines.length ? { Ok: false, Cases: badLines.map((b) => notRunCase(b.suite, '(not run)', b.why, 'yours', { Side: 'Server' })) } : null;
    const suiteReports = [...runs.map((r) => r.suiteReport), unread].filter(Boolean);
    // What kept tests from answering: a copy's own error, else why its cases were not run.
    const problems = [...runs.flatMap((r) => (r.error ? [{ text: String(r.error), fault: r.fault }] : notRunReasons([r.unitReport, r.suiteReport]))), ...(unread ? notRunReasons([unread]) : [])];
    // A suite asked for, or the unit pass, in which nothing passed proves nothing: the run is untested, whatever else
    // passed. Where nothing answered at all, the reasons above are every one's.
    if (!cancelledWhy(callCtx) && (!problems.length || Object.values(countCases([...unitReports, ...suiteReports])).some(Boolean))) {
      const casesOf = (/** @type {Record<string, *>[]} */ reports) => reports.flatMap((r) => r.Cases ?? []);
      const suiteCases = casesOf(suiteReports);
      const unitsAsked = wantUnits || args.unit === true;
      const asked = [
        ...(unitsAsked && !countCases(unitReports).passed ? [{ name: 'the unit pass', cases: casesOf(unitReports), none: !units.length ? `PlayTest/${UNITS_FOLDER} has no modules` : args.filter && unitReports.length ? `no unit module's name contains '${args.filter}'` : undefined }] : []),
        ...suites.map((name) => ({ name, cases: suiteCases.filter((c) => c.Suite === name) })),
      ];
      problems.push(...noPassReasons(asked).map((text) => ({ text, fault: 'yours' })));
    }
    const fault = problems.map((p) => p.fault).find(Boolean);
    const checks = runs.map((r) => r.code_check).filter(Boolean);
    const places = [...new Set(runs.map((r) => r.place_file).filter(Boolean))];
    // PLAYTESTS_SCRIPTED_ASSETS_REFUSED_TEXT: only for a copy that has failed cases, to stand beside them.
    const refused = [...new Set(runs.filter((r) => r.assets_refused && countCases([r.unitReport, r.suiteReport].filter(Boolean)).failed).map((r) => r.assets_refused.text))];
    /** @type {Record<string, *>} */
    const out = {
      ...base,
      // Exactly what was tested: the frozen code, the place it was put in, and what each side of the copies confirmed.
      code: {
        ...ownCode, ...(served ? { scripts: code.list().summary() } : { note: PLAYTESTS_SCRIPTED_NOTHING_MAPPED_TEXT }),
        ...(places.length ? { place_file: places.length === 1 ? places[0] : places } : {}), ...(shares.some((s) => s.group.settings?.modules.length) ? { overridden: [...new Set(shares.flatMap((s) => (s.group.settings?.modules ?? []).map((m) => m.path.join('.'))))].join(', ') } : {}),
        ...(checks.length ? checkedText(checks) : {}), ...(placeList ? { place_only_list: { file: placeFile, scripts: placeList.count } } : served ? { place_only_list: fill(PLAYTESTS_SCRIPTED_PLACE_SCRIPTS_NO_LIST_TEXT, { file: placeFile }) } : {}), seconds: { freeze: round(frozen.ms / SECOND), list: round(listMs / SECOND) },
      },
      ...(unitReports.length ? { units: summarize(unitReports) } : {}),
      ...(unitReports[0]?.BootProblems ? { boot_problems: unitReports[0].BootProblems.slice(0, PLAYTESTS_SCRIPTED_BOOT_PROBLEMS_SHOWN) } : {}),
      ...(suiteReports.length ? { suites: summarize(suiteReports) } : {}),
      ...(runs.some((r) => r.wire) ? { wire: runs.flatMap((r) => r.wire || []) } : {}),
      ...(placeNotes.length || runs.some((r) => r.notes) ? { notes: [...placeNotes, ...runs.flatMap((r) => r.notes || [])] } : {}),
      place_row: placeRowText(shares, runs),
      ...manualOut,
      ...(runs.some((r) => r.errors) ? { errors: runs.flatMap((r) => r.errors || []).slice(0, PLAYTESTS_SCRIPTED_MAX_ERRORS) } : {}),
      ...(problems.length ? { error: problems.map((p) => p.text).join('; '), ...(fault ? { fault } : {}) } : {}),
      // PLAYTESTS_SCRIPTED_ASSET_FAULT_PATTERN: assets a copy failed to load (checks that need them may be off).
      ...(runs.some((r) => r.asset_warning) ? { asset_warning: runs.filter((r) => r.asset_warning).map((r) => r.asset_warning).join('; ') } : {}),
      ...(refused.length ? { assets_refused: refused } : {}),
      // PLAYTESTS_SCRIPTED_ACCOUNT_WARNING_TEXT: a copy ran on another account than its machine's copy before it.
      ...(runs.some((r) => r.account_warning) ? { account_warning: runs.filter((r) => r.account_warning).map((r) => r.account_warning).join('; ') } : {}),
      // TEST_COPIES_STALE_SOURCE_TEXT: a copy built while the project's sync was down: its results may test old code.
      ...(runs.some((r) => r.stale_source) ? { stale_source: true } : {}),
      ...(runs.some((r) => r.overrides) ? { overrides: /** @type {*} */ (runs.find((r) => r.overrides)).overrides, ...(args.overridePlan ? { overrides_module: args.overridePlan.module } : {}) } : {}),
      // run_playtest network: the delay, and per copy where it played and what its machine's Studio settings held after.
      ...(args.networkLag ? { network: { incomingReplicationLag: args.networkLag } } : {}),
      ...(runs.some((r) => r.audio_warning) ? { audio_warning: /** @type {*} */ (runs.find((r) => r.audio_warning)).audio_warning } : {}),
      // PLAYTESTS_SCRIPTED_UNITS_ONLY_WHEN_ASKED_TEXT: named suites ran without the game's unit tests.
      ...(unitsSkipped ? { units_skipped: PLAYTESTS_SCRIPTED_UNITS_ONLY_WHEN_ASKED_TEXT } : {}),
      copies: runs.map((r) => ({ target_studio_id: r.target_studio_id, ...(r.clients ? { clients: r.clients } : {}), ...(r.place ? { place: r.place } : {}), timing: r.timing, ...(r.hub_save ? { hub_save: r.hub_save } : {}), ...(r.warning ? { warning: r.warning } : {}), ...(r.stale_source ? { stale_source: true } : {}), ...(r.place_file ? { place_file: r.place_file } : {}), ...(r.staged_models ? { staged_models: r.staged_models } : {}), ...(r.code_check ? { code_check: r.code_check } : {}), ...(r.rojo_sync ? { rojo_sync: r.rojo_sync } : {}), ...(r.deviceError ? { device_error: r.deviceError } : {}), ...(r.clipError ? { clip_error: r.clipError } : {}), ...(r.clipWarning ? { clip_warning: r.clipWarning } : {}), ...(r.asset_warning ? { asset_warning: r.asset_warning } : {}), ...(r.account_warning ? { account_warning: r.account_warning } : {}), ...(r.audio_warning ? { audio_warning: r.audio_warning } : {}), ...(r.assets_refused ? { assets_refused: r.assets_refused } : {}), ...(r.network ? { network: r.network } : {}) })),
      ...(runs.find((r) => r.clip) ? { clip: runs.find((r) => r.clip)?.clip } : {}),
      ...(packed ? { packed: true, packed_note: packed } : {}),
      // How often its copies went back in line (a crashed or lost copy, a machine that could not run it): the verdict's requeued.
      ...(runs.some((r) => r.requeued) ? { requeued: runs.reduce((n, r) => n + (Number(r.requeued) || 0), 0) } : {}),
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

  /** @param {Record<string, *>[]} results @param {string} base from reportBase @param {string[]} [elsewhere] why each project was left out (allProjects) */
  function writeReport(results, base, elsewhere) {
    const when = new Date(now());
    files.mkdir(path.dirname(base));
    files.writeFile(`${base}.md`, reportMarkdown(results, { when, elsewhere }));
    files.writeFile(`${base}.json`, `${JSON.stringify(results, null, 2)}\n`);
    return { markdown: `${base}.md`, json: `${base}.json` };
  }

  /**
   * The paired PC a project's files are on, or null on the hub. Its app reads them (codeThere.js), never the hub: a folder of the
   * same path here is another one. @param {Project} project @returns {string|null}
   */
  const hostOf = (project) => (project.host && project.host !== router?.hub?.() ? project.host : null);

  /**
   * Every Rojo project on the PC the caller runs on, one per repo (PLAYTESTS_SCRIPTED_ALL_MEANS_ONE_PER_REPO), and why each one
   * on another machine (elsewhere, PLAYTESTS_SCRIPTED_HOSTED_ELSEWHERE_TEXT) or on the user's list (leftOut) is left out.
   * @param {string|null} near that PC; null: the hub
   * @returns {{projects: Project[], elsewhere: string[], leftOut: string[]}}
   */
  function allProjects(near) {
    const projects = need('projects');
    const seen = new Set();
    /** @type {Project[]} */
    const out = [];
    /** @type {string[]} */
    const elsewhere = [];
    /** @type {string[]} */
    const leftOut = [];
    for (const listed of projects.list?.() ?? []) {
      const found = projects.find(listed.id);
      const project = 'project' in found ? found.project : null;
      if (!project?.projectPath) continue;
      if (hostOf(project) !== near) { elsewhere.push(fill(PLAYTESTS_SCRIPTED_HOSTED_ELSEWHERE_TEXT, { project: project.name, host: project.host ?? router?.hub?.(), id: project.id })); continue; }
      const offLimits = placeOffLimits(project);
      if (offLimits) { leftOut.push(`${project.name}: ${offLimits}`); continue; }
      const repo = String(folderOfProject(project.projectPath)).toLowerCase();
      if (PLAYTESTS_SCRIPTED_ALL_MEANS_ONE_PER_REPO && seen.has(repo)) continue;
      seen.add(repo);
      out.push(project);
    }
    return { projects: out, elsewhere, leftOut };
  }

  // ------------------------------------------------------------ recent runs

  /** @type {TestRun[]} newest first */
  const recent = [];
  /** @type {Map<string, Live>} runs still going, by id */
  const live = new Map();
  /** @type {Map<string, Record<string, *>>} a recent run's whole answer, by run id (result_of) */
  const answers = new Map();
  /** @type {Map<string, string>} the MCP session that started a recent run, by run id (result_of: 'last') */
  const sessions = new Map();
  /** Forgets answers and sessions of runs no longer in recent. */
  const prune = () => {
    const keep = new Set(recent.map((r) => r.id));
    for (const id of [...answers.keys()]) if (!keep.has(id)) answers.delete(id);
    for (const id of [...sessions.keys()]) if (!keep.has(id)) sessions.delete(id);
    const going = new Set(recent.filter((r) => r.state === 'running').map((r) => r.id));
    for (const id of [...asked.keys()]) if (!going.has(id)) asked.delete(id);
    for (const id of placeTaken) if (!going.has(id)) placeTaken.delete(id);
  };
  /**
   * What each running run was asked, for the next gateway to go on with it while it has no copy (PLAYTESTS_SCRIPTED_KEPT_FORMAT).
   * @typedef {{format: number, projects: string[], args: Record<string, *>, session?: string, rawArgs?: Record<string, *>, heldSince?: number|null, heldMs?: number}} Asked
   * @type {Map<string, Asked>}
   */
  const asked = new Map();
  /** Runs whose code and place file are frozen: what they were given is not read again. @type {Set<string>} */
  const placeTaken = new Set();
  /** Runs to go on with from before the restart, oldest first (start()). @type {{record: TestRun, was: Asked}[]} */
  const resumes = [];
  /** Their kept code is read one after another: it is the same disk. @type {Promise<void>} */
  let reviving = Promise.resolve();
  // The recent runs and their answers are kept in the data folder (PLAYTESTS_SCRIPTED_RUNS_FILE), so result_of finds them after a restart.
  const runsFile = ctx.dataDir ? path.join(ctx.dataDir, PLAYTESTS_SCRIPTED_RUNS_FILE) : null;
  /** @type {Error|null} */
  let runsLoadError = null;
  const bootAt = new Date(now()).toISOString();
  // Written without holding the gateway up: the file is over a megabyte with its kept answers, and writing it in one
  // go took about 60 ms at every run's start and end (a burst of runs froze the app, 2026-12-06). One write at a time;
  // a save asked for while one is written writes the latest state once it is done.
  /** @type {Promise<void>|null} */
  let saving = null;
  let saveAgain = false;
  /** Why the runs' last write did not reach the disk; null: it did. @type {string|null} */
  let unsavedWhy = null;
  /** Each kept answer as JSON, made once: an ended run's answer stays as it is. @type {WeakMap<object, string>} */
  const answersAsJson = new WeakMap();
  const answerJson = (/** @type {*} */ value) => {
    const json = answersAsJson.get(value) ?? JSON.stringify(value);
    answersAsJson.set(value, json);
    return json;
  };
  const saveRuns = () => {
    if (!runsFile || runsLoadError) return Promise.resolve();
    if (saving) { saveAgain = true; return saving; }
    saving = (async () => {
      do {
        saveAgain = false;
        try {
          const kept = recent.filter((r) => answers.has(r.id)).map((r) => `${JSON.stringify(r.id)}:${answerJson(answers.get(r.id))}`).join(',');
          const waiting = Object.fromEntries(recent.filter((r) => r.state === 'running' && !r.copies.length && asked.has(r.id)).map((r) => {
            const entry = live.get(r.id);
            return [r.id, { ...asked.get(r.id), ...(entry ? { heldSince: entry.heldSince, heldMs: entry.heldMs } : {}) }];
          }));
          const text = `{"runs":${JSON.stringify(recent)},"answers":{${kept}},"waiting":${JSON.stringify(waiting)}}\n`;
          await fs.promises.mkdir(path.dirname(runsFile), { recursive: true });
          await fs.promises.writeFile(`${runsFile}.tmp`, text, 'utf8');
          await fs.promises.rename(`${runsFile}.tmp`, runsFile);
          unsavedWhy = null;
        } catch (e) {
          unsavedWhy = errorText(e);
          activity.event({ type: 'run-playtest', message: `could not save ${PLAYTESTS_SCRIPTED_RUNS_FILE}: ${errorText(e)}` });
        }
      } while (saveAgain);
    })().finally(() => { saving = null; });
    return saving;
  };
  /**
   * PLAYTESTS_SCRIPTED_IDEMPOTENCY_KEYS: what a keyed run's answer adds while the runs are not on disk: a resend after a
   * restart would not find it. @param {TestRun} run
   */
  const notSaved = (run) => (run.idempotencyKey && unsavedWhy ? { not_saved: fill(PLAYTESTS_SCRIPTED_KEY_NOT_SAVED_TEXT, { why: unsavedWhy }) } : {});
  /** The write in flight, if any (stop() waits for it: the last state reaches the file). */
  const flushRuns = () => saving ?? Promise.resolve();

  // Each recent run's whole answer, one file per run (PLAYTESTS_SCRIPTED_ANSWERS_SUBDIR): the compact answer names it.
  const answersDir = ctx.dataDir ? path.join(ctx.dataDir, PLAYTESTS_SCRIPTED_ANSWERS_SUBDIR) : null;
  /** @param {string} id */
  const fullAnswerPath = (id) => (answersDir ? path.join(answersDir, `${id.replace(/[^A-Za-z0-9_-]+/g, '')}.json`) : null); // not-a-rule: file-name pattern
  /**
   * Writes a run's whole answer (done before the run answers, so the file it names is there), then removes in the
   * background those of runs no longer recent; never throws. @param {string} id @param {Record<string, *>} value
   */
  /** run id → its whole answer's write still in progress; an answer naming full_answer waits for it. @type {Map<string, Promise<void>>} */
  const answerWrites = new Map();
  /** @param {string} id */
  const answerWritten = (id) => answerWrites.get(id) ?? Promise.resolve();
  const writeFullAnswer = async (id, value) => {
    const file = fullAnswerPath(id);
    const dir = answersDir;
    if (!file || !dir) return;
    try {
      await fs.promises.mkdir(dir, { recursive: true });
      // Written beside it, then renamed: whoever reads full_answer finds the whole file or none.
      await fs.promises.writeFile(`${file}.part`, `${JSON.stringify(value, null, 1)}\n`, 'utf8');
      await fs.promises.rename(`${file}.part`, file);
    } catch (e) {
      activity.event({ type: 'run-playtest', message: `could not save ${id}'s whole answer in ${PLAYTESTS_SCRIPTED_ANSWERS_SUBDIR}: ${errorText(e)}` });
      return;
    }
    const keep = new Set(recent.map((r) => path.basename(/** @type {string} */ (fullAnswerPath(r.id)))));
    void (async () => {
      for (const name of await fs.promises.readdir(dir)) {
        if (name.endsWith('.json') && !keep.has(name)) await fs.promises.rm(path.join(dir, name), { force: true });
      }
    })().catch(() => { /* removed at the next run's end */ });
  };
  /** playtests.scripted.answerChars: about how long a compact answer may be. */
  const answerChars = () => Math.max(1, Number(ctx.rules.get('playtests.scripted.answerChars')) || 1);
  /**
   * A finished run's answer as the agent reads it: compact, with its verdict (answer.js), isError only when untested.
   * full_answer is named only when that file is there.
   * @param {TestRun} run @param {Record<string, *>} value its whole answer
   * @returns {{value: Record<string, *>, isError: boolean}}
   */
  const finishedAnswer = (run, value) => {
    const file = fullAnswerPath(run.id);
    const compact = compactAnswer(value, { run: run.id, budget: answerChars(), verbose: value.verbose === true, fullAnswer: file && fs.existsSync(file) ? made(file) : null });
    return { value: { ...compact, ...notSaved(run) }, isError: verdictIsError(compact.verdict) };
  };
  let cutOff = false;
  /** What names each game's frozen code in a run. @param {string} run @param {string[]} projects */
  const partsOf = (run, projects) => (projects.length === 1 ? [run] : projects.map((p) => `${run}-${p}`));
  if (runsFile) {
    const { data: saved, error } = readStore(runsFile, (s) => Array.isArray(s.runs));
    runsLoadError = error;
    if (error) activity.event({ type: 'run-playtest', message: error.message, serious: error.serious });
    if (saved) {
      for (const r of saved.runs.slice(0, PLAYTESTS_SCRIPTED_RECENT_RUNS)) {
        if (!r?.id) continue;
        const was = r.state === 'running' && !r.copies?.length ? saved.waiting?.[r.id] : null;
        if (isKeptFormat(was?.format)) {
          // It had no copy yet: it goes on (start()), and its code is not swept meanwhile.
          resumes.unshift({ record: r, was });
          asked.set(r.id, was);
          for (const part of partsOf(r.id, was.projects)) sources().keep(part);
        } else if (r.state === 'running') {
          // Still going when the gateway stopped: its copies were closed with it, and no test result of it was kept.
          r.state = 'untested';
          r.finishedAt = bootAt;
          answers.set(r.id, { ok: false, fault: 'gateway', error: was ? fill(PLAYTESTS_SCRIPTED_KEPT_CODE_LOST_TEXT, { why: 'it was written by another version of the gateway' }) : `This run was cut off: the gateway restarted at ${bootAt} while it ran. Re-run it.` });
          cutOff = true;
        } else if (saved.answers?.[r.id]) answers.set(r.id, saved.answers[r.id]);
        recent.push(r);
      }
    }
  }
  // Saved as they ended now: the file never says one is still running, and the next restart gives it no new end.
  if (cutOff) void saveRuns();

  /**
   * open_test_copy's harness option: writes the game's PlayTest harness and its unit modules and suites from the repo
   * on disk into an open copy, as run_playtest does (an existing Runner is replaced), so a hand-driven playtest has the
   * Runner too. Never throws: the answer says what went in or why not.
   * @param {string} projectRef @param {string} target @param {string|null} [from] the folder of a ref's code @param {string|null} [note]
   * @returns {Promise<{ok: true, units: number, suites: string[], note: string}|{ok: false, error: string}>}
   */
  async function injectHarness(projectRef, target, from = null, note = null) {
    const found = deps.projects?.find(projectRef);
    if (!found || !('project' in found)) return { ok: false, error: found && 'error' in found ? found.error : `No Rojo project '${projectRef}'.` };
    const project = found.project;
    const on = hostOf(project);
    if (on && !from) {
      // Its tests are on another PC: the whole of its code is taken from there as it is now, for these files of it.
      const frozen = await sources().freeze({ id: `copy_${crypto.randomUUID()}`, project, on, first: true, askedFrom: elsewhere(on) });
      try { return await injectHarness(projectRef, target, frozen.repoDir, `The harness and tests were written in from '${on}'; the game code is the copy's.`); } finally { await frozen.drop(); }
    }
    const repoDir = from ?? path.dirname(project.projectPath);
    const tests = discoverTests(repoDir, files);
    if (!hasHarness(tests)) return { ok: false, error: `${project.name} has no PlayTest harness with a ${RUNNER_MODULE} (looked for PlayTest/${SERVER_MODULE}.lua, ${CLIENT_MODULE}.lua and ${RUNNER_MODULE}.lua under ${repoDir}/src).` };
    try {
      const injected = await writeTests(target, tests);
      if (injected.isError || !/^OK /.test(injected.text)) return { ok: false, error: `writing the harness into the copy failed: ${injected.text.slice(0, PLAYTESTS_SCRIPTED_INJECT_FAILURE_CHARS)}` };
    } catch (e) {
      return { ok: false, error: `writing the harness into the copy failed: ${e instanceof Error ? e.message : e}` };
    }
    activity.event({ type: 'run-playtest', machine: machineOf(target), studio: target, message: `wrote ${project.name}'s PlayTest harness and tests into ${target} (open_test_copy harness: true)` });
    return { ok: true, units: unitModules(tests).length, suites: suiteNames(tests), note: note ? note : from ? 'The harness and tests are those of the ref.' : "The harness and tests were written in from disk; the game code is the copy's (the saved place)." };
  }

  /**
   * A project's code at a git ref, frozen and served for one test copy (open_test_copy and sync_test_copy ref). Throws,
   * saying why, when there is no such code; whoever asked closes it once the copy has it.
   * @param {string} projectRef @param {{ref: string, linkedRefs: Record<string, string>}} at
   * @returns {Promise<{id: string, ready: () => Promise<unknown>, repoDir: string, code: import('./sources.js').CodeInfo, close: () => Promise<void>}>}
   */
  async function codeAt(projectRef, { ref, linkedRefs }) {
    const found = need('projects').find(projectRef);
    if ('error' in found) throw Object.assign(new Error(found.error), { fault: 'yours' });
    const { project } = found;
    const id = `copy_${crypto.randomUUID()}`;
    const on = hostOf(project);
    const frozen = await sources().freeze({ id, project, on, first: true, askedFrom: elsewhere(on), ref, linkedRefs });
    try {
      if (!frozen.mapsFiles) throw Object.assign(new Error(`${project.name}'s project file maps no files at ${ref}, so there is no code to put in a copy`), { fault: 'yours' });
      const served = /** @type {import('../rojo/exports.js').Served} */ (need('exports').open({
        id, from: { id: project.id, name: project.name, folderPath: on ? frozen.repoDir : path.dirname(project.projectPath) }, projectFile: frozen.projectFile, placeIds: frozen.placeIds, marker: frozen.marker,
      }));
      return {
        id, repoDir: frozen.repoDir, code: frozen.code, ready: async () => { await Promise.all([served.use(), frozen.whole]); },
        close: async () => { await served.close(); await frozen.drop(); },
      };
    } catch (e) { await frozen.drop(); throw e; }
  }

  /**
   * A running run's state for its caller: queued, opening or running, what each copy is doing, and how to collect it.
   * @param {TestRun} run @returns {Record<string, *>}
   */
  function stateAnswer(run) {
    const entry = live.get(run.id);
    const going = (entry?.groups ?? []).filter((g) => g.phase !== 'done');
    const state = going.some((g) => g.phase === 'running') ? 'running' : going.length && going.every((g) => g.phase === 'queued') ? 'queued' : 'opening';
    const doing = going.length ? [...new Set(going.map((g) => g.doing).filter(Boolean))].join('; ') : entry?.doing ?? '';
    // The front-most of its copies still in line: its place and about how long until it gets a copy.
    const places = going.map(positionOf).filter((p) => p !== null);
    const position = places.length ? Math.min(...places) : null;
    const front = going.find((g) => position !== null && positionOf(g) === position);
    const wait = front ? estimateSeconds(front) : null;
    const soFar = (entry?.groups ?? []).reduce((t, g) => (g.tally ? addCounts(t, g.tally) : t), countCases([]));
    return {
      ok: true, run: run.id, state, project: run.project, startedAt: run.startedAt,
      ...(doing ? { doing } : {}), ...(position !== null ? { queue: { position, ...(wait !== null ? { estimatedWaitSeconds: wait } : {}) } } : {}), copies: run.copies,
      ...(Object.values(soFar).some(Boolean) ? { soFar } : {}),
      ...(run.report ? { report: run.report } : {}),
      ...notSaved(run),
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
    if (a.queue) parts.push(`${a.queue.position === 1 ? 'next in line' : `${a.queue.position - 1} ahead in line`}${a.queue.estimatedWaitSeconds === undefined ? '' : `, about ${Math.max(1, Math.round((a.queue.estimatedWaitSeconds * SECOND) / MINUTE))} min`}`);
    if (a.doing) parts.push(a.doing);
    if (a.soFar) parts.push(`so far ${a.soFar.passed} passed, ${a.soFar.failed} failed${a.soFar.skipped ? `, ${a.soFar.skipped} skipped` : ''}${a.soFar.known_red ? `, ${a.soFar.known_red} known red` : ''}`);
    return parts.join(' | ');
  }

  /**
   * The kept runs of a project the agent names by id, name or label (or 'all'), newest first: by its id, as two projects
   * may share a name. By name alone only for a run kept without an id, or a project the gateway no longer has.
   * @param {string} query @param {RunCallCtx} callCtx @returns {TestRun[]}
   */
  const runsOf = (query, callCtx) => {
    const found = !query || query.toLowerCase() === 'all' ? null : deps.projects?.find(query, callCtx.files?.device ?? null);
    const project = found && 'project' in found ? found.project : null;
    const name = (project?.name ?? query).toLowerCase();
    return recent.filter((r) => (project && r.projectId ? r.projectId === project.id : r.project.toLowerCase() === name));
  };
  /** Whether runs of more than one project answer to query (a shared name): 'last' of it could be either's. @param {TestRun[]} runs */
  const ofSeveral = (runs) => new Set(runs.map((r) => r.projectId).filter(Boolean)).size > 1;

  /**
   * A kept run by id, or 'last': the newest run of the project from this agent's session (else anyone's); none when the
   * name is more than one project's (notKept says so).
   * @param {string} which @param {string} query @param {RunCallCtx} callCtx @returns {TestRun|undefined}
   */
  function findRun(which, query, callCtx) {
    if (which !== 'last') return recent.find((r) => r.id === which);
    const mine = runsOf(query, callCtx);
    if (ofSeveral(mine)) return undefined;
    return mine.find((r) => callCtx.session && sessions.get(r.id) === callCtx.session) ?? mine[0];
  }

  /** The answer for a run that is not kept (refused: nothing to read). @param {string} which @param {string} query @param {RunCallCtx} callCtx */
  function notKept(which, query, callCtx) {
    const runs = query ? runsOf(query, callCtx) : [];
    const known = runs.map((r) => `${r.id} (${r.state}, started ${r.startedAt})`);
    const error = which === 'last' && !query
      ? "run 'last' needs project: the game whose newest run you want."
      : which === 'last' && ofSeveral(runs)
      ? `More than one project is named '${query}': name the run instead, or give the project's id. Its runs: ${runs.map((r) => `${r.id} (project ${r.projectId ?? 'not kept'}, ${r.state}, started ${r.startedAt})`).join('; ')}.`
      : `No run_playtest ${which === 'last' ? `of ${query}` : which} is kept: it ran before the gateway restarted at ${bootAt}, or it is older than the last ${PLAYTESTS_SCRIPTED_RECENT_RUNS} runs. Re-run it.${known.length ? ` Recent runs: ${known.join('; ')}.` : ''}`;
    return refusedAnswer(error);
  }

  /** @param {Project} project */
  const offLimitsPlace = (project, asked = null) => bannedPlace(project, asked == null ? {} : { place_file: asked }, ctx.rules.get('playtests.placesAgentsCantPlaytest'));

  /** Why a project may not be tested (playtests.placesAgentsCantPlaytest), put down as a Decision, or null. @param {Project} project @returns {string|null} */
  function placeOffLimits(project, asked = null) {
    const place = offLimitsPlace(project, asked);
    if (!place) return null;
    return activity.decide({ rule: 'playtests.placesAgentsCantPlaytest', action: 'refuse', summary: `Refused run_playtest of ${project.name}: place ${place} is on the Places agents can't playtest list`, detail: { place, project: project.id } }).forAgent();
  }

  /** D1: a call that started nothing (a bad argument, an unknown run): verdict refused, the caller's to fix. @param {string} error @param {Record<string, *>} [extra] */
  const refusedAnswer = (error, extra = {}) => ({ value: { ok: false, verdict: 'refused', fault: 'yours', ...extra, error }, isError: true });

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
    const run = findRun(which, query, callCtx);
    if (!run) return notKept(which, query, callCtx);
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
      let tell = () => {};
      const told = new Promise((/** @type {(v: void) => void} */ resolve) => { tell = resolve; });
      entry.collects.add(tell);
      try { await waitAtMost(Promise.race([entry.done, told]), waitSeconds * SECOND, callCtx.signal); } finally {
        entry.collects.delete(tell); waitingNow = false; if (timer) clearInterval(timer); if (sink) entry.sinks.delete(sink); }
    }
    if (run.state === 'running') return { value: stateAnswer(run), isError: false };
    await answerWritten(run.id);
    // D1: a run whose tests failed is an answer, not an error; only an untested one is.
    return finishedAnswer(run, wholeAnswer(run));
  }

  /** A finished run's whole answer (kept, else what its record says). @param {TestRun} run @returns {Record<string, *>} */
  const wholeAnswer = (run) => {
    const kept = answers.get(run.id);
    if (kept) return kept;
    const failures = run.games.flatMap((g) => g.failures ?? []);
    const of = (/** @type {'passed'|'skipped'|'known_red'} */ what) => run.games.reduce((n, g) => n + (g.units?.[what] ?? 0) + (g.suites?.[what] ?? 0), 0);
    const passed = of('passed');
    const error = run.games.map((g) => g.error ?? g.untested).filter(Boolean).join('; ');
    const refused = run.games.flatMap((g) => g.assets_refused ?? []);
    return {
      ok: run.state === 'passed', games: run.games, ...(refused.length ? { assets_refused: refused } : {}),
      ...(passed + failures.length ? { suites: { passed, failed: failures.length, skipped: of('skipped'), known_red: of('known_red'), ...(failures.length ? { failures: failures.map((line) => ({ line })) } : {}) } } : {}),
      ...(error || (run.state !== 'passed' && !failures.length) ? { error: error || run.state } : {}),
    };
  };

  /**
   * playtest_result {run, from}: the lines of a finished run's answer from `from` on (the compact answer's more.from),
   * as many as fit playtests.scripted.answerChars. A run still going answers its state.
   * @param {string} which a run id, or 'last' @param {string} query its project (for 'last') @param {number} from @param {RunCallCtx} callCtx
   * @returns {{value: Record<string, *>, isError: boolean}}
   */
  function pageOf(which, query, from, callCtx) {
    const run = findRun(which, query, callCtx);
    if (!run) return notKept(which, query, callCtx);
    if (run.state === 'running') return { value: stateAnswer(run), isError: false };
    const value = wholeAnswer(run);
    const page = pageAnswer(value, { run: run.id, from, budget: answerChars(), verbose: value.verbose === true });
    return { value: page, isError: verdictIsError(page.verdict) };
  }
  /**
   * cancel: ends a run for the agent session that started it (PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY). Its shares still in
   * line leave it now; a copy it is using has Play stopped (and a multi-client test's Studios ended) and closes. Each
   * share stops at its next step, and the run answers PLAYTESTS_SCRIPTED_CANCEL_TEXT to whoever collects it.
   * @param {string} id @param {RunCallCtx} callCtx @returns {{value: Record<string, *>, isError: boolean}}
   */
  function cancelRun(id, callCtx) {
    const run = recent.find((r) => r.id === id);
    if (!run) return refusedAnswer(`No run_playtest ${id} is kept: it ran before the gateway restarted at ${bootAt}, or it is older than the last ${PLAYTESTS_SCRIPTED_RECENT_RUNS} runs.`);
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
      return refusedAnswer(`Only the session that started ${id} may cancel it.`, { run: id });
    }
    const entry = live.get(id);
    if (run.state !== 'running' || !entry) return refusedAnswer(`${id} already ended (${run.state}).`, { run: id, state: run.state });
    cancelled.add(id);
    // Its shares still waiting for a slot leave the line; those waiting for room or their launch turn end at their next look.
    let dropped = 0;
    for (const w of [...slotQueue]) {
      if (!entry.groups.includes(w.group)) continue;
      slotQueue.splice(slotQueue.indexOf(w), 1);
      w.reject(new Error(PLAYTESTS_SCRIPTED_CANCEL_TEXT));
      dropped += 1;
    }
    for (const tell of onCancel.get(id) ?? []) tell();
    deps.testCopies?.copies?.wakeWaiters?.();
    const opening = entry.groups.some((/** @type {Group} */ g) => g.phase === 'opening');
    // The copies it is using: taken from the run now (it closes none of them again), Play stopped, then closed.
    const targets = run.copies.filter((t) => openCopies.has(t));
    for (const t of targets) openCopies.delete(t);
    const why = byOwner ? 'its run was cancelled by the session that started it' : 'its run was cancelled by another session: the one that started it has ended';
    activity.decide({
      constant: 'playtests.PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY', action: targets.length ? 'close' : 'other',
      summary: targets.length
        ? `${run.label} (${id}) cancelled by ${byOwner ? 'the session that started it' : 'another session (the one that started it has ended)'}: Play stops and ${targets.join(', ')} ${targets.length === 1 ? 'closes' : 'close'}${dropped ? `; ${dropped} of its copies still in line left it` : ''}`
        : `${run.label} (${id}) cancelled by ${byOwner ? 'the session that started it' : 'another session (the one that started it has ended)'}: ${opening ? 'its copy was still opening, and closes once it is open' : 'it left the line before it had a copy'}`,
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
    return { value: { ok: true, run: id, cancelled: targets.length ? 'running' : opening ? 'opening' : 'queued', ...(targets.length ? { closing: targets } : {}), next: `It ends at its next step; playtest_result {run: '${id}'} gives its answer.` }, isError: false };
  }

  /** A passing game's part on one line: "3/3, 1 skipped, 0 known red". @param {Record<string, *>|undefined} part */
  const passedText = (part) => (part ? `${part.passed}/${part.passed + part.failed}, ${part.skipped} skipped, ${part.known_red} known red` : null);

  /** @param {Record<string, *>} r @returns {RunGame} */
  const gameOf = (r) => ({
    project: String(r.project?.name ?? r.project ?? ''), ok: Boolean(r.ok), ...(r.untested ? { untested: String(r.untested) } : {}),
    units: r.units ? { passed: r.units.passed, failed: r.units.failed, skipped: r.units.skipped, known_red: r.units.known_red } : null,
    suites: r.suites ? { passed: r.suites.passed, failed: r.suites.failed, skipped: r.suites.skipped, known_red: r.suites.known_red } : null,
    failures: [...(r.units?.failures ?? []), ...(r.suites?.failures ?? [])].map((f) => f.line),
    ...(r.error ? { error: String(r.error) } : {}),
    ...(r.asset_warning ? { asset_warning: String(r.asset_warning) } : {}),
    ...(r.assets_refused?.length ? { assets_refused: r.assets_refused } : {}),
    ...(r.account_warning ? { account_warning: String(r.account_warning) } : {}),
  });


  /** The arguments that pick what a run does, as one digest (PLAYTESTS_SCRIPTED_IDEMPOTENCY_KEYS); how it is waited for is left out. @param {Record<string, *>} args */
  const argsDigest = (args) => {
    const skip = new Set(['intent', 'async', 'wait_seconds', 'idempotency_key', 'result_of', 'cancel']);
    /** @param {*} v @returns {*} */
    const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
    const picked = Object.fromEntries(Object.entries(args).filter(([k, v]) => !skip.has(k) && v !== undefined));
    return crypto.createHash('sha256').update(JSON.stringify(sorted(picked))).digest('hex');
  };

  /** What toolRun and foldersOf add to a run's arguments. */
  const OWN_NOTES = new Set(['place_as', 'code_on', 'in_repo', 'staged_as', 'staged_inside', 'asked_from']);

  /**
   * Where source_dir and staged_dir are, and how the run takes them (docs/EVERY-PC.md): on the PC of the project, as on the hub;
   * with a project of the hub and a folder on the caller's own PC, source_dir is read by the app there, as a checkout of the same
   * repo, and staged_dir is copied here.
   * @param {Project} project @param {{source: string|null, staged: string|null}} given @param {RunCallCtx} callCtx
   * @returns {Promise<{refused: string}|{source_dir: string|null, staged_dir: string|null, code_on?: string, in_repo?: {file: string, origin: string}, staged_as?: string, staged_inside?: boolean}>}
   */
  async function foldersOf(project, { source, staged }, callCtx) {
    const host = hostOf(project);
    const caller = callCtx.files;
    /** @type {{source_dir: string|null, staged_dir: string|null, code_on?: string, in_repo?: {file: string, origin: string}, staged_as?: string, staged_inside?: boolean}} */
    const out = { source_dir: source, staged_dir: staged, ...(host ? { code_on: host } : {}) };
    for (const [argument, given] of /** @type {[('source_dir'|'staged_dir'), string|null][]} */ ([['source_dir', source], ['staged_dir', staged]])) {
      if (given === null) continue;
      const at = caller?.where(given, { inPlace: true }) ?? { machine: null, path: given };
      out[argument] = at.path;
      if (at.machine === host) continue;
      if (!caller || host || !at.machine) return { refused: fill(DEVICES_CODE_TWO_PCS_TEXT, { argument, path: at.path, machine: at.machine ?? router?.hub?.(), project: project.name, host: host ?? router?.hub?.() }) };
      const folder = await caller.stat(at, { within: /** @type {string[]} */ (ctx.rules.get('transfer.insert.allowedFolders')) });
      if (folder.kind !== 'folder') return { refused: `${argument} ${at.path} is not a folder` };
      if (argument === 'source_dir') {
        try { Object.assign(out, { code_on: at.machine, in_repo: await sources().whereIs(project.projectPath) }); } catch (e) { return { refused: errorText(e) }; }
      } else Object.assign(out, { staged_dir: await caller.copy(at), staged_as: at.path, staged_inside: folder.inside === true });
    }
    return out;
  }

  /**
   * @param {Record<string, *>} args @param {RunCallCtx} callCtx
   * @returns {Promise<{value: Record<string, *>, isError: boolean}>}
   */
  async function toolRun(args, callCtx) {
    // What the gateway itself notes about a call's paths is never the caller's to say.
    const given = /** @type {Record<string, *>} */ (Object.fromEntries(Object.entries(args).filter(([name]) => !OWN_NOTES.has(name))));
    // place_file of an agent on another PC is a copy here: the run says the file as that agent wrote it.
    const placeAs = given.place_file == null ? null : givenPath(String(given.place_file).trim());
    args = placeAs === null || placeAs === String(given.place_file).trim() ? given : { ...given, place_as: placeAs };
    if (callCtx.files?.device) args = { ...args, asked_from: callCtx.files.device };
    const query = String(args.project ?? '').trim();
    if (!query) return refusedAnswer("Name the project (see rojo_projects), or 'all'.");
    if (typeof args.cancel === 'string' && args.cancel.trim()) return cancelRun(args.cancel.trim(), callCtx);
    if (typeof args.result_of === 'string' && args.result_of.trim()) {
      const asked = args.wait_seconds == null ? collectWaitSeconds() : Number(args.wait_seconds);
      if (!Number.isFinite(asked) || asked < 0) return refusedAnswer(`wait_seconds is 0 to ${PLAYTESTS_SCRIPTED_RESULT_OF_WAIT_SECONDS}.`);
      return resultOf(args.result_of.trim(), query, callCtx, Math.min(asked, PLAYTESTS_SCRIPTED_RESULT_OF_WAIT_SECONDS));
    }
    const background = typeof args.async === 'boolean' ? args.async : PLAYTESTS_SCRIPTED_ASYNC_DEFAULT;
    // PLAYTESTS_SCRIPTED_IDEMPOTENCY_KEYS: a call sent again with its key gets the run it started, never a second one.
    // Another PC may be asked about the project before startRun has recorded the key: a second call with it waits for that.
    const key = PLAYTESTS_SCRIPTED_IDEMPOTENCY_KEYS && typeof args.idempotency_key === 'string' ? args.idempotency_key.trim() : '';
    if (key && runsLoadError) return refusedAnswer(runsLoadError.message);
    // The PC the caller runs on: a name of a project, and a folder, are meant there first.
    const near = callCtx.files?.device ?? null;
    // Each call brings its own copy of a place file: the same file is known by its path there.
    const digest = key ? argsDigest({ ...args, ...(near ? { near } : {}), ...(args.place_as ? { place_file: null } : {}) }) : '';
    while (key && starting.has(key)) await starting.get(key);
    const same = key ? recent.find((r) => r.idempotencyKey === key) : undefined;
    if (same) {
      if (same.argsDigest !== digest) return refusedAnswer(fill(PLAYTESTS_SCRIPTED_IDEMPOTENCY_KEYS_TEXT, { key, run: same.id }), { run: same.id });
      const going = live.get(same.id);
      if (same.state === 'running' && going) {
        if (!background) { const out = await endOf(same, going, callCtx); return { ...out, value: { ...out.value, resent: true } }; }
        return { value: { ...stateAnswer(same), resent: true }, isError: false };
      }
      await answerWritten(same.id);
      const out = finishedAnswer(same, wholeAnswer(same));
      return { ...out, value: { ...out.value, resent: true } };
    }
    /** Called once the run is recorded, or the call refused. @type {() => void} */
    let recorded = () => {};
    if (key) {
      /** @type {Promise<unknown>} */
      const mine = new Promise((resolve) => { recorded = () => { if (starting.get(key) === mine) starting.delete(key); resolve(undefined); }; });
      starting.set(key, mine);
    }
    try { return await begin(args, callCtx, { query, near, background, idem: key ? { key, digest } : null, recorded }); } finally { recorded(); }
  }

  /** The calls with an idempotency_key whose run is not recorded yet. @type {Map<string, Promise<unknown>>} */
  const starting = new Map();

  /**
   * Checks what a new run was asked, and starts it.
   * @param {Record<string, *>} args @param {RunCallCtx} callCtx
   * @param {{query: string, near: string|null, background: boolean, idem: {key: string, digest: string}|null, recorded: () => void}} o
   * @returns {Promise<{value: Record<string, *>, isError: boolean}>}
   */
  async function begin(args, callCtx, { query, near, background, idem, recorded }) {
    /** @type {Project[]} */
    let projects;
    if (query.toLowerCase() === 'all') {
      const all = allProjects(near);
      projects = all.projects;
      const notTested = [...all.leftOut, ...all.elsewhere];
      if (notTested.length && !projects.length) return refusedAnswer(notTested.join(' '));
      if (all.elsewhere.length) args = { ...args, elsewhere: all.elsewhere };
      if (all.leftOut.length) args = { ...args, leftOut: all.leftOut };
    } else {
      const found = need('projects').find(query, near);
      if ('error' in found) return refusedAnswer(found.error);
      const offLimits = placeOffLimits(found.project, args.place_file);
      if (offLimits) return refusedAnswer(offLimits);
      projects = [found.project];
    }
    // place_file, or the one the project names (placeFile.js): looked at again as the run takes it.
    if (args.place_file != null && query.toLowerCase() === 'all') return refusedAnswer("place_file is one game's place: run one project, not 'all'.");
    /** What is beside the project file of a project on another PC. @type {Awaited<ReturnType<import('./codeThere.js').CodeThere['game']>>|null} */
    let beside = null;
    if (query.toLowerCase() !== 'all') {
      const host = hostOf(projects[0]);
      try { if (host && there) beside = await there.game(host, projects[0].projectPath); } catch (e) { return refusedAnswer(errorText(e)); }
      const local = host && args.place_file == null ? beside?.place ?? null : placeFileFor({ project: projects[0], asked: args.place_file, files, others: need('projects').list?.() ?? [] });
      if (local && 'error' in local) return refusedAnswer(local.error);
      const offLimits = host && local ? placeOffLimits(projects[0], local.file) : null;
      if (offLimits) return refusedAnswer(offLimits);
    }
    // ref: which commits (gitRefs.js). Whether they are there is found as the run starts.
    const at = refArgs(args);
    if (at && 'error' in at) return refusedAnswer(at.error);
    if (at) {
      if (args.change != null || args.source_dir != null || args.staged_dir != null) return refusedAnswer('ref is tested from its commits alone: give it without change, source_dir and staged_dir.');
      if (query.toLowerCase() === 'all') return refusedAnswer("ref names one game's code: run one project, not 'all'.");
      args = { ...args, ref: at.ref, linked_refs: at.linkedRefs };
    }
    // change, source_dir and staged_dir: which code (sources.js). Everything else about them is read as the run starts.
    if (args.change != null || args.source_dir != null || args.staged_dir != null) {
      if (args.change != null && args.source_dir != null) return refusedAnswer('Give change or source_dir, not both.');
      if (args.staged_dir != null && args.source_dir != null) return refusedAnswer('Give staged_dir or source_dir, not both: staged_dir goes on top of the newest main.');
      if (query.toLowerCase() === 'all') return refusedAnswer("change, source_dir and staged_dir name one game's code: run one project, not 'all'.");
      const change = args.change == null ? null : [args.change].flat().map((/** @type {*} */ p) => String(p).trim());
      if (change && (!change.length || change.some((/** @type {string} */ p) => !p))) return refusedAnswer('change lists the files this run is about, e.g. ["src/Server/Round.luau"].');
      const from = args.source_dir == null ? null : String(args.source_dir).trim();
      if (from === '') return refusedAnswer('source_dir is empty.');
      const staged = args.staged_dir == null ? null : String(args.staged_dir).trim();
      const where = await foldersOf(projects[0], { source: from, staged }, callCtx);
      if ('refused' in where) return refusedAnswer(where.refused);
      if (where.staged_dir !== null && !where.code_on) {
        if (!path.isAbsolute(where.staged_dir)) return refusedAnswer('staged_dir is the full path of a folder.');
        if (!files.exists(path.join(where.staged_dir, PLAYTESTS_SCRIPTED_STAGED_LIST))) return refusedAnswer(fill(PLAYTESTS_SCRIPTED_STAGED_NO_LIST_TEXT, { folder: staged, list: PLAYTESTS_SCRIPTED_STAGED_LIST }));
      }
      args = { ...args, change, ...where };
    }
    // place (PLAYTESTS_SCRIPTED_GAME_FILE): which of the game's places every suite plays as.
    const playsAs = parsePlace(args.place);
    if ('error' in playsAs) return refusedAnswer(playsAs.error);
    if (playsAs.place !== undefined) {
      if (query.toLowerCase() === 'all' || projects.length !== 1) return refusedAnswer("place names one of a game's places: run one project, not 'all'.");
      args = { ...args, playsAs: playsAs.place };
    }
    /** The project folder's playtest file: overrides are then keys of the settings it names, unless overrides_module says otherwise. @type {import('./placeRows.js').GameFile|null} */
    let game = null;
    if (projects.length === 1 && query.toLowerCase() !== 'all') {
      // The run reads it again in its own frozen code; when that is the project folder, a mistake in it answers now.
      const its = !args.change && !args.source_dir && !args.staged_dir && !args.ref;
      const text = hostOf(projects[0]) ? beside?.text ?? null : files.readFile(gameFileOf(path.dirname(projects[0].projectPath)));
      try { game = text === null ? null : readGameFile(text); } catch (e) { if (its) return refusedAnswer(errorText(e)); }
      if (its && !game && playsAs.place != null) return refusedAnswer(fill(PLAYTESTS_SCRIPTED_PLACE_NEEDS_FILE_TEXT, { file: PLAYTESTS_SCRIPTED_GAME_FILE }));
    }
    // overrides (PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY): checked and found now, so a bad one answers before any copy opens.
    // No module named: the game file's settings, else the one this project's newest tested run with overrides named.
    if (args.overrides != null && args.overrides_module == null && projects.length === 1) {
      const module = game?.settings ?? runsOf(projects[0].id, callCtx).filter((r) => r.overridesModule && (r.state === 'passed' || r.state === 'failed')).sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0]?.overridesModule;
      if (module) args = { ...args, overrides_module: module };
    }
    const asked = parseOverrides(args.overrides, args.overrides_module);
    if (asked && 'error' in asked) return refusedAnswer(asked.error);
    if (asked) {
      if (query.toLowerCase() === 'all' || projects.length !== 1) return refusedAnswer("overrides name one game's settings: run one project, not 'all'.");
      // The run finds it in its own frozen code; when that is the project folder, a wrong path answers now.
      const where = args.change || args.source_dir || args.staged_dir || args.ref || hostOf(projects[0]) ? null : resolveModule(projects[0].projectPath, String(args.overrides_module), files);
      if (where && 'error' in where) return refusedAnswer(where.error);
      const settingsAt = game && where ? resolveModule(projects[0].projectPath, game.settings, files) : null;
      // The game's own words on a key no run may pass, before anything is frozen or opened.
      const refused = game && where && settingsAt && 'path' in settingsAt && settingsAt.path.join('.') === where.path.join('.') ? refusedOverride(game, asked.overrides) : null;
      if (refused) return refusedAnswer(refused);
      args = { ...args, overridePlan: { module: String(args.overrides_module).trim(), path: [], overrides: asked.overrides } };
    }
    // network (PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE): checked now, so a bad value answers before any copy opens.
    if (args.network !== undefined && args.network !== null) {
      const lagAsked = parseNetwork(args.network);
      if ('error' in lagAsked) return refusedAnswer(lagAsked.error);
      args = { ...args, networkLag: lagAsked.lag };
    }
    /** @type {() => void} */
    let placed = () => {};
    const isPlaced = new Promise((resolve) => { placed = () => resolve(undefined); });
    const { record, entry } = startRun(projects, args, callCtx, placed, idem);
    recorded();
    if (!background) return endOf(record, entry, callCtx);
    // In the background: answer once a copy is queued or opening (a run that ends before, such as one with no tests, answers whole).
    await Promise.race([entry.done, isPlaced]);
    if (entry.finished) return entry.done;
    entry.detached = true;
    if (callCtx.progress) entry.sinks.delete(callCtx.progress);
    return { value: stateAnswer(record), isError: false };
  }

  /**
   * What a run_playtest call that waits for its run answers: the run's end, or its state once it waits for an update
   * (which waits for this call), so its agent collects it later.
   * @param {TestRun} record @param {Live} entry @param {RunCallCtx} callCtx
   */
  async function endOf(record, entry, callCtx) {
    let tell = () => {};
    const told = new Promise((/** @type {(v: null) => void} */ resolve) => { tell = () => resolve(null); });
    entry.calls.add(tell);
    noteHeld();
    const out = await Promise.race([entry.done, told]);
    entry.calls.delete(tell);
    if (out) return out;
    entry.detached = true;
    if (callCtx.progress) entry.sinks.delete(callCtx.progress);
    return { value: stateAnswer(record), isError: false };
  }

  /** Goes on with a run that had no copy yet when the gateway stopped. @param {{record: TestRun, was: Asked}} o */
  function resume({ record, was }) {
    const found = was.projects.map((id) => need('projects').find(id));
    const missing = found.findIndex((f) => !f || 'error' in f);
    const idem = record.idempotencyKey ? { key: record.idempotencyKey, digest: record.argsDigest ?? '' } : null;
    if (missing >= 0) {
      record.state = 'untested';
      record.finishedAt = new Date(now()).toISOString();
      answers.set(record.id, { ok: false, fault: 'gateway', error: fill(PLAYTESTS_SCRIPTED_KEPT_CODE_LOST_TEXT, { why: `its project ${was.projects[missing]} is no longer in the gateway` }) });
      void saveRuns();
      return;
    }
    const { entry } = startRun(found.map((f) => /** @type {{project: Project}} */ (f).project), was.args, { ...(record.intent ? { intent: record.intent } : {}), ...(was.session ? { session: was.session } : {}), ...(was.rawArgs ? { rawArgs: was.rawArgs } : {}) }, () => {}, idem, { record, was });
    entry.detached = true;
  }

  /**
   * Starts a run; it goes on to the end whoever waits for it.
   * @param {Project[]} projects @param {Record<string, *>} args @param {RunCallCtx} callCtx @param {() => void} placed
   * @param {{key: string, digest: string}|null} [idem]  its idempotency_key: saved before the run joins the line (PLAYTESTS_SCRIPTED_IDEMPOTENCY_KEYS)
   * @param {{record: TestRun, was: Asked}|null} [again]  a run going on from before a restart
   * @returns {{record: TestRun, entry: Live}}
   */
  function startRun(projects, args, callCtx, placed, idem = null, again = null) {
    const startedAt = again ? Date.parse(again.record.startedAt) : now();
    /** @type {TestRun} */
    const record = again?.record ?? {
      id: `run_${randomId()}`, label: projects.length === 1 ? fill(PLAYTESTS_SCRIPTED_RUN_LABEL, { project: projects[0].name }) : fill(PLAYTESTS_SCRIPTED_RUN_LABEL, { project: 'all' }),
      project: projects.length === 1 ? projects[0].name : 'all', ...(projects.length === 1 ? { projectId: projects[0].id } : {}), state: 'running', startedAt: new Date(startedAt).toISOString(), finishedAt: null, seconds: null,
      intent: callCtx.intent ?? null, copies: [], games: [], report: null,
      ...(args.overridePlan ? { overrides: args.overridePlan.overrides.map((/** @type {*} */ o) => ({ key: o.key, new: o.value })), overridesModule: args.overridePlan.module } : {}),
      ...(args.networkLag ? { network: { incomingReplicationLag: args.networkLag } } : {}),
      ...(idem ? { idempotencyKey: idem.key, argsDigest: idem.digest } : {}),
    };
    // The report's name is fixed now, so the run can say where it will be while it runs.
    /** Why each project of an 'all' run was left out; one put on the user's list while the run waited joins them. @type {string[]} */
    const leftOut = [...(args.leftOut ?? [])];
    const notTested = () => [...leftOut, ...(args.elsewhere ?? [])];
    const base = args.report === true ? reportBase(record.project, startedAt, record.id) : null;
    if (base) record.report = { markdown: `${base}.md`, json: `${base}.json` };
    if (!again) {
      recent.unshift(record);
      recent.splice(PLAYTESTS_SCRIPTED_RECENT_RUNS);
    }
    if (callCtx.session) sessions.set(record.id, callCtx.session);
    // Every keep-alive names the run, so an agent whose call is cut off can ask for it (result_of). The lines go to
    // whoever waits on the run now: the call that started it until it answers, then each result_of call while it waits.
    const tail = base ? ` (report: ${base}.md)` : '';
    /** @type {Live} */
    const entry = { done: /** @type {*} */ (null), finished: false, detached: false, sinks: new Set(), groups: [], doing: '', stays: () => false, calls: new Set(), collects: new Set(), heldSince: again?.was.heldSince ?? null, heldMs: again?.was.heldMs ?? 0 };
    if (callCtx.progress) entry.sinks.add(callCtx.progress);
    live.set(record.id, entry);
    asked.set(record.id, { format: args.place_file != null || [...OWN_NOTES].some((name) => args[name] !== undefined) || projects.some((p) => hostOf(p)) ? PLAYTESTS_SCRIPTED_KEPT_FORMAT : PLAYTESTS_SCRIPTED_KEPT_FORMAT_PLAIN, projects: projects.map((p) => p.id), args, ...(callCtx.session ? { session: callCtx.session } : {}), ...(callCtx.rawArgs ? { rawArgs: callCtx.rawArgs } : {}) });
    prune();
    const persisted = saveRuns();
    // Its request and every game's code are on the disk: from here the next gateway can go on with it.
    let saved = false;
    /** @type {Set<string>} */
    const parts = new Set();
    void persisted.then(() => { saved = Boolean(runsFile) && !runsLoadError && !unsavedWhy; noteHeld(); });
    // A slot whose copy has not been let in yet (it waits for room) goes back for an update.
    entry.stays = () => saved && parts.size >= projects.length && !record.copies.length && !cancelled.has(record.id) && ![...holdsNow].some((h) => h.run === record.id && h.claimed);
    const left = () => stopping && saved && !record.copies.length && !cancelled.has(record.id);
    /** @type {number|null} when its first copy opened */
    let openedAt = null;
    const progress = (/** @type {string} */ text) => {
      entry.doing = text;
      for (const sink of [...entry.sinks]) { try { sink(`${record.id}: ${text}${tail}`); } catch { /* a caller gone */ } }
    };
    progress('starting');
    /**
     * The answer an earlier run of these tests gave, or null when they have to run: nobody tested this code and place with
     * them yet, that run did not answer everything, or this call says again. One still going is waited for.
     * @param {string} what @param {string} projectId @param {Promise<*>|null} saved the hub save: the place is what it is after that
     * @param {Record<string, *>} ownCode what the answer says of this call's code: the earlier call may have had the same in another folder
     */
    const sameTests = async (what, projectId, saved, ownCode) => {
      record.tested = { what, own: Object.keys(ownCode) };
      if (args.again === true || !knowsPlace()) return null;
      const earlier = recent.slice(recent.indexOf(record) + 1).find((r) => r.tested?.what === what && r.state !== 'untested');
      if (!earlier) return null;
      const going = live.get(earlier.id);
      if (going) {
        progress(`waiting for ${earlier.id}, which runs the same tests on the same code`);
        placed();
        await unlessCancelled({ runId: record.id }, going.done);
      }
      if (cancelled.has(record.id) || (earlier.state !== 'passed' && earlier.state !== 'failed') || !earlier.tested?.place) return null;
      const { run, verdict, state, reason, fault, requeued, held_in_line, report, copies, resent, verbose, code_on, code_folder, asked_changed, code, ...answer } = wholeAnswer(earlier);
      if (answer.error || answer.assets_refused) return null;
      if ((await saved)?.status === 'failed' || await deps.testCopies?.copies?.placeHash(projectId) !== earlier.tested.place) return null;
      const own = earlier.tested.own ?? [];
      return { ...answer, code: { ...Object.fromEntries(Object.entries(code ?? {}).filter(([key]) => !own.includes(key))), ...ownCode }, repeat_of: answer.repeat_of ?? earlier.id, repeat_note: fill(PLAYTESTS_SCRIPTED_REPEAT_TEXT, { run: earlier.id, minutes: Math.round((now() - Date.parse(earlier.finishedAt ?? earlier.startedAt)) / MINUTE) }) };
    };
    /** @type {Promise<void>[]} */
    const wrapUps = [];
    const runCtx = { ...callCtx, ...(projects.length === 1 ? { sameTests } : {}), runId: record.id, turn: { askedAt: startedAt, nth: ++runCount }, progress, started: () => record.copies.length > 0, stays: () => entry.stays(), left, resumed: again !== null,
      kept: (/** @type {string} */ part) => { parts.add(part); noteHeld(); },
      going: () => { if (entry.heldSince === null) return; entry.heldMs += now() - entry.heldSince; entry.heldSince = null; },
      placed, groups: entry.groups, wrapUps };
    activity.event({ type: 'run-playtest', message: `${record.label} ${again ? 'goes on in line after the restart' : 'started'}${record.intent ? ` (${record.intent})` : ''}${record.network ? `, with ${record.network.incomingReplicationLag} s of incoming replication lag` : ''}` });
    // On the disk at once: a run that had a copy is never started again by the next gateway.
    const onOpened = (/** @type {string} */ target) => { openedAt ??= now(); record.copies.push(target); void saveRuns(); };
    const go = async () => {
      /** @type {Record<string, *>[]} */
      let results = [];
      /** @type {Record<string, *>} */
      let value;
      try {
        if (projects.length === 1) {
          const result = await runProject(projects[0], args, runCtx, onOpened, record.id);
          results = [result];
          if (base) result.report = writeReport([result], base, notTested());
          value = result;
        } else {
          results = await Promise.all(projects.map((project) => runProject(project, { ...args, copies: args.copies || maxCopies() }, runCtx, onOpened, `${record.id}-${project.id}`)
            .catch((e) => ({ project: { id: project.id, name: project.name }, ok: false, error: errorText(e) }))));
          // Its place was put on the user's list while it waited, so nothing of it ran: left out like the others, not failed.
          const nowOffLimits = new Set(results.filter((r, i) => r.error && !casesRan(r) && offLimitsPlace(projects[i])));
          for (const r of nowOffLimits) leftOut.push(`${r.project.name}: ${r.error}`);
          const allOff = nowOffLimits.size === results.length;
          results = results.filter((r) => !nowOffLimits.has(r));
          const tested = results.filter((r) => !r.untested);
          value = {
            ok: tested.every((r) => r.ok),
            seconds: round((now() - startedAt) / SECOND),
            failing: tested.filter((r) => !r.ok),
            passing: tested.filter((r) => r.ok).map((r) => ({ project: r.project.name, units: passedText(r.units), suites: passedText(r.suites), seconds: r.seconds, ...(r.asked_changed ? { asked_changed: r.asked_changed } : {}), ...(r.manual_note ? { manual_note: r.manual_note } : {}), ...(r.place_row ? { place_row: r.place_row } : {}), ...(r.other_place ? { other_place: r.other_place } : {}), ...(r.marks_not_read ? { marks_not_read: r.marks_not_read } : {}), ...(r.wire ? { wire: r.wire } : {}), ...(r.notes ? { notes: r.notes } : {}) })),
            no_tests: results.filter((r) => r.untested).map((r) => r.project.name),
            ...(allOff ? { ok: false, error: leftOut.join(' '), fault: 'yours' } : {}),
          };
          if (base) value.report = writeReport(results, base, notTested());
        }
      } catch (e) {
        value = { ok: false, error: errorText(e) };
        results = [{ project: { name: record.project }, ...value }];
        // report: true writes one even for a run that broke, so the agent finds an answer there.
        if (base) { try { value.report = writeReport(results, base, notTested()); } catch { /* the error answer still goes back */ } }
      }
      // The gateway stops and the run had no copy yet: the next one goes on with it.
      if (left()) return { value: stateAnswer(record), isError: false };
      value.run = record.id;
      if (again || entry.heldMs) {
        const takenAt = results.length === 1 ? results[0].code?.taken_at : null;
        value.held_in_line = fill(PLAYTESTS_SCRIPTED_HELD_IN_LINE_TEXT, {
          why: entry.heldMs ? fill(PLAYTESTS_SCRIPTED_HELD_UPDATE_TEXT, { seconds: Math.round(entry.heldMs / SECOND) }) : fill(PLAYTESTS_SCRIPTED_HELD_RESTART_TEXT, { time: clockOf(bootAt) }),
          code: takenAt && openedAt ? fill(PLAYTESTS_SCRIPTED_HELD_CODE_TEXT, { time: clockOf(takenAt), minutes: Math.round((openedAt - Date.parse(takenAt)) / MINUTE) }) : '',
        });
      }
      if (args.elsewhere) value.hosted_elsewhere = args.elsewhere;
      if (leftOut.length) value.left_out = leftOut;
      if (cancelled.delete(record.id)) { value.ok = false; value.cancelled = true; value.error = value.error ?? PLAYTESTS_SCRIPTED_CANCEL_TEXT; }
      if (projects.length !== 1 && results.some((r) => r.requeued)) value.requeued = results.reduce((n, r) => n + (Number(r.requeued) || 0), 0);
      if (args.verbose === true) value.verbose = true;
      // D1: passed and failed are the tests' answer; untested (it could not test) says why, whose fault and if it went back in line.
      const judged = verdictOf(value);
      delete value.fault;
      Object.assign(value, { verdict: judged.verdict, ...(judged.reason ? { reason: judged.reason } : {}), ...(judged.fault !== 'none' ? { fault: judged.fault } : {}) });
      answers.set(record.id, value);
      const written = writeFullAnswer(record.id, value);
      answerWrites.set(record.id, written);
      void written.finally(() => { if (answerWrites.get(record.id) === written) answerWrites.delete(record.id); });
      record.games = results.map(gameOf);
      record.finishedAt = new Date(now()).toISOString();
      record.seconds = round((now() - startedAt) / SECOND);
      record.report = value.report ?? null;
      if (value.overrides) record.overrides = value.overrides;
      if (record.tested) record.tested.place = typeof value.code?.place_file === 'string' ? value.code.place_file : null;
      record.state = judged.verdict === 'refused' ? 'untested' : judged.verdict;
      entry.finished = true;
      live.delete(record.id);
      // A turn the run still holds (its copy lost, Play not stopped) has no one left to end it, once its copies' Play
      // stops and closes (they run after the answer) are done.
      void Promise.allSettled(wrapUps).then(() => { try { deps.playtests?.playtests?.endTurnsOf?.('run', record.id); } catch { /* nothing left to end */ } });
      const ended = saveRuns();
      // Who starts the most tests, and of what: counted from the pipeline log, which has each copy of the run too.
      pipelineLog().record('run', {
        run: record.id, project: record.project, session: callCtx.session ? sha256(callCtx.session).slice(0, PLAYTESTS_SCRIPTED_SESSION_MARK_CHARS) : null, state: record.state, seconds: record.seconds,
        suites: args.suites ?? 'all', unit: args.unit ?? null, code: value.code?.hash ?? null, copies: record.copies.length, requeued: Number(value.requeued) || 0, repeat_of: value.repeat_of ?? null,
      });
      activity.event({ type: 'run-playtest', message: `${record.label} ${record.state} in ${record.seconds} s${judged.reason ? ` (${judged.reason.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)})` : ''}` });
      // The whole answer's file is there before the answer that names it goes out.
      await written;
      // A keyed run's end is on disk too, or its answer says it is not (notSaved).
      if (idem) await ended;
      return finishedAnswer(record, value);
    };
    // PLAYTESTS_SCRIPTED_IDEMPOTENCY_KEYS: a keyed run is on disk before it joins the line, so a resend after a restart finds
    // it. One that could not be saved still runs, and its answers say so (notSaved).
    // One going on after a restart is there already, and joins the line in its turn.
    entry.done = idem && !again ? persisted.then(go) : go();
    return { record, entry };
  }

  const tool = {
    name: 'run_playtest',
    description: `Run a game's scripted tests in your own test copy: PlayTest/${UNITS_FOLDER} in Edit mode, then PlayTest/${SUITES_FOLDER} in Play, then the copy closes. Every copy tests one frozen copy of the code, taken as the run starts, and checks it holds exactly that before anything runs: files you save later are not in it. Runs in the background: it answers with a run id. Do your other work first, then block on playtest_result {run}: it answers the moment the run ends, or after ${collectWaitSeconds()} s with the state (then call it again). Never poll it in a loop or set sleep timers. The answer's verdict: passed or failed (your tests' answer; failing lines first), untested (an error: it could not test, or a suite asked for had no passing case; with reason and fault) or refused. When every playtest machine is full it waits its turn in line, so never retry; give idempotency_key to make a resend safe. ${PLAYTESTS_SCRIPTED_DESCRIPTION_HINT}.`,
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: "Rojo project (rojo_projects), or 'all': every one on the PC you run on. Its code is read on the PC it is on." },
        suites: { description: "Suite names, or 'all' (default; leaves out suites with a '-- manual' line, which run only when named, and '-- helper' modules, which are no suites). [] runs units only.", anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }] },
        unit: { type: 'boolean', description: `Run PlayTest/${UNITS_FOLDER} first. Default: only when suites is 'all' (a release check); named suites run without them.` },
        filter: { type: 'string', description: 'Only unit modules whose name contains this.' },
        copies: { type: 'integer', minimum: 1, description: `Copies to spread suites over at once, at most the Copies per run setting; fewer while others wait in line, each share still in its own Play session. Default ${PLAYTESTS_SCRIPTED_DEFAULT_COPIES}.` },
        clients: { type: 'integer', minimum: 1, description: `Play every suite asked with a server and this many clients (at most the Players in a multiplayer test setting), each suite in its own test. A suite can ask itself with a '-- clients = N' line, and for its clients' network KB/s per phase with '-- wire = true'.` },
        change: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'The files this run is about, as paths in the project folder: it then tests the newest main plus only these, leaving out everything else unfinished there. List every file you added, edited or deleted. Default: the whole project folder as it is now.' },
        source_dir: { type: 'string', description: "Only when your task tells you to test a git worktree: its folder, on the PC you run on. The run tests that worktree's files as they are (commits, uncommitted edits and new files) merged with the newest main; a conflict ends it before anything opens, naming the files. A linked repo beside the worktree is used in place of the project folder's. Your worktree is not changed. Default: the registered project folder." },
        staged_dir: { type: 'string', description: `A folder, on the PC you run on, with work that is not in the project folder yet: the run tests the newest main plus its code and its Roblox model files, in its own copies only. Its ${PLAYTESTS_SCRIPTED_STAGED_LIST} says what to take: {"code": "src" (the folder in it whose files lie by their path in the repo), "gone": [repo files to leave out], "models": [{"file", "parent": "ReplicatedStorage.Assets", "roots": [names of its top instances], "instances": how many it holds with them, "replace": true to take out what has those names there}]}. Models go in in that order and hold no scripts. Anything that is not as the list says leaves the run untested. With change: each file in one of the two.` },
        ...refSchema('Test a branch, pull request or commit instead of the project folder.'),
        place_file: { type: 'string', description: `Make the copies from this .rbxl/.rbxlx (a full path on the PC you run on), not the project's published place; the project's code is synced in as always. Default: the file the project names in <project>${PLAYTESTS_SCRIPTED_PLACE_FILE_SUFFIX} beside its project file, if any.` },
        device: { type: 'string', description: 'Emulated device during Play, as set_emulated_device.' },
        orientation: { type: 'string', enum: ['portrait', 'landscape'] },
        again: { type: 'boolean', description: 'Run even when the same tests passed or failed on this same code and place before. Default false: that answer comes back at once (repeat_of).' },
        clip: { type: 'boolean', description: 'Record one clip of the suite run.' },
        report: { type: 'boolean', description: 'Also write a release-check report (.md and .json).' },
        verbose: { type: 'boolean', description: 'Passing case lines too, after the failures.' },
        idempotency_key: { type: 'string', description: 'Any unique string for this run: sending the same call again (after a timeout or a dropped link) returns the run it started instead of starting another.' },
        cancel: { type: 'string', description: 'Old name, kept for one release: use playtest_result {run, cancel: true}.' },
        result_of: { type: 'string', description: 'Old name, kept for one release: use playtest_result {run}.' },
        wait_seconds: { type: 'integer', minimum: 0, maximum: PLAYTESTS_SCRIPTED_RESULT_OF_WAIT_SECONDS, description: 'With result_of (old name): as playtest_result wait_seconds.' },
        async: { type: 'boolean', description: 'Default true. false: wait for the whole run in this call.' },
        overrides: { type: 'object', description: 'This run only: settings to change in its own copies before Units and Play, as dotted keys into the table overrides_module returns, e.g. {"Body.Machine": true}. Values: JSON, no null. A key that does not resolve fails the run before Play. Nothing on disk or in other runs changes.', additionalProperties: true },
        place: { description: `This run only: the place whose settings row every suite asked plays with, as a place id, or '${PLAYTESTS_SCRIPTED_PLACE_UNSET}' to leave the place unset. Needs the game's ${PLAYTESTS_SCRIPTED_GAME_FILE}. Default: the project's own place, and a suite's own '-- place = N' line before that (a named suite whose place another project of the repo serves is refused: run_in says where to run it); place_row in the answer names the row played.`, anyOf: [{ type: 'integer', minimum: 1 }, { type: 'string' }] },
        overrides_module: { type: 'string', description: "Not needed when the game has a playtest file and the keys are its settings, or when the project's last tested run with overrides used the same one (the answer says which). " + 'The settings ModuleScript overrides change, or a Folder of them (each key starting with its child module): a repo path (src/Common/Shared/Settings) or a DataModel path (ReplicatedStorage.Common.Shared.Settings).' },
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

  // playtest_result: a run's answer, its next lines, or its end (the 10x plan D3; result_of and cancel are its old names).
  const resultTool = {
    name: 'playtest_result',
    description: `A run_playtest run's answer. {run}: blocks until the run ends (up to wait_seconds), sending progress, and answers its verdict and failing lines first, or its state. {run, from}: the answer's lines from from on (its more.from). {run, cancel: true}: ends your run (queued: leaves the line; running: Play stops and its copies close). Never poll it in a loop or set sleep timers.`,
    inputSchema: {
      type: 'object',
      properties: {
        run: { type: 'string', description: "The run id run_playtest answered, or 'last' (with project) for your newest run of a game." },
        project: { type: 'string', description: "With run 'last': the Rojo project." },
        from: { type: 'integer', minimum: 0, description: "The first line to give (an answer's more.from); answers at once." },
        wait_seconds: { type: 'integer', minimum: 0, maximum: PLAYTESTS_SCRIPTED_RESULT_OF_WAIT_SECONDS, description: `How long to wait for the run to end, answering the moment it does. Default ${collectWaitSeconds()} (the gateway's setting); 0 answers its state at once.` },
        cancel: { type: 'boolean', description: 'End the run instead: your own, or one whose agent session has ended.' },
      },
      required: ['run'],
      additionalProperties: false,
    },
    readOnly: false,
    /** @param {Record<string, *>} args @param {RunCallCtx} [callCtx] @returns {Promise<ToolResult>} */
    async handler(args, callCtx) {
      /** @type {{value: Record<string, *>, isError: boolean}} */
      let out;
      try { out = await toolResult(args ?? {}, callCtx ?? {}); } catch (e) { out = { value: { ok: false, error: errorText(e) }, isError: true }; }
      const { value, isError } = out;
      return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError };
    },
  };

  /**
   * playtest_result's work: cancel, a page from `from`, or result_of's wait.
   * @param {Record<string, *>} args @param {RunCallCtx} callCtx @returns {Promise<{value: Record<string, *>, isError: boolean}>}
   */
  async function toolResult(args, callCtx) {
    const which = String(args.run ?? '').trim();
    const query = String(args.project ?? '').trim();
    if (!which) return refusedAnswer("Name the run: the run id run_playtest answered, or 'last' with project.");
    if (args.cancel === true) {
      const run = findRun(which, query, callCtx);
      return run ? cancelRun(run.id, callCtx) : notKept(which, query, callCtx);
    }
    if (args.from != null) {
      const from = Number(args.from);
      if (!Number.isFinite(from) || from < 0) return refusedAnswer('from is a line number, 0 or more.');
      return pageOf(which, query, from, callCtx);
    }
    const asked = args.wait_seconds == null ? collectWaitSeconds() : Number(args.wait_seconds);
    if (!Number.isFinite(asked) || asked < 0) return refusedAnswer(`wait_seconds is 0 to ${PLAYTESTS_SCRIPTED_RESULT_OF_WAIT_SECONDS}.`);
    return resultOf(which, query, callCtx, Math.min(asked, PLAYTESTS_SCRIPTED_RESULT_OF_WAIT_SECONDS));
  }

  return {
    name: 'scripted',
    tools: [tool, resultTool],
    runs: {
      /** GET /api/playtests testRuns: running and finished runs, newest first (TestRun, README.md). @returns {TestRun[]} */
      list: () => structuredClone(recent),
      /** A finished run's whole answer (the compact one leaves out timings and lines past the budget), or null. @param {string} id */
      answer: (id) => (answers.has(id) ? structuredClone(answers.get(id)) : null),
    },
    injectHarness, codeAt, takeCopy,
    /** The state of the checkout a project on a paired PC is in, as gitState reads the hub's (testCopies). @param {{host?: string|null, projectPath?: string}} project */
    async gitThere(project) {
      const git = project.host && project.projectPath ? await there?.git(project.host, project.projectPath) : null;
      return git?.commit ? { commit: git.commit, branch: null, uncommittedFiles: git.uncommitted } : null;
    },
    /** An agent's execute_luau, for the router's agentLuau hook: a multi-client test it starts waits its turn (PLAYTESTS_AGENT_TESTS_TAKE_TURN). */
    agentLuau: agentTests.run,
    /** run_playtest network: beforeStart for the launcher (each launch on a machine where a run plays with delay). */
    network: { beforeStart: (/** @type {string} */ machine) => network.beforeStart(machine), active: () => network.active(), pending: () => network.pending() },
    /** For gateway_status (runPlaytest): copies in use or opening, and the cap. */
    summary: () => ({
      running: runningNow(), maxCopies: slotsNow(), runs: recent.filter((r) => r.state === 'running').length, inLine: slotQueue.length + launchWaiting + roomWaiting(),
      // Each machine's scripted slots (testCopies.maxPerMachine, less others' copies), with copies still holding slots on one that left.
      machines: [...new Set([...machinesNow().map((m) => m.id), ...busy.keys()])].map((id) => {
        const m = machinesNow().find((x) => x.id === id);
        return { machine: id, running: busyOn(id), slots: m?.slots ?? 0, ...(m?.blender ? { blender: m.blender } : {}) };
      }),
    }),
    /**
     * Each copy share's slots now, on a machine: Devices lists one still starting (no target yet) and the room a
     * multi-client copy keeps for its server and players (weight - 1), so its "N of M" says what agents are told.
     * @returns {Hold[]}
     */
    holds: () => [...holdsNow].filter((h) => h.machine).map((h) => ({ ...h })),
    /** Asset warnings per machine and game, newest first (Devices; information only). */
    assetWarnings: () => [...assetWarnings.values()].sort((a, b) => b.at - a.at).map((w) => ({ ...w })),
    /** PLAYTESTS_SCRIPTED_ACCOUNT_WARNING_TEXT per machine, for Devices. */
    accountWarnings: () => [...accountWarnings.values()].map((w) => ({ ...w })),
    /** A machine joined, left, or had Playtests here or its slots changed: the line looks again now, not at its next recheck (PLAYTESTS_SCRIPTED_MACHINE_RECHECK_MS). */
    machinesChanged: () => { if (admit()) moved(); void network.recover().catch(() => {}); },
    /** playtests.takeOutFailingMachines: why a machine is out of the playtest pool, or being checked, and when its next trial is (null: neither), the trial running there, and what the launcher feeds it. */
    machineHealth: { outOf: health.outOf, trialOn: (/** @type {string} */ machine) => trials.get(machine) ?? null, launchSettled },
    /**
     * Background runs still going whose call has answered, and copies still stopping and closing after their run
     * answered (E1), for a pending update (the router's playtestsRunning): the update waits for them by name, as it
     * waits for a run_playtest call in flight. One with no copy yet is left out: it goes on in the next gateway (PLAYTESTS_SCRIPTED_KEPT_FORMAT).
     * @returns {string[]}
     */
    detached: () => [
      ...recent.filter((r) => r.state === 'running' && live.get(r.id)?.detached && !live.get(r.id)?.stays()).map((r) => `${r.label} (${r.id}, started ${r.startedAt.slice(11, 16)}Z)`), // not-a-rule: the time part of an ISO string
      ...wrappingUp.values(), ...trials.values(),
    ],
    /** Whether a run that has not frozen its code yet was given a file or folder in this one, also a run from before a restart (core/callerFiles.js). @param {string} folder */
    readsFrom: (folder) => recent.some((r) => r.state === 'running' && !placeTaken.has(r.id) && ['place_file', 'staged_dir'].some((name) => isIn(folder, asked.get(r.id)?.args[name] ?? '/'))),
    /** Resolves once every copy's Play stop, network restore and close after its run answered is done (tests, shutdown). */
    idle: async () => { while (tails.size) await Promise.allSettled([...tails]); },
    /** The router's hook when an update starts waiting (npm run update): runs with no copy yet take none. */
    updateHeld,
    /** Fills deps after creation (hooks are read at call time). @param {Partial<Deps>} more */
    setHooks(more) { Object.assign(deps, more); },
    async start() {
      for (const r of resumes.splice(0)) resume(r);
      // What a gateway that crashed left of its runs' frozen code.
      void sources().sweep();
      await health.start();
    },
    /** Resolves once the recent runs on disk are up to date (PLAYTESTS_SCRIPTED_RUNS_FILE). */
    flushRuns,
    /** The gateway is about to stop: whoever waits for a run the next one goes on with gets its state, to ask again there. */
    drain() { for (const entry of live.values()) if (entry.stays()) for (const tell of [...entry.calls, ...entry.collects]) tell(); },
    /** Closes the copies runs still have open, never holding the quit longer than PLAYTESTS_SCRIPTED_SHUTDOWN_WAIT_MS. */
    async stop() {
      stopping = true;
      health.stop();
      for (const landed of landing.values()) landed();
      landing.clear();
      unsubscribeRules();
      if (recheck) { clearTimeout(recheck); recheck = null; }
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
