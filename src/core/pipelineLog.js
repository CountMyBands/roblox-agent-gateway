// @ts-check
// The playtest pipeline log: one JSON line per measured step of a test copy's life (a hub save, a download, a slot's
// holding time, a Play start, a units answer), under <data>/logs/ (DATA_LOGS_PLAYTEST_PIPELINE_FILE), kept across
// restarts. Passive: the gateway never reads it back; it is the data later changes are decided from. Never throws.
import path from 'node:path';
import { createLineLog } from './lineLog.js';
import { DATA_LOGS_PLAYTEST_PIPELINE_FILE, DATA_LOGS_PLAYTEST_PIPELINE_MAX_BYTES } from '../constants/data.js';

/**
 * @typedef {{record: (kind: string, fields: Record<string, *>) => void, file: string|null, flush: () => Promise<void>}} PipelineLog
 */

/**
 * @param {{dataDir: string|null|undefined, now?: () => number}} o  no dataDir: nothing is written
 * @returns {PipelineLog}
 */
export function createPipelineLog({ dataDir, now = Date.now }) {
  const file = dataDir ? path.join(dataDir, 'logs', DATA_LOGS_PLAYTEST_PIPELINE_FILE) : null;
  const log = createLineLog(file, { maxBytes: DATA_LOGS_PLAYTEST_PIPELINE_MAX_BYTES });
  return {
    file,
    record(kind, fields) {
      try { log.append({ at: new Date(now()).toISOString(), kind, ...fields }); } catch { /* a log line is never worth a failure */ }
    },
    flush: () => log.flush(),
  };
}

/** A log that writes nothing (tests, a feature made without one). @type {PipelineLog} */
export const noPipelineLog = { record() {}, file: null, flush: () => Promise.resolve() };
