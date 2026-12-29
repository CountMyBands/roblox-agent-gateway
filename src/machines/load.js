// @ts-check
// How busy this machine is now: the hub reads its own with it, and each paired machine's app answers the hub's
// load.read with it (devices/client.js). What counts as overloaded is the hub's to say (features/deviceLoad).
import os from 'node:os';
import { execFile } from 'node:child_process';
import { HEALTH_LOAD_MAC_PRESSURE_CRITICAL, HEALTH_LOAD_READ_TIMEOUT_MS } from '../constants/health.js';

/**
 * @typedef {object} Load
 * @property {number|null} cpuPercent     how busy the processor was since the last reading (null: the first one)
 * @property {number|null} memoryPercent  how much of the memory is in use, what the OS can give back at once not counted
 * @property {boolean} memoryCritical     macOS itself calls its memory critical
 * @property {number} memoryBytes         all of its memory
 */

/** Percent of `part` in `whole`, a whole number. @param {number} part @param {number} whole */
const percent = (part, whole) => Math.max(0, Math.min(100, Math.round((part / whole) * 100)));

/**
 * macOS's memory: os.freemem() leaves out what it can give back at once, so every Mac reads nearly full; the kernel's own
 * level is the percent it can still give. Null when it can't be read.
 * @returns {Promise<{availablePercent: number, pressure: number}|null>}
 */
function macMemory() {
  return new Promise((resolve) => {
    execFile('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_level', 'kern.memorystatus_vm_pressure_level'], { windowsHide: true, timeout: HEALTH_LOAD_READ_TIMEOUT_MS }, (e, out) => {
      const [availablePercent, pressure] = String(out ?? '').trim().split(/\s+/).map(Number);
      resolve(!e && Number.isFinite(availablePercent) && Number.isFinite(pressure) ? { availablePercent, pressure } : null);
    });
  });
}

/**
 * @param {{platform?: string, cpus?: () => {times: *}[], totalmem?: () => number, freemem?: () => number, mac?: typeof macMemory}} [o]
 *   tests pass fakes
 */
export function createLoadMeter({ platform = process.platform, cpus = os.cpus, totalmem = os.totalmem, freemem = os.freemem, mac = macMemory } = {}) {
  /** @type {{idle: number, total: number}|null} the processor's counters at the last reading */
  let last = null;
  return {
    /** @returns {Promise<Load>} */
    async read() {
      const at = { idle: 0, total: 0 };
      for (const { times } of cpus()) {
        at.idle += times.idle;
        for (const t of Object.values(times)) at.total += Number(t);
      }
      const span = last ? at.total - last.total : 0;
      const cpuPercent = last && span > 0 ? percent(span - (at.idle - last.idle), span) : null;
      last = at;
      const memoryBytes = totalmem();
      if (platform === 'darwin') {
        const m = await mac();
        return { cpuPercent, memoryPercent: m ? percent(100 - m.availablePercent, 100) : null, memoryCritical: (m?.pressure ?? 0) >= HEALTH_LOAD_MAC_PRESSURE_CRITICAL, memoryBytes };
      }
      return { cpuPercent, memoryPercent: memoryBytes > 0 ? percent(memoryBytes - freemem(), memoryBytes) : null, memoryCritical: false, memoryBytes };
    },
  };
}

/** @typedef {ReturnType<typeof createLoadMeter>} LoadMeter */
