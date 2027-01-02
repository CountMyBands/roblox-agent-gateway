// @ts-check
// A saved place or model file (.rbxl, .rbxm), looked into and taken apart without Studio. The file is streamed and only
// read; nothing of it is run. Each job has its own thread (worker.js), one job after another: a big place takes up to
// 250 MB while it is read. A file may be given as the number of one that is open already: it is read from there and left open.
import fs from 'node:fs';
import { Worker } from 'node:worker_threads';

/** @typedef {import('./pieces.js').Query} Query */
/** @typedef {{savedAt: string, bytes: number}} Saved when the file was last written, and its size */

/** @param {string|number} file @returns {Saved} */
const savedOf = (file) => { const s = typeof file === 'number' ? fs.fstatSync(file) : fs.statSync(file); return { savedAt: s.mtime.toISOString(), bytes: s.size }; };

/** Settles when the thread is gone, and its memory with it. @param {object} workerData @returns {Promise<*>} */
function onThread(workerData) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.js', import.meta.url), { workerData });
    /** @type {{answer?: *, error?: string}|null} */
    let said = null;
    worker.once('message', (m) => { said = m; });
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (!said) reject(new Error(`the reader stopped early (exit code ${code})`)); else if (said.error) reject(new Error(said.error)); else resolve(said.answer);
    });
  });
}

/** The last job in the line, done or not. @type {Promise<*>} */
let last = Promise.resolve();
/** Runs a job once every job before it is done. @template T @param {() => Promise<T>} job @returns {Promise<T>} */
function inLine(job) {
  const mine = last.then(job);
  last = mine.catch(() => {});
  return mine;
}

/** Runs a job and says how old the file is; a file written meanwhile is an error, never half an answer. @param {string|number} file @param {object} job */
async function readPlace(file, job) {
  const saved = savedOf(file);
  let answer; let failure = null;
  try { answer = await onThread({ file, ...job }); } catch (e) { failure = e; }
  const after = savedOf(file);
  if (after.savedAt !== saved.savedAt || after.bytes !== saved.bytes) throw new Error('The file was saved again while it was read. Try again.');
  if (failure) throw failure;
  return { ...answer, saved };
}

/** @param {string|number} file @param {Query} query @returns {Promise<{found: import('./pieces.js').Found[], total: number, saved: Saved}>} */
export const searchPlace = (file, query) => inLine(() => readPlace(file, { job: 'search', query }));

/** @param {string|number} file @param {string[]} paths @returns {Promise<import('./pieces.js').Piece & {saved: Saved}>} */
export const takeFromPlace = async (file, paths) => {
  const piece = await inLine(() => readPlace(file, { job: 'take', paths }));
  return { ...piece, bytes: Buffer.from(piece.bytes.buffer, piece.bytes.byteOffset, piece.bytes.byteLength) };
};
