// @ts-check
// Restarting a window the gateway opened: its Studio ended and the same place
// or test copy opened again, for the person's own Restart (the dashboard's, the
// plugin banner's). Never on the gateway's own initiative. Checked in this order:
//   1. the gateway opened it (an open_place launch or a test copy): never the
//      user's own Studio;
//   2. no playtest turn and not in Play (Edit mode, read from the window);
//   3. no unsaved changes against its undo baseline (unsaved.js): a window
//      with edits, or one it can't judge, is left alone (unless the user
//      asked: discardUnsaved, the dashboard's Restart button).
// A window that does not answer can't be checked for 2 and 3: the user's own
// click restarts it all the same (it is what Restart is for), nothing else does.
// A test copy's file is kept (it is reopened, not thrown away). The reopened
// window gets a new target_studio_id; the old one settles "closed", so
// open_place hands out the new one.
import { assessUnsaved } from './unsaved.js';
import { processesShown, sameFile, withLogPlaces } from '../../machines/placeHost.js';
import { errorText } from '../../core/text.js';
import { launchedProcess, parseProcessRole } from './processMatch.js';

/**
 * @typedef {{ok: boolean, restarted?: boolean, wait?: boolean, reason?: string, error?: string, target_studio_id?: string|null, status?: string}} RestartResult
 *   wait: not now (busy, playing, unreachable): ask again later; otherwise final
 */

/**
 * @param {object} o
 * @param {import('../../core/activity.js').Activity} o.activity
 * @param {import('./studios.js').StudioAccess} o.studios
 * @param {import('./launcher.js').Launcher} o.launcher
 * @param {(machine: string) => import('../../machines/placeHost.js').Reach|import('../../machines/placeHost.js').NoReach} o.hostFor
 * @param {import('./observe.js').ModeGuard} o.guard
 * @param {() => import('./closer.js').TestCopiesForClose|null} o.testCopies
 * @param {(targetStudioId: string) => {state: string}|null} [o.playtestHolder]
 */
export function createRestarter({ activity, studios, launcher, hostFor, guard, testCopies, playtestHolder = () => null, now = Date.now }) {
  /**
   * @param {string} id the window's target_studio_id
   * @param {{why?: string, discardUnsaved?: boolean, userClick?: boolean}} [o] discardUnsaved: the user asked (the dashboard's Restart), so unsaved edits do not stop it;
   *   userClick: the user's own Restart click, so the reopen is never held by the relaunch cooldown
   * @returns {Promise<RestartResult>}
   */
  async function restart(id, { why = '', discardUnsaved = false, userClick = false } = {}) {
    const machine = id.includes(':') ? id.slice(0, id.indexOf(':')) : '';
    if (!machine) return { ok: false, reason: 'bad_target', error: `not a target_studio_id: '${id}'` };
    if (guard.blocked('close', { machine, studio: id, summary: `Did not restart ${id}: observe mode` })) return { ok: false, reason: 'observe_mode' };
    // 1. Who opened it.
    const opened = launcher.openedAs(id);
    if (!opened?.launched || !opened.place || opened.outcome === 'closed') return { ok: false, reason: 'not_opened_by_gateway' };
    const copy = testCopies()?.testCopyOf(id) ?? null;
    const state = await studios.mode(id).catch(() => null);
    // The user's click on a window that does not answer: no playtest can go on in it, and nothing in it can be read.
    const stuck = !state && userClick && discardUnsaved;
    if (!stuck) {
      // 2. A playtest.
      const holder = playtestHolder(id);
      if (holder && (holder.state === 'playing' || holder.state === 'granted')) return { ok: false, wait: true, reason: 'playtest' };
      if (!state) return { ok: false, wait: true, reason: 'unreachable' };
      if (state.mode !== 'Edit') return { ok: false, wait: true, reason: 'playing' };
      // 3. Unsaved work.
      const assessed = assessUnsaved(await studios.editState(id).catch((e) => ({ error: errorText(e) })), opened.undoBaseline ?? null);
      if (!discardUnsaved && assessed.unsaved !== 'none' && assessed.unsaved !== 'team_create') return { ok: false, reason: 'unsaved_changes', error: assessed.why };
    }
    // The process.
    const reach = hostFor(machine);
    if ('problem' in reach) return { ok: false, wait: true, reason: 'unreachable', error: reach.problem.summary };
    /** @type {import('../../machines/placeHost.js').PlaceProcess[]} */
    let procs;
    try { procs = await reach.host.listStudioProcesses({ fresh: true }); } catch (e) { return { ok: false, wait: true, reason: 'unreachable', error: errorText(e) }; }
    const place = opened.place;
    // The recorded pid, only while it is still the Studio launched there and, for a file, still holds it (closer.js asks
    // the same: processMatch.js).
    let proc = launchedProcess(procs, opened, now(), { holdsFile: true });
    /** @type {string|null} */
    let logProblem = null;
    if (!proc && (!opened.pid || copy)) {
      // A launch on a remote Windows PC has no pid, and a test copy's Studio may run under another one (it relaunched
      // itself): the one process that shows its place, by its own log when it shows nothing (STUDIO_CLOSE_MATCH_BY_LOG).
      // A copy's file is its own, so the process on it is the copy (closeCopy asks the same).
      const read = await withLogPlaces(reach.host, procs);
      procs = read.procs;
      logProblem = read.logProblem;
      const showing = procs.filter((p) => (place.file ? sameFile(p.file, place.file) : p.placeId === place.place_id) && !['server', 'client'].includes(parseProcessRole(p).role ?? ''));
      if (showing.length === 1) [proc] = showing;
    }
    if (!proc) return { ok: false, reason: 'no_process', error: `no Studio process on '${machine}' is the one the gateway opened (pid ${opened.pid ?? 'unknown'}; ${processesShown(procs)}${logProblem ? `; ${logProblem}` : ''})` };
    const { pid } = proc;
    /** @returns {Promise<RestartResult>} */
    const reopen = async () => {
      try { await reach.host.stopStudio(pid); } catch (e) {
        return { ok: false, reason: 'stop_failed', error: `could not end Studio (pid ${pid}): ${e instanceof Error ? e.message : e}` };
      }
      launcher.markClosed(id, `restarted by the gateway${why ? ` ${why}` : ''}`);
      activity.event({ type: 'close-studio', machine, studio: id, message: `restarted ${copy ? 'test copy' : 'window'} pid ${pid}${why ? ` ${why}` : ''}; reopening it` });
      // The same place or copy, not waited for: it connects in the background like any launch.
      const args = place.file ? { machine, file: place.file, wait_seconds: 0 } : { machine, place_id: place.place_id, ...(place.universe_id ? { universe_id: place.universe_id } : {}), wait_seconds: 0 };
      const again = await launcher.open(args, { testCopy: Boolean(copy) || Boolean(opened.testCopy), ...(userClick ? { userClick: true } : {}) });
      if (!again.ok) return { ok: false, reason: 'reopen_failed', error: String(again.message ?? again.status ?? 'reopen failed') };
      return { ok: true, restarted: true, status: String(again.status ?? ''), target_studio_id: /** @type {*} */ (again).target_studio_id ?? null };
    };
    // A copy keeps its record (purpose, project) and its slot between its two windows.
    const keep = copy ? testCopies()?.whileReopening : null;
    return keep ? keep(id, reopen) : reopen();
  }

  return { restart };
}
