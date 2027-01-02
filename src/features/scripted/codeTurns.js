// @ts-check
// Whose run takes its code now. Reading a game's files, and having Rojo build the game from them, keeps the disk busy for
// every run that does it at the same time, so only PLAYTESTS_SCRIPTED_CODE_AT_ONCE do. The rest wait in the order they
// came; a run that has its files goes before one that has none yet, so the first runs open their copies soon.
import { setTimeout as wait } from 'node:timers/promises';
import { PLAYTESTS_SCRIPTED_CODE_AT_ONCE, PLAYTESTS_SCRIPTED_EXPORT_SETTLE_PAUSE_MS } from '../../constants/playtests.js';

/** @typedef {{first: boolean, go: () => void}} Waiting */

export function createCodeTurns() {
  let going = 0;
  /** @type {Waiting[]} */
  const line = [];
  const next = () => { while (going < PLAYTESTS_SCRIPTED_CODE_AT_ONCE && line.length) { going++; line.shift()?.go(); } };
  return {
    /**
     * Waits for a turn and answers what ends it (once; more calls do nothing).
     * @param {{first?: boolean, check?: () => void, waits?: (ahead: number) => void}} [o]
     *   first: before those who did not say so; check: throws when nobody wants the turn any more; waits: told once, when it has to wait
     * @returns {Promise<() => void>}
     */
    async take({ first = false, check = () => {}, waits = () => {} } = {}) {
      let mine = false;
      /** @type {() => void} */
      let wake = () => {};
      const came = new Promise((/** @type {(v: void) => void} */ resolve) => { wake = resolve; });
      /** @type {Waiting} */
      const me = { first, go: () => { mine = true; wake(); } };
      const behind = first ? line.findIndex((w) => !w.first) : -1;
      line.splice(behind < 0 ? line.length : behind, 0, me);
      const ahead = line.indexOf(me);
      next();
      const end = () => { if (mine) { mine = false; going--; next(); } else if (line.includes(me)) line.splice(line.indexOf(me), 1); };
      try {
        if (!mine) waits(ahead);
        while (!mine) { check(); await Promise.race([came, wait(PLAYTESTS_SCRIPTED_EXPORT_SETTLE_PAUSE_MS)]); }
      } catch (e) { end(); throw e; }
      return end;
    },
  };
}
