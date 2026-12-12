// @ts-check
// Each machine's plugin secret: written into that machine's copy of the
// gateway's plugin at install (plugin/model.js), sent by the plugin on every
// request in ROJO_PLUGIN_SECRET_HEADER (plugin/src/GatewayAuth.lua), and kept
// here only as its SHA-256, in the secret store, the way device tokens are
// (core/auth.js): '<ROJO_PLUGIN_SECRET_PREFIX><machine>.<hash>' → machine.
// machineOf() is what the plugin API checks (manager.js), and what a relay in
// front of `rojo serve` can check: the secret names the machine.
//
// An install writes a new secret; beyond ROJO_PLUGIN_SECRETS_PER_MACHINE the
// oldest go, but never one an open Studio may still use. There is no clock:
// each request names its window (the studioId stamp the gateway gave it), so
// the gateway knows which secret each listed window proves. A secret beyond
// the count lives exactly while a listed window uses it, or while a listed
// window of that machine has not yet said which one it uses (right after a
// gateway restart, or a window that never reports). It goes once those
// windows close or prove a newer one. A Studio that swaps builds in
// (ROJO_GATEWAY_PLUGIN_SWAP) keeps the secret it started with, so this keeps
// it working for as long as it stays open.
import crypto from 'node:crypto';
import { MemorySecretStore, SecretsUnavailable } from '../../secrets/index.js';
import {
  ROJO_PLUGIN_SECRET_BYTES, ROJO_PLUGIN_SECRET_HEADER, ROJO_PLUGIN_SECRET_PREFIX, ROJO_PLUGIN_SECRETS_PER_MACHINE,
} from '../../constants/rojo.js';

/** @param {string} value */
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

/** Equal strings, compared in constant time. @param {string} a @param {string} b */
function same(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * @param {{secrets?: import('../../secrets/index.js').SecretStore|null, activity: import('../../core/activity.js').Activity, machines: () => string[], windows?: (machine: string) => string[], renamed?: (name: string) => string|null}} o
 *   secrets: the gateway's store (unset: one in memory, for this run only); machines: the machines a secret may name;
 *   windows: a machine's listed Studio windows that run the plugin (full ids); renamed: the machine an old id now names
 *   (machines/rename.js), for a secret kept under it
 */
export function createPluginSecrets({ secrets, activity, machines, windows = () => [], renamed = () => null }) {
  /** @type {import('../../secrets/index.js').SecretStore} */
  let store = secrets ?? new MemorySecretStore();
  /**
   * hash → machine, read from the store once (one read, however many callers wait for it), then kept in step. Two
   * first reads at once used to each make their own map, and the later one replaced the earlier: an install's secret
   * written into the earlier map was lost until a restart (ROJO_PLUGIN_API_REQUIRES_SECRET says when).
   * @type {Promise<Map<string, string>>|null}
   */
  let known = null;
  /** window (full id) → the hash of the secret it last proved, this run. @type {Map<string, string>} */
  const usedBy = new Map();
  /** machine → its windows and their secrets when a secret beyond the count was last kept for them. @type {Map<string, string>} */
  const held = new Map();
  /** machine → its prune running now. @type {Map<string, Promise<void>>} */
  const pruning = new Map();

  /** @param {unknown} e */
  function fallBack(e) {
    if (!(e instanceof SecretsUnavailable) || store instanceof MemorySecretStore) throw e;
    activity.event({ type: 'rojo', message: `plugin secrets not kept in the secret store (${e.message}); this run's installs work until the gateway restarts` });
    store = new MemorySecretStore();
  }

  /** Every kept hash and its machine, as the store has them now. @returns {Promise<Map<string, string>>} */
  async function read() {
    /** @type {string[]} */
    let names = [];
    try { names = await store.names(ROJO_PLUGIN_SECRET_PREFIX); } catch (e) { fallBack(e); }
    const map = new Map();
    for (const name of names) {
      const dot = name.lastIndexOf('.');
      if (dot > ROJO_PLUGIN_SECRET_PREFIX.length) map.set(name.slice(dot + 1), name.slice(ROJO_PLUGIN_SECRET_PREFIX.length, dot));
    }
    return map;
  }

  function load() {
    if (known) return known;
    const reading = read();
    known = reading;
    // A read that failed is tried again by the next caller, as before.
    reading.catch(() => { if (known === reading) known = null; });
    return reading;
  }

  /**
   * A secret the map doesn't know is looked up in the store before it is refused: the store is the record, and the
   * map must never refuse what the store has. A hash found there joins the map. @param {string} hash
   * @returns {Promise<string|null>} its machine
   */
  async function fromStore(hash) {
    const map = await load();
    /** @type {string[]} */
    let names = [];
    // A store that can't be read now refuses this request only; the map and the store stay as they are.
    try { names = await store.names(ROJO_PLUGIN_SECRET_PREFIX); } catch { return null; }
    let match = null;
    for (const name of names) {
      const dot = name.lastIndexOf('.');
      if (dot > ROJO_PLUGIN_SECRET_PREFIX.length && same(name.slice(dot + 1), hash)) match = name.slice(ROJO_PLUGIN_SECRET_PREFIX.length, dot);
    }
    if (match && !map.has(hash)) {
      map.set(hash, match);
      activity.event({ type: 'rojo', machine: match, message: `a plugin secret of '${match}' was in the secret store but not in the gateway's memory; it is accepted now` });
    }
    return match;
  }

  /**
   * Which secrets a machine's open Studios may still use: those its listed windows proved, or any of them while one
   * hasn't said (an empty list too: it may still be loading after a restart). key changes when the windows do.
   * @param {string} machine
   */
  function inUse(machine) {
    const listed = windows(machine);
    for (const id of usedBy.keys()) if (id.startsWith(`${machine}:`) && !listed.includes(id)) usedBy.delete(id);
    const hashes = new Set(listed.flatMap((id) => usedBy.get(id) ?? []));
    const unknown = !listed.length || listed.some((id) => !usedBy.has(id));
    return { hashes, unknown, key: listed.map((id) => `${id}=${usedBy.get(id) ?? '?'}`).sort().join(',') };
  }

  /**
   * Drops a machine's secrets beyond ROJO_PLUGIN_SECRETS_PER_MACHINE (oldest first; the newest always stays) that no
   * open Studio may use. One kept for a window is looked at again when that machine's windows change (machineOf).
   * @param {string} machine  the machine the secrets are kept under @param {string} [newest]  the hash just issued
   */
  async function prune(machine, newest) {
    const map = await load();
    const prefix = `${ROJO_PLUGIN_SECRET_PREFIX}${machine}.`;
    const mine = [];
    for (const name of await store.names(prefix)) mine.push({ name, hash: name.slice(prefix.length), at: (await store.meta(name))?.setAt ?? '' });
    mine.sort((a, b) => (a.hash === newest ? 1 : b.hash === newest ? -1 : a.at.localeCompare(b.at)));
    const use = inUse(machine);
    let keptOne = false;
    for (const old of mine.slice(0, Math.max(0, mine.length - ROJO_PLUGIN_SECRETS_PER_MACHINE))) {
      if (use.unknown || use.hashes.has(old.hash)) { keptOne = true; continue; }
      await store.delete(old.name);
      map.delete(old.hash);
    }
    if (keptOne) held.set(machine, use.key); else held.delete(machine);
  }

  /** prune(), one at a time per machine. @param {string} machine @param {string} [newest] */
  function pruneOnce(machine, newest) {
    const run = (pruning.get(machine) ?? Promise.resolve()).then(() => prune(machine, newest));
    const settled = run.catch(() => {});
    pruning.set(machine, settled);
    void settled.then(() => { if (pruning.get(machine) === settled) pruning.delete(machine); });
    return run;
  }

  /**
   * A new secret for a machine's plugin copy. Only its hash is kept; beyond ROJO_PLUGIN_SECRETS_PER_MACHINE the
   * oldest go, except one an open Studio may still use (prune).
   * @param {string} machine @returns {Promise<string>} the secret (written into the plugin file, never logged)
   */
  async function issue(machine) {
    const map = await load();
    const secret = crypto.randomBytes(ROJO_PLUGIN_SECRET_BYTES).toString('hex');
    const hash = sha256(secret);
    const prefix = `${ROJO_PLUGIN_SECRET_PREFIX}${machine}.`;
    try { await store.set(`${prefix}${hash}`, machine); } catch (e) { fallBack(e); await store.set(`${prefix}${hash}`, machine); }
    map.set(hash, machine);
    await pruneOnce(machine, hash);
    return secret;
  }

  /**
   * The machine a secret was issued for, or null (unknown secret, or a machine no longer in the gateway). Every kept
   * hash is compared in constant time. window: the request's studioId stamp; a window of that machine is noted as
   * using this secret.
   * @param {unknown} secret @param {unknown} [window] @returns {Promise<string|null>}
   */
  async function machineOf(secret, window) {
    if (typeof secret !== 'string' || !secret) return null;
    const map = await load();
    const hash = sha256(secret);
    let match = null;
    for (const [kept, machine] of map) if (same(kept, hash)) match = machine;
    if (!match) match = await fromStore(hash);
    if (!match) return null;
    const current = machines().includes(match) ? match : renamed(match);
    if (!current || !machines().includes(current)) return null;
    if (current === match) {
      if (typeof window === 'string' && window.startsWith(`${match}:`)) usedBy.set(window, hash);
      // A secret beyond the count was kept for this machine's windows: look again once they have changed.
      const was = held.get(match);
      if (was !== undefined && !pruning.has(match) && inUse(match).key !== was) void pruneOnce(match).catch(() => {});
    }
    return current;
  }

  /** Every secret of a machine stops working (a machine removed). @param {string} machine */
  async function revoke(machine) {
    const map = await load();
    const prefix = `${ROJO_PLUGIN_SECRET_PREFIX}${machine}.`;
    let n = 0;
    for (const name of await store.names(prefix)) {
      if (await store.delete(name)) n++;
      map.delete(name.slice(prefix.length));
    }
    held.delete(machine);
    return n;
  }

  return { issue, machineOf, revoke, header: ROJO_PLUGIN_SECRET_HEADER };
}
