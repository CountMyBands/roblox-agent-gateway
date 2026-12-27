// @ts-check
// The in-memory activity feed: every Decision the gateway makes (each naming
// its rule or constant), plus plain events such as a machine connecting.
// Newest last, trimmed to DATA_LOGS_ACTIVITY_ENTRIES. Read-only from outside:
// GET /api/activity. With a saved History (history.js), agent calls are also
// kept on disk, and the feed starts with the newest of them after a restart.
// Each log in `logs` (activityLog.js) also gets every entry it matches, such
// as the Rojo sync log; the problems store (features/problems) keeps the events marked `serious`.
import { Decision } from '../rules/decision.js';
import { DATA_LOGS_ACTIVITY_ENTRIES } from '../constants/data.js';

/**
 * @typedef {import('../rules/registry.js').Registry} Registry
 * @typedef {import('../rules/decision.js').DecisionInit} DecisionInit
 * @typedef {{kind: 'event', at: string, type: string, message: string, machine?: string, [k: string]: *}} EventEntry
 * @typedef {{kind: 'decision'} & Record<string, *>} DecisionEntry
 */

export class Activity {
  /**
   * @param {Registry} rules
   * @param {{history?: import('./history.js').CallHistory|null, logs?: {record: (entry: Record<string, *>) => void}[]}} [o]
   */
  constructor(rules, { history = null, logs = [] } = {}) {
    this.rules = rules;
    this.history = history;
    this.logs = logs;
    /** @type {(EventEntry|DecisionEntry)[]} */
    this.entries = history ? /** @type {EventEntry[]} */ (history.list().slice(-DATA_LOGS_ACTIVITY_ENTRIES)) : [];
    /** Monotonic revision incremented on every recorded entry, so readers can skip unchanged rebuilds. */
    this.version = 0;
  }

  /**
   * Makes a Decision (which checks its rule or constant exists) and records it.
   * @param {DecisionInit} init @returns {Decision}
   */
  decide(init) {
    const d = new Decision(this.rules, init);
    this.#push({ kind: 'decision', ...d });
    return d;
  }

  /**
   * serious: the user has to know (PROBLEMS_SERIOUS): what kind of failure, an id for this one (told once), and what to
   * say when not the message. @param {{type: string, message: string, machine?: string, serious?: {kind: string, id: string, detail?: string}, [k: string]: *}} e
   */
  event(e) {
    this.#push({ kind: 'event', at: new Date().toISOString(), ...e });
  }

  /** @returns {(EventEntry|DecisionEntry)[]} */
  list() {
    return [...this.entries];
  }

  /** Agent calls for History, oldest first: the saved History when there is one (it keeps more than the feed). @returns {EventEntry[]} */
  calls() {
    if (this.history) return /** @type {EventEntry[]} */ (this.history.list());
    return /** @type {EventEntry[]} */ (this.entries.filter((e) => e.kind === 'event' && e.type === 'call'));
  }

  /** @param {EventEntry|DecisionEntry} entry */
  #push(entry) {
    this.entries.push(entry);
    this.version++;
    this.history?.record(entry);
    for (const log of this.logs) log.record(entry);
    const keep = DATA_LOGS_ACTIVITY_ENTRIES;
    if (this.entries.length > keep) this.entries.splice(0, this.entries.length - keep);
  }
}
