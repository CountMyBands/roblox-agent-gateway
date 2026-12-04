// @ts-check
// Who is connected to the agent endpoint. The endpoint stays stateless (a
// fresh MCP server per POST), but an initialize gets a session id back in the
// Mcp-Session-Id header (server.js), which clients send on every later
// request. Each session keeps the client's name and version from its
// initialize, when it connected, its last tool call, and the calls it has in
// flight. A session drops out when the client ends it (DELETE /mcp) or after
// NETWORK_MCP_CLIENT_STALE_MINUTES of silence. Calls without a known session
// still show in activeCalls(), as an unnamed agent.
// What leaves this module (list(), activeCalls(), latest()) holds names, times
// and tool names only: never the session id, a header or a token.
// v2: none: v2 kept no list of connected clients.
import { NETWORK_MCP_CLIENT_DISPLAY_NAMES, NETWORK_MCP_CLIENT_NAME_MAX_CHARS, NETWORK_MCP_CLIENT_STALE_MINUTES } from '../constants/network.js';

const MINUTE_MS = 60 * 1000;

/**
 * @typedef {{tool: string, intent?: string, target?: string, startedAt: string}} InFlight
 * @typedef {object} Session
 * @property {number} n              a plain number for lists (the session id itself never leaves)
 * @property {string|null} name      as shown: the client's title, its known display name, or its name
 * @property {string|null} version
 * @property {string} connectedAt
 * @property {string|null} lastCallAt  its last tool call
 * @property {number} seenAt         ms of its last request of any kind
 * @typedef {{n: number, name: string|null, version: string|null, connectedAt: string, lastCallAt: string|null, inFlight: InFlight[]}} ClientRow
 * @typedef {{tool: string, intent?: string, target?: string, client: string|null, startedAt: string}} ActiveCall
 */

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
    /** @type {{name: string, version: string|null, at: string}|null} the latest named client heard from, kept after its session ends */
    this.last = null;
  }

  #iso() { return new Date(this.now()).toISOString(); }

  /** @param {Session} s @param {string} at */
  #heard(s, at) {
    if (s.name) this.last = { name: s.name, version: s.version, at };
  }

  /**
   * A client initialized: records its name and version under its new session id.
   * @param {string} id @param {*} clientInfo the initialize request's params.clientInfo
   */
  open(id, clientInfo) {
    const at = this.#iso();
    this.seq += 1;
    /** @type {Session} */
    const s = { n: this.seq, name: displayName(clientInfo), version: clean(clientInfo?.version), connectedAt: at, lastCallAt: null, seenAt: this.now() };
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
   * A tool call started. A known session's lastCallAt moves; the call is in
   * flight until end().
   * @param {string|undefined} id session id, if the request had one
   * @param {string} tool @param {{intent?: string, target?: string}} [o]
   * @returns {number} the call's handle for end()
   */
  begin(id, tool, { intent, target } = {}) {
    const at = this.#iso();
    const s = id ? this.sessions.get(id) : undefined;
    if (s) { s.lastCallAt = at; s.seenAt = this.now(); this.#heard(s, at); }
    this.callSeq += 1;
    this.calls.set(this.callSeq, { ...(s ? { session: id } : {}), tool, ...(intent ? { intent } : {}), ...(target ? { target } : {}), startedAt: at });
    return this.callSeq;
  }

  /** @param {number} handle */
  end(handle) {
    this.calls.delete(handle);
  }

  /** The client ended its session (DELETE /mcp). @param {string|undefined} id @returns {boolean} whether it was known */
  close(id) {
    return Boolean(id) && this.sessions.delete(/** @type {string} */ (id));
  }

  /** Connected clients, most recently heard from first. @returns {ClientRow[]} */
  list() {
    this.#prune();
    const rows = [...this.sessions.entries()].map(([id, s]) => ({
      n: s.n, name: s.name, version: s.version, connectedAt: s.connectedAt, lastCallAt: s.lastCallAt,
      inFlight: [...this.calls.values()].filter((c) => c.session === id).map(({ session: _s, ...c }) => c),
      seenAt: s.seenAt,
    }));
    return rows.sort((a, b) => b.seenAt - a.seenAt).map(({ seenAt: _t, ...r }) => r);
  }

  /** Every call in flight, with its client's name (null when it had no known session). @returns {ActiveCall[]} */
  activeCalls() {
    return [...this.calls.values()].map(({ session, ...c }) => ({ ...c, client: this.nameOf(session) }));
  }

  /** The latest named client heard from, even after its session ended. */
  latest() {
    return this.last ? { ...this.last } : null;
  }

  /** Drops sessions silent for NETWORK_MCP_CLIENT_STALE_MINUTES with nothing in flight. */
  #prune() {
    const cutoff = this.now() - NETWORK_MCP_CLIENT_STALE_MINUTES * MINUTE_MS;
    const busy = new Set([...this.calls.values()].map((c) => c.session).filter(Boolean));
    for (const [id, s] of this.sessions) if (s.seenAt < cutoff && !busy.has(id)) this.sessions.delete(id);
  }
}
