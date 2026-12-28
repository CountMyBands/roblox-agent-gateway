// @ts-check
// A log on disk of some Activity entries: each entry `match` keeps is appended
// to <data>/logs/<file> as one JSON line, oldest first, kept across restarts.
// Each text field is clipped (DATA_HISTORY_MAX_TEXT_CHARS) and nested values
// one level deep are kept (a Decision's detail); a file past maxBytes is moved
// to one .old copy. The Rojo sync log (DATA_LOGS_ROJO_SYNC_FILE) is one.
import path from 'node:path';
import { createLineLog, keepable } from './lineLog.js';

/**
 * @param {{dataDir: string|null, file: string, match: (entry: Record<string, *>) => boolean, maxBytes: number}} o
 *   no dataDir: nothing is written
 */
export function createActivityLog({ dataDir, file, match, maxBytes }) {
  const where = dataDir ? path.join(dataDir, 'logs', file) : null;
  const log = createLineLog(where, { maxBytes });
  return {
    /** The file it writes, or null. */
    file: where,
    /** Appends the entry if `match` keeps it. @param {Record<string, *>} entry */
    record(entry) {
      if (!where) return;
      let kept = false;
      try { kept = match(entry); } catch { kept = false; }
      if (kept) log.append(keepable(entry, 1));
    },
    /** Resolves once every append so far is on disk (tests, shutdown). */
    flush: log.flush,
  };
}

/** @typedef {ReturnType<typeof createActivityLog>} ActivityLog */

/** Whether an Activity entry is about paired machines' links: a 'device' or 'app-error' event or a devices.* Decision. @param {Record<string, *>} entry */
export function isDeviceEntry(entry) {
  if (entry.kind === 'event') return entry.type === 'device' || entry.type === 'app-error';
  if (entry.kind !== 'decision') return false;
  return String(entry.constant ?? entry.rule ?? '').startsWith('devices.');
}

/** Whether an Activity entry is about a Studio kept open between test copies: a testCopies.keepStudioOpen Decision or an entry marked keptStudio. @param {Record<string, *>} entry */
export function isKeptStudioEntry(entry) {
  return entry.keptStudio === true || (entry.kind === 'decision' && entry.rule === 'testCopies.keepStudioOpen');
}

/** Whether an Activity entry is about Rojo syncs: a 'rojo' event or a rojo.* Decision. @param {Record<string, *>} entry */
export function isRojoEntry(entry) {
  if (entry.kind === 'event') return entry.type === 'rojo';
  if (entry.kind !== 'decision') return false;
  const name = String(entry.constant ?? entry.rule ?? '');
  return name.startsWith('rojo.');
}
