// @ts-check
// Studios: what the gateway knows about every open Studio window, and the
// list agents pick targets from.
//
//   - Which Studios each machine lists, and since when (window age).
//   - Calls in flight per Studio (busy) and the last call's time.
//   - The per-Studio circuit breaker (health.js): strikes, quarantine,
//     background re-checks, and the all-stuck machine restart.
//   - The place each Studio holds (places.js), read in the background.
//   - Names for Studios that cannot be asked (identity.js).
//   - list_roblox_studios, with the v2 fields: place, agentPlay, testCopy,
//     autoPick, the unresponsive details and notes.
//
// Other features read Studio state through `feature.studios` (see README.md).
// v2: server.js listStudios() 1803-1909, toolListStudios() 2016-2055,
// noteListed()/forgetStudio() 1727-1747, markBusy() 1749-1754,
// studioProcesses() 1756-1768, identityOf() 1911-1918, callOnTarget() health
// parts 2123-2176, unresponsiveState() 2178-2186, recheckTarget() 2190-2220,
// checkBackendAfterTimeout() 1633-1648 (v2's restartIfAllStuck() 1651-1663 is gone: no machine restarts by itself
// when its Studios hang; each window shows "not answering" and the user restarts it),
// studioState() 2295-2299, studioClosed() 2407-2414, playWarmup()'s window age 2423-2438.
import { NotConnected, errorText, isServerError, isTimeout } from '../../machines/backend.js';
import { fill, textOf, textResult } from '../../core/text.js';
import { createHealth, realClock } from './health.js';
import { createPlaces } from './places.js';
import { cleanPlaceName, describeUnknownStudio, resolveStudios, stripPlaceIdSuffix } from './identity.js';
import { launchedProcess } from '../launch/processMatch.js';
import { agentPlay, agentPlayNote } from '../playtests/agentPlay.js';
import {
  HEALTH_CLOSED_WINDOW_HIDE_MS, HEALTH_FORGET_UNLISTED, HEALTH_LIST_FROM_MAP, HEALTH_IGNORE_TIMEOUT_WHILE_BUSY, HEALTH_QUARANTINE_AFTER, HEALTH_MAP_WINDOWS_NEED_LINK, HEALTH_NO_PLACE_PROBLEM_FOR_COPIES, HEALTH_LIST_TIMEOUT_MS, HEALTH_MAP_LIST_REFRESH_MS, HEALTH_MAP_PLAY_MODE_EVERY_MS, HEALTH_MARKED_QUARANTINED_TEXT,
  HEALTH_MARKED_UNRESPONSIVE_TEXT, HEALTH_PLACES_FIRST_LIST_WAIT_MS, HEALTH_PLACES_REFRESH_MS,
  HEALTH_PLACES_SKIP_BUSY_STUDIOS, HEALTH_PROCESS_LIST_CACHE_MS, HEALTH_PROCESS_LIST_RETRY_MS, HEALTH_QUARANTINE_UNTIL_TEXT, HEALTH_UNRESPONSIVE_LISTED_TEXT,
  HEALTH_UNRESPONSIVE_NOT_LISTED_TEXT, HEALTH_UNRESPONSIVE_RECHECKING_TEXT, HEALTH_UNRESPONSIVE_UNTIL_TEXT,
} from '../../constants/health.js';
import { PLAYTESTS_TRANSITION_BARRIER_TOOLS, PLAYTESTS_TRANSITION_TOOLS, PLAYTESTS_WARMUP_STARTUP_GRACE_MS } from '../../constants/playtests.js';
import { TOOLS_LIST_STUDIOS_REPLACE_SCHEMA_TEXT } from '../../constants/tools.js';
import { TEST_COPIES_AGENT_NAME } from '../../constants/testCopies.js';
import { baseName } from '../../machines/placeHost.js';
import { STUDIO_LAUNCH_START_PAGE_SETTLE_MS } from '../../constants/launches.js';
import {
  AGENT_TEXT_INSTRUCTIONS_NO_MACHINES, AGENT_TEXT_NOTES_AUTO_PICK_OFF, AGENT_TEXT_NOTES_BUSY_CALL, AGENT_TEXT_NOTES_BUSY_STATE, AGENT_TEXT_NOTES_BUSY_TRANSITIONING, AGENT_TEXT_NOTES_TARGET_GONE, AGENT_TEXT_NOTES_TARGET_REPLACED, AGENT_TEXT_NOTES_START_PAGE, AGENT_TEXT_NOTES_TEST_COPY, AGENT_TEXT_NOTES_USER_STUDIO, AGENT_TEXT_NOTES_UNRESPONSIVE_STATE,
  AGENT_TEXT_NOTES_UNRESPONSIVE_STUDIO,
} from '../../constants/agentText.js';

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('../../core/router.js').Router} Router
 * @typedef {import('../../machines/backend.js').Backend} Backend
 * @typedef {import('../../core/text.js').ToolResult} ToolResult
 * @typedef {import('./health.js').Clock} Clock
 * @typedef {import('./health.js').HealthState} HealthState
 * @typedef {import('./identity.js').StudioProcess} StudioProcess
 * @typedef {import('./identity.js').Identity} Identity
 * @typedef {import('./places.js').PlaceInfo} PlaceInfo
 *
 * @typedef {object} Hooks  filled in by other features (see README.md); every one is optional
 * @property {(fullId: string) => *} [testCopyOf]          the test copy record when this Studio is one, else null
 * @property {(machine: string, file: string) => ({file: string, purpose: string|null, project?: string}|null)} [copyLaunching]  a test copy launched on that machine
 *   from that file whose launch has not connected yet (its window can list first), else null
 * @property {(fullId: string) => ({launched?: boolean, connectedAt?: number|null, pid?: number|null, launchedAt?: number|null, processFile?: string|null, place?: {place_id?: number|null, file?: string|null}|null}|null|undefined)} [openedAs]  open_place's launch record
 * @property {(fullId: string) => string[]} [rojoProjectsOf] Rojo projects this window syncs (RojoLeases holders)
 * @property {(fullId: string) => ({state: string, label?: string|null}|null)} [playtestHolder] who holds its playtest turn
 *
 * @typedef {object} Deps
 * @property {Clock} [clock]
 * @property {(ms: number) => Promise<void>} [sleep]
 * @property {(machine: string) => Promise<StudioProcess[]>|null} [listStudioProcesses]  the machine's Studio processes; null when it cannot list them
 * @property {(machine: string, procs: StudioProcess[]) => Promise<{procs: StudioProcess[], logProblem: string|null}>} [withLogPlaces]
 *   STUDIO_CLOSE_MATCH_BY_LOG: processes that show no place or title get the place their own log opened (the window panel's process line)
 * @property {import('./places.js').LookupCreator} [lookupCreator]
 * @property {Hooks} [hooks]
 *
 * @typedef {{fullId: string, machine: string, studioId: string, backend: Backend}} Target
 * @typedef {{target_studio_id: string, machine: string, name: string, state: 'ok'|'unresponsive', [k: string]: *}} StudioRow
 */

const LIST_TOOL = 'list_roblox_studios';
const STATE_TOOL = 'get_studio_state';
const LUAU_TOOL = 'execute_luau';

/** The tools field of a get_studio_state answer. @param {string} text @returns {{mode: string, available: string[]}|null} */
export function parseStudioState(text) {
  const mode = /Current Studio Mode:\s*(\w+)/i.exec(text)?.[1];
  const list = /Available DataModels:\s*([^\n]*)/i.exec(text)?.[1];
  if (!mode || list == null) return null;
  return { mode, available: list.split(',').map((entry) => entry.trim()).filter(Boolean) };
}

/** A machine's Studio list answer as {id, name} rows, or null. @param {*} result */
function parseListed(result) {
  try {
    const data = JSON.parse(textOf(result));
    const list = Array.isArray(data?.studios) ? data.studios : Array.isArray(data) ? data : null;
    return list ? list.map((/** @type {*} */ s) => ({ id: String(s.id), name: typeof s.name === 'string' ? s.name : null })) : null;
  } catch { return null; }
}

/**
 * @param {{rules: Registry, activity: Activity, router: Router, machines?: Map<string, Backend>|Backend[], dataDir?: string, now?: () => number, deps?: Deps}} ctx
 */
export function createFeature(ctx) {
  const { rules, activity, router } = ctx;
  const deps = ctx.deps ?? {};
  const clock = deps.clock ?? (ctx.now ? { ...realClock, now: ctx.now } : realClock);
  const sleep = deps.sleep ?? ((/** @type {number} */ ms) => new Promise((resolve) => clock.setTimer(resolve, ms)));
  /** @type {Hooks} */
  const hooks = { ...(deps.hooks ?? {}) };
  const startedAt = clock.now();

  /** @param {string} machine @returns {Backend|undefined} */
  const backendOf = (machine) => {
    const m = ctx.machines;
    if (m instanceof Map) return m.get(machine);
    if (Array.isArray(m)) return m.find((b) => b.id === machine);
    return router.backends.get(machine);
  };

  // ------------------------------------------------------------------ state

  /** @type {Map<string, Map<string, {firstSeenAt: number, name: string|null}>>} machine → Studios it listed last time */
  const listed = new Map();
  /** @type {Map<string, number>} calls in flight per Studio */
  const inFlight = new Map();
  /** @type {Map<string, number>} when the last call to each Studio started */
  const lastCall = new Map();
  /** Timeouts in a row while other calls ran, with no answer to any. @type {Map<string, number>} */
  const silent = new Map();
  /** @type {Map<string, {list: StudioProcess[]|null, at: number, loading: Promise<StudioProcess[]|null>|null, error: string|null}>} */
  const processCache = new Map();
  /** @type {Set<string>} machines whose MCP server is being pinged */
  const pinging = new Set();
  /** @type {Map<string, Promise<boolean>>} in-flight single-machine Studio list refreshes */
  const refreshingMachine = new Map();
  /** Once the feature stops (the gateway closing), no background refresh starts: a call would reconnect its machine. */
  let stopped = false;
  /** @type {Set<(fullId: string) => void>} */
  const goneListeners = new Set();
  /** @type {Map<string, number>} windows the gateway closed → when (HEALTH_CLOSED_WINDOW_HIDE_MS) */
  const closedAt = new Map();
  /** @type {Map<string, number>} machine → when its Studio list was last noted (HEALTH_MAP_LIST_REFRESH_MS) */
  const listedAt = new Map();
  /** @type {Map<string, number>} machine → when a Studio list from it last came back (never set just for asking) */
  const answeredAt = new Map();
  /** @type {Map<string, string>} a window that left its machine's list → the one that came in under its name in the same list (replaced_by) */
  const replacedBy = new Map();
  /** @type {Map<string, string>} machine → why its last Studio list asked by refreshMachine failed, until one comes back */
  const listError = new Map();
  /** Has the machine listed its Studios since its link last came up (its map rows are current)? @param {string} machine */
  const mapListed = (machine) => {
    const at = answeredAt.get(machine);
    return at !== undefined && at >= (backendOf(machine)?.connectedAt ?? 0);
  };
  /**
   * Has the machine's Studio list come back since its link last came up? false right after a deploy or a reconnect,
   * until the first list (Devices: "Looking for Studios…" rather than "No Studio open"; list_roblox_studios asks it then).
   * @param {string} machine
   */
  const windowsListed = (machine) => {
    const b = backendOf(machine);
    return Boolean(b?.connectedAt && (answeredAt.get(machine) ?? 0) >= b.connectedAt);
  };

  /** A window the gateway closed a moment ago: its machine's list is not believed about it yet. @param {string} fullId */
  const recentlyClosed = (fullId) => {
    const at = closedAt.get(fullId);
    if (at === undefined) return false;
    if (clock.now() - at < HEALTH_CLOSED_WINDOW_HIDE_MS) return true;
    closedAt.delete(fullId);
    return false;
  };

  /** @param {string} fullId */
  const machineOf = (fullId) => { const i = fullId.indexOf(':'); return i > 0 ? fullId.slice(0, i) : null; };
  /** @param {string} fullId */
  const busy = (fullId) => inFlight.get(fullId) || 0;
  /** @type {Map<string, number>} fullId → the gateway's own calls in flight there (place and state reads), part of busy() */
  const ownInFlight = new Map();
  /** @param {string} fullId @param {number} delta */
  const markOwn = (fullId, delta) => {
    const n = (ownInFlight.get(fullId) || 0) + delta;
    if (n > 0) ownInFlight.set(fullId, n); else ownInFlight.delete(fullId);
  };
  /** @param {string} fullId @param {number} delta */
  const markBusy = (fullId, delta) => {
    const n = busy(fullId) + delta;
    if (n > 0) inFlight.set(fullId, n); else inFlight.delete(fullId);
  };
  /** @param {string} fullId */
  const probeTimeoutMs = (fullId) => /** @type {number} */ (rules.get('health.probeTimeoutMs', { machine: machineOf(fullId) ?? undefined }));
  /** @param {string} machine */
  const autoPick = (machine) => router.playtestsHere(machine);

  /**
   * A target_studio_id as the gateway can use it, or the problem in v2's words.
   * @param {*} raw @returns {Target|{problem: string}}
   */
  function parse(raw) {
    const fullId = String(raw ?? '').trim();
    const colon = fullId.indexOf(':');
    if (colon <= 0 || !fullId.slice(colon + 1)) {
      return { problem: `Invalid target_studio_id '${fullId || '(missing)'}'. Call list_roblox_studios and use the full machine-prefixed id, for example '${router.hubName()}:<id>'.` };
    }
    const machine = fullId.slice(0, colon);
    const backend = backendOf(machine);
    if (!backend || !backend.enabled) return { problem: `Machine '${machine}' from target_studio_id '${fullId}' is not enabled in the gateway.` };
    return { fullId, machine, studioId: fullId.slice(colon + 1), backend };
  }

  /** Studio takes the Studio as studio_id. @param {Backend} backend @param {string} tool @param {Record<string, *>} args @param {string} studioId */
  const withStudioId = (backend, tool, args, studioId) => (backend.tools.find((x) => x.name === tool)?.inputSchema?.properties?.studio_id ? { ...args, studio_id: studioId } : args);

  /** May the gateway run its own read-only Luau (place reads) on this machine? @param {string} machine */
  const mayProbe = (machine) => router.mode === 'full'
    && !/** @type {string[]} */ (rules.get('tools.disabled')).includes(LUAU_TOOL)
    && !/** @type {string[]} */ (rules.get('tools.disabled', { machine })).includes(LUAU_TOOL);

  // ------------------------------------------------------------------ health

  const health = createHealth({
    rules, activity, clock,
    recheck: (fullId, timeoutMs) => recheck(fullId, timeoutMs),
    onRejoin: (fullId) => { const m = machineOf(fullId); if (m && mayProbe(m)) void places.probe(fullId).catch(() => {}); },
  });

  /**
   * After a timeout on one of the gateway's own calls: restart the machine's
   * MCP server only if it no longer answers a ping and its app still does
   * (Backend.restartIfSilent; the router does the same for agent calls).
   * @param {Backend} backend @param {string} fullId @param {string} tool
   */
  async function checkBackendAfterTimeout(backend, fullId, tool) {
    if (pinging.has(backend.id)) return;
    pinging.add(backend.id);
    try {
      await backend.restartIfSilent(fullId, tool);
    } finally {
      pinging.delete(backend.id);
    }
  }

  /**
   * The background re-check of an unresponsive Studio: still listed? then a
   * get_studio_state (or a trivial execute_luau) within the quick check limit.
   * @param {string} fullId @param {number} timeoutMs
   * @returns {Promise<import('./health.js').RecheckOutcome>}
   */
  async function recheck(fullId, timeoutMs) {
    const t = parse(fullId);
    if ('problem' in t) { health.forget(fullId); return 'skipped'; }
    const { backend } = t;
    if (backend.state !== 'connected' || busy(fullId)) return 'skipped';
    try {
      const list = parseListed(await backend.call(LIST_TOOL, {}, HEALTH_LIST_TIMEOUT_MS));
      if (list) {
        noteListed(t.machine, list);
        if (!list.some((s) => s.id === t.studioId)) { health.forget(fullId); return 'skipped'; } // gone: nothing to re-check (HEALTH_FORGET_UNLISTED)
      }
    } catch {
      return 'skipped';
    }
    const tool = backend.tools.some((x) => x.name === STATE_TOOL) ? STATE_TOOL : LUAU_TOOL;
    const args = tool === STATE_TOOL ? {} : { datamodel_type: 'Edit', code: 'return 1' };
    try {
      await backend.call(tool, withStudioId(backend, tool, args, t.studioId), timeoutMs);
      return 'ok';
    } catch (e) {
      if (isServerError(e)) return 'ok';
      if (!isTimeout(e) || e instanceof NotConnected) return 'skipped';
      void checkBackendAfterTimeout(backend, fullId, `${tool} (re-check)`);
      return { result: 'timeout', error: `did not answer a ${tool} re-check within ${Math.round(timeoutMs / 1000)}s` };
    }
  }

  /** get_studio_state for a Studio that does not answer: what the gateway knows without it. @param {string} fullId @returns {string} */
  function unresponsiveText(fullId) {
    const h = health.state(fullId);
    const machine = machineOf(fullId) ?? '';
    const seen = listed.get(machine)?.get(fullId);
    const connection = seen
      ? fill(HEALTH_UNRESPONSIVE_LISTED_TEXT, { machine, listedSince: new Date(seen.firstSeenAt).toISOString() })
      : fill(HEALTH_UNRESPONSIVE_NOT_LISTED_TEXT, { machine });
    const bad = h.state === 'ok' ? null : h;
    const until = bad?.quarantinedUntil ? fill(HEALTH_UNRESPONSIVE_UNTIL_TEXT, { until: bad.quarantinedUntil }) : HEALTH_UNRESPONSIVE_RECHECKING_TEXT;
    return fill(AGENT_TEXT_NOTES_UNRESPONSIVE_STATE, { target: fullId, connection, since: bad?.since ? ` since ${bad.since}` : '', lastError: bad?.lastError || 'timed out', until });
  }

  /**
   * The answer a call to a quarantined Studio gets instead of being sent, or
   * null when it may be sent. get_studio_state gets the Studio's known state.
   * @param {string} fullId @param {string} tool @returns {ToolResult|null}
   */
  function blockedResult(fullId, tool) {
    const b = health.blocked(fullId);
    if (!b) return null;
    const machine = machineOf(fullId) ?? undefined;
    if (tool === STATE_TOOL) {
      const d = activity.decide({
        constant: 'health.HEALTH_QUARANTINE_AFTER', action: 'other', machine, studio: fullId,
        summary: `Answered get_studio_state for ${fullId} from what the gateway knows: it is quarantined`,
        agentText: unresponsiveText(fullId), detail: { target: fullId, tool },
      });
      return textResult(d.forAgent(), true);
    }
    const d = activity.decide({
      constant: 'health.HEALTH_QUARANTINE_AFTER', action: 'refuse', machine, studio: fullId,
      summary: `Refused '${tool}' on ${fullId}: the Studio is quarantined (not responding)`,
      detail: { target: fullId, tool, since: b.since, lastError: b.lastError, until: b.quarantinedUntil ? fill(HEALTH_QUARANTINE_UNTIL_TEXT, { until: b.quarantinedUntil }) : '' },
    });
    return textResult(d.forAgent(), true);
  }

  /**
   * The {marked} part of a timed-out call's answer (AGENT_TEXT_REFUSALS_CALL_TIMED_OUT).
   * @param {string} fullId
   */
  const markedText = (fullId) => (health.blocked(fullId) ? HEALTH_MARKED_QUARANTINED_TEXT : health.unresponsive(fullId) ? HEALTH_MARKED_UNRESPONSIVE_TEXT : '');

  /**
   * What a timed-out call answers instead of the router's own text, or null:
   * get_studio_state answers with the Studio's known state, as in v2. A Studio
   * starting or stopping Play, or running another call, is in that state, not
   * broken: said as a state, not an error (10x plan F3).
   * @param {string} fullId @param {string} tool @param {number} [timeoutMs] @returns {ToolResult|null}
   */
  const timeoutAnswer = (fullId, tool, timeoutMs) => {
    if (tool !== STATE_TOOL) return null;
    const state = transitions.has(fullId) ? 'transitioning' : busy(fullId) ? 'busy' : null;
    if (!state) return textResult(unresponsiveText(fullId), true);
    const text = fill(AGENT_TEXT_NOTES_BUSY_STATE, {
      target: fullId, state, mode: playModeOf(fullId) ?? 'Unknown', seconds: timeoutMs ? Math.round(timeoutMs / 1000) : '?',
      why: state === 'transitioning' ? AGENT_TEXT_NOTES_BUSY_TRANSITIONING : AGENT_TEXT_NOTES_BUSY_CALL,
    });
    return { content: [{ type: 'text', text }], structuredContent: { state, target: fullId }, isError: false };
  };

  /** fullId → settles when the start or stop of Play running there is done (start_stop_play). @type {Map<string, Promise<void>>} */
  const transitions = new Map();

  /**
   * Runs a start or stop of Play (its send and its wait for READY): the Studio is busy meanwhile, and agent calls in
   * PLAYTESTS_TRANSITION_BARRIER_TOOLS wait for it (transitionBarrier).
   * @template T @param {string} fullId @param {() => Promise<T>} fn @returns {Promise<T>}
   */
  async function transitionWhile(fullId, fn) {
    const run = busyWhile(fullId, fn);
    const settled = run.then(() => {}, () => {});
    transitions.set(fullId, settled);
    try { return await run; } finally { if (transitions.get(fullId) === settled) transitions.delete(fullId); }
  }

  /**
   * playtests.transitionWaitSeconds: an agent's call in PLAYTESTS_TRANSITION_BARRIER_TOOLS to a Studio starting or
   * stopping Play waits for that to end, up to the rule's seconds, then is sent. Returns the hold's Decision, or null.
   * @param {string} fullId @param {string} tool
   */
  async function transitionBarrier(fullId, tool) {
    const pending = transitions.get(fullId);
    if (!pending || !PLAYTESTS_TRANSITION_BARRIER_TOOLS.includes(tool)) return null;
    const machine = machineOf(fullId) ?? undefined;
    const seconds = Number(rules.get('playtests.transitionWaitSeconds', { machine }));
    if (!(seconds > 0)) return null;
    const started = clock.now();
    /** @type {*} */
    let timer = null;
    const ended = await Promise.race([
      pending.then(() => true),
      new Promise((resolve) => { timer = clock.setTimer(() => resolve(false), seconds * 1000); }),
    ]);
    clock.clearTimer(timer);
    const waited = Math.round((clock.now() - started) / 1000);
    return activity.decide({
      rule: 'playtests.transitionWaitSeconds', action: 'hold', machine, studio: fullId,
      summary: ended
        ? `Held '${tool}' on ${fullId} for ${waited} s until Play finished starting or stopping`
        : `Sent '${tool}' to ${fullId} after ${seconds} s: Play was still starting or stopping`,
      detail: { tool, seconds: waited, ended },
    });
  }

  /**
   * Every Studio-bound call goes through here: a quarantined Studio is not
   * called at all; a call that times out counts as a strike (two for a full
   * call timeout), unless it is a Play transition or another call to the same
   * Studio is still running and may yet answer (HEALTH_IGNORE_TIMEOUT_WHILE_BUSY). Any answer
   * lifts the Studio's strikes. Errors are rethrown as they came. own: a
   * background read of the gateway's, which alone never quarantines.
   * @template T
   * @param {{fullId: string, machine?: string}} target @param {string} tool @param {number} timeoutMs
   * @param {() => Promise<T>} send @param {{own?: boolean}} [o] @returns {Promise<T|ToolResult>}
   */
  async function guardCall(target, tool, timeoutMs, send, { own = false } = {}) {
    const { fullId } = target;
    const blocked = blockedResult(fullId, tool);
    if (blocked) return blocked;
    markBusy(fullId, 1);
    lastCall.set(fullId, clock.now());
    let result;
    try {
      result = await send();
    } catch (e) {
      markBusy(fullId, -1);
      if (isTimeout(e) && !(e instanceof NotConnected) && !PLAYTESTS_TRANSITION_TOOLS.includes(tool)) {
        const inRow = (silent.get(fullId) ?? 0) + (own ? 0 : 1);
        silent.set(fullId, inRow);
        if (HEALTH_IGNORE_TIMEOUT_WHILE_BUSY && busy(fullId) && (own || inRow < HEALTH_QUARANTINE_AFTER)) throw e;
        const machine = target.machine ?? machineOf(fullId) ?? undefined;
        const callTimeout = /** @type {number} */ (rules.get('health.callTimeoutMs', { machine }));
        health.timedOut(fullId, { error: errorText(e), tool, severe: timeoutMs >= callTimeout, own });
      }
      throw e;
    }
    markBusy(fullId, -1);
    silent.delete(fullId);
    health.succeeded(fullId);
    return result;
  }

  /**
   * One of the gateway's own Studio calls (place reads, state reads), with
   * its own time limit, through guardCall. Never throws. own: nobody waits
   * for it (a place read), see guardCall.
   * @param {string} fullId @param {string} tool @param {Record<string, *>} args @param {number} timeoutMs @param {{own?: boolean}} [o]
   * @returns {Promise<{text: string}|{error: string}>}
   */
  async function callStudio(fullId, tool, args, timeoutMs, o) {
    const t = parse(fullId);
    if ('problem' in t) return { error: t.problem };
    if (!t.backend.tools.some((x) => x.name === tool)) return { error: `Tool '${tool}' is not provided by machine '${t.machine}' (${t.backend.label}).` };
    try {
      markOwn(fullId, 1);
      let result;
      try { result = /** @type {ToolResult} */ (await guardCall(t, tool, timeoutMs, () => t.backend.call(tool, withStudioId(t.backend, tool, args, t.studioId), timeoutMs), o)); } finally { markOwn(fullId, -1); }
      return result.isError ? { error: textOf(result) } : { text: textOf(result) };
    } catch (e) {
      if (isTimeout(e) && !(e instanceof NotConnected)) {
        void checkBackendAfterTimeout(t.backend, fullId, tool);
        return { error: `Tool '${tool}' got no answer from ${fullId} within ${Math.round(timeoutMs / 1000)}s; the request was cancelled and not repeated (it may still have run in Studio).${markedText(fullId)}` };
      }
      return { error: `${fullId}: ${errorText(e)}` };
    }
  }

  /**
   * A call straight to the Studio, past the breaker: for reads that must not
   * count against it (Play readiness polls, datamodel hints). Throws as
   * Backend.call does.
   * @param {string} fullId @param {string} tool @param {Record<string, *>} args @param {number} timeoutMs @returns {Promise<ToolResult>}
   */
  async function rawCall(fullId, tool, args, timeoutMs) {
    const t = parse(fullId);
    if ('problem' in t) throw new Error(t.problem);
    return /** @type {ToolResult} */ (await t.backend.call(tool, withStudioId(t.backend, tool, args, t.studioId), timeoutMs));
  }

  /**
   * Marks the Studio busy while fn runs, so background probes leave it alone
   * and a slow answer elsewhere is not held against it.
   * @template T @param {string} fullId @param {() => Promise<T>} fn @returns {Promise<T>}
   */
  async function busyWhile(fullId, fn) {
    markBusy(fullId, 1);
    try { return await fn(); } finally { markBusy(fullId, -1); }
  }

  const places = createPlaces({
    activity, health, clock, probeTimeoutMs, lookupCreator: deps.lookupCreator ?? null,
    runLuau: (fullId, code, datamodel, timeoutMs) => callStudio(fullId, LUAU_TOOL, { datamodel_type: datamodel, code }, timeoutMs, { own: true }),
  });

  // ------------------------------------------------------------------ the lists

  /** A Studio left its machine's list: its place, health and listeners go with it. @param {string} fullId */
  function forget(fullId) {
    places.forget(fullId);
    silent.delete(fullId);
    health.forget(fullId);
    const machine = machineOf(fullId);
    if (machine) listed.get(machine)?.delete(fullId);
    for (const fn of goneListeners) { try { fn(fullId); } catch { /* a listener's problem is its own */ } }
  }

  /**
   * Record what one machine's MCP server listed. A Studio that is no longer
   * open takes its cached place and its health record with it.
   * @param {string} machine @param {{id: string, name?: string|null}[]} studios
   */
  function noteListed(machine, studios) {
    const previous = listed.get(machine) || new Map();
    const current = new Map();
    listedAt.set(machine, clock.now());
    answeredAt.set(machine, Date.now()); // wall time, as its link's connectedAt
    listError.delete(machine);
    for (const s of studios) {
      const fullId = `${machine}:${s.id}`;
      if (recentlyClosed(fullId)) continue;
      current.set(fullId, { firstSeenAt: previous.get(fullId)?.firstSeenAt ?? clock.now(), name: s.name ?? null });
    }
    listed.set(machine, current);
    // replaced_by (HEALTH_LIST_FROM_MAP): a window that left the list while exactly one new one came in under its name
    // reconnected under a new id. A replacement no longer listed is forgotten.
    const added = [...current.keys()].filter((id) => !previous.has(id));
    for (const [old, s] of previous) {
      if (current.has(old) || !s.name) continue;
      const same = added.filter((id) => current.get(id)?.name === s.name);
      if (same.length === 1) replacedBy.set(old, same[0]);
    }
    for (const [old, now] of replacedBy) if (machineOf(now) === machine && !current.has(now)) replacedBy.delete(old);
    for (const fullId of previous.keys()) if (!current.has(fullId)) forget(fullId);
    for (const fullId of places.ids()) if (fullId.startsWith(`${machine}:`) && !current.has(fullId)) places.forget(fullId);
    // HEALTH_FORGET_UNLISTED: a call that timed out after its window left the list (closed while the call ran) marked a
    // Studio nobody lists; the machine's list is the truth, so its "not answering" record goes too.
    if (HEALTH_FORGET_UNLISTED) {
      for (const h of health.summary()) {
        if (machineOf(h.targetStudioId) !== machine || current.has(h.targetStudioId)) continue;
        health.forget(h.targetStudioId);
        activity.event({ type: 'health', machine, studio: h.targetStudioId, message: `no longer watched for answers: ${machine} doesn't list it (closed since its '${h.lastTool ?? 'call'}' timed out)` });
      }
    }
  }

  /**
   * A machine's Studio processes, cached for HEALTH_PROCESS_LIST_CACHE_MS; never through a Studio.
   * force: bypasses the cache once HEALTH_PROCESS_LIST_RETRY_MS has passed (for newly listed windows).
   * @param {string} machine @param {{force?: boolean}} [o]
   */
  function studioProcesses(machine, { force = false } = {}) {
    const entry = processCache.get(machine) || { list: null, at: 0, loading: null, error: null };
    if (entry.loading) return entry.loading;
    const ttl = force ? HEALTH_PROCESS_LIST_RETRY_MS : HEALTH_PROCESS_LIST_CACHE_MS;
    if (entry.at && clock.now() - entry.at < ttl) return Promise.resolve(entry.list);
    const load = deps.listStudioProcesses?.(machine);
    if (!load) return Promise.resolve(null);
    entry.loading = Promise.resolve(load)
      .then((list) => { entry.list = Array.isArray(list) ? list : null; entry.error = null; return entry.list; })
      .catch((e) => { entry.list = null; entry.error = errorText(e); return null; })
      .finally(() => { entry.at = clock.now(); entry.loading = null; });
    processCache.set(machine, entry);
    return entry.loading;
  }

  /**
   * Resolves every listed Studio on one machine against its cached or given OS
   * processes: process/PID, owner, play-session parent link, and clean name.
   * @param {string} machine
   * @param {{target_studio_id: string, listedName: string|null, firstSeenAt?: number|null}[]} rows
   * @param {StudioProcess[]|null|undefined} processes
   */
  function resolveMachine(machine, rows, processes) {
    const resolvable = rows.map((row) => {
      const fullId = row.target_studio_id;
      const entry = places.get(fullId);
      const place = entry?.info || entry?.lastGood?.info || null;
      const opened = hooks.openedAs?.(fullId);
      const copy = hooks.testCopyOf?.(fullId);
      const firstSeenAt = row.firstSeenAt ?? listed.get(machine)?.get(fullId)?.firstSeenAt ?? null;
      return {
        target_studio_id: fullId,
        listedName: row.listedName,
        placeId: place?.placeId ?? null,
        placeName: place?.name ?? null,
        reportedName: entry?.reportedName ?? null,
        unpublished: Boolean(entry?.unpublished),
        noPlaceOpen: Boolean(entry?.noPlaceOpen),
        runContext: entry?.runContext ?? null,
        hadEdit: Boolean(entry?.hadEdit),
        localPlayer: entry?.localPlayer ?? null,
        testCopy: copy ? { target: fullId, file: copy.file ?? null, processFile: copy.processFile ?? null, pid: copy.pid ?? null, launchedAt: copy.launchedAt ?? null, purpose: copy.purpose ?? null, placeId: copy.placeId ?? null, project: copy.project ?? null, kind: copy.kind ?? 'test', reference: copy.reference ?? null } : null,
        openedAs: opened ? { launched: Boolean(opened.launched), pid: opened.pid ?? null, launchedAt: opened.launchedAt ?? null, processFile: opened.processFile ?? null, file: opened.place?.file ?? null, placeId: opened.place?.place_id ?? null } : null,
        listedForSeconds: firstSeenAt ? (clock.now() - firstSeenAt) / 1000 : null,
        firstSeenAt,
        unresponsive: health.state(fullId).state !== 'ok',
      };
    });
    // The cached list's own time, so a launch's pid is judged against the ages it lists (processMatch.js isLaunchedProcess).
    return resolveStudios(resolvable, processes, { listedAt: processCache.get(machine)?.at || null });
  }

  /** Whether a machine has a Studio that needs OS process matching. @param {string} fullId @param {string|null} listedName */
  function needsProcessMatch(fullId, listedName) {
    const e = places.get(fullId);
    if (!listedName) return true;
    if (e?.unpublished || e?.noPlaceOpen || e?.runContext === 'server' || e?.runContext === 'client') return true;
    return false;
  }

  /** Kicks off non-blocking place probes and process refreshes for newly listed/unidentified Studios (used by /api/devices-map). */
  function refreshInBackground() {
    if (stopped) return; // a stopped gateway starts nothing new: a call would bring its machine's MCP back up
    for (const [machine, seen] of listed) {
      let needProcs = false;
      let forceProcs = false;
      const cacheAt = processCache.get(machine)?.at ?? 0;
      for (const [fullId, s] of seen) {
        const entry = places.get(fullId);
        // One that isn't answering is re-checked by itself, and its place is read as soon as it answers (onRejoin).
        if (mayProbe(machine) && !health.unresponsive(fullId) && !(HEALTH_PLACES_SKIP_BUSY_STUDIOS && busy(fullId)) && !entry?.probing) {
          if (!entry || clock.now() - (entry.probedAt || entry.checkedAt || 0) > HEALTH_PLACES_REFRESH_MS) {
            void places.probe(fullId).catch(() => {});
          }
        }
        if (needsProcessMatch(fullId, s.name)) {
          needProcs = true;
          if (!s.name && s.firstSeenAt > cacheAt) forceProcs = true;
        }
      }
      if (needProcs && (forceProcs || !processCache.get(machine)?.list)) {
        void studioProcesses(machine, { force: forceProcs }).catch(() => {});
      }
    }
  }

  /**
   * Every machine's open Studios with everything the gateway knows about
   * them. Place reads are short, run in parallel and skip busy or quarantined
   * Studios, so one stuck window costs the listing at most one probe, once.
   * @returns {Promise<{machines: import('../../core/router.js').MachineRow[], studios: StudioRow[], problems: string[]}>}
   */
  async function list({ fromMap = false, fresh = false } = {}) {
    watchDisconnects();
    const { machines, studios: rows, problems } = fromMap ? await mapRows(fresh) : await router.listStudios();
    const failed = new Set(problems.map((p) => String(p).split(':')[0]));
    /** @type {Map<string, {id: string, name: string|null}[]>} */
    const byMachine = new Map(machines.filter((m) => !failed.has(m.name)).map((m) => [m.name, []]));
    /** @type {StudioRow[]} */
    const studios = [];
    for (const row of rows) {
      // HEALTH_CLOSED_WINDOW_HIDE_MS: a window the gateway just closed is not handed out again.
      if (recentlyClosed(row.target_studio_id)) continue;
      const machine = /** @type {string} */ (machineOf(row.target_studio_id));
      const id = row.target_studio_id.slice(machine.length + 1);
      // The router names an untitled window by its id.
      const listedName = row.name && row.name !== id ? row.name : null;
      byMachine.get(machine)?.push({ id, name: listedName });
      studios.push({ target_studio_id: row.target_studio_id, machine, name: listedName ?? '', listedName, state: 'ok' });
    }
    // The map's rows are what the machines listed last: noted then, so their list times stay true (as_of).
    if (!fromMap) for (const [machine, seen] of byMachine) noteListed(machine, seen);

    // Refresh stale places in the background; a Studio nobody has asked yet
    // is worth a short wait, so the first listing already carries its place.
    /** @type {Promise<*>[]} */
    const firstReads = [];
    for (const s of studios) {
      const fullId = s.target_studio_id;
      if (!mayProbe(s.machine)) continue;
      const entry = places.get(fullId);
      if (health.unresponsive(fullId) || (HEALTH_PLACES_SKIP_BUSY_STUDIOS && busy(fullId)) || entry?.probing) continue;
      if (entry && clock.now() - (entry.probedAt || entry.checkedAt || 0) <= HEALTH_PLACES_REFRESH_MS) continue;
      const probe = places.probe(fullId).catch(() => {});
      if (!entry) firstReads.push(probe);
    }
    // A Studio with no title, an unpublished place, a Start Page, or a play-session
    // DataModel needs the machine's Studio processes to tie it to its PID and parent.
    const needProcesses = new Set(studios.filter((s) => needsProcessMatch(s.target_studio_id, s.listedName)).map((s) => s.machine));
    for (const machine of needProcesses) {
      const cache = processCache.get(machine);
      const cacheAt = cache?.at ?? 0;
      const newerUntitled = studios.some((s) => s.machine === machine && !s.listedName && (listed.get(machine)?.get(s.target_studio_id)?.firstSeenAt ?? 0) > cacheAt);
      const load = studioProcesses(machine, { force: newerUntitled });
      if (!cache?.list || newerUntitled) firstReads.push(load);
    }
    if (firstReads.length) await Promise.race([Promise.allSettled(firstReads), sleep(HEALTH_PLACES_FIRST_LIST_WAIT_MS)]);

    /** @type {Map<string, import('./identity.js').ResolvedStudio>} */
    const resolved = new Map();
    const allMachines = new Set(studios.map((s) => s.machine));
    for (const machine of allMachines) {
      const onMachine = studios.filter((s) => s.machine === machine).map((s) => ({
        target_studio_id: s.target_studio_id,
        listedName: s.listedName,
        firstSeenAt: listed.get(machine)?.get(s.target_studio_id)?.firstSeenAt ?? null,
      }));
      const procs = processCache.get(machine)?.list ?? null;
      for (const [fullId, r] of resolveMachine(machine, onMachine, procs)) resolved.set(fullId, r);
    }

    /** @type {Map<string, {target_studio_id: string, role: string, name: string, pid: number|null, playerNumber: number|null}[]>} */
    const childrenByParent = new Map();
    for (const s of studios) {
      const r = resolved.get(s.target_studio_id);
      const parentId = r?.playSession?.parentStudioId;
      if (!r?.playSession || !parentId) continue;
      if (!childrenByParent.has(parentId)) childrenByParent.set(parentId, []);
      childrenByParent.get(parentId)?.push({
        target_studio_id: s.target_studio_id,
        role: r.playSession.role,
        name: r.displayName,
        pid: r.pid,
        playerNumber: r.playSession.playerNumber,
      });
    }

    for (const s of studios) {
      const fullId = s.target_studio_id;
      const entry = places.get(fullId);
      const res = resolved.get(fullId);
      const h = health.state(fullId);
      s.state = h.state;
      if (h.state !== 'ok') {
        Object.assign(s, { since: h.since, lastError: h.lastError, quarantined: h.quarantined, ...(h.quarantinedUntil ? { quarantinedUntil: h.quarantinedUntil } : {}) });
        // The last place it reported, marked stale: it may have changed since.
        const stale = entry?.info || entry?.lastGood?.info || null;
        if (stale) {
          const clean = cleanPlaceName(stale.name, s.listedName);
          s.place = clean ? { ...stale, name: clean } : stale;
        } else {
          s.place = null;
        }
        if (stale && entry) { s.placeStale = true; s.placeCheckedAt = new Date(entry.info ? entry.checkedAt : /** @type {*} */ (entry.lastGood).checkedAt).toISOString(); }
      } else {
        Object.assign(s, placeSummaryOf(fullId, s.listedName));
      }
      s.agentPlay = agentPlay(rules, s.machine);
      const firstSeenAt = listed.get(s.machine)?.get(fullId)?.firstSeenAt;
      s.listedSince = firstSeenAt ? new Date(firstSeenAt).toISOString() : null;
      const identity = res?.identity ?? null;
      if (identity) s.identity = identity;
      if (res) {
        s.owner = res.owner;
        if (res.pid) s.pid = res.pid;
        if (res.playSession) s.playSession = res.playSession;
      }
      const kids = childrenByParent.get(fullId);
      if (kids?.length) s.playSessions = kids;
      if (res?.agentName) s.name = res.agentName;
      else if (res?.displayName && res.owner !== 'testCopy' && res.owner !== 'unknown') s.name = res.displayName;
      s.name = stripPlaceIdSuffix(s.name) || s.place?.name || stripPlaceIdSuffix(entry?.reportedName)
        || describeUnknownStudio({ unresponsive: h.state !== 'ok', identity, listedForSeconds: firstSeenAt ? (clock.now() - firstSeenAt) / 1000 : null });
      delete s.listedName;
      s.testCopy = Boolean(hooks.testCopyOf?.(fullId));
      s.autoPick = autoPick(s.machine);
      s.inUse = inUse(fullId);
      const rojo = hooks.rojoProjectsOf?.(fullId) ?? [];
      if (rojo.length) s.rojo = rojo;
    }
    return { machines, studios, problems };
  }

  /**
   * HEALTH_LIST_FROM_MAP: every enabled machine's Studios as it listed them last. A connected machine not listed since
   * its link came up (or every one, fresh) is asked first; one that is not connected, or whose list does not come back,
   * is a problem line, as router.listStudios() says it.
   * @param {boolean} fresh @returns {Promise<{machines: import('../../core/router.js').MachineRow[], studios: {target_studio_id: string, name: string, state: 'ok'}[], problems: string[]}>}
   */
  async function mapRows(fresh) {
    const backends = router.enabled();
    const due = backends.filter((b) => b.state === 'connected' && (fresh || !mapListed(b.id)));
    // Its place reads start in list(), which waits a moment for a window nobody has read yet.
    if (due.length) await Promise.all(due.map((b) => refreshMachine(b.id, { probe: false })));
    /** @type {{target_studio_id: string, name: string, state: 'ok'}[]} */
    const studios = [];
    /** @type {string[]} */
    const problems = [];
    for (const b of backends) {
      if (b.state !== 'connected') { problems.push(`${b.id}: not connected (${b.state})`); continue; }
      const seen = listed.get(b.id);
      // A list that failed since: its last Studios stay, with why (as router.listStudios() names it).
      const error = listError.get(b.id);
      if (error) problems.push(`${b.id}: ${error}`);
      if (!seen || !mapListed(b.id)) { if (!error) problems.push(`${b.id}: its Studio list did not come back`); continue; }
      for (const [fullId, s] of seen) studios.push({ target_studio_id: fullId, name: s.name ?? fullId.slice(b.id.length + 1), state: 'ok' });
    }
    return { machines: router.machineRows(), studios, problems };
  }

  /** When a machine's Studio list last came back, ISO, or null. @param {string} machine */
  const listedAsOf = (machine) => { const at = answeredAt.get(machine); return at ? new Date(at).toISOString() : null; };

  /**
   * A Studio call failed on a window: if its machine no longer lists it (asked again now, the map may be behind), what
   * the agent is told: the window that replaced it, or the Studios open there now (HEALTH_LIST_FROM_MAP). null when it
   * is listed, its machine is not connected, or its list cannot be read.
   * @param {string} fullId @returns {Promise<{text: string, replacedBy: string|null}|null>}
   */
  async function targetGone(fullId) {
    const machine = machineOf(fullId);
    const b = machine ? backendOf(machine) : undefined;
    if (!machine || !b?.enabled || b.state !== 'connected') return null;
    // The map may still list a window that just closed or reconnected: its machine is asked (one list call, shared).
    await refreshMachine(machine, { probe: false });
    if (isListed(fullId) || !mapListed(machine) || listError.has(machine)) return null;
    const now = replacedBy.get(fullId);
    if (now && isListed(now)) return { text: fill(AGENT_TEXT_NOTES_TARGET_REPLACED, { target: fullId, machine, replacedBy: now }), replacedBy: now };
    const open = [...(listed.get(machine) ?? new Map())].map(([id, s]) => (s.name ? `'${id}' (${s.name})` : `'${id}'`));
    return { text: fill(AGENT_TEXT_NOTES_TARGET_GONE, { target: fullId, machine, asOf: listedAsOf(machine) ?? '?', studios: open.length ? open.join(', ') : 'none' }), replacedBy: null };
  }

  /** list_roblox_studios as agents get it (v2's shape). @param {{compact?: boolean, fresh?: boolean}} args @returns {Promise<ToolResult>} */
  async function listTool(args = {}) {
    const payload = await list({ fromMap: HEALTH_LIST_FROM_MAP, fresh: args.fresh === true });
    // Machines listed a while ago are asked again in the background, for the next call (HEALTH_MAP_LIST_REFRESH_MS).
    if (HEALTH_LIST_FROM_MAP) refreshListsInBackground();
    const listedTimes = payload.machines.map((m) => answeredAt.get(m.name)).filter((t) => typeof t === 'number');
    const asOf = listedTimes.length ? new Date(Math.min(...listedTimes)).toISOString() : null;
    const machineRows = payload.machines.map((m) => ({ ...m, as_of: listedAsOf(m.name) }));
    const studios = payload.studios.map((s) => {
      const { target_studio_id, name, state, agentPlay: play, place, placeStale, placeProblem, since, lastError, quarantinedUntil, identity, listedSince, testCopy, machine, owner, playSession, playSessions, rojo, pid } = s;
      const compactSession = playSession ? {
        role: playSession.role,
        ...(playSession.parentStudioId ? { parentStudioId: playSession.parentStudioId } : {}),
        ...(playSession.parentTestCopy ? { parentTestCopy: playSession.parentTestCopy } : {}),
        ...(playSession.playerNumber ? { playerNumber: playSession.playerNumber } : {}),
        ...(playSession.pid ? { pid: playSession.pid } : {}),
      } : null;
      return {
        target_studio_id, name, state, agentPlay: play,
        // Its OS process, as identity resolved it (the Devices panel no longer shows it: "remove technical stuff").
        ...(pid ? { pid } : {}),
        ...(play ? {} : { agentPlayNote: agentPlayNote(rules, machine) }),
        // A test copy is its agent's own, whatever its machine's autoPick.
        ...(testCopy ? { testCopy: true, testCopyNote: AGENT_TEXT_NOTES_TEST_COPY } : autoPick(machine) ? {} : { autoPick: false, autoPickNote: AGENT_TEXT_NOTES_AUTO_PICK_OFF }),
        ...(compactSession ? { playSession: compactSession } : {}),
        ...(owner === 'startPage' ? { startPage: true, startPageNote: AGENT_TEXT_NOTES_START_PAGE } : {}),
        ...(owner === 'user' && !testCopy ? { userStudio: true, userStudioNote: AGENT_TEXT_NOTES_USER_STUDIO } : {}),
        ...(playSessions?.length ? { playSessions } : {}),
        ...(rojo?.length ? { rojo } : {}),
        place: place ? { placeId: place.placeId, universeId: place.universeId, creatorType: place.creatorType, creatorId: place.creatorId, ...(placeStale ? { stale: true } : {}) } : null,
        // HEALTH_NO_PLACE_PROBLEM_FOR_COPIES: a test copy and a playtest's windows are unpublished on purpose.
        ...(placeProblem && !(HEALTH_NO_PLACE_PROBLEM_FOR_COPIES && (testCopy || playSession)) ? { placeProblem } : {}),
        ...(state !== 'ok' ? { since, lastError, ...(quarantinedUntil ? { quarantinedUntil } : {}), listedSince, note: AGENT_TEXT_NOTES_UNRESPONSIVE_STUDIO } : {}),
        ...(identity ? { identity } : {}),
      };
    });
    // Each kind of note is said once, not on every Studio it applies to.
    /** @type {Record<string, string>} */
    const notes = {};
    for (const studio of /** @type {Record<string, *>[]} */ (studios)) {
      for (const [field, key] of [['agentPlayNote', 'agentPlay: false'], ['autoPickNote', 'autoPick: false'], ['testCopyNote', 'testCopy: true'], ['startPageNote', 'startPage: true'], ['userStudioNote', 'userStudio: true']]) {
        if (studio[field] == null) continue;
        notes[key] ??= studio[field];
        delete studio[field];
      }
    }
    const problems = payload.problems.length ? { problems: payload.problems } : {};
    if (args.compact === true) {
      const rows = /** @type {Record<string, *>[]} */ (studios).map((s) => [s.target_studio_id, s.name, s.place?.placeId ?? null,
        [s.state !== 'ok' && s.state, s.agentPlay === false && 'noPlay', s.autoPick === false && 'noAutoPick', s.testCopy && 'testCopy', s.playSession && 'playSession', s.startPage && 'startPage', s.userStudio && 'userStudio'].filter(Boolean).join(',')]);
      const machines = payload.machines.map((m) => `${m.name}:${m.state}${m.hub ? ',hub' : ''}${m.autoPick === false ? ',noAutoPick' : ''}`);
      return textResult(JSON.stringify({ as_of: asOf, machines, columns: ['target_studio_id', 'name', 'placeId', 'flags'], studios: rows, ...problems }));
    }
    return textResult(JSON.stringify({ as_of: asOf, machines: machineRows, studios, ...problems, ...(Object.keys(notes).length ? { notes } : {}) }));
  }

  // ------------------------------------------------------------------ lookups for other features

  /** When the window opened, and how that is known. @param {string} fullId @returns {{at: number|null, from: 'launch'|'listed'|'beforeGateway'|null}} */
  function windowOpenedAt(fullId) {
    const opened = hooks.openedAs?.(fullId);
    if (opened?.launched && opened.connectedAt) return { at: opened.connectedAt, from: 'launch' };
    const machine = machineOf(fullId);
    const firstSeenAt = machine ? listed.get(machine)?.get(fullId)?.firstSeenAt : undefined;
    if (!firstSeenAt) return { at: null, from: null };
    // A window first listed right after the gateway started was already open.
    return firstSeenAt - startedAt > PLAYTESTS_WARMUP_STARTUP_GRACE_MS ? { at: firstSeenAt, from: 'listed' } : { at: firstSeenAt, from: 'beforeGateway' };
  }

  /**
   * A listed Studio's OS process, for its Devices panel: uses the full
   * per-machine resolver (pinned testCopy/open_place PID, file/place/title
   * match, play-session role + player number, Start Page, or elimination).
   * {pid, age, placeId, file} (age: seconds it has run, null when the OS did not say; placeId/file: what its command
   * line or its own Studio log shows, else null) or {problem}.
   * @param {string} fullId @returns {Promise<{pid: number, age: number|null, placeId: number|null, file: string|null}|{problem: string}>}
   */
  async function processOf(fullId) {
    const machine = machineOf(fullId);
    if (!machine || !isListed(fullId)) return { problem: 'that Studio is not open' };
    const seen = listed.get(machine);
    const firstSeenAt = seen?.get(fullId)?.firstSeenAt ?? 0;
    const cacheAt = processCache.get(machine)?.at ?? 0;
    let forced = firstSeenAt > cacheAt;
    let procs = await studioProcesses(machine, { force: forced });
    if (!procs) return { problem: `the gateway cannot list the Studios on '${machine}'` };
    const rows = [...(seen?.entries() ?? [])].map(([id, s]) => ({ target_studio_id: id, listedName: s.name, firstSeenAt: s.firstSeenAt }));
    let res = resolveMachine(machine, rows, procs).get(fullId);
    if (!res?.process && !forced) {
      forced = true;
      const fresh = await studioProcesses(machine, { force: true });
      if (fresh) {
        procs = fresh;
        res = resolveMachine(machine, rows, procs).get(fullId);
      }
    }
    // The list may be up to HEALTH_PROCESS_LIST_CACHE_MS old: its ages move on by that much.
    const late = Math.max(0, (clock.now() - (processCache.get(machine)?.at || clock.now())) / 1000);
    const found = (/** @type {StudioProcess} */ p) => ({
      pid: p.pid, age: Number.isFinite(p.age) ? Math.round(Number(p.age) + late) : null,
      placeId: Number(p.placeId) > 0 ? Number(p.placeId) : null, file: p.file ? String(p.file) : null,
    });
    // What the process shows (command line); the log is read below when it shows nothing.
    if (res?.process && !res.process.placeId && !res.process.file && deps.withLogPlaces) {
      const read = await deps.withLogPlaces(machine, procs).catch(() => null);
      const logged = read?.procs.find((p) => p.pid === res?.process?.pid);
      if (logged && (logged.placeId || logged.file)) return found(logged);
    }
    if (res?.process) return found(res.process);
    // STUDIO_CLOSE_MATCH_BY_LOG: a Studio in another session's desktop shows no titles, and a place opened from the Start Page no command line.
    if (deps.withLogPlaces) {
      const read = await deps.withLogPlaces(machine, procs).catch(() => null);
      if (read && read.procs !== procs) {
        const byLog = resolveMachine(machine, rows, read.procs).get(fullId);
        if (byLog?.process) return found(byLog.process);
      }
    }
    // Its launch's pid, only while that process is still the launch's (processMatch.js, as close_studio asks).
    const copy = hooks.testCopyOf?.(fullId);
    const opened = hooks.openedAs?.(fullId);
    const launch = copy?.pid ? { pid: copy.pid, launchedAt: copy.launchedAt ?? null, place: { file: copy.file ?? null } } : opened;
    const own = launchedProcess(procs, launch, processCache.get(machine)?.at || Number.NaN);
    if (own) return found(own);
    const candidates = res?.identity && 'candidates' in res.identity ? res.identity.candidates.length : 0;
    return { problem: candidates ? `${candidates} Studio processes on '${machine}' match it` : `no Studio process on '${machine}' matches it` };
  }

  /** A call is running on it, or an agent holds its playtest turn. @param {string} fullId */
  // In use: an agent's call or a playtest turn there. The gateway's own place and state reads keep it busy() (so other
  // probes wait) but never make it "in use": Devices showed a second user's own windows as an agent working while they were read from another machine (2026-12-06).
  const inUse = (fullId) => busy(fullId) - (ownInFlight.get(fullId) || 0) > 0 || Boolean(hooks.playtestHolder?.(fullId));

  /**
   * The Studios of a multi-client test, from any of them: the one it was started from, its server and its players.
   * They are used and left as one, so a call in a player keeps the copy it was started from in use. A Studio with no
   * test: itself alone. From what is already known (no Studio is asked).
   * @param {string} fullId @returns {string[]}
   */
  function sessionOf(fullId) {
    const machine = machineOf(fullId);
    const seen = machine ? listed.get(machine) : null;
    if (!machine || !seen || seen.size < 2) return [fullId];
    const rows = [...seen].map(([id, s]) => ({ target_studio_id: id, listedName: s.name, firstSeenAt: s.firstSeenAt }));
    const resolved = resolveMachine(machine, rows, processCache.get(machine)?.list ?? null);
    const root = resolved.get(fullId)?.playSession?.parentStudioId ?? fullId;
    return [root, ...rows.map((r) => r.target_studio_id).filter((id) => id !== root && (id === fullId || resolved.get(id)?.playSession?.parentStudioId === root))];
  }

  /** @param {string} fullId */
  const isListed = (fullId) => { const m = machineOf(fullId); return Boolean(m && listed.get(m)?.has(fullId)); };
  /** On its machine's last list, or that machine has not been listed since the gateway started. @param {string} fullId */
  const stillOpen = (fullId) => isListed(fullId) || !listed.has(machineOf(fullId) ?? '');

  /** The place summary for a Studio, with its published place title normalized against StudioMCP's listed name. @param {string} fullId @param {string|null} [listedNameOverride] */
  function placeSummaryOf(fullId, listedNameOverride) {
    const summary = places.summary(fullId);
    if (summary.place) {
      const machine = machineOf(fullId);
      const listedName = listedNameOverride !== undefined ? listedNameOverride : (machine ? listed.get(machine)?.get(fullId)?.name ?? null : null);
      const clean = cleanPlaceName(summary.place.name, listedName);
      if (clean) summary.place = { ...summary.place, name: clean };
    }
    return summary;
  }

  /** @param {string} fullId @returns {'gone'|'quarantined'|'unresponsive'|'busy'|'idle'} */
  function status(fullId) {
    if (!isListed(fullId)) return 'gone';
    if (health.blocked(fullId)) return 'quarantined';
    if (health.unresponsive(fullId)) return 'unresponsive';
    return inUse(fullId) ? 'busy' : 'idle';
  }

  /** A Studio's mode and datamodels, read now, or null. @param {string} fullId */
  async function studioState(fullId) {
    const reply = await callStudio(fullId, STATE_TOOL, {}, probeTimeoutMs(fullId));
    return 'text' in reply ? parseStudioState(reply.text) : null;
  }

  /**
   * True once a Studio is no longer open: its machine is gone from the
   * gateway, or no longer lists it. A machine that cannot be asked says nothing.
   * @param {string} fullId
   */
  async function studioClosed(fullId) {
    const t = parse(fullId);
    if ('problem' in t) return true;
    if (t.backend.state !== 'connected') return false;
    try {
      const result = await t.backend.call(LIST_TOOL, {}, HEALTH_LIST_TIMEOUT_MS);
      const studios = result.isError ? null : parseListed(result);
      if (!studios) return false;
      noteListed(t.machine, studios);
      return !studios.some((s) => s.id === t.studioId);
    } catch { return false; }
  }

  /**
   * Refreshes one machine's Studio list from its MCP server (deduped while in
   * flight), updating listed windows and kicking off background probes. Used
   * when a Studio plugin connects for a window not yet in snapshot().
   * @param {string} machine @param {{probe?: boolean}} [o] probe: false leaves the new windows' place reads to the caller
   * @returns {Promise<boolean>}
   */
  async function refreshMachine(machine, { probe = true } = {}) {
    const existing = refreshingMachine.get(machine);
    if (existing) return existing;
    const backend = backendOf(machine);
    if (stopped || !backend || !backend.enabled || backend.state !== 'connected') return false;
    const p = (async () => {
      try {
        const result = await backend.call(LIST_TOOL, {}, HEALTH_LIST_TIMEOUT_MS);
        const rows = result.isError ? null : parseListed(result);
        if (!rows) listError.set(machine, result.isError ? textOf(result) : 'could not parse its Studio list');
        if (!rows || stopped) return false;
        listError.delete(machine);
        noteListed(machine, rows);
        if (probe) refreshInBackground();
        return true;
      } catch (e) {
        listError.set(machine, isTimeout(e) && !(e instanceof NotConnected) ? `no answer within ${HEALTH_LIST_TIMEOUT_MS / 1000} s (health.HEALTH_LIST_TIMEOUT_MS)` : errorText(e));
        return false;
      }
    })().finally(() => { refreshingMachine.delete(machine); });
    refreshingMachine.set(machine, p);
    return p;
  }

  /**
   * Asks each listed window on the machine whose place is not known which one it has open, now, for a person waiting on
   * it. A Studio answers nothing while it loads a place, for longer than the quick check waits: a read already under way
   * that ends without an answer is asked once more, with an ordinary call's time limit.
   * @param {string} machine @returns {Promise<void>[]} one per such window; none rejects
   */
  function readPlaces(machine) {
    if (stopped || !mayProbe(machine)) return [];
    const unread = (/** @type {string} */ fullId) => { const e = places.get(fullId); return !e?.info && !e?.unpublished; };
    const limitMs = /** @type {number} */ (rules.get('health.callTimeoutMs', { machine }));
    return [...(listed.get(machine)?.keys() ?? [])].filter(unread).map(async (fullId) => {
      await places.get(fullId)?.probing?.catch(() => {});
      if (!stopped && isListed(fullId) && unread(fullId)) await places.probe(fullId, limitMs).catch(() => {});
    });
  }

  /** A Studio was on the machine's last list since its link came up: connected to its Studio MCP. @param {string} machine */
  const connectedListed = (machine) => backendOf(machine)?.state === 'connected' && mapListed(machine) && Boolean(listed.get(machine)?.size);

  /**
   * Whether any Studio is connected to the machine's Studio MCP, by its own Studio list, asked now. null: it did not
   * answer, and why. @param {string} machine @returns {Promise<{connected: boolean|null, why?: string}>}
   */
  async function connectedNow(machine) {
    if (await refreshMachine(machine, { probe: false })) return { connected: Boolean(listed.get(machine)?.size) };
    return { connected: null, why: listError.get(machine) ?? 'its Studio MCP link is down' };
  }

  /**
   * The gateway closed this window (close_studio, the dashboard's Close, a test copy's close): it leaves the list now,
   * with everything that follows a window leaving (its Rojo grace, its test copy's slot), and its machine's list is not
   * believed about it for HEALTH_CLOSED_WINDOW_HIDE_MS.
   * @param {string} fullId
   */
  function closed(fullId) {
    const machine = machineOf(fullId);
    if (!machine) return;
    closedAt.set(fullId, clock.now());
    if (listed.get(machine)?.has(fullId)) forget(fullId);
  }

  /**
   * HEALTH_MAP_LIST_REFRESH_MS: while the Devices map is read, each connected machine's Studio list is asked again in
   * the background when it is older than that, so windows that closed on their own drop within a few seconds.
   */
  /** @type {WeakSet<object>} backends whose Studio disconnects are heard (HEALTH_END_CALLS_ON_STUDIO_DISCONNECT) */
  const watched = new WeakSet();
  /**
   * HEALTH_END_CALLS_ON_STUDIO_DISCONNECT: when a machine's Studio MCP says a Studio's connection dropped, its list is
   * read again now, so the window leaves the map and its health record goes (HEALTH_FORGET_UNLISTED) without waiting
   * for the next map refresh. Machines added later are watched at the next list.
   */
  function watchDisconnects() {
    for (const b of router.backends.values()) {
      if (watched.has(b) || typeof b.onStudioDisconnected !== 'function') continue;
      watched.add(b);
      b.onStudioDisconnected(() => { if (!stopped) void refreshMachine(b.id).catch(() => {}); });
    }
  }

  function refreshListsInBackground() {
    if (stopped) return;
    watchDisconnects();
    for (const b of router.enabled()) {
      if (b.state !== 'connected') continue;
      if (clock.now() - (listedAt.get(b.id) ?? 0) < HEALTH_MAP_LIST_REFRESH_MS) continue;
      listedAt.set(b.id, clock.now()); // asked now: the next map read doesn't ask again while this one runs
      void refreshMachine(b.id).catch(() => {});
    }
  }

  /** @type {Map<string, {mode: string, at: number}>} fullId → its mode as last read (HEALTH_MAP_PLAY_MODE_EVERY_MS) */
  const modes = new Map();
  /** @type {Map<string, number>} fullId → when its mode was last asked */
  const modeAskedAt = new Map();

  /**
   * HEALTH_MAP_PLAY_MODE_EVERY_MS: while the map is read, each idle listed window's mode is read again once it is that
   * old. Past the breaker (rawCall), so a slow answer never counts against the window; a busy, unanswering or quarantined
   * window is skipped and keeps what was read last.
   */
  function refreshPlayModesInBackground() {
    if (stopped || !HEALTH_MAP_PLAY_MODE_EVERY_MS) return;
    const now = clock.now();
    for (const b of router.enabled()) {
      if (b.state !== 'connected' || !b.tools.some((x) => x.name === STATE_TOOL)) continue;
      for (const fullId of listed.get(b.id)?.keys() ?? []) {
        if (now - (modeAskedAt.get(fullId) ?? 0) < HEALTH_MAP_PLAY_MODE_EVERY_MS || status(fullId) !== 'idle') continue;
        modeAskedAt.set(fullId, now); // asked now: the next map read doesn't ask again while this one runs
        void rawCall(fullId, STATE_TOOL, {}, probeTimeoutMs(fullId))
          .then((r) => {
            const st = r.isError ? null : parseStudioState(textOf(r));
            if (st) modes.set(fullId, { mode: st.mode, at: clock.now() }); else modes.delete(fullId);
          })
          .catch(() => { modes.delete(fullId); });
      }
    }
    // Windows no longer listed: forgotten.
    for (const fullId of [...modeAskedAt.keys()]) {
      const machine = machineOf(fullId);
      if (!machine || !listed.get(machine)?.has(fullId)) { modeAskedAt.delete(fullId); modes.delete(fullId); }
    }
  }

  /**
   * A window's mode as last read for the map ('Edit', 'Play', 'Run'), or null when unknown or too old to trust (not read
   * within three rounds: its window was busy or didn't answer). @param {string} fullId @returns {string|null}
   */
  function playModeOf(fullId) {
    const m = modes.get(fullId);
    return m && clock.now() - m.at <= HEALTH_MAP_PLAY_MODE_EVERY_MS * 3 ? m.mode : null; // not-a-rule: three rounds
  }

  /**
   * A window on the machine first listed at or after `since`, listed for
   * STUDIO_LAUNCH_START_PAGE_SETTLE_MS, that answers "Place is not open" when
   * asked now: a launch that came up on Studio's Start Page
   * (STUDIO_LAUNCH_START_PAGE_FAIL_MS). Windows a test copy or a place file
   * names are loading a place, so they are never it. Only a window of the
   * launch's own process (pid): another Studio's home screen, a person's or an
   * empty one kept for a test copy, may have come up since. Its id, else null.
   * @param {string} machine @param {number} since @param {number} pid @returns {Promise<string|null>}
   */
  async function startPageWindow(machine, since, pid) {
    for (const [fullId, s] of listed.get(machine) ?? []) {
      if (s.firstSeenAt < since || clock.now() - s.firstSeenAt < STUDIO_LAUNCH_START_PAGE_SETTLE_MS) continue;
      if (recentlyClosed(fullId) || health.unresponsive(fullId) || hooks.testCopyOf?.(fullId) || /\.rbxlx?$/i.test(String(s.name ?? ''))) continue;
      const found = await processOf(fullId).catch(() => null);
      if (!found || !('pid' in found) || Number(found.pid) !== Number(pid)) continue;
      const entry = await places.probe(fullId).catch(() => null);
      if (entry?.noPlaceOpen) return fullId;
    }
    return null;
  }

  /**
   * The listed window of this Studio process when it sits on its Start Page: asked now, it answers "Place is not open"
   * (STUDIO_LAUNCH_START_PAGE_HOLDS_NO_PLACE). Its id, else null (not listed, not that process, or a place is open).
   * @param {string} machine @param {number} pid @returns {Promise<string|null>}
   */
  async function startPageWindowOfProcess(machine, pid) {
    for (const [fullId] of listed.get(machine) ?? []) {
      if (recentlyClosed(fullId) || hooks.testCopyOf?.(fullId)) continue;
      const found = await processOf(fullId).catch(() => null);
      if (!found || !('pid' in found) || Number(found.pid) !== Number(pid)) continue;
      const entry = await places.probe(fullId).catch(() => null);
      return entry?.noPlaceOpen ? fullId : null;
    }
    return null;
  }

  /**
   * Who a listed window belongs to, from what is already known (no Studio is asked): testCopy, agent (open_place),
   * playSession, startPage, user, or unknown. @param {string} fullId @returns {import('./identity.js').StudioOwner}
   */
  function ownerOf(fullId) {
    if (hooks.testCopyOf?.(fullId)) return 'testCopy';
    const machine = machineOf(fullId);
    const seen = machine ? listed.get(machine) : null;
    if (!machine || !seen?.has(fullId)) return 'unknown';
    const rows = [...seen].map(([id, s]) => ({ target_studio_id: id, listedName: s.name, firstSeenAt: s.firstSeenAt }));
    return resolveMachine(machine, rows, processCache.get(machine)?.list ?? null).get(fullId)?.owner ?? 'unknown';
  }

  /**
   * Whether a machine's windows may be shown to people (HEALTH_MAP_WINDOWS_NEED_LINK): only while its link is up. What it
   * listed before the link dropped stays remembered (snapshot keeps it, for leases and the first list after a reconnect)
   * but may be long gone, so Devices, the Rojo picker and a project's places leave it out.
   * @param {string} machine
   */
  const linkUp = (machine) => !HEALTH_MAP_WINDOWS_NEED_LINK || backendOf(machine)?.state === 'connected';

  /** The dashboard's view: every listed Studio from what is already known (no Studio is asked). */
  function snapshot() {
    return [...listed].flatMap(([machine, seen]) => {
      const rows = [...seen].map(([fullId, s]) => ({ target_studio_id: fullId, listedName: s.name, firstSeenAt: s.firstSeenAt }));
      const resolved = resolveMachine(machine, rows, processCache.get(machine)?.list ?? null);
      return [...seen].map(([fullId, s]) => {
        const entry = places.get(fullId);
        const res = resolved.get(fullId);
        const opened = windowOpenedAt(fullId);
        const placeSummary = placeSummaryOf(fullId, s.name);
        // The file its Studio opened; a test copy still connecting is known by it (copyLaunching), so its window is the copy.
        const file = res?.process?.file || res?.fileName || null;
        const copy = hooks.testCopyOf?.(fullId) ?? null;
        const launching = !copy && file ? hooks.copyLaunching?.(machine, file) ?? null : null;
        return {
          target_studio_id: fullId, machine,
          name: (launching ? TEST_COPIES_AGENT_NAME.replace('{game}', launching.project || baseName(file)) : null) || res?.agentName || s.name || res?.displayName || placeSummary.place?.name || entry?.reportedName || null,
          displayName: (launching ? launching.project || baseName(file) : null) || res?.displayName || null,
          owner: launching ? 'testCopy' : res?.owner ?? 'unknown',
          ...(file ? { file } : {}),
          ...(launching ? { launchingCopy: { file: launching.file, purpose: launching.purpose ?? null, project: launching.project ?? null } } : {}),
          pid: res?.pid ?? null,
          playSession: res?.playSession ?? null,
          noPlaceOpen: Boolean(entry?.noPlaceOpen),
          // Its place answered PlaceId 0 (a local file or a test copy): known, not just not read yet.
          unpublished: Boolean(entry?.unpublished),
          status: status(fullId), health: health.state(fullId), busy: busy(fullId), inUse: inUse(fullId),
          lastCallAt: lastCall.has(fullId) ? new Date(/** @type {number} */ (lastCall.get(fullId))).toISOString() : null,
          listedSince: new Date(s.firstSeenAt).toISOString(), openedAt: opened.at ? new Date(opened.at).toISOString() : null,
          ...placeSummary, agentPlay: agentPlay(rules, machine), autoPick: autoPick(machine),
          testCopy: Boolean(copy || launching), rojo: hooks.rojoProjectsOf?.(fullId) ?? [],
          playtestHolder: hooks.playtestHolder?.(fullId) ?? null,
        };
      });
    });
  }

  const studios = {
    parse, withStudioId, machineOf, linkUp, isListed, stillOpen, status, busy, inUse, sessionOf, studioState, studioClosed, list, snapshot, targetGone, noteListed, forget, closed, startPageWindow, startPageWindowOfProcess, processOf, refreshInBackground, refreshListsInBackground, refreshPlayModesInBackground, playModeOf, refreshMachine, readPlaces, connectedListed, connectedNow,
    ownerOf, guardCall, blockedResult, timeoutAnswer, transitionWhile, transitionBarrier, markedText, unresponsiveText, callStudio, rawCall, busyWhile, windowOpenedAt,
    /** @param {string} fullId */
    machine: (fullId) => { const m = machineOf(fullId); return m ? backendOf(m) ?? null : null; },
    windowsListed,
    /** @param {string} fullId @returns {number|null} */
    listedSince: (fullId) => { const m = machineOf(fullId); return (m && listed.get(m)?.get(fullId)?.firstSeenAt) || null; },
    /** @param {string} fullId @returns {number|null} */
    windowAgeMs: (fullId) => { const { at } = windowOpenedAt(fullId); return at ? clock.now() - at : null; },
    /** @param {string} fullId @returns {number|null} */
    lastCallAt: (fullId) => lastCall.get(fullId) ?? null,
    /** @param {string} fullId */
    isIdle: (fullId) => status(fullId) === 'idle',
    /** @param {string} fullId @returns {HealthState} */
    health: (fullId) => health.state(fullId),
    /** @param {string} fullId */
    isQuarantined: (fullId) => Boolean(health.blocked(fullId)),
    /** @param {string} fullId */
    isUnresponsive: (fullId) => health.unresponsive(fullId),
    healthSummary: () => health.summary(),
    /** Studios that stopped answering, whoever asked (health.js stuck). */
    stuckStudios: () => health.stuck(),
    /** @param {string} fullId */
    place: (fullId) => placeSummaryOf(fullId),
    /** @param {string} fullId */
    placeEntry: (fullId) => places.get(fullId),
    /** @param {string} fullId */
    probePlace: (fullId) => places.probe(fullId),
    /** @param {string} fullId */
    requirePlace: (fullId) => places.require(fullId),
    /** @param {string} machine */
    agentPlay: (machine) => agentPlay(rules, machine),
    autoPick,
    /** @param {(fullId: string) => void} fn */
    onGone: (fn) => { goneListeners.add(fn); return () => { goneListeners.delete(fn); }; },
    /** @param {Hooks} more */
    setHooks: (more) => { Object.assign(hooks, more); },
    /** Test and diagnostics access to the breaker. */
    healthMonitor: health,
  };

  const listToolDef = {
    name: LIST_TOOL,
    get description() {
      return fill(TOOLS_LIST_STUDIOS_REPLACE_SCHEMA_TEXT, { machines: router.enabled().map((b) => b.id).join(', ') || AGENT_TEXT_INSTRUCTIONS_NO_MACHINES });
    },
    inputSchema: { type: 'object', properties: { compact: { type: 'boolean', description: 'One row per Studio.' }, fresh: { type: 'boolean', description: 'Ask every machine now instead of answering from what each listed last (as_of).' } }, additionalProperties: false },
    readOnly: true,
    /** @param {Record<string, *>} args */
    handler: (args) => listTool(args ?? {}),
  };

  return {
    name: 'studios',
    tools: [listToolDef],
    studios,
    start() { watchDisconnects(); },
    stop() { stopped = true; health.shutdown(); },
  };
}

/** @typedef {ReturnType<typeof createFeature>['studios']} Studios */
