// @ts-check
// Telling a window's unsaved edits from the noise every window collects.
// Studio's load-time changes and the gateway's own housekeeping (the relay
// check flips HttpEnabled and back) leave undo steps in every window, so undo
// history alone does not mean anyone edited it. A window the gateway launched
// has its last undo step recorded when it first connects (its baseline); a
// step newer than that is an edit. close_studio compares against it.
// v2: lib/studio-closer.js:57-82 (undoStep, assessUnsaved); server.js:2315-2349
// (captureUndoBaseline, keepingUndoBaseline).
import {
  STUDIO_CLOSE_AGENT_STEP_PATTERN, STUDIO_CLOSE_TEAM_CREATE_IS_SAVED, STUDIO_UNDO_BASELINE_EXTRA_READS, STUDIO_UNDO_BASELINE_IGNORE_HOUSEKEEPING,
} from '../../constants/launches.js';

/**
 * @typedef {import('./studios.js').EditRead} EditRead
 * @typedef {import('./studios.js').StudioAccess} StudioAccess
 * @typedef {{unsaved: 'none'|'team_create'|'edited'|'unknown', why?: string, lastChange?: string|null}} Assessment
 */

/** The window's last undo step: '' for none, null when it could not be read. @param {EditRead|null|undefined} read @returns {string|null} */
export function undoStep(read) {
  if (!read || 'error' in read || read.report?.undoKnown !== true) return null;
  return read.report.edited ? String(read.report.lastChange ?? '') : '';
}

/**
 * What a window's edit state says about unsaved work, with why.
 * @param {EditRead|null|undefined} read
 * @param {string|null} [baseline] its last undo step from before anything was edited, or null when the gateway has none
 * @returns {Assessment}
 */
export function assessUnsaved(read, baseline = null) {
  if (!read || 'error' in read) return { unsaved: 'unknown', why: `the gateway could not ask the Studio whether it has unsaved changes (${(read && 'error' in read && read.error) || 'no answer'})` };
  const report = read.report || {};
  const step = undoStep(read);
  if (step === null) return { unsaved: 'unknown', why: 'the Studio could not say whether anything was edited (its undo history could not be read)' };
  if (step === '' || (baseline !== null && step === baseline)) return { unsaved: 'none' };
  const last = report.lastChange ? ` (last change: '${report.lastChange}')` : '';
  if (STUDIO_CLOSE_TEAM_CREATE_IS_SAVED && Number(report.editors) > 0) return { unsaved: 'team_create', lastChange: report.lastChange || null, why: `edits were made${last}, in a Team Create session` };
  if (baseline === null) return { unsaved: 'unknown', lastChange: report.lastChange || null, why: `the window has undo history${last}, it is not a Team Create session, and the gateway has no record of its undo history from when it opened (it keeps one only for windows it launched), so it cannot tell whether that history is unsaved edits` };
  return { unsaved: 'edited', lastChange: report.lastChange || null, why: `edits were made in this window since it opened${last} and it is not a Team Create session, so anything not saved or published is lost when it closes` };
}

const AGENT_STEP = new RegExp(STUDIO_CLOSE_AGENT_STEP_PATTERN);

/**
 * Whether everything in an edited window is saved: its last undo step is still the one its last save_place covered, and
 * Studio itself then says nothing is unsaved. Studio is asked by saving once more: with nothing to save it writes nothing,
 * and a change no undo step shows is saved rather than lost.
 * @param {string} fullId @param {EditRead|null|undefined} read @param {string|null|undefined} savedStep @param {StudioAccess} studios
 */
export async function isSaved(fullId, read, savedStep, studios) {
  if (!savedStep || undoStep(read) !== savedStep) return false;
  const { status } = await studios.save(fullId);
  return SAVED.has(status);
}
/** save_place's answers after which nothing in the window is unsaved. */
export const SAVED = new Set(['Saved', 'NotNeeded']);

/**
 * Takes and keeps windows' undo baselines.
 * @param {{studios: StudioAccess, launcher: {openedAs: (id: string) => {undoBaseline: string|null, launched?: boolean, testCopy?: boolean}|null, setUndoBaseline: (id: string, v: string) => boolean, setSavedStep: (id: string, v: string|null) => void}, activity: import('../../core/activity.js').Activity}} o
 */
export function createBaselines({ studios, launcher, activity }) {
  /** @type {Map<string, Promise<void>>} */
  const capturing = new Map();

  /**
   * The window's last undo step once two reads agree: a read can itself record Studio's pending changes as a step of its
   * own, after it looked.
   * @param {string} fullId
   */
  async function settledStep(fullId) {
    let step = undoStep(await studios.editState(fullId));
    for (let i = 0; i < STUDIO_UNDO_BASELINE_EXTRA_READS && step !== null; i++) {
      const again = undoStep(await studios.editState(fullId));
      if (again === step) break;
      step = again;
    }
    return step;
  }

  return {
    /**
     * Records a window's baseline once it first connects: the first read records Studio's load-time changes as a step.
     * @param {string} fullId
     */
    capture(fullId) {
      const existing = capturing.get(fullId);
      if (existing) return existing;
      const run = (async () => {
        const step = await settledStep(fullId);
        if (step !== null) launcher.setUndoBaseline(fullId, step);
        else activity.event({ type: 'close-studio', studio: fullId, message: "could not read the window's undo history when it opened; close_studio will ask before closing it" });
      })().catch(() => {}).finally(() => capturing.delete(fullId));
      capturing.set(fullId, run);
      return run;
    },

    /** A save_place in a window the gateway opened went through: notes the undo step it covered. @param {string} fullId */
    async saved(fullId) {
      const opened = launcher.openedAs(fullId);
      if (!opened?.launched || opened.testCopy) return;
      const step = await settledStep(fullId);
      launcher.setSavedStep(fullId, step && AGENT_STEP.test(step) ? step : null);
    },

    /** The capture still running for a window, if any. @param {string} fullId */
    pending(fullId) {
      return capturing.get(fullId) ?? null;
    },

    /**
     * Runs the gateway's own housekeeping in a window (work that edits
     * nothing but leaves an undo step) and moves its baseline past it,
     * provided nothing had been edited before. For other features (the
     * transfer relay check).
     * @template T @param {string} fullId @param {() => Promise<T>} task @returns {Promise<T>}
     */
    async keeping(fullId, task) {
      const baseline = launcher.openedAs(fullId)?.undoBaseline ?? null;
      if (baseline === null || !STUDIO_UNDO_BASELINE_IGNORE_HOUSEKEEPING) return task();
      const before = undoStep(await studios.editState(fullId));
      try {
        return await task();
      } finally {
        if (before === baseline) {
          const after = undoStep(await studios.editState(fullId));
          if (after !== null) launcher.setUndoBaseline(fullId, after);
        }
      }
    },
  };
}
