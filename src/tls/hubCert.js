// @ts-check
// The hub's certificate and the pin that goes with it (the user, Q17: Rojo sync
// over the LAN is encrypted, by default). Studio's own HTTP client can't pin a
// certificate and refuses a self-signed one, so the encrypted hop is between
// the gateway's own processes: the hub's LAN relay (features/rojo/relay.js)
// serves TLS with this certificate, and the app on a machine paired by code
// (devices/rojoForward.js) connects with pinnedConnect(), which accepts only
// a certificate whose SHA-256 fingerprint is the pin it was given at pairing
// (machines/pairing.js). No CA, no browser warnings.
//
// The certificate is made once, on first need, with Node's crypto alone (no
// new dependency): an ECDSA key (NETWORK_HUB_CERT_CURVE), a minimal X.509 v3
// certificate written out in DER here and signed with that key, ending at
// NETWORK_HUB_CERT_NOT_AFTER. It is kept as NETWORK_HUB_CERT_FILE in the data
// folder; its private key only in the secret store
// (NETWORK_HUB_CERT_KEY_SECRET_NAME). It is never rotated by itself: a
// missing or mismatched key or file makes a new one, and machines paired with
// the old pin must be paired again (their app says so).
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { MemorySecretStore, SecretsUnavailable } from '../secrets/index.js';
import {
  NETWORK_HUB_CERT_COMMON_NAME, NETWORK_HUB_CERT_CURVE, NETWORK_HUB_CERT_FILE, NETWORK_HUB_CERT_KEY_SECRET_NAME, NETWORK_HUB_CERT_NOT_AFTER,
  NETWORK_HUB_TLS_CONNECT_TIMEOUT_MS, NETWORK_HUB_TLS_MIN_VERSION,
} from '../constants/network.js';
import { writeFileAtomic } from '../core/files.js';

/**
 * @typedef {{cert: string, key: string, pin: string}} HubCert  PEM certificate, PEM private key (pkcs8), the pin (sha256 hex)
 * @typedef {{ensure: () => Promise<HubCert|null>, pin: () => string|null}} HubCertSource
 *   ensure: the certificate, made or loaded once (null only when it could not be made at all); pin: the pin once ensure() has run, else null
 */

// ------------------------------------------------------------ DER, just enough for one certificate

const TAG = Object.freeze({ BOOLEAN: 0x01, INTEGER: 0x02, BIT_STRING: 0x03, OCTET_STRING: 0x04, OID: 0x06, UTF8: 0x0c, UTC_TIME: 0x17, GENERALIZED_TIME: 0x18, SEQUENCE: 0x30, SET: 0x31, EXPLICIT_0: 0xa0, EXPLICIT_3: 0xa3 }); // not-a-rule: ASN.1 DER tags
const BYTE = 256; // not-a-rule: values per byte
const SHORT_LENGTH = 0x80; // not-a-rule: DER: lengths below this are one byte; the long form sets this bit
const HIGH_BIT = 0x80; // not-a-rule: the sign bit of a DER integer, the "more" bit of an OID part
const OID_PART = 0x80; // not-a-rule: an OID part carries 7 bits per byte
const OID_FIRST = 40; // not-a-rule: X.690: the first two OID arcs share one byte (40 * a + b)
const VERSION_3 = 2; // not-a-rule: X.509 v3 is written as 2
const SERIAL_BYTES = 16; // not-a-rule: a random positive serial (RFC 5280: at most 20 octets)
const UTC_TIME_UNTIL = 2050; // not-a-rule: RFC 5280 4.1.2.5: UTCTime through 2049, GeneralizedTime from 2050
const PEM_LINE = 64; // not-a-rule: PEM's base64 line width
const FALSE_TRUE = Object.freeze([0x00, 0xff]); // not-a-rule: DER BOOLEAN false, true

const OIDS = Object.freeze({
  ecdsaWithSha256: '1.2.840.10045.4.3.2',
  commonName: '2.5.4.3',
  basicConstraints: '2.5.29.19',
});

/** @param {number} n */
function lengthBytes(n) {
  if (n < SHORT_LENGTH) return Buffer.from([n]);
  /** @type {number[]} */
  const bytes = [];
  for (let v = n; v > 0; v = Math.floor(v / BYTE)) bytes.unshift(v % BYTE);
  return Buffer.from([SHORT_LENGTH | bytes.length, ...bytes]);
}

/** @param {number} tag @param {...Buffer} parts */
const der = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), lengthBytes(body.length), body]);
};

/** @param {string} dotted */
function oid(dotted) {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  /** @type {number[]} */
  const out = [a * OID_FIRST + b];
  for (const n of rest) {
    /** @type {number[]} */
    const part = [];
    let v = n;
    do { part.unshift(v % OID_PART); v = Math.floor(v / OID_PART); } while (v > 0);
    for (let i = 0; i < part.length - 1; i++) part[i] |= HIGH_BIT;
    out.push(...part);
  }
  return der(TAG.OID, Buffer.from(out));
}

/** A positive DER integer from big-endian bytes. @param {Buffer} bytes */
function integer(bytes) {
  let b = bytes;
  while (b.length > 1 && b[0] === 0 && !(b[1] & HIGH_BIT)) b = b.subarray(1);
  return der(TAG.INTEGER, b[0] & HIGH_BIT ? Buffer.concat([Buffer.from([0]), b]) : b);
}

/** @param {Date} d */
function time(d) {
  const iso = d.toISOString().replace(/[-:T]/g, '').replace(/\.\d+Z$/, 'Z'); // YYYYMMDDHHMMSSZ
  return d.getUTCFullYear() < UTC_TIME_UNTIL ? der(TAG.UTC_TIME, Buffer.from(iso.slice(2), 'ascii')) : der(TAG.GENERALIZED_TIME, Buffer.from(iso, 'ascii'));
}

/** @param {string} cn */
const name = (cn) => der(TAG.SEQUENCE, der(TAG.SET, der(TAG.SEQUENCE, oid(OIDS.commonName), der(TAG.UTF8, Buffer.from(cn, 'utf8')))));

/** @param {Buffer} bytes */
const pem = (bytes) => `-----BEGIN CERTIFICATE-----\n${bytes.toString('base64').match(new RegExp(`.{1,${PEM_LINE}}`, 'g'))?.join('\n')}\n-----END CERTIFICATE-----\n`;

// ------------------------------------------------------------ the certificate

/** A pin as the apps compare it: lowercase hex, no colons. @param {*} value @returns {string|null} */
export function normalPin(value) {
  const s = String(value ?? '').replace(/:/g, '').trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(s) ? s : null; // not-a-rule: a SHA256 digest is 64 hex characters
}

/** The pin of a PEM certificate: its SHA256 fingerprint. @param {string} certPem */
export const pinOf = (certPem) => /** @type {string} */ (normalPin(new crypto.X509Certificate(certPem).fingerprint256));

/**
 * A new self-signed certificate (ECDSA, NETWORK_HUB_CERT_CURVE) and its key.
 * @param {{commonName?: string, now?: Date}} [o] @returns {HubCert}
 */
export function makeSelfSignedCert({ commonName = NETWORK_HUB_CERT_COMMON_NAME, now = new Date() } = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: NETWORK_HUB_CERT_CURVE });
  const serial = crypto.randomBytes(SERIAL_BYTES);
  serial[0] &= ~HIGH_BIT & (BYTE - 1);
  const algorithm = der(TAG.SEQUENCE, oid(OIDS.ecdsaWithSha256));
  // basicConstraints, critical, cA left at its default (false): an end certificate that signs nothing.
  const extensions = der(TAG.EXPLICIT_3, der(TAG.SEQUENCE, der(TAG.SEQUENCE,
    oid(OIDS.basicConstraints), der(TAG.BOOLEAN, Buffer.from([FALSE_TRUE[1]])), der(TAG.OCTET_STRING, der(TAG.SEQUENCE)))));
  const tbs = der(TAG.SEQUENCE,
    der(TAG.EXPLICIT_0, integer(Buffer.from([VERSION_3]))),
    integer(serial),
    algorithm,
    name(commonName),
    der(TAG.SEQUENCE, time(now), time(new Date(NETWORK_HUB_CERT_NOT_AFTER))),
    name(commonName),
    publicKey.export({ type: 'spki', format: 'der' }),
    extensions);
  const signature = crypto.sign('sha256', tbs, privateKey);
  const cert = pem(der(TAG.SEQUENCE, tbs, algorithm, der(TAG.BIT_STRING, Buffer.from([0]), signature)));
  const key = String(privateKey.export({ type: 'pkcs8', format: 'pem' }));
  return { cert, key, pin: pinOf(cert) };
}

/** Whether a key and a certificate belong together, and the certificate is self-signed by it. @param {string} cert @param {string} key */
function matches(cert, key) {
  try {
    const x = new crypto.X509Certificate(cert);
    return x.checkPrivateKey(crypto.createPrivateKey(key)) && x.verify(x.publicKey);
  } catch { return false; }
}

/**
 * The hub's certificate: loaded from the data folder and the secret store,
 * or made once when either is missing or they don't match. A secret store
 * that can't be used gives one for this run only (nothing is written).
 * @param {{dataDir: string, secrets?: import('../secrets/index.js').SecretStore|null, activity?: {event: (e: *) => *}|null, now?: () => number}} o
 * @returns {HubCertSource}
 */
export function createHubCert({ dataDir, secrets = null, activity = null, now = Date.now }) {
  const file = path.join(dataDir, NETWORK_HUB_CERT_FILE);
  /** @type {Promise<HubCert|null>|null} */
  let loading = null;
  /** @type {HubCert|null} */
  let current = null;
  /** @param {string} message */
  const say = (message) => { try { activity?.event({ type: 'network', message }); } catch { /* a listener's problem */ } };

  async function load() {
    const store = secrets ?? new MemorySecretStore();
    /** @type {string|null} */
    let key = null;
    let kept = true;
    try { key = await store.get(NETWORK_HUB_CERT_KEY_SECRET_NAME); } catch (e) {
      if (!(e instanceof SecretsUnavailable)) throw e;
      kept = false;
    }
    /** @type {string|null} */
    let cert = null;
    try { cert = fs.readFileSync(file, 'utf8'); } catch { cert = null; }
    if (kept && key && cert && matches(cert, key)) return { cert, key, pin: pinOf(cert) };

    const made = makeSelfSignedCert({ now: new Date(now()) });
    if (!kept) {
      say(`made a certificate for encrypted LAN sync for this run only: the secret store can't keep its key (machines paired by code sync over the LAN again once it can)`);
      return made;
    }
    // The key first, then the file: a file without its key is never left behind.
    await store.set(NETWORK_HUB_CERT_KEY_SECRET_NAME, made.key);
    fs.mkdirSync(dataDir, { recursive: true });
    writeFileAtomic(file, made.cert);
    say(cert || key
      ? `made a new certificate for encrypted LAN sync (the old ${cert ? 'key' : 'certificate'} was missing or did not match): machines paired by code must be paired again to sync over the LAN`
      : 'made the certificate for encrypted LAN sync; machines paired by code get its pin when they pair or next connect');
    return made;
  }

  return {
    ensure() {
      loading ??= load().then((c) => { current = c; return c; }, (e) => {
        say(`could not make the certificate for encrypted LAN sync: ${e instanceof Error ? e.message : e}`);
        loading = null;
        return null;
      });
      return loading;
    },
    pin: () => current?.pin ?? null,
  };
}

// ------------------------------------------------------------ the pinned client

/** The hub's certificate is not the one this machine was paired with. */
export class PinMismatch extends Error {
  /** @param {string} message */
  constructor(message) { super(message); this.name = 'PinMismatch'; }
}

/**
 * A TLS connection to the hub that is handed over only once the hub's
 * certificate is the pinned one; nothing is sent before that. Any other
 * certificate (or none) ends it with PinMismatch. CA checks are off because
 * the pin replaces them: it is stricter than any CA.
 * @param {{host: string, port: number, pin: string|null, connect?: (o: tls.ConnectionOptions) => tls.TLSSocket, timeoutMs?: number}} o
 *   connect: tls.connect (tests map the address to loopback)
 * @returns {Promise<tls.TLSSocket>}
 */
export function pinnedConnect({ host, port, pin, connect = tls.connect, timeoutMs = NETWORK_HUB_TLS_CONNECT_TIMEOUT_MS }) {
  const want = normalPin(pin);
  if (!want) return Promise.reject(new PinMismatch('this machine has no pin for the hub\'s certificate yet: it gets one when it pairs'));
  return tlsTo({ host, port, connect, timeoutMs, check: (got) => got === want });
}

/**
 * The TLS connection pairing makes before this machine holds a pin: any certificate, and the caller gets its pin to
 * check against the one the hub answers with (pair in devices/client.js). Nothing but the pairing request goes over it.
 * @param {{host: string, port: number, connect?: (o: tls.ConnectionOptions) => tls.TLSSocket, timeoutMs?: number}} o
 * @returns {Promise<{socket: tls.TLSSocket, pin: string|null}>}
 */
export async function firstConnect({ host, port, connect = tls.connect, timeoutMs = NETWORK_HUB_TLS_CONNECT_TIMEOUT_MS }) {
  const socket = await tlsTo({ host, port, connect, timeoutMs, check: () => true });
  return { socket, pin: normalPin(socket.getPeerCertificate()?.fingerprint256) };
}

/**
 * @param {{host: string, port: number, connect: (o: tls.ConnectionOptions) => tls.TLSSocket, timeoutMs: number, check: (pin: string|null) => boolean}} o
 * @returns {Promise<tls.TLSSocket>}
 */
function tlsTo({ host, port, connect, timeoutMs, check }) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port, rejectUnauthorized: false, minVersion: /** @type {tls.SecureVersion} */ (NETWORK_HUB_TLS_MIN_VERSION), ...(net.isIP(host) ? {} : { servername: host }) });
    const timer = setTimeout(() => { socket.destroy(); reject(new Error(`the hub at ${host}:${port} did not finish TLS within ${Math.round(timeoutMs / 1000)} s`)); }, timeoutMs); // not-a-rule: ms per second
    timer.unref?.();
    socket.once('error', (e) => { clearTimeout(timer); reject(e); });
    socket.once('secureConnect', () => {
      clearTimeout(timer);
      const got = normalPin(socket.getPeerCertificate()?.fingerprint256);
      if (!check(got)) {
        socket.destroy();
        reject(new PinMismatch(`the hub at ${host}:${port} showed a certificate that is not the one this machine was paired with; pair this machine again`));
        return;
      }
      resolve(socket);
    });
  });
}

/** The TLS options the hub's relay serves with. @param {HubCert} c */
export const serverOptions = (c) => ({ key: c.key, cert: c.cert, minVersion: /** @type {tls.SecureVersion} */ (NETWORK_HUB_TLS_MIN_VERSION) });
