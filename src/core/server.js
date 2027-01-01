// @ts-check
// The agent endpoint: stateless MCP over streamable HTTP at POST /mcp, bound
// to this PC only, and the dashboard's API under /api (api.js, API.md; its
// admin routes need the admin token, never an Origin). Without an API router
// only the read-only activity feed and status are served.
// Each POST gets a fresh MCP server, so the instructions always reflect the
// rules and machine states of the moment. An initialize is answered with an
// Mcp-Session-Id that only names the client (router.clients, clients.js) for
// Connect and Activity; DELETE /mcp with it ends the session. The session
// belongs to the hub, or to a paired device when its initialize carries that
// device's token (clients.js ownerOf), so each machine lists only its own.
// The MCP server itself and the session bookkeeping are agentEndpoint.js,
// which also answers agents on paired devices (over their device link).
// v2: server.js makeMcpServer(), app.post("/mcp"), createRequestGuard.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { errorText } from '../machines/backend.js';
import { createAgentEndpoint, SESSION_HEADER, sessionIdOf, heldReply } from './agentEndpoint.js';
import { ownerOf } from './clients.js';
import { besidePort } from './beside.js';
import { NETWORK_GUARD_LOOPBACK_HOST, NETWORK_JSON_BODY_LIMIT_BYTES, NETWORK_LOOPBACK_ONLY, NETWORK_V3_DEV_PORT, NETWORK_DRAINING_HEADER, NETWORK_GATEWAY_DRAIN_POLL_MS, NETWORK_MCP_KEEPALIVE_MS } from '../constants/network.js';

/**
 * @typedef {import('../rules/registry.js').Registry} Registry
 * @typedef {import('./router.js').Router} Router
 * @typedef {import('./activity.js').Activity} Activity
 * @typedef {{url: string, port: number, host: string, close: (o?: {drainMs?: number}) => Promise<void>, readonly inflight: number}} RunningServer
 *   close({drainMs}): with drainMs (the app's restart or quit: NETWORK_GATEWAY_DRAIN_MS) it stops listening, turns away
 *   requests that still arrive on open connections as unavailable with NETWORK_DRAINING_HEADER (the doorway holds those for the
 *   next gateway), and waits up to drainMs for the requests inside to finish; without it (tests, dev runs) it closes at once
 */
const UNAVAILABLE = 503; // not-a-rule: HTTP status

// HTTP status codes (protocol, not policy).
const OK = 200; // not-a-rule: HTTP status
const FORBIDDEN = 403; // not-a-rule: HTTP status
const NOT_ALLOWED = 405; // not-a-rule: HTTP status
const FAILED = 500; // not-a-rule: HTTP status
export const LOOPBACK_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
/** The request's MCP session id, if it sent a usable one. @param {import('express').Request} req @returns {string|undefined} */
const sessionOf = (req) => sessionIdOf(req.headers[SESSION_HEADER]);
/** The dashboard's static files (v3/dashboard). They hold no secrets: the admin token reaches the page only through the URL fragment the app or dev entry point opens, never from the server. */
export const DASHBOARD_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'dashboard');
/** Content-Security-Policy for the dashboard: only its own files, no inline scripts, images also from data:/blob: (thumbnails) and Roblox's CDN (avatars, icons). */
export const DASHBOARD_CSP = "default-src 'self'; img-src 'self' data: blob: https://*.rbxcdn.com; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'";

/** One part of a dashboard file's path: no leading dot (so no "..", no dotfile), and no slash, backslash, colon or NUL. */
const DASHBOARD_PATH_PART = /^[\w@-][\w@.-]*$/;
/** What reading says when there is no such file: the request falls through. */
const NO_SUCH_FILE = new Set(['ENOENT', 'ENOTDIR', 'EISDIR']);

/** The dashboard file a request's path names, or null when it cannot name one. @param {string} urlPath @returns {string|null} */
function dashboardFile(urlPath) {
  let wanted;
  try { wanted = decodeURIComponent(urlPath); } catch { return null; }
  const parts = (wanted.endsWith('/') ? `${wanted}index.html` : wanted).split('/').filter(Boolean);
  return parts.length && parts.every((part) => DASHBOARD_PATH_PART.test(part)) ? path.join(DASHBOARD_DIR, ...parts) : null;
}

/**
 * The dashboard's static files with the strict CSP, on an express app: here,
 * and on the device port for paired machines (machines/deviceLink.js).
 * Unknown paths fall through.
 *
 * Each file is read whole and sent, never opened or streamed (express.static, res.sendFile): to open a file inside
 * app.asar, Electron first copies it to the temp folder and renames it there, and while another program holds that
 * folder the rename fails, so every page was "not found" (seen while Windows cleaned up temp files).
 * @param {import('express').Express} app
 */
export function serveDashboard(app) {
  app.use((_req, res, next) => { res.setHeader('Content-Security-Policy', DASHBOARD_CSP); res.setHeader('X-Content-Type-Options', 'nosniff'); next(); });
  app.use((req, res, next) => {
    const file = req.method === 'GET' || req.method === 'HEAD' ? dashboardFile(req.path) : null;
    if (!file) { next(); return; }
    fs.promises.readFile(file).then((bytes) => {
      // Cache font binaries; everything else stays ETag-revalidated so updates never serve stale art.
      res.setHeader('Cache-Control', /\.(?:woff2?|ttf|otf)$/i.test(file) ? 'public, max-age=3600' : 'public, max-age=0');
      res.type(path.extname(file) || 'application/octet-stream').send(bytes); // send: the ETag (of the bytes), 304 and HEAD
    }).catch((e) => next(NO_SUCH_FILE.has(e?.code) ? undefined : e));
  });
}

/** @param {string|undefined} hostHeader */
export function hostName(hostHeader) {
  const h = String(hostHeader ?? '').trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  return h.split(':')[0];
}

/**
 * The port v3 listens on: the dev port while it is set, else the gateway port.
 * @param {Registry} rules @param {number|null} [devPort] default besidePort(NETWORK_V3_DEV_PORT): the dev port until the cut-over, then null
 * @returns {number}
 */
export function resolvePort(rules, devPort = besidePort(NETWORK_V3_DEV_PORT)) {
  return devPort ?? rules.get('network.port');
}

/**
 * @param {{rules: Registry, router: Router, activity: Activity, version: string, port?: number, api?: import('express').Router, auth?: {callerOf: (req: *) => Promise<*>}|null,
 *   toolList?: import('./toolListChanged.js').ToolListWatch|null, access?: import('./agentAccess.js').AgentAccess|null, streamKeepAliveMs?: number}} o
 *   port overrides the rule (tests pass 0 for any free port); api: the dashboard API (api.js), mounted at /api;
 *   auth (auth.js): tells a device's session from the hub's at initialize; without it every session is the hub's;
 *   access: the agents with powers of their own (agentAccess.js); toolList: TOOLS_LIST_CHANGED_NOTIFY (without it GET /mcp opens no stream); streamKeepAliveMs: tests only
 * @returns {Promise<RunningServer>}
 */
export async function startServer({ rules, router, activity, version, port, api, auth = null, toolList = null, access = null, streamKeepAliveMs = NETWORK_MCP_KEEPALIVE_MS }) {
  const app = express();
  app.disable('x-powered-by');

  // Draining (close with drainMs): new requests are turned away with a header that tells the doorway nothing was done;
  // requests already inside finish. v2: server.js trackRequests.
  let draining = false;
  let inflight = 0;
  app.use((_req, res, next) => {
    if (draining) {
      res.set(NETWORK_DRAINING_HEADER, '1').set('connection', 'close');
      res.status(UNAVAILABLE).json({ error: 'Roblox Agent Gateway is restarting; try again in a moment.' });
      return;
    }
    inflight++;
    let counted = true;
    const done = () => { if (counted) { counted = false; inflight--; } };
    res.on('finish', done);
    res.on('close', done);
    // A GET /mcp stream stays open for the session's life: it is not a request a drain waits for.
    res.locals.uncount = done;
    next();
  });

  // A page that rebinds its own name to this PC still sends its own Host.
  app.use((req, res, next) => {
    if (!NETWORK_GUARD_LOOPBACK_HOST || LOOPBACK_NAMES.has(hostName(req.headers.host))) return next();
    const d = activity.decide({ constant: 'network.NETWORK_GUARD_LOOPBACK_HOST', action: 'refuse', summary: `Refused ${req.method} ${req.path} for host ${hostName(req.headers.host) || '(none)'}`, detail: { host: hostName(req.headers.host), path: req.path } });
    res.status(FORBIDDEN).json({ error: d.forAgent() });
  });
  app.use(express.json({ limit: NETWORK_JSON_BODY_LIMIT_BYTES }));

  const endpoint = createAgentEndpoint({ rules, router, version, toolList, access });

  app.post('/mcp', async (req, res) => {
    // APP_UPDATE_QUEUES_HELD_CALLS: nothing runs; the doorway holds the call and sends it to the next gateway.
    const held = router.heldByUpdate(req.body, { session: sessionOf(req) });
    if (held) {
      const r = heldReply(req.body, held);
      res.status(r.status).set(r.headers).send(r.body);
      return;
    }
    // Who is calling: an initialize gets a session id in Mcp-Session-Id, which
    // the client sends back on every later request. The transport stays
    // stateless; the id only names the client (router.clients).
    const messages = Array.isArray(req.body) ? req.body : [req.body];
    const init = messages.some((m) => m && typeof m === 'object' && m.method === 'initialize');
    // Whose session: a paired device's when its initialize sent that device's token, else the hub's.
    const caller = init && auth ? await auth.callerOf(req).catch(() => null) : null;
    const { session, opened } = endpoint.sessionFor(req.body, sessionOf(req), ownerOf(caller));
    if (opened && session) res.setHeader(SESSION_HEADER, session);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const server = endpoint.makeMcpServer(session, await endpoint.agentOf(req.headers));
    res.on('close', () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      if (!res.headersSent) res.status(FAILED).json({ error: errorText(e) });
    }
  });
  // A session's stream for what the server says on its own (MCP Streamable HTTP): only notifications/tools/list_changed
  // (TOOLS_LIST_CHANGED_NOTIFY), at once when the list changed since the session fetched it, and when settings change it.
  // A comment line every streamKeepAliveMs keeps the client from dropping a silent stream (NETWORK_MCP_KEEPALIVE_MS).
  app.get('/mcp', (req, res) => {
    const session = sessionOf(req);
    if (!toolList || !session || !String(req.headers.accept ?? '').includes('text/event-stream')) {
      res.status(NOT_ALLOWED).send('Stateless MCP endpoint; use POST.');
      return;
    }
    res.locals.uncount?.();
    router.clients.seen(session);
    res.writeHead(OK, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', [SESSION_HEADER]: session });
    res.flushHeaders?.();
    const detach = toolList.attach(session, res);
    const beat = setInterval(() => { res.write(': keep-alive\n\n'); }, streamKeepAliveMs);
    beat.unref?.();
    res.on('close', () => { clearInterval(beat); detach(); });
  });
  // A client ending its session drops out of the connected list; without a known session there is nothing to end.
  app.delete('/mcp', (req, res) => {
    // A session that ended is forgotten by the tool-list watch too (an idle one is kept: its client may come back).
    if (router.clients.close(sessionOf(req))) { toolList?.forget(/** @type {string} */ (sessionOf(req))); res.status(OK).end(); return; }
    res.status(NOT_ALLOWED).send('Stateless MCP endpoint.');
  });

  if (api) {
    app.use('/api', api);
  } else {
    app.get('/api/activity', (_req, res) => { res.json({ entries: activity.list() }); });
    app.get('/api/status', (_req, res) => { res.json(router.status()); });
  }

  // The dashboard: static files only, with a strict CSP. Unknown paths fall through to 404.
  serveDashboard(app);

  const host = NETWORK_LOOPBACK_ONLY ? '127.0.0.1' : '0.0.0.0';
  const listenPort = port ?? resolvePort(rules);
  /** @type {import('node:http').Server} */
  const http = await new Promise((resolve, reject) => {
    const s = app.listen(listenPort, host, () => resolve(s));
    s.once('error', reject);
  });
  const address = http.address();
  const actual = typeof address === 'object' && address ? address.port : listenPort;
  return {
    url: `http://127.0.0.1:${actual}/mcp`,
    port: actual,
    host,
    get inflight() { return inflight; },
    close: async ({ drainMs = 0 } = {}) => {
      const closed = new Promise((resolve) => { http.close(() => resolve(undefined)); });
      if (drainMs > 0) {
        draining = true;
        http.closeIdleConnections?.();
        const deadline = Date.now() + drainMs;
        if (inflight) activity.event({ type: 'gateway', message: `draining: waiting for ${inflight} request(s) to finish` });
        while (inflight > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, NETWORK_GATEWAY_DRAIN_POLL_MS));
        if (inflight) activity.event({ type: 'gateway', message: `drain gave up after ${Math.round(drainMs / 1000)} s with ${inflight} request(s) still running` });
      }
      http.closeAllConnections?.();
      await closed;
    },
  };
}
