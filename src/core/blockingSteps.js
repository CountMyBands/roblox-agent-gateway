// @ts-check
// What the main thread itself stood still for. A few steps hold it until Windows is done with them (a file flushed to the
// disk, a process started): each says how long it took, so the app's line about a busy stretch (app/stallWatch.js) can
// name it instead of leaving the cause to guesswork. Nothing is written here and nothing is changed by it.
import { APP_MAIN_STALL_STEPS_KEPT, APP_MAIN_STALL_STEP_MIN_MS } from '../constants/app.js';

/** @typedef {{what: string, at: number, ms: number}} Step  at: when it began (epoch ms) */

/** @type {Step[]} the longer ones, newest last */
const steps = [];

/** Runs a step that holds the thread, and keeps how long it took. @template T @param {string} what for people @param {() => T} work @returns {T} */
export function timed(what, work) {
  const at = Date.now();
  const began = performance.now();
  try { return work(); } finally {
    const ms = performance.now() - began;
    if (ms >= APP_MAIN_STALL_STEP_MIN_MS) {
      steps.push({ what, at, ms });
      if (steps.length > APP_MAIN_STALL_STEPS_KEPT) steps.shift();
    }
  }
}

/** The steps that ended since a moment, longest first. @param {number} since epoch ms @returns {Step[]} */
export const stepsSince = (since) => steps.filter((s) => s.at + s.ms >= since).sort((a, b) => b.ms - a.ms);
