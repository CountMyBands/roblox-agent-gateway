// @ts-check
// The device link, device side: what the gateway app runs on a machine paired
// by code (Add a machine > Code), so the hub can reach that machine's Studio.
// pair() sends the code from the hub's window to POST /api/pair and keeps the
// answer (hub address, machine name, token) only in the secret store
// (DEVICES_CLIENT_PAIRING_SECRET_NAME). start() dials out to the hub's device
// port (the hub never dials in) with the token as a Bearer header, says hello
// (DEVICES_PROTOCOL_VERSION, host name, OS, app version) and then answers what
// the hub asks (DEVICES_HUB_DRIVEN_ONLY):
//   ping, info                  is it there; system info (DEVICES_SHARE_SYSTEM_INFO)
//   mcp.open / mcp.close        start or stop this machine's StudioMCP (the same
//                               stdio link the hub uses for its own machines:
//                               backend.js studioMcpTransport) and pass its
//                               JSON-RPC messages both ways as {type:'mcp'}
//   host.<method>               this machine's own place host (list Studio
//                               processes, launch, stop, write a place, sign-in
//                               logs, captures); bytes cross in pieces of
//                               DEVICES_LINK_CHUNK_BYTES
//   screen.capture, permissions.status, permissions.show
//                               on a Mac, when the app passes its Mac access (mac:
//                               app/macAccess.js): an OS screenshot of a Studio's
//                               window ({pid}) or the screen ({display: true}) for
//                               machine_screenshot, and its privacy permissions;
//                               the same names v2's Mac app answers, so the hub asks
//                               both alike. The focus guard (capture.focusGuard)
//                               runs in the app's Mac access for as long as the app
//                               does; test copies open in the background (open -g)
//   plugin.installChunk / plugin.install
//                               the gateway's Studio plugin for this machine
//                               (features/rojo/install.js), in pieces, then
//                               written into this machine's plugins folder;
//                               only the plugin file names the gateway writes
//   rojo.forwards               encrypted LAN sync (ROJO_LINKS_LAN_ENCRYPTED,
//                               rojoForward.js): the projects' ports to carry from
//                               this machine's loopback to the hub's LAN relay over
//                               TLS pinned to the hub's certificate. The pin comes
//                               with the pairing only: a pairing without one is
//                               never given one later, and a different one is
//                               never taken: pair again
//   tunnel.listen / tunnel.close / tunnel.connect
//                               tunnels over the link (tunnels.js): remote and
//                               local port forwards.
//                               Listen on, or connect to, this machine's loopback
//                               (DEVICES_TUNNEL_ADDRESS) only, at the ports the hub
//                               names; the bytes cross as tunnel-* messages
//                               (tunnelPipes.js), and everything closes with the link
//   rojo.read / rojo.start / rojo.check / rojo.isRojo / rojo.kill / rojo.reveal,
//   rojo.picker.detect / rojo.picker.list / rojo.picker.clone
//                               Rojo projects hosted on this machine and the "Host a
//                               Rojo project here" picker (rojoHost.js), when the app
//                               passes its rojo host: structured methods only (a file,
//                               a port, a pid, a link, each checked here), never a
//                               command; Rojo on 127.0.0.1 only, only real Rojo stopped
//   release.put / release.build / release.status / release.read
//                               a release build of the app here for the hub's npm run release
//                               (releaseHost.js), when the app passes its release host: the
//                               pinned source in pieces, a version and a commit, never a
//                               command; the build runs on its own and the hub asks how it goes
//   load.read                   how busy its processor and memory are (machines/load.js), for Devices
//   studioMcp.snapshot          what this machine looks like when its StudioMCP stops working (machines/linkSnapshot.js),
//                               for the hub's Studio link log; it only looks
//   blender.find / blender.put / blender.start / blender.status / blender.read / blender.stop / blender.drop
//                               a Blender job here for the hub's agents (blenderHost.js), when the app passes its Blender
//                               host: the job's files in pieces and which one is the script, never a program; no window
//   files.stat / files.list / files.read / files.begin / files.put / files.finish / files.drop / files.tidy /
//   files.search / files.take / files.piece
//                               a file here that a running call of this machine's own agents names (filesHost.js)
//   share.rules / share.stat / share.list / share.open / share.read / share.search / share.take / share.piece / share.close
//                               a file here for an agent on another PC, behind the checks for sign-ins (shareHost.js)
//   code.start, .state, .read, .drop, .game, .git
//                               the code of a project or checkout here, for a test run (codeHost.js)
// The one thing it starts on the link: its agents' MCP calls
// (DEVICES_AGENT_MCP_VIA_LINK). agent() passes one HTTP request from the
// app's own agent endpoint (agentMcp.js) to the hub as {type:'agent'} and
// resolves with the hub's answer; with no link it fails at once
// (DEVICES_AGENT_MCP_LINK_DOWN_TEXT), and a link that drops fails the calls
// in flight at once too.
// testsEnded() asks the hub to say when nothing is being tested on this machine,
// so the app installs an update then (DEVICES_UPDATES_WAIT_FOR_TESTS). It asks
// again on each new link, and does not wait for a hub that can't answer.
// A dropped link is dialled again after DEVICES_CLIENT_RECONNECT_MIN_MS,
// doubling to DEVICES_CLIENT_RECONNECT_MAX_MS; a refusal (unpaired, wrong
// protocol) waits DEVICES_CLIENT_REFUSED_PAUSE_MS. Routes are tried in
// DEVICES_ROUTE_ORDER: the ones the hub's welcome named (the LAN, then the
// tailnet), then the address it was paired with. While connected on a lesser
// route, the better ones are probed every DEVICES_CLIENT_BETTER_ROUTE_CHECK_MS
// (DEVICES_CLIENT_BETTER_ROUTE_PROBE_MS each); when one answers the app
// reconnects through it at once (back on the LAN when it gets home). The routes
// and their order come from routes.js, the one route picker: the app's window
// follows the route the link is on (hubOrigin(), and origin in the connected
// state) and never probes on its own. The hub silent for
// DEVICES_MISSED_HEARTBEATS beats ends the connection. Nothing here logs the
// token.
// A hub whose device port moves at its next start (devices.port) says so
// (nextPort): the paired address is then tried on that port too, and moves to
// it once the hub answers there. Its welcome also says its gateway port
// (agentPort, network.port), where index.js opens the agents' endpoint.
// v2: client/rag-client.mjs (runSocket, dial, session, METHODS), electron/main.cjs (device mode).
import os from 'node:os';
import crypto from 'node:crypto';
import WebSocket from 'ws';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { studioMcpTransport, errorText } from '../machines/backend.js';
import { fill } from '../core/text.js';
import { pluginsFolder } from '../features/rojo/adapters.js';
import { checkPluginName, writePluginFiles } from '../features/rojo/install.js';
import { createRojoForwards } from './rojoForward.js';
import { createAppTunnels } from './tunnels.js';
import { localFormFactor } from '../machines/formFactor.js';
import { createLoadMeter } from '../machines/load.js';
import { createLineKeeper } from '../machines/linkSnapshot.js';
import { PinMismatch, normalPin, pinnedConnect } from '../tls/hubCert.js';
import { firstFetch, hostPort, onLan, secureUrl, tlsFor } from './hubTls.js';
import { dialOrder, hubBase, mergeRoutes, portOf, routeOrigin, routeRank, routesOf, validPort, withPort } from './routes.js';
import {
  DEVICES_AGENT_MCP_LINK_CUT_TEXT, DEVICES_AGENT_MCP_LINK_DOWN_TEXT, DEVICES_CLIENT_BETTER_ROUTE_CHECK_MS, DEVICES_CLIENT_BETTER_ROUTE_PROBE_MS, DEVICES_CLIENT_CONNECT_TIMEOUT_MS, DEVICES_CLIENT_PAIRING_SECRET_NAME, DEVICES_CLIENT_RECONNECT_MAX_MS, DEVICES_CLIENT_RECONNECT_MIN_MS,
  DEVICES_CLIENT_REFUSED_PAUSE_MS, DEVICES_HEARTBEAT_MS, DEVICES_HELLO_TIMEOUT_MS, DEVICES_LINK_CHUNK_BYTES, DEVICES_LINK_PIECES_ABANDONED_MS, DEVICES_LINK_TLS, DEVICES_MAX_MESSAGE_MB,
  DEVICES_LINK_SAYS_WHY_CLOSED, DEVICES_MAX_MESSAGE_MB_TEXT, DEVICES_MISSED_HEARTBEATS, DEVICES_PROTOCOL_VERSION, DEVICES_SHARE_SYSTEM_INFO,
} from '../constants/devices.js';
import { APP_ERROR_ACTIVITY_CHARS, APP_ERRORS_QUEUED_MAX } from '../constants/app.js';
import { HEALTH_STUDIO_DISCONNECT_PATTERNS } from '../constants/health.js';
import { doubled } from '../core/backoff.js';

/**
 * @typedef {import('../secrets/index.js').SecretStore} SecretStore
 * @typedef {import('../machines/placeHost.js').PlaceHost} PlaceHost
 * @typedef {import('../machines/backend.js').Transport} Transport
 * @typedef {{hubUrl: string, machine: string, token: string, routes?: {kind: string, url: string}[], routesOrdered?: boolean, hubPin?: string|null, nextPort?: number|null, agentPort?: number|null}} Pairing
 *   hubPin: the hub certificate's pin (tls/hubCert.js), for encrypted LAN sync;
 *   nextPort: the device port the hub said it takes at its next start (devices.port): hubUrl is tried on it too, and
 *     moves to it once the hub answers there;
 *   agentPort: the hub's gateway port (network.port), where this machine's agents' endpoint opens
 * @typedef {{state: 'unpaired'|'connecting'|'connected'|'disconnected'|'refused'|'stopped', route?: string, reason?: string, constant?: string, machine?: string, origin?: string}} LinkState
 *   origin: when connected or refused, the hub's http(s) origin on that route (routes.js routeOrigin): the app's window
 *     follows it while connected, and a refused app still asks it for its update
 *   constant: the hub's rule behind a refusal (its reject frame), e.g. 'devices.DEVICES_PROTOCOL_VERSION'
 * @typedef {{reconnectMinMs?: number, reconnectMaxMs?: number, refusedPauseMs?: number, connectTimeoutMs?: number, missedHeartbeats?: number, betterRouteCheckMs?: number, betterRouteProbeMs?: number}} ClientTiming
 *   tests pass shorter times; the app uses the constants
 * @typedef {{capture: (params: {pid?: number, display?: boolean}) => Promise<*>, status: () => Promise<*>, showPermissions: (why?: string|null) => void}} MacAccess
 *   what the app on a Mac can do under its own privacy permissions (app/macAccess.js; tests: a fake)
 * @typedef {{method: string, headers: Record<string, string>, body?: *}} AgentRequest   one HTTP request from an agent on this machine
 * @typedef {{status: number, headers: Record<string, string>, body: string, streamed?: boolean}} AgentReply
 *   streamed: the answer already went out in parts (AgentPart); body is only what is left of it
 * @typedef {{status?: number, headers?: Record<string, string>, data: string}} AgentPart
 *   one piece of an answer the hub streams while the call runs; the first has its status and headers
 */

/**
 * An agent call the link could not carry. sent false: it never left this machine (DEVICES_AGENT_MCP_LINK_DOWN_TEXT), so
 * it may be sent again; true: the link dropped after it went out, so the hub may have run it
 * (DEVICES_AGENT_MCP_LINK_CUT_TEXT) and nobody sends it again.
 */
export class LinkDown extends Error {
  /** @param {string} reason @param {{sent?: boolean}} [o] */
  constructor(reason, { sent = false } = {}) {
    super(fill(sent ? DEVICES_AGENT_MCP_LINK_CUT_TEXT : DEVICES_AGENT_MCP_LINK_DOWN_TEXT, { reason }));
    this.name = 'LinkDown';
    this.reason = reason;
    this.sent = sent;
  }
}

const MB = 1024 * 1024; // not-a-rule: bytes per MB
const UNAUTHORIZED = 401; // not-a-rule: HTTP status
const FORBIDDEN = 403; // not-a-rule: HTTP status
const ID_BYTES = 8; // not-a-rule: width of a transfer id
const SECOND_MS = 1000; // not-a-rule: ms per second
const CLOSE_NORMAL = 1000; // not-a-rule: WebSocket close code
const CLOSE_REASON_BYTES = 120; // not-a-rule: a WebSocket close reason holds at most 123 bytes
const LINK_REASON_CHARS = 240; // not-a-rule: how long a reason this app sends the hub (bye, lastClose) may be
/** A close frame's reason: at most CLOSE_REASON_BYTES bytes. @param {string} text */
const closeReason = (text) => Buffer.from(text).subarray(0, CLOSE_REASON_BYTES).toString();

/** The hub's http(s) base (routes.js), here too for callers that had it from the link. */
export { hubBase };

/**
 * @param {{
 *   secrets: SecretStore,
 *   studioMcp: Transport,
 *   placeHost?: PlaceHost|null,
 *   mac?: MacAccess|null,
 *   pluginsDir?: string|null,
 *   rojoHost?: import('./rojoHost.js').RojoHost|null,
 *   filesHost?: import('./filesHost.js').FilesHost|null, shareHost?: import('./shareHost.js').ShareHost|null, codeHost?: import('./codeHost.js').CodeHost|null,
 *   releaseHost?: import('./releaseHost.js').ReleaseHost|null, blenderHost?: import('./blenderHost.js').BlenderHost|null, repairHost?: import('../machines/repairHost.js').RepairHost|null,
 *   loadMeter?: import('../machines/load.js').LoadMeter,
 *   endLeftovers?: import('../machines/leftoverStudioMcp.js').EndLeftovers|null,
 *   linkSnapshot?: (() => Promise<import('../machines/linkSnapshot.js').Snapshot>)|null,
 *   version?: string,
 *   hostname?: string,
 *   platform?: string,
 *   timing?: ClientTiming,
 *   log?: (line: string) => void,
 *   onState?: (s: LinkState) => void,
 *   onAgentPort?: (port: number) => void,
 *   fetch?: typeof fetch,
 *   connect?: (url: string, options: WebSocket.ClientOptions) => WebSocket,
 *   rojoForward?: {connect?: (o: import('node:tls').ConnectionOptions) => import('node:tls').TLSSocket, localPort?: (port: number) => number},
 *   tunnels?: {localPort?: (port: number) => number},
 *   tlsConnect?: (o: import('node:tls').ConnectionOptions) => import('node:tls').TLSSocket,
 *   now?: () => number,
 *   formFactor?: () => Promise<string|null>,
 * }} o
 *   studioMcp: how this machine's StudioMCP starts ({command, args, env}); placeHost: this machine's own place host
 *   (createPlaceHost with remote: false and the app's process runner; tests: FakePlaceHost);
 *   mac: on a Mac, the app's Mac access (screenshots and permissions, answered as screen.capture and permissions.*); null elsewhere
 *   pluginsDir: this machine's Studio plugins folder; default ROJO_PLUGIN_INSTALL_FOLDER(_MAC) (tests: a temp folder)
 *   rojoHost: Rojo projects hosted here and the picker's disk (rojoHost.js createRojoHost); null: not offered (the hub
 *   then says this app is too old to host them)
 *   releaseHost: release builds here for the hub's npm run release (releaseHost.js createReleaseHost); null: not offered
 *   blenderHost: Blender jobs here for the hub's agents (blenderHost.js createBlenderHost); null: not offered
 *   filesHost: files here that this machine's agents name in a call (filesHost.js createFilesHost); null: not offered
 *   shareHost: files here for agents on other PCs (shareHost.js createShareHost); null: not offered
 *   codeHost: the code of projects here for test runs (codeHost.js createCodeHost); null: not offered
 *   repairHost: looking into and fixing this machine (machines/repairHost.js createRepairHost); null: not offered
 *   endLeftovers: ends the Studio MCP servers left over here before this app starts its own (index.js passes the real one)
 *   linkSnapshot: what this machine looks like for the hub's Studio link log (index.js passes the real one)
 *   loadMeter: how busy this machine is (machines/load.js; tests pass a fake)
 *   (the hub then says to update the app)
 *   onAgentPort: the hub's gateway port (its welcome's agentPort), each time it says one: index.js moves this machine's agents' endpoint to it
 *   fetch, connect: how it reaches the hub (pairing and route probes; the link): tests and the demo map made-up addresses to loopback
 *   rojoForward: tests: how the LAN forwards reach the relay (tls.connect) and where they listen (rojoForward.js)
 *   tunnels: tests: where a tunnel's port really is on this machine (tunnels.js), as the hub and app share one there
 *   formFactor: this machine's laptop-or-desktop probe (machines/formFactor.js localFormFactor; tests: a fake)
 */
export function createDeviceClient({
  secrets, studioMcp, placeHost = null, mac = null, pluginsDir = null, rojoHost = null, releaseHost = null, blenderHost = null, filesHost = null, shareHost = null, codeHost = null, repairHost = null, endLeftovers = null, linkSnapshot = null, loadMeter = createLoadMeter(), version = '', hostname = os.hostname(), platform = process.platform,
  timing = {}, log = () => {}, onState = () => {}, onAgentPort = () => {}, fetch: doFetch = fetch, connect = (url, options) => new WebSocket(url, options), now = Date.now, rojoForward = {}, tlsConnect = undefined,
  formFactor = localFormFactor, tunnels: tunnelOptions = {},
}) {
  const reconnectMinMs = timing.reconnectMinMs ?? DEVICES_CLIENT_RECONNECT_MIN_MS;
  const reconnectMaxMs = timing.reconnectMaxMs ?? DEVICES_CLIENT_RECONNECT_MAX_MS;
  const refusedPauseMs = timing.refusedPauseMs ?? DEVICES_CLIENT_REFUSED_PAUSE_MS;
  const connectTimeoutMs = timing.connectTimeoutMs ?? DEVICES_CLIENT_CONNECT_TIMEOUT_MS;
  const missed = timing.missedHeartbeats ?? DEVICES_MISSED_HEARTBEATS;
  const betterEveryMs = timing.betterRouteCheckMs ?? DEVICES_CLIENT_BETTER_ROUTE_CHECK_MS;
  const probeMs = timing.betterRouteProbeMs ?? DEVICES_CLIENT_BETTER_ROUTE_PROBE_MS;
  const maxBytes = DEVICES_MAX_MESSAGE_MB * MB;
  /** @type {string|null} this machine's agent endpoint (agentMcp.js), told to the hub in the hello */
  let agentMcpUrl = null;

  /** @type {LinkState} */
  let state = { state: 'unpaired' };
  let stopped = true;
  /** @type {WebSocket|null} */
  let socket = null;
  /** @type {(() => void)|null} */
  let wake = null;
  /** @type {string|null} a higher route the route check found answering, the link moving to it: dialled first at the next round (routes.js dialOrder) */
  let movingTo = null;
  /** @type {Promise<void>|null} */
  let running = null;
  /** @type {string|null} the http(s) origin of the route the link is on now (routes.js routeOrigin), null while it is down */
  let origin = null;
  /**
   * Why this app's last link ended, in its own words (the hub may have heard only a cut), told in the next hello and
   * then forgotten. @type {{reason: string, at: string, route: string}|null}
   */
  let lastClose = null;
  /** @type {string|null} why this app is closing the link it is on now (moving routes, the hub went silent, stop()) */
  let closingBecause = null;

  /**
   * The update this app waits to install until its playtests end (testsEnded()): done(true) installs it, done(false)
   * does not. @type {{version: string, done: (go: boolean) => void}|null}
   */
  let updateAsked = null;
  /** Whether the hub on this link says when they ended (its welcome's updateWait); an older hub never answers. */
  let hubSaysWhen = false;
  /** @param {boolean} go */
  function updateAnswered(go) {
    const asked = updateAsked;
    updateAsked = null;
    asked?.done(go);
  }
  /** Asks the hub on this link, or goes on at once when it can't say. */
  function askTestsEnded() {
    if (!updateAsked) return;
    if (hubSaysWhen) sendNow?.({ type: 'update-ready', version: updateAsked.version });
    else updateAnswered(true);
  }

  /** @param {LinkState} s */
  function setState(s) {
    state = s;
    // No hub to say when: it refuses this app, or this machine is not paired.
    if (s.state === 'refused' || s.state === 'unpaired') updateAnswered(true);
    // What the hub said about files here holds for that link only; it says it again on the next.
    if (s.state !== 'connected') shareHost?.forget();
    try { onState(s); } catch { /* a listener's problem */ }
  }

  // ------------------------------------------------------------ pairing (secret store only)

  /** @returns {Promise<Pairing|null>} */
  async function readPairing() {
    const raw = await secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME);
    if (!raw) return null;
    try {
      const p = JSON.parse(raw);
      return p && typeof p.token === 'string' && typeof p.hubUrl === 'string' ? p : null;
    } catch { return null; }
  }

  /**
   * Pairs with the hub: the code shown in its Add a machine > Code window, for a token.
   * @param {{hubUrl: string, code: string}} o @returns {Promise<{machine: string, label: string, os: string}>}
   */
  async function pair({ hubUrl, code }) {
    const base = hubBase(hubUrl);
    const init = {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: String(code ?? ''), hostname, os: platform }),
      signal: AbortSignal.timeout(connectTimeoutMs),
    };
    // On the LAN the hub takes only TLS (DEVICES_LINK_TLS): the code goes over TLS, and the pin the hub answers with
    // must be the certificate it showed. Loopback and the tailnet stay plain (Tailscale is encrypted end to end).
    const lan = onLan(base);
    /** @type {string|null} */
    let shown = null;
    /** @type {Response} */
    let res;
    if (lan) ({ response: res, pin: shown } = await firstFetch(tlsConnect ? { connect: tlsConnect } : {})(`${base}/api/pair`, init));
    else res = await doFetch(`${base}/api/pair`, init);
    /** @type {*} */
    let body = {};
    try { body = await res.json(); } catch { /* not JSON */ }
    if (!res.ok || typeof body?.token !== 'string') throw Object.assign(new Error(String(body?.error ?? `pairing failed (HTTP ${res.status})`)), { status: res.status, reason: body?.reason ?? null });
    if (lan && (!shown || normalPin(body.hubCert?.sha256) !== shown)) {
      throw new PinMismatch("the hub's answer names another certificate than the one it showed: not paired. Pair on the hub's own network again, or use its Tailscale name");
    }
    // The hub certificate's pin comes with the pairing (encrypted LAN sync); a new pairing replaces the old pin.
    hubPin = normalPin(body.hubCert?.sha256);
    await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ hubUrl: base, machine: String(body.machine), token: body.token, routes: [], hubPin }));
    log(`paired with ${base} as '${body.machine}'`);
    wake?.();
    return { machine: String(body.machine), label: String(body.label ?? ''), os: String(body.os ?? '') };
  }

  /** Forgets the pairing here (the hub unpairs on its side). */
  async function forget() {
    hubPin = null;
    await forwards.close();
    await secrets.delete(DEVICES_CLIENT_PAIRING_SECRET_NAME);
    try { socket?.close(); } catch { /* gone */ }
  }

  // ------------------------------------------------------------ what the hub may ask

  /** @type {{channel: number, transport: import('@modelcontextprotocol/sdk/client/stdio.js').StdioClientTransport, closing: boolean}|null} */
  let mcp = null;
  /** @type {Map<string, {parts: Buffer[], at: number}>} place files arriving in pieces; at = the last piece */
  const uploads = new Map();
  /** @type {Map<string, {bytes: Buffer, at: number}>} captures leaving in pieces; at = the last piece */
  const reads = new Map();
  /** Drops transfers the hub gave up on (DEVICES_LINK_PIECES_ABANDONED_MS); run as each piece arrives, so no timer. */
  function dropAbandoned() {
    const cutoff = now() - DEVICES_LINK_PIECES_ABANDONED_MS;
    for (const pieces of [uploads, reads]) for (const [id, t] of pieces) if (t.at < cutoff) pieces.delete(id);
  }
  /** Opens and closes of this machine's StudioMCP, one at a time, so two opens can't start two processes. */
  let mcpTurn = Promise.resolve();
  /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
  const inTurn = (fn) => { const run = mcpTurn.then(fn); mcpTurn = run.catch(() => {}); return run; };
  /** @type {((message: *) => boolean)|null} sends on the current connection; false: it did not go out */
  let sendNow = null;
  /** @type {{text: string, serious?: {kind: string, id: string, detail?: string}}[]} the app's errors not yet told to the hub (APP_ERRORS_TO_ACTIVITY), the newest APP_ERRORS_QUEUED_MAX */
  const appErrors = [];
  /** Tells the hub the app's errors kept while the link was down. */
  function flushAppErrors() {
    while (appErrors.length && sendNow) {
      sendNow({ type: 'app-error', ...appErrors[0] });
      appErrors.shift();
    }
  }
  /** Whether the hub's welcome said it takes agent calls. */
  let hubTakesAgents = false;
  /** What the hub's messages say is kept with the pairing one message at a time (each step reads it and writes it back). */
  let keeping = Promise.resolve();
  /** @type {string|null} the hub certificate's pin this machine keeps (tls/hubCert.js), for encrypted LAN sync */
  let hubPin = null;
  const forwards = createRojoForwards({ pin: () => hubPin, log, ...(rojoForward.connect ? { connect: rojoForward.connect } : {}), ...(rojoForward.localPort ? { localPort: rojoForward.localPort } : {}) });
  /** Tunnels over the link (tunnels.js): port forwards on this machine's loopback only. */
  const tunnels = createAppTunnels({ log, onClosed: () => settled(), ...(tunnelOptions.localPort ? { localPort: tunnelOptions.localPort } : {}) });
  /** @type {Map<number, {resolve: (r: AgentReply) => void, reject: (e: Error) => void, onPart?: (part: AgentPart) => void}>} agent calls waiting for the hub */
  const agentCalls = new Map();
  let nextAgentId = 1;
  /** @type {Set<string|number>} the hub's MCP requests this machine's StudioMCP has not answered yet */
  const mcpWaiting = new Set();
  /** How many of the hub's requests are being answered now. */
  let serving = 0;
  /** @type {(() => void)|null} moves the link to the better route that answers, once nothing runs over this one */
  let whenIdle = null;
  /** Whether anything runs over the link now, which moving it to another route would cut. */
  const linkBusy = () => {
    dropAbandoned();
    return Boolean(agentCalls.size || mcpWaiting.size || serving || tunnels.connections || uploads.size || reads.size);
  };
  /** Something that ran over the link ended: a move that waited for it goes now. */
  function settled() { if (whenIdle && !linkBusy()) whenIdle(); }

  /** Why agent calls cannot go now, in a few words. */
  function downReason() {
    switch (state.state) {
      case 'unpaired': return 'this machine is not paired';
      case 'connecting': return state.reason ?? 'still connecting';
      case 'stopped': return 'the app stopped its link';
      case 'connected': return 'the hub does not take agent calls; update it';
      default: return state.reason ?? 'not connected';
    }
  }

  /** Fails every agent call waiting for the hub, at once: each went out, so the hub may have run it. @param {string} reason */
  function failAgentCalls(reason) {
    for (const c of agentCalls.values()) c.reject(new LinkDown(reason, { sent: true }));
    agentCalls.clear();
  }

  /**
   * One HTTP request from an agent on this machine, passed to the hub over
   * the link (DEVICES_AGENT_MCP_VIA_LINK). Throws LinkDown at once while there
   * is no link, or when it drops before the answer. onPart: takes the answer in
   * pieces while the call runs (its keep-alives and progress), from a hub that
   * streams; an older hub sends the whole answer at the end.
   * @param {AgentRequest} req @param {{onPart?: (part: AgentPart) => void}} [o] @returns {Promise<AgentReply>}
   */
  function agent(req, { onPart } = {}) {
    const send = sendNow;
    if (!send || !hubTakesAgents) return Promise.reject(new LinkDown(downReason()));
    const id = nextAgentId++;
    const over = filesHost?.calling(req.body);
    return new Promise((resolve, reject) => {
      agentCalls.set(id, { resolve, reject, ...(onPart ? { onPart } : {}) });
      const message = { type: 'agent', id, method: String(req.method ?? 'POST'), headers: req.headers ?? {}, body: req.body, ...(onPart ? { stream: true } : {}) };
      const text = JSON.stringify(message);
      if (Buffer.byteLength(text) > maxBytes) {
        agentCalls.delete(id);
        reject(Object.assign(new Error(fill(DEVICES_MAX_MESSAGE_MB_TEXT, { mb: (Buffer.byteLength(text) / MB).toFixed(1), max: DEVICES_MAX_MESSAGE_MB })), { status: 413 })); // not-a-rule: HTTP status
        return;
      }
      if (send(message)) return;
      agentCalls.delete(id);
      reject(new LinkDown(closingBecause ?? 'it is closing'));
    }).finally(() => over?.());
  }

  /** This machine's StudioMCP's last lines, kept across its restarts. */
  const mcpLines = createLineKeeper();

  const host = () => {
    if (!placeHost) throw new Error('this app has no place host');
    return placeHost;
  };

  async function closeMcp() {
    const m = mcp;
    mcp = null;
    mcpWaiting.clear();
    if (!m) return;
    m.closing = true;
    await m.transport.close().catch(() => {});
  }

  /**
   * Starts this machine's StudioMCP for the hub's session `channel`, asked on the link whose send is `asker`. Opens
   * wait their turn, so one can come up after the app stopped or after the link that asked for it closed: it starts
   * nothing then (nobody would close that StudioMCP), says why in the log, and the hub asks again on its next link.
   * @param {number} channel @param {((message: *) => void)|undefined} [asker]
   */
  async function openMcp(channel, asker) {
    await closeMcp();
    const gone = stopped ? 'the app stopped its link' : asker && sendNow !== asker ? 'the link that asked for it closed' : null;
    if (gone) {
      log(`Studio MCP: not started, ${gone}`);
      throw new Error(`Studio MCP not started: ${gone}`);
    }
    const transport = studioMcpTransport(studioMcp, { before: async () => { await endLeftovers?.((line) => log(`Studio MCP: ${line}`), studioMcp); } });
    const entry = { channel, transport, closing: false };
    mcp = entry;
    transport.onmessage = (message) => {
      sendNow?.({ type: 'mcp', channel, message });
      const m = /** @type {*} */ (message);
      if (mcp === entry && m?.id !== undefined && !m.method && mcpWaiting.delete(m.id)) settled();
    };
    transport.onerror = (e) => { log(`Studio MCP: ${errorText(e)}`); };
    transport.onclose = () => {
      if (mcp === entry) { mcp = null; mcpWaiting.clear(); }
      if (!entry.closing) sendNow?.({ type: 'mcp-closed', channel, reason: 'the Studio MCP server process ended' });
      settled();
    };
    const stderr = transport.stderr;
    if (stderr) {
      stderr.setEncoding('utf8');
      stderr.on('data', (chunk) => {
        for (const line of String(chunk).split(/\r?\n/).filter(Boolean)) {
          log(`Studio MCP: ${line}`);
          // HEALTH_END_CALLS_ON_STUDIO_DISCONNECT: the hub ends the calls waiting on a Studio that dropped its connection.
          // A line that says the server crashed goes there too, and the ones after it that say why (HEALTH_STUDIO_MCP_CRASH_PATTERNS).
          const crash = mcpLines.add(line);
          if (crash || HEALTH_STUDIO_DISCONNECT_PATTERNS.some((p) => p.test(line))) sendNow?.({ type: 'mcp-stderr', channel, line });
        }
      });
    }
    try { await transport.start(); } catch (e) {
      if (mcp === entry) mcp = null;
      entry.closing = true;
      throw e;
    }
    return {};
  }

  // Probed now, and nothing waits for it: it is only Devices' icon, and a probe that hangs once held every connection
  // (and the app's quit) up. A hello says it when it is known; an answer that comes later goes over the link by itself.
  /** @type {string|null} */
  let myFormFactor = null;
  /** What the hub on this link was told (its hello, or a form-factor message). @type {string|null} */
  let toldFormFactor = null;
  function tellFormFactor() {
    if (!sendNow || !myFormFactor || toldFormFactor === myFormFactor) return;
    toldFormFactor = myFormFactor;
    sendNow({ type: 'form-factor', formFactor: myFormFactor });
  }
  formFactor().then((v) => { myFormFactor = v ?? null; tellFormFactor(); }, () => {});

  /** What this machine is, for list_devices (DEVICES_SHARE_SYSTEM_INFO). */
  function systemInfo() {
    if (!DEVICES_SHARE_SYSTEM_INFO) return {};
    const cpus = os.cpus() ?? [];
    let user = null;
    try { user = os.userInfo().username; } catch { /* none */ }
    return {
      appVersion: version, hostname, platform, arch: process.arch, os: `${os.type()} ${os.release()}`, user,
      uptimeSeconds: Math.round(os.uptime()), cpu: { model: cpus[0]?.model?.trim() ?? null, count: cpus.length },
      memory: { totalBytes: os.totalmem(), freeBytes: os.freemem() }, runtime: `node ${process.versions.node}`,
    };
  }

  /** @param {*} v */
  const int = (v) => { const n = Number(v); if (!Number.isSafeInteger(n) || n < 0) throw new Error(`not a piece number: ${v}`); return n; };

  /** One piece of a file the hub sends (a place, the plugin), kept until the last. @param {*} p @param {string} what */
  function takePiece(p, what) {
    dropAbandoned();
    const id = String(p.upload ?? '');
    const parts = uploads.get(id)?.parts ?? [];
    // A piece out of order means the hub's upload went wrong: drop what came, it won't be finished.
    if (int(p.index) !== parts.length) { uploads.delete(id); throw new Error(`${what} piece ${p.index} came out of order`); }
    parts.push(Buffer.from(String(p.data ?? ''), 'base64'));
    uploads.set(id, { parts, at: now() });
    return {};
  }

  /** The whole file the pieces made, checked against its size and count. @param {*} p @param {string} what */
  function takeUpload(p, what) {
    const id = String(p.upload ?? '');
    const parts = uploads.get(id)?.parts ?? [];
    uploads.delete(id);
    const bytes = Buffer.concat(parts);
    if (parts.length !== int(p.pieces) || bytes.length !== int(p.size)) throw new Error(`the ${what} arrived with ${bytes.length} bytes in ${parts.length} pieces, not ${p.size} in ${p.pieces}`);
    return bytes;
  }

  /** @type {Record<string, (params: *) => Promise<*>|*>} */
  /**
   * A place-host method this machine's host has, bound to it; else an error naming what this app can't do here.
   * @template {(...args: any[]) => any} F @param {F|undefined} fn @param {string} what @returns {F}
   */
  const need = (fn, what) => {
    if (typeof fn !== 'function') throw new Error(`this app can't ${what} on this machine`);
    return /** @type {F} */ (fn.bind(host()));
  };

  const METHODS = {
    ping: () => ({ pong: true, at: now() }),
    info: () => systemInfo(),
    // How busy this machine is now, for Devices' Overloaded (features/deviceLoad).
    'load.read': () => loadMeter.read(),
    'studioMcp.snapshot': async () => ({ ...(linkSnapshot ? await linkSnapshot() : { problem: 'this app has nothing to take one with' }), lines: mcpLines.lines() }),
    'mcp.open': (p, asker) => { const channel = int(p.channel); return inTurn(() => openMcp(channel, asker)); },
    'mcp.close': (p) => { const channel = int(p.channel); return inTurn(async () => { if (mcp && mcp.channel === channel) await closeMcp(); return {}; }); },
    'host.listStudioProcesses': () => host().listStudioProcesses(),
    'host.fileExists': (p) => host().fileExists(String(p.file ?? '')),
    'host.launch': (p) => host().launch(p.spec ?? {}, { background: p.background === true }),
    'host.stopStudio': async (p) => { await host().stopStudio(p.pid, { file: p.file ?? null }); return {}; },
    'host.scanSignIn': () => host().scanSignIn(),
    // The hub's view of this machine's Studios, asked through the app (MACHINES_APP_LINK_ONLY).
    'host.studioLogPlaces': () => need(host().studioLogPlaces, 'read Studio\'s logs')(),
    'host.playChildren': (p) => need(host().playChildren, 'list a Studio\'s play processes')(int(p.pid)),
    // Only the play processes of a Studio running here: never any other process the hub names.
    'host.stopProcesses': async (p) => {
      const asked = (Array.isArray(p.pids) ? p.pids : []).map(int);
      const children = need(host().playChildren, 'list a Studio\'s play processes');
      const ours = new Set();
      for (const s of await host().listStudioProcesses()) for (const c of await children(int(s.pid)).catch(() => [])) ours.add(Number(c));
      const stray = asked.filter((pid) => !ours.has(pid));
      if (stray.length) throw new Error(`not a Studio's play process here: ${stray.join(', ')}`);
      await need(host().stopProcesses, 'stop processes')(asked);
      return {};
    },
    'host.readStudioAccount': () => need(host().readStudioAccount, 'read Studio\'s account')(),
    // Studio's own Assistant settings for one Roblox account (STUDIO_MCP_SETTING per account): a numeric user id only.
    'host.writeAssistantSettings': async (p) => {
      const userId = String(p.userId ?? '');
      if (!/^\d+$/.test(userId)) throw new Error('a Roblox user id is digits only');
      await need(host().writeAssistantSettings, 'write Studio\'s Assistant settings')(userId, String(p.text ?? ''));
      return {};
    },
    // When Studio here last renewed its sign-in token, from its logs (PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN).
    'host.tokenRenewedAt': () => need(host().tokenRenewedAt, 'read Studio\'s logs')(),
    // Studio's network delay in its settings file (run_playtest network): a number of seconds, or null to only read it.
    'host.replicationLag': (p) => need(host().replicationLag, 'change Studio\'s network settings')(p.value === null || p.value === undefined ? null : Number(p.value)),
    'host.writePlaceChunk': (p) => takePiece(p, 'place'),
    'host.writePlace': async (p) => {
      const bytes = takeUpload(p, 'place');
      return host().writePlace(String(p.name ?? ''), bytes, { keepAs: p.keepAs ? String(p.keepAs) : null });
    },
    // A place file this machine kept (TEST_COPIES_KEPT_PLACES_SUBDIR), found by its content; null: the hub sends it.
    'host.reusePlace': (p) => need(host().reusePlace, 'keep place files')(String(p.name ?? ''), String(p.sha256 ?? '')),
    'plugin.installChunk': (p) => takePiece(p, 'plugin'),
    // Encrypted LAN sync: the hub's whole list of ports to carry to its relay (rojoForward.js).
    'rojo.forwards': (p) => forwards.set(p.forwards),
    // Tunnels: port forwards over the link, this machine's loopback only (tunnels.js).
    ...tunnels.methods,
    // Rojo projects hosted here and the picker's disk (rojoHost.js), as checked methods.
    ...(rojoHost ? rojoHost.methods : {}),
    // Release builds here for the hub's npm run release (releaseHost.js): data only, the app decides what runs.
    ...(releaseHost ? releaseHost.methods : {}),
    // Blender jobs here for the hub's agents (blenderHost.js): files and a script's name, never a program or a path here.
    ...(blenderHost ? blenderHost.methods : {}),
    // Files here that a running call of this machine's own agents names (filesHost.js).
    ...(filesHost ? filesHost.methods : {}),
    // Files here for agents on other PCs, behind the checks for sign-ins (shareHost.js).
    ...(shareHost ? shareHost.methods : {}),
    // The code of projects and checkouts here, for a test run (codeHost.js).
    ...(codeHost ? codeHost.methods : {}),
    // Looking into this machine and fixing it, for an agent the user gave that power (machines/repairHost.js).
    ...(repairHost ? repairHost.methods : {}),
    // The gateway's Studio plugin, written here; only the gateway's own plugin file names (checkPluginName).
    'plugin.install': async (p) => {
      const bytes = takeUpload(p, 'plugin');
      const out = await writePluginFiles({ dir: pluginsDir ?? pluginsFolder(), name: checkPluginName(p.name), bytes });
      log(`installed the gateway's Studio plugin at ${out.installed}`);
      return out;
    },
    'host.readCapture': async (p) => {
      const read = host().readCapture;
      if (!read) throw new Error('this place host cannot read capture files');
      dropAbandoned();
      const bytes = await read(p.relative);
      const id = crypto.randomBytes(ID_BYTES).toString('hex');
      const pieces = Math.ceil(bytes.length / DEVICES_LINK_CHUNK_BYTES);
      // An empty file has no pieces for the hub to ask for, so nothing to keep.
      if (pieces > 0) reads.set(id, { bytes, at: now() });
      return { id, size: bytes.length, pieces };
    },
    'host.readChunk': (p) => {
      dropAbandoned();
      const id = String(p.id ?? '');
      const read = reads.get(id);
      if (!read) throw new Error('no such capture read');
      const { bytes } = read;
      read.at = now();
      const index = int(p.index);
      const piece = bytes.subarray(index * DEVICES_LINK_CHUNK_BYTES, (index + 1) * DEVICES_LINK_CHUNK_BYTES);
      if ((index + 1) * DEVICES_LINK_CHUNK_BYTES >= bytes.length) reads.delete(id);
      return { data: piece.toString('base64') };
    },
    // On a Mac: screenshots and permissions, under the app's own privacy permissions (SCREENSHOTS_VIA_APP_ONLY).
    ...(mac ? {
      'screen.capture': (/** @type {*} */ p) => mac.capture(p.pid !== undefined ? { pid: p.pid } : { display: p.display === true }),
      'permissions.status': () => mac.status(),
      'permissions.show': async () => { mac.showPermissions('hub'); return mac.status(); },
    } : {}),
  };

  // ------------------------------------------------------------ one connection

  /**
   * Sends on a socket; a message over DEVICES_MAX_MESSAGE_MB is not sent: a
   * reply becomes an error saying so, so one huge answer fails one call, not the link.
   * @param {WebSocket} ws @param {*} message @returns {boolean} whether it went out on an open socket
   */
  function sendOn(ws, message) {
    let text = JSON.stringify(message);
    const bytes = Buffer.byteLength(text);
    if (bytes > maxBytes) {
      const line = fill(DEVICES_MAX_MESSAGE_MB_TEXT, { mb: (bytes / MB).toFixed(1), max: DEVICES_MAX_MESSAGE_MB });
      log(line);
      const m = message?.message;
      if (message?.type === 'mcp' && m && m.id !== undefined && !m.method) text = JSON.stringify({ type: 'mcp', channel: message.channel, message: { jsonrpc: '2.0', id: m.id, error: { code: ErrorCode.InternalError, message: line } } });
      else if (message?.type === 'response') text = JSON.stringify({ type: 'response', id: message.id, error: { message: line } });
      else return false;
    }
    if (ws.readyState !== ws.OPEN) return false;
    ws.send(text);
    return true;
  }

  /** What dial() answers when the app stopped before there was a connection to close. */
  const NOT_DIALLED = { welcomed: false, rejected: null, switched: false, reason: 'the app stopped its link', error: null, lasted: 0 };

  /**
   * One connection on one route, until it closes. A LAN route (the hub takes only TLS there: DEVICES_LINK_TLS) goes
   * only over TLS pinned to the hub's certificate, set up before a byte of the link is sent; when that fails the route
   * is given up (the loop tries the next one, Tailscale), never dialled in the clear. A pairing with no pin (made before
   * pins) is refused on the LAN by the hub, so it moves to its next route too, until it is paired again.
   * @param {{kind: string, url: string}} route @param {Pairing} p
   * @returns {Promise<{welcomed: boolean, rejected: string|null, rejectedBy?: string|null, switched: boolean, reason: string, error?: string|null, lasted: number}>}
   */
  async function dial(route, p) {
    // Stopped as it was told 'connecting': stop() found no socket to close, and would wait for ever for one opened now.
    if (stopped) return NOT_DIALLED;
    if (!tlsFor(route.url, p)) {
      // The hub takes only TLS on the LAN, and TLS needs the pin: with none, this route is skipped, never dialled plain.
      if (DEVICES_LINK_TLS && onLan(route.url)) {
        log(`${route.kind} ${route.url}: skipped, the hub takes only TLS on the LAN and this pairing holds no pin for it; pair again to use the LAN`);
        return { welcomed: false, rejected: null, switched: false, reason: 'no pin for TLS on the LAN', error: 'skipped: this pairing holds no pin for TLS on the LAN', lasted: 0 };
      }
      return dialOn(route, p, route.url, {});
    }
    /** @type {import('node:tls').TLSSocket} */
    let secured;
    try {
      secured = await pinnedConnect({ ...hostPort(secureUrl(route.url)), pin: p.hubPin ?? null, timeoutMs: connectTimeoutMs, ...(tlsConnect ? { connect: tlsConnect } : {}) });
    } catch (e) {
      const why = errorText(e);
      log(`${route.kind} ${route.url}: no TLS (${why}); trying the next route, never the LAN in the clear`);
      return { welcomed: false, rejected: null, switched: false, reason: e instanceof PinMismatch ? why : 'could not connect over TLS', error: why, lasted: 0 };
    }
    if (stopped) { secured.destroy(); return NOT_DIALLED; }
    return dialOn(route, p, secureUrl(route.url), { createConnection: () => secured });
  }

  /**
   * dial() on one address: the link until it closes.
   * @param {{kind: string, url: string}} route @param {Pairing} p @param {string} url @param {Partial<WebSocket.ClientOptions>} extra
   * @returns {Promise<{welcomed: boolean, rejected: string|null, rejectedBy?: string|null, switched: boolean, reason: string, error?: string|null, lasted: number}>}
   */
  function dialOn(route, p, url, extra) {
    const secure = url !== route.url;
    return new Promise((resolve) => {
      let welcomed = false;
      let switched = false;
      /** @type {NodeJS.Timeout|null} */
      let better = null;
      /** @type {{kind: string, url: string}[]} the routes the hub named on this connection */
      let named = p.routes ?? [];
      /** Whether the hub orders them for this machine (devices.routes) */
      let namedOrdered = p.routesOrdered === true;
      /** @type {string|null} */
      let rejected = null;
      /** @type {string|null} the hub's rule behind a reject ('devices.DEVICES_PROTOCOL_VERSION') */
      let rejectedBy = null;
      let openedAt = 0;
      /** @type {string|null} why the dial failed (the socket's error, or the hub's answer), for route-results */
      let failure = null;
      let lastHeard = now();
      /** @type {NodeJS.Timeout|null} */
      let watchdog = null;
      const ws = connect(url, { headers: { authorization: `Bearer ${p.token}` }, maxPayload: maxBytes, handshakeTimeout: connectTimeoutMs, ...extra });
      socket = ws;
      const send = (/** @type {*} */ message) => sendOn(ws, message);
      const helloTimer = setTimeout(() => { if (!welcomed) ws.terminate(); }, connectTimeoutMs + DEVICES_HELLO_TIMEOUT_MS);
      helloTimer.unref?.();

      ws.on('unexpected-response', (_req, res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
          /** @type {*} */
          let said = null;
          try { said = JSON.parse(body); } catch { /* not JSON */ }
          const line = String(said?.error ?? `HTTP ${res.statusCode}`);
          if (res.statusCode === UNAUTHORIZED || res.statusCode === FORBIDDEN) rejected = line;
          else { failure = line; log(`${route.kind} ${route.url}: ${line}`); }
          ws.terminate();
        });
      });
      ws.on('open', () => {
        openedAt = now();
        toldFormFactor = myFormFactor;
        send({
          type: 'hello', protocol: DEVICES_PROTOCOL_VERSION, machine: p.machine, route: route.kind, routeUrl: route.url, hostname, os: platform,
          // formFactor: laptop or desktop from its hardware (machines/formFactor.js), for Devices' icon; absent while the probe has no answer (tellFormFactor sends it then).
          client: { version, platform, arch: process.arch, ...(myFormFactor ? { formFactor: myFormFactor } : {}) }, capabilities: Object.keys(METHODS),
          ...(agentMcpUrl ? { agentMcp: agentMcpUrl } : {}),
          // Whether this pairing holds the hub's pin (yes/no only): without one the LAN is skipped (DEVICES_LINK_TLS).
          pinned: Boolean(normalPin(p.hubPin)),
          ...(DEVICES_LINK_SAYS_WHY_CLOSED && lastClose ? { lastClose } : {}),
        });
      });
      ws.on('message', (data) => {
        lastHeard = now();
        /** @type {*} */
        let m = null;
        try { m = JSON.parse(String(data)); } catch { return; }
        if (!m || typeof m !== 'object') return;
        switch (m.type) {
          case 'welcome': {
            welcomed = true;
            clearTimeout(helloTimer);
            sendNow = send;
            // Tunnels ride this connection now (the hub asks for each again on it).
            tunnels.attach(send, () => ws.bufferedAmount);
            flushAppErrors();
            tellFormFactor();
            hubTakesAgents = m.agents === true;
            hubSaysWhen = m.updateWait === true;
            askTestsEnded();
            const beat = Number(m.heartbeatMs) || DEVICES_HEARTBEAT_MS;
            watchdog = setInterval(() => {
              if (now() - lastHeard <= beat * missed) return;
              closingBecause = `the hub sent nothing for ${Math.round((now() - lastHeard) / SECOND_MS)} s (${missed} heartbeats missed)`;
              log(closingBecause);
              ws.terminate();
            }, beat);
            watchdog.unref?.();
            lastClose = null;
            if (Array.isArray(m.routes)) { named = adoptRoutes(p, m); namedOrdered = m.ordered === true; }
            // How this round's routes went (devices.routes): the ones that failed before this one, and this one.
            tried.set(route.url, { ok: true, reason: null });
            // Each failed route goes with its cause: the hub never saw that dial, so this is how its log learns of it.
            send({ type: 'route-results', results: [...tried].map(([u, t]) => ({ url: u, ok: t.ok, ...(t.reason ? { reason: t.reason } : {}) })) });
            // Each of these reads the pairing and writes it back, so one after another, never at once (else one write
            // undoes another), and after any routes message before it: the machine's id (renamed on the hub), the
            // routes, the ports (a device port that moves, the gateway port), then the pin check.
            keeping = keeping.then(() => keepMachine(p, m.machine)).then(() => keepRoutes(p)).then(() => keepPorts(p, m, route)).then(() => checkPin(p, m.hubCert))
              .catch((e) => log(`could not keep what the hub said: ${errorText(e)}`));
            log(`connected to the hub via ${route.kind}${secure ? ' (TLS, pinned)' : ''} as '${m.machine ?? p.machine}'`);
            origin = routeOrigin(route.url, p);
            setState({ state: 'connected', route: route.kind, machine: String(m.machine ?? p.machine), origin });
            // A route higher in the list (devices.routes; DEVICES_ROUTE_ORDER from an older hub) that answers again takes
            // over: back on the LAN at home. The routes below the one in use are tried too, only to report them (never
            // moved to): Devices says when a fallback would fail (the user 2026-12-12, "1. A": a blocked Tailscale route
            // went unseen while the LAN worked). Each try is reported with its cause, so Devices shows the routes
            // standing by or offline. The move waits while calls or tunnelled connections run over this link (linkBusy).
            let saidWaiting = false;
            better = setInterval(() => {
              void (async () => {
                const list = routesOf({ ...p, routes: named, routesOrdered: namedOrdered });
                const at = list.findIndex((r) => r.url === route.url);
                const ahead = namedOrdered ? list.slice(0, at < 0 ? list.length : at) : list.filter((r) => routeRank(r.kind) < routeRank(route.kind) && r.url !== route.url);
                /** @type {(() => void)|null} */
                let move = null;
                for (const r of ahead) {
                  if (switched || ws.readyState !== ws.OPEN) return;
                  const t = await probeRoute(r.url, p);
                  send({ type: 'route-results', results: [{ url: r.url, ok: t.ok, ...(t.reason ? { reason: t.reason } : {}) }] });
                  if (!t.ok) continue;
                  move = () => {
                    whenIdle = null;
                    if (switched || ws.readyState !== ws.OPEN) return;
                    switched = true;
                    movingTo = r.url;
                    closingBecause = `moving to ${r.kind}, which answers again, from ${route.kind}`;
                    log(`${r.kind} answers again; moving to it from ${route.kind}`);
                    ws.close(CLOSE_NORMAL, closeReason(closingBecause));
                  };
                  if (linkBusy() && !saidWaiting) {
                    saidWaiting = true;
                    log(`${r.kind} answers again; moving to it from ${route.kind} once nothing runs over this link`);
                  }
                  break;
                }
                if (switched || ws.readyState !== ws.OPEN) return;
                // A route found before that no longer answers is not waited for.
                whenIdle = move;
                settled();
                for (const r of list.filter((x) => x.url !== route.url && !ahead.includes(x))) {
                  if (switched || ws.readyState !== ws.OPEN) return;
                  const t = await probeRoute(r.url, p);
                  send({ type: 'route-results', results: [{ url: r.url, ok: t.ok, ...(t.reason ? { reason: t.reason } : {}) }] });
                }
              })();
            }, betterEveryMs);
            better.unref?.();
            return;
          }
          case 'routes':
            if (Array.isArray(m.routes)) {
              named = adoptRoutes(p, m);
              namedOrdered = m.ordered === true;
              keeping = keeping.then(() => keepRoutes(p)).then(() => keepPorts(p, m, null)).catch((e) => log(`could not keep what the hub said: ${errorText(e)}`));
            }
            return;
          case 'update-go':
            if (updateAsked && m.version === updateAsked.version) updateAnswered(true);
            return;
          case 'agent-part':
            if (typeof m.data === 'string') agentCalls.get(Number(m.id))?.onPart?.({ ...(m.status !== undefined ? { status: Number(m.status) || 500, headers: m.headers && typeof m.headers === 'object' ? m.headers : {} } : {}), data: m.data }); // not-a-rule: HTTP status
            return;
          case 'agent-reply': {
            const c = agentCalls.get(Number(m.id));
            if (!c) return;
            agentCalls.delete(Number(m.id));
            c.resolve({ status: Number(m.status) || 500, headers: m.headers && typeof m.headers === 'object' ? m.headers : {}, body: typeof m.body === 'string' ? m.body : '', ...(m.streamed === true ? { streamed: true } : {}) }); // not-a-rule: HTTP status
            settled();
            return;
          }
          case 'reject':
            rejected = String(m.reason ?? 'refused');
            rejectedBy = typeof m.constant === 'string' ? m.constant : null;
            return;
          case 'ping':
            send({ type: 'pong', t: m.t });
            return;
          case 'request':
            if (welcomed) void serve(m, send);
            return;
          case 'mcp':
            if (mcp && mcp.channel === Number(m.channel)) {
              const sent = m.message;
              if (sent?.id !== undefined && sent.method) mcpWaiting.add(sent.id);
              // The hub gave up on it (a time limit): no answer comes.
              if (sent?.method === 'notifications/cancelled') mcpWaiting.delete(sent.params?.requestId);
              void mcp.transport.send(sent).catch((e) => { log(`Studio MCP: ${errorText(e)}`); mcpWaiting.delete(sent?.id); });
              settled();
            }
            return;
          case 'tunnel-data':
          case 'tunnel-end':
          case 'tunnel-pause':
          case 'tunnel-resume':
            if (welcomed && sendNow === send) tunnels.message(m);
            return;
          default:
        }
      });
      ws.on('error', (e) => {
        if (welcomed || rejected) return;
        failure = errorText(e);
        log(`${route.kind} ${route.url}: ${failure}`);
      });
      ws.on('close', (code, why) => {
        clearTimeout(helloTimer);
        // Why it ended, from this side, for the next hello (lastClose) and this app's log.
        if (welcomed) {
          const heard = String(why ?? '').trim();
          const reason = closingBecause ?? (heard ? `the hub closed it: ${heard}` : `the connection was cut (code ${code})`);
          lastClose = { reason: reason.slice(0, LINK_REASON_CHARS), at: new Date(now()).toISOString(), route: route.kind };
          log(`the link via ${route.kind} ended: ${reason}`);
        }
        closingBecause = null;
        whenIdle = null;
        if (watchdog) clearInterval(watchdog);
        if (better) clearInterval(better);
        if (sendNow === send) {
          sendNow = null; hubTakesAgents = false; failAgentCalls(switched ? 'it is moving to a better route' : 'it closed during the call');
          // Every tunnel listener and connection goes with the link.
          tunnels.detach();
        }
        if (socket === ws) { socket = null; origin = null; }
        // The hub's sessions die with the link: stop this StudioMCP, drop pieces in flight.
        void closeMcp();
        uploads.clear();
        reads.clear();
        resolve({ welcomed, rejected, rejectedBy, switched, reason: rejected ?? (welcomed ? 'connection closed' : 'could not connect'), error: welcomed ? null : failure ?? (openedAt ? 'no welcome from the hub in time' : null), lasted: openedAt ? now() - openedAt : 0 });
      });
    });
  }

  /**
   * Whether a route's hub answers at all (any HTTP status will do), and why not; a route that goes over TLS answers
   * when its certificate is the pinned one. The plain one (Tailscale's) is asked with this PC's token, as the link there is
   * opened: that is how the hub sees who uses this PC while the link itself runs over the LAN (src/core/people.js). @param {string} url @param {Pairing} p @returns {Promise<{ok: boolean, reason: string|null}>}
   */
  async function probeRoute(url, p) {
    if (tlsFor(url, p)) {
      try {
        const s = await pinnedConnect({ ...hostPort(secureUrl(url)), pin: p.hubPin ?? null, timeoutMs: probeMs, ...(tlsConnect ? { connect: tlsConnect } : {}) });
        s.destroy();
        return { ok: true, reason: null };
      } catch (e) { return { ok: false, reason: errorText(e) }; }
    }
    // The LAN without a pin is never used (dial), so it never counts as a better route.
    if (DEVICES_LINK_TLS && onLan(url)) return { ok: false, reason: 'skipped: this pairing holds no pin for TLS on the LAN' };
    try {
      await doFetch(url.replace(/^ws/, 'http'), { headers: { authorization: `Bearer ${p.token}` }, signal: AbortSignal.timeout(probeMs) });
      return { ok: true, reason: null };
    } catch (e) {
      // fetch says "fetch failed" and puts the socket's error in its cause.
      const cause = /** @type {*} */ (e)?.cause;
      return { ok: false, reason: errorText(cause instanceof Error ? cause : e) };
    }
  }

  /** One request from the hub, answered. @param {*} m @param {(message: *) => void} send */
  async function serve(m, send) {
    const handler = Object.hasOwn(METHODS, m.method) ? METHODS[m.method] : null;
    if (!handler) { send({ type: 'response', id: m.id, error: { message: `this app has no '${String(m.method)}'; update it` } }); return; }
    serving += 1;
    try {
      // The link it came on (its send) goes along: a StudioMCP open checks that link is still the current one.
      const result = await handler(m.params && typeof m.params === 'object' ? m.params : {}, send);
      send({ type: 'response', id: m.id, result: result ?? null });
    } catch (e) {
      send({ type: 'response', id: m.id, error: { message: errorText(e) } });
    } finally {
      serving -= 1;
      settled();
    }
  }

  /**
   * The hub certificate's pin from its welcome, checked against the pairing's. The pin comes only with pairing: a
   * pairing without one (made before pins) is never given one by the link, and a different one is never taken (the
   * hub's certificate is not the one this machine trusts). Either way LAN sync stays off: pair again.
   * @param {Pairing} p @param {*} given
   */
  async function checkPin(p, given) {
    const pin = normalPin(given?.sha256);
    const kept = normalPin(p.hubPin);
    if (!pin || pin === kept) return;
    log(kept ? "the hub's certificate is not the one this machine was paired with: LAN sync stays off until it is paired again"
      : 'this pairing holds no pin for the hub\'s certificate: LAN sync stays off until it is paired again');
  }

  /**
   * The hub's name for this machine, kept with the pairing when it changed (the machine was renamed on the hub,
   * MACHINES_RENAME_AT_START): the next hello says the new id. @param {Pairing} p @param {*} given
   */
  async function keepMachine(p, given) {
    if (typeof given !== 'string' || !given || given === p.machine) return;
    const before = p.machine;
    p.machine = given;
    try {
      const current = await readPairing();
      if (current && current.token === p.token) await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ ...current, machine: given }));
      log(`the hub renamed this machine '${before}' → '${given}'`);
    } catch (e) { log(`could not keep the hub's new name for this machine: ${errorText(e)}`); }
  }

  /**
   * The routes this app keeps after the hub named them (a welcome or a routes message): mergeRoutes from what it had,
   * so a route it dialled before is never lost because one message left it out (DEVICES_ROUTES_HOLD_UNFOUND). The
   * pairing in hand takes them at once, so the next message is compared with them, not with the routes this
   * connection started with (before, a routes message that put the tailnet back was skipped as "no change").
   * @param {Pairing} p @param {*} m @returns {{kind: string, url: string}[]}
   */
  function adoptRoutes(p, m) {
    const merged = mergeRoutes(p.routes, m.routes, m.routesComplete === true);
    p.routes = merged;
    p.routesOrdered = m.ordered === true;
    return merged;
  }

  /** Keeps the routes the pairing in hand holds (adoptRoutes) for the next start, when the stored pairing differs. @param {Pairing} p */
  async function keepRoutes(p) {
    const routes = p.routes ?? [];
    const ordered = p.routesOrdered === true;
    try {
      const current = await readPairing();
      if (!current || current.token !== p.token) return;
      if (JSON.stringify(current.routes ?? []) === JSON.stringify(routes) && (current.routesOrdered === true) === ordered) return;
      await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ ...current, routes, routesOrdered: ordered }));
      log(`kept the hub's routes: ${routes.map((r) => r.kind).join(', ') || 'none'}`);
    } catch (e) { log(`could not keep the hub's routes: ${errorText(e)}`); }
  }

  /**
   * The hub's ports from a welcome or routes message, kept with the pairing: nextPort, the device port it takes at its
   * next start (devices.port), so the paired address is tried there too; once welcomed there (route: the one dialled)
   * the hub has moved, and the paired address moves with it. agentPort, its gateway port (network.port), goes to
   * onAgentPort each time it is said, so this machine's agents' endpoint follows it.
   * @param {Pairing} p @param {*} m @param {{kind: string, url: string}|null} route
   */
  async function keepPorts(p, m, route) {
    const next = validPort(m?.nextPort) ? m.nextPort : null;
    const gateway = validPort(m?.agentPort) ? m.agentPort : null;
    /** @type {Partial<Pairing>} */
    const change = {};
    if (route && validPort(p.nextPort) && !next && portOf(route.url) === p.nextPort) {
      const moved = withPort(p.hubUrl, p.nextPort);
      if (moved && moved !== p.hubUrl) change.hubUrl = moved;
    }
    if ((validPort(p.nextPort) ? p.nextPort : null) !== next) change.nextPort = next;
    if (gateway && gateway !== p.agentPort) change.agentPort = gateway;
    if (gateway) { try { onAgentPort(gateway); } catch (e) { log(`the agents' endpoint: ${errorText(e)}`); } }
    if (!Object.keys(change).length) return;
    Object.assign(p, change);
    try {
      const current = await readPairing();
      if (current && current.token === p.token) await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ ...current, ...change }));
      if (change.hubUrl) log(`the hub moved to ${change.hubUrl}`);
      else if (change.nextPort) log(`the hub moves its device port to ${change.nextPort} at its next start`);
    } catch (e) { log(`could not keep the hub's ports: ${errorText(e)}`); }
  }

  // ------------------------------------------------------------ staying connected

  /** This round's tries of the routes (url → answered, and why not), reported to the hub once one is up (route-results). @type {Map<string, {ok: boolean, reason: string|null}>} */
  const tried = new Map();

  /** A wait that stop() and pair() cut short. @param {number} ms */
  const pause = (ms) => new Promise((resolve) => {
    const timer = setTimeout(() => { wake = null; resolve(undefined); }, ms);
    timer.unref?.();
    wake = () => { clearTimeout(timer); wake = null; resolve(undefined); };
  });

  async function loop() {
    let backoff = reconnectMinMs;
    while (!stopped) {
      /** @type {Pairing|null} */
      let p = null;
      try { p = await readPairing(); } catch (e) { log(`the secret store: ${errorText(e)}`); }
      if (!p) {
        setState({ state: 'unpaired' });
        await pause(refusedPauseMs);
        continue;
      }
      /** @type {{welcomed: boolean, rejected: string|null, rejectedBy?: string|null, switched: boolean, reason: string, error?: string|null, lasted: number}|null} */
      let outcome = null;
      let at = '';
      tried.clear();
      // The list's order (a higher route the check just found answering first): the first route that works carries the link.
      const first = movingTo;
      movingTo = null;
      for (const route of dialOrder(routesOf(p), first)) {
        if (stopped) return;
        setState({ state: 'connecting', route: route.kind, machine: p.machine });
        hubPin = normalPin(p.hubPin);
        at = route.url;
        outcome = await dial(route, p);
        if (outcome.welcomed || outcome.rejected) break;
        tried.set(route.url, { ok: false, reason: outcome.error ?? null });
      }
      if (stopped) return;
      if (outcome?.rejected) {
        log(`the hub refused this machine: ${outcome.rejected}`);
        setState({ state: 'refused', reason: outcome.rejected, ...(outcome.rejectedBy ? { constant: outcome.rejectedBy } : {}), machine: p.machine, origin: routeOrigin(at, p) });
        await pause(refusedPauseMs);
        continue;
      }
      // Moving to a better route: at once, from the top.
      if (outcome?.switched) { backoff = reconnectMinMs; continue; }
      // A connection that lasted starts the gaps over.
      if (outcome?.welcomed && outcome.lasted >= reconnectMaxMs) backoff = reconnectMinMs;
      setState({ state: 'disconnected', reason: outcome?.reason ?? 'no route answered', machine: p.machine });
      // No route answered in this round, so no hub is there to say when. (A link that dropped is dialled again first.)
      if (!outcome?.welcomed) updateAnswered(true);
      await pause(backoff);
      backoff = doubled(backoff, reconnectMaxMs);
    }
  }

  return {
    pair, forget, agent,
    /** The encrypted LAN sync forwards open here (rojoForward.js), for the app's status and tests. */
    rojoForwards: () => forwards.list(),
    /** The tunnels over the link here (tunnels.js): the ports listened on and the connections open, for status and tests. */
    tunnels: () => ({ listening: tunnels.listening(), connections: tunnels.connections }),
    /** Whether this machine keeps the hub certificate's pin (never needed by a view beyond yes/no). */
    get pinned() { return Boolean(hubPin); },
    /** The agent endpoint's address on this machine (agentMcp.js), told to the hub from the next hello on. @param {string|null} url */
    setAgentMcpUrl(url) { agentMcpUrl = url; },
    /** @returns {string|null} */
    get agentMcpUrl() { return agentMcpUrl; },
    /** Keeps this machine connected to its hub until stop(). */
    start() {
      if (!stopped) return;
      stopped = false;
      running = loop().catch((e) => { log(`the device link stopped: ${errorText(e)}`); });
    },
    /**
     * Disconnects and stops trying. why: what stops it ('the app is quitting (by the tray menu)'), told to the hub
     * first (a bye message, sent only when nothing is waiting to go out, so a stuck link never holds the quit up),
     * so its log says why this app left. @param {string} [why]
     */
    async stop(why) {
      stopped = true;
      updateAnswered(false);
      wake?.();
      const ws = socket;
      if (ws && why && DEVICES_LINK_SAYS_WHY_CLOSED) {
        closingBecause = why;
        if (ws.readyState === ws.OPEN && ws.bufferedAmount === 0) {
          await new Promise((resolve) => {
            ws.once('close', resolve);
            try { ws.send(JSON.stringify({ type: 'bye', reason: String(why).slice(0, LINK_REASON_CHARS) }), resolve); } catch { resolve(undefined); }
          });
        }
      }
      try { ws?.terminate(); } catch { /* gone */ }
      failAgentCalls('the app stopped its link');
      tunnels.detach();
      await closeMcp();
      await forwards.close();
      await running;
      running = null;
      setState({ state: 'stopped' });
    },
    /**
     * An error the app hit, for the hub's Activity (APP_ERRORS_TO_ACTIVITY): sent now, or kept (the newest
     * APP_ERRORS_QUEUED_MAX) until the link is back. serious: the user has to know (PROBLEMS_SERIOUS).
     * @param {string} text @param {{kind: string, id: string, detail?: string}} [serious]
     */
    reportError(text, serious) {
      appErrors.push({ text: String(text).slice(0, APP_ERROR_ACTIVITY_CHARS), ...(serious ? { serious } : {}) });
      if (appErrors.length > APP_ERRORS_QUEUED_MAX) appErrors.splice(0, appErrors.length - APP_ERRORS_QUEUED_MAX);
      flushAppErrors();
    },
    /**
     * Asks when nothing is being tested on this machine, for an update that is ready (DEVICES_UPDATES_WAIT_FOR_TESTS):
     * the hub knows its turns, copies and runs, and sends new ones elsewhere meanwhile. done is true once that is so, or
     * once no hub can say (it refuses this app, no route answers, it is too old to know); false when asked for another
     * version, withdrawn (updateOff) or stopped. No time limit. waits: the hub was asked, so it may take a while.
     * @param {string} version @returns {{waits: boolean, done: Promise<boolean>}}
     */
    testsEnded(version) {
      updateAnswered(false);
      if (stopped || state.state === 'refused' || state.state === 'unpaired') return { waits: false, done: Promise.resolve(!stopped) };
      const done = new Promise((resolve) => { updateAsked = { version, done: resolve }; });
      // Between links it is asked on the next one, or goes on when none comes.
      if (state.state === 'connected') askTestsEnded();
      return { waits: updateAsked !== null, done };
    },
    /** The update no longer waits (another version is offered, or it could not install): this machine takes test copies again. */
    updateOff() {
      updateAnswered(false);
      if (hubSaysWhen) sendNow?.({ type: 'update-ready', version: null });
    },
    /** Drops the current connection (the loop dials again): tests, and the app's Reconnect. */
    reconnect() { try { socket?.terminate(); } catch { /* gone */ } },
    /** @returns {LinkState} */
    get state() { return state; },
    /**
     * The hub's http(s) origin on the route the link is on now (routes.js routeOrigin: https on the LAN when pinned),
     * or null while it is not connected: the app's window and requests follow it instead of probing on their own.
     */
    hubOrigin() { return state.state === 'connected' ? origin : null; },
    /** Whether a pairing is kept (never the token). */
    async paired() { const p = await readPairing(); return p ? { hubUrl: p.hubUrl, machine: p.machine } : null; },
    /** The hub's gateway port as its last welcome said (agentPort), or null: where this machine's agents' endpoint opens at start. */
    async savedAgentPort() {
      try { const p = await readPairing(); return validPort(p?.agentPort) ? p.agentPort : null; } catch { return null; }
    },
  };
}

/** @typedef {ReturnType<typeof createDeviceClient>} DeviceClient */
