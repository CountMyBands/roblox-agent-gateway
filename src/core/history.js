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
import { DATA_HISTORY_AGENT_CALLS_ONLY, DATA_HISTORY_LIMIT, DATA_HISTORY_MAX_FILE_BYTES, DATA_HISTORY_MAX_TEXT_CHARS } from '../constants/data.js';

/** The file in the data folder. */
export const HISTORY_FILE = 'history.jsonl';

/** @param {string} text @param {number} max */
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}… (${text.length} chars)` : text);

/** A copy fit to keep: every string clipped, nested values left out past one level. @param {Record<string, *>} entry */
function keepable(entry) {
  /** @type {Record<string, *>} */
  const out = {};
  for (const [key, value] of Object.entries(entry)) {
    if (typeof value === 'string') out[key] = clip(value, DATA_HISTORY_MAX_TEXT_CHARS);
    else if (value === null || typeof value !== 'object') out[key] = value;
  }
  return out;
}

/**
 * @param {{dataDir: string|null}} o  no dataDir: History is kept in memory only
 */
export function createCallHistory({ dataDir }) {
  const file = dataDir ? path.join(dataDir, HISTORY_FILE) : null;
  /** @type {Record<string, *>[]} */
  let calls = load();

  function load() {
    if (!file) return [];
    try { if (fs.statSync(file).size > DATA_HISTORY_MAX_FILE_BYTES) fs.renameSync(file, `${file}.old`); } catch { /* no file yet */ }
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

  // One append at a time, so the file keeps the order calls finished in.
  let appending = Promise.resolve();
  /** @param {string} line */
  const append = (line) => {
    if (!file) return;
    appending = appending.then(() => fs.promises.appendFile(file, line, 'utf8')).catch(() => {});
  };

  return {
    /** Records an Activity entry if it is one History keeps. @param {Record<string, *>} entry */
    record(entry) {
      if (DATA_HISTORY_AGENT_CALLS_ONLY && !(entry.kind === 'event' && entry.type === 'call')) return;
      const kept = keepable(entry);
      calls.push(kept);
      if (calls.length > DATA_HISTORY_LIMIT) calls = calls.slice(-DATA_HISTORY_LIMIT);
      append(`${JSON.stringify(kept)}\n`);
    },
    /** Every kept call, oldest first. */
    list: () => [...calls],
    /** Resolves once every append so far is on disk (tests, shutdown). */
    flush: () => appending,
  };
}

/** @typedef {ReturnType<typeof createCallHistory>} CallHistory */
