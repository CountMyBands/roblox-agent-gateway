// @ts-check
// Serious failures (PROBLEMS_SERIOUS) in the app: which errors are one, and which the user was already notified of.
import { PROBLEMS_OUT_OF_MEMORY_PATTERN } from '../src/constants/app.js';
import { isJsonObject, readStore, writeFileAtomic } from '../src/core/files.js';

const OUT_OF_MEMORY = new RegExp(PROBLEMS_OUT_OF_MEMORY_PATTERN, 'i');

/** Whether an error says memory ran out: its own words, not its stack (a function's name may hold them). @param {*} e */
export const ranOutOfMemory = (e) => OUT_OF_MEMORY.test([e?.name, e?.message ?? e, e?.code].join(' '));

/**
 * The failures this app notified of, kept in its data folder (PROBLEMS_TOLD_FILE), so each is told once and not again at
 * the next start.
 * @param {{file: string, quietFirst: boolean, log: (line: string) => void}} o  quietFirst: with no file yet, what is
 *   there already is not news (a machine that just joined a hub)
 */
export function createToldFailures({ file, quietFirst, log }) {
  /** @type {Set<string>|null} */
  let told = null;
  let writable = true;
  return {
    /** The ones not told yet, which are told from now on. @template {{id: string}} T @param {T[]} failures @returns {T[]} */
    news(failures) {
      if (!told) {
        const { data, error } = readStore(file, (d) => isJsonObject(d) && Array.isArray(d.told));
        if (error) { writable = false; log(error.message); }
        told = new Set(data?.told ?? (quietFirst && !error ? failures.map((f) => f.id) : []));
        if (!data) save(told);
      }
      const before = told;
      const fresh = failures.filter((f) => !before.has(f.id));
      // Only what is still listed: the hub never lists one again once it was cleared.
      if (fresh.length) { told = new Set(failures.map((f) => f.id)); save(told); }
      return fresh;
    },
  };

  /** @param {Set<string>} ids */
  function save(ids) {
    if (!writable) return;
    try { writeFileAtomic(file, JSON.stringify({ told: [...ids] }, null, 2)); } catch (e) { log(`could not note which failures were told: ${/** @type {Error} */ (e).message}`); }
  }
}
