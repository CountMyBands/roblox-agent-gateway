// @ts-check
// Renaming machines' ids (MACHINES_ID_FROM_NAME, MACHINES_RENAME_AT_START).
// A machine's id follows its name (machines.label) in lower snake_case, or the
// id set for it (machines.id). Changing either only records the wish: the id
// itself changes when the gateway next starts, before anything runs, so no
// playtest, copy, sync or queued run is cut. Then one migration moves
// everything keyed by the old id to the new one:
//
//   machines.json      the machine's id; the old one goes to its formerIds, so
//                      a call naming it is refused with the new id
//                      (MACHINES_OLD_ID_REFUSED)
//   rules.json         values.machines.<id>, machines.hub, and every value of
//                      a rule whose type is a list of machines (playtests.order)
//   rules-history      a change's target (scope machine), and from/to of the
//                      same rules as above
//   every other .json / .jsonl in the data folder, its uploads/ and logs/
//                      (history, launches, sign-in, Studio MCP, test copies,
//                      playtest runs, Rojo leases and plugin installs, upload
//                      requests, the Rojo sync log …): only machine fields
//                      move — a key under "machines", a string field whose name
//                      ends in "machine" (machine, holderMachine …) or is
//                      host/hub, a list under a "…machines" key, and a whole
//                      string "<old>:<studio id>" (a target_studio_id)
//                      anywhere. Never any other string: 'agent' is also who
//                      asked for a Rojo sync or an upload.
//   v2's client.json   its `device` (MACHINES_RENAME_CLIENT_FILES)
//   the secret store   device tokens (DEVICES_TOKEN_SECRET_PREFIX) and Studio
//                      plugin secrets (ROJO_PLUGIN_SECRET_PREFIX), whose names
//                      carry the machine
//
// Each file it changes is first copied to machine-renames/<time>/files/
// (MACHINES_RENAME_BACKUP_FOLDER), with keychain.json/pairing.json (sealed as
// they are), and record.json says what moved. pending.json in that folder is
// the journal: written before the first change and removed after the last,
// so a start interrupted part-way finishes the same renames next time (every
// step is safe to repeat). Undo by hand: quit the app, copy files/ back over
// the data folder, start it again (docs/DEVICES.md, Renaming a machine).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { idFromName, formerIdsOf } from './machineId.js';
import { GROUPS } from '../rules/catalog/index.js';
import {
  MACHINES_ID_TAKEN_TEXT, MACHINES_NAME_PATTERN, MACHINES_RENAME_AT_START, MACHINES_RENAME_BACKUP_FOLDER,
  MACHINES_RENAME_CLIENT_FILES, MACHINES_RENAME_REINSTALLS_PLUGIN,
} from '../constants/machines.js';
import { DATA_MACHINES_FILE } from '../constants/data.js';
import { DEVICES_MAC_PAIRING_FILE, DEVICES_TOKEN_SECRET_PREFIX } from '../constants/devices.js';
import { ROJO_GATEWAY_PLUGIN_UPDATES_FILE, ROJO_PLUGIN_SECRET_PREFIX } from '../constants/rojo.js';

/**
 * The plugin install records (ROJO_GATEWAY_PLUGIN_UPDATES_FILE) without the renamed machines' (MACHINES_RENAME_REINSTALLS_PLUGIN):
 * their installed plugin still carries the old id, so the gateway installs it again with the new one.
 * @param {*} v the file, ids moved @param {Map<string, string>} map
 */
function forgetInstalls(v, map) {
  if (!v?.machines || typeof v.machines !== 'object') return v;
  const gone = new Set([...map.keys(), ...map.values()]);
  if (!Object.keys(v.machines).some((m) => gone.has(m))) return v;
  return { ...v, machines: Object.fromEntries(Object.entries(v.machines).filter(([m]) => !gone.has(m))) };
}
import { fill } from '../core/text.js';

const RULES_FILE = 'rules.json'; // rules/store.js
const RULES_HISTORY_FILE = 'rules-history.jsonl'; // rules/store.js
const SECRETS_FILE = 'keychain.json'; // secrets/os.js: sealed values, copied as they are
const JOURNAL = 'pending.json';
/** Data subfolders whose .json and .jsonl files hold machine ids too. */
const SUBFOLDERS = Object.freeze(['uploads', 'logs']);
/** A whole string that is a target_studio_id: '<machine>:<studio id>'. */
const STUDIO_ID = /^([A-Za-z0-9_-]+):([A-Za-z0-9][\w.-]*)$/; // not-a-rule: the shape of a target_studio_id
/** A string field that names a machine: machine, holderMachine, previousMachine…, host, hub, approvedBy (an upload approved from that machine). */
const MACHINE_FIELD = /machine$|^host$|^hub$|^approvedBy$/i;
/** A list field of machine ids: machines, playtestMachines… */
const MACHINE_LIST_FIELD = /machines$/i;
/** Rules whose value names machines: a list of machines, or the hub. */
const MACHINE_VALUED_RULES = Object.freeze(new Set([
  'machines.hub',
  ...Object.values(GROUPS).flat().filter((r) => r?.type?.kind === 'machines').map((r) => r.id),
]));

/**
 * @typedef {{from: string, to: string}} Move
 * @typedef {{id: string, label?: string, formerIds?: *, [k: string]: *}} MachineLine
 * @typedef {{values?: {global?: Record<string, *>, machines?: Record<string, Record<string, *>>, places?: Record<string, Record<string, *>>}}} RulesData
 */

/**
 * The id a machine should have: its machines.id if set, else from its name (machines.label, else the machines file's
 * label), else the one it has. Both are made with idFromName.
 * @param {MachineLine} m @param {Record<string, *>|undefined} own  the machine's rule values (rules.json values.machines[id])
 */
export function wantedId(m, own) {
  const pinned = typeof own?.['machines.id'] === 'string' ? own['machines.id'].trim() : '';
  const label = typeof own?.['machines.label'] === 'string' && own['machines.label'].trim() ? own['machines.label'] : m.label;
  return idFromName(pinned || label || '') || m.id;
}

/**
 * Whether an id is free for a machine: not another machine's id or its next id (MACHINES_ID_UNIQUE). An old id is free:
 * it stopped working when its machine was renamed (MACHINES_OLD_ID_REFUSED). Case is ignored. Returns the machine that
 * has it, or null.
 * @param {string} id @param {string} self  the machine asking (its own ids are free to it)
 * @param {{id: string, next: string}[]} all @param {number} [_now]
 * @returns {string|null}
 */
export function takenBy(id, self, all, _now) {
  const want = id.toLowerCase();
  for (const o of all) {
    if (o.id === self) continue;
    if (o.id.toLowerCase() === want || o.next.toLowerCase() === want) return o.id;
  }
  return null;
}

/**
 * The renames the next start makes: every machine whose wanted id differs from its id, unless the new id is taken or
 * breaks MACHINES_NAME_PATTERN (skipped, with why).
 * @param {MachineLine[]} machines @param {RulesData} rules @param {number} now
 * @returns {{moves: Move[], skipped: {from: string, to: string, why: string}[]}}
 */
export function plannedRenames(machines, rules, now) {
  const own = rules?.values?.machines ?? {};
  const all = machines.map((m) => ({ id: m.id, next: wantedId(m, own[m.id]), label: own[m.id]?.['machines.label'] || m.label || m.id }));
  const pattern = new RegExp(MACHINES_NAME_PATTERN);
  /** @type {Move[]} */
  const moves = [];
  /** @type {{from: string, to: string, why: string}[]} */
  const skipped = [];
  for (const m of all) {
    if (m.next === m.id) continue;
    if (!pattern.test(m.next)) { skipped.push({ from: m.id, to: m.next, why: `'${m.next}' breaks the machine id pattern` }); continue; }
    // Another machine's id or its own wish: this one keeps its id (two wishing the same: neither moves).
    const other = takenBy(m.next, m.id, all, now);
    if (other) { skipped.push({ from: m.id, to: m.next, why: fill(MACHINES_ID_TAKEN_TEXT, { name: m.label, id: m.next, other }) }); continue; }
    moves.push({ from: m.id, to: m.next });
  }
  return { moves, skipped };
}

/** @param {string} file @returns {*} */
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** Writes a file whole (temp file, then rename), keeping its indentation. @param {string} file @param {string} text */
function writeWhole(file, text) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

/** JSON text in the indentation the file had: two spaces when its second character is a line break. @param {string} before @param {*} data */
const jsonText = (before, data) => (/^[[{]\r?\n/.test(before) ? `${JSON.stringify(data, null, 2)}\n` : JSON.stringify(data));

/**
 * One value with its machine fields moved (see the file header). Returns the same object when nothing moved.
 * @param {*} v @param {Map<string, string>} map old → new @param {string} [key] the field it is under
 * @returns {*}
 */
export function moveIds(v, map, key = '') {
  if (typeof v === 'string') {
    if (MACHINE_FIELD.test(key) && map.has(v)) return map.get(v);
    const m = STUDIO_ID.exec(v);
    return m && map.has(m[1]) ? `${map.get(m[1])}:${m[2]}` : v;
  }
  if (Array.isArray(v)) {
    let changed = false;
    const out = v.map((x) => {
      const y = typeof x === 'string' && MACHINE_LIST_FIELD.test(key) && map.has(x) ? map.get(x) : moveIds(x, map, '');
      if (y !== x) changed = true;
      return y;
    });
    return changed ? out : v;
  }
  if (v && typeof v === 'object') {
    let changed = false;
    /** @type {Record<string, *>} */
    const out = {};
    const keyed = key === 'machines' && !Array.isArray(v);
    for (const [k, x] of Object.entries(v)) {
      const nk = keyed && map.has(k) ? /** @type {string} */ (map.get(k)) : k;
      const y = moveIds(x, map, k);
      if (nk !== k || y !== x) changed = true;
      // A key renamed onto one already there (a half-finished earlier rename): the newer, already-moved one stays.
      if (nk !== k && Object.hasOwn(v, nk)) continue;
      out[nk] = y;
    }
    return changed ? out : v;
  }
  return v;
}

/**
 * rules.json's values with machine ids moved: each machine's own values, machines.hub and machine lists everywhere.
 * @param {*} data @param {Map<string, string>} map @returns {*}
 */
export function moveRuleIds(data, map) {
  const values = data?.values;
  if (!values) return data;
  /** @param {Record<string, *>|undefined} scope */
  const fixScope = (scope) => {
    if (!scope) return scope;
    /** @type {Record<string, *>} */
    const out = { ...scope };
    for (const id of Object.keys(out)) {
      if (!MACHINE_VALUED_RULES.has(id)) continue;
      const v = out[id];
      out[id] = Array.isArray(v) ? v.map((x) => (typeof x === 'string' && map.has(x) ? map.get(x) : x)) : typeof v === 'string' && map.has(v) ? map.get(v) : v;
    }
    return out;
  };
  /** @type {Record<string, *>} */
  const machines = {};
  for (const [id, scope] of Object.entries(values.machines ?? {})) {
    const to = map.get(id) ?? id;
    if (to !== id && Object.hasOwn(values.machines, to)) continue; // already moved (a resumed start)
    machines[to] = fixScope(scope);
  }
  /** @type {Record<string, *>} */
  const places = {};
  for (const [id, scope] of Object.entries(values.places ?? {})) places[id] = fixScope(scope);
  return {
    ...data,
    values: { ...values, ...(values.global ? { global: fixScope(values.global) } : {}), ...(values.machines ? { machines } : {}), ...(values.places ? { places } : {}) },
  };
}

/**
 * One rules-history line with machine ids moved: its target for a machine-scoped change, from/to for machine-valued rules.
 * @param {*} c @param {Map<string, string>} map
 */
function moveHistoryIds(c, map) {
  if (!c || typeof c !== 'object') return c;
  const out = { ...c };
  if (c.scope === 'machine' && typeof c.target === 'string' && map.has(c.target)) out.target = map.get(c.target);
  if (MACHINE_VALUED_RULES.has(c.rule)) {
    for (const k of ['from', 'to']) {
      const v = c[k];
      out[k] = Array.isArray(v) ? v.map((x) => (typeof x === 'string' && map.has(x) ? map.get(x) : x)) : typeof v === 'string' && map.has(v) ? map.get(v) : v;
    }
  }
  return out;
}

/**
 * The machines file's lines with ids moved: the new id, and the old one first in formerIds (with the rename time), so a
 * call naming it is refused with the new id (MACHINES_OLD_ID_REFUSED). A former id equal to the new id is dropped
 * (renamed back).
 * @param {*} data machines.json as read @param {Map<string, string>} map @param {number} now
 */
export function moveMachineLines(data, map, now) {
  const at = new Date(now).toISOString();
  const list = Array.isArray(data) ? data : data?.machines ?? [];
  const lines = list.map((/** @type {*} */ m) => {
    if (!m || typeof m.id !== 'string' || !map.has(m.id)) return m;
    const to = /** @type {string} */ (map.get(m.id));
    const formerIds = [{ id: m.id, at }, ...formerIdsOf(m).filter((f) => f.id !== m.id && f.id !== to)];
    return { ...m, id: to, formerIds };
  });
  return Array.isArray(data) ? lines : { ...data, machines: lines };
}

/**
 * The data files with machine ids in them: every .json and .jsonl at the top of the data folder and in its uploads/
 * and logs/, but not the machines file, rules.json and rules-history (moved their own way), nor backups.
 * @param {string} dataDir @returns {string[]} paths relative to dataDir
 */
export function dataFiles(dataDir) {
  /** @type {string[]} */
  const out = [];
  for (const sub of ['', ...SUBFOLDERS]) {
    let names = [];
    try { names = fs.readdirSync(path.join(dataDir, sub), { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name); } catch { continue; }
    for (const n of names) {
      if (!/\.jsonl?$/.test(n)) continue;
      const rel = sub ? path.join(sub, n) : n;
      if (!sub && [DATA_MACHINES_FILE, RULES_FILE, RULES_HISTORY_FILE, SECRETS_FILE, DEVICES_MAC_PAIRING_FILE].includes(n)) continue;
      out.push(rel);
    }
  }
  return out;
}

/**
 * A file's text with machine ids moved, or null when nothing moved. A .jsonl file line by line (a line that isn't JSON
 * stays as it is).
 * @param {string} rel @param {string} text @param {(v: *) => *} move
 */
function movedText(rel, text, move) {
  if (rel.endsWith('.jsonl')) {
    let changed = false;
    const lines = text.split('\n').map((line) => {
      if (!line.trim()) return line;
      let v;
      try { v = JSON.parse(line); } catch { return line; }
      const w = move(v);
      if (w === v) return line;
      changed = true;
      return JSON.stringify(w);
    });
    return changed ? lines.join('\n') : null;
  }
  let v;
  try { v = JSON.parse(text); } catch { return null; }
  const w = move(v);
  return w === v ? null : jsonText(text, w);
}

/**
 * Renames secret names that carry an old machine id (device tokens, plugin secrets); a value that is the old id becomes
 * the new one. Safe to repeat.
 * @param {import('../secrets/index.js').SecretStore} secrets @param {Move[]} moves @returns {Promise<{from: string, to: string}[]>}
 */
async function moveSecrets(secrets, moves) {
  const moved = [];
  for (const { from, to } of moves) {
    for (const prefix of [DEVICES_TOKEN_SECRET_PREFIX, ROJO_PLUGIN_SECRET_PREFIX]) {
      for (const name of await secrets.names(`${prefix}${from}.`)) {
        const value = await secrets.get(name);
        if (value === null) continue;
        const next = `${prefix}${to}.${name.slice(prefix.length + from.length + 1)}`;
        await secrets.set(next, value === from ? to : value);
        await secrets.delete(name);
        moved.push({ from: name, to: next });
      }
    }
  }
  return moved;
}

/**
 * The start's rename step (MACHINES_RENAME_AT_START): finishes a journal left by a start that stopped part-way, else
 * plans the renames and makes them. Never throws for one file: what failed is in the answer and the log.
 * @param {{dataDir: string, machinesFile?: string, secrets?: import('../secrets/index.js').SecretStore|null, now?: () => number, log?: (line: string) => void, home?: string}} o
 *   home: the home folder MACHINES_RENAME_CLIENT_FILES' '~' means (tests pass their own)
 * @returns {Promise<{moves: Move[], skipped: {from: string, to: string, why: string}[], failed: string[], backup: string|null}>}
 */
export async function renameMachinesAtStart({ dataDir, machinesFile = path.join(dataDir, DATA_MACHINES_FILE), secrets = null, now = Date.now, log = () => {}, home = os.homedir() }) {
  const none = { moves: [], skipped: [], failed: [], backup: null };
  if (!MACHINES_RENAME_AT_START || !fs.existsSync(machinesFile)) return none;
  const root = path.join(dataDir, MACHINES_RENAME_BACKUP_FOLDER);
  const journal = path.join(root, JOURNAL);
  /** @type {{stamp: string, moves: Move[], at: number}|null} */
  let pending = null;
  try { pending = readJson(journal); } catch { pending = null; }
  /** @type {{from: string, to: string, why: string}[]} */
  let skipped = [];
  if (!pending?.moves?.length) {
    let rules = {};
    try { rules = readJson(path.join(dataDir, RULES_FILE)); } catch { rules = {}; }
    const data = readJson(machinesFile);
    const plan = plannedRenames(Array.isArray(data) ? data : data?.machines ?? [], rules, now());
    skipped = plan.skipped;
    for (const s of skipped) log(`Machine '${s.from}' keeps its id: ${s.why}`);
    if (!plan.moves.length) return { ...none, skipped };
    const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-');
    pending = { stamp, moves: plan.moves, at: now() };
    fs.mkdirSync(root, { recursive: true });
    writeWhole(journal, `${JSON.stringify(pending, null, 2)}\n`);
  } else {
    log(`Finishing the machine renames a start left part-way (${pending.moves.map((m) => `${m.from} → ${m.to}`).join(', ')}).`);
  }
  const { stamp, moves } = pending;
  const at = pending.at ?? now();
  const map = new Map(moves.map((m) => [m.from, m.to]));
  const backup = path.join(root, stamp);
  const filesDir = path.join(backup, 'files');
  /** @param {string} rel */
  const keep = (rel) => {
    const to = path.join(filesDir, rel);
    if (fs.existsSync(to) || !fs.existsSync(path.join(dataDir, rel))) return;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(dataDir, rel), to);
  };
  /** @type {string[]} */
  const changed = [];
  /** @type {string[]} */
  const failed = [];
  /** @param {string} rel @param {(text: string) => string|null} edit */
  const rewrite = (rel, edit) => {
    const file = path.join(dataDir, rel);
    try {
      if (!fs.existsSync(file)) return;
      const before = fs.readFileSync(file, 'utf8');
      const after = edit(before);
      if (after === null || after === before) return;
      keep(rel);
      writeWhole(file, after);
      changed.push(rel);
    } catch (e) {
      failed.push(rel);
      log(`Machine rename: ${rel} not changed (${e instanceof Error ? e.message : e})`);
    }
  };
  // The secret store's files as they are (sealed), before any secret moves.
  for (const rel of [SECRETS_FILE, DEVICES_MAC_PAIRING_FILE]) keep(rel);
  for (const rel of dataFiles(dataDir)) rewrite(rel, (text) => movedText(rel, text, (v) => (rel === ROJO_GATEWAY_PLUGIN_UPDATES_FILE && MACHINES_RENAME_REINSTALLS_PLUGIN ? forgetInstalls(moveIds(v, map), map) : moveIds(v, map))));
  rewrite(RULES_HISTORY_FILE, (text) => movedText(RULES_HISTORY_FILE, text, (v) => moveHistoryIds(v, map)));
  // v2's client.json outside the data folder: its `device`, backed up under files/~/.
  for (const name of MACHINES_RENAME_CLIENT_FILES) {
    const file = name.startsWith('~') ? path.join(home, name.slice(1)) : name;
    try {
      if (!fs.existsSync(file)) continue;
      const before = fs.readFileSync(file, 'utf8');
      const d = JSON.parse(before);
      if (typeof d?.device !== 'string' || !map.has(d.device)) continue;
      const copy = path.join(filesDir, '~', path.relative(home, file));
      if (!fs.existsSync(copy)) { fs.mkdirSync(path.dirname(copy), { recursive: true }); fs.copyFileSync(file, copy); }
      writeWhole(file, jsonText(before, { ...d, device: map.get(d.device) }));
      changed.push(name);
    } catch (e) { failed.push(name); log(`Machine rename: ${name} not changed (${e instanceof Error ? e.message : e})`); }
  }
  rewrite(RULES_FILE, (text) => { const d = JSON.parse(text); const w = moveRuleIds(d, map); return JSON.stringify(w) === JSON.stringify(d) ? null : jsonText(text, w); });
  /** @type {{from: string, to: string}[]} */
  let secretMoves = [];
  if (secrets) {
    try { secretMoves = await moveSecrets(secrets, moves); } catch (e) {
      failed.push('secrets');
      log(`Machine rename: device and plugin secrets not moved (${e instanceof Error ? e.message : e}); they still work under the old id's name`);
    }
  }
  // The machines file last: after it, the machines have their new ids.
  const machinesRel = path.relative(dataDir, machinesFile);
  const inData = !machinesRel.startsWith('..') && !path.isAbsolute(machinesRel);
  try {
    const before = fs.readFileSync(machinesFile, 'utf8');
    const after = jsonText(before, moveMachineLines(JSON.parse(before), map, at));
    if (after !== before) {
      if (inData) keep(machinesRel);
      else { fs.mkdirSync(filesDir, { recursive: true }); if (!fs.existsSync(path.join(filesDir, DATA_MACHINES_FILE))) fs.copyFileSync(machinesFile, path.join(filesDir, DATA_MACHINES_FILE)); }
      writeWhole(machinesFile, after);
      changed.push(inData ? machinesRel : machinesFile);
    }
  } catch (e) {
    failed.push(DATA_MACHINES_FILE);
    log(`Machine rename: the machines file not changed (${e instanceof Error ? e.message : e}); the renames are tried again next start`);
    return { moves, skipped, failed, backup };
  }
  fs.mkdirSync(backup, { recursive: true });
  writeWhole(path.join(backup, 'record.json'), `${JSON.stringify({ at: new Date(at).toISOString(), moves, changed, secrets: secretMoves.map((s) => s.from.replace(/\.[0-9a-f]+$/, '.…')), failed, undo: "Quit the app, copy files/ back over the data folder (files/~/ to the home folder), then start it." }, null, 2)}\n`);
  fs.rmSync(journal, { force: true });
  log(`Renamed machine ids: ${moves.map((m) => `${m.from} → ${m.to}`).join(', ')}. The old ids no longer work. Backup: ${backup}`);
  return { moves, skipped, failed, backup };
}
