// @ts-check
// Saved History: every finished agent call (Activity's 'call' events) is
// appended to <data>/history.jsonl, and the newest are read back at startup,
// so History survives a restart. Only agent calls are saved
// (DATA_HISTORY_AGENT_CALLS_ONLY): the gateway's own probes, polls and
// decisions stay in the in-memory feed. Each text field is clipped
// (DATA_HISTORY_MAX_TEXT_CHARS), the newest DATA_HISTORY_LIMIT are kept, and a
// file past DATA_HISTORY_MAX_FILE_BYTES is moved to one .old copy at startup.
// v2: lib/call-history.js (history.jsonl, load(), finish(), append()).
import fs from 'node:fs';
import path from 'node:path';
import { DATA_HISTORY_AGENT_CALLS_ONLY, DATA_HISTORY_LIMIT, DATA_HISTORY_MAX_FILE_BYTES } from '../constants/data.js';
import { createLineLog, keepable } from './lineLog.js';

/** The file in the data folder. */
export const HISTORY_FILE = 'history.jsonl';

/**
 * @param {{dataDir: string|null}} o  no dataDir: History is kept in memory only
 */
export function createCallHistory({ dataDir }) {
  const file = dataDir ? path.join(dataDir, HISTORY_FILE) : null;
  // Rotated at startup only, before the newest calls are read back.
  const log = createLineLog(file, { maxBytes: DATA_HISTORY_MAX_FILE_BYTES, whileRunning: false });
  /** @type {Record<string, *>[]} */
  let calls = load();

  function load() {
    if (!file) return [];
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
    /** @type {Record<string, *>[]} */
    const out = [];
    for (const line of text.split(/\r?\n/).slice(-DATA_HISTORY_LIMIT - 1)) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line)); } catch { /* a torn last line */ }
    }
    return out.slice(-DATA_HISTORY_LIMIT);
  }

  return {
    /** Records an Activity entry if it is one History keeps. @param {Record<string, *>} entry */
    record(entry) {
      if (DATA_HISTORY_AGENT_CALLS_ONLY && !(entry.kind === 'event' && entry.type === 'call')) return;
      const kept = keepable(entry, 0);
      calls.push(kept);
      if (calls.length > DATA_HISTORY_LIMIT) calls = calls.slice(-DATA_HISTORY_LIMIT);
      log.append(kept);
    },
    /** Every kept call, oldest first. */
    list: () => [...calls],
    /** Resolves once every append so far is on disk (tests, shutdown). */
    flush: log.flush,
  };
}

/** @typedef {ReturnType<typeof createCallHistory>} CallHistory */
