// @ts-check
// The transfer relay: the HTTP endpoint Studios POST serialized copies to and
// GET them back from. It listens on 127.0.0.1 only (NETWORK_LOOPBACK_ONLY);
// remote machines reach it through their app's forward or Tailscale
// serve, never the open LAN. Every route needs the token the gateway writes
// into the Luau it runs, sent in a header and compared in constant time.
// The same routes can be mounted on another app (v2 also mounted them on the
// gateway port) through relayRouter().
// v2: server.js transferRouter, relayApp, relayServer.
import crypto from 'node:crypto';
import express from 'express';
import { errorText } from '../../machines/backend.js';
import { NETWORK_LOOPBACK_ONLY } from '../../constants/network.js';
import {
  TRANSFER_RELAY_CONSUME_ON_GET, TRANSFER_RELAY_MAX_MB, TRANSFER_RELAY_REQUIRE_TOKEN, TRANSFER_RELAY_TOKEN_HEADER, TRANSFER_RELAY_TTL_HOURS,
  TRANSFER_SAVED_KEY_HEADER,
} from '../../constants/transfer.js';

// HTTP status codes (protocol, not policy).
const OK = 200; // not-a-rule: HTTP status
const CREATED = 201; // not-a-rule: HTTP status
const BAD_REQUEST = 400; // not-a-rule: HTTP status
const UNAUTHORIZED = 401; // not-a-rule: HTTP status
const NOT_FOUND = 404; // not-a-rule: HTTP status

/**
 * @typedef {import('./store.js').TransferStore} TransferStore
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {{url: string, port: number, host: string, close: () => Promise<void>}} RunningRelay
 */

/** Whether the header's token matches, in constant time. @param {*} given @param {string} expected */
export function tokenMatches(given, expected) {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(String(expected ?? ''));
  return b.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * The /transfer routes.
 * @param {{store: TransferStore, activity: Activity, getToken: () => string}} o
 */
export function relayRouter({ store, activity, getToken }) {
  const router = express.Router();
  router.use((req, res, next) => {
    // Header only: a token in the URL ends up in logs and proxies.
    if (!TRANSFER_RELAY_REQUIRE_TOKEN || tokenMatches(req.get(TRANSFER_RELAY_TOKEN_HEADER), getToken())) return next();
    const d = activity.decide({
      constant: 'transfer.TRANSFER_RELAY_REQUIRE_TOKEN', action: 'refuse',
      summary: `Relay refused ${req.method} ${req.path}: missing or wrong ${TRANSFER_RELAY_TOKEN_HEADER}`,
      detail: { method: req.method, path: req.path },
    });
    res.status(UNAUTHORIZED).json({ error: `missing or invalid X-Transfer-Token (${d.constant})` });
  });
  router.get('/ping', (_req, res) => { res.json({ ok: true, ttlHours: TRANSFER_RELAY_TTL_HOURS }); });
  router.get('/', (_req, res) => { res.json({ transfers: store.list() }); });
  router.post('/', express.raw({ type: () => true, limit: `${TRANSFER_RELAY_MAX_MB}mb` }), (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return void res.status(BAD_REQUEST).json({ error: 'empty body' });
    const meta = store.put(req.body, { name: req.query.name, source: req.query.source });
    activity.event({ type: 'transfer', message: `stored ${meta.bytes} bytes as ${meta.key}${meta.name ? ` (${meta.name})` : ''}${meta.source ? ` from ${meta.source}` : ''}` });
    res.status(CREATED).json(meta);
  });
  router.get('/:key', (req, res) => {
    const found = store.get(req.params.key);
    if (!found) return void res.status(NOT_FOUND).json({ error: 'no such transfer' });
    res.set('content-type', 'application/octet-stream');
    res.set('x-transfer-bytes', String(found.meta.bytes));
    res.send(found.bytes);
    if (TRANSFER_RELAY_CONSUME_ON_GET && req.query.consume === '1') store.delete(req.params.key);
  });
  router.delete('/:key', (req, res) => {
    const deleted = store.delete(req.params.key);
    if (deleted) activity.event({ type: 'transfer', message: `deleted ${req.params.key}` });
    res.status(deleted ? OK : NOT_FOUND).json({ deleted, key: req.params.key });
  });
  return router;
}

/**
 * GET /saved: one save_instances call's files as a tar, for the agent on another PC that made it. Its own key opens it.
 * @param {{saved: import('./saved.js').SavedSets, activity: Activity}} o
 */
export function savedRouter({ saved, activity }) {
  const router = express.Router();
  router.get('/', (req, res) => {
    const set = saved.open(req.get(TRANSFER_SAVED_KEY_HEADER));
    if (!set) return void res.status(NOT_FOUND).json({ error: `no saved files for this ${TRANSFER_SAVED_KEY_HEADER}: it is wrong, or they expired; save them again` });
    res.set('content-type', 'application/x-tar');
    res.set('content-length', String(saved.tarBytes(set)));
    saved.sendTar(set, res).catch((e) => { activity.event({ type: 'transfer', message: `sending saved files broke off: ${errorText(e)}` }); });
  });
  return router;
}

/**
 * Starts the relay's own listener. port 0 picks a free port (tests).
 * @param {{store: TransferStore, saved?: import('./saved.js').SavedSets, activity: Activity, getToken: () => string, port: number}} o
 * @returns {Promise<RunningRelay>}
 */
export async function startRelay({ store, saved, activity, getToken, port }) {
  const app = express();
  app.disable('x-powered-by');
  app.use('/transfer', relayRouter({ store, activity, getToken }));
  if (saved) app.use('/saved', savedRouter({ saved, activity }));
  app.use((_req, res) => { res.status(NOT_FOUND).json({ error: 'agent gateway transfer relay' }); });
  // The relay never binds beyond this PC, whatever the constant says about the rest.
  const host = '127.0.0.1';
  if (!NETWORK_LOOPBACK_ONLY) activity.event({ type: 'transfer', message: 'the relay listens on 127.0.0.1 only; remote machines reach it through their app\'s forward or Tailscale serve' });
  /** @type {import('node:http').Server} */
  const http = await new Promise((resolve, reject) => {
    const s = app.listen(port, host, () => resolve(s));
    s.once('error', reject);
  });
  http.on('error', (e) => activity.event({ type: 'transfer', message: `relay listener failed: ${errorText(e)}` }));
  const address = http.address();
  const actual = typeof address === 'object' && address ? address.port : port;
  return {
    url: `http://${host}:${actual}`,
    port: actual,
    host,
    close: () => new Promise((resolve) => {
      http.closeAllConnections?.();
      http.close(() => resolve());
    }),
  };
}
