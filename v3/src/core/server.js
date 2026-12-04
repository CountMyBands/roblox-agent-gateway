// @ts-check
// The agent endpoint: stateless MCP over streamable HTTP at POST /mcp, bound
// to this PC only, and the dashboard's API under /api (api.js, API.md; its
// admin routes need the admin token, never an Origin). Without an API router
// only the read-only activity feed and status are served.
// Each POST gets a fresh MCP server, so the instructions always reflect the
// rules and machine states of the moment.
// v2: server.js makeMcpServer(), app.post("/mcp"), createRequestGuard.
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { instructions } from './instructions.js';
import { errorText } from '../machines/backend.js';
import { NETWORK_GUARD_LOOPBACK_HOST, NETWORK_JSON_BODY_LIMIT_BYTES, NETWORK_LOOPBACK_ONLY, NETWORK_V3_DEV_PORT } from '../constants/network.js';

/**
 * @typedef {import('../rules/registry.js').Registry} Registry
 * @typedef {import('./router.js').Router} Router
 * @typedef {import('./activity.js').Activity} Activity
 * @typedef {{url: string, port: number, host: string, close: () => Promise<void>}} RunningServer
 */

// HTTP status codes (protocol, not policy).
const FORBIDDEN = 403; // not-a-rule: HTTP status
const NOT_ALLOWED = 405; // not-a-rule: HTTP status
const FAILED = 500; // not-a-rule: HTTP status
const LOOPBACK_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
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
 * @param {{rules: Registry, router: Router, activity: Activity, version: string, port?: number, api?: import('express').Router}} o
 *   port overrides the rule (tests pass 0 for any free port); api: the dashboard API (api.js), mounted at /api
 * @returns {Promise<RunningServer>}
 */
export async function startServer({ rules, router, activity, version, port, api }) {
  const app = express();
  app.disable('x-powered-by');

  // A page that rebinds its own name to this PC still sends its own Host.
  app.use((req, res, next) => {
    if (!NETWORK_GUARD_LOOPBACK_HOST || LOOPBACK_NAMES.has(hostName(req.headers.host))) return next();
    const d = activity.decide({ constant: 'network.NETWORK_GUARD_LOOPBACK_HOST', action: 'refuse', summary: `Refused ${req.method} ${req.path} for host ${hostName(req.headers.host) || '(none)'}`, detail: { host: hostName(req.headers.host), path: req.path } });
    res.status(FORBIDDEN).json({ error: d.forAgent() });
  });
  app.use(express.json({ limit: NETWORK_JSON_BODY_LIMIT_BYTES }));

  const makeMcpServer = () => {
    const server = new Server({ name: 'agent-gateway', version }, { capabilities: { tools: {} }, instructions: instructions(rules, router) });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: /** @type {*} */ (router.tools()) }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => /** @type {*} */ (router.call(params.name, params.arguments ?? {})));
    return server;
  };

  app.post('/mcp', async (req, res) => {
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const server = makeMcpServer();
    res.on('close', () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      if (!res.headersSent) res.status(FAILED).json({ error: errorText(e) });
    }
  });
  app.get('/mcp', (_req, res) => { res.status(NOT_ALLOWED).send('Stateless MCP endpoint; use POST.'); });
  app.delete('/mcp', (_req, res) => { res.status(NOT_ALLOWED).send('Stateless MCP endpoint.'); });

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
