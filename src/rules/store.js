// @ts-check
// The user's rule values on disk: one versioned JSON file plus an append-only
// history of every change (old → new, who, when), so any change can be seen
// and reverted. Migrations are ordered, run once, back the file up first and
// are recorded in the file itself. Nothing is migrated silently. A file older
// than OLDEST_MIGRATED_SCHEMA is not migrated: it is backed up and the store
// starts fresh, every setting at its default, and says so (the user, 2026-12-08).
//
// Only rules take values. A rules.json naming an id the catalog does not
// declare fails to load, so a release that turns a rule into a constant
// (src/constants/) must add a migration below that removes its stored values.
import fs from 'node:fs';
import path from 'node:path';
import { constant } from '../constants/index.js';
import { ROJO_LINKS_RENAMED } from '../constants/rojo.js';
import { writeFileAtomic } from '../core/files.js';
import { createLineLog } from '../core/lineLog.js';

export const SCHEMA_VERSION = 17;

/**
 * @typedef {import('./registry.js').Values} Values
 * @typedef {object} RulesFile
 * @property {number} schemaVersion
 * @property {Values} values
 * @property {{from: number, to: number, at: string, backup: string, fresh?: boolean}[]} migrations  fresh: started over from a file too old to migrate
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

/** The oldest schema this app migrates; an older rules.json starts fresh (backed up first). */
export const OLDEST_MIGRATED_SCHEMA = 8;

/**
 * Every saved rojo.links.allowed list (in every scope) with its renamed links under their new names
 * (ROJO_LINKS_RENAMED: 'sshTunnel' is 'appTunnel'), each once.
 * @param {any} f @returns {any}
 */
function renameRojoLinks(f) {
  const rename = (/** @type {*} */ list) => (Array.isArray(list)
    ? [...new Set(list.map((l) => (typeof l === 'string' && Object.hasOwn(ROJO_LINKS_RENAMED, l) ? ROJO_LINKS_RENAMED[/** @type {keyof typeof ROJO_LINKS_RENAMED} */ (l)] : l)))]
    : list);
  const values = f.values ?? {};
  const global = values.global && 'rojo.links.allowed' in values.global ? { ...values.global, 'rojo.links.allowed': rename(values.global['rojo.links.allowed']) } : values.global;
  /** @param {Record<string, Record<string, *>>|undefined} scoped */
  const each = (scoped) => (scoped ? Object.fromEntries(Object.entries(scoped).map(([id, v]) => [id, v && 'rojo.links.allowed' in v ? { ...v, 'rojo.links.allowed': rename(v['rojo.links.allowed']) } : v])) : scoped);
  return { ...f, values: { ...values, ...(global ? { global } : {}), ...(values.machines ? { machines: each(values.machines) } : {}), ...(values.places ? { places: each(values.places) } : {}) } };
}

/** Every stored value of one rule removed, at every scope. @param {any} f @param {string} id */
function dropRule(f, id) {
  const values = structuredClone(f.values ?? {});
  if (values.global) delete values.global[id];
  for (const map of [values.machines, values.places]) for (const own of Object.values(map ?? {})) delete own[id];
  return { ...f, values };
}

/**
 * Every machine's saved playtests.allowed ("Playtests here") as its Mode (machines.mode): on became Playtest, off
 * Developer (the user 2026-12-19: modes replace the switch). A machine with nothing saved keeps its default (the hub's
 * is Both, the rest Developer). A Mode saved already wins. @param {any} f
 */
function playtestsAllowedToMode(f) {
  const values = structuredClone(f.values ?? {});
  for (const own of Object.values(values.machines ?? {})) {
    if (!own || !Object.hasOwn(own, 'playtests.allowed')) continue;
    if (!Object.hasOwn(own, 'machines.mode') && typeof own['playtests.allowed'] === 'boolean') own['machines.mode'] = own['playtests.allowed'] ? 'playtest' : 'developer';
    delete own['playtests.allowed'];
  }
  if (values.global) delete values.global['playtests.allowed'];
  return { ...f, values, schemaVersion: 13 };
}

/**
 * Notifications are each app's own (the user 2026-12-30): a saved app.notify.* value for every machine goes to each machine
 * the file knows that has none of its own, and is gone as a value for all. @param {any} f
 */
function notifyPerApp(f) {
  const values = structuredClone(f.values ?? {});
  for (const id of Object.keys(values.global ?? {}).filter((x) => x.startsWith('app.notify.'))) {
    for (const own of Object.values(values.machines ?? {})) if (own && !Object.hasOwn(own, id)) own[id] = values.global[id];
    delete values.global[id];
  }
  return { ...f, values, schemaVersion: 14 };
}

/**
 * open_place no longer follows the Mode but "Agents may open places here" (studio.launch.agentsMayOpen, the user
 * 2027-01-01). With several machines it starts on where playtests go (Playtest, Both) and off on the PCs people work on:
 * the hub and the machines in Developer. Where no other machine takes playtests, those in Developer keep taking agents'
 * places, and with every other machine Off the hub does, so agents always have a machine. A machine whose Mode kept
 * agents' places out takes them now, so it starts with every place that is closed to agents on any machine.
 * @param {any} f
 */
function agentsMayOpenPerMachine(f) {
  const values = structuredClone(f.values ?? {});
  const machines = /** @type {Record<string, Record<string, *>>} */ (values.machines ?? {});
  const hub = values.global?.['machines.hub'];
  const CLOSED = 'studio.launch.placesAgentsCantOpen';
  const closed = [...new Set(Object.values(machines).flatMap((own) => own?.[CLOSED] ?? []))];
  for (const own of Object.values(machines)) if (own?.['machines.mode'] === 'playtest' && closed.length) own[CLOSED] = [...closed];
  const others = Object.keys(machines).filter((id) => id !== hub);
  const inMode = (/** @type {string[]} */ ...modes) => others.filter((id) => modes.includes(machines[id]?.['machines.mode'] ?? 'developer'));
  const tests = inMode('playtest', 'both');
  const takes = tests.length ? tests : inMode('developer');
  if (hub && takes.length) for (const id of [hub, ...inMode('developer')]) if (!takes.includes(id)) machines[id] = { ...machines[id], 'studio.launch.agentsMayOpen': false };
  return { ...f, values: { ...values, ...(Object.keys(machines).length ? { machines } : {}) }, schemaVersion: 16 };
}

/** Ordered migrations: index n upgrades schemaVersion OLDEST_MIGRATED_SCHEMA + n by one. */
/** @type {((f: any) => any)[]} */
const MIGRATIONS = [
  // 8 -> 9: playtests.queue.idleTurnMinutes is gone; an unused Play turn ends after testCopies.idleCloseMinutes
  // (the user 2026-12-10). Its old value is dropped, not carried over: no alias.
  (f) => ({ ...dropRule(f, 'playtests.queue.idleTurnMinutes'), schemaVersion: 9 }),
  // 9 → 10: rojo.links.allowed's 'sshTunnel' is 'appTunnel' (every machine is reached through its app: MACHINES_APP_LINK_ONLY).
  renameRojoLinks,
  // 10 -> 11: playtests.scripted.keepWarmMinutes is gone: every run gets a fresh copy, used once, and no copy is kept
  // or handed on (the user, 2026-12-11). Its old value is dropped, not carried over.
  (f) => ({ ...dropRule(f, 'playtests.scripted.keepWarmMinutes'), schemaVersion: 11 }),
  // 11 -> 12: uploads.publish.placesAgentsCanPublish is gone with publish_place (the user 2026-12-14: "FORGET
  // PUBLISHING"). Its old value is dropped, not carried over.
  (f) => ({ ...dropRule(f, 'uploads.publish.placesAgentsCanPublish'), schemaVersion: 12 }),
  // 12 -> 13: playtests.allowed ("Playtests here") became each machine's Mode, machines.mode (the user 2026-12-19).
  playtestsAllowedToMode,
  // 13 -> 14: app.notify.* has no value for every machine any more, only each app's own (the user 2026-12-30).
  notifyPerApp,
  // 14 -> 15: testCopies.keepStudioOpen is gone (prewarming removed: the user 2026-12-30). Its old value is dropped, not carried over.
  (f) => ({ ...dropRule(f, 'testCopies.keepStudioOpen'), schemaVersion: 15 }),
  // 15 -> 16: agents' open_place follows "Agents may open places here", no longer the Mode (the user 2027-01-01).
  agentsMayOpenPerMachine,
  // 16 -> 17: devices.canReadOtherFiles is gone: reading needs no permission, and devices.files.noReading names what is off (the user 2027-01-01).
  (f) => ({ ...dropRule(f, 'devices.canReadOtherFiles'), schemaVersion: 17 }),
];

export class RuleStore {
  /** rules-history.jsonl's writer @type {ReturnType<typeof createLineLog>} */
  #historyLog;

  /**
   * @param {string} dir   data folder; the store owns rules.json and rules-history.jsonl in it
   * @param {import('./registry.js').Registry} registry
   * @param {{log?: (line: string) => void}} [o]  log: where a fresh start is told (the app's log; default the console)
   */
  constructor(dir, registry, { log = (line) => console.warn(line) } = {}) {
    this.file = path.join(dir, 'rules.json');
    this.historyFile = path.join(dir, 'rules-history.jsonl');
    this.registry = registry;
    this.log = log;
    fs.mkdirSync(dir, { recursive: true });
    // Never capped (an id is a line number, so the file only grows); sync, so set()'s id is read back from disk at once.
    this.#historyLog = createLineLog(this.historyFile, { sync: true });
    this.data = this.#load();
    registry.useValues(this.data.values);
  }

  /** @returns {RulesFile} */
  #load() {
    let f;
    try { f = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error)?.code !== 'ENOENT') throw error;
      return { schemaVersion: SCHEMA_VERSION, values: {}, migrations: [] };
    }
    const start = Number.isInteger(f.schemaVersion) ? f.schemaVersion : 0;
    if (start > SCHEMA_VERSION) throw new Error(`rules.json is schema ${start}, newer than this app (${SCHEMA_VERSION}). Update the app, or restore a backup.`);
    if (start < OLDEST_MIGRATED_SCHEMA) return this.#startFresh(start);
    if (start < SCHEMA_VERSION) {
      const backup = `${this.file}.v${start}.bak`;
      fs.copyFileSync(this.file, backup);
      for (let v = start; v < SCHEMA_VERSION; v++) {
        f = MIGRATIONS[v - OLDEST_MIGRATED_SCHEMA](f);
        f.schemaVersion = v + 1;
        f.migrations = [...(Array.isArray(f.migrations) ? f.migrations : []), { from: v, to: v + 1, at: new Date().toISOString(), backup }];
      }
      this.#write(f);
    }
    return f;
  }

  /**
   * A rules.json older than OLDEST_MIGRATED_SCHEMA: backed up beside itself, then replaced by a fresh one (every
   * setting at its default) that records the start-over; the log says where the old file is. The history stays.
   * @param {number} start its schemaVersion @returns {RulesFile}
   */
  #startFresh(start) {
    const backup = `${this.file}.v${start}.bak`;
    fs.copyFileSync(this.file, backup);
    /** @type {RulesFile} */
    const f = { schemaVersion: SCHEMA_VERSION, values: {}, migrations: [{ from: start, to: SCHEMA_VERSION, at: new Date().toISOString(), backup, fresh: true }] };
    this.#write(f);
    this.log(`rules.json was schema ${start}, older than this app migrates (${OLDEST_MIGRATED_SCHEMA}): started fresh with every setting at its default; the old file is at ${backup}`);
    return f;
  }

  /** @param {RulesFile} f */
  #write(f) {
    writeFileAtomic(this.file, JSON.stringify(f, null, 2) + '\n');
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
    if (scope === 'machine' && target && next.machines && !Object.keys(bucket).length) delete next.machines[target];
    this.registry.validateValues(next);
    const saved = { ...this.data, values: next };
    this.#write(saved);
    this.data = saved;
    this.registry.useValues(next);
    /** @type {Change} */
    const change = { rule, scope, ...(target ? { target } : {}), ...(from !== undefined ? { from } : {}), ...(value !== undefined ? { to: value } : {}), by, ...(lock ? { unlocked: lock.ref } : {}), ...(reverts ? { reverts } : {}), at: new Date().toISOString() };
    this.#historyLog.append(change); // sync: on disk before history() counts it for the id below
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

  /** The value stored now in one layer (undefined: none). @param {{rule: string, scope: string, target?: string}} c */
  stored({ rule, scope, target }) {
    const { global: all, machines, places } = this.data.values;
    return (scope === 'global' ? all : (scope === 'machine' ? machines : places)?.[String(target)])?.[rule];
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
