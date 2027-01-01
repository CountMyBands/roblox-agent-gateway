// @ts-check
// A saved place or model file (.rbxl, .rbxm), looked into and taken apart without Studio. The file is streamed and only
// read; nothing of it is run. Each job has its own thread (worker.js).
import fs from 'node:fs';
import { Worker } from 'node:worker_threads';

/** @typedef {import('./pieces.js').Query} Query */
/** @typedef {{savedAt: string, bytes: number}} Saved when the file was last written, and its size */

/** @param {string} file @returns {Saved} */
const savedOf = (file) => { const s = fs.statSync(file); return { savedAt: s.mtime.toISOString(), bytes: s.size }; };

/** @param {object} workerData @returns {Promise<*>} */
function onThread(workerData) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.js', import.meta.url), { workerData });
    worker.once('message', (m) => { if (m.error) reject(new Error(m.error)); else resolve(m.answer); });
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error(`the reader stopped early (exit code ${code})`)));
  });
}

/** Runs a job and says how old the file is; a file written meanwhile is an error, never half an answer. @param {string} file @param {object} job */
async function readPlace(file, job) {
  const saved = savedOf(file);
  let answer; let failure = null;
  try { answer = await onThread({ file, ...job }); } catch (e) { failure = e; }
  const after = savedOf(file);
  if (after.savedAt !== saved.savedAt || after.bytes !== saved.bytes) throw new Error('The file was saved again while it was read. Try again.');
  if (failure) throw failure;
  return { ...answer, saved };
}

/** @param {string} file @param {Query} query @returns {Promise<{found: import('./pieces.js').Found[], total: number, saved: Saved}>} */
export const searchPlace = (file, query) => readPlace(file, { job: 'search', query });

/** @param {string} file @param {string[]} paths @returns {Promise<import('./pieces.js').Piece & {saved: Saved}>} */
export const takeFromPlace = async (file, paths) => {
  const piece = await readPlace(file, { job: 'take', paths });
  return { ...piece, bytes: Buffer.from(piece.bytes.buffer, piece.bytes.byteOffset, piece.bytes.byteLength) };
};
