// @ts-check
// A log on disk of some Activity entries: each entry `match` keeps is appended
// to <data>/logs/<file> as one JSON line, oldest first, kept across restarts.
// Each text field is clipped (DATA_HISTORY_MAX_TEXT_CHARS) and nested values
// one level deep are kept (a Decision's detail); a file past maxBytes is moved
// to one .old copy. The Rojo sync log (DATA_LOGS_ROJO_SYNC_FILE) is one.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_HISTORY_MAX_TEXT_CHARS } from '../constants/data.js';

/** @param {string} text */
const clip = (text) => (text.length > DATA_HISTORY_MAX_TEXT_CHARS ? `${text.slice(0, DATA_HISTORY_MAX_TEXT_CHARS)}… (${text.length} chars)` : text);

/**
 * A value fit to keep: strings clipped; the entry and the objects in it (a Decision's detail), nothing deeper.
 * @param {*} value @param {number} [depth] how many object levels are already open
 */
function keepable(value, depth = 0) {
  if (typeof value === 'string') return clip(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth > 1) return undefined;
  /** @type {Record<string, *>} */
  const out = {};
  for (const [key, v] of Object.entries(value)) {
    const kept = keepable(v, depth + 1);
    if (kept !== undefined) out[key] = kept;
  }
  return out;
}

/**
 * @param {{dataDir: string|null, file: string, match: (entry: Record<string, *>) => boolean, maxBytes: number}} o
 *   no dataDir: nothing is written
 */
export function createActivityLog({ dataDir, file, match, maxBytes }) {
  const where = dataDir ? path.join(dataDir, 'logs', file) : null;
  let size = 0;
  if (where) {
    try { fs.mkdirSync(path.dirname(where), { recursive: true }); } catch { /* the append says so by failing quietly */ }
    try { size = fs.statSync(where).size; } catch { size = 0; }
  }

  /** Moves a full log aside (one .old copy), so the live file starts empty. */
  function rotate() {
    if (!where) return;
    try { fs.renameSync(where, `${where}.old`); } catch { /* nothing to move */ }
    size = 0;
  }
  if (size > maxBytes) rotate();

  // One append at a time, so the file keeps the order the entries happened in.
  let appending = Promise.resolve();

  return {
    /** The file it writes, or null. */
    file: where,
    /** Appends the entry if `match` keeps it. @param {Record<string, *>} entry */
    record(entry) {
      if (!where) return;
      let kept = false;
      try { kept = match(entry); } catch { kept = false; }
      if (!kept) return;
      const line = `${JSON.stringify(keepable(entry))}\n`;
      const bytes = Buffer.byteLength(line);
      appending = appending.then(async () => {
        if (size + bytes > maxBytes) rotate();
        await fs.promises.appendFile(where, line, 'utf8');
        size += bytes;
      }).catch(() => {});
    },
    /** Resolves once every append so far is on disk (tests, shutdown). */
    flush: () => appending,
  };
}

/** @typedef {ReturnType<typeof createActivityLog>} ActivityLog */

/** Whether an Activity entry is about Rojo syncs: a 'rojo' event or a rojo.* Decision. @param {Record<string, *>} entry */
export function isRojoEntry(entry) {
  if (entry.kind === 'event') return entry.type === 'rojo';
  if (entry.kind !== 'decision') return false;
  const name = String(entry.constant ?? entry.rule ?? '');
  return name.startsWith('rojo.');
}
