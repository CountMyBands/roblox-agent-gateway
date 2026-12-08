// @ts-check
// The doorway's health check, timed off the app's main thread. The watchdog
// (doorwayWatchdog.js) asks the doorway's /__doorway every few seconds and
// replaces one that does not answer in time. Timed on the main thread, a check
// failed whenever that thread itself was stalled: the answer sat unread while
// the timeout fell due, so a healthy doorway counted as silent and was killed
// and respawned (2026-12-08, four times in five minutes of a busy app).
//
// So the request and its timeout run in a worker thread, which keeps its own
// event loop while the main thread is busy: "no answer" means the doorway did
// not answer, never that the app could not look. The main thread only reads
// the result when it can. The worker's code is inline (eval), so it loads the
// same way from the package's archive as from a checkout.
import { Worker } from 'node:worker_threads';
import { errorText } from '../src/core/text.js';

// One request: a fresh connection every time (agent: false, Connection: close; see oneShotFetch in doorwayControl.js).
const SOURCE = `
const { parentPort } = require('node:worker_threads');
const http = require('node:http');
const code = (e) => String((e && (e.code || (e.cause && e.cause.code) || e.name)) || 'error');
parentPort.on('message', ({ id, url, timeoutMs }) => {
  let sent = false;
  const done = (m) => { if (!sent) { sent = true; parentPort.postMessage({ id, ...m }); } };
  try {
    const req = http.request(url, { headers: { connection: 'close' }, agent: false, signal: AbortSignal.timeout(timeoutMs) }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', (e) => done({ failure: code(e) }));
      res.on('end', () => done({ status: res.statusCode ?? null, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', (e) => done({ failure: code(e) }));
    req.end();
  } catch (e) { done({ failure: code(e) }); }
});
`;

/**
 * @typedef {{status?: number|null, text?: string, failure?: string, lost?: string}} ProbeResult
 *   status + text: the doorway answered; failure: the error code of a request that got no answer (timeout, refused);
 *   lost: the worker itself went away, so this request was never made
 * @typedef {{probe: (url: string, timeoutMs: number) => Promise<ProbeResult>, stop: () => void}} DoorwayProbe
 */

/** @returns {DoorwayProbe} */
export function createWorkerProbe() {
  /** @type {Worker|null} */
  let worker = null;
  let next = 0;
  /** @type {Map<number, (r: ProbeResult) => void>} */
  const pending = new Map();

  const start = () => {
    const w = new Worker(SOURCE, { eval: true });
    // Never keeps the app running by itself.
    w.unref();
    w.on('message', (/** @type {*} */ m) => {
      const answer = pending.get(m?.id);
      if (!answer) return;
      pending.delete(m.id);
      answer(m);
    });
    /** @param {string} why */
    const lost = (why) => {
      if (worker !== w) return;
      worker = null;
      for (const answer of pending.values()) answer({ lost: why });
      pending.clear();
    };
    w.on('error', (e) => lost(errorText(e)));
    w.on('exit', (exitCode) => lost(`exited with code ${exitCode}`));
    return w;
  };

  return {
    probe(url, timeoutMs) {
      if (!worker) worker = start();
      const w = worker;
      const id = ++next;
      return new Promise((resolve) => {
        pending.set(id, resolve);
        w.postMessage({ id, url, timeoutMs });
      });
    },
    stop() {
      const w = worker;
      worker = null;
      for (const answer of pending.values()) answer({ lost: 'stopped' });
      pending.clear();
      void w?.terminate();
    },
  };
}
