// @ts-check
// One tunnel over a machine's device link, the hub's end (docs/DEVICES.md, "Tunnels"): what an `ssh -N -R` or
// `ssh -N -L` forward (sshForward.js) does for a machine reached over SSH, for a machine paired by code. It has the
// same face as an SSH forward (start, stop, state, error, attempts, summary), so Rojo's links (features/rojo/links.js)
// and the transfer relay (features/transfer/index.js) use either alike.
//
//   R  the app listens on its machine's loopback at remotePort (tunnel.listen); each connection it accepts there
//      (tunnel-open) is connected to this PC's 127.0.0.1:port.
//   L  this PC listens on 127.0.0.1:port; each connection is connected by the app to its machine's loopback at
//      remotePort (tunnel.connect).
//
// state(): "starting" while the app is asked, "up" once it listens (R) or this PC listens and the app is connected
// (L); "down" while the link is away or between attempts; "stopped" after stop(). A failed attempt is retried with a
// doubling wait (retryMinMs to retryMaxMs, as the SSH forwards); a link that drops is tried again the moment the app
// is back (linkUp), and every connection of the tunnel closes with the link (deviceLink.js closeSession).
import crypto from 'node:crypto';
import net from 'node:net';
import { doubled } from '../core/backoff.js';
import { errorText } from '../core/text.js';
import { DEVICES_TUNNEL_ADDRESS } from '../constants/devices.js';

const ID_BYTES = 8; // not-a-rule: width of a tunnel id

/**
 * @typedef {'starting'|'up'|'down'|'stopped'} TunnelState
 * @typedef {import('../devices/tunnelPipes.js').Pipes} Pipes
 * @typedef {object} TunnelLink  what a tunnel needs from the device link (deviceLink.js)
 * @property {(machine: string, method: string) => string|null} lacks  why the machine's app can't take `method` now (not
 *   connected, too old), or null when it can
 * @property {(machine: string, method: string, params: *) => Promise<*>} call
 * @property {(machine: string) => Pipes|null} pipes   the connections of the machine's link now
 * @property {() => string} newConn                    a new id for a connection this PC accepted ('h<n>')
 * @typedef {{up: () => string, dropped: (error: string) => string, failed: (error: string) => string}} Said
 * @typedef {ReturnType<typeof createLinkTunnel>} LinkTunnel
 */

/**
 * @param {{link: TunnelLink, machine: string, direction: 'R'|'L', port: number, remotePort?: number, said: Said,
 *   retryMinMs: number, retryMaxMs: number, log?: (message: string) => void, onRetry?: (o: {delayMs: number, error: string|null}) => void,
 *   onStop?: () => void}} o
 *   port: on this PC; remotePort: on the machine; said: the Activity lines (the SSH forward's words); onStop: the link forgets it
 */
export function createLinkTunnel({ link, machine, direction, port, remotePort = port, said, retryMinMs, retryMaxMs, log = () => {}, onRetry = () => {}, onStop = () => {} }) {
  const id = crypto.randomBytes(ID_BYTES).toString('hex');
  const method = direction === 'R' ? 'tunnel.listen' : 'tunnel.connect';
  /** @type {TunnelState} */
  let state = 'down';
  /** @type {string|null} */
  let error = null;
  let stopped = true;
  let attempts = 0;
  let backoff = retryMinMs;
  /** Bumped by every attempt, drop and stop, so a late answer to an older one is ignored. */
  let generation = 0;
  /** @type {NodeJS.Timeout|null} */
  let timer = null;
  /** @type {net.Server|null} the L direction's listener on this PC */
  let server = null;
  /** @type {string|null} the last failed connect through an L tunnel, said once until it changes */
  let lastConnectError = null;

  /** @param {string} why */
  function down(why) {
    const wasUp = state === 'up';
    state = 'down';
    error = why;
    if (wasUp) log(said.dropped(why));
  }

  function retry() {
    if (stopped || timer) return;
    const delayMs = backoff;
    backoff = doubled(backoff, retryMaxMs);
    onRetry({ delayMs, error });
    timer = setTimeout(() => { timer = null; attempt(); }, delayMs);
    timer.unref?.();
  }

  /** @param {string} why */
  function failed(why) {
    state = 'down';
    error = why;
    log(said.failed(why));
    retry();
  }

  function becameUp() {
    if (state !== 'up') log(said.up());
    state = 'up';
    error = null;
    backoff = retryMinMs;
  }

  function attempt() {
    if (stopped) return;
    if (timer) { clearTimeout(timer); timer = null; }
    const gen = ++generation;
    if (direction === 'L') { attemptLocal(gen); return; }
    // The app away or too old: down until it is back (linkUp), no retry timer.
    const lacking = link.lacks(machine, method);
    if (lacking) { down(lacking); return; }
    state = 'starting';
    attempts += 1;
    link.call(machine, 'tunnel.listen', { id, port: remotePort }).then(
      () => { if (gen === generation && !stopped) becameUp(); },
      (e) => { if (gen === generation && !stopped) failed(errorText(e)); },
    );
  }

  /** The L direction: this PC's listener, then up while the app can connect. @param {number} gen */
  function attemptLocal(gen) {
    if (server) { refresh(); return; }
    state = 'starting';
    attempts += 1;
    const s = net.createServer((socket) => { accepted(socket); });
    const onError = (/** @type {*} */ e) => {
      if (gen !== generation || stopped) return;
      failed(`could not listen on this PC's ${DEVICES_TUNNEL_ADDRESS}:${port} (${e?.code ?? errorText(e)})`);
    };
    s.once('error', onError);
    s.listen(port, DEVICES_TUNNEL_ADDRESS, () => {
      s.off('error', onError);
      // Errors after it listens (accept failing) end that connection only.
      s.on('error', () => {});
      if (gen !== generation || stopped) { s.close(); return; }
      server = s;
      refresh();
    });
  }

  /** L: up while the machine's app takes tunnel.connect. */
  function refresh() {
    const lacking = link.lacks(machine, method);
    if (lacking) down(lacking); else becameUp();
  }

  /** L: a connection on this PC's port, connected by the app on its machine. @param {net.Socket} socket */
  function accepted(socket) {
    const pipes = link.pipes(machine);
    if (stopped || state !== 'up' || !pipes) { socket.destroy(); return; }
    const conn = link.newConn();
    pipes.add(conn, socket, { tunnel: id, held: true });
    link.call(machine, 'tunnel.connect', { conn, port: remotePort }).then(
      () => { pipes.start(conn); lastConnectError = null; },
      (e) => {
        pipes.close(conn);
        const why = errorText(e);
        if (why !== lastConnectError) { lastConnectError = why; log(said.failed(why)); }
      },
    );
  }

  return {
    id, machine, direction, port, remotePort,
    start() {
      if (!stopped) return;
      stopped = false;
      attempt();
    },
    stop() {
      if (stopped && state === 'stopped') return;
      // R: the app stops listening (also when its answer to tunnel.listen is still on the way).
      const listening = direction === 'R' && (state === 'up' || state === 'starting') && !link.lacks(machine, 'tunnel.close');
      stopped = true;
      generation += 1;
      state = 'stopped';
      if (timer) { clearTimeout(timer); timer = null; }
      if (server) { server.close(); server = null; }
      link.pipes(machine)?.closeTunnel(id);
      if (listening) void link.call(machine, 'tunnel.close', { id }).catch(() => {});
      onStop();
    },
    /** The machine's app connected: the tunnel is set up again at once. */
    linkUp() {
      if (stopped) return;
      backoff = retryMinMs;
      attempt();
    },
    /** The machine's link closed (its connections closed with it). @param {string} why */
    linkDown(why) {
      if (stopped) return;
      generation += 1;
      if (timer) { clearTimeout(timer); timer = null; }
      down(why);
    },
    /** R: the app's listener died there (tunnel-closed): it is asked again after the retry wait. @param {string} why */
    listenerClosed(why) {
      if (stopped || direction !== 'R') return;
      generation += 1;
      down(why);
      retry();
    },
    /**
     * R: a connection the app accepted there (tunnel-open), connected to this PC's port. false: this tunnel takes none
     * now (the caller tells the app to close it). @param {string} conn @param {Pipes} pipes
     */
    accept(conn, pipes) {
      if (stopped || direction !== 'R' || state !== 'up') return false;
      const socket = net.connect({ port, host: DEVICES_TUNNEL_ADDRESS });
      pipes.add(conn, socket, { tunnel: id });
      return true;
    },
    /** @returns {TunnelState} */
    state: () => state,
    error: () => error,
    attempts: () => attempts,
    summary: () => ({ state, port, remotePort, direction, via: 'app', ...(error && state !== 'up' ? { error } : {}) }),
  };
}
