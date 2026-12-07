// @ts-check
// Adding a machine while the gateway runs (Add a machine: SSH, or a device
// paired by code). A new machine gets a Backend in the router at once, so the
// Devices map, Settings and agents see it without a restart, and it is
// written to the machines file the gateway was started from, so it is still
// there next time. Nothing here reaches a machine: the SSH test is
// sshAdd.js's, and connecting is the Backend's.
// v2: server.js:3236-3252 (POST /api/backends: name rule, 409 on a taken name, addRuntime, save).
import fs from 'node:fs';
import path from 'node:path';
import { Backend } from './backend.js';
import { fill } from '../core/text.js';
import {
  MACHINES_ADD_NAME_MAX_CHARS, MACHINES_ADD_UNIQUE_NAMES_TEXT, MACHINES_NAME_PATTERN, MACHINES_REMOVE_BUSY_TEXT, MACHINES_REMOVE_NOT_HUB_TEXT,
} from '../constants/machines.js';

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
 * A machine name made from a host name or a typed label: lower case, letters,
 * digits and hyphens (MACHINES_NAME_PATTERN), at most MACHINES_ADD_NAME_MAX_CHARS.
 * '' when nothing usable is left.
 * @param {*} text
 */
export function nameFrom(text) {
  return String(text ?? '').trim().toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9-]+/g, '-') // not-a-rule: a character class
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MACHINES_ADD_NAME_MAX_CHARS)
    .replace(/-+$/, '');
}

/**
 * The machine part of a host name: an IPv4 address whole (dots as hyphens),
 * else its first label ('macbook.tailnet.ts.net' → 'macbook').
 * @param {string} host
 */
export function nameFromHost(host) {
  const h = String(host ?? '').trim();
  return nameFrom(/^\d+(\.\d+){3}$/.test(h) ? h : h.split('.')[0]); // not-a-rule: an IPv4 address has four parts
}

/**
 * @param {{router: Router, rules: Registry, activity: Activity, cacheDir?: string, clientVersion?: string, file?: string|null, start?: (b: Backend) => void, deviceLink?: import('./backend.js').DeviceLinks|null}} o
 *   file: the machines file to add new machines to (bin/dev.mjs's --machines); without one they last for this run only.
 *   start: how a new machine starts connecting (default: Backend.start(); tests pass a no-op so nothing is spawned)
 *   deviceLink: how a machine paired by code is reached (machines/deviceLink.js)
 */
export function createMachineRegistry({ router, rules, activity, cacheDir, clientVersion = '', file = null, start = (b) => b.start(), deviceLink = null }) {
  const pattern = new RegExp(MACHINES_NAME_PATTERN);

  /** The machine already named this, whatever the case. @param {string} name @returns {string|null} */
  const named = (name) => [...router.backends.keys()].find((k) => k.toLowerCase() === String(name).toLowerCase()) ?? null;

  /** The name, or the name with a counter after it, whichever is free first. @param {string} base */
  function freeName(base) {
    if (!named(base)) return base;
    for (let i = 2; ; i++) {
      const suffix = `-${i}`;
      const name = `${base.slice(0, MACHINES_ADD_NAME_MAX_CHARS - suffix.length).replace(/-+$/, '')}${suffix}`;
      if (!named(name)) return name;
    }
  }

  /** Adds the machine to the machines file, keeping its shape and everything else in it. @param {Machine} machine */
  function save(machine) {
    if (!file) return false;
    /** @type {*} */
    let data = { machines: [] };
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (/** @type {*} */ (e)?.code !== 'ENOENT') throw e; }
    if (Array.isArray(data)) data.push(machine);
    else (data.machines ??= []).push(machine);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, file);
    return true;
  }

  /**
   * Adds a machine: a Backend in the router now, a line in the machines file
   * for next time. Refuses a name that breaks the pattern or is taken.
   * @param {Machine} machine @param {{how: string}} o  how: for Activity ('over SSH', 'by code')
   * @returns {Backend}
   */
  function add(machine, { how }) {
    if (!pattern.test(machine.id)) throw plainError(`'${machine.id}' can't be a machine name: use letters, digits and hyphens.`, BAD_REQUEST, 'machines.MACHINES_NAME_PATTERN');
    const taken = named(machine.id);
    if (taken) throw plainError(fill(MACHINES_ADD_UNIQUE_NAMES_TEXT, { name: taken }), CONFLICT, 'machines.MACHINES_ADD_UNIQUE_NAMES');
    const backend = new Backend(machine, { rules, activity, ...(cacheDir ? { cacheDir } : {}), clientVersion, deviceLink });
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
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, file);
    return true;
  }

  /**
   * Removes a machine (MACHINES_REMOVE): never the hub, nor one with calls in
   * flight. Its link stops, it leaves the router and the machines file, and
   * a machine paired by code loses its tokens (its app is refused). Its
   * settings stay in rules.json, so adding it again under the same name
   * brings them back. Nothing on the machine itself is touched.
   * @param {string} id @param {{revoke?: (id: string) => Promise<number>, by?: string}} [o]
   * @returns {Promise<{machine: string, label: string, revoked: number, fileUpdated: boolean}>}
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
    activity.decide({
      constant: 'machines.MACHINES_REMOVE', action: 'other', machine: name,
      summary: `Removed '${name}' (${by})${revoked ? `: revoked ${revoked} app token(s)` : ''}. Its settings are kept for a machine added again under that name.`,
      detail: { machine: name, revoked, fileUpdated, by },
    });
    return { machine: name, label: backend.label || name, revoked, fileUpdated };
  }

  return { add, remove, named, freeName, file };
}

/** @typedef {ReturnType<typeof createMachineRegistry>} MachineRegistry */
