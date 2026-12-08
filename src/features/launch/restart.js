// @ts-check
// Restarting a window the gateway opened: its Studio ended and the same place
// or test copy opened again, for housekeeping that needs a fresh Studio (the
// Rojo feature, to load an updated plugin: ROJO_GATEWAY_PLUGIN_RESTART_GATEWAY_WINDOWS).
// Only when it is idle, checked here in this order:
//   1. the gateway opened it (an open_place launch or a test copy): never the
//      user's own Studio;
//   2. no playtest turn and not in Play (Edit mode, read from the window);
//   3. no unsaved changes against its undo baseline (unsaved.js): a window
//      with edits, or one it can't judge, is left alone (unless the user
//      asked: discardUnsaved, the dashboard's Restart button);
//   4. the caller's stillIdle() (no agent call in flight) right before it ends.
// A test copy's file is kept (it is reopened, not thrown away). The reopened
// window gets a new target_studio_id; the old one settles "closed", so
// open_place hands out the new one.
import { assessUnsaved } from './unsaved.js';
import { processesShown, sameFile, withLogPlaces } from '../../machines/placeHost.js';
import { errorText } from '../../core/text.js';
import { isLaunchedProcess } from './processMatch.js';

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
   * @param {{stillIdle?: () => boolean, why?: string, discardUnsaved?: boolean, userClick?: boolean}} [o] discardUnsaved: the user asked (the dashboard's Restart), so unsaved edits do not stop it;
   *   userClick: the user's own Restart click, so the reopen is never held by the relaunch cooldown
   * @returns {Promise<RestartResult>}
   */
  async function restart(id, { stillIdle = () => true, why = '', discardUnsaved = false, userClick = false } = {}) {
    const machine = id.includes(':') ? id.slice(0, id.indexOf(':')) : '';
    if (!machine) return { ok: false, reason: 'bad_target', error: `not a target_studio_id: '${id}'` };
    if (guard.blocked('close', { machine, studio: id, summary: `Did not restart ${id}: observe mode` })) return { ok: false, reason: 'observe_mode' };
    // 1. Who opened it.
    const opened = launcher.openedAs(id);
    if (!opened?.launched || !opened.place || opened.outcome === 'closed') return { ok: false, reason: 'not_opened_by_gateway' };
    const copy = testCopies()?.testCopyOf(id) ?? null;
    // 2. A playtest.
    const holder = playtestHolder(id);
    if (holder && (holder.state === 'playing' || holder.state === 'granted')) return { ok: false, wait: true, reason: 'playtest' };
    const state = await studios.mode(id).catch(() => null);
    if (!state) return { ok: false, wait: true, reason: 'unreachable' };
    if (state.mode !== 'Edit') return { ok: false, wait: true, reason: 'playing' };
    // 3. Unsaved work.
    const assessed = assessUnsaved(await studios.editState(id).catch((e) => ({ error: errorText(e) })), opened.undoBaseline ?? null);
    if (!discardUnsaved && assessed.unsaved !== 'none' && assessed.unsaved !== 'team_create') return { ok: false, reason: 'unsaved_changes', error: assessed.why };
    // The process.
    const reach = hostFor(machine);
    if ('problem' in reach) return { ok: false, wait: true, reason: 'unreachable', error: reach.problem.summary };
    /** @type {import('../../machines/placeHost.js').PlaceProcess[]} */
    let procs;
    try { procs = await reach.host.listStudioProcesses(); } catch (e) { return { ok: false, wait: true, reason: 'unreachable', error: errorText(e) }; }
    const place = opened.place;
    const shows = (/** @type {import('../../machines/placeHost.js').PlaceProcess} */ p) => (place.file ? sameFile(p.file, place.file) : !p.placeId || p.placeId === place.place_id);
    // The recorded pid, only while it is still the Studio launched there (closer.js asks the same: processMatch.js).
    let proc = opened.pid ? procs.find((p) => p.pid === opened.pid && shows(p) && isLaunchedProcess(p, opened, now(), sameFile)) : null;
    /** @type {string|null} */
    let logProblem = null;
    if (!proc && !opened.pid) {
      // A launch on a remote Windows PC has no pid: the one process that shows its place, by its own log when it shows nothing (STUDIO_CLOSE_MATCH_BY_LOG).
      const read = await withLogPlaces(reach.host, procs);
      procs = read.procs;
      logProblem = read.logProblem;
      const showing = procs.filter((p) => (place.file ? sameFile(p.file, place.file) : p.placeId === place.place_id));
      if (showing.length === 1) [proc] = showing;
    }
    if (!proc) return { ok: false, reason: 'no_process', error: `no Studio process on '${machine}' is the one the gateway opened (pid ${opened.pid ?? 'unknown'}; ${processesShown(procs)}${logProblem ? `; ${logProblem}` : ''})` };
    // 4. Still nobody using it.
    if (!stillIdle()) return { ok: false, wait: true, reason: 'busy' };
    try { await reach.host.stopStudio(proc.pid); } catch (e) {
      return { ok: false, reason: 'stop_failed', error: `could not end Studio (pid ${proc.pid}): ${e instanceof Error ? e.message : e}` };
    }
    launcher.markClosed(id, `restarted by the gateway${why ? ` ${why}` : ''}`);
    activity.event({ type: 'close-studio', machine, studio: id, message: `restarted ${copy ? 'test copy' : 'window'} pid ${proc.pid}${why ? ` ${why}` : ''}; reopening it` });
    // The same place or copy, not waited for: it connects in the background like any launch.
    const args = place.file ? { machine, file: place.file, wait_seconds: 0 } : { machine, place_id: place.place_id, ...(place.universe_id ? { universe_id: place.universe_id } : {}), wait_seconds: 0 };
    const again = await launcher.open(args, { testCopy: Boolean(copy) || Boolean(opened.testCopy), ...(userClick ? { userClick: true } : {}) });
    if (!again.ok) return { ok: false, reason: 'reopen_failed', error: String(again.message ?? again.status ?? 'reopen failed') };
    return { ok: true, restarted: true, status: String(again.status ?? ''), target_studio_id: /** @type {*} */ (again).target_studio_id ?? null };
  }

  return { restart };
}
