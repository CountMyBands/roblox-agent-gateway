// @ts-check
// The TCP connections a tunnel over the device link carries, on either end of the link: the hub's
// (machines/linkTunnel.js) and the app's (devices/tunnels.js). It carries a port on one end's loopback to the
// other's, either way (docs/DEVICES.md, "Tunnels").
//
// Each connection has an id (conn): the end that accepted it names it ('a<n>' on the app, 'h<n>' on the hub), so the
// two never collide. Its bytes cross both ways as {type:'tunnel-data', conn, data: base64}, in pieces of at most
// DEVICES_TUNNEL_CHUNK_BYTES, and {type:'tunnel-end', conn} closes it at the other end. Backpressure both ways:
//   - the link: while the WebSocket's send buffer holds over DEVICES_TUNNEL_HIGH_WATER_BYTES, the connection stops
//     reading (checked again every DEVICES_TUNNEL_DRAIN_CHECK_MS, as ws has no drain event);
//   - the far end: when its socket can't take more (write() says so) the other end is told {type:'tunnel-pause', conn}
//     and stops reading until {type:'tunnel-resume', conn}.
// When the link goes, closeAll() drops every connection at once.
import { DEVICES_TUNNEL_CHUNK_BYTES, DEVICES_TUNNEL_DRAIN_CHECK_MS, DEVICES_TUNNEL_HIGH_WATER_BYTES } from '../constants/devices.js';

/**
 * @typedef {object} Pipe  one tunnelled connection at this end
 * @property {import('node:net').Socket} socket
 * @property {string} tunnel                 the tunnel it belongs to (its id), so stopping a tunnel closes its connections
 * @property {Set<string>} held              why it is not reading now: 'opening' (the far end has not connected yet),
 *   'link' (the link's send buffer is full), 'peer' (the far end asked it to pause)
 * @property {boolean} askedPause            this end told the far end to pause (its socket's buffer is full)
 * @property {NodeJS.Timeout|null} waiting   the next look at the link's send buffer
 *
 * @typedef {ReturnType<typeof createPipes>} Pipes
 */

/** The longest connection id a message may name (the ids are short counters). */
const CONN_CHARS = 40; // not-a-rule: a bound on a protocol field, far above any id either end makes

/** A connection id as a message gives it, or null. @param {*} v */
export const connOf = (v) => (typeof v === 'string' && v.length > 0 && v.length <= CONN_CHARS ? v : null);

/**
 * @param {{send: (message: *) => void, buffered: () => number, onClosed?: () => void, chunkBytes?: number, highWater?: number, drainCheckMs?: number}} o
 *   send: one message on the link (throws once it is closed); buffered: the link's send buffer now (ws.bufferedAmount);
 *   onClosed: told as each connection ends
 */
export function createPipes({ send, buffered, onClosed = () => {}, chunkBytes = DEVICES_TUNNEL_CHUNK_BYTES, highWater = DEVICES_TUNNEL_HIGH_WATER_BYTES, drainCheckMs = DEVICES_TUNNEL_DRAIN_CHECK_MS }) {
  /** @type {Map<string, Pipe>} */
  const pipes = new Map();

  /** @param {*} message */
  const trySend = (message) => { try { send(message); return true; } catch { return false; } };

  /** @param {Pipe} pipe @param {string} why */
  function hold(pipe, why) {
    pipe.held.add(why);
    pipe.socket.pause();
  }
  /** @param {Pipe} pipe @param {string} why */
  function release(pipe, why) {
    pipe.held.delete(why);
    if (!pipe.held.size && !pipe.socket.destroyed) pipe.socket.resume();
  }

  /** Stops reading until the link's send buffer is under the high-water mark again. @param {string} conn @param {Pipe} pipe */
  function waitForLink(conn, pipe) {
    if (pipe.waiting) return;
    hold(pipe, 'link');
    const look = () => {
      pipe.waiting = null;
      if (pipes.get(conn) !== pipe) return;
      if (buffered() > highWater) {
        pipe.waiting = setTimeout(look, drainCheckMs);
        pipe.waiting.unref?.();
        return;
      }
      release(pipe, 'link');
    };
    pipe.waiting = setTimeout(look, drainCheckMs);
    pipe.waiting.unref?.();
  }

  /** @param {string} conn @param {Pipe} pipe */
  function forget(conn, pipe) {
    const had = pipes.get(conn) === pipe && pipes.delete(conn);
    if (pipe.waiting) { clearTimeout(pipe.waiting); pipe.waiting = null; }
    if (had) onClosed();
  }

  /**
   * A connection at this end, carried from now on. held: it is not read until start() (the far end is still
   * connecting). @param {string} conn @param {import('node:net').Socket} socket @param {{tunnel?: string, held?: boolean}} [o]
   */
  function add(conn, socket, { tunnel = '', held = false } = {}) {
    /** @type {Pipe} */
    const pipe = { socket, tunnel, held: new Set(), askedPause: false, waiting: null };
    pipes.set(conn, pipe);
    if (held) hold(pipe, 'opening');
    socket.on('data', (/** @type {Buffer} */ chunk) => {
      if (pipes.get(conn) !== pipe) return;
      for (let at = 0; at < chunk.length; at += chunkBytes) {
        if (!trySend({ type: 'tunnel-data', conn, data: chunk.subarray(at, at + chunkBytes).toString('base64') })) {
          forget(conn, pipe);
          socket.destroy();
          return;
        }
      }
      if (buffered() > highWater) waitForLink(conn, pipe);
    });
    socket.on('drain', () => {
      if (pipes.get(conn) !== pipe || !pipe.askedPause) return;
      pipe.askedPause = false;
      trySend({ type: 'tunnel-resume', conn });
    });
    // A reset or refused connection ends in 'close' too, which tells the far end.
    socket.on('error', () => {});
    socket.on('close', () => {
      if (pipes.get(conn) !== pipe) return;
      forget(conn, pipe);
      trySend({ type: 'tunnel-end', conn });
    });
    return pipe;
  }

  /** The far end connected: the connection is read from now on. @param {string} conn */
  function start(conn) {
    const pipe = pipes.get(conn);
    if (pipe) release(pipe, 'opening');
  }

  /** Closes one connection at once and tells the far end. @param {string} conn */
  function close(conn) {
    const pipe = pipes.get(conn);
    if (pipe) { forget(conn, pipe); pipe.socket.destroy(); }
    trySend({ type: 'tunnel-end', conn });
  }

  /** Closes every connection of one tunnel (it stopped) and tells the far end. @param {string} tunnel */
  function closeTunnel(tunnel) {
    for (const [conn, pipe] of [...pipes]) if (pipe.tunnel === tunnel) close(conn);
  }

  /** The link is gone: every connection closes at once (there is nobody to tell). */
  function closeAll() {
    for (const [conn, pipe] of [...pipes]) { forget(conn, pipe); pipe.socket.destroy(); }
  }

  /**
   * A tunnel-data, tunnel-end, tunnel-pause or tunnel-resume message from the far end. Bytes for a connection this
   * end no longer has are answered with tunnel-end, so the far end closes its side too.
   * @param {*} m @returns {boolean} whether it was one of these
   */
  function message(m) {
    const conn = connOf(m?.conn);
    const pipe = conn ? pipes.get(conn) : undefined;
    switch (m?.type) {
      case 'tunnel-data':
        if (!conn) return true;
        if (!pipe) { trySend({ type: 'tunnel-end', conn }); return true; }
        if (!pipe.socket.write(Buffer.from(String(m.data ?? ''), 'base64')) && !pipe.askedPause) {
          pipe.askedPause = true;
          trySend({ type: 'tunnel-pause', conn });
        }
        return true;
      case 'tunnel-end':
        // The far end closed: what was written still goes out, then this end closes too.
        if (conn && pipe) { forget(conn, pipe); pipe.socket.end(); }
        return true;
      case 'tunnel-pause':
        if (pipe) hold(pipe, 'peer');
        return true;
      case 'tunnel-resume':
        if (pipe) release(pipe, 'peer');
        return true;
      default:
        return false;
    }
  }

  return {
    add, start, close, closeTunnel, closeAll, message,
    /** How many connections are open at this end (tests, status). */
    get size() { return pipes.size; },
    /** Whether this end carries a connection. @param {string} conn */
    has: (conn) => pipes.has(conn),
  };
}
