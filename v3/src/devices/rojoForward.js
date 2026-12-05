// @ts-check
// Encrypted LAN sync, the paired machine's side (ROJO_LINKS_LAN_ENCRYPTED).
// Studio's Rojo client can't pin a certificate and refuses a self-signed one,
// so on a machine paired by code the gateway app carries the sync: for each
// project a LAN lease there needs, it listens on this machine's loopback, on
// the project's port, and passes every connection, byte for byte, to the
// hub's LAN relay over TLS pinned to the hub's certificate (tls/hubCert.js
// pinnedConnect; the pin came with the pairing). Studio talks plain HTTP and
// WebSocket to its own machine only; the plugin secret it sends travels inside
// TLS to the relay, which checks it as before. Nothing is read or changed on
// the way. A certificate that is not the pinned one closes the connection
// before a byte is sent.
//
// The hub drives it (DEVICES_HUB_DRIVEN_ONLY): `rojo.forwards` gives the whole
// list each time ([{port, host, relayPort}]); what is not listed closes. Each
// new forward is checked once (a pinned handshake with the relay) so a wrong
// pin or an unreachable relay fails the sync with why, not later in Studio.
// The forwards outlive a dropped device link (the relay is reached directly);
// the hub sends the list again on its next connection.
import net from 'node:net';
import { pinnedConnect } from '../tls/hubCert.js';
import { ROJO_SERVE_ADDRESS } from '../constants/rojo.js';

/**
 * @typedef {{port: number, host: string, relayPort: number}} ForwardSpec  port: on this machine's loopback; host, relayPort: the hub's LAN relay
 * @typedef {{port: number, host: string, relayPort: number, listening: number|null, error?: string}} ForwardState
 */

const MAX_PORT = 65_535; // not-a-rule: TCP port range

/** @param {*} v */
const portOf = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 && n <= MAX_PORT ? n : null; };

/**
 * @param {{
 *   pin: () => string|null,
 *   connect?: (o: import('node:tls').ConnectionOptions) => import('node:tls').TLSSocket,
 *   localPort?: (port: number) => number,
 *   log?: (line: string) => void,
 * }} o
 *   pin: the hub certificate's pin kept with the pairing; connect: tls.connect (tests map the hub's address to loopback);
 *   localPort: where a project's forward listens here (default its own port; tests 0)
 */
export function createRojoForwards({ pin, connect, localPort = (port) => port, log = () => {} }) {
  /** @type {Map<number, {spec: ForwardSpec, server: net.Server, sockets: Set<net.Socket>, listening: number|null, error: string|null, told: Set<string>}>} */
  const open = new Map();

  /** One Studio connection, carried to the relay once the hub's certificate is the pinned one. @param {ForwardSpec} spec @param {Set<net.Socket>} sockets @param {Set<string>} told @param {net.Socket} local */
  function carry(spec, sockets, told, local) {
    local.pause();
    sockets.add(local);
    local.on('close', () => sockets.delete(local));
    local.on('error', () => {});
    pinnedConnect({ host: spec.host, port: spec.relayPort, pin: pin(), ...(connect ? { connect } : {}) }).then((remote) => {
      if (local.destroyed) { remote.destroy(); return; }
      sockets.add(remote);
      remote.on('close', () => { sockets.delete(remote); local.destroy(); });
      remote.on('error', () => local.destroy());
      local.on('close', () => remote.destroy());
      local.pipe(remote);
      remote.pipe(local);
      local.resume();
    }, (e) => {
      // Once per kind of failure per forward, not per request.
      const why = e instanceof Error ? e.message : String(e);
      if (!told.has(why)) { told.add(why); log(`Rojo over the LAN (port ${spec.port}): ${why}`); }
      local.destroy();
    });
  }

  /** @param {ForwardSpec} spec */
  async function start(spec) {
    /** @type {Set<net.Socket>} */
    const sockets = new Set();
    /** @type {Set<string>} */
    const told = new Set();
    const server = net.createServer((local) => carry(spec, sockets, told, local));
    const entry = { spec, server, sockets, listening: /** @type {number|null} */ (null), error: /** @type {string|null} */ (null), told };
    open.set(spec.port, entry);
    entry.error = await new Promise((resolve) => {
      server.once('error', (e) => resolve(/** @type {*} */ (e).code ?? e.message));
      server.listen(localPort(spec.port), ROJO_SERVE_ADDRESS, () => {
        const a = server.address();
        entry.listening = a && typeof a === 'object' ? a.port : null;
        server.on('error', (e) => log(`Rojo over the LAN (port ${spec.port}): ${e.message}`));
        resolve(null);
      });
    });
    if (entry.error) { entry.error = `could not listen on ${ROJO_SERVE_ADDRESS}:${spec.port} here (${entry.error})`; return; }
    // The relay must answer with the pinned certificate before Studio is told to connect.
    try {
      const probe = await pinnedConnect({ host: spec.host, port: spec.relayPort, pin: pin(), ...(connect ? { connect } : {}) });
      probe.destroy();
    } catch (e) {
      entry.error = e instanceof Error ? e.message : String(e);
    }
    log(entry.error ? `Rojo over the LAN on port ${spec.port}: ${entry.error}` : `Rojo over the LAN: port ${spec.port} here carried to the hub's ${spec.host}:${spec.relayPort}, encrypted`);
  }

  /** @param {number} port */
  function stop(port) {
    const entry = open.get(port);
    if (!entry) return Promise.resolve();
    open.delete(port);
    for (const s of entry.sockets) s.destroy();
    entry.sockets.clear();
    return new Promise((resolve) => { if (entry.server.listening) entry.server.close(() => resolve(undefined)); else resolve(undefined); });
  }

  /** @returns {ForwardState[]} */
  const list = () => [...open.values()].map((e) => ({ ...e.spec, listening: e.listening, ...(e.error ? { error: e.error } : {}) }));

  /** One call at a time, so two lists can't race on a port. */
  let turn = Promise.resolve();

  return {
    /**
     * The whole list the hub wants now: new ones open (and are checked),
     * changed ones reopen, unlisted ones close. A forward that failed is tried again.
     * @param {*} wanted @returns {Promise<{forwards: ForwardState[]}>}
     */
    set(wanted) {
      const specs = (Array.isArray(wanted) ? wanted : []).map((w) => ({ port: portOf(w?.port), host: String(w?.host ?? ''), relayPort: portOf(w?.relayPort ?? w?.port) }))
        .filter((w) => w.port && w.relayPort && net.isIP(w.host));
      const run = turn.then(async () => {
        const want = new Map(specs.map((s) => [/** @type {number} */ (s.port), /** @type {ForwardSpec} */ (s)]));
        for (const [port, e] of [...open]) {
          const w = want.get(port);
          if (!w || w.host !== e.spec.host || w.relayPort !== e.spec.relayPort || e.error) await stop(port);
        }
        for (const [port, spec] of want) if (!open.has(port)) await start(spec);
        return { forwards: list() };
      });
      turn = run.then(() => {}, () => {});
      return run;
    },
    list,
    /** Every forward closes (the app quits, or the pairing is forgotten). */
    async close() { await turn; for (const port of [...open.keys()]) await stop(port); },
  };
}

/** @typedef {ReturnType<typeof createRojoForwards>} RojoForwards */
