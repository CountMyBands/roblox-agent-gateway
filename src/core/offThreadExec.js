// @ts-check
// Process starts on a worker thread (APP_EXEC_OFF_MAIN_THREAD): execFile for the gateway's git reads, and the process
// runner (src/machines/hosts/run.js, src/core/childRun.js) for PowerShell, sh and every other tool the app runs.
//
// On Windows, child_process.spawn creates the process synchronously on the thread that calls it, and on the hub that
// took seconds at a time (the numbers are in APP_EXEC_OFF_MAIN_THREAD's note). On the main thread that froze the window
// and every agent's call for as long. A worker thread has its own event loop, so there only the worker waits; the main
// thread gets the answer as a message.
//
// One worker, started on first use; it keeps the process running only while a call waits for it. The worker's code is
// inline (eval), so it loads the same way from the package's archive as from a checkout; the runner's part is
// runChild's own source. A worker that goes away fails the calls it held; the next call starts a new one.
import { execFile } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { APP_EXEC_OFF_MAIN_THREAD } from '../constants/app.js';
import { runChild } from './childRun.js';

const SOURCE = `
const { parentPort } = require('node:worker_threads');
const { execFile, spawn } = require('node:child_process');
const runChild = ${runChild.toString()};
const failure = (e) => ({ message: String((e && e.message) || e), code: (e && e.code) ?? null, killed: Boolean(e && e.killed), signal: (e && e.signal) ?? null });
const handlers = {
  exec: ({ file, args, options }, reply) => execFile(file, args, { ...options, windowsHide: true }, (error, stdout, stderr) =>
    reply({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), error: error ? failure(error) : null })),
  run: ({ command, args, limits, options }, reply) => {
    const input = options.input ? Buffer.from(options.input.buffer, options.input.byteOffset, options.input.byteLength) : null;
    runChild(spawn, limits, command, args, { ...options, input }).then((result) => reply({ result }), (e) => reply({ error: failure(e) }));
  },
};
parentPort.on('message', ({ id, kind, ...call }) => {
  const reply = (m) => parentPort.postMessage({ id, ...m });
  try { handlers[kind](call, reply); } catch (e) { reply({ error: failure(e) }); }
});
`;

/** @typedef {(error: (Error & {code?: *, killed?: boolean, signal?: *})|null, stdout: string, stderr: string) => void} ExecCallback */
/** @typedef {{cwd?: string, timeout?: number, maxBuffer?: number, windowsHide?: boolean, env?: NodeJS.ProcessEnv}} ExecOptions */

/** @type {Worker|null} */
let worker = null;
let next = 0;
/** @type {Map<number, (reply: *) => void>} */
const pending = new Map();

/** @param {*} e */
const asError = (e) => Object.assign(new Error(e.message), { code: e.code ?? undefined, killed: e.killed, signal: e.signal ?? undefined });

function start() {
  const w = new Worker(SOURCE, { eval: true });
  w.unref();
  w.on('message', (/** @type {*} */ m) => {
    const answer = pending.get(m?.id);
    if (!answer) return;
    pending.delete(m.id);
    if (!pending.size) w.unref();
    answer(m);
  });
  /** @param {string} why */
  const lost = (why) => {
    if (worker !== w) return;
    worker = null;
    for (const [id, answer] of [...pending]) { pending.delete(id); answer({ error: { message: `the process worker went away (${why})` } }); }
  };
  w.on('error', (e) => lost(String(e?.message ?? e)));
  w.on('exit', (code) => lost(`exit code ${code}`));
  return w;
}

/**
 * One call to the worker; answers its reply ({error} when the worker could not take it or went away).
 * @param {string} kind @param {object} call @param {(reply: *) => void} answer
 */
function send(kind, call, answer) {
  const id = ++next;
  pending.set(id, answer);
  try {
    worker ??= start();
    worker.ref(); // held only while a call waits: a script never exits under an unanswered call, the app never stays up for an idle worker
    worker.postMessage({ id, kind, ...call });
  } catch (e) {
    pending.delete(id);
    answer({ error: { message: String(/** @type {*} */ (e)?.message ?? e), code: /** @type {*} */ (e)?.code ?? null } });
  }
}

/**
 * execFile(file, args, options, callback), the process started off the main thread (APP_EXEC_OFF_MAIN_THREAD; when off,
 * the plain execFile). Output is text; error.code, error.killed and error.signal as execFile sets them.
 * @param {string} file @param {string[]} args @param {ExecOptions} options @param {ExecCallback} callback
 */
export function execFileOffThread(file, args, options, callback) {
  if (!APP_EXEC_OFF_MAIN_THREAD) {
    execFile(file, args, { ...options, encoding: 'utf8', windowsHide: true }, (error, stdout, stderr) => callback(error, String(stdout), String(stderr)));
    return;
  }
  send('exec', { file, args, options: { ...options, encoding: 'utf8' } }, (m) => callback(m.error ? asError(m.error) : null, m.stdout ?? '', m.stderr ?? ''));
}

/**
 * runChild (src/core/childRun.js) with the real spawn on the worker thread: the same answer, a binary stdout as a
 * Buffer again, and a start that failed (ENOENT and the like) as the same rejection.
 * @param {import('./childRun.js').ChildLimits} limits @param {string} command @param {string[]} args
 * @param {import('./childRun.js').ChildOptions} options
 * @returns {Promise<import('./childRun.js').ChildResult>}
 */
export function runOffThread(limits, command, args, options) {
  return new Promise((resolve, reject) => {
    send('run', { command, args, limits, options }, (m) => {
      if (m.error) { reject(asError(m.error)); return; }
      const r = m.result;
      resolve(typeof r.stdout === 'string' ? r : { ...r, stdout: Buffer.from(r.stdout.buffer, r.stdout.byteOffset, r.stdout.byteLength) });
    });
  });
}

/** For tests: how many calls wait for the worker. */
export const offThreadPending = () => pending.size;
