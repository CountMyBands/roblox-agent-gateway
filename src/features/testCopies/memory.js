// @ts-check
// How many test copies really fit on a machine: its memory, beside the number the user set (testCopies.maxPerMachine),
// which stays the most it ever takes. Learned from what Studio processes take, as each listing of them says
// (machines/hosts/windows.js psList: mem, memFree). A machine that does not say (a Mac squeezes its memory and has no
// fixed end; an older app) is never held back by this. One copy always fits: a machine with none takes the next one.
import { TEST_COPIES_MEMORY_GROWN_SECONDS, TEST_COPIES_MEMORY_KEEP_FREE_BYTES, TEST_COPIES_MEMORY_LEARN_FROM, TEST_COPIES_MEMORY_READING_MS } from '../../constants/testCopies.js';

/** @typedef {Pick<import('../../machines/placeHost.js').PlaceProcess, 'pid'|'age'|'mem'|'memFree'>} MemoryRow */

/** @param {{now: () => number}} o */
export function createCopyMemory({ now }) {
  /** @type {Map<string, number>} machine:pid → the most a grown copy took, the newest copies last */
  const sizes = new Map();
  /** @type {Map<string, {bytes: number, at: number}>} machine → memory there would be with no copy open */
  const without = new Map();

  /** What a copy takes: the middle one of the last copies, so one that leaks does not count for all. Null before any was seen. */
  const typical = () => {
    const all = [...sizes.values()].sort((a, b) => a - b);
    return all.length ? all[Math.floor(all.length / 2)] : null; // not-a-rule: the middle one
  };

  return {
    /**
     * A listing of a machine's Studio processes. @param {string} machine @param {MemoryRow[]} procs
     * @param {(p: any) => 'copy'|'test'|null} kindOf  a test copy, a multiplayer test's server or player, or someone's own Studio
     */
    note(machine, procs, kindOf) {
      const free = procs.find((p) => p.memFree != null)?.memFree;
      if (free == null) return;
      let ours = 0;
      for (const p of procs) {
        const kind = p.mem ? kindOf(p) : null;
        if (!kind || !p.mem) continue;
        ours += p.mem;
        if (kind !== 'copy' || (p.age ?? 0) < TEST_COPIES_MEMORY_GROWN_SECONDS) continue;
        const key = `${machine}:${p.pid}`;
        const most = Math.max(p.mem, sizes.get(key) ?? 0);
        sizes.delete(key);
        sizes.set(key, most);
        if (sizes.size > TEST_COPIES_MEMORY_LEARN_FROM) sizes.delete(/** @type {string} */ (sizes.keys().next().value));
      }
      without.set(machine, { bytes: free + ours, at: now() });
    },
    /** The copies that fit there at once, at least one; null when it is not known. @param {string} machine @returns {number|null} */
    fits(machine) {
      const size = typical();
      const room = without.get(machine);
      if (!size || !room || now() - room.at > TEST_COPIES_MEMORY_READING_MS) return null;
      return Math.max(1, Math.floor((room.bytes - TEST_COPIES_MEMORY_KEEP_FREE_BYTES) / size));
    },
  };
}
