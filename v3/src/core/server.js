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
// v2: server.js makeMcpServer(), app.post("/mcp"), createRequestGuard.
import express from 'express';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { instructions } from './instructions.js';
import { errorText } from '../machines/backend.js';
import { ownerOf } from './clients.js';
import { NETWORK_GUARD_LOOPBACK_HOST, NETWORK_JSON_BODY_LIMIT_BYTES, NETWORK_LOOPBACK_ONLY, NETWORK_V3_DEV_PORT } from '../constants/network.js';

/**
 * @typedef {import('../rules/registry.js').Registry} Registry
 * @typedef {import('./router.js').Router} Router
 * @typedef {import('./activity.js').Activity} Activity
 * @typedef {{url: string, port: number, host: string, close: () => Promise<void>}} RunningServer
 */

// HTTP status codes (protocol, not policy).
const OK = 200; // not-a-rule: HTTP status
const FORBIDDEN = 403; // not-a-rule: HTTP status
const NOT_ALLOWED = 405; // not-a-rule: HTTP status
const FAILED = 500; // not-a-rule: HTTP status
const LOOPBACK_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
/** The Streamable HTTP session header (MCP protocol, not policy). */
const SESSION_HEADER = 'mcp-session-id';
/** A session id as clients send it back: printable, bounded (the ids this server hands out are UUIDs). */
const SESSION_ID = /^[\x21-\x7e]{1,128}$/; // not-a-rule: MCP spec, visible ASCII; bound for a map key
/** The request's MCP session id, if it sent a usable one. @param {import('express').Request} req @returns {string|undefined} */
const sessionOf = (req) => {
  const v = req.headers[SESSION_HEADER];
  return typeof v === 'string' && SESSION_ID.test(v) ? v : undefined;
};
/** The dashboard's static files (v3/dashboard). They hold no secrets: the admin token reaches the page only through the URL fragment the app or dev entry point opens, never from the server. */
const DASHBOARD_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'dashboard');
/** Content-Security-Policy for the dashboard: only its own files, no inline scripts, images also from data:/blob: (thumbnails) and Roblox's CDN (avatars, icons). */
const DASHBOARD_CSP = "default-src 'self'; img-src 'self' data: blob: https://*.rbxcdn.com; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'";

/**
 * The port v3 listens on: the dev port while it is set, else the gateway port.
 * @param {Registry} rules @param {number|null} [devPort] NETWORK_V3_DEV_PORT; the cut-over sets it to null
 * @returns {number}
 */
export function resolvePort(rules, devPort = NETWORK_V3_DEV_PORT) {
  return devPort ?? rules.get('network.port');
}

/** @param {string|undefined} hostHeader */
function hostName(hostHeader) {
  const h = String(hostHeader ?? '').trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  return h.split(':')[0];
}

/**
 * @param {{rules: Registry, router: Router, activity: Activity, version: string, port?: number, api?: import('express').Router, auth?: {callerOf: (req: *) => Promise<*>}|null}} o
 *   port overrides the rule (tests pass 0 for any free port); api: the dashboard API (api.js), mounted at /api;
 *   auth (auth.js): tells a device's session from the hub's at initialize; without it every session is the hub's
 * @returns {Promise<RunningServer>}
 */
export async function startServer({ rules, router, activity, version, port, api, auth = null }) {
  const app = express();
  app.disable('x-powered-by');

  // A page that rebinds its own name to this PC still sends its own Host.
  app.use((req, res, next) => {
    if (!NETWORK_GUARD_LOOPBACK_HOST || LOOPBACK_NAMES.has(hostName(req.headers.host))) return next();
    const d = activity.decide({ constant: 'network.NETWORK_GUARD_LOOPBACK_HOST', action: 'refuse', summary: `Refused ${req.method} ${req.path} for host ${hostName(req.headers.host) || '(none)'}`, detail: { host: hostName(req.headers.host), path: req.path } });
    res.status(FORBIDDEN).json({ error: d.forAgent() });
  });
  app.use(express.json({ limit: NETWORK_JSON_BODY_LIMIT_BYTES }));

  /** @param {string|undefined} session the request's MCP session, naming its client (clients.js) */
  const makeMcpServer = (session) => {
    const server = new Server({ name: 'agent-gateway', version }, { capabilities: { tools: {} }, instructions: instructions(rules, router) });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: /** @type {*} */ (router.tools()) }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => /** @type {*} */ (router.call(params.name, params.arguments ?? {}, { session })));
    return server;
  };

  app.post('/mcp', async (req, res) => {
    // Who is calling: an initialize gets a session id in Mcp-Session-Id, which
    // the client sends back on every later request. The transport stays
    // stateless; the id only names the client (router.clients).
    const messages = Array.isArray(req.body) ? req.body : [req.body];
    const init = messages.find((m) => m && typeof m === 'object' && m.method === 'initialize');
    let session = sessionOf(req);
    if (init) {
      session = randomUUID();
      res.setHeader(SESSION_HEADER, session);
      // Whose session: a paired device's when it sent that device's token, else the hub's.
      const caller = auth ? await auth.callerOf(req).catch(() => null) : null;
      router.clients.open(session, init.params?.clientInfo, ownerOf(caller));
    } else {
      router.clients.seen(session);
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const server = makeMcpServer(session);
    res.on('close', () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      if (!res.headersSent) res.status(FAILED).json({ error: errorText(e) });
    }
  });
  app.get('/mcp', (_req, res) => { res.status(NOT_ALLOWED).send('Stateless MCP endpoint; use POST.'); });
  // A client ending its session drops out of the connected list; without a known session there is nothing to end.
  app.delete('/mcp', (req, res) => {
    if (router.clients.close(sessionOf(req))) { res.status(OK).end(); return; }
    res.status(NOT_ALLOWED).send('Stateless MCP endpoint.');
  });

  if (api) {
    app.use('/api', api);
  } else {
    app.get('/api/activity', (_req, res) => { res.json({ entries: activity.list() }); });
    app.get('/api/status', (_req, res) => { res.json(router.status()); });
  }

  // The dashboard: static files only, with a strict CSP. Unknown paths fall through to 404.
  app.use((_req, res, next) => { res.setHeader('Content-Security-Policy', DASHBOARD_CSP); res.setHeader('X-Content-Type-Options', 'nosniff'); next(); });
  app.use(express.static(DASHBOARD_DIR, { index: 'index.html', fallthrough: true }));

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
    close: () => new Promise((resolve) => {
      http.closeAllConnections?.();
      http.close(() => resolve());
    }),
  };
}
