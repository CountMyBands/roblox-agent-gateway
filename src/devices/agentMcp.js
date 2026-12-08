// @ts-check
// The agent endpoint on a paired device (DEVICES_AGENT_MCP_VIA_LINK): an
// agent on this machine connects to http://127.0.0.1:<port>/mcp here (the
// hub's gateway port, network.port, as its welcome says, so an agent's config
// reads the same on every machine; DEVICES_AGENT_MCP_V3_DEV_PORT until the
// cut-over), with no token in its config. Each request goes to the hub over this
// machine's device link (client.js agent()), where the hub's own agent
// endpoint runs it as this device: the same tools, rules, observe-mode
// refusals and Activity, and the session listed under this machine only.
// While the link is down a call fails at once with one line saying so
// (DEVICES_AGENT_MCP_LINK_DOWN_TEXT, HTTP 503), and works again when the app
// reconnects.
//
// Bound to 127.0.0.1 only, and it answers only to a loopback Host
// (NETWORK_GUARD_LOOPBACK_HOST), so a web page that rebinds its own name to
// this machine cannot use it. Nothing here sees or sends the device token:
// the link carries it.
// v2: none: v2's device agents called the hub's device port with a token.
import express from 'express';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { LOOPBACK_NAMES, hostName } from '../core/server.js';
import { AGENT_HEADERS } from '../core/agentEndpoint.js';
import { errorText } from '../machines/backend.js';
import { DEVICES_AGENT_MCP_V3_DEV_PORT } from '../constants/devices.js';
import { besidePort } from '../core/beside.js';
import { ruleDefault } from '../rules/defaults.js';
import { NETWORK_GUARD_LOOPBACK_HOST, NETWORK_GUARD_LOOPBACK_HOST_TEXT, NETWORK_JSON_BODY_LIMIT_BYTES } from '../constants/network.js';

const FORBIDDEN = 403; // not-a-rule: HTTP status
const NOT_ALLOWED = 405; // not-a-rule: HTTP status
const UNAVAILABLE = 503; // not-a-rule: HTTP status
const FAILED = 500; // not-a-rule: HTTP status

/**
 * The port the agent endpoint takes: the dev port beside a live gateway, else the hub's gateway port (its welcome's
 * agentPort, kept with the pairing), else network.port's default before the hub has said.
 * @param {number|null} [devPort] default besidePort(DEVICES_AGENT_MCP_V3_DEV_PORT): the dev port until the cut-over, then null
 * @param {number|null} [hubPort] the hub's network.port, as it last said
 * @returns {number}
 */
export function resolveAgentMcpPort(devPort = besidePort(DEVICES_AGENT_MCP_V3_DEV_PORT), hubPort = null) {
  return devPort ?? hubPort ?? ruleDefault('network.port');
}

/** One JSON-RPC error as the whole answer. @param {import('express').Response} res @param {number} status @param {string} message @param {*} [id] */
function rpcError(res, status, message, id = null) {
  res.status(status).json({ jsonrpc: '2.0', id, error: { code: ErrorCode.ConnectionClosed, message } });
}

/**
 * Starts the endpoint and tells the client its address (the hub shows it in
 * this machine's Connect window).
 * @param {{client: import('./client.js').DeviceClient, port?: number, log?: (line: string) => void}} o
 *   port: default resolveAgentMcpPort(); tests and the demo pass 0 for a free one
 * @returns {Promise<{url: string, port: number, close: () => Promise<void>}>}
 */
export async function startAgentMcp({ client, port = resolveAgentMcpPort(), log = () => {} }) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    if (!NETWORK_GUARD_LOOPBACK_HOST || LOOPBACK_NAMES.has(hostName(req.headers.host))) { next(); return; }
    res.status(FORBIDDEN).json({ error: NETWORK_GUARD_LOOPBACK_HOST_TEXT });
  });

  /** Passes one request to the hub and writes its answer back. @param {import('express').Request} req @param {import('express').Response} res */
  const pass = async (req, res) => {
    /** @type {Record<string, string>} */
    const headers = {};
    for (const name of AGENT_HEADERS) {
      const v = req.headers[name];
      if (typeof v === 'string') headers[name] = v;
    }
    const id = !Array.isArray(req.body) && req.body && typeof req.body === 'object' ? req.body.id ?? null : null;
    try {
      const reply = await client.agent({ method: req.method, headers, body: req.body });
      for (const [k, v] of Object.entries(reply.headers ?? {})) if (typeof v === 'string') res.setHeader(k, v);
      res.status(reply.status).send(reply.body);
    } catch (e) {
      const err = /** @type {*} */ (e);
      if (err?.name !== 'LinkDown') log(`agent call: ${errorText(e)}`);
      rpcError(res, err?.name === 'LinkDown' ? UNAVAILABLE : Number.isInteger(err?.status) ? err.status : FAILED, errorText(e), id);
    }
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
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}
