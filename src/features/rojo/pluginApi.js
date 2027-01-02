// @ts-check
// The gateway's side of its own Studio plugin (plugin/: Rojo's client with
// the gateway's project list), served on the plugin API (manager.js:
// POST /api/plugin/projects, /report, /connect, /disconnect). The leases stay
// the one record of who syncs what:
//
//   projects    every project the gateway knows, on any machine: its host
//               machine, who syncs it, and what this window may do (action:
//               sync, here, move, none, with why). The panel groups them.
//   report      every few seconds the plugin says what Rojo syncs in its
//               window. A sync the window holds is kept; one the gateway did
//               not grant takes the lease under the same rules as agents
//               (sync.claim, by 'plugin'), or is told to disconnect, saying
//               why ("Synced to MacBook › Hollow Game now"); a lease
//               whose window stopped syncing is released. The answer carries
//               the project list too, so the panel stays current. An
//               out-of-date plugin (its version or build) is reinstalled on
//               its machine, and its window restarted or told to restart
//               (pluginUpdates.js).
//   connect     the panel's Sync or Move here: the lease first (one window at
//               a time, takeover only when asked, never from the user's own
//               Studio for an agent: ROJO_CONNECT_KEEP_USER_STUDIO; the user
//               may move it from their own window with an explicit confirm,
//               recorded by: 'user'), the links readied, then the address the
//               plugin connects to (this PC, the app's tunnel, Tailscale or LAN).
//   disconnect  the panel's Disconnect: the window's leases go.
//
// The machine comes from the plugin's secret (manager.js pins it; the body's
// machine only without ROJO_PLUGIN_API_REQUIRES_SECRET), the place from the
// plugin. Which window it is comes from the id rojo_connect stamps into
// its folder, else the session it was matched to before, else the one listed
// window on that machine with its place (or, failing that, its name, or the
// only window there). A window it can't name can't hold a lease, so its sync
// is refused (ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY).
import { MACHINES_RENAME_REINSTALLS_PLUGIN } from '../../constants/machines.js';
import { RuleRefusal } from '../../rules/decision.js';
import { redactTokens } from '../../core/text.js';
import { cleanPlaceName, isGenericPlaceName, placeFromListedName, stripPlaceIdSuffix } from '../studios/identity.js';
import {
  ROJO_CONNECT_TAKEOVER, ROJO_CONNECT_TIMEOUT_SECONDS, ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY, ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY_PANEL_TEXT, ROJO_GATEWAY_PLUGIN_ONLY_PLACE_PROJECTS, ROJO_GATEWAY_PLUGIN_RESTART_TEXT,
  ROJO_GATEWAY_PLUGIN_UNLISTED_GRACE_MS, ROJO_GATEWAY_PLUGIN_UNLISTED_PANEL_TEXT, ROJO_GATEWAY_PLUGIN_VERSION,
} from '../../constants/rojo.js';

const SESSION_CHARS = 64; // not-a-rule: a GUID's length with room to spare

/**
 * @typedef {import('./sync.js').StudioRow} StudioRow
 * @typedef {import('./projects.js').Project} Project
 * @typedef {import('../../rules/decision.js').Decision} Decision
 * @typedef {{fullId: string, machine: string, why?: undefined}|{why: string, unlisted?: boolean, fullId?: undefined, machine?: undefined}} Who  unlisted: no listed window fits yet (the list may lag: a restart, a window just opened)
 */

/**
 * @param {{
 *   activity: import('../../core/activity.js').Activity, router: {backends?: Map<string, *>},
 *   projects: import('./projects.js').Projects, leases: import('../../core/rojoLease.js').RojoLeases,
 *   sync: ReturnType<typeof import('./sync.js').createSync>, links?: ReturnType<typeof import('./links.js').createLinks>|null,
 *   updates?: import('./pluginUpdates.js').PluginUpdates|null,
 *   restartWindow?: ((fullId: string) => Promise<{ok: boolean, message?: string, error?: string}>)|null,
 *   now?: () => number,
 * }} o  updates: keeping the plugin current (without it, an older version is only told so); restartWindow: the
 *   dashboard's Save and Restart for a window (the banner's Restart)
 */
export function createPluginApi({ activity, router, projects, leases, sync, links = null, updates = null, restartWindow = null, now = Date.now }) {
  /** session|project → when its window first could not be named for want of a listed window (ROJO_GATEWAY_PLUGIN_UNLISTED_GRACE_MS) @type {Map<string, number>} */
  const unlistedSince = new Map();
  /** session → the window it was matched to @type {Map<string, string>} */
  const sessions = new Map();
  /** Decisions already recorded for a session's unknown-window sync (so a report every few seconds records it once). @type {Set<string>} */
  const decided = new Set();

  const machineOf = (/** @type {string} */ fullId) => fullId.slice(0, Math.max(0, fullId.indexOf(':')));
  const labelOf = (/** @type {string} */ machine) => router.backends?.get(machine)?.label || machine;

  /** @param {StudioRow|null|undefined} row */
  const rowPlaceId = (row) => {
    const probed = Number(row?.place?.placeId) || 0;
    if (probed > 0) return probed;
    const listed = Number(placeFromListedName(row?.name).placeId) || 0;
    return listed > 0 ? listed : 0;
  };
  /** @param {StudioRow|null|undefined} row */
  const rowCleanName = (row) => stripPlaceIdSuffix(row?.displayName) || cleanPlaceName(row?.place?.name, row?.name) || stripPlaceIdSuffix(row?.name) || null;
  /** Play-session Server/Client windows and Start Pages never host Edit-mode Rojo syncs. @param {StudioRow} row */
  const isEditWindow = (row) => row.owner !== 'playSession' && row.owner !== 'startPage' && row.noPlaceOpen !== true;
  /** @param {StudioRow} row @param {string} place */
  const matchesPlaceName = (row, place) => {
    const target = stripPlaceIdSuffix(place);
    if (!target || isGenericPlaceName(target)) return false;
    return [rowCleanName(row), stripPlaceIdSuffix(row.place?.name), stripPlaceIdSuffix(row.name)].includes(target);
  };

  /**
   * Which listed window the plugin is in.
   * @param {*} body @returns {Who}
   */
  function resolve(body) {
    const rows = sync.snapshot();
    /** @param {string} id */
    const rowById = (id) => rows.find((r) => r.target_studio_id === id) ?? null;
    const machine = typeof body?.machine === 'string' ? body.machine : '';
    const session = typeof body?.session === 'string' ? body.session.slice(0, SESSION_CHARS) : '';
    const hasPlaceId = body?.placeId !== undefined && body?.placeId !== null;
    const placeId = Number(body?.placeId) || 0;
    /** @param {string} id @returns {Who} */
    const found = (id) => {
      if (session) sessions.set(session, id);
      return { fullId: id, machine: machineOf(id) };
    };
    /** The window is known to hold another published place than the plugin's. @param {StudioRow} row */
    const otherPlace = (row) => placeId > 0 && rowPlaceId(row) > 0 && rowPlaceId(row) !== placeId;
    const place = typeof body?.place === 'string' ? body.place : '';
    // A window whose place was never read (its probe fails or hasn't run) but whose name names another place than the
    // plugin's (ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY says when it mattered).
    /** @param {StudioRow} row */
    const otherName = (row) => {
      const mine = stripPlaceIdSuffix(place);
      const theirs = rowCleanName(row);
      return Boolean(mine && theirs) && !isGenericPlaceName(mine) && !isGenericPlaceName(/** @type {string} */ (theirs)) && !matchesPlaceName(row, place);
    };
    // A published place's plugin is never in a window whose place answered PlaceId 0 (a local file): such a window
    // only counted as "not read yet", and two of a second user's syncs were bound to their local file
    // (ROJO_CONNECT_SAME_GAME_ONLY says when). Nor in an unread window named for another place (otherName).
    /** @param {StudioRow} row */
    const contradicts = (row) => otherPlace(row) || (placeId > 0 && !rowPlaceId(row) && (row.unpublished === true || otherName(row)));
    const stamped = typeof body?.studioId === 'string' ? body.studioId : '';
    const stampedRow = stamped ? rowById(stamped) : null;
    if (stampedRow && (!machine || machineOf(stamped) === machine) && !otherPlace(stampedRow)) return found(stamped);
    // The stamp names a window that holds a lease here though the list doesn't show it (yet): right after a gateway
    // restart the machine's Studio list is still loading, and the lease kept across it says which window this is.
    if (stamped && !stampedRow && machine && machineOf(stamped) === machine && sync.projectsOf(stamped).length) return found(stamped);
    // A session matched before counts only on the same machine and only when its place still agrees: never a window
    // known to hold another place, or none while the plugin says it has one.
    const before = session ? sessions.get(session) : undefined;
    const beforeRow = before ? rowById(before) : null;
    if (beforeRow && (!machine || machineOf(before) === machine)) {
      if (contradicts(beforeRow)) sessions.delete(session);
      else return found(before);
    }
    if (!machine) return { why: 'the plugin did not say which machine it is on' };
    const allMine = rows.filter((r) => r.machine === machine);
    if (!allMine.length) return { why: 'no Studio window is listed there', unlisted: true };
    const mine = allMine.filter(isEditWindow);
    if (!mine.length) return { why: 'no open place window is listed there', unlisted: true };
    /** @param {StudioRow[]} list */
    const one = (list) => (list.length === 1 ? list[0].target_studio_id : null);
    if (placeId > 0) {
      const same = mine.filter((r) => rowPlaceId(r) === placeId);
      if (same.length > 1) return { why: `${same.length} windows there have place ${placeId} open` };
      if (same.length === 1) return found(same[0].target_studio_id);
      // Never bind a published place to a window proven to hold a different placeId, or none (a local file).
      const unprobed = mine.filter((r) => rowPlaceId(r) === 0 && r.unpublished !== true);
      if (!unprobed.length) return { why: `no listed window there has place ${placeId} open yet`, unlisted: true };
      const byName = place ? one(unprobed.filter((r) => matchesPlaceName(r, place))) : null;
      if (byName) return found(byName);
      // The one window there whose place isn't read yet, unless its name says it holds another place.
      const onlyUnprobed = one(unprobed.filter((r) => !r.testCopy));
      if (onlyUnprobed && !otherName(/** @type {StudioRow} */ (rowById(onlyUnprobed)))) return found(onlyUnprobed);
      return { why: `no listed window there has place ${placeId} open yet`, unlisted: true };
    }
    if (hasPlaceId) {
      // Unpublished local file / test copy (placeId: 0): never bind to a published place window.
      const unpublished = mine.filter((r) => rowPlaceId(r) === 0);
      if (!unpublished.length) return { why: 'no unpublished Studio window is listed there yet', unlisted: true };
      const byName = place ? one(unpublished.filter((r) => matchesPlaceName(r, place) || r.name === place)) : null;
      const only = byName ?? one(unpublished);
      if (only) return found(only);
      return { why: `${unpublished.length} windows there could be this one` };
    }
    const byName = place ? one(mine.filter((r) => matchesPlaceName(r, place) || r.name === place)) : null;
    const only = byName ?? one(mine);
    if (only) return found(only);
    return { why: `${mine.length} windows there could be this one` };
  }

  /**
   * The refusal of a sync in a window the gateway can't name (recorded once per session and project when `once`).
   * @param {*} body @param {string} why @param {string|null} [once]
   */
  function unknownWindow(body, why, once = null) {
    const machine = typeof body?.machine === 'string' && body.machine ? body.machine : 'unknown';
    const init = {
      constant: 'rojo.ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY', action: /** @type {const} */ ('refuse'), machine,
      summary: `Refused a Rojo sync by hand in a Studio window on '${machine}' the gateway can't name (${why})`,
      detail: { machine, why, place: typeof body?.place === 'string' ? body.place : '', placeId: Number(body?.placeId) || 0 },
    };
    if (once && decided.has(once)) return null;
    if (once) decided.add(once);
    return activity.decide(init);
  }

  /** What the plugin's widget says about a refusal: who has it now, else the rule's own words. @param {Decision} d @param {Project} project */
  function shortWhy(d, project) {
    const holder = leases.holderOf(project.id);
    const exclusive = d.constant === 'rojo.ROJO_CONNECT_EXCLUSIVE' || d.constant === 'rojo.ROJO_CONNECT_KEEP_USER_STUDIO';
    if (exclusive && holder) return `Synced to ${labelOf(holder.machine)} › ${windowView(holder.studioId).name ?? stripPlaceIdSuffix(holder.label) ?? holder.studioId} now`;
    return d.agentText;
  }

  /**
   * A window as the panel names it. @param {string} fullId
   * @param {*[]} [rows] the Studio list, when the caller already has it (one list per answer, not one per project)
   */
  function windowView(fullId, rows = sync.snapshot()) {
    const machine = machineOf(fullId);
    const row = rows.find((r) => r.target_studio_id === fullId);
    return { studioId: fullId, machine, machineLabel: labelOf(machine), name: rowCleanName(row) };
  }

  /**
   * Whether two of the user's own windows show the same place under the same name (one is that place reopened; the
   * other's lease is stale). A window the gateway opened (an agent's copy of the place) is never "the same": it gets
   * Move here, confirmed. @param {string} a @param {string} b @param {*[]} [rows] the Studio list, as windowView
   */
  function sameWindow(a, b, rows = sync.snapshot()) {
    if (sync.gatewayWindow(a) || sync.gatewayWindow(b)) return false;
    const ra = rows.find((r) => r.target_studio_id === a);
    const rb = rows.find((r) => r.target_studio_id === b);
    if (!ra || !rb || ra.machine !== rb.machine) return false;
    const place = sync.windowPlaceId(ra);
    return place > 0 && place === sync.windowPlaceId(rb) && Boolean(rowCleanName(ra)) && rowCleanName(ra) === rowCleanName(rb);
  }

  /**
   * Why a project can't sync into a local file (the window's PlaceId is 0), or null: Rojo refuses a project whose
   * servePlaceIds don't name the place, and a local file has none. Only a plugin that sent its placeId is judged.
   * @param {{name: string, placeIds?: number[]|null}} p @param {*} placeId
   */
  function localFileRefusal(p, placeId) {
    if (placeId !== 0 || !(p.placeIds ?? []).length) return null;
    return `${p.name} only syncs into its own place`;
  }

  /**
   * Every project, for the panel in one window (or none it can name): the
   * machine hosting it (machine, hostLabel), who syncs it, and what this
   * window may do:
   *   here  this window syncs it (by: 'agent', 'plugin' or 'user')
   *   sync  nobody does: Sync; with takeover, a stale lease holds it (its
   *         window is gone, holderGone, or is this same place under the same
   *         name): Sync here takes it over
   *   move  another live window does: Move here, confirmed in the row
   *   none  it can't sync here; why says so (the panel shows it)
   * In a published place only the projects that name it are listed, and the
   * one this window syncs (ROJO_GATEWAY_PLUGIN_ONLY_PLACE_PROJECTS).
   * @param {{fullId: string, machine: string}|null} target @param {*} placeId @param {string} [noWindow]
   * @param {*[]} [all] projects.list(), when the caller already has it
   */
  function listFor(target, placeId, noWindow = 'Lost track of this window', all = projects.list()) {
    const place = Number(placeId) || 0;
    // One Studio list for the whole answer: the plugin asks every few seconds, and each held project named its window
    // up to three times.
    const rows = sync.snapshot();
    const missing = new Set(all.filter((/** @type {*} */ p) => p.missing).map((/** @type {*} */ p) => p.id));
    const listed = all.map((/** @type {*} */ p) => {
      const holder = leases.holderOf(p.id);
      const holderGateway = holder ? sync.gatewayWindow(holder.studioId) : false;
      const holderView = holder ? windowView(holder.studioId, rows) : null;
      const base = {
        // machine: where it is hosted; host and port: Rojo's address as the project list gives it (the sync's own comes from connect).
        id: p.id, name: p.name, label: p.label, machine: p.machine, hostLabel: labelOf(p.machine), host: p.host, port: p.port, state: p.state,
        placeIds: p.placeIds ?? [], placeMatches: place > 0 && (p.placeIds ?? []).includes(place),
        holder: holderView ? { ...holderView, name: holderView.name ?? stripPlaceIdSuffix(holder?.label), userStudio: !holderGateway, by: holder?.by } : null,
      };
      if (!target) return { ...base, action: 'none', why: noWindow };
      if (holder?.studioId === target.fullId) return { ...base, action: 'here' };
      const local = localFileRefusal(p, placeId);
      if (local) return { ...base, action: 'none', why: local };
      const found = projects.find(p.id).project;
      const no = found ? sync.accessRefusal(found, target, { rows }) : { summary: 'Unknown project' };
      if (no) return { ...base, action: 'none', why: no.summary };
      if (!holder) return { ...base, action: 'sync' };
      // The window holding it is gone, or is this same place again under the same name (a reopened Studio): a stale
      // lease, so Sync here takes it over with one click (the user 2026-12-06: "how tf do i use this it has no buttons").
      const gone = !sync.isListed?.(holder.studioId);
      if (gone || sameWindow(holder.studioId, target.fullId, rows)) return { ...base, action: 'sync', takeover: true, ...(gone ? { holderGone: true } : {}) };
      const where = `Synced to ${labelOf(holder.machine)} › ${holderView?.name ?? stripPlaceIdSuffix(holder.label) ?? holder.studioId} now`;
      if (ROJO_CONNECT_TAKEOVER !== 'onRequest') return { ...base, action: 'none', why: where };
      // Held by another live window: Move here, always. The panel is a person's click (agents use rojo_connect), so a
      // window the gateway opened offers it too; the person confirms it in the row.
      return { ...base, action: 'move' };
    });
    // A project whose folder is gone is not offered (it can't sync); the one this window still holds stays listed.
    const present = listed.filter((p) => p.action === 'here' || !missing.has(p.id));
    if (!ROJO_GATEWAY_PLUGIN_ONLY_PLACE_PROJECTS || place <= 0) return present;
    return present.filter((p) => p.placeMatches || p.action === 'here');
  }

  /** What every answer to a window carries: its name, what it syncs, and the list. @param {Who} who @param {*} body */
  function view(who, body) {
    const target = who.fullId ? { fullId: who.fullId, machine: who.machine } : null;
    const held = target ? sync.projectsOf(target.fullId)[0] ?? null : null;
    // The frozen code a test copy is syncing now (exports.js) is listed to the local files on its machine alone, copies
    // being local files: which of them is asking is not always known this early.
    const machine = who.machine ?? body?.machine;
    const syncing = Number(body?.placeId) ? [] : (sync.copySyncsNow?.() ?? []).filter((c) => machineOf(c.studioId) === machine);
    const all = [...projects.list(), ...syncing.flatMap((c) => { const run = projects.exported?.get(c.project); return run ? [projects.publicProject(run)] : []; })];
    const p = held ? all.find((/** @type {*} */ x) => x.id === held) : null;
    const lease = held ? leases.holderOf(held) : null;
    return {
      window: target ? windowView(target.fullId) : null,
      holds: held ? { id: held, name: p?.name ?? held, by: lease?.by ?? null } : null,
      // Studios on this machine sync only a window the user picks on the dashboard (rojo.maySync): the panel says so.
      ...(target && sync.pickOnly?.(target.machine) ? { pickOnly: true } : {}),
      projects: oldPluginText(body, listFor(target, body?.placeId, who.why ? (who.unlisted ? ROJO_GATEWAY_PLUGIN_UNLISTED_PANEL_TEXT : ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY_PANEL_TEXT) : undefined, all)),
    };
  }

  /**
   * An out-of-date plugin from before the panel's banner (it does not send banner: true) shows the restart text only
   * as a quiet line at the bottom: the gateway also puts it in each project's host line, which every older panel
   * shows on its card and rows (the user: "I didn't even know what was happening").
   * @param {*} body @param {*[]} list
   */
  function oldPluginText(body, list) {
    if (body?.banner === true) return list;
    const old = updates ? updates.outdated({ version: body?.pluginVersion, build: body?.pluginBuild }) : Number(body?.pluginVersion) < ROJO_GATEWAY_PLUGIN_VERSION;
    return old ? list.map((p) => ({ ...p, hostLabel: ROJO_GATEWAY_PLUGIN_RESTART_TEXT })) : list;
  }

  /**
   * The banner's Restart in an out-of-date window: the person's own click, so it runs the dashboard's own Save and
   * Restart for that window (launch/userActions.js: saved first; a failed save stops it). @param {*} body
   */
  async function restart(body) {
    const who = resolve(body);
    if (!who.fullId) return { ok: false, error: `Lost track of this window${who.why ? ` (${who.why})` : ''}` };
    if (!restartWindow) return { ok: false, error: 'This gateway cannot restart Studio windows' };
    activity.event({ type: 'rojo', machine: who.machine, studio: who.fullId, message: `${studioLabel(who.fullId)}: Restart asked from its plugin's banner` });
    const out = await restartWindow(who.fullId);
    return out.ok ? { ok: true, message: out.message ?? 'Restarting' } : { ok: false, error: out.error ?? 'It could not be restarted' };
  }

  /** The panel's list. @param {*} body */
  function list(body) {
    const who = resolve(body);
    if (!who.fullId && typeof body?.machine === 'string' && body.machine) void sync.refreshMachine?.(body.machine);
    return { ok: true, studioId: who.fullId ?? null, ...view(who, body) };
  }

  /** Clean human name for a Studio window in Activity events. @param {string} fullId */
  const studioLabel = (fullId) => windowView(fullId).name || fullId;
  /** Project display name from its id (from its .project.json "name"). @param {string} id */
  const projectLabel = (id) => projects.find(id).project?.name ?? id;

  /** The lease on a project is this window's, taken by its own plugin (not an agent's or the dashboard's connect, which log their own line). @param {string} projectId @param {string} fullId */
  const byPlugin = (projectId, fullId) => { const h = leases.holderOf(projectId); return h?.studioId === fullId && h.by === 'plugin'; };

  /**
   * A sync in a window no listed window fits yet is left alone for ROJO_GATEWAY_PLUGIN_UNLISTED_GRACE_MS: the list lags
   * a gateway restart and a window just opened (the constant says what it cut). A window the gateway really can't tell
   * apart (two of one place) is refused at once.
   * @param {Who} who @param {string} key @returns {boolean} true: wait, keep the sync
   */
  function waitForList(who, key) {
    if (!who.unlisted) return false;
    const since = unlistedSince.get(key);
    if (since === undefined) { unlistedSince.set(key, now()); return true; }
    return now() - since < ROJO_GATEWAY_PLUGIN_UNLISTED_GRACE_MS;
  }

  /** @param {*} body */
  function report(body) {
    const who = resolve(body);
    if (!who.fullId && typeof body?.machine === 'string' && body.machine) void sync.refreshMachine?.(body.machine);
    const connected = typeof body?.connected === 'string' && body.connected ? body.connected : null;
    // connected names the project while Rojo is still connecting too; status says whether it is Connected. A plugin
    // from before status counts as connected, as it did.
    const live = Boolean(connected) && (typeof body?.status === 'string' ? body.status === 'Connected' : true);
    // The machine its secret names: only a pinned request gets its machine's plugin reinstalled.
    const pinned = body?.pinned === true && typeof body?.machine === 'string' && body.machine ? body.machine : null;
    const plugin = updates
      ? updates.seen({ machine: pinned, fullId: who.fullId ?? null, version: body?.pluginVersion, build: body?.pluginBuild, swap: body?.swap, swapFailed: body?.swapFailed, oldId: body?.oldId })
      : { update: Number(body?.pluginVersion) < ROJO_GATEWAY_PLUGIN_VERSION };
    if (updates) void updates.tick();
    const base = { ok: true, studioId: who.fullId ?? null, ...plugin };
    if (!who.fullId) {
      if (connected && ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY && !waitForList(who, `${body?.session}|${connected}`)) {
        unknownWindow(body, who.why, `${body?.session}|${connected}`);
        // The panel gets one short line; the reason is in the Decision (Activity, logs/rojo-sync.jsonl).
        return { ...base, ...view(who, body), action: 'disconnect', why: ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY_PANEL_TEXT };
      }
      return { ...base, ...view(who, body), action: 'keep', ...(plugin.message ? {} : { message: 'Lost track of this window' }) };
    }
    const target = { fullId: who.fullId, machine: who.machine };
    if (connected) unlistedSince.delete(`${body?.session}|${connected}`);
    sync.onStudioSeen(target.fullId);
    sync.noteSyncing?.(target.fullId, connected, live);
    const held = sync.projectsOf(target.fullId)[0] ?? null;
    // The panel can stop while the gateway is offline. Acknowledge its next report only once we know the window.
    const disconnected = body?.disconnected;
    if (!connected && typeof disconnected === 'string' && disconnected) {
      if (held === disconnected) releaseWindow(target.fullId, target.machine);
      return { ...base, ...view(who, body), action: 'keep', disconnected };
    }
    // TEST_COPIES_ROJO_SYNC: a test copy's one-time sync never takes a lease; once it is over, the copy lets go.
    const copy = connected && connected !== held ? sync.copySyncOf?.(target.fullId) ?? null : null;
    if (copy) {
      return { ...base, ...view(who, body), action: copy.state === 'now' ? 'keep' : 'disconnect', ...(copy.state === 'now' ? {} : { why: 'A test copy syncs once, when it opens.' }) };
    }
    let action = 'keep';
    /** @type {string|undefined} */
    let why;
    if (connected && connected !== held && !sync.isConnecting(target.fullId)) {
      const project = projects.find(connected).project;
      if (project && project.id === connected) {
        try {
          sync.claim({ target, project, by: 'plugin' });
          if (live) {
            sync.confirmSync?.(target.fullId, project.id);
            sync.back(project.id);
          }
          // "started syncing" only once Rojo says Connected (QA 2026-12-06: it came just before "never connected").
          activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: live ? `${studioLabel(target.fullId)} started syncing ${project.name} in Studio` : `${studioLabel(target.fullId)} is connecting to ${project.name} in Studio` });
        } catch (e) {
          if (!(e instanceof RuleRefusal)) throw e;
          action = 'disconnect';
          why = shortWhy(e.decision, project);
        }
      }
    } else if (!connected && held && !sync.isConnecting(target.fullId)) {
      // No intentional disconnect in the report: the sync dropped. ROJO_SYNC_REATTACH
      // keeps the lease and reconnects it; after the last try, or with it off, the lease goes as before.
      const project = projects.find(held).project;
      const reason = typeof body.errorMessage === 'string' ? redactTokens(body.errorMessage).replace(/\s+/g, ' ').trim() : '';
      const { release, neverConnected = false } = project && project.id === held ? sync.dropped(target, project, reason) : { release: true };
      if (release && leases.release(held, target.fullId)) {
        sync.changed();
        if (!neverConnected) activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `${studioLabel(target.fullId)} stopped syncing ${project?.name ?? projectLabel(held)} in Studio` });
      }
    } else if (connected && connected === held) {
      sync.connectDone(target.fullId);
      // The plugin's own connect that was still connecting when it claimed the lease is now Connected.
      if (live && sync.confirmSync?.(target.fullId, held) && byPlugin(held, target.fullId)) {
        activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `${studioLabel(target.fullId)} started syncing ${projectLabel(held)} in Studio` });
      }
      if (live) sync.back(held);
    }
    return { ...base, ...view(who, body), action, ...(why ? { why } : {}) };
  }

  /** Whether a listed window's place is known: a published one, or none (a local file). @param {string} fullId */
  const placeRead = (fullId) => sync.snapshot().some((r) => r.target_studio_id === fullId && (rowPlaceId(r) > 0 || r.unpublished === true));

  /** @param {*} body */
  async function connect(body) {
    let who = resolve(body);
    if (!who.fullId && typeof body?.machine === 'string' && body.machine) {
      const refreshed = await sync.refreshMachine?.(body.machine);
      if (refreshed) who = resolve(body);
      // A window just opened is listed before its place is read: asked for it now, until an answer names this window.
      // One that only seems to be it, being the last one not read, is not taken before it has answered too.
      const reads = new Set(!who.fullId && who.unlisted ? sync.readPlaces?.(body.machine) : []);
      for (const read of reads) void read.then(() => reads.delete(read));
      while (reads.size && (who.fullId ? !placeRead(who.fullId) : who.unlisted)) {
        await Promise.race(reads);
        who = resolve(body);
      }
    }
    if (!who.fullId) {
      const d = /** @type {Decision} */ (unknownWindow(body, who.why));
      return { ok: false, error: ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY_PANEL_TEXT, refused: true, reason: d.constant };
    }
    const target = { fullId: who.fullId, machine: who.machine };
    const wanted = typeof body?.project === 'string' && body.project ? body.project : null;
    if (!wanted) return { ok: false, error: 'Name the project to sync.' };
    const found = projects.find(wanted);
    if (found.error) return { ok: false, error: found.error };
    const project = found.project;
    const local = localFileRefusal(projects.publicProject(project), body?.placeId);
    if (local) return { ok: false, error: local, refused: true, reason: 'rojo.ROJO_CONNECT_SAME_GAME_ONLY' };
    const takeover = body?.takeover === true;
    // A person moving a project to this window with the panel (Move here, confirmed; Sync here over a stale lease):
    // the panel is only ever clicked by a person (agents use rojo_connect), so it may take it from their own Studio.
    const holder = leases.holderOf(project.id);
    // Recorded by: 'user' only when it leaves the user's own Studio (taking from an agent's window needs no override).
    const byUser = takeover && body?.confirm === true && Boolean(holder) && holder?.studioId !== target.fullId
      && !sync.gatewayWindow(/** @type {*} */ (holder).studioId);
    /** @type {ReturnType<typeof sync.claim>} */
    let claimed;
    try {
      // A plugin swap reconnects the same project in the same window. Only its existing lease proves a pick.
      const picked = holder?.studioId === target.fullId && holder.by === 'user' && !takeover;
      claimed = sync.claim({ target, project, takeover, by: byUser ? 'user' : 'plugin', picked });
    } catch (e) {
      if (!(e instanceof RuleRefusal)) throw e;
      return { ok: false, error: shortWhy(e.decision, project), refused: true, reason: e.decision.rule ?? e.decision.constant };
    }
    // From the lease on, this window's "not connected" reports must not free it while the links get ready.
    sync.expectSync(target.fullId);
    const previous = claimed.outcome === 'takenOver' ? claimed.lease.detail?.previousId : null;
    if (previous) {
      // Its own plugin also lets go at its next report; this reaches a window without one.
      void sync.send(previous, 'disconnect', { timeoutSeconds: ROJO_CONNECT_TIMEOUT_SECONDS }).catch(() => {});
    }
    if (links) {
      const ready = await links.prepare({ project, machine: target.machine, choice: /** @type {*} */ (claimed.choice), entries: leases.list() });
      if (ready.error) {
        sync.connectDone(target.fullId);
        if (claimed.outcome !== 'already' && leases.release(project.id, target.fullId)) sync.changed();
        return { ok: false, error: ready.error };
      }
    }
    activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `${studioLabel(target.fullId)} is syncing ${project.name} from Studio${claimed.link === 'thisPC' ? '' : ` (over ${claimed.link})`}${byUser ? ' (moved there by the user)' : ''}` });
    const pub = projects.publicProject(project);
    return { ok: true, studioId: target.fullId, outcome: claimed.outcome, project: { id: pub.id, name: pub.name, host: pub.host, port: pub.port } };
  }

  /** @param {*} body */
  function disconnect(body) {
    const who = resolve(body);
    if (!who.fullId) return { ok: true, released: [] };
    return releaseWindow(who.fullId, who.machine);
  }

  /** @param {string} fullId @param {string} machine */
  function releaseWindow(fullId, machine) {
    sync.connectDone(fullId);
    const released = sync.projectsOf(fullId).filter((p) => leases.release(p, fullId));
    for (const p of released) sync.forgetDown(p);
    if (released.length) {
      sync.changed();
      activity.event({ type: 'rojo', machine, studio: fullId, message: `${studioLabel(fullId)} stopped syncing ${released.map(projectLabel).join(', ')} from Studio` });
    }
    return { ok: true, released };
  }

  /**
   * The body with its machine as the gateway names it now: a plugin installed before its machine was renamed
   * (machines/rename.js) still says the old id until Studio starts again on the new copy (its secret proves the machine).
   * Its old id (oldId) gets the new copy installed on its machine (MACHINES_RENAME_REINSTALLS_PLUGIN); it is never
   * counted as out of date for it, since a swap keeps the id the window started with (pluginUpdates.seen).
   * @param {*} body
   */
  const named = (body) => {
    // Pinned by its secret to the new id, while the plugin itself still says the old one.
    const claimed = body?.pinned === true && typeof body.claimed === 'string' && body.claimed !== body.machine ? body.claimed : null;
    if (claimed && MACHINES_RENAME_REINSTALLS_PLUGIN && router.resolveMachine?.(claimed, { any: true })?.id === body.machine) return { ...body, oldId: claimed };
    if (typeof body?.machine !== 'string' || !body.machine || router.backends?.has?.(body.machine)) return body;
    const r = router.resolveMachine?.(body.machine, { any: true });
    return r?.alias ? { ...body, machine: r.id, ...(MACHINES_RENAME_REINSTALLS_PLUGIN ? { oldId: body.machine } : {}) } : body;
  };
  return {
    projects: (/** @type {*} */ b) => list(named(b)), report: (/** @type {*} */ b) => report(named(b)), connect: (/** @type {*} */ b) => connect(named(b)),
    disconnect: (/** @type {*} */ b) => disconnect(named(b)), restart: (/** @type {*} */ b) => restart(named(b)), resolve: (/** @type {*} */ b) => resolve(named(b)),
  };
}
