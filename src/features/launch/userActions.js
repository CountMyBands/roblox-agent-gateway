// @ts-check
// The user's own buttons on a Studio window or test copy (the dashboard's
// window panel: Save, Restart, Stop). These are the user's clicks, not agent
// tools: the dashboard calls POST /api/studio-action with its token, and each
// one is recorded in Activity as the user's ('studio-action', by: 'you').
//
//   save     save_place on that window: a published place saves to Roblox, a
//            file (a test copy's included) saves to its file.
//   stop     ends the window through close_studio's own checks (closer.js), as
//            the user: their own windows too (user_studio), and the dashboard
//            confirms first, so unsaved edits are thrown away (discard_unsaved).
//            A test copy closes as close_studio closes it (its file goes).
//   restart  ends it and opens the same place or file on the same machine
//            through the normal launch path (launcher.open: the launch gap,
//            sign-in checks and warm-up hold as for any launch). A test copy
//            restarts through restart.js and keeps its file, purpose and name.
//            The click is answered once the window is closed and the reopen has
//            started (STUDIO_USER_RESTART_ANSWER_MS); restarting() lists the
//            restarts still reopening (Devices' "Restarting…" row) and the ones
//            that didn't come back, with why.
//   publish  a published place only (never a test copy or a file): saves it,
//            then publish.js downloads that saved version and posts it to
//            Open Cloud as the live version. The dashboard confirms first
//            ("This updates the live game"); check() gives the button's reason.
// A playtest never blocks the user. Close and Restart end it with the window: a
// run_playtest run lets go of its copy first (fromRun), so that share stops there
// and never opens another copy. Save and Publish need Edit mode, so in Play they
// answer needsConfirm until the click comes with stopPlaytest, which stops Play.
// Agents' close_studio still refuses (STUDIO_CLOSE_NOT_DURING_PLAYTEST).
import { fill, errorText } from '../../core/text.js';
import { baseName } from '../../machines/placeHost.js';
import { STUDIO_USER_ACTION_TEXTS, STUDIO_USER_RESTART_ANSWER_MS, STUDIO_USER_RESTART_CLEARS_ON_LIST, STUDIO_USER_RESTART_SHOW_FAILED_MS, STUDIO_USER_RESTART_START_PAGE, STUDIO_LAUNCH_CONNECT_TIMEOUT_MS } from '../../constants/launches.js';
import { placeIdInName } from './studios.js';

/** A window's listed name without its "(placeId: N)", for comparing. @param {string|null|undefined} name */
const bareName = (name) => String(name ?? '').replace(/\s*\(placeId:\s*\d+\)\s*$/i, '').trim().toLowerCase();

/**
 * @typedef {{ok: boolean, message?: string, error?: string, target_studio_id?: string|null, unsaved_work?: string, version?: number|null, technical?: string, busy?: boolean, needsConfirm?: boolean, reason?: string}} ActionResult
 * @typedef {'save'|'publish'|'stop'|'restart'} Action
 */

/** The actions, as the API takes them. */
export const USER_ACTIONS = /** @type {const} */ (['save', 'publish', 'stop', 'restart']);

/**
 * @param {object} o
 * @param {import('../../core/activity.js').Activity} o.activity
 * @param {import('./studios.js').StudioAccess} o.studios
 * @param {import('./launcher.js').Launcher} o.launcher
 * @param {ReturnType<typeof import('./closer.js').createCloser>} o.closer
 * @param {ReturnType<typeof import('./restart.js').createRestarter>} o.restarter
 * @param {() => import('./closer.js').TestCopiesForClose|null} o.testCopies
 * @param {(fullId: string) => string|null} [o.windowName] the window's place name, as Devices shows it
 * @param {(fullId: string) => {placeId?: number|null, universeId?: number|null}|null} [o.placeInfo] the studios feature's place for a window
 * @param {(placeId: number) => Promise<number|null>} [o.findUniverse]
 * @param {import('./publish.js').Publisher|null} [o.publisher]
 * @param {<T>(fullId: string, work: () => Promise<T>) => Promise<T>} [o.fromRun] does work on a copy once the run_playtest run using it
 *   has let go of it (any other window: at once)
 * @param {(fullId: string) => Promise<{ok: boolean, error?: string}>} [o.stopPlay] stops Play in a window and waits for Edit mode
 * @param {(fullId: string) => {project: string, by: string}[]} [o.syncsOf] the Rojo syncs a window holds (ROJO_CONNECT_CARRY_ON_RESTART)
 * @param {(o: {fromId: string, machine: string, place: {place_id: number}|{file: string}, held: {project: string, by: string}[], targetStudioId: string|null}) => void} [o.carryOnReopen]
 *   a restart reopened the window's place: its syncs go to the new window once it connects
 * @param {(fullId: string) => Promise<{placeId: number|null, file: string|null}|null>} [o.processPlaceOf] the place or file the
 *   window's Studio process shows (its command line, or its own Studio log): the place lookup's last resort
 * @param {() => number} [o.now]
 * @param {(ms: number) => Promise<void>} [o.sleep]
 */
export function createUserActions({ activity, studios, launcher, closer, restarter, testCopies, windowName = () => null, placeInfo = () => null, findUniverse = async () => null, publisher = null, fromRun = (_id, work) => work(), stopPlay = async () => ({ ok: false, error: 'Play cannot be stopped from here' }), processPlaceOf = async () => null, syncsOf = () => [], carryOnReopen = () => {}, now = Date.now, sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); }) }) {
  /** The window as the user knows it: a copy's purpose or file, else its place's name or file. @param {string} id */
  const nameOf = (id) => {
    const copy = testCopies()?.testCopyOf(id);
    if (copy) return copy.purpose || baseName(copy.file);
    const known = studios.identityOf(id);
    return windowName(id) || known.names[0] || (known.file ? baseName(known.file) : known.placeId ? `place ${known.placeId}` : id);
  };
  /** Records what the user did, as theirs. @param {string} id @param {string} message @param {boolean} ok @param {string|null} [technical] why, for the log */
  const record = (id, message, ok, technical = null) => {
    activity.event({ type: 'studio-action', by: 'you', machine: id.slice(0, id.indexOf(':')), studio: id, message, ...(ok ? {} : { failed: true }), ...(technical ? { detail: { technical } } : {}) });
  };
  /** The window's name, read once before it closes. @type {Map<string, string>} */
  const named = new Map();
  /** @param {string} text @param {string} id @param {Record<string, *>} [vars] */
  const say = (text, id, vars = {}) => fill(text, { name: named.get(id) ?? nameOf(id), ...vars });

  /**
   * The user's restarts still reopening, by the closed window's id, until the reopened window connects; one that
   * didn't come back keeps its reason (error) for STUDIO_USER_RESTART_SHOW_FAILED_MS. key: machine and place, as the
   * launcher keys the reopen.
   * place: what it reopens (null: the Start Page).
   * @type {Map<string, {id: string, machine: string, name: string, key: string, place: {place_id: number}|{file: string}|null, since: number, error: string|null, failedAt: number|null}>}
   */
  const reopening = new Map();
  /** fullId → when a Studio list first showed it (STUDIO_USER_RESTART_CLEARS_ON_LIST). @type {Map<string, number>} */
  const firstListed = new Map();
  /** @param {string} machine @param {*} place */
  const reopenKey = (machine, place) => (place?.file ? `${machine}|file:${place.file}` : `${machine}|place:${place?.place_id}`);
  /** A reopen that did not come back: recorded once, kept with its reason. @param {string} id @param {string} error */
  function reopenFailed(id, error) {
    const r = reopening.get(id);
    if (!r || r.error) return;
    Object.assign(r, { error: say(STUDIO_USER_ACTION_TEXTS.reopenFailed, id, { error }), failedAt: now() });
    record(id, r.error, false);
  }

  /**
   * The window is gone: its machine lists its Studios and this one is not among them (a click that
   * raced the window closing). A machine that can't list now counts as open, so the action says why;
   * so does a copy still on the list or a window the gateway is opening (not listed until it connects).
   * @param {string} id
   */
  async function closedAlready(id) {
    if (testCopies()?.testCopyOf(id) || launcher.openedAs(id)) return false;
    let listed;
    try { listed = await studios.listOn(id.slice(0, id.indexOf(':'))); } catch { return false; }
    return Array.isArray(listed) && !listed.some((s) => s.target_studio_id === id);
  }

  /**
   * The place or file a window shows, to open it again: how the gateway opened it, its listed name, else the place
   * the window reported (studios.placeIdOf: the place Devices shows). A Studio on a Windows PC can be listed by
   * its place's name alone ("its too soon for that", no "(placeId: N)"), so only the last one knows it there.
   * @param {string} id @returns {Promise<{place_id: number}|{file: string}|null>}
   */
  async function placeOf(id) {
    const opened = launcher.openedAs(id);
    if (opened?.place?.file) return { file: opened.place.file };
    if (opened?.place?.place_id) return { place_id: opened.place.place_id };
    const known = studios.identityOf(id);
    if (known.placeId) return { place_id: known.placeId };
    if (known.file) return { file: known.file };
    const reported = await studios.placeIdOf(id).catch(() => null);
    if (reported) return { place_id: reported };
    // Studio could not be asked (no execute_luau there) and the name says nothing: what its process shows.
    const shown = await processPlaceOf(id).catch(() => null);
    if (shown?.placeId) return { place_id: shown.placeId };
    if (shown?.file) return { file: shown.file };
    return null;
  }

  /**
   * Edit mode for Save and Publish: null once the window is in it (or its mode can't be read: the save says why).
   * In Play, asks first (needsConfirm); with stopPlaytest it stops Play, taking a run's copy from the run.
   * @param {string} id @param {boolean} stopPlaytest @returns {Promise<ActionResult|null>}
   */
  async function editMode(id, stopPlaytest) {
    const state = await studios.mode(id).catch(() => null);
    if (!state || state.mode === 'Edit') return null;
    if (!stopPlaytest) return { ok: false, needsConfirm: true, reason: 'playtest_running', error: say(STUDIO_USER_ACTION_TEXTS.playing, id) };
    const stopped = await fromRun(id, () => stopPlay(id)).catch((e) => ({ ok: false, error: errorText(e) }));
    if (stopped.ok) return null;
    const message = say(STUDIO_USER_ACTION_TEXTS.stopPlayFailed, id, { error: stopped.error || 'Studio did not go back to Edit mode' });
    record(id, message, false);
    return { ok: false, error: message };
  }

  /**
   * Close's work, the user's confirmed click: their own windows too, edits and any playtest thrown away. The run using a
   * copy lets go of it first.
   * @param {string} id
   */
  const closeAsUser = (id) => fromRun(id, () => closer.close({ target_studio_id: id, user_studio: true, discard_unsaved: true }, { byUser: true }));

  /** @param {string} id @param {boolean} [stopPlaytest] @returns {Promise<ActionResult>} */
  async function save(id, stopPlaytest = false) {
    const held = await editMode(id, stopPlaytest);
    if (held) return held;
    const r = await studios.save(id);
    const ok = r.status === 'Saved' || r.status === 'NotNeeded';
    const message = ok ? say(STUDIO_USER_ACTION_TEXTS.saved, id)
      : r.status === 'NeedsUserAction' ? say(STUDIO_USER_ACTION_TEXTS.saveNeedsUser, id)
        : r.status === 'Busy' ? say(STUDIO_USER_ACTION_TEXTS.saveBusy, id)
          : say(STUDIO_USER_ACTION_TEXTS.saveFailed, id, { error: r.error || r.status });
    record(id, message, ok);
    return ok ? { ok, message } : { ok, error: message };
  }

  /**
   * The published place a window shows, or why it can't be published.
   * @param {string} id @returns {{placeId: number, universeId: number|null}|{why: string}}
   */
  function publishable(id) {
    if (testCopies()?.testCopyOf(id)) return { why: STUDIO_USER_ACTION_TEXTS.publishCopy };
    const known = studios.identityOf(id);
    const opened = launcher.openedAs(id);
    if (known.file || opened?.place?.file) return { why: STUDIO_USER_ACTION_TEXTS.publishFile };
    const info = placeInfo(id);
    const placeId = Number(info?.placeId || known.placeId || opened?.place?.place_id || 0);
    if (!placeId) return { why: STUDIO_USER_ACTION_TEXTS.publishNoPlace };
    return { placeId, universeId: Number(info?.universeId || opened?.place?.universe_id || 0) || null };
  }

  /** @param {string} id @param {boolean} [stopPlaytest] @returns {Promise<ActionResult>} */
  async function publish(id, stopPlaytest = false) {
    const fail = (/** @type {string} */ message) => { record(id, message, false); return { ok: false, error: message }; };
    const target = publishable(id);
    if ('why' in target) return fail(say(STUDIO_USER_ACTION_TEXTS.publishFailed, id, { error: target.why }));
    if (!publisher) return fail(say(STUDIO_USER_ACTION_TEXTS.publishFailed, id, { error: STUDIO_USER_ACTION_TEXTS.publishNotSetUp }));
    let universeId = target.universeId;
    if (!universeId) { try { universeId = await findUniverse(target.placeId); } catch { universeId = null; } }
    if (!universeId) return fail(say(STUDIO_USER_ACTION_TEXTS.publishFailed, id, { error: `the universe of place ${target.placeId} could not be looked up` }));
    const why = await publisher.whyNot(universeId);
    if (why) return fail(say(STUDIO_USER_ACTION_TEXTS.publishFailed, id, { error: why }));
    const held = await editMode(id, stopPlaytest);
    if (held) return held;
    // Saved first, so Roblox's latest saved version is what the window shows.
    const saved = await studios.save(id);
    if (saved.status !== 'Saved' && saved.status !== 'NotNeeded') {
      const reason = saved.status === 'NeedsUserAction' ? 'Studio is waiting for someone at that machine (a dialog is open)'
        : saved.status === 'Busy' ? 'Studio is busy, try again in a moment' : `it could not be saved first (${saved.error || saved.status})`;
      return fail(say(STUDIO_USER_ACTION_TEXTS.publishFailed, id, { error: reason }));
    }
    const out = await publisher.publish({ placeId: target.placeId, universeId });
    if (!out.ok && out.busy) {
      // Roblox was busy (STUDIO_PUBLISH_BUSY_STATUSES): calm, not a failure the user must act on; Roblox's words in Activity.
      const message = say(STUDIO_USER_ACTION_TEXTS.publishBusy, id);
      activity.event({ type: 'studio-action', by: 'you', machine: id.slice(0, id.indexOf(':')), studio: id, message, detail: { technical: out.error } });
      return { ok: false, error: message, busy: true, technical: out.error };
    }
    if (!out.ok) return fail(say(STUDIO_USER_ACTION_TEXTS.publishFailed, id, { error: out.error }));
    const message = say(STUDIO_USER_ACTION_TEXTS.published, id, { version: out.version ? ` (version ${out.version})` : '' });
    record(id, message, true);
    return { ok: true, message, version: out.version };
  }

  /** @param {string} id @returns {Promise<ActionResult>} */
  async function stop(id) {
    const r = await closeAsUser(id);
    const message = r.ok ? say(STUDIO_USER_ACTION_TEXTS.stopped, id) : say(STUDIO_USER_ACTION_TEXTS.stopFailed, id, { error: r.userError || r.error || r.message || 'it could not be closed' });
    record(id, message, Boolean(r.ok), r.technical);
    return r.ok ? { ok: true, message, ...(r.unsaved_work ? { unsaved_work: r.unsaved_work } : {}) } : { ok: false, error: message, ...(r.technical ? { technical: r.technical } : {}) };
  }

  /** @param {string} id @returns {Promise<ActionResult>} */
  async function restart(id) {
    if (testCopies()?.testCopyOf(id)) {
      // restart.js keeps the copy's file, so it reopens with its purpose and name; the user's click throws its edits away.
      const r = await fromRun(id, () => restarter.restart(id, { why: 'from the dashboard', discardUnsaved: true, userClick: true }));
      const message = r.ok ? say(STUDIO_USER_ACTION_TEXTS.restarted, id)
        : say(STUDIO_USER_ACTION_TEXTS.restartFailed, id, { error: r.reason === 'no_process' ? STUDIO_USER_ACTION_TEXTS.noProcess : r.error || r.reason || 'it could not be restarted' });
      const technical = !r.ok && r.reason === 'no_process' ? r.error ?? null : null;
      record(id, message, r.ok, technical);
      return r.ok ? { ok: true, message, target_studio_id: r.target_studio_id ?? null } : { ok: false, error: message, ...(technical ? { technical } : {}) };
    }
    const place = await placeOf(id);
    if (!place && !STUDIO_USER_RESTART_START_PAGE) {
      const message = say(STUDIO_USER_ACTION_TEXTS.restartUnknownPlace, id);
      record(id, message, false);
      return { ok: false, error: message };
    }
    const machine = id.slice(0, id.indexOf(':'));
    if (!place) return restartToStartPage(id, machine);
    // Read before the close: the reopened window gets the same syncs (ROJO_CONNECT_CARRY_ON_RESTART).
    const held = syncsOf(id);
    // The reopened window keeps its owner: the user's own (a second user's, the user's) stays theirs, never "opened by an agent"; one an agent opened stays the agent's.
    const agentsWindow = launcher.openedAs(id)?.launched === true;
    const closed = await closeAsUser(id);
    if (!closed.ok) {
      const message = say(STUDIO_USER_ACTION_TEXTS.restartFailed, id, { error: closed.userError || closed.error || closed.message || 'it could not be closed' });
      record(id, message, false, closed.technical);
      return { ok: false, error: message, ...(closed.technical ? { technical: closed.technical } : {}) };
    }
    // The normal launch path: the gap between launches, sign-in checks and warm-up all hold, but never the relaunch
    // cooldown (the user's own click, userClick). Its connection is not waited for, and the click is answered after
    // STUDIO_USER_RESTART_ANSWER_MS at most: Devices shows the reopen.
    reopening.set(id, { id, machine, name: named.get(id) ?? nameOf(id), key: reopenKey(machine, place), place, since: now(), error: null, failedAt: null });
    const opening = launcher.open({ machine, ...place, wait_seconds: 0 }, { byUser: !agentsWindow, userClick: true }).then((again) => {
      const ok = Boolean(again.ok) || again.status === 'starting';
      if (ok && held.length) carryOnReopen({ fromId: id, machine, place, held, targetStudioId: /** @type {*} */ (again).target_studio_id ?? null });
      if (!ok) reopenFailed(id, String(again.message ?? again.status ?? 'it could not be opened'));
      else if (again.status === 'connected') reopening.delete(id);
      return again;
    }, (e) => { reopenFailed(id, errorText(e)); return null; });
    const again = await Promise.race([opening, sleep(STUDIO_USER_RESTART_ANSWER_MS).then(() => undefined)]);
    const failed = reopening.get(id)?.error ?? null;
    if (failed) return { ok: false, error: failed };
    const message = say(STUDIO_USER_ACTION_TEXTS.restarted, id);
    record(id, message, true);
    return { ok: true, message, target_studio_id: /** @type {*} */ (again)?.target_studio_id ?? null };
  }

  /**
   * Restart when the gateway can't know the window's place or file (STUDIO_USER_RESTART_START_PAGE): the window closes
   * as with Close, then Studio opens again on that machine on its Start Page, where the user picks the place. Its syncs
   * can't follow (no place to match). The click is answered within STUDIO_USER_RESTART_ANSWER_MS, as a reopen is.
   * @param {string} id @param {string} machine @returns {Promise<ActionResult>}
   */
  async function restartToStartPage(id, machine) {
    const agentsWindow = launcher.openedAs(id)?.launched === true;
    const closed = await closeAsUser(id);
    if (!closed.ok) {
      const message = say(STUDIO_USER_ACTION_TEXTS.restartFailed, id, { error: closed.userError || closed.error || closed.message || 'it could not be closed' });
      record(id, message, false, closed.technical);
      return { ok: false, error: message, ...(closed.technical ? { technical: closed.technical } : {}) };
    }
    reopening.set(id, { id, machine, name: named.get(id) ?? nameOf(id), key: `${machine}|startPage`, place: null, since: now(), error: null, failedAt: null });
    const opening = launcher.openStartPage(machine, { byUser: !agentsWindow }).then((again) => {
      if (again.ok) reopening.delete(id); // the Start Page window shows by itself once Studio connects
      else reopenFailed(id, again.message);
      return again;
    }, (e) => { reopenFailed(id, errorText(e)); return null; });
    await Promise.race([opening, sleep(STUDIO_USER_RESTART_ANSWER_MS)]);
    const failed = reopening.get(id)?.error ?? null;
    if (failed) return { ok: false, error: failed };
    const message = say(STUDIO_USER_ACTION_TEXTS.restartedStartPage, id);
    record(id, message, true);
    return { ok: true, message, start_page: true };
  }

  /** Drops what Devices no longer shows: failed reopens past STUDIO_USER_RESTART_SHOW_FAILED_MS, and pending ones past the connect limit. */
  function sweepReopening() {
    const t = now();
    for (const [id, r] of reopening) {
      if (r.failedAt !== null ? t - r.failedAt > STUDIO_USER_RESTART_SHOW_FAILED_MS : t - r.since > STUDIO_LAUNCH_CONNECT_TIMEOUT_MS + STUDIO_USER_RESTART_SHOW_FAILED_MS) reopening.delete(id);
    }
  }

  return {
    /**
     * The user's restarts Devices shows: each closed window still reopening (error null), or one that didn't come back
     * (error: the one line why). @returns {{id: string, machine: string, name: string, since: string, error: string|null}[]}
     */
    restarting() {
      sweepReopening();
      return [...reopening.values()].map((r) => ({ id: r.id, machine: r.machine, name: r.name, since: new Date(r.since).toISOString(), error: r.error }));
    },

    /** A window the launcher opened connected: the restart that reopened its place is done. @param {string} machine @param {*} place */
    reopened(machine, place) {
      const key = reopenKey(machine, place);
      for (const [id, r] of reopening) if (r.key === key && !r.error) reopening.delete(id);
    },

    /**
     * STUDIO_USER_RESTART_CLEARS_ON_LIST: every Studio list of a machine (the router's noteListed). A restart there is
     * done once a window first listed after its click, not a test copy and not the closed one, shows its place or file;
     * a "Didn't reopen" row goes too, as the window did come back.
     * @param {string} machine @param {{id: string, name?: string|null}[]} list
     */
    listed(machine, list) {
      if (!STUDIO_USER_RESTART_CLEARS_ON_LIST) return;
      const t = now();
      const ids = new Set(list.map((s) => `${machine}:${s.id}`));
      for (const fullId of ids) if (!firstListed.has(fullId)) firstListed.set(fullId, t);
      for (const fullId of [...firstListed.keys()]) if (fullId.startsWith(`${machine}:`) && !ids.has(fullId)) firstListed.delete(fullId);
      for (const [id, r] of reopening) {
        if (r.machine !== machine || !r.place) continue;
        const place = r.place;
        const back = list.find((s) => {
          const fullId = `${machine}:${s.id}`;
          if (fullId === id || (firstListed.get(fullId) ?? 0) <= r.since || testCopies()?.testCopyOf(fullId)) return false;
          if ('file' in place) return bareName(s.name) === baseName(place.file).toLowerCase();
          return placeIdInName(s.name) === place.place_id || (Boolean(bareName(s.name)) && bareName(s.name) === bareName(r.name));
        });
        if (back) reopening.delete(id);
      }
    },

    /**
     * A launch ended without a window (never connected, refused late): the restart waiting on it says why.
     * @param {{machine: string, place: *, outcome: string, message?: string|null}} rec the launcher's record
     */
    launchEnded(rec) {
      if (rec.outcome === 'connected' || rec.outcome === 'starting' || rec.outcome === 'launching') return;
      const key = reopenKey(rec.machine, rec.place);
      for (const [id, r] of reopening) if (r.key === key) reopenFailed(id, rec.message || rec.outcome);
    },

    /**
     * Why each button that needs asking can't be used now (null when it can):
     * Publish and Restart, for the panel (GET /api/studio-action/check). The
     * rest the dashboard knows from the map.
     * @param {string} id @returns {Promise<{publish: {off: string|null}, restart: {off: string|null, startPage?: boolean}}>}
     */
    async check(id) {
      const wid = String(id ?? '').trim();
      // Restart reopens the same place or file (a test copy its own file); when the gateway can't know which, Studio
      // reopens on its Start Page (startPage: the confirm says so), so Restart is always offered.
      const known = Boolean(testCopies()?.testCopyOf(wid)) || Boolean(await placeOf(wid));
      const restart = known ? { off: null } : STUDIO_USER_RESTART_START_PAGE ? { off: null, startPage: true } : { off: STUDIO_USER_ACTION_TEXTS.restartOff };
      const target = publishable(wid);
      if ('why' in target) return { publish: { off: target.why }, restart };
      if (!publisher) return { publish: { off: STUDIO_USER_ACTION_TEXTS.publishNotSetUp }, restart };
      let universeId = target.universeId;
      if (!universeId) { try { universeId = await findUniverse(target.placeId); } catch { universeId = null; } }
      return { publish: { off: await publisher.whyNot(universeId) }, restart };
    },

    /**
     * Devices' Close (POST /api/studios/close), answered as close_studio answers. A test copy closes at once; any other
     * window only with confirm (the dashboard's dialog), before which close_studio's own refusal says what it would end.
     * @param {string} id @param {{confirm?: boolean}} [o] @returns {Promise<Record<string, *>>}
     */
    async close(id, { confirm = false } = {}) {
      const target = String(id ?? '').trim();
      return confirm || testCopies()?.testCopyOf(target) ? closeAsUser(target) : closer.close({ target_studio_id: target });
    },

    /**
     * Runs one of the user's buttons on a window.
     * @param {string} id the window's target_studio_id @param {string} action
     * @param {{stopPlaytest?: boolean}} [o] stopPlaytest: the user said yes to stopping the playtest there (Save, Publish)
     * @returns {Promise<ActionResult>}
     */
    async run(id, action, { stopPlaytest = false } = {}) {
      const target = String(id ?? '').trim();
      if (!target.includes(':')) return { ok: false, error: `Not a Studio window: '${target}'.` };
      if (!USER_ACTIONS.includes(/** @type {*} */ (action))) return { ok: false, error: `Unknown action '${action}': ${USER_ACTIONS.join(', ')}.` };
      if (await closedAlready(target)) return { ok: false, error: STUDIO_USER_ACTION_TEXTS.windowClosed };
      named.set(target, nameOf(target));
      if (action === 'save') return save(target, stopPlaytest);
      if (action === 'publish') return publish(target, stopPlaytest);
      if (action === 'stop') return stop(target);
      if (action === 'restart') return restart(target);
      return { ok: false, error: `Unknown action '${action}': ${USER_ACTIONS.join(', ')}.` };
    },
  };
}
