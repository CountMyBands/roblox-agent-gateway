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
 * @property {number|null} freeBytes      what a program can still take without the OS compressing or swapping for it
 * @property {number|null} gpuPercent     how busy its busiest graphics card is (null: it can't be read here)
 * @property {number|null} idleSeconds    since someone last used its mouse or keyboard (null: only the app itself knows)
 */

/** Percent of `part` in `whole`, a whole number. @param {number} part @param {number} whole */
const percent = (part, whole) => Math.max(0, Math.min(100, Math.round((part / whole) * 100)));

/**
 * macOS's memory: os.freemem() leaves out what it can give back at once, so every Mac reads nearly full; the kernel's own
 * level is the percent it can still give. That level counts on compressing what other programs hold, so freeBytes is less: the
 * free pages, those read ahead, and the files kept in memory (vm_stat's "free", "speculative" and "File-backed").
 * Null when it can't be read; freeBytes alone is null on a Mac that does not name those.
 * @param {typeof execFile} [run] @returns {Promise<{availablePercent: number, pressure: number, freeBytes: number|null}|null>}
 */
export function macMemory(run = execFile) {
  return new Promise((resolve) => {
    const names = ['kern.memorystatus_level', 'kern.memorystatus_vm_pressure_level', 'hw.pagesize', 'vm.page_free_count', 'vm.page_speculative_count', 'vm.page_pageable_external_count'];
    // By name: a name this macOS does not know is an error and a missing line, and the others still count.
    run('/usr/sbin/sysctl', names, { windowsHide: true, timeout: HEALTH_LOAD_READ_TIMEOUT_MS }, (_e, out) => {
      const said = new Map([...String(out ?? '').matchAll(/^(\S+): (\d+)\s*$/gm)].map((m) => [m[1], Number(m[2])]));
      const [availablePercent, pressure, page, ...pages] = names.map((n) => said.get(n));
      const all = pages.every((n) => n !== undefined) ? /** @type {number[]} */ (pages) : null;
      resolve(availablePercent === undefined || pressure === undefined ? null : { availablePercent, pressure, freeBytes: page && all ? page * all.reduce((a, n) => a + n, 0) : null });
    });
  });
}

/**
 * How busy the graphics card is: an NVIDIA card's own nvidia-smi, a Mac's driver through ioreg. Null for one that says
 * neither way. One reading that finds no such program is the last: the machine has no such card.
 * @param {string} platform @param {typeof execFile} [run]
 */
export function createCardMeter(platform, run = execFile) {
  let none = false;
  const [command, args, percents] = platform === 'darwin'
    ? ['/usr/sbin/ioreg', ['-r', '-d', '1', '-c', 'IOAccelerator'], /"Device Utilization %"=(\d+)/g]
    : ['nvidia-smi', ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'], /^\s*(\d+)\s*$/gm];
  /** @returns {Promise<number|null>} */
  return () => (none ? Promise.resolve(null) : new Promise((resolve) => {
    run(command, args, { windowsHide: true, timeout: HEALTH_LOAD_READ_TIMEOUT_MS }, (e, out) => {
      if (/** @type {*} */ (e)?.code === 'ENOENT') none = true;
      const all = e ? [] : [...String(out).matchAll(percents)].map((m) => Number(m[1]));
      resolve(all.length ? Math.max(...all) : null);
    });
  }));
}

/**
 * @param {{platform?: string, cpus?: () => {times: *}[], totalmem?: () => number, freemem?: () => number, mac?: () => ReturnType<typeof macMemory>, card?: () => Promise<number|null>, idle?: () => number|null}} [o]
 *   idle: seconds since someone last used this machine, from the app (Electron's powerMonitor); tests pass fakes
 */
export function createLoadMeter({ platform = process.platform, cpus = os.cpus, totalmem = os.totalmem, freemem = os.freemem, mac = macMemory, card = createCardMeter(platform), idle = () => null } = {}) {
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
      const more = { memoryBytes, gpuPercent: await card(), idleSeconds: idle() };
      if (platform === 'darwin') {
        const m = await mac();
        return { cpuPercent, memoryPercent: m ? percent(100 - m.availablePercent, 100) : null, memoryCritical: (m?.pressure ?? 0) >= HEALTH_LOAD_MAC_PRESSURE_CRITICAL, freeBytes: m?.freeBytes ?? null, ...more };
      }
      const freeBytes = freemem();
      return { cpuPercent, memoryPercent: memoryBytes > 0 ? percent(memoryBytes - freeBytes, memoryBytes) : null, memoryCritical: false, freeBytes, ...more };
    },
  };
}

/** @typedef {ReturnType<typeof createLoadMeter>} LoadMeter */
