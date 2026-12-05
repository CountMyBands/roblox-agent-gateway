// @ts-check
// One SSH forward for Rojo. Reverse ('R', the usual): a remote machine's
// 127.0.0.1:<remotePort> reaches this PC's 127.0.0.1:<port>, so a Studio there
// connects to a project's server (or the plugin's project list) at its own
// localhost, as a Studio on the hub does. Local ('L'): this PC's
// 127.0.0.1:<port> reaches the remote machine's 127.0.0.1:<remotePort>, for a
// project hosted there that a Studio on the hub syncs. The server itself
// stays on loopback either way.
//
// Modelled on the transfer relay's forward (features/transfer/forward.js):
// its own `ssh -N -R` process, using the machine's ssh arguments minus the
// remote command, apart from the connection that carries the machine's MCP,
// so a forward that fails is retried on its own with a doubling gap
// (ROJO_TUNNEL_RETRY_*). The process is started through an injectable spawn,
// so tests never run ssh. links.js decides which tunnels should exist.
//
// state(): "starting" until ssh reports the forward (the same "remote forward
// success" line the relay's forward waits for, printed at -v), then "up";
// "down" between attempts; "stopped" after stop(). error(): ssh's last word.
import { spawn as spawnProcess } from 'node:child_process';
import { fill } from '../../core/text.js';
import { TRANSFER_FORWARD_FAILURE_PATTERN, TRANSFER_FORWARD_UP_PATTERN } from '../../constants/transfer.js';
import { ROJO_TUNNEL_LOCAL_UP_PATTERN, ROJO_TUNNEL_RETRY_MAX_MS, ROJO_TUNNEL_RETRY_MIN_MS, ROJO_TUNNEL_SSH_ARGS, ROJO_TUNNEL_SSH_ARGS_LOCAL, ROJO_TUNNEL_STEADY_MS } from '../../constants/rojo.js';

// ssh's own output (the same program and lines as the relay's forward; a local forward says it listens).
const UP = { R: new RegExp(TRANSFER_FORWARD_UP_PATTERN, 'i'), L: new RegExp(ROJO_TUNNEL_LOCAL_UP_PATTERN, 'i') };
const FAILED = new RegExp(TRANSFER_FORWARD_FAILURE_PATTERN, 'i');

/**
 * @typedef {'starting'|'up'|'down'|'stopped'} TunnelState
 * @typedef {'R'|'L'} Direction  R: the remote machine reaches this PC; L: this PC reaches the remote machine
 * @typedef {import('../transfer/forward.js').ChildLike} ChildLike
 * @typedef {import('../transfer/forward.js').Spawn} Spawn
 * @typedef {ReturnType<typeof createTunnel>} Tunnel
 */

/**
 * The ssh arguments: ROJO_TUNNEL_SSH_ARGS (ROJO_TUNNEL_SSH_ARGS_LOCAL for a
 * local forward), then the machine's own ssh arguments without the remote
 * command (the last one).
 * @param {string[]} sshArgs @param {{port: number, remotePort: number, direction?: Direction}} ports
 */
export function tunnelArgs(sshArgs, { port, remotePort, direction = 'R' }) {
  const template = direction === 'L' ? ROJO_TUNNEL_SSH_ARGS_LOCAL : ROJO_TUNNEL_SSH_ARGS;
  return [...fill(template, { port, remotePort }).split(/\s+/).filter(Boolean), ...sshArgs.slice(0, -1)];
}

/**
 * @param {{name: string, what: string, command: string, args: string[], port: number, remotePort?: number, direction?: Direction, env?: NodeJS.ProcessEnv,
 *   log?: (message: string) => void, onRetry?: (o: {delayMs: number, error: string|null}) => void,
 *   spawn?: Spawn, now?: () => number}} o
 *   name: the machine; what: what it carries, for people ("Hollow Game's port 34900")
 */
export function createTunnel({ name, what, command, args, port, remotePort = port, direction = 'R', env = process.env, log = () => {}, onRetry = () => {}, spawn = /** @type {Spawn} */ (/** @type {*} */ (spawnProcess)), now = Date.now }) {
  /** @type {ChildLike|null} */
  let child = null;
  /** @type {TunnelState} */
  let state = 'down';
  /** @type {string|null} */
  let error = null;
  /** @type {NodeJS.Timeout|null} */
  let timer = null;
  let backoff = ROJO_TUNNEL_RETRY_MIN_MS;
  let stopped = false;
  let startedAt = 0;
  let attempts = 0;

  function attempt() {
    timer = null;
    if (stopped) return;
    state = 'starting';
    startedAt = now();
    attempts += 1;
    let lastLine = '';
    /** @type {ChildLike} */
    let proc;
    try {
      proc = spawn(command, tunnelArgs(args, { port, remotePort, direction }), { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      retry();
      return;
    }
    child = proc;
    proc.stderr?.setEncoding?.('utf8');
    proc.stderr?.on('data', (/** @type {*} */ chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (!line.trim()) continue;
        if (UP[direction].test(line)) {
          if (state !== 'up') log(direction === 'L' ? `Rojo tunnel up: ${what} on '${name}' reaches this PC's 127.0.0.1:${port}` : `Rojo tunnel up: ${what} reaches '${name}' at its 127.0.0.1:${remotePort}`);
          state = 'up';
          error = null;
        } else if (FAILED.test(line)) {
          lastLine = line.replace(/^debug\d:\s*/, '').trim();
        }
      }
    });
    proc.on('error', (/** @type {Error} */ e) => { lastLine = e.message; });
    proc.on('exit', (/** @type {number|null} */ code) => {
      if (child === proc) child = null;
      if (stopped) return;
      const wasUp = state === 'up';
      error = lastLine || `ssh exited with code ${code}`;
      state = 'down';
      log(wasUp ? `Rojo tunnel for ${what} to '${name}' dropped (${error}); reconnecting` : `Rojo tunnel for ${what} to '${name}' failed: ${error}`);
      if (now() - startedAt >= ROJO_TUNNEL_STEADY_MS) backoff = ROJO_TUNNEL_RETRY_MIN_MS;
      retry();
    });
  }

  function retry() {
    if (stopped || timer) return;
    state = 'down';
    const delay = backoff;
    backoff = Math.min(backoff * 2, ROJO_TUNNEL_RETRY_MAX_MS);
    onRetry({ delayMs: delay, error });
    timer = setTimeout(attempt, delay);
    timer.unref?.();
  }

  return {
    start() { stopped = false; if (!child && !timer) attempt(); },
    stop() {
      stopped = true;
      state = 'stopped';
      if (timer) { clearTimeout(timer); timer = null; }
      if (child) { try { child.kill(); } catch { /* already gone */ } child = null; }
    },
    /** @returns {TunnelState} */
    state: () => state,
    error: () => error,
    attempts: () => attempts,
    summary: () => ({ state, port, remotePort, direction, ...(error && state !== 'up' ? { error } : {}) }),
  };
}
