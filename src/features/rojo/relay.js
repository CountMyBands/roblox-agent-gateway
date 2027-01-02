// @ts-check
// The Rojo relay (ROJO_LINKS_RELAY_KNOWN_MACHINES_ONLY): for a sync over a
// Tailscale or LAN link, Rojo itself stays on loopback (ROJO_SERVE_ADDRESS)
// and this small relay listens on this PC's tailnet or LAN address, on the
// project's port, and passes HTTP and WebSocket traffic straight through to
// the loopback Rojo. It lets in only a request whose plugin secret
// (ROJO_PLUGIN_SECRET_HEADER, pluginSecrets.js) names a machine in the
// gateway, and only the machine whose window holds that project's lease (the
// header only, stripped before Rojo: a secret is never taken from a URL, which
// Studio writes to its log). A missing or unknown secret gets 401, another machine's 403; Rojo never sees
// those requests. One relay per project while a Tailscale or LAN lease holds
// it (links.js starts and stops them); nothing polls.
//
// For an app's tunnel (ROJO_TUNNEL_SECRET_CHECK) the same relay listens on the
// hub's loopback at a free port (port 0) and the tunnel targets it
// instead of Rojo, so a program on the far machine can't reach Rojo without
// the lease holder's secret either.
//
// A large answer (the project's whole tree, a model) leaves compressed when the client takes that, as Studio does by itself
// (ROJO_RELAY_COMPRESS_MIN_BYTES): what crosses to the other machine is about a quarter. A transfer may take as long as it
// moves; one of which nothing moved for ROJO_RELAY_STALL_MS is ended, so Studio's request fails at once.
//
// On the LAN it speaks only TLS (ROJO_LINKS_LAN_ENCRYPTED, `tls`): the hub's
// certificate (tls/hubCert.js), which the app on the machine syncing pins
// (devices/rojoForward.js); the secret check is the same, inside TLS. There is
// no plain-HTTP listener on the LAN address. On the tailnet it stays plain
// HTTP: Tailscale already encrypts, and Studio's own client connects to it
// directly there.
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { pipeline } from 'node:stream';
import zlib from 'node:zlib';
import { ROJO_PLUGIN_SECRET_HEADER, ROJO_RELAY_COMPRESS_LEVEL, ROJO_RELAY_COMPRESS_MIN_BYTES, ROJO_RELAY_COMPRESS_PIECE_BYTES, ROJO_RELAY_STALL_MS, ROJO_SERVE_ADDRESS } from '../../constants/rojo.js';
import { serverOptions } from '../../tls/hubCert.js';

const UNAUTHORIZED = 401; // not-a-rule: HTTP status
const FORBIDDEN = 403; // not-a-rule: HTTP status
const BAD_GATEWAY = 502; // not-a-rule: HTTP status
const SECOND = 1000;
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
 * @property {(() => Promise<{key: string, cert: string}|null>)|null} [tls]  serve TLS with this certificate (the LAN), never plain HTTP; null resolves: it does not start
 * @property {(o: {status: number, why: string, method: string, path: string, websocket: boolean}) => void} [onRefuse]  a request was refused (the caller records it)
 * @property {(message: string) => void} [log]
 * @property {number} [stallMs]       default ROJO_RELAY_STALL_MS (tests)
 * @typedef {{start: () => Promise<{error?: string}>, close: () => Promise<void>, state: () => 'starting'|'listening'|'failed'|'closed', error: () => string|null, address: () => {address: string, port: number}|null, secure?: () => boolean}} Relay
 */

/**
 * A request's secret and its path: the secret only from the header (whatever
 * its case or repetition), never from the URL, which Studio writes to its log.
 * shown is the path without its query, for a refusal's record: nothing in a
 * URL is ever logged.
 * @param {http.IncomingMessage} req @returns {{secret: string|undefined, path: string, shown: string}}
 */
export function secretOf(req) {
  const v = req.headers[ROJO_PLUGIN_SECRET_HEADER];
  const path = String(req.url ?? '/');
  const q = path.indexOf('?');
  return { secret: Array.isArray(v) ? v[0] : v, path, shown: q < 0 ? path : path.slice(0, q) };
}

/**
 * Headers for Rojo: the secret stays with the relay, and Host names Rojo's
 * own address. Rojo answers Not Found to any Host but its own loopback name
 * and port (its DNS-rebinding guard), and a request through
 * the relay carries the relay's Host (a tailnet address, or the tunnel's
 * remote port), so it is rewritten here.
 * @param {http.IncomingHttpHeaders} headers @param {string} host
 */
function forwarded(headers, host) {
  const out = { ...headers, host };
  delete out[ROJO_PLUGIN_SECRET_HEADER];
  return out;
}

/**
 * How a large answer is compressed for a client: the first of these it takes, or null (a small answer, one Rojo
 * compressed itself, a client that takes neither).
 * @param {http.IncomingMessage} req @param {http.IncomingMessage} answer @returns {{name: string, stream: zlib.Gzip|zlib.ZstdCompress}|null}
 */
function compression(req, answer) {
  const size = Number(answer.headers['content-length']);
  if (req.method === 'HEAD' || answer.headers['content-encoding'] || !(size >= ROJO_RELAY_COMPRESS_MIN_BYTES)) return null;
  const takes = String(req.headers['accept-encoding'] ?? '').split(',').filter((one) => !/;\s*q=0(\.0*)?\s*$/.test(one)).map((one) => one.split(';')[0].trim().toLowerCase());
  if (takes.includes('zstd')) return { name: 'zstd', stream: zlib.createZstdCompress({ chunkSize: ROJO_RELAY_COMPRESS_PIECE_BYTES, params: { [zlib.constants.ZSTD_c_compressionLevel]: ROJO_RELAY_COMPRESS_LEVEL } }) };
  if (takes.includes('gzip')) return { name: 'gzip', stream: zlib.createGzip({ chunkSize: ROJO_RELAY_COMPRESS_PIECE_BYTES, level: ROJO_RELAY_COMPRESS_LEVEL }) };
  return null;
}

/** An answer in larger pieces (ROJO_RELAY_COMPRESS_PIECE_BYTES). @param {AsyncIterable<Buffer>} answer */
async function* inPieces(answer) {
  /** @type {Buffer[]} */
  let parts = [];
  let size = 0;
  for await (const chunk of answer) {
    parts.push(chunk);
    size += chunk.length;
    if (size < ROJO_RELAY_COMPRESS_PIECE_BYTES) continue;
    yield Buffer.concat(parts);
    parts = [];
    size = 0;
  }
  if (size) yield Buffer.concat(parts);
}

/** @param {RelayOptions} o @returns {Relay} */
export function createRelay({ address, port, targetPort, targetHost = ROJO_SERVE_ADDRESS, check, tls = null, onRefuse = () => {}, log = () => {}, stallMs = ROJO_RELAY_STALL_MS }) {
  /** @type {'starting'|'listening'|'failed'|'closed'} */
  let state = 'starting';
  /** @type {string|null} */
  let lastError = null;
  /** @type {Set<net.Socket>} */
  const sockets = new Set();
  /** The Host Rojo accepts (see forwarded). */
  const rojoHost = `${targetHost}:${targetPort}`;

  /** @param {string|undefined} secret @returns {Promise<Verdict>} */
  const judge = async (secret) => {
    try { return await check(secret); } catch (e) { return { ok: false, status: UNAUTHORIZED, why: `the secret could not be checked (${e instanceof Error ? e.message : e})` }; }
  };

  /** @type {http.RequestListener} */
  const onRequest = (req, res) => {
    const { secret, path, shown } = secretOf(req);
    void judge(secret).then((v) => {
      if (!v.ok) {
        onRefuse({ status: v.status, why: v.why, method: String(req.method), path: shown, websocket: false });
        res.writeHead(v.status, { 'content-type': 'application/json', connection: 'close' });
        res.end(JSON.stringify({ error: v.why }));
        req.resume();
        return;
      }
      const upstream = http.request({ host: targetHost, port: targetPort, method: req.method, path, headers: forwarded(req.headers, rojoHost) }, (answer) => {
        const smaller = compression(req, answer);
        const headers = { ...answer.headers };
        if (smaller) { delete headers['content-length']; headers['content-encoding'] = smaller.name; }
        res.writeHead(answer.statusCode ?? BAD_GATEWAY, headers);
        // One that breaks off on either side ends on both (pipeline): Studio must not wait for the rest.
        const ended = () => {};
        if (smaller) pipeline(answer, inPieces, smaller.stream, res, ended); else pipeline(answer, res, ended);
      });
      // Bytes moving on Studio's connection start the clock again.
      res.setTimeout(stallMs, () => {
        log(`a transfer was ended: nothing of it moved for ${Math.round(stallMs / SECOND)} s (${req.method} ${shown})`);
        upstream.destroy();
        res.destroy();
      });
      upstream.on('error', (e) => {
        // Part of an answer never ends as if it were all of it.
        if (res.headersSent) { res.destroy(); return; }
        res.writeHead(BAD_GATEWAY, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: `Rojo did not answer on port ${targetPort}: ${e.message}` }));
      });
      req.pipe(upstream);
    });
  };

  // A WebSocket (Rojo's live sync): checked the same way, then the bytes pass both ways untouched.
  /** @param {http.IncomingMessage} req @param {import('node:stream').Duplex} socket @param {Buffer} head */
  const onUpgrade = (req, socket, head) => {
    socket.on('error', () => {});
    const { secret, path, shown } = secretOf(req);
    void judge(secret).then((v) => {
      if (!v.ok) {
        onRefuse({ status: v.status, why: v.why, method: String(req.method), path: shown, websocket: true });
        socket.end(`HTTP/1.1 ${v.status} ${STATUS_TEXT[v.status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
        return;
      }
      const upstream = net.connect(targetPort, targetHost);
      sockets.add(upstream);
      upstream.on('close', () => sockets.delete(upstream));
      upstream.on('error', () => socket.destroy());
      socket.on('close', () => upstream.destroy());
      upstream.on('connect', () => {
        const lines = [`${req.method} ${path} HTTP/${req.httpVersion}`, `Host: ${rojoHost}`];
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          const name = req.rawHeaders[i].toLowerCase();
          if (name !== ROJO_PLUGIN_SECRET_HEADER && name !== 'host') lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
        }
        upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
        if (head?.length) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
    });
  };

  /** @type {http.Server|null} made on start: plain HTTP, or HTTPS with the hub's certificate */
  let server = null;

  /** @param {{key: string, cert: string}|null} cert */
  function make(cert) {
    const s = cert ? https.createServer(serverOptions(/** @type {*} */ (cert)), onRequest) : http.createServer(onRequest);
    s.on('upgrade', onUpgrade);
    s.on('connection', (c) => { sockets.add(c); c.on('close', () => sockets.delete(c)); });
    // A client that is not TLS, or does not finish the handshake, gets nothing: no HTTP answer in the clear.
    s.on('tlsClientError', (_e, c) => { c.destroy(); });
    // Errors after it listens (a reset connection, accept failing) are logged, never thrown.
    s.on('error', (e) => {
      lastError = e.message;
      if (state === 'listening') log(`relay on ${address}:${port}: ${e.message}`);
    });
    return s;
  }

  return {
    async start() {
      if (state === 'listening') return {};
      /** @type {{key: string, cert: string}|null} */
      let cert = null;
      if (tls) {
        try { cert = await tls(); } catch { cert = null; }
        if (!cert) {
          state = 'failed';
          lastError = 'no certificate';
          return { error: "the hub's certificate for encrypted LAN sync could not be made, and the LAN is never served unencrypted" };
        }
      }
      if (state === 'closed') return { error: 'closed' };
      const s = server ?? make(cert);
      server = s;
      return new Promise((resolve) => {
        const failed = (/** @type {Error} */ e) => {
          state = 'failed';
          lastError = /** @type {*} */ (e).code ?? e.message;
          resolve({ error: `could not listen on ${address}:${port} (${lastError})` });
        };
        s.once('error', failed);
        s.listen(port, address, () => {
          s.off('error', failed);
          state = 'listening';
          lastError = null;
          resolve({});
        });
      });
    },
    close: () => new Promise((resolve) => {
      state = 'closed';
      for (const s of sockets) s.destroy();
      sockets.clear();
      if (!server?.listening) return resolve(undefined);
      server.close(() => resolve(undefined));
    }),
    state: () => state,
    error: () => lastError,
    /** Whether it serves TLS (the LAN). */
    secure: () => Boolean(tls),
    address: () => {
      const a = server?.address();
      return a && typeof a === 'object' ? { address: a.address, port: a.port } : null;
    },
  };
}
