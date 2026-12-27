// @ts-check
// Tunnels over the device link, the app's end (docs/DEVICES.md, "Tunnels"): a port on the hub's loopback carried to
// this machine's, or this machine's to the hub's. The hub asks (DEVICES_HUB_DRIVEN_ONLY):
//   tunnel.listen {id, port}  listen on this machine's DEVICES_TUNNEL_ADDRESS:port (the R direction: a Rojo project's
//                             port, the plugin's project list, the transfer relay). Each connection accepted there is
//                             told to the hub as {type:'tunnel-open', tunnel: id, conn}, and the hub connects it to
//                             its own loopback port. A listener that dies later is told as {type:'tunnel-closed', tunnel, reason}.
//   tunnel.close {id}         stop listening there; its connections close.
//   tunnel.connect {conn, port}  connect to this machine's DEVICES_TUNNEL_ADDRESS:port for a connection the hub
//                             accepted on its own loopback (the L direction: a project hosted on this machine).
// Then the bytes cross as tunnel-data / tunnel-end (tunnelPipes.js). Only DEVICES_TUNNEL_ADDRESS, never another
// address (a `host` the hub names other than it is refused), and only the ports the hub names. Everything closes
// when the link drops (detach()): the hub asks again once it is back.
import net from 'node:net';
import { createPipes } from './tunnelPipes.js';
import { validPort } from './routes.js';
import { DEVICES_TUNNEL_ADDRESS } from '../constants/devices.js';

/** A tunnel id as the hub makes them (random hex). */
const TUNNEL_ID = /^[0-9a-f]{8,64}$/; // not-a-rule: the shape of the ids the hub makes (random hex)
/** A connection id the hub names (its own counter: 'h<n>'). */
const HUB_CONN = /^h\d{1,15}$/; // not-a-rule: the shape of the ids the hub makes (a counter)

/**
 * The address the hub named, when it is the only one a tunnel may use. @param {*} host
 * @returns {string}
 */
function loopbackOnly(host) {
  if (host === undefined || host === null || host === DEVICES_TUNNEL_ADDRESS) return DEVICES_TUNNEL_ADDRESS;
  throw new Error(`a tunnel on this machine uses only ${DEVICES_TUNNEL_ADDRESS}, never '${String(host).slice(0, 64)}'`); // not-a-rule: how much of a bad value an error quotes
}

/** @param {*} v @param {string} what */
function portOf(v, what) {
  if (!validPort(v)) throw new Error(`not a ${what}: ${String(v).slice(0, 16)}`); // not-a-rule: how much of a bad value an error quotes
  return /** @type {number} */ (v);
}

/**
 * @param {{log?: (line: string) => void, localPort?: (port: number) => number, onClosed?: () => void}} [o]
 *   localPort: tests: where a listen really goes (the hub and app share one machine there); onClosed: told as each
 *   tunnelled connection ends
 */
export function createAppTunnels({ log = () => {}, localPort = (port) => port, onClosed = () => {} } = {}) {
  /** @type {import('./tunnelPipes.js').Pipes|null} the current link's connections */
  let pipes = null;
  /** @type {((message: *) => void)|null} */
  let send = null;
  /** @type {Map<string, {server: net.Server, port: number}>} tunnel id → its listener */
  const listeners = new Map();
  let nextConn = 1;

  /** @param {*} message */
  const tell = (message) => { try { send?.(message); } catch { /* the link is closing */ } };

  /** Closes one listener and its connections. @param {string} id */
  function closeListener(id) {
    const l = listeners.get(id);
    if (!l) return;
    listeners.delete(id);
    l.server.close();
    pipes?.closeTunnel(id);
  }

  /** @param {*} p */
  async function listen(p) {
    const id = String(p?.id ?? '');
    if (!TUNNEL_ID.test(id)) throw new Error('not a tunnel id');
    const port = portOf(p?.port, 'port');
    const host = loopbackOnly(p?.host);
    const link = pipes;
    if (!link) throw new Error('the link is not up');
    const current = listeners.get(id);
    if (current?.port === port) return { port };
    if (current) closeListener(id);
    // The hub wants one tunnel per port: one left from a tunnel it replaced goes.
    for (const [other, l] of [...listeners]) if (l.port === port) closeListener(other);
    const at = localPort(port);
    const server = net.createServer((socket) => {
      if (!pipes || listeners.get(id)?.server !== server) { socket.destroy(); return; }
      const conn = `a${nextConn++}`;
      // The hub hears of it before its first byte.
      tell({ type: 'tunnel-open', tunnel: id, conn });
      pipes.add(conn, socket, { tunnel: id });
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(at, host, () => { server.off('error', reject); resolve(undefined); });
    }).catch((e) => { throw new Error(`could not listen on ${host}:${port} here (${e?.code ?? e?.message ?? e})`); });
    // The link dropped while it opened: nobody to listen for (the hub asks again when it is back).
    if (pipes !== link) { server.close(); throw new Error('the link dropped'); }
    listeners.set(id, { server, port });
    server.on('error', (e) => {
      if (listeners.get(id)?.server !== server) return;
      const reason = `the listener on ${host}:${port} failed (${/** @type {*} */ (e)?.code ?? e.message})`;
      log(`tunnel: ${reason}`);
      closeListener(id);
      tell({ type: 'tunnel-closed', tunnel: id, reason });
    });
    log(`tunnel: listening on ${host}:${port} for the hub`);
    return { port };
  }

  /** @param {*} p */
  function close(p) {
    const id = String(p?.id ?? '');
    if (listeners.has(id)) {
      const { port } = /** @type {{port: number}} */ (listeners.get(id));
      closeListener(id);
      log(`tunnel: stopped listening on ${DEVICES_TUNNEL_ADDRESS}:${port}`);
    }
    return {};
  }

  /** @param {*} p */
  async function connect(p) {
    const conn = String(p?.conn ?? '');
    if (!HUB_CONN.test(conn)) throw new Error('not a connection id');
    const port = portOf(p?.port, 'port');
    const host = loopbackOnly(p?.host);
    const link = pipes;
    if (!link) throw new Error('the link is not up');
    const socket = net.connect({ port: localPort(port), host });
    await new Promise((resolve, reject) => {
      socket.once('error', reject);
      socket.once('connect', () => { socket.off('error', reject); resolve(undefined); });
    }).catch((e) => { socket.destroy(); throw new Error(`nothing answers on ${host}:${port} here (${e?.code ?? e?.message ?? e})`); });
    // The link dropped while it connected: nobody to carry it for.
    if (pipes !== link) { socket.destroy(); throw new Error('the link dropped'); }
    link.add(conn, socket);
    return {};
  }

  return {
    /** What the hub may call (client.js METHODS). */
    methods: {
      'tunnel.listen': listen,
      'tunnel.close': close,
      'tunnel.connect': connect,
    },
    /**
     * A link is up: connections are carried on it. @param {(message: *) => void} sendOn @param {() => number} buffered
     */
    attach(sendOn, buffered) {
      this.detach();
      send = sendOn;
      pipes = createPipes({ send: sendOn, buffered, onClosed });
    },
    /** The link is gone: every listener and connection closes (the hub asks again when it is back). */
    detach() {
      for (const id of [...listeners.keys()]) closeListener(id);
      pipes?.closeAll();
      pipes = null;
      send = null;
    },
    /** A tunnel message from the hub (tunnel-data, -end, -pause, -resume). @param {*} m */
    message: (m) => pipes?.message(m) ?? false,
    /** The ports listened on now (status, tests). */
    listening: () => [...listeners.values()].map((l) => l.port),
    /** How many tunnelled connections are open. */
    get connections() { return pipes?.size ?? 0; },
  };
}
