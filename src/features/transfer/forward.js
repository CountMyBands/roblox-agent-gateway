// @ts-check
// Forwards a remote machine's 127.0.0.1:<port> back to this PC's relay, so a
// Studio there reaches the relay at the same address as a Studio on the hub,
// and one HTTP allow-list entry serves a place on every machine.
//
// It is its own `ssh -N -R` process, using the machine's ssh arguments minus
// the remote command, apart from the connection that carries the machine's
// MCP: a forward that fails (the port still held by an ssh that has not quite
// exited, say) is retried on its own, without touching MCP. The process is
// started through an injectable spawn, so tests never run ssh.
//
// state(): "starting" until ssh reports the forward (TRANSFER_FORWARD_UP_PATTERN,
// printed at -v), then "up"; "down" between attempts; "stopped" after stop().
// error(): ssh's last word on a failed attempt.
// v2: lib/relay-forward.js.
import { spawn as spawnProcess } from 'node:child_process';
import { fill } from '../../core/text.js';
import {
  TRANSFER_FORWARD_FAILURE_PATTERN, TRANSFER_FORWARD_RETRY_MAX_MS, TRANSFER_FORWARD_RETRY_MIN_MS, TRANSFER_FORWARD_SSH_ARGS,
  TRANSFER_FORWARD_STEADY_MS, TRANSFER_FORWARD_UP_PATTERN,
} from '../../constants/transfer.js';

const UP = new RegExp(TRANSFER_FORWARD_UP_PATTERN, 'i');
const FAILED = new RegExp(TRANSFER_FORWARD_FAILURE_PATTERN, 'i');

/**
 * @typedef {'starting'|'up'|'down'|'stopped'} ForwardState
 * @typedef {{stderr?: import('node:events').EventEmitter & {setEncoding?: (e: string) => void}, on: (event: string, fn: (...a: *[]) => void) => *, kill: () => *}} ChildLike
 * @typedef {(command: string, args: string[], options: object) => ChildLike} Spawn
 * @typedef {ReturnType<typeof createRelayForward>} RelayForward
 */

/**
 * The ssh arguments for the forward: TRANSFER_FORWARD_SSH_ARGS, then the
 * machine's own ssh arguments without the remote command (the last one).
 * @param {string[]} sshArgs @param {number} port
 */
export function relayForwardArgs(sshArgs, port) {
  return [...fill(TRANSFER_FORWARD_SSH_ARGS, { port }).split(/\s+/).filter(Boolean), ...sshArgs.slice(0, -1)];
}

/**
 * @param {{name: string, command: string, args: string[], port: number, env?: NodeJS.ProcessEnv,
 *   log?: (message: string) => void, onRetry?: (o: {delayMs: number, error: string|null}) => void,
 *   spawn?: Spawn, now?: () => number}} o
 */
export function createRelayForward({ name, command, args, port, env = process.env, log = () => {}, onRetry = () => {}, spawn = /** @type {Spawn} */ (/** @type {*} */ (spawnProcess)), now = Date.now }) {
  /** @type {ChildLike|null} */
  let child = null;
  /** @type {ForwardState} */
  let state = 'down';
  /** @type {string|null} */
  let error = null;
  /** @type {NodeJS.Timeout|null} */
  let timer = null;
  let backoff = TRANSFER_FORWARD_RETRY_MIN_MS;
  let stopped = false;
  let startedAt = 0;

  function attempt() {
    timer = null;
    if (stopped) return;
    state = 'starting';
    startedAt = now();
    let lastLine = '';
    /** @type {ChildLike} */
    let proc;
    try {
      proc = spawn(command, relayForwardArgs(args, port), { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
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
        if (UP.test(line)) {
          if (state !== 'up') log(`relay forward up: ${name}'s 127.0.0.1:${port} reaches this PC's relay`);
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
      log(wasUp ? `relay forward to ${name} dropped (${error}); reconnecting` : `relay forward to ${name} failed: ${error}`);
      if (now() - startedAt >= TRANSFER_FORWARD_STEADY_MS) backoff = TRANSFER_FORWARD_RETRY_MIN_MS;
      retry();
    });
  }

  function retry() {
    if (stopped || timer) return;
    state = 'down';
    const delay = backoff;
    backoff = Math.min(backoff * 2, TRANSFER_FORWARD_RETRY_MAX_MS);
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
    /** @returns {ForwardState} */
    state: () => state,
    error: () => error,
    summary: () => ({ state, port, ...(error && state !== 'up' ? { error } : {}) }),
  };
}
