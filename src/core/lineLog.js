// @ts-check
// One line-log writer (the audit: saved History, the Rojo sync log, each Rojo server's text log and the rules change
// history each had their own copy of the same ordered append, clip and cap). Lines are appended one at a time, so the
// file keeps the order they happened in. A file past maxBytes is moved to one .old copy, so the live file starts empty,
// or with keepLines trimmed in place to its newest lines. Every text field is clipped (DATA_HISTORY_MAX_TEXT_CHARS) by
// keepable().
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
 * @param {{maxBytes?: number, whileRunning?: boolean, sync?: boolean, keepLines?: number}} [o]
 *   maxBytes: past it the file is capped, when opened and (whileRunning, the default) before an append would pass it.
 *   sync: each append is on disk before it returns, and throws as fs.appendFileSync does (for a caller that reads the
 *   file right after, like the rules history's line-number ids); otherwise appends queue and a failure is quiet.
 *   keepLines: cap by trimming the file in place to its newest keepLines lines once an append took it past maxBytes,
 *   instead of moving it to .old. Its size is read from disk then, since another writer may append to it too (a Rojo
 *   server's own output).
 */
export function createLineLog(file, { maxBytes = Infinity, whileRunning = true, sync = false, keepLines = 0 } = {}) {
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
  if (size > maxBytes && !keepLines) rotate();

  /** keepLines: a file past maxBytes is rewritten with its newest keepLines lines. @param {string} f */
  function trim(f) {
    try {
      if (fs.statSync(f).size <= maxBytes) return;
      const newest = fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean).slice(-keepLines);
      fs.writeFileSync(f, `${newest.join('\n')}\n`);
    } catch { /* trimmed next time */ }
  }

  /** @param {string} f @param {string} line ending in a newline */
  function writeSync(f, line) {
    const bytes = Buffer.byteLength(line);
    if (!keepLines && whileRunning && size + bytes > maxBytes) rotate();
    fs.appendFileSync(f, line, 'utf8');
    size += bytes;
    if (keepLines) trim(f);
  }

  let appending = Promise.resolve();
  /** @param {string} f @param {string} line ending in a newline */
  function writeQueued(f, line) {
    const bytes = Buffer.byteLength(line);
    appending = appending.then(async () => {
      if (!keepLines && whileRunning && size + bytes > maxBytes) rotate();
      await fs.promises.appendFile(f, line, 'utf8');
      size += bytes;
      if (keepLines) trim(f);
    }).catch(() => {});
  }
  /** @param {string} line */
  const write = (line) => { if (file) (sync ? writeSync : writeQueued)(file, line); };

  return {
    /** Appends `value` as one JSON line. @param {*} value */
    append(value) { write(`${JSON.stringify(value)}\n`); },
    /** Appends one text line as it is (a newline added). @param {string} text */
    appendText(text) { write(`${text}\n`); },
    /** Resolves once every append so far is on disk (tests, shutdown). */
    flush: () => appending,
  };
}
