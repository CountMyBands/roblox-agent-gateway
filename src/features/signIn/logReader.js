// @ts-check
// The one Studio-log reader of the sign-in feature. Sign-in (watch.js) and
// Studio's MCP switch (studioMcp.js) both read each machine's newest Studio
// logs through its place host. One timer runs one round: after
// SIGN_IN_STARTUP_DELAY_MS, then every SIGN_IN_LOG_READ_EVERY_MS. Each round
// makes one StudioLogs per machine and hands it to every watch whose cadence
// is due (sign-in every SIGN_IN_LOG_READ_EVERY_MS and per machine by its
// state, the MCP switch every SIGN_IN_STUDIO_MCP_CHECK_EVERY_MS). A StudioLogs
// resolves the machine's place host once and reads each thing at most once:
// the sign-in lines (scanSignIn) for sign-in, the account and its settings
// file (readStudioAccount) for the MCP switch, and the Studio processes there,
// which both use. A check outside a round (before a launch, a recheck, the
// Turn on button) reads a fresh StudioLogs of its own.
import { SIGN_IN_LOG_READ_EVERY_MS, SIGN_IN_STARTUP_DELAY_MS } from '../../constants/signIn.js';

/**
 * @typedef {import('../../machines/placeHost.js').Reach} Reach
 * @typedef {import('../../machines/placeHost.js').NoReach} NoReach
 * @typedef {import('../../machines/placeHost.js').PlaceProcess} PlaceProcess
 * @typedef {import('../../machines/hosts/common.js').StudioAccount} StudioAccount
 *
 * @typedef {object} LogWatch            a watch the reader feeds (SignInWatch, StudioMcpWatch)
 * @property {(logsOf: (machine: string) => StudioLogs) => Promise<void>} tick   one round, with this round's reads
 * @property {number} everyMs            how often its rounds come (a multiple of SIGN_IN_LOG_READ_EVERY_MS keeps it exact)
 */

/** One read of a machine's Studio logs, shared by the watches in a round: each host call is made at most once. */
export class StudioLogs {
  /** @param {Reach|NoReach} reach */
  constructor(reach) {
    this.reach = reach;
    /** @type {Map<string, Promise<*>>} */
    this.reads = new Map();
  }

  /** The place host, or null when the machine can't be reached (reach.problem). */
  get host() { return 'problem' in this.reach ? null : this.reach.host; }

  /** @param {string} method */
  has(method) { const host = /** @type {*} */ (this.host); return Boolean(host) && typeof host[method] === 'function'; }

  /** @template T @param {string} method @returns {Promise<T>} */
  #once(method) {
    let read = this.reads.get(method);
    if (!read) {
      const host = /** @type {*} */ (this.host);
      try {
        read = host && typeof host[method] === 'function' ? Promise.resolve(host[method]()) : Promise.reject(new Error(`this place host has no ${method}`));
      } catch (e) { read = Promise.reject(e); }
      // Kept even when it fails: every watch in the round sees the same answer.
      read.catch(() => {});
      this.reads.set(method, read);
    }
    return read;
  }

  /** Studio's newest logs' sign-in lines (scanSignIn: `LOG` / `PLACE` / matching lines). @returns {Promise<string>} */
  scan() { return this.#once('scanSignIn'); }
  /** The account the newest Studio log names and its settings file (readStudioAccount). @returns {Promise<StudioAccount|null>} */
  account() { return this.#once('readStudioAccount'); }
  /** The Studio processes there now (listStudioProcesses). @returns {Promise<PlaceProcess[]>} */
  processes() { return this.#once('listStudioProcesses'); }
}

export class StudioLogReader {
  /**
   * @param {object} o
   * @param {(machine: string) => Reach|NoReach} o.hostFor
   * @param {LogWatch[]} o.watches
   */
  constructor({ hostFor, watches }) {
    this.hostFor = hostFor;
    this.watches = watches;
    /** @type {Map<LogWatch, number>} ms since each watch's last timed round */
    this.elapsed = new Map(watches.map((w) => [w, 0]));
    /** @type {NodeJS.Timeout|null} */
    this.timer = null;
    /** @type {NodeJS.Timeout|null} */
    this.first = null;
    this.stopped = false;
  }

  /** A fresh read of a machine (a check outside a round). @param {string} machine */
  logsOf(machine) { return new StudioLogs(this.hostFor(machine)); }

  /**
   * One round: every watch given (all of them by default) gets the same StudioLogs per machine.
   * @param {LogWatch[]} [watches]
   */
  async round(watches = this.watches) {
    if (this.stopped || !watches.length) return;
    /** @type {Map<string, StudioLogs>} */
    const reads = new Map();
    const logsOf = (/** @type {string} */ machine) => {
      let logs = reads.get(machine);
      if (!logs) { logs = this.logsOf(machine); reads.set(machine, logs); }
      return logs;
    };
    await Promise.all(watches.map((w) => w.tick(logsOf)));
  }

  /** The timer's round: the watches whose cadence has come round since their last. */
  tick() {
    const due = this.watches.filter((w) => {
      const elapsed = (this.elapsed.get(w) ?? 0) + SIGN_IN_LOG_READ_EVERY_MS;
      if (elapsed < w.everyMs) { this.elapsed.set(w, elapsed); return false; }
      this.elapsed.set(w, elapsed - w.everyMs);
      return true;
    });
    return this.round(due);
  }

  start() {
    if (this.timer || this.stopped) return;
    // The first round, after machines have had time to connect, is every watch's.
    this.first = setTimeout(() => { void this.round(); }, SIGN_IN_STARTUP_DELAY_MS);
    this.first.unref?.();
    this.timer = setInterval(() => { void this.tick(); }, SIGN_IN_LOG_READ_EVERY_MS);
    this.timer.unref?.();
  }

  stop() {
    this.stopped = true;
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
    this.first = null;
    this.timer = null;
  }
}
