// @ts-check
// The app's main process runs the gateway and owns the window: while its
// thread is busy, the window cannot repaint or take a click and Windows soon
// shows it as "Not Responding" (a frozen frame, its icon swapped for a plain
// one), yet nothing in the renderer is wrong, so Electron's 'unresponsive'
// never fires. This watch notices such a stretch after the fact (a timer that
// fired late) and says how long it was (APP_MAIN_STALL_LOG_MS), and what it can tell of why: how much of it the thread
// computed (the rest it stood still), how much went to clearing memory, and which waits it knows of (blockingSteps.js).
import { PerformanceObserver } from 'node:perf_hooks';

const SECOND_MS = 1000; // not-a-rule: ms per second, and microseconds per ms

/**
 * @typedef {{cpuMs: number, faults: number}} Used  the main thread's computing time, and the memory pages the process had to fetch, both since it started
 * @param {{now: () => number, everyMs: number, logAfterMs: number, used?: () => Used, onStall: (busyMs: number, startedAt: number, during: Used|null) => void}} o
 * @returns {{tick: () => void}} call tick() every everyMs
 */
export function createStallWatch({ now, everyMs, logAfterMs, used, onStall }) {
  let last = now();
  let before = used?.() ?? null;
  return {
    tick() {
      const t = now();
      const busy = t - last - everyMs;
      last = t;
      const after = used?.() ?? null;
      const during = before && after && { cpuMs: after.cpuMs - before.cpuMs, faults: after.faults - before.faults };
      before = after;
      if (busy >= logAfterMs) onStall(busy, t - busy, during);
    },
  };
}

/** What the main thread has used so far. @returns {Used} */
export function mainThreadUsed() {
  const { user, system } = /** @type {*} */ (process).threadCpuUsage(); // microseconds
  return { cpuMs: (user + system) / SECOND_MS, faults: process.resourceUsage().majorPageFault };
}

/** The time spent clearing memory (Node's own record of it, which arrives a moment after the clearing itself). */
export function createMemoryClearing() {
  /** @type {{at: number, ms: number}[]} at: when it ended (epoch ms) */
  let runs = [];
  const seen = new PerformanceObserver((list) => { for (const e of list.getEntries()) runs.push({ at: performance.timeOrigin + e.startTime + e.duration, ms: e.duration }); });
  seen.observe({ entryTypes: ['gc'] });
  return {
    /** @param {number} at epoch ms */
    since: (at) => runs.reduce((ms, r) => (r.at >= at ? ms + r.ms : ms), 0),
    /** @param {number} at epoch ms */
    forgetBefore: (at) => { runs = runs.filter((r) => r.at >= at); },
    stop: () => seen.disconnect(),
  };
}
