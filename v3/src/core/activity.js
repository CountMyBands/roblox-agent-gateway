// @ts-check
// The in-memory activity feed: every Decision the gateway makes (each naming
// its rule or constant), plus plain events such as a machine connecting.
// Newest last, trimmed to DATA_LOGS_ACTIVITY_ENTRIES. Read-only from outside:
// GET /api/activity.
import { Decision } from '../rules/decision.js';
import { DATA_LOGS_ACTIVITY_ENTRIES } from '../constants/data.js';

/**
 * @typedef {import('../rules/registry.js').Registry} Registry
 * @typedef {import('../rules/decision.js').DecisionInit} DecisionInit
 * @typedef {{kind: 'event', at: string, type: string, message: string, machine?: string, [k: string]: *}} EventEntry
 * @typedef {{kind: 'decision'} & Record<string, *>} DecisionEntry
 */

export class Activity {
  /** @param {Registry} rules */
  constructor(rules) {
    this.rules = rules;
    /** @type {(EventEntry|DecisionEntry)[]} */
    this.entries = [];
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

  /** @param {{type: string, message: string, machine?: string, [k: string]: *}} e */
  event(e) {
    this.#push({ kind: 'event', at: new Date().toISOString(), ...e });
  }

  /** @returns {(EventEntry|DecisionEntry)[]} */
  list() {
    return [...this.entries];
  }

  /** @param {EventEntry|DecisionEntry} entry */
  #push(entry) {
    this.entries.push(entry);
    const keep = DATA_LOGS_ACTIVITY_ENTRIES;
    if (this.entries.length > keep) this.entries.splice(0, this.entries.length - keep);
  }
}
