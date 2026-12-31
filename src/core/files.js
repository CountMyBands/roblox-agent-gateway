// @ts-check
// Writing a data file whole or not at all, the same everywhere (the 2026-12-08 audit: about fifteen stores each wrote
// "<file>.tmp" and renamed it by hand). A crash mid-write leaves the old file, never half a new one.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { timed } from './blockingSteps.js';

/** @param {*} value */
export const isJsonObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * An unreadable file as a serious failure (PROBLEMS_SERIOUS file): the same file, unchanged, is one failure however often
 * it is read. Goes on the Activity event that tells of it. @param {string} file @returns {{kind: 'file', id: string}}
 */
export function unreadable(file) {
  let changed = '';
  try { changed = String(fs.statSync(file).mtimeMs); } catch { /* not even its time can be read */ }
  return { kind: 'file', id: `${file}|${changed}` };
}

/**
 * Read a store at startup. Keep the error with its in-memory state and refuse writes until a clean load.
 * Never include a JSON parser's excerpt of private data in Activity.
 * @param {string} file @param {(data: *) => boolean} valid
 * @returns {{data: *, error: (Error & {serious: {kind: string, id: string}})|null}} serious: for the Activity event that tells of it
 */
export function readStore(file, valid) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!isJsonObject(data) || !valid(data)) throw new SyntaxError();
    return { data, error: null };
  } catch (e) {
    const code = /** @type {NodeJS.ErrnoException} */ (e)?.code;
    if (code === 'ENOENT') return { data: null, error: null };
    const reason = code || 'invalid file format';
    return { data: null, error: Object.assign(new Error(`Could not read ${file} (${reason}). The gateway will not overwrite it. Check access or restore the file, then restart the gateway.`), { serious: unreadable(file) }) };
  }
}

/**
 * Flushes a private temporary file to disk before replacing the old file.
 * @param {string} file @param {string|Uint8Array} data
 * @param {fs.WriteFileOptions} [options] e.g. 'utf8', or { mode } for a file only its owner may read
 */
export function writeFileAtomic(file, data, options = 'utf8') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    timed(`writing ${path.basename(file)}`, () => {
      fs.writeFileSync(tmp, data, { ...(typeof options === 'string' ? { encoding: options } : options), flag: 'wx', flush: true });
      fs.renameSync(tmp, file);
    });
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'EEXIST') {
      try { fs.unlinkSync(tmp); } catch { /* keep the original error */ }
    }
    throw e;
  }
}
