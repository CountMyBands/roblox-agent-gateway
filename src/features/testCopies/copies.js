// @ts-check
// Test copies: one private copy of the game per agent, so several agents can
// playtest the same game at once. A copy is the place at one moment:
//   1. save      the hub's open Studios of that place are saved first
//                (TEST_COPIES_SAVE_HUB_STUDIOS_FIRST), so the download has the
//                code Rojo synced into them: before the copy takes room on a
//                machine (saveFirst), one save at a time per Studio;
//   2. snapshot  the place's latest saved version, downloaded from Roblox
//                with the active account (TEST_COPIES_DOWNLOAD_ACCOUNT), or a
//                .rbxl on the hub;
//   3. deliver   the file copied to the machine that tests it (its place
//                host's writePlace) and opened there through open_place.
// Where it goes is src/core/playtestPick.js. Each copy records its purpose
// (src/core/testCopy.js purposeFrom), so the Devices map names it. Copies an
// agent forgot are closed by the sweep: unused (testCopies.idleCloseMinutes),
// unresponsive, or open with no Studio connected (stray). Never a copy with a
// playtest held or a call running, and never a window the user opened.
// Observe mode (GATEWAY_MODE): no copy is made, closed or deleted, and the
// sweeps do nothing (the launch feature's guard, observe.js).
// v2: lib/test-copies.js; server.js:2830-2878 (wiring, saveLatest), 2896-2933 (sweep).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileOffThread } from '../../core/offThreadExec.js';
import { pickedText } from '../../core/playtestPick.js';
import { inUseText, purposeFrom, testExtraSlots } from '../../core/testCopy.js';
import { isJsonObject, readStore, writeFileAtomic } from '../../core/files.js';
import { fill, errorText } from '../../core/text.js';
import { refusalFault } from '../../core/fault.js';
import { baseName, isPlaceFile, isTestCopyFile, processesShown, sameFile, withLogPlaces } from '../../machines/placeHost.js';
import { bannedPlace, hubFolder, isOwnPlaceFile, placeFileMismatch, placeFileName, projectPlaceId, servedPlaceIds } from './project.js';
import { signedOutMessage } from '../signIn/scan.js';
import {
  TEST_COPIES_CLOSE_MATCHES_PID_AND_FILE, TEST_COPIES_DELETE_ON_CLOSE, TEST_COPIES_DOWNLOAD_ERROR_CHARS, TEST_COPIES_DOWNLOAD_MIN_BYTES,
  TEST_COPIES_DOWNLOAD_SHARE_CONCURRENT, TEST_COPIES_DOWNLOAD_TIMEOUT_MS, TEST_COPIES_DOWNLOAD_URL_COOKIE, TEST_COPIES_DOWNLOAD_URL_OPEN_CLOUD,
  TEST_COPIES_DOWNLOAD_VIA, TEST_COPIES_DOWNLOAD_VIA_TEXT, TEST_COPIES_FILE_ENDING, TEST_COPIES_FILE_SLUG_MAX_CHARS, TEST_COPIES_GIT_STATE_TIMEOUT_MS, TEST_COPIES_WARN_STALE_CODE, TEST_COPIES_STALE_SOURCE_TEXT,
  TEST_COPIES_ROJO_SYNC, TEST_COPIES_ROJO_SYNC_EVERY_COPY, TEST_COPIES_ROJO_SYNC_FAILED_TEXT, TEST_COPIES_ROJO_SYNC_TIMEOUT_SECONDS,
  TEST_COPIES_HUB_SAVE_TIMEOUT_MS, TEST_COPIES_KEEP_ON_HUB, TEST_COPIES_MACHINE_FOLDER_PURGE_DAYS,
  TEST_COPIES_NAME_RESERVE_MS, TEST_COPIES_NEVER_CLOSE_ACTIVE, TEST_COPIES_NEXT_STEP_TEXT, TEST_COPIES_OPEN_FAILED_PLAIN, TEST_COPIES_OPEN_FAILED_TEXT, TEST_COPIES_PLACE_FILE_HUB_ONLY,
  TEST_COPIES_PLACE_ID_FROM_PROJECT_TEXT, TEST_COPIES_SPARE_STARTING_WINDOWS, TEST_COPIES_STRAY_CLOSE_MINUTES, TEST_COPIES_KEEP_RUNNING_UNLISTED, TEST_COPIES_COUNT_UNTRACKED_PROCESSES,
  TEST_COPIES_STRAY_MIN_AGE_MINUTES, TEST_COPIES_STRAY_SWEEP_EVERY, TEST_COPIES_SWEEP_ONLY_LISTED_MACHINES, TEST_COPIES_UNRESPONSIVE_CLOSE_MINUTES,
  TEST_COPIES_ROOM_POLL_MS, TEST_COPIES_ROOM_WAIT_MS, TEST_COPIES_ROOM_WAIT_TEXT, TEST_COPIES_ROOM_FIRST_COME_FIRST_SERVED, TEST_COPIES_ROOM_QUEUE_TEXT, TEST_COPIES_PICK_SIGN_IN_WAIT_MS,
  TEST_COPIES_SAVE_ONLY_STATUSES, TEST_COPIES_DOWNLOAD_FALLBACK_KEYS, TEST_COPIES_DOWNLOAD_MODERATED_TEXT, TEST_COPIES_DOWNLOAD_HELD_TEXT, TEST_COPIES_DOWNLOAD_NOTHING_TEXT,
  TEST_COPIES_FLAG_UNPLAYED, TEST_COPIES_ONLY_PROJECT_PLACES, TEST_COPIES_ONLY_PROJECT_PLACES_TEXT, TEST_COPIES_PLACE_FILE_MATCHES_PROJECT, TEST_COPIES_PLACE_FILE_MATCHES_PROJECT_TEXT,
  TEST_COPIES_UNPLAYED_TEXT, TEST_COPIES_REFERENCE_COPIES, TEST_COPIES_REFERENCE_NO_PROJECT, TEST_COPIES_REFERENCE_NO_PROJECT_TEXT, TEST_COPIES_HARNESS_NEEDS_PROJECT_TEXT, TEST_COPIES_COUNT_PLAY_PROCESSES, TEST_COPIES_HUB_SAVE_PROBE_FIRST,
  TEST_COPIES_TICKET_AFTER_ROOM_WAIT, TEST_COPIES_TICKETS_KEPT, TEST_COPIES_TICKET_NEXT_TEXT, TEST_COPIES_TICKET_ID_BYTES,
  TEST_COPIES_TICKET_RESTARTED_HARNESS_TEXT, TEST_COPIES_TICKET_RESTARTED_TEXT,
  TEST_COPIES_RECENT_OPENINGS, TEST_COPIES_UNKNOWN_EMPTY_STUDIO_HOLDS_MORE, TEST_COPIES_UNKNOWN_EMPTY_STUDIO_TEXT, TEST_COPIES_TOOLS_LISTED_POLL_MS, TEST_COPIES_TOOLS_LISTED_WAIT_MS,
  TEST_COPIES_EMPTY_STUDIO_READY_MS, TEST_COPIES_EMPTY_STUDIO_SETTLE_MS, TEST_COPIES_TRIAL_PLACE,
} from '../../constants/testCopies.js';
import { noPipelineLog } from '../../core/pipelineLog.js';
import { isPlayProcess, launchedProcess, parseProcessRole, playTestsOf } from '../launch/processMatch.js';
import { STUDIO_LAUNCH_WAIT_MS } from '../../constants/launches.js';
import { realSleep } from '../launch/launcher.js';
import { ACCOUNTS_COOKIE_USER_AGENT } from '../../constants/accounts.js';
import { AGENT_TEXT_REFUSALS_NO_PLAYTEST_MACHINE_FREE } from '../../constants/agentText.js';
import { ROJO_SYNC_TEST_COPIES_ONLY_TEXT } from '../../constants/rojo.js';
import { BLENDER_NO_MACHINE_TEXT } from '../../constants/blender.js';

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('../../rules/decision.js').DecisionInit} DecisionInit
 * @typedef {import('../../machines/placeHost.js').Reach} Reach
 * @typedef {import('../../machines/placeHost.js').NoReach} NoReach
 * @typedef {import('../launch/launcher.js').Launcher} Launcher
 * @typedef {import('../launch/studios.js').StudioAccess} StudioAccess
 * @typedef {import('../signIn/watch.js').SignInWatch} SignInWatch
 *
 * @typedef {{id: string, name: string, projectPath?: string, host?: string|null, placeIds?: number[]|null}} Project  host: the machine its files are on, null for the hub (project.js ProjectFiles)
 *
 * @typedef {object} DownloadCredentials
 * @property {string} [apiKey]   the Place downloads key ('' when held)
 * @property {string} [cookie]
 * @property {string} [keyId]    the Place downloads key's id
 * @property {string} [label]    its name
 * @property {string} [held]     why it is held (KEYS_HOLD_MODERATED, or by hand), '' when not
 * @property {string} [heldBy]   'manual' when a person held it in Keys, else 'moderated' or ''
 * @property {() => Promise<{keyId: string, label: string, apiKey: string}[]>} [fallbacks]  download-only keys (TEST_COPIES_DOWNLOAD_FALLBACK_KEYS)
 * @property {(keyId: string, error: string) => boolean} [noteError]  holds a key Roblox refused as moderated; true when it was that
 *
 * @typedef {object} TestCopiesDeps
 * @property {{find: (project: *) => {project: Project}|{error: string}, list?: () => {id: string, name: string}[]}} projects  the Rojo feature's projects (rojo_projects)
 * @property {() => DownloadCredentials|Promise<DownloadCredentials>} [credentials]  the active upload account's place key and cookie (accounts feature), and the Keys tab's hold and download-only keys
 * @property {typeof fetch} [fetch]                       Roblox downloads go through this (tests: a fake Roblox)
 * @property {(folder: string) => Promise<{commit: string, branch: string, uncommittedFiles: number}|null>} [gitState]
 * @property {(machine: string) => number} [queueLength] agents waiting in the machine's playtest queues (playtests feature)
 * @property {() => import('../../core/testCopy.js').PlaySession[]} [playSessions]  the server and client windows of multi-client tests running now
 *   (the studios feature's list), whoever started them: openCount counts them between picks, which list the processes themselves
 * @property {(targetStudioId: string) => boolean} [isActive]  a playtest is held or a call is running there (playtests + router)
 * @property {() => {targetStudioId: string, since: string, quarantined: boolean}[]} [unresponsive]  the health feature's quarantined Studios
 * @property {(targetStudioId: string) => string} [studioStatus]  the studios feature's status ('idle', 'busy', 'unresponsive', 'quarantined', 'gone'); only idle or busy hub Studios are saved (TEST_COPIES_SAVE_ONLY_STATUSES)
 * @property {(projectId: string, target: string) => Promise<{ok: boolean, error?: string}>} [injectHarness]  open_test_copy harness: true (the scripted feature's injectHarness)
 * @property {(projectId: string) => string|null} [syncHolder]  the Studio syncing the project now (its Rojo lease), on any machine: saved before a copy too (testCopies.saveSyncHolder)
 * @property {(projectId: string, windows: string[]) => Promise<string|null>} [syncCheck]  why a copy of the project may have old code (the Rojo feature's sync.codeWarning; TEST_COPIES_WARN_STALE_CODE), or null
 * @property {(projectId: string, target: string, placeId: number, timeoutSeconds: number) => Promise<CopySync>} [copySync]  a copy's sync: as it opens
 *   (TEST_COPIES_ROJO_SYNC) and sync_test_copy (the Rojo feature's copySync: only a gateway test copy of one of the project's places)
 * @property {import('../../core/pipelineLog.js').PipelineLog} [pipelineLog]  the playtest pipeline log (hub saves, downloads, slot holders)
 *
 * @typedef {{ok: boolean, skipped?: boolean, nothing?: boolean, refused?: boolean, error?: string, link?: string, seconds?: number, method?: 'once'|'connect',
 *   changes?: {added: number, updated: number, removed: number, unapplied: number}, unappliedSummary?: string}} CopySync  nothing: skipped as the project maps no files
 * @property {(ms: number, signal?: AbortSignal) => Promise<void>} [sleep]  waiting for room (tests: the fake clock)
 *
 * @typedef {{target_studio_id: string, status: string, seconds: number, reason?: string}} WindowSave  one Studio's pre-copy save
 *   (status: save_place's, 'Failed', or 'NotAnswering' when its quick check got no answer and no save was tried)
 * @typedef {{status: 'saved'|'none_open'|'failed'|'no_place', seconds: number, windows: WindowSave[], reason?: string}} HubSave
 *   the pre-copy save (saveFirst): saved (every window Saved or NotNeeded), none_open (no Studio of the place to save), failed
 *   (a window not saved, or the Studios could not be listed: the copy is the place as Roblox last saved it), no_place (nothing to save for)
 *
 * @typedef {import('../../core/testCopy.js').TestCopy & {state: 'built'|'starting'|'open'}} ListedCopy
 * @typedef {{machine: string, file: string, target: string|null, pid: number|null, placeId: string|null, project: string|null, projectId?: string|null, purpose: string|null, openedAt: string, opened: boolean, kind?: 'test'|'reference', reference?: string|null, scripted?: boolean, run?: string, ticket?: string}} CopyRecord  ticket: the open_test_copy ticket it was opened for
 *
 * @typedef {{id: string, ready: () => Promise<unknown>|undefined}} CodeFrom  a run's frozen code: what the Rojo feature serves it as, once ready
 *
 * @typedef {object} Room  how a caller inside the gateway waits for room (run_playtest); open_test_copy uses the defaults
 * @property {number} [waitMs]  how long to wait (default TEST_COPIES_ROOM_WAIT_MS; Infinity: until room frees)
 * @property {() => string|null|undefined} [giveUp]  a reason to stop waiting now (an update), answered as the error
 * @property {(at: {position: number, machine: string, open: number|null, limit: number|null, why: string}) => void} [onWait]  its place in line, after each look; why: what fills the machines (fullTextOf)
 * @property {() => void} [onClaimed]  room was found: the copy is being made (from here giveUp is not asked again)
 * @property {() => void} [onLaunched]  the copy's Studio was launched (or nothing was): what is left is the wait for its connection
 * @property {() => boolean} [wanted]  whether the caller still wants the copy: with it, the open waits until its launch connects or fails
 *   (launcher.open wanted) instead of an agent call's time, which a slow machine and the gaps between launches use up
 * @property {() => void} [onTicket]  the wait for room passed TEST_COPIES_ROOM_WAIT_MS (once): open_test_copy answers a ticket now and keeps waiting
 * @property {(saved: HubSave|null) => void} [onSaved]  the pre-copy save, once settled (a ticket keeps it for after a restart)
 * @property {Place} [place]  its place in line; one already in line (a ticket carried over a restart) keeps it
 * @property {string} [ticket]  the open_test_copy ticket the copy is for
 * @property {() => boolean} [detached]  its caller answered already (a ticket): the wait for room does not come off the connect wait
 * @property {(machine?: string) => Promise<void>} [beforeLaunch]  awaited right before the launch (launcher.open), after the copy is built,
 *   checked for stale code, delivered and recorded: run_playtest takes its turn in that machine's launch chain here, so the download and
 *   delivery run outside it. Never called when the copy fails or is refused before its launch (onLaunched then is not either);
 *   a throw ends the open with that error, the copy unlaunched
 * @property {string} [run]  the run_playtest run it is for (its id), so the copies one run spreads over read as parts of it
 * @property {number} [weight]  Studios the copy runs at once on its machine (a multi-client test's copy, server and players:
 *   clients + 1); it waits until that many fit, and holds them until reserve(target, 0) or it closes
 * @property {boolean} [trial]  the trial of a machine out of the playtest pool (openTrial): that machine counts, and with no
 *   room there now it is refused at once instead of waiting (it is tried again after its gap)
 */

/**
 * A place in the line for room: the machine asked for (null: any). away: at its last look every machine it could go to
 * was only gone for now (not connected, ...), so it holds nobody back who may go elsewhere. blender: a Blender job's place
 * (claimBlender); near: the machine it came closest to having room on at its last look, the one it holds back for itself.
 * @typedef {{asked: string|null, away?: boolean, blender?: boolean, near?: string|null}} Place
 */

/**
 * A Blender job as it waits for room and takes it (claimBlender). asked: the machine it names, or null for any; machines:
 * those that could run it now, best first, or why none can; weight: the slots it takes on a machine (blender.slots).
 * patient: it waits for machines only gone for now from its first look on (a job put back in line). Without it, only one already in line does.
 * @typedef {{candidates: string[], refusal?: Omit<DecisionInit, 'action'>, passing?: boolean, why?: string}} BlenderPick
 * @typedef {{
 *   id: string, asked: string|null, purpose: string|null, machines: () => BlenderPick, weight: (machine: string) => number,
 *   giveUp?: () => string|null|undefined, onWait?: (why: string) => void, patient?: boolean,
 * }} BlenderAsk
 * @typedef {{id: string, machine: string, slots: number, purpose: string|null, since: string}} BlenderSlot
 */

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const SECOND = 1000;
/** @param {number} ms */
const clockTime = (ms) => `${new Date(ms).toISOString().slice(11, 19)}Z`; // not-a-rule: the time part of an ISO string
const TENTHS = 10; // not-a-rule: seconds shown to one decimal
const slug = (/** @type {string} */ text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, TEST_COPIES_FILE_SLUG_MAX_CHARS) || 'place'; // not-a-rule: regex character class
const STAMP_CHARS = 15; // not-a-rule: 'yyyymmdd-hhmmss' is 15 characters
const stamp = (/** @type {number} */ t) => new Date(t).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, STAMP_CHARS);
/** Registry key: the machine and the file, compared as sameFile compares them. @param {string} machine @param {string} file */
const keyOf = (machine, file) => `${machine}|${String(file).replace(/\\/g, '/').toLowerCase()}`;
/** Calls that neither use a copy nor playtest in it (TEST_COPIES_FLAG_UNPLAYED). */
const PLAYTEST_NEUTRAL_TOOLS = new Set(['open_test_copy', 'sync_test_copy', 'close_studio']);

/** Asset delivery answers where the file is: {location} (Open Cloud) or {locations: [{location}]} (cookie). @param {*} json */
export const deliveryLocation = (json) => json?.location || json?.locations?.find((/** @type {*} */ e) => e?.location)?.location || null;

/** The repo state a copy was made next to (read-only git, started off the main thread: APP_EXEC_OFF_MAIN_THREAD). @param {string} folder */
async function defaultGitState(folder) {
  const git = (/** @type {string[]} */ ...args) => new Promise((resolve, reject) => {
    execFileOffThread('git', ['-C', folder, ...args], { windowsHide: true, timeout: TEST_COPIES_GIT_STATE_TIMEOUT_MS }, (error, stdout) => (error ? reject(error) : resolve(String(stdout).trim())));
  });
  try {
    const [commit, branch, status] = /** @type {string[]} */ (await Promise.all([git('rev-parse', '--short', 'HEAD'), git('rev-parse', '--abbrev-ref', 'HEAD'), git('status', '--porcelain')]));
    return { commit, branch, uncommittedFiles: status ? status.split(/\r?\n/).length : 0 };
  } catch {
    return null;
  }
}

/**
 * @param {object} o
 * @param {Registry} o.rules
 * @param {Activity} o.activity
 * @param {*} o.router                 hub(), enabled(), playtestMachines(), pickPlaytestMachines()
 * @param {string} o.dataDir
 * @param {Launcher} o.launcher        the launch feature's launcher
 * @param {(machine: string) => Reach|NoReach} o.hostFor
 * @param {StudioAccess} o.studios
 * @param {SignInWatch|null} [o.signIn]
 * @param {() => number} [o.now]
 * @param {import('../launch/observe.js').ModeGuard} o.guard  GATEWAY_MODE: nothing is made, closed or deleted unless the gateway is in full mode
 * @param {TestCopiesDeps} o.deps
 * @param {(targetStudioId: string) => void} [o.onClosed]  a copy's window it closed (or found closed) leaves the Studio list now (HEALTH_CLOSED_WINDOW_HIDE_MS)
 */
export function createTestCopies({ rules, activity, router, dataDir, launcher, hostFor, studios, guard, signIn = null, now = Date.now, deps, onClosed = () => {} }) {
  /** @param {string} id */
  const gone = (id) => { try { onClosed(id); } catch { /* the list catches up on its own */ } };
  const root = path.join(dataDir, 'places');
  const snapshotDir = path.join(root, 'snapshots');
  const copyDir = path.join(root, 'copies');
  const registryFile = path.join(dataDir, 'test-copies.json');
  const fetchImpl = deps.fetch ?? fetch;
  const gitState = deps.gitState ?? defaultGitState;
  const sleep = deps.sleep ?? realSleep;
  const pipelineLog = deps.pipelineLog ?? noPipelineLog;
  /** @type {Map<number, Promise<{file: string, via?: string}>>} one download per place at a time */
  const downloads = new Map();
  /** @type {Map<string, number>} copy file names handed out recently → when */
  const naming = new Map();
  /** @type {Map<string, number>} when a tool last ran on each open copy */
  const lastUsed = new Map();
  /** @type {Map<string, {machine: string, at: number, openingMs: number, scripted: boolean}>} copies this process opened, by window: when each connected (the pipeline log's slot lines) */
  const holding = new Map();
  /** @type {Map<string, {at: string, seconds: number, connected: boolean}[]>} each machine's last copies, newest first, since the gateway started (TEST_COPIES_RECENT_OPENINGS) */
  const openings = new Map();
  /**
   * A copy's window closed or went away: an open_test_copy copy's time holding its slot goes to the pipeline log
   * (run_playtest logs its own copies' holds). @param {string} id
   */
  const slotEnded = (id) => {
    const held = holding.get(id);
    if (!held) return;
    holding.delete(id);
    if (held.scripted) return;
    pipelineLog.record('slot', { holder: 'hand', machine: held.machine, target_studio_id: id, opening_seconds: Math.round(held.openingMs / SECOND * TENTHS) / TENTHS, open_seconds: Math.round((now() - held.at) / SECOND * TENTHS) / TENTHS });
  };
  /** @type {Map<string, number>} test-copy processes no listed Studio accounts for, machine:pid → first seen */
  const strays = new Map();
  /** @type {Set<string>} copies past their idle time but spared as active, so the Decision is recorded once */
  const spared = new Set();
  /** @type {Set<string>} copies a tool other than opening or closing ran on (TEST_COPIES_FLAG_UNPLAYED) */
  const used = new Set();
  /** @type {Set<string>} copies Play started in, or run_playtest ran in */
  const played = new Set();
  let sweeps = 0;

  /** @type {Map<string, CopyRecord>} */
  const registry = new Map();
  const loaded = readStore(registryFile, (s) => Array.isArray(s.copies) && s.copies.every((/** @type {*} */ r) => r?.machine && r?.file));
  if (loaded.error) activity.event({ type: 'test-copy', message: loaded.error.message, serious: loaded.error.serious });
  for (const r of loaded.data?.copies ?? []) registry.set(keyOf(r.machine, r.file), r);
  const saveRegistry = () => {
    if (loaded.error) return;
    try {
      writeFileAtomic(registryFile, `${JSON.stringify({ copies: [...registry.values()] }, null, 2)}\n`);
    } catch (e) {
      activity.event({ type: 'test-copy', message: `could not save test-copies.json: ${errorText(e)}` });
    }
  };

  /** A refusal as a Decision, answered in v2's shape ({ok: false, error}) with whose fault it is. @param {Omit<DecisionInit, 'action'>} init @param {Record<string, *>} [extra] */
  const refuse = (init, extra = {}) => {
    const d = activity.decide({ action: 'refuse', ...init });
    return { ok: false, error: d.forAgent(), fault: refusalFault(d, d.forAgent()), ...extra };
  };

  // ------------------------------------------------------------ download and build

  /** @param {string} url @param {Record<string, string>} headers */
  async function fetchBytes(url, headers) {
    const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(TEST_COPIES_DOWNLOAD_TIMEOUT_MS) });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      let detail = text.slice(0, TEST_COPIES_DOWNLOAD_ERROR_CHARS);
      try { const json = JSON.parse(text); detail = json.errors?.[0]?.message || json.message || detail; } catch { /* not JSON */ }
      throw new Error(`HTTP ${response.status}: ${detail}`);
    }
    return Buffer.from(await response.arrayBuffer());
  }

  /**
   * The Place downloads slot's key and the active account's cookie (TEST_COPIES_DOWNLOAD_ACCOUNT, ACCOUNTS_COOKIE_ALLOWED); keyId and label name the
   * key, held says it is held (KEYS_HOLD_MODERATED, or by hand: heldBy 'manual'), fallbacks are the download-only keys (TEST_COPIES_DOWNLOAD_FALLBACK_KEYS), and
   * noteError(keyId, error) holds a key Roblox refused as moderated (true when it was that).
   * @returns {Promise<{apiKey: string, cookie: string, keyId: string, label: string, held: string, heldBy: string, fallbacks: () => Promise<{keyId: string, label: string, apiKey: string}[]>, noteError: (keyId: string, error: string) => boolean}>}
   */
  async function credentials() {
    const c = (await deps.credentials?.()) ?? {};
    return {
      apiKey: c.apiKey || '', cookie: c.cookie || '', keyId: c.keyId || '', label: c.label || '', held: c.held || '', heldBy: c.heldBy || '',
      fallbacks: async () => (TEST_COPIES_DOWNLOAD_FALLBACK_KEYS && c.fallbacks ? (await c.fallbacks()) ?? [] : []),
      noteError: (keyId, error) => Boolean(c.noteError?.(keyId, error)),
    };
  }

  /**
   * The pipeline log's download line (passive): where Roblox said the place is (its host and path, and a hash of the
   * whole address, which may carry a signature) and the bytes' sha256, so the same address can be checked against the same bytes.
   * @param {number} placeId @param {string} via @param {string} location @param {Buffer} bytes @param {number} ms
   */
  function logDownload(placeId, via, location, bytes, ms) {
    try {
      let key = location;
      try { const u = new URL(location); key = `${u.host}${u.pathname}`; } catch { /* not a URL: kept whole */ }
      pipelineLog.record('download', {
        placeId, via, location_key: key,
        location_sha: crypto.createHash('sha256').update(location).digest('hex'),
        sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
        bytes: bytes.length, seconds: Math.round(ms / SECOND * TENTHS) / TENTHS,
      });
    } catch { /* a log line is never worth a failure */ }
  }

  // The place's latest saved version. A Team Create place saves itself every
  // few minutes, so this is close to what its editors see.
  // Tried in turn: the Place downloads slot's key (unless held), the cookie (TEST_COPIES_DOWNLOAD_VIA's order), then, whenever
  // those could not download for any reason (none there, held, moderated, refused, failed), each download-only key
  // (TEST_COPIES_DOWNLOAD_FALLBACK_KEYS). A key Roblox says is moderated is held on the spot (KEYS_HOLD_MODERATED).
  /** @param {number} placeId */
  async function download(placeId) {
    const c = await credentials();
    const { cookie } = c;
    const apiKey = c.held ? '' : c.apiKey;
    /** @type {{via: string, url: string, headers: Record<string, string>, keyId?: string}[]} */
    const routes = [];
    const openCloud = (/** @type {string} */ value, /** @type {string} */ via, /** @type {string} */ keyId) => ({ via, keyId, url: fill(TEST_COPIES_DOWNLOAD_URL_OPEN_CLOUD, { placeId }), headers: { 'x-api-key': value } });
    const key = apiKey ? openCloud(apiKey, 'Open Cloud key', c.keyId) : null;
    const jar = cookie ? { via: 'cookie', url: fill(TEST_COPIES_DOWNLOAD_URL_COOKIE, { placeId }), headers: { Cookie: `.ROBLOSECURITY=${cookie}`, 'User-Agent': ACCOUNTS_COOKIE_USER_AGENT } } : null;
    for (const route of TEST_COPIES_DOWNLOAD_VIA === 'keyThenCookie' ? [key, jar] : [jar, key]) if (route) routes.push(route);
    const failures = [];
    // The slot's own key is held by Roblox, or Roblox just said its account is moderated; or a person held it in Keys.
    let moderated = Boolean(c.held) && c.heldBy !== 'manual';
    const heldByHand = Boolean(c.held) && c.heldBy === 'manual';
    let borrowed = false;
    for (let i = 0; i < routes.length || !borrowed; i++) {
      if (i >= routes.length) {
        // The slot's routes are spent: the download-only keys get a turn (once).
        borrowed = true;
        for (const k of await c.fallbacks()) if (k.keyId !== c.keyId) routes.push(openCloud(k.apiKey, `Open Cloud key ${k.label} (download only)`, k.keyId));
        if (i >= routes.length) break;
      }
      const route = routes[i];
      const started = now();
      try {
        const location = deliveryLocation(JSON.parse((await fetchBytes(route.url, { ...route.headers, Accept: 'application/json' })).toString('utf8')));
        if (!location) throw new Error('Roblox gave no download location');
        const bytes = await fetchBytes(location, {});
        if (bytes.length < TEST_COPIES_DOWNLOAD_MIN_BYTES) throw new Error(`the download has only ${bytes.length} bytes`);
        logDownload(placeId, route.via, location, bytes, now() - started);
        return { bytes, via: route.via };
      } catch (e) {
        failures.push(`${route.via}: ${errorText(e)}`);
        if (route.keyId && c.noteError(route.keyId, errorText(e)) && route.keyId === c.keyId) moderated = true;
      }
    }
    const tried = failures.length ? ` (${failures.join('; ')})` : moderated || heldByHand ? '' : TEST_COPIES_DOWNLOAD_NOTHING_TEXT;
    if (moderated) throw Object.assign(new Error(fill(TEST_COPIES_DOWNLOAD_MODERATED_TEXT, { placeId, label: c.label || c.keyId, tried })), { moderated: true });
    if (heldByHand) throw Object.assign(new Error(fill(TEST_COPIES_DOWNLOAD_HELD_TEXT, { placeId, label: c.label || c.keyId, tried })), { moderated: true });
    throw new Error(fill(TEST_COPIES_DOWNLOAD_VIA_TEXT, { placeId, tried }));
  }

  /**
   * The place's latest saved version, downloaded now: an earlier download is never reused. Only copies asked
   * for while this download runs share it (TEST_COPIES_DOWNLOAD_SHARE_CONCURRENT).
   * @param {number} placeId
   */
  async function snapshot(placeId) {
    const file = path.join(snapshotDir, `${placeId}.rbxl`);
    let pending = TEST_COPIES_DOWNLOAD_SHARE_CONCURRENT ? downloads.get(placeId) : undefined;
    if (!pending) {
      pending = (async () => {
        const { bytes, via } = await download(placeId);
        // A place is tens of MB: written without holding the gateway's other work up (a burst of copies froze the app, 2026-12-06).
        await fs.promises.mkdir(snapshotDir, { recursive: true });
        await fs.promises.writeFile(`${file}.tmp`, bytes);
        await fs.promises.rename(`${file}.tmp`, file);
        hashes.delete(file); // new bytes, even when their time and size match the last download's
        const t = new Date(now());
        await fs.promises.utimes(file, t, t);
        activity.event({ type: 'test-copy', message: `downloaded place ${placeId} (${bytes.length} bytes, ${via})` });
        return { file, via };
      })().finally(() => downloads.delete(placeId));
      downloads.set(placeId, pending);
    }
    return pending;
  }

  /**
   * Keeps the newest TEST_COPIES_KEEP_ON_HUB copies on the hub. Never the one
   * just made (keep), and never the file of a copy still open from the hub's
   * folder (its Studio has it open).
   * @param {string} [keep]
   */
  function prune(keep) {
    /** @type {string[]} */
    let files;
    // Only v3's own copies (TEST_COPIES_RECOGNISE_PATTERN): never a file another gateway left in the folder.
    try { files = fs.readdirSync(copyDir).filter((n) => isPlaceFile(n) && isTestCopyFile(path.join(copyDir, n))); } catch { return; }
    const inUse = (/** @type {string} */ n) => {
      const file = path.join(copyDir, n);
      return (keep && sameFile(file, keep)) || [...registry.values()].some((r) => sameFile(r.file, file)) || [...starting].some((s) => s.file && sameFile(s.file, file));
    };
    files = files.filter((n) => !inUse(n));
    const mtime = (/** @type {string} */ n) => { try { return fs.statSync(path.join(copyDir, n)).mtimeMs; } catch { return 0; } };
    const stale = files.map((name) => ({ name, mtime: mtime(name) })).sort((a, b) => b.mtime - a.mtime).slice(TEST_COPIES_KEEP_ON_HUB);
    // Deleting a 28 MB copy can wait on antivirus: in the background, never holding the gateway up.
    for (const { name } of stale) fs.promises.rm(path.join(copyDir, name), { force: true }).catch(() => {});
  }

  /**
   * TEST_COPIES_STALE_SOURCE_TEXT: since when every download of this place has been the snapshot's exact bytes. A
   * sidecar beside the snapshot keeps {sha256, since}; new bytes start a new "since". null when it can't tell.
   * @param {number} placeId @param {string} file @returns {Promise<number|null>}
   */
  async function sameSince(placeId, file) {
    const side = path.join(snapshotDir, `${placeId}.json`);
    try {
      const sha256 = await hashOf(file);
      /** @type {{sha256?: string, since?: number}} */
      let known = {};
      try { known = JSON.parse(await fs.promises.readFile(side, 'utf8')); } catch { /* none yet */ }
      if (known.sha256 === sha256 && Number.isFinite(known.since)) return /** @type {number} */ (known.since);
      const since = (await fs.promises.stat(file)).mtimeMs;
      await fs.promises.writeFile(side, JSON.stringify({ sha256, since }), 'utf8');
      return since;
    } catch {
      return null;
    }
  }

  // The snapshot, copied to its own file on the hub: that is the test copy.
  /** @param {Project} project @param {{placeId: number|null, placeFile: string|null, reference?: string|null}} o reference: a reference copy's name, which names its file */
  async function build(project, { placeId, placeFile, reference = null }) {
    const source = placeFile ? { file: placeFile, via: 'file' } : await snapshot(/** @type {number} */ (placeId));
    // Copies opened in the same second must not share a file. A number before
    // the stamp keeps them recognisable (TEST_COPIES_RECOGNISE_PATTERN).
    const t = now();
    for (const [n, at] of naming) if (t - at > TEST_COPIES_NAME_RESERVE_MS) naming.delete(n);
    const base = slug(reference || project.name);
    const when = stamp(t);
    // TEST_COPIES_FILE_ENDING: a name v2 never gives its copies, so neither gateway takes the other's.
    let name = `${base}-${when}${TEST_COPIES_FILE_ENDING}`;
    for (let n = 2; naming.has(name) || fs.existsSync(path.join(copyDir, name)); n++) name = `${base}-${n}-${when}${TEST_COPIES_FILE_ENDING}`;
    naming.set(name, t);
    fs.mkdirSync(copyDir, { recursive: true });
    // An .rbxlx source keeps its own extension so Studio reads it as XML.
    if (/\.rbxlx$/i.test(source.file)) name = name.replace(/\.rbxl$/i, '.rbxlx');
    const out = path.join(copyDir, name);
    await fs.promises.copyFile(source.file, out);
    // The copy keeps its source's time (CopyFileW); an old place_file must not count as the oldest copy.
    const made = new Date(t);
    await fs.promises.utimes(out, made, made);
    prune(out);
    return { file: out, name, source };
  }

  // ------------------------------------------------------------ the pre-copy save
  // TEST_COPIES_SAVE_HUB_STUDIOS_FIRST: the hub's Studios of the place (and the sync holder, testCopies.saveSyncHolder) are
  // saved before a copy downloads the place. The save runs before the copy takes room on a machine (saveFirst, called
  // by open() before claim(), or by run_playtest while its run waits in line), so a slow save holds no room and no
  // launch. Saves to one Studio run one after another; different Studios save at once. Each window's save is logged
  // (the pipeline log's hub-save lines) with its status, seconds and reason.

  /** @type {Map<string, {tail: Promise<unknown>, queued: Promise<WindowSave>|null}>} each Studio's saves, in order */
  const saveLines = new Map();
  /** The save timeout for one window (testCopies.hubSaveTimeoutSeconds), read on each save. */
  const saveTimeoutMs = () => {
    const seconds = Number(rules.get('testCopies.hubSaveTimeoutSeconds'));
    return (Number.isFinite(seconds) && seconds > 0 ? seconds : TEST_COPIES_HUB_SAVE_TIMEOUT_MS / SECOND) * SECOND;
  };

  /**
   * One Studio's save: a quick check first (TEST_COPIES_HUB_SAVE_PROBE_FIRST: no answer, no save), then save_place
   * within testCopies.hubSaveTimeoutSeconds. Never throws. @param {string} id @param {{placeId: number, project: string}} about
   * @returns {Promise<WindowSave>}
   */
  async function saveOne(id, about) {
    const started = now();
    const took = () => Math.round((now() - started) / SECOND * TENTHS) / TENTHS;
    /** @type {WindowSave} */
    let out;
    try {
      const answers = TEST_COPIES_HUB_SAVE_PROBE_FIRST ? await studios.mode(id).catch(() => null) : true;
      if (!answers) {
        out = { target_studio_id: id, status: 'NotAnswering', seconds: took(), reason: 'it did not answer a quick check (get_studio_state within health.probeTimeoutMs), so it was not saved' };
      } else {
        const r = await studios.save(id, { timeoutMs: saveTimeoutMs() });
        out = { target_studio_id: id, status: r.status, seconds: took(), ...(r.error ? { reason: String(r.error) } : {}) };
      }
    } catch (e) {
      out = { target_studio_id: id, status: 'Failed', seconds: took(), reason: errorText(e) };
    }
    pipelineLog.record('hub-save', { placeId: about.placeId, project: about.project, target_studio_id: id, status: out.status, seconds: out.seconds, ...(out.reason ? { reason: out.reason } : {}) });
    return out;
  }

  /**
   * Queues one Studio's save behind the saves already asked of it. A save asked for while one there is queued but not
   * yet started joins that one: it starts after this request, so it covers it.
   * @param {string} id @param {{placeId: number, project: string}} about @returns {Promise<WindowSave>}
   */
  function saveWindow(id, about) {
    let line = saveLines.get(id);
    if (!line) { line = { tail: Promise.resolve(), queued: null }; saveLines.set(id, line); }
    if (line.queued) return line.queued;
    const l = line;
    /** @type {Promise<WindowSave>} */
    const mine = l.tail.then(() => {
      // Started: a later request queues a save of its own.
      if (l.queued === mine) l.queued = null;
      return saveOne(id, about);
    });
    l.queued = mine;
    const tail = mine.then(() => {}, () => {});
    l.tail = tail;
    void tail.then(() => { if (l.tail === tail && !l.queued && saveLines.get(id) === l) saveLines.delete(id); });
    return mine;
  }

  /**
   * The Studios to save before a copy of the place: the hub's open Studios of it (never a test copy; only those
   * TEST_COPIES_SAVE_ONLY_STATUSES allows), and, with testCopies.saveSyncHolder on, the Studio holding the project's
   * Rojo sync on whichever machine it is. Throws when the hub's Studios cannot be listed.
   * @param {number} placeId @param {string|null} projectId @returns {Promise<string[]>}
   */
  async function windowsToSave(placeId, projectId) {
    const hub = router.hub();
    /** @type {string[]} */
    const ids = [];
    if (hub) {
      const listed = await studios.listOn(hub);
      for (const s of listed) {
        if (testCopyOf(s.target_studio_id)) continue;
        // TEST_COPIES_SAVE_ONLY_STATUSES: a quarantined or unresponsive Studio would hold the copy up to the save timeout.
        // listOn just listed it, so 'gone' only means the status has not seen this window yet: it counts as idle.
        const status = deps.studioStatus?.(s.target_studio_id) ?? 'idle';
        if (!TEST_COPIES_SAVE_ONLY_STATUSES.includes(status === 'gone' ? 'idle' : status)) continue;
        if ((await studios.placeIdOf(s.target_studio_id, s.name)) === placeId) ids.push(s.target_studio_id);
      }
    }
    const holder = projectId && rules.get('testCopies.saveSyncHolder') !== false ? deps.syncHolder?.(projectId) ?? null : null;
    if (holder && !ids.includes(holder) && !testCopyOf(holder)) {
      const status = deps.studioStatus?.(holder) ?? 'idle';
      if (TEST_COPIES_SAVE_ONLY_STATUSES.includes(status)) ids.push(holder);
    }
    return ids;
  }

  /**
   * The pre-copy save of a project's place (TEST_COPIES_SAVE_HUB_STUDIOS_FIRST), started now: every Studio to save
   * (windowsToSave) at once, each in its own line (saveWindow). Never throws. placeId: the place the copy is made from
   * (default: the project's own).
   * @param {string} projectRef @param {{placeId?: number|null}} [o] @returns {Promise<HubSave>}
   */
  async function saveFirst(projectRef, o = {}) {
    const started = now();
    const took = () => Math.round((now() - started) / SECOND * TENTHS) / TENTHS;
    /** @type {number|null} */
    let placeId = null;
    let project = '';
    /** @returns {Promise<HubSave>} */
    const run = async () => {
      const found = deps.projects.find(projectRef);
      if ('error' in found) return { status: 'no_place', seconds: 0, windows: [], reason: found.error };
      project = found.project.name;
      placeId = o.placeId ?? projectPlaceId(found.project);
      if (!Number.isSafeInteger(placeId) || /** @type {number} */ (placeId) <= 0) return { status: 'no_place', seconds: 0, windows: [], reason: fill(TEST_COPIES_PLACE_ID_FROM_PROJECT_TEXT, { project }) };
      const about = { placeId: /** @type {number} */ (placeId), project };
      /** @type {string[]} */
      let ids;
      try { ids = await windowsToSave(about.placeId, found.project.id); } catch (e) {
        return { status: 'failed', seconds: took(), windows: [], reason: `the hub's Studios could not be listed: ${errorText(e)}` };
      }
      const windows = ids.length ? await Promise.all(ids.map((id) => saveWindow(id, about))) : [];
      const failed = windows.filter((w) => !['Saved', 'NotNeeded'].includes(w.status));
      if (windows.length) activity.event({ type: 'test-copy', machine: router.hub() ?? undefined, message: `saved place ${placeId} before a test copy: ${windows.map((w) => `${w.target_studio_id} ${w.status} (${w.seconds} s)`).join(', ')}` });
      return { status: !windows.length ? 'none_open' : failed.length ? 'failed' : 'saved', seconds: took(), windows };
    };
    /** @type {HubSave} */
    let out;
    try { out = await run(); } catch (e) { out = { status: 'failed', seconds: took(), windows: [], reason: errorText(e) }; }
    pipelineLog.record('hub-save', { summary: true, placeId, project, status: out.status, seconds: out.seconds, windows: out.windows.length, ...(out.reason ? { reason: out.reason } : {}) });
    return out;
  }

  // ------------------------------------------------------------ the snapshot's hash

  /** @type {Map<string, {mtimeMs: number, size: number, sha256: Promise<string>}>} */
  const hashes = new Map();
  /**
   * The sha256 hash of a place file, kept while its time and size stay the same. Streamed: reading and hashing a whole
   * place in one go held the gateway's thread up for every copy, longer while antivirus scanned it (an app freeze in a burst of copies).
   * @param {string} file @returns {Promise<string>}
   */
  async function hashOf(file) {
    const st = await fs.promises.stat(file);
    const known = hashes.get(file);
    if (known && known.mtimeMs === st.mtimeMs && known.size === st.size) return known.sha256;
    const sha256 = new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      fs.createReadStream(file).on('error', reject).on('data', (chunk) => hash.update(chunk)).on('end', () => resolve(hash.digest('hex')));
    });
    hashes.set(file, { mtimeMs: st.mtimeMs, size: st.size, sha256 });
    sha256.catch(() => { if (hashes.get(file)?.sha256 === sha256) hashes.delete(file); });
    return sha256;
  }

  // ------------------------------------------------------------ where it goes

  // A copy holds a slot under testCopies.maxPerMachine from the moment its
  // machine is picked: building, delivering and launching it take up to a
  // couple of minutes, and a check that only counted Studio processes let
  // every agent asking in that time through (11 copies on a 4-copy budget,
  // 2026-12-04). Picks run one at a time, so two can't take the last slot.
  /** @type {Set<{machine: string, file: string|null, warmPid?: number|null, choosing?: boolean, extra?: number, scripted?: boolean, purpose?: string|null, project?: string, placeId?: string, openedAt?: string, run?: string}>} copies picked but not yet launched; file once delivered; warmPid: claimed warm Studio pid while opening; choosing: it took an empty Studio or starts its own now; extra: its server and players to come (Room.weight - 1); scripted: run_playtest's; purpose, project, placeId, openedAt: what beingMade lists */
  const starting = new Set();
  /** @type {Set<BlenderSlot>} Blender jobs running, or having their files sent: each takes room as test copies do (blender.slots) */
  const blenders = new Set();
  /** Slots Blender jobs take on a machine. @param {string} machine */
  const blenderOn = (machine) => [...blenders].reduce((n, b) => n + (b.machine === machine ? b.slots : 0), 0);
  /**
   * @typedef {{machine: string, pid: number, windowId: string, launchedAt: number, processFile: string, parkedAt: number, missingSince?: number}} WarmWindow
   *   an empty Studio of the gateway's on its home screen, waiting for a copy (testCopies.keepStudioOpen): no place was ever
   *   open in it; processFile '': its command line names no file; missingSince: its window left the list then
   * @typedef {{machine: string, pid: number|null, claimed: boolean, ready: Promise<WarmWindow|null>}} ComingStudio
   *   an empty Studio still starting; claimed: a copy waits for it
   */
  /** @type {WarmWindow[]} kept Studios ready for the next test copy */
  const warmPool = [];
  /** @type {Set<ComingStudio>} */
  const coming = new Set();
  /** The gateway is stopping: no empty Studio starts any more. */
  let ending = false;
  /** @param {string} machine */
  const warmOn = (machine) => warmPool.filter((w) => w.machine === machine);
  /** Copies on a machine that have a Studio, or are getting one now. @param {string} machine */
  const withStudio = (machine) => {
    const open = list().filter((c) => c.machine === machine && c.state !== 'built');
    return open.length + startingOn(machine).filter((s) => s.choosing && !open.some((c) => s.file && sameFile(c.file, s.file))).length;
  };
  /** @param {string} machine */
  const comingOn = (machine) => [...coming].filter((c) => c.machine === machine);
  /** @param {string} machine */
  const warmPidsOn = (machine) => new Set([...warmOn(machine), ...comingOn(machine)].map((w) => w.pid).filter((p) => p != null));
  /** @param {string} machine */
  const startingWarmPidsOn = (machine) => new Set(startingOn(machine).map((s) => s.warmPid).filter((p) => p != null));
  /** @param {string} targetStudioId */
  const warmWindowOf = (targetStudioId) => warmPool.find((w) => w.windowId === String(targetStudioId || '').trim()) ?? null;
  /** @param {string} machine */
  const playtestsAllowed = (machine) => (typeof router.playtestsHere === 'function' ? router.playtestsHere(machine) : true)
    && (typeof router.playtestMachines === 'function' ? router.playtestMachines().includes(machine) : true);
  /** Out of the playtest pool until a trial passes (playtests.takeOutFailingMachines): no copy goes there, so an empty Studio would only take memory. @param {string} machine */
  const outOfPool = (machine) => typeof router.outOfPlaytests === 'function' && router.outOfPlaytests(machine);
  /** How full a machine's memory is while it stays full (health.overload.memoryPercent), else null: an empty Studio would only make it worse. @param {string} machine @returns {number|null} */
  const memoryFull = (machine) => (typeof router.memoryFull === 'function' ? router.memoryFull(machine) : null);
  /**
   * Empty Studios not started because the memory was full, by machine: they start once it has room (closeIdle). The last
   * reading is often from before the used Studio ended, so without this a machine that fills up only during a test never
   * had one. One ended for a full memory is not among them: it would start and end over and over.
   * @type {Map<string, number>}
   */
  const waitingForMemory = new Map();
  /** testCopies.keepStudioOpen on this machine. @param {string} machine */
  const keepOpen = (machine) => rules.get('testCopies.keepStudioOpen', { machine }) !== false;
  /**
   * How many empty Studios the machine has room for: one for each of its test copies at once, less those with a Studio
   * already and the slots Blender takes. A copy still being made has none yet: it will take one of these.
   * @param {string} machine @param {number} [extra]
   */
  const warmRoom = (machine, extra = 0) => {
    const limit = rules.get('testCopies.maxPerMachine', { machine });
    return limit === null ? Infinity : Math.max(0, Number(limit) - withStudio(machine) - blenderOn(machine) - extra);
  };
  /** Removes a warm window from the pool and drops its launcher ownership record. @param {WarmWindow} warm */
  const dropWarm = (warm) => {
    const idx = warmPool.indexOf(warm);
    if (idx >= 0) warmPool.splice(idx, 1);
    launcher.dropWarmStartPage?.(warm.windowId);
  };
  /**
   * Lets go of a kept Studio, and ends it while it is still empty (launcher.endKept): one a person opened a place in, or
   * that cannot be told, stays open and is theirs from now on.
   * @param {WarmWindow} warm @param {string} [why] @param {Omit<DecisionInit, 'action'|'summary'>} [reason]
   * @param {string|null} [tookFile] the copy Studio was asked to open in it and never answered for
   */
  async function evictWarm(warm, why = '', reason, tookFile = null) {
    dropWarm(warm);
    /** @type {{ended: boolean, left?: string, unknown?: boolean}} */
    let done;
    try {
      done = await launcher.endKept(warm, { tookFile });
    } catch (e) {
      // It may still run (its machine dropped off): looked at again until it is told, never forgotten.
      const problem = `it could not be ended: ${errorText(e)}`;
      launcher.homeScreenDone?.(warm.machine, warm.pid, problem, { unknown: problem, tookFile });
      return { ok: false, target_studio_id: warm.windowId, closed: false, error: `Could not close kept Studio (pid ${warm.pid}) on '${warm.machine}': ${errorText(e)}` };
    }
    if (!done.ended) {
      const message = `left the Studio kept open on '${warm.machine}' (pid ${warm.pid}) open${why ? `, though the gateway no longer needs it (${why})` : ''}: ${done.left}. ${done.unknown ? 'The gateway looks again until it can tell' : "It is no longer the gateway's"}`;
      launcher.homeScreenDone?.(warm.machine, warm.pid, `left open: ${done.left}`, done.unknown ? { unknown: done.left } : {});
      activity.event({ type: 'test-copy', machine: warm.machine, studio: warm.windowId, keptStudio: true, message });
      return { ok: false, target_studio_id: warm.windowId, closed: false, left: true, error: message };
    }
    launcher.homeScreenDone?.(warm.machine, warm.pid, why || 'ended');
    gone(warm.windowId);
    const summary = `ended the empty Studio kept open on '${warm.machine}' (pid ${warm.pid})${why ? `: ${why}` : ''}`;
    if (reason) activity.decide({ ...reason, action: 'close', machine: warm.machine, studio: warm.windowId, summary });
    else activity.event({ type: 'test-copy', machine: warm.machine, studio: warm.windowId, keptStudio: true, message: summary });
    return { ok: true, target_studio_id: warm.windowId, closed: true, pid: warm.pid };
  }
  /** Closes oldest kept Studios on machine until at most keepAtMost remain. @param {string} machine @param {number} keepAtMost @param {string} why */
  async function trimWarm(machine, keepAtMost, why) {
    const cap = Math.max(0, keepAtMost);
    while (warmOn(machine).length > cap) {
      const oldest = warmOn(machine)[0];
      if (!oldest) break;
      await evictWarm(oldest, why).catch(() => {});
    }
  }
  /** Machines whose hold (emptyStudiosHeld) was put down as a Decision; one each time it begins. @type {Set<string>} */
  const heldSaid = new Set();
  /**
   * TEST_COPIES_UNKNOWN_EMPTY_STUDIO_HOLDS_MORE: why no more empty Studios start on a machine now, or null. For gateway_status too.
   * @param {string} machine @returns {{why: string, since: string, pid?: number}|null}
   */
  function emptyStudiosHeld(machine) {
    const [first] = TEST_COPIES_UNKNOWN_EMPTY_STUDIO_HOLDS_MORE ? launcher.unknownEmpties?.(machine) ?? [] : [];
    if (!first) return null;
    return { why: fill(TEST_COPIES_UNKNOWN_EMPTY_STUDIO_TEXT, { why: first.why }), since: new Date(first.since).toISOString(), ...(first.pid ? { pid: first.pid } : {}) };
  }
  /** Looks again at a machine's empty Studios that could not be told: one that is empty waits for the next copy, or ends when none is needed. @param {string} machine */
  async function settleUnknown(machine) {
    if (!launcher.unknownEmpties?.(machine).length) return;
    for (const found of await launcher.lookAtUnknown(machine)) {
      /** @type {WarmWindow} */
      const warm = { ...found, processFile: '', parkedAt: now() };
      const room = warmOn(machine).length + comingOn(machine).length < warmRoom(machine);
      warmPool.push(warm);
      launcher.noteWarmStartPage?.(warm);
      if (room && !ending) activity.event({ type: 'test-copy', machine, studio: warm.windowId, keptStudio: true, message: `the empty Studio on '${machine}' (pid ${warm.pid}) that could not be told is empty: it waits on its home screen for the next copy` });
      else await evictWarm(warm, 'no copy needs it');
    }
    if (!launcher.unknownEmpties(machine).length) heldSaid.delete(machine);
  }
  /**
   * testCopies.keepStudioOpen: a copy closed, and its Studio ended with it (Studio holds on to gigabytes of a place it
   * closed). An empty one starts in its stead, at its turn between Studio starts, and waits on its home screen.
   * @param {string} machine
   */
  function startEmpty(machine) {
    if (ending || !keepOpen(machine) || typeof launcher.openHomeScreen !== 'function' || !studios.opensInStartPage?.(machine)) return;
    if (!playtestsAllowed(machine) || outOfPool(machine) || signIn?.problem(machine)) return;
    if (warmOn(machine).length + comingOn(machine).length >= warmRoom(machine)) return;
    const full = memoryFull(machine);
    if (full !== null) {
      if (!waitingForMemory.has(machine)) activity.event({ type: 'test-copy', machine, keptStudio: true, message: `no empty Studio starts on '${machine}' until its memory has room (${full}% full)` });
      waitingForMemory.set(machine, (waitingForMemory.get(machine) ?? 0) + 1);
      return;
    }
    const held = emptyStudiosHeld(machine);
    if (held) {
      if (!heldSaid.has(machine)) {
        heldSaid.add(machine);
        activity.decide({ constant: 'testCopies.TEST_COPIES_UNKNOWN_EMPTY_STUDIO_HOLDS_MORE', action: 'skip', machine, summary: `No empty Studio starts on '${machine}' for the next test copy: ${held.why}`, detail: { since: held.since, pid: held.pid ?? null } });
      }
      return;
    }
    /** @type {ComingStudio} */
    const entry = { machine, pid: null, claimed: false, ready: Promise.resolve(null) };
    coming.add(entry);
    const note = (/** @type {string} */ message, /** @type {string} */ studio = '') => activity.event({ type: 'test-copy', machine, ...(studio ? { studio } : {}), keptStudio: true, message });
    entry.ready = launcher.openHomeScreen(machine, {
      readyMs: TEST_COPIES_EMPTY_STUDIO_READY_MS, settleMs: TEST_COPIES_EMPTY_STUDIO_SETTLE_MS,
      cancelled: () => ending, onLaunched: (/** @type {number} */ pid) => { entry.pid = pid; },
    }).catch((/** @type {unknown} */ e) => ({ ok: /** @type {const} */ (false), message: errorText(e) })).then((up) => {
      coming.delete(entry);
      if (!up.ok) { note(`no empty Studio was kept open on '${machine}': ${up.message}`); return null; }
      /** @type {WarmWindow} */
      const warm = { machine, pid: up.pid, windowId: up.windowId, launchedAt: up.launchedAt, processFile: '', parkedAt: now() };
      if (entry.claimed) return warm;
      warmPool.push(warm);
      launcher.noteWarmStartPage?.(warm);
      note(`an empty Studio waits on its home screen on '${machine}' (pid ${warm.pid}) for the next copy`, warm.windowId);
      void trimWarm(machine, warmRoom(machine), 'more Studios are open than its test copies at once');
      return warm;
    });
  }
  /** An empty Studio for a new copy: one waiting on its home screen, else the one still starting there once it is up. Null: none. @param {string} machine @returns {Promise<WarmWindow|null>} */
  async function takeEmpty(machine) {
    const ready = warmOn(machine).filter((w) => !w.missingSince).at(-1);
    if (ready) { dropWarm(ready); return ready; }
    const next = comingOn(machine).find((c) => !c.claimed);
    if (!next) return null;
    next.claimed = true;
    return next.ready;
  }
  /** Closes a kept Studio by target_studio_id (close_studio). @param {string} targetStudioId @param {string} [why] */
  async function closeWarmWindow(targetStudioId, why = 'close_studio') {
    const id = String(targetStudioId || '').trim();
    const warm = warmWindowOf(id);
    if (!warm) return { ok: false, target_studio_id: id, closed: false, error: `'${id}' is not a kept Studio.` };
    const observing = guard.blocked('close', { machine: warm.machine, studio: id, summary: `Did not close kept Studio ${id}: observe mode` });
    if (observing) return { ok: false, target_studio_id: id, closed: false, error: observing.forAgent() };
    return evictWarm(warm, why);
  }
  /** Closes every parked kept Studio (gateway shutdown). @param {string} [why] */
  async function closeAllWarm(why = 'gateway stopping') {
    ending = true;
    // One already started ends by itself (cancelled); one still waiting for its turn never starts.
    await Promise.all([...coming].filter((c) => c.pid !== null).map((c) => c.ready));
    return Promise.all([...warmPool].map((w) => evictWarm(w, why).catch(() => ({ ok: false, target_studio_id: w.windowId, closed: false }))));
  }
  /** @type {Map<string, {machine: string, extra: number}>} open copies holding room for the server and players their test will start (Room.weight) */
  const reserved = new Map();
  /**
   * Room held on a copy's machine for the Studios its multi-client test starts (a server and players), beyond the copy
   * itself; 0 lets it go. A copy that closed holds nothing. @param {string} target @param {number} extra
   */
  const reserve = (target, extra) => {
    if (extra > 0) reserved.set(target, { machine: target.slice(0, Math.max(0, target.indexOf(':'))), extra });
    else if (reserved.delete(target)) wake();
  };
  /**
   * Slots multi-client tests take on a machine beside their copies' own (testExtraSlots): room held for tests that have
   * not started, in open copies (reserve) and those being made, and the tests running in this process list, each once.
   * TEST_COPIES_COUNT_PLAY_PROCESSES. @param {string} machine @param {import('../../machines/placeHost.js').PlaceProcess[]} procs
   */
  const testSlots = (machine, procs) => {
    const open = list().filter((c) => c.machine === machine);
    const live = new Set(list().map((c) => c.target));
    /** @type {Map<string, number>} */
    const held = new Map();
    for (const [target, r] of reserved) { if (!live.has(target)) reserved.delete(target); else if (r.machine === machine) held.set(target, r.extra); }
    let n = startingOn(machine).reduce((a, x) => a + (x.extra ?? 0), 0);
    for (const t of playTestsOf(procs)) {
      const edit = procs.find((p) => p.pid === t.editPid);
      const copy = open.find((c) => (c.pid && c.pid === t.editPid) || sameFile(c.file, edit?.file ?? t.file));
      // Started from a Studio that takes no slot here (no test copy, or a copy gone from under it): one for every Studio.
      if (!copy && !(edit && isTestCopyFile(edit.file))) { n += t.studios; continue; }
      n += testExtraSlots(t.studios, held.get(copy?.target ?? ''));
      held.delete(copy?.target ?? '');
    }
    for (const extra of held.values()) n += extra;
    return n;
  };
  /** The machine a call asks for, or null for any. @param {Record<string, *>} args */
  const askedOf = (args) => String(args.machine ?? '').trim() || null;
  /** @type {Promise<unknown>} */
  let pickChain = Promise.resolve();
  /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
  const oneAtATime = (fn) => {
    const run = pickChain.then(fn);
    pickChain = run.catch(() => {});
    return run;
  };
  /**
   * @typedef {{machine: string, open: number, limit: number, held?: {open: number, starting: number, players: number, other: number, blender: number}, ahead?: boolean}} Full
   *   a machine with no room under testCopies.maxPerMachine: open is everything that takes room there, held what it is;
   *   ahead: it has room, which someone earlier in the line waits for (keptFor)
   */
  /**
   * A full machine in words for agents: "'<machine>': N of M in use (N open, N starting, N for a multiplayer
   * test's server and players)", so a "full" answer agrees with the Devices card's "N of M" and its rows. @param {Full} f
   */
  const fullTextOf = (f) => `'${f.machine}': ${f.open} of ${f.limit} in use${f.held && f.open ? ` (${inUseText(f.held)})` : ''}${f.ahead ? ', and someone ahead in line waits for the rest' : ''}`;
  /** @type {Set<() => void>} waiters for room, woken when a slot frees */
  const wakers = new Set();
  const wake = () => { for (const w of [...wakers]) w(); };
  /** Sleeps up to ms, or until a slot frees. @param {number} ms */
  const nap = async (ms) => {
    const ac = new AbortController();
    const done = () => ac.abort();
    wakers.add(done);
    try { await sleep(ms, ac.signal); } finally { wakers.delete(done); }
  };
  /** @type {Set<string>} machines whose sign-in check ran past TEST_COPIES_PICK_SIGN_IN_WAIT_MS and is still running */
  const slowSignIn = new Set();
  /** @param {string} machine */
  const startingOn = (machine) => [...starting].filter((s) => s.machine === machine);

  /**
   * The test copy file a Studio process has open: the one on its command line, or its copy's when it started empty
   * (testCopies.keepStudioOpen) and names none. Null for any other Studio.
   * @param {string} machine @param {{pid?: number, file?: string|null, placeId?: number|null}} p @returns {string|null}
   */
  const copyFileOf = (machine, p) => {
    if (p.file || p.placeId) return isTestCopyFile(p.file) ? /** @type {string} */ (p.file) : null;
    return list().find((c) => c.machine === machine && c.pid != null && c.pid === p.pid)?.file ?? null;
  };

  /** @type {Map<string, number>} machine -> test-copy Studio processes with no copy of the gateway's, as last listed (TEST_COPIES_COUNT_UNTRACKED_PROCESSES) */
  const untracked = new Map();
  /**
   * Notes the test-copy processes on a machine that no copy accounts for: not a copy in the registry, not one being made
   * or launched. A copy that was closed but would not exit stays here until its process is gone.
   * @param {string} machine @param {{file?: string|null, pid?: number}[]} procs
   */
  function noteUntracked(machine, procs) {
    const mine = list().filter((c) => c.machine === machine && c.file);
    const making = startingOn(machine).filter((s) => s.file);
    const warmPids = warmPidsOn(machine);
    const openingWarmPids = startingWarmPidsOn(machine);
    const stray = procs.filter((p) => isTestCopyFile(p.file)
      && !warmPids.has(p.pid)
      && !openingWarmPids.has(p.pid)
      && !mine.some((c) => sameFile(c.file, /** @type {string} */ (p.file)) || (c.pid != null && c.pid === p.pid))
      && !making.some((s) => sameFile(/** @type {string} */ (s.file), /** @type {string} */ (p.file)))
      && !launcher.isStarting?.(machine, /** @type {string} */ (p.file)));
    const before = untracked.get(machine) ?? 0;
    if (stray.length) untracked.set(machine, stray.length); else untracked.delete(machine);
    if (stray.length !== before) {
      activity.event({ type: 'test-copy', machine, message: stray.length
        ? `${stray.length} test-copy Studio ${stray.length === 1 ? 'process' : 'processes'} on '${machine}' with no copy of the gateway's (pid ${stray.map((p) => p.pid).join(', ')}): ${stray.length === 1 ? 'it takes' : 'they take'} room under testCopies.maxPerMachine until ${stray.length === 1 ? 'it exits' : 'they exit'}`
        : `no test-copy Studio processes without a copy left on '${machine}'` });
    }
  }

  /** What takes a machine's slots: the registry's live copies, those still being made, and Blender. @param {string} machine */
  const openOn = (machine) => list().filter((c) => c.machine === machine && c.state !== 'built').length + startingOn(machine).filter((s) => !s.file).length + blenderOn(machine);
  /** openOn in parts, for the "full" texts (inUseText). @param {string} machine */
  const openHeld = (machine) => ({ open: list().filter((c) => c.machine === machine && c.state !== 'built').length, starting: startingOn(machine).filter((s) => !s.file).length, players: 0, other: 0, blender: blenderOn(machine) });

  /**
   * The machine for a copy; {full} when the only obstacle is
   * testCopies.maxPerMachine (the caller waits for room); {passing} when
   * its machines are only gone for now (the refusal, not recorded yet, and
   * why); or the refusal.
   * With record, records a Decision for every machine passed over.
   * @param {string|null} asked @param {boolean} record @param {number} [weight] Studios the copy will run there at once (Room.weight)
   * @param {{trial?: boolean, blender?: BlenderAsk, kept?: Set<string>}} [o] trial: the trial of a machine out of the
   *   playtest pool (Room.trial); blender: it is for a Blender job, which brings its own machines
   *   and weight and needs no sign-in; kept: machines whose room is someone's ahead in the line (keptFor)
   * @returns {Promise<{machine: string, reach: Reach}|{refusal: Record<string, *>}|{full: Full[]}|{passing: Omit<DecisionInit, 'action'>, why: string}>}
   */
  async function pickMachine(asked, record, weight = 1, { trial = false, blender, kept } = {}) {
    const what = blender ? 'a Blender job' : 'a test copy';
    const ids = router.enabled().map((/** @type {*} */ b) => b.id);
    /** @type {Record<string, {copies: number, queue: number, signIn?: 'signed_in'|'signed_out'|'unknown'}>} */
    const state = {};
    await Promise.all(ids.map(async (/** @type {string} */ id) => {
      const out = state[id] = { copies: openOn(id), queue: deps.queueLength?.(id) ?? 0 };
      if (signIn && !blender) {
        // One slow machine must not hold every pick (TEST_COPIES_PICK_SIGN_IN_WAIT_MS): past the wait, what is known so far.
        const slow = Symbol('slow');
        /** @type {NodeJS.Timeout|undefined} */
        let timer;
        // A check that already ran past the wait is not waited for again by the picks behind it.
        const late = new Promise((resolve) => { timer = setTimeout(() => resolve(slow), slowSignIn.has(id) ? 0 : TEST_COPIES_PICK_SIGN_IN_WAIT_MS); });
        const checking = signIn.problemNow(id).catch(() => null);
        const problem = await Promise.race([checking, late]).finally(() => clearTimeout(timer));
        if (problem === slow && !slowSignIn.has(id)) {
          slowSignIn.add(id);
          void checking.finally(() => slowSignIn.delete(id));
        }
        Object.assign(out, { signIn: problem === slow ? (signIn.problem(id) ? 'signed_out' : signIn.stateOf(id)) : problem ? 'signed_out' : signIn.stateOf(id) });
      }
    }));
    if (blender) {
      const found = blender.machines();
      if (found.refusal) return found.passing ? { passing: found.refusal, why: found.why ?? found.refusal.summary } : { refusal: refuse(found.refusal) };
      return firstWithRoom(found.candidates, []);
    }
    const pick = router.pickPlaytestMachines({ asked, state, trial });
    /** @type {Full[]} */
    const full = pick.skipped.filter((s) => s.decision.rule === 'testCopies.maxPerMachine')
      .map((s) => ({ machine: s.machine, open: Number(s.decision.detail?.open), limit: Number(s.decision.detail?.limit), held: openHeld(s.machine) }));
    if (pick.refusal && full.length) return { full };
    if (record) for (const s of pick.skipped) activity.decide(s.decision);
    if (pick.refusal?.constant === 'signIn.SIGN_IN_REFUSE_LAUNCHES' && pick.refusal.machine) {
      // v2's wording, the one sentence the alert and gateway_status show too.
      const machine = pick.refusal.machine;
      return { refusal: refuse({ ...pick.refusal, detail: { ...pick.refusal.detail, signedOut: signedOutMessage(machine) } }, { signed_out: true }) };
    }
    if (pick.refusal && pick.passing) return { passing: pick.refusal, why: pick.skipped.map((/** @type {{reason: string}} */ s) => s.reason).join('; ') };
    if (pick.refusal) return { refusal: refuse(pick.refusal) };
    return firstWithRoom(pick.candidates, full);

    /**
     * The first of these machines with room; {full} when only room is missing.
     * @param {string[]} candidates best first @param {Full[]} full machines already known to be full
     * @returns {ReturnType<typeof pickMachine>}
     */
    async function firstWithRoom(candidates, full) {
      /** @type {string[]} */
      const reasons = [];
      /** @type {DecisionInit|null} */
      let last = null;
      /** A machine's Studios could not be listed: it did not answer this time. */
      let unlisted = false;
      for (const machine of candidates) {
        const reach = hostFor(machine);
        if ('problem' in reach) { last = reach.problem; reasons.push(reach.problem.summary); continue; }
        const limit = rules.get('testCopies.maxPerMachine', { machine });
        if (limit === null) return { machine, reach };
        // Running copies, plus the ones still being made (a launched one is
        // counted once: by its slot until open() returns, then as a process).
        const mine = startingOn(machine);
        /** @type {number} */
        let open;
        /** @type {Full['held']} what takes the room, for the "full" texts (inUseText) */
        let held;
        try {
          const procs = await reach.host.listStudioProcesses();
          if (TEST_COPIES_COUNT_UNTRACKED_PROCESSES) noteUntracked(machine, procs);
          // A test's server and clients name the copy's file too: they are counted as its test (testSlots), never as copies.
          const warmPids = warmPidsOn(machine);
          const openingWarmPids = startingWarmPidsOn(machine);
          const running = procs.filter((p) => {
            const file = isPlayProcess(p) || warmPids.has(p.pid) || openingWarmPids.has(p.pid) ? null : copyFileOf(machine, p);
            return file && !mine.some((s) => s.file && sameFile(s.file, file));
          }).length;
          const other = Math.min(running, untracked.get(machine) ?? 0);
          // TEST_COPIES_COUNT_PLAY_PROCESSES: a multi-client test's server and clients take room as copies do, from the
          // moment its copy is picked (held room), not only once they run.
          const players = TEST_COPIES_COUNT_PLAY_PROCESSES ? testSlots(machine, procs) : 0;
          const blenderSlots = blenderOn(machine);
          held = { open: running - other, starting: mine.length, players, other, blender: blenderSlots };
          open = running + mine.length + players + blenderSlots;
        } catch (e) {
          last = { rule: 'testCopies.maxPerMachine', machine, summary: `Could not check the Studios open on '${machine}'`, agentText: `Could not check the Studios open on '${machine}': ${errorText(e)}`, detail: { machine } };
          reasons.push(`could not check the Studios open on '${machine}'`);
          unlisted = true;
          continue;
        }
        // A test of more Studios than the machine ever allows at once has it to itself: waiting would never end.
        const roomy = open + Math.min(blender ? blender.weight(machine) : weight, limit) <= limit;
        if (roomy && !kept?.has(machine)) {
          // playtests.order: with an order set, each pick says where the machine stands in it and how much room it had.
          const order = /** @type {string[]} */ (rules.get('playtests.order') ?? []);
          if (record && order.length && !asked && !blender) activity.decide({ rule: 'playtests.order', action: 'other', machine, summary: pickedText(machine, order, limit - open, limit), detail: { machine, order, free: limit - open, limit } });
          return { machine, reach };
        }
        const f = { machine, open, limit, held, ...(roomy ? { ahead: true } : {}) };
        full.push(f);
        reasons.push(fullTextOf(f));
        if (record && candidates.length > 1) activity.decide({ rule: 'testCopies.maxPerMachine', action: 'skip', machine, summary: `Passed over ${fullTextOf(f).replace(':', ` for ${what}:`)}`, detail: { machine, open, limit, ...held } });
      }
      if (full.length) return { full };
      /** @type {Omit<DecisionInit, 'action'>} */
      const none = candidates.length === 1 && last ? last
        : { rule: blender ? 'blender.allowed' : 'machines.mode', summary: `Refused ${what}: no machine can take one (${reasons.join('; ')})`, agentText: blender ? BLENDER_NO_MACHINE_TEXT : AGENT_TEXT_REFUSALS_NO_PLAYTEST_MACHINE_FREE, detail: { reasons: reasons.join('; '), fault: 'gateway', hub: router.hub() ? `'${router.hub()}'` : 'the hub' } };
      return unlisted ? { passing: none, why: reasons.join('; ') } : { refusal: refuse(none) };
    }
  }

  /**
   * The machines a run_playtest copy may go to now, best first (run_playtest keeps its slots per machine): "Playtests
   * here" on, enabled, connected, signed in as last checked, open_test_copy and agents' Play on, and reachable. A machine full under
   * testCopies.maxPerMachine stays in: claim() waits for room there. Synchronous: no machine is asked anything.
   * @param {{trial?: boolean}} [o] trial: a machine out of the playtest pool counts too
   * @returns {string[]}
   */
  const playtestMachines = ({ trial = false } = {}) => pickNow(trial).candidates.filter((/** @type {string} */ m) => !('problem' in hostFor(m)));

  /** Why each machine that only failed too often takes no copy now (playtests.takeOutFailingMachines): runs wait for its trial. @returns {string[]} */
  const machinesOut = () => pickNow(false).skipped.filter((/** @type {import('../../core/playtestPick.js').Skipped} */ s) => s.decision.rule === 'playtests.takeOutFailingMachines').map((/** @type {{reason: string}} */ s) => s.reason);

  /** Every machine in Playtest or Both mode that takes no copy now, and why, for the texts of runs that wait. @returns {{machine: string, reason: string}[]} */
  const machinesAway = () => pickNow(false).skipped.map((/** @type {{machine: string, reason: string}} */ s) => ({ machine: s.machine, reason: s.reason }));

  /** Where a copy could go from what is known now, room left aside. @param {boolean} trial @returns {import('../../core/playtestPick.js').Pick} */
  function pickNow(trial) {
    /** @type {Record<string, {copies: number, queue: number, signIn?: 'signed_in'|'signed_out'|'unknown'}>} */
    const state = {};
    for (const b of router.enabled()) {
      state[b.id] = { copies: 0, queue: 0, ...(signIn ? { signIn: signIn.problem(b.id) ? 'signed_out' : signIn.stateOf(b.id) } : {}) };
    }
    return router.pickPlaytestMachines({ state, trial });
  }

  /** @type {Place[]} copies waiting for room, first come first served (TEST_COPIES_ROOM_FIRST_COME_FIRST_SERVED) */
  const roomQueue = [];
  /**
   * Whether a newcomer asking for this machine waits behind someone already in line: only behind those asking for the
   * same machine or for any. One that may go to any machine does not wait behind those asking for one: a full Mac would
   * hold it, and everyone behind it, while other machines stand empty. keptFor keeps their machines' room for them.
   * Blender jobs wait behind Blender jobs and copies behind copies; between the two, keptFor holds back only the room itself.
   * @param {string|null} asked @param {Place} place this call's place in line, if it is in it
   */
  const aheadOf = (asked, place) => {
    const at = roomQueue.indexOf(place);
    return (at < 0 ? roomQueue : roomQueue.slice(0, at)).filter((t) => Boolean(t.blender) === Boolean(place.blender) && (t.asked === null || t.asked === asked));
  };
  /**
   * The machines whose room is kept for someone ahead in the line. For one that may go to any machine: those that copies
   * (or Blender jobs) of its own kind ahead of it ask for. And those of the other kind: a waiting Blender job needs several
   * slots at once, which copies taking each one as it frees would never leave it, so its nearest machine (Place.near) is
   * its own until it goes; and a Blender job takes no room a copy ahead of it waits for. Every other machine stays open to
   * both. @param {Place} place @returns {Set<string>}
   */
  const keptFor = (place) => {
    const at = roomQueue.indexOf(place);
    const ahead = (at < 0 ? roomQueue : roomQueue.slice(0, at)).filter((t) => !t.away && (Boolean(t.blender) !== Boolean(place.blender) || (place.asked === null && t.asked !== null)));
    return new Set(ahead.flatMap((t) => (t.asked ? [t.asked] : t.blender ? (t.near ? [t.near] : []) : router.playtestMachines())));
  };
  /** Leaves the line, if it is in it (room taken, refused or given up): the next one looks at once. @param {Place} place */
  const leaveLine = (place) => {
    const at = roomQueue.indexOf(place);
    if (at < 0) return;
    roomQueue.splice(at, 1);
    wake();
  };

  /**
   * Picks a machine and takes a slot on it, waiting while every machine that
   * could take the copy is full: up to TEST_COPIES_ROOM_WAIT_MS, or as long as
   * room.waitMs says (run_playtest: until room frees). Waiters take room in
   * the order they came (TEST_COPIES_ROOM_FIRST_COME_FIRST_SERVED): a newcomer
   * queues behind anyone waiting. room.giveUp ends the wait with its reason
   * (an update), also when room was found just then; room.onWait hears the
   * place in line after each look. A copy that is in line keeps its place
   * while its machines are only gone for now (a dropped connection), for as
   * long as it would have waited for room; one that is not in line yet is
   * told at once. run_playtest's copies are too: its run asks another machine.
   * The caller must release the slot (starting.delete) when done.
   * @param {string|null} asked @param {Room} [room] @param {boolean} [scripted] run_playtest's copy (it came with a room)
   * @returns {Promise<{machine: string, reach: Reach, slot: {machine: string, file: string|null}, waited: number}|{refusal: Record<string, *>}>}
   */
  async function claim(asked, room = {}, scripted = false) {
    const started = now();
    const waitMs = room.waitMs ?? TEST_COPIES_ROOM_WAIT_MS;
    /** This call's place in roomQueue, once it waits. @type {Place} */
    const place = room.place ?? { asked };
    let ticketed = false;
    try {
      for (let attempt = 0; ; attempt++) {
        // Someone came first: room that frees is theirs, so a newcomer does not even look.
        // (A trial takes nobody's: only it may go to its machine.)
        const behind = !room.trial && TEST_COPIES_ROOM_FIRST_COME_FIRST_SERVED && aheadOf(asked, place).length > 0;
        const got = behind ? null : await oneAtATime(async () => {
          const picked = await pickMachine(asked, attempt === 0 && !room.trial, Math.max(1, room.weight ?? 1), { trial: room.trial === true, kept: keptFor(place) });
          if (!('machine' in picked)) return picked;
          const slot = { machine: picked.machine, file: null, extra: Math.max(0, (room.weight ?? 1) - 1), scripted };
          starting.add(slot);
          return { ...picked, slot };
        });
        const waited = now() - started;
        if (got && 'slot' in got) {
          // Given up while this look was under way: the room goes to the next one, no copy is made.
          const why = room.giveUp?.();
          if (why) {
            starting.delete(got.slot);
            wake();
            return { refusal: { ok: false, error: why, ended: true } };
          }
          room.onClaimed?.();
          if (attempt > 0) activity.event({ type: 'test-copy', machine: got.machine, message: `room for a test copy on '${got.machine}' after waiting ${Math.round(waited / SECOND)}s` });
          return { ...got, waited };
        }
        if (got && 'refusal' in got) return got;
        const away = got && 'passing' in got ? got : null;
        if (room.trial) return { refusal: { ok: false, error: away ? away.why : got && 'full' in got ? got.full.map(fullTextOf).join('; ') : 'no room there' } };
        if (away && (scripted || !roomQueue.includes(place) || waited >= waitMs)) return { refusal: refuse(away.passing) };
        if (!roomQueue.includes(place)) roomQueue.push(place);
        if (away && !place.away) {
          activity.event({ type: 'test-copy', ...(asked ? { machine: asked } : {}), message: `a test copy waiting for room keeps its place in line: ${away.why}` });
          place.away = true;
          wake();
        } else if (got && !away) place.away = false;
        const ahead = aheadOf(asked, place).length;
        const full = got && 'full' in got ? got.full : null;
        const fullText = away ? away.why : full ? full.map(fullTextOf).join('; ') : `${ahead} test ${ahead === 1 ? 'copy is' : 'copies are'} already waiting for room`;
        const first = full?.[0];
        const detail = { machine: first?.machine ?? asked ?? '', open: first?.open ?? null, limit: first?.limit ?? null, seconds: Number.isFinite(waitMs) ? Math.round(waitMs / SECOND) : null, ahead };
        if (attempt === 0 && !away) {
          activity.decide({ rule: 'testCopies.maxPerMachine', action: 'hold', machine: detail.machine || undefined, summary: `Holding a test copy ${detail.seconds === null ? 'until room frees' : `up to ${detail.seconds}s`}: ${fullText}`, detail });
        }
        room.onWait?.({ position: ahead + 1, machine: detail.machine, open: detail.open, limit: detail.limit, why: fullText });
        // TEST_COPIES_TICKET_AFTER_ROOM_WAIT: past TEST_COPIES_ROOM_WAIT_MS open_test_copy answers a ticket, and this wait goes on.
        if (room.onTicket && !ticketed && waited >= TEST_COPIES_ROOM_WAIT_MS) { ticketed = true; room.onTicket(); }
        const why = room.giveUp?.();
        if (why) return { refusal: { ok: false, error: why, ended: true } };
        if (waited >= waitMs) {
          const agentText = fill(got ? TEST_COPIES_ROOM_WAIT_TEXT : TEST_COPIES_ROOM_QUEUE_TEXT, { full: fullText, ahead, seconds: Math.round(waited / SECOND) });
          return { refusal: refuse({ rule: 'testCopies.maxPerMachine', machine: detail.machine || undefined, summary: `Refused a test copy: ${fullText}, after waiting ${Math.round(waited / SECOND)}s`, agentText, detail }) };
        }
        await nap(Math.min(TEST_COPIES_ROOM_POLL_MS, waitMs - waited, room.onTicket && !ticketed ? Math.max(0, TEST_COPIES_ROOM_WAIT_MS - waited) : Infinity));
      }
    } finally {
      leaveLine(place);
    }
  }

  // ------------------------------------------------------------ Blender jobs (run_blender)

  /**
   * Room for a Blender job (features/blender), in the same line as test copies, so the two never overfill a machine
   * together: waits until one of its machines has blender.slots free, or gives up when ask.giveUp says why or no machine
   * could take it. Empty Studios kept open there make way. release() gives the room back.
   * @param {BlenderAsk} ask
   * @returns {Promise<{machine: string, slots: number, release: () => void}|{refusal: Record<string, *>}>}
   */
  async function claimBlender(ask) {
    /** @type {Place} */
    const place = { asked: ask.asked, blender: true, near: null };
    try {
      for (let attempt = 0; ; attempt++) {
        const gone = ask.giveUp?.();
        if (gone) return { refusal: { ok: false, error: gone, ended: true } };
        const behind = aheadOf(ask.asked, place).length;
        const got = behind ? null : await oneAtATime(async () => {
          const picked = await pickMachine(ask.asked, attempt === 0, 1, { blender: ask, kept: keptFor(place) });
          if (!('machine' in picked) || ask.giveUp?.()) return picked;
          const limit = rules.get('testCopies.maxPerMachine', { machine: picked.machine });
          const weight = ask.weight(picked.machine);
          /** @type {BlenderSlot} */
          const slot = { id: ask.id, machine: picked.machine, slots: limit === null ? weight : Math.min(weight, Number(limit)), purpose: ask.purpose, since: new Date(now()).toISOString() };
          blenders.add(slot);
          return { slot };
        });
        if (got && 'slot' in got) {
          const { slot } = got;
          const { machine } = slot;
          const kept = warmOn(machine).length + comingOn(machine).length;
          void trimWarm(machine, warmRoom(machine), 'Blender needs its room');
          return {
            machine, slots: slot.slots,
            release: () => {
              if (!blenders.delete(slot)) return;
              wake();
              if (kept) startEmpty(machine);
            },
          };
        }
        if (got && 'refusal' in got) return got;
        // A machine only gone for now is waited for by a job in line; one that just came hears so at once.
        if (got && 'passing' in got && !ask.patient && !roomQueue.includes(place)) return { refusal: refuse(got.passing) };
        const full = got && 'full' in got ? got.full : null;
        place.away = Boolean(got && 'passing' in got);
        place.near = full ? full.reduce((a, b) => (b.limit - b.open > a.limit - a.open ? b : a)).machine : null;
        const why = got && 'passing' in got ? got.why : full ? full.map(fullTextOf).join('; ') : `${behind} Blender ${behind === 1 ? 'job is' : 'jobs are'} already waiting for room`;
        if (!roomQueue.includes(place)) {
          roomQueue.push(place);
          activity.decide({ rule: 'testCopies.maxPerMachine', action: 'hold', machine: ask.asked ?? place.near ?? undefined, summary: `Holding a Blender job until room frees: ${why}`, detail: { machine: ask.asked ?? place.near ?? '', why } });
        }
        ask.onWait?.(why);
        await nap(TEST_COPIES_ROOM_POLL_MS);
      }
    } finally {
      leaveLine(place);
    }
  }

  // ------------------------------------------------------------ open_test_copy

  /**
   * The place a copy is made from: a place_file on the hub (a reference copy when it is not one of the project's own
   * places, or no project was named: TEST_COPIES_REFERENCE_NO_PROJECT), else a published place id (the project's own by
   * default). A refusal when it can't be.
   * @param {Project|null} project null only with a place_file @param {Record<string, *>} args
   * @returns {{placeId: number|null, placeFile: string|null, reference: string|null}|{refusal: Record<string, *>}}
   */
  function placeOf(project, args) {
    if (args.place_file != null && String(args.place_file).trim()) {
      const placeFile = path.resolve(String(args.place_file).trim());
      if (TEST_COPIES_PLACE_FILE_HUB_ONLY && !isPlaceFile(placeFile)) return { refusal: refuse({ constant: 'testCopies.TEST_COPIES_PLACE_FILE_HUB_ONLY', summary: 'Refused a test copy: place_file is not a place file', agentText: 'place_file must be a .rbxl or .rbxlx file on the hub PC.' }) };
      if (!fs.existsSync(placeFile)) return { refusal: refuse({ constant: 'testCopies.TEST_COPIES_PLACE_FILE_HUB_ONLY', summary: `Refused a test copy: no file at '${placeFile}' on the hub`, agentText: `There is no file at '${placeFile}' on the hub PC.` }) };
      // TEST_COPIES_REFERENCE_NO_PROJECT: nothing to compare the file with; it is only itself.
      if (!project) return { placeId: null, placeFile, reference: placeFileName(placeFile) || baseName(placeFile) };
      // TEST_COPIES_PLACE_FILE_MATCHES_PROJECT: a file named for another place or project is not this project's.
      const wrong = TEST_COPIES_PLACE_FILE_MATCHES_PROJECT ? placeFileMismatch(project, placeFile, servedPlaceIds(project), deps.projects.list?.() ?? []) : null;
      if (wrong) {
        const other = wrong.placeId ? `place ${wrong.placeId}` : /** @type {string} */ (wrong.other);
        return { refusal: refuse({
          constant: 'testCopies.TEST_COPIES_PLACE_FILE_MATCHES_PROJECT', summary: `Refused a test copy of ${project.name} from ${baseName(placeFile)}: it looks like ${other}`,
          agentText: fill(TEST_COPIES_PLACE_FILE_MATCHES_PROJECT_TEXT, { file: baseName(placeFile), other, project: project.name }),
          detail: { project: project.id, placeFile },
        }) };
      }
      // TEST_COPIES_REFERENCE_COPIES: a place that isn't one of the project's own is a reference copy, named after its file.
      const reference = TEST_COPIES_REFERENCE_COPIES && !isOwnPlaceFile(project, placeFile, servedPlaceIds(project)) ? placeFileName(placeFile) || baseName(placeFile) : null;
      return { placeId: null, placeFile, reference };
    }
    if (!project) return { refusal: { ok: false, error: TEST_COPIES_REFERENCE_NO_PROJECT_TEXT, fault: 'yours' } };
    const placeId = args.place_id != null ? Number(args.place_id) : projectPlaceId(project);
    if (!Number.isSafeInteger(placeId) || /** @type {number} */ (placeId) <= 0) {
      return { refusal: refuse({ constant: 'testCopies.TEST_COPIES_PLACE_ID_FROM_PROJECT', summary: `Refused a test copy of ${project.name}: no place to copy`, agentText: fill(TEST_COPIES_PLACE_ID_FROM_PROJECT_TEXT, { project: project.name }) }) };
    }
    // TEST_COPIES_ONLY_PROJECT_PLACES: never another game's place under this project's name.
    const served = servedPlaceIds(project);
    if (TEST_COPIES_ONLY_PROJECT_PLACES && served.length && !served.includes(/** @type {number} */ (placeId))) {
      return { refusal: refuse({
        constant: 'testCopies.TEST_COPIES_ONLY_PROJECT_PLACES', summary: `Refused a test copy of ${project.name} from place ${placeId}: ${project.name} serves only ${served.join(', ')}`,
        agentText: fill(TEST_COPIES_ONLY_PROJECT_PLACES_TEXT, { placeId, project: project.name, served: served.map((id) => `place ${id}`).join(' or ') }),
        detail: { project: project.id, placeId, servePlaceIds: served.join(', ') },
      }) };
    }
    return { placeId: /** @type {number} */ (placeId), placeFile: null, reference: null };
  }

  /**
   * Makes, delivers and opens a copy. Answers v2's shape plus `purpose`. The hub's Studios of the place are saved first
   * (saveFirst), before the copy waits for room or takes it, unless callCtx.saved brings that save (run_playtest starts
   * it when its run joins its line).
   * @param {Record<string, *>} args the call's arguments (intent may already be stripped)
   * @param {{intent?: string, rawArgs?: Record<string, *>, room?: Room, saved?: HubSave|Promise<HubSave>, agentRoom?: Room, codeFrom?: CodeFrom}} [callCtx] the raw call, so the
   *   purpose can fall back to its intent; room: how a caller inside the gateway waits for room (run_playtest); saved: the
   *   pre-copy save already made for this copy; agentRoom: open_test_copy's own wait (its ticket, openForAgent);
   *   codeFrom: a run's frozen code, synced into the copy in place of the project's live one
   */
  async function open(args = {}, callCtx = {}) {
    const purpose = purposeFrom({ ...args, intent: callCtx.intent ?? callCtx.rawArgs?.intent ?? args.intent });
    // GATEWAY_MODE: the router refuses open_test_copy first; this covers callers inside the gateway (run_playtest).
    const observing = guard.blocked('open_test_copy', { summary: 'Did not make a test copy: observe mode' });
    if (observing) return { ok: false, error: observing.forAgent(), fault: refusalFault(observing, observing.forAgent()) };
    const hub = router.hub();
    if (!hub) return refuse({ rule: 'machines.hub', summary: 'Refused a test copy: there is no hub machine', agentText: 'There is no hub machine: the gateway has no local backend to build on.' });
    // TEST_COPIES_REFERENCE_NO_PROJECT: a place file on its own needs no project; its harness would.
    const named = args.project != null && String(args.project).trim() !== '';
    if (TEST_COPIES_REFERENCE_NO_PROJECT && !named && args.harness === true) return { ok: false, error: TEST_COPIES_HARNESS_NEEDS_PROJECT_TEXT, fault: 'yours' };
    const found = TEST_COPIES_REFERENCE_NO_PROJECT && !named ? null : deps.projects.find(args.project);
    if (found && 'error' in found) return { ok: false, error: found.error, fault: 'yours' };
    // The user's list of places no copy is made of: refused before anything is saved, downloaded or waited for. A file
    // with no project is judged by the place its own name says.
    const offLimits = () => {
      const of = found?.project ?? null;
      const banned = bannedPlace(of ?? { id: '', name: '' }, args, rules.get('playtests.placesAgentsCantPlaytest'));
      return banned ? refuse({ rule: 'playtests.placesAgentsCantPlaytest', summary: `Refused a test copy${of ? ` of ${of.name}` : ''}: place ${banned} is on the Places agents can't playtest list`, detail: { place: banned, project: of?.id ?? null } }) : null;
    };
    const listed = offLimits();
    if (listed) return listed;
    const place = placeOf(found ? found.project : null, args);
    if ('refusal' in place) return place.refusal;
    /** @type {Project} */
    const project = found ? found.project : { id: '', name: place.reference ?? '' };
    // TEST_COPIES_SAVE_HUB_STUDIOS_FIRST: before any room is taken or waited for, so a slow save holds none.
    const saved = place.placeId ? await (callCtx.saved ?? saveFirst(project.id, { placeId: place.placeId })) : null;
    const scripted = Boolean(callCtx.room);
    const room = callCtx.room ?? callCtx.agentRoom;
    room?.onSaved?.(saved);

    // Where it goes. open: false only builds and delivers it, as v2.
    const asked = askedOf(args);
    if (args.open === false) {
      // TOOLS_MACHINE_ARGUMENT: not to a machine whose tool switches turn open_test_copy or agents' Play off (a named one the router refused already).
      const machine = asked || router.playtestMachines().find((/** @type {string} */ id) => !router.toolsOff(id).here.some((/** @type {string} */ tool) => tool === 'open_test_copy' || tool === 'start_stop_play')) || hub;
      const r = hostFor(machine);
      if ('problem' in r) return refuse(r.problem);
      return make({ args, purpose, hub, project, place, saved, machine, reach: r, slot: null, waited: 0 });
    }
    // The list again while the copy waits, for room and for its launch turn: a place put on it meanwhile gets no copy.
    /** @type {Record<string, *>|null} */
    let barred = null;
    const beforeLaunch = room?.beforeLaunch;
    /** @type {Room} */
    const waiting = {
      ...room,
      giveUp: () => room?.giveUp?.() ?? (barred ??= offLimits())?.error,
      ...(beforeLaunch ? { beforeLaunch: async (on) => { await beforeLaunch(on); barred ??= offLimits(); if (barred) throw new Error(barred.error); } } : {}),
    };
    const picked = await claim(asked, waiting, scripted);
    if ('refusal' in picked) return barred ?? picked.refusal;
    try {
      const made = await openClaimed(picked, { args, purpose, hub, project, place, saved, scripted, room: waiting, callCtx });
      return barred ?? made;
    } catch (e) {
      if (barred) return barred;
      throw e;
    }
  }

  /**
   * The trial of a machine out of the playtest pool (playtests.takeOutFailingMachines): a copy of an empty place opened
   * there as any copy is, in room of its own and at its turn between Studio starts. refused: none was opened (the machine
   * is full, away or signed out), which says nothing about it.
   * @param {string} machine @param {{purpose: string, run: string, wanted: () => boolean, weight?: number}} o  weight: the Studios it will run there at once (Room.weight)
   * @returns {Promise<Record<string, *>>}
   */
  async function openTrial(machine, { purpose, run, wanted, weight = 1 }) {
    const hub = router.hub();
    if (!hub || guard.blocked('open_test_copy', { summary: `Did not try '${machine}' out for playtests: observe mode` })) return { ok: false, refused: true, error: 'the gateway opens no Studio now' };
    const picked = await claim(machine, { trial: true, weight });
    if ('refusal' in picked) return { ...picked.refusal, refused: true };
    const placeFile = path.join(dataDir, 'trial.rbxlx');
    writeFileAtomic(placeFile, TEST_COPIES_TRIAL_PLACE);
    const value = await openClaimed(picked, { args: {}, purpose, hub, project: { id: '', name: 'Playtest trial' }, place: { placeId: null, placeFile, reference: null }, saved: null, scripted: false, room: { run, wanted }, callCtx: {} });
    return { ...value, refused: value.opened?.status === 'refused' || value.opened?.signed_out === true || value.stage === 'build' };
  }

  /**
   * Makes and opens a copy in the room claim() took, and gives that room back once it is open (or was not).
   * @param {{machine: string, reach: Reach, slot: {machine: string, file: string|null, extra?: number}, waited: number}} picked
   * @param {{args: Record<string, *>, purpose: string|null, hub: string, project: Project, place: {placeId: number|null, placeFile: string|null, reference: string|null}, saved: HubSave|null,
   *   scripted: boolean, room?: Room, callCtx: {agentRoom?: Room, codeFrom?: CodeFrom}}} o
   */
  async function openClaimed(picked, { args, purpose, hub, project, place, saved, scripted, room, callCtx }) {
    const { slot } = picked;
    // What it is for, so Devices lists it while it is still being made (beingMade): "N of M" counts it from here.
    Object.assign(slot, { purpose, ...(place.reference ? {} : { project: project.name }), openedAt: new Date(now()).toISOString(), ...(room?.run ? { run: room.run } : {}) });
    try {
      const made = await make({
        args, purpose, hub, project, place, saved, machine: picked.machine, reach: picked.reach, slot, waited: picked.waited,
        // A ticketed open_test_copy (its caller answered already) waits the whole connect time.
        detached: Boolean(callCtx.agentRoom?.detached?.()),
        onLaunched: room?.onLaunched, beforeLaunch: room?.beforeLaunch, wanted: room?.wanted, scripted, run: room?.run, codeFrom: callCtx.codeFrom,
        ticket: callCtx.agentRoom?.detached?.() ? callCtx.agentRoom.ticket : undefined,
      });
      // Its server and players keep their room once the copy is open (reserve), with no moment between where a pick could take it.
      const target = made?.opened?.target_studio_id;
      if (slot.extra && typeof target === 'string' && target) reserve(target, slot.extra);
      return made;
    } finally {
      starting.delete(slot);
      wake();
    }
  }

  /**
   * Waits until a machine that listed no Studio tools lists them: the copy that just connected is the first Studio
   * there (TEST_COPIES_TOOLS_LISTED_WAIT_MS). Past the wait the copy goes on, and a call it can't make says so.
   * @param {string} machine
   */
  async function toolsListed(machine) {
    const until = now() + TEST_COPIES_TOOLS_LISTED_WAIT_MS;
    while (router.studioToolsListed(machine) === null) {
      if (await router.backends.get(machine)?.listToolsIfEmpty?.() || now() >= until) return;
      await sleep(TEST_COPIES_TOOLS_LISTED_POLL_MS);
    }
  }

  /**
   * Builds, delivers and (unless open: false) opens the copy on the chosen machine.
   * @param {{args: Record<string, *>, purpose: string|null, hub: string, project: Project, place: {placeId: number|null, placeFile: string|null, reference: string|null}, saved: HubSave|null,
   *   machine: string, reach: Reach, slot: {machine: string, file: string|null}|null, waited: number, detached?: boolean, onLaunched?: () => void, beforeLaunch?: (machine?: string) => Promise<void>, wanted?: () => boolean, scripted?: boolean, run?: string, ticket?: string, codeFrom?: CodeFrom}} o
   *   saved: the pre-copy save (saveFirst); waited: ms it waited for room; detached: its caller answered already (a ticket), so
   *   the wait for room does not come off the connect wait; scripted: run_playtest's copy (it came with a room), which
   *   run_playtest counts in its own slots (openCount others)
   */
  async function make({ args, purpose, hub, project, place, saved, machine, reach, slot, waited, detached = false, onLaunched, beforeLaunch, wanted, scripted = false, run, ticket, codeFrom }) {
    const { placeId, placeFile, reference } = place;
    if (slot && placeId) Object.assign(slot, { placeId: String(placeId) });
    const started = now();
    // TEST_COPIES_WARN_STALE_CODE: is the project's Rojo sync live in a hub Studio of the place just saved?
    /** @type {string|null} */
    let staleCode = null;
    // A run's own frozen code goes in whatever the live sync does.
    if (placeId && saved && !codeFrom && TEST_COPIES_WARN_STALE_CODE && deps.syncCheck) {
      const windows = saved.windows.map((s) => s.target_studio_id);
      try { staleCode = await deps.syncCheck(project.id, windows); } catch { staleCode = null; }
    }
    /** @type {Awaited<ReturnType<typeof build>>} */
    let copy;
    try { copy = await build(project, { placeId, placeFile, reference }); } catch (e) {
      return { ok: false, stage: 'build', error: errorText(e), ...(reference ? { reference } : { project: project.name }) };
    }
    // TEST_COPIES_STALE_SOURCE_TEXT: which saved place this stale copy is, by when its bytes were first downloaded.
    if (staleCode && placeId) {
      const since = await sameSince(placeId, copy.source.file);
      if (since !== null) staleCode = `${staleCode} ${fill(TEST_COPIES_STALE_SOURCE_TEXT, { placeId, since: clockTime(since) })}`;
    }
    // A project on another machine has its repo there: its commit is not known here. A reference copy holds no project's code.
    const folder = reference ? null : hubFolder(project);
    const git = folder ? await gitState(folder) : null;

    let file = copy.file;
    if (machine !== hub) {
      try { file = (await reach.host.writePlace(copy.name, await fs.promises.readFile(copy.file))).path; } catch (e) {
        return { ok: false, stage: 'deliver', error: `Built ${copy.name} but could not copy it to '${machine}': ${errorText(e)}`, fault: 'gateway', hub_file: copy.file };
      }
    }
    if (slot) slot.file = file;
    const bytes = (await fs.promises.stat(copy.file)).size;
    activity.event({ type: 'test-copy', machine, message: `${reference ? 'Reference copy' : project.name}${git ? ` at ${git.commit}` : ''} on ${placeFile ? baseName(placeFile) : `place ${placeId}`} -> ${machine}:${file}${purpose ? ` (${purpose})` : ''}` });
    /** @type {CopyRecord} */
    const record = { machine, file, target: null, pid: null, placeId: placeId ? String(placeId) : null, project: reference ? null : project.name, projectId: reference ? null : project.id, purpose, openedAt: new Date(started).toISOString(), opened: args.open !== false, kind: reference ? 'reference' : 'test', reference, ...(scripted ? { scripted: true } : {}), ...(run ? { run } : {}), ...(ticket ? { ticket } : {}) };
    registry.set(keyOf(machine, file), record);
    saveRegistry();

    const saveWarning = saved?.status === 'failed';
    const notSaved = saved ? [...saved.windows.filter((w) => !['Saved', 'NotNeeded'].includes(w.status)).map((w) => `${w.target_studio_id} ${w.status}${w.reason ? ` (${w.reason})` : ''}`), ...(saved.reason ? [saved.reason] : [])].join('; ') : '';
    const staleWarning = staleCode
      ? activity.decide({ constant: 'testCopies.TEST_COPIES_WARN_STALE_CODE', action: 'other', machine: hub, summary: `A test copy of ${project.name} may have old code: ${staleCode}`, agentText: staleCode, detail: { project: project.id, placeId } }).forAgent()
      : null;
    const warnings = [
      ...(staleWarning ? [staleWarning] : []),
      ...(saveWarning ? [activity.decide({ constant: 'testCopies.TEST_COPIES_SAVE_HUB_STUDIOS_FIRST', action: 'other', machine: hub, summary: `The hub Studio could not be saved before a copy of place ${placeId}${notSaved ? `: ${notSaved}` : ''}`, detail: { placeId, notSaved } }).forAgent()] : []),
    ];
    /** @type {Record<string, *>} */
    const value = {
      ok: true,
      machine,
      file,
      bytes,
      purpose,
      ...(reference ? { kind: 'reference', reference } : { project: { id: project.id, name: project.name } }),
      snapshot: { ...(placeFile ? { file: placeFile } : { place_id: placeId, downloaded: true, ...(copy.source.via ? { via: copy.source.via } : {}) }), sha256: await hashOf(copy.file) },
      ...(git ? { repo: git } : {}),
      code: reference ? 'the place file as is' : 'the saved place as is: the code Rojo had synced into it when it was saved',
      ...(saved ? { hub_save: { status: saved.status, seconds: saved.seconds, windows: saved.windows, ...(saved.reason ? { reason: saved.reason } : {}) } } : {}),
      ...(warnings.length ? { warning: warnings.join(' ') } : {}),
      ...(staleCode ? { stale_source: true } : {}),
      seconds: Math.round((now() - started) / SECOND * TENTHS) / TENTHS,
    };
    if (args.open !== false) {
      // Time spent waiting for room comes off the default connect wait, so
      // the call still answers before the agent's client gives up.
      const waitSeconds = args.wait_seconds != null ? args.wait_seconds : waited > 0 && !detached ? Math.max(0, Math.round((STUDIO_LAUNCH_WAIT_MS - waited) / SECOND)) : null;
      /** @type {import('../launch/launcher.js').Answer|null} */
      let opened = null;
      // testCopies.keepStudioOpen: the new copy's file opens in an empty Studio kept on its home screen here.
      const warm = typeof launcher.openInWarmWindow === 'function' ? await takeEmpty(machine) : null;
      if (slot) slot.choosing = true;
      if (warm) {
        if (slot) slot.warmPid = warm.pid;
        // A multiplayer test's server and players need the memory other kept Studios hold.
        await trimWarm(machine, warmRoom(machine, slot?.extra ?? 0), 'making room for a test copy');
        const reused = await launcher.openInWarmWindow({ machine, file, testCopy: true }, warm, { ...(onLaunched ? { onLaunched } : {}) });
        if (reused.ok) {
          opened = reused;
          activity.decide({
            rule: 'testCopies.keepStudioOpen', action: 'other', machine, studio: opened.target_studio_id,
            summary: `Opened ${baseName(file)} in the empty Studio kept open on '${machine}' (pid ${warm.pid}); no new Studio started for it`,
            detail: { pid: warm.pid, window: warm.windowId, target: opened.target_studio_id },
          });
        } else {
          if (slot) slot.warmPid = null;
          if (reused.warmFailed || reused.signed_out) {
            const ended = await evictWarm(warm, reused.warmFailed ? `it did not open ${baseName(file)} (${reused.message}); a new Studio starts instead` : 'Studio is signed out there', undefined, reused.tookFile);
            if (!ended.ok && !ended.left) activity.event({ type: 'test-copy', machine, message: ended.error ?? '' });
          } else {
            warmPool.push(warm);
            launcher.noteWarmStartPage?.(warm);
          }
          if (!reused.warmFailed) { opened = reused; onLaunched?.(); }
        }
      }
      if (!opened) {
        await trimWarm(machine, warmRoom(machine, slot?.extra ?? 0), 'making room for a test copy');
        // Room.beforeLaunch: run_playtest takes its launch turn only now; building, delivering and the save ran outside it.
        if (beforeLaunch) await beforeLaunch(machine);
        opened = await launcher.open({ machine, file, ...(waitSeconds != null ? { wait_seconds: waitSeconds } : {}) }, { testCopy: true, ...(onLaunched ? { onLaunched } : {}), ...(wanted ? { wanted } : {}) });
      }
      value.opened = opened;
      if (!opened.ok) Object.assign(value, { ok: false }, opened.fault ? { fault: opened.fault } : {});
      // The slot's opening time (the pipeline log's slot lines): from making it to its window connecting (or not).
      const openingMs = now() - started;
      pipelineLog.record('slot', { holder: 'opening', machine, scripted, seconds: Math.round(openingMs / SECOND * TENTHS) / TENTHS, waited_for_room_seconds: Math.round(waited / SECOND * TENTHS) / TENTHS, status: opened.status ?? null, ...(opened.target_studio_id ? { target_studio_id: opened.target_studio_id } : {}) });
      if (opened.target_studio_id) holding.set(opened.target_studio_id, { machine, at: now(), openingMs, scripted });
      // A refused one started nothing, so it says nothing about how fast the machine is.
      if (opened.status !== 'refused') {
        const last = { at: new Date(now()).toISOString(), seconds: Math.round(openingMs / SECOND), connected: opened.status === 'connected' };
        openings.set(machine, [last, ...(openings.get(machine) ?? [])].slice(0, TEST_COPIES_RECENT_OPENINGS));
      }
      if (opened.target_studio_id) {
        record.target = opened.target_studio_id;
        record.pid = launcher.openedAs(opened.target_studio_id)?.pid ?? null;
        lastUsed.set(opened.target_studio_id, now());
        saveRegistry();
        await toolsListed(machine);
        // TEST_COPIES_ROJO_SYNC: the project's files now, synced once into the copy before anything runs in it.
        // With codeFrom, the run's frozen code instead, once its own server is up.
        const { copySync } = deps;
        if (copySync && placeId && !reference && (codeFrom || (TEST_COPIES_ROJO_SYNC && (TEST_COPIES_ROJO_SYNC_EVERY_COPY || staleCode)))) {
          const synced = await Promise.resolve(codeFrom?.ready()).then(() => copySync(codeFrom?.id ?? project.id, opened.target_studio_id, placeId, TEST_COPIES_ROJO_SYNC_TIMEOUT_SECONDS))
            .catch((/** @type {*} */ e) => ({ ok: false, error: errorText(e) }));
          if (synced.ok) {
            value.rojo_sync = syncedView(synced);
            value.code = codeFrom ? "the run's frozen code, synced once into the saved place as the copy opened" : `the project's files as Rojo served them at ${clockTime(now())}${git ? ` (${git.commit})` : ''}, synced once into the saved place as the copy opened`;
            // The files are in it now: the stale-code warning no longer applies.
            const rest = warnings.filter((w) => w !== staleWarning);
            if (rest.length) value.warning = rest.join(' ');
            else delete value.warning;
            delete value.stale_source;
          } else if (synced.skipped) {
            value.rojo_sync = { synced: false, skipped: synced.error ?? 'skipped', ...(synced.nothing ? { nothing_to_sync: true } : {}) };
          } else {
            value.rojo_sync = { synced: false, error: synced.error ?? 'unknown' };
            value.warning = [fill(TEST_COPIES_ROJO_SYNC_FAILED_TEXT, { project: project.name, why: synced.error ?? 'unknown' }), value.warning].filter(Boolean).join(' ');
            value.stale_source = true;
          }
        }
        // harness: true: the PlayTest harness and tests from disk, for a playtest driven by hand.
        if (args.harness === true) {
          value.harness = deps.injectHarness
            ? await deps.injectHarness(project.id, opened.target_studio_id).catch((/** @type {*} */ e) => ({ ok: false, error: String(e?.message ?? e) }))
            : { ok: false, error: 'This gateway has no run_playtest feature to write the harness with.' };
          if (!value.harness.ok) value.warning = [value.warning, `The PlayTest harness was not written in: ${value.harness.error}`].filter(Boolean).join(' ');
        }
      }
    }
    // TEST_COPIES_OPEN_FAILED_PLAIN: a copy that failed to open says so, and never sends the agent to another window.
    const failed = TEST_COPIES_OPEN_FAILED_PLAIN && value.opened && !value.opened.ok;
    if (failed) value.error = String(value.opened.message ?? value.opened.error ?? `open_place answered ${value.opened.status}`);
    value.next = value.opened?.target_studio_id
      ? fill(TEST_COPIES_NEXT_STEP_TEXT, { target: value.opened.target_studio_id })
      : failed
        ? fill(TEST_COPIES_OPEN_FAILED_TEXT, { machine })
      : args.open === false
        ? `Open it with open_place { machine: '${machine}', file } when you want it.`
        : 'The window is not connected yet; follow opened.status (call open_place with the same machine and file to keep waiting).';
    return value;
  }

  // ------------------------------------------------------------ open_test_copy's ticket
  // TEST_COPIES_TICKET_AFTER_ROOM_WAIT: an open_test_copy still waiting for room after TEST_COPIES_ROOM_WAIT_MS answers a
  // ticket and keeps its place in line; open_test_copy {ticket} collects it (or its progress), {ticket, release: true} leaves the line.
  // Tickets are kept on disk (test-copy-tickets.json), so a gateway restart neither loses one nor its place (carryOnTickets).

  /**
   * @typedef {object} OpenTicket
   * @property {string} id
   * @property {'waiting'|'opening'|'done'} state
   * @property {number|null} position  its place in the line for room while it waits
 * @property {string|null} [why]  what fills the machines it waits for, as its last look saw it (fullTextOf)
   * @property {number} since
   * @property {boolean} released
   * @property {boolean} detached  its call answered with the ticket
   * @property {Promise<unknown>} done  settles with the open's answer
   * @property {Record<string, *>|null} answer
   * @property {Record<string, *>} args  the call it came from, and its intent
   * @property {string|null} intent
   * @property {HubSave|null} saved  the pre-copy save, made before it joined the line
   * @property {Place} place
   * @property {{machine: string, file: string}|null} launched  the copy a gateway before this one launched for it
   */
  /** @type {Map<string, OpenTicket>} tickets handed out and not collected yet, oldest first */
  const tickets = new Map();
  const waitedSeconds = (/** @type {OpenTicket} */ t) => Math.round((now() - t.since) / SECOND);
  const ticketsFile = path.join(dataDir, 'test-copy-tickets.json');
  /** The gateway is stopping: the tickets on disk stay as they are now, for the next one. */
  let ticketsStopped = false;
  /** The tickets on disk could not be read at start: that file is left alone. */
  let ticketsUnreadable = false;
  /** @type {() => void} */
  let haltTicketCalls = () => {};
  const ticketCallsHalted = new Promise((resolve) => { haltTicketCalls = () => resolve(null); });
  /** The copies launched for tickets by a gateway before this one, as the registry had them at start. @type {Map<string, {machine: string, file: string}>} */
  const launchedBefore = new Map([...registry.values()].flatMap((r) => (r.ticket ? [[r.ticket, { machine: r.machine, file: r.file }]] : [])));

  /** Writes the tickets, those waiting in the order of the line. */
  function saveTickets() {
    if (ticketsStopped || ticketsUnreadable) return;
    const rows = [...tickets.values()].sort((a, b) => roomQueue.indexOf(a.place) - roomQueue.indexOf(b.place))
      .map((t) => ({ id: t.id, state: t.state, since: new Date(t.since).toISOString(), intent: t.intent, args: t.args, saved: t.saved, launched: t.launched, answer: t.answer }));
    try { writeFileAtomic(ticketsFile, `${JSON.stringify({ tickets: rows }, null, 2)}\n`); } catch (e) {
      activity.event({ type: 'test-copy', message: `could not save test-copy-tickets.json: ${errorText(e)}` });
    }
  }

  /**
   * Opens a ticket's copy as open() does, from its place in line, and keeps its answer.
   * @param {OpenTicket} t @param {{intent?: string, rawArgs?: Record<string, *>}} callCtx @param {() => void} [onTicket] its call still waits for an answer (Room.onTicket)
   */
  function runTicket(t, callCtx, onTicket) {
    const kept = () => { if (tickets.has(t.id)) saveTickets(); };
    /** @type {Room} */
    const agentRoom = {
      waitMs: Infinity, place: t.place, ticket: t.id,
      onSaved: (saved) => { t.saved = saved; },
      onWait: (at) => { t.position = at.position; t.why = at.why; },
      ...(onTicket ? { onTicket } : {}),
      detached: () => t.detached,
      giveUp: () => (t.released ? 'released' : ticketsStopped ? 'The gateway is restarting, so no copy was opened. Call open_test_copy again in a minute.' : null),
      onClaimed: () => { t.state = 'opening'; t.position = null; kept(); },
    };
    t.done = open(t.args, { ...callCtx, ...(t.saved ? { saved: t.saved } : {}), agentRoom })
      .catch((/** @type {unknown} */ e) => ({ ok: false, error: errorText(e) }))
      .then((/** @type {Record<string, *>} */ answer) => {
        // It may have ended before it looked for room at all (its project is gone).
        leaveLine(t.place);
        // Its wait ended with this gateway, not with an answer: it is still waiting, for the next one.
        if (ticketsStopped && t.detached && answer.ended && !t.released) return ticketState(t);
        t.state = 'done';
        t.answer = t.released && !answer.opened ? { ok: true, status: 'released', ticket: t.id } : answer;
        kept();
        return t.answer;
      });
  }

  /**
   * The tickets the gateway before this one kept, carried on at start, before anything new can join the line: those
   * waiting take their places again in the same order. One whose copy was being made when it stopped goes first if
   * nothing had been launched yet; else its launch answers it (launchedAnswer).
   */
  function carryOnTickets() {
    const { data, error } = readStore(ticketsFile, (s) => Array.isArray(s.tickets) && s.tickets.every(isJsonObject));
    if (error) {
      ticketsUnreadable = true;
      activity.event({ type: 'test-copy', message: error.message, serious: error.serious });
    }
    /** @type {OpenTicket[]} */
    const waiting = [];
    for (const r of data?.tickets ?? []) {
      if (typeof r.id !== 'string' || !r.args || typeof r.args !== 'object' || tickets.has(r.id)) continue;
      const copy = r.launched ?? launchedBefore.get(r.id) ?? null;
      const launched = r.state === 'opening' && copy && launcher.stateOf(copy.machine, copy.file) ? copy : null;
      /** @type {OpenTicket} */
      const t = {
        id: r.id, state: r.state === 'done' && r.answer ? 'done' : launched ? 'opening' : 'waiting', position: null, since: Date.parse(r.since) || now(), released: false, detached: true,
        done: Promise.resolve(), answer: r.answer ?? null, args: r.args, intent: r.intent ?? null, saved: r.saved ?? null, place: { asked: askedOf(r.args) }, launched,
      };
      tickets.set(t.id, t);
      if (t.state === 'waiting') { waiting.push(t); roomQueue.push(t.place); }
    }
    if (!tickets.size) return;
    activity.event({ type: 'test-copy', message: `carrying on ${tickets.size} open_test_copy ${tickets.size === 1 ? 'ticket' : 'tickets'} from before the restart (${waiting.length} waiting in line)` });
    waiting.forEach((t, i) => { t.position = i + 1; runTicket(t, t.intent ? { intent: t.intent } : {}); });
  }

  /** The gateway stops: every wait ends now with its progress, and the tickets stay on disk as they are. */
  function stopTickets() {
    ticketsStopped = true;
    haltTicketCalls();
    wake();
  }

  /**
   * What a ticket answers when a gateway before this one launched its copy, or null while that launch is still coming up.
   * @param {OpenTicket} t @returns {Record<string, *>|null}
   */
  function launchedAnswer(t) {
    const { machine, file } = /** @type {{machine: string, file: string}} */ (t.launched);
    const launch = launcher.stateOf(machine, file);
    const target = launch?.targetStudioId;
    if (launch?.outcome === 'connected' && target) {
      return {
        ok: true, machine, file, purpose: registry.get(keyOf(machine, file))?.purpose ?? null, opened: { ok: true, status: 'connected', target_studio_id: target },
        warning: fill(TEST_COPIES_TICKET_RESTARTED_TEXT, { target, harness: t.args.harness === true ? TEST_COPIES_TICKET_RESTARTED_HARNESS_TEXT : '' }),
        next: fill(TEST_COPIES_NEXT_STEP_TEXT, { target }),
      };
    }
    const how = !launch ? 'is not known any more' : launch.outcome === 'closed' ? 'has closed since' : launch.outcome === 'failed' ? 'did not open' : launch.outcome === 'open_without_mcp' ? 'never connected to the gateway' : null;
    return how ? { ok: false, machine, file, error: `The gateway restarted while this copy was opening on '${machine}', and it ${how}. Call open_test_copy without a ticket for a new copy.` } : null;
  }

  /** A ticket's state for its agent. @param {OpenTicket} t */
  function ticketState(t) {
    return {
      ok: true, status: t.state === 'waiting' ? 'queued' : 'opening', ticket: t.id,
      ...(t.state === 'waiting' && t.position !== null ? { position: t.position } : {}),
      // Why it waits, as Devices counts it: "'<machine>': N of M in use (N open, N starting, …)".
      ...(t.state === 'waiting' && t.why ? { waiting_for: t.why } : {}),
      waited_seconds: waitedSeconds(t), next: fill(TEST_COPIES_TICKET_NEXT_TEXT, { ticket: t.id }),
    };
  }

  /**
   * open_test_copy: opens a copy as open() does; while it still waits for room after TEST_COPIES_ROOM_WAIT_MS, answers a
   * ticket instead and goes on in the background (TEST_COPIES_TICKET_AFTER_ROOM_WAIT). With args.ticket: that ticket.
   * @param {Record<string, *>} args @param {{intent?: string, rawArgs?: Record<string, *>}} [callCtx]
   */
  async function openForAgent(args = {}, callCtx = {}) {
    if (args.ticket != null && String(args.ticket).trim()) return ticketCall(args);
    if (!TEST_COPIES_TICKET_AFTER_ROOM_WAIT || args.open === false) return open(args, callCtx);
    /** @type {OpenTicket} */
    const t = {
      id: `tc_${crypto.randomBytes(TEST_COPIES_TICKET_ID_BYTES).toString('hex')}`, state: 'waiting', position: null, since: now(), released: false, detached: false, done: Promise.resolve(), answer: null,
      args, intent: callCtx.intent ?? callCtx.rawArgs?.intent ?? null, saved: null, place: { asked: askedOf(args) }, launched: null,
    };
    /** @type {() => void} */
    let answerTicket = () => {};
    const ticketed = new Promise((resolve) => { answerTicket = () => resolve(null); });
    runTicket(t, callCtx, () => { t.detached = true; answerTicket(); });
    const first = await Promise.race([t.done, ticketed]);
    if (first) return /** @type {Record<string, *>} */ (first);
    tickets.set(t.id, t);
    // TEST_COPIES_TICKETS_KEPT: the oldest finished tickets nobody collected go first.
    for (const [id, old] of tickets) {
      if (tickets.size <= TEST_COPIES_TICKETS_KEPT) break;
      if (old.state === 'done') tickets.delete(id);
    }
    saveTickets();
    activity.event({ type: 'test-copy', message: `open_test_copy still waiting for room after ${waitedSeconds(t)}s: answered ticket ${t.id} (place ${t.position ?? '?'} in line); it keeps its place` });
    return ticketState(t);
  }

  /**
   * open_test_copy {ticket}: waits up to wait_seconds (default TEST_COPIES_ROOM_WAIT_MS) for the ticket's copy and
   * answers it, else its progress; release: true leaves the line while it still waits for room.
   * @param {Record<string, *>} args
   */
  async function ticketCall(args) {
    const id = String(args.ticket).trim();
    const t = tickets.get(id);
    if (!t) return { ok: false, ticket: id, fault: 'yours', error: `Ticket ${id} is not known: it was collected or given up already, or it is not from open_test_copy. Call open_test_copy without a ticket for a new copy.` };
    if (args.release === true) {
      if (t.state === 'waiting' && !ticketsStopped) {
        t.released = true;
        wake();
        await t.done;
        tickets.delete(id);
        saveTickets();
        return { ok: true, status: 'released', ticket: id };
      }
      if (t.state === 'opening') return { ...ticketState(t), note: 'It already has room and is being opened: collect it with open_test_copy { ticket }, then close it with close_studio.' };
    }
    if (t.state !== 'done') {
      const asked = Number(args.wait_seconds);
      const waitMs = args.wait_seconds != null && Number.isFinite(asked) && asked >= 0 ? asked * SECOND : TEST_COPIES_ROOM_WAIT_MS;
      const until = now() + waitMs;
      // A launch from before a restart settles in the launcher, not in this ticket: looked at until it has.
      for (let left = waitMs; ; left = until - now()) {
        if (t.launched && !t.answer) t.answer = launchedAnswer(t);
        if (t.launched && t.answer) t.state = 'done';
        if (/** @type {string} */ (t.state) === 'done' || left <= 0 || ticketsStopped) break;
        const ac = new AbortController();
        await Promise.race([...(t.launched ? [] : [t.done]), ticketCallsHalted, sleep(t.launched ? Math.min(left, TEST_COPIES_ROOM_POLL_MS) : left, ac.signal)]);
        ac.abort();
      }
    }
    if (t.state !== 'done' || !t.answer) return ticketState(t);
    tickets.delete(id);
    saveTickets();
    const target = t.answer.opened?.target_studio_id;
    if (target && launcher.openedAs(target)?.outcome === 'closed') {
      return { ok: false, ticket: id, error: `Ticket ${id}'s copy opened (${target}) and has closed since. Call open_test_copy without a ticket for a new copy.` };
    }
    return { ...t.answer, ticket: id, ...(args.release === true && t.answer.opened?.target_studio_id ? { note: `It had opened already: close it with close_studio { target_studio_id: '${t.answer.opened.target_studio_id}' }.` } : {}) };
  }

  // ------------------------------------------------------------ the copies

  /**
   * A copy's sync as its answer shows it (open_test_copy's rojo_sync, sync_test_copy): how (once: SyncOnce with no live
   * connection; connect: an older plugin's one-time Connect), the link, the seconds and SyncOnce's instance counts.
   * @param {CopySync} synced
   */
  function syncedView(synced) {
    return {
      synced: true, ...(synced.method ? { method: synced.method } : {}), ...(synced.link ? { link: synced.link } : {}), ...(synced.seconds != null ? { seconds: synced.seconds } : {}),
      ...(synced.changes ? { changes: synced.changes } : {}), ...(synced.unappliedSummary ? { not_applied: synced.unappliedSummary } : {}),
    };
  }

  /**
   * The project a copy was made from, by its id: two checkouts of one game share a name. A record from before ids were
   * kept has only the name, which settles it while exactly one project has it.
   * @param {CopyRecord} record @returns {Project|{error: string}}
   */
  function projectOf(record) {
    const name = record.project ?? 'unknown';
    if (!record.projectId) {
      const named = (deps.projects.list?.() ?? []).filter((p) => p.name === record.project);
      if (named.length > 1) return { error: `This copy's record names only ${name}, and ${named.length} Rojo projects have that name (${named.map((p) => p.id).join(', ')}), so which one to sync is not known. Close the copy and open a new one with open_test_copy { project: '<id>' }.` };
      if (named.length) record.projectId = named[0].id;
    }
    const found = record.projectId ? deps.projects.find(record.projectId) : null;
    if (found && 'project' in found && found.project.id === record.projectId) return found.project;
    return { error: `This copy's project (${name}${record.projectId ? `, id ${record.projectId}` : ''}) is not a Rojo project on this gateway any more. Add it again in Projects, or open a new copy of a project rojo_projects lists.` };
  }

  /**
   * sync_test_copy: the copy's project synced into it again from the files on disk now, as its first sync was
   * (deps.copySync). Only a gateway test copy (open_test_copy or run_playtest; not a reference copy, never any other
   * window), of its own project and place; the Rojo feature checks the place against the project's servePlaceIds.
   * Answers the repo's commit and uncommitted-file count (read as the sync starts) and the seconds taken.
   * @param {{target_studio_id?: string}} args
   */
  async function syncCopy(args) {
    const started = now();
    const target = String(args?.target_studio_id ?? '');
    const copy = testCopyOf(target);
    // Its record (made by open_test_copy or run_playtest, kept across restarts) names its project and source place: a
    // window on a copy file with no record (closed, or never made here) is no copy.
    const record = copy ? registry.get(keyOf(copy.machine, copy.file)) : null;
    if (!copy || copy.kind !== 'test' || !record) return { ok: false, target_studio_id: target, error: fill(ROJO_SYNC_TEST_COPIES_ONLY_TEXT, { window: target || 'That window' }) };
    if (!deps.copySync) return { ok: false, target_studio_id: target, error: 'This gateway has no Rojo feature to sync with.' };
    const project = projectOf(record);
    if ('error' in project) return { ok: false, target_studio_id: target, error: project.error };
    const folder = hubFolder(project);
    const [git, synced] = await Promise.all([
      folder ? gitState(folder) : Promise.resolve(null),
      deps.copySync(project.id, target, Number(copy.placeId), TEST_COPIES_ROJO_SYNC_TIMEOUT_SECONDS).catch((/** @type {*} */ e) => /** @type {CopySync} */ ({ ok: false, error: errorText(e) })),
    ]);
    lastUsed.set(target, now());
    return {
      ok: synced.ok, target_studio_id: target, project: project.name,
      commit: git?.commit ?? null, uncommitted_files: git?.uncommittedFiles ?? null,
      seconds: Math.round((now() - started) / SECOND * TENTHS) / TENTHS,
      ...(synced.ok ? { rojo_sync: syncedView(synced) } : { error: synced.error ?? 'unknown', ...(synced.skipped ? { skipped: true } : {}), ...(synced.refused ? { refused: true } : {}) }),
    };
  }

  /**
   * The test copy a listed Studio has open: {machine, file, pid, purpose}, or null.
   * Any window the gateway opened on a test-copy file counts, even one an agent opened with open_place.
   * @param {string} targetStudioId
   */
  function testCopyOf(targetStudioId) {
    const opened = launcher.openedAs(String(targetStudioId || ''));
    const f = opened?.place?.file;
    if (!opened || !f || !(opened.testCopy || isTestCopyFile(f))) return null;
    const record = registry.get(keyOf(opened.machine, f));
    // Its game for the Studio list's name ("<game> (test copy)"): a local copy's own PlaceId is 0, so it comes from
    // the record, else from the project whose name the file starts with.
    return {
      machine: opened.machine, file: f, ...(typeof opened.processFile === 'string' ? { processFile: opened.processFile } : {}), pid: opened.pid, launchedAt: opened.launchedAt ?? null, ...(opened.reopened ? { reopened: true } : {}), purpose: record?.purpose ?? null,
      project: record?.kind === 'reference' ? null : record?.project ?? projectOfFile(f), placeId: record?.placeId ?? null,
      // TEST_COPIES_REFERENCE_COPIES: a copy of a reference place file, named after it.
      kind: record?.kind === 'reference' ? 'reference' : 'test', reference: record?.reference ?? null,
    };
  }

  /** The project a copy's file was named after ("<project slug>-<stamp>..."), or null. @param {string} file */
  function projectOfFile(file) {
    const name = baseName(file).toLowerCase();
    const found = (deps.projects?.list?.() ?? []).map((p) => /** @type {{name: string}} */ (p)).filter((p) => name.startsWith(`${slug(p.name)}-`));
    // The longest matching slug wins ("hollow-game-2" over "hollow-game").
    found.sort((a, b) => slug(b.name).length - slug(a.name).length);
    return found[0]?.name ?? null;
  }

  /** Copies whose window left the list while their Studio still runs (TEST_COPIES_KEEP_RUNNING_UNLISTED), said once. @type {Set<string>} */
  const away = new Set();
  /** Copies closeCopy is ending now: their window leaving the list is that close, which settles them itself. @type {Set<string>} */
  const closingNow = new Set();

  /** @param {string} machine @param {string} file @returns {boolean} it was listed */
  const forget = (machine, file) => {
    if (!registry.delete(keyOf(machine, file))) return false;
    saveRegistry();
    return true;
  };

  /** The Studio that has a copy's file open: never its test's server or players, which name the file too. @param {import('../../machines/placeHost.js').PlaceProcess[]} procs @param {string} file */
  const holderOf = (procs, file) => procs.find((p) => sameFile(p.file, file) && !isPlayProcess(p)) ?? null;

  /**
   * Whether a copy's Studio still runs on its machine (a process on its file, or its pid), from the machine's own
   * process list; null when that list cannot be read.
   * @param {{machine: string, file: string, pid?: number|null}} copy @returns {Promise<boolean|null>}
   */
  async function stillRuns(copy) {
    const reach = hostFor(copy.machine);
    if ('problem' in reach) return null;
    try {
      const procs = await reach.host.listStudioProcesses({ fresh: true });
      return Boolean(holderOf(procs, copy.file)) || procs.some((p) => copy.pid != null && p.pid === copy.pid);
    } catch {
      return null;
    }
  }

  /**
   * A test copy's window left its machine's Studio list. The integrator calls this from the studios feature's onGone.
   * TEST_COPIES_KEEP_RUNNING_UNLISTED: its machine's process list is read first. A copy whose Studio still runs (its
   * window lost its link, as when the machine's Studio link restarts) stays the gateway's copy, so it is the same copy
   * when its window lists again; one that never lists again is closed by the stray sweep (TEST_COPIES_STRAY_CLOSE_MINUTES).
   * One whose machine cannot say now is kept too, and asked again at the next sweep (closeIdle calls this for every
   * copy missing from the list). A copy whose Studio is gone (it crashed, or someone closed it by hand) settles
   * 'closed', leaves the list and frees its slot under testCopies.maxPerMachine.
   * @param {string} targetStudioId
   * @returns {boolean} it was a test copy (what happens to it is settled after the process check)
   */
  function windowGone(targetStudioId) {
    const id = String(targetStudioId || '');
    const copy = testCopyOf(id);
    if (!copy) return false;
    // Being closed (close_studio, a run ending or cancelled): closeCopy records it as closed, with its reason.
    if (closingNow.has(id)) return true;
    const label = `${baseName(copy.file)}${copy.purpose ? ` ("${copy.purpose}")` : ''}`;
    const settle = () => {
      slotEnded(id);
      launcher.markClosed(id, 'test copy window gone');
      lastUsed.delete(id);
      spared.delete(id);
      if (forget(copy.machine, copy.file)) {
        activity.event({ type: 'test-copy', machine: copy.machine, studio: id, message: `${label} left the Studio list (crashed or closed by hand); its slot is free` });
      }
      wake();
    };
    if (!TEST_COPIES_KEEP_RUNNING_UNLISTED) { settle(); return true; }
    void stillRuns(copy).then((runs) => {
      if (closingNow.has(id)) return;
      if (runs === false) { away.delete(id); return settle(); }
      // Said once per absence: the sweep asks again while the window stays away.
      if (away.has(id)) return;
      away.add(id);
      if (runs === null) {
        activity.event({ type: 'test-copy', machine: copy.machine, studio: id, message: `${label} left the Studio list and '${copy.machine}' cannot list its Studio processes now: kept as the gateway's copy, asked again at the next sweep` });
        return;
      }
      activity.decide({
        constant: 'testCopies.TEST_COPIES_KEEP_RUNNING_UNLISTED', action: 'other', machine: copy.machine, studio: id,
        summary: `${label} left the Studio list, but its Studio still runs on '${copy.machine}'${copy.pid ? ` (pid ${copy.pid})` : ''}: kept as the gateway's copy until its window lists again, or closed as a stray if it never does`,
        detail: { file: copy.file, pid: copy.pid ?? null },
      });
    });
    return true;
  }

  /** The copy is still being built, delivered or launched (its slot is held). @param {CopyRecord} r */
  const making = (r) => [...starting].some((s) => s.machine === r.machine && s.file && sameFile(s.file, r.file));

  /**
   * A restart of a copy (launch/restart.js): reopen ends its window and opens its file again. The launch can wait for the
   * gap between launches, and meanwhile the copy stays the gateway's: it keeps its record and its slot (making), and
   * the old window leaving the list is this restart, not a copy that closed.
   * @template T @param {string} targetStudioId @param {() => Promise<T>} reopen @returns {Promise<T>}
   */
  async function whileReopening(targetStudioId, reopen) {
    const copy = testCopyOf(targetStudioId);
    if (!copy) return reopen();
    const slot = { machine: copy.machine, file: copy.file };
    starting.add(slot);
    closingNow.add(targetStudioId);
    try {
      return await reopen();
    } finally {
      closingNow.delete(targetStudioId);
      starting.delete(slot);
      wake();
    }
  }

  /**
   * Ends a test copy's Studio and deletes its file. close_studio calls this
   * for test copies; so do the sweeps (with the Decision that closed it).
   * @param {string} targetStudioId @param {string} [why] @param {Omit<DecisionInit, 'action'|'summary'>} [reason] the rule or constant behind an automatic close
   * @returns {Promise<Record<string, *>>}
   */
  async function closeCopy(targetStudioId, why = '', reason) {
    const id = String(targetStudioId || '').trim();
    const copy = testCopyOf(id);
    if (!copy) return { ok: false, error: `'${id}' is not a test copy the gateway opened.`, fault: 'yours' };
    // Its window leaving the list meanwhile is this close (windowGone leaves it to us).
    closingNow.add(id);
    try {
      return await closeCopyNow(id, copy, why, reason);
    } finally {
      closingNow.delete(id);
    }
  }

  /**
   * closeCopy's work, while the copy is marked closingNow.
   * @param {string} id @param {*} copy @param {string} why @param {Omit<DecisionInit, 'action'|'summary'>} [reason]
   * @returns {Promise<Record<string, *>>}
   */
  async function closeCopyNow(id, copy, why, reason) {
    const observing = guard.blocked('close', { machine: copy.machine, studio: id, summary: `Did not close test copy ${id}: observe mode`, detail: { file: copy.file } });
    if (observing) return { ok: false, target_studio_id: id, closed: false, error: observing.forAgent(), fault: refusalFault(observing, observing.forAgent()) };
    const reach = hostFor(copy.machine);
    if ('problem' in reach) return refuse(reach.problem);
    /** @type {import('../../machines/placeHost.js').PlaceProcess[]} */
    let procs;
    try { procs = await reach.host.listStudioProcesses({ fresh: true }); } catch (e) {
      return { ok: false, error: `Could not list the Studios on '${copy.machine}': ${errorText(e)}` };
    }
    // Only a process that has this copy open: a recorded pid can have been reused.
    let proc = copyProcessIn(procs, copy);
    // A copy Studio reopened by itself (STUDIO_LAUNCH_ADOPT_REOPENED_COPIES) may name no file on its command line: its Studio log does.
    if (!proc && copy.reopened) proc = holderOf((await withLogPlaces(reach.host, procs)).procs, copy.file);
    // STUDIO_CLOSE_EXACT_PROCESS_ONLY: a window still listed while its machine runs an edit Studio whose place can't be
    // read may be that Studio (a command line no parser reads). Refused, never guessed, and never forgotten as closed:
    // a forgotten copy keeps running with no slot, no sweep and no close (a copy whose Studio relaunched itself to update).
    // An empty Studio waiting for a copy, or another copy's that started empty, is known by its pid: never this one.
    const known = new Set([...warmPidsOn(copy.machine), ...startingWarmPidsOn(copy.machine), ...list().filter((c) => c.machine === copy.machine && c.target !== id).map((c) => c.pid)]);
    const unread = procs.filter((p) => !p.file && !p.placeId && !known.has(p.pid) && !['server', 'client'].includes(parseProcessRole(p).role ?? ''));
    // One that still answers is open whatever the processes say (its copy was tied to another Studio's process).
    if (!proc && (deps.studioStatus?.(id) ?? 'gone') !== 'gone' && (unread.length || await studios.mode(id).catch(() => null))) {
      const technical = `no Studio process names ${baseName(copy.file)}. ${copy.machine}: ${processesShown(procs)}`;
      const d = activity.decide({
        constant: 'launches.STUDIO_CLOSE_EXACT_PROCESS_ONLY', action: 'refuse', machine: copy.machine, studio: id,
        summary: `Could not close test copy ${id}: ${technical}`,
        agentText: `Could not find the Studio process for test copy '${id}': its window is still open, so it stays the gateway's copy.`,
        detail: { file: copy.file, processes: procs.map((p) => ({ pid: p.pid, placeId: p.placeId ?? null, file: p.file ?? null, title: p.title ?? null })) },
      });
      return { ok: false, target_studio_id: id, closed: false, error: d.forAgent() };
    }
    if (!proc) {
      slotEnded(id);
      launcher.markClosed(id, 'test copy found already closed');
      lastUsed.delete(id);
      forget(copy.machine, copy.file);
      gone(id);
      wake();
      return { ok: true, target_studio_id: id, closed: false, message: "That test copy's window is already closed." };
    }
    try { await reach.host.stopStudio(proc.pid, { file: TEST_COPIES_DELETE_ON_CLOSE ? copy.file : null }); } catch (e) {
      return { ok: false, error: `Could not close the test copy's Studio (pid ${proc.pid}) on '${copy.machine}': ${errorText(e)}` };
    }
    lastUsed.delete(id);
    spared.delete(id);
    unplayed(id, copy);
    slotEnded(id);
    launcher.markClosed(id, `test copy closed${why ? `: ${why}` : ''}`);
    forget(copy.machine, copy.file);
    gone(id);
    wake();
    const summary = `closed ${baseName(copy.file)}${copy.purpose ? ` ("${copy.purpose}")` : ''} (pid ${proc.pid})${why ? `: ${why}` : ''}`;
    if (reason) activity.decide({ ...reason, action: 'close', machine: copy.machine, studio: id, summary });
    else activity.event({ type: 'test-copy', machine: copy.machine, studio: id, message: summary });
    startEmpty(copy.machine);
    return { ok: true, target_studio_id: id, closed: true, pid: proc.pid };
  }

  /**
   * A tool call on a copy restarts its idle clock (the integrator calls this before and after every call). After
   * the call it also names the tool and its arguments: Play started there (start_stop_play is_start) or run_playtest
   * marks the copy as playtested (TEST_COPIES_FLAG_UNPLAYED).
   * @param {string} targetStudioId @param {string} [tool] @param {Record<string, *>} [args]
   */
  function touch(targetStudioId, tool = '', args = {}) {
    if (!testCopyOf(targetStudioId)) return;
    lastUsed.set(targetStudioId, now());
    if (!tool || PLAYTEST_NEUTRAL_TOOLS.has(tool)) return;
    used.add(targetStudioId);
    if ((tool === 'start_stop_play' && args?.is_start === true) || tool === 'run_playtest') played.add(targetStudioId);
  }

  /** run_playtest's own copies are playtests by making (scripted/index.js). @param {string} targetStudioId */
  function notePlaytest(targetStudioId) {
    played.add(targetStudioId);
  }

  /** TEST_COPIES_FLAG_UNPLAYED: a copy that was used, then closed without a playtest. @param {string} id @param {*} copy */
  function unplayed(id, copy) {
    const wasUsed = used.has(id);
    const wasPlayed = played.has(id);
    used.delete(id);
    played.delete(id);
    if (!TEST_COPIES_FLAG_UNPLAYED || !wasUsed || wasPlayed) return;
    const text = fill(TEST_COPIES_UNPLAYED_TEXT, { name: copy.purpose ? `"${copy.purpose}"` : baseName(copy.file) });
    activity.decide({ constant: 'testCopies.TEST_COPIES_FLAG_UNPLAYED', action: 'other', machine: copy.machine, studio: id, summary: text, agentText: text, detail: { file: copy.file, purpose: copy.purpose ?? null, project: copy.project ?? null } });
  }

  /** GATEWAY_MODE: while the gateway only watches, the sweeps close and delete nothing (recorded once). */
  const sweepBlocked = () => Boolean(guard.blocked('sweep', { summary: 'Did not sweep test copies (idle, unresponsive or stray Studios are left open and their files kept): observe mode' }));

  /**
   * Closes copies left behind: listed copies no tool has touched for
   * testCopies.idleCloseMinutes (its machine's value), listed copies unresponsive for
   * TEST_COPIES_UNRESPONSIVE_CLOSE_MINUTES, and, on the given machines, copy
   * processes no listed Studio accounts for (TEST_COPIES_STRAY_CLOSE_MINUTES).
   * Only ever test copies, and never one that is active.
   * @param {{target_studio_id: string}[]} listedStudios every listed Studio
   * @param {{machines?: string[], listedMachines?: Set<string>|null, listedAt?: number, unresponsive?: {targetStudioId: string, since: string, quarantined: boolean}[], isActive?: (id: string) => boolean}} [o]
   *   listedMachines: the machines whose list worked; listedAt: when the list was asked for (default now)
   */
  async function closeIdle(listedStudios, { machines = [], listedMachines = null, listedAt, unresponsive = [], isActive = () => false } = {}) {
    if (sweepBlocked()) return [];
    const t = now();
    // A copy that connected before this list and is missing from its machine's
    // list has ended while nothing watched it (a crash while the gateway was
    // down): its slot frees, as windowGone frees it when the list shows it leave.
    if (listedMachines) {
      const present = new Set((listedStudios || []).map((s) => s.target_studio_id));
      const asked = listedAt ?? t;
      for (const c of list()) {
        if (c.state !== 'open' || !c.target || present.has(c.target) || !listedMachines.has(c.machine)) continue;
        const connectedAt = launcher.openedAs(c.target)?.connectedAt;
        if (connectedAt != null && connectedAt <= asked) windowGone(c.target);
      }
    }
    const active = (/** @type {string} */ id) => TEST_COPIES_NEVER_CLOSE_ACTIVE && isActive(id);
    /** @type {Record<string, *>[]} */
    const closed = [];
    const listed = new Set();
    /** @type {string[]} */
    const listedFiles = [];
    /** @type {Set<number>} */
    const listedPids = new Set();
    const present = new Set((listedStudios || []).map((s) => s.target_studio_id));
    for (const s of listedStudios || []) {
      const copy = testCopyOf(s.target_studio_id);
      if (!copy) continue;
      away.delete(s.target_studio_id);
      listed.add(s.target_studio_id);
      listedFiles.push(copy.file);
      if (copy.pid != null) listedPids.add(copy.pid);
    }

    // testCopies.keepStudioOpen: kept Studios stay until the setting or the machine's mode changes, its test copies at
    // once are lowered, Studio signs out there, or the window is gone.
    for (const machine of listedMachines ?? []) await settleUnknown(machine).catch((e) => activity.event({ type: 'test-copy', machine, keptStudio: true, message: `could not look at the empty Studios on '${machine}' again: ${errorText(e)}` }));
    for (const warm of [...warmPool]) {
      const { machine } = warm;
      if (listedMachines?.has(machine)) {
        if (present.has(warm.windowId)) delete warm.missingSince;
        else if ((listedAt ?? t) > warm.parkedAt) {
          warm.missingSince ??= t;
          const alive = await stillRuns({ machine, file: warm.processFile, pid: warm.pid });
          if (alive === false) {
            dropWarm(warm);
            launcher.homeScreenDone?.(machine, warm.pid, 'closed there, or it quit');
            activity.event({ type: 'test-copy', machine, studio: warm.windowId, keptStudio: true, message: `the empty Studio kept open on '${machine}' (pid ${warm.pid}) is gone: it was closed there, or it quit` });
            continue;
          }
          if (t - warm.missingSince >= TEST_COPIES_STRAY_CLOSE_MINUTES * MINUTE) { closed.push(await evictWarm(warm, 'its window left the Studio list')); continue; }
        }
      }
      const why = !keepOpen(machine) ? 'Keep an empty Studio open is off' : !playtestsAllowed(machine) ? 'the machine takes no playtests now' : outOfPool(machine) ? 'the machine is out of the playtest pool' : signIn?.problem(machine) ? 'Studio is signed out there' : memoryFull(machine) !== null ? `the machine's memory is full (${memoryFull(machine)}%)` : null;
      if (why) closed.push(await evictWarm(warm, why));
    }
    for (const [machine, count] of [...waitingForMemory]) {
      if (memoryFull(machine) !== null) continue;
      waitingForMemory.delete(machine);
      for (let i = 0; i < count; i++) startEmpty(machine); // each looks at the room left itself
    }
    for (const machine of new Set(warmPool.map((w) => w.machine))) await trimWarm(machine, warmRoom(machine), 'more Studios are open than its test copies at once');

    // Unresponsive: its agent can't use it, and it holds memory.
    const stuckMs = TEST_COPIES_UNRESPONSIVE_CLOSE_MINUTES * MINUTE;
    if (stuckMs > 0) {
      for (const entry of unresponsive || []) {
        const id = entry.targetStudioId;
        const since = Date.parse(entry.since || '');
        if (!entry.quarantined || !Number.isFinite(since) || t - since < stuckMs || !testCopyOf(id) || active(id)) continue;
        closed.push(await closeCopy(id, `unresponsive for ${Math.round((t - since) / MINUTE)} min`, { constant: 'testCopies.TEST_COPIES_UNRESPONSIVE_CLOSE_MINUTES', detail: { minutes: Math.round((t - since) / MINUTE) } }));
        lastUsed.delete(id);
      }
    }

    for (const id of listed) {
      const machine = id.slice(0, id.indexOf(':'));
      const idleMs = Number(rules.get('testCopies.idleCloseMinutes', { machine })) * MINUTE;
      if (!(idleMs > 0) || closed.some((c) => c.target_studio_id === id)) continue;
      const last = lastUsed.get(id);
      if (last === undefined) { lastUsed.set(id, t); continue; }
      const idle = t - last;
      if (idle < idleMs) { spared.delete(id); continue; }
      if (active(id)) {
        if (!spared.has(id)) {
          spared.add(id);
          activity.decide({ constant: 'testCopies.TEST_COPIES_NEVER_CLOSE_ACTIVE', action: 'skip', machine, studio: id, summary: `Kept test copy ${id} open past its idle time: a playtest is held or a call is running in it` });
        }
        continue;
      }
      closed.push(await closeCopy(id, `unused for ${Math.round(idle / MINUTE)} min`, { rule: 'testCopies.idleCloseMinutes', detail: { minutes: Math.round(idle / MINUTE) } }));
      lastUsed.delete(id);
    }
    for (const id of [...lastUsed.keys()]) if (!listed.has(id)) lastUsed.delete(id);

    const strayMs = TEST_COPIES_STRAY_CLOSE_MINUTES * MINUTE;
    const orphanAgeMs = TEST_COPIES_STRAY_MIN_AGE_MINUTES * MINUTE;
    for (const machine of machines) {
      if (!(strayMs > 0)) break;
      // A list that failed would make every copy there look orphaned.
      if (TEST_COPIES_SWEEP_ONLY_LISTED_MACHINES && listedMachines && !listedMachines.has(machine)) continue;
      const reach = hostFor(machine);
      if ('problem' in reach) continue;
      /** @type {import('../../machines/placeHost.js').PlaceProcess[]} */
      let procs;
      try { procs = await reach.host.listStudioProcesses(); } catch { continue; }
      if (TEST_COPIES_COUNT_UNTRACKED_PROCESSES) noteUntracked(machine, procs);
      const seen = new Set();
      const warmPids = warmPidsOn(machine);
      const openingWarmPids = startingWarmPidsOn(machine);
      for (const proc of procs) {
        const file = copyFileOf(machine, proc);
        if (!file || listedFiles.some((f) => sameFile(f, file)) || listedPids.has(proc.pid) || warmPids.has(proc.pid) || openingWarmPids.has(proc.pid)) continue;
        if (TEST_COPIES_SPARE_STARTING_WINDOWS && launcher.isStarting(machine, file)) continue;
        const key = `${machine}:${proc.pid}`;
        seen.add(key);
        const first = strays.get(key);
        if (first === undefined) { strays.set(key, t); continue; }
        if (t - first < strayMs) continue;
        if (proc.age != null && proc.age * SECOND < orphanAgeMs) continue;
        try {
          await reach.host.stopStudio(proc.pid, { file: TEST_COPIES_DELETE_ON_CLOSE ? file : null });
          // A copy kept while its window was away (TEST_COPIES_KEEP_RUNNING_UNLISTED) settles closed with it.
          const kept = registry.get(keyOf(machine, file));
          if (kept?.target) { slotEnded(kept.target); launcher.markClosed(kept.target, 'test copy closed as a stray'); lastUsed.delete(kept.target); away.delete(kept.target); }
          forget(machine, file);
          wake();
          activity.decide({ constant: 'testCopies.TEST_COPIES_STRAY_CLOSE_MINUTES', action: 'close', machine, summary: `closed ${baseName(file)} (pid ${proc.pid}): open with no Studio connected for ${Math.round((t - first) / MINUTE)} min (running ${proc.age != null ? `${Math.round(proc.age / 60)} min` : 'an unknown time'})`, detail: { pid: proc.pid, file } });
          closed.push({ ok: true, machine, pid: proc.pid, closed: true });
          strays.delete(key);
        } catch (e) {
          activity.event({ type: 'test-copy', machine, message: `could not close stray test copy pid ${proc.pid}: ${errorText(e)}` });
        }
      }
      for (const key of [...strays.keys()]) if (key.startsWith(`${machine}:`) && !seen.has(key)) strays.delete(key);
    }
    return closed;
  }

  /**
   * One sweep, as the timer runs it: every listed Studio, the strays on every
   * TEST_COPIES_STRAY_SWEEP_EVERY-th sweep (connected machines only).
   */
  async function sweep() {
    if (sweepBlocked()) return [];
    // Launches the previous process left unfinished are watched again before the strays are judged (STUDIO_LAUNCH_RESUME_AFTER_RESTART).
    launcher.resumeLeftover?.((machine) => router.backends.get(machine)?.state === 'connected');
    const machinesNow = router.enabled().map((/** @type {*} */ b) => b.id);
    const withStrays = sweeps++ % TEST_COPIES_STRAY_SWEEP_EVERY === 0;
    const listedAt = now();
    const { studios: listedStudios, listedMachines } = await studios.listAll(machinesNow);
    return closeIdle(listedStudios, {
      machines: withStrays ? router.enabled().filter((/** @type {*} */ b) => b.state === 'connected').map((/** @type {*} */ b) => b.id) : [],
      listedMachines, listedAt,
      unresponsive: deps.unresponsive?.() ?? [],
      isActive: (id) => deps.isActive?.(id) ?? false,
    });
  }

  /**
   * Every test copy the gateway knows of, oldest first, each with its purpose.
   * This is what the Devices map draws (see README.md). Copies whose window
   * has closed or never connected drop out, and so do opened copies whose
   * launch record is gone (pruned, or the launch never started) once they
   * are no longer being made: they would otherwise show 'starting' and hold
   * a slot for good. A copy built with open: false and never opened is not a
   * test copy on any list unless built: true, and its record lasts as long as
   * its file (TEST_COPIES_MACHINE_FOLDER_PURGE_DAYS); once opened (open_place
   * on its file) it follows its launch like the rest.
   * @param {{built?: boolean}} [o]
   * @returns {ListedCopy[]}
   */
  function list({ built = false } = {}) {
    const t = now();
    /** @type {ListedCopy[]} */
    const out = [];
    let changed = false;
    for (const [key, r] of registry) {
      const launch = launcher.stateOf(r.machine, r.file);
      const ended = !making(r) && (launch ? ['closed', 'failed', 'open_without_mcp'].includes(launch.outcome) : r.opened);
      // A copy built with open: false leaves with its file, cleared from the machine's copy folder after
      // TEST_COPIES_MACHINE_FOLDER_PURGE_DAYS (never while it is being opened, nor once open_place opened its file).
      const stale = !r.opened && !launch && !making(r) && t - Date.parse(r.openedAt) > TEST_COPIES_MACHINE_FOLDER_PURGE_DAYS * DAY;
      if (ended || stale) { registry.delete(key); changed = true; continue; }
      const target = launch?.outcome === 'connected' ? launch.targetStudioId ?? r.target : r.target;
      const state = !r.opened && !launch ? 'built' : target && launch?.outcome === 'connected' ? 'open' : 'starting';
      if (state === 'built' && !built) continue;
      const used = target ? lastUsed.get(target) : undefined;
      out.push({
        target: target ?? '', machine: r.machine, file: r.file, pid: launch?.pid ?? r.pid ?? undefined,
        placeId: r.placeId ?? undefined, project: r.kind === 'reference' ? undefined : r.project ?? undefined, purpose: r.purpose,
        kind: r.kind === 'reference' ? 'reference' : 'test', ...(r.kind === 'reference' ? { reference: r.reference ?? null } : {}),
        openedAt: r.openedAt, lastUsedAt: used ? new Date(used).toISOString() : r.openedAt,
        state, ...(r.run ? { run: r.run } : {}),
      });
    }
    if (changed) saveRegistry();
    return out.sort((a, b) => a.openedAt.localeCompare(b.openedAt));
  }

  /**
   * Copies picked a machine but not built and delivered yet (no file, so not on list()): openCount counts them, so
   * Devices lists them too, each as a 'starting' copy with no window or file, or its "N of M" says more than it shows
   * (the user asked why a full machine showed one row fewer than its count).
   * @returns {ListedCopy[]}
   */
  const beingMade = () => [...starting].filter((s) => !s.file).map((s) => {
    const at = s.openedAt ?? new Date(now()).toISOString();
    return { target: '', machine: s.machine, file: '', placeId: s.placeId, project: s.project, purpose: s.purpose ?? null, kind: /** @type {const} */ ('test'), openedAt: at, lastUsedAt: at, state: /** @type {const} */ ('starting'), ...(s.run ? { run: s.run } : {}) };
  });

  /**
   * How many copies are on their way on a machine: from its pick until its Studio is open and synced, or the opening
   * failed, and a copy being restarted. Unlike beingMade it goes on once the file is there: the launch can still wait
   * for its turn then, with no Studio to see yet (its machine's app must not restart: DEVICES_UPDATES_WAIT_FOR_TESTS).
   * @param {string} machine
   */
  const comingCount = (machine) => startingOn(machine).length;

  /**
   * A copy launched on a machine whose launch has not connected yet, by the file its Studio opened: Studio lists its
   * window before the launch matches it, and that window is this copy, never a plain Studio (Devices, list_roblox_studios).
   * @param {string} machine @param {string} file @returns {ListedCopy|null}
   */
  const launchingFor = (machine, file) => (machine && file ? list().find((c) => c.machine === machine && !c.target && c.state === 'starting' && c.file && sameFile(c.file, file)) ?? null : null);

  /** One copy by its window, or null. @param {string} targetStudioId */
  const byTarget = (targetStudioId) => list().find((c) => c.target === targetStudioId) ?? null;

  // downloadPlace: a place's latest saved version, for the window panel's Publish (launch/publish.js).
  /**
   * Copies open or being made on a machine, as testCopies.maxPerMachine counts them. With kind, only that kind: the
   * Devices card's "N of M" counts 'test' (TEST_COPIES_REFERENCE_COPIES); a copy still being made counts as a test copy.
   * With others, only those run_playtest did not open (it counts its own in its slots), with the slots their
   * multi-client tests take: held, or by the server and client windows open now, a plain Studio's test included. Blender's
   * slots are in all but the counts of one kind (blenderSlots; Devices lists each job as its own row).
   * @param {string} machine @param {{kind?: 'test'|'reference', others?: boolean}} [o]
   */
  const openCount = (machine, { kind, others = false } = {}) => {
    if (others) {
      const theirs = list().filter((c) => c.machine === machine && c.state !== 'built' && !registry.get(keyOf(c.machine, c.file))?.scripted);
      // TEST_COPIES_COUNT_UNTRACKED_PROCESSES: copies that would not close take room as agents' copies do.
      const known = new Set(list().map((c) => c.target));
      /** @type {Map<string, number>} */
      const tests = new Map();
      if (TEST_COPIES_COUNT_PLAY_PROCESSES) for (const s of deps.playSessions?.() ?? []) if (s.machine === machine && s.parent) tests.set(s.parent, (tests.get(s.parent) ?? 0) + 1);
      const plain = [...tests].reduce((a, [parent, n]) => a + (known.has(parent) ? 0 : n), 0);
      return blenderOn(machine) + plain + theirs.length + theirs.reduce((a, c) => a + testExtraSlots(tests.get(c.target) ?? 0, reserved.get(c.target)?.extra), 0) + startingOn(machine).filter((x) => !x.file && !x.scripted).reduce((a, x) => a + 1 + (x.extra ?? 0), 0) + (untracked.get(machine) ?? 0);
    }
    if (!kind) return openOn(machine);
    const listed = list().filter((c) => c.machine === machine && c.state !== 'built' && c.kind === kind).length;
    return listed + (kind === 'test' ? startingOn(machine).filter((s) => !s.file).length : 0);
  };

  /**
   * A test copy's own Studio process (the recorded pid while it still holds the copy's file, else by file), as
   * closeCopy finds it. @param {string} targetStudioId
   * @returns {Promise<{ok: true, host: import('../../machines/placeHost.js').PlaceHost, pid: number|null}|{ok: false, error: string}>}
   */
  async function copyProcess(targetStudioId) {
    const copy = testCopyOf(String(targetStudioId || '').trim());
    if (!copy) return { ok: false, error: `'${targetStudioId}' is not a test copy the gateway opened.` };
    const reach = hostFor(copy.machine);
    if ('problem' in reach) return { ok: false, error: reach.problem.summary };
    /** @type {import('../../machines/placeHost.js').PlaceProcess[]} */
    let procs;
    try { procs = await reach.host.listStudioProcesses({ fresh: true }); } catch (e) { return { ok: false, error: `Could not list the Studios on '${copy.machine}': ${errorText(e)}` }; }
    const proc = copyProcessIn(procs, copy);
    return { ok: true, host: reach.host, pid: proc?.pid ?? null };
  }

  /**
   * A test copy's process in a machine's list: its launch's pid while that is still the launch's and holds the copy's
   * file (processMatch.js, TEST_COPIES_CLOSE_MATCHES_PID_AND_FILE), else the process that has the file open (each copy's
   * file is its own), else null.
   * @template {import('../../machines/placeHost.js').PlaceProcess} P
   * @param {P[]} procs @param {{pid: number|null, launchedAt?: number|null, file: string}} copy @returns {P|null}
   */
  function copyProcessIn(procs, copy) {
    const launch = { pid: copy.pid, launchedAt: copy.launchedAt ?? null, processFile: copy.processFile ?? null, place: { file: copy.file } };
    return launchedProcess(procs, launch, now(), { holdsFile: TEST_COPIES_CLOSE_MATCHES_PID_AND_FILE })
      ?? holderOf(procs, copy.file);
  }

  /**
   * The Studios a test copy started that are still running (a multi-client test's server and clients; run_playtest).
   * @param {string} targetStudioId @returns {Promise<{ok: true, pids: number[]}|{ok: false, error: string}>}
   */
  async function playChildren(targetStudioId) {
    const found = await copyProcess(targetStudioId);
    if (!found.ok) return found;
    if (!found.host.playChildren) return { ok: false, error: 'this machine cannot list the Studios a Studio started' };
    if (found.pid === null) return { ok: true, pids: [] };
    try { return { ok: true, pids: await found.host.playChildren(found.pid) }; } catch (e) { return { ok: false, error: errorText(e) }; }
  }

  /**
   * Ends the Studios a test copy started (a multi-client test's server and clients), leaving the copy open.
   * @param {string} targetStudioId @returns {Promise<{ok: true, stopped: number[]}|{ok: false, error: string}>}
   */
  async function stopPlayChildren(targetStudioId) {
    const found = await copyProcess(targetStudioId);
    if (!found.ok) return found;
    if (!found.host.playChildren || !found.host.stopProcesses) return { ok: false, error: 'this machine cannot end the Studios a Studio started' };
    if (found.pid === null) return { ok: true, stopped: [] };
    try {
      const pids = await found.host.playChildren(found.pid);
      if (pids.length) await found.host.stopProcesses(pids);
      return { ok: true, stopped: pids };
    } catch (e) { return { ok: false, error: errorText(e) }; }
  }

  return {
    open, openForAgent, carryOnTickets, stopTickets, saveFirst, build, testCopyOf, syncCopy, closeCopy, warmWindowOf, closeWarmWindow, closeAllWarm,
    warmWindows: () => warmPool.map((w) => ({ ...w })),
    emptyStudiosHeld,
    /** How long a machine's last test copies took from being made to their window connecting, newest first; connected: false: it had not after that long. @param {string} machine */
    recentOpenings: (machine) => (openings.get(machine) ?? []).map((o) => ({ ...o })),
    whileReopening, windowGone, touch, notePlaytest, closeIdle, sweep, list, beingMade, comingCount, launchingFor, byTarget, openCount, downloadPlace: download,
    playChildren, stopPlayChildren, playtestMachines, machinesOut, machinesAway, openTrial, reserve, claimBlender,
    /** The Blender jobs taking room now, and the slots they take on a machine. */
    blenders: () => [...blenders].map((b) => ({ ...b })),
    blenderSlots: blenderOn,
    /** Everyone waiting for room looks again now (an update started: run_playtest's waits may end). */
    wakeWaiters: wake,
    /** Copies waiting for room now, across machines (TEST_COPIES_ROOM_FIRST_COME_FIRST_SERVED). */
    waitingForRoom: () => roomQueue.length,
  };
}

/** @typedef {ReturnType<typeof createTestCopies>} TestCopies */
