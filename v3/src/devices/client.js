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
// A dropped link is dialled again after DEVICES_CLIENT_RECONNECT_MIN_MS,
// doubling to DEVICES_CLIENT_RECONNECT_MAX_MS; a refusal (unpaired, wrong
// protocol) waits DEVICES_CLIENT_REFUSED_PAUSE_MS. Routes are tried in
// DEVICES_ROUTE_ORDER: the ones the hub's welcome named, then the address it
// was paired with. The hub silent for DEVICES_MISSED_HEARTBEATS beats ends the
// connection. Nothing here logs the token.
// v2: client/rag-client.mjs (runSocket, dial, session, METHODS), electron/main.cjs (device mode).
import os from 'node:os';
import crypto from 'node:crypto';
import WebSocket from 'ws';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { studioMcpTransport, errorText } from '../machines/backend.js';
import { fill } from '../core/text.js';
import {
  DEVICES_CLIENT_CONNECT_TIMEOUT_MS, DEVICES_CLIENT_PAIRING_SECRET_NAME, DEVICES_CLIENT_RECONNECT_MAX_MS, DEVICES_CLIENT_RECONNECT_MIN_MS,
  DEVICES_CLIENT_REFUSED_PAUSE_MS, DEVICES_HEARTBEAT_MS, DEVICES_HELLO_TIMEOUT_MS, DEVICES_LINK_CHUNK_BYTES, DEVICES_LINK_PATH, DEVICES_MAX_MESSAGE_MB,
  DEVICES_MAX_MESSAGE_MB_TEXT, DEVICES_MISSED_HEARTBEATS, DEVICES_PROTOCOL_VERSION, DEVICES_ROUTE_ORDER, DEVICES_SHARE_SYSTEM_INFO,
} from '../constants/devices.js';

/**
 * @typedef {import('../secrets/index.js').SecretStore} SecretStore
 * @typedef {import('../machines/placeHost.js').PlaceHost} PlaceHost
 * @typedef {import('../machines/backend.js').Transport} Transport
 * @typedef {{hubUrl: string, machine: string, token: string, routes?: {kind: string, url: string}[]}} Pairing
 * @typedef {{state: 'unpaired'|'connecting'|'connected'|'disconnected'|'refused'|'stopped', route?: string, reason?: string, machine?: string}} LinkState
 * @typedef {{reconnectMinMs?: number, reconnectMaxMs?: number, refusedPauseMs?: number, connectTimeoutMs?: number, missedHeartbeats?: number}} ClientTiming
 *   tests pass shorter times; the app uses the constants
 */

const MB = 1024 * 1024; // not-a-rule: bytes per MB
const UNAUTHORIZED = 401; // not-a-rule: HTTP status
const FORBIDDEN = 403; // not-a-rule: HTTP status
const ID_BYTES = 8; // not-a-rule: width of a transfer id

/** The hub's http(s) base from what the person typed or the hub showed. @param {string} url */
export function hubBase(url) {
  const u = new URL(/^[a-z]+:\/\//i.test(String(url).trim()) ? String(url).trim() : `http://${String(url).trim()}`);
  const protocol = u.protocol === 'wss:' || u.protocol === 'https:' ? 'https:' : 'http:';
  return `${protocol}//${u.host}`;
}
/** The link's ws(s) URL on a hub base. @param {string} base */
const linkUrl = (base) => `${base.replace(/^http/, 'ws')}${DEVICES_LINK_PATH}`;

/**
 * @param {{
 *   secrets: SecretStore,
 *   studioMcp: Transport,
 *   placeHost?: PlaceHost|null,
 *   version?: string,
 *   hostname?: string,
 *   platform?: string,
 *   timing?: ClientTiming,
 *   log?: (line: string) => void,
 *   onState?: (s: LinkState) => void,
 *   fetch?: typeof fetch,
 *   now?: () => number,
 * }} o
 *   studioMcp: how this machine's StudioMCP starts ({command, args, env}); placeHost: this machine's own place host
 *   (createPlaceHost with remote: false and the app's process runner; tests: FakePlaceHost)
 */
export function createDeviceClient({
  secrets, studioMcp, placeHost = null, version = '', hostname = os.hostname(), platform = process.platform,
  timing = {}, log = () => {}, onState = () => {}, fetch: doFetch = fetch, now = Date.now,
}) {
  const reconnectMinMs = timing.reconnectMinMs ?? DEVICES_CLIENT_RECONNECT_MIN_MS;
  const reconnectMaxMs = timing.reconnectMaxMs ?? DEVICES_CLIENT_RECONNECT_MAX_MS;
  const refusedPauseMs = timing.refusedPauseMs ?? DEVICES_CLIENT_REFUSED_PAUSE_MS;
  const connectTimeoutMs = timing.connectTimeoutMs ?? DEVICES_CLIENT_CONNECT_TIMEOUT_MS;
  const missed = timing.missedHeartbeats ?? DEVICES_MISSED_HEARTBEATS;
  const maxBytes = DEVICES_MAX_MESSAGE_MB * MB;

  /** @type {LinkState} */
  let state = { state: 'unpaired' };
  let stopped = true;
  /** @type {WebSocket|null} */
  let socket = null;
  /** @type {(() => void)|null} */
  let wake = null;
  /** @type {Promise<void>|null} */
  let running = null;

  /** @param {LinkState} s */
  function setState(s) {
    state = s;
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
    const res = await doFetch(`${base}/api/pair`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: String(code ?? ''), hostname, os: platform }),
      signal: AbortSignal.timeout(connectTimeoutMs),
    });
    /** @type {*} */
    let body = {};
    try { body = await res.json(); } catch { /* not JSON */ }
    if (!res.ok || typeof body?.token !== 'string') throw Object.assign(new Error(String(body?.error ?? `pairing failed (HTTP ${res.status})`)), { status: res.status, reason: body?.reason ?? null });
    await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ hubUrl: base, machine: String(body.machine), token: body.token, routes: [] }));
    log(`paired with ${base} as '${body.machine}'`);
    wake?.();
    return { machine: String(body.machine), label: String(body.label ?? ''), os: String(body.os ?? '') };
  }

  /** Forgets the pairing here (the hub unpairs on its side). */
  async function forget() {
    await secrets.delete(DEVICES_CLIENT_PAIRING_SECRET_NAME);
    try { socket?.close(); } catch { /* gone */ }
  }

  /** The routes to try, best first: the hub's (DEVICES_ROUTE_ORDER), then the paired address. @param {Pairing} p */
  function routesOf(p) {
    const order = (/** @type {string} */ kind) => { const i = DEVICES_ROUTE_ORDER.indexOf(kind); return i < 0 ? DEVICES_ROUTE_ORDER.length : i; };
    const given = (p.routes ?? []).filter((r) => r && /^wss?:\/\//.test(String(r.url)));
    const all = [...given, { kind: 'manual', url: linkUrl(p.hubUrl) }].sort((a, b) => order(a.kind) - order(b.kind));
    return all.filter((r, i) => all.findIndex((x) => x.url === r.url) === i);
  }

  // ------------------------------------------------------------ what the hub may ask

  /** @type {{channel: number, transport: import('@modelcontextprotocol/sdk/client/stdio.js').StdioClientTransport, closing: boolean}|null} */
  let mcp = null;
  /** @type {Map<string, Buffer[]>} place files arriving in pieces */
  const uploads = new Map();
  /** @type {Map<string, Buffer>} captures leaving in pieces */
  const reads = new Map();
  /** @type {((message: *) => void)|null} sends on the current connection */
  let sendNow = null;

  const host = () => {
    if (!placeHost) throw new Error('this app has no place host');
    return placeHost;
  };

  async function closeMcp() {
    const m = mcp;
    mcp = null;
    if (!m) return;
    m.closing = true;
    await m.transport.close().catch(() => {});
  }

  /** Starts this machine's StudioMCP for the hub's session `channel`. @param {number} channel */
  async function openMcp(channel) {
    await closeMcp();
    const transport = studioMcpTransport(studioMcp);
    const entry = { channel, transport, closing: false };
    mcp = entry;
    transport.onmessage = (message) => { sendNow?.({ type: 'mcp', channel, message }); };
    transport.onerror = (e) => { log(`Studio MCP: ${errorText(e)}`); };
    transport.onclose = () => {
      if (mcp === entry) mcp = null;
      if (!entry.closing) sendNow?.({ type: 'mcp-closed', channel, reason: 'the Studio MCP server process ended' });
    };
    const stderr = transport.stderr;
    if (stderr) {
      stderr.setEncoding('utf8');
      stderr.on('data', (chunk) => { for (const line of String(chunk).split(/\r?\n/).filter(Boolean)) log(`Studio MCP: ${line}`); });
    }
    try { await transport.start(); } catch (e) {
      if (mcp === entry) mcp = null;
      entry.closing = true;
      throw e;
    }
    return {};
  }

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

  /** @type {Record<string, (params: *) => Promise<*>|*>} */
  const METHODS = {
    ping: () => ({ pong: true, at: now() }),
    info: () => systemInfo(),
    'mcp.open': (p) => openMcp(int(p.channel)),
    'mcp.close': async (p) => { if (mcp && mcp.channel === int(p.channel)) await closeMcp(); return {}; },
    'host.listStudioProcesses': () => host().listStudioProcesses(),
    'host.fileExists': (p) => host().fileExists(String(p.file ?? '')),
    'host.launch': (p) => host().launch(p.spec ?? {}, { background: p.background === true }),
    'host.stopStudio': async (p) => { await host().stopStudio(p.pid, { file: p.file ?? null }); return {}; },
    'host.scanSignIn': () => host().scanSignIn(),
    'host.writePlaceChunk': (p) => {
      const id = String(p.upload ?? '');
      const parts = uploads.get(id) ?? [];
      if (int(p.index) !== parts.length) throw new Error(`place piece ${p.index} came out of order`);
      parts.push(Buffer.from(String(p.data ?? ''), 'base64'));
      uploads.set(id, parts);
      return {};
    },
    'host.writePlace': async (p) => {
      const id = String(p.upload ?? '');
      const parts = uploads.get(id) ?? [];
      uploads.delete(id);
      const bytes = Buffer.concat(parts);
      if (parts.length !== int(p.pieces) || bytes.length !== int(p.size)) throw new Error(`the place arrived with ${bytes.length} bytes in ${parts.length} pieces, not ${p.size} in ${p.pieces}`);
      return host().writePlace(String(p.name ?? ''), bytes);
    },
    'host.readCapture': async (p) => {
      const read = host().readCapture;
      if (!read) throw new Error('this place host cannot read capture files');
      const bytes = await read(p.relative);
      const id = crypto.randomBytes(ID_BYTES).toString('hex');
      reads.set(id, bytes);
      return { id, size: bytes.length, pieces: Math.ceil(bytes.length / DEVICES_LINK_CHUNK_BYTES) };
    },
    'host.readChunk': (p) => {
      const id = String(p.id ?? '');
      const bytes = reads.get(id);
      if (!bytes) throw new Error('no such capture read');
      const index = int(p.index);
      const piece = bytes.subarray(index * DEVICES_LINK_CHUNK_BYTES, (index + 1) * DEVICES_LINK_CHUNK_BYTES);
      if ((index + 1) * DEVICES_LINK_CHUNK_BYTES >= bytes.length) reads.delete(id);
      return { data: piece.toString('base64') };
    },
  };

  // ------------------------------------------------------------ one connection

  /**
   * Sends on a socket; a message over DEVICES_MAX_MESSAGE_MB is not sent: a
   * reply becomes an error saying so, so one huge answer fails one call, not the link.
   * @param {WebSocket} ws @param {*} message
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
      else return;
    }
    if (ws.readyState === ws.OPEN) ws.send(text);
  }

  /**
   * One connection on one route, until it closes.
   * @param {{kind: string, url: string}} route @param {Pairing} p
   * @returns {Promise<{welcomed: boolean, rejected: string|null, reason: string, lasted: number}>}
   */
  function dial(route, p) {
    return new Promise((resolve) => {
      let welcomed = false;
      /** @type {string|null} */
      let rejected = null;
      let openedAt = 0;
      let lastHeard = now();
      /** @type {NodeJS.Timeout|null} */
      let watchdog = null;
      const ws = new WebSocket(route.url, { headers: { authorization: `Bearer ${p.token}` }, maxPayload: maxBytes, handshakeTimeout: connectTimeoutMs });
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
          else log(`${route.kind} ${route.url}: ${line}`);
          ws.terminate();
        });
      });
      ws.on('open', () => {
        openedAt = now();
        send({
          type: 'hello', protocol: DEVICES_PROTOCOL_VERSION, machine: p.machine, hostname, os: platform,
          client: { version, platform, arch: process.arch }, capabilities: Object.keys(METHODS),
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
            const beat = Number(m.heartbeatMs) || DEVICES_HEARTBEAT_MS;
            watchdog = setInterval(() => { if (now() - lastHeard > beat * missed) { log('the hub stopped answering'); ws.terminate(); } }, beat);
            watchdog.unref?.();
            void keepRoutes(p, m.routes);
            log(`connected to the hub via ${route.kind} as '${m.machine ?? p.machine}'`);
            setState({ state: 'connected', route: route.kind, machine: String(m.machine ?? p.machine) });
            return;
          }
          case 'reject':
            rejected = String(m.reason ?? 'refused');
            return;
          case 'ping':
            send({ type: 'pong', t: m.t });
            return;
          case 'request':
            if (welcomed) void serve(m, send);
            return;
          case 'mcp':
            if (mcp && mcp.channel === Number(m.channel)) void mcp.transport.send(m.message).catch((e) => log(`Studio MCP: ${errorText(e)}`));
            return;
          default:
        }
      });
      ws.on('error', (e) => { if (!welcomed && !rejected) log(`${route.kind} ${route.url}: ${errorText(e)}`); });
      ws.on('close', () => {
        clearTimeout(helloTimer);
        if (watchdog) clearInterval(watchdog);
        if (sendNow === send) sendNow = null;
        if (socket === ws) socket = null;
        // The hub's sessions die with the link: stop this StudioMCP, drop pieces in flight.
        void closeMcp();
        uploads.clear();
        reads.clear();
        resolve({ welcomed, rejected, reason: rejected ?? (welcomed ? 'connection closed' : 'could not connect'), lasted: openedAt ? now() - openedAt : 0 });
      });
    });
  }

  /** One request from the hub, answered. @param {*} m @param {(message: *) => void} send */
  async function serve(m, send) {
    const handler = Object.hasOwn(METHODS, m.method) ? METHODS[m.method] : null;
    if (!handler) { send({ type: 'response', id: m.id, error: { message: `this app has no '${String(m.method)}'; update it` } }); return; }
    try {
      const result = await handler(m.params && typeof m.params === 'object' ? m.params : {});
      send({ type: 'response', id: m.id, result: result ?? null });
    } catch (e) {
      send({ type: 'response', id: m.id, error: { message: errorText(e) } });
    }
  }

  /** Keeps the routes the hub named for the next time. @param {Pairing} p @param {*} routes */
  async function keepRoutes(p, routes) {
    if (!Array.isArray(routes)) return;
    const clean = routes.filter((r) => r && typeof r.url === 'string' && /^wss?:\/\//.test(r.url)).map((r) => ({ kind: String(r.kind ?? 'manual'), url: r.url }));
    if (JSON.stringify(clean) === JSON.stringify(p.routes ?? [])) return;
    try {
      const current = await readPairing();
      if (current && current.token === p.token) await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ ...current, routes: clean }));
    } catch (e) { log(`could not keep the hub's routes: ${errorText(e)}`); }
  }

  // ------------------------------------------------------------ staying connected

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
      /** @type {{welcomed: boolean, rejected: string|null, reason: string, lasted: number}|null} */
      let outcome = null;
      for (const route of routesOf(p)) {
        if (stopped) return;
        setState({ state: 'connecting', route: route.kind, machine: p.machine });
        outcome = await dial(route, p);
        if (outcome.welcomed || outcome.rejected) break;
      }
      if (stopped) return;
      if (outcome?.rejected) {
        log(`the hub refused this machine: ${outcome.rejected}`);
        setState({ state: 'refused', reason: outcome.rejected, machine: p.machine });
        await pause(refusedPauseMs);
        continue;
      }
      // A connection that lasted starts the gaps over.
      if (outcome?.welcomed && outcome.lasted >= reconnectMaxMs) backoff = reconnectMinMs;
      setState({ state: 'disconnected', reason: outcome?.reason ?? 'no route answered', machine: p.machine });
      await pause(backoff);
      backoff = Math.min(backoff * 2, reconnectMaxMs);
    }
  }

  return {
    pair, forget,
    /** Keeps this machine connected to its hub until stop(). */
    start() {
      if (!stopped) return;
      stopped = false;
      running = loop().catch((e) => { log(`the device link stopped: ${errorText(e)}`); });
    },
    /** Disconnects and stops trying. */
    async stop() {
      stopped = true;
      wake?.();
      try { socket?.terminate(); } catch { /* gone */ }
      await closeMcp();
      await running;
      running = null;
      setState({ state: 'stopped' });
    },
    /** Drops the current connection (the loop dials again): tests, and the app's Reconnect. */
    reconnect() { try { socket?.terminate(); } catch { /* gone */ } },
    /** @returns {LinkState} */
    get state() { return state; },
    /** Whether a pairing is kept (never the token). */
    async paired() { const p = await readPairing(); return p ? { hubUrl: p.hubUrl, machine: p.machine } : null; },
  };
}

/** @typedef {ReturnType<typeof createDeviceClient>} DeviceClient */
