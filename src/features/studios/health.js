// @ts-check
// Per-Studio circuit breaker. A Studio can accept its MCP connection and then
// never answer a call (still loading, a modal dialog, a busy main thread).
// Without this, every call to it waits out the full timeout and agents keep
// sending more. A Studio that times out is marked unresponsive; once it has
// HEALTH_QUARANTINE_AFTER strikes, at least one of them a call somebody made,
// it is quarantined: calls to it fail fast, and a cheap background re-check
// (HEALTH_QUARANTINE_RECHECK_MS, doubling up to
// HEALTH_QUARANTINE_RECHECK_MAX_MS) lifts the quarantine as soon as it
// answers. Any answer at all lifts it too. The gateway's own background reads
// (own) only mark it and keep re-checking it: a Studio loading a place is
// silent for longer than their short limit, and is not refused for that.
//
// Nothing here restarts anything: one stuck Studio is that Studio's problem,
// not its machine's (the all-stuck restart lives in index.js).
// v2: lib/target-health.js (whole file).
import {
  HEALTH_LAST_ERROR_MAX_CHARS, HEALTH_QUARANTINE_AFTER, HEALTH_QUARANTINE_RECHECK_MAX_MS, HEALTH_QUARANTINE_RECHECK_MS,
} from '../../constants/health.js';
import { doubled } from '../../core/backoff.js';
import { errorText } from '../../core/text.js';

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {{now: () => number, setTimer: (fn: () => void, ms: number) => *, clearTimer: (handle: *) => void}} Clock
 * @typedef {'ok'|'timeout'|'skipped'|{result: 'ok'|'timeout'|'skipped', error?: string}} RecheckOutcome
 *   ok: it answered; timeout: it did not; skipped: its machine is down or it is
 *   busy with another call, so nothing was learned
 *
 * @typedef {object} Unhealthy
 * @property {'unresponsive'} state
 * @property {string|null} since
 * @property {string|null} lastError
 * @property {string|null} lastTool
 * @property {number} strikes
 * @property {boolean} quarantined
 * @property {string} [quarantinedUntil]
 *
 * @typedef {{state: 'ok'} | Unhealthy} HealthState
 */

/** Real timers that never keep the process alive. @type {Clock} */
export const realClock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
  clearTimer: (t) => clearTimeout(t),
};

/** @param {number|null} ms */
const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
/** The machine part of a target_studio_id. @param {string} fullId */
export const machineOf = (fullId) => fullId.slice(0, Math.max(0, fullId.indexOf(':')));

/**
 * @param {{
 *   rules: Registry,
 *   activity: Activity,
 *   recheck: (fullId: string, timeoutMs: number) => Promise<RecheckOutcome>,
 *   clock?: Clock,
 *   onQuarantine?: (fullId: string) => void,
 *   onRejoin?: (fullId: string, o: {wasQuarantined: boolean}) => void,
 * }} o
 */
export function createHealth({ rules, activity, recheck, clock = realClock, onQuarantine = () => {}, onRejoin = () => {} }) {
  /**
   * @typedef {{fullId: string, strikes: number, since: number|null, lastError: string|null, lastTool: string|null,
   *   asked: boolean, quarantined: boolean, quarantinedAt: number|null, nextCheckAt: number|null, backoffMs: number, timer: *, checking: Promise<void>|null}} Entry
   */
  /** @type {Map<string, Entry>} */
  const entries = new Map();
  let stopped = false;

  /** @param {string} fullId @returns {number} */
  const probeMs = (fullId) => /** @type {number} */ (rules.get('health.probeTimeoutMs', { machine: machineOf(fullId) }));

  /** @param {string} fullId @returns {Entry} */
  function entryFor(fullId) {
    let entry = entries.get(fullId);
    if (!entry) {
      entry = { fullId, strikes: 0, since: null, lastError: null, lastTool: null, asked: false, quarantined: false, quarantinedAt: null, nextCheckAt: null, backoffMs: HEALTH_QUARANTINE_RECHECK_MS, timer: null, checking: null };
      entries.set(fullId, entry);
    }
    return entry;
  }

  /** @param {Entry} entry @param {number} delayMs */
  function schedule(entry, delayMs) {
    if (entry.timer) clock.clearTimer(entry.timer);
    entry.nextCheckAt = clock.now() + delayMs;
    entry.timer = clock.setTimer(() => { entry.timer = null; void check(entry.fullId); }, delayMs);
  }

  /**
   * A call to this Studio timed out. severe: it already waited a full call
   * timeout (health.callTimeoutMs), which is evidence enough on its own. own:
   * one of the gateway's background reads or re-checks, which confirms a
   * timeout somebody's call ran into but never quarantines without one.
   * @param {string} fullId @param {{error?: string, tool?: string, severe?: boolean, own?: boolean}} [o]
   */
  function timedOut(fullId, { error, tool, severe = false, own = false } = {}) {
    if (stopped) return;
    const entry = entryFor(fullId);
    if (!own) entry.asked = true;
    const first = !entry.since;
    entry.strikes += severe ? HEALTH_QUARANTINE_AFTER : 1;
    entry.since ||= clock.now();
    entry.lastError = String(error || 'timed out').slice(0, HEALTH_LAST_ERROR_MAX_CHARS);
    entry.lastTool = tool || null;
    const machine = machineOf(fullId);
    if (first) activity.event({ type: 'health', machine, studio: fullId, message: `not responding: ${tool ? `'${tool}' ` : ''}${entry.lastError}` });
    if (entry.quarantined) {
      // A failed re-check: wait longer before the next one.
      entry.backoffMs = doubled(entry.backoffMs, HEALTH_QUARANTINE_RECHECK_MAX_MS);
      schedule(entry, entry.backoffMs);
    } else if (entry.strikes >= HEALTH_QUARANTINE_AFTER && entry.asked) {
      entry.quarantined = true;
      entry.quarantinedAt = clock.now();
      entry.backoffMs = HEALTH_QUARANTINE_RECHECK_MS;
      schedule(entry, entry.backoffMs);
      activity.decide({
        constant: 'health.HEALTH_QUARANTINE_AFTER', action: 'hold', machine, studio: fullId,
        summary: `Quarantined ${fullId} after ${entry.strikes} timeout(s): calls to it fail fast, re-checking in ${Math.round(entry.backoffMs / 1000)} s`,
        agentText: `Studio ${fullId} was quarantined after ${entry.strikes} timeout(s).`,
        detail: { target: fullId, strikes: entry.strikes, lastTool: entry.lastTool, lastError: entry.lastError, recheckMs: entry.backoffMs },
      });
      onQuarantine(fullId);
    } else if (entry.strikes >= HEALTH_QUARANTINE_AFTER) {
      // Only the gateway's own reads went unanswered: keep looking, as often as for a quarantined one.
      schedule(entry, entry.backoffMs);
      entry.backoffMs = doubled(entry.backoffMs, HEALTH_QUARANTINE_RECHECK_MAX_MS);
    } else if (!entry.timer) {
      // One timeout might be a hiccup: confirm right away rather than letting
      // the next agent call find out the slow way.
      schedule(entry, 0);
    }
  }

  /** Any answer from the Studio at all: it is responsive again. @param {string} fullId */
  function succeeded(fullId) {
    const entry = entries.get(fullId);
    if (!entry) return;
    if (entry.timer) clock.clearTimer(entry.timer);
    entries.delete(fullId);
    const downFor = Math.round((clock.now() - (entry.since ?? clock.now())) / 1000);
    activity.event({ type: 'health', machine: machineOf(fullId), studio: fullId, message: entry.quarantined ? `answering again after ${downFor}s; quarantine lifted` : `answering again after ${downFor}s` });
    onRejoin(fullId, { wasQuarantined: entry.quarantined });
  }

  /** The background re-check. @param {string} fullId */
  async function check(fullId) {
    const entry = entries.get(fullId);
    if (!entry || entry.checking || stopped) return;
    const timeoutMs = probeMs(fullId);
    entry.checking = (async () => {
      /** @type {RecheckOutcome} */
      let outcome;
      try { outcome = await recheck(fullId, timeoutMs); } catch (e) { outcome = { result: 'timeout', error: errorText(e) }; }
      const result = typeof outcome === 'string' ? outcome : outcome?.result;
      if (entries.get(fullId) !== entry || stopped) return;
      if (result === 'ok') succeeded(fullId);
      else if (result === 'timeout') timedOut(fullId, { error: (typeof outcome === 'object' && outcome.error) || `did not answer a re-check within ${Math.round(timeoutMs / 1000)}s`, tool: 're-check', own: true });
      // Nothing learned (its machine is down, or it is busy with a call): try
      // again later without counting it against the Studio.
      else schedule(entry, entry.quarantined ? entry.backoffMs : HEALTH_QUARANTINE_RECHECK_MS);
    })().finally(() => { entry.checking = null; });
    return entry.checking;
  }

  /** The Studio is no longer listed: nothing to watch. @param {string} fullId */
  function forget(fullId) {
    const entry = entries.get(fullId);
    if (!entry) return;
    if (entry.timer) clock.clearTimer(entry.timer);
    entries.delete(fullId);
  }

  /** @param {Entry} entry @returns {Unhealthy} */
  function describe(entry) {
    return {
      state: 'unresponsive', since: iso(entry.since), lastError: entry.lastError, lastTool: entry.lastTool, strikes: entry.strikes, quarantined: entry.quarantined,
      ...(entry.quarantined && entry.nextCheckAt ? { quarantinedUntil: /** @type {string} */ (iso(entry.nextCheckAt)) } : {}),
    };
  }

  /** null when the Studio may be called; otherwise why not. @param {string} fullId @returns {Unhealthy|null} */
  const blocked = (fullId) => {
    const entry = entries.get(fullId);
    return entry?.quarantined ? describe(entry) : null;
  };

  /** @param {string} fullId @returns {HealthState} */
  const state = (fullId) => {
    const entry = entries.get(fullId);
    return entry ? describe(entry) : { state: 'ok' };
  };

  return {
    timedOut, succeeded, forget, blocked, state, check,
    /** @param {string} fullId */
    unresponsive: (fullId) => entries.has(fullId),
    /** Every Studio that is not answering. */
    summary: () => [...entries.values()].map((entry) => ({ targetStudioId: entry.fullId, ...describe(entry) })),
    /** Every Studio that left HEALTH_QUARANTINE_AFTER checks in a row unanswered, whoever asked, and since when. */
    stuck: () => [...entries.values()].filter((entry) => entry.strikes >= HEALTH_QUARANTINE_AFTER).map((entry) => ({ targetStudioId: entry.fullId, since: /** @type {string} */ (iso(entry.since)) })),
    shutdown() {
      stopped = true;
      for (const entry of entries.values()) if (entry.timer) clock.clearTimer(entry.timer);
    },
  };
}

/** @typedef {ReturnType<typeof createHealth>} Health */
