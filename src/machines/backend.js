// @ts-check
// One connection per machine to its Studio MCP server: over stdio to the hub's
// own StudioMCP command, or, for any other machine (paired by code), over its
// gateway app's device link (deviceLink.js tunnels the same MCP messages to the
// StudioMCP the app runs). The connection
// reconnects forever with a doubling backoff, lists the machine's tools
// leniently (Studio builds have shipped malformed schemas), caches that list
// on disk so a down machine's tools stay listed, and can be pinged without
// reaching any Studio. Every number here comes from a rule.
// v2: server.js addRuntime/connect/markDown/stop/restart/backendAnswers/callOnBackend.
import { killProcessTree } from '../core/processes.js';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ErrorCode, McpError, ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { DATA_LOGS_BACKEND_STDERR } from '../constants/data.js';
import {
  HEALTH_CONNECT_TIMEOUT_MS, HEALTH_END_CALLS_ON_STUDIO_DISCONNECT, HEALTH_END_CALLS_ON_STUDIO_DISCONNECT_TEXT, HEALTH_PING_TIMEOUT_MS,
  HEALTH_STUDIO_MCP_END_WAIT_MS, HEALTH_PING_AGAIN_BEFORE_RESTART, HEALTH_PING_AGAIN_BEFORE_RESTART_TEXT, HEALTH_NO_RESTART_WHILE_APP_SILENT, HEALTH_NO_RESTART_WHILE_APP_SILENT_TEXT, HEALTH_STUDIO_DISCONNECT_PATTERNS, HEALTH_RECONNECT_INITIAL_MS, HEALTH_RECONNECT_MAX_MS, HEALTH_STOP_CLOSE_TIMEOUT_MS, HEALTH_TOOLS_LIST_TIMEOUT_MS,
} from '../constants/health.js';
import { MACHINES_DEVICE_LINK_WAITING_MESSAGE, MACHINES_EMPTY_TOOLS_RELIST_MS, MACHINES_LENIENT_TOOL_SCHEMAS, MACHINES_LINK_DOWN_WORDS, MACHINES_LENIENT_TOOL_SCHEMAS_STRIP_KEYS } from '../constants/machines.js';
import { fill, errorText } from '../core/text.js';
import { TOOLS_LEGACY_HIDDEN } from '../constants/tools.js';
import { createStudioMcpResolver } from './studioMcpPath.js';
import { createLineKeeper } from './linkSnapshot.js';
import { doubled } from '../core/backoff.js';

/**
 * @typedef {import('../rules/registry.js').Registry} Registry
 * @typedef {import('../core/activity.js').Activity} Activity
 * @typedef {{kind: 'local'|'device', command: string, args?: string[], env?: Record<string, string>}} Transport
 *   device: a machine paired by code, reached through its gateway app (machines/pairing.js)
 * @typedef {{id: string, label?: string, enabled?: boolean, os?: 'windows'|'mac', formerIds?: {id: string, until: string}[], transport: Transport}} Machine
 * @typedef {import('@modelcontextprotocol/sdk/shared/transport.js').Transport & {pid?: number|null, closeReason?: string, onstderr?: (line: string) => void}} Link
 * @typedef {{transport: (machine: string) => Link|null, call?: (machine: string, method: string, params?: *, o?: {timeoutMs?: number}) => Promise<*>}} DeviceLinks
 *   the device link (deviceLink.js): a machine's MCP tunnel, or null while its app is not connected; call: one request to its app
 *   os: what the machine said it runs when it was added (pairing); the machines.os rule still wins
 * @typedef {{name: string, description?: string, inputSchema?: *, _meta?: Record<string, *>, [k: string]: *}} Tool
 * @typedef {'disabled'|'down'|'connecting'|'connected'} State
 */

export { errorText };
/** The SDK words its own timeout "MCP error -32001: Request timed out". @param {unknown} e */
export const isTimeout = (e) => (e instanceof McpError && e.code === ErrorCode.RequestTimeout) || /timed?\s*out|timeout/i.test(errorText(e));
/** The server answered with a JSON-RPC error: it is alive, nothing to restart. @param {unknown} e */
export const isServerError = (e) => e instanceof McpError && e.code !== ErrorCode.ConnectionClosed && e.code !== ErrorCode.RequestTimeout;

/** The link broke while a call was on its way: it may have run, so it is never sent again. @param {unknown} e */
export const linkBroke = (e) => e instanceof McpError && e.code === ErrorCode.ConnectionClosed;
/** The SDK refused to send on a link that was already gone: the call certainly never left the hub. @param {unknown} e */
export const neverSent = (e) => e instanceof Error && !(e instanceof McpError) && e.message === 'Not connected';

/** Ends a process and every process it started; never throws (src/core/processes.js). */
export { killProcessTree };

/** The machine could not be reached, so nothing was sent. */
export class NotConnected extends Error {
  /** @param {string} message */
  constructor(message) { super(message); this.name = 'NotConnected'; }
}

/** The Studio a call was waiting on dropped its connection to Studio MCP (HEALTH_END_CALLS_ON_STUDIO_DISCONNECT): its answer can't come. */
export class StudioDisconnected extends Error {
  /** @param {string} message @param {string} studioId */
  constructor(message, studioId) { super(message); this.name = 'StudioDisconnected'; this.studioId = studioId; }
}

const SECOND_MS = 1000; // not-a-rule: milliseconds in a second

/**
 * A stdio link whose close() leaves nothing it started running: the SDK's own kills only the process it started, which
 * on Windows is the cmd.exe around StudioMCP.exe (HEALTH_STUDIO_MCP_END_WAIT_MS). Before it starts its server, the ones
 * left over from an earlier app are ended (leftoverStudioMcp.js).
 */
class StudioMcpTransport extends StdioClientTransport {
  /** @type {Promise<void>|null} */
  #closing = null;
  #closed = false;

  /** @param {import('@modelcontextprotocol/sdk/client/stdio.js').StdioServerParameters} server @param {{killTree: (pid: number) => Promise<void>, endWaitMs: number, before: (() => Promise<void>)|null}} o */
  constructor(server, { killTree, endWaitMs, before }) {
    super(server);
    this.before = before;
    this.killTree = killTree;
    this.endWaitMs = endWaitMs;
  }

  /** @returns {Promise<void>} */
  async start() {
    await this.before?.();
    // Closed meanwhile: nobody would end a server started now.
    if (this.#closed) throw new Error('the Studio MCP link was closed before its server started');
    await super.start();
  }

  /** @returns {Promise<void>} */
  close() {
    this.#closed = true;
    this.#closing ??= this.#end().finally(() => { this.#closing = null; });
    return this.#closing;
  }

  async #end() {
    /** @type {import('node:child_process').ChildProcess|undefined} the SDK keeps it to itself */
    const child = /** @type {*} */ (this)._process;
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const ended = new Promise((resolve) => { child.once('close', resolve); });
      /** @param {Promise<*>} what @returns {Promise<boolean>} whether it came within endWaitMs */
      const within = async (what) => {
        /** @type {NodeJS.Timeout|undefined} */
        let timer;
        const came = await Promise.race([what.then(() => true), new Promise((resolve) => { timer = setTimeout(() => resolve(false), this.endWaitMs); })]);
        clearTimeout(timer);
        return came;
      };
      try { child.stdin?.end(); } catch { /* already closed */ }
      // The tree goes while its top still runs: once that is gone, nothing says what it started.
      if (!(await within(ended))) await within(this.killTree(child.pid).catch(() => {}));
    }
    await super.close();
  }
}

/**
 * The stdio link to a local Studio MCP command (the hub's own StudioMCP). The
 * device's app (src/devices/client.js) starts its own StudioMCP with this too.
 * @param {Transport} t
 * @param {{killTree?: (pid: number) => Promise<void>, endWaitMs?: number, before?: (() => Promise<void>)|null}} [o]
 *   before: done before the server starts (ending the leftover ones); the rest: tests pass their own
 */
export function studioMcpTransport(t, { killTree = killProcessTree, endWaitMs = HEALTH_STUDIO_MCP_END_WAIT_MS, before = null } = {}) {
  return new StudioMcpTransport({
    command: t.command,
    args: t.args ?? [],
    // StudioMCP (mcp.bat on Windows) needs more than the SDK's reduced default environment.
    env: /** @type {Record<string, string>} */ ({ ...process.env, ...(t.env ?? {}) }),
    stderr: 'pipe',
  }, { killTree, endWaitMs, before });
}

// Accepts anything shaped like a tool list; the tools are cleaned up after.
const LENIENT_TOOLS = z.object({ tools: z.array(z.unknown()) }).passthrough();

/**
 * Removes the given keys at any depth.
 * @param {*} value @param {Set<string>} keys @returns {*}
 */
export function stripKeys(value, keys) {
  if (Array.isArray(value)) return value.map((v) => stripKeys(v, keys));
  if (value && typeof value === 'object') {
    /** @type {Record<string, *>} */
    const out = {};
    for (const [k, v] of Object.entries(value)) if (!keys.has(k)) out[k] = stripKeys(v, keys);
    return out;
  }
  return value;
}

export class Backend {
  /** Transports this backend closed on purpose; their close/error events are ignored. @type {WeakSet<Link>} */
  #retired = new WeakSet();

  /**
   * @param {Machine} machine
   * @param {{rules: Registry, activity: Activity, cacheDir?: string, clientVersion?: string, deviceLink?: DeviceLinks|null, studioMcp?: import('./studioMcpPath.js').StudioMcpResolver|null, endLeftovers?: import('./leftoverStudioMcp.js').EndLeftovers|null, snapshot?: import('./linkLog.js').TakeSnapshot|null}} o
   *   snapshot: keeps what this machine looks like in the Studio link log, when its Studio MCP server crashed and before each restart (linkLog.js)
   *   deviceLink: how a machine paired by code is reached (src/core/gateway.js passes the hub's device link)
   *   studioMcp: which StudioMCP.exe a local machine runs at each connect (studioMcpPath.js, MACHINES_FOLLOW_STUDIO_UPDATES);
   *     default on a Windows hub: the newest Studio version folder, without the registry (gateway.js passes one that reads it
   *     through deps.run); null: always the configured command
   *   endLeftovers: ends the Studio MCP servers left over on this computer before a local machine's link starts its own
   *     (leftoverStudioMcp.js; gateway.js passes it with deps.run)
   * @param {{closeTimeoutMs?: number, killTree?: (pid: number) => Promise<void>}} [timing]
   *   closeTimeoutMs: how long stop() waits for the link to close (HEALTH_STOP_CLOSE_TIMEOUT_MS; tests shorten it);
   *   killTree: what ends the process tree after that (killProcessTree)
   */
  constructor(machine, { rules, activity, cacheDir, clientVersion = '', deviceLink = null, studioMcp, endLeftovers = null, snapshot = null }, { closeTimeoutMs = HEALTH_STOP_CLOSE_TIMEOUT_MS, killTree = killProcessTree } = {}) {
    this.machine = machine;
    this.closeTimeoutMs = closeTimeoutMs;
    this.killTree = killTree;
    this.deviceLink = deviceLink;
    this.endLeftovers = endLeftovers;
    this.snapshot = snapshot;
    /** The last lines of its Studio MCP server, as far as the hub hears them. */
    this.stderrLines = createLineKeeper();
    this.studioMcp = studioMcp !== undefined ? studioMcp : process.platform === 'win32' ? createStudioMcpResolver() : null;
    /** @type {string|null} the StudioMCP command the last connect ran, so a change of path is logged once */
    this.studioMcpCommand = null;
    this.id = machine.id;
    this.rules = rules;
    this.activity = activity;
    this.clientVersion = clientVersion;
    this.cacheDir = cacheDir ?? null;
    this.cachePath = cacheDir ? path.join(cacheDir, `${machine.id}.tools.json`) : null;
    /** @type {Tool[]} */
    this.tools = [];
    /** @type {'none'|'cache'|'live'} */
    this.toolsFrom = 'none';
    if (this.cachePath) {
      try {
        const cached = JSON.parse(fs.readFileSync(this.cachePath, 'utf8'));
        if (Array.isArray(cached)) { this.tools = cached; this.toolsFrom = 'cache'; }
      } catch { /* no cache yet */ }
    }
    /** @type {State} */
    this.state = this.enabled ? 'down' : 'disabled';
    /** @type {Client|null} */
    this.client = null;
    /** @type {Link|null} */
    this.transport = null;
    /** @type {number|null} */
    this.pid = null;
    /** @type {number|null} */
    this.connectedAt = null;
    /** @type {string|null} */
    this.lastError = null;
    /** @type {string|null} the link process's last stderr line, for downReason() */
    this.lastStderr = null;
    /** @type {Map<string, Set<{abort: AbortController, tool: string, startedAt: number}>>} Studio id → its calls in flight (HEALTH_END_CALLS_ON_STUDIO_DISCONNECT) */
    this.pendingByStudio = new Map();
    /** @type {Set<(studioId: string) => void>} */
    this.studioDisconnectListeners = new Set();
    /** @type {NodeJS.Timeout|null} */
    this.reconnectTimer = null;
    /** @type {number|null} next reconnect delay; null = start again from the rule's first delay */
    this.backoff = null;
    this.generation = 0;
    /** @type {Promise<boolean>|null} */
    this.connecting = null;
    this.inFlight = 0;
    this.announcedDown = false;
    /** @type {{at: string, reason: string}|null} */
    this.lastRestart = null;
    /** Whether its Studio MCP was up once since the gateway started (summary's awaited). */
    this.cameUp = false;
    /** How many times restart() ran since the gateway started (gateway_status, as v2's rt.restarts). */
    this.restarts = 0;
    /** Stopped as turned off (stop({disabled: true}): a machine turned off, or the gateway stopping); only start() connects
     * again, so a late call or restart after the gateway stopped never starts a Studio MCP process nobody will stop. */
    this.halted = false;
  }

  get ctx() { return { machine: this.id }; }

  /** Off in the machine definition or by the machines.enabled rule. */
  get enabled() {
    return this.machine.enabled !== false && this.rules.get('machines.enabled', this.ctx) !== false;
  }

  /** Remote exactly when it is reached through its app (MACHINES_REMOTE: 'auto', fixed in code). */
  get remote() {
    return this.machine.transport?.kind === 'device';
  }

  get label() {
    return this.rules.get('machines.label', this.ctx) || this.machine.label || this.id;
  }

  /** Starts connecting if the machine is on. */
  start() {
    this.halted = false;
    if (this.enabled) void this.connect();
  }

  /** @returns {Promise<boolean>} connected */
  connect() {
    if (!this.enabled || this.halted) return Promise.resolve(false);
    if (this.state === 'connected') return Promise.resolve(true);
    if (this.connecting) return this.connecting;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    const generation = ++this.generation;
    this.state = 'connecting';
    this.connecting = (async () => {
      /** @type {Client|null} */
      let client = null;
      /** @type {Link|null} */
      let transport = null;
      // Closes this attempt's process; its close/error events are then ignored.
      const discard = () => {
        if (transport) this.#retired.add(transport);
        return client ? this.#closeWithin(client, transport) : undefined;
      };
      try {
        const t = this.machine.transport;
        /** @type {Link} */
        let link;
        if (t?.kind === 'device') {
          // Through the machine's app, while it is connected (deviceLink.js).
          const tunnel = this.deviceLink?.transport(this.id) ?? null;
          if (!tunnel) throw new Error(fill(MACHINES_DEVICE_LINK_WAITING_MESSAGE, { machine: this.id }));
          link = transport = tunnel;
          // The app passes on the lines of its Studio MCP server that say a Studio's connection dropped.
          link.onstderr = (line) => { if (generation === this.generation) this.noteStderrLine(line); };
        } else {
          if (!t?.command) throw new Error(`machine '${this.id}' has no Studio MCP command`);
          const command = await this.#currentCommand(t.command);
          if (generation !== this.generation || !this.enabled) return false;
          const server = command === t.command ? t : { ...t, command };
          const stdio = studioMcpTransport(server, { before: () => this.#endLeftovers(server) });
          link = transport = stdio;
          const stderr = stdio.stderr;
          if (stderr) {
            stderr.setEncoding('utf8');
            stderr.on('data', (chunk) => {
              const lines = String(chunk).split(/\r?\n/).filter(Boolean);
              if (lines.length && generation === this.generation) this.lastStderr = lines.at(-1) ?? null;
              if (DATA_LOGS_BACKEND_STDERR) for (const line of lines) this.activity.event({ type: 'stderr', machine: this.id, message: line });
              if (generation === this.generation) for (const line of lines) this.noteStderrLine(line);
            });
          }
        }
        client = new Client({ name: `agent-gateway-${this.id}`, version: this.clientVersion });
        link.onerror = (e) => { if (!this.#retired.has(link)) this.markDown(e, generation); };
        link.onclose = () => { if (!this.#retired.has(link)) this.markDown(new Error(link.closeReason ?? 'Studio MCP server process or pipe closed'), generation); };
        await client.connect(link, { timeout: HEALTH_CONNECT_TIMEOUT_MS });
        if (generation !== this.generation || !this.enabled) { await discard(); return false; }
        const tools = await this.#listTools(client);
        if (generation !== this.generation || !this.enabled) { await discard(); return false; }
        this.client = client;
        this.transport = link;
        this.pid = link.pid ?? null;
        this.tools = tools;
        this.toolsFrom = 'live';
        const legacy = this.tools.filter((tool) => TOOLS_LEGACY_HIDDEN.includes(tool.name)).map((tool) => tool.name);
        if (legacy.length) this.activity.event({ type: 'machine', machine: this.id, message: `this Studio MCP build still offers ${legacy.join(', ')}, which the gateway never forwards; update Roblox Studio on this machine` });
        this.#writeCache();
        // "connected" only once the tool list is in, so nothing races it.
        this.state = 'connected';
        this.cameUp = true;
        this.connectedAt = Date.now();
        this.lastError = null;
        this.lastStderr = null;
        this.backoff = null;
        this.announcedDown = false;
        this.activity.event({ type: 'machine', machine: this.id, message: `connected (${this.tools.length} tools)` });
        // Studio MCP lists its tools only once a Studio has connected to it, and says when that changes
        // (tools.listChanged): re-read the list then, and while it is empty (MACHINES_EMPTY_TOOLS_RELIST_MS).
        client.setNotificationHandler(ToolListChangedNotificationSchema, () => { void this.#relistTools(client, generation, 'Studio MCP said its tools changed'); });
        if (!this.tools.length) this.#relistWhileEmpty(client, generation);
        return true;
      } catch (e) {
        const closing = discard(); // retires the link at once; the process may take a moment to end
        this.markDown(e, generation);
        await closing;
        return false;
      } finally {
        if (generation === this.generation) this.connecting = null;
      }
    })();
    return this.connecting;
  }

  /** Ends the Studio MCP servers left over on this computer; Activity says each one and why. @param {Transport} server what the link starts */
  async #endLeftovers(server) {
    await this.endLeftovers?.((line, ended) => {
      const summary = `Machine '${this.id}': ${line}`;
      if (ended.length) this.activity.decide({ constant: 'health.HEALTH_LEFTOVER_STUDIO_MCP_WAIT_MS', action: 'close', machine: this.id, summary, detail: { ended } });
      else this.activity.event({ type: 'machine', machine: this.id, message: line });
    }, server);
  }

  /**
   * The StudioMCP command to start: a local machine's pinned Studio version is
   * swapped for the Studio installed now (MACHINES_FOLLOW_STUDIO_UPDATES), and
   * Activity records it once each time the path changes.
   * v2: server.js connect(), lib/studio-mcp-path.js (local Windows backends only; v2 logged it at every connect).
   * @param {string} configured @returns {Promise<string>}
   */
  async #currentCommand(configured) {
    if (this.remote || !this.studioMcp) return configured;
    const resolved = await this.studioMcp(configured).catch(() => ({ command: configured, changed: false }));
    const command = resolved.command || configured;
    const before = this.studioMcpCommand ?? configured;
    this.studioMcpCommand = command;
    if (command !== before) {
      const folder = (/** @type {string} */ p) => path.win32.basename(path.win32.dirname(p));
      this.activity.decide({
        constant: 'machines.MACHINES_FOLLOW_STUDIO_UPDATES', action: 'other', machine: this.id,
        summary: command === configured
          ? `Machine '${this.id}' runs its configured Studio MCP server again (${folder(command)})`
          : `Machine '${this.id}' runs the current Studio's MCP server (${folder(command)}); its command names ${folder(configured)}, an older Studio version`,
        detail: { command, configured, previous: before },
      });
    }
    return command;
  }

  /**
   * Reads the tool list again on the same link (a Studio connected to Studio MCP after the gateway did); Activity says
   * when the count changes. Nothing happens once the link was replaced or the machine went down.
   * @param {Client} client @param {number} generation @param {string} why @returns {Promise<boolean>} true once it has tools
   */
  async #relistTools(client, generation, why) {
    if (generation !== this.generation || this.client !== client || this.state !== 'connected') return false;
    let tools;
    try { tools = await this.#listTools(client); } catch { return false; }
    if (generation !== this.generation || this.client !== client) return false;
    if (tools.length !== this.tools.length) {
      this.activity.event({ type: 'machine', machine: this.id, message: `tool list now ${tools.length} tools (was ${this.tools.length}): ${why}` });
    }
    this.tools = tools;
    this.#writeCache();
    return tools.length > 0;
  }

  /** Reads the tool list now if it is empty (a test copy just connected there). @returns {Promise<boolean>} true once it has tools */
  async listToolsIfEmpty() {
    if (this.tools.length) return true;
    return this.client ? this.#relistTools(this.client, this.generation, 'a test copy connected') : false;
  }

  /** A link that came up with no tools is asked again every MACHINES_EMPTY_TOOLS_RELIST_MS until it has some. @param {Client} client @param {number} generation */
  #relistWhileEmpty(client, generation) {
    const timer = setTimeout(async () => {
      if (generation !== this.generation || this.client !== client) return;
      if (this.tools.length || await this.#relistTools(client, generation, 'it had none at connect')) return;
      this.#relistWhileEmpty(client, generation);
    }, MACHINES_EMPTY_TOOLS_RELIST_MS);
    timer.unref?.();
  }

  /** @param {Client} client @returns {Promise<Tool[]>} */
  async #listTools(client) {
    const timeout = HEALTH_TOOLS_LIST_TIMEOUT_MS;
    if (!MACHINES_LENIENT_TOOL_SCHEMAS) {
      return /** @type {Tool[]} */ ((await client.listTools({}, { timeout })).tools);
    }
    const result = await client.request({ method: 'tools/list', params: {} }, LENIENT_TOOLS, { timeout });
    const junk = new Set(MACHINES_LENIENT_TOOL_SCHEMAS_STRIP_KEYS);
    return /** @type {Tool[]} */ (result.tools
      .filter((tool) => tool && typeof tool === 'object' && typeof (/** @type {*} */ (tool)).name === 'string')
      .map((tool) => stripKeys(tool, junk)));
  }

  #writeCache() {
    if (!this.cachePath || !this.cacheDir) return;
    try {
      fs.mkdirSync(this.cacheDir, { recursive: true });
      fs.writeFileSync(this.cachePath, JSON.stringify(this.tools, null, 2) + '\n', 'utf8');
    } catch (e) {
      this.activity.event({ type: 'machine', machine: this.id, message: `could not cache the tool list: ${errorText(e)}` });
    }
  }

  /**
   * The link broke or never came up: forget it and schedule a reconnect.
   * @param {unknown} error @param {number} [generation]
   */
  markDown(error, generation = this.generation) {
    if (generation !== this.generation || !this.enabled) return;
    // A link that reported an error may still have a live process: end it.
    if (this.transport) this.#retired.add(this.transport);
    if (this.client) void this.#closeWithin(this.client, this.transport);
    this.client = null; this.transport = null; this.pid = null; this.connectedAt = null;
    this.state = 'down';
    this.lastError = errorText(error);
    if (this.reconnectTimer) return;
    const first = HEALTH_RECONNECT_INITIAL_MS;
    const max = HEALTH_RECONNECT_MAX_MS;
    const delay = Math.min(this.backoff ?? first, max);
    this.backoff = doubled(delay, max);
    if (!this.announcedDown) {
      this.announcedDown = true;
      this.activity.decide({
        constant: 'health.HEALTH_RECONNECT_INITIAL_MS', action: 'retry', machine: this.id,
        summary: `Machine '${this.id}' is down (${this.lastError}); reconnecting in ${delay / 1000} s, then backing off up to ${max / 1000} s`,
        detail: { error: this.lastError, delayMs: delay, maxMs: max },
      });
    }
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; void this.connect(); }, delay);
    this.reconnectTimer.unref?.();
  }

  /** Closes the link; disabled = turned off (no reconnect until started again). @param {{disabled?: boolean}} [o] */
  async stop({ disabled = false } = {}) {
    ++this.generation;
    if (disabled) this.halted = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const client = this.client;
    const link = this.transport;
    if (link) this.#retired.add(link);
    this.client = null; this.transport = null; this.pid = null; this.connectedAt = null; this.connecting = null;
    this.state = disabled || !this.enabled ? 'disabled' : 'down';
    if (client) await this.#closeWithin(client, link);
  }

  /**
   * Closes a client, but never waits longer than the rule allows: after that
   * the link's process tree is killed (HEALTH_STOP_CLOSE_TIMEOUT_MS).
   * @param {Client} client @param {Link|null} link
   */
  async #closeWithin(client, link) {
    const pid = link?.pid ?? null; // read first: the SDK forgets its process as close() starts
    /** @type {NodeJS.Timeout|undefined} */
    let timer;
    const closed = await Promise.race([
      client.close().then(() => true, () => true),
      new Promise((resolve) => { timer = setTimeout(() => resolve(false), this.closeTimeoutMs); }),
    ]);
    clearTimeout(timer);
    if (closed) return;
    this.activity.decide({
      constant: 'health.HEALTH_STOP_CLOSE_TIMEOUT_MS', action: 'close', machine: this.id,
      summary: pid
        ? `Machine '${this.id}': its Studio MCP link did not close within ${this.closeTimeoutMs / 1000} s, so its process ${pid} and the processes it started were killed`
        : `Machine '${this.id}': its link did not close within ${this.closeTimeoutMs / 1000} s; stopped without waiting for it`,
      detail: { pid, timeoutMs: this.closeTimeoutMs },
    });
    if (pid) await this.killTree(pid);
  }

  /** Drops the link and connects again at once. @param {string} reason @returns {Promise<boolean>} */
  async restart(reason) {
    const check = () => {
      if (!this.enabled) throw new Error(`machine '${this.id}' is not enabled`);
      if (this.halted) throw new Error(`machine '${this.id}' is stopped`);
    };
    check();
    if (this.snapshot) {
      // First, while the server it is about still runs.
      const { generation } = this;
      await this.snapshot(this, `restarting: ${reason}`, this.stderrLines.lines()).catch(() => {});
      check();
      // The link was replaced meanwhile (another restart, a reconnect): that one is new already.
      if (generation !== this.generation) return this.connect();
    }
    this.lastRestart = { at: new Date().toISOString(), reason };
    this.restarts += 1;
    this.activity.event({ type: 'machine', machine: this.id, message: `restarting: ${reason}` });
    await this.stop();
    this.backoff = null;
    this.announcedDown = false;
    return this.connect();
  }

  /**
   * Does the MCP server process itself still answer? A ping never reaches a
   * Studio; a JSON-RPC error back (a server without ping) is an answer too.
   * @returns {Promise<boolean>}
   */
  async answersPing() {
    if (this.state !== 'connected' || !this.client) return false;
    try { await this.client.ping({ timeout: HEALTH_PING_TIMEOUT_MS }); return true; }
    catch (e) { return isServerError(e); }
  }

  /**
   * Does this machine's gateway app answer over its link (a machine paired by code)? Always yes for a machine the hub
   * runs itself. The ping is the app's own, never its StudioMCP's. @returns {Promise<boolean>}
   */
  async appAnswers() {
    if (!this.remote) return true;
    const call = this.deviceLink?.call;
    if (!call) return true;
    try { await call(this.id, 'ping', {}, { timeoutMs: HEALTH_PING_TIMEOUT_MS }); return true; } catch { return false; }
  }

  /**
   * After a call on `fullId` timed out: restarts this machine's MCP server only when the server no longer answers a ping
   * (one slow Studio never restarts it) and, for a machine paired by code, its app still does
   * (HEALTH_NO_RESTART_WHILE_APP_SILENT: a silent app means the link or the network is down, which a restart can't
   * fix). It is asked twice before a restart (HEALTH_PING_AGAIN_BEFORE_RESTART). Each restart and each skip is a Decision. The router (agents' calls) and the Studios feature (the gateway's
   * own calls) both end here.
   * @param {string} fullId @param {string} tool
   * @returns {Promise<'answers'|'down'|'app-silent'|'restarted'>}
   */
  async restartIfSilent(fullId, tool) {
    if (await this.answersPing()) return 'answers';
    if (this.state !== 'connected') return 'down'; // already down and reconnecting
    if (HEALTH_NO_RESTART_WHILE_APP_SILENT && !(await this.appAnswers())) {
      const summary = fill(HEALTH_NO_RESTART_WHILE_APP_SILENT_TEXT, { machine: this.id, tool, target: fullId, seconds: HEALTH_PING_TIMEOUT_MS / 1000 });
      this.activity.decide({ constant: 'health.HEALTH_NO_RESTART_WHILE_APP_SILENT', action: 'skip', machine: this.id, studio: fullId, summary, detail: { tool, target: fullId } });
      return 'app-silent';
    }
    if (HEALTH_PING_AGAIN_BEFORE_RESTART && await this.answersPing()) {
      const summary = fill(HEALTH_PING_AGAIN_BEFORE_RESTART_TEXT, { machine: this.id, tool, target: fullId });
      this.activity.decide({ constant: 'health.HEALTH_PING_AGAIN_BEFORE_RESTART', action: 'skip', machine: this.id, studio: fullId, summary, detail: { tool, target: fullId } });
      return 'answers';
    }
    if (this.state !== 'connected') return 'down';
    this.activity.decide({
      constant: 'health.HEALTH_PING_TIMEOUT_MS', action: 'restart', machine: this.id, studio: fullId,
      summary: `Restarting '${this.id}': its MCP server did not answer a ping within ${HEALTH_PING_TIMEOUT_MS / 1000} s after '${tool}' on ${fullId} timed out`,
      detail: { tool, target: fullId },
    });
    await this.restart(`no ping answer after '${tool}' on ${fullId} timed out`).catch(() => {});
    return 'restarted';
  }

  /**
   * One tool call on this machine's MCP server, connecting first if needed.
   * Throws on a timeout, a JSON-RPC error or a broken link; never retries.
   * @param {string} tool @param {Record<string, *>} args @param {number} timeoutMs
   */
  async call(tool, args, timeoutMs) {
    if (this.state !== 'connected') await this.connect().catch(() => false);
    const client = this.client;
    if (!client) throw new NotConnected(this.lastError || `machine '${this.id}' is not connected`);
    this.inFlight++;
    // HEALTH_END_CALLS_ON_STUDIO_DISCONNECT: a call bound to one Studio ends as soon as Studio MCP says that Studio left.
    const studioId = typeof args?.studio_id === 'string' ? args.studio_id : null;
    const pending = studioId && HEALTH_END_CALLS_ON_STUDIO_DISCONNECT ? { abort: new AbortController(), tool, startedAt: Date.now() } : null;
    if (pending && studioId) {
      if (!this.pendingByStudio.has(studioId)) this.pendingByStudio.set(studioId, new Set());
      this.pendingByStudio.get(studioId)?.add(pending);
    }
    try {
      return await client.callTool({ name: tool, arguments: args ?? {} }, undefined, { timeout: timeoutMs, maxTotalTimeout: timeoutMs, ...(pending ? { signal: pending.abort.signal } : {}) });
    } catch (e) {
      // The SDK words an aborted request as a RequestTimeout; the Studio's disconnect is the real reason.
      const reason = pending?.abort.signal.aborted ? pending.abort.signal.reason : null;
      throw reason instanceof StudioDisconnected ? reason : e;
    } finally {
      this.inFlight--;
      if (pending && studioId) {
        const set = this.pendingByStudio.get(studioId);
        set?.delete(pending);
        if (!set?.size) this.pendingByStudio.delete(studioId);
      }
    }
  }

  /**
   * One line of the Studio MCP server's stderr: when it says a Studio's connection dropped
   * (HEALTH_STUDIO_DISCONNECT_PATTERNS), every call waiting on that Studio ends now with StudioDisconnected instead of
   * waiting out its time limit (its answer can no longer come), and the onStudioDisconnected listeners hear of it.
   * When it says the server crashed (HEALTH_STUDIO_MCP_CRASH_PATTERNS), a snapshot of the machine is taken.
   * @param {string} line
   */
  noteStderrLine(line) {
    const crash = this.stderrLines.add(line);
    // The hub's own server: every line is in Activity already (DATA_LOGS_BACKEND_STDERR).
    if (crash && this.remote) this.activity.event({ type: 'stderr', machine: this.id, message: line });
    if (crash === 'crash') void this.snapshot?.(this, `its Studio MCP server crashed: ${line}`, this.stderrLines.lines()).catch(() => {});
    if (!HEALTH_END_CALLS_ON_STUDIO_DISCONNECT) return;
    const studioId = HEALTH_STUDIO_DISCONNECT_PATTERNS.map((p) => p.exec(line)?.[1]).find(Boolean);
    if (!studioId) return;
    const pending = [...(this.pendingByStudio.get(studioId) ?? [])];
    this.pendingByStudio.delete(studioId);
    for (const p of pending) {
      p.abort.abort(new StudioDisconnected(fill(HEALTH_END_CALLS_ON_STUDIO_DISCONNECT_TEXT, {
        target: `${this.id}:${studioId}`, machine: this.id, tool: p.tool, seconds: Math.round((Date.now() - p.startedAt) / SECOND_MS),
      }), studioId));
    }
    if (pending.length) {
      this.activity.event({ type: 'health', machine: this.id, studio: `${this.id}:${studioId}`, message: `ended ${pending.map((p) => `'${p.tool}'`).join(', ')} at once: Studio MCP said this Studio's connection dropped` });
    }
    for (const fn of this.studioDisconnectListeners) { try { fn(studioId); } catch { /* a listener's problem is its own */ } }
  }

  /** Hears every Studio its Studio MCP server says dropped its connection. @param {(studioId: string) => void} fn @returns {() => void} */
  onStudioDisconnected(fn) {
    this.studioDisconnectListeners.add(fn);
    return () => { this.studioDisconnectListeners.delete(fn); };
  }

  /** For status views: never the command, arguments or environment. */
  /**
   * A few words on why the link is down, for Devices (MACHINES_LINK_DOWN_WORDS): "Timed out", or null when the
   * error says nothing known (the full text stays in lastError and Activity).
   * @returns {string|null}
   */
  downReason() {
    if (this.state === 'connected') return null;
    const text = `${this.lastError ?? ''} ${this.lastStderr ?? ''}`;
    const hit = MACHINES_LINK_DOWN_WORDS.find(([pattern]) => new RegExp(pattern, 'i').test(text));
    if (!hit) return null;
    return hit[1].charAt(0).toUpperCase() + hit[1].slice(1);
  }

  summary() {
    return {
      // A paired machine whose app has not come back since the gateway started: the doorway keeps a held call that names it a little longer.
      ...(this.remote && this.enabled && !this.cameUp ? { awaited: true } : {}),
      name: this.id, label: this.label, state: this.state, remote: this.remote, tools: this.tools.length, toolsFrom: this.toolsFrom,
      connectedAt: this.connectedAt ? new Date(this.connectedAt).toISOString() : null, lastError: this.lastError, inFlight: this.inFlight, lastRestart: this.lastRestart, restarts: this.restarts,
    };
  }
}
