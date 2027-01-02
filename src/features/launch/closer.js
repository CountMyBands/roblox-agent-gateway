// @ts-check
// close_studio: an agent closes a Studio window on any machine, test copies
// included.
//
// Closing ends the Studio process: Studio can't be asked to close and save
// from outside, and a polite close would leave a "Save changes?" dialog that
// nobody at the machine may answer. Before ending a real place it checks, in
// this order:
//   1. who opened it: only windows the gateway launched, unless
//      user_studio: true (STUDIO_CLOSE_GATEWAY_OPENED_ONLY);
//   2. a playtest: a window in Play, or one an agent holds a playtest turn
//      on, is never closed for an agent (STUDIO_CLOSE_NOT_DURING_PLAYTEST);
//      the user's own Close or Restart (byUser) ends the playtest with it;
//   3. unsaved work, compared with the window's undo baseline (unsaved.js):
//      edits outside Team Create, or a window it can't judge, need
//      discard_unsaved: true (STUDIO_CLOSE_UNSAVED_CHECK).
// Every answer says which held (unsaved_work), so nobody guesses whether
// something was lost.
// v2: lib/studio-closer.js (createStudioCloser).
import { assessUnsaved, isSaved } from './unsaved.js';
import { claimsProcess, emptyStudio, launchedProcess } from './processMatch.js';
import { fill, errorText } from '../../core/text.js';
import { refusalFault } from '../../core/fault.js';
import { isTestCopyFile, processesShown, withLogPlaces } from '../../machines/placeHost.js';
import {
  STUDIO_CLOSE_EMPTY_ARE_ALIKE, STUDIO_CLOSE_EXACT_PROCESS_ONLY, STUDIO_CLOSE_GATEWAY_OPENED_ONLY, STUDIO_CLOSE_GATEWAY_OPENED_ONLY_TEXT, STUDIO_CLOSE_NOT_DURING_PLAYTEST,
  STUDIO_USER_ACTION_TEXTS,
} from '../../constants/launches.js';

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('../../rules/decision.js').DecisionInit} DecisionInit
 * @typedef {import('../../machines/placeHost.js').PlaceProcess} PlaceProcess
 * @typedef {import('../../machines/placeHost.js').Reach} Reach
 * @typedef {import('../../machines/placeHost.js').NoReach} NoReach
 * @typedef {import('./studios.js').StudioAccess} StudioAccess
 * @typedef {import('./launcher.js').Launcher} Launcher
 *
 * @typedef {object} TestCopiesForClose  what close_studio needs from the test-copies feature
 * @property {(targetStudioId: string) => *} testCopyOf
 * @property {(targetStudioId: string, why?: string) => Promise<Record<string, *>>} closeCopy
 * @property {<T>(targetStudioId: string, reopen: () => Promise<T>) => Promise<T>} [whileReopening]  a restart ends a copy's window and opens its file again
 * @property {(placeId: number) => Promise<{bytes: Buffer, via: string}>} [downloadPlace]  a place's latest saved version (the window panel's Publish)
 *
 * @typedef {{state: string, label?: string}} Holder  an agent's playtest turn on a window
 */

const NO_PLACE_OPEN = /Place is not open/i; // not-a-rule: Studio's own answer on its Start Page

/** What each unsaved_work value means, for the answer. @param {string} unsaved */
export const describeUnsaved = (unsaved) => /** @type {Record<string, string>} */ ({
  none: 'Nothing was edited in this window since it opened (Studio\'s undo history had nothing newer than when it opened), so nothing was lost.',
  team_create: 'Edits were made in this window, but it is a Team Create session, which sends edits to Roblox as they are made, so closing it lost none of them (only uncommitted script drafts, in the old Drafts mode, would be).',
  discarded: 'Unsaved changes in this window, if it had any, were thrown away (discard_unsaved: true).',
  test_copy: 'A test copy: everything done in it was thrown away, as it always is.',
})[unsaved];

/**
 * @param {object} o
 * @param {Registry} o.rules
 * @param {Activity} o.activity
 * @param {StudioAccess} o.studios
 * @param {Launcher} o.launcher
 * @param {(machine: string) => Reach|NoReach} o.hostFor
 * @param {() => TestCopiesForClose|null} o.testCopies     the test-copies feature, once attached
 * @param {(targetStudioId: string) => Holder|null} [o.playtestHolder]  the playtests feature's holder of a window
 * @param {() => number} [o.now]
 * @param {() => string} [o.exampleMachine]  the machine name refusals give as an example (the hub)
 * @param {import('./observe.js').ModeGuard} o.guard  GATEWAY_MODE: nothing is closed unless the gateway is in full mode
 * @param {(targetStudioId: string) => Promise<{pid: number}|{problem: string}>} [o.processOf]  the studios feature's process for a
 *   window (the pid the window panel shows): used only when nothing the window shows names one process
 * @param {(targetStudioId: string) => void} [o.onClosed]  a window it closed (or found closed) leaves the Studio list now (HEALTH_CLOSED_WINDOW_HIDE_MS)
 */
export function createCloser({ rules, activity, studios, launcher, hostFor, guard, testCopies, playtestHolder = () => null, now = Date.now, exampleMachine = () => 'machine', processOf = null, onClosed = () => {} }) {
  /** @param {string} id */
  const gone = (id) => { try { onClosed(id); } catch { /* the list catches up on its own */ } };
  /** @param {Record<string, *>} value */
  const reply = (value) => value;

  /** A refusal: a Decision, answered in v2's shape with whose fault it is. @param {string} id @param {string} reason @param {Omit<DecisionInit, 'action'>} init @param {Record<string, *>} [extra] */
  const refuse = (id, reason, init, extra = {}) => {
    const machine = id.includes(':') ? id.slice(0, id.indexOf(':')) : undefined;
    const d = activity.decide({ action: 'refuse', machine, studio: id, ...init });
    return reply({ ok: false, status: 'refused', reason, ...(id ? { target_studio_id: id } : {}), closed: false, error: d.forAgent(), fault: refusalFault(d, d.forAgent()), ...extra });
  };

  /** @param {string} id */
  async function closeTestCopy(id) {
    const tc = /** @type {TestCopiesForClose} */ (testCopies());
    const result = await tc.closeCopy(id, 'close_studio');
    return reply({ ...result, kind: 'test_copy', ...(result.ok ? { unsaved_work: 'test_copy', unsaved_note: describeUnsaved('test_copy') } : {}) });
  }

  /**
   * The process showing this Studio: the recorded pid of a window the gateway
   * launched (unless the OS gave that number to a younger process, or it
   * shows another place); otherwise the one process whose place matches (processMatch.js: never a multi-client
   * test's server or client process for an Edit window).
   * @param {PlaceProcess[]} procs @param {string} id @param {ReturnType<Launcher['openedAs']>} opened @param {boolean} alive
   * @param {import('./studios.js').Identity} identity  what the window is known to show
   * Several processes on one gateway copy file (isTestCopyFile: TEST_COPIES_RECOGNISE_PATTERN) are that copy: all of them close.
   * @returns {{proc: PlaceProcess, also?: PlaceProcess[]}|{gone: true}|{problem: string, unseen?: boolean}}  unseen: no process there shows its place
   */
  function findProcess(procs, id, opened, alive, identity) {
    if (opened?.launched) {
      const proc = launchedProcess(procs, opened, now());
      if (proc) return { proc };
    }
    if (opened?.launched && !alive) return { gone: true };
    const matches = procs.filter((p) => claimsProcess(identity, p));
    if (matches.length === 1) return { proc: matches[0] };
    // It answered a moment ago, so it is open, whatever the process list shows (calling it closed hides a window that is in use).
    if (!matches.length) return { unseen: true, problem: `no Studio process on that machine shows this window's place${identity.placeId ? ` (place ${identity.placeId})` : identity.file ? ` ('${identity.file}')` : ''}` };
    if (!STUDIO_CLOSE_EXACT_PROCESS_ONLY) return { proc: matches[0] };
    const files = new Set(matches.map((p) => (p.file && isTestCopyFile(p.file) ? String(p.file).toLowerCase() : null)));
    if (files.size === 1 && !files.has(null)) return { proc: matches[0], also: matches.slice(1) };
    return { problem: `${matches.length} Studio processes on that machine show this window's place (pids ${matches.map((p) => p.pid).join(', ')}), so the gateway cannot tell which one is this window` };
  }

  /**
   * @param {Record<string, *>} args close_studio's arguments
   * @param {{byUser?: boolean}} [o] byUser: the user's own confirmed click on the dashboard, so a playtest there ends with the window.
   *   Never one of the tool's arguments: an agent can't pass it.
   */
  async function close(args = {}, { byUser = false } = {}) {
    const id = String(args.target_studio_id ?? '').trim();
    const colon = id.indexOf(':');
    if (colon <= 0 || !id.slice(colon + 1)) {
      // v2's words (studio-closer.js:125-126); refuse leaves out target_studio_id when none was given.
      return refuse(id, 'bad_target', { constant: 'tools.TOOLS_REQUIRE_TARGET_STUDIO_ID', summary: `Refused close_studio: no usable target_studio_id ('${id}')`, agentText: `Invalid target_studio_id '${id || '(missing)'}'. Call list_roblox_studios and use the full machine-prefixed id, for example '${exampleMachine()}:<id>'.` });
    }
    const machine = id.slice(0, colon);
    // GATEWAY_MODE: while the gateway only watches, no Studio is closed (the router refuses close_studio first; this covers callers inside the gateway).
    const observing = guard.blocked('close', { machine, studio: id, summary: `Did not close ${id}: observe mode` });
    if (observing) return reply({ ok: false, status: 'refused', reason: 'observe_mode', target_studio_id: id, closed: false, error: observing.forAgent(), fault: refusalFault(observing, observing.forAgent()) });
    if (testCopies()?.testCopyOf(id)) return closeTestCopy(id);

    // 1. Who opened it.
    const opened = launcher.openedAs(id);
    const ours = Boolean(opened?.launched);
    if (!ours && args.user_studio !== true && STUDIO_CLOSE_GATEWAY_OPENED_ONLY) {
      return refuse(id, 'not_opened_by_gateway', { constant: 'launches.STUDIO_CLOSE_GATEWAY_OPENED_ONLY', summary: `Refused to close ${id}: the gateway did not open it`, agentText: fill(STUDIO_CLOSE_GATEWAY_OPENED_ONLY_TEXT, { target: id }) });
    }

    // 2. A playtest.
    const playtestHolds = STUDIO_CLOSE_NOT_DURING_PLAYTEST && !byUser;
    if (playtestHolds) {
      const holder = playtestHolder(id);
      if (holder && (holder.state === 'playing' || holder.state === 'granted')) {
        return refuse(id, 'playtest_running', { constant: 'launches.STUDIO_CLOSE_NOT_DURING_PLAYTEST', summary: `Refused to close ${id}: an agent holds a playtest turn there`, agentText: `An agent${holder.label ? ` (${holder.label})` : ''} holds a playtest turn on '${id}' (${holder.state}). Do not close it under them: if that is you, stop play (start_stop_play is_start: false) and release your ticket first.` });
      }
    }
    const state = await studios.mode(id).catch(() => null);
    if (playtestHolds && state && state.mode !== 'Edit') {
      return refuse(id, 'playtest_running', { constant: 'launches.STUDIO_CLOSE_NOT_DURING_PLAYTEST', summary: `Refused to close ${id}: it is in ${state.mode} mode`, agentText: `'${id}' is in ${state.mode} mode: a playtest is running. Stop it first (start_stop_play is_start: false) if you started it; if the user is playtesting, leave the window open.` });
    }

    // 3. Unsaved work.
    const asked = await studios.editState(id).catch((e) => ({ error: errorText(e) }));
    // On its Start Page, whoever opened it: Studio itself says no place is open, so nothing can be lost.
    const emptyStartPage = 'error' in asked && NO_PLACE_OPEN.test(String(asked.error));
    const editRead = state || (ours && opened?.startPage) ? asked : { error: 'its mode could not be read (it may be unresponsive or not connected)' };
    let assessed = emptyStartPage ? { unsaved: 'none', why: 'it is on the Start Page with no place open' } : assessUnsaved(editRead, ours ? opened?.undoBaseline ?? null : null);
    // Edited, and saved since: nothing is lost.
    if (assessed.unsaved === 'edited' && args.discard_unsaved !== true && await isSaved(id, editRead, opened?.savedStep, studios)) assessed = { unsaved: 'none' };
    const risky = assessed.unsaved === 'edited' || assessed.unsaved === 'unknown';
    if (risky && args.discard_unsaved !== true) { // STUDIO_CLOSE_UNSAVED_CHECK
      return refuse(id, 'unsaved_changes', { constant: 'launches.STUDIO_CLOSE_UNSAVED_CHECK', summary: `Refused to close ${id}: ${assessed.unsaved} unsaved work`, detail: { why: assessed.why } }, { unsaved_work: assessed.unsaved, ...(assessed.lastChange ? { last_change: assessed.lastChange } : {}) });
    }

    const reach = hostFor(machine);
    if ('problem' in reach) {
      const d = activity.decide({ action: 'refuse', ...reach.problem });
      return reply({ ok: false, status: 'failed', target_studio_id: id, closed: false, error: d.forAgent(), fault: refusalFault(d, d.forAgent()) });
    }
    /** @type {PlaceProcess[]} */
    let procs;
    try { procs = await reach.host.listStudioProcesses({ fresh: true }); } catch (e) {
      return reply({ ok: false, status: 'failed', target_studio_id: id, closed: false, error: `Could not list the Studios on '${machine}': ${e instanceof Error ? e.message : e}`, fault: 'gateway' });
    }
    // A window the gateway didn't launch is matched by its listed name, known only once this machine was listed here
    // (a launch lists it); on a machine the gateway never launches on (the hub) that never happened, so list it now.
    if (!ours) await studios.listOn(machine).catch(() => null);
    // STUDIO_CLOSE_MATCH_BY_LOG: processes that show no place or title (a Studio in another session's desktop) are matched by their own log.
    const read = await withLogPlaces(reach.host, procs);
    procs = read.procs;
    let identity = studios.identityOf(id);
    if (!identity.placeId && !identity.file) {
      const placeId = await studios.placeIdOf(id).catch(() => null);
      if (placeId) identity = { ...identity, placeId };
    }
    let found = findProcess(procs, id, opened, Boolean(state), identity);
    // A window that shows no place (Studio can't be asked there): the one process the studios feature resolved for it,
    // the pid the window panel shows, when that process is still listed. Never a guess between several, and never a process
    // that shows another place than the window does.
    const placeless = !identity.placeId && !identity.file;
    if ('problem' in found && (placeless || found.unseen) && processOf) {
      const p = await processOf(id).catch(() => null);
      const proc = p && 'pid' in p ? procs.find((q) => q.pid === p.pid) : null;
      if (proc && (placeless || (!proc.placeId && !proc.file))) found = { proc };
    }
    // It closed by itself since it answered.
    if ('problem' in found && found.unseen && ours && state && !(await studios.mode(id).catch(() => null))) found = { gone: true };
    // STUDIO_CLOSE_EMPTY_ARE_ALIKE: nothing tells empty Studios apart, and nothing needs to.
    let alike = false;
    if ('problem' in found && emptyStartPage && STUDIO_CLOSE_EMPTY_ARE_ALIKE) {
      const proc = emptyStudio(procs, (pid) => launcher.isKept(machine, pid));
      if (proc) { found = { proc }; alike = true; }
    }
    if ('problem' in found) {
      // Every pid and what it shows goes to Activity, so the log says why (the user, 2026-12-05: the app logs everything).
      const technical = `${found.problem}. ${machine}: ${processesShown(procs)}${read.logProblem ? `; ${read.logProblem}` : ''}`;
      const d = activity.decide({ constant: 'launches.STUDIO_CLOSE_EXACT_PROCESS_ONLY', action: 'refuse', machine, studio: id, summary: `Could not close ${id}: ${technical}`, agentText: `Could not find the Studio process for '${id}': ${found.problem}. Ask the user to close that window.`, detail: { processes: procs.map((p) => ({ pid: p.pid, placeId: p.placeId ?? null, file: p.file ?? null, title: p.title ?? null, ...(/** @type {*} */ (p).placeFrom ? { placeFrom: /** @type {*} */ (p).placeFrom } : {}) })), identity, logProblem: read.logProblem } });
      return reply({ ok: false, status: 'failed', reason: 'no_process', target_studio_id: id, closed: false, error: d.forAgent(), userError: STUDIO_USER_ACTION_TEXTS.noProcess, technical });
    }
    if ('gone' in found) {
      launcher.markClosed(id, 'found already closed by close_studio');
      gone(id);
      return reply({ ok: true, target_studio_id: id, closed: false, opened_by_gateway: ours, message: 'That Studio window is already closed.' });
    }
    const { proc } = found;
    const also = found.also ?? [];
    try { for (const p of [proc, ...also]) await reach.host.stopStudio(p.pid); } catch (e) {
      return reply({ ok: false, status: 'failed', target_studio_id: id, closed: false, error: `Could not close the Studio (pid ${proc.pid}) on '${machine}': ${e instanceof Error ? e.message : e}` });
    }
    const unsaved = risky ? 'discarded' : assessed.unsaved;
    // One of several alike: which window went is the machine's to say, so this one is not taken off the list for it.
    if (alike) await studios.listOn(machine).catch(() => null);
    else {
      launcher.markClosed(id, `closed by close_studio (unsaved work: ${unsaved})`);
      gone(id);
    }
    activity.event({ type: 'close-studio', machine, studio: id, message: `closed pid ${[proc, ...also].map((p) => p.pid).join(', ')}${proc.placeId ? ` (place ${proc.placeId})` : proc.file ? ` (${String(proc.file).split(/[\\/]/).pop()})` : ''}; ${ours ? 'opened by the gateway' : "the user's own (user_studio)"}; unsaved work: ${unsaved}${assessed.why ? ` - ${assessed.why}` : ''}${alike ? '; one of several empty Studios there, which are alike' : ''}` });
    return reply({
      ok: true,
      target_studio_id: id,
      closed: true,
      pid: proc.pid,
      ...(also.length ? { also_closed: also.map((p) => p.pid), also_note: 'Studio was showing this copy in more than one process; all of them were closed.' } : {}),
      opened_by_gateway: ours,
      unsaved_work: unsaved,
      unsaved_note: unsaved === 'discarded' ? `${describeUnsaved('discarded')} Why it was risky: ${assessed.why}.` : describeUnsaved(unsaved),
      ...(assessed.lastChange ? { last_change: assessed.lastChange } : {}),
      message: alike ? 'Closed an empty Studio there. Several were open and nothing tells them apart, so this id may still be listed and another one gone.' : 'Closed. To work in that place again, open it with open_place.',
    });
  }

  return { close };
}
