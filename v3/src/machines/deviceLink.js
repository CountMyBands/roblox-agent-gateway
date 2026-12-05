// @ts-check
// The device link, hub side: how a machine paired by code (Add a machine >
// Code, pairing.js) is reached. The gateway app on that machine dials out to
// the hub's device port (DEVICES_PORT; DEVICES_V3_DEV_PORT until the
// cut-over) at DEVICES_LINK_PATH, a WebSocket, sending its device token as a
// Bearer header; the hub never dials in. A missing, wrong or revoked token is
// refused before the socket opens (DEVICES_LINK_NEEDS_TOKEN), and so is a
// token of a machine the hub reaches another way. The app then says hello
// (protocol, host name, OS, app version); another protocol is refused with a
// line that says to update. One connection per machine: the newest wins.
//
// The hub drives (DEVICES_HUB_DRIVEN_ONLY): it sends requests, the app
// answers. A request from the app is refused. Through the link go:
//   - the machine's Studio MCP session: mcp.open starts the StudioMCP the app
//     runs, then each JSON-RPC message travels as {type:'mcp'}; a Backend
//     uses it as its transport (transport()), so the router, health, launches
//     and test copies work on top unchanged;
//   - the machine's place host (placeHost()): host.<method> runs the app's
//     own place host there; place files and captures cross in pieces of
//     DEVICES_LINK_CHUNK_BYTES;
//   - ping and info (system info, DEVICES_SHARE_SYSTEM_INFO).
// The one thing the app starts: its agents' MCP calls (DEVICES_AGENT_MCP_VIA_LINK).
// An agent on that machine calls the app's own endpoint there
// (devices/agentMcp.js); the app passes each HTTP request on as {type:'agent'}
// and the hub answers it with its own agent endpoint (core/agentEndpoint.js),
// as that device: the same tools, rules, observe-mode refusals and Activity,
// and the session is the device's own (clients.js).
// Heartbeats every DEVICES_HEARTBEAT_MS; DEVICES_MISSED_HEARTBEATS silent
// beats close the link. A message over DEVICES_MAX_MESSAGE_MB closes it too.
// When the link closes the machine's Backend goes down with
// MACHINES_DEVICE_LINK_WAITING_MESSAGE; when the app reconnects it comes back
// at once. Unpairing drops the link (drop()).
//
// The device port also answers POST /api/pair (the code exchange, pairing.js),
// so a machine on the network can pair, and serves the hub's dashboard to
// paired machines (v2's way): the static files with the strict CSP, and /api
// for a device token only (Authorization: Bearer). The admin header means
// nothing here (it is dropped before anything reads it), so the API's own
// need('hub'|'any') rules refuse hub-only actions and approving uploads takes
// devices.canApprove. GET /api/connect tells a device's Connect window its
// own agent address.
//
// Tailscale (DEVICES_TAILSCALE_PUBLISH): once the port is open on this PC the
// hub runs `tailscale serve --bg --http=<port> http://127.0.0.1:<port>`
// through the injected process runner, so apps reach it from anywhere on the
// tailnet; it is unpublished only when the app quits
// (DEVICES_TAILSCALE_UNPUBLISH_ON_QUIT_ONLY). The welcome names the routes
// (LAN, tailnet) and hubUrl() the address the Add a machine > Code window
// offers (DEVICES_HUB_URL_PREFER).
//
// Messages (JSON text frames; DEVICES_PROTOCOL_VERSION):
//   app → hub  {type:'hello', protocol, machine?, hostname, os, client:{version, platform, arch}, capabilities, agentMcp?}
//   hub → app  {type:'welcome', protocol, hub, machine, heartbeatMs, routes, agents} | {type:'reject', reason, constant}
//   hub → app  {type:'routes', routes}                  (the routes changed: Tailscale published)
//   app → hub  {type:'agent', id, method, headers, body} hub → app {type:'agent-reply', id, status, headers, body}
//   hub → app  {type:'request', id, method, params}     app → hub {type:'response', id, result} | {type:'response', id, error:{message}}
//   both       {type:'ping', t} | {type:'pong', t}
//   both       {type:'mcp', channel, message}           app → hub {type:'mcp-closed', channel, reason}
// v2: lib/devices.js (the WebSocket server, sessions, heartbeat, pair/unpair), client/rag-client.mjs.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import express from 'express';
import { WebSocketServer } from 'ws';
import { JSONRPCMessageSchema } from '@modelcontextprotocol/sdk/types.js';
import { NotConnected, errorText } from './backend.js';
import { osOf } from './placeHost.js';
import { fill } from '../core/text.js';
import { serveDashboard } from '../core/server.js';
import { Decision } from '../rules/decision.js';
import {
  DEVICES_AGENT_MCP_PORT, DEVICES_AGENT_MCP_V3_DEV_PORT, DEVICES_HUB_URL_PREFER, DEVICES_ROUTE_ORDER, DEVICES_TAILSCALE_PUBLISH,
  DEVICES_TAILSCALE_UNPUBLISH_ON_QUIT_ONLY, DEVICES_HEARTBEAT_MS, DEVICES_HELLO_TIMEOUT_MS, DEVICES_HUB_DRIVEN_ONLY_TEXT, DEVICES_INFO_TIMEOUT_MS, DEVICES_LAN_PREFER_ADAPTERS,
  DEVICES_LAN_PRIVATE_RANGES, DEVICES_LAN_SKIP_ADAPTERS, DEVICES_LINK_APP_MACHINES_ONLY_TEXT, DEVICES_LINK_CHUNK_BYTES, DEVICES_LINK_NEEDS_TOKEN_TEXT,
  DEVICES_LINK_PATH, DEVICES_LISTEN_RETRY_MS, DEVICES_MAX_MESSAGE_MB, DEVICES_MAX_MESSAGE_MB_TEXT, DEVICES_MISSED_HEARTBEATS, DEVICES_PORT,
  DEVICES_PROTOCOL_VERSION, DEVICES_PROTOCOL_VERSION_TEXT, DEVICES_REQUEST_TIMEOUT_MS, DEVICES_SHARE_SYSTEM_INFO, DEVICES_V3_DEV_PORT,
} from '../constants/devices.js';
import { MACHINES_DEVICE_LINK_WAITING_MESSAGE } from '../constants/machines.js';
import { NETWORK_ADMIN_TOKEN_HEADER, NETWORK_JSON_BODY_LIMIT_BYTES, NETWORK_LAN_ADDRESS } from '../constants/network.js';
import {
  TRANSFER_TAILSCALE_BINARY, TRANSFER_TAILSCALE_CANDIDATES_UNIX, TRANSFER_TAILSCALE_CANDIDATES_WINDOWS, TRANSFER_TAILSCALE_TIMEOUT_MS,
  TRANSFER_TAILSCALE_UNPUBLISH_TIMEOUT_MS,
} from '../constants/transfer.js';

/**
 * @typedef {import('../rules/registry.js').Registry} Registry
 * @typedef {import('../core/activity.js').Activity} Activity
 * @typedef {import('../core/auth.js').Caller} Caller
 * @typedef {import('./placeHost.js').PlaceHost} PlaceHost
 * @typedef {import('./backend.js').Link} Link
 * @typedef {import('ws').WebSocket} Socket
 * @typedef {import('./hosts/common.js').Run} Run
 * @typedef {import('../core/agentEndpoint.js').LinkRequest} LinkRequest
 * @typedef {import('../core/agentEndpoint.js').LinkReply} LinkReply
 *
 * @typedef {object} Session  one app's live connection
 * @property {string} machine
 * @property {Socket} socket
 * @property {number} connectedAt
 * @property {number} lastHeard
 * @property {{hostname: string|null, os: string|null, version: string|null, capabilities: string[], agentMcp: string|null}} app  what its hello said (agentMcp: its agents' own endpoint there)
 * @property {Record<string, *>|null} info   its system info, when it answered
 * @property {string|null} address           where it connected from
 * @property {Map<number, {resolve: (v: *) => void, reject: (e: Error) => void, timer: NodeJS.Timeout}>} pending
 * @property {Map<number, *>} channels       open Studio MCP sessions (LinkTransport)
 * @property {boolean} closed
 * @property {boolean} toldHubDriven         a refused request is recorded once per connection
 *
 * @typedef {{heartbeatMs?: number, missedHeartbeats?: number, helloTimeoutMs?: number, requestTimeoutMs?: number, infoTimeoutMs?: number}} Timing
 *   tests pass shorter times; the gateway uses the constants
 */

const MB = 1024 * 1024; // not-a-rule: bytes per MB
const CLOSE_NORMAL = 1000; // not-a-rule: WebSocket close code
const CLOSE_POLICY = 1008; // not-a-rule: WebSocket close code (policy violation)
const CLOSE_REASON_BYTES = 120; // not-a-rule: a WebSocket close reason holds at most 123 bytes
const UNAUTHORIZED = 401; // not-a-rule: HTTP status
const FORBIDDEN = 403; // not-a-rule: HTTP status
const NOT_FOUND = 404; // not-a-rule: HTTP status
const CREATED = 201; // not-a-rule: HTTP status
const BAD_REQUEST = 400; // not-a-rule: HTTP status
const ID_BYTES = 8; // not-a-rule: width of a transfer id
const SHOWN_CHARS = 200; // not-a-rule: how much of a device's own text Activity shows
const UNAVAILABLE = 503; // not-a-rule: HTTP status
const FAILED = 500; // not-a-rule: HTTP status
const RPC_INTERNAL = -32603; // not-a-rule: JSON-RPC internal error code
const TOO_BIG = 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH'; // the ws library's code for a message over maxPayload

/** @param {number} bytes */
const megabytes = (bytes) => (bytes / MB).toFixed(1);
/** @param {number} bytes */
const tooBigText = (bytes) => fill(DEVICES_MAX_MESSAGE_MB_TEXT, { mb: megabytes(bytes), max: DEVICES_MAX_MESSAGE_MB });
/** @param {string} machine */
const waiting = (machine) => fill(MACHINES_DEVICE_LINK_WAITING_MESSAGE, { machine });
/** @param {*} data */
function parse(data) {
  try { return JSON.parse(String(data)); } catch { return null; }
}
/** An HTTP answer carrying one JSON-RPC error, for an agent's call that could not be run. @param {number} status @param {string} message @returns {LinkReply} */
const rpcFailure = (status, message) => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: RPC_INTERNAL, message } }) });
/** A device's agent address as its hello gave it: http on this machine's loopback, path /mcp; else null. @param {*} v */
function agentAddress(v) {
  try {
    const u = new URL(String(v));
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) && u.pathname === '/mcp' && !u.search && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}
/** Where an agent on a paired device connects when its app has not said (DEVICES_AGENT_MCP_PORT). */
export const defaultAgentAddress = () => `http://127.0.0.1:${DEVICES_AGENT_MCP_V3_DEV_PORT ?? DEVICES_AGENT_MCP_PORT}/mcp`;

/** The Tailscale CLI on this PC (TRANSFER_TAILSCALE_BINARY, else its usual install places, else PATH). */
function tailscaleBinary() {
  const candidates = process.platform === 'win32'
    ? TRANSFER_TAILSCALE_CANDIDATES_WINDOWS.map((c) => c.replace('%ProgramFiles%', process.env.ProgramFiles || 'C:\\Program Files'))
    : TRANSFER_TAILSCALE_CANDIDATES_UNIX;
  return TRANSFER_TAILSCALE_BINARY ?? candidates.find((c) => { try { return fs.existsSync(c); } catch { return false; } }) ?? 'tailscale';
}

/**
 * The device port v3 listens on: the dev port while it is set, else DEVICES_PORT.
 * @param {number|null} [devPort] DEVICES_V3_DEV_PORT; the cut-over sets it to null
 */
export function resolveDevicePort(devPort = DEVICES_V3_DEV_PORT) {
  return devPort ?? DEVICES_PORT;
}

// ------------------------------------------------------------ the LAN address

/** An IPv4 address as a number. @param {string} ip */
const ipNumber = (ip) => ip.split('.').reduce((n, part) => n * 256 + Number(part), 0); // not-a-rule: IPv4 octets
/** @param {string} ip @param {string} cidr */
function inRange(ip, cidr) {
  const [base, bits] = cidr.split('/');
  const width = 2 ** (32 - Number(bits)); // not-a-rule: IPv4 width
  return Math.floor(ipNumber(ip) / width) === Math.floor(ipNumber(base) / width);
}
/** @param {string} s */
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The address other machines on the LAN reach this PC at (NETWORK_LAN_ADDRESS,
 * else a private IPv4 on a real adapter, wired and Wi-Fi first), or null.
 * @param {ReturnType<typeof os.networkInterfaces>} [interfaces]
 */
export function lanAddress(interfaces = os.networkInterfaces()) {
  if (NETWORK_LAN_ADDRESS) return NETWORK_LAN_ADDRESS;
  const skip = new RegExp(DEVICES_LAN_SKIP_ADAPTERS.map(escape).join('|'), 'i');
  const prefer = new RegExp(DEVICES_LAN_PREFER_ADAPTERS.map((p) => escape(p).replace('<n>', '\\d+')).join('|'), 'i');
  /** @type {{name: string, address: string}[]} */
  const found = [];
  for (const [name, entries] of Object.entries(interfaces ?? {})) {
    if (skip.test(name)) continue;
    for (const e of entries ?? []) {
      if (e.internal || (e.family !== 'IPv4' && /** @type {*} */ (e.family) !== 4)) continue; // not-a-rule: Node's IPv4 family tag
      if (DEVICES_LAN_PRIVATE_RANGES.some((cidr) => inRange(e.address, cidr))) found.push({ name, address: e.address });
    }
  }
  found.sort((a, b) => Number(prefer.test(b.name)) - Number(prefer.test(a.name)));
  return found[0]?.address ?? null;
}

// ------------------------------------------------------------ the link

/**
 * @param {{
 *   machines: () => Map<string, *>,
 *   activity: Activity,
 *   rules: Registry,
 *   authorize: (req: http.IncomingMessage) => Promise<Caller|null>,
 *   pairing?: () => (import('./pairing.js').Pairing|null),
 *   agents?: ((machine: string, req: LinkRequest) => Promise<LinkReply>)|null,
 *   dashboard?: () => (import('express').Router|null),
 *   tailscale?: {run?: Run|null, skip?: {constant: string, why: string}|null},
 *   hub?: {name: string, version: string},
 *   timing?: Timing,
 *   now?: () => number,
 *   lanAt?: () => string|null,
 * }} o
 *   lanAt: this PC's LAN address for the LAN listener (default lanAddress(); tests pass a second loopback address)
 *   machines: the router's backends (read at call time); authorize: auth.callerOf (a device's Bearer token);
 *   pairing: the code exchange POST /api/pair answers on the device port;
 *   agents: answers a device's agents' MCP requests (agentEndpoint.js handleLink, as that device); without it they are refused;
 *   dashboard: the dashboard API (api.js), served on the device port to device tokens; without it only the static files;
 *   tailscale: run: the process runner for the Tailscale CLI (only real entry points pass one; tests a fake);
 *   skip: why not to publish this run (a dev run beside v2), named in a Decision
 */
export function createDeviceLink({ machines, activity, rules, authorize, pairing = () => null, agents = null, dashboard = () => null, tailscale = {}, hub = { name: 'agent-gateway', version: '' }, timing = {}, now = Date.now, lanAt = () => lanAddress() }) {
  const heartbeatMs = timing.heartbeatMs ?? DEVICES_HEARTBEAT_MS;
  const missed = timing.missedHeartbeats ?? DEVICES_MISSED_HEARTBEATS;
  const helloTimeoutMs = timing.helloTimeoutMs ?? DEVICES_HELLO_TIMEOUT_MS;
  const requestTimeoutMs = timing.requestTimeoutMs ?? DEVICES_REQUEST_TIMEOUT_MS;
  const infoTimeoutMs = timing.infoTimeoutMs ?? DEVICES_INFO_TIMEOUT_MS;
  const maxBytes = DEVICES_MAX_MESSAGE_MB * MB;

  /** @type {Map<string, Session>} the connected apps, by machine */
  const sessions = new Map();
  /** @type {Map<string, {at: string, reason: string}>} why each machine's app last went away */
  const lastGone = new Map();
  /** @type {Map<string, string>} each machine's agent address, as its app last said */
  const agentAt = new Map();
  /** @type {{state: string, host: string|null}} the device port on the tailnet: 'pending'|'disabled'|'skipped'|'unavailable'|'published'|'failed: ...' */
  const tailnet = { state: 'pending', host: null };
  /** The last refusal recorded: an app that keeps trying is recorded once, not every DEVICES_CLIENT_REFUSED_PAUSE_MS, until one connects. */
  let lastRefusal = '';
  let nextId = 1;
  let nextChannel = 1;
  let closing = false;

  const wss = new WebSocketServer({ noServer: true, maxPayload: maxBytes });

  // ------------------------------------------------------------ sending

  /**
   * One message to an app. Throws when the link is closed or the message is too big.
   * @param {Session} session @param {*} message
   */
  function sendTo(session, message) {
    const text = JSON.stringify(message);
    const bytes = Buffer.byteLength(text);
    if (bytes > maxBytes) throw new Error(tooBigText(bytes));
    if (session.closed || session.socket.readyState !== session.socket.OPEN) throw new NotConnected(waiting(session.machine));
    session.socket.send(text);
  }
  /** @param {Session} session @param {*} message */
  const trySend = (session, message) => { try { sendTo(session, message); } catch { /* closed: nothing to tell */ } };

  /**
   * A request to an app, answered or failed within timeoutMs.
   * @param {Session} session @param {string} method @param {*} params @param {number} timeoutMs @returns {Promise<*>}
   */
  function request(session, method, params, timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        session.pending.delete(id);
        reject(new Error(`'${session.machine}' did not answer ${method} within ${Math.round(timeoutMs / 1000)} s`));
      }, timeoutMs);
      timer.unref?.();
      session.pending.set(id, { resolve, reject, timer });
      try { sendTo(session, { type: 'request', id, method, params }); } catch (e) {
        clearTimeout(timer);
        session.pending.delete(id);
        reject(e);
      }
    });
  }

  /**
   * A request to a machine's app; NotConnected while it has none.
   * @param {string} machine @param {string} method @param {*} [params] @param {{timeoutMs?: number}} [o]
   */
  function call(machine, method, params = {}, { timeoutMs = requestTimeoutMs } = {}) {
    const session = sessions.get(machine);
    if (!session) return Promise.reject(new NotConnected(waiting(machine)));
    return request(session, method, params, timeoutMs);
  }

  // ------------------------------------------------------------ a Studio MCP session over the link

  /**
   * An MCP transport (the SDK's Transport) whose messages travel over the
   * link to the StudioMCP the app runs: what a device machine's Backend
   * connects through instead of a stdio process.
   * @implements {Link}
   */
  class LinkTransport {
    /** @param {string} machine */
    constructor(machine) {
      this.machine = machine;
      /** @type {Session|null} */
      this.session = null;
      /** @type {number|null} */
      this.channel = null;
      this.ended = false;
      /** @type {string|undefined} why it closed, for the Backend's lastError */
      this.closeReason = undefined;
      /** @type {((message: *) => void)|undefined} */
      this.onmessage = undefined;
      /** @type {(() => void)|undefined} */
      this.onclose = undefined;
      /** @type {((e: Error) => void)|undefined} */
      this.onerror = undefined;
    }

    async start() {
      const session = sessions.get(this.machine);
      if (!session) throw new NotConnected(waiting(this.machine));
      const channel = nextChannel++;
      this.session = session;
      this.channel = channel;
      session.channels.set(channel, this);
      try {
        await request(session, 'mcp.open', { channel }, requestTimeoutMs);
      } catch (e) {
        session.channels.delete(channel);
        throw e;
      }
    }

    /** @param {*} message */
    async send(message) {
      if (this.ended || !this.session) throw new NotConnected(waiting(this.machine));
      sendTo(this.session, { type: 'mcp', channel: this.channel, message });
    }

    /** Closed by the Backend: the app stops that StudioMCP. */
    async close() {
      if (this.ended) return;
      const session = this.session;
      this.#end('closed by the hub');
      if (session && !session.closed) void request(session, 'mcp.close', { channel: this.channel }, requestTimeoutMs).catch(() => {});
    }

    /** The link or the StudioMCP there went away. @param {string} reason */
    gone(reason) {
      if (this.ended) return;
      this.#end(reason);
    }

    /** @param {string} reason */
    #end(reason) {
      this.ended = true;
      this.closeReason = reason;
      if (this.session && this.channel !== null) this.session.channels.delete(this.channel);
      this.onclose?.();
    }
  }

  /**
   * A new Studio MCP session to a machine's app, or null while it is not connected.
   * @param {string} machine @returns {Link|null}
   */
  const transport = (machine) => (sessions.has(machine) ? /** @type {Link} */ (/** @type {*} */ (new LinkTransport(machine))) : null);

  // ------------------------------------------------------------ the place host over the link

  /**
   * A device machine's place host: each method runs the app's own place host
   * on that machine. null when its OS can't be told (the machines.os problem).
   * @param {{id: string, machine: import('./backend.js').Machine}} backend @returns {PlaceHost|null}
   */
  function placeHost(backend) {
    const machine = backend.id;
    const hostOs = osOf(backend.machine, rules, true);
    if (!hostOs) return null;
    /** @param {string} method @param {*} [params] */
    const ask = (method, params = {}) => call(machine, `host.${method}`, params);
    return {
      os: hostOs,
      remote: true,
      listStudioProcesses: async () => /** @type {*} */ (await ask('listStudioProcesses')) ?? [],
      fileExists: async (file) => Boolean(await ask('fileExists', { file })),
      launch: async (spec, { background }) => ({ pid: (await ask('launch', { spec, background }))?.pid ?? null }),
      stopStudio: async (pid, o = {}) => { await ask('stopStudio', { pid, file: o.file ?? null }); },
      writePlace: async (name, bytes) => {
        const upload = crypto.randomBytes(ID_BYTES).toString('hex');
        const pieces = Math.max(1, Math.ceil(bytes.length / DEVICES_LINK_CHUNK_BYTES));
        for (let i = 0; i < pieces; i++) {
          await ask('writePlaceChunk', { upload, index: i, data: bytes.subarray(i * DEVICES_LINK_CHUNK_BYTES, (i + 1) * DEVICES_LINK_CHUNK_BYTES).toString('base64') });
        }
        const out = await ask('writePlace', { upload, name, size: bytes.length, pieces });
        return { path: String(out?.path ?? '') };
      },
      scanSignIn: async () => String((await ask('scanSignIn')) ?? ''),
      readCapture: async (relative) => {
        const head = await ask('readCapture', { relative });
        /** @type {Buffer[]} */
        const parts = [];
        for (let i = 0; i < Number(head?.pieces ?? 0); i++) parts.push(Buffer.from(String((await ask('readChunk', { id: head.id, index: i }))?.data ?? ''), 'base64'));
        const bytes = Buffer.concat(parts);
        if (bytes.length !== Number(head?.size)) throw new Error(`the capture from '${machine}' has ${bytes.length} bytes, not ${head?.size}`);
        return bytes;
      },
    };
  }

  // ------------------------------------------------------------ sessions

  /**
   * Ends a connection: its calls fail, its Studio MCP sessions close (so the
   * machine's Backend goes down), the socket closes.
   * @param {Session} session @param {string} reason @param {{code?: number, terminate?: boolean}} [o]
   */
  function closeSession(session, reason, { code = CLOSE_NORMAL, terminate = false } = {}) {
    if (session.closed) return;
    session.closed = true;
    if (sessions.get(session.machine) === session) sessions.delete(session.machine);
    const why = `the device link to '${session.machine}' closed (${reason})`;
    for (const p of session.pending.values()) { clearTimeout(p.timer); p.reject(new NotConnected(why)); }
    session.pending.clear();
    for (const t of [...session.channels.values()]) t.gone(why);
    session.channels.clear();
    try {
      if (terminate) session.socket.terminate();
      else session.socket.close(code, Buffer.from(reason).subarray(0, CLOSE_REASON_BYTES).toString());
    } catch { /* already gone */ }
    lastGone.set(session.machine, { at: new Date(now()).toISOString(), reason });
    activity.event({ type: 'device', machine: session.machine, message: `app disconnected (${reason})` });
  }

  /** A message from a connected app. @param {Session} session @param {*} data */
  function receive(session, data) {
    session.lastHeard = now();
    const m = parse(data);
    if (!m || typeof m !== 'object') return;
    switch (m.type) {
      case 'response': {
        const p = session.pending.get(m.id);
        if (!p) return;
        session.pending.delete(m.id);
        clearTimeout(p.timer);
        if (m.error) p.reject(new Error(String(m.error?.message ?? 'the device reported an error')));
        else p.resolve(m.result);
        return;
      }
      case 'ping':
        trySend(session, { type: 'pong', t: m.t });
        return;
      case 'mcp': {
        const t = session.channels.get(m.channel);
        if (t && JSONRPCMessageSchema.safeParse(m.message).success) t.onmessage?.(m.message);
        return;
      }
      case 'mcp-closed': {
        const said = m.reason ? `: ${String(m.reason).slice(0, SHOWN_CHARS)}` : '';
        session.channels.get(m.channel)?.gone(`the Studio MCP server on '${session.machine}' stopped${said}`);
        return;
      }
      case 'agent':
        // DEVICES_AGENT_MCP_VIA_LINK: an agent on that machine, run as that device.
        void agentCall(session, m);
        return;
      case 'request': {
        // DEVICES_HUB_DRIVEN_ONLY: the app answers; it never asks.
        if (!session.toldHubDriven) {
          session.toldHubDriven = true;
          activity.decide({ constant: 'devices.DEVICES_HUB_DRIVEN_ONLY', action: 'refuse', machine: session.machine, summary: `Refused a request from '${session.machine}''s app (${String(m.method ?? '?').slice(0, SHOWN_CHARS)}): only the hub asks over the device link`, detail: { method: String(m.method ?? '') } });
        }
        trySend(session, { type: 'response', id: m.id, error: { message: DEVICES_HUB_DRIVEN_ONLY_TEXT } });
        return;
      }
      default:
    }
  }

  /**
   * One HTTP request from an agent on a paired device, answered by the hub's
   * agent endpoint as that device. An answer too big for the link becomes an
   * error for that call only.
   * @param {Session} session @param {*} m
   */
  async function agentCall(session, m) {
    const id = m.id;
    /** @type {LinkReply} */
    let reply;
    if (!agents) reply = rpcFailure(UNAVAILABLE, "This hub does not take agent calls from its devices' apps.");
    else {
      try {
        reply = await agents(session.machine, { method: String(m.method ?? ''), headers: m.headers && typeof m.headers === 'object' ? m.headers : {}, body: m.body });
      } catch (e) { reply = rpcFailure(FAILED, errorText(e)); }
    }
    try { sendTo(session, { type: 'agent-reply', id, ...reply }); } catch (e) {
      if (!(e instanceof NotConnected)) trySend(session, { type: 'agent-reply', id, ...rpcFailure(FAILED, errorText(e)) });
    }
  }

  /**
   * Refuses a connection after it opened (a bad hello): a Decision, the reason to the app, then close.
   * @param {Socket} socket @param {string} machine @param {string} constant @param {string} line @param {string} summary
   */
  function rejectSocket(socket, machine, constant, line, summary) {
    const key = `${constant} ${machine}`;
    if (key !== lastRefusal) activity.decide({ constant, action: 'refuse', machine, agentText: line, summary, detail: { machine } });
    lastRefusal = key;
    try { socket.send(JSON.stringify({ type: 'reject', reason: line, constant })); } catch { /* closing anyway */ }
    try { socket.close(CLOSE_POLICY, 'rejected'); } catch { /* gone */ }
  }

  /**
   * The app's hello: refused, or the connection becomes the machine's session.
   * @param {Socket} socket @param {string} machine @param {*} data @param {string|null} address @returns {Session|null}
   */
  function hello(socket, machine, data, address) {
    const m = parse(data);
    if (m?.type !== 'hello' || Number(m.protocol) !== DEVICES_PROTOCOL_VERSION) {
      const theirs = m?.type === 'hello' ? String(m.protocol ?? 'none') : 'none';
      rejectSocket(socket, machine, 'devices.DEVICES_PROTOCOL_VERSION', fill(DEVICES_PROTOCOL_VERSION_TEXT, { theirs, ours: DEVICES_PROTOCOL_VERSION }),
        `Refused '${machine}''s app: it speaks device protocol ${theirs}, the hub ${DEVICES_PROTOCOL_VERSION}`);
      return null;
    }
    if (m.machine !== undefined && m.machine !== machine) {
      rejectSocket(socket, machine, 'devices.DEVICES_LINK_NEEDS_TOKEN', DEVICES_LINK_NEEDS_TOKEN_TEXT, `Refused an app that says it is '${String(m.machine).slice(0, SHOWN_CHARS)}' but holds '${machine}''s token`);
      return null;
    }
    const client = m.client && typeof m.client === 'object' ? m.client : {};
    /** @type {Session} */
    const session = {
      machine, socket, connectedAt: now(), lastHeard: now(), address, info: null, pending: new Map(), channels: new Map(), closed: false, toldHubDriven: false,
      app: {
        hostname: typeof m.hostname === 'string' ? m.hostname.slice(0, SHOWN_CHARS) : null,
        os: typeof m.os === 'string' ? m.os.slice(0, SHOWN_CHARS) : null,
        version: typeof client.version === 'string' ? client.version.slice(0, SHOWN_CHARS) : null,
        capabilities: Array.isArray(m.capabilities) ? m.capabilities.map(String) : [],
        agentMcp: agentAddress(m.agentMcp),
      },
    };
    if (session.app.agentMcp) agentAt.set(machine, session.app.agentMcp);
    lastRefusal = '';
    // DEVICES_ONE_CONNECTION_PER_DEVICE: the newest wins, as in v2.
    const old = sessions.get(machine);
    sessions.set(machine, session);
    if (old) {
      closeSession(old, 'replaced by a newer connection');
      activity.decide({ constant: 'devices.DEVICES_ONE_CONNECTION_PER_DEVICE', action: 'close', machine, summary: `Closed '${machine}''s older device link: its app connected again`, detail: { machine } });
    }
    trySend(session, { type: 'welcome', protocol: DEVICES_PROTOCOL_VERSION, hub, machine, heartbeatMs, routes: routes(), agents: Boolean(agents) });
    activity.event({ type: 'device', machine, message: `app connected (${[session.app.hostname, session.app.os, session.app.version && `app ${session.app.version}`].filter(Boolean).join(', ') || 'no details'})` });
    // System info for list_devices; a slow answer is simply skipped.
    if (DEVICES_SHARE_SYSTEM_INFO) {
      request(session, 'info', {}, infoTimeoutMs).then((info) => { session.info = { ...(info && typeof info === 'object' ? info : {}), at: new Date(now()).toISOString() }; }, () => {});
    }
    // The machine comes back at once, not at its next reconnect attempt.
    const backend = machines().get(machine);
    if (backend?.enabled && backend.state !== 'connected') {
      backend.backoff = null;
      void backend.connect();
    }
    return session;
  }

  /** A socket past the token check: waits for its hello, then carries messages. @param {Socket} socket @param {string} machine @param {http.IncomingMessage} req */
  function accept(socket, machine, req) {
    /** @type {Session|null} */
    let session = null;
    /** @type {number|null} */
    let tooBig = null;
    const address = req.socket.remoteAddress ?? null;
    const helloTimer = setTimeout(() => {
      rejectSocket(socket, machine, 'devices.DEVICES_HELLO_TIMEOUT_MS', fill(DEVICES_PROTOCOL_VERSION_TEXT, { theirs: 'none', ours: DEVICES_PROTOCOL_VERSION }), `Closed a connection from '${machine}''s app: it never said hello`);
    }, helloTimeoutMs);
    helloTimer.unref?.();
    socket.on('message', (data) => {
      if (session) { receive(session, data); return; }
      clearTimeout(helloTimer);
      if (socket.readyState !== socket.OPEN) return;
      session = hello(socket, machine, data, address);
    });
    socket.on('error', (e) => {
      if (/** @type {*} */ (e)?.code === TOO_BIG) tooBig = maxBytes;
    });
    socket.on('close', () => {
      clearTimeout(helloTimer);
      if (tooBig !== null) {
        activity.decide({ constant: 'devices.DEVICES_MAX_MESSAGE_MB', action: 'close', machine, summary: `Closed the device link to '${machine}': its app sent a message over ${DEVICES_MAX_MESSAGE_MB} MB`, detail: { machine, maxMB: DEVICES_MAX_MESSAGE_MB } });
      }
      if (session) closeSession(session, tooBig !== null ? `a message over ${DEVICES_MAX_MESSAGE_MB} MB` : 'connection closed');
    });
  }


  /**
   * Refuses before the WebSocket opens: a Decision, and a JSON line the app reads.
   * @param {import('node:stream').Duplex} socket @param {http.IncomingMessage} req @param {number} status @param {string} constant @param {string} line @param {string} summary @param {string} [machine]
   */
  function refuseUpgrade(socket, req, status, constant, line, summary, machine) {
    const key = `${constant} ${req.socket.remoteAddress ?? ''}`;
    if (key !== lastRefusal) activity.decide({ constant, action: 'refuse', ...(machine ? { machine } : {}), agentText: line, summary, detail: { status } });
    lastRefusal = key;
    const body = JSON.stringify({ error: line, reason: constant });
    try {
      socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
    } catch { /* gone */ }
  }

  /**
   * An app asking to open the link: its token must be a device token of a
   * machine paired by code (never the admin header).
   * @param {http.IncomingMessage} req @param {import('node:stream').Duplex} socket @param {Buffer} head
   */
  async function handleUpgrade(req, socket, head) {
    socket.on('error', () => {});
    let pathname = '';
    try { pathname = new URL(req.url ?? '/', 'http://device-port').pathname; } catch { /* not a path */ }
    if (pathname !== DEVICES_LINK_PATH || closing) { socket.destroy(); return; }
    /** @type {Caller|null} */
    let caller = null;
    try { caller = await authorize(req); } catch { caller = null; }
    const machine = caller?.device;
    if (!machine) {
      refuseUpgrade(socket, req, UNAUTHORIZED, 'devices.DEVICES_LINK_NEEDS_TOKEN', DEVICES_LINK_NEEDS_TOKEN_TEXT, `Refused a device link from ${req.socket.remoteAddress ?? 'an unknown address'}: no valid device token`);
      return;
    }
    const backend = machines().get(machine);
    if (backend?.machine?.transport?.kind !== 'device') {
      refuseUpgrade(socket, req, FORBIDDEN, 'devices.DEVICES_LINK_APP_MACHINES_ONLY', fill(DEVICES_LINK_APP_MACHINES_ONLY_TEXT, { machine }), `Refused a device link for '${machine}': the hub reaches it another way`, machine);
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => accept(ws, machine, req));
  }

  // Heartbeats: a ping each beat; an app silent for DEVICES_MISSED_HEARTBEATS beats is cut off.
  const beat = setInterval(() => {
    const t = now();
    for (const session of [...sessions.values()]) {
      if (t - session.lastHeard > heartbeatMs * missed) {
        activity.decide({ constant: 'devices.DEVICES_MISSED_HEARTBEATS', action: 'close', machine: session.machine, summary: `Closed the device link to '${session.machine}': its app stopped answering (${missed} missed heartbeats)`, detail: { machine: session.machine, silentMs: t - session.lastHeard } });
        closeSession(session, 'stopped answering', { terminate: true });
        continue;
      }
      trySend(session, { type: 'ping', t });
    }
  }, heartbeatMs);
  beat.unref?.();

  // ------------------------------------------------------------ the device port

  /** @type {{local: http.Server|null, lan: http.Server|null}} */
  const servers = { local: null, lan: null };
  /** @type {{port: number|null, local: string|null, lan: string|null}} */
  const listening = { port: null, local: null, lan: null };
  /** @type {NodeJS.Timeout|null} */
  let retry = null;
  let wantLan = false;

  const app = express();
  app.disable('x-powered-by');
  // The admin header opens nothing here: it is dropped before anything reads it.
  app.use((req, _res, next) => { delete req.headers[NETWORK_ADMIN_TOKEN_HEADER]; next(); });
  // Pairing by code from another machine (pairing.js); refusals are one plain line.
  app.post('/api/pair', express.json({ limit: NETWORK_JSON_BODY_LIMIT_BYTES }), (req, res) => {
    const p = pairing();
    if (!p) { res.status(NOT_FOUND).json({ error: 'Pairing is not available on this hub.' }); return; }
    Promise.resolve().then(() => p.exchange(req.body)).then(
      (out) => { res.status(CREATED).json(out); },
      (e) => { res.status(Number.isInteger(e?.status) ? e.status : BAD_REQUEST).json({ error: errorText(e), ...(e?.reason ? { reason: e.reason } : {}) }); },
    );
  });
  // The dashboard's API, for a paired machine's token only (Authorization: Bearer). A
  // missing or unknown token is refused here, the open reads (activity, status) included.
  /** @type {string} */
  let lastApiRefusal = '';
  app.use('/api', (req, res, next) => {
    Promise.resolve().then(() => authorize(req)).catch(() => null).then((caller) => {
      if (caller?.device) { res.locals.device = caller.device; next(); return; }
      // A page that keeps polling without a token is recorded once per address in a row.
      const key = req.socket.remoteAddress ?? '';
      const init = /** @type {const} */ ({ constant: 'network.NETWORK_GUARD_DASHBOARD_TOKEN', action: 'refuse', summary: `Refused ${req.method} /api${req.path} on the device port: no valid device token`, detail: { path: `/api${req.path}` } });
      const d = key === lastApiRefusal ? new Decision(rules, init) : activity.decide(init);
      lastApiRefusal = key;
      res.status(UNAUTHORIZED).json({ error: d.forAgent(), reason: 'network.NETWORK_GUARD_DASHBOARD_TOKEN' });
    });
  });
  // A device's Connect window: where agents on that machine connect (its app's own endpoint).
  app.get('/api/connect', (_req, res) => {
    const machine = String(res.locals.device);
    const device = machines().get(machine)?.machine?.transport?.kind === 'device';
    res.json({ machine, mcpUrl: sessions.get(machine)?.app.agentMcp ?? agentAt.get(machine) ?? (device ? defaultAgentAddress() : null) });
  });
  app.use('/api', express.json({ limit: NETWORK_JSON_BODY_LIMIT_BYTES }), (req, res, next) => {
    const api = dashboard();
    if (api) api(req, res, next); else next();
  });
  app.use('/api', (_req, res) => { res.status(NOT_FOUND).json({ error: 'No such route.' }); });
  // The dashboard itself: static files only, the same strict CSP as on this PC.
  serveDashboard(app);
  app.use((_req, res) => { res.status(NOT_FOUND).json({ error: "This is the hub's device port: the gateway app on a paired machine connects here." }); });

  /** @param {number} port @param {string} host @returns {Promise<{server: http.Server|null, error: *}>} */
  function listenOn(port, host) {
    return new Promise((resolve) => {
      const server = http.createServer(app);
      server.on('upgrade', (req, socket, head) => { void handleUpgrade(req, socket, head); });
      const failed = (/** @type {*} */ error) => resolve({ server: null, error });
      server.once('error', failed);
      server.listen(port, host, () => {
        server.off('error', failed);
        // Errors after it listens (accept failing with EMFILE, say) are logged, never thrown at the process.
        server.on('error', (e) => { activity.event({ type: 'device', message: `device port on ${host}:${port}: ${errorText(e)}` }); });
        resolve({ server, error: null });
      });
    });
  }

  async function listenAll() {
    if (retry) { clearTimeout(retry); retry = null; }
    if (closing || listening.port === null) return;
    let again = false;
    if (!servers.local) {
      const { server, error } = await listenOn(listening.port, '127.0.0.1');
      if (server) {
        servers.local = server;
        const a = server.address();
        if (typeof a === 'object' && a) listening.port = a.port;
        listening.local = `127.0.0.1:${listening.port}`;
        activity.event({ type: 'device', message: `device port open on ${listening.local}` });
      } else {
        again = true;
        activity.event({ type: 'device', message: `device port ${listening.port} is busy (${error?.code ?? errorText(error)}); trying again` });
      }
    }
    const lan = wantLan && servers.local ? lanAt() : null;
    if (servers.lan && listening.lan !== lan) {
      servers.lan.close();
      servers.lan.closeAllConnections?.();
      servers.lan = null;
      activity.event({ type: 'device', message: `device port closed to the LAN on ${listening.lan}:${listening.port}` });
      listening.lan = null;
    }
    if (lan && !servers.lan) {
      const { server, error } = await listenOn(/** @type {number} */ (listening.port), lan);
      if (server) {
        servers.lan = server;
        listening.lan = lan;
        activity.event({ type: 'device', message: `device port open to the LAN on ${lan}:${listening.port}` });
      } else {
        again = true;
        activity.event({ type: 'device', message: `could not open the device port to the LAN on ${lan}:${listening.port} (${error?.code ?? errorText(error)})` });
      }
    }
    if (again && !closing) {
      retry = setTimeout(() => { void listenAll(); }, DEVICES_LISTEN_RETRY_MS);
      retry.unref?.();
    }
  }

  /**
   * Opens the device port on this PC (loopback, which Tailscale serve
   * publishes) and, with lan, on the LAN address too. A busy port is tried
   * again every DEVICES_LISTEN_RETRY_MS. Port 0 (tests) takes a free port, loopback only.
   * @param {{port: number, lan?: boolean}} o
   */
  async function listen({ port, lan = false }) {
    listening.port = port;
    wantLan = lan && port > 0;
    await listenAll();
    if (servers.local) await publish().catch((e) => { tailnet.state = `failed: ${errorText(e)}`; });
    return { ...listening };
  }

  /**
   * devices.allowLan changed: opens or closes the LAN listener at once, as v2's
   * dashboard toggle did; this PC's port and the tailnet are left alone.
   * @param {boolean} lan
   */
  async function setLan(lan) {
    const want = lan && (listening.port ?? 0) > 0;
    if (want === wantLan) return { ...listening };
    wantLan = want;
    await listenAll();
    return { ...listening };
  }

  // ------------------------------------------------------------ Tailscale

  const tsRun = tailscale.run ?? null;
  /** The Tailscale CLI through the runner; a CLI that cannot start answers like a failed one. @param {string[]} args @param {number} timeoutMs */
  const ts = async (args, timeoutMs) => {
    if (!tsRun) return { code: null, stdout: '', stderr: 'no process runner' };
    try { return await tsRun(tailscaleBinary(), args, { timeoutMs }); } catch (e) { return { code: null, stdout: '', stderr: errorText(e) }; }
  };

  /**
   * Publishes the device port on the tailnet (DEVICES_TAILSCALE_PUBLISH), as
   * v2 did: this PC's MagicDNS name (tailscale serve answers only for it,
   * never the raw 100.x address), then `tailscale serve --bg`. Connected apps
   * are told the new route at once.
   */
  async function publish() {
    if (!DEVICES_TAILSCALE_PUBLISH) { tailnet.state = 'disabled'; return; }
    if (tailscale.skip) {
      tailnet.state = 'skipped';
      activity.decide({ constant: tailscale.skip.constant, action: 'skip', summary: `Did not publish the device port on the tailnet: ${tailscale.skip.why}`, detail: { port: listening.port } });
      return;
    }
    if (!tsRun) { tailnet.state = 'unavailable'; return; }
    const status = await ts(['status', '--json'], TRANSFER_TAILSCALE_TIMEOUT_MS);
    let host = null;
    if (status.code === 0) {
      try { host = String(JSON.parse(String(status.stdout))?.Self?.DNSName ?? '').replace(/\.$/, '') || null; } catch { /* not JSON */ }
    }
    if (!host) {
      tailnet.state = 'unavailable';
      activity.event({ type: 'device', message: 'no Tailscale name found on this PC; devices reach the device port on the LAN only' });
      return;
    }
    const port = listening.port;
    const r = await ts(['serve', '--bg', `--http=${port}`, `http://127.0.0.1:${port}`], TRANSFER_TAILSCALE_TIMEOUT_MS);
    if (r.code === 0 && !r.problem) {
      tailnet.state = 'published';
      tailnet.host = host;
      activity.event({ type: 'device', message: `device port published on the tailnet as ${host}:${port}` });
      for (const session of sessions.values()) trySend(session, { type: 'routes', routes: routes() });
    } else {
      tailnet.state = `failed: ${String(r.problem || r.stderr || `exit ${r.code}`).trim().slice(0, SHOWN_CHARS)}`;
      activity.event({ type: 'device', message: `tailscale serve failed for the device port (${tailnet.state.slice('failed: '.length)})` });
    }
  }

  /** Takes the device port off the tailnet: on quit, or on every stop when DEVICES_TAILSCALE_UNPUBLISH_ON_QUIT_ONLY is off. @param {boolean} quitting */
  async function unpublish(quitting) {
    if (tailnet.state !== 'published' || !(quitting || !DEVICES_TAILSCALE_UNPUBLISH_ON_QUIT_ONLY)) return;
    await ts(['serve', `--http=${listening.port}`, 'off'], TRANSFER_TAILSCALE_UNPUBLISH_TIMEOUT_MS);
    tailnet.state = 'pending';
    tailnet.host = null;
  }

  /** @param {string} kind */
  const routeRank = (kind) => { const i = DEVICES_ROUTE_ORDER.indexOf(kind); return i < 0 ? DEVICES_ROUTE_ORDER.length : i; };

  /** Where the app may dial, best first (DEVICES_ROUTE_ORDER): the LAN, then the tailnet. */
  function routes() {
    /** @type {{kind: string, url: string}[]} */
    const out = [];
    if (listening.lan && listening.port) out.push({ kind: 'lan', url: `ws://${listening.lan}:${listening.port}${DEVICES_LINK_PATH}` });
    if (tailnet.state === 'published' && tailnet.host && listening.port) out.push({ kind: 'tailscale', url: `ws://${tailnet.host}:${listening.port}${DEVICES_LINK_PATH}` });
    return out.sort((a, b) => routeRank(a.kind) - routeRank(b.kind));
  }

  /**
   * The hub address a new device is given (Add a machine > Code), by
   * DEVICES_HUB_URL_PREFER: the tailnet works from anywhere, then the LAN.
   * null while neither is open (the device port on this PC only).
   * @returns {{kind: string, url: string}|null}
   */
  function hubUrl() {
    if (!listening.port) return null;
    for (const kind of DEVICES_HUB_URL_PREFER) {
      if (kind === 'tailscale' && tailnet.state === 'published' && tailnet.host) return { kind, url: `http://${tailnet.host}:${listening.port}` };
      if (kind === 'lan' && listening.lan) return { kind, url: `http://${listening.lan}:${listening.port}` };
    }
    return null;
  }

  /**
   * Drops a machine's link now (unpairing: DEVICES_UNPAIR_REVOKES_ALL_TOKENS),
   * telling the app why. @param {string} machine @param {string} reason
   */
  function drop(machine, reason) {
    const session = sessions.get(machine);
    if (!session) return false;
    trySend(session, { type: 'reject', reason: DEVICES_LINK_NEEDS_TOKEN_TEXT, constant: 'devices.DEVICES_UNPAIR_REVOKES_ALL_TOKENS' });
    closeSession(session, reason, { code: CLOSE_POLICY });
    return true;
  }

  /** Each machine's app link, for status views (never a token). */
  function status() {
    return Object.fromEntries([...machines().values()].filter((b) => b.machine?.transport?.kind === 'device').map((b) => {
      const s = sessions.get(b.id);
      return [b.id, s
        ? { connected: true, connectedAt: new Date(s.connectedAt).toISOString(), lastHeardAt: new Date(s.lastHeard).toISOString(), app: s.app, info: s.info, address: s.address }
        : { connected: false, lastGone: lastGone.get(b.id) ?? null }];
    }));
  }

  /**
   * Stops the link: every app is told the hub is going, the port closes. The
   * tailnet publication stays for the next gateway unless the app is quitting
   * (DEVICES_TAILSCALE_UNPUBLISH_ON_QUIT_ONLY).
   * @param {{quitting?: boolean}} [o]
   */
  async function close({ quitting = false } = {}) {
    closing = true;
    await unpublish(quitting).catch(() => {});
    clearInterval(beat);
    if (retry) clearTimeout(retry);
    for (const session of [...sessions.values()]) closeSession(session, 'the hub is stopping', { code: CLOSE_NORMAL });
    for (const ws of wss.clients) ws.terminate();
    await Promise.all(Object.values(servers).filter(Boolean).map((s) => new Promise((resolve) => {
      const server = /** @type {http.Server} */ (s);
      server.closeAllConnections?.();
      server.close(() => resolve(undefined));
    })));
    servers.local = null;
    servers.lan = null;
  }

  return {
    listen, setLan, close, transport, placeHost, call, drop, status, routes, hubUrl,
    /** The device port on the tailnet: {state, host}. */
    get tailnet() { return { ...tailnet }; },
    /** Whether a machine's app is connected now. @param {string} machine */
    connected: (machine) => sessions.has(machine),
    /** Where the device port listens ({port, local, lan}). */
    get listening() { return { ...listening }; },
    /** ws:// URL of the link on this PC (tests). */
    get url() { return listening.local ? `ws://${listening.local}${DEVICES_LINK_PATH}` : null; },
    /** http:// base of the device port on this PC (pairing). */
    get base() { return listening.local ? `http://${listening.local}` : null; },
  };
}

/** @typedef {ReturnType<typeof createDeviceLink>} DeviceLink */
