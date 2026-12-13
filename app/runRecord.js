// @ts-check
// The app's record of its own run (APP_RUN_RECORD): one small JSON file in the data folder.
//
//   begin()  at start: pid, version, mode, start time, the first sign of life
//   ready()  the start finished (the hub's gateway is up): npm run update and start-app.mjs wait for it
//   alive()  every APP_RUN_RECORD_ALIVE_MS: the last sign of life, with the memory then
//   end()    a stop the app was asked for (quitApp): how, and who asked
//   exit()   the process's own exit (process 'exit'), with its code, when no stop came first
//
// A process another program ends (taskkill, Task Manager, a job object closing, a crash Windows does not report) writes
// nothing as it goes, so the next start reads the record (previous()) and says how the run before ended (lastRunLine).
// Every write is a whole small file, and never throws: the record must never stop the app.
import fs from 'node:fs';
import { APP_RUN_RECORD_HEAP_NEAR_LIMIT } from '../src/constants/app.js';

const MB = 1024 * 1024; // not-a-rule: bytes per MB

/**
 * @typedef {{rssMb: number, heapUsedMb: number, heapLimitMb: number}} Memory
 * @typedef {{pid: number, version: string, mode: string, startedAt: string, aliveAt: string, readyAt?: string, memory?: Memory|null,
 *   stopped?: {at: string, how: string, by: string}, exited?: {at: string, code: number}}} Run
 */

/** This process's memory, in MB. @param {{memoryUsage: () => {rss: number, heapUsed: number}}} proc @param {() => {heap_size_limit: number}} heapStats @returns {Memory} */
export function memoryNow(proc, heapStats) {
  const m = proc.memoryUsage();
  return { rssMb: Math.round(m.rss / MB), heapUsedMb: Math.round(m.heapUsed / MB), heapLimitMb: Math.round(heapStats().heap_size_limit / MB) };
}

/**
 * @param {{file: string, pid: number, version: string, now?: () => number, memory?: () => Memory|null, files?: Pick<typeof fs, 'readFileSync'|'writeFileSync'>}} o
 */
export function createRunRecord({ file, pid, version, now = Date.now, memory = () => null, files = fs }) {
  /** @type {Run|null} */
  let run = null;
  const iso = () => new Date(now()).toISOString();
  const safeMemory = () => { try { return memory(); } catch { return null; } };
  const write = () => { try { files.writeFileSync(file, JSON.stringify(run)); } catch { /* the record is best effort */ } };
  return {
    /** The run before this one, as it left the file, or null. @returns {Run|null} */
    previous() {
      try {
        const r = JSON.parse(String(files.readFileSync(file, 'utf8')));
        return r && typeof r === 'object' && typeof r.startedAt === 'string' ? r : null;
      } catch { return null; }
    },
    /** @param {string} mode */
    begin(mode) {
      const at = iso();
      run = { pid, version, mode, startedAt: at, aliveAt: at, memory: safeMemory() };
      write();
    },
    ready() {
      if (!run || run.stopped || run.exited || run.readyAt) return;
      run.readyAt = iso();
      write();
    },
    alive() {
      if (!run || run.stopped || run.exited) return;
      run.aliveAt = iso();
      run.memory = safeMemory();
      write();
    },
    /** @param {string} how @param {string} by */
    end(how, by) {
      if (!run || run.stopped) return;
      run.stopped = { at: iso(), how, by };
      write();
    },
    /** @param {number} code */
    exit(code) {
      if (!run || run.stopped || run.exited) return;
      run.exited = { at: iso(), code };
      write();
    },
  };
}

/** @param {Memory|null|undefined} m */
const memoryText = (m) => (m ? `${m.rssMb} MB in use, JS heap ${m.heapUsedMb} of ${m.heapLimitMb} MB` : 'memory not read');

/**
 * The line the next start logs about the run before (APP_RUN_RECORD), or null when that run was stopped as asked
 * (its own desktop.log line says who asked) or there is none. bootedAt: when Windows last started; a run whose last sign
 * of life was before it ended with the restart.
 * @param {Run|null} prev @param {{bootedAt?: Date}} [now]
 */
export function lastRunLine(prev, { bootedAt } = {}) {
  if (!prev || prev.stopped) return null;
  const which = `The app before this one (pid ${prev.pid}, ${prev.version}, started ${prev.startedAt})`;
  if (prev.exited) {
    return `${which} exited by itself with code ${prev.exited.code} at ${prev.exited.at}, without being asked to stop; desktop.log before then says what it was doing`;
  }
  const m = prev.memory;
  if (bootedAt && Date.parse(prev.aliveAt) < bootedAt.getTime()) {
    return `${which} ended when Windows restarted: its last sign of life was at ${prev.aliveAt} (${memoryText(m)}) and Windows started again at ${bootedAt.toISOString()}`;
  }
  const full = m && m.heapLimitMb > 0 && m.heapUsedMb / m.heapLimitMb >= APP_RUN_RECORD_HEAP_NEAR_LIMIT;
  const cause = full
    ? 'its JS heap was nearly full, so it most likely ran out of memory'
    : 'it logged no error and was not asked to stop, so something outside it ended the process: taskkill or Task Manager, a crash Windows did not report, or the program that started it closing (an app started from an agent\'s shell is in that shell\'s job and ends with it)';
  return `${which} ended without stopping. Its last sign of life was at ${prev.aliveAt} (${memoryText(m)}); ${cause}`;
}
