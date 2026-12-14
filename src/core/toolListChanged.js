// @ts-check
// Telling agents' MCP clients that the gateway's tool list changed
// (TOOLS_LIST_CHANGED_NOTIFY). A client lists tools once, when its session
// starts, and never again unless the server says notifications/tools/list_changed;
// without it a session started before an update or a settings change never sees
// a new tool, and keeps offering one that is gone.
//
// Each session's last tools/list is remembered by its signature (the tool names
// and input schemas, not the descriptions, which carry live text), on disk
// (TOOLS_LIST_CHANGED_FILE), so a gateway started by an update or a hub restart
// still knows what each running session saw. When a session's list now differs,
// it is told once per new list:
//   - on its GET /mcp stream (the stream a Streamable HTTP client opens to hear
//     from the server; server.js), as soon as the stream opens and whenever the
//     settings change the list;
//   - on the answer stream of its next tool call (agentEndpoint.js), which also
//     reaches a session with no GET stream: a paired device's agent, or a call
//     the doorway held through the update.
// No waits, retries or caps: a stream that is gone is dropped; the next call tells.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './files.js';
import { TOOLS_LIST_CHANGED_NOTIFY, TOOLS_LIST_CHANGED_FILE, TOOLS_LIST_CHANGED_KEEP_MS } from '../constants/tools.js';

/** The notification (MCP protocol). */
export const LIST_CHANGED = Object.freeze({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
const HASH_CHARS = 16; // not-a-rule: enough of a sha-256 to tell two lists apart

/**
 * A tool list's signature: names and input schemas, in name order.
 * @param {{name: string, inputSchema?: *}[]} tools
 */
export function signatureOf(tools) {
  const parts = [...tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map((t) => [t.name, t.inputSchema ?? null]);
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, HASH_CHARS);
}

/**
 * @typedef {{write: (text: string) => *}} Stream   an open GET /mcp stream (an http.ServerResponse)
 * @param {{tools: () => {name: string, inputSchema?: *}[], dataDir?: string|null, now?: () => number}} o
 *   tools: the list a tools/list answers now; dataDir: where the signatures are kept (none: memory only, tests)
 */
export function createToolListWatch({ tools, dataDir = null, now = Date.now }) {
  const file = dataDir ? path.join(dataDir, TOOLS_LIST_CHANGED_FILE) : null;
  /** @type {Map<string, {sig: string, at: number}>} session → the list it last fetched, and when */
  const listed = load();
  /** @type {Map<string, string>} session → the list it was last told about (told once per list) */
  const told = new Map();
  /** @type {Map<string, Set<Stream>>} session → its open GET /mcp streams */
  const streams = new Map();

  /** @returns {Map<string, {sig: string, at: number}>} */
  function load() {
    /** @type {Map<string, {sig: string, at: number}>} */
    const out = new Map();
    if (!file) return out;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      // TOOLS_LIST_CHANGED_KEEP_MS: a session nobody has listed in that long is not kept.
      for (const [id, v] of Object.entries(raw?.sessions ?? {})) {
        if (typeof v?.sig === 'string' && Number.isFinite(v?.at) && now() - v.at < TOOLS_LIST_CHANGED_KEEP_MS) out.set(id, { sig: v.sig, at: v.at });
      }
    } catch { /* none yet, or unreadable: every session counts as never listed */ }
    return out;
  }

  function save() {
    if (!file) return;
    try { writeFileAtomic(file, `${JSON.stringify({ sessions: Object.fromEntries(listed) })}\n`); } catch { /* the next listing writes it again */ }
  }

  /** A session fetched the list (tools/list): what it now knows. @param {string|undefined} session @param {{name: string, inputSchema?: *}[]} list */
  function noteListed(session, list) {
    if (!session) return;
    const sig = signatureOf(list);
    told.set(session, sig);
    const before = listed.get(session);
    listed.set(session, { sig, at: now() });
    if (before?.sig !== sig) save();
  }

  /**
   * Whether to tell the session now: it listed before, its list differs from that, and it was not told about this
   * list yet. Marks it told. @param {string|undefined} session
   */
  function due(session) {
    if (!TOOLS_LIST_CHANGED_NOTIFY || !session) return false;
    const last = listed.get(session);
    if (!last) return false;
    const sig = signatureOf(tools());
    if (sig === last.sig || told.get(session) === sig) return false;
    told.set(session, sig);
    return true;
  }

  /** @param {Stream} stream */
  const send = (stream) => { try { stream.write(`event: message\ndata: ${JSON.stringify(LIST_CHANGED)}\n\n`); } catch { /* gone: its close drops it */ } };

  /**
   * A session's GET /mcp stream opened: kept until detach(), and told at once when its list changed meanwhile (the
   * gateway restarted or updated under it). @param {string} session @param {Stream} stream @returns {() => void} detach
   */
  function attach(session, stream) {
    let set = streams.get(session);
    if (!set) streams.set(session, (set = new Set()));
    set.add(stream);
    if (due(session)) send(stream);
    return () => {
      set.delete(stream);
      if (!set.size && streams.get(session) === set) streams.delete(session);
    };
  }

  /** The list may have changed (settings): tells each session with an open stream whose list differs. */
  function poke() {
    for (const [session, set] of streams) if (due(session)) for (const stream of set) send(stream);
  }

  /** A session ended (DELETE /mcp): forgotten. An idle one is kept until TOOLS_LIST_CHANGED_KEEP_MS. @param {string} session */
  function forget(session) {
    told.delete(session);
    if (listed.delete(session)) save();
  }

  return { noteListed, due, attach, poke, forget, streamCount: () => [...streams.values()].reduce((n, s) => n + s.size, 0) };
}

/** @typedef {ReturnType<typeof createToolListWatch>} ToolListWatch */
