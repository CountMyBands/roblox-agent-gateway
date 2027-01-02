// @ts-check
// Which Studio window syncs which Rojo project, and the Studio side of it.
//
// A project syncs to one window at a time (src/core/rojoLease.js, exclusive):
// connecting a second window is refused, naming the holder. An agent may take
// a project over only with takeover: true, and only from a window the gateway
// opened (a test copy or an open_place launch), never from the user's own
// Studio (ROJO_CONNECT_KEEP_USER_STUDIO). The user moves a project anywhere
// with the project picker (candidates / pick, for the dashboard).
//
// The Studio side runs the plugin's automation script (luau.js) through the
// router's execute_luau, so every routing rule, time limit and refusal
// applies. claim() is the lease half alone: the gateway's own plugin
// (pluginApi.js) takes leases through it under the same rules. Which machines may sync and host comes from src/core/rojoAccess.js
// (rojo.maySync, rojo.mayHost, rojo.links.allowed). A Studio on another
// machine is reached over the link links.js picks (the app's tunnel first, then
// Tailscale or LAN when allowed); each lease records its link, and every
// lease change is handed to onChange (the feature saves the leases and
// brings the tunnels and serve addresses in line).
// v2: lib/rojo-tools.js toolConnect() (no leases in v2).
import { RuleRefusal } from '../../rules/decision.js';
import { maySync, syncAccess, syncRefusal, syncOrder as orderSyncs } from '../../core/rojoAccess.js';
import { fill, textOf, errorText } from '../../core/text.js';
import { cleanPlaceName, placeFromListedName, stripPlaceIdSuffix } from '../studios/identity.js';
import { SYNC_ONCE_OLD_PLUGIN, connectScript, readReport } from './luau.js';
import { TEST_COPIES_ROJO_SYNC_LINKS, TEST_COPIES_ROJO_SYNC_ONCE } from '../../constants/testCopies.js';
import {
  ROJO_CONNECT_CALL_MARGIN_SECONDS, ROJO_CONNECT_FREE_GONE_HOLDER, ROJO_CONNECT_KEEP_USER_STUDIO, ROJO_CONNECT_SAME_GAME_ONLY, ROJO_CONNECT_SAME_GAME_ONLY_LOCAL_FILE_TEXT, ROJO_CONNECT_SAME_GAME_ONLY_TEXT, ROJO_PICK_TEST_COPY_TEXT, ROJO_CONNECT_TIMEOUT_SECONDS, ROJO_FIRST_SYNC_SECONDS, ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS, ROJO_LEASES_DROP_PLACE_MISMATCH,
  ROJO_SYNC_CHECK_SECONDS, ROJO_SYNC_CONNECTED_REPORT_MS, ROJO_SYNC_FOLLOWS_REOPENED_WINDOW, ROJO_SYNC_PREFER_HUB_WINDOW, ROJO_SYNC_DOWN_ALERT_MS, ROJO_SYNC_REATTACH, ROJO_SYNC_REATTACH_EVERY_MS, ROJO_SYNC_REATTACH_PLAY_CHECK_MS, ROJO_SYNC_REATTACH_REFUSED, ROJO_SYNC_REATTACH_REFUSED_PATTERN, ROJO_SYNC_REATTACH_TRIES, ROJO_SYNC_REATTACH_USER_PICKS, ROJO_SYNC_REATTACH_WAIT_FOR_EDIT, ROJO_SYNC_STALE_COPY_TEXT,
} from '../../constants/rojo.js';

const SECOND = 1000;
/** HH:MM:SSZ of a time, as Activity shows it. @param {number} ms */
const clockTime = (ms) => `${new Date(ms).toISOString().slice(11, 19)}Z`; // not-a-rule: the time part of an ISO string
/** Whether a plugin's status report says it syncs this project (the plugin's status, or v2's connected flag). @param {*} report @param {string} projectId */
const syncs = (report, projectId) => Boolean(report) && (typeof report.status === 'string' ? report.status === 'Connected' : report.connected === true) && report.projectId === projectId;

/**
 * @typedef {import('../../rules/decision.js').Decision} Decision
 * @typedef {import('../../rules/decision.js').DecisionInit} DecisionInit
 * @typedef {import('../../core/rojoLease.js').RojoLeases} RojoLeases
 * @typedef {import('../../core/rojoLease.js').Lease} Lease
 * @typedef {import('./projects.js').Projects} Projects
 * @typedef {import('./projects.js').Project} Project
 * @typedef {import('../../core/text.js').ToolResult} ToolResult
 * @typedef {{ok: true, link: string, method: 'once'|'connect', seconds: number, changes?: {added: number, updated: number, removed: number, unapplied: number}, unappliedSummary?: string}
 *   |{ok: false, error: string, link?: string, method?: 'once'|'connect', refused?: boolean}} CopySyncResult
 *   a test copy's sync (copySync): changes, SyncOnce's instance counts; refused: the rojo feature's checks said no
 * @typedef {(name: string, args: Record<string, *>, o?: {timeoutMs?: number, timeoutRule?: string}) => Promise<ToolResult>} Forward  o.timeoutMs: the call's own limit (Router.forward)
 * @typedef {{fullId: string, machine: string}} Target
 *
 * @typedef {object} StudioRow  what the studios feature's snapshot() gives per window (only these fields are read)
 * @property {string} target_studio_id
 * @property {string} machine
 * @property {string|null} [name]
 * @property {string|null} [displayName]
 * @property {{placeId?: number, name?: string|null}|null} [place]
 * @property {string} [owner]
 * @property {boolean} [noPlaceOpen]
 * @property {boolean} [unpublished] its place answered PlaceId 0 (known, not just unread)
 * @property {boolean} [testCopy]
 *
 * @typedef {object} SyncDeps
 * @property {{snapshot: () => StudioRow[], linkUp?: (machine: string) => boolean, refreshMachine?: (machine: string) => Promise<boolean>, readPlaces?: (machine: string) => Promise<void>[], studioState?: (fullId: string) => Promise<{mode: string}|null>}} [studios]
 *   the studios feature's state (window names, the picker's windows); linkUp: whether a machine's windows may be shown
 *   to people (HEALTH_MAP_WINDOWS_NEED_LINK; unset: every machine's); studioState: a window's mode now (ROJO_SYNC_REATTACH_WAIT_FOR_EDIT)
 * @property {(fullId: string) => boolean} [isGatewayWindow] the gateway opened this window (test copy or open_place launch); unset: only test copies in the snapshot count
 * @property {ReturnType<typeof import('./links.js').createLinks>} [links]  the links between machines; unset: only Studios on the host sync
 * @property {() => void} [onChange]  a lease was granted, moved or freed
 */

/**
 * @param {{
 *   rules: import('../../rules/registry.js').Registry, activity: import('../../core/activity.js').Activity,
 *   router: {hub: () => string|null, enabled: () => {id: string, remote?: boolean}[], forward: Forward},
 *   projects: Projects, leases: RojoLeases, now?: () => number, deps?: SyncDeps,
 * }} o
 */
export function createSync({ rules, activity, router, projects, leases, now = Date.now, deps = {} }) {
  const snapshot = () => { try { return deps.studios?.snapshot() ?? []; } catch { return []; } };
  /** A machine whose link is up (HEALTH_MAP_WINDOWS_NEED_LINK): only its windows are offered to people. @param {string} machine */
  const machineUp = (machine) => { try { return deps.studios?.linkUp?.(machine) ?? true; } catch { return true; } };
  /** The windows people may pick: snapshot without those of a machine whose link is down (they may be long gone). */
  const reachable = () => snapshot().filter((s) => machineUp(s.machine));
  // ROJO_CONNECT_KEEP_WHILE_MACHINE_DOWN: a lease's gone-clock does not run while its window's machine (an enabled one)
  // is down; a machine taken out of the gateway is not "down", its leases go as before.
  leases.machineDown = (machine) => !machineUp(machine) && router.enabled().some((m) => m.id === machine);
  /** Windows whose sync is being set up, until when: their plugin's "not connected" does not free the lease yet. @type {Map<string, number>} */
  const connecting = new Map();
  /** Windows the gateway's own connect script runs in now, and how many. It says itself how the connect ended. @type {Map<string, number>} */
  const connectsNow = new Map();
  /** Test copies' one-time syncs (copySync): the project, and whether it is over. @type {Map<string, {project: string, done: boolean, at: number}>} */
  const copySyncs = new Map();
  /** @param {string} fullId */
  const rowOf = (fullId) => snapshot().find((s) => s.target_studio_id === fullId) ?? null;
  /**
   * Syncs that dropped on their own, by project (ROJO_SYNC_REATTACH): the window, since when, the reconnect tries.
   * waitingPlay: its window was in Play at the last look (ROJO_SYNC_REATTACH_WAIT_FOR_EDIT).
   * @type {Map<string, {project: string, name: string, studioId: string, machine: string, label: string|null, reason?: string, since: number, tries: number, nextAt: number, alerted: boolean, gaveUp: boolean, needed: boolean, waitingPlay?: boolean, userPick?: boolean}>}
   */
  const downs = new Map();
  /** Windows a reconnect runs in now. @type {Set<string>} */
  const reattaching = new Set();
  /**
   * Leases granted to a window that has not said it is connected yet, as `project|window`: when such a sync ends, its
   * connect failed, which is not a drop to reconnect (ROJO_SYNC_REATTACH). Kept in memory only: a lease kept across a
   * gateway restart counts as connected, so a sync the restart cut is still reconnected.
   * @type {Set<string>}
   */
  const unconfirmed = new Set();
  /** @param {string} projectId @param {string} fullId */
  const syncKey = (projectId, fullId) => `${projectId}|${fullId}`;
  /**
   * The window's plugin says it is connected to the project (Rojo's Connected, not just connecting).
   * @param {string} fullId @param {string} projectId @returns {boolean} true the first time for that lease (it was still connecting)
   */
  const confirmSync = (fullId, projectId) => { noteSyncing(fullId, projectId, true); return unconfirmed.delete(syncKey(projectId, fullId)); };
  /**
   * What each window's plugin last said it syncs, and when (ROJO_SYNC_CONNECTED_REPORT_MS): its reports, and the
   * connect script's own answer. In memory only: after a gateway restart no lease reads connected until its plugin says so.
   * @type {Map<string, {at: number, project: string|null, live: boolean}>}
   */
  const lastSyncing = new Map();
  /** A plugin's report (or a connect's answer): the project it syncs (null: none), live once Rojo says Connected. @param {string} fullId @param {string|null} projectId @param {boolean} live */
  function noteSyncing(fullId, projectId, live) { lastSyncing.set(fullId, { at: now(), project: projectId, live: Boolean(projectId) && live }); }
  /** The window's plugin said lately that it syncs the project (Connected). @param {string} projectId @param {string} fullId */
  function syncingNow(projectId, fullId) {
    const r = lastSyncing.get(fullId);
    return Boolean(r && r.live && r.project === projectId && now() - r.at <= ROJO_SYNC_CONNECTED_REPORT_MS);
  }

  /** Studios on this machine sync only a window the user picks on the dashboard (rojo.maySync). @param {string} machine */
  const pickOnly = (machine) => syncAccess(rules, machine, router.hub()) === 'picked';
  /**
   * The gateway is reconnecting this dropped sync by itself: on a machine that syncs only what the user picks, only a sync
   * The user picked themselves (userPick, ROJO_SYNC_REATTACH_USER_PICKS); never after the last try. Any other drop is quiet (Devices shows grey "Not syncing"; no Decision) unless an agent's
   * test copy needs it (needed; ROJO_SYNC_DOWN_ALERT_MS).
   * @param {{machine: string, gaveUp: boolean, userPick?: boolean}} d
   */
  const reconnects = (d) => ROJO_SYNC_REATTACH && !d.gaveUp && (!pickOnly(d.machine) || d.userPick === true);
  /**
   * ROJO_SYNC_REATTACH_USER_PICKS: the window's lease on the project is one the user made themselves (by 'user': the dashboard's
   * picker or Connect), the only kind a pick-only machine gets back by itself. An agent's lease never is.
   * @param {Target} target @param {Project} project
   */
  function userPicked(target, project) {
    if (!ROJO_SYNC_REATTACH_USER_PICKS) return false;
    const holder = leases.holderOf(project.id);
    return Boolean(holder && holder.studioId === target.fullId && holder.by === 'user');
  }

  /** A window opened by the gateway (agents may take a project from it). @param {string} fullId */
  function gatewayWindow(fullId) {
    if (deps.isGatewayWindow) {
      try { return deps.isGatewayWindow(fullId) === true; } catch { return false; }
    }
    return rowOf(fullId)?.testCopy === true;
  }

  /**
   * The holder's window is closed, not in a list blip (ROJO_CONNECT_FREE_GONE_HOLDER): its machine's Studio list is
   * live (it lists other windows) and the window is not in it.
   * @param {{studioId: string, machine: string}} holder
   */
  function goneFromList(holder) {
    const rows = snapshot();
    return !rows.some((r) => r.target_studio_id === holder.studioId) && rows.some((r) => r.machine === holder.machine);
  }

  /** A lease changed: save and re-link (the feature's onChange). */
  function changed() {
    try { deps.onChange?.(); } catch (e) { activity.event({ type: 'rojo', message: `could not apply a Rojo lease change: ${e instanceof Error ? e.message : e}` }); }
  }

  /** Records a Decision a pure module made (RojoLeases) in Activity. @param {Decision} d */
  function record(d) {
    return activity.decide({
      ...(d.rule ? { rule: d.rule } : { constant: d.constant }),
      action: d.action, summary: d.summary, machine: d.machine, studio: d.studio, detail: d.detail, agentText: d.agentText,
    });
  }

  /** @param {DecisionInit} init @returns {never} */
  function refuse(init) {
    throw new RuleRefusal(activity.decide(init));
  }

  /** Enabled machines whose Studios may sync (rojo.maySync). */
  function syncMachines() {
    const hub = router.hub();
    return router.enabled().map((b) => b.id).filter((m) => maySync(rules, m, hub));
  }

  /** Clean human-readable name for a window, without StudioMCP's "(placeId: N)" suffix. @param {StudioRow|null|undefined} row */
  const windowName = (row) => {
    if (!row) return null;
    return stripPlaceIdSuffix(row.displayName) || cleanPlaceName(row.place?.name, row.name) || stripPlaceIdSuffix(row.name) || null;
  };
  /** The window's Roblox placeId (probed, else parsed from StudioMCP's "(placeId: N)" name). @param {StudioRow|null|undefined} row */
  const windowPlaceId = (row) => {
    const probed = Number(row?.place?.placeId) || 0;
    if (probed > 0) return probed;
    const listed = Number(placeFromListedName(row?.name).placeId) || 0;
    return listed > 0 ? listed : 0;
  };

  /** @param {string} fullId @returns {import('../../core/rojoLease.js').StudioRef} */
  function windowRef(fullId) {
    const machine = fullId.slice(0, Math.max(0, fullId.indexOf(':')));
    const label = windowName(rowOf(fullId)) ?? undefined;
    return { id: fullId, machine, ...(label ? { label } : {}) };
  }

  /**
   * Why this window may not sync this project, as a DecisionInit, or null.
   * picked: a dashboard move or the continuation of that pick. Agents never pass it.
   * rows: the Studio list, when the caller asks for many projects at once.
   * @param {Project} project @param {Target} target @param {{picked?: boolean, rows?: *[]}} [o] @returns {DecisionInit|null}
   */
  function accessRefusal(project, target, { picked = false, rows } = {}) {
    const game = gameRefusal(project, target, rows);
    if (game) return game;
    const host = projects.hostOf(project);
    const machines = router.enabled().map((b) => b.id);
    const hub = router.hub();
    const no = syncRefusal({ rules, machines, hub, machine: target.machine, host: host ?? 'none', project: project.name, picked });
    if (no) return { ...no, studio: target.fullId };
    const choice = linkFor(project, target.machine);
    if (choice.refusal) return { ...choice.refusal, studio: target.fullId };
    return null;
  }

  /**
   * rojo.syncOrder: the enabled machines whose Studios may sync, in the order a sync tries them. The setting's list
   * first, in its order; machines left off it after, in machine order. Empty (the default): the hub, then the rest.
   * @returns {string[]}
   */
  function syncOrder() {
    return orderSyncs(rules, router.enabled().map((b) => b.id), router.hub());
  }

  /**
   * ROJO_SYNC_PREFER_HUB_WINDOW: the window a project syncs into when nobody names one: a Studio of the game on the
   * first machine in syncOrder() that has one, the user's own before one the gateway opened on the same machine.
   * Never a test copy, a play session or a Start Page. null when no Studio has the game open, or the project serves
   * no known place (no servePlaceIds: the game can't be told).
   * @param {Project} project @returns {Target|null}
   */
  function preferredWindow(project) {
    if (!ROJO_SYNC_PREFER_HUB_WINDOW) return null;
    const serves = projects.publicProject(project).placeIds ?? [];
    if (!serves.length) return null;
    const machines = syncOrder();
    const open = snapshot().filter((r) => r.testCopy !== true && !['testCopy', 'playSession', 'startPage'].includes(String(r.owner ?? ''))
      && r.noPlaceOpen !== true && serves.includes(windowPlaceId(r)) && machines.includes(r.machine));
    open.sort((a, b) => machines.indexOf(a.machine) - machines.indexOf(b.machine) || Number(b.owner === 'user') - Number(a.owner === 'user'));
    const row = open[0];
    return row ? { fullId: row.target_studio_id, machine: row.machine } : null;
  }

  /**
   * The places a project serves, for people: the name a listed window gives each one, else "place <id>".
   * @param {number[]} serves @param {StudioRow[]} rows
   */
  function servedPlaces(serves, rows) {
    const names = serves.map((id) => {
      const row = rows.find((r) => windowPlaceId(r) === id);
      return (row && (stripPlaceIdSuffix(row.place?.name) || windowName(row))) || `place ${id}`;
    });
    return [...new Set(names)].join(' or ');
  }

  /**
   * ROJO_CONNECT_SAME_GAME_ONLY: why this window is another game than the project's, or holds no published place
   * though the project serves some, as a DecisionInit, or null. A window whose place was not read yet and a project
   * with no servePlaceIds pass.
   * @param {Project} project @param {Target} target @param {StudioRow[]} [rows] the Studio list (default: now)
   * @returns {DecisionInit|null}
   */
  function gameRefusal(project, target, rows = snapshot(), servesOverride = null) {
    if (!ROJO_CONNECT_SAME_GAME_ONLY) return null;
    const row = rows.find((r) => r.target_studio_id === target.fullId) ?? null;
    const placeId = windowPlaceId(row);
    const localFile = !placeId && row?.unpublished === true && row?.testCopy !== true;
    if (!placeId && !localFile) return null;
    const serves = servesOverride ?? (projects.publicProject(project).placeIds ?? []);
    if (!serves.length || serves.includes(placeId)) return null;
    const window = windowName(row) ?? target.fullId;
    const text = fill(localFile ? ROJO_CONNECT_SAME_GAME_ONLY_LOCAL_FILE_TEXT : ROJO_CONNECT_SAME_GAME_ONLY_TEXT, { window, project: project.name, place: servedPlaces(serves, rows) });
    return {
      constant: 'rojo.ROJO_CONNECT_SAME_GAME_ONLY', action: 'refuse', machine: target.machine, studio: target.fullId,
      summary: `Refused Rojo sync of '${project.name}' into ${target.fullId}: ${text}`, agentText: text,
      detail: { project: project.id, windowPlaceId: placeId, servePlaceIds: serves.join(', ') },
    };
  }

  /**
   * Whether a project may sync into each listed window as far as its game goes (ROJO_CONNECT_SAME_GAME_ONLY), for the
   * Devices map: one row per window that could hold a sync (not a play session or a Start Page). No Studio is asked.
   * @param {string} projectId @param {{rows?: StudioRow[], eligible?: StudioRow[], project?: Project|null, serves?: number[]|null}} [pre]
   * @returns {{target_studio_id: string, compatible: boolean, why?: string}[]}
   */
  function compatibility(projectId, pre = undefined) {
    let project = pre?.project ?? null;
    if (!project) {
      const found = projects.find(projectId);
      project = 'project' in found ? found.project : null;
      if (!project || project.id !== projectId) return [];
    }
    const rows = pre?.rows ?? snapshot();
    const eligible = pre?.eligible ?? rows.filter((s) => s.owner !== 'playSession' && s.owner !== 'startPage' && s.noPlaceOpen !== true);
    const serves = pre?.serves !== undefined ? (pre.serves ?? []) : (projects.publicProject(project).placeIds ?? []);
    return eligible.map((s) => {
      const no = gameRefusal(project, { fullId: s.target_studio_id, machine: s.machine }, rows, serves);
      return { target_studio_id: s.target_studio_id, compatible: !no, ...(no ? { why: /** @type {string} */ (no.agentText) } : {}) };
    });
  }

  /**
   * The link this project reaches a Studio on `machine` over: thisPC on its
   * host, else what links.js picks (or why none can).
   * @param {Project} project @param {string} machine
   * @returns {{link: import('../../core/rojoAccess.js').RojoLink, address?: string, refusal?: undefined}|{refusal: DecisionInit, link?: undefined}}
   */
  function linkFor(project, machine) {
    const host = projects.hostOf(project);
    if (!host || host === machine) return { link: 'thisPC' };
    if (!deps.links) {
      return { refusal: { rule: 'rojo.links.allowed', action: 'refuse', machine, summary: `Refused Rojo sync of '${project.name}' from '${host}' to '${machine}': this gateway has no links between machines`, detail: { machine, host, project: project.name, links: 'none' } } };
    }
    return deps.links.choose(project, host, machine);
  }

  /**
   * Frees projects whose windows have been gone too long, recording each. A
   * window listed again (a lease kept across a restart whose window came
   * back, say) keeps its projects.
   */
  function sweep() {
    const rows = snapshot();
    const listed = new Set(rows.map((s) => s.target_studio_id));
    for (const { holder } of leases.list()) if (holder && holder.goneAt !== null && listed.has(holder.studioId)) leases.onStudioSeen(holder.studioId);
    leases.noteUnlisted((id) => listed.has(id), now());
    noteListed(rows);
    const followed = followReopened(rows);
    const freed = leases.sweep(now());
    for (const d of freed) record(d);
    const mismatched = dropPlaceMismatches(rows);
    for (const d of downs.values()) alertIfLong(d);
    if (freed.length || mismatched) changed();
    return freed.length + mismatched + followed;
  }

  // ------------------------------------------------------------ a reopened window (ROJO_SYNC_FOLLOWS_REOPENED_WINDOW)

  /** When each window was first seen listed, this run. @type {Map<string, number>} */
  const firstListed = new Map();
  /** Each window's place and kind when last seen listed; kept for a lease's window after it leaves the list. @type {Map<string, {at: number, place: number, user: boolean}>} */
  const lastListed = new Map();
  /** Projects being moved to a reopened window now. @type {Set<string>} */
  const following = new Set();

  /** @param {StudioRow[]} rows */
  function noteListed(rows) {
    const at = now();
    const listed = new Set();
    for (const r of rows) {
      const id = r.target_studio_id;
      listed.add(id);
      if (!firstListed.has(id)) firstListed.set(id, at);
      lastListed.set(id, { at, place: windowPlaceId(r), user: !gatewayWindow(id) });
    }
    const holders = new Set(leases.list().map((e) => e.holder?.studioId).filter(Boolean));
    for (const id of [...firstListed.keys()]) if (!listed.has(id)) firstListed.delete(id);
    for (const id of [...lastListed.keys()]) if (!listed.has(id) && !holders.has(id)) lastListed.delete(id);
  }

  /**
   * Moves each lease whose window left the list to the one window that reopened its place (see the constant), and
   * connects it there once. @param {StudioRow[]} rows @returns {number} how many moved
   */
  function followReopened(rows) {
    if (!ROJO_SYNC_FOLLOWS_REOPENED_WINDOW) return 0;
    const listed = new Set(rows.map((r) => r.target_studio_id));
    let moved = 0;
    for (const { project: id, holder } of leases.list()) {
      if (!holder || listed.has(holder.studioId) || following.has(id)) continue;
      const last = lastListed.get(holder.studioId);
      if (!last || !last.place) continue;
      const next = rows.filter((r) => r.machine === holder.machine && r.testCopy !== true && r.noPlaceOpen !== true
        && windowPlaceId(r) === last.place && (firstListed.get(r.target_studio_id) ?? 0) > last.at
        && !gatewayWindow(r.target_studio_id) === last.user && !projectsOf(r.target_studio_id).length);
      if (next.length !== 1) continue;
      const project = projects.find(id).project;
      if (!project || project.id !== id) continue;
      moved += 1;
      void follow(holder, next[0], project);
    }
    return moved;
  }

  /** @param {import('../../core/rojoLease.js').Lease} holder @param {StudioRow} row @param {Project} project */
  async function follow(holder, row, project) {
    following.add(project.id);
    const target = { fullId: row.target_studio_id, machine: row.machine };
    const name = windowName(row) || target.fullId;
    try {
      if (!leases.release(project.id, holder.studioId)) return;
      lastListed.delete(holder.studioId);
      forgetDown(project.id);
      changed();
      activity.decide({
        constant: 'rojo.ROJO_SYNC_FOLLOWS_REOPENED_WINDOW', action: 'other', machine: target.machine, studio: target.fullId,
        summary: `${holder.label ?? holder.studioId} on '${target.machine}' was closed and its place opened again as ${name}: ${project.name} now syncs there`,
        detail: { project: project.id, from: holder.studioId, to: target.fullId, by: holder.by },
      });
      const out = await connect({ target, project, by: holder.by ?? 'agent', picked: holder.by === 'user', timeoutSeconds: ROJO_FIRST_SYNC_SECONDS });
      if (out.error) activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `connecting ${project.name} in the reopened ${name} failed: ${out.error}` });
    } catch (e) {
      const why = e instanceof RuleRefusal ? e.decision.summary : errorText(e);
      activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `connecting ${project.name} in the reopened ${name} failed: ${why}` });
    } finally {
      following.delete(project.id);
    }
  }

  // ------------------------------------------------------------ dropped syncs (ROJO_SYNC_REATTACH)

  /**
   * A window's plugin says it no longer syncs the project its lease names, though nobody disconnected it: the sync
   * dropped. The lease is kept and the gateway reconnects it, a try at a time; after the last one the lease goes
   * (release: true), and the project stays marked down until it syncs again. neverConnected: the connect failed (its
   * own Activity line says so; it never synced, so nothing "stopped syncing").
   * @param {Target} target @param {Project} project @param {string} [reason] @returns {{release: boolean, neverConnected?: boolean}}
   */
  function dropped(target, project, reason = '') {
    // Never connected here (a connect that failed, or a prompt declined): the lease goes, nothing reconnects it.
    if (unconfirmed.delete(syncKey(project.id, target.fullId))) {
      activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `${windowName(rowOf(target.fullId)) || target.fullId} never connected to ${project.name}${reason ? `: ${reason}` : ''}; its lease goes (not reconnected)` });
      return { release: true, neverConnected: true };
    }
    let d = downs.get(project.id);
    if (!d || d.studioId !== target.fullId) {
      d = { project: project.id, name: project.name, studioId: target.fullId, machine: target.machine, label: windowName(rowOf(target.fullId)), since: now(), tries: 0, nextAt: now(), alerted: false, gaveUp: false, needed: false, userPick: false };
      downs.set(project.id, d);
      if (pickOnly(target.machine) && userPicked(target, project)) {
        d.userPick = true;
        activity.decide({
          constant: 'rojo.ROJO_SYNC_REATTACH_USER_PICKS', action: 'other', machine: target.machine, studio: target.fullId,
          summary: `${d.label ?? target.fullId} on '${target.machine}' stopped syncing ${project.name}, which was picked there on the dashboard: the gateway reconnects it (a machine that syncs only dashboard picks gets back only those)`,
          detail: { project: project.id, studio: target.fullId, machine: target.machine },
        });
      }
      if (reason) d.reason = reason;
      activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `${d.label ?? target.fullId} stopped syncing ${project.name}${reason ? `: ${reason}` : ' on its own'}${reconnects(d) ? '; reconnecting it' : ''}` });
    }
    alertIfLong(d);
    // A machine whose Studios sync only what the user picks: the gateway reconnects only a sync the user picked themselves there
    // (ROJO_SYNC_REATTACH_USER_PICKS), never an agent's.
    if (!ROJO_SYNC_REATTACH || d.gaveUp || (pickOnly(target.machine) && !d.userPick)) return { release: true };
    if (d.tries >= ROJO_SYNC_REATTACH_TRIES) {
      if (reattaching.has(target.fullId) || now() < d.nextAt) return { release: false };
      d.gaveUp = true;
      activity.decide({
        constant: 'rojo.ROJO_SYNC_REATTACH', action: 'other', machine: target.machine, studio: target.fullId,
        summary: `Stopped reconnecting ${project.name} in ${d.label ?? target.fullId} after ${d.tries} tries; its lease goes and the sync stays down until someone connects it again`,
        detail: { project: project.id, tries: d.tries },
      });
      return { release: true };
    }
    if (now() >= d.nextAt && !reattaching.has(target.fullId)) {
      d.tries += 1;
      d.nextAt = now() + ROJO_SYNC_REATTACH_EVERY_MS;
      void reattach(target, project, d);
    }
    return { release: false };
  }

  /** Whether the window is in Play now (ROJO_SYNC_REATTACH_WAIT_FOR_EDIT); a window that can't say counts as not. @param {string} fullId */
  async function inPlay(fullId) {
    if (!ROJO_SYNC_REATTACH_WAIT_FOR_EDIT || !deps.studios?.studioState) return false;
    try { return (await deps.studios.studioState(fullId))?.mode === 'Play'; } catch { return false; }
  }

  /**
   * One reconnect try: the same connect script rojo_connect runs, to the address the project is served on. A window in
   * Play is not tried (the connect would run in the Play session and fail): the try is given back and the gateway looks
   * again shortly (ROJO_SYNC_REATTACH_WAIT_FOR_EDIT). @param {Target} target @param {Project} project @param {*} d
   */
  async function reattach(target, project, d) {
    // The sync came back while this try was on its way (its plugin reported it): the try's own answer no longer says
    // anything, so a late failure is not logged as one (a second user's Hollow Game logged "failed (try 1 of N)" a second after
    // "is back").
    const settled = () => downs.get(project.id) !== d;
    reattaching.add(target.fullId);
    if (await inPlay(target.fullId)) {
      d.tries -= 1;
      d.nextAt = now() + ROJO_SYNC_REATTACH_PLAY_CHECK_MS;
      d.waitedPlay = true;
      if (!d.waitingPlay) {
        d.waitingPlay = true;
        activity.decide({
          constant: 'rojo.ROJO_SYNC_REATTACH_WAIT_FOR_EDIT', action: 'other', machine: target.machine, studio: target.fullId,
          summary: `${d.label ?? target.fullId} is in Play: reconnecting ${project.name} waits until it is back in Edit (its lease is kept)`,
          detail: { project: project.id, studio: target.fullId },
        });
      }
      reattaching.delete(target.fullId);
      return;
    }
    if (d.waitingPlay) {
      d.waitingPlay = false;
      activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `${d.label ?? target.fullId} is back in Edit: reconnecting ${project.name}` });
    }
    if (settled()) { reattaching.delete(target.fullId); return; }
    expectSync(target.fullId);
    try {
      // The same readiness connect() needs: who may sync there (a pick-only machine: as the user's pick), and the link.
      const no = accessRefusal(project, target, { picked: d.userPick === true });
      if (no && settled()) return;
      if (no) {
        if (ROJO_SYNC_REATTACH_REFUSED) refusedTry(target, project, d, no.agentText ?? no.summary);
        else activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `reconnecting ${project.name} in ${d.label ?? target.fullId} failed (try ${d.tries} of ${ROJO_SYNC_REATTACH_TRIES}): ${no.agentText ?? no.summary}` });
        return;
      }
      const choice = linkFor(project, target.machine);
      if (deps.links && choice.link && choice.link !== 'thisPC') {
        const ready = await deps.links.prepare({ project, machine: target.machine, choice: /** @type {*} */ (choice), entries: leases.list() });
        if (settled()) return; // Disconnect can arrive while the link is being prepared.
        if (ready.error) {
          activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `reconnecting ${project.name} in ${d.label ?? target.fullId} failed (try ${d.tries} of ${ROJO_SYNC_REATTACH_TRIES}): ${ready.error}` });
          return;
        }
      }
      const pub = projects.publicProject(project);
      const run = await send(target.fullId, 'connect', { project: project.id, timeoutSeconds: ROJO_FIRST_SYNC_SECONDS, host: pub.host, port: pub.port });
      const ok = !run.error && syncs(run.report, project.id);
      if (!ok && settled()) return;
      if (run.error && ROJO_SYNC_REATTACH_REFUSED && new RegExp(ROJO_SYNC_REATTACH_REFUSED_PATTERN, 'i').test(run.error)) {
        refusedTry(target, project, d, run.error);
        return;
      }
      activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: ok ? `reconnected ${project.name} in ${d.label ?? target.fullId} (try ${d.tries})` : `reconnecting ${project.name} in ${d.label ?? target.fullId} failed (try ${d.tries} of ${ROJO_SYNC_REATTACH_TRIES}): ${run.error ?? run.report?.status ?? 'no answer'}` });
      // Not back() yet: the plugin's next report saying it syncs is what counts (a "connected" it never confirms
      // must not reset the tries).
    } catch (e) {
      if (settled()) return;
      activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `reconnecting ${project.name} failed (try ${d.tries}): ${e instanceof Error ? e.message : e}` });
    } finally {
      reattaching.delete(target.fullId);
      connecting.delete(target.fullId);
    }
  }

  /**
   * ROJO_SYNC_REATTACH_REFUSED: a reconnect try that was refused ends the lease now, with one Decision; the sync stays
   * down (gaveUp) until someone connects it again. @param {Target} target @param {Project} project @param {*} d @param {string} why
   */
  function refusedTry(target, project, d, why) {
    d.gaveUp = true;
    activity.decide({
      constant: 'rojo.ROJO_SYNC_REATTACH_REFUSED', action: 'other', machine: target.machine, studio: target.fullId,
      summary: `Stopped reconnecting ${project.name} in ${d.label ?? target.fullId}: it was refused (${why}); its lease goes and the sync stays down until someone connects it again`,
      detail: { project: project.id, studio: target.fullId, tries: d.tries, why },
    });
    if (leases.release(project.id, target.fullId)) changed();
  }

  /**
   * A down sync still down after ROJO_SYNC_DOWN_ALERT_MS: one Decision, for the user, only while the gateway is reconnecting
   * it or an agent's test copy needs it. A drop it won't reconnect (pick-only machine, gave up) is the user's choice to
   * leave (ROJO_SYNC_DOWN_ALERT_MS says who asked). @param {*} d
   */
  function alertIfLong(d) {
    if (d.alerted || (!reconnects(d) && !d.needed) || now() - d.since < ROJO_SYNC_DOWN_ALERT_MS) return;
    d.alerted = true;
    activity.decide({
      constant: 'rojo.ROJO_SYNC_DOWN_ALERT_MS', action: 'other', machine: d.machine, studio: d.studioId,
      summary: `${d.name}'s Rojo sync into ${d.label ?? d.studioId} dropped ${Math.round((now() - d.since) / SECOND)} s ago and is not back${reconnects(d) ? '; the gateway keeps reconnecting it' : '; a test copy of it was opened since'}. Its place, and every test copy of it, may have old code until it is.`,
      detail: { project: d.project, studio: d.studioId, since: new Date(d.since).toISOString(), tries: d.tries },
    });
  }

  /** The project syncs again (its plugin reports it, or someone connected it): no longer down. @param {string} projectId */
  function back(projectId) {
    const d = downs.get(projectId);
    if (!d) return;
    downs.delete(projectId);
    // Said whenever anyone may be waiting for it: an alert went out, a test copy was made meanwhile, or it waited for Play.
    if (d.alerted || d.needed || d.waitedPlay) activity.event({ type: 'rojo', machine: d.machine, studio: d.studioId, message: `${d.name}'s Rojo sync into ${d.label ?? d.studioId} is back, after ${Math.round((now() - d.since) / SECOND)} s; test copies made from now on have its code` });
  }

  /** Someone disconnected it on purpose, or its window is gone: not a drop to report or reconnect. @param {string} projectId */
  function forgetDown(projectId) { downs.delete(projectId); }

  /**
   * APP_UPDATE_NAMES_SYNCS_IN_PLAY: each Rojo sync whose window is in Play now, as a line for a pending update. A gateway
   * restart cuts every plugin's Rojo socket, and one in Play comes back only once that window is in Edit
   * (ROJO_SYNC_REATTACH_WAIT_FOR_EDIT); syncs already waiting for Play are named too. Read-only: Studio's state is asked.
   * @returns {Promise<string[]>}
   */
  async function syncsInPlay() {
    /** @type {string[]} */
    const out = [];
    const seen = new Set();
    for (const d of downs.values()) {
      if (!d.waitingPlay) continue;
      seen.add(d.studioId);
      out.push(`${d.name}'s Rojo sync into ${d.label ?? d.studioId} on '${d.machine}' is already paused while that Studio is in Play (since ${clockTime(d.since)})`);
    }
    for (const { project: id, holder } of leases.list()) {
      if (!holder || holder.goneAt !== null || seen.has(holder.studioId)) continue;
      if (!(await inPlay(holder.studioId))) continue;
      seen.add(holder.studioId);
      const found = projects.find(id);
      const name = 'project' in found && found.project ? found.project.name : id;
      out.push(`${name}'s Rojo sync into ${windowName(rowOf(holder.studioId)) ?? holder.label ?? holder.studioId} on '${holder.machine}': that Studio is in Play, so a restart now pauses the sync until it is back in Edit`);
    }
    return out;
  }

  /**
   * A project's sync that is down now (ROJO_SYNC_DOWN_ALERT_MS passed), for Devices and Projects (syncDown), or null.
   * retrying: the gateway is reconnecting it now (reconnects); false is a quiet drop, unless needed: a test copy of the
   * project was opened since it dropped. waitingPlay: its window is in Play, and the reconnect waits until it is back in
   * Edit (ROJO_SYNC_REATTACH_WAIT_FOR_EDIT): nothing for the user to do.
   * @param {string} projectId @returns {{studioId: string, label: string|null, machine: string, reason?: string, since: string, retrying: boolean, tries: number, needed: boolean, waitingPlay: boolean}|null}
   */
  function downOf(projectId) {
    const d = downs.get(projectId);
    if (!d || now() - d.since < ROJO_SYNC_DOWN_ALERT_MS) return null;
    const retrying = reconnects(d);
    return { studioId: d.studioId, label: d.label, machine: d.machine, ...(d.reason ? { reason: d.reason } : {}), since: new Date(d.since).toISOString(), retrying, tries: d.tries, needed: d.needed, waitingPlay: retrying && d.waitingPlay === true };
  }

  /**
   * Why a test copy of this project's place may hold old code, or null (TEST_COPIES_WARN_STALE_CODE): each hub window
   * of the place is asked for its Rojo status (an old plugin that never reports still answers), and one connected to
   * the project is enough. Projects with no servePlaceIds can't be judged.
   * @param {string} projectRef @param {string[]} windows the hub Studios of the place (saved just before the copy)
   * @returns {Promise<string|null>}
   */
  async function codeWarning(projectRef, windows) {
    const found = projects.find(projectRef);
    const project = 'project' in found ? found.project : null;
    if (!project || !(projects.publicProject(project).placeIds ?? []).length) return null;
    const d = downs.get(project.id);
    if (d) {
      // A test copy made while it is down needs the sync: no longer a quiet drop (syncDown.needed, ROJO_SYNC_DOWN_ALERT_MS).
      if (!d.needed) { d.needed = true; alertIfLong(d); }
      return fill(d.waitingPlay ? ROJO_SYNC_STALE_COPY_TEXT.paused : ROJO_SYNC_STALE_COPY_TEXT.down, { project: project.name, window: d.label ?? d.studioId, since: clockTime(d.since) });
    }
    if (!windows.length) return fill(ROJO_SYNC_STALE_COPY_TEXT.noWindow, { project: project.name });
    for (const id of windows) {
      const run = await send(id, 'status', { timeoutSeconds: ROJO_SYNC_CHECK_SECONDS }).catch(() => null);
      if (run && !run.error && syncs(run.report, project.id)) return null;
    }
    return fill(ROJO_SYNC_STALE_COPY_TEXT.notSynced, { project: project.name, windows: windows.map((id) => windowName(rowOf(id)) ?? id).join(', ') });
  }

  /**
   * Frees every lease whose window has another place open than its project serves (ROJO_LEASES_DROP_PLACE_MISMATCH):
   * Rojo never syncs such a place, so the lease came from a plugin matched to the wrong window. Only the record goes.
   * @param {StudioRow[]} rows @returns {number} how many were freed
   */
  function dropPlaceMismatches(rows) {
    if (!ROJO_LEASES_DROP_PLACE_MISMATCH) return 0;
    let dropped = 0;
    for (const { project: id, holder } of leases.list()) {
      if (!holder) continue;
      const windowPlace = windowPlaceId(rows.find((r) => r.target_studio_id === holder.studioId));
      if (!windowPlace) continue;
      const project = projects.find(id).project;
      if (!project || project.id !== id) continue;
      const serves = projects.publicProject(project).placeIds ?? [];
      if (!serves.length || serves.includes(windowPlace)) continue;
      if (!leases.release(id, holder.studioId)) continue;
      dropped += 1;
      activity.decide({
        constant: 'rojo.ROJO_LEASES_DROP_PLACE_MISMATCH', action: 'other', machine: holder.machine, studio: holder.studioId,
        summary: `Forgot that ${holder.label ?? holder.studioId} syncs '${project.name}': that window has place ${windowPlace} open, which '${project.name}' does not serve, so the record was wrong (the window's own sync is untouched)`,
        detail: { project: id, studio: holder.studioId, windowPlaceId: windowPlace, servePlaceIds: serves.join(', ') },
      });
    }
    return dropped;
  }

  /**
   * Runs the plugin script in a window.
   * @param {string} fullId @param {'connect'|'syncOnce'|'disconnect'|'status'} action
   * @param {{project?: string, timeoutSeconds: number, forward?: Forward, host?: string|null, port?: number|null, copyOf?: number|null}} o
   *   host, port: the address the gateway picked; copyOf: a test copy's source place (copySync)
   */
  async function send(fullId, action, { project, timeoutSeconds, forward = router.forward.bind(router), host = null, port = null, copyOf = null }) {
    const code = connectScript(action, { project, timeoutSeconds, studioId: fullId, host, port, copyOf });
    // The script waits up to timeoutSeconds in Studio; the call gets a margin on top, as in v2.
    const timeoutMs = (timeoutSeconds + ROJO_CONNECT_CALL_MARGIN_SECONDS) * SECOND;
    if (action === 'connect') connectsNow.set(fullId, (connectsNow.get(fullId) ?? 0) + 1);
    try {
      const result = await forward('execute_luau', { target_studio_id: fullId, datamodel_type: 'Edit', code }, { timeoutMs, timeoutRule: `rojo_connect's timeout_seconds (${timeoutSeconds} s) + rojo.ROJO_CONNECT_CALL_MARGIN_SECONDS` });
      return readReport(fullId, result, textOf(result));
    } finally {
      const left = (connectsNow.get(fullId) ?? 0) - 1;
      if (action === 'connect') { if (left > 0) connectsNow.set(fullId, left); else connectsNow.delete(fullId); }
    }
  }

  /**
   * Connects a window to a project: checks who may sync, takes the lease
   * (refusing a second window, or a takeover from the user's own Studio),
   * stops the previous holder's sync on a takeover, then runs connect.
   * Throws a RuleRefusal for a refusal; Studio errors come back as {error}.
   * @param {{target: Target, project: Project, takeover?: boolean, by?: string, picked?: boolean, timeoutSeconds: number, forward?: Forward}} o
   *   picked: the user picked the window on the dashboard (accessRefusal)
   */
  async function connect({ target, project, takeover = false, by = 'agent', picked = false, timeoutSeconds, forward }) {
    const { lease, outcome, choice, link } = claim({ target, project, takeover, by, picked });
    // From the lease on, the window's own "not connected" reports must not free it while the links get ready.
    expectSync(target.fullId);
    /** @type {{target_studio_id: string, disconnected: boolean, error?: string}|null} */
    let previous = null;
    if (outcome === 'takenOver' && lease.detail?.previousId) {
      const prev = await send(lease.detail.previousId, 'disconnect', { timeoutSeconds: Math.min(timeoutSeconds, ROJO_CONNECT_TIMEOUT_SECONDS), forward });
      previous = { target_studio_id: lease.detail.previousId, disconnected: !prev.error, ...(prev.error ? { error: prev.error } : {}) };
    }
    /** @param {string} error */
    const failed = (error) => {
      connecting.delete(target.fullId);
      if (outcome !== 'already' && leases.release(project.id, target.fullId)) changed();
      return { error, lease, previous, link };
    };
    if (deps.links) {
      const ready = await deps.links.prepare({ project, machine: target.machine, choice: /** @type {*} */ (choice), entries: leases.list() });
      if (ready.error) return failed(ready.error);
    }
    // The address this window connects to: localhost (this PC or an app's tunnel), or the Tailscale/LAN address the links set.
    const pub = projects.publicProject(project);
    const run = await send(target.fullId, 'connect', { project: project.id, timeoutSeconds, forward, host: pub.host, port: pub.port });
    connecting.delete(target.fullId);
    if (run.error) return failed(run.error);
    if (syncs(run.report, project.id)) {
      confirmSync(target.fullId, project.id);
      activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `${windowName(rowOf(target.fullId)) || target.fullId} connected to ${project.name} (port ${project.port}${link === 'thisPC' ? '' : `, over ${link}`})` });
      back(project.id);
    }
    return { report: run.report, lease, previous, link };
  }

  /**
   * TEST_COPIES_ROJO_SYNC: a test copy's one-time sync of its project, right after it opens. The copy is a guest beside
   * the holder (core/rojoLease.js addGuest): no lease is taken, moved or freed, and the holder's window is never asked
   * anything. Over this PC or an app's tunnel only (TEST_COPIES_ROJO_SYNC_LINKS); the plugin gets the copy's source place
   * for Rojo's place check (copyOf; the copy keeps PlaceId 0, two-way off). TEST_COPIES_ROJO_SYNC_ONCE: the plugin's
   * SyncOnce (Rojo's first sync applied once, no session); a plugin without it (SYNC_ONCE_OLD_PLUGIN) gets the one-time
   * Connect, and once Rojo says it synced, or the connect fails, the copy is disconnected. The guest goes either way.
   * The caller checks the window is a test copy of one of the project's places (rojo feature copySync). Never throws.
   * @param {{target: Target, project: Project, placeId: number, timeoutSeconds: number, forward?: Forward}} o
   * @returns {Promise<CopySyncResult>}
   */
  async function copySync({ target, project, placeId, timeoutSeconds, forward }) {
    if (copySyncOf(target.fullId)?.state === 'now') {
      return { ok: false, refused: true, error: `A sync is already running in ${target.fullId}. Wait for it to finish before syncing this copy again.` };
    }
    const started = now();
    const name = windowName(rowOf(target.fullId)) || target.fullId;
    const choice = linkFor(project, target.machine);
    if (choice.refusal) return { ok: false, error: choice.refusal.summary };
    const link = /** @type {import('../../core/rojoAccess.js').RojoLink} */ (choice.link);
    if (!TEST_COPIES_ROJO_SYNC_LINKS.includes(link)) return { ok: false, link, error: `'${target.machine}' would need ${link}, and a test copy syncs only on the project's own machine or through its app's tunnel` };
    leases.addGuest(project.id, windowRef(target.fullId), { now: started, link });
    copySyncs.set(target.fullId, { project: project.id, done: false, at: started });
    /** @type {CopySyncResult} */
    let out;
    /** @type {'once'|'connect'} how the plugin synced: SyncOnce, or the one-time Connect (then a disconnect) */
    let method = TEST_COPIES_ROJO_SYNC_ONCE ? 'once' : 'connect';
    try {
      const ready = deps.links ? await deps.links.prepare({ project, machine: target.machine, choice: /** @type {*} */ (choice), entries: leases.list() }) : {};
      if (ready.error) {
        out = { ok: false, link, error: ready.error };
      } else {
        // localhost: the project on this machine, or the tunnel's end there (never a Tailscale or LAN address).
        const address = { project: project.id, timeoutSeconds, forward, host: 'localhost', port: project.port, copyOf: placeId };
        let run = method === 'once' ? await send(target.fullId, 'syncOnce', address) : null;
        // A plugin older than SyncOnce (it updates by itself): the one-time Connect, as before.
        if (run?.error?.includes(SYNC_ONCE_OLD_PLUGIN)) run = null;
        if (run) {
          const r = run.report ?? {};
          const count = (/** @type {*} */ n) => (Number.isSafeInteger(n) && n >= 0 ? n : 0);
          out = run.error ? { ok: false, link, method, error: run.error } : {
            ok: true, link, method, seconds: Math.round((now() - started) / SECOND),
            changes: { added: count(r.added), updated: count(r.updated), removed: count(r.removed), unapplied: count(r.unapplied) },
            ...(typeof r.unappliedSummary === 'string' && r.unappliedSummary ? { unappliedSummary: r.unappliedSummary } : {}),
          };
        } else {
          method = 'connect';
          run = await send(target.fullId, 'connect', address);
          out = run.error ? { ok: false, link, method, error: run.error }
            : syncs(run.report, project.id) ? { ok: true, link, method, seconds: Math.round((now() - started) / SECOND) }
              : { ok: false, link, method, error: `the plugin did not say it synced (status ${run.report?.status ?? 'unknown'})` };
        }
      }
    } catch (e) {
      out = { ok: false, link, method, error: errorText(e) };
    }
    // The one-time Connect is disconnected whatever happened: one that timed out leaves Rojo's session running in the
    // copy. SyncOnce leaves no session.
    /** @type {{error?: string}} */
    const off = method === 'connect' ? await send(target.fullId, 'disconnect', { timeoutSeconds: Math.min(timeoutSeconds, ROJO_CONNECT_TIMEOUT_SECONDS), forward }).catch((e) => ({ error: errorText(e) })) : {};
    leases.removeGuest(project.id, target.fullId);
    copySyncs.set(target.fullId, { project: project.id, done: true, at: now() });
    // Finished copy syncs are remembered while their window is listed (its late reports must never take a lease).
    const listed = new Set(snapshot().map((r) => r.target_studio_id));
    for (const [id, c] of copySyncs) if (c.done && id !== target.fullId && !listed.has(id)) copySyncs.delete(id);
    if (deps.links) void deps.links.reconcile(leases.list());
    const over = link === 'thisPC' ? '' : `, over ${link}`;
    const changed = out.ok && out.changes ? `, ${out.changes.added} added, ${out.changes.updated} changed, ${out.changes.removed} removed${out.changes.unapplied ? `, ${out.changes.unapplied} not applied` : ''}` : '';
    if (out.ok) activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `${name} got a one-time sync of ${project.name} (test copy, ${out.seconds} s${changed}${over})${off.error ? `; its disconnect failed: ${off.error}` : ''}` });
    else {
      activity.decide({
        constant: 'testCopies.TEST_COPIES_ROJO_SYNC', action: 'other', machine: target.machine, studio: target.fullId,
        summary: `A test copy's one-time sync of ${project.name} into ${name} did not finish${over}: ${out.error}`,
        detail: { project: project.id, link, method, error: out.error, ...(off.error ? { disconnectError: off.error } : {}) },
      });
    }
    return out;
  }

  /**
   * A window's test-copy sync (copySync), for the plugin's reports: 'now' while it runs, 'done' after (the copy must
   * not stay connected or take a lease), else null.
   * @param {string} fullId @returns {{project: string, state: 'now'|'done'}|null}
   */
  function copySyncOf(fullId) {
    const c = copySyncs.get(fullId);
    return c ? { project: c.project, state: c.done ? 'done' : 'now' } : null;
  }

  /** The windows a one-time sync runs in now, and what each syncs. @returns {{studioId: string, project: string}[]} */
  const copySyncsNow = () => [...copySyncs].filter(([, c]) => !c.done).map(([studioId, c]) => ({ studioId, project: c.project }));

  /**
   * A window's sync is being set up: for ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS
   * its plugin's "not connected" reports leave the lease alone, and for as long as the gateway's own connect runs there.
   * @param {string} fullId
   */
  function expectSync(fullId) {
    connecting.set(fullId, now() + ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS * SECOND);
  }

  /** @param {string} fullId */
  function isConnecting(fullId) {
    if (connectsNow.has(fullId)) return true;
    const until = connecting.get(fullId);
    if (until === undefined) return false;
    if (now() < until) return true;
    connecting.delete(fullId);
    return false;
  }

  /**
   * Takes a window's lease on a project under every rule (who may sync, the
   * link, the user's own Studio, one window at a time, takeover only when
   * asked), without touching Studio. Throws a RuleRefusal for a refusal
   * (recorded in Activity); a grant is recorded and saved.
   * @param {{target: Target, project: Project, takeover?: boolean, by?: string, picked?: boolean}} o  picked: the user picked the window on the dashboard
   */
  function claim({ target, project, takeover = false, by = 'agent', picked = false }) {
    const refusal = accessRefusal(project, target, { picked });
    if (refusal) refuse(refusal);
    sweep();
    // A sync the gateway gave up reconnecting starts a new round of tries when someone connects it again (it stays
    // down until its plugin says it syncs).
    const down = downs.get(project.id);
    if (down?.gaveUp) Object.assign(down, { gaveUp: false, tries: 0, nextAt: now() + ROJO_SYNC_REATTACH_EVERY_MS });
    let holder = leases.holderOf(project.id);
    if (holder && holder.studioId !== target.fullId && holder.machine === target.machine && ROJO_CONNECT_FREE_GONE_HOLDER && goneFromList(holder) && leases.release(project.id, holder.studioId)) {
      activity.decide({
        constant: 'rojo.ROJO_CONNECT_FREE_GONE_HOLDER', action: 'other', machine: holder.machine, studio: holder.studioId,
        summary: `Freed Rojo project '${project.name}' from ${holder.label ? `${holder.label} (${holder.studioId})` : holder.studioId} on '${holder.machine}' at once: that window is no longer open there, and ${target.fullId} asked for it`,
        detail: { project: project.id, holder: holder.label ? `${holder.label} (${holder.studioId})` : holder.studioId, holderId: holder.studioId, holderMachine: holder.machine, asking: target.fullId },
      });
      forgetDown(project.id);
      changed();
      holder = null;
    }
    if (holder && holder.studioId !== target.fullId && by !== 'user' && ROJO_CONNECT_KEEP_USER_STUDIO && !gatewayWindow(holder.studioId)) {
      refuse({
        constant: 'rojo.ROJO_CONNECT_KEEP_USER_STUDIO', action: 'refuse', machine: target.machine, studio: target.fullId,
        summary: `Refused Rojo sync of '${project.name}' to ${target.fullId}: the user's own Studio ${holder.studioId} on '${holder.machine}' holds it${takeover ? ' (takeover asked for)' : ''}`,
        detail: { project: project.id, holder: holder.label ? `${holder.label} (${holder.studioId})` : holder.studioId, holderId: holder.studioId, holderMachine: holder.machine, since: new Date(holder.since).toISOString(), takeoverAsked: takeover },
      });
    }
    const choice = linkFor(project, target.machine);
    if (choice.refusal) refuse({ ...choice.refusal, studio: target.fullId }); // accessRefusal checked it; the addresses may have changed since
    const link = /** @type {import('../../core/rojoAccess.js').RojoLink} */ (choice.link);
    const lease = record(leases.acquire(project.id, windowRef(target.fullId), { takeover, by, now: now(), link }));
    if (lease.action === 'refuse') throw new RuleRefusal(lease);
    /** @type {string|undefined} */
    const outcome = lease.detail?.outcome;
    if (outcome !== 'already') unconfirmed.add(syncKey(project.id, target.fullId));
    changed();
    return { lease, outcome, choice, link };
  }

  /**
   * Ends a window's sync; its leases go once the plugin confirms.
   * @param {{target: Target, timeoutSeconds: number, forward?: Forward}} o
   */
  async function disconnect({ target, timeoutSeconds, forward }) {
    const run = await send(target.fullId, 'disconnect', { timeoutSeconds, forward });
    if (run.error) return { error: run.error, released: [] };
    const released = projectsOf(target.fullId).filter((p) => leases.release(p, target.fullId));
    for (const p of released) forgetDown(p);
    if (released.length) {
      changed();
      const names = released.map((id) => projects.find(id).project?.name ?? id).join(', ');
      activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `${windowName(rowOf(target.fullId)) || target.fullId} disconnected from ${names}` });
    }
    return { report: run.report, released };
  }

  /** @param {{target: Target, timeoutSeconds: number, forward?: Forward}} o */
  async function status({ target, timeoutSeconds, forward }) {
    return send(target.fullId, 'status', { timeoutSeconds, forward });
  }

  /** The projects a window holds. @param {string} fullId */
  function projectsOf(fullId) {
    return leases.list().filter((e) => e.holder?.studioId === fullId).map((e) => e.project);
  }

  /** A lease for people: who holds it, since when, and whether it is the user's own Studio. @param {Lease|null} l */
  function holderView(l) {
    if (!l) return null;
    const live = rowOf(l.studioId);
    const name = windowName(live) ?? stripPlaceIdSuffix(l.label) ?? null;
    return { target_studio_id: l.studioId, machine: l.machine, name, since: new Date(l.since).toISOString(), by: l.by, gone: l.goneAt !== null, userStudio: !gatewayWindow(l.studioId), link: l.link ?? 'thisPC', ...(machineUp(l.machine) ? {} : { down: true }) };
  }

  // ------------------------------------------------------------ the project picker (dashboard)

  /**
   * The windows a project could sync into, for the picker: every listed
   * Studio, the holder first, then windows on the project's place, then the
   * rest; each says whether it may sync and why not. Never a test copy (ROJO_PICK_TEST_COPY_TEXT), unless it holds
   * the sync now, so it can be disconnected.
   * @param {*} query project id, name or label
   */
  function candidates(query) {
    const found = projects.find(query);
    if (found.error) return { error: found.error };
    const project = found.project;
    sweep();
    const holder = leases.holderOf(project.id);
    const placeIds = projects.publicProject(project).placeIds ?? [];
    const rows = reachable();
    const windows = rows
      .filter((s) => holder?.studioId === s.target_studio_id || (!s.testCopy && s.owner !== 'playSession' && s.owner !== 'startPage' && s.noPlaceOpen !== true))
      .map((s) => {
        const target = { fullId: s.target_studio_id, machine: s.machine };
        // The picker is the user's: a window on a machine that syncs only what they pick is offered (pickOnly says so).
        const no = accessRefusal(project, target, { picked: true, rows });
        const placeId = windowPlaceId(s) || null;
        return {
          target_studio_id: s.target_studio_id, machine: s.machine, name: windowName(s), placeId,
          kind: s.testCopy ? 'testCopy' : gatewayWindow(s.target_studio_id) ? 'opened' : 'user',
          holds: holder?.studioId === s.target_studio_id,
          placeMatches: placeId !== null && placeIds.includes(placeId),
          // ROJO_CONNECT_SAME_GAME_ONLY: false for another game's window (never offered a move).
          compatible: !gameRefusal(project, target, rows),
          allowed: !no,
          ...(pickOnly(s.machine) ? { pickOnly: true } : {}),
          ...(no ? { why: no.summary, reason: no.rule ?? no.constant } : {}),
        };
      });
    const rank = (/** @type {typeof windows[number]} */ w) => (w.holds ? 0 : !w.allowed ? 3 : w.placeMatches ? 1 : 2); // not-a-rule: sort order
    windows.sort((a, b) => rank(a) - rank(b) || a.target_studio_id.localeCompare(b.target_studio_id));
    return { project: projects.publicProject(project), holder: holderView(holder), windows };
  }

  /**
   * The user's choice in the picker: move (sync into target_studio_id, taking
   * it from any window, the user's own included), disconnect (the holder stops;
   * an error if nobody holds it), or none (nobody syncs it; fine if nobody does).
   * @param {*} query @param {{action: 'move'|'disconnect'|'none', target_studio_id?: string, timeoutSeconds: number}} o
   */
  async function pick(query, { action, target_studio_id: targetId, timeoutSeconds }) {
    const found = projects.find(query);
    if (found.error) return { ok: false, error: found.error };
    const project = found.project;
    sweep();
    if (action === 'move') {
      const id = String(targetId ?? '');
      const colon = id.indexOf(':');
      if (colon <= 0 || colon === id.length - 1) return { ok: false, error: 'move needs target_studio_id: the window to sync into.' };
      // ROJO_PICK_TEST_COPY_TEXT: a copy's code comes from sync_test_copy, never a live sync the user moves into it.
      if (snapshot().find((r) => r.target_studio_id === id)?.testCopy) return { ok: false, error: fill(ROJO_PICK_TEST_COPY_TEXT, { project: project.name }), reason: 'rojo.ROJO_PICK_TEST_COPY_TEXT' };
      try {
        const out = await connect({ target: { fullId: id, machine: id.slice(0, colon) }, project, takeover: true, by: 'user', picked: true, timeoutSeconds: ROJO_FIRST_SYNC_SECONDS });
        return out.error ? { ok: false, error: out.error, previous: out.previous } : { ok: true, action, report: out.report, previous: out.previous, holder: holderView(leases.holderOf(project.id)) };
      } catch (e) {
        if (e instanceof RuleRefusal) {
          const reason = e.decision.rule ?? e.decision.constant;
          // ROJO_CONNECT_SAME_GAME_ONLY: the plain sentence, for the person who pressed Move.
          if (reason === 'rojo.ROJO_CONNECT_SAME_GAME_ONLY') return { ok: false, error: e.decision.agentText, reason, differentGame: true };
          return { ok: false, error: e.message, reason };
        }
        throw e;
      }
    }
    if (action === 'disconnect' || action === 'none') {
      const holder = leases.holderOf(project.id);
      if (!holder) return action === 'none' ? { ok: true, action, holder: null } : { ok: false, error: `No window syncs ${project.name}.` };
      const out = await disconnect({ target: { fullId: holder.studioId, machine: holder.machine }, timeoutSeconds });
      if (out.error) {
        // A window that is gone, or on a machine whose link is down (HEALTH_MAP_WINDOWS_NEED_LINK: never offered), syncs
        // nothing reachable: the user's choice still frees it.
        if (holder.goneAt === null && machineUp(holder.machine)) return { ok: false, error: out.error };
        if (leases.release(project.id, holder.studioId)) changed();
      }
      return { ok: true, action, released: holder.studioId, holder: null };
    }
    return { ok: false, error: `Unknown action '${action}'. Use move, disconnect or none.` };
  }

  /**
   * The Devices map's Rojo data: each project with its host machine, port,
   * state and its one holder window (or none). Keeps RojoLeases.list()'s
   * {project, holder, also} keys. link is how the holder gets it (RojoSync.link:
   * thisPC, appTunnel, tailscale or lan; thisPC while idle); a tunnel's
   * state rides along in syncing.tunnel.
   */
  function map() {
    const known = projects.list();
    const ids = new Set(known.map((p) => p.id));
    // Snapshot Studio windows once for the entire map pass (instead of per project × studio).
    const rows = snapshot();
    const eligible = rows.filter((s) => s.owner !== 'playSession' && s.owner !== 'startPage' && s.noPlaceOpen !== true);
    /** @param {Lease|null} l @param {number|null} port */
    // connected: the holder's plugin said lately it syncs this project (ROJO_SYNC_CONNECTED_REPORT_MS); a lease whose
    // window never confirmed it (a restart cut it, its plugin stopped reporting) is held but not syncing.
    const syncing = (l, port, projectId) => {
      const view = holderView(l);
      if (!view) return view;
      const tunnel = l?.link === 'appTunnel' && port !== null ? deps.links?.tunnelState(l.machine, port) ?? null : null;
      return { ...view, connected: syncingNow(projectId, l.studioId), ...(tunnel ? { tunnel } : {}) };
    };
    const entries = known.map((p) => {
      const l = leases.holderOf(p.id);
      return {
        project: p.id, name: p.name, label: p.label, host: p.machine, port: p.port, state: p.state, link: l?.link ?? 'thisPC',
        holder: l ? { ...l } : null, also: [], syncing: syncing(l, p.port, p.id), syncDown: downOf(p.id),
        // ROJO_CONNECT_SAME_GAME_ONLY: every window it could sync into, compatible false for another game's.
        candidates: compatibility(p.id, { rows, eligible, project: /** @type {*} */ (p), serves: p.placeIds ?? [] }),
        // The last time a window held its sync (projects.js; the feature's map() reads now while one does).
        lastSyncedAt: p.lastSyncedAt ?? null,
        placeIds: p.placeIds ?? null,
        ...(p.missing ? { missing: true } : {}),
      };
    });
    // Leases on projects no longer configured (removed while synced).
    for (const e of leases.list()) {
      if (!ids.has(e.project)) entries.push({ project: e.project, name: e.project, label: e.project, host: null, port: null, state: 'removed', link: e.holder?.link ?? 'thisPC', holder: e.holder, also: e.also, syncing: syncing(e.holder, null, e.project), placeIds: null });
    }
    return entries;
  }

  return {
    connect, claim, send, expectSync, isConnecting, changed, holderView, disconnect, status, candidates, pick, map, projectsOf, syncMachines, accessRefusal, gameRefusal, compatibility, linkFor, gatewayWindow, record, sweep, preferredWindow, syncOrder, copySync, copySyncOf, copySyncsNow,
    windowName, windowPlaceId, pickOnly,
    dropped, back, forgetDown, downOf, codeWarning, confirmSync, noteSyncing, syncingNow, syncsInPlay,
    /** When this window's plugin last reported (or a connect script answered there), or null. @param {string} fullId */
    lastReportAt: (fullId) => lastSyncing.get(fullId)?.at ?? null,
    /** The Studio list now (the studios feature's snapshot), for naming a plugin's window. */
    snapshot,
    reachable,
    /** Refreshes one machine's Studio list when a plugin reports a window not yet in snapshot(). @param {string} machine */
    refreshMachine: (machine) => deps.studios?.refreshMachine?.(machine) ?? Promise.resolve(false),
    /** Asks the machine's windows whose place is not known for it, now: one promise per window. @param {string} machine @returns {Promise<void>[]} */
    readPlaces: (machine) => deps.studios?.readPlaces?.(machine) ?? [],
    /** The window reported its sync (or let it go): its grace ends. @param {string} fullId */
    connectDone(fullId) { connecting.delete(fullId); },
    /** Whether the Studio list has this window now. @param {string} fullId */
    isListed: (fullId) => Boolean(rowOf(fullId)),
    /** A Studio left its machine's list: start its grace clock, record any project freed. @param {string} fullId */
    onStudioGone(fullId) {
      for (const d of [...downs.values()]) if (d.studioId === fullId) forgetDown(d.project);
      const freed = leases.onStudioGone(fullId, now());
      for (const d of freed) record(d);
      if (freed.length) changed();
    },
    /** @param {string} fullId */
    onStudioSeen(fullId) { leases.onStudioSeen(fullId); },
  };
}
