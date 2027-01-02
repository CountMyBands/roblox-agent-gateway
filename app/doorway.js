// @ts-check
// The doorway: a tiny, long-lived front door that owns the ports agents and
// remote Studios connect to (the gateway port and the relay port), and
// forwards every request to the gateway behind it. When the gateway is
// restarting or being updated, the doorway does not refuse anyone: it holds
// each request and delivers it the moment the gateway is back, so a restart
// looks like one slow call instead of an outage.
//
// It depends on nothing but Node's own modules, and on no other file of v3:
// the app (doorwayControl.js) copies this file into the data folder and runs
// it on plain `node`, so an update can replace the whole app while the
// doorway keeps the door open. For the same reason every value it uses comes
// from its config (the app writes it from src/constants/network.js
// NETWORK_DOORWAY_*), never from an import.
//
// What it will and will not replay (NETWORK_DOORWAY_NEVER_REPLAY_CHANGES):
//   - A request the gateway never received (connection refused) is held and
//     retried until the hold runs out (NETWORK_DOORWAY_HOLD_MS).
//   - A request the gateway received and then lost (the process died
//     mid-call) is NOT replayed unless it is a GET or HEAD: an upload or a
//     tool call may already have happened, and running it twice is worse
//     than an error.
//   - A call the gateway answers with DRAINING_HEADER: UPDATE_HOLD was not
//     run: an update is waiting for running playtests, and the gateway holds
//     back calls that would start new ones (src/core/router.js heldByUpdate,
//     APP_UPDATE_QUEUES_HELD_CALLS). The doorway holds such a call for as long
//     as the gateway keeps saying so, asking again every updateRetryMs, and
//     then holds it like any other through the restart, so the new gateway
//     runs it. An agent's client gives up on an answer that stays silent for
//     300 s, so while it holds a call whose client takes a stream, the
//     doorway answers with the stream at once and says every
//     streamKeepAliveMs that the call is still held; the gateway's answer then
//     goes out on that same stream.
//
// v2: lib/doorway.mjs (the same program; v3 takes its numbers and agent texts
// from the config instead of defaults in the file).
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Where the doorway answers about itself, on the first route's port. */
export const DOORWAY_PATH = '/__doorway';
/** v2's gateway answered requests it would not take while draining with this header; v3's closes its port instead. Kept so a draining gateway is never mistaken for an answer. */
export const DRAINING_HEADER = 'x-gateway-draining';
/** The header that carries the stop token. */
export const TOKEN_HEADER = 'x-doorway-token';
/** DRAINING_HEADER's value on a call a pending update holds (src/constants/network.js NETWORK_DRAINING_UPDATE; this file imports nothing of v3). */
export const UPDATE_HOLD = 'update';

const OK = 200; // not-a-rule: HTTP status
const ACCEPTED = 202; // not-a-rule: HTTP status
const BAD_REQUEST = 400; // not-a-rule: HTTP status
const UNAUTHORIZED = 401; // not-a-rule: HTTP status
const NOT_FOUND = 404; // not-a-rule: HTTP status
const BAD_GATEWAY = 502; // not-a-rule: HTTP status
const UNAVAILABLE = 503; // not-a-rule: HTTP status
const JSON_RPC_SERVER_ERROR = -32000; // not-a-rule: JSON-RPC error code
const VERSION_CHARS = 12; // not-a-rule: short hash width, as v2
const SECOND = 1000; // not-a-rule: ms per second

/**
 * @typedef {{name: string, listenPort: number, upstreamPort: number, gated?: boolean}} Route
 *   the first route is the gateway's own: it answers /__doorway and reports readiness;
 *   a gated route holds POST /mcp after a restart until the machine it names is back, or, when it names none, until no
 *   machine is still connecting (NETWORK_DOORWAY_WARM_MS at most)
 * @typedef {object} DoorwayOptions
 * @property {Route[]} routes
 * @property {string} [token]           the stop token (POST /__doorway/stop needs it)
 * @property {string} [host]            default this PC's loopback (NETWORK_LOOPBACK_ONLY)
 * @property {number} holdMs            NETWORK_DOORWAY_HOLD_MS
 * @property {number} warmMs            NETWORK_DOORWAY_WARM_MS
 * @property {number} warmProbeTimeoutMs NETWORK_DOORWAY_WARM_PROBE_TIMEOUT_MS
 * @property {number} orphanExitMs      NETWORK_DOORWAY_ORPHAN_EXIT_MS (0 = never)
 * @property {number} orphanCheckMs     NETWORK_DOORWAY_ORPHAN_CHECK_MS
 * @property {number} maxBodyBytes      NETWORK_DOORWAY_MAX_BODY_BYTES
 * @property {number} retryMs           NETWORK_DOORWAY_RETRY_MS
 * @property {number} keepAliveMs       NETWORK_DOORWAY_KEEP_ALIVE_MS
 * @property {number} headersTimeoutMs  NETWORK_DOORWAY_HEADERS_TIMEOUT_MS
 * @property {number} updateRetryMs     NETWORK_DOORWAY_UPDATE_RETRY_MS
 * @property {number} streamKeepAliveMs NETWORK_MCP_KEEPALIVE_MS
 * @property {boolean} [neverReplayChanges] NETWORK_DOORWAY_NEVER_REPLAY_CHANGES (default true)
 * @property {{hold?: string, neverReplay?: string, updateHold?: string}} [texts]  NETWORK_DOORWAY_HOLD_MS_TEXT ({seconds}), NETWORK_DOORWAY_NEVER_REPLAY_CHANGES_TEXT ({why}), NETWORK_DOORWAY_UPDATE_HOLD_TEXT ({tool}, {seconds})
 * @property {string} [version]         default: a hash of this file
 * @property {(message: string) => void} [log]
 * @property {() => void} [onStopped]
 */

const REQUIRED = /** @type {const} */ (['holdMs', 'warmMs', 'warmProbeTimeoutMs', 'orphanExitMs', 'orphanCheckMs', 'maxBodyBytes', 'retryMs', 'keepAliveMs', 'headersTimeoutMs', 'updateRetryMs', 'streamKeepAliveMs']);

// Hop-by-hop headers belong to one connection, never to the next one.
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer']);
/** @param {http.IncomingHttpHeaders} headers */
const strip = (headers) => Object.fromEntries(Object.entries(headers).filter(([key]) => !HOP.has(key.toLowerCase())));
/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** @param {string} text @param {Record<string, string|number>} values */
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (all, key) => (key in values ? String(values[key]) : all));
/** One SSE event carrying a JSON-RPC message (MCP Streamable HTTP). @param {string} json */
const sseEvent = (json) => `event: message\ndata: ${json}\n\n`;
/** @param {Buffer} body @returns {*} the request's JSON-RPC message (the first of a batch), or null */
function rpcOf(body) {
  try {
    const parsed = JSON.parse(body.toString('utf8') || 'null');
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    return first && typeof first === 'object' ? first : null;
  } catch { return null; }
}

/** A whole target_studio_id: '<machine>:<studio id>'. */
const STUDIO_ID = /^([A-Za-z0-9_-]+):\S+$/; // not-a-rule: the shape of a target_studio_id
/** The machines a tool call names: its `machine`, and the machine of each target_studio_id. @param {Buffer} body @returns {string[]} */
function machinesIn(body) {
  const args = rpcOf(body)?.params?.arguments;
  if (!args || typeof args !== 'object') return [];
  return Object.entries(args).flatMap(([key, value]) => {
    const name = typeof value !== 'string' ? null : key === 'machine' ? value.trim() : STUDIO_ID.exec(value)?.[1];
    return name ? [name] : [];
  });
}

/** A short hash of this file: the app replaces a running doorway whose version differs. */
export function sourceVersion(file = fileURLToPath(import.meta.url)) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, VERSION_CHARS);
}

/** @param {DoorwayOptions} options */
export function createDoorway(options) {
  const settings = { host: '127.0.0.1', neverReplayChanges: true, ...options };
  const { routes, token, host } = settings;
  if (!Array.isArray(routes) || !routes.length) throw new Error('doorway needs at least one route');
  for (const key of REQUIRED) {
    if (!Number.isFinite(settings[key])) throw new Error(`doorway config needs ${key} (a number; the app writes it from src/constants/network.js)`);
  }
  const texts = {
    hold: settings.texts?.hold ?? 'The gateway did not come back within {seconds}s.',
    neverReplay: settings.texts?.neverReplay ?? 'The gateway stopped while handling this request ({why}); it may or may not have run.',
    updateHold: settings.texts?.updateHold ?? '{tool} is held until the gateway update is done ({seconds} s so far); it runs on the new gateway.',
  };
  const log = settings.log ?? ((/** @type {string} */ message) => process.stdout.write(`[${new Date().toISOString()}] ${message}\n`));
  const version = settings.version ?? sourceVersion();
  const primary = routes[0];

  // What the doorway believes about the gateway behind it: "unknown" until
  // the first answer, "down" while it cannot be reached, "up" otherwise.
  /** @type {'unknown'|'up'|'down'} */
  let state = 'unknown';
  let downSince = Date.now();
  /** Until when calls wait for machines to come back after a restart (0: they need not). */
  let warmUntil = 0;
  let held = 0;
  let inflight = 0;
  let stopping = false;
  /** @type {http.Server[]} */
  const servers = [];
  /** @type {NodeJS.Timeout|null} */
  let orphanTimer = null;
  /** Calls waiting here, by their session and request id, each with what drops it. @type {Map<string, () => boolean>} */
  const waiting = new Map();
  /** @param {http.IncomingMessage} req @param {*} id @returns {string|null} null without a session: another client's call could have the same id */
  const waitingKey = (req, id) => (req.headers['mcp-session-id'] && id !== undefined && id !== null ? `${req.headers['mcp-session-id']}|${JSON.stringify(id)}` : null);
  /** Answers the doorway opened as a stream itself (a call held for an update); what follows goes out as SSE events. */
  const streams = new WeakSet();

  /** @param {string} why */
  function markDown(why) {
    if (state === 'down') return;
    state = 'down';
    downSince = Date.now();
    warmUntil = 0;
    log(`gateway unreachable (${why}); holding requests for up to ${Math.round(settings.holdMs / SECOND)}s each`);
  }

  function markUp() {
    if (state === 'up') return;
    const was = state;
    state = 'up';
    if (was === 'down') log(`gateway back after ${Math.round((Date.now() - downSince) / SECOND)}s`);
    warmUntil = Date.now() + settings.warmMs;
  }

  /** The gateway's machines now (GET /api/status), or null while it does not answer. @returns {Promise<{name?: string, state?: string, awaited?: boolean}[]|null>} */
  async function machinesNow() {
    try {
      const status = await fetchJson(primary.upstreamPort, '/api/status', settings.warmProbeTimeoutMs);
      // v3's /api/status lists machines; v2's listed backends.
      return [...(status?.machines ?? []), ...(status?.backends ?? [])].filter((m) => m && m.enabled !== false);
    } catch { return null; }
  }

  /**
   * The gateway answers HTTP a few seconds before its machines reconnect, and a tool call in that window would fail
   * for want of its machine. So a call waits for the machines it names: connecting ones, and a paired one whose app has
   * not come back yet (awaited), which holds up no other call. A call that names none waits until no machine is
   * connecting. warmMs after the gateway came back, or at the call's own deadline, it goes on anyway.
   * @param {string[]} names @param {number} deadline @param {() => boolean} gone @param {() => void} waiting told when it has to wait
   */
  async function machinesBack(names, deadline, gone, waiting) {
    while (state === 'up' && !stopping && !gone() && Date.now() < Math.min(warmUntil, deadline)) {
      const machines = await machinesNow();
      if (machines) {
        const away = machines.filter((m) => m.state === 'connecting' || m.awaited === true);
        if (!away.length) { warmUntil = 0; return; } // every machine is back
        const named = machines.some((m) => names.includes(String(m.name)));
        if (!away.some((m) => (named ? names.includes(String(m.name)) : m.state === 'connecting'))) return;
      }
      waiting();
      await sleep(settings.retryMs);
    }
  }

  /** @param {number} port @param {string} pathname @param {number} timeoutMs @returns {Promise<*>} */
  function fetchJson(port, pathname, timeoutMs) {
    return new Promise((resolve, reject) => {
      const request = http.get({ host, port, path: pathname, agent: false, timeout: timeoutMs }, (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => { text += chunk; });
        response.on('end', () => { try { resolve(JSON.parse(text)); } catch (error) { reject(error); } });
      });
      request.on('timeout', () => request.destroy(new Error('timeout')));
      request.on('error', reject);
    });
  }

  /** @param {http.IncomingMessage} req @returns {Promise<Buffer>} */
  function readBody(req) {
    return new Promise((resolve, reject) => {
      /** @type {Buffer[]} */
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > settings.maxBodyBytes) { reject(Object.assign(new Error('body too large'), { status: 413 })); req.destroy(); return; } // not-a-rule: HTTP status
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  /** @param {http.ServerResponse} res @param {number} status @param {string} message @param {Buffer} [body] */
  function reply(res, status, message, body) {
    // A JSON-RPC call gets a JSON-RPC error, so an MCP client shows the
    // message rather than a bare status code.
    const id = body ? rpcOf(body)?.id ?? null : null;
    if (streams.has(res) && !res.writableEnded && !res.destroyed) {
      res.end(sseEvent(JSON.stringify({ jsonrpc: '2.0', id, error: { code: JSON_RPC_SERVER_ERROR, message } })));
      return;
    }
    if (res.headersSent || res.destroyed) { res.destroy(); return; }
    const payload = id !== null ? { jsonrpc: '2.0', id, error: { code: JSON_RPC_SERVER_ERROR, message } } : { error: message };
    res.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
    res.end(JSON.stringify(payload));
  }

  /**
   * One attempt at the gateway: "sent" when a response has been piped to the
   * client, or a reason the caller can act on.
   * @param {Route} route @param {http.IncomingMessage} req @param {http.ServerResponse} res @param {Buffer} body
   * @returns {Promise<{sent?: true, gone?: true, retry?: true, update?: true, lost?: true, why?: string}>}
   */
  function attempt(route, req, res, body) {
    return new Promise((resolve) => {
      let connected = false;
      let settled = false;
      /** @type {http.ClientRequest} */
      let upstream;
      // Only a failed attempt removes its listener: a sent one still needs it
      // to cut the gateway off if the agent hangs up mid-response.
      const clientGone = () => { if (!settled) { upstream.destroy(); finish({ gone: true }); } };
      /** @param {{sent?: true, gone?: true, retry?: true, update?: true, lost?: true, why?: string}} outcome */
      const finish = (outcome) => {
        if (settled) return;
        settled = true;
        if (!outcome.sent) res.off('close', clientGone);
        resolve(outcome);
      };
      const headers = { ...strip(req.headers), connection: 'close', 'content-length': String(body.length), 'x-forwarded-for': req.socket.remoteAddress || '' };
      upstream = http.request({ host, port: route.upstreamPort, method: req.method, path: req.url, headers, agent: false });
      upstream.on('socket', (socket) => socket.once('connect', () => { connected = true; }));
      upstream.on('response', (response) => {
        const draining = response.headers[DRAINING_HEADER];
        if (draining) {
          // The gateway did not touch the request: it is on its way out, or holds the call for an update.
          response.resume();
          finish(draining === UPDATE_HOLD ? { retry: true, update: true, why: 'gateway update' } : { retry: true, why: 'gateway draining' });
          return;
        }
        if (streams.has(res)) intoStream(response, res, body);
        else {
          res.writeHead(response.statusCode || BAD_GATEWAY, strip(response.headers));
          response.pipe(res);
        }
        response.on('error', () => res.destroy());
        res.once('close', () => { if (!res.writableFinished) upstream.destroy(); });
        finish({ sent: true });
      });
      upstream.on('error', (/** @type {*} */ error) => {
        if (!connected) { finish({ retry: true, why: error.code || error.message }); return; }
        finish({ lost: true, why: error.code || error.message });
      });
      res.once('close', clientGone);
      upstream.end(body);
    });
  }

  /**
   * The gateway's answer to a held call, on the stream the doorway already opened: an SSE answer as it comes, a JSON
   * one as one event, anything else as a JSON-RPC error.
   * @param {http.IncomingMessage} response @param {http.ServerResponse} res @param {Buffer} body
   */
  function intoStream(response, res, body) {
    if (String(response.headers['content-type'] ?? '').includes('text/event-stream')) { response.pipe(res); return; }
    /** @type {Buffer[]} */
    const chunks = [];
    response.on('data', (chunk) => chunks.push(chunk));
    response.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      let parsed = null;
      try { parsed = JSON.parse(text); } catch { /* not JSON */ }
      const rpc = Array.isArray(parsed) ? parsed[0] : parsed;
      if (rpc && typeof rpc === 'object' && rpc.jsonrpc) { res.end(sseEvent(JSON.stringify(parsed))); return; }
      reply(res, response.statusCode || BAD_GATEWAY, String(rpc?.error ?? text) || `HTTP ${response.statusCode}`, body);
    });
  }

  /**
   * Opens the answer as a stream for a call held for an update, when its client takes one, and keeps it talking
   * every streamKeepAliveMs (a progress notification against the client's progressToken, else a debug log message,
   * as the gateway's own keep-alive does), skipping a tick while quiet() says an attempt is under way (its answer may
   * be going out on the stream). Returns a stop function; null when the client takes no stream.
   * @param {http.IncomingMessage} req @param {http.ServerResponse} res @param {Buffer} body @param {string} tool @param {number} since
   * @param {() => boolean} quiet
   * @returns {(() => void)|null}
   */
  function holdStream(req, res, body, tool, since, quiet) {
    if (res.headersSent || res.destroyed || !String(req.headers.accept ?? '').includes('text/event-stream')) return null;
    res.writeHead(OK, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'close' });
    res.flushHeaders();
    streams.add(res);
    const token = rpcOf(body)?.params?._meta?.progressToken;
    const hasToken = typeof token === 'string' || typeof token === 'number';
    let ticks = 0;
    const timer = setInterval(() => {
      if (quiet() || res.writableEnded || res.destroyed) return;
      ticks += 1;
      const message = fill(texts.updateHold, { tool, seconds: Math.round((Date.now() - since) / SECOND) });
      const notification = hasToken
        ? { jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: ticks, message } }
        : { jsonrpc: '2.0', method: 'notifications/message', params: { level: 'debug', logger: 'agent-gateway', data: message } };
      res.write(sseEvent(JSON.stringify(notification)));
    }, settings.streamKeepAliveMs);
    timer.unref();
    return () => clearInterval(timer);
  }

  /** @param {Route} route @param {http.IncomingMessage} req @param {http.ServerResponse} res */
  async function forward(route, req, res) {
    /** @type {Buffer} */
    let body;
    try { body = await readBody(req); } catch (/** @type {*} */ error) { reply(res, error.status || BAD_REQUEST, `Could not read the request: ${error.message}`); return; }

    let deadline = Date.now() + settings.holdMs;
    /** When the gateway first held this call for an update (0: it has not). */
    let heldSince = 0;
    /** @type {(() => void)|null} stops the held call's stream keep-alive */
    let stopKeepAlive = null;
    /** An attempt is under way: the keep-alive stays silent so it never cuts into the gateway's answer. */
    let trying = false;
    const keepTalking = () => { if (!stopKeepAlive) stopKeepAlive = holdStream(req, res, body, tool, heldSince, () => trying); };
    const tool = String(rpcOf(body)?.params?.name ?? req.url);
    const gate = route.gated && req.method === 'POST' && String(req.url).split('?')[0] === '/mcp';
    const names = gate ? machinesIn(body) : [];
    // A client that gave up says so in a message of its own and keeps the call's connection open: a call still waiting
    // here then never runs, with nobody left to hear its answer. One already with the gateway is the gateway's to cancel.
    const rpc = gate ? rpcOf(body) : null;
    if (rpc?.method === 'notifications/cancelled' && waiting.get(waitingKey(req, rpc.params?.requestId) ?? '')?.()) { res.writeHead(ACCEPTED); res.end(); return; }
    const key = rpc?.method === 'tools/call' ? waitingKey(req, rpc.id) : null;
    let gone = false;
    const drop = () => { if (trying) return false; gone = true; log(`dropped ${tool}: its client gave up while it waited`); res.destroy(); return true; };
    if (key) waiting.set(key, drop);
    res.on('close', () => { if (!res.writableFinished) gone = true; });
    let counted = false;
    const hold = () => { if (!counted) { counted = true; held++; } };

    try {
      while (true) {
        if (gone) return;
        if (stopping) { reply(res, UNAVAILABLE, 'The Roblox Agent Gateway doorway is shutting down.', body); return; }
        if (gate) {
          // Back from a restart: heard here first, so the calls held through it wait for their machines too.
          if (state !== 'up' && await machinesNow()) markUp();
          await machinesBack(names, deadline, () => gone, hold);
        }
        if (gone) return;
        trying = true;
        const outcome = await attempt(route, req, res, body).finally(() => { trying = false; });
        if (outcome.sent) {
          stopKeepAlive?.();
          if (route === primary) markUp();
          if (heldSince) log(`delivered ${tool}, held ${Math.round((Date.now() - heldSince) / SECOND)}s for the gateway's update`);
          return;
        }
        if (outcome.gone) return;
        if (outcome.update) {
          // The gateway is up and holds this call until its update: hold it here, without the unreachable-gateway
          // deadline, which starts again once the gateway stops answering.
          if (!heldSince) { heldSince = Date.now(); log(`holding ${tool} for the gateway's update`); }
          hold();
          keepTalking();
          await sleep(settings.updateRetryMs);
          deadline = Date.now() + settings.holdMs;
          continue;
        }
        if (outcome.lost) {
          if (route === primary) markDown(String(outcome.why));
          if (settings.neverReplayChanges !== false && req.method !== 'GET' && req.method !== 'HEAD') {
            reply(res, BAD_GATEWAY, fill(texts.neverReplay, { why: String(outcome.why) }), body);
            return;
          }
        } else if (route === primary) {
          markDown(String(outcome.why));
        }
        if (Date.now() >= deadline) {
          reply(res, UNAVAILABLE, fill(texts.hold, { seconds: Math.round(settings.holdMs / SECOND) }), body);
          return;
        }
        hold();
        if (heldSince) keepTalking();
        await sleep(Math.min(settings.retryMs, Math.max(0, deadline - Date.now())));
      }
    } finally {
      stopKeepAlive?.();
      if (key && waiting.get(key) === drop) waiting.delete(key);
      if (counted) held--;
    }
  }

  /** @param {http.IncomingMessage} req @param {http.ServerResponse} res */
  function control(req, res) {
    const sub = String(req.url).split('?')[0].slice(DOORWAY_PATH.length) || '/';
    if (req.method === 'GET' && sub === '/') {
      res.writeHead(OK, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        doorway: true, version, pid: process.pid, state, held, inflight,
        routes: routes.map(({ name, listenPort, upstreamPort }) => ({ name, listenPort, upstreamPort })),
      }));
      return;
    }
    if (req.method === 'POST' && sub === '/stop') {
      if (!token || req.headers[TOKEN_HEADER] !== token) { res.writeHead(UNAUTHORIZED); res.end(); return; }
      res.writeHead(OK, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      void stop('asked to stop').then(() => settings.onStopped?.());
      return;
    }
    res.writeHead(NOT_FOUND);
    res.end();
  }

  /** @param {Route} route */
  function handler(route) {
    return (/** @type {http.IncomingMessage} */ req, /** @type {http.ServerResponse} */ res) => {
      if (route === primary && String(req.url).startsWith(DOORWAY_PATH)) { control(req, res); return; }
      inflight++;
      res.on('close', () => { inflight--; });
      forward(route, req, res).catch((error) => reply(res, BAD_GATEWAY, `Doorway error: ${error.message}`));
    };
  }

  async function listen() {
    for (const route of routes) {
      const server = http.createServer(handler(route));
      server.keepAliveTimeout = settings.keepAliveMs;
      // A held request may sit here for the whole hold window.
      server.requestTimeout = 0;
      server.headersTimeout = settings.headersTimeoutMs;
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(route.listenPort, host, () => { server.off('error', reject); resolve(undefined); });
      });
      servers.push(server);
      const address = /** @type {import('node:net').AddressInfo} */ (server.address());
      log(`listening on ${host}:${address.port} -> ${route.upstreamPort} (${route.name})`);
    }
    if (settings.orphanExitMs > 0) {
      orphanTimer = setInterval(() => {
        if (state !== 'up' && held === 0 && inflight === 0 && Date.now() - downSince > settings.orphanExitMs) {
          if (orphanTimer) clearInterval(orphanTimer);
          void stop(`gateway gone for ${Math.round(settings.orphanExitMs / SECOND)} s`).then(() => settings.onStopped?.());
        }
      }, settings.orphanCheckMs);
      orphanTimer.unref();
    }
    return api;
  }

  /** @param {string} [why] */
  async function stop(why = 'stopped') {
    if (stopping) return;
    stopping = true;
    if (orphanTimer) clearInterval(orphanTimer);
    log(`stopping: ${why}`);
    await Promise.all(servers.map((server) => new Promise((resolve) => {
      server.close(() => resolve(undefined));
      server.closeIdleConnections?.();
    })));
  }

  const api = {
    listen,
    stop,
    version,
    get state() { return state; },
    get held() { return held; },
    /** The ports actually listened on, in route order (a route asked for port 0 gets a free one). */
    get ports() { return servers.map((server) => /** @type {import('node:net').AddressInfo} */ (server.address()).port); },
  };
  return api;
}

// ---------------------------------------------------------------- as a program
//
//   node doorway.mjs --config <doorway.json>
//
// doorway.json: DoorwayOptions without log/onStopped (doorwayControl.js writes it).

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const index = process.argv.indexOf('--config');
  if (index < 0 || !process.argv[index + 1]) {
    console.error('usage: node doorway.mjs --config <doorway.json>');
    process.exit(2);
  }
  const config = JSON.parse(fs.readFileSync(process.argv[index + 1], 'utf8'));
  const doorway = createDoorway({ ...config, onStopped: () => process.exit(0) });
  doorway.listen().catch((error) => {
    console.error(`[${new Date().toISOString()}] could not listen: ${error.message}`);
    process.exit(1);
  });
}
