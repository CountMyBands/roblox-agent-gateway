// @ts-check
// The doorway's watchdog. The doorway (doorway.js) is a separate, detached
// node process, so the app can outlive it: on 2026-12-04 a machine-wide crash
// killed it and nothing served the public ports until someone relaunched it by
// hand. The app checks it every NETWORK_DOORWAY_WATCHDOG_CHECK_MS (the tray's
// timer) and starts a new one when it has gone.
//
// A doorway counts as gone when /__doorway does not answer and either its
// process has exited, or it has stayed silent for
// NETWORK_DOORWAY_WATCHDOG_SILENT_CHECKS checks in a row (a hung process, or
// one whose pid now belongs to something else). The watchdog never kills
// anything: a respawn into a port that is still held just fails, and failures
// are retried after NETWORK_DOORWAY_WATCHDOG_BACKOFF_MS (5, 15, 30, then every
// 60 s) and reported through onChange, which the shell turns into the app
// icon's badge, the dashboard's alert (GET /api/status "desktop") and moving
// the window onto the gateway's own port.
//
// options:
//   health()      -> { pid, ... } when /__doorway answers, else null
//   isAlive(pid)  -> whether that process still exists
//   respawn()     -> true once a doorway answers again (doorwayControl.js ensure)
//   log(message)
//   onChange(snapshot) when the state changes (up / down / respawning / failed)
//   backoffMs, silentChecks, now: tests pass their own
//
// v2: electron/doorway-watchdog.cjs (the same logic, the same states).
import { NETWORK_DOORWAY_WATCHDOG_BACKOFF_MS, NETWORK_DOORWAY_WATCHDOG_SILENT_CHECKS } from '../src/constants/network.js';

/**
 * @typedef {'up'|'down'|'respawning'|'failed'} WatchState
 * @typedef {{state: WatchState, pid: number|null, since: number, failures: number, nextAttemptAt: number|null, lastError: string|null, deaths: number, respawns: number}} WatchSnapshot
 */

/** Whether a process exists (signal 0 only asks; EPERM means it exists but is someone else's). @param {number|null} pid */
export function defaultIsAlive(pid) {
  if (!Number.isInteger(pid) || /** @type {number} */ (pid) <= 0) return false;
  try { process.kill(/** @type {number} */ (pid), 0); return true; } catch (/** @type {*} */ error) { return error.code === 'EPERM'; }
}

/**
 * @param {{
 *   health: () => Promise<{pid?: number}|null>,
 *   respawn: () => Promise<boolean>|boolean,
 *   pid?: number|null,
 *   isAlive?: (pid: number|null) => boolean,
 *   log?: (message: string) => void,
 *   onChange?: (snapshot: WatchSnapshot) => void,
 *   backoffMs?: readonly number[],
 *   silentChecks?: number,
 *   now?: () => number,
 * }} options
 */
export function createDoorwayWatchdog(options) {
  const {
    health,
    respawn,
    isAlive = defaultIsAlive,
    log = () => {},
    onChange = () => {},
    backoffMs = NETWORK_DOORWAY_WATCHDOG_BACKOFF_MS,
    silentChecks = NETWORK_DOORWAY_WATCHDOG_SILENT_CHECKS,
    now = Date.now,
  } = options;

  /** @type {WatchState} */
  let state = 'up';
  /** @type {number|null} */
  let pid = options.pid ?? null;
  let since = now();
  let misses = 0;
  let failures = 0;
  let nextAttemptAt = 0;
  /** @type {string|null} */
  let lastError = null;
  let deaths = 0;
  let respawns = 0;
  /** @type {Promise<WatchSnapshot>|null} the check in progress; overlapping calls share it */
  let running = null;

  /** @returns {WatchSnapshot} */
  const snapshot = () => ({ state, pid, since, failures, nextAttemptAt: state === 'failed' ? nextAttemptAt : null, lastError, deaths, respawns });

  /** @param {WatchState} next @param {string|null} [why] */
  function setState(next, why = null) {
    lastError = why;
    if (next === state) return;
    state = next;
    since = now();
    onChange(snapshot());
  }

  async function safeHealth() {
    try { return await health(); } catch { return null; }
  }

  async function runCheck() {
    const answer = await safeHealth();
    if (answer) {
      if (state !== 'up') log(`Doorway answering again (pid ${answer.pid ?? '?'}) without a respawn from this app.`);
      else if (pid && answer.pid && answer.pid !== pid) log(`Doorway is now pid ${answer.pid} (was ${pid}).`);
      pid = answer.pid ?? pid;
      misses = 0;
      failures = 0;
      setState('up');
      return snapshot();
    }

    misses++;
    const alive = pid ? isAlive(pid) : false;
    if (state === 'up') {
      if (alive && misses < silentChecks) {
        if (misses === 1) log(`Doorway (pid ${pid}) did not answer; its process is still running, checking again.`);
        return snapshot();
      }
      deaths++;
      log(alive
        ? `Doorway (pid ${pid}) has not answered for ${misses} checks; starting a new one.`
        : `Doorway died${pid ? ` (pid ${pid} has exited)` : ''}; nothing serves the public ports. Starting a new one.`);
      setState('down', alive ? 'not answering' : 'process exited');
    }
    if (now() < nextAttemptAt) return snapshot();

    const started = now();
    setState('respawning', lastError);
    let ok = false;
    /** @type {string|null} */
    let why = null;
    try { ok = Boolean(await respawn()); } catch (/** @type {*} */ error) { why = error?.message ?? String(error); }
    const tookMs = now() - started;
    if (ok) {
      const after = await safeHealth();
      pid = after?.pid ?? null;
      misses = 0;
      failures = 0;
      nextAttemptAt = 0;
      respawns++;
      log(`Doorway respawned in ${tookMs} ms (pid ${pid ?? '?'}).`);
      setState('up');
    } else {
      failures++;
      const waitMs = backoffMs[Math.min(failures - 1, backoffMs.length - 1)];
      nextAttemptAt = now() + waitMs;
      log(`Doorway respawn failed (attempt ${failures}${why ? `: ${why}` : ''}); trying again in ${Math.round(waitMs / 1000)} s.`);
      setState('failed', why || 'respawn failed');
    }
    return snapshot();
  }

  /** One check at a time: a call while one runs gets that check's result. */
  function check() {
    if (!running) running = runCheck().finally(() => { running = null; });
    return running;
  }

  return { check, snapshot, get state() { return state; } };
}

/** @typedef {ReturnType<typeof createDoorwayWatchdog>} DoorwayWatchdog */
