// The doorway's health check asked and timed in a worker thread (app/doorwayProbe.js), so a stalled main thread
// never reads as a silent doorway. Random loopback ports only; the stand-in doorway runs in its own thread, so it
// answers while this test blocks the main one.
// 2026-12-08: the app's main thread was busy about 2 s in every 3 for five minutes, every check timed out on it, and
// the watchdog killed and respawned a healthy doorway four times.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { createDoorwayControl } from '../app/doorwayControl.js';
import { createWorkerProbe } from '../app/doorwayProbe.js';
import { tmpDir } from './helpers.mjs';

const TIMEOUT_MS = 1500;
const BLOCK_MS = TIMEOUT_MS * 4;

// A doorway stand-in in another thread: /__doorway answers (or, with silent, never does).
async function standIn({ silent = false } = {}) {
  const w = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    const http = require('node:http');
    const server = http.createServer((req, res) => {
      if (workerData.silent) return;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ doorway: true, pid: 4242 }));
    });
    server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
  `, { eval: true, workerData: { silent } });
  const port = await new Promise((resolve) => w.once('message', resolve));
  return { port, stop: () => w.terminate() };
}

const control = (port, extra = {}) => createDoorwayControl({
  dataDir: tmpDir(), ports: /** @type {*} */ ({ public: port }), spawn: /** @type {*} */ (() => { throw new Error('no spawn in this test'); }),
  timing: { healthTimeoutMs: TIMEOUT_MS }, ...extra,
});

const block = (ms) => { const end = Date.now() + ms; while (Date.now() < end) { /* the app's main thread, busy */ } };

test('a check asked while the main thread is stalled still sees a healthy doorway; timed on the main thread it did not', async (t) => {
  const door = await standIn();
  const probe = createWorkerProbe();
  t.after(() => { probe.stop(); return door.stop(); });

  const pending = control(door.port, { probe }).health();
  block(BLOCK_MS);
  assert.equal((await pending)?.pid, 4242, 'the worker got the answer in time while this thread was busy');

  // The old measurement: the timeout falls due during the stall, before the answer is read.
  const onMain = control(door.port).health();
  block(BLOCK_MS);
  assert.equal(await onMain, null);
});

test('a doorway that really does not answer is still a miss at once, and a closed port too', async (t) => {
  const silent = await standIn({ silent: true });
  const probe = createWorkerProbe();
  t.after(() => { probe.stop(); return silent.stop(); });
  const c = control(silent.port, { probe });
  const started = Date.now();
  assert.equal(await c.health(), null);
  assert.ok(Date.now() - started < BLOCK_MS, 'no longer than its own timeout');
  assert.equal(c.noFreePorts(), null, 'a timeout is not "no free ports"');

  const closed = await standIn();
  const port = closed.port;
  await closed.stop();
  assert.equal(await control(port, { probe }).health(), null);
});

test('the worker gone: that check is asked on the main thread instead, and said once', async () => {
  const lines = [];
  const probe = { probe: async () => ({ lost: 'exited with code 1' }), stop: () => {} };
  const fetch = /** @type {*} */ (async () => ({ ok: true, status: 200, json: async () => ({ doorway: true, pid: 7 }) }));
  const c = control(1, { probe, fetch, log: (l) => lines.push(l) });
  assert.equal((await c.health())?.pid, 7);
  assert.equal((await c.health())?.pid, 7);
  assert.equal(lines.filter((l) => l.includes('worker')).length, 1);
});
