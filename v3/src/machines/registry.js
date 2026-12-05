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
import { MACHINES_ADD_NAME_MAX_CHARS, MACHINES_ADD_UNIQUE_NAMES_TEXT, MACHINES_NAME_PATTERN } from '../constants/machines.js';

/**
 * @typedef {import('./backend.js').Machine} Machine
 * @typedef {import('../rules/registry.js').Registry} Registry
 * @typedef {import('../core/activity.js').Activity} Activity
 * @typedef {import('../core/router.js').Router} Router
 */

const CONFLICT = 409; // not-a-rule: HTTP status
const BAD_REQUEST = 400; // not-a-rule: HTTP status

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

  return { add, named, freeName, file };
}

/** @typedef {ReturnType<typeof createMachineRegistry>} MachineRegistry */
