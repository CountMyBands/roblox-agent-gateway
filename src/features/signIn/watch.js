// @ts-check
// Is Roblox Studio signed in on each machine? A signed-out Studio opens every
// window on its login dialog and never loads the Studio MCP plugin, so a
// window launched there never connects (2026-12-03: eleven test copies sat on
// the Mac's login dialog in 20 minutes). The watch reads Studio's own logs
// through the machine's place host, never touching Studio or its windows.
//
// A machine is checked soon after start, every SIGN_IN_CHECK_EVERY_MS, every
// SIGN_IN_SIGNED_OUT_CHECK_EVERY_MS while it is signed out (so the alert
// clears soon after the user signs in), and on demand before a launch there.
// The rounds come from the feature's one Studio-log reader (logReader.js),
// which shares each machine's reads with Studio's MCP switch (studioMcp.js).
// States persist (SIGN_IN_PERSIST_STATE), loaded as never checked, so a
// machine signed out before a restart stays refused until checked again.
// v2: lib/studio-signin.js:95-233 (createSignInWatch).
import fs from 'node:fs';
import path from 'node:path';
import { parseSignInScan, signInStateFrom, signedOutMessage } from './scan.js';
import { StudioLogs } from './logReader.js';
import {
  SIGN_IN_CHECK_BEFORE_LAUNCH, SIGN_IN_CHECK_EVERY_MS, SIGN_IN_CONNECTED_MACHINES_ONLY, SIGN_IN_PERSIST_STATE, SIGN_IN_REUSE_MS,
  SIGN_IN_SIGNED_OUT_CHECK_EVERY_MS, SIGN_IN_SIGNED_OUT_NEEDS_OPEN_STUDIO, SIGN_IN_UNKNOWN_KEEPS_STATE,
} from '../../constants/signIn.js';
import { writeFileAtomic } from '../../core/files.js';
import { errorText } from '../../core/text.js';

/**
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('../../machines/placeHost.js').Reach} Reach
 * @typedef {import('../../machines/placeHost.js').NoReach} NoReach
 * @typedef {import('./scan.js').FoundState} FoundState
 *
 * @typedef {object} MachineState
 * @property {'signed_in'|'signed_out'|'unknown'} state
 * @property {number|null} at        time of the log event it came from
 * @property {number|null} since     when it entered this state
 * @property {number} checkedAt      0 = loaded from disk, never checked since start
 * @property {string|null} log
 * @property {string|null} place
 * @property {string} label
 * @property {string|null} error     the last check's failure, if it failed
 * @property {boolean|null} [studioOpen] signed out: whether any Studio was running there at the check (null: not asked
 *   or could not tell); SIGN_IN_SIGNED_OUT_NEEDS_OPEN_STUDIO
 *
 * @typedef {{machine: string, state: MachineState, previous: MachineState|null}} Change
 */

const SAVED_STATES = new Set(['signed_in', 'signed_out']);
const SECOND = 1000; // not-a-rule: ms per second, for wording

export class SignInWatch {
  /**
   * @param {object} o
   * @param {(machine: string) => Reach|NoReach} o.hostFor
   * @param {() => string[]} o.machines       machines to check now (enabled; connected when SIGN_IN_CONNECTED_MACHINES_ONLY)
   * @param {Activity} o.activity
   * @param {string|null} [o.file]            where states are kept (<data>/sign-in.json)
   * @param {() => number} [o.now]
   * @param {(change: Change) => void} [o.onChange]  e.g. the app's "Sign in needed" notification
   * @param {{machine: string, state: string, since?: string|number|null, at?: string|number|null}[]} [o.seed]
   *   the v2 import's sign-in records, used only when there is no file yet
   */
  constructor({ hostFor, machines, activity, file = null, now = Date.now, onChange = () => {}, seed = [] }) {
    this.hostFor = hostFor;
    this.machines = machines;
    this.activity = activity;
    this.file = SIGN_IN_PERSIST_STATE ? file : null;
    this.now = now;
    this.onChange = onChange;
    /** @type {Map<string, MachineState>} */
    this.states = new Map();
    /** @type {Map<string, Promise<MachineState|null>>} */
    this.running = new Map();
    /** Reads the account Studio runs as (playtests.robloxAccount; set by the feature): before a launch, and fresh after a copy opens. @type {((machine: string, o?: {fresh?: boolean}) => Promise<{account: string, expected: string}|null>)|null} */
    this.wrongAccountNow = null;
    /** How often its rounds come (logReader.js): each machine is then checked when due by its state. */
    this.everyMs = Math.min(SIGN_IN_SIGNED_OUT_CHECK_EVERY_MS, SIGN_IN_CHECK_EVERY_MS);
    this.stopped = false;
    this.#load(seed);
  }

  /** @param {{machine: string, state: string, since?: *, at?: *}[]} seed */
  #load(seed) {
    /** @type {Record<string, *>} */
    let saved = {};
    if (this.file && fs.existsSync(this.file)) {
      try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')).machines ?? {}; } catch { saved = {}; }
    } else {
      for (const r of seed) saved[r.machine] = { state: r.state, since: toMs(r.since), at: toMs(r.at) };
    }
    for (const [machine, s] of Object.entries(saved)) {
      if (!s || !SAVED_STATES.has(s.state)) continue;
      this.states.set(machine, { state: s.state, at: s.at ?? null, since: s.since ?? null, log: s.log ?? null, place: s.place ?? null, label: s.label || machine, checkedAt: 0, error: null });
    }
  }

  #save() {
    if (!this.file) return;
    const machines = Object.fromEntries([...this.states].map(([m, s]) => [m, { state: s.state, at: s.at, since: s.since, log: s.log, place: s.place, label: s.label }]));
    try {
      writeFileAtomic(this.file, `${JSON.stringify({ machines }, null, 2)}\n`);
    } catch (e) {
      this.activity.event({ type: 'sign-in', message: `could not save sign-in.json: ${e instanceof Error ? e.message : e}` });
    }
  }

  /**
   * @param {string} machine @param {StudioLogs|null} [read] this round's read of the machine (logReader.js); else a fresh one
   * @returns {Promise<(FoundState & {label: string, studioOpen: boolean|null})|null>}
   */
  async #scan(machine, read = null) {
    const logs = read ?? new StudioLogs(this.hostFor(machine));
    const { reach } = logs;
    if ('problem' in reach) return null;
    const found = signInStateFrom(parseSignInScan(await logs.scan()));
    // A sign-out read from the newest log may be a Studio that has closed since: is one running there now?
    let studioOpen = null;
    if (found.state === 'signed_out' && SIGN_IN_SIGNED_OUT_NEEDS_OPEN_STUDIO) {
      studioOpen = await logs.processes().then((procs) => procs.length > 0, () => null);
    }
    return { ...found, label: reach.label || machine, studioOpen };
  }

  /** @param {string} machine @param {FoundState & {label: string, studioOpen?: boolean|null}} found */
  #record(machine, found) {
    const previous = this.states.get(machine) ?? null;
    const now = this.now();
    /** @type {MachineState} */
    const next = found.state === 'unknown' && previous && SIGN_IN_UNKNOWN_KEEPS_STATE
      ? { ...previous, checkedAt: now, error: null }
      : { state: found.state, at: found.at, log: found.log, place: found.place, label: found.label, checkedAt: now, error: null, since: previous?.state === found.state ? previous.since : (found.at ?? now), studioOpen: found.studioOpen ?? null };
    this.states.set(machine, next);
    if ((previous?.state ?? 'unknown') !== next.state) {
      this.#save();
      const message = next.state === 'signed_out'
        ? `${signedOutMessage(machine)} (Studio showed its login dialog at ${new Date(next.at ?? now).toISOString()}${next.log ? `, ${next.log}` : ''})`
        : next.state === 'signed_in' ? `Studio on ${machine} is signed in${previous?.state === 'signed_out' ? ' again' : ''}` : `Studio sign-in on ${machine} is unknown`;
      this.activity.event({ type: 'sign-in', machine, state: next.state, previous: previous?.state ?? null, message });
      try { this.onChange({ machine, state: next, previous }); } catch { /* a listener's failure is not the watch's */ }
    }
    return next;
  }

  /**
   * Checks a machine now, or answers a check younger than maxAgeMs. Answers
   * its state, or null when it can't be checked. logs: the reader's round read of it (logReader.js).
   * @param {string} machine @param {{maxAgeMs?: number, logs?: () => StudioLogs}} [o] @returns {Promise<MachineState|null>}
   */
  check(machine, { maxAgeMs = SIGN_IN_REUSE_MS, logs } = {}) {
    const known = this.states.get(machine);
    if (known && this.now() - known.checkedAt < maxAgeMs) return Promise.resolve(known);
    const pending = this.running.get(machine);
    if (pending) return pending;
    const promise = (async () => {
      try {
        const found = await this.#scan(machine, logs ? logs() : null);
        return found ? this.#record(machine, found) : this.states.get(machine) ?? null;
      } catch (e) {
        const current = this.states.get(machine);
        if (current) current.error = errorText(e);
        return current ?? null;
      } finally {
        this.running.delete(machine);
      }
    })();
    this.running.set(machine, promise);
    return promise;
  }

  /** The sentence to refuse with, or null when the machine is not known to be signed out. @param {string} machine */
  problem(machine) {
    return this.states.get(machine)?.state === 'signed_out' ? signedOutMessage(machine) : null;
  }

  /**
   * Before a launch. A machine not checked since start (or only loaded from
   * disk) is checked first, so a restart never lets a window through to a
   * signed-out Studio; a signed-out one is checked again (a recent answer is
   * reused), so a launch right after the user signs in goes ahead.
   * @param {string} machine @returns {Promise<string|null>}
   */
  async problemNow(machine) {
    await this.wrongAccountNow?.(machine);
    if (!SIGN_IN_CHECK_BEFORE_LAUNCH) return this.problem(machine);
    const known = this.states.get(machine);
    if (known?.state === 'signed_in' && known.checkedAt > 0) return null;
    await this.check(machine, { maxAgeMs: SIGN_IN_REUSE_MS });
    return this.problem(machine);
  }

  /** What playtestPick wants: 'signed_in', 'signed_out' or 'unknown'. @param {string} machine */
  stateOf(machine) {
    return this.states.get(machine)?.state ?? 'unknown';
  }

  /**
   * One round: each machine due for a check is checked, with the round's read of it (logReader.js; default: a fresh read).
   * @param {(machine: string) => StudioLogs} [logsOf]
   */
  async tick(logsOf) {
    if (this.stopped) return;
    const now = this.now();
    await Promise.all(this.machines().map((machine) => {
      const known = this.states.get(machine);
      const every = known?.state === 'signed_out' ? SIGN_IN_SIGNED_OUT_CHECK_EVERY_MS : SIGN_IN_CHECK_EVERY_MS;
      return !known || now - known.checkedAt >= every ? this.check(machine, { maxAgeMs: 0, ...(logsOf ? { logs: () => logsOf(machine) } : {}) }) : null;
    }));
  }

  /** No more rounds (the reader's timer is the feature's: logReader.js). */
  stop() {
    this.stopped = true;
  }

  /** Per machine, for gateway_status and the dashboard. */
  summary() {
    return Object.fromEntries([...this.states].map(([machine, s]) => [machine, {
      state: s.state,
      ...(s.state === 'signed_out' ? { message: signedOutMessage(machine), fix: `Open Roblox Studio on ${s.label || machine} and sign in. The gateway checks again every ${Math.round(SIGN_IN_SIGNED_OUT_CHECK_EVERY_MS / SECOND)} s and clears this once Studio has signed in.` } : {}),
      since: s.since ? new Date(s.since).toISOString() : null,
      checkedAt: new Date(s.checkedAt).toISOString(),
      ...(s.state === 'signed_out' && s.studioOpen != null ? { studioOpen: s.studioOpen } : {}),
      ...(s.log ? { log: s.log } : {}),
      ...(s.error ? { error: s.error } : {}),
    }]));
  }

  /** Machines signed out now, for the alert: [{machine, label, since, message, fix}]. */
  signedOut() {
    const all = this.summary();
    return [...this.states].filter(([, s]) => s.state === 'signed_out').map(([machine, s]) => ({ machine, label: s.label || machine, since: all[machine].since, message: all[machine].message, fix: all[machine].fix }));
  }
}

/** @param {*} v @returns {number|null} */
function toMs(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const t = Date.parse(String(v ?? ''));
  return Number.isFinite(t) ? t : null;
}

/**
 * The machines the routine check covers: enabled ones, and only connected
 * ones when SIGN_IN_CONNECTED_MACHINES_ONLY (a down machine's logs can't be read).
 * @param {{enabled: () => {id: string, state: string}[]}} router
 */
export const watchedMachines = (router) => () => router.enabled().filter((b) => !SIGN_IN_CONNECTED_MACHINES_ONLY || b.state === 'connected').map((b) => b.id);
