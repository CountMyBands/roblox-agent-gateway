// @ts-check
// Who is connected to the agent endpoint. The endpoint stays stateless (a
// fresh MCP server per POST), but an initialize gets a session id back in the
// Mcp-Session-Id header (server.js), which clients send on every later
// request. Each session keeps the client's name and version from its
// initialize, when it connected, its last tool call, and the calls it has in
// flight. A session drops out when the client ends it (DELETE /mcp) or after
// NETWORK_MCP_CLIENT_STALE_MINUTES of silence. Calls without a known session
// still show in activeCalls(), as an unnamed agent.
// What leaves this module (list(), activeCalls(), latest(), identityOf()) holds
// names, versions, times and tool names only: never the session id, a header
// or a token. The router writes the session id a call carried into its own
// History entry (orchestrator 2026-12-13: which agent session made a call).
// Each session belongs to one machine (the user, 2026-12-04: "Each device sees
// only the connections on its own device"): its owner is 'hub' for a session
// on the hub's own endpoint, or 'device:<machine>' when its initialize carried
// that paired device's token (ownerOf). list(owner) and latest(owner) answer
// one owner's sessions only; GET /api/clients asks for the caller's own.
// An agent on a paired device calls its app's own endpoint there
// (devices/agentMcp.js), which passes each request over the device link; the
// hub opens that session for 'device:<machine>' (agentEndpoint.js handleLink).
// v2: none: v2 kept no list of connected clients.
import { NETWORK_MCP_CLIENT_DISPLAY_NAMES, NETWORK_MCP_CLIENT_NAME_MAX_CHARS, NETWORK_MCP_CLIENT_STALE_MINUTES } from '../constants/network.js';

const MINUTE_MS = 60 * 1000;

/**
 * @typedef {{tool: string, intent?: string, target?: string, startedAt: string}} InFlight
 * @typedef {object} Session
 * @property {number} n              a plain number for lists (the session id itself never leaves)
 * @property {string|null} name      as shown: the client's title, its known display name, or its name
 * @property {string|null} version
 * @property {string|null} clientName  the initialize's clientInfo.name as sent (trimmed and cut), before any display name
 * @property {string} connectedAt
 * @property {string|null} lastCallAt  its last tool call
 * @property {number} seenAt         ms of its last request of any kind
 * @property {string} owner          the machine it belongs to: HUB_OWNER or 'device:<machine>' (ownerOf)
 * @typedef {{n: number, name: string|null, version: string|null, connectedAt: string, lastCallAt: string|null, inFlight: InFlight[]}} ClientRow
 * @typedef {{tool: string, intent?: string, target?: string, collect?: boolean, client: string|null, startedAt: string}} ActiveCall
 */

/** The owner of the hub's own sessions. */
export const HUB_OWNER = 'hub';

/**
 * Whose sessions a caller sees, and whom a new session belongs to: a paired
 * device's are its own ('device:<machine>'); the hub admin's, and a session
 * with no device token, are the hub's.
 * @param {{hub?: boolean, device?: string}|null|undefined} caller @returns {string}
 */
export function ownerOf(caller) {
  return caller?.device ? `device:${caller.device}` : HUB_OWNER;
}

/** A client-sent string, trimmed and cut, or null. @param {*} v @returns {string|null} */
function clean(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim().slice(0, NETWORK_MCP_CLIENT_NAME_MAX_CHARS);
  return s || null;
}

/**
 * The name to show for an initialize's clientInfo: its title, else the known
 * display name for its name, else its name.
 * @param {*} info @returns {string|null}
 */
export function displayName(info) {
  const title = clean(info?.title);
  if (title) return title;
  const name = clean(info?.name);
  if (!name) return null;
  return /** @type {Record<string, string>} */ (NETWORK_MCP_CLIENT_DISPLAY_NAMES)[name] ?? name;
}

export class Clients {
  /** @param {{now?: () => number}} [o] */
  constructor({ now = Date.now } = {}) {
    this.now = now;
    /** @type {Map<string, Session>} session id → session */
    this.sessions = new Map();
    /** @type {Map<number, {session?: string} & Omit<ActiveCall, 'client'>>} */
    this.calls = new Map();
    this.seq = 0;
    this.callSeq = 0;
    /** @type {Map<string, {name: string, version: string|null, at: string}>} owner → the latest named client heard from, kept after its session ends */
    this.last = new Map();
    /** @type {Set<(id: string) => void>} told when a session ends (closed or dropped as stale) */
    this.endedListeners = new Set();
  }

  /** Calls fn with a session's id when it ends (DELETE /mcp, or dropped as stale). @param {(id: string) => void} fn @returns {() => void} unsubscribe */
  onEnded(fn) {
    this.endedListeners.add(fn);
    return () => { this.endedListeners.delete(fn); };
  }

  /** @param {string} id */
  #ended(id) {
    for (const fn of [...this.endedListeners]) { try { fn(id); } catch { /* a listener's failure never fails the session's end */ } }
  }

  #iso() { return new Date(this.now()).toISOString(); }

  /** @param {Session} s @param {string} at */
  #heard(s, at) {
    if (s.name) this.last.set(s.owner, { name: s.name, version: s.version, at });
  }

  /**
   * A client initialized: records its name and version under its new session id.
   * @param {string} id @param {*} clientInfo the initialize request's params.clientInfo
   * @param {string} [owner] the machine it belongs to (ownerOf); the hub's by default
   */
  open(id, clientInfo, owner = HUB_OWNER) {
    const at = this.#iso();
    this.seq += 1;
    /** @type {Session} */
    const s = { n: this.seq, name: displayName(clientInfo), clientName: clean(clientInfo?.name), version: clean(clientInfo?.version), connectedAt: at, lastCallAt: null, seenAt: this.now(), owner };
    this.sessions.set(id, s);
    this.#heard(s, at);
    this.#prune();
  }

  /** Any request in a session keeps it listed. @param {string|undefined} id */
  seen(id) {
    const s = id ? this.sessions.get(id) : undefined;
    if (s) s.seenAt = this.now();
  }

  /** The shown name of a session's client, or null. @param {string|undefined} id */
  nameOf(id) {
    return (id && this.sessions.get(id)?.name) || null;
  }

  /**
   * What a session's initialize said about its client, for a call's History
   * entry: clientInfo.name and .version as sent, or null for an unknown session.
   * @param {string|undefined} id @returns {{name: string|null, version: string|null}|null}
   */
  identityOf(id) {
    const s = id ? this.sessions.get(id) : undefined;
    return s ? { name: s.clientName, version: s.version } : null;
  }

  /**
   * A tool call started. A known session's lastCallAt moves; the call is in
   * flight until end().
   * @param {string|undefined} id session id, if the request had one
   * @param {string} tool @param {{intent?: string, target?: string, collect?: boolean}} [o] collect: it only collects a background run's answer
   * @returns {number} the call's handle for end()
   */
  begin(id, tool, { intent, target, collect } = {}) {
    const at = this.#iso();
    const s = id ? this.sessions.get(id) : undefined;
    if (s) { s.lastCallAt = at; s.seenAt = this.now(); this.#heard(s, at); }
    this.callSeq += 1;
    this.calls.set(this.callSeq, { ...(s ? { session: id } : {}), tool, ...(intent ? { intent } : {}), ...(target ? { target } : {}), ...(collect ? { collect: true } : {}), startedAt: at });
    return this.callSeq;
  }

  /** @param {number} handle */
  end(handle) {
    this.calls.delete(handle);
  }

  /** The paired device a session came through ('device:<machine>' owners), or null for the hub's. @param {string|undefined} id @returns {string|null} */
  deviceOf(id) {
    const owner = id ? this.sessions.get(id)?.owner : undefined;
    return owner?.startsWith('device:') ? owner.slice('device:'.length) : null;
  }

  /** Whether a session is listed and belongs to owner. @param {string} id @param {string} owner */
  owns(id, owner) {
    return this.sessions.get(id)?.owner === owner;
  }

  /**
   * Whether owner may use a session id: its own, or one nobody holds, which becomes its own with no client name (its
   * initialize was before the hub restarted, or the session was dropped as stale). false: another machine's.
   * @param {string} id @param {string} owner @returns {boolean}
   */
  adopt(id, owner) {
    if (!this.sessions.has(id)) this.open(id, null, owner);
    return this.owns(id, owner);
  }

  /** The client ended its session (DELETE /mcp). @param {string|undefined} id @returns {boolean} whether it was known */
  close(id) {
    const known = Boolean(id) && this.sessions.delete(/** @type {string} */ (id));
    if (known) this.#ended(/** @type {string} */ (id));
    return known;
  }

  /**
   * Connected clients, most recently heard from first: one owner's only, or
   * every session when no owner is given (the gateway's own use).
   * @param {string} [owner] @returns {ClientRow[]}
   */
  list(owner) {
    this.#prune();
    const rows = [...this.sessions.entries()].filter(([, s]) => owner === undefined || s.owner === owner).map(([id, s]) => ({
      n: s.n, name: s.name, version: s.version, connectedAt: s.connectedAt, lastCallAt: s.lastCallAt,
      inFlight: [...this.calls.values()].filter((c) => c.session === id).map(({ session: _s, ...c }) => c),
      seenAt: s.seenAt,
    }));
    return rows.sort((a, b) => b.seenAt - a.seenAt).map(({ seenAt: _t, ...r }) => r);
  }

  /**
   * What a caller of GET /api/clients sees: its own machine's sessions and
   * latest client only (the hub admin the hub's, a device its own).
   * @param {{hub?: boolean, device?: string}|null|undefined} caller
   */
  seenBy(caller) {
    const owner = ownerOf(caller);
    return { clients: this.list(owner), latest: this.latest(owner) };
  }

  /** Every call in flight, with its client's name (null when it had no known session). @returns {ActiveCall[]} */
  activeCalls() {
    return [...this.calls.values()].map(({ session, ...c }) => ({ ...c, client: this.nameOf(session) }));
  }

  /** The latest named client an owner's sessions heard from, even after its session ended. @param {string} [owner] the hub's by default */
  latest(owner = HUB_OWNER) {
    const l = this.last.get(owner);
    return l ? { ...l } : null;
  }

  /** Drops sessions silent for NETWORK_MCP_CLIENT_STALE_MINUTES with nothing in flight. */
  #prune() {
    const cutoff = this.now() - NETWORK_MCP_CLIENT_STALE_MINUTES * MINUTE_MS;
    const busy = new Set([...this.calls.values()].map((c) => c.session).filter(Boolean));
    for (const [id, s] of this.sessions) if (s.seenAt < cutoff && !busy.has(id)) { this.sessions.delete(id); this.#ended(id); }
  }
}
