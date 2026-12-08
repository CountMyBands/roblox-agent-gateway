// @ts-check
// Who is calling the dashboard API. Not an Origin check (docs/REBUILD-PLAN.md
// §3.3): the hub's own dashboard holds a random per-install admin token, kept
// in the secret store and sent as a header (NETWORK_ADMIN_TOKEN_HEADER); a
// paired device holds a scoped token of its own, sent as a Bearer header and
// stored only as its hash (DEVICES_TOKENS_HASHED_ONLY). Anything else is no
// caller at all. Callers are the shape the features take:
//   {hub: true} | {device: '<machine name>'}
// v2: lib/dashboard-auth.js, lib/request-guard.js, lib/devices.js (tokens).
import crypto from 'node:crypto';
import { errorText } from '../machines/backend.js';
import { NETWORK_ADMIN_TOKEN_BYTES, NETWORK_ADMIN_TOKEN_HEADER, NETWORK_ADMIN_TOKEN_SECRET_NAME } from '../constants/network.js';
import { DEVICES_MAX_TOKENS_PER_DEVICE, DEVICES_TOKEN_BYTES, DEVICES_TOKEN_SECRET_PREFIX } from '../constants/devices.js';

/**
 * @typedef {import('../secrets/index.js').SecretStore} SecretStore
 * @typedef {import('./activity.js').Activity} Activity
 * @typedef {{hub: true, device?: undefined}|{device: string, hub?: undefined}} Caller
 */

/** @param {string} value */
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

/** Equal strings, compared in constant time. @param {string} a @param {string} b */
function same(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * The per-install admin token: the one kept in the secret store, made the
 * first time. A store that cannot be used (the OS keychain outside the app)
 * gives a token for this run only, and says so in Activity.
 * @param {SecretStore} secrets @param {Activity} activity @returns {Promise<string>}
 */
export async function loadAdminToken(secrets, activity) {
  try {
    const kept = await secrets.get(NETWORK_ADMIN_TOKEN_SECRET_NAME);
    if (kept) return kept;
    const made = crypto.randomBytes(NETWORK_ADMIN_TOKEN_BYTES).toString('hex');
    await secrets.set(NETWORK_ADMIN_TOKEN_SECRET_NAME, made);
    return made;
  } catch (e) {
    activity.event({ type: 'auth', message: `admin token not kept in the secret store (${errorText(e)}); using one for this run` });
    return crypto.randomBytes(NETWORK_ADMIN_TOKEN_BYTES).toString('hex');
  }
}

/**
 * @param {{secrets: SecretStore, adminToken: string, machines: () => string[], renamed?: (name: string) => string|null}} o
 *   machines: the machine names a device token may be issued for
 *   renamed: the machine an old id now names (machines/rename.js), for a token kept under it when the start's rename
 *   could not move the secret store
 */
export function createAuth({ secrets, adminToken, machines, renamed = () => null }) {
  /**
   * The caller a request's headers prove, or null.
   * @param {{headers: Record<string, string|string[]|undefined>}} req @returns {Promise<Caller|null>}
   */
  async function callerOf(req) {
    const admin = req.headers[NETWORK_ADMIN_TOKEN_HEADER];
    if (typeof admin === 'string' && admin && same(admin, adminToken)) return { hub: true };
    const auth = req.headers.authorization;
    const bearer = typeof auth === 'string' && /^Bearer\s+(\S+)$/i.exec(auth)?.[1];
    if (!bearer) return null;
    const hash = sha256(bearer);
    let names = [];
    try { names = await secrets.names(DEVICES_TOKEN_SECRET_PREFIX); } catch { return null; }
    // Every kept hash is compared, in constant time (DEVICES_TOKENS_HASHED_ONLY).
    let match = null;
    for (const n of names) if (same(n.slice(-hash.length), hash) && n.at(-hash.length - 1) === '.') match = n;
    if (!match) return null;
    const machine = match.slice(DEVICES_TOKEN_SECRET_PREFIX.length, -(hash.length + 1));
    if (machines().includes(machine)) return { device: machine };
    const current = renamed(machine);
    return current && machines().includes(current) ? { device: current } : null;
  }

  /**
   * A new scoped token for a machine's dashboard, shown once. Only its hash
   * is kept; beyond DEVICES_MAX_TOKENS_PER_DEVICE the oldest are dropped.
   * newMachine: pairing issues the token just before it adds the machine, so
   * a secret store that fails leaves no machine behind (callerOf still
   * accepts the token only once the machine exists).
   * @param {string} machine @param {{newMachine?: boolean}} [o] @returns {Promise<string>}
   */
  async function issueDeviceToken(machine, { newMachine = false } = {}) {
    if (!newMachine && !machines().includes(machine)) throw new Error(`No machine is named '${machine}'.`);
    const token = crypto.randomBytes(DEVICES_TOKEN_BYTES).toString('hex');
    const prefix = `${DEVICES_TOKEN_SECRET_PREFIX}${machine}.`;
    await secrets.set(`${prefix}${sha256(token)}`, machine);
    const mine = [];
    for (const name of await secrets.names(prefix)) mine.push({ name, at: (await secrets.meta(name))?.setAt ?? '' });
    mine.sort((a, b) => a.at.localeCompare(b.at));
    for (const old of mine.slice(0, Math.max(0, mine.length - DEVICES_MAX_TOKENS_PER_DEVICE))) await secrets.delete(old.name);
    return token;
  }

  /**
   * Revokes every token of a machine, or every one but keep (a token just issued: a re-pair).
   * @param {string} machine @param {{keep?: string}} [o] @returns {Promise<number>} how many
   */
  async function revokeDeviceTokens(machine, { keep } = {}) {
    const kept = keep ? `${DEVICES_TOKEN_SECRET_PREFIX}${machine}.${sha256(keep)}` : null;
    let n = 0;
    for (const name of await secrets.names(`${DEVICES_TOKEN_SECRET_PREFIX}${machine}.`)) if (name !== kept && await secrets.delete(name)) n++;
    return n;
  }

  /** Revokes one token of a machine. @param {string} machine @param {string} token @returns {Promise<boolean>} */
  const revokeDeviceToken = (machine, token) => secrets.delete(`${DEVICES_TOKEN_SECRET_PREFIX}${machine}.${sha256(token)}`);

  /** Whether the hub keeps any token for a machine (only hashes are looked at; never a token). @param {string} machine @returns {Promise<boolean>} */
  async function hasDeviceToken(machine) {
    try { return (await secrets.names(`${DEVICES_TOKEN_SECRET_PREFIX}${machine}.`)).length > 0; } catch { return true; }
  }

  return { callerOf, issueDeviceToken, revokeDeviceTokens, revokeDeviceToken, hasDeviceToken, header: NETWORK_ADMIN_TOKEN_HEADER };
}

/** @typedef {ReturnType<typeof createAuth>} Auth */
