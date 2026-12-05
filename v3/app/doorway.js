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

const OK = 200; // not-a-rule: HTTP status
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
 *   a gated route holds POST /mcp after a restart until no machine is still connecting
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
 * @property {boolean} [neverReplayChanges] NETWORK_DOORWAY_NEVER_REPLAY_CHANGES (default true)
 * @property {{hold?: string, neverReplay?: string}} [texts]  NETWORK_DOORWAY_HOLD_MS_TEXT ({seconds}), NETWORK_DOORWAY_NEVER_REPLAY_CHANGES_TEXT ({why})
 * @property {string} [version]         default: a hash of this file
 * @property {(message: string) => void} [log]
 * @property {() => void} [onStopped]
 */

const REQUIRED = /** @type {const} */ (['holdMs', 'warmMs', 'warmProbeTimeoutMs', 'orphanExitMs', 'orphanCheckMs', 'maxBodyBytes', 'retryMs', 'keepAliveMs', 'headersTimeoutMs']);

// Hop-by-hop headers belong to one connection, never to the next one.
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer']);
/** @param {http.IncomingHttpHeaders} headers */
const strip = (headers) => Object.fromEntries(Object.entries(headers).filter(([key]) => !HOP.has(key.toLowerCase())));
/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** @param {string} text @param {Record<string, string|number>} values */
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (all, key) => (key in values ? String(values[key]) : all));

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
  };
  const log = settings.log ?? ((/** @type {string} */ message) => process.stdout.write(`[${new Date().toISOString()}] ${message}\n`));
  const version = settings.version ?? sourceVersion();
  const primary = routes[0];

  // What the doorway believes about the gateway behind it: "unknown" until
  // the first answer, "down" while it cannot be reached, "up" otherwise.
  /** @type {'unknown'|'up'|'down'} */
  let state = 'unknown';
  let downSince = Date.now();
  /** @type {Promise<void>|null} resolved once machines have settled after a restart */
  let warming = null;
  let held = 0;
  let inflight = 0;
  let stopping = false;
  /** @type {http.Server[]} */
  const servers = [];
  /** @type {NodeJS.Timeout|null} */
  let orphanTimer = null;

  /** @param {string} why */
  function markDown(why) {
    if (state === 'down') return;
    state = 'down';
    downSince = Date.now();
    warming = null;
    log(`gateway unreachable (${why}); holding requests for up to ${Math.round(settings.holdMs / SECOND)}s each`);
  }

  function markUp() {
    if (state === 'up') return;
    const was = state;
    state = 'up';
    if (was === 'down') log(`gateway back after ${Math.round((Date.now() - downSince) / SECOND)}s`);
    warming = warmUp();
  }

  // The gateway answers HTTP a few seconds before its machines reconnect. A
  // tool call in that window would fail for want of a machine, so /mcp waits
  // until none is still "connecting", or warmMs, whichever comes first.
  async function warmUp() {
    const deadline = Date.now() + settings.warmMs;
    while (Date.now() < deadline && !stopping) {
      try {
        const status = await fetchJson(primary.upstreamPort, '/api/status', settings.warmProbeTimeoutMs);
        // v3's /api/status lists machines; v2's listed backends.
        const machines = [...(status?.machines ?? []), ...(status?.backends ?? [])].filter((m) => m && m.enabled !== false);
        if (!machines.some((m) => m.state === 'connecting')) return;
      } catch { /* not answering yet; keep trying until the deadline */ }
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
    if (res.headersSent || res.destroyed) { res.destroy(); return; }
    // A JSON-RPC call gets a JSON-RPC error, so an MCP client shows the
    // message rather than a bare status code.
    let id = null;
    try { id = JSON.parse(body?.toString('utf8') || 'null')?.id ?? null; } catch { /* not JSON */ }
    const payload = id !== null ? { jsonrpc: '2.0', id, error: { code: JSON_RPC_SERVER_ERROR, message } } : { error: message };
    res.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
    res.end(JSON.stringify(payload));
  }

  /**
   * One attempt at the gateway: "sent" when a response has been piped to the
   * client, or a reason the caller can act on.
   * @param {Route} route @param {http.IncomingMessage} req @param {http.ServerResponse} res @param {Buffer} body
   * @returns {Promise<{sent?: true, gone?: true, retry?: true, lost?: true, why?: string}>}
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
      /** @param {{sent?: true, gone?: true, retry?: true, lost?: true, why?: string}} outcome */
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
        if (response.headers[DRAINING_HEADER]) {
          // The old process is on its way out and did not touch the request.
          response.resume();
          finish({ retry: true, why: 'gateway draining' });
          return;
        }
        res.writeHead(response.statusCode || BAD_GATEWAY, strip(response.headers));
        response.pipe(res);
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

  /** @param {Route} route @param {http.IncomingMessage} req @param {http.ServerResponse} res */
  async function forward(route, req, res) {
    /** @type {Buffer} */
    let body;
    try { body = await readBody(req); } catch (/** @type {*} */ error) { reply(res, error.status || BAD_REQUEST, `Could not read the request: ${error.message}`); return; }

    const deadline = Date.now() + settings.holdMs;
    const gate = route.gated && req.method === 'POST' && String(req.url).split('?')[0] === '/mcp';
    let gone = false;
    res.on('close', () => { if (!res.writableFinished) gone = true; });
    let counted = false;
    const hold = () => { if (!counted) { counted = true; held++; } };

    try {
      while (true) {
        if (gone) return;
        if (stopping) { reply(res, UNAVAILABLE, 'The Roblox Agent Gateway doorway is shutting down.', body); return; }
        if (gate && warming) {
          hold();
          await Promise.race([warming, sleep(Math.max(0, deadline - Date.now()))]);
          if (gone) return;
        }
        const outcome = await attempt(route, req, res, body);
        if (outcome.sent) { if (route === primary) markUp(); return; }
        if (outcome.gone) return;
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
        await sleep(Math.min(settings.retryMs, Math.max(0, deadline - Date.now())));
      }
    } finally {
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
