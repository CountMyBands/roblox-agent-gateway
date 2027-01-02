// @ts-check
// open_place: agents open a Studio place themselves, on any machine, without
// ever opening the same place twice.
//
// The failure this prevents: a place whose Studio MCP connection is off is
// invisible in list_roblox_studios, so an agent that only looks there opens
// it again, still can't see it, and opens it again. Here a launch happens
// only when the place is neither listed nor running as a Studio process on
// that machine (STUDIO_LAUNCH_NEVER_OPEN_TWICE), and every launch is recorded
// (pid included, persisted to launches.json) so a window the gateway opened
// is recognised even when its command line does not name the place. A window
// open without MCP gets one terminal answer, open_without_mcp.
//
// On top of that: one decision per machine at a time
// (STUDIO_LAUNCH_ONE_PER_MACHINE_AT_ONCE), launches on one machine spaced by
// studio.launch.gapMs (two Studios starting together sign the account out), a
// cooldown after a launch that never connected
// (studio.launch.relaunchCooldownMinutes; it holds agents only, never the
// user's own Open or Restart click), and no launch into a signed-out machine
// (SIGN_IN_REFUSE_LAUNCHES).
// v2: lib/place-launcher.js (createPlaceLauncher).
import fs from 'node:fs';
import path from 'node:path';
import { RuleRefusal } from '../../rules/decision.js';
import { errorText, fill, textResult } from '../../core/text.js';
import { faultOf, refusalFault } from '../../core/fault.js';
import { baseName, fileKey, isTestCopyFile, isWindowsPath, normalizeFile, sameFile } from '../../machines/placeHost.js';
import { signedOutMessage } from '../signIn/scan.js';
import { launchedProcess } from './processMatch.js';
import {
  STUDIO_LAUNCH_CLOSED_SKIPS_COOLDOWN, STUDIO_LAUNCH_CONNECT_TIMEOUT_MS, STUDIO_LAUNCH_CONNECT_TIMEOUT_MS_TEXT, STUDIO_LAUNCH_FAILED_TEXT,
  STUDIO_LAUNCH_IDENTIFY_POLL_MS, STUDIO_LAUNCH_IDENTIFY_TIMEOUT_MS, STUDIO_LAUNCH_IN_BACKGROUND, STUDIO_LAUNCH_MAX_WAIT_MS,
  STUDIO_LAUNCH_ONE_PER_MACHINE_AT_ONCE, STUDIO_LAUNCH_PLACE_FILE_RULES, STUDIO_LAUNCH_PLACE_FILE_RULES_TEXT,
  STUDIO_LAUNCH_POLL_MS, STUDIO_LAUNCH_RECORD_LIMIT, STUDIO_LAUNCH_RECORD_TTL_MS, STUDIO_LAUNCH_REFUSE_UNKNOWN_UNIVERSE,
  STUDIO_LAUNCH_UNIVERSE_LOOKUP_TIMEOUT_MS, STUDIO_LAUNCH_UNIVERSE_LOOKUP_URL, STUDIO_LAUNCH_WAIT_MS, STUDIO_LAUNCH_YOUNGEST_PROCESS_GUESS,
  STUDIO_LAUNCH_NEVER_OPEN_TWICE_TEXT, STUDIO_LAUNCH_RESUME_AFTER_RESTART,
  STUDIO_LAUNCH_START_PAGE_CHECK_EVERY_MS, STUDIO_LAUNCH_START_PAGE_CLOSE_WITHIN_MS, STUDIO_LAUNCH_START_PAGE_HOLDS_NO_PLACE, STUDIO_LAUNCH_REOPEN_CLOSES_OWN_START_PAGE, STUDIO_LAUNCH_OPEN_IN_START_PAGE, STUDIO_LAUNCH_OPEN_IN_START_PAGE_LISTED_MS, STUDIO_LAUNCH_OPEN_IN_START_PAGE_RETRY_MS, STUDIO_LAUNCH_OPEN_IN_START_PAGE_TRIES, STUDIO_LAUNCH_START_PAGE_FAIL_MS, STUDIO_LAUNCH_ADOPT_REOPENED_COPIES, STUDIO_LAUNCH_START_PAGE_FAIL_MS_TEXT,
  STUDIO_LAUNCH_MATCH_UNTITLED_BY_PID, STUDIO_LAUNCH_MATCH_UNTITLED_EVERY_MS,
  STUDIO_LAUNCH_GAP_COUNTS_TEST_STARTS, STUDIO_LAUNCH_GAP_BEFORE_TEST_TEXT, STUDIO_LAUNCH_GAP_AFTER_TEST_TEXT, STUDIO_LAUNCH_IN_USE_TEXT, STUDIO_LAUNCH_PLACE_LOADS_MS,
} from '../../constants/launches.js';
import { TEST_COPIES_CLOSE_ABANDONED } from '../../constants/testCopies.js';
import {
  SIGN_IN_AFTER_LAUNCH_CHECK_EVERY_MS, SIGN_IN_AFTER_LAUNCH_CHECK_MS, SIGN_IN_AFTER_LAUNCH_CHECK_MS_TEXT, SIGN_IN_LAUNCH_SLACK_MS,
} from '../../constants/signIn.js';
import { isJsonObject, readStore, writeFileAtomic } from '../../core/files.js';
import { MACHINES_MODE_OPEN_PLACE_TEXT } from '../../constants/machines.js';
import { placesOff } from './freeMachine.js';

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('../../rules/decision.js').DecisionInit} DecisionInit
 * @typedef {import('../../machines/placeHost.js').PlaceHost} PlaceHost
 * @typedef {import('../../machines/placeHost.js').PlaceProcess} PlaceProcess
 * @typedef {import('../../machines/placeHost.js').Reach} Reach
 * @typedef {import('../../machines/placeHost.js').NoReach} NoReach
 * @typedef {import('./studios.js').StudioAccess} StudioAccess
 * @typedef {import('../signIn/watch.js').SignInWatch} SignInWatch
 *
 * @typedef {{machine: string, placeId?: number, universeId?: number|null, file?: string, testCopy?: boolean, byUser?: boolean, userClick?: boolean}} Spec  byUser: the user opened it from the dashboard (Projects' Open in Studio);
 *   userClick: the user's own Open or Restart click (the dashboard, the app or the plugin's banner), whoever's window it is: never held by the relaunch cooldown
 *
 * @typedef {object} LaunchRecord  one entry of launches.json
 * @property {string} key                 '<machine>|place:<id>' or '<machine>|file:<path>'
 * @property {string} machine
 * @property {{place_id?: number, universe_id?: number, file?: string}} place
 * @property {boolean} launched           the gateway started the window (false: found it open and watched it)
 * @property {number|null} pid
 * @property {number} launchedAt
 * @property {number} [startedAt]
 * @property {string} outcome             launching | starting | connected | open_without_mcp | failed | closed
 * @property {number|null} outcomeAt
 * @property {string|null} message
 * @property {string} [targetStudioId]
 * @property {string} [name]
 * @property {boolean} [testCopy]
 * @property {string|null} [processFile]  the place file on its process's command line when that is not the place's own
 * @property {boolean} [byUser]       the user opened it from the dashboard: their own Studio, not the gateway's (openedAs says launched: false)
 * @property {boolean} [signedOut]
 * @property {boolean} [startPage]        Studio came up on its Start Page (STUDIO_LAUNCH_START_PAGE_FAIL_MS)
 * @property {string} [startPageWindow]   that Start Page window's target_studio_id
 * @property {boolean} [closedByGateway]
 * @property {string} [undoBaseline]
 * @property {string} [savedStep]        the undo step its last save_place covered (STUDIO_CLOSE_AGENT_STEP_PATTERN)
 *
 * @typedef {{ok: boolean, status: string, machine?: string, place?: *, message?: string, [k: string]: *}} Answer
 * @typedef {{result: Answer}|{watch: {record: LaunchRecord, promise: Promise<LaunchRecord>, label: string}}} Outcome
 */

// "closed": close_studio ended the window; the place may be opened again at once.
const TERMINAL = new Set(['connected', 'open_without_mcp', 'failed', 'closed']);
const SECOND = 1000;
const STILL_CLOSING = /Does not meet open place requirements/i; // not-a-rule: Studio's own words while its last place is closing

/** Whether a listed window shows this file. Studio lists a window's file as the place opens; its name can stay empty many seconds longer. @param {import('./studios.js').Listed} s @param {string} file */
const showsFile = (s, file) => [s.name, s.file ?? ''].some((x) => baseName(x).toLowerCase() === baseName(file).toLowerCase());
const MINUTE = 60 * SECOND; // not-a-rule: unit
const seconds = (/** @type {number} */ ms) => Math.max(0, Math.round(ms / SECOND));
const positiveInt = (/** @type {*} */ v) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };
const given = (/** @type {*} */ v) => v !== undefined && v !== null && v !== '';

/**
 * Asks Roblox which universe a place is in. null: Roblox has no such place.
 * @param {typeof fetch} fetchImpl @returns {(placeId: number) => Promise<number|null>}
 */
export const universeLookup = (fetchImpl) => async (placeId) => {
  const response = await fetchImpl(fill(STUDIO_LAUNCH_UNIVERSE_LOOKUP_URL, { placeId }), { signal: AbortSignal.timeout(STUDIO_LAUNCH_UNIVERSE_LOOKUP_TIMEOUT_MS) });
  if (response.status === 404 || response.status === 400) return null; // not-a-rule: HTTP statuses for "no such place"
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return positiveInt((await response.json())?.universeId);
};

/** The real sleep: resolves after ms, or at once when the signal aborts. @param {number} ms @param {AbortSignal} [signal] */
export const realSleep = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve(undefined);
  const timer = setTimeout(done, ms);
  function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(undefined); }
  signal?.addEventListener('abort', done, { once: true });
});

/**
 * @param {object} o
 * @param {Registry} o.rules
 * @param {Activity} o.activity
 * @param {(machine: string) => Reach|NoReach} o.hostFor
 * @param {StudioAccess} o.studios
 * @param {SignInWatch|null} [o.signIn]   null: no sign-in watch (tests)
 * @param {string} o.dataDir
 * @param {() => number} [o.now]
 * @param {() => string} [o.exampleMachine]  the machine name refusals give as an example (the hub)
 * @param {(ms: number, signal?: AbortSignal) => Promise<void>} [o.sleep]
 * @param {(placeId: number) => Promise<number|null>} [o.findUniverse]
 * @param {(targetStudioId: string) => void} [o.onConnected]  a window the gateway launched (not a test copy) connected for the first time
 * @param {(machine: string, since: number) => Promise<string|null>} [o.startPageOf]  a window on that machine, first listed after `since`, sitting on Studio's Start Page (its id), else null
 * @param {(machine: string, pid: number) => Promise<string|null>} [o.startPageWindowOf]  that Studio process's listed window when it
 *   answers "Place is not open" now (its id), else null: STUDIO_LAUNCH_START_PAGE_HOLDS_NO_PLACE
 * @param {(record: LaunchRecord) => void} [o.onSettled]  every launch that settled (the copies-not-connecting alert, the MCP-setting check)
 * @param {import('./observe.js').ModeGuard} o.guard  GATEWAY_MODE: nothing is launched or closed unless the gateway is in full mode
 * @param {((fullId: string) => Promise<{pid: number}|{problem: string}>)|null} [o.processOf]  the Studio process behind a listed
 *   window (the studios feature's): finds a launch's untitled window (STUDIO_LAUNCH_MATCH_UNTITLED_BY_PID)
 * @param {(fullId: string) => boolean} [o.stillOpen]  the studios feature: this window is on its machine's list, or that machine
 *   has not been listed since the gateway started
 * @param {(machine: string) => boolean} [o.personAt]  someone is at that machine, or it has not said lately (the deviceLoad feature)
 */
export function createLauncher({ rules, activity, hostFor, studios, guard, stillOpen = () => false, signIn = null, dataDir, now = Date.now, sleep = realSleep, findUniverse = universeLookup(fetch), onConnected = () => {}, startPageOf = async () => null, startPageWindowOf = async () => null, onSettled = () => {}, exampleMachine = () => 'machine', processOf = null, personAt = () => false }) {
  const file = path.join(dataDir, 'launches.json');
  const loaded = readStore(file, (s) => Array.isArray(s.records) && s.records.every(isJsonObject));
  if (loaded.error) activity.event({ type: 'open-place', message: loaded.error.message, serious: loaded.error.serious });
  /** @type {LaunchRecord[]} */
  let records = loaded.data?.records ?? [];
  // Launches an earlier process left unfinished (STUDIO_LAUNCH_RESUME_AFTER_RESTART): resumeLeftover() watches them.
  const leftover = new Set(records.filter((r) => !TERMINAL.has(r.outcome)));
  /** @type {Map<string, Promise<Outcome>>} */
  const deciding = new Map();
  /** @type {Map<string, {record: LaunchRecord, promise: Promise<LaunchRecord>, label: string}>} */
  const watches = new Map();
  /** @type {Map<string, Promise<void>>} */
  const machineLocks = new Map();
  /** @type {Map<number, number>} */
  const universes = new Map();
  const draining = new AbortController();
  const stopping = new AbortController();
  const stopped = () => stopping.signal.aborted;

  // A window close_studio ended. Its machine's MCP proxy can list it for a
  // few seconds more, and that listing must never pass for the place being open.
  const isClosed = (/** @type {string} */ id) => {
    for (let i = records.length - 1; i >= 0; i--) {
      if (records[i].targetStudioId === id) return records[i].outcome === 'closed';
    }
    return false;
  };

  // launches.json is written off the gateway's thread (the app's window froze with sync writes of big files on it, the user
  // 2026-12-06): one writer, the newest records each time, any saves made meanwhile folded into the next write. A
  // shutdown or drain writes what is left at once, so the next process finds every launch still starting.
  let wanted = 0; // saves asked for
  let written = 0; // the newest save on disk
  /** @type {Promise<void>|null} */
  let writing = null;
  const snapshot = () => `${JSON.stringify({ records })}\n`;
  /** @param {*} e */
  const saveFailed = (e) => activity.event({ type: 'open-place', message: `could not save launches.json: ${e instanceof Error ? e.message : e}` });

  function save() {
    const cutoff = now() - STUDIO_LAUNCH_RECORD_TTL_MS;
    // A window the gateway opened stays its own while it is open, however many launches came after it.
    const kept = new Set(records.filter((r) => !TERMINAL.has(r.outcome)
      || (r.outcome === 'connected' && r.launched && r.targetStudioId && (r.launchedAt > cutoff || stillOpen(r.targetStudioId)))));
    const rest = new Set(records.filter((r) => !kept.has(r) && r.launchedAt > cutoff).slice(-STUDIO_LAUNCH_RECORD_LIMIT));
    records = records.filter((r) => kept.has(r) || rest.has(r));
    if (loaded.error) return;
    wanted++;
    writing ??= writeLoop();
  }

  async function writeLoop() {
    try {
      await fs.promises.mkdir(dataDir, { recursive: true });
      while (written < wanted) {
        const gen = wanted;
        const tmp = `${file}.${gen}.tmp`;
        await fs.promises.writeFile(tmp, snapshot(), 'utf8');
        // A shutdown wrote newer records meanwhile (saveNow): this one is stale.
        if (written >= gen) { fs.rmSync(tmp, { force: true }); continue; }
        fs.renameSync(tmp, file);
        written = gen;
      }
    } catch (e) { saveFailed(e); written = wanted; } finally { writing = null; }
  }

  /** Writes what is left now (shutdown, drain): the next process reads it at start. */
  function saveNow() {
    if (written >= wanted) return;
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      writeFileAtomic(file, snapshot());
    } catch (e) { saveFailed(e); }
    written = wanted;
  }

  // ------------------------------------------------------------ inputs

  /** @param {Record<string, *>} args @returns {Spec|{error: string}} */
  function parseSpec(args) {
    const machine = String(args.machine ?? '').trim();
    if (!machine) return { error: `open_place needs machine: the machine name from list_roblox_studios (e.g. '${exampleMachine()}').` };
    const hasPlace = given(args.place_id);
    const hasFile = typeof args.file === 'string' && args.file.trim() !== '';
    if (hasPlace === hasFile) return { error: 'open_place needs exactly one of place_id (a published place) or file (an absolute .rbxl/.rbxlx path on that machine).' };
    if (hasPlace) {
      const placeId = positiveInt(args.place_id);
      if (!placeId) return { error: `place_id must be a positive integer, got '${args.place_id}'.` };
      const universeId = given(args.universe_id) ? positiveInt(args.universe_id) : null;
      if (given(args.universe_id) && !universeId) return { error: `universe_id must be a positive integer, got '${args.universe_id}'.` };
      return { machine, placeId, universeId };
    }
    // C:/Games/x.rbxl is the same file to Windows, and how many agents write it.
    const filePath = /^[A-Za-z]:\//.test(args.file.trim()) ? args.file.trim().replace(/\//g, '\\') : args.file.trim();
    if (/[\0\r\n"]/.test(filePath)) return { error: `file contains characters a path cannot. ${STUDIO_LAUNCH_PLACE_FILE_RULES_TEXT}` };
    if (!isWindowsPath(filePath) && !filePath.startsWith('/')) return { error: `file must be an absolute path on that machine, got '${filePath}'. ${STUDIO_LAUNCH_PLACE_FILE_RULES_TEXT}` };
    if (!STUDIO_LAUNCH_PLACE_FILE_RULES.some((ext) => filePath.toLowerCase().endsWith(ext))) return { error: `file must be a place file ending in ${STUDIO_LAUNCH_PLACE_FILE_RULES.join(' or ')}.` };
    return { machine, file: filePath };
  }

  const keyOf = (/** @type {Spec} */ s) => (s.file ? `${s.machine}|file:${normalizeFile(s.file)}` : `${s.machine}|place:${s.placeId}`);
  const placeOf = (/** @type {Spec} */ s) => (s.file ? { file: s.file } : { place_id: s.placeId, ...(s.universeId ? { universe_id: s.universeId } : {}) });
  const describePlace = (/** @type {Spec} */ s) => (s.file ? `'${baseName(s.file)}'` : `place ${s.placeId}`);

  /** Is this Studio process showing this place? @param {PlaceProcess} proc @param {Spec} spec */
  function processMatches(proc, spec) {
    if (spec.placeId) return proc.placeId === spec.placeId;
    const wanted = normalizeFile(/** @type {string} */ (spec.file));
    if (proc.file && normalizeFile(proc.file) === wanted) return true;
    // Windows titles a file window "<full path> - ... - Roblox Studio".
    return Boolean(proc.title) && normalizeFile(String(proc.title)).startsWith(`${wanted} - `);
  }

  /**
   * The listed window on a machine that has this place open, or null.
   * A file is matched by its name, a place by the placeId in its name or the
   * window's probed place; windows close_studio ended are left out.
   * @param {Spec} spec @param {{allowId?: string}} [o]
   */
  async function findOpen(spec, { allowId } = {}) {
    const entries = (await studios.listOn(spec.machine)).filter((e) => e.target_studio_id === allowId || !isClosed(e.target_studio_id));
    if (spec.file) {
      const found = entries.find((e) => showsFile(e, /** @type {string} */ (spec.file)));
      return found ? { ...found, name: baseName(spec.file) } : null;
    }
    for (const e of entries) if ((await studios.placeIdOf(e.target_studio_id, e.name)) === spec.placeId) return e;
    return null;
  }

  /**
   * STUDIO_LAUNCH_MATCH_UNTITLED_BY_PID: the launch's own window among those Studio MCP lists with no title (by id
   * alone), told by its Studio process; null when none is. Every untitled window is asked about again each round: the
   * process a new window resolves to can change as the machine's process list catches up (seen on home: a copy
   * whose window was listed seconds after launch still timed out). What each said goes into seen, for the timeout's message.
   * @param {Spec} spec @param {LaunchRecord} record @param {Map<string, string>} seen  window → what its process read as
   */
  async function untitledOwn(spec, record, seen) {
    if (!STUDIO_LAUNCH_MATCH_UNTITLED_BY_PID || !processOf || !spec.file || !record.pid) return null;
    const held = new Set(records.filter((r) => r !== record && r.targetStudioId).map((r) => r.targetStudioId));
    const untitled = (/** @type {import('./studios.js').Listed} */ e) => { const name = e.name.trim(); return !name || name === e.target_studio_id.slice(e.target_studio_id.indexOf(':') + 1); };
    const entries = (await studios.listOn(spec.machine)).filter((e) => untitled(e) && !isClosed(e.target_studio_id) && !held.has(e.target_studio_id));
    for (const e of entries) {
      const found = await processOf(e.target_studio_id).catch((err) => ({ problem: errorText(err) }));
      if (found && 'pid' in found && Number(found.pid) === Number(record.pid)) return e;
      seen.set(e.target_studio_id, found && 'pid' in found ? `pid ${found.pid}` : String(found?.problem ?? 'no answer'));
    }
    return null;
  }

  // ------------------------------------------------------------ records

  const latest = (/** @type {string} */ key) => { for (let i = records.length - 1; i >= 0; i--) if (records[i].key === key) return records[i]; return null; };
  // When the gateway last launched a Studio on this machine (0: never), from
  // the records, so the gap holds across a restart too.
  // The newest start, not the newest record: a copy opened in a kept Studio has that Studio's own, older start.
  const lastRecordOn = (/** @type {string} */ machine) => records.reduce((at, r) => (r.machine === machine && r.launched ? Math.max(at, r.launchedAt || 0) : at), 0);
  /** STUDIO_LAUNCH_GAP_COUNTS_TEST_STARTS: when a multi-client test's server and players last finished starting on each machine, and whose. @type {Map<string, {at: number, label: string}>} */
  const testStarts = new Map();
  // When a Studio last started on this machine: the gateway's last launch, or a multi-client test's starts after it.
  const lastLaunchOn = (/** @type {string} */ machine) => Math.max(lastRecordOn(machine), testStarts.get(machine)?.at ?? 0);
  /** The multi-client test whose starts are the machine's last Studio start, or null. @param {string} machine */
  const lastWasTest = (machine) => { const t = testStarts.get(machine); return t && t.at >= lastRecordOn(machine) ? t : null; };

  /** @param {Partial<LaunchRecord> & {key: string, machine: string, launched: boolean, launchedAt: number}} fields */
  function addRecord(fields) {
    const record = /** @type {LaunchRecord} */ ({ pid: null, place: {}, ...fields, outcome: fields.outcome || 'starting', outcomeAt: null, message: null });
    records.push(record);
    save();
    return record;
  }

  /**
   * Settles a launch. A launch that ends without connecting is an automatic
   * outcome, so it is a Decision naming what decided it.
   * @param {LaunchRecord} record @param {string} outcome @param {string|null} message @param {Partial<LaunchRecord>} [extra]
   */
  function settle(record, outcome, message, extra = {}) {
    Object.assign(record, { outcome, outcomeAt: now(), message, ...extra });
    save();
    const where = { machine: record.machine, ...(record.targetStudioId ? { studio: record.targetStudioId } : {}) };
    if (outcome === 'failed' || outcome === 'open_without_mcp') {
      activity.decide({
        ...where,
        ...(record.signedOut ? { constant: 'signIn.SIGN_IN_AFTER_LAUNCH_CHECK_MS' } : record.startPage ? { constant: 'launches.STUDIO_LAUNCH_START_PAGE_FAIL_MS' } : outcome === 'open_without_mcp' ? { constant: 'launches.STUDIO_LAUNCH_CONNECT_TIMEOUT_MS' } : { constant: 'launches.STUDIO_LAUNCH_FAILED_IS_FINAL' }),
        action: 'skip', summary: `${record.key}: ${outcome}${message ? ` - ${message}` : ''}`,
        agentText: message ?? outcome, detail: { key: record.key, outcome, pid: record.pid },
      });
    } else {
      activity.event({ type: 'open-place', ...where, message: `${record.key}: ${outcome}${message ? ` - ${message}` : ''}` });
    }
    if (outcome === 'connected' && record.launched && !record.testCopy && record.targetStudioId && record.undoBaseline === undefined) {
      try { onConnected(record.targetStudioId); } catch { /* the baseline is best effort */ }
    }
    try { onSettled(record); } catch { /* a listener's problem is its own */ }
    return record;
  }

  // ------------------------------------------------------------ answers

  /** @param {string} status @param {Spec} spec @param {Record<string, *>} [fields] @returns {Answer} */
  function answer(status, spec, fields = {}) {
    const isError = status === 'refused' || status === 'failed' || status === 'open_without_mcp';
    return { ok: !isError, status, machine: spec.machine, place: placeOf(spec), ...fields };
  }

  /** A refusal: recorded as a Decision, answered in v2's shape with the Decision's text and whose fault it is. @param {Spec} spec @param {Omit<DecisionInit, 'action'>} init @param {Record<string, *>} [extra] */
  function refuse(spec, init, extra = {}) {
    const d = activity.decide({ action: 'refuse', machine: spec.machine, ...init });
    // The dashboard shows why by its rule or constant; agents' open_place answer keeps v2's shape.
    return answer('refused', spec, { message: d.forAgent(), fault: refusalFault(d, d.forAgent()), ...(spec.byUser ? { reason: d.rule ?? d.constant } : {}), ...extra });
  }

  const connected = (/** @type {Spec} */ spec, /** @type {{target_studio_id?: string, name?: string}} */ listed) => answer('connected', spec, {
    target_studio_id: listed.target_studio_id,
    name: listed.name,
    message: `${describePlace(spec)} is open on '${spec.machine}' and connected. Use target_studio_id for every Studio tool call.`,
  });

  const withoutMcp = (/** @type {Spec} */ spec, /** @type {number|null|undefined} */ pid) => answer('open_without_mcp', spec, {
    pid: pid ?? null,
    message: fill(STUDIO_LAUNCH_CONNECT_TIMEOUT_MS_TEXT, { place: describePlace(spec), machine: spec.machine }),
  });

  /** @param {Spec} spec @param {LaunchRecord} record @returns {Answer} */
  function fromRecord(spec, record) {
    if (record.outcome === 'connected') return connected(spec, { target_studio_id: record.targetStudioId, name: record.name });
    if (record.outcome === 'open_without_mcp') return withoutMcp(spec, record.pid);
    if (record.outcome === 'failed' && record.signedOut) return answer('failed', spec, { pid: record.pid, signed_out: true, message: record.message, fault: 'user' });
    if (record.outcome === 'failed' && record.startPage) return answer('failed', spec, { pid: record.pid, start_page: true, message: record.message });
    if (record.outcome === 'failed' && record.closedByGateway) return answer('failed', spec, { pid: record.pid, closed: true, message: `${describePlace(spec)} on '${spec.machine}' never connected to Studio MCP (${record.message}) You may open one new copy; if that fails the same way, stop and tell the user.` });
    if (record.outcome === 'failed') return answer('failed', spec, { pid: record.pid, message: fill(STUDIO_LAUNCH_FAILED_TEXT, { problem: record.message ?? '' }) });
    return answer('starting', spec, {
      pid: record.pid,
      elapsed_seconds: seconds(now() - (record.startedAt || record.launchedAt)),
      message: fill(STUDIO_LAUNCH_NEVER_OPEN_TWICE_TEXT, { place: describePlace(spec), machine: spec.machine }),
    });
  }

  /**
   * Whose fault a launch that never connected was, as its own answer was recorded in History; undefined when nothing says
   * why it failed (the refusal then keeps its own, refusalFault). @param {Spec} spec @param {LaunchRecord} record
   */
  function failedFault(spec, record) {
    if (!record.message && !record.signedOut) return undefined;
    const failed = fromRecord(spec, record);
    return faultOf({ ...textResult(JSON.stringify(failed), true), structuredContent: failed });
  }

  // ------------------------------------------------------------ abandoning

  // A test copy the gateway launched that will never connect: end its Studio
  // (only while that pid still has this copy open: pids get reused) and
  // delete the file. Never any other window.
  /** @param {LaunchRecord} record @param {PlaceHost} host */
  async function closeAbandoned(record, host) {
    const copy = record.place?.file;
    if (!TEST_COPIES_CLOSE_ABANDONED || !record.launched || !record.testCopy || !record.pid || !copy || !isTestCopyFile(copy)) return false;
    if (guard.blocked('closeAbandoned', { machine: record.machine, summary: `${record.key}: did not close the test copy that never connected: observe mode`, detail: { pid: record.pid, file: copy } })) return false;
    try {
      // Only while that pid is still this launch's and holds the copy (processMatch.js, as close_studio asks).
      const proc = launchedProcess(await host.listStudioProcesses({ fresh: true }), record, now(), { holdsFile: true });
      if (!proc) return false;
      await host.stopStudio(proc.pid, { file: copy });
      Object.assign(record, { closedByGateway: true });
      save();
      activity.decide({ constant: 'testCopies.TEST_COPIES_CLOSE_ABANDONED', action: 'close', machine: record.machine, summary: `${record.key}: closed the test copy's Studio (pid ${proc.pid}): it never connected`, detail: { pid: proc.pid, file: copy } });
      return true;
    } catch (e) {
      activity.event({ type: 'open-place', machine: record.machine, message: `${record.key}: could not close the test copy's Studio (pid ${record.pid}): ${e instanceof Error ? e.message : e}` });
      return false;
    }
  }

  /**
   * A launch that came up on its Start Page: a test copy closes as any abandoned one; any other window the gateway
   * launched closes too while the launch is young (STUDIO_LAUNCH_START_PAGE_CLOSE_WITHIN_MS) and its process is still
   * that launch's: no place has loaded and nobody has used it yet. The user's own (byUser) never, nor any with
   * studio.launch.closeStartPage off (read on each use).
   * @param {LaunchRecord} record @param {PlaceHost} host @returns {Promise<boolean>} closed
   */
  async function closeStartPage(record, host) {
    if (record.testCopy) return closeAbandoned(record, host);
    const age = now() - (record.launchedAt || 0);
    if (!record.launched || record.byUser || !record.pid || !(age <= STUDIO_LAUNCH_START_PAGE_CLOSE_WITHIN_MS)) return false;
    if (rules.get('studio.launch.closeStartPage') === false) return false;
    if (guard.blocked('closeAbandoned', { machine: record.machine, summary: `${record.key}: did not close the Studio left on its Start Page: observe mode`, detail: { pid: record.pid } })) return false;
    try {
      // The pid still shows this launch and is not younger than it: never another window that took the number (processMatch.js).
      const proc = launchedProcess(await host.listStudioProcesses({ fresh: true }), record, now());
      if (!proc) return false;
      await host.stopStudio(proc.pid);
      Object.assign(record, { closedByGateway: true });
      save();
      activity.decide({ constant: 'launches.STUDIO_LAUNCH_START_PAGE_CLOSE_WITHIN_MS', action: 'close', machine: record.machine, summary: `${record.key}: closed the Studio it launched (pid ${proc.pid}): it came up on its Start Page ${seconds(age)} s after launching, with no place loaded`, detail: { pid: proc.pid, ageSeconds: seconds(age) } });
      return true;
    } catch (e) {
      activity.event({ type: 'open-place', machine: record.machine, message: `${record.key}: could not close the Studio left on its Start Page (pid ${record.pid}): ${e instanceof Error ? e.message : e}` });
      return false;
    }
  }

  /**
   * Tries to open spec inside a gateway-owned Studio sitting on its Start Page via Studio's native open_place tool
   * (STUDIO_LAUNCH_OPEN_IN_START_PAGE). Returns the opened Listed window on success, or null when unsupported or failed.
   * @param {string} window @param {Spec} spec @param {string} key
   * @returns {Promise<import('./studios.js').Listed|null>}
   */
  async function tryOpenInStartPage(window, spec, key) {
    if (!STUDIO_LAUNCH_OPEN_IN_START_PAGE || typeof studios.openInStartPage !== 'function') return null;
    /** @type {Awaited<ReturnType<NonNullable<typeof studios.openInStartPage>>>} */
    let res = { supported: false };
    for (let tries = 1; ; tries++) {
      res = await studios.openInStartPage(window, spec).catch((e) => ({ supported: /** @type {const} */ (true), ok: false, error: errorText(e) }));
      // Its last place is still closing: refused, nothing opened. A moment later it takes the file.
      if (!res?.supported || res.ok || tries >= STUDIO_LAUNCH_OPEN_IN_START_PAGE_TRIES || stopped() || !STILL_CLOSING.test(res.error ?? '')) break;
      await sleep(STUDIO_LAUNCH_OPEN_IN_START_PAGE_RETRY_MS, stopping.signal);
    }
    if (!res?.supported) return null;
    if (!res.ok) {
      activity.event({ type: 'open-place', machine: spec.machine, studio: window, message: `${key}: Studio's open_place on Start Page window ${window} failed (${res.error || 'unknown error'}); falling back` });
      return null;
    }
    // The id Studio named is the window's from now on. The one asked still answers for a few seconds, so it is never taken instead.
    const named = res.target_studio_id ?? null;
    const find = async () => {
      if (!named) return findOpen(spec, { allowId: window });
      const row = (await studios.listOn(spec.machine)).find((s) => s.target_studio_id === named && !s.noPlace);
      if (!row || !spec.file) return row ?? null;
      return showsFile(row, spec.file) ? { ...row, name: baseName(spec.file) } : null;
    };
    const until = now() + STUDIO_LAUNCH_OPEN_IN_START_PAGE_LISTED_MS;
    let listed = await find().catch(() => null);
    while (!listed && !stopped() && now() < until) {
      await sleep(STUDIO_LAUNCH_POLL_MS, stopping.signal);
      listed = await find().catch(() => null);
    }
    // Never listed under the id Studio named: the window that shows this file, whatever its id, is the one that opened it.
    if (!listed && named && spec.file && !stopped()) listed = await findOpen(spec, { allowId: window }).catch(() => null);
    if (!listed) {
      const rows = (await studios.listOn(spec.machine).catch(() => [])).map((s) => `${s.target_studio_id} "${s.name}"${s.file ? ` (${s.file})` : ''}${s.noPlace ? ' (no place)' : ''}`);
      activity.event({ type: 'open-place', machine: spec.machine, studio: window, message: `${key}: Studio's open_place on ${window} answered ok${named ? ` and named ${named}` : ''}, but ${describePlace(spec)} did not appear in list_roblox_studios within ${STUDIO_LAUNCH_OPEN_IN_START_PAGE_LISTED_MS / 1000} s; falling back. Listed: ${rows.join(', ') || 'nothing'}` });
      return null;
    }
    activity.decide({
      constant: 'launches.STUDIO_LAUNCH_OPEN_IN_START_PAGE', action: 'other', machine: spec.machine, studio: listed.target_studio_id,
      summary: `${key}: opened ${describePlace(spec)} inside Start Page window ${window} (now ${listed.target_studio_id}) without launching a new Studio`,
      detail: { window, targetStudioId: listed.target_studio_id, place: describePlace(spec) },
    });
    return listed;
  }

  /**
   * A Studio process that still names this place but whose window sits on its Start Page (STUDIO_LAUNCH_START_PAGE_HOLDS_NO_PLACE):
   * the place gets a new window. The window the gateway launched there is closed first
   * (STUDIO_LAUNCH_REOPEN_CLOSES_OWN_START_PAGE, studio.launch.closeStartPage); any other (the user's) is left open.
   * @param {PlaceProcess} proc @param {string} window @param {Spec} spec @param {PlaceHost} host @param {string} key
   */
  async function leftOnStartPage(proc, window, spec, host, key) {
    const own = [...records].reverse().find((r) => r.machine === spec.machine && r.pid === proc.pid && r.launched && launchedProcess([proc], r, now()));
    const mayClose = STUDIO_LAUNCH_REOPEN_CLOSES_OWN_START_PAGE && own && !own.byUser && !own.testCopy && rules.get('studio.launch.closeStartPage', { machine: spec.machine }) !== false
      && !guard.blocked('closeAbandoned', { machine: spec.machine, summary: `${key}: did not close the Studio it launched, now on its Start Page: observe mode`, detail: { pid: proc.pid } });
    if (own && mayClose) {
      try {
        await host.stopStudio(proc.pid);
        Object.assign(own, { closedByGateway: true });
        if (own.outcome !== 'closed') settle(own, 'closed', `closed by open_place: the window sat on its Start Page (Place is not open) when ${describePlace(spec)} was opened again`);
        else save();
        activity.decide({
          constant: 'launches.STUDIO_LAUNCH_REOPEN_CLOSES_OWN_START_PAGE', action: 'close', machine: spec.machine, studio: window,
          summary: `${key}: closed ${window} (pid ${proc.pid}), the Studio the gateway launched for it: its place had closed and it sat on its Start Page; opening ${describePlace(spec)} in a new window`,
          detail: { pid: proc.pid, window },
        });
        return;
      } catch (e) {
        activity.event({ type: 'open-place', machine: spec.machine, studio: window, message: `${key}: could not close ${window} (pid ${proc.pid}) on its Start Page: ${errorText(e)}; opening the place in a new window anyway` });
      }
    }
    activity.decide({
      constant: 'launches.STUDIO_LAUNCH_START_PAGE_HOLDS_NO_PLACE', action: 'other', machine: spec.machine, studio: window,
      summary: `${key}: Studio process ${proc.pid} still names it, but its window ${window} sits on its Start Page (Place is not open); opening ${describePlace(spec)} in a new window and leaving that one open`,
      detail: { pid: proc.pid, window, gatewayLaunched: Boolean(own && !own.byUser) },
    });
  }

  /** The machine's sign-in state when it is signed out (since a time), else null. @param {string} machine @param {{since?: number, maxAgeMs?: number}} [o] */
  async function signedOutNow(machine, { since = 0, maxAgeMs } = {}) {
    if (!signIn) return null;
    const state = await signIn.check(machine, maxAgeMs === undefined ? {} : { maxAgeMs }).catch(() => null);
    return state?.state === 'signed_out' && (!since || !state.at || state.at >= since) ? state : null;
  }

  /** @param {Spec} spec @param {string} label @param {LaunchRecord} record */
  const signedOutText = (spec, label, record) => `${signedOutMessage(spec.machine)}. ${fill(SIGN_IN_AFTER_LAUNCH_CHECK_MS_TEXT, { label, place: describePlace(spec) })}${record.closedByGateway ? ` The gateway closed that window (pid ${record.pid}).` : ''} Do not open another window there until then: open_test_copy and open_place refuse on '${spec.machine}' while it is signed out.`;

  /** A launch that has not connected: signed out, or the generic outcome. @param {LaunchRecord} record @param {Spec} spec @param {PlaceHost} host @param {string} label @param {string} outcome @param {string} message */
  async function giveUp(record, spec, host, label, outcome, message) {
    const signedOut = record.launched ? await signedOutNow(spec.machine, { since: (record.launchedAt || 0) - SIGN_IN_LAUNCH_SLACK_MS, maxAgeMs: 0 }) : null;
    if (signedOut) {
      record.signedOut = true;
      await closeAbandoned(record, host);
      return settle(record, 'failed', signedOutText(spec, label, record), { signedOut: true });
    }
    if (outcome === 'open_without_mcp' && await closeAbandoned(record, host)) {
      return settle(record, 'failed', `${message}; the gateway closed it (pid ${record.pid}) instead of leaving it open.`);
    }
    return settle(record, outcome, message);
  }

  // ------------------------------------------------------------ watching

  // Follow a starting window until MCP lists it, its process ends, or it has
  // been up long enough that MCP being off is the only explanation.
  /** @param {string} key @param {Spec} spec @param {PlaceHost} host @param {string} label @param {LaunchRecord} record */
  function watch(key, spec, host, label, record) {
    const existing = watches.get(key);
    if (existing) return existing;
    const startedAt = record.startedAt || record.launchedAt;
    const promise = (async () => {
      let signInCheckAt = startedAt + SIGN_IN_AFTER_LAUNCH_CHECK_MS;
      let startPageCheckAt = startedAt + STUDIO_LAUNCH_START_PAGE_FAIL_MS;
      let triedStartPageOpen = false;
      let untitledCheckAt = 0;
      /** @type {Map<string, string>} untitled windows seen, and what their process read as (STUDIO_LAUNCH_MATCH_UNTITLED_BY_PID) */
      const untitledSeen = new Map();
      while (!stopped()) {
        const listed = await findOpen(spec).catch(() => null);
        if (listed) return settle(record, 'connected', null, { targetStudioId: listed.target_studio_id, name: listed.name });
        // Listed by its id alone (STUDIO_LAUNCH_MATCH_UNTITLED_BY_PID); looked for once more before giving up.
        if (now() >= untitledCheckAt || now() - startedAt >= STUDIO_LAUNCH_CONNECT_TIMEOUT_MS) {
          untitledCheckAt = now() + STUDIO_LAUNCH_MATCH_UNTITLED_EVERY_MS;
          const own = await untitledOwn(spec, record, untitledSeen).catch(() => null);
          if (own) {
            activity.decide({ constant: 'launches.STUDIO_LAUNCH_MATCH_UNTITLED_BY_PID', action: 'other', machine: spec.machine, studio: own.target_studio_id, summary: `${key}: connected as ${own.target_studio_id}, which Studio MCP lists with no title; its Studio process is this launch's (pid ${record.pid})`, detail: { pid: record.pid, target: own.target_studio_id } });
            return settle(record, 'connected', null, { targetStudioId: own.target_studio_id, name: own.name });
          }
        }
        const procs = await host.listStudioProcesses().catch(() => null);
        if (procs && record.pid && !procs.some((p) => p.pid === record.pid)) {
          const late = await findOpen(spec).catch(() => null);
          if (late) return settle(record, 'connected', null, { targetStudioId: late.target_studio_id, name: late.name });
          return giveUp(record, spec, host, label, 'failed', `The Studio window for ${describePlace(spec)} on '${spec.machine}' (pid ${record.pid}) closed before its MCP connection came up - it may have crashed, hit a permission prompt, or been closed by the user.`);
        }
        if (now() - startedAt >= STUDIO_LAUNCH_CONNECT_TIMEOUT_MS) {
          const untitled = [...untitledSeen].map(([id, said]) => `${id} (${said})`).join(', ');
          const why = untitled ? `; Studio MCP listed untitled windows there whose process was not this launch's (pid ${record.pid}): ${untitled}` : '';
          return giveUp(record, spec, host, label, 'open_without_mcp', `not listed in MCP ${seconds(now() - startedAt)}s after it started${why}`);
        }
        // Stuck on the login dialog: no reason to wait out the connect timeout.
        if (record.launched && signIn && now() >= signInCheckAt) {
          signInCheckAt = now() + SIGN_IN_AFTER_LAUNCH_CHECK_EVERY_MS;
          if (await signedOutNow(spec.machine, { since: (record.launchedAt || 0) - SIGN_IN_LAUNCH_SLACK_MS })) {
            record.signedOut = true;
            await closeAbandoned(record, host);
            return settle(record, 'failed', signedOutText(spec, label, record), { signedOut: true });
          }
        }
        // Up on the Start Page with no place: try opening the place inside it once (STUDIO_LAUNCH_OPEN_IN_START_PAGE);
        // if Studio doesn't support it or it fails, close and settle failed as before.
        if (record.launched && now() >= startPageCheckAt) {
          startPageCheckAt = now() + STUDIO_LAUNCH_START_PAGE_CHECK_EVERY_MS;
          const window = record.pid ? await startPageOf(spec.machine, record.launchedAt || startedAt, record.pid).catch(() => null) : null;
          if (window && !(await findOpen(spec).catch(() => null))) {
            const recovered = !triedStartPageOpen && await tryOpenInStartPage(window, spec, key);
            triedStartPageOpen = true;
            if (recovered) return settle(record, 'connected', null, { targetStudioId: recovered.target_studio_id, name: recovered.name });
            record.startPage = true;
            const closed = await closeStartPage(record, host);
            return settle(record, 'failed', fill(STUDIO_LAUNCH_START_PAGE_FAIL_MS_TEXT, { machine: spec.machine, place: describePlace(spec), closed: closed ? ` The gateway closed that window (pid ${record.pid}).` : '' }), { startPage: true, startPageWindow: window });
          }
        }
        await sleep(STUDIO_LAUNCH_POLL_MS, stopping.signal);
      }
      return record;
    })();
    const entry = { record, promise, label };
    watches.set(key, entry);
    void promise.finally(() => { if (watches.get(key) === entry) watches.delete(key); });
    return entry;
  }

  /** @template T @param {string} machine @param {() => Promise<T>} task @returns {Promise<T>} */
  async function withMachineLock(machine, task) {
    if (!STUDIO_LAUNCH_ONE_PER_MACHINE_AT_ONCE) return task();
    const previous = machineLocks.get(machine) || Promise.resolve();
    /** @type {() => void} */
    let release = () => {};
    const mine = new Promise((resolve) => { release = () => resolve(undefined); });
    const tail = previous.then(() => mine);
    machineLocks.set(machine, /** @type {Promise<void>} */ (tail));
    await previous;
    try { return await task(); } finally { release(); if (machineLocks.get(machine) === tail) machineLocks.delete(machine); }
  }

  /** Runs under the machine lock right before each Studio launch there (run_playtest network: Studio's settings file checked). */
  /** @type {(machine: string) => Promise<void>} */
  let beforeLaunch = async () => {};
  /** @param {string} machine */
  const prepareLaunch = (machine) => beforeLaunch(machine).catch((e) => {
    activity.event({ type: 'open-place', machine, message: `before launching on '${machine}': ${e instanceof Error ? e.message : e}` });
  });

  /**
   * Runs task while no Studio starts on machine (run_playtest network, PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE):
   * under the machine lock, so no launch begins meanwhile, once studio.launch.gapMs has passed since the machine's last
   * launch (a Studio still starting reads its settings file by then).
   * starts (STUDIO_LAUNCH_GAP_COUNTS_TEST_STARTS): task starts a multi-client test's server and players: its wait says
   * so, and the next launch there waits studio.launch.gapMs from when task ended.
   * @template T @param {string} machine @param {() => Promise<T>} task @param {string} [label] who waits, for the hold's Decision
   * @param {{starts?: boolean}} [o]
   * @returns {Promise<T>}
   */
  function quietWindow(machine, task, label = 'run_playtest', { starts = false } = {}) {
    const counts = starts && STUDIO_LAUNCH_GAP_COUNTS_TEST_STARTS;
    return withMachineLock(machine, async () => {
      const gapMs = /** @type {number} */ (rules.get('studio.launch.gapMs', { machine }));
      const gap = lastLaunchOn(machine) + gapMs - now();
      if (gap > 0) {
        const summary = counts
          ? fill(STUDIO_LAUNCH_GAP_BEFORE_TEST_TEXT, { label, seconds: seconds(gap), machine, ago: seconds(now() - lastLaunchOn(machine)) })
          : `${label}: waiting ${seconds(gap)}s after the previous launch on '${machine}' before changing Studio's settings there (a Studio still starting reads them)`;
        activity.decide({ rule: 'studio.launch.gapMs', action: 'hold', machine, summary, detail: { remaining: seconds(gap) } });
        await sleep(gap, stopping.signal);
      }
      try { return await task(); } finally { if (counts) testStarts.set(machine, { at: now(), label }); }
    });
  }

  // ------------------------------------------------------------ deciding

  /** @param {string} key @param {Spec} spec @param {PlaceHost} host @param {string} label @returns {Promise<Outcome>} */
  async function decide(key, spec, host, label) {
    const active = watches.get(key);
    if (active) return { watch: active };

    // 1. Already open and connected.
    const listed = await findOpen(spec);
    let record = latest(key);
    if (listed) {
      if (record && !TERMINAL.has(record.outcome)) settle(record, 'connected', null, { targetStudioId: listed.target_studio_id, name: listed.name });
      return { result: connected(spec, listed) };
    }

    // 2. Already running, MCP or not: never launch it again (STUDIO_LAUNCH_NEVER_OPEN_TWICE).
    const procs = await host.listStudioProcesses({ fresh: true });
    /** @type {{proc: PlaceProcess, window: string, own: LaunchRecord}|null} */
    let reusableStartPage = null;
    {
      // A recorded pid only counts while that process is still the launch's (processMatch.js): a younger one is the
      // OS reusing the number for another window. Otherwise any process showing the place: never open it twice.
      const shows = [launchedProcess(procs, record, now()), ...procs.filter((p) => processMatches(p, spec))].filter((p) => p !== null);
      /** @type {Set<number>} */
      const seenPids = new Set();
      /** @type {PlaceProcess|null} */
      let running = null;
      for (const p of shows) {
        if (seenPids.has(p.pid)) continue;
        seenPids.add(p.pid);
        // STUDIO_LAUNCH_START_PAGE_HOLDS_NO_PLACE: its window answers "Place is not open", whatever its command line names.
        const startPage = STUDIO_LAUNCH_START_PAGE_HOLDS_NO_PLACE ? await startPageWindowOf(spec.machine, p.pid).catch(() => null) : null;
        if (startPage) {
          const own = [...records].reverse().find((r) => r.machine === spec.machine && r.pid === p.pid && r.launched && launchedProcess([p], r, now()));
          if (STUDIO_LAUNCH_OPEN_IN_START_PAGE && !reusableStartPage && own && !own.byUser && !own.testCopy && typeof studios.openInStartPage === 'function') {
            reusableStartPage = { proc: p, window: startPage, own };
          } else {
            await leftOnStartPage(p, startPage, spec, host, key);
          }
          continue;
        }
        running = p;
        break;
      }
      if (running) {
        const ours = Boolean(record && record.pid === running.pid);
        const startedAt = ours && record ? (record.startedAt || record.launchedAt) : running.age !== null ? now() - running.age * SECOND : 0;
        if (!ours || !record) {
          record = addRecord({ key, machine: spec.machine, place: placeOf(spec), launched: false, pid: running.pid, launchedAt: now(), startedAt });
          activity.decide({ constant: 'launches.STUDIO_LAUNCH_NEVER_OPEN_TWICE', action: 'skip', machine: spec.machine, summary: `${key}: not launched - Studio process ${running.pid} already shows it; watching that window instead`, detail: { place: describePlace(spec), machine: spec.machine, pid: running.pid } });
        }
        if (now() - startedAt < STUDIO_LAUNCH_CONNECT_TIMEOUT_MS) {
          // Watched again (e.g. connected, then MCP was turned off): the old
          // outcome no longer holds and must not be handed back as the answer.
          if (TERMINAL.has(record.outcome)) { Object.assign(record, { outcome: 'starting', outcomeAt: null, message: null }); save(); }
          return { watch: watch(key, spec, host, label, record) };
        }
        if (record.outcome !== 'open_without_mcp') {
          await giveUp(record, spec, host, label, 'open_without_mcp', `process ${running.pid} running ${seconds(now() - startedAt)}s but not listed in MCP`);
          if (record.outcome !== 'open_without_mcp') return { result: fromRecord(spec, record) };
        }
        return { result: withoutMcp(spec, running.pid) };
      }
    }

    // A launch left half-finished (the gateway restarted mid-wait) whose
    // window is gone never connected.
    if (record && !TERMINAL.has(record.outcome)) settle(record, 'failed', `The Studio window launched for ${describePlace(spec)} on '${spec.machine}'${record.pid ? ` (pid ${record.pid})` : ''} closed before its MCP connection came up.`);

    // 3. Guards. A signed-out Studio would open on its login dialog (SIGN_IN_REFUSE_LAUNCHES).
    if (signIn) {
      const signedOut = await signIn.problemNow(spec.machine).catch(() => null);
      if (signedOut) return { result: refuse(spec, { constant: 'signIn.SIGN_IN_REFUSE_LAUNCHES', summary: `Refused to open ${describePlace(spec)} on '${spec.machine}': Studio there is signed out`, detail: { signedOut, label } }, { signed_out: true }) };
    }
    // The relaunch cooldown holds agents' open_place only: the user's own Open or Restart click always launches.
    const t = now();
    const cooling = spec.userClick ? 0 : coolingDown(spec);
    if (cooling > 0 && record) {
      const wait = seconds(cooling);
      return { result: refuse(spec, { rule: 'studio.launch.relaunchCooldownMinutes', summary: `Refused to relaunch ${describePlace(spec)} on '${spec.machine}' for ${wait}s: its last launch never connected (${record.outcome})`, detail: { place: describePlace(spec), machine: spec.machine, ago: seconds(t - record.launchedAt), wait, outcome: record.outcome, message: record.message ?? '', why: record.message ? `${record.outcome}: ${record.message}` : record.outcome, fault: failedFault(spec, record) } }) };
    }
    if (spec.file && !(await host.fileExists(spec.file))) {
      return { result: refuse(spec, { constant: 'launches.STUDIO_LAUNCH_VALIDATE_ARGS', summary: `Refused to open '${spec.file}' on '${spec.machine}': no such file`, detail: { problem: `There is no file at '${spec.file}' on '${spec.machine}'. Check the path with the user.` } }) };
    }
    if (spec.placeId && !spec.universeId) {
      const placeId = spec.placeId;
      if (!universes.has(placeId)) {
        /** @type {number|null} */
        let universeId;
        try { universeId = await findUniverse(placeId); } catch (e) {
          if (STUDIO_LAUNCH_REFUSE_UNKNOWN_UNIVERSE) return { result: refuse(spec, { constant: 'launches.STUDIO_LAUNCH_REFUSE_UNKNOWN_UNIVERSE', summary: `Refused place ${placeId}: its universe could not be looked up`, detail: { placeId, error: errorText(e), fault: 'roblox' } }) };
          universeId = null;
        }
        if (!universeId && STUDIO_LAUNCH_REFUSE_UNKNOWN_UNIVERSE) return { result: refuse(spec, { constant: 'launches.STUDIO_LAUNCH_REFUSE_UNKNOWN_UNIVERSE', summary: `Refused place ${placeId}: Roblox has no such place`, agentText: `Roblox has no place ${placeId}. Check the place id.`, detail: { placeId } }) };
        if (universeId) universes.set(placeId, universeId);
      }
      spec.universeId = universes.get(placeId) ?? null;
    }

    // 3.5. Reuse a gateway-owned Start Page window via Studio's native open_place (STUDIO_LAUNCH_OPEN_IN_START_PAGE)
    // before paying studio.launch.gapMs and spawning a fresh Studio process.
    if (reusableStartPage) {
      const listed = await tryOpenInStartPage(reusableStartPage.window, spec, key);
      if (listed) {
        if (reusableStartPage.own.outcome !== 'closed') {
          Object.assign(reusableStartPage.own, { outcome: 'closed', outcomeAt: now(), message: `reused by open_place for ${describePlace(spec)}` });
        }
        const reused = addRecord({
          key, machine: spec.machine, place: placeOf(spec), launched: true, pid: reusableStartPage.proc.pid,
          launchedAt: reusableStartPage.own.launchedAt, ...(spec.testCopy ? { testCopy: true } : {}), ...(spec.byUser ? { byUser: true } : {}),
        });
        settle(reused, 'connected', null, { targetStudioId: listed.target_studio_id, name: listed.name });
        return { result: connected(spec, listed) };
      }
      await leftOnStartPage(reusableStartPage.proc, reusableStartPage.window, spec, host, key);
    }

    // 4. Launch, spaced from the machine's previous launch (the machine lock
    // is held, so launches there go one at a time). Recorded before anything
    // runs, so even a launch that dies halfway counts against the cooldown.
    const gapMs = /** @type {number} */ (rules.get('studio.launch.gapMs', { machine: spec.machine }));
    const gap = lastLaunchOn(spec.machine) + gapMs - now();
    if (gap > 0) {
      const test = lastWasTest(spec.machine);
      const summary = test
        ? fill(STUDIO_LAUNCH_GAP_AFTER_TEST_TEXT, { key, seconds: seconds(gap), machine: spec.machine, label: test.label })
        : `${key}: waiting ${seconds(gap)}s after the previous launch on '${spec.machine}' (launches that close together sign Studio out)`;
      activity.decide({ rule: 'studio.launch.gapMs', action: 'hold', machine: spec.machine, summary, detail: { remaining: seconds(gap) } });
      await sleep(gap, stopping.signal);
      if (stopped()) return { result: answer('failed', spec, { message: 'The gateway is shutting down; nothing was launched. Try again in a minute.' }) };
    }
    const before = new Set((await host.listStudioProcesses({ fresh: true }).catch(() => procs)).map((p) => p.pid));
    record = addRecord({ key, machine: spec.machine, place: placeOf(spec), launched: true, pid: null, launchedAt: now(), outcome: 'launching', ...(spec.testCopy ? { testCopy: true } : {}), ...(spec.byUser ? { byUser: true } : {}) });
    activity.event({ type: 'open-place', machine: spec.machine, message: `${key}: launching` });
    /** @type {{pid: number|null}|undefined} */
    let launched;
    await prepareLaunch(spec.machine);
    try {
      launched = await host.launch({ ...(spec.file ? { file: spec.file } : { placeId: spec.placeId, universeId: spec.universeId ?? null }) }, { background: STUDIO_LAUNCH_IN_BACKGROUND });
    } catch (e) {
      settle(record, 'failed', `Launching Studio on '${spec.machine}' failed: ${e instanceof Error ? e.message : e}`);
      return { result: fromRecord(spec, record) };
    }
    const pid = await identify(host, spec, before, launched?.pid ?? null);
    if (!pid) {
      const late = await findOpen(spec).catch(() => null);
      if (late) {
        settle(record, 'connected', null, { targetStudioId: late.target_studio_id, name: late.name });
        return { result: connected(spec, late) };
      }
      settle(record, 'failed', `Studio was launched on '${spec.machine}' but no new Studio process appeared within ${seconds(STUDIO_LAUNCH_IDENTIFY_TIMEOUT_MS)}s.`);
      return { result: fromRecord(spec, record) };
    }
    Object.assign(record, { pid, outcome: 'starting' });
    save();
    return { watch: watch(key, spec, host, label, record) };
  }

  // The new Studio process a launch created: the one naming the place if any,
  // otherwise (STUDIO_LAUNCH_YOUNGEST_PROCESS_GUESS) the youngest new one.
  /** @param {PlaceHost} host @param {Spec} spec @param {Set<number>} before @param {number|null} spawnedPid */
  async function identify(host, spec, before, spawnedPid) {
    const deadline = now() + STUDIO_LAUNCH_IDENTIFY_TIMEOUT_MS;
    while (!stopped()) {
      const procs = await host.listStudioProcesses({ fresh: true }).catch(() => /** @type {PlaceProcess[]} */ ([]));
      if (spawnedPid && procs.some((p) => p.pid === spawnedPid)) return spawnedPid;
      const fresh = procs.filter((p) => !before.has(p.pid));
      const match = fresh.find((p) => processMatches(p, spec));
      if (match) return match.pid;
      if (fresh.length && STUDIO_LAUNCH_YOUNGEST_PROCESS_GUESS) return [...fresh].sort((a, b) => (a.age ?? 0) - (b.age ?? 0))[0].pid;
      if (now() >= deadline) return null;
      await sleep(STUDIO_LAUNCH_IDENTIFY_POLL_MS, stopping.signal);
    }
    return null;
  }

  // ------------------------------------------------------------ the tool

  /**
   * open_place. Answers v2's shape: {ok, status, machine, place, message, ...}.
   * @param {Record<string, *>} args @param {{testCopy?: boolean, byUser?: boolean, userClick?: boolean, onLaunched?: () => void, wanted?: () => boolean, home?: string|null}} [o] testCopy: opened by open_test_copy;
   *   byUser: the user opened it from the dashboard (Projects' Open in Studio): the same rules, but the window is their own
   *   (openedAs says launched: false, so agents never take its sync, close or restart it), and a refusal carries its reason;
   *   userClick: the user's own Open or Restart click, whoever's window it is: the relaunch cooldown never holds it;
   *   home: the machine the agent that asks runs on, where someone being at it does not matter;
   *   onLaunched: called once the launch itself is done (or nothing was launched), before the wait for its connection;
   *   wanted: a caller inside the gateway with no call timeout to stay under waits until the launch settles
   *   (STUDIO_LAUNCH_CONNECT_TIMEOUT_MS after it at most) for as long as this says it still wants it, whatever wait_seconds says
   * @returns {Promise<Answer>}
   */
  async function open(args = {}, { testCopy = false, byUser = false, userClick = false, onLaunched, wanted, home = null } = {}) {
    const parsed = parseSpec(args);
    if ('error' in parsed) {
      const d = activity.decide({ constant: 'launches.STUDIO_LAUNCH_VALIDATE_ARGS', action: 'refuse', summary: `Refused open_place: ${parsed.error}`, detail: { problem: parsed.error } });
      return { ok: false, status: 'refused', message: d.forAgent(), fault: refusalFault(d, d.forAgent()), ...(byUser ? { reason: d.constant } : {}) };
    }
    const spec = parsed;
    if (byUser) spec.byUser = true;
    if (userClick) spec.userClick = true;
    // GATEWAY_MODE: while the gateway only watches, nothing is launched (the router refuses open_place first; this covers callers inside the gateway).
    const observing = guard.blocked('launch', { machine: spec.machine, summary: `Did not open ${describePlace(spec)} on '${spec.machine}': observe mode`, detail: { place: describePlace(spec) } });
    if (observing) return answer('refused', spec, { message: observing.forAgent(), fault: refusalFault(observing, observing.forAgent()), ...(byUser ? { reason: observing.rule ?? observing.constant } : {}) });
    if (testCopy || (spec.file && isTestCopyFile(spec.file))) spec.testCopy = true;
    const reach = hostFor(spec.machine);
    if ('problem' in reach) return refuse(spec, reach.problem);
    // Agents' open_place opens nothing on a machine that does not take their places (studio.launch.agentsMayOpen) or that
    // someone is using, unless the user asked for that machine; nothing at all in Off mode. A place that is open or
    // opening there already opens nothing. The user's own clicks and test copies are not held, as below.
    if (!spec.testCopy && !byUser && !userClick) {
      const off = placesOff(rules, spec.machine);
      const where = { place: describePlace(spec), machine: spec.machine, label: reach.label || spec.machine };
      if (off === 'mode') return refuse(spec, { rule: 'machines.mode', agentText: MACHINES_MODE_OPEN_PLACE_TEXT, summary: `Refused to open ${describePlace(spec)} on '${spec.machine}': it is in Off mode`, detail: where });
      const inUse = !off && spec.machine !== home && personAt(spec.machine);
      if ((off || inUse) && !(await isThere(spec))) {
        const asked = String(args.user_asked ?? '').trim();
        if (!asked) {
          return refuse(spec, off
            ? { rule: 'studio.launch.agentsMayOpen', summary: `Refused to open ${describePlace(spec)} on '${spec.machine}': it does not take agents' places`, detail: where }
            : { rule: 'studio.launch.agentsMayOpen', agentText: STUDIO_LAUNCH_IN_USE_TEXT, summary: `Refused to open ${describePlace(spec)} on '${spec.machine}': someone is using it`, detail: where });
        }
        activity.event({ type: 'open-place', machine: spec.machine, message: `${describePlace(spec)} opens on '${spec.machine}' because the user asked, the agent says: "${asked}"` });
      }
    }
    // A place on the machine's Places agents can't open list: agents' open_place is refused, even when the place is open
    // there already. The user's own clicks and test copies (open_test_copy, run_playtest, sync_test_copy) are not held.
    if (spec.placeId && !spec.testCopy && !byUser && !userClick) {
      const listed = rules.get('studio.launch.placesAgentsCantOpen', { machine: spec.machine });
      if (Array.isArray(listed) && listed.includes(String(spec.placeId))) {
        return refuse(spec, { rule: 'studio.launch.placesAgentsCantOpen', summary: `Refused to open place ${spec.placeId} on '${spec.machine}': it is on that machine's Places agents can't open list`, detail: { place: spec.placeId, machine: spec.machine, label: reach.label || spec.machine } });
      }
    }
    const requested = Number(args.wait_seconds);
    const waitMs = given(args.wait_seconds) && Number.isFinite(requested) ? Math.min(Math.max(0, requested * SECOND), STUDIO_LAUNCH_MAX_WAIT_MS) : STUDIO_LAUNCH_WAIT_MS;
    const deadline = now() + waitMs;
    const key = keyOf(spec);

    // A click decides on its own, after any agent's decision in flight for the place (the machine lock): it must
    // never share an agent's refusal by the relaunch cooldown.
    const decidingKey = spec.userClick ? `${key}|click` : key;
    let decision = deciding.get(decidingKey);
    if (!decision) {
      decision = withMachineLock(spec.machine, () => decide(key, spec, reach.host, reach.label)).finally(() => deciding.delete(decidingKey));
      deciding.set(decidingKey, decision);
    }
    /** @type {Outcome} */
    let outcome;
    try { outcome = await decision; } catch (e) {
      onLaunched?.();
      if (e instanceof RuleRefusal) return answer('refused', spec, { message: e.message, fault: refusalFault(e.decision, e.message), ...(byUser ? { reason: e.decision.rule ?? e.decision.constant } : {}) });
      return answer('failed', spec, { message: `Could not check '${spec.machine}' for ${describePlace(spec)}: ${e instanceof Error ? e.message : e}. Nothing was launched.`, fault: 'gateway' });
    }
    // The launch (spaced by studio.launch.gapMs) is done; what is left is the wait for its connection.
    onLaunched?.();
    if ('result' in outcome) return outcome.result;

    const { promise, record } = outcome.watch;
    while (!TERMINAL.has(record.outcome) && !draining.signal.aborted && !stopped()) {
      const left = wanted ? STUDIO_LAUNCH_POLL_MS : deadline - now();
      if (wanted ? !wanted() : left <= 0) break;
      const nap = new AbortController();
      const wake = () => nap.abort();
      for (const s of [stopping.signal, draining.signal]) s.addEventListener('abort', wake, { once: true });
      await Promise.race([promise, sleep(left, nap.signal)]);
      nap.abort();
      for (const s of [stopping.signal, draining.signal]) s.removeEventListener('abort', wake);
    }
    return fromRecord(spec, record);
  }

  /**
   * Opens Studio with no place (its Start Page) on a machine: a Restart whose window's place the gateway can't know
   * (STUDIO_USER_RESTART_START_PAGE). The same machine lock, sign-in check and gap between launches as open(); nothing
   * is waited for, since no place is coming to identify. Answers {ok, status: 'launched'|'refused'|'failed', message}.
   * @param {string} machine @param {{byUser?: boolean}} [o]
   * @returns {Promise<{ok: boolean, status: string, machine: string, message: string, reason?: string}>}
   */
  async function openStartPage(machine, { byUser = false } = {}) {
    const say = (/** @type {boolean} */ ok, /** @type {string} */ status, /** @type {string} */ message, extra = {}) => ({ ok, status, machine, message, ...extra });
    const observing = guard.blocked('launch', { machine, summary: `Did not open Studio on '${machine}': observe mode`, detail: { place: 'Start Page' } });
    if (observing) return say(false, 'refused', observing.forAgent(), byUser ? { reason: observing.rule ?? observing.constant } : {});
    const reach = hostFor(machine);
    if ('problem' in reach) {
      const d = activity.decide({ action: 'refuse', machine, ...reach.problem });
      return say(false, 'refused', d.forAgent(), byUser ? { reason: d.rule ?? d.constant } : {});
    }
    const host = reach.host;
    return withMachineLock(machine, async () => {
      if (signIn) {
        const signedOut = await signIn.problemNow(machine).catch(() => null);
        if (signedOut) {
          const d = activity.decide({ action: 'refuse', machine, constant: 'signIn.SIGN_IN_REFUSE_LAUNCHES', summary: `Refused to open Studio on '${machine}': Studio there is signed out`, detail: { signedOut, label: reach.label } });
          return say(false, 'refused', d.forAgent(), byUser ? { reason: d.constant } : {});
        }
      }
      const key = `${machine}|startPage`;
      const gapMs = /** @type {number} */ (rules.get('studio.launch.gapMs', { machine }));
      const gap = lastLaunchOn(machine) + gapMs - now();
      if (gap > 0) {
        activity.decide({ rule: 'studio.launch.gapMs', action: 'hold', machine, summary: `${key}: waiting ${seconds(gap)}s after the previous launch on '${machine}' (launches that close together sign Studio out)`, detail: { remaining: seconds(gap) } });
        await sleep(gap, stopping.signal);
        if (stopped()) return say(false, 'failed', 'The gateway is shutting down; nothing was launched. Try again in a minute.');
      }
      const record = addRecord({ key, machine, place: {}, launched: true, pid: null, launchedAt: now(), outcome: 'launching', ...(byUser ? { byUser: true } : {}) });
      activity.event({ type: 'open-place', machine, message: `${key}: launching` });
      await prepareLaunch(machine);
      try {
        await host.launch({ startPage: true }, { background: STUDIO_LAUNCH_IN_BACKGROUND });
      } catch (e) {
        settle(record, 'failed', `Launching Studio on '${machine}' failed: ${e instanceof Error ? e.message : e}`);
        return say(false, 'failed', record.message ?? 'Studio could not be launched');
      }
      // Nothing to watch for: the window shows on Devices once Studio connects.
      settle(record, 'connected', 'opened on its Start Page');
      return say(true, 'launched', `Studio is opening on '${machine}' on its Start Page.`);
    });
  }

  /** Whether a machine's Studio process is one the gateway is starting. @param {string} machine @param {number} pid */
  const isKept = (machine, pid) => records.some((r) => r.machine === machine && r.pid === pid && !TERMINAL.has(r.outcome));

  // ------------------------------------------------------------ for other features

  /**
   * The record that became this Studio, newest first. launched: the gateway
   * started the window (false: found it open and only watched it).
   * @param {string} targetStudioId
   */
  function openedAs(targetStudioId) {
    for (let i = records.length - 1; i >= 0; i--) {
      const r = records[i];
      // A launch that failed on the Start Page knows that window too (STUDIO_LAUNCH_START_PAGE_CLOSE_WITHIN_MS): close_studio may close it.
      if (r.targetStudioId === targetStudioId || (r.startPage && r.startPageWindow === targetStudioId)) {
        // A window the user opened from the dashboard is their own Studio, as one they opened themselves (byUser).
        return { startPage: Boolean(r.startPage), reopened: false, machine: r.machine, place: r.place, pid: r.pid || null, processFile: r.processFile ?? null, testCopy: Boolean(r.testCopy), launched: Boolean(r.launched) && !r.byUser, byUser: Boolean(r.byUser), launchedAt: r.launchedAt || null, connectedAt: r.outcome === 'connected' ? r.outcomeAt || null : null, outcome: r.outcome, undoBaseline: typeof r.undoBaseline === 'string' ? r.undoBaseline : null, savedStep: r.savedStep ?? null };
      }
    }
    // Studio reopened a gateway test copy by itself in a window of its own: that copy, with no pid or baseline of its own.
    const r = reopenedCopy(targetStudioId);
    if (r) return { startPage: false, reopened: true, machine: r.machine, place: r.place, pid: null, processFile: null, testCopy: true, launched: true, byUser: false, launchedAt: r.launchedAt || null, connectedAt: null, outcome: r.outcome, undoBaseline: null };
    return null;
  }

  /**
   * A launch's place file as it is compared: worked out once per file. Every Studio list asks each launch about each
   * window; making these anew each time filled the hub's memory with short-lived text.
   * @type {WeakMap<LaunchRecord, {file: string, key: string, name: string, copy: boolean}>}
   */
  const placeFiles = new WeakMap();
  /** @param {LaunchRecord} r */
  function placeFileOf(r) {
    const file = r.place?.file;
    if (!file) return null;
    let known = placeFiles.get(r);
    if (known?.file !== file) {
      known = { file, key: fileKey(file), name: baseName(file).toLowerCase(), copy: isTestCopyFile(file) };
      placeFiles.set(r, known);
    }
    return known ?? null;
  }

  /**
   * A window Studio opened by itself on a test-copy file a gateway launch opened on that machine
   * (STUDIO_LAUNCH_ADOPT_REOPENED_COPIES): that copy's launch, newest first, else null. Its window names the file.
   * @param {string} targetStudioId
   */
  function reopenedCopy(targetStudioId) {
    if (!STUDIO_LAUNCH_ADOPT_REOPENED_COPIES) return null;
    const colon = targetStudioId.indexOf(':');
    if (colon <= 0) return null;
    const machine = targetStudioId.slice(0, colon);
    const known = studios.identityOf?.(targetStudioId);
    const shown = [known?.file, ...(known?.names ?? [])].filter(Boolean).map((n) => String(n).toLowerCase());
    if (!shown.length) return null;
    for (let i = records.length - 1; i >= 0; i--) {
      const r = records[i];
      if (r.machine !== machine || !r.launched || r.byUser || !r.testCopy) continue;
      const place = placeFileOf(r);
      if (!place?.copy) continue;
      // A launch still starting may be this very window, not yet picked up: the launcher names it when it connects.
      if (!TERMINAL.has(r.outcome) || r.targetStudioId === targetStudioId) continue;
      if (shown.some((n) => n.includes(place.name))) return r;
    }
    return null;
  }

  /** The newest launch record of a file on a machine (test copies), or null. @param {string} machine @param {string} placeFile */
  function stateOf(machine, placeFile) {
    if (!placeFile) return null;
    const key = fileKey(placeFile);
    for (let i = records.length - 1; i >= 0; i--) {
      const r = records[i];
      if (r.machine === machine && placeFileOf(r)?.key === key) return { outcome: r.outcome, targetStudioId: r.targetStudioId ?? null, pid: r.pid ?? null, launchedAt: r.launchedAt };
    }
    return null;
  }

  /** The undo step a window's last save_place covered, or null: that save can't be told from later edits. @param {string} targetStudioId @param {string|null} value */
  function setSavedStep(targetStudioId, value) {
    const r = records.findLast((x) => x.targetStudioId === targetStudioId);
    if (!r || (r.savedStep ?? null) === value) return;
    if (value === null) delete r.savedStep; else r.savedStep = value;
    save();
  }

  /** The window's undo step from before anything was edited ('' for none). @param {string} targetStudioId @param {string} value */
  function setUndoBaseline(targetStudioId, value) {
    for (let i = records.length - 1; i >= 0; i--) {
      const r = records[i];
      if (r.targetStudioId !== targetStudioId) continue;
      if (r.undoBaseline !== value) { r.undoBaseline = String(value); save(); }
      return true;
    }
    return false;
  }

  /**
   * close_studio ended this window: its record settles "closed", so open_place
   * relaunches the place without a cooldown (STUDIO_LAUNCH_CLOSED_SKIPS_COOLDOWN)
   * and never hands back the dead window's target_studio_id.
   * @param {string} targetStudioId @param {string} [message]
   */
  function markClosed(targetStudioId, message = 'closed by close_studio') {
    for (let i = records.length - 1; i >= 0; i--) {
      const r = records[i];
      if (r.targetStudioId !== targetStudioId) continue;
      if (r.outcome !== 'closed' && STUDIO_LAUNCH_CLOSED_SKIPS_COOLDOWN) settle(r, 'closed', message);
      return true;
    }
    return false;
  }

  /** A launch of this file on this machine is still being watched: the stray sweep leaves its window alone. @param {string} machine @param {string} placeFile */
  function isStarting(machine, placeFile) {
    return [...watches.values()].some(({ record }) => record.machine === machine && sameFile(record.place?.file, placeFile));
  }

  /**
   * STUDIO_LAUNCH_RESUME_AFTER_RESTART: watches every launch an earlier process
   * left unfinished, on the machines that are ready, as open_place would have.
   * The window is adopted when it connects; a test copy that never does is
   * closed. Each is picked up once; machines not ready yet wait for the next call.
   * @param {(machine: string) => boolean} [ready] the machine's Studio MCP is connected
   * @returns {string[]} the keys picked up now
   */
  function resumeLeftover(ready = () => true) {
    /** @type {string[]} */
    const picked = [];
    if (!STUDIO_LAUNCH_RESUME_AFTER_RESTART || stopped()) return picked;
    for (const record of [...leftover]) {
      if (TERMINAL.has(record.outcome) || !records.includes(record)) { leftover.delete(record); continue; }
      if (!ready(record.machine)) continue;
      const reach = hostFor(record.machine);
      if ('problem' in reach) continue;
      leftover.delete(record);
      const place = record.place || {};
      /** @type {Spec} */
      const spec = place.file
        ? { machine: record.machine, file: place.file, ...(record.testCopy ? { testCopy: true } : {}) }
        : { machine: record.machine, placeId: /** @type {number} */ (place.place_id), universeId: place.universe_id ?? null };
      if (!spec.file && !spec.placeId) { settle(record, 'closed', 'no place to watch after restart'); continue; }
      if (record.outcome === 'launching') { record.outcome = 'starting'; save(); }
      activity.event({ type: 'open-place', machine: record.machine, message: `${record.key}: picked up after a restart${record.pid ? ` (pid ${record.pid})` : ''}; watching it until it connects` });
      watch(record.key, spec, reach.host, reach.label, record);
      picked.push(record.key);
    }
    return picked;
  }

  /** Whether a place is open on its machine, or opening there. @param {Spec} spec */
  const isThere = async (spec) => watches.has(keyOf(spec)) || deciding.has(keyOf(spec)) || Boolean(await findOpen(spec).catch(() => null));

  /**
   * What open_place's own pick asks about a place on a machine (index.js): a problem with the arguments, whether it is
   * open or opening there, and whether its last launch there failed within the relaunch cooldown.
   * @param {Record<string, *>} args @returns {Promise<{error: string}|{there: boolean, failedLately: boolean}>}
   */
  async function look(args) {
    const spec = parseSpec(args);
    if ('error' in spec) return spec;
    return { there: await isThere(spec), failedLately: coolingDown(spec) > 0 };
  }

  /** How long the relaunch cooldown still holds a place on its machine (ms, 0: not at all). @param {Spec} spec */
  function coolingDown(spec) {
    const record = latest(keyOf(spec));
    if (!record?.launched || !(record.outcome === 'failed' || record.outcome === 'open_without_mcp') || !record.outcomeAt) return 0;
    return Math.max(0, record.outcomeAt + Number(rules.get('studio.launch.relaunchCooldownMinutes', { machine: spec.machine })) * MINUTE - now());
  }

  /** Places agents have open on a machine, or that are opening there; no test copies, none of the user's own. @param {string} machine */
  const agentPlacesOn = (machine) => {
    const open = records.filter((r) => r.machine === machine && r.launched && !r.testCopy && !r.byUser
      && (!TERMINAL.has(r.outcome) || (r.outcome === 'connected' && r.targetStudioId && stillOpen(r.targetStudioId))));
    // loading: started so lately that the memory it will take does not show in what the machine says is free.
    return { open: open.length, loading: open.filter((r) => now() - r.launchedAt < STUDIO_LAUNCH_PLACE_LOADS_MS).length };
  };

  /** Where a file of this name was last opened on a machine, its path there, or null. @param {string} machine @param {string} name */
  const fileNamed = (machine, name) => records.findLast((r) => r.machine === machine && baseName(r.place?.file) === name)?.place.file ?? null;

  /** A launch of this published place on this machine is still being watched (launched, not connected yet). @param {string} machine @param {number} placeId */
  function isOpening(machine, placeId) {
    return [...watches.values()].some(({ record }) => record.machine === machine && Number(record.place?.place_id) === placeId);
  }

  /**
   * When each machine last opened a place, from the launches kept (STUDIO_LAUNCH_RECORD_TTL_MS), test copies left out:
   * machine -> {at, places: placeId -> at} (ms). The dashboard's Open picker lists machines by it.
   * @returns {Map<string, {at: number, places: Map<number, number>}>}
   */
  function recentOpens() {
    /** @type {Map<string, {at: number, places: Map<number, number>}>} */
    const out = new Map();
    for (const r of records) {
      const placeId = Number(r.place?.place_id);
      if (!r.launched || r.testCopy || !Number.isSafeInteger(placeId) || placeId <= 0) continue;
      const at = r.launchedAt || 0;
      let m = out.get(r.machine);
      if (!m) { m = { at: 0, places: new Map() }; out.set(r.machine, m); }
      m.at = Math.max(m.at, at);
      m.places.set(placeId, Math.max(m.places.get(placeId) ?? 0, at));
    }
    return out;
  }

  /**
   * Studios on their way on a machine: launches that have not connected yet, and one more while any launch there has or
   * waits for its turn (the machine lock): in the gap between launches there is no Studio and no watch of it yet.
   * @param {string} machine
   */
  const openingOn = (machine) => [...watches.keys()].filter((key) => key.startsWith(`${machine}|`)).length + (machineLocks.has(machine) ? 1 : 0);

  /** For gateway_status. */
  function summary() {
    return {
      active: [...watches.values()].map(({ record }) => ({ key: record.key, pid: record.pid, elapsedSeconds: seconds(now() - (record.startedAt || record.launchedAt)) })),
      recent: records.slice(-15).map(({ key, launched, pid, launchedAt, outcome, message, targetStudioId, signedOut, closedByGateway }) => ({ // not-a-rule: v2 shows the last 15
        key, launched, pid, launchedAt: new Date(launchedAt).toISOString(), outcome, ...(message ? { message } : {}), ...(targetStudioId ? { targetStudioId } : {}),
        ...(signedOut ? { signedOut: true } : {}), ...(closedByGateway ? { closedByGateway: true } : {}),
      })),
    };
  }

  return {
    open, openStartPage, isKept, openedAs, stateOf, setUndoBaseline, setSavedStep, markClosed, isClosed, isStarting, isOpening, resumeLeftover, summary, openingOn, quietWindow, recentOpens, look, agentPlacesOn, fileNamed,
    /** @param {(machine: string) => Promise<void>} fn  runs under the machine lock right before each launch there */
    setBeforeLaunch(fn) { beforeLaunch = fn; },
    /** Before a restart: waiting calls answer 'starting' now; the record on disk lets the next process pick the window up. */
    drain() { draining.abort(); saveNow(); },
    shutdown() { stopping.abort(); saveNow(); },
    /** Resolves once launches.json holds every save so far (tests). */
    async flush() { while (writing) await writing; },
  };
}

/** @typedef {ReturnType<typeof createLauncher>} Launcher */
