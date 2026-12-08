// @ts-check
// Each machine's plugin secret: written into that machine's copy of the
// gateway's plugin at install (plugin/model.js), sent by the plugin on every
// request in ROJO_PLUGIN_SECRET_HEADER (plugin/src/GatewayAuth.lua), and kept
// here only as its SHA-256, in the secret store, the way device tokens are
// (core/auth.js): '<ROJO_PLUGIN_SECRET_PREFIX><machine>.<hash>' → machine.
// machineOf() is what the plugin API checks (manager.js), and what a relay in
// front of `rojo serve` can check: the secret names the machine.
import crypto from 'node:crypto';
import { MemorySecretStore, SecretsUnavailable } from '../../secrets/index.js';
import {
  ROJO_PLUGIN_SECRET_BYTES, ROJO_PLUGIN_SECRET_HEADER, ROJO_PLUGIN_SECRET_IN_USE_HOURS, ROJO_PLUGIN_SECRET_PREFIX, ROJO_PLUGIN_SECRET_TOUCH_MINUTES,
  ROJO_PLUGIN_SECRETS_PER_MACHINE,
} from '../../constants/rojo.js';

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;

/** @param {string} value */
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

/** Equal strings, compared in constant time. @param {string} a @param {string} b */
function same(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * @param {{secrets?: import('../../secrets/index.js').SecretStore|null, activity: import('../../core/activity.js').Activity, machines: () => string[], now?: () => number, renamed?: (name: string) => string|null}} o
 *   secrets: the gateway's store (unset: one in memory, for this run only); machines: the machines a secret may name;
 *   renamed: the machine an old id now names (machines/rename.js), for a secret kept under it
 */
export function createPluginSecrets({ secrets, activity, machines, now = Date.now, renamed = () => null }) {
  /** @type {import('../../secrets/index.js').SecretStore} */
  let store = secrets ?? new MemorySecretStore();
  /** hash → machine, read from the store once, then kept in step. @type {Map<string, string>|null} */
  let known = null;
  /** hash → when this run last refreshed its time in the store (ROJO_PLUGIN_SECRET_TOUCH_MINUTES). @type {Map<string, number>} */
  const touched = new Map();

  /** @param {unknown} e */
  function fallBack(e) {
    if (!(e instanceof SecretsUnavailable) || store instanceof MemorySecretStore) throw e;
    activity.event({ type: 'rojo', message: `plugin secrets not kept in the secret store (${e.message}); this run's installs work until the gateway restarts` });
    store = new MemorySecretStore();
  }

  async function load() {
    if (known) return known;
    /** @type {string[]} */
    let names = [];
    try { names = await store.names(ROJO_PLUGIN_SECRET_PREFIX); } catch (e) { fallBack(e); }
    known = new Map();
    for (const name of names) {
      const dot = name.lastIndexOf('.');
      if (dot > ROJO_PLUGIN_SECRET_PREFIX.length) known.set(name.slice(dot + 1), name.slice(ROJO_PLUGIN_SECRET_PREFIX.length, dot));
    }
    return known;
  }

  /**
   * A new secret for a machine's plugin copy. Only its hash is kept; beyond
   * ROJO_PLUGIN_SECRETS_PER_MACHINE the least lately used go, except one used
   * within ROJO_PLUGIN_SECRET_IN_USE_HOURS (a Studio still running that copy).
   * @param {string} machine @returns {Promise<string>} the secret (written into the plugin file, never logged)
   */
  async function issue(machine) {
    const map = await load();
    const secret = crypto.randomBytes(ROJO_PLUGIN_SECRET_BYTES).toString('hex');
    const hash = sha256(secret);
    const prefix = `${ROJO_PLUGIN_SECRET_PREFIX}${machine}.`;
    try { await store.set(`${prefix}${hash}`, machine); } catch (e) { fallBack(e); await store.set(`${prefix}${hash}`, machine); }
    map.set(hash, machine);
    const mine = [];
    for (const name of await store.names(prefix)) mine.push({ name, at: (await store.meta(name))?.setAt ?? '' });
    // Oldest first; the one just written always stays.
    mine.sort((a, b) => (a.name.endsWith(hash) ? 1 : b.name.endsWith(hash) ? -1 : a.at.localeCompare(b.at)));
    for (const old of mine.slice(0, Math.max(0, mine.length - ROJO_PLUGIN_SECRETS_PER_MACHINE))) {
      if (now() - (Date.parse(old.at) || 0) < ROJO_PLUGIN_SECRET_IN_USE_HOURS * HOUR) continue;
      await store.delete(old.name);
      map.delete(old.name.slice(prefix.length));
    }
    return secret;
  }

  /**
   * The machine a secret was issued for, or null (unknown secret, or a
   * machine no longer in the gateway). Every kept hash is compared in constant time.
   * @param {unknown} secret @returns {Promise<string|null>}
   */
  async function machineOf(secret) {
    if (typeof secret !== 'string' || !secret) return null;
    const map = await load();
    const hash = sha256(secret);
    let match = null;
    for (const [kept, machine] of map) if (same(kept, hash)) match = machine;
    if (match) await touch(match, hash);
    if (!match) return null;
    if (machines().includes(match)) return match;
    const current = renamed(match);
    return current && machines().includes(current) ? current : null;
  }

  /**
   * A secret in use: its time in the store is set again, at most every ROJO_PLUGIN_SECRET_TOUCH_MINUTES, so issue()
   * keeps it (ROJO_PLUGIN_SECRET_IN_USE_HOURS). @param {string} machine @param {string} hash
   */
  async function touch(machine, hash) {
    const last = touched.get(hash);
    if (last !== undefined && now() - last < ROJO_PLUGIN_SECRET_TOUCH_MINUTES * MINUTE) return;
    touched.set(hash, now());
    try { await store.set(`${ROJO_PLUGIN_SECRET_PREFIX}${machine}.${hash}`, machine); } catch { /* kept as it was: only its age is not refreshed */ }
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
    return n;
  }

  return { issue, machineOf, revoke, header: ROJO_PLUGIN_SECRET_HEADER };
}
