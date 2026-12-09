// @ts-check
// One tunnel for Rojo, through a machine's app (machines/linkTunnel.js), whichever route its device link is on.
// Reverse ('R', the usual): the machine's 127.0.0.1:<remotePort> reaches this PC's 127.0.0.1:<port>, so a Studio
// there connects to a project's server (or the plugin's project list) at its own localhost, as a Studio on the hub
// does. Local ('L'): this PC's 127.0.0.1:<port> reaches the machine's 127.0.0.1:<remotePort>, for a project hosted
// there that a Studio on the hub syncs. The server itself stays on loopback either way.
//
// A tunnel that fails is retried on its own with a doubling gap (ROJO_TUNNEL_RETRY_*). links.js decides which
// tunnels should exist.
//
// state(): "starting" until the app says it listens (or connects), then "up"; "down" between attempts; "stopped"
// after stop(). error(): the last reason it gave.

/**
 * @typedef {'starting'|'up'|'down'|'stopped'} TunnelState
 * @typedef {'R'|'L'} Direction  R: the remote machine reaches this PC; L: this PC reaches the remote machine
 * @typedef {ReturnType<typeof createAppTunnel>} Tunnel
 */

import { ROJO_TUNNEL_RETRY_MAX_MS, ROJO_TUNNEL_RETRY_MIN_MS } from '../../constants/rojo.js';

/**
 * A tunnel's Activity lines.
 * @param {{name: string, what: string, port: number, remotePort: number, direction: Direction}} o
 */
function said({ name, what, port, remotePort, direction }) {
  return {
    up: () => (direction === 'L' ? `Rojo tunnel up: ${what} on '${name}' reaches this PC's 127.0.0.1:${port}` : `Rojo tunnel up: ${what} reaches '${name}' at its 127.0.0.1:${remotePort}`),
    dropped: (/** @type {string} */ error) => `Rojo tunnel for ${what} to '${name}' dropped (${error}); reconnecting`,
    failed: (/** @type {string} */ error) => `Rojo tunnel for ${what} to '${name}' failed: ${error}`,
  };
}

/**
 * A tunnel over a machine's app's device link (machines/linkTunnel.js).
 * @param {{devices: {tunnel: (machine: string, o: *) => import('../../machines/linkTunnel.js').LinkTunnel}, name: string, what: string, port: number,
 *   remotePort?: number, direction?: Direction, log?: (message: string) => void, onRetry?: (o: {delayMs: number, error: string|null}) => void}} o
 *   name: the machine; what: what it carries, for people ("Hollow Game's port 34900")
 */
export function createAppTunnel({ devices, name, what, port, remotePort = port, direction = 'R', log = () => {}, onRetry = () => {} }) {
  const t = devices.tunnel(name, {
    direction, port, remotePort, log, onRetry, retryMinMs: ROJO_TUNNEL_RETRY_MIN_MS, retryMaxMs: ROJO_TUNNEL_RETRY_MAX_MS,
    said: said({ name, what, port, remotePort, direction }),
  });
  return {
    start: () => t.start(),
    stop: () => t.stop(),
    /** @returns {TunnelState} */
    state: () => t.state(),
    error: () => t.error(),
    attempts: () => t.attempts(),
    summary: () => t.summary(),
  };
}
