// @ts-check
// The problems Activity's Problems list shows, kept in <data>/problems.json (PROBLEMS_FILE) across restarts: what agents
// report, and the serious failures the user is notified of (record: every Activity event marked `serious`).
// An unreadable file is never overwritten: a change then throws what readStore said.
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PROBLEMS_FAILURES_KEPT, PROBLEMS_FILE, PROBLEMS_REPORTS_KEPT, PROBLEMS_SERIOUS, PROBLEMS_TEXT_CHARS } from '../../constants/app.js';
import { readStore, writeFileAtomic } from '../../core/files.js';
import { redactTokens } from '../../core/text.js';

/**
 * @typedef {{id: string, text: string, tool?: string, machine?: string, studio?: string, client?: string, via?: string,
 *   gateway: string, app?: string, at: string, lastAt: string, count: number}} Report
 *   client, via: who reported it last and the paired device they were on; gateway, app: the gateway's version and that of
 *   the machine's app, as of the last report
 * @typedef {{id: string, kind: keyof typeof PROBLEMS_SERIOUS, machine?: string, detail: string, at: string, cleared?: true}} Failure
 *   no machine: the hub; cleared: off the list, kept so the same failure is not told again at the next start
 */

/** One text as it is kept: secrets cut out, then its length. @param {*} text */
const kept = (text) => redactTokens(String(text ?? '')).trim().slice(0, PROBLEMS_TEXT_CHARS);

/** The same problem: the same words (not their case or spacing) about the same tool and machine. @param {{text: string, tool?: string, machine?: string}} r */
const sameKey = (r) => JSON.stringify([r.text.toLowerCase().replace(/\s+/g, ' '), r.tool ?? '', r.machine ?? '']);

/** @param {{dataDir?: string|null, now?: () => number}} o  no dataDir: kept in memory only */
export function createProblemStore({ dataDir = null, now = Date.now }) {
  const file = dataDir ? path.join(dataDir, PROBLEMS_FILE) : null;
  const loaded = file ? readStore(file, (d) => Array.isArray(d.reports) && Array.isArray(d.failures)) : { data: null, error: null };
  /** @type {{reports: Report[], failures: Failure[]}} */
  let data = { reports: loaded.data?.reports ?? [], failures: loaded.data?.failures ?? [] };

  /** Writes the new state, then takes it: a write that fails changes nothing. @param {typeof data} next */
  function save(next) {
    if (loaded.error) throw loaded.error;
    if (file) writeFileAtomic(file, JSON.stringify(next, null, 2));
    data = next;
  }

  return {
    /** Why the file could not be read, or null. */
    error: loaded.error,
    /** The reports, the newest first. @returns {Report[]} */
    reports: () => [...data.reports].sort((a, b) => b.lastAt.localeCompare(a.lastAt)),
    /** Keeps a report; the same problem again adds to its count. @param {Omit<Report, 'id'|'at'|'lastAt'|'count'>} given @returns {Report} */
    report(given) {
      const said = { ...given, text: kept(given.text), ...(given.tool ? { tool: kept(given.tool) } : {}) };
      const before = data.reports.find((r) => sameKey(r) === sameKey(said));
      const lastAt = new Date(now()).toISOString();
      const report = { ...said, id: before?.id ?? randomUUID(), at: before?.at ?? lastAt, lastAt, count: (before?.count ?? 0) + 1 };
      save({ ...data, reports: [...data.reports.filter((r) => r !== before), report].slice(-PROBLEMS_REPORTS_KEPT) });
      return report;
    },
    /** The serious failures not cleared, the newest first. @returns {Failure[]} */
    failures: () => data.failures.filter((f) => !f.cleared).reverse(),
    /**
     * An Activity entry (activity.js logs): one marked `serious` is kept, once per kind, machine and id. Never throws: with
     * a file that can't be written it is kept until the gateway stops, so it is still told. @param {Record<string, *>} entry
     */
    record(entry) {
      const { kind, id: which, detail } = entry.serious ?? {};
      if (!Object.hasOwn(PROBLEMS_SERIOUS, kind ?? '')) return;
      const id = [kind, entry.machine ?? '', String(which).slice(0, PROBLEMS_TEXT_CHARS)].join(':');
      if (data.failures.some((f) => f.id === id)) return;
      const failure = { id, kind, ...(entry.machine ? { machine: entry.machine } : {}), detail: kept(detail ?? entry.message), at: new Date(now()).toISOString() };
      const next = { ...data, failures: [...data.failures, failure].slice(-PROBLEMS_FAILURES_KEPT) };
      try { save(next); } catch { data = next; }
    },
    /** Takes a problem off the list; one already gone is fine (another window cleared it). @param {string} id */
    clear(id) {
      save({ reports: data.reports.filter((r) => r.id !== id), failures: data.failures.map((f) => (f.id === id ? { ...f, cleared: /** @type {const} */ (true) } : f)) });
    },
  };
}

/** @typedef {ReturnType<typeof createProblemStore>} ProblemStore */
