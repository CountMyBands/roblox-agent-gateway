// @ts-check
// The device link, hub side: how a machine paired by code (Add a machine >
// Code, pairing.js) is reached. The gateway app on that machine dials out to
// the hub's device port (the devices.port rule) at DEVICES_LINK_PATH, a WebSocket, sending its device token as a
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
// Tailscale (devices.tailscalePublish): once the port is open on this PC the
// hub runs `tailscale serve --bg --http=<port> http://127.0.0.1:<port>`
// through the injected process runner, so apps reach it from anywhere on the
// tailnet; it is unpublished only when the app quits
// (DEVICES_TAILSCALE_UNPUBLISH_ON_QUIT_ONLY). The welcome names the routes
// (LAN, tailnet) and hubUrl() the address the Add a machine > Code window
// offers (DEVICES_HUB_URL_PREFER).
//
// A new device port (devices.port) applies at the next start. Until then
// each welcome and routes message names it (nextPort) and repeats the routes
// on it, and a change is pushed to the connected apps at once (portChanged()),
// so they keep the new address and find the hub there after the restart. An
// app that was offline the whole time still dials the old port: pair it again.
// Each welcome also names the hub's gateway port (agentPort, network.port):
// the app opens its agents' endpoint on that port (devices/agentMcp.js).
//
// Messages (JSON text frames; DEVICES_PROTOCOL_VERSION):
//   app → hub  {type:'hello', protocol, machine?, hostname, os, client:{version, platform, arch}, capabilities, agentMcp?}
//   hub → app  {type:'welcome', protocol, hub, machine, heartbeatMs, routes, nextPort?, agentPort?, agents, hubCert?:{sha256}} | {type:'reject', reason, constant}
//              hubCert: the hub certificate's pin (tls/hubCert.js) for encrypted LAN sync; the app checks it against its pairing's, never keeps it
//   hub → app  {type:'routes', routes, nextPort?, agentPort?} (the routes changed: Tailscale published, the LAN switch, a new device port)
//   app → hub  {type:'agent', id, method, headers, body, stream?} hub → app {type:'agent-reply', id, status, headers, body, streamed?}
//              stream: the app takes an SSE answer in parts while the call runs, {type:'agent-part', id, data} (the
//              first with status and headers); the reply then says streamed and its body is what is left. An older app
//              never asks and an older hub never does it: the reply is the whole answer.
//   app → hub  {type:'update-ready', version}  an update is unpacked there and waits for the playtests on that machine to
//              end (DEVICES_UPDATES_WAIT_FOR_TESTS); version null: it no longer waits. Sent only when the welcome said
//              updateWait: true, and again on each new link. hub → app {type:'update-go', version} nothing is tested there now
//   app → hub  {type:'form-factor', formFactor}  laptop or desktop, when the app knew it only after its hello (Devices' icon)
//   hub → app  {type:'request', id, method, params}     app → hub {type:'response', id, result} | {type:'response', id, error:{message}}
//   both       {type:'ping', t} | {type:'pong', t}
//   both       {type:'mcp', channel, message}           app → hub {type:'mcp-closed', channel, reason}
//   app → hub  {type:'mcp-stderr', channel, line}       a line its Studio MCP server wrote that says a Studio's connection
//              dropped (HEALTH_STUDIO_DISCONNECT_PATTERNS), so calls waiting on that Studio end at once
//
// Tunnels (linkTunnel.js, devices/tunnels.js, devices/tunnelPipes.js): remote (R) and local (L) port forwards
// over this link, whichever route it is on. Used only when the app's hello offers tunnel.listen and
// tunnel.connect (canTunnel()); an older app keeps what it had (no tunnel).
//   R (the app listens)  hub → app request tunnel.listen {id, port}: the app listens on its DEVICES_TUNNEL_ADDRESS:port
//                        (loopback only); tunnel.close {id} stops it.
//                        app → hub {type:'tunnel-open', tunnel, conn} for each connection it accepts there ('a<n>');
//                        the hub connects it to its own 127.0.0.1:<port>.
//                        app → hub {type:'tunnel-closed', tunnel, reason}: its listener died; the hub asks again.
//   L (the hub listens)  the hub listens on its 127.0.0.1:<port>; for each connection ('h<n>') hub → app request
//                        tunnel.connect {conn, port}: the app connects to its DEVICES_TUNNEL_ADDRESS:port.
//   both                 {type:'tunnel-data', conn, data: base64} (at most DEVICES_TUNNEL_CHUNK_BYTES a piece),
//                        {type:'tunnel-end', conn}, and {type:'tunnel-pause'|'tunnel-resume', conn} when the far
//                        socket's buffer is full. A connection stops reading while the link's send buffer holds over
//                        DEVICES_TUNNEL_HIGH_WATER_BYTES. Every connection closes when the link drops; each tunnel is
//                        set up again when the app is back. The app takes no other address, never 0.0.0.0, and
//                        only the ports the hub names.
//
// Every machine but the hub is reached through its app (MACHINES_APP_LINK_ONLY):
// its link carries its Studio, place host, tunnels and agent calls. This PC's
// own token opens no link (DEVICES_LINK_APP_MACHINES_ONLY). Every link needs a device token in its
// Authorization header; a socket without one is refused before it opens
// (v2's app, which put its token in the hello, is no longer taken).
// v2: lib/devices.js (the WebSocket server, sessions, heartbeat, pair/unpair), client/rag-client.mjs.
import { formerIdsOf } from './machineId.js';
import { formFactorOf } from './formFactor.js';
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import express from 'express';
import { WebSocketServer } from 'ws';
import { JSONRPCMessageSchema } from '@modelcontextprotocol/sdk/types.js';
import { NotConnected, errorText } from './backend.js';
import { isJsonObject, readStore, writeFileAtomic } from '../core/files.js';
import { osOf } from './placeHost.js';
import { fill, redactTokens } from '../core/text.js';
import { serveDashboard } from '../core/server.js';
import { Decision } from '../rules/decision.js';
import { ruleDefault } from '../rules/defaults.js';
import { routeEntryOf } from '../rules/define.js';
import { serverOptions } from '../tls/hubCert.js';
import { connOf, createPipes } from '../devices/tunnelPipes.js';
import { createLinkTunnel } from './linkTunnel.js';
import {
  DEVICES_HUB_URL_PREFER, DEVICES_ROUTE_ORDER, DEVICES_ROUTE_FOUND, DEVICES_ROUTES_HOLD_UNFOUND, DEVICES_TAILNET_LAST_HOST_WHILE_PUBLISHING, DEVICES_TAILNET_PUBLISH_IN_BACKGROUND,
  DEVICES_TAILSCALE_UNPUBLISH_ON_QUIT_ONLY, DEVICES_HEARTBEAT_MS, DEVICES_HELLO_TIMEOUT_MS, DEVICES_HUB_DRIVEN_ONLY_TEXT, DEVICES_INFO_TIMEOUT_MS, DEVICES_LAN_PREFER_ADAPTERS,
  DEVICES_LAN_PRIVATE_RANGES, DEVICES_LAN_SKIP_ADAPTERS, DEVICES_LINK_APP_MACHINES_ONLY_TEXT, DEVICES_LINK_CHUNK_BYTES, DEVICES_LINK_NEEDS_TOKEN_TEXT,
  DEVICES_LINK_PATH, DEVICES_LINK_TLS, DEVICES_LISTEN_RETRY_MS, DEVICES_MAX_MESSAGE_MB, DEVICES_MAX_MESSAGE_MB_TEXT, DEVICES_MISSED_HEARTBEATS,
  DEVICES_PROTOCOL_VERSION, DEVICES_PROTOCOL_VERSION_TEXT, DEVICES_REQUEST_TIMEOUT_MS, DEVICES_SHARE_SYSTEM_INFO,
  DEVICES_APP_LACKS_METHOD_TEXT, DEVICES_UNANSWERED_RECHECK_METHOD, DEVICES_UNANSWERED_SKIPS_PLAYTESTS, DEVICES_UPDATES_WAIT_FOR_TESTS,
} from '../constants/devices.js';
import { MACHINES_DEVICE_LINK_WAITING_MESSAGE } from '../constants/machines.js';
import { APP_ERROR_ACTIVITY_CHARS, APP_ERRORS_TO_ACTIVITY, APP_ERRORS_TO_ACTIVITY_PER_MINUTE } from '../constants/app.js';
import { NETWORK_ADMIN_TOKEN_HEADER, NETWORK_JSON_BODY_LIMIT_BYTES, NETWORK_LAN_ADDRESS } from '../constants/network.js';
import {
  TRANSFER_TAILSCALE_BINARY, TRANSFER_TAILSCALE_CANDIDATES_UNIX, TRANSFER_TAILSCALE_CANDIDATES_WINDOWS, TRANSFER_TAILSCALE_TIMEOUT_MS,
  TRANSFER_TAILSCALE_UNPUBLISH_TIMEOUT_MS,
} from '../constants/transfer.js';

import { PEOPLE_LOGIN_HEADER } from '../constants/devices.js';

/** This PC itself, where Tailscale's serve comes in. */
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * @typedef {import('../rules/registry.js').Registry} Registry
 * @typedef {import('../core/activity.js').Activity} Activity
 * @typedef {import('../core/auth.js').Caller} Caller
 * @typedef {import('./placeHost.js').PlaceHost} PlaceHost
 * @typedef {import('./backend.js').Link} Link
 * @typedef {net.Server & {closeAllConnections?: () => void}} DevicePortServer  the device port on one address (listenOn)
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
 * @property {{hostname: string|null, os: string|null, version: string|null, capabilities: string[], agentMcp: string|null, pinned: boolean|null}} app  what its hello said (agentMcp: its agents' own endpoint there; pinned: it holds the hub's pin, null: an app that doesn't say)
 * @property {string|null} route              the route its hello says it dialled ('lan', 'tailscale', 'manual'), when it says
 * @property {string|null} routeUrl           the ws(s) URL its hello says it dialled, when it says
 * @property {Map<string, {ok: boolean, at: string, reason?: string}>} routeResults  the app's last try of each route it was sent (route-results); reason: why it failed, as the app said
 * @property {string} routesSent             the route list last sent to it (JSON), so a settings change sends only what changed
 * @property {boolean} tls                    its link came in over TLS on the device port (DEVICES_LINK_TLS)
 * @property {Record<string, string>} client  its hello's client details (strings only), for list_devices
 * @property {Record<string, *>|null} info   its system info, when it answered
 * @property {string|null} address           where it connected from
 * @property {Map<number, {resolve: (v: *) => void, reject: (e: Error) => void, timer: NodeJS.Timeout}>} pending
 * @property {{method: string, at: number}|null} [unanswered]  its last request that timed out, until it answers one again (DEVICES_UNANSWERED_SKIPS_PLAYTESTS)
 * @property {boolean} [rechecking]          the heartbeat's question to it is out (DEVICES_UNANSWERED_RECHECK_METHOD)
 * @property {Map<number, *>} channels       open Studio MCP sessions (LinkTransport)
 * @property {import('../devices/tunnelPipes.js').Pipes} pipes  the TCP connections its tunnels carry (linkTunnel.js)
 * @property {boolean} closed
 * @property {boolean} toldHubDriven         a refused request is recorded once per connection
 * @property {{version: string, since: number, waitingFor: string[], go: boolean}|null} [update]  the update its app waits to install (DEVICES_UPDATES_WAIT_FOR_TESTS); go: told that it may
 * @property {string|null} [bye]             why its app said it is closing the link (a bye message), for the disconnect line
 *
 * @typedef {{heartbeatMs?: number, missedHeartbeats?: number, helloTimeoutMs?: number, requestTimeoutMs?: number, infoTimeoutMs?: number}} Timing
 *   tests pass shorter times; the gateway uses the constants
 */

const MB = 1024 * 1024; // not-a-rule: bytes per MB
const CLOSE_NORMAL = 1000; // not-a-rule: WebSocket close code
const TLS_HANDSHAKE = 0x16; // not-a-rule: the first byte of a TLS connection (a handshake record)
const CLOSE_POLICY = 1008; // not-a-rule: WebSocket close code (policy violation)
const CLOSE_REASON_BYTES = 120; // not-a-rule: a WebSocket close reason holds at most 123 bytes
const CLOSE_NO_STATUS = 1005; // not-a-rule: WebSocket close code (a close frame with no code)
const CLOSE_ABNORMAL = 1006; // not-a-rule: WebSocket close code (the connection ended with no close frame)

/**
 * Why an app's link closed, as the hub heard it: the app's own words (its close reason), or what the connection
 * did, so Activity never says only "connection closed" (DEVICES_LINK_SAYS_WHY_CLOSED). @param {number} code @param {Buffer|string} [reason] @returns {string}
 */
export function closeCause(code, reason) {
  const said = String(reason ?? '').trim();
  if (said) return `the app closed it: ${said}`;
  if (code === CLOSE_ABNORMAL) return 'connection cut with no goodbye: the app quit or crashed, its network dropped, or it gave up on the hub';
  if (code === CLOSE_NO_STATUS) return 'the app closed it without a reason';
  return `connection closed (code ${code})`;
}
const UNAUTHORIZED = 401; // not-a-rule: HTTP status
const FORBIDDEN = 403; // not-a-rule: HTTP status
const NOT_FOUND = 404; // not-a-rule: HTTP status
const CREATED = 201; // not-a-rule: HTTP status
const BAD_REQUEST = 400; // not-a-rule: HTTP status
const MINUTE_MS = 60_000; // not-a-rule: one minute, the unit of APP_ERRORS_TO_ACTIVITY_PER_MINUTE
const ID_BYTES = 8; // not-a-rule: width of a transfer id
const ROUTE_RESULTS_MAX = 16; // not-a-rule: a cap on one message's entries (a route list is a handful)
const SHOWN_CHARS = 200; // not-a-rule: how much of a device's own text Activity shows
const UNAVAILABLE = 503; // not-a-rule: HTTP status
const FAILED = 500; // not-a-rule: HTTP status
const RPC_INTERNAL = -32603; // not-a-rule: JSON-RPC internal error code
const TOO_BIG = 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH'; // the ws library's code for a message over maxPayload
const MAX_PORT = 65535; // not-a-rule: the largest TCP port

/**
 * One piece of an open file, read whole into the buffer given: a file that ends sooner changed while it was sent.
 * @param {import('node:fs').promises.FileHandle} from @param {Buffer} into @param {number} at @returns {Promise<Buffer>}
 */
async function readPiece(from, into, at) {
  let got = 0;
  while (got < into.length) {
    const { bytesRead } = await from.read(into, got, into.length - got, at + got);
    if (!bytesRead) throw new Error('the place file got shorter while it was being sent');
    got += bytesRead;
  }
  return into;
}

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
/** A TCP port number (not 0: a test's "any free port"). @param {*} v @returns {v is number} */
const validPort = (v) => Number.isInteger(v) && v > 0 && v <= MAX_PORT;
/** A device's agent address as its hello gave it: http on this machine's loopback, path /mcp; else null. @param {*} v */
function agentAddress(v) {
  try {
    const u = new URL(String(v));
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) && u.pathname === '/mcp' && !u.search && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}
/**
 * Where an agent on a paired device connects when its app has not said: the hub's gateway port (network.port; its
 * default when not given).
 * @param {number|null} [port] the network.port rule's value
 */
export const defaultAgentAddress = (port = null) => `http://127.0.0.1:${port ?? ruleDefault('network.port')}/mcp`;

/** The Tailscale CLI on this PC (TRANSFER_TAILSCALE_BINARY, else its usual install places, else PATH). */
function tailscaleBinary() {
  const candidates = process.platform === 'win32'
    ? TRANSFER_TAILSCALE_CANDIDATES_WINDOWS.map((c) => c.replace('%ProgramFiles%', process.env.ProgramFiles || 'C:\\Program Files'))
    : TRANSFER_TAILSCALE_CANDIDATES_UNIX;
  return TRANSFER_TAILSCALE_BINARY ?? candidates.find((c) => { try { return fs.existsSync(c); } catch { return false; } }) ?? 'tailscale';
}

/**
 * The device port the hub listens on: the devices.port rule.
 * @param {Registry} rules
 * @returns {number}
 */
export function resolveDevicePort(rules) {
  return /** @type {number} */ (rules.get('devices.port'));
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
 *   agents?: ((machine: string, req: LinkRequest, o?: {onPart?: (part: import('../core/agentEndpoint.js').LinkPart) => void}) => Promise<LinkReply>)|null,
 *   dashboard?: () => (import('express').Router|null),
 *   tailscale?: {run?: Run|null, skip?: {constant: string, why: string}|null},
 *   tailnetHost?: {read: () => string|null, write: (host: string) => void}|null,
 *   hub?: {name: string, version: string},
 *   timing?: Timing,
 *   now?: () => number,
 *   lanAt?: () => string|null,
 *   routesWorkedFile?: string|null,
 *   hubPin?: () => string|null,
 *   opened?: (machine: string) => void,
 *   hubTls?: () => Promise<import('../tls/hubCert.js').HubCert|null>,
 *   nextPort?: () => number|null,
 *   agentPort?: () => number|null,
 *   seen?: (machine: string, login: string) => void,
 *   testsOn?: (machine: string) => string[],
 *   updateChanged?: () => void,
 * }} o
 *   seen: a machine's request came in over Tailscale, which says whose PC sent it (PEOPLE_LOGIN_HEADER)
 *   testsOn: what is being tested on a machine now, each in a few words: its app's update waits until it is empty
 *     (DEVICES_UPDATES_WAIT_FOR_TESTS); updateChanged: an app started or stopped waiting to update
 *   nextPort: the device port the hub takes at its next start (the devices.port rule) when it listens on the rule's
 *     port now; null otherwise (a dev or test port). When it differs from the port open now, each welcome and routes
 *     message names it (nextPort) with routes on it too, so connected apps move there when the hub restarts.
 *   agentPort: the hub's gateway port (the network.port rule): each welcome names it (agentPort), and an app opens its
 *     agents' endpoint on it, so an agent's config reads the same on every machine; null: not said
 *   lanAt: this PC's LAN address for the LAN listener (default lanAddress(); tests pass a second loopback address)
 *   routesWorkedFile: where the routes each machine has reached the hub on are kept (DATA_DEVICE_ROUTES_FILE); null: in memory only
 *   opened: an app connected, and can be asked from now on
 *   hubPin: the hub certificate's pin (tls/hubCert.js), sent in each welcome to a machine paired by code; null: none
 *   hubTls: the hub's certificate (tls/hubCert.js), served on the device port (DEVICES_LINK_TLS): on the LAN only TLS; null: the port stays off the LAN
 *   machines: the router's backends (read at call time); authorize: auth.callerOf (a device's Bearer token);
 *   pairing: the code exchange POST /api/pair answers on the device port;
 *   agents: answers a device's agents' MCP requests (agentEndpoint.js handleLink, as that device); without it they are refused;
 *   dashboard: the dashboard API (api.js), served on the device port to device tokens; without it only the static files;
 *   tailscale: run: the process runner for the Tailscale CLI (only real entry points pass one; tests a fake);
 *   skip: why not to publish this run (a dev run beside v2), named in a Decision
 */
export function createDeviceLink({ machines, activity, rules, authorize, pairing = () => null, agents = null, dashboard = () => null, tailscale = {}, tailnetHost = null, hub = { name: 'agent-gateway', version: '' }, timing = {}, now = Date.now, lanAt = () => lanAddress(), hubPin = () => null, opened = () => {}, hubTls = async () => null, nextPort = () => null, agentPort = () => null, routesWorkedFile = null, seen = () => {}, testsOn = () => [], updateChanged = () => {} }) {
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
  /** @type {Map<string, string>} where each machine's app last connected from, to name the machine a refused token came from */
  const lastFrom = new Map();
  /** @type {Map<string, string>} when the hub last refused each machine's token (Devices: "Pair again"); gone once it connects */
  const tokenRefused = new Map();
  /** @type {Map<string, {theirs: string, at: string}>} the protocol a machine's app spoke when the hub last refused it (DEVICES_PROTOCOL_VERSION); gone once it connects */
  const protocolRefused = new Map();
  /** @type {Map<string, {start: number, count: number}>} each machine's app errors this minute (APP_ERRORS_TO_ACTIVITY_PER_MINUTE) */
  const appErrorsThisMinute = new Map();
  /** @type {Map<string, string[]>} what each machine's app offered in its last hello, kept while it is away (canTunnel) */
  const lastCapabilities = new Map();
  /** @type {Set<import('./linkTunnel.js').LinkTunnel>} the tunnels over the link (tunnel()), until stopped */
  const linkTunnels = new Set();
  let nextConn = 1;

  /** An error a machine's app reported, into Activity (APP_ERRORS_TO_ACTIVITY). @param {string} machine @param {*} text @param {*} [serious] {kind, id, detail?}: the user has to know (PROBLEMS_SERIOUS) */
  function appError(machine, text, serious) {
    if (!APP_ERRORS_TO_ACTIVITY || typeof text !== 'string' || !text.trim()) return;
    const t = now();
    const minute = appErrorsThisMinute.get(machine);
    if (!minute || t - minute.start >= MINUTE_MS) appErrorsThisMinute.set(machine, { start: t, count: 1 });
    else if (++minute.count > APP_ERRORS_TO_ACTIVITY_PER_MINUTE) return;
    const said = redactTokens(text).trim().slice(0, APP_ERROR_ACTIVITY_CHARS);
    activity.event({ type: 'app-error', machine, message: `The app on '${machine}' hit an error: ${said}`, ...(serious?.kind && serious.id ? { serious: { kind: String(serious.kind), id: String(serious.id), detail: typeof serious.detail === 'string' ? serious.detail : said } } : {}) });
  }
  /** @type {{state: string, host: string|null}} the device port on the tailnet: 'pending'|'disabled'|'skipped'|'unavailable'|'published'|'failed: ...' */
  const tailnet = { state: 'pending', host: null };
  /** The last listen()'s tailnet publish, which the start does not wait for (DEVICES_TAILNET_PUBLISH_IN_BACKGROUND). @type {Promise<void>|null} */
  let publishing = null;
  /** The Tailscale name the device port was published as last (DEVICES_TAILNET_LAST_HOST_WHILE_PUBLISHING), until this start's publish ends. @type {string|null} */
  let lastHost = null;
  try { lastHost = tailnetHost?.read() ?? null; } catch { /* none kept */ }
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
   * A request to an app, answered or failed within timeoutMs. quiet: a missed answer says nothing about the machine
   * (load.read, which only Devices shows).
   * @param {Session} session @param {string} method @param {*} params @param {number} timeoutMs @param {{quiet?: boolean}} [o] @returns {Promise<*>}
   */
  function request(session, method, params, timeoutMs, { quiet = false } = {}) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        session.pending.delete(id);
        // DEVICES_UNANSWERED_SKIPS_PLAYTESTS: test copies go elsewhere until it answers a request again.
        if (!quiet) session.unanswered = { method, at: now() };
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
   * @param {string} machine @param {string} method @param {*} [params] @param {{timeoutMs?: number, quiet?: boolean}} [o]
   */
  function call(machine, method, params = {}, { timeoutMs = requestTimeoutMs, quiet = false } = {}) {
    const session = sessions.get(machine);
    if (!session) return Promise.reject(new NotConnected(waiting(machine)));
    return request(session, method, params, timeoutMs, { quiet });
  }

  /** The line for a method an app did not offer (DEVICES_APP_LACKS_METHOD_TEXT). @param {Session} session @param {string} method */
  const lacks = (session, method) => fill(DEVICES_APP_LACKS_METHOD_TEXT, { machine: session.machine, version: session.app.version ?? '?', method });

  /**
   * Whether a machine's app offers a method (its hello's capabilities), and
   * if not, why: {ok: true} | {ok: false, problem}. For tools that need one
   * (machine_screenshot: screen.capture).
   * @param {string} machine @param {string} method
   */
  function offers(machine, method) {
    const session = sessions.get(machine);
    if (!session) return { ok: false, connected: false, problem: '' };
    return session.app.capabilities.includes(method) ? { ok: true, connected: true, problem: '' } : { ok: false, connected: true, problem: lacks(session, method) };
  }

  // ------------------------------------------------------------ tunnels over the link (linkTunnel.js)

  /** The methods an app must offer for tunnels (both directions). */
  const TUNNEL_METHODS = ['tunnel.listen', 'tunnel.connect', 'tunnel.close'];

  /**
   * Whether tunnels to this machine can ride its app's link: it is paired by code and its app offered tunnels in its
   * hello (the last one, while it is away, so a short drop does not make a feature drop its tunnels). @param {string} machine
   */
  function canTunnel(machine) {
    if (machines().get(machine)?.machine?.transport?.kind !== 'device') return false;
    const session = sessions.get(machine);
    const caps = session ? session.app.capabilities : lastCapabilities.get(machine) ?? [];
    return TUNNEL_METHODS.every((m) => caps.includes(m));
  }

  /** @type {import('./linkTunnel.js').TunnelLink} */
  const tunnelLink = {
    lacks: (machine, method) => {
      const session = sessions.get(machine);
      if (!session || session.closed) return `'${machine}''s app is not connected`;
      return session.app.capabilities.includes(method) ? null : lacks(session, method);
    },
    call: (machine, method, params) => call(machine, method, params),
    pipes: (machine) => { const s = sessions.get(machine); return s && !s.closed ? s.pipes : null; },
    newConn: () => `h${nextConn++}`,
  };

  /**
   * A tunnel over a machine's app link, started by the caller (start()) and kept up until stop(): R, the app listens
   * on its loopback at remotePort and each connection reaches this PC's loopback at port; L, this PC listens on
   * its loopback at port and each connection reaches the app's loopback at remotePort.
   * @param {string} machine
   * @param {{direction: 'R'|'L', port: number, remotePort?: number, said: import('./linkTunnel.js').Said, retryMinMs: number, retryMaxMs: number,
   *   log?: (message: string) => void, onRetry?: (o: {delayMs: number, error: string|null}) => void}} o
   */
  function tunnel(machine, o) {
    /** @type {import('./linkTunnel.js').LinkTunnel} */
    const t = createLinkTunnel({ ...o, link: tunnelLink, machine, onStop: () => { linkTunnels.delete(t); } });
    linkTunnels.add(t);
    return t;
  }

  /** The R tunnel a tunnel-open names, when it is this machine's. @param {Session} session @param {*} id */
  const listenerOf = (session, id) => [...linkTunnels].find((t) => t.id === id && t.machine === session.machine && t.direction === 'R') ?? null;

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
      /** @type {((line: string) => void)|undefined} a stderr line of the StudioMCP there that its app passed on (mcp-stderr) */
      this.onstderr = undefined;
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
    /**
     * A file the app reads and keeps (readCapture), fetched in pieces (host.readChunk) and checked whole.
     * @param {string} method @param {*} params @param {string} what @returns {Promise<Buffer>}
     */
    const pull = async (method, params, what) => {
      const head = /** @type {*} */ (await ask(method, params));
      /** @type {Buffer[]} */
      const parts = [];
      for (let i = 0; i < Number(head?.pieces ?? 0); i++) parts.push(Buffer.from(String((/** @type {*} */ (await ask('readChunk', { id: head.id, index: i })))?.data ?? ''), 'base64'));
      const bytes = Buffer.concat(parts);
      if (bytes.length !== Number(head?.size)) throw new Error(`the ${what} from '${machine}' has ${bytes.length} bytes, not ${head?.size}`);
      return bytes;
    };
    return {
      os: hostOs,
      remote: true,
      listStudioProcesses: async () => /** @type {*} */ (await ask('listStudioProcesses')) ?? [],
      fileExists: async (file) => Boolean(await ask('fileExists', { file })),
      launch: async (spec, { background }) => ({ pid: (await ask('launch', { spec, background }))?.pid ?? null }),
      stopStudio: async (pid, o = {}) => { await ask('stopStudio', { pid, file: o.file ?? null }); },
      writePlace: async (name, place, { keepAs = null } = {}) => {
        // A machine that kept this very file makes the copy itself. Whatever goes wrong with that, the file is sent.
        if (keepAs && offers(machine, 'host.reusePlace').ok) {
          const own = /** @type {*} */ (await ask('reusePlace', { name, sha256: keepAs }).catch(() => null));
          if (own?.path) return { path: String(own.path), reused: true };
        }
        const upload = crypto.randomBytes(ID_BYTES).toString('hex');
        // A file is read one piece at a time: a big place sent to several machines at once filled the hub's memory.
        const from = Buffer.isBuffer(place) ? null : await fs.promises.open(place.file, 'r');
        try {
          const size = from ? (await from.stat()).size : /** @type {Buffer} */ (place).length;
          const pieces = Math.max(1, Math.ceil(size / DEVICES_LINK_CHUNK_BYTES));
          const piece = from ? Buffer.allocUnsafe(Math.min(size, DEVICES_LINK_CHUNK_BYTES)) : null;
          for (let i = 0; i < pieces; i++) {
            const at = i * DEVICES_LINK_CHUNK_BYTES;
            const data = from && piece ? await readPiece(from, piece.subarray(0, Math.min(piece.length, size - at)), at) : /** @type {Buffer} */ (place).subarray(at, at + DEVICES_LINK_CHUNK_BYTES);
            await ask('writePlaceChunk', { upload, index: i, data: data.toString('base64') });
          }
          const out = await ask('writePlace', { upload, name, size, pieces, ...(keepAs ? { keepAs } : {}) });
          return { path: String(out?.path ?? '') };
        } finally { await from?.close(); }
      },
      scanSignIn: async () => String((await ask('scanSignIn')) ?? ''),
      readCapture: async (relative) => pull('readCapture', { relative }, 'capture'),
      // What an app offers from 3.0.207: present only while the app connected offers it, so a feature sees
      // "this machine can't" for an older app (offers()).
      get studioLogPlaces() { return offers(machine, 'host.studioLogPlaces').ok ? async () => /** @type {*} */ (await ask('studioLogPlaces')) ?? [] : undefined; },
      get playChildren() { return offers(machine, 'host.playChildren').ok ? async (/** @type {number} */ pid) => (/** @type {*} */ (await ask('playChildren', { pid })) ?? []).map(Number) : undefined; },
      get stopProcesses() { return offers(machine, 'host.stopProcesses').ok ? async (/** @type {number[]} */ pids) => { await ask('stopProcesses', { pids }); } : undefined; },
      get readStudioAccount() { return offers(machine, 'host.readStudioAccount').ok ? async () => /** @type {*} */ (await ask('readStudioAccount')) ?? null : undefined; },
      get writeAssistantSettings() { return offers(machine, 'host.writeAssistantSettings').ok ? async (/** @type {string} */ userId, /** @type {string} */ text) => { await ask('writeAssistantSettings', { userId, text }); } : undefined; },
      get replicationLag() { return offers(machine, 'host.replicationLag').ok ? async (/** @type {number|null} */ value = null) => /** @type {*} */ (await ask('replicationLag', { value })) : undefined; },
      get tokenRenewedAt() { return offers(machine, 'host.tokenRenewedAt').ok ? async () => { const at = await ask('tokenRenewedAt'); return typeof at === 'string' && at ? at : null; } : undefined; },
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
    const current = sessions.get(session.machine) === session;
    if (current) sessions.delete(session.machine);
    const why = `the device link to '${session.machine}' closed (${reason})`;
    for (const p of session.pending.values()) { clearTimeout(p.timer); p.reject(new NotConnected(why)); }
    session.pending.clear();
    for (const t of [...session.channels.values()]) t.gone(why);
    session.channels.clear();
    // Its tunnels' connections close with it; the tunnels wait for the app (a newer connection already took them over).
    session.pipes.closeAll();
    if (current) for (const t of [...linkTunnels]) if (t.machine === session.machine) t.linkDown(why);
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
    // Its answers and heartbeats go on all the while, so the end of the last playtest there is seen as it comes.
    updateGo(session);
    switch (m.type) {
      case 'update-ready': {
        const version = typeof m.version === 'string' && m.version ? m.version.slice(0, SHOWN_CHARS) : null;
        if (!DEVICES_UPDATES_WAIT_FOR_TESTS || (!version && !session.update)) return;
        session.update = version ? { version, since: now(), waitingFor: [], go: false } : null;
        if (version) updateGo(session);
        if (session.update && !session.update.go) {
          activity.decide({ constant: 'devices.DEVICES_UPDATES_WAIT_FOR_TESTS', action: 'hold', machine: session.machine, summary: `'${session.machine}' has update ${version} ready and installs it when its playtests end (${session.update.waitingFor.join(', ')}); new test copies go to other machines until then`, detail: { version, waitingFor: session.update.waitingFor } });
        }
        updateChanged();
        return;
      }
      case 'bye':
        // The app is closing the link and says why (quitting, an update): the disconnect line says it.
        if (typeof m.reason === 'string' && m.reason.trim()) session.bye = m.reason.trim().slice(0, SHOWN_CHARS);
        return;
      case 'response': {
        // It answers again (an error is an answer too, and so is one that came after its time limit):
        // DEVICES_UNANSWERED_SKIPS_PLAYTESTS lets it take copies again.
        session.unanswered = null;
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
      case 'mcp-stderr':
        if (typeof m.line === 'string') session.channels.get(m.channel)?.onstderr?.(m.line.slice(0, SHOWN_CHARS));
        return;
      case 'mcp-closed': {
        const said = m.reason ? `: ${String(m.reason).slice(0, SHOWN_CHARS)}` : '';
        session.channels.get(m.channel)?.gone(`the Studio MCP server on '${session.machine}' stopped${said}`);
        return;
      }
      case 'route-results':
        // How the app's last tries of its routes went (devices.routes): Devices marks each one in use, standing by or offline.
        if (Array.isArray(m.results)) {
          for (const r of m.results.slice(0, ROUTE_RESULTS_MAX)) {
            if (!r || typeof r.url !== 'string' || !/^wss?:\/\//.test(r.url)) continue;
            const url = r.url.slice(0, SHOWN_CHARS);
            const ok = r.ok === true;
            const said = typeof r.reason === 'string' && r.reason ? r.reason.slice(0, SHOWN_CHARS) : null;
            // A try that gives no cause (the app's better-route check) keeps the cause the last failure gave.
            const before = session.routeResults.get(url);
            const reason = ok ? null : said ?? (before && !before.ok ? before.reason ?? null : null);
            session.routeResults.set(url, { ok, at: new Date(now()).toISOString(), ...(reason ? { reason } : {}) });
            if (ok) noteWorked(session.machine, url);
            noteRouteResult(session, url, ok, said);
          }
        }
        return;
      case 'app-error':
        // APP_ERRORS_TO_ACTIVITY: the app on that machine hit an error; Activity shows it, at most APP_ERRORS_TO_ACTIVITY_PER_MINUTE a minute.
        appError(session.machine, m.text, m.serious);
        return;
      case 'form-factor':
        // Its laptop-or-desktop probe answered after the hello: Devices' icon is right without a reconnect.
        if (formFactorOf(m.formFactor)) session.client.formFactor = m.formFactor;
        return;
      case 'agent':
        // DEVICES_AGENT_MCP_VIA_LINK: an agent on that machine, run as that device.
        void agentCall(session, m);
        return;
      case 'tunnel-open': {
        // A connection the app accepted on an R tunnel's port there: connected to this PC's port, or closed at once.
        const conn = connOf(m.conn);
        if (!conn || !conn.startsWith('a')) return;
        const t = listenerOf(session, m.tunnel);
        if (!t || session.pipes.has(conn) || !t.accept(conn, session.pipes)) trySend(session, { type: 'tunnel-end', conn });
        return;
      }
      case 'tunnel-closed': {
        const t = listenerOf(session, m.tunnel);
        t?.listenerClosed(`the app on '${session.machine}' stopped listening${m.reason ? ` (${String(m.reason).slice(0, SHOWN_CHARS)})` : ''}`);
        return;
      }
      case 'tunnel-data':
      case 'tunnel-end':
      case 'tunnel-pause':
      case 'tunnel-resume':
        session.pipes.message(m);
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
   * DEVICES_UPDATES_WAIT_FOR_TESTS: tells an app that waits to update that nothing is being tested on its machine now.
   * It is passed over for new copies until its link ends with the restart, or it says it no longer updates.
   * @param {Session} session
   */
  function updateGo(session) {
    const u = session.update;
    if (!u || u.go || session.closed) return;
    let why = 'nothing is being tested there';
    // What runs there can't be read: never a wait that nothing ends.
    try { u.waitingFor = [...testsOn(session.machine)]; } catch (e) { u.waitingFor = []; why = `what is being tested there could not be read (${errorText(e)})`; }
    if (u.waitingFor.length) return;
    u.go = true;
    activity.event({ type: 'device', machine: session.machine, message: `${why}, so its app installs update ${u.version} now` });
    trySend(session, { type: 'update-go', version: u.version });
  }

  /** @type {Map<string, string>} machine + route URL → the failure last written to Activity for it (cleared when it answers) */
  const routeFailed = new Map();

  /**
   * One route try the app reported (route-results). A dial that failed never reached the hub, so this is the only
   * place the hub hears of it: an Activity line once per machine, route and cause (the app's reason; an app from
   * before reasons gives none), again only after that route answered or the cause changed.
   * @param {Session} session @param {string} url @param {boolean} ok @param {string|null} reason
   */
  function noteRouteResult(session, url, ok, reason) {
    const key = `${session.machine}\n${url}`;
    if (ok) { routeFailed.delete(key); return; }
    const before = routeFailed.get(key);
    if (before !== undefined && (reason === null || reason === before)) return;
    routeFailed.set(key, reason ?? '');
    const on = session.routeUrl && session.routeUrl !== url ? `; it is connected via ${session.route ?? 'another route'} (${session.routeUrl})` : '';
    activity.event({ type: 'device', machine: session.machine, message: `the app on '${session.machine}' could not reach the hub via ${url}${reason ? ` (${reason})` : ''}${on}` });
  }

  /**
   * One HTTP request from an agent on a paired device, answered by the hub's
   * agent endpoint as that device, in parts while it runs when the app asked
   * for them (stream). An answer too big for the link becomes an error for that
   * call only.
   * @param {Session} session @param {*} m
   */
  async function agentCall(session, m) {
    const id = m.id;
    /** @type {LinkReply} */
    let reply;
    /** @type {unknown} a part too big for the link: no more go out, and the call ends with it */
    let unsendable = null;
    const onPart = (/** @type {import('../core/agentEndpoint.js').LinkPart} */ part) => {
      if (unsendable) return;
      // A link that dropped takes no more; the call itself runs on, as it does for a client that left.
      try { sendTo(session, { type: 'agent-part', id, ...part }); } catch (e) { if (!(e instanceof NotConnected)) unsendable = e; }
    };
    if (!agents) reply = rpcFailure(UNAVAILABLE, "This hub does not take agent calls from its devices' apps.");
    else {
      try {
        reply = await agents(session.machine, { method: String(m.method ?? ''), headers: m.headers && typeof m.headers === 'object' ? m.headers : {}, body: m.body }, m.stream === true ? { onPart } : {});
        if (unsendable) reply = rpcFailure(FAILED, errorText(unsendable));
      } catch (e) { reply = rpcFailure(FAILED, errorText(e)); }
    }
    try { sendTo(session, { type: 'agent-reply', id, ...reply }); } catch (e) {
      if (!(e instanceof NotConnected)) trySend(session, { type: 'agent-reply', id, ...rpcFailure(FAILED, errorText(e)) });
    }
  }

  /**
   * Refuses a connection after it opened (a bad hello): a Decision, the reason to the app, then close.
   * @param {Socket} socket @param {string} machine '' when the app has not proved one @param {string} constant @param {string} line @param {string} summary
   */
  function rejectSocket(socket, machine, constant, line, summary) {
    const key = `${constant} ${machine}`;
    if (key !== lastRefusal) activity.decide({ constant, action: 'refuse', ...(machine ? { machine } : {}), agentText: line, summary, detail: { machine } });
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
    if (!protocolOk(socket, machine, m)) return null;
    // An app paired before its machine was renamed still says the old id (machines/rename.js); its token decides, and
    // the welcome tells it the new one.
    if (m.machine !== undefined && m.machine !== machine && !wasCalled(machine, m.machine)) {
      rejectSocket(socket, machine, 'devices.DEVICES_LINK_NEEDS_TOKEN', DEVICES_LINK_NEEDS_TOKEN_TEXT, `Refused an app that says it is '${String(m.machine).slice(0, SHOWN_CHARS)}' but holds '${machine}''s token`);
      return null;
    }
    const client = m.client && typeof m.client === 'object' ? m.client : {};
    return open(socket, machine, address, m, {
      hostname: text(m.hostname), os: text(m.os), version: text(client.version),
      capabilities: Array.isArray(m.capabilities) ? m.capabilities.map(String) : [], agentMcp: agentAddress(m.agentMcp),
      pinned: typeof m.pinned === 'boolean' ? m.pinned : null,
    });
  }

  /** Whether a machine had this id before a rename (its formerIds, however old). @param {string} machine @param {*} name */
  const wasCalled = (machine, name) => typeof name === 'string' && formerIdsOf(machines().get(machine)?.machine).some((f) => f.id === name);

  /** @param {*} v @returns {string|null} a device's own text, cut to SHOWN_CHARS */
  const text = (v) => (typeof v === 'string' ? v.slice(0, SHOWN_CHARS) : null);

  /**
   * The hello's protocol must be the hub's; else the app is refused and told to update.
   * @param {Socket} socket @param {string} machine @param {*} m
   */
  function protocolOk(socket, machine, m) {
    if (m?.type === 'hello' && Number(m.protocol) === DEVICES_PROTOCOL_VERSION) return true;
    const theirs = m?.type === 'hello' ? String(m.protocol ?? 'none') : 'none';
    if (machine) protocolRefused.set(machine, { theirs: theirs.slice(0, SHOWN_CHARS), at: new Date(now()).toISOString() });
    rejectSocket(socket, machine, 'devices.DEVICES_PROTOCOL_VERSION', fill(DEVICES_PROTOCOL_VERSION_TEXT, { theirs, ours: DEVICES_PROTOCOL_VERSION }),
      `Refused ${machine ? `'${machine}''s` : 'an'} app: it speaks device protocol ${theirs}, the hub ${DEVICES_PROTOCOL_VERSION}`);
    return false;
  }

  /** @param {http.IncomingMessage} req */
  const address = (req) => req.socket.remoteAddress ?? null;

  /**
   * A token refused at the door names no machine, so it is put on the one machine paired by code,
   * not connected now, whose app last connected from that address; none or more than one: nobody.
   * @param {string|null} from
   */
  function noteTokenRefused(from) {
    if (!from) return;
    const near = [...machines().values()].filter((b) => b.machine?.transport?.kind === 'device' && !sessions.has(b.id) && lastFrom.get(b.id) === from);
    if (near.length === 1) tokenRefused.set(near[0].id, new Date(now()).toISOString());
  }
  /** @type {WeakSet<Socket>} links that came in over TLS (DEVICES_LINK_TLS) */
  const overTls = new WeakSet();

  /**
   * A hello that passed: the connection becomes the machine's session (the newest wins), it is welcomed,
   * asked for its system info, and a machine paired by code comes back at once.
   * @param {Socket} socket @param {string} machine @param {string|null} from @param {*} m the hello
   * @param {Session['app']} app @returns {Session}
   */
  function open(socket, machine, from, m, app) {
    const client = m.client && typeof m.client === 'object' ? m.client : {};
    /** @type {Record<string, string>} */
    const details = {};
    for (const [k, v] of Object.entries(client)) if (typeof v === 'string') details[k] = v.slice(0, SHOWN_CHARS);
    /** @type {Session} */
    const session = {
      machine, socket, connectedAt: now(), lastHeard: now(), address: from, info: null, pending: new Map(), unanswered: null, channels: new Map(), closed: false, toldHubDriven: false,
      app, client: details, route: ['lan', 'tailscale', 'manual'].includes(m.route) ? m.route : null, tls: overTls.has(socket),
      routeUrl: typeof m.routeUrl === 'string' && /^wss?:\/\//.test(m.routeUrl) ? m.routeUrl.slice(0, SHOWN_CHARS) : null, routeResults: new Map(), routesSent: '',
      pipes: createPipes({ send: (message) => sendTo(session, message), buffered: () => socket.bufferedAmount }),
    };
    lastCapabilities.set(machine, [...app.capabilities]);
    // The route it came in on has worked from this machine (Devices' route line).
    if (session.routeUrl) noteWorked(machine, session.routeUrl);
    if (session.app.agentMcp) agentAt.set(machine, session.app.agentMcp);
    if (from) lastFrom.set(machine, from);
    tokenRefused.delete(machine);
    protocolRefused.delete(machine);
    lastRefusal = '';
    // DEVICES_ONE_CONNECTION_PER_DEVICE: the newest wins, as in v2.
    const old = sessions.get(machine);
    sessions.set(machine, session);
    if (old) {
      closeSession(old, 'replaced by a newer connection');
      activity.decide({ constant: 'devices.DEVICES_ONE_CONNECTION_PER_DEVICE', action: 'close', machine, summary: `Closed '${machine}''s older device link: its app connected again`, detail: { machine } });
    }
    trySend(session, welcome(session));
    // The app's own account of why its last link ended (its hello's lastClose): the hub may have heard only a cut.
    const before = m.lastClose && typeof m.lastClose === 'object' && typeof m.lastClose.reason === 'string' ? m.lastClose : null;
    const ended = before ? `; its last link ended ${typeof before.at === 'string' ? `at ${before.at.slice(0, SHOWN_CHARS)} ` : ''}because ${before.reason.slice(0, SHOWN_CHARS)}` : '';
    activity.event({ type: 'device', machine, message: `app connected (${[session.app.hostname, session.app.os, session.app.version && `app ${session.app.version}`].filter(Boolean).join(', ') || 'no details'})${ended}` });
    // System info for list_devices; a slow answer is simply skipped.
    if (DEVICES_SHARE_SYSTEM_INFO) {
      request(session, 'info', {}, infoTimeoutMs).then((info) => { session.info = { ...(info && typeof info === 'object' ? info : {}), at: new Date(now()).toISOString() }; }, () => {});
    }
    // A machine paired by code comes back at once, not at its next reconnect attempt.
    const backend = machines().get(machine);
    if (backend?.enabled && backend.state !== 'connected') {
      backend.backoff = null;
      void backend.connect();
    }
    opened(machine);
    // Its tunnels are set up again on this connection (the app's listeners went with the last one).
    for (const t of [...linkTunnels]) if (t.machine === machine) t.linkUp();
    return session;
  }

  /** The ports a welcome and a routes message name: the device port of the hub's next start, when it moves, and its gateway port. */
  const ports = () => {
    const next = movingTo();
    const gateway = agentPort();
    return { ...(next ? { nextPort: next } : {}), ...(validPort(gateway) ? { agentPort: gateway } : {}) };
  };

  /** The welcome a session gets. @param {Session} session */
  const welcome = (session) => {
    // A machine paired by code gets the hub certificate's pin (encrypted LAN sync, ROJO_LINKS_LAN_ENCRYPTED).
    const pin = hubPin();
    const fields = routeFields(session.machine);
    session.routesSent = JSON.stringify(fields.routes);
    return { type: 'welcome', protocol: DEVICES_PROTOCOL_VERSION, hub, machine: session.machine, heartbeatMs, ...fields, ...ports(), agents: Boolean(agents), updateWait: DEVICES_UPDATES_WAIT_FOR_TESTS, ...(pin ? { hubCert: { sha256: pin, ...(tlsServed ? { tls: true } : {}) } } : {}) };
  };

  /**
   * Tells each connected app its routes ({type:'routes'}, in its own order: devices.routes). force: also when its list
   * is the same (a new device port goes with every message). @param {{force?: boolean}} [o]
   */
  function pushRoutes({ force = true } = {}) {
    for (const session of sessions.values()) {
      const fields = routeFields(session.machine);
      const json = JSON.stringify(fields.routes);
      if (!force && json === session.routesSent) continue;
      session.routesSent = json;
      trySend(session, { type: 'routes', ...fields, ...ports() });
    }
  }

  /** A settings change: each app whose route list changed (devices.routes) gets its new one. */
  function routesChanged() { pushRoutes({ force: false }); }

  /**
   * A socket past the upgrade: waits for its hello, then carries messages.
   * machine: the one its Bearer token proved.
   * @param {Socket} socket @param {string} machine @param {http.IncomingMessage} req
   */
  function accept(socket, machine, req) {
    if (/** @type {*} */ (req.socket).encrypted) overTls.add(socket);
    /** @type {Session|null} */
    let session = null;
    /** @type {number|null} */
    let tooBig = null;
    let saidHello = false;
    const who = () => session?.machine ?? machine;
    const helloTimer = setTimeout(() => {
      rejectSocket(socket, machine, 'devices.DEVICES_HELLO_TIMEOUT_MS', fill(DEVICES_PROTOCOL_VERSION_TEXT, { theirs: 'none', ours: DEVICES_PROTOCOL_VERSION }),
        `Closed a connection from '${machine}''s app: it never said hello`);
    }, helloTimeoutMs);
    helloTimer.unref?.();
    socket.on('message', (data) => {
      if (session) { receive(session, data); return; }
      // Anything after a refused hello is dropped.
      if (saidHello) return;
      saidHello = true;
      clearTimeout(helloTimer);
      if (socket.readyState !== socket.OPEN) return;
      session = hello(socket, machine, data, address(req));
    });
    socket.on('error', (e) => {
      if (/** @type {*} */ (e)?.code === TOO_BIG) tooBig = maxBytes;
    });
    socket.on('close', (code, reason) => {
      clearTimeout(helloTimer);
      const m = who();
      if (tooBig !== null) {
        activity.decide({ constant: 'devices.DEVICES_MAX_MESSAGE_MB', action: 'close', ...(m ? { machine: m } : {}), summary: `Closed the device link to ${m ? `'${m}'` : 'an app'}: its app sent a message over ${DEVICES_MAX_MESSAGE_MB} MB`, detail: { machine: m, maxMB: DEVICES_MAX_MESSAGE_MB } });
      }
      if (session) closeSession(session, tooBig !== null ? `a message over ${DEVICES_MAX_MESSAGE_MB} MB` : closeCause(code, session.bye ?? reason));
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
   * Whose PC a request came from, as Tailscale's serve says it; null for any request that did not come in through serve, on
   * this PC's own address: on the LAN anyone could write the header. @param {http.IncomingMessage} req
   */
  const loginOf = (req) => {
    const login = req.headers[PEOPLE_LOGIN_HEADER];
    return typeof login === 'string' && login && LOOPBACK.has(req.socket.remoteAddress ?? '') ? login : null;
  };
  /** @param {http.IncomingMessage} req @param {Caller|null} caller */
  const noteSeen = (req, caller) => { const login = loginOf(req); if (login && caller?.device) seen(caller.device, login); };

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
      noteTokenRefused(address(req));
      refuseUpgrade(socket, req, UNAUTHORIZED, 'devices.DEVICES_LINK_NEEDS_TOKEN', DEVICES_LINK_NEEDS_TOKEN_TEXT, `Refused a device link from ${req.socket.remoteAddress ?? 'an unknown address'}: no valid device token`);
      return;
    }
    const backend = machines().get(machine);
    if (backend?.machine?.transport?.kind !== 'device') {
      refuseUpgrade(socket, req, FORBIDDEN, 'devices.DEVICES_LINK_APP_MACHINES_ONLY', fill(DEVICES_LINK_APP_MACHINES_ONLY_TEXT, { machine }), `Refused a device link for '${machine}': the hub reaches it another way`, machine);
      return;
    }
    noteSeen(req, caller);
    wss.handleUpgrade(req, socket, head, (ws) => accept(ws, machine, req));
  }

  // Heartbeats: a ping each beat; an app silent for DEVICES_MISSED_HEARTBEATS beats is cut off.
  // Each beat also reads this PC's LAN address again: the device port follows it (followLan).
  const beat = setInterval(() => {
    void followLan();
    const t = now();
    for (const session of [...sessions.values()]) {
      if (t - session.lastHeard > heartbeatMs * missed) {
        activity.decide({ constant: 'devices.DEVICES_MISSED_HEARTBEATS', action: 'close', machine: session.machine, summary: `Closed the device link to '${session.machine}': its app stopped answering (${missed} missed heartbeats)`, detail: { machine: session.machine, silentMs: t - session.lastHeard } });
        closeSession(session, 'stopped answering', { terminate: true });
        continue;
      }
      trySend(session, { type: 'ping', t });
      // Nothing else may ask a machine test copies pass over, so the beat does (DEVICES_UNANSWERED_SKIPS_PLAYTESTS).
      if (DEVICES_UNANSWERED_SKIPS_PLAYTESTS && session.unanswered && !session.rechecking) {
        session.rechecking = true;
        void request(session, DEVICES_UNANSWERED_RECHECK_METHOD, {}, requestTimeoutMs).catch(() => {}).finally(() => { session.rechecking = false; });
      }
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
  /** @type {string|null|undefined} the LAN address the last listenAll() read (lanAt); undefined: none read yet */
  let lanSeen;
  let following = false;
  /** The last failed TLS handshake written to Activity (its address and cause), so a run of them is one line. */
  let lastTlsFailure = '';

  const app = express();
  app.disable('x-powered-by');
  // The admin header opens nothing here: it is dropped before anything reads it.
  app.use((req, _res, next) => { delete req.headers[NETWORK_ADMIN_TOKEN_HEADER]; next(); });
  app.use((req, _res, next) => { if (loginOf(req)) void authorize(req).then((caller) => noteSeen(req, caller), () => {}); next(); });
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
    const gateway = agentPort();
    res.json({ machine, mcpUrl: sessions.get(machine)?.app.agentMcp ?? agentAt.get(machine) ?? (device ? defaultAgentAddress(validPort(gateway) ? gateway : null) : null) });
  });
  app.use('/api', express.json({ limit: NETWORK_JSON_BODY_LIMIT_BYTES }), (req, res, next) => {
    const api = dashboard();
    if (api) api(req, res, next); else next();
  });
  app.use('/api', (_req, res) => { res.status(NOT_FOUND).json({ error: 'No such route.' }); });
  // The dashboard itself: static files only, the same strict CSP as on this PC.
  serveDashboard(app);
  app.use((_req, res) => { res.status(NOT_FOUND).json({ error: "This is the hub's device port: the gateway app on a paired machine connects here." }); });

  /**
   * The Activity line (and the device log) for a plain connection the LAN closed: which machine sent it (the Bearer
   * token in the request it sent, read only to name it; nothing is answered), what it asked for (the device link or
   * the request's path) and from where.
   * @param {Buffer} chunk the connection's first bytes @param {string} from its address
   */
  async function notePlainClosed(chunk, from) {
    const lines = chunk.toString('latin1').split('\r\n');
    const [method = '', target = ''] = (lines[0] ?? '').split(' ');
    /** @param {string} name */
    const header = (name) => lines.slice(1).find((l) => l.toLowerCase().startsWith(`${name}:`))?.slice(name.length + 1).trim() ?? '';
    const pathname = target.startsWith('/') ? target.split('?')[0] : null;
    const what = pathname === DEVICES_LINK_PATH && /websocket/i.test(header('upgrade')) ? 'the device link'
      : pathname ? `${method} ${pathname}` : 'not an HTTP request';
    /** @type {string|null} */
    let machine = null;
    const authorization = header('authorization');
    if (authorization) {
      try { machine = (await authorize(/** @type {*} */ ({ headers: { authorization } })))?.device ?? null; } catch { machine = null; }
    }
    const who = machine ? `'${machine}' (${from})` : `${from} (no paired machine's token)`;
    activity.event({
      type: 'device', ...(machine ? { machine } : {}), route: 'lan', from,
      message: `closed a plain connection on the LAN from ${who}, ${what}: the device port takes only TLS on the LAN (DEVICES_LINK_TLS)${machine ? '; its app has no pin for the hub or is older: update it, or pair it again' : ''}`,
    });
  }

  /** Whether the device port serves TLS this run (DEVICES_LINK_TLS and a certificate); the welcome says so to pinned apps. */
  let tlsServed = false;

  /**
   * The device port on one address: one TCP listener that hands each connection to TLS (the hub's certificate,
   * DEVICES_LINK_TLS) when its first byte opens a TLS handshake, else to plain HTTP. On loopback both ways (this PC,
   * and Tailscale's serve, which comes in there); on the LAN only TLS: a plain connection is closed unanswered (an
   * Activity line says so), and without a certificate the port stays off the LAN.
   * @param {number} port @param {string} host @param {{plain: boolean}} o  plain: plain HTTP allowed here (loopback)
   * @returns {Promise<{server: DevicePortServer|null, error: *}>}
   */
  async function listenOn(port, host, { plain }) {
    /** @type {import('../tls/hubCert.js').HubCert|null} */
    let cert = null;
    if (DEVICES_LINK_TLS) {
      try { cert = await hubTls(); } catch (e) { activity.event({ type: 'device', message: `device port without TLS: ${errorText(e)}` }); }
    }
    if (!plain && !cert) return { server: null, error: new Error('no certificate for TLS, and the LAN takes TLS only (DEVICES_LINK_TLS)') };
    return new Promise((resolve) => {
      const server = http.createServer(app);
      server.on('upgrade', (req, socket, head) => { void handleUpgrade(req, socket, head); });
      const secure = cert ? tls.createServer(serverOptions(cert), (socket) => { server.emit('connection', socket); }) : null;
      // A failed handshake (a scanner, a wrong client) ends that connection only; Activity gets one line per address
      // and cause in a row, so an app that keeps failing TLS here shows up in the log.
      secure?.on('tlsClientError', (e, socket) => {
        const from = socket.remoteAddress ?? 'an unknown address';
        const cause = /** @type {*} */ (e)?.code ?? errorText(e);
        socket.destroy();
        const key = `${host} ${from} ${cause}`;
        if (key === lastTlsFailure) return;
        lastTlsFailure = key;
        activity.event({ type: 'device', from, message: `a TLS connection to the device port on ${host}:${port} from ${from} failed before the link opened (${String(cause).slice(0, SHOWN_CHARS)})` });
      });
      /** @type {Set<net.Socket>} */
      const open = new Set();
      const front = /** @type {DevicePortServer} */ (net.createServer((socket) => {
        open.add(socket);
        socket.once('close', () => open.delete(socket));
        socket.on('error', () => socket.destroy());
        socket.once('data', (chunk) => {
          socket.pause();
          socket.unshift(chunk);
          const overTls = Boolean(secure) && chunk[0] === TLS_HANDSHAKE;
          if (!overTls && !plain) {
            // The LAN takes TLS only: a plain connection is closed unanswered, never served. Unanswered, not a 403: an
            // app from before this took a 401/403 as "this machine is refused" and kept retrying the LAN, and took any
            // HTTP answer as the LAN being back; a closed connection sends it on to its next route (Tailscale).
            const from = socket.remoteAddress ?? 'an unknown address';
            socket.destroy();
            void notePlainClosed(chunk, from);
            return;
          }
          (overTls ? secure : server).emit('connection', socket);
          process.nextTick(() => socket.resume());
        });
      }));
      front.closeAllConnections = () => { server.closeAllConnections?.(); for (const socket of open) socket.destroy(); };
      const failed = (/** @type {*} */ error) => resolve({ server: null, error });
      front.once('error', failed);
      front.listen(port, host, () => {
        front.off('error', failed);
        if (secure) tlsServed = true;
        // Errors after it listens (accept failing with EMFILE, say) are logged, never thrown at the process.
        front.on('error', (e) => { activity.event({ type: 'device', message: `device port on ${host}:${port}: ${errorText(e)}` }); });
        resolve({ server: front, error: null });
      });
    });
  }

  /** @type {Promise<void>} listenAll() runs one at a time (a retry, a settings change and followLan may meet) */
  let listenChain = Promise.resolve();
  /** Opens what is missing and moves the LAN listener to this PC's LAN address; one run at a time. */
  function listenAll() {
    const run = listenChain.then(listenAllNow, listenAllNow);
    listenChain = run.catch(() => {});
    return run;
  }

  async function listenAllNow() {
    if (retry) { clearTimeout(retry); retry = null; }
    if (closing || listening.port === null) return;
    let again = false;
    if (!servers.local) {
      const { server, error } = await listenOn(listening.port, '127.0.0.1', { plain: true });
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
    const lan = wantLan && servers.local ? lanNow() : null;
    lanSeen = lan;
    if (servers.lan && listening.lan !== lan) {
      servers.lan.close();
      servers.lan.closeAllConnections?.();
      servers.lan = null;
      activity.event({ type: 'device', message: `device port closed to the LAN on ${listening.lan}:${listening.port}` });
      listening.lan = null;
    }
    if (lan && !servers.lan) {
      const { server, error } = await listenOn(/** @type {number} */ (listening.port), lan, { plain: false });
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

  /** This PC's LAN address now (lanAt); the OS failing to list its adapters reads as none. */
  function lanNow() {
    try { const lan = lanAt(); lanReadError = ''; return lan; } catch (e) {
      const line = `could not read this PC's network addresses: ${errorText(e)}`;
      if (line !== lanReadError) activity.event({ type: 'device', message: line });
      lanReadError = line;
      return null;
    }
  }
  /** The last failure to read the addresses written to Activity (one line while it keeps failing the same way). */
  let lanReadError = '';

  /**
   * The LAN listener follows this PC's LAN address (each heartbeat): the OS has no change event Node can hear, so each
   * beat reads the address again (lanAt), and when it is not the one the listener was opened for (Wi-Fi gone, a new
   * network, another DHCP server) the listener moves to it at once and connected apps get their new routes. Before
   * this the hub kept listening on an address it no longer had, and named it in every welcome, until its next start.
   */
  async function followLan() {
    if (closing || following || !wantLan || !servers.local || listening.port === null) return;
    const lan = lanNow();
    if (lan === lanSeen) return;
    following = true;
    try {
      activity.event({ type: 'device', message: `this PC's LAN address changed (${lanSeen ?? 'none'} → ${lan ?? 'none'}): the device port follows it` });
      const before = JSON.stringify(routes());
      await listenAll();
      if (JSON.stringify(routes()) !== before) pushRoutes({ force: false });
    } catch (e) {
      activity.event({ type: 'device', message: `the device port could not follow the LAN address: ${errorText(e)}` });
    } finally { following = false; }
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
    if (servers.local) {
      publishing = publish().catch((e) => { tailnet.state = `failed: ${errorText(e)}`; });
      // DEVICES_TAILNET_PUBLISH_IN_BACKGROUND: the start goes on; apps get the tailnet route when the publish ends.
      if (!DEVICES_TAILNET_PUBLISH_IN_BACKGROUND) await publishing;
    }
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
    const before = JSON.stringify(routes());
    await listenAll();
    // Connected apps keep the routes for their next connection (v2: setAllowLan pushed them too).
    if (JSON.stringify(routes()) !== before) pushRoutes();
    return { ...listening };
  }

  // ------------------------------------------------------------ Tailscale

  const tsRun = tailscale.run ?? null;
  /** The Tailscale CLI through the runner; a CLI that cannot start answers like a failed one. @param {string[]} args @param {number} timeoutMs */
  const ts = async (args, timeoutMs) => {
    if (!tsRun) return { code: null, stdout: '', stderr: 'no process runner' };
    try { return await tsRun(tailscaleBinary(), args, { timeoutMs }); } catch (e) { return { code: null, stdout: '', stderr: errorText(e) }; }
  };

  /** What Tailscale says about this tailnet (`tailscale status --json`): its people and their PCs. null without a way to ask. */
  async function tailscaleStatus() {
    if (!tsRun) return null;
    const out = await ts(['status', '--json'], TRANSFER_TAILSCALE_TIMEOUT_MS);
    if (out.code !== 0) throw new Error(`Tailscale did not answer (${String(out.stderr || `exit ${out.code}`).trim().slice(0, SHOWN_CHARS)})`);
    return JSON.parse(String(out.stdout));
  }

  /**
   * Publishes the device port on the tailnet (the devices.tailscalePublish setting), as
   * v2 did: this PC's MagicDNS name (tailscale serve answers only for it,
   * never the raw 100.x address), then `tailscale serve --bg`. Connected apps
   * are told the new route at once.
   */
  async function publish() {
    if (rules.get('devices.tailscalePublish') !== true) { tailnet.state = 'disabled'; return; }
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
      if (host !== lastHost) { try { tailnetHost?.write(host); } catch (e) { activity.event({ type: 'device', message: `could not keep the tailnet name for the next start: ${errorText(e)}` }); } }
      lastHost = host;
      activity.event({ type: 'device', message: `device port published on the tailnet as ${host}:${port}` });
      pushRoutes();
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

  /** The device port of the hub's next start (nextPort) when it differs from the one open now; else null. */
  function movingTo() {
    const next = nextPort();
    return listening.port && validPort(next) && next !== listening.port ? next : null;
  }

  /**
   * Where the app may dial, best first (DEVICES_ROUTE_ORDER): the LAN, then the tailnet. While the device port moves at
   * the next start (movingTo), each also on the new port, after the one open now: the app keeps them and finds the hub there.
   */
  function routes() {
    /** @type {{kind: string, url: string}[]} */
    const out = [];
    const next = movingTo();
    /** @param {string} kind @param {string} host */
    const add = (kind, host) => {
      out.push({ kind, url: `ws://${host}:${listening.port}${DEVICES_LINK_PATH}` });
      if (next) out.push({ kind, url: `ws://${host}:${next}${DEVICES_LINK_PATH}` });
    };
    if (listening.lan && listening.port) add('lan', listening.lan);
    // While this start publishes (pending), the name published last: the tailnet stays published across a restart.
    const host = tailnet.state === 'published' ? tailnet.host : tailnet.state === 'pending' && DEVICES_TAILNET_LAST_HOST_WHILE_PUBLISHING ? lastHost : null;
    if (host && listening.port) add('tailscale', host);
    return out.sort((a, b) => routeRank(a.kind) - routeRank(b.kind));
  }

  /**
   * One machine's routes in its own order (devices.routes): the LAN and the tailnet as the hub finds them (routes()),
   * and each address added by hand, on the device port unless it names one. A route the hub can't find now (no
   * tailnet) comes without an address (DEVICES_ROUTES_HOLD_UNFOUND); an entry the setting can't read is skipped. @param {string} machine @returns {{kind: string, url: string|null}[]}
   */
  function routesFor(machine) {
    const found = routes();
    /** @type {{kind: string, url: string|null}[]} */
    const out = entriesOf(machine).flatMap((e) => {
      const urls = entryUrls(e, found);
      // DEVICES_ROUTES_HOLD_UNFOUND: a LAN or Tailscale entry the hub can't find right now is named without an
      // address, so the app keeps the one it had (an app before this drops such an entry, as it did before).
      return urls.length || e.kind === 'manual' || !DEVICES_ROUTES_HOLD_UNFOUND ? urls : [{ kind: e.kind, url: null }];
    });
    return out.filter((r, i) => r.url === null ? out.findIndex((x) => x.url === null && x.kind === r.kind) === i : out.findIndex((x) => x.url === r.url) === i);
  }

  /** A route list message's fields: the machine's list (routesFor) and that it names every entry (DEVICES_ROUTES_HOLD_UNFOUND). @param {string} machine */
  const routeFields = (machine) => ({ routes: routesFor(machine), ordered: true, ...(DEVICES_ROUTES_HOLD_UNFOUND ? { routesComplete: true } : {}) });

  /** A machine's route list entries (devices.routes), the ones the setting can read. @param {string} machine */
  function entriesOf(machine) {
    const set = rules.get('devices.routes', { machine });
    const list = Array.isArray(set) ? set : [...DEVICES_ROUTE_FOUND];
    return list.map((item) => routeEntryOf(item)).filter((e) => e !== null).map((e) => /** @type {NonNullable<ReturnType<typeof routeEntryOf>>} */ (e));
  }

  /**
   * What one entry dials now: the hub's own LAN or tailnet routes for 'lan' and 'tailscale' (none when it has no such
   * route), or an address added by hand on the device port unless it names one (and on the next port too while it moves).
   * @param {NonNullable<ReturnType<typeof routeEntryOf>>} e @param {{kind: string, url: string}[]} found routes()
   */
  function entryUrls(e, found) {
    if (e.kind !== 'manual') return found.filter((r) => r.kind === e.kind);
    const scheme = e.secure ? 'wss' : 'ws';
    const port = e.port ?? listening.port;
    if (!port) return [];
    const next = movingTo();
    return [{ kind: 'manual', url: `${scheme}://${e.host}:${port}${DEVICES_LINK_PATH}` }, ...(next && !e.port ? [{ kind: 'manual', url: `${scheme}://${e.host}:${next}${DEVICES_LINK_PATH}` }] : [])];
  }

  /**
   * One machine's route list as Settings and Devices show it, in its order: each entry with the URL it dials now
   * (null: the hub finds no such route now), whether the hub found it or it was added by hand, and its state from the
   * app ('inUse': the link is on it; 'standby': it answered; 'offline': its last try failed; 'unknown': not tried, or
   * the app is away). @param {string} machine
   */
  function routeList(machine) {
    const s = sessions.get(machine);
    const found = routes();
    return entriesOf(machine).map((entry) => {
      const urls = entryUrls(entry, found).map((r) => r.url);
      const inUse = Boolean(s && s.routeUrl && urls.includes(s.routeUrl));
      const tried = urls.map((u) => s?.routeResults.get(u)).filter(Boolean);
      const state = inUse ? 'inUse' : tried.some((t) => t?.ok) ? 'standby' : tried.length ? 'offline' : 'unknown';
      // Why an offline route failed, as the app said (route-results), for Devices' grey line.
      const reason = state === 'offline' ? tried.find((t) => t?.reason)?.reason ?? null : null;
      // worked: this route has carried the link or answered from this machine before (DATA_DEVICE_ROUTES_FILE): only then
      // is its failing news on Devices.
      const worked = inUse || tried.some((t) => t?.ok) || Boolean(routesWorked[machine]?.[entry.id]);
      return { id: entry.id, kind: entry.kind, ...(entry.name ? { name: entry.name } : {}), url: urls[0] ?? null, found: entry.kind === 'manual' ? 'hand' : 'auto', state, worked, ...(reason ? { reason } : {}) };
    });
  }

  const routesLoad = routesWorkedFile ? readStore(routesWorkedFile, (s) => isJsonObject(s.machines)) : null;
  if (routesLoad?.error) activity.event({ type: 'device', message: `could not read the routes machines have used. ${routesLoad.error.message}`, serious: routesLoad.error.serious });
  /** @type {Record<string, Record<string, {since: string}>>} per machine, each route entry (its id) that has worked from it */
  const routesWorked = routesLoad?.data?.machines ?? {};

  /**
   * A route URL has worked from a machine (its link came in on it, or the app's check found it answering): the entry
   * of its route list that dials it is kept as one that has worked, on disk the first time only.
   * @param {string} machine @param {string} url
   */
  function noteWorked(machine, url) {
    const found = routes();
    const entry = entriesOf(machine).find((e) => entryUrls(e, found).some((r) => r.url === url));
    if (!entry || routesWorked[machine]?.[entry.id]) return;
    routesWorked[machine] = { ...(routesWorked[machine] ?? {}), [entry.id]: { since: new Date(now()).toISOString() } };
    if (!routesWorkedFile || routesLoad?.error) return;
    try { writeFileAtomic(routesWorkedFile, `${JSON.stringify({ machines: routesWorked }, null, 2)}\n`); } catch (e) {
      activity.event({ type: 'device', machine, message: `could not keep that '${machine}' reached the hub on ${entry.id}: ${errorText(e)}` });
    }
  }

  /**
   * The devices.port rule changed: every connected app is told the port the hub takes at its next start (or that it
   * stays), so it finds the hub there after the restart.
   */
  function portChanged() {
    pushRoutes();
    const next = movingTo();
    if (next) activity.event({ type: 'device', message: `the device port moves to ${next} at the next start; told ${sessions.size} connected app${sessions.size === 1 ? '' : 's'}` });
  }

  /**
   * The hub address a new device is given (Add a machine > Code), by
   * DEVICES_HUB_URL_PREFER: the tailnet works from anywhere, then the LAN.
   * null while neither is open (the device port on this PC only).
   * @returns {{kind: string, url: string}|null}
   */
  function hubUrl() {
    return hubUrls()[0] ?? null;
  }

  /**
   * Every hub address a new device may be given, in DEVICES_HUB_URL_PREFER order, from what is open now (the tailnet
   * name, this PC's LAN address as the LAN listener follows it): the pairing Code window lists them all and the
   * person picks the one that machine reaches. Empty while the device port is open on this PC only.
   * @returns {{kind: string, url: string}[]}
   */
  function hubUrls() {
    if (!listening.port) return [];
    /** @type {{kind: string, url: string}[]} */
    const out = [];
    for (const kind of DEVICES_HUB_URL_PREFER) {
      if (kind === 'tailscale' && tailnet.state === 'published' && tailnet.host) out.push({ kind, url: `http://${tailnet.host}:${listening.port}` });
      if (kind === 'lan' && listening.lan) out.push({ kind, url: `http://${listening.lan}:${listening.port}` });
    }
    return out;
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
        ? { connected: true, connectedAt: new Date(s.connectedAt).toISOString(), lastHeardAt: new Date(s.lastHeard).toISOString(), app: s.app, info: s.info, address: s.address, tls: s.tls }
        : { connected: false, lastGone: lastGone.get(b.id) ?? null }];
    }));
  }

  /**
   * The update a connected machine's app waits to install until its playtests end (DEVICES_UPDATES_WAIT_FOR_TESTS), or null.
   * @param {string} machine @returns {{version: string, since: string, waitingFor: string[]}|null}
   */
  function updateOf(machine) {
    const u = sessions.get(machine)?.update ?? null;
    return u ? { version: u.version, since: new Date(u.since).toISOString(), waitingFor: [...u.waitingFor] } : null;
  }

  /**
   * One machine's app as list_devices shows it; never a token.
   * @param {string} machine
   */
  function describe(machine) {
    const s = sessions.get(machine);
    if (!s) return { connected: false, lastGone: lastGone.get(machine) ?? null };
    return {
      connected: true, route: s.route, routeUrl: s.routeUrl, tls: s.tls, connectedAt: new Date(s.connectedAt).toISOString(), lastHeardAt: new Date(s.lastHeard).toISOString(),
      client: { ...s.client }, app: s.app.version, hostname: s.app.hostname, os: s.app.os, capabilities: [...s.app.capabilities], info: s.info, pinned: s.app.pinned, update: updateOf(machine),
    };
  }

  /**
   * Stops the link: every app is told the hub is going, the port closes. The
   * tailnet publication stays for the next gateway unless the app is quitting
   * (DEVICES_TAILSCALE_UNPUBLISH_ON_QUIT_ONLY).
   * @param {{quitting?: boolean}} [o]
   */
  async function close({ quitting = false } = {}) {
    closing = true;
    // A quit takes the port off the tailnet: a publish still going would put it back after, so it ends first (its own time limit).
    if (quitting && publishing) await publishing;
    await unpublish(quitting).catch(() => {});
    clearInterval(beat);
    if (retry) clearTimeout(retry);
    for (const session of [...sessions.values()]) closeSession(session, 'the hub is stopping', { code: CLOSE_NORMAL });
    for (const ws of wss.clients) ws.terminate();
    await Promise.all(Object.values(servers).filter(Boolean).map((s) => new Promise((resolve) => {
      const server = /** @type {DevicePortServer} */ (s);
      server.closeAllConnections?.();
      server.close(() => resolve(undefined));
    })));
    servers.local = null;
    servers.lan = null;
  }

  return {
    listen, setLan, portChanged, routesChanged, routeList, close, transport, placeHost, call, drop, status, routes, hubUrl, hubUrls, describe, updateOf, offers, canTunnel, tunnel,
    /**
     * The request a connected machine's app last let time out, until it answers one again (DEVICES_UNANSWERED_SKIPS_PLAYTESTS), else null.
     * @param {string} machine @returns {{method: string, at: string}|null}
     */
    unanswered: (machine) => {
      const u = DEVICES_UNANSWERED_SKIPS_PLAYTESTS ? sessions.get(machine)?.unanswered ?? null : null;
      return u ? { method: u.method, at: new Date(u.at).toISOString() } : null;
    },
    /** The hub's name and version, as its welcome gives them. */
    hub: { ...hub },
    /** This PC's LAN address for the device port (lanAt), for list_devices. */
    lanAddress: () => lanAt(),
    tailscaleStatus,
    /** The device port on the tailnet: {state, host}. */
    get tailnet() { return { ...tailnet }; },
    /** Settles when the last listen()'s tailnet publish has ended, whatever it found (DEVICES_TAILNET_PUBLISH_IN_BACKGROUND). */
    tailnetSettled: () => publishing ?? Promise.resolve(),
    /** Whether a machine's app is connected now. @param {string} machine */
    connected: (machine) => sessions.has(machine),
    /** When the hub last refused this machine's app's token, while it is not connected; else null. @param {string} machine */
    tokenRefusedAt: (machine) => (sessions.has(machine) ? null : tokenRefused.get(machine) ?? null),
    /** The device protocol this machine's app spoke when the hub last refused it, while it is not connected; else null. @param {string} machine */
    protocolRefusedOf: (machine) => (sessions.has(machine) ? null : protocolRefused.get(machine) ?? null),
    /** Where the device port listens ({port, local, lan}). */
    get listening() { return { ...listening }; },
    /** Where an app may dial, best first (the welcome's routes). */
    routes: () => routes(),
    /** ws:// URL of the link on this PC (tests). */
    get url() { return listening.local ? `ws://${listening.local}${DEVICES_LINK_PATH}` : null; },
    /** http:// base of the device port on this PC (pairing). */
    get base() { return listening.local ? `http://${listening.local}` : null; },
  };
}

/** @typedef {ReturnType<typeof createDeviceLink>} DeviceLink */
