// @ts-check
// TLS on the device port, the paired app's side (DEVICES_LINK_TLS). The hub's
// port takes only TLS on the LAN, so an app that keeps the hub's pin reaches
// the hub over the LAN only through TLS pinned to the hub's certificate
// (tls/hubCert.js pinnedConnect):
// its link (client.js dial), its own requests (the app's /api calls, the
// updater: pinnedFetch) and its window (app/shell.js, the same pin). Nothing
// is sent before the pin matches. Loopback and the tailnet keep their own way
// (Tailscale is encrypted end to end and its serve may not pass TLS through).
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { Readable } from 'node:stream';
import { firstConnect, normalPin, pinnedConnect } from '../tls/hubCert.js';
import { DEVICES_LINK_TLS } from '../constants/devices.js';

const TAILNET_SUFFIX = '.ts.net'; // not-a-rule: Tailscale's MagicDNS names
const TAILNET_V4 = Object.freeze({ first: 100, low: 64, high: 127 }); // not-a-rule: Tailscale's IPv4 range, 100.64.0.0/10
const TAILNET_V6 = 'fd7a:115c:a1e0:'; // not-a-rule: Tailscale's IPv6 range, fd7a:115c:a1e0::/48
const HTTPS_PORT = 443; // not-a-rule: the default https port
const NO_BODY = new Set([204, 304]); // not-a-rule: HTTP statuses that carry no body

/** @param {string} host */
function isLoopback(host) {
  if (host === 'localhost' || host === '::1') return true;
  return net.isIPv4(host) && host.startsWith('127.');
}

/** @param {string} host */
function isTailnet(host) {
  const h = host.toLowerCase();
  if (h.endsWith(TAILNET_SUFFIX)) return true;
  if (h.startsWith(TAILNET_V6)) return true;
  if (!net.isIPv4(h)) return false;
  const [a, b] = h.split('.').map(Number);
  return a === TAILNET_V4.first && b >= TAILNET_V4.low && b <= TAILNET_V4.high;
}

/**
 * Whether this pairing reaches the hub at url over pinned TLS: a pin is kept,
 * and url is a plain ws:// or http:// address that is neither this machine nor
 * the tailnet (the hub's port takes only TLS there: DEVICES_LINK_TLS).
 * @param {string} url @param {{hubPin?: string|null}|null|undefined} p
 */
export function tlsFor(url, p) {
  if (!DEVICES_LINK_TLS || !normalPin(p?.hubPin)) return false;
  return onLan(url);
}

/**
 * A plain ws:// or http:// address that is neither this machine nor the tailnet: the hub takes only TLS there.
 * @param {string} url
 */
export function onLan(url) {
  /** @type {URL} */
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'ws:' && u.protocol !== 'http:') return false;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  return !isLoopback(host) && !isTailnet(host);
}

/** The same address over TLS: ws:// → wss://, http:// → https://. @param {string} url */
export const secureUrl = (url) => url.replace(/^ws:/, 'wss:').replace(/^http:/, 'https:');

/** Host and port of a URL, for pinnedConnect. @param {string} url */
export function hostPort(url) {
  const u = new URL(url);
  return { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port) || HTTPS_PORT };
}

/**
 * A fetch that goes to the hub over TLS pinned to pin() for https:// addresses
 * that aren't loopback or the tailnet; anything else goes to fallback. It
 * resolves to a real Response (streamed body), so callers don't change.
 * @param {{pin: () => (string|null|Promise<string|null>), fallback?: typeof fetch, connect?: (o: tls.ConnectionOptions) => tls.TLSSocket}} o
 * @returns {(url: string|URL, init?: RequestInit) => Promise<Response>}
 */
export function pinnedFetch({ pin, fallback = fetch, connect = tls.connect }) {
  return async (input, init = {}) => {
    const url = String(input);
    const u = new URL(url);
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (u.protocol !== 'https:' || isLoopback(host) || isTailnet(host)) return fallback(input, init);
    const want = normalPin(await pin());
    // An https:// hub address with no pin: never a CA check in its place, the pinned way only.
    const socket = await pinnedConnect({ host, port: Number(u.port) || HTTPS_PORT, pin: want, connect });
    return requestOn(socket, u, init);
  };
}

/**
 * Pairing on the LAN (the hub takes only TLS there, DEVICES_LINK_TLS): the request goes over TLS before this machine
 * holds a pin, and the answer comes with the pin of the certificate the hub showed, for the caller to check.
 * @param {{connect?: (o: tls.ConnectionOptions) => tls.TLSSocket}} [o]
 * @returns {(url: string, init?: RequestInit) => Promise<{response: Response, pin: string|null}>}
 */
export function firstFetch({ connect = tls.connect } = {}) {
  return async (url, init = {}) => {
    const u = new URL(secureUrl(url));
    const { socket, pin } = await firstConnect({ ...hostPort(u.href), connect });
    return { response: await requestOn(socket, u, init), pin };
  };
}

/**
 * One HTTP request over a TLS socket already open to the hub, as a Response (streamed body).
 * @param {tls.TLSSocket} socket @param {URL} u @param {RequestInit} init @returns {Promise<Response>}
 */
function requestOn(socket, u, init) {
  const host = u.hostname.replace(/^\[|\]$/g, '');
  return new Promise((resolve, reject) => {
    const signal = init.signal ?? null;
    const why = () => (signal?.reason instanceof Error ? signal.reason : new Error('aborted'));
    // Timed out during the pinned connect: fail the fetch here. Destroying a request with no 'error' listener yet threw
    // the TimeoutError at the process (the Mac's 2026-12-05 uncaught errors, the 3.0.74 error box) and never settled.
    if (signal?.aborted) { socket.destroy(); reject(why()); return; }
    /** @type {Record<string, string>} */
    const headers = {};
    new Headers(init.headers ?? {}).forEach((value, name) => { headers[name] = value; });
    const req = http.request({ host, port: Number(u.port) || HTTPS_PORT, path: `${u.pathname}${u.search}`, method: init.method ?? 'GET', headers, createConnection: () => socket });
    // No agent: with one (even agent: false) Node dials the address itself and createConnection is never used.
    /** @type {http.IncomingMessage|null} the answer, once its headers are in */
    let answer = null;
    // The caller's time limit covers the whole answer: one that stops halfway ends the body with the limit's error.
    const abort = () => { if (answer) { answer.destroy(why()); socket.destroy(); } else req.destroy(why()); };
    signal?.addEventListener('abort', abort, { once: true });
    // on, not once: a second error after the first (the socket going too) must not reach the process.
    req.on('error', (e) => { signal?.removeEventListener('abort', abort); socket.destroy(); reject(e); });
    req.once('response', (res) => {
      answer = res;
      // The body's reader hears an error itself (Readable.toWeb); with no body to read, nobody must.
      res.on('error', () => {});
      res.once('end', () => socket.destroy());
      res.once('close', () => { signal?.removeEventListener('abort', abort); socket.destroy(); });
      const status = res.statusCode ?? 0;
      /** @type {[string, string][]} */
      const pairs = [];
      for (const [name, value] of Object.entries(res.headers)) {
        if (value === undefined) continue;
        for (const v of Array.isArray(value) ? value : [value]) pairs.push([name, String(v)]);
      }
      const body = NO_BODY.has(status) || init.method === 'HEAD' ? null : /** @type {ReadableStream} */ (Readable.toWeb(res));
      if (!body) res.resume();
      resolve(new Response(body, { status, statusText: res.statusMessage ?? '', headers: pairs }));
    });
    const payload = init.body;
    if (payload === undefined || payload === null) req.end();
    else if (typeof payload === 'string' || payload instanceof Uint8Array) req.end(payload);
    else { req.destroy(); reject(new TypeError('pinnedFetch sends text or bytes only')); }
  });
}
