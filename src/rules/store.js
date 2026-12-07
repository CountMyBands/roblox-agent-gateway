// @ts-check
// The user's rule values on disk: one versioned JSON file plus an append-only
// history of every change (old → new, who, when), so any change can be seen
// and reverted. Migrations are ordered, run once, back the file up first and
// are recorded in the file itself. Nothing is migrated silently.
//
// Only rules take values. A rules.json naming an id the catalog does not
// declare fails to load, so a release that turns a rule into a constant
// (src/constants/) must add a migration below that removes its stored values.
import fs from 'node:fs';
import { TOOLS_OFF_BY_DEFAULT } from '../constants/tools.js';
import path from 'node:path';
import { constant } from '../constants/index.js';

export const SCHEMA_VERSION = 8;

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
 * @property {string} [unlocked] the lock the caller passed with unlock: true, as 'area.NAME' (e.g. machines.MACHINES_HUB_LOCKED)
 * @property {string} [reverts] the id of the change this one undid (revert())
 * @property {string} [id]      its line number in rules-history.jsonl, as history() and set() return it (not stored)
 * @property {string} at
 */

/**
 * A change to a locked rule without unlock. Names the lock (a constant, so it
 * can't be turned off) and says what it guards (the lock's NAME_TEXT), so the
 * caller can explain it.
 */
export class RuleLocked extends Error {
  /** @param {import('./define.js').RuleDef} def @param {{ref: string, text?: string}} lock */
  constructor(def, lock) {
    super(`${def.title} (${def.id}) is locked (fixed in code: ${lock.ref}). ${lock.text ? `${lock.text} ` : ''}Change it with unlock: true once the user confirms the warning.`);
    this.name = 'RuleLocked';
    this.rule = def.id;
    this.lock = lock.ref;
  }
}

/**
 * Rules retired because a tool switch already does their job (the user, 2026-12-04: "remove settings
 * that are already other settings"), and that switch's tool: a stored "off" becomes the tool turned
 * off (tools.disabled) at the same scope, so nothing behaves differently. Schema 2 retired the
 * first two; schema 3 machines.allowOpenPlace (the user, 2026-12-04: "Per-machine tool switches take over").
 */
export const RETIRED_TO_TOOL_SWITCH = Object.freeze({
  'playtests.agentPlay': ['start_stop_play'],
  'recordings.allowed': ['video_capture'],
  'machines.allowOpenPlace': ['open_place', 'open_test_copy'],
});

/**
 * Moves retired rules' values onto tools.disabled in one scope's map (global, or one machine's).
 * A machine's list adds to the global one (router.toolsOff), so a machine with no list of its own gets just the tools.
 * @param {Record<string, *>|undefined} map @param {string[]} ids the RETIRED_TO_TOOL_SWITCH ids this step retires
 */
function retireToToolSwitch(map, ids) {
  if (!map) return;
  for (const id of ids) {
    if (!(id in map)) continue;
    if (map[id] === false) {
      const off = Array.isArray(map['tools.disabled']) ? map['tools.disabled'] : [];
      map['tools.disabled'] = [...new Set([...off, ...RETIRED_TO_TOOL_SWITCH[/** @type {keyof RETIRED_TO_TOOL_SWITCH} */ (id)]])].sort();
    }
    delete map[id];
  }
}

/** One migration step that retires `ids` onto their tool switches in every scope. @param {number} to @param {string[]} ids */
const retiring = (to, ids) => (/** @type {any} */ f) => {
  const values = f.values ?? {};
  retireToToolSwitch(values.global, ids);
  for (const map of Object.values(values.machines ?? {})) retireToToolSwitch(map, ids);
  for (const map of Object.values(values.places ?? {})) retireToToolSwitch(map, ids);
  return { ...f, schemaVersion: to, values };
};

/** Ordered migrations: index n upgrades schemaVersion n to n+1. */
/** @type {((f: any) => any)[]} */
/**
 * Schema 5: the three approval rules split into one "goes up on its own"
 * switch per asset type (catalog/uploads.js UPLOAD_TYPES). Each old value
 * carries to every type it covered; invert: the old rule said "wait", the
 * new one says "goes up".
 */
export const SPLIT_TO_UPLOAD_TYPES = Object.freeze({
  'uploads.autoDecide.approveClear': { to: ['uploads.autoUpload.images', 'uploads.autoUpload.icons'], invert: false },
  'uploads.autoDecide.approveWithoutImages': { to: ['uploads.autoUpload.audio', 'uploads.autoUpload.video', 'uploads.autoUpload.meshes', 'uploads.autoUpload.models', 'uploads.autoUpload.passEdits'], invert: false },
  'uploads.animations.requireApproval': { to: ['uploads.autoUpload.animations'], invert: true },
});

/**
 * Schema 8: "Scripted test copies at once" (playtests.scriptedCopies, default 3) merged into "Test copies at once"
 * (testCopies.maxPerMachine), one cap for every copy on a machine (the user, 2026-12-07: "merge them into one"). Where either
 * was set, the machine keeps the smaller of the two as they applied (an empty "Test copies at once" was no limit, an
 * unset scripted cap was 3), within the rule's 1 to 12: a Mac set to 4 copies with no scripted cap ends at 3.
 */
export const MERGED_SCRIPTED_COPIES = Object.freeze({ from: 'playtests.scriptedCopies', to: 'testCopies.maxPerMachine', fromDefault: 3, min: 1, max: 12 });

const MIGRATIONS = [
  // 0 → 1: files written before schemaVersion existed.
  (f) => ({ schemaVersion: 1, values: f.values ?? {}, migrations: f.migrations ?? [] }),
  // 1 → 2: playtests.agentPlay and recordings.allowed retired onto their tool switches (RETIRED_TO_TOOL_SWITCH).
  retiring(2, ['playtests.agentPlay', 'recordings.allowed']),
  // 2 → 3: machines.allowOpenPlace off becomes open_place and open_test_copy off on that machine.
  retiring(3, ['machines.allowOpenPlace']),
  // 3 → 4: playtests.autoPick merged into playtests.allowed ("Playtests here"): where it was off, playtests are off.
  (f) => {
    const values = f.values ?? {};
    for (const map of [values.global, ...Object.values(values.machines ?? {}), ...Object.values(values.places ?? {})]) {
      if (!map || !('playtests.autoPick' in map)) continue;
      if (map['playtests.autoPick'] === false && map['playtests.allowed'] === true) map['playtests.allowed'] = false;
      delete map['playtests.autoPick'];
    }
    return { ...f, schemaVersion: 4, values };
  },
  // 4 → 5: the three approval rules become one per asset type (SPLIT_TO_UPLOAD_TYPES), same behaviour.
  (f) => {
    const values = f.values ?? {};
    for (const map of [values.global, ...Object.values(values.machines ?? {}), ...Object.values(values.places ?? {})]) {
      if (!map) continue;
      for (const [old, { to, invert }] of Object.entries(SPLIT_TO_UPLOAD_TYPES)) {
        if (!(old in map)) continue;
        if (typeof map[old] === 'boolean') for (const id of to) if (!(id in map)) map[id] = invert ? !map[old] : map[old];
        delete map[old];
      }
    }
    return { ...f, schemaVersion: 5, values };
  },
  // 5 → 6: Studio's generate tools and subagent start off (TOOLS_OFF_BY_DEFAULT): a saved global tools.disabled gets them once
  // (with no saved list the new default already has them). Turning one back on afterwards sticks. The short-lived switch
  // tools.studioGenerateBlocked (live 2026-12-06 at 84cd6ab, schema 5) is dropped; where it was turned off, the generate tools stay on
  // (only subagent turns off).
  (f) => {
    const values = f.values ?? {};
    const g = values.global;
    const allowed = g?.['tools.studioGenerateBlocked'] === false;
    for (const map of [values.global, ...Object.values(values.machines ?? {}), ...Object.values(values.places ?? {})]) if (map) delete map['tools.studioGenerateBlocked'];
    if (g && allowed) g['tools.disabled'] = [...new Set([...(Array.isArray(g['tools.disabled']) ? g['tools.disabled'] : []), 'subagent'])].sort();
    else if (g && Array.isArray(g['tools.disabled'])) g['tools.disabled'] = [...new Set([...g['tools.disabled'], ...TOOLS_OFF_BY_DEFAULT])].sort();
    return { ...f, schemaVersion: 6, values };
  },
  // 6 → 7: "Video uploads without asking" is gone with upload_videos (UPLOADS_VIDEOS_BY_HAND_TEXT, the user 2026-12-06): its value is dropped.
  (f) => {
    const values = f.values ?? {};
    for (const map of [values.global, ...Object.values(values.machines ?? {}), ...Object.values(values.places ?? {})]) if (map) delete map['uploads.autoUpload.video'];
    return { ...f, schemaVersion: 7, values };
  },
  // 7 → 8: playtests.scriptedCopies merged into testCopies.maxPerMachine (MERGED_SCRIPTED_COPIES): the smaller of the two as they applied.
  (f) => {
    const values = f.values ?? {};
    const { from, to, fromDefault, min, max } = MERGED_SCRIPTED_COPIES;
    for (const [scope, map] of [['global', values.global], ...Object.values(values.machines ?? {}).map((m) => ['machine', m]), ...Object.values(values.places ?? {}).map((m) => ['place', m])]) {
      if (!map || !(from in map || to in map)) continue;
      // Only a machine's values count: neither rule ever applied globally or to a place.
      if (scope === 'machine') {
        const capped = typeof map[to] === 'number' ? map[to] : Infinity;
        const scripted = typeof map[from] === 'number' ? map[from] : fromDefault;
        map[to] = Math.max(min, Math.min(max, capped, scripted));
      } else delete map[to];
      delete map[from];
    }
    return { ...f, schemaVersion: 8, values };
  },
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
   * A rule with lockedBy changes only with unlock: true while its lock
   * constant is true (the dashboard passes it after its warning dialog, e.g.
   * Change hub…); the history records it.
   * @param {{rule: string, scope?: 'global'|'machine'|'place', target?: string, value?: *, by: string, unlock?: boolean, reverts?: string}} c
   *   reverts: the id of the change this one undoes (revert() passes it), recorded with it
   * @returns {Change}
   */
  set({ rule, scope = 'global', target, value, by, unlock = false, reverts }) {
    if (scope !== 'global' && !target) throw new Error(`a ${scope} value needs a ${scope} name`);
    const def = this.registry.def(rule);
    const lock = def.lockedBy && constant(def.lockedBy).value === true ? constant(def.lockedBy) : null;
    if (lock && !unlock) throw new RuleLocked(def, lock);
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
    const change = { rule, scope, ...(target ? { target } : {}), ...(from !== undefined ? { from } : {}), ...(value !== undefined ? { to: value } : {}), by, ...(lock ? { unlocked: lock.ref } : {}), ...(reverts ? { reverts } : {}), at: new Date().toISOString() };
    fs.appendFileSync(this.historyFile, JSON.stringify(change) + '\n', 'utf8');
    return { id: String(this.history().length), ...change };
  }

  /**
   * Every recorded change, newest last. Each has an id: its line number in
   * rules-history.jsonl (append-only, so an id never moves).
   * @returns {(Change & {id: string})[]}
   */
  history() {
    if (!fs.existsSync(this.historyFile)) return [];
    return fs.readFileSync(this.historyFile, 'utf8').split('\n').filter(Boolean).map((l, i) => ({ id: String(i + 1), ...JSON.parse(l) }));
  }

  /** One recorded change by its id, or null. @param {string} id */
  change(id) {
    return this.history().find((c) => c.id === String(id)) ?? null;
  }

  /**
   * Undo one recorded change by writing its old value back (itself recorded,
   * with reverts: its id). Reverting a locked rule needs unlock too.
   * @param {Change & {id?: string}} c @param {string} by @param {{unlock?: boolean}} [o]
   */
  revert(c, by, { unlock = false } = {}) {
    return this.set({ rule: c.rule, scope: c.scope, target: c.target, value: c.from, by, unlock, ...(c.id ? { reverts: c.id } : {}) });
  }
}
