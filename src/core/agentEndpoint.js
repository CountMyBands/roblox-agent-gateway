// @ts-check
// The agent endpoint's core, shared by the two ways an agent reaches the hub:
// POST /mcp on this PC (server.js), and an agent on a paired device, whose
// app passes each HTTP request over its device link (machines/deviceLink.js,
// DEVICES_AGENT_MCP_VIA_LINK). Both get a fresh MCP server per request, with
// the instructions of the moment, the same tools and the same router, so a
// device's call is run exactly like a hub call: the same rules, observe-mode
// refusals and Activity.
//
// Sessions: an initialize gets a new Mcp-Session-Id, which only names the
// client (router.clients, clients.js) for Connect and Activity. Over the link
// the session belongs to that device ('device:<machine>'), and a session id
// of another owner counts as none, so a device can neither use nor end
// another machine's session. An id nobody holds (the hub restarted since its
// initialize, or it was silent long enough to be dropped) becomes that
// device's again, so what the session starts still has an owner.
// v2: server.js makeMcpServer(), app.post("/mcp").
import { randomUUID } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { instructions } from './instructions.js';
import { keepAlive } from './keepAlive.js';
import { errorText } from '../machines/backend.js';
import { fill } from './text.js';
import { APP_UPDATE_QUEUES_HELD_CALLS_TEXT } from '../constants/app.js';
import { NETWORK_DRAINING_HEADER, NETWORK_DRAINING_UPDATE } from '../constants/network.js';
import { LIST_CHANGED } from './toolListChanged.js';
import { TOOLS_ACCESS_KEY_HEADER } from '../constants/tools.js';

/**
 * @typedef {import('../rules/registry.js').Registry} Registry
 * @typedef {import('./router.js').Router} Router
 * @typedef {{method: string, headers: Record<string, string>, body?: *}} LinkRequest   one HTTP request an app passed on
 * @typedef {{status: number, headers: Record<string, string>, body: string, streamed?: boolean}} LinkReply
 *   streamed: the answer already went out in parts (LinkPart); body is only what is left of it
 * @typedef {{status?: number, headers?: Record<string, string>, data: string}} LinkPart  a piece of an SSE answer; the first has its status and headers
 */

/** The Streamable HTTP session header (MCP protocol, not policy). */
export const SESSION_HEADER = 'mcp-session-id';
/** A session id as clients send it back: printable, bounded (the ids handed out are UUIDs). */
const SESSION_ID = /^[\x21-\x7e]{1,128}$/; // not-a-rule: MCP spec, visible ASCII; bound for a map key
/** Request headers a device's app passes on (the rest mean nothing to the endpoint). */
export const AGENT_HEADERS = Object.freeze(['accept', 'content-type', 'mcp-protocol-version', SESSION_HEADER, 'last-event-id', TOOLS_ACCESS_KEY_HEADER]);
const OK = 200; // not-a-rule: HTTP status
const NOT_ALLOWED = 405; // not-a-rule: HTTP status
const FAILED = 500; // not-a-rule: HTTP status
const UNAVAILABLE = 503; // not-a-rule: HTTP status

/** A usable session id from a header value, or undefined. @param {*} v @returns {string|undefined} */
export const sessionIdOf = (v) => (typeof v === 'string' && SESSION_ID.test(v) ? v : undefined);

/**
 * The answer to a request a pending update holds (router.heldByUpdate, APP_UPDATE_QUEUES_HELD_CALLS): unavailable, with
 * NETWORK_DRAINING_HEADER: NETWORK_DRAINING_UPDATE, which the doorway and a paired machine's app read as "nothing ran;
 * hold it and send it again", and a JSON-RPC error a client that reached the gateway directly can read.
 * @param {*} body the request's JSON-RPC message or batch @param {{tool: string, since: string}} held @returns {LinkReply}
 */
export function heldReply(body, held) {
  const first = Array.isArray(body) ? body.find((m) => m && typeof m === 'object') : body;
  const id = first && typeof first === 'object' && 'id' in first ? first.id : null;
  const message = fill(APP_UPDATE_QUEUES_HELD_CALLS_TEXT, { tool: held.tool, since: held.since });
  return {
    status: UNAVAILABLE,
    headers: { 'content-type': 'application/json', [NETWORK_DRAINING_HEADER]: NETWORK_DRAINING_UPDATE },
    body: JSON.stringify({ jsonrpc: '2.0', id, error: { code: ErrorCode.InternalError, message } }),
  };
}

/**
 * @param {{rules: Registry, router: Router, version: string, keepAliveMs?: number, toolList?: import('./toolListChanged.js').ToolListWatch|null, access?: Pick<import('./agentAccess.js').AgentAccess, 'callerOf'>|null}} o
 *   keepAliveMs: tests only (default NETWORK_MCP_KEEPALIVE_MS); toolList: each session's last-fetched tool list, for
 *   notifications/tools/list_changed (TOOLS_LIST_CHANGED_NOTIFY); access: the agents with powers, known by the key in
 *   TOOLS_ACCESS_KEY_HEADER on each request, never by a session, so one that is paused or removed is so at its next call
 */
export function createAgentEndpoint({ rules, router, version, keepAliveMs, toolList: watched = null, access = null }) {
  /**
   * A fresh MCP server for one request.
   * @param {string|undefined} session the request's MCP session, naming its client
   * @param {import('./router.js').CallCtx['agent']} [agent] whom its key names (agentOf)
   */
  const makeMcpServer = (session, agent) => {
    // An agent with a key has a list of its own, which the watch (one list for everybody) would take for a changed one.
    const toolList = agent ? null : watched;
    // logging: the keep-alive's fallback (keepAlive.js) is a debug log message when the client sent no progressToken.
    // tools.listChanged (TOOLS_LIST_CHANGED_NOTIFY): the client relists when told the list changed.
    const server = new Server({ name: 'agent-gateway', version }, { capabilities: { tools: { listChanged: Boolean(toolList) }, logging: {} }, instructions: instructions(rules, router) });
    server.setRequestHandler(ListToolsRequestSchema, async () => {
      const tools = router.tools(agent ? { agent } : {});
      toolList?.noteListed(session, tools);
      return { tools: /** @type {*} */ (tools) };
    });
    server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
      // A session whose list changed since it fetched it (an update, a restart, a setting) hears so first, on this call's stream.
      if (toolList?.due(session)) await extra.sendNotification(/** @type {*} */ ({ method: LIST_CHANGED.method })).catch(() => {});
      // NETWORK_MCP_KEEPALIVE_MS: a silent stream is dropped by the client after 300 s, so a long call keeps talking.
      const keep = keepAlive({ tool: params.name, progressToken: params._meta?.progressToken, send: (n) => extra.sendNotification(/** @type {*} */ (n)), ...(keepAliveMs ? { everyMs: keepAliveMs } : {}) });
      try {
        // signal: aborted when the client sends notifications/cancelled for this request (a tool that waits stops waiting).
        return /** @type {*} */ (await router.call(params.name, params.arguments ?? {}, { session, ...(agent ? { agent } : {}), progress: keep.say, push: keep.push, signal: extra.signal }));
      } finally {
        keep.stop();
      }
    });
    return server;
  };

  /** Whom a request's key names. @param {Record<string, string|string[]|undefined>} headers */
  const agentOf = async (headers) => access?.callerOf(headers);

  /**
   * Who is calling, for one request: an initialize opens a new session for
   * owner (its id goes back in Mcp-Session-Id); anything else keeps the sent
   * session listed. strict: a sent id of another owner counts as none, and one
   * nobody holds becomes owner's (Clients.adopt).
   * @param {*} body @param {string|undefined} sent @param {string} owner @param {{strict?: boolean}} [o]
   * @returns {{session: string|undefined, opened: boolean}}
   */
  function sessionFor(body, sent, owner, { strict = false } = {}) {
    const messages = Array.isArray(body) ? body : [body];
    const init = messages.find((m) => m && typeof m === 'object' && m.method === 'initialize');
    if (init) {
      const session = randomUUID();
      router.clients.open(session, init.params?.clientInfo, owner);
      return { session, opened: true };
    }
    const session = strict && sent && !router.clients.adopt(sent, owner) ? undefined : sent;
    router.clients.seen(session);
    return { session, opened: false };
  }

  /**
   * One HTTP request a paired device's app passed on over its link, answered
   * as POST/DELETE /mcp on this PC would be (stateless; JSON or one SSE
   * answer). owner: 'device:<machine>' (clients.js ownerOf). onPart: gets an SSE
   * answer's events as they come, so the agent there hears a long call's
   * keep-alives and progress; without it the answer is read whole.
   * @param {LinkRequest} req @param {{owner: string, onPart?: (part: LinkPart) => void}} o @returns {Promise<LinkReply>}
   */
  async function handleLink(req, { owner, onPart }) {
    const method = String(req?.method ?? '').toUpperCase();
    /** @type {Record<string, string>} */
    const headers = {};
    for (const name of AGENT_HEADERS) {
      const v = req?.headers?.[name];
      if (typeof v === 'string') headers[name] = v;
    }
    const sent = sessionIdOf(headers[SESSION_HEADER]);
    if (method === 'DELETE') {
      const ended = Boolean(sent) && router.clients.owns(/** @type {string} */ (sent), owner) && router.clients.close(sent);
      if (ended) watched?.forget(/** @type {string} */ (sent));
      return ended ? { status: OK, headers: {}, body: '' } : { status: NOT_ALLOWED, headers: { 'content-type': 'text/plain' }, body: 'Stateless MCP endpoint.' };
    }
    if (method !== 'POST') return { status: NOT_ALLOWED, headers: { 'content-type': 'text/plain' }, body: 'Stateless MCP endpoint; use POST.' };
    // APP_UPDATE_QUEUES_HELD_CALLS: the device's app holds this call and sends it to the next gateway.
    const held = router.heldByUpdate(req.body, { session: sent });
    if (held) return heldReply(req.body, held);
    const { session, opened } = sessionFor(req.body, sent, owner, { strict: true });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const server = makeMcpServer(session, await agentOf(headers));
    try {
      await server.connect(transport);
      const response = await transport.handleRequest(new Request('http://device-link/mcp', { method: 'POST', headers, body: JSON.stringify(req.body ?? null) }), { parsedBody: req.body });
      /** @type {Record<string, string>} */
      const out = {};
      const type = response.headers.get('content-type');
      if (type) out['content-type'] = type;
      if (opened && session) out[SESSION_HEADER] = session;
      if (!onPart || !response.body || !type?.includes('text/event-stream')) return { status: response.status, headers: out, body: await response.text() };
      const decoder = new TextDecoder();
      let first = true;
      for await (const chunk of /** @type {AsyncIterable<Uint8Array>} */ (/** @type {*} */ (response.body))) {
        const data = decoder.decode(chunk, { stream: true });
        if (!data) continue;
        onPart({ ...(first ? { status: response.status, headers: out } : {}), data });
        first = false;
      }
      return { status: response.status, headers: out, body: decoder.decode(), ...(first ? {} : { streamed: true }) };
    } catch (e) {
      return { status: FAILED, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: ErrorCode.InternalError, message: errorText(e) } }) };
    } finally {
      await transport.close().catch(() => {});
      await server.close().catch(() => {});
    }
  }

  return { makeMcpServer, sessionFor, handleLink, agentOf };
}

/** @typedef {ReturnType<typeof createAgentEndpoint>} AgentEndpoint */
