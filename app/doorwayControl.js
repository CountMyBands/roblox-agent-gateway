// @ts-check
// The app's side of the doorway (doorway.js): which ports it holds, starting
// it as its own detached process on plain `node`, asking whether it is alive,
// and stopping it when the app really quits.
//
// The doorway outlives the app, so restarting or updating the app never
// refuses an agent. It runs from a copy in the data folder: Windows will not
// let an update replace a running exe, so it must not run from the package
// (and not on the app's own Electron binary either). It is started through
// the injected `spawn` (only app/main.js passes node's real one; tests
// pass a fake), not the place hosts' runner (src/machines/hosts/run.js),
// because it needs a hidden console window, its own log file and a cleaned
// environment, which the runner's detached mode does not give.
//
// Ports (doorwayPorts): the public ports are the gateway port (NETWORK_V3_DEV_PORT
// beside v2, else the network.port rule) and the relay port
// (TRANSFER_RELAY_V3_DEV_PORT beside v2, else TRANSFER_RELAY_PORT); the gateway
// and the relay listen NETWORK_INTERNAL_PORT_OFFSET above them
// (NETWORK_GATEWAY_INTERNAL_PORT / NETWORK_RELAY_INTERNAL_PORT when set).
//
// v2: electron/main.cjs:126-250 (prepareDataRoot's doorway block, findNode,
// doorwayHealth, stopDoorway, ensureDoorway).
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOORWAY_PATH, TOKEN_HEADER } from './doorway.js';
import {
  NETWORK_DOORWAY_ENABLED, NETWORK_DOORWAY_HEADERS_TIMEOUT_MS, NETWORK_DOORWAY_HEALTH_TIMEOUT_MS, NETWORK_DOORWAY_HOLD_MS, NETWORK_DOORWAY_HOLD_MS_TEXT,
  NETWORK_DOORWAY_KEEP_ALIVE_MS, NETWORK_DOORWAY_MAX_BODY_BYTES, NETWORK_DOORWAY_NEVER_REPLAY_CHANGES, NETWORK_DOORWAY_NEVER_REPLAY_CHANGES_TEXT,
  NETWORK_DOORWAY_ORPHAN_CHECK_MS, NETWORK_DOORWAY_ORPHAN_EXIT_MS, NETWORK_DOORWAY_POLL_MS, NETWORK_DOORWAY_RETRY_MS, NETWORK_DOORWAY_START_WAIT_MS,
  NETWORK_DOORWAY_STOP_WAIT_MS, NETWORK_DOORWAY_TOKEN_BYTES, NETWORK_DOORWAY_WARM_MS, NETWORK_DOORWAY_WARM_PROBE_TIMEOUT_MS, NETWORK_GATEWAY_INTERNAL_PORT,
  NETWORK_DOORWAY_UPDATE_HOLD_TEXT, NETWORK_DOORWAY_UPDATE_RETRY_MS, NETWORK_MCP_KEEPALIVE_MS,
  NETWORK_DOORWAY_WATCHDOG_STOPS_SILENT, NETWORK_INTERNAL_PORT_OFFSET, NETWORK_LOCAL_PORTS_GONE_CODES, NETWORK_RELAY_INTERNAL_PORT, NETWORK_V3_DEV_PORT,
} from '../src/constants/network.js';
import { TRANSFER_RELAY_PORT, TRANSFER_RELAY_V3_DEV_PORT } from '../src/constants/transfer.js';
import { besidePort } from '../src/core/beside.js';
import { pidAlive } from '../src/core/processes.js';

/** The doorway's source in this package (copied to <data>/doorway/doorway.mjs to run). */
export const DOORWAY_SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'doorway.js');
const VERSION_CHARS = 12; // not-a-rule: short hash width, as v2
const UNAUTHORIZED = 401; // not-a-rule: HTTP status
const SECOND = 1000; // not-a-rule: ms per second

// The app's own variables that must not reach plain node: Electron's (they
// would make node act as Electron) and a NODE_OPTIONS meant for the app.
const SCRUBBED_ENV = ['ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE', 'NODE_OPTIONS'];
// Where an installed Node lives when it is not on PATH (platform facts).
const NODE_FALLBACKS = { win32: ['C:\\Program Files\\nodejs\\node.exe'], other: ['/usr/local/bin/node', '/opt/homebrew/bin/node', '/usr/bin/node'] };
/** An environment variable that names the node to run the doorway with. */
export const NODE_ENV_VAR = 'AGENT_GATEWAY_NODE';

/**
 * @typedef {{public: number, gateway: number, relay: number, relayUpstream: number}} DoorwayPorts
 * @typedef {{doorway: true, version: string, pid: number, state: string, held: number, inflight: number, routes: {name: string, listenPort: number, upstreamPort: number}[]}} DoorwayHealth
 * @typedef {(command: string, args: string[], options: import('node:child_process').SpawnOptions) => {pid?: number, on: Function, unref: () => void}} Spawn
 */

/**
 * The doorway's ports for a gateway port (the network.port rule, or the dev port beside v2).
 * @param {number} rulePort the network.port rule's value
 * @returns {DoorwayPorts}
 */
export function doorwayPorts(rulePort) {
  const pub = besidePort(NETWORK_V3_DEV_PORT) ?? rulePort;
  const relay = besidePort(TRANSFER_RELAY_V3_DEV_PORT) ?? TRANSFER_RELAY_PORT;
  return {
    public: pub,
    gateway: NETWORK_GATEWAY_INTERNAL_PORT ?? pub + NETWORK_INTERNAL_PORT_OFFSET,
    relay,
    relayUpstream: NETWORK_RELAY_INTERNAL_PORT ?? relay + NETWORK_INTERNAL_PORT_OFFSET,
  };
}

/**
 * The doorway's config (what doorway.json holds, minus the token), every value from src/constants/network.js.
 * @param {DoorwayPorts} ports
 */
export function doorwayConfig(ports) {
  return {
    routes: [
      { name: 'gateway', listenPort: ports.public, upstreamPort: ports.gateway, gated: true },
      { name: 'relay', listenPort: ports.relay, upstreamPort: ports.relayUpstream },
    ],
    holdMs: NETWORK_DOORWAY_HOLD_MS,
    warmMs: NETWORK_DOORWAY_WARM_MS,
    warmProbeTimeoutMs: NETWORK_DOORWAY_WARM_PROBE_TIMEOUT_MS,
    orphanExitMs: NETWORK_DOORWAY_ORPHAN_EXIT_MS,
    orphanCheckMs: NETWORK_DOORWAY_ORPHAN_CHECK_MS,
    maxBodyBytes: NETWORK_DOORWAY_MAX_BODY_BYTES,
    retryMs: NETWORK_DOORWAY_RETRY_MS,
    keepAliveMs: NETWORK_DOORWAY_KEEP_ALIVE_MS,
    headersTimeoutMs: NETWORK_DOORWAY_HEADERS_TIMEOUT_MS,
    updateRetryMs: NETWORK_DOORWAY_UPDATE_RETRY_MS,
    streamKeepAliveMs: NETWORK_MCP_KEEPALIVE_MS,
    neverReplayChanges: NETWORK_DOORWAY_NEVER_REPLAY_CHANGES,
    texts: { hold: NETWORK_DOORWAY_HOLD_MS_TEXT, neverReplay: NETWORK_DOORWAY_NEVER_REPLAY_CHANGES_TEXT, updateHold: NETWORK_DOORWAY_UPDATE_HOLD_TEXT },
  };
}

/**
 * The node to run the doorway with: NODE_ENV_VAR, then PATH, then the usual install places.
 * @param {{env?: NodeJS.ProcessEnv, platform?: string, isFile?: (file: string) => boolean}} [o]
 * @returns {string|null}
 */
export function findNode({ env = process.env, platform = process.platform, isFile = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } } } = {}) {
  const win = platform === 'win32';
  const exe = win ? 'node.exe' : 'node';
  const sep = win ? ';' : ':';
  const candidates = [];
  if (env[NODE_ENV_VAR]) candidates.push(String(env[NODE_ENV_VAR]));
  for (const dir of String(env.PATH ?? env.Path ?? '').split(sep)) if (dir) candidates.push(path.join(dir, exe));
  if (win) candidates.push(env.ProgramFiles ? path.join(env.ProgramFiles, 'nodejs', 'node.exe') : NODE_FALLBACKS.win32[0]);
  else candidates.push(...NODE_FALLBACKS.other);
  return candidates.find(isFile) ?? null;
}

/**
 * fetch for the doorway's control routes, on a fresh connection every time
 * (agent: false, Connection: close). A pooled keep-alive socket to a doorway
 * that was asked to stop still reaches that old process after the port is
 * free, so health would see the old doorway as the new one (parity N4).
 * @param {string} url @param {{method?: string, headers?: Record<string, string>, signal?: AbortSignal}} [init]
 * @returns {Promise<{ok: boolean, status: number, json: () => Promise<*>}>}
 */
export function oneShotFetch(url, init = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: init.method ?? 'GET', headers: { ...init.headers, connection: 'close' }, agent: false, signal: init.signal }, (res) => {
      /** @type {Buffer[]} */
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => {
        const status = res.statusCode ?? 0;
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ ok: httpOk(status), status, json: async () => JSON.parse(text) });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

/** @param {number|null|undefined} status */
const httpOk = (status) => Number(status) >= 200 && Number(status) < 300; // not-a-rule: HTTP success range

/**
 * @param {{
 *   dataDir: string,
 *   ports: DoorwayPorts,
 *   spawn: Spawn,
 *   fetch?: typeof fetch,
 *   findNode?: () => string|null,
 *   source?: string,
 *   log?: (line: string) => void,
 *   enabled?: boolean,
 *   timing?: {healthTimeoutMs?: number, startWaitMs?: number, stopWaitMs?: number, pollMs?: number},
 *   env?: NodeJS.ProcessEnv,
 *   probe?: import('./doorwayProbe.js').DoorwayProbe|null,
 * }} o
 *   probe: where health() asks /__doorway and times it (main.js: a worker thread, doorwayProbe.js, so a stalled main
 *   thread never reads as a silent doorway); without it, this thread does;
 *   spawn: node's child_process.spawn in the app (main.js), a fake in tests; source: the doorway file to copy (default DOORWAY_SOURCE);
 *   enabled: default NETWORK_DOORWAY_ENABLED; timing: tests pass shorter waits
 */
export function createDoorwayControl({ dataDir, ports, spawn, fetch: doFetch = /** @type {*} */ (oneShotFetch),findNode: whichNode = () => findNode(), source = DOORWAY_SOURCE, log = () => {}, enabled = NETWORK_DOORWAY_ENABLED, timing = {}, env = process.env, probe = null, processName: nameOf = processName, kill: killPid = (/** @type {number} */ pid) => process.kill(pid), isAlive: alive = pidAlive }) {
  const healthTimeoutMs = timing.healthTimeoutMs ?? NETWORK_DOORWAY_HEALTH_TIMEOUT_MS;
  const startWaitMs = timing.startWaitMs ?? NETWORK_DOORWAY_START_WAIT_MS;
  const stopWaitMs = timing.stopWaitMs ?? NETWORK_DOORWAY_STOP_WAIT_MS;
  const pollMs = timing.pollMs ?? NETWORK_DOORWAY_POLL_MS;
  const dir = path.join(dataDir, 'doorway');
  const statePath = path.join(dir, 'doorway.json');
  const base = `http://127.0.0.1:${ports.public}`;

  /** @param {string} url @param {RequestInit} [init] @returns {Promise<*>} */
  /** @type {string|null} why the last request failed (an error code), null after one that answered */
  let lastFailure = null;
  async function fetchJson(url, init = {}) {
    try {
      const res = await doFetch(url, { ...init, signal: AbortSignal.timeout(healthTimeoutMs) });
      lastFailure = null;
      if (!res.ok) return null;
      return await res.json();
    } catch (/** @type {*} */ e) {
      lastFailure = String(e?.code ?? e?.cause?.code ?? e?.name ?? 'error');
      return null;
    }
  }

  /** NETWORK_LOCAL_PORTS_GONE_CODES: the error code when the last check could not open a connection at all, else null. */
  const noFreePorts = () => (lastFailure && NETWORK_LOCAL_PORTS_GONE_CODES.includes(lastFailure) ? lastFailure : null);

  /**
   * NETWORK_DOORWAY_WATCHDOG_STOPS_SILENT: stops a doorway process that no longer answers, so a new one can take its
   * ports. Only a node process (the OS's name for that pid); true once it has exited.
   * @param {number|null} pid
   */
  async function stopSilent(pid) {
    if (!NETWORK_DOORWAY_WATCHDOG_STOPS_SILENT || !Number.isInteger(pid) || /** @type {number} */ (pid) <= 0) return false;
    const name = await nameOf(/** @type {number} */ (pid)).catch(() => null);
    if (!name || !/^node(\.exe)?$/i.test(name.trim())) { log(`Doorway pid ${pid} is ${name ? `'${name.trim()}'` : 'not found'}, not node; left alone.`); return false; }
    try { killPid(/** @type {number} */ (pid)); } catch (/** @type {*} */ e) { if (e?.code !== 'ESRCH') { log(`Could not stop doorway pid ${pid}: ${e?.message ?? e}`); return false; } }
    const gone = await until(async () => !alive(/** @type {number} */ (pid)), stopWaitMs);
    log(gone ? `Stopped doorway pid ${pid}, which did not answer.` : `Doorway pid ${pid} did not exit after it was stopped.`);
    return Boolean(gone);
  }

  /** @returns {Promise<DoorwayHealth|null>} the doorway's answer on the public port, or null */
  async function health() {
    const url = `${base}${DOORWAY_PATH}`;
    const answer = probe ? await probed(url) : await fetchJson(url);
    return answer?.doorway ? answer : null;
  }

  /** @type {boolean} whether the probe's worker going away was logged (once) */
  let lostLogged = false;
  /** /__doorway asked and timed by the probe (off this thread); its failure feeds noFreePorts as fetchJson's does. @param {string} url */
  async function probed(url) {
    const r = await /** @type {import('./doorwayProbe.js').DoorwayProbe} */ (probe).probe(url, healthTimeoutMs);
    if (r.lost) {
      // The worker went away, so the request was never made: this one check is asked and timed here instead.
      if (!lostLogged) { lostLogged = true; log(`Doorway check worker ${r.lost}; this check runs on the main thread.`); }
      return fetchJson(url);
    }
    lostLogged = false;
    if (r.failure) { lastFailure = r.failure; return null; }
    lastFailure = null;
    if (!httpOk(r.status)) return null;
    try { return JSON.parse(r.text ?? ''); } catch { return null; }
  }

  /** @template T @param {() => Promise<T>} check @param {number} timeoutMs @returns {Promise<T|null>} */
  async function until(check, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const value = await check();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    return null;
  }

  /** @param {string} file @returns {string|null} the token a doorway.json holds */
  const tokenIn = (file) => { try { return String(JSON.parse(fs.readFileSync(file, 'utf8')).token || '') || null; } catch { return null; } };

  /**
   * Asks the doorway on the public port to stop with this app's own token; true once it has gone.
   * A token that is not the running doorway's is refused and changes nothing. Each way it fails is logged with why.
   */
  async function stop() {
    const token = tokenIn(statePath);
    if (token === null) { log(`Could not ask the doorway to stop: ${statePath} holds no token.`); return false; }
    /** @type {{ok: boolean, status: number}|null} */
    let res = null;
    try {
      res = await doFetch(`${base}${DOORWAY_PATH}/stop`, { method: 'POST', headers: { [TOKEN_HEADER]: token }, signal: AbortSignal.timeout(healthTimeoutMs) });
    } catch (/** @type {*} */ e) {
      log(`The doorway did not answer the request to stop (${String(e?.code ?? e?.cause?.code ?? e?.name ?? 'error')}).`);
      return false;
    }
    if (!res.ok) {
      log(res.status === UNAUTHORIZED
        ? `The doorway refused to stop (HTTP ${res.status}): the token in ${statePath} is not the running doorway's.`
        : `The doorway refused to stop (HTTP ${res.status}).`);
      return false;
    }
    const gone = Boolean(await until(async () => !(await health()), stopWaitMs));
    if (!gone) log(`The doorway took the request to stop but still answered after ${Math.round(stopWaitMs / SECOND)} s.`);
    return gone;
  }

  /**
   * Makes sure a doorway of this version holds the public ports: true when one does (already, or started now).
   * False means the app runs without one (the gateway then listens on the public port itself); desktop.log says why.
   * atStart: the gateway is about to take the public port if this returns false, so a doorway too slow to come up in
   * time is stopped first: two programs never want that port. While the gateway runs behind the doorway (the watchdog's
   * respawn) a slow one is left to come up.
   * @param {{atStart?: boolean}} [o]
   */
  async function ensure({ atStart = false } = {}) {
    if (!enabled) return false;
    /** @type {Buffer} */
    let bytes;
    try { bytes = fs.readFileSync(source); } catch (e) { log(`Doorway source missing (${/** @type {Error} */ (e).message}); running without it.`); return false; }
    const version = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, VERSION_CHARS);
    const config = doorwayConfig(ports);
    /** @param {{name: string, listenPort: number, upstreamPort: number}[]} list */
    const shape = (list) => JSON.stringify((list ?? []).map(({ name, listenPort, upstreamPort }) => ({ name, listenPort, upstreamPort })));

    const running = await health();
    if (running) {
      if (running.version === version && shape(running.routes) === shape(config.routes)) return true;
      log(`Replacing doorway ${running.version} (pid ${running.pid}) with ${version}.`);
      if (!(await stop())) { log('The old doorway would not stop; running without one.'); return false; }
    } else if (await fetchJson(`${base}/api/status`)) {
      // A gateway without a doorway (bin/dev.mjs, or another copy) owns the port.
      log(`Port ${ports.public} is held by a gateway without a doorway; running without one.`);
      return false;
    }

    const node = whichNode();
    if (!node) { log(`Node.js was not found, so there is no doorway: restarts will refuse agents briefly. Install Node or set ${NODE_ENV_VAR}.`); return false; }

    fs.mkdirSync(dir, { recursive: true });
    // Put back if this one does not start: a doorway that is alive but not
    // answering still holds the ports and only answers its own token.
    /** @type {Buffer|null} */
    let previous = null;
    try { previous = fs.readFileSync(statePath); } catch { /* first start */ }
    const script = path.join(dir, 'doorway.mjs');
    fs.writeFileSync(script, bytes);
    fs.writeFileSync(statePath, JSON.stringify({ ...config, version, token: crypto.randomBytes(NETWORK_DOORWAY_TOKEN_BYTES).toString('hex') }, null, 2), { mode: 0o600 }); // not-a-rule: POSIX file mode (owner read/write)
    const logDir = path.join(dataDir, 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const out = fs.openSync(path.join(logDir, 'doorway.log'), 'a');
    const childEnv = { ...env };
    for (const key of SCRUBBED_ENV) delete childEnv[key];
    /** @type {number|null} the doorway process started now, while it may still come up */
    let childPid = null;
    try {
      const child = spawn(node, [script, '--config', statePath], { cwd: dir, detached: true, windowsHide: true, stdio: ['ignore', out, out], env: childEnv });
      childPid = Number.isInteger(child.pid) ? /** @type {number} */ (child.pid) : null;
      child.on('error', (/** @type {Error} */ error) => { childPid = null; log(`Doorway failed to start: ${error.message}`); });
      child.on('exit', () => { childPid = null; });
      child.unref();
    } catch (e) {
      log(`Doorway failed to start: ${/** @type {Error} */ (e).message}`);
    } finally {
      fs.closeSync(out);
    }
    // Started means this version answers: an old doorway still finishing its stop is not it.
    const started = await until(async () => { const h = await health(); return h?.version === version ? h : null; }, startWaitMs);
    if (started) { log(`Doorway ${version} started with ${node} (pid ${started.pid}).`); return true; }
    // The doorway started now is still running: it is slow to come up, and once it does it answers only the token
    // just written, so that stays. Put back only when it is gone (it could not take the ports).
    if (childPid !== null && alive(childPid) && !(atStart && await stopSilent(childPid))) {
      log(`Doorway ${version} (pid ${childPid}) has not answered within ${Math.round(startWaitMs / SECOND)} s; it is still running, so doorway.json keeps its token. See logs/doorway.log. Running without it for now.`);
      return false;
    }
    log('Doorway did not start; see logs/doorway.log. Running without it.');
    if (previous) { try { fs.writeFileSync(statePath, previous); } catch { /* leave it */ } }
    return false;
  }

  return { ports, health, ensure, stop, statePath, noFreePorts, stopSilent };
}

/** @typedef {ReturnType<typeof createDoorwayControl>} DoorwayControl */

/**
 * The OS's name for a process (node.exe), or null when there is none. Windows: tasklist; elsewhere: ps.
 * @param {number} pid @returns {Promise<string|null>}
 */
export function processName(pid) {
  const [cmd, args] = process.platform === 'win32'
    ? ['tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']]
    : ['ps', ['-p', String(pid), '-o', 'comm=']];
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: NETWORK_DOORWAY_STOP_WAIT_MS }, (error, stdout) => {
      if (error) return resolve(null);
      const text = String(stdout).trim();
      if (process.platform !== 'win32') return resolve(text ? path.basename(text) : null);
      const first = /^"([^"]+)","(\d+)"/.exec(text);
      resolve(first && Number(first[2]) === pid ? first[1] : null);
    });
  });
}
