// @ts-check
// Forwards a remote machine's 127.0.0.1:<port> back to this PC's relay, so a
// Studio there reaches the relay at the same address as a Studio on the hub,
// and one HTTP allow-list entry serves a place on every machine.
//
// It is its own `ssh -N -R` process (machines/sshForward.js keeps it up), using the machine's ssh arguments minus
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
import { createSshForward } from '../../machines/sshForward.js';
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

/** The forward's Activity lines, the same over SSH and over an app's link. @param {string} name @param {number} port */
const said = (name, port) => ({
  up: () => `relay forward up: ${name}'s 127.0.0.1:${port} reaches this PC's relay`,
  dropped: (/** @type {string} */ error) => `relay forward to ${name} dropped (${error}); reconnecting`,
  failed: (/** @type {string} */ error) => `relay forward to ${name} failed: ${error}`,
});

/**
 * The same forward for a machine paired by code: its app listens on its loopback at the port and each connection reaches
 * this PC's relay over the device link (machines/linkTunnel.js), whichever route that is on. Same face, retry waits and
 * Activity lines as the ssh one.
 * @param {{devices: {tunnel: (machine: string, o: *) => import('../../machines/linkTunnel.js').LinkTunnel}, name: string, port: number,
 *   log?: (message: string) => void, onRetry?: (o: {delayMs: number, error: string|null}) => void}} o
 */
export function createAppRelayForward({ devices, name, port, log = () => {}, onRetry = () => {} }) {
  const t = devices.tunnel(name, { direction: 'R', port, remotePort: port, log, onRetry, retryMinMs: TRANSFER_FORWARD_RETRY_MIN_MS, retryMaxMs: TRANSFER_FORWARD_RETRY_MAX_MS, said: said(name, port) });
  return {
    start: () => t.start(),
    stop: () => t.stop(),
    /** @returns {ForwardState} */
    state: () => t.state(),
    error: () => t.error(),
    summary: () => ({ state: t.state(), port, via: 'app', ...(t.error() && t.state() !== 'up' ? { error: t.error() } : {}) }),
  };
}

/**
 * @param {{name: string, command: string, args: string[], port: number, env?: NodeJS.ProcessEnv,
 *   log?: (message: string) => void, onRetry?: (o: {delayMs: number, error: string|null}) => void,
 *   spawn?: Spawn, now?: () => number}} o
 */
export function createRelayForward({ name, command, args, port, env = process.env, log = () => {}, onRetry = () => {}, spawn = /** @type {Spawn} */ (/** @type {*} */ (spawnProcess)), now = Date.now }) {
  const fwd = createSshForward({
    command, args: relayForwardArgs(args, port), env, up: UP, failed: FAILED, log, onRetry, spawn, now,
    retryMinMs: TRANSFER_FORWARD_RETRY_MIN_MS, retryMaxMs: TRANSFER_FORWARD_RETRY_MAX_MS, steadyMs: TRANSFER_FORWARD_STEADY_MS,
    said: said(name, port),
  });
  return {
    start: fwd.start,
    stop: fwd.stop,
    /** @returns {ForwardState} */
    state: () => fwd.state(),
    error: () => fwd.error(),
    summary: () => ({ state: fwd.state(), port, ...(fwd.error() && fwd.state() !== 'up' ? { error: fwd.error() } : {}) }),
  };
}
