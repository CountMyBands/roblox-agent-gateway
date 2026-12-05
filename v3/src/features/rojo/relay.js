// @ts-check
// The Rojo relay (ROJO_LINKS_RELAY_KNOWN_MACHINES_ONLY): for a sync over a
// Tailscale or LAN link, Rojo itself stays on loopback (ROJO_SERVE_ADDRESS)
// and this small relay listens on this PC's tailnet or LAN address, on the
// project's port, and passes HTTP and WebSocket traffic straight through to
// the loopback Rojo. It lets in only a request whose plugin secret
// (ROJO_PLUGIN_SECRET_HEADER, pluginSecrets.js) names a machine in the
// gateway, and only the machine whose window holds that project's lease. A
// missing or unknown secret gets 401, another machine's 403; Rojo never sees
// those requests. The data goes straight over the network to the relay on
// this PC: no SSH and no other hop. One relay per project while a Tailscale or
// LAN lease holds it (links.js starts and stops them); nothing polls.
import http from 'node:http';
import net from 'node:net';
import { ROJO_PLUGIN_SECRET_HEADER, ROJO_SERVE_ADDRESS } from '../../constants/rojo.js';

const UNAUTHORIZED = 401; // not-a-rule: HTTP status
const FORBIDDEN = 403; // not-a-rule: HTTP status
const BAD_GATEWAY = 502; // not-a-rule: HTTP status
const STATUS_TEXT = { [UNAUTHORIZED]: 'Unauthorized', [FORBIDDEN]: 'Forbidden' };

/**
 * @typedef {{ok: true}|{ok: false, status: number, why: string}} Verdict
 * @typedef {(secret: string|undefined) => Promise<Verdict>} Check  who may pass: the secret's machine must hold the lease
 * @typedef {object} RelayOptions
 * @property {string} address        where it listens: this PC's tailnet or LAN address
 * @property {number} port           the port it listens on (the project's)
 * @property {number} targetPort     the loopback Rojo's port
 * @property {string} [targetHost]   default ROJO_SERVE_ADDRESS
 * @property {Check} check
 * @property {(o: {status: number, why: string, method: string, path: string, websocket: boolean}) => void} [onRefuse]  a request was refused (the caller records it)
 * @property {(message: string) => void} [log]
 * @typedef {{start: () => Promise<{error?: string}>, close: () => Promise<void>, state: () => 'starting'|'listening'|'failed'|'closed', error: () => string|null, address: () => {address: string, port: number}|null}} Relay
 */

/** The header's value, whatever its case or repetition. @param {http.IncomingHttpHeaders} headers */
const secretOf = (headers) => {
  const v = headers[ROJO_PLUGIN_SECRET_HEADER];
  return Array.isArray(v) ? v[0] : v;
};

/** Headers for Rojo: the secret stays with the relay. @param {http.IncomingHttpHeaders} headers */
function forwarded(headers) {
  const out = { ...headers };
  delete out[ROJO_PLUGIN_SECRET_HEADER];
  return out;
}

/** @param {RelayOptions} o @returns {Relay} */
export function createRelay({ address, port, targetPort, targetHost = ROJO_SERVE_ADDRESS, check, onRefuse = () => {}, log = () => {} }) {
  /** @type {'starting'|'listening'|'failed'|'closed'} */
  let state = 'starting';
  /** @type {string|null} */
  let lastError = null;
  /** @type {Set<net.Socket>} */
  const sockets = new Set();

  /** @param {string|undefined} secret @returns {Promise<Verdict>} */
  const judge = async (secret) => {
    try { return await check(secret); } catch (e) { return { ok: false, status: UNAUTHORIZED, why: `the secret could not be checked (${e instanceof Error ? e.message : e})` }; }
  };

  const server = http.createServer((req, res) => {
    void judge(secretOf(req.headers)).then((v) => {
      if (!v.ok) {
        onRefuse({ status: v.status, why: v.why, method: String(req.method), path: String(req.url), websocket: false });
        res.writeHead(v.status, { 'content-type': 'application/json', connection: 'close' });
        res.end(JSON.stringify({ error: v.why }));
        req.resume();
        return;
      }
      const upstream = http.request({ host: targetHost, port: targetPort, method: req.method, path: req.url, headers: forwarded(req.headers) }, (answer) => {
        res.writeHead(answer.statusCode ?? BAD_GATEWAY, answer.headers);
        answer.pipe(res);
      });
      upstream.on('error', (e) => {
        if (!res.headersSent) res.writeHead(BAD_GATEWAY, { 'content-type': 'application/json' });
        res.end(res.headersSent ? undefined : JSON.stringify({ error: `Rojo did not answer on port ${targetPort}: ${e.message}` }));
      });
      req.pipe(upstream);
    });
  });

  // A WebSocket (Rojo's live sync): checked the same way, then the bytes pass both ways untouched.
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    void judge(secretOf(req.headers)).then((v) => {
      if (!v.ok) {
        onRefuse({ status: v.status, why: v.why, method: String(req.method), path: String(req.url), websocket: true });
        socket.end(`HTTP/1.1 ${v.status} ${STATUS_TEXT[v.status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
        return;
      }
      const upstream = net.connect(targetPort, targetHost);
      sockets.add(upstream);
      upstream.on('close', () => sockets.delete(upstream));
      upstream.on('error', () => socket.destroy());
      socket.on('close', () => upstream.destroy());
      upstream.on('connect', () => {
        const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          if (req.rawHeaders[i].toLowerCase() !== ROJO_PLUGIN_SECRET_HEADER) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
        }
        upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
        if (head?.length) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
    });
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  // Errors after it listens (a reset connection, accept failing) are logged, never thrown.
  server.on('error', (e) => {
    lastError = e.message;
    if (state === 'listening') log(`relay on ${address}:${port}: ${e.message}`);
  });

  return {
    start: () => new Promise((resolve) => {
      if (state === 'listening') return resolve({});
      const failed = (/** @type {Error} */ e) => {
        state = 'failed';
        lastError = /** @type {*} */ (e).code ?? e.message;
        resolve({ error: `could not listen on ${address}:${port} (${lastError})` });
      };
      server.once('error', failed);
      server.listen(port, address, () => {
        server.off('error', failed);
        state = 'listening';
        lastError = null;
        resolve({});
      });
    }),
    close: () => new Promise((resolve) => {
      state = 'closed';
      for (const s of sockets) s.destroy();
      sockets.clear();
      if (!server.listening) return resolve(undefined);
      server.close(() => resolve(undefined));
    }),
    state: () => state,
    error: () => lastError,
    address: () => {
      const a = server.address();
      return a && typeof a === 'object' ? { address: a.address, port: a.port } : null;
    },
  };
}
