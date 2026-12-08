// @ts-check
// One JSON-lines file writer (the audit: saved History and the Rojo sync log each had their own copy of the same
// ordered append, clip and rotate). Lines are appended one at a time, so the file keeps the order they happened in; a
// file past maxBytes is moved to one .old copy, so the live file starts empty. Every text field is clipped
// (DATA_HISTORY_MAX_TEXT_CHARS) by keepable().
import fs from 'node:fs';
import path from 'node:path';
import { DATA_HISTORY_MAX_TEXT_CHARS } from '../constants/data.js';

/** A text clipped to DATA_HISTORY_MAX_TEXT_CHARS, saying how long it was. @param {string} text */
export const clip = (text) => (text.length > DATA_HISTORY_MAX_TEXT_CHARS ? `${text.slice(0, DATA_HISTORY_MAX_TEXT_CHARS)}… (${text.length} chars)` : text);

/**
 * A value fit to keep: strings clipped, objects kept `levels` deep below the entry (0 = the entry's own fields only).
 * @param {*} value @param {number} levels @param {number} [depth] how many object levels are already open
 */
export function keepable(value, levels, depth = 0) {
  if (typeof value === 'string') return clip(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth > levels) return undefined;
  /** @type {Record<string, *>} */
  const out = {};
  for (const [key, v] of Object.entries(value)) {
    const kept = keepable(v, levels, depth + 1);
    if (kept !== undefined) out[key] = kept;
  }
  return out;
}

/**
 * @param {string|null} file  null: nothing is written
 * @param {{maxBytes?: number, whileRunning?: boolean}} [o]  maxBytes: rotate past it, when opened and (whileRunning,
 *   the default) before an append would pass it
 */
export function createLineLog(file, { maxBytes = Infinity, whileRunning = true } = {}) {
  let size = 0;
  if (file) {
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch { /* the append says so by failing quietly */ }
    try { size = fs.statSync(file).size; } catch { size = 0; }
  }

  function rotate() {
    if (!file) return;
    try { fs.renameSync(file, `${file}.old`); } catch { /* nothing to move */ }
    size = 0;
  }
  if (size > maxBytes) rotate();

  let appending = Promise.resolve();
  return {
    /** Appends `value` as one JSON line. @param {*} value */
    append(value) {
      if (!file) return;
      const line = `${JSON.stringify(value)}\n`;
      const bytes = Buffer.byteLength(line);
      appending = appending.then(async () => {
        if (whileRunning && size + bytes > maxBytes) rotate();
        await fs.promises.appendFile(file, line, 'utf8');
        size += bytes;
      }).catch(() => {});
    },
    /** Resolves once every append so far is on disk (tests, shutdown). */
    flush: () => appending,
  };
}
