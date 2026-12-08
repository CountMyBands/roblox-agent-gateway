// @ts-check
// Machines whose Studio link is older than their Studio (machines.staleLinkRestart). Studio updates itself under a
// running link, and Studio MCP then answers every call "Client proxy is out of date, restart to update". The first
// such answer marks the machine: the test copy pick passes it over (the router's linkStale hook), Devices shows a grey
// note (noteOf), and once nothing runs there its link restarts by itself, each step a Decision. A link restarted any
// other way (gateway_restart, a reconnect) clears the mark.

import {
  MACHINES_STALE_LINK_CHECK_MS, MACHINES_STALE_LINK_NOTE, MACHINES_STALE_LINK_PATTERN,
  MACHINES_STALE_LINK_RESTART_GAP_MS,
} from '../constants/machines.js';

/**
 * @typedef {import('./backend.js').Backend} Backend
 * @typedef {import('../core/activity.js').Activity} Activity
 * @typedef {{since: number, generation: number, studio: string|null, tool: string, error: string, waitingFor: string[]}} Mark
 */

const STALE = new RegExp(MACHINES_STALE_LINK_PATTERN, 'i');
const RULE = 'machines.staleLinkRestart';

export class StaleLinks {
  /**
   * @param {object} o
   * @param {Map<string, Backend>} o.backends     the router's machines, by name
   * @param {Activity} o.activity
   * @param {(machine: string) => string[]} o.busy  what still runs on the machine, each for a person (empty: nothing)
   * @param {(machine: string) => boolean} [o.enabled]  machines.staleLinkRestart for the machine (off: nothing is marked)
   * @param {() => void} [o.changed]            a machine was marked or its link restarted: the playtest line looks again
   * @param {() => number} [o.now]
   * @param {number} [o.everyMs]
   */
  constructor({ backends, activity, busy, enabled = () => true, changed = () => {}, now = Date.now, everyMs = MACHINES_STALE_LINK_CHECK_MS }) {
    this.backends = backends;
    this.activity = activity;
    this.busy = busy;
    this.enabled = enabled;
    this.changed = changed;
    this.now = now;
    this.everyMs = everyMs;
    /** @type {Map<string, Mark>} */
    this.marks = new Map();
    /** @type {Map<string, number>} when each machine's link was last restarted here */
    this.restartedAt = new Map();
    /** @type {Set<string>} */
    this.restarting = new Set();
    /** @type {ReturnType<typeof setInterval>|null} */
    this.timer = null;
  }

  /** Whether an error text is Studio MCP saying the link is older than Studio. @param {unknown} text */
  static matches(text) {
    return STALE.test(String(text ?? ''));
  }

  /**
   * A call on the machine failed: marks it when the error says its link is out of date. true: marked (now or before).
   * @param {{machine: string, studio?: string|null, tool: string, error: string}} o
   */
  note({ machine, studio = null, tool, error }) {
    if (!StaleLinks.matches(error) || !this.enabled(machine)) return false;
    const b = this.backends.get(machine);
    if (!b) return false;
    if (this.isStale(machine)) return true;
    this.marks.set(machine, { since: this.now(), generation: b.generation, studio, tool, error, waitingFor: [] });
    this.activity.decide({
      rule: RULE, action: 'hold', machine, studio: studio ?? undefined,
      summary: `'${machine}' answered '${tool}' with "${error}": its Studio updated under its link. No new test copies go there, and its link restarts by itself once nothing runs there`,
      detail: { tool, error },
    });
    this.changed();
    if (!this.timer) {
      this.timer = setInterval(() => { void this.tick(); }, this.everyMs);
      this.timer.unref?.();
    }
    return true;
  }

  /** The machine waits for its link to restart (marked, and its link not restarted since). @param {string} machine */
  isStale(machine) {
    const m = this.marks.get(machine);
    if (!m) return false;
    const b = this.backends.get(machine);
    if (b && b.generation === m.generation && b.enabled) return true;
    // Restarted another way (gateway_restart, a reconnect), or turned off: nothing left to do.
    this.marks.delete(machine);
    this.changed();
    return false;
  }

  /** Devices' grey note while the machine waits, or null: {card, word, rest, since, waitingFor}. @param {string} machine */
  noteOf(machine) {
    if (!this.isStale(machine)) return null;
    const m = /** @type {Mark} */ (this.marks.get(machine));
    return { ...MACHINES_STALE_LINK_NOTE, since: new Date(m.since).toISOString(), waitingFor: [...m.waitingFor] };
  }

  /** Restarts each marked machine's link whose runs have ended. Resolves when those restarts are done. */
  async tick() {
    const restarts = [];
    for (const machine of [...this.marks.keys()]) {
      if (!this.isStale(machine) || this.restarting.has(machine)) continue;
      const m = /** @type {Mark} */ (this.marks.get(machine));
      const b = /** @type {Backend} */ (this.backends.get(machine));
      /** @type {string[]} */
      let waits;
      try { waits = [...this.busy(machine)]; } catch (e) { waits = [`what runs there could not be read (${e instanceof Error ? e.message : e})`]; }
      if (b.inFlight > 0) waits.push(b.inFlight === 1 ? '1 call in flight' : `${b.inFlight} calls in flight`);
      const last = this.restartedAt.get(machine);
      if (last !== undefined && this.now() - last < MACHINES_STALE_LINK_RESTART_GAP_MS) waits.push(`its link restarted ${Math.round((this.now() - last) / 1000)} s ago`);
      m.waitingFor = waits;
      if (waits.length) continue;
      restarts.push(this.#restart(machine, m, b));
    }
    await Promise.all(restarts);
    if (!this.marks.size) this.#disarm();
  }

  /** @param {string} machine @param {Mark} m @param {Backend} b */
  async #restart(machine, m, b) {
    this.restarting.add(machine);
    this.activity.decide({
      rule: RULE, action: 'restart', machine,
      summary: `Restarting '${machine}''s Studio link: its Studio updated under it ("${m.error}") and nothing runs there now`,
      detail: { tool: m.tool, error: m.error, since: new Date(m.since).toISOString() },
    });
    this.marks.delete(machine);
    this.restartedAt.set(machine, this.now());
    try {
      await b.restart(`its Studio updated under the link: ${m.error}`);
    } catch {
      // The link reconnects by itself (backend.js); the mark is gone either way.
    } finally {
      this.restarting.delete(machine);
      this.changed();
    }
  }

  #disarm() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  stop() {
    this.#disarm();
  }
}
