// @ts-check
// The agent endpoint on a paired device (DEVICES_AGENT_MCP_VIA_LINK): an
// agent on this machine connects to http://127.0.0.1:<port>/mcp here (the
// hub's gateway port, network.port, as its welcome says, so an agent's config
// reads the same on every machine), with no token in its config. Each request goes to the hub over this
// machine's device link (client.js agent()), where the hub's own agent
// endpoint runs it as this device: the same tools, rules, observe-mode
// refusals and Activity, and the session listed under this machine only.
//
// A call that comes while the link is down (the hub restarts) waits here, as
// one on the hub waits in its doorway, and goes out once the app reconnects, in
// the order the calls came. It waits at most until NETWORK_DOORWAY_HOLD_MS after
// the link dropped, whenever it came: on a machine that has been offline for
// longer, a call fails at once with one line saying why
// (DEVICES_AGENT_MCP_LINK_DOWN_TEXT, HTTP 503). So does every call while this
// machine is not paired, the hub refuses it, or the app stops. A call its agent
// cancels or hangs up on is never sent. A call whose link drops after it went
// out may have run on the hub: it is never sent again, and its agent is told so
// (DEVICES_AGENT_MCP_LINK_CUT_TEXT, HTTP 502).
//
// A client that takes a stream gets the hub's answer in parts as they come:
// its keep-alives (NETWORK_MCP_KEEPALIVE_MS) and a tool's progress while the
// call runs, then the result. An older hub sends the whole answer at the end.
//
// A call the hub holds for a pending update (503 with NETWORK_DRAINING_HEADER:
// NETWORK_DRAINING_UPDATE, APP_UPDATE_QUEUES_HELD_CALLS) did not run: this
// endpoint holds it as the hub's doorway does, asking again every
// NETWORK_DOORWAY_UPDATE_RETRY_MS while the hub says so, then through the
// hub's restart (the link drops), so the new gateway runs it.
//
// While a tool call is held, for either, and its client takes a stream, the
// answer opens as a stream that says every NETWORK_MCP_KEEPALIVE_MS what the
// call waits for (a client gives up on 300 s of silence), and the hub's answer
// goes out on it. Any other request waits without a word: the first answer's
// headers count for those.
//
// Bound to 127.0.0.1 only, and it answers only to a loopback Host
// (NETWORK_GUARD_LOOPBACK_HOST), so a web page that rebinds its own name to
// this machine cannot use it. Nothing here sees or sends the device token:
// the link carries it.
// v2: none: v2's device agents called the hub's device port with a token.
import express from 'express';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { LOOPBACK_NAMES, hostName } from '../core/server.js';
import { AGENT_HEADERS, SESSION_HEADER, sessionIdOf } from '../core/agentEndpoint.js';
import { errorText } from '../machines/backend.js';
import { ruleDefault } from '../rules/defaults.js';
import { fill } from '../core/text.js';
import {
  NETWORK_GUARD_LOOPBACK_HOST, NETWORK_GUARD_LOOPBACK_HOST_TEXT, NETWORK_JSON_BODY_LIMIT_BYTES, NETWORK_DRAINING_HEADER, NETWORK_DRAINING_UPDATE,
  NETWORK_DOORWAY_UPDATE_RETRY_MS, NETWORK_DOORWAY_RETRY_MS, NETWORK_DOORWAY_HOLD_MS, NETWORK_DOORWAY_HOLD_MS_TEXT, NETWORK_DOORWAY_UPDATE_HOLD_TEXT,
  NETWORK_MCP_KEEPALIVE_MS,
} from '../constants/network.js';

const FORBIDDEN = 403; // not-a-rule: HTTP status
const NOT_ALLOWED = 405; // not-a-rule: HTTP status
const UNAVAILABLE = 503; // not-a-rule: HTTP status
const BAD_GATEWAY = 502; // not-a-rule: HTTP status
const FAILED = 500; // not-a-rule: HTTP status
const OK = 200; // not-a-rule: HTTP status
const ACCEPTED = 202; // not-a-rule: HTTP status
const SECOND = 1000; // not-a-rule: ms per second
const LOGGER = 'agent-gateway'; // not-a-rule: the logger name on log notifications, as keepAlive.js

/** One SSE event carrying a JSON-RPC message (MCP Streamable HTTP). @param {*} message */
const sseEvent = (message) => `event: message\ndata: ${typeof message === 'string' ? message : JSON.stringify(message)}\n\n`;
/** @param {{status: number, headers?: Record<string, string>}} reply */
const heldForUpdate = (reply) => reply.status === UNAVAILABLE && reply.headers?.[NETWORK_DRAINING_HEADER] === NETWORK_DRAINING_UPDATE;

/**
 * The port the agent endpoint takes: the hub's gateway port (its welcome's agentPort, kept with the pairing), else
 * network.port's default before the hub has said.
 * @param {number|null} [hubPort] the hub's network.port, as it last said
 * @returns {number}
 */
export function resolveAgentMcpPort(hubPort = null) {
  return hubPort ?? ruleDefault('network.port');
}

/**
 * One JSON-RPC error as the whole answer (an event on the stream when a held call already opened one).
 * @param {import('express').Response} res @param {number} status @param {string} message @param {*} [id]
 */
function rpcError(res, status, message, id = null) {
  const payload = { jsonrpc: '2.0', id, error: { code: ErrorCode.ConnectionClosed, message } };
  if (res.headersSent) { if (!res.writableEnded) res.end(sseEvent(payload)); return; }
  res.status(status).json(payload);
}

/**
 * The hub's answer on a stream already opened (a held call's, or one whose first parts came): an SSE body (or what is
 * left of a streamed one) as it is, a JSON-RPC one as one event, anything else as a JSON-RPC error.
 * @param {import('express').Response} res @param {{status: number, headers?: Record<string, string>, body: string, streamed?: boolean}} reply @param {*} id
 */
function intoStream(res, reply, id) {
  if (reply.streamed || String(reply.headers?.['content-type'] ?? '').includes('text/event-stream')) { res.end(reply.body); return; }
  let parsed = null;
  try { parsed = JSON.parse(reply.body); } catch { /* not JSON */ }
  const first = Array.isArray(parsed) ? parsed[0] : parsed;
  if (first && typeof first === 'object' && first.jsonrpc) {
    // An error the hub's link made names no request; on a stream only the id ties it to the call.
    res.end(sseEvent(first.error && first.id === null ? { ...first, id } : reply.body));
    return;
  }
  rpcError(res, reply.status, String(first?.error ?? reply.body) || `HTTP ${reply.status}`, id);
}

/**
 * Starts the endpoint and tells the client its address (the hub shows it in
 * this machine's Connect window).
 * @param {{client: import('./client.js').DeviceClient, port?: number, log?: (line: string) => void,
 *   timing?: {updateRetryMs?: number, retryMs?: number, holdMs?: number, keepAliveMs?: number}}} o
 *   port: default resolveAgentMcpPort(); tests and the demo pass 0 for a free one;
 *   timing: tests only (defaults NETWORK_DOORWAY_UPDATE_RETRY_MS, NETWORK_DOORWAY_RETRY_MS, NETWORK_DOORWAY_HOLD_MS, NETWORK_MCP_KEEPALIVE_MS)
 * @returns {Promise<{url: string, port: number, close: () => Promise<void>}>}
 */
export async function startAgentMcp({ client, port = resolveAgentMcpPort(), log = () => {}, timing = {} }) {
  const { updateRetryMs = NETWORK_DOORWAY_UPDATE_RETRY_MS, retryMs = NETWORK_DOORWAY_RETRY_MS, holdMs = NETWORK_DOORWAY_HOLD_MS, keepAliveMs = NETWORK_MCP_KEEPALIVE_MS } = timing;
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    if (!NETWORK_GUARD_LOOPBACK_HOST || LOOPBACK_NAMES.has(hostName(req.headers.host))) { next(); return; }
    res.status(FORBIDDEN).json({ error: NETWORK_GUARD_LOOPBACK_HOST_TEXT });
  });

  // ---- calls that wait for the link
  const linkUp = () => client.hubOrigin() !== null;
  /** When calls stopped getting through (the link dropped, or this endpoint opened without one); null: they get through. @type {number|null} */
  let since = null;
  let wasUp = false;
  /** The hub refused this machine: it is asked again and again, and nothing waits for that. */
  let refused = false;
  const note = () => {
    const { state } = client.state;
    const up = linkUp();
    if (state === 'refused') refused = true; else if (up || state === 'unpaired') refused = false;
    if (state === 'unpaired' || (up && !wasUp)) since = null; else if (!up) since ??= Date.now();
    wasUp = up;
  };
  /** Whether a call waits no longer. */
  const over = () => refused || ['unpaired', 'stopped'].includes(client.state.state) || (since !== null && Date.now() - since >= holdMs);
  /** What sends each waiting call on, in the order the calls came. @type {(() => void)[]} */
  let waiting = [];
  const look = () => {
    note();
    if (!waiting.length || !(linkUp() || over())) return;
    // All at once: each goes on in this order, and sends before the next one does.
    for (const go of waiting.splice(0)) go();
  };
  const looking = setInterval(look, retryMs);
  looking.unref();
  /**
   * The calls held now, for the link or an update. asleep: nothing of it is on its way to the hub.
   * @typedef {{session: string|undefined, id: *, asleep: boolean, cancelled: boolean, leave: () => void}} Held
   * @type {Set<Held>}
   */
  const held = new Set();
  /** An agent's notifications/cancelled. Whether it needs to go no further: the call it names never went out. @param {*} body @param {string|undefined} session */
  const cancel = (body, session) => {
    // Every agent counts its calls from 0, so only the session tells whose it is.
    const call = session === undefined ? undefined : [...held].find((c) => c.session === session && c.id === body.params?.requestId);
    if (!call) return false;
    call.cancelled = true;
    if (call.asleep) call.leave();
    return call.asleep;
  };

  /** Passes one request to the hub and writes its answer back. @param {import('express').Request} req @param {import('express').Response} res */
  const pass = async (req, res) => {
    /** @type {Record<string, string>} */
    const headers = {};
    for (const name of AGENT_HEADERS) {
      const v = req.headers[name];
      if (typeof v === 'string') headers[name] = v;
    }
    const id = !Array.isArray(req.body) && req.body && typeof req.body === 'object' ? req.body.id ?? null : null;
    const tool = String((Array.isArray(req.body) ? req.body[0] : req.body)?.params?.name ?? 'the call');
    const session = sessionIdOf(headers[SESSION_HEADER]);
    if (req.body?.method === 'notifications/cancelled' && cancel(req.body, session)) { res.status(ACCEPTED).end(); return; }
    let gone = false;
    /** Ends the wait this call is in. @type {() => void} */
    let wake = () => {};
    res.on('close', () => { if (!res.writableFinished) gone = true; wake(); });
    /** When the hub first held this call for an update, and when it first waited for the link (0: it has not). */
    let heldSince = 0;
    let waitsSince = 0;
    let linkReason = '';
    /** @type {Held} */
    const call = {
      session, id, asleep: false, cancelled: false,
      // Nobody waits for the answer of a cancelled call, but its request ends.
      leave: () => { if (keep) clearInterval(keep); if (!res.headersSent) res.status(ACCEPTED); if (!res.writableEnded) res.end(); wake(); },
    };
    /** One wait of a held call. @param {(go: () => void) => () => void} start begins it, and answers what takes it back @returns {Promise<boolean>} whether the call goes on */
    const asleep = async (start) => {
      if (gone) return false;
      if (call.cancelled) { call.leave(); return false; }
      held.add(call);
      call.asleep = true;
      await new Promise((resolve) => { const undo = start(() => resolve(undefined)); wake = () => { undo(); resolve(undefined); }; });
      call.asleep = false;
      return !gone && !call.cancelled;
    };
    const forLink = () => asleep((go) => { waiting.push(go); return () => { waiting = waiting.filter((g) => g !== go); }; });
    const seconds = (/** @type {number} */ from) => Math.round((Date.now() - from) / SECOND);
    const says = () => (heldSince
      ? fill(NETWORK_DOORWAY_UPDATE_HOLD_TEXT, { tool, seconds: seconds(heldSince) })
      : `${tool} waits for the hub (${seconds(waitsSince)} s so far) and is sent once it is back, so do not send it again. ${linkReason}`);
    /** @type {NodeJS.Timeout|null} the held call's stream keep-alive */
    let keep = null;
    const streams = req.method === 'POST' && String(req.headers.accept ?? '').includes('text/event-stream');
    const keepTalking = () => { if (!keep && !res.headersSent && streams && req.body?.method === 'tools/call') keep = openHeldStream(res, req.body, says); };
    /** One piece of the answer the hub streams: straight on to the client. @param {import('./client.js').AgentPart} part */
    const onPart = (part) => {
      if (keep) { clearInterval(keep); keep = null; }
      if (gone || res.writableEnded) return;
      if (!res.headersSent) res.writeHead(part.status ?? OK, { 'cache-control': 'no-cache', ...part.headers });
      res.write(part.data);
    };
    try {
      while (true) {
        // Those that came before it go first.
        if (waiting.length && linkUp() && !await forLink()) return;
        let reply;
        try {
          reply = await client.agent({ method: req.method, headers, body: req.body }, streams ? { onPart } : {});
        } catch (e) {
          // A call that went out before the link dropped may have run there: it is never sent again.
          if (req.method !== 'POST' || /** @type {*} */ (e)?.name !== 'LinkDown' || /** @type {*} */ (e).sent) throw e;
          note();
          // A link that is closing takes nothing either.
          since ??= Date.now();
          if (over()) throw heldSince && !refused ? Object.assign(new Error(fill(NETWORK_DOORWAY_HOLD_MS_TEXT, { seconds: Math.round(holdMs / SECOND) })), { name: 'LinkDown' }) : e;
          linkReason = errorText(e);
          if (!waitsSince) { waitsSince = Date.now(); if (!heldSince) log(`holding ${tool} until the link to the hub is back`); }
          keepTalking();
          if (!await forLink()) return;
          continue;
        }
        since = null;
        if (req.method === 'POST' && heldForUpdate(reply)) {
          if (!heldSince) { heldSince = Date.now(); log(`holding ${tool} for the gateway's update`); }
          keepTalking();
          if (!await asleep((go) => { const t = setTimeout(go, updateRetryMs); return () => clearTimeout(t); })) return;
          continue;
        }
        if (keep) { clearInterval(keep); keep = null; }
        if (heldSince) log(`delivered ${tool}, held ${seconds(heldSince)}s for the gateway's update`);
        else if (waitsSince) log(`delivered ${tool}, held ${seconds(waitsSince)}s for the link to the hub`);
        if (res.headersSent) { intoStream(res, reply, id); return; }
        for (const [k, v] of Object.entries(reply.headers ?? {})) if (typeof v === 'string') res.setHeader(k, v);
        res.status(reply.status).send(reply.body);
        return;
      }
    } catch (e) {
      const err = /** @type {*} */ (e);
      if (err?.name !== 'LinkDown') log(`agent call: ${errorText(e)}`);
      rpcError(res, err?.name === 'LinkDown' ? (err.sent ? BAD_GATEWAY : UNAVAILABLE) : Number.isInteger(err?.status) ? err.status : FAILED, errorText(e), id);
    } finally {
      held.delete(call);
      if (keep) clearInterval(keep);
    }
  };

  /**
   * Opens a held call's answer as a stream and keeps it talking every NETWORK_MCP_KEEPALIVE_MS, as keepAlive.js does:
   * a progress notification against the client's progressToken, else a debug log message.
   * @param {import('express').Response} res @param {*} body @param {() => string} says what the call waits for
   */
  const openHeldStream = (res, body, says) => {
    res.writeHead(OK, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.flushHeaders();
    const token = (Array.isArray(body) ? body[0] : body)?.params?._meta?.progressToken;
    const hasToken = typeof token === 'string' || typeof token === 'number';
    let ticks = 0;
    const timer = setInterval(() => {
      if (res.writableEnded || res.destroyed) return;
      ticks += 1;
      const message = says();
      res.write(sseEvent(hasToken
        ? { jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: ticks, message } }
        : { jsonrpc: '2.0', method: 'notifications/message', params: { level: 'debug', logger: LOGGER, data: message } }));
    }, keepAliveMs);
    timer.unref();
    return timer;
  };

  app.post('/mcp', express.json({ limit: NETWORK_JSON_BODY_LIMIT_BYTES }), (req, res) => { void pass(req, res); });
  app.delete('/mcp', (req, res) => { void pass(req, res); });
  app.get('/mcp', (_req, res) => { res.status(NOT_ALLOWED).send('Stateless MCP endpoint; use POST.'); });

  /** @type {import('node:http').Server} */
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(port, '127.0.0.1', () => resolve(s));
    s.once('error', reject);
  });
  const address = server.address();
  const actual = typeof address === 'object' && address ? address.port : port;
  const url = `http://127.0.0.1:${actual}/mcp`;
  client.setAgentMcpUrl(url);
  return {
    url, port: actual,
    close: () => new Promise((resolve) => {
      clearInterval(looking);
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}
