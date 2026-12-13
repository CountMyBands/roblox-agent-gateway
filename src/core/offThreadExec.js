// @ts-check
// execFile with the process started on a worker thread (APP_EXEC_OFF_MAIN_THREAD).
//
// On Windows, child_process.spawn creates the process synchronously on the thread that calls it, and on the hub that
// took seconds at a time (the numbers are in APP_EXEC_OFF_MAIN_THREAD's note). On the main thread that froze the window
// and every agent's call for as long. A worker thread has its own event loop, so there only the worker waits; the main
// thread gets the answer as a message.
//
// One worker, started on first use; it keeps the process running only while a call waits for it. The worker's code is inline (eval),
// so it loads the same way from the package's archive as from a checkout. Same callback as execFile: (error, stdout,
// stderr), with error.code, error.killed and error.signal as execFile sets them. A worker that goes away fails the
// calls it held (as a git that could not run); the next call starts a new one.
import { execFile } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { APP_EXEC_OFF_MAIN_THREAD } from '../constants/app.js';

const SOURCE = `
const { parentPort } = require('node:worker_threads');
const { execFile } = require('node:child_process');
parentPort.on('message', ({ id, file, args, options }) => {
  try {
    execFile(file, args, { ...options, windowsHide: true }, (error, stdout, stderr) => {
      parentPort.postMessage({ id, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''),
        error: error ? { message: String(error.message), code: error.code ?? null, killed: Boolean(error.killed), signal: error.signal ?? null } : null });
    });
  } catch (e) {
    parentPort.postMessage({ id, stdout: '', stderr: '', error: { message: String(e && e.message || e), code: (e && e.code) ?? null, killed: false, signal: null } });
  }
});
`;

/** @typedef {(error: (Error & {code?: *, killed?: boolean, signal?: *})|null, stdout: string, stderr: string) => void} ExecCallback */
/** @typedef {{cwd?: string, timeout?: number, maxBuffer?: number, windowsHide?: boolean, env?: NodeJS.ProcessEnv}} ExecOptions */

/** @type {Worker|null} */
let worker = null;
let next = 0;
/** @type {Map<number, ExecCallback>} */
const pending = new Map();

/** @param {*} e */
const asError = (e) => Object.assign(new Error(e.message), { code: e.code ?? undefined, killed: e.killed, signal: e.signal ?? undefined });

function start() {
  const w = new Worker(SOURCE, { eval: true });
  w.unref();
  w.on('message', (/** @type {*} */ m) => {
    const cb = pending.get(m?.id);
    if (!cb) return;
    pending.delete(m.id);
    if (!pending.size) w.unref();
    cb(m.error ? asError(m.error) : null, m.stdout, m.stderr);
  });
  /** @param {string} why */
  const lost = (why) => {
    if (worker !== w) return;
    worker = null;
    for (const [id, cb] of [...pending]) { pending.delete(id); cb(new Error(`the process worker went away (${why})`), '', ''); }
  };
  w.on('error', (e) => lost(String(e?.message ?? e)));
  w.on('exit', (code) => lost(`exit code ${code}`));
  return w;
}

/**
 * execFile(file, args, options, callback), the process started off the main thread (APP_EXEC_OFF_MAIN_THREAD; when off,
 * the plain execFile). Output is text.
 * @param {string} file @param {string[]} args @param {ExecOptions} options @param {ExecCallback} callback
 */
export function execFileOffThread(file, args, options, callback) {
  if (!APP_EXEC_OFF_MAIN_THREAD) {
    execFile(file, args, { ...options, encoding: 'utf8', windowsHide: true }, (error, stdout, stderr) => callback(error, String(stdout), String(stderr)));
    return;
  }
  const id = ++next;
  pending.set(id, callback);
  try {
    worker ??= start();
    worker.ref(); // held only while a call waits: a script never exits under an unanswered call, the app never stays up for an idle worker
    worker.postMessage({ id, file, args, options: { ...options, encoding: 'utf8' } });
  } catch (e) {
    pending.delete(id);
    callback(/** @type {Error} */ (e), '', '');
  }
}

/** For tests: how many calls wait for the worker. */
export const offThreadPending = () => pending.size;
