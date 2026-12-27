// @ts-check
// Writing a data file whole or not at all, the same everywhere (the 2026-12-08 audit: about fifteen stores each wrote
// "<file>.tmp" and renamed it by hand). A crash mid-write leaves the old file, never half a new one.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/**
 * Flushes a private temporary file to disk before replacing the old file.
 * @param {string} file @param {string|Uint8Array} data
 * @param {fs.WriteFileOptions} [options] e.g. 'utf8', or { mode } for a file only its owner may read
 */
export function writeFileAtomic(file, data, options = 'utf8') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { ...(typeof options === 'string' ? { encoding: options } : options), flag: 'wx', flush: true });
    fs.renameSync(tmp, file);
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'EEXIST') {
      try { fs.unlinkSync(tmp); } catch { /* keep the original error */ }
    }
    throw e;
  }
}
