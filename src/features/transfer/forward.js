// @ts-check
// Forwards a remote machine's 127.0.0.1:<port> back to this PC's relay, so a
// Studio there reaches the relay at the same address as a Studio on the hub,
// and one HTTP allow-list entry serves a place on every machine.
//
// The machine's app listens on its loopback at the port, and each connection
// reaches this PC's relay over the device link (machines/linkTunnel.js),
// whichever route that is on. A forward that fails is retried on its own with
// a doubling gap (TRANSFER_FORWARD_RETRY_*), without touching MCP.
//
// state(): "starting" until the app says it listens, then "up"; "down" between
// attempts; "stopped" after stop(). error(): the last reason it gave.
// v2: lib/relay-forward.js.
import { TRANSFER_FORWARD_RETRY_MAX_MS, TRANSFER_FORWARD_RETRY_MIN_MS } from '../../constants/transfer.js';

/**
 * @typedef {'starting'|'up'|'down'|'stopped'} ForwardState
 * @typedef {ReturnType<typeof createAppRelayForward>} RelayForward
 */

/** The forward's Activity lines. @param {string} name @param {number} port */
const said = (name, port) => ({
  up: () => `relay forward up: ${name}'s 127.0.0.1:${port} reaches this PC's relay`,
  dropped: (/** @type {string} */ error) => `relay forward to ${name} dropped (${error}); reconnecting`,
  failed: (/** @type {string} */ error) => `relay forward to ${name} failed: ${error}`,
});

/**
 * The relay forward for a machine paired by code.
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
