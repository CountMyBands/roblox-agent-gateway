// @ts-check
// Adding a machine while the gateway runs (Add a machine: a device paired by
// code). A new machine gets a Backend in the router at once, so the Devices
// map, Settings and agents see it without a restart, and it is written to the
// machines file the gateway was started from, so it is still there next time.
// Nothing here reaches a machine: connecting is the Backend's.
//
// The machines file from before the app link (MACHINES_APP_LINK_ONLY): a
// machine whose transport is 'ssh' is moved to its app's link at start
// (migrateToAppLink), with a backup of the file first.
// v2: server.js:3236-3252 (POST /api/backends: name rule, 409 on a taken name, addRuntime, save).
import fs from 'node:fs';
import { Backend } from './backend.js';
import { fill } from '../core/text.js';
import { idFromName } from './machineId.js';
import { takenBy, wantedId } from './rename.js';
import {
  MACHINES_ADD_NAME_MAX_CHARS, MACHINES_ADD_UNIQUE_NAMES_TEXT, MACHINES_APP_LINK_ONLY, MACHINES_ID_TAKEN_TEXT, MACHINES_ID_UNIQUE, MACHINES_NAME_PATTERN, MACHINES_REMOVE_BUSY_TEXT,
  MACHINES_REMOVE_NOT_HUB_TEXT, MACHINES_RENAME_AT_START,
} from '../constants/machines.js';
import { writeFileAtomic } from '../core/files.js';

/** How a machine reached through its gateway app is written: what pairing adds, and what a machine reached over SSH becomes. */
export const deviceTransport = () => ({ kind: /** @type {const} */ ('device'), command: '', args: /** @type {string[]} */ ([]), env: /** @type {Record<string, string>} */ ({}) });

/**
 * The OS an SSH machine's old Studio MCP command gave away (the Mac app bundle, or mcp.bat under %LOCALAPPDATA%), or
 * null. Only for moving it: a machine reached through its app keeps its OS on its own line.
 * @param {*} transport
 * @returns {'windows'|'mac'|null}
 */
export function osFromSshCommand(transport) {
  const command = String(Array.isArray(transport?.args) ? transport.args.at(-1) ?? '' : '');
  if (/\.app\/|\/Applications\//.test(command)) return 'mac';
  if (/mcp\.bat|%LOCALAPPDATA%|\\Roblox/i.test(command)) return 'windows';
  return null;
}

/**
 * A machine as it is now: one reached over SSH becomes one reached through its app (MACHINES_APP_LINK_ONLY), with its
 * id, name, settings and OS (from its old command when its line had none); any other is left as it is.
 * @template {{transport?: *, os?: *}} M @param {M} m @returns {M}
 */
export function toAppLink(m) {
  if (!MACHINES_APP_LINK_ONLY || m?.transport?.kind !== 'ssh') return m;
  const os = m.os === 'windows' || m.os === 'mac' ? m.os : osFromSshCommand(m.transport);
  return { ...m, ...(os ? { os } : {}), transport: deviceTransport() };
}

/**
 * Moves every machine reached over SSH in the machines file to its app's link (MACHINES_APP_LINK_ONLY): the file is
 * copied to <file>.bak-<time> first, then rewritten with those machines as {kind: 'device'}, everything else as it was.
 * Nothing to move: nothing written. Throws when the file can't be read or written (the backup is made before the write).
 * @param {string} file @param {{now?: () => number}} [o]
 * @returns {{moved: string[], backup: string|null}}
 */
export function migrateToAppLink(file, { now = Date.now } = {}) {
  if (!MACHINES_APP_LINK_ONLY || !fs.existsSync(file)) return { moved: [], backup: null };
  const text = fs.readFileSync(file, 'utf8');
  const data = JSON.parse(text);
  const list = Array.isArray(data) ? data : Array.isArray(data?.machines) ? data.machines : [];
  const moved = list.filter((/** @type {*} */ m) => m?.transport?.kind === 'ssh').map((/** @type {*} */ m) => String(m.id));
  if (!moved.length) return { moved: [], backup: null };
  const backup = `${file}.bak-${new Date(now()).toISOString().replace(/[:.]/g, '-')}`;
  fs.copyFileSync(file, backup);
  const lines = list.map((/** @type {*} */ m) => toAppLink(m));
  writeFileAtomic(file, `${JSON.stringify(Array.isArray(data) ? lines : { ...data, machines: lines }, null, 2)}\n`);
  return { moved, backup };
}

/**
 * @typedef {import('./backend.js').Machine} Machine
 * @typedef {import('../rules/registry.js').Registry} Registry
 * @typedef {import('../core/activity.js').Activity} Activity
 * @typedef {import('../core/router.js').Router} Router
 */

const CONFLICT = 409; // not-a-rule: HTTP status
const BAD_REQUEST = 400; // not-a-rule: HTTP status
const NOT_FOUND = 404; // not-a-rule: HTTP status

/** An error the API answers with its own status and a plain line. @param {string} message @param {number} status @param {string} [reason] */
export const plainError = (message, status, reason) => Object.assign(new Error(message), { status, plain: true, ...(reason ? { reason } : {}) });

/**
 * A machine id made from a host name or a typed label: lower snake_case (MACHINES_ID_FROM_NAME, machineId.js), at most
 * MACHINES_ADD_NAME_MAX_CHARS. '' when nothing usable is left.
 * @param {*} text
 */
export const nameFrom = (text) => idFromName(text);

/**
 * The machine's name in a host name: an IPv4 address whole, else its first label ('macbook.tailnet.ts.net' → 'macbook').
 * A machine added with no name of its own is labelled with it.
 * @param {string} host
 */
export function hostLabel(host) {
  const h = String(host ?? '').trim();
  return /^\d+(\.\d+){3}$/.test(h) ? h : h.split('.')[0]; // not-a-rule: an IPv4 address has four parts
}

/** A machine id made from a host name: its hostLabel, as an id (an IP address's dots become underscores). @param {string} host */
export const nameFromHost = (host) => nameFrom(hostLabel(host));

/**
 * @param {{router: Router, rules: Registry, activity: Activity, cacheDir?: string, clientVersion?: string, file?: string|null, start?: (b: Backend) => void, deviceLink?: import('./backend.js').DeviceLinks|null, snapshot?: import('./linkLog.js').TakeSnapshot|null, store?: import('../rules/store.js').RuleStore|null}} o
 *   store: where rename() writes a new name or id (machines.label, machines.id), and where remove() deletes the machine's settings
 *   file: the machines file to add new machines to (bin/dev.mjs's --machines); without one they last for this run only.
 *   start: how a new machine starts connecting (default: Backend.start(); tests pass a no-op so nothing is spawned)
 *   deviceLink: how a machine paired by code is reached (machines/deviceLink.js)
 *   snapshot: keeps what a machine looks like in the Studio link log (machines/linkLog.js)
 */
export function createMachineRegistry({ router, rules, activity, cacheDir, clientVersion = '', file = null, start = (b) => b.start(), deviceLink = null, snapshot = null, store = null }) {
  const pattern = new RegExp(MACHINES_NAME_PATTERN);

  /** The machine already named this, whatever the case. @param {string} name @returns {string|null} */
  const named = (name) => [...router.backends.keys()].find((k) => k.toLowerCase() === String(name).toLowerCase()) ?? null;

  /** Every machine's id, the id it is to have after the next start, and its old ids (MACHINES_ID_UNIQUE). */
  const idsNow = () => [...router.backends.values()].map((b) => ({ id: b.id, next: nextIdOf(b.id) }));

  /** The id a machine is to have from the next start: machines.id, else from its name (rename.js wantedId). @param {string} id */
  function nextIdOf(id) {
    const b = router.backends.get(id);
    if (!b) return id;
    return wantedId({ id, label: b.machine?.label ?? '' }, { 'machines.id': rules.get('machines.id', { machine: id }), 'machines.label': rules.get('machines.label', { machine: id }) });
  }

  /** The id is not free: a machine's id or next id, or an old id still in use (MACHINES_ID_UNIQUE). @param {string} id @param {string} [self] */
  const takenNow = (id, self = '') => (MACHINES_ID_UNIQUE ? takenBy(id, self, idsNow(), Date.now()) : null);

  /** The name, or the name with a counter after it, whichever is free first. @param {string} base */
  function freeName(base) {
    if (!named(base) && !takenNow(base)) return base;
    for (let i = 2; ; i++) {
      const suffix = `_${i}`;
      const name = `${base.slice(0, MACHINES_ADD_NAME_MAX_CHARS - suffix.length).replace(/[-_]+$/, '')}${suffix}`;
      if (!named(name) && !takenNow(name)) return name;
    }
  }

  /**
   * The id a machine would have with this name or id (no write): nextId, and taken: the machine that has it, or null.
   * label/id left out: as they are; '' clears them (the machines file's label; the id follows the name).
   * @param {string} machine @param {{label?: string, id?: string}} [o]
   */
  function previewId(machine, { label, id } = {}) {
    const m = router.resolveMachine?.(machine) ?? (router.backends.has(machine) ? { id: machine } : null);
    if (!m) throw plainError(`No machine is named '${machine}'.`, NOT_FOUND);
    const b = /** @type {Backend} */ (router.backends.get(m.id));
    const ownLabel = label !== undefined ? String(label) : rules.get('machines.label', { machine: m.id });
    const ownId = id !== undefined ? String(id) : rules.get('machines.id', { machine: m.id });
    const nextId = wantedId({ id: m.id, label: b.machine?.label ?? '' }, { 'machines.id': ownId, 'machines.label': ownLabel });
    return { id: m.id, nextId, taken: nextId === m.id ? null : takenNow(nextId, m.id) };
  }

  /**
   * Renames a machine: its name (machines.label) and/or its id (machines.id; '' = from the name again). The new id takes
   * effect at the next gateway start (MACHINES_RENAME_AT_START), so nothing running is cut; then the old one stops working (MACHINES_OLD_ID_REFUSED).
   * Refuses an id another machine has, is getting, or had lately (MACHINES_ID_UNIQUE) and one that isn't a valid id.
   * @param {string} machine its id
   * @param {{label?: string, id?: string, by: string}} o
   * @returns {{ok: true, id: string, label: string, nextId: string, pending: boolean, restart: boolean}}
   */
  function rename(machine, { label, id, by }) {
    if (!store) throw plainError('This gateway was started without its settings store, so machines cannot be renamed here.', BAD_REQUEST);
    const typedId = id === undefined ? undefined : idFromName(id);
    if (id !== undefined && String(id).trim() && !typedId) throw plainError(`'${id}' can't be a machine id: use letters and digits.`, BAD_REQUEST, 'machines.MACHINES_NAME_PATTERN');
    const p = previewId(machine, { ...(label !== undefined ? { label: String(label).trim() } : {}), ...(typedId !== undefined ? { id: typedId } : {}) });
    if (!pattern.test(p.nextId)) throw plainError(`'${p.nextId}' can't be a machine id: use letters, digits, underscores and hyphens.`, BAD_REQUEST, 'machines.MACHINES_NAME_PATTERN');
    if (p.taken) throw plainError(fill(MACHINES_ID_TAKEN_TEXT, { name: typedId || label || p.nextId, id: p.nextId, other: p.taken }), CONFLICT, 'machines.MACHINES_ID_UNIQUE');
    if (label !== undefined) store.set({ rule: 'machines.label', scope: 'machine', target: p.id, value: String(label).trim() || undefined, by });
    if (typedId !== undefined) store.set({ rule: 'machines.id', scope: 'machine', target: p.id, value: typedId || undefined, by });
    const b = /** @type {Backend} */ (router.backends.get(p.id));
    const pending = p.nextId !== p.id;
    if (pending) activity.event({ type: 'machine', machine: p.id, message: `id becomes '${p.nextId}' at the next gateway start (MACHINES_RENAME_AT_START); '${p.id}' stops working then` });
    return { ok: true, id: p.id, label: b.label, nextId: p.nextId, pending, restart: pending && MACHINES_RENAME_AT_START };
  }

  /** Adds the machine to the machines file, keeping its shape and everything else in it. @param {Machine} machine */
  function save(machine) {
    if (!file) return false;
    /** @type {*} */
    let data = { machines: [] };
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (/** @type {*} */ (e)?.code !== 'ENOENT') throw e; }
    if (Array.isArray(data)) data.push(machine);
    else (data.machines ??= []).push(machine);
    writeFileAtomic(file, JSON.stringify(data, null, 2) + '\n');
    return true;
  }

  /**
   * Adds a machine: a Backend in the router now, a line in the machines file
   * for next time. Refuses a name that breaks the pattern or is taken.
   * @param {Machine} machine @param {{how: string}} o  how: for Activity ('by code (Mac)')
   * @returns {Backend}
   */
  function add(machine, { how }) {
    if (!pattern.test(machine.id)) throw plainError(`'${machine.id}' can't be a machine name: use letters, digits and hyphens.`, BAD_REQUEST, 'machines.MACHINES_NAME_PATTERN');
    const taken = named(machine.id);
    if (taken) throw plainError(fill(MACHINES_ADD_UNIQUE_NAMES_TEXT, { name: taken }), CONFLICT, 'machines.MACHINES_ADD_UNIQUE_NAMES');
    const other = takenNow(machine.id);
    if (other) throw plainError(fill(MACHINES_ID_TAKEN_TEXT, { name: machine.label || machine.id, id: machine.id, other }), CONFLICT, 'machines.MACHINES_ID_UNIQUE');
    const backend = new Backend(machine, { rules, activity, ...(cacheDir ? { cacheDir } : {}), clientVersion, deviceLink, snapshot });
    router.backends.set(machine.id, backend);
    let kept = false;
    try { kept = save(machine); } catch (e) {
      activity.event({ type: 'machine', machine: machine.id, message: `added, but not written to the machines file (${e instanceof Error ? e.message : e}); it lasts until the gateway restarts` });
    }
    activity.event({ type: 'machine', machine: machine.id, message: `added ${how}${kept ? '' : file ? '' : ' for this run (the gateway was started without a machines file)'}` });
    start(backend);
    return backend;
  }

  /** Takes the machine out of the machines file, keeping everything else in it. @param {string} id */
  function unsave(id) {
    if (!file) return false;
    /** @type {*} */
    let data;
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (/** @type {*} */ (e)?.code === 'ENOENT') return false; throw e; }
    const list = Array.isArray(data) ? data : (data.machines ?? []);
    const kept = list.filter((/** @type {*} */ m) => m?.id !== id);
    if (kept.length === list.length) return false;
    if (Array.isArray(data)) data = kept; else data.machines = kept;
    writeFileAtomic(file, JSON.stringify(data, null, 2) + '\n');
    return true;
  }

  /**
   * Removes a machine (MACHINES_REMOVE): never the hub, nor one with calls in
   * flight. Its link stops, it leaves the router and the machines file, and
   * a machine paired by code loses its tokens (its app is refused). Its
   * per-machine settings are deleted, each change in the settings history,
   * so a machine added again under the same id starts from the defaults.
   * Nothing on the machine itself is touched.
   * @param {string} id @param {{revoke?: (id: string) => Promise<number>, by?: string}} [o]
   * @returns {Promise<{machine: string, label: string, revoked: number, fileUpdated: boolean, settingsDeleted: string[]}>}
   */
  async function remove(id, { revoke, by = 'dashboard' } = {}) {
    const name = named(id);
    const backend = name ? router.backends.get(name) : null;
    if (!name || !backend) throw plainError(`No machine '${id}' in the gateway.`, NOT_FOUND);
    if (name === router.hub()) throw plainError(MACHINES_REMOVE_NOT_HUB_TEXT, CONFLICT, 'machines.MACHINES_REMOVE');
    if (backend.inFlight > 0) throw plainError(fill(MACHINES_REMOVE_BUSY_TEXT, { name: backend.label || name }), CONFLICT, 'machines.MACHINES_REMOVE');
    await backend.stop({ disabled: true });
    router.backends.delete(name);
    let fileUpdated = false;
    try { fileUpdated = unsave(name); } catch (e) {
      activity.event({ type: 'machine', machine: name, message: `removed, but the machines file could not be updated (${e instanceof Error ? e.message : e}); it comes back at the next start` });
    }
    const revoked = revoke ? await revoke(name).catch(() => 0) : 0;
    const settingsDeleted = deleteSettings(name, by);
    const deletedText = settingsDeleted.length ? ` Deleted its ${settingsDeleted.length} setting(s): ${settingsDeleted.join(', ')}.` : '';
    activity.decide({
      constant: 'machines.MACHINES_REMOVE', action: 'other', machine: name,
      summary: `Removed '${name}' (${by})${revoked ? `: revoked ${revoked} app token(s)` : ''}.${deletedText}`,
      detail: { machine: name, revoked, fileUpdated, by, settingsDeleted: settingsDeleted.join(', ') },
    });
    return { machine: name, label: backend.label || name, revoked, fileUpdated, settingsDeleted };
  }

  /**
   * Deletes every per-machine setting of a removed machine (MACHINES_REMOVE), one recorded change each. A value the
   * store refuses to clear is left and logged. @param {string} name @param {string} by @returns {string[]} the rule ids deleted
   */
  function deleteSettings(name, by) {
    if (!store) return [];
    /** @type {string[]} */
    const deleted = [];
    for (const rule of Object.keys(store.data.values.machines?.[name] ?? {})) {
      try {
        store.set({ rule, scope: 'machine', target: name, value: undefined, by, unlock: true });
        deleted.push(rule);
      } catch (e) {
        activity.event({ type: 'machine', machine: name, message: `removed, but its setting ${rule} could not be deleted (${e instanceof Error ? e.message : e})` });
      }
    }
    return deleted;
  }

  return { add, remove, named, freeName, file, rename, previewId, nextIdOf };
}

/** @typedef {ReturnType<typeof createMachineRegistry>} MachineRegistry */
