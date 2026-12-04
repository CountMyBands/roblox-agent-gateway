// @ts-check
// The user's rule values on disk: one versioned JSON file plus an append-only
// history of every change (old → new, who, when), so any change can be seen
// and reverted. Migrations are ordered, run once, back the file up first and
// are recorded in the file itself. Nothing is migrated silently.
import fs from 'node:fs';
import path from 'node:path';

export const SCHEMA_VERSION = 1;

/**
 * @typedef {import('./registry.js').Values} Values
 * @typedef {object} RulesFile
 * @property {number} schemaVersion
 * @property {Values} values
 * @property {{from: number, to: number, at: string, backup: string}[]} migrations
 *
 * @typedef {object} Change
 * @property {string} rule
 * @property {'global'|'machine'|'place'} scope
 * @property {string} [target]  machine or place id for scoped values
 * @property {*} [from]         previous value (absent = was unset)
 * @property {*} [to]           new value (absent = reset to the layer below)
 * @property {string} by        'dashboard', 'import', 'cli', ...
 * @property {string} at
 */

/** Ordered migrations: index n upgrades schemaVersion n to n+1. */
/** @type {((f: any) => any)[]} */
const MIGRATIONS = [
  // 0 → 1: files written before schemaVersion existed.
  (f) => ({ schemaVersion: 1, values: f.values ?? {}, migrations: f.migrations ?? [] }),
];

export class RuleStore {
  /**
   * @param {string} dir   data folder; the store owns rules.json and rules-history.jsonl in it
   * @param {import('./registry.js').Registry} registry
   */
  constructor(dir, registry) {
    this.file = path.join(dir, 'rules.json');
    this.historyFile = path.join(dir, 'rules-history.jsonl');
    this.registry = registry;
    fs.mkdirSync(dir, { recursive: true });
    this.data = this.#load();
    registry.useValues(this.data.values);
  }

  /** @returns {RulesFile} */
  #load() {
    if (!fs.existsSync(this.file)) return { schemaVersion: SCHEMA_VERSION, values: {}, migrations: [] };
    let f = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    const start = Number.isInteger(f.schemaVersion) ? f.schemaVersion : 0;
    if (start > SCHEMA_VERSION) throw new Error(`rules.json is schema ${start}, newer than this app (${SCHEMA_VERSION}). Update the app, or restore a backup.`);
    if (start < SCHEMA_VERSION) {
      const backup = `${this.file}.v${start}.bak`;
      fs.copyFileSync(this.file, backup);
      for (let v = start; v < SCHEMA_VERSION; v++) {
        f = MIGRATIONS[v](f);
        f.migrations.push({ from: v, to: v + 1, at: new Date().toISOString(), backup });
      }
      this.#write(f);
    }
    return f;
  }

  /** @param {RulesFile} f */
  #write(f) {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(f, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, this.file);
  }

  /**
   * Sets (or, with value undefined, clears) one value and records the change.
   * The registry validates it first, so a bad value never reaches disk.
   * @param {{rule: string, scope?: 'global'|'machine'|'place', target?: string, value?: *, by: string}} c
   * @returns {Change}
   */
  set({ rule, scope = 'global', target, value, by }) {
    if (scope !== 'global' && !target) throw new Error(`a ${scope} value needs a ${scope} name`);
    const next = structuredClone(this.data.values);
    const bucket = scope === 'global'
      ? (next.global ??= {})
      : ((scope === 'machine' ? (next.machines ??= {}) : (next.places ??= {}))[/** @type {string} */ (target)] ??= {});
    const from = bucket[rule];
    if (value === undefined) delete bucket[rule]; else bucket[rule] = value;
    this.registry.useValues(next); // throws on an unknown rule, a bad value or a disallowed scope
    this.data = { ...this.data, values: next };
    this.#write(this.data);
    /** @type {Change} */
    const change = { rule, scope, ...(target ? { target } : {}), ...(from !== undefined ? { from } : {}), ...(value !== undefined ? { to: value } : {}), by, at: new Date().toISOString() };
    fs.appendFileSync(this.historyFile, JSON.stringify(change) + '\n', 'utf8');
    return change;
  }

  /** @returns {Change[]} newest last */
  history() {
    if (!fs.existsSync(this.historyFile)) return [];
    return fs.readFileSync(this.historyFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  }

  /** Undo one recorded change by writing its old value back (itself recorded). @param {Change} c @param {string} by */
  revert(c, by) {
    return this.set({ rule: c.rule, scope: c.scope, target: c.target, value: c.from, by });
  }
}
