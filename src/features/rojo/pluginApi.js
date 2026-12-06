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
//               plugin connects to (this PC, SSH tunnel, Tailscale or LAN).
//   disconnect  the panel's Disconnect: the window's leases go.
//
// The machine comes from the plugin's secret (manager.js pins it; the body's
// machine only without ROJO_PLUGIN_API_REQUIRES_SECRET), the place from the
// plugin. Which window it is comes from the id rojo_connect stamps into
// its folder, else the session it was matched to before, else the one listed
// window on that machine with its place (or, failing that, its name, or the
// only window there). A window it can't name can't hold a lease, so its sync
// is refused (ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY).
import { RuleRefusal } from '../../rules/decision.js';
import { cleanPlaceName, isGenericPlaceName, placeFromListedName, stripPlaceIdSuffix } from '../studios/identity.js';
import {
  ROJO_CONNECT_TAKEOVER, ROJO_CONNECT_TIMEOUT_SECONDS, ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY, ROJO_GATEWAY_PLUGIN_ONLY_PLACE_PROJECTS, ROJO_GATEWAY_PLUGIN_VERSION,
} from '../../constants/rojo.js';

const SESSION_CHARS = 64; // not-a-rule: a GUID's length with room to spare

/**
 * @typedef {import('./sync.js').StudioRow} StudioRow
 * @typedef {import('./projects.js').Project} Project
 * @typedef {import('../../rules/decision.js').Decision} Decision
 * @typedef {{fullId: string, machine: string, why?: undefined}|{why: string, fullId?: undefined, machine?: undefined}} Who
 */

/**
 * @param {{
 *   activity: import('../../core/activity.js').Activity, router: {backends?: Map<string, *>},
 *   projects: import('./projects.js').Projects, leases: import('../../core/rojoLease.js').RojoLeases,
 *   sync: ReturnType<typeof import('./sync.js').createSync>, links?: ReturnType<typeof import('./links.js').createLinks>|null,
 *   updates?: import('./pluginUpdates.js').PluginUpdates|null,
 * }} o  updates: keeping the plugin current (without it, an older version is only told so)
 */
export function createPluginApi({ activity, router, projects, leases, sync, links = null, updates = null }) {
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
    const stamped = typeof body?.studioId === 'string' ? body.studioId : '';
    const stampedRow = stamped ? rowById(stamped) : null;
    if (stampedRow && (!machine || machineOf(stamped) === machine)) return found(stamped);
    // A session matched before counts only on the same machine and only when its placeId still agrees.
    const before = session ? sessions.get(session) : undefined;
    const beforeRow = before ? rowById(before) : null;
    if (beforeRow && (!machine || machineOf(before) === machine)) {
      const beforePlace = rowPlaceId(beforeRow);
      if (placeId > 0 && beforePlace > 0 && beforePlace !== placeId) sessions.delete(session);
      else return found(before);
    }
    if (!machine) return { why: 'the plugin did not say which machine it is on' };
    const allMine = rows.filter((r) => r.machine === machine);
    if (!allMine.length) return { why: 'no Studio window is listed there' };
    const mine = allMine.filter(isEditWindow);
    if (!mine.length) return { why: 'no open place window is listed there' };
    /** @param {StudioRow[]} list */
    const one = (list) => (list.length === 1 ? list[0].target_studio_id : null);
    const place = typeof body?.place === 'string' ? body.place : '';
    if (placeId > 0) {
      const same = mine.filter((r) => rowPlaceId(r) === placeId);
      if (same.length > 1) return { why: `${same.length} windows there have place ${placeId} open` };
      if (same.length === 1) return found(same[0].target_studio_id);
      // Never bind a published place to a window proven to hold a different placeId.
      const unprobed = mine.filter((r) => rowPlaceId(r) === 0);
      if (!unprobed.length) return { why: `no listed window there has place ${placeId} open yet` };
      const byName = place ? one(unprobed.filter((r) => matchesPlaceName(r, place))) : null;
      if (byName) return found(byName);
      const onlyUnprobed = one(unprobed.filter((r) => !r.testCopy));
      if (onlyUnprobed) return found(onlyUnprobed);
      return { why: `no listed window there has place ${placeId} open yet` };
    }
    if (hasPlaceId) {
      // Unpublished local file / test copy (placeId: 0): never bind to a published place window.
      const unpublished = mine.filter((r) => rowPlaceId(r) === 0);
      if (!unpublished.length) return { why: 'no unpublished Studio window is listed there yet' };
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

  /** A window as the panel names it. @param {string} fullId */
  function windowView(fullId) {
    const machine = machineOf(fullId);
    const row = sync.snapshot().find((r) => r.target_studio_id === fullId);
    return { studioId: fullId, machine, machineLabel: labelOf(machine), name: rowCleanName(row) };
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
   *   sync  nobody does: Sync
   *   move  another window does, and this one may take it with Move here
   *         (from a window the gateway opened; or, from the user's own
   *         window, the user's own other window, with a confirm)
   *   none  it can't sync here; why says so
   * In a published place only the projects that name it are listed, and the
   * one this window syncs (ROJO_GATEWAY_PLUGIN_ONLY_PLACE_PROJECTS).
   * @param {{fullId: string, machine: string}|null} target @param {*} placeId @param {string} [noWindow]
   */
  function listFor(target, placeId, noWindow = "The gateway can't tell which window this is") {
    const place = Number(placeId) || 0;
    const listed = projects.list().map((/** @type {*} */ p) => {
      const holder = leases.holderOf(p.id);
      const holderGateway = holder ? sync.gatewayWindow(holder.studioId) : false;
      const base = {
        // machine: where it is hosted; host and port: Rojo's address as the project list gives it (the sync's own comes from connect).
        id: p.id, name: p.name, label: p.label, machine: p.machine, hostLabel: labelOf(p.machine), host: p.host, port: p.port, state: p.state,
        placeIds: p.placeIds ?? [], placeMatches: place > 0 && (p.placeIds ?? []).includes(place),
        holder: holder ? { ...windowView(holder.studioId), name: windowView(holder.studioId).name ?? stripPlaceIdSuffix(holder.label), userStudio: !holderGateway, by: holder.by } : null,
      };
      if (!target) return { ...base, action: 'none', why: noWindow };
      if (holder?.studioId === target.fullId) return { ...base, action: 'here' };
      const local = localFileRefusal(p, placeId);
      if (local) return { ...base, action: 'none', why: local };
      const found = projects.find(p.id).project;
      const no = found ? sync.accessRefusal(found, target) : { summary: 'Unknown project' };
      if (no) return { ...base, action: 'none', why: no.summary };
      if (!holder) return { ...base, action: 'sync' };
      const where = `Synced to ${labelOf(holder.machine)} › ${windowView(holder.studioId).name ?? stripPlaceIdSuffix(holder.label) ?? holder.studioId} now`;
      if (ROJO_CONNECT_TAKEOVER !== 'onRequest') return { ...base, action: 'none', why: where };
      // Agents never take the user's own Studio's sync: a window the gateway opened can't move it here.
      if (!holderGateway && sync.gatewayWindow(target.fullId)) return { ...base, action: 'none', why: `${where}; only the user moves it from their own Studio` };
      return { ...base, action: 'move' };
    });
    if (!ROJO_GATEWAY_PLUGIN_ONLY_PLACE_PROJECTS || place <= 0) return listed;
    return listed.filter((p) => p.placeMatches || p.action === 'here');
  }

  /** What every answer to a window carries: its name, what it syncs, and the list. @param {Who} who @param {*} body */
  function view(who, body) {
    const target = who.fullId ? { fullId: who.fullId, machine: who.machine } : null;
    const held = target ? sync.projectsOf(target.fullId)[0] ?? null : null;
    const p = held ? projects.list().find((/** @type {*} */ x) => x.id === held) : null;
    const lease = held ? leases.holderOf(held) : null;
    return {
      window: target ? windowView(target.fullId) : null,
      holds: held ? { id: held, name: p?.name ?? held, by: lease?.by ?? null } : null,
      // Studios on this machine sync only a window the user picks on the dashboard (rojo.maySync): the panel says so.
      ...(target && sync.pickOnly?.(target.machine) ? { pickOnly: true } : {}),
      projects: listFor(target, body?.placeId, who.why ? `The gateway can't tell which window this is (${who.why})` : undefined),
    };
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
      ? updates.seen({ machine: pinned, fullId: who.fullId ?? null, version: body?.pluginVersion, build: body?.pluginBuild })
      : { update: Number(body?.pluginVersion) < ROJO_GATEWAY_PLUGIN_VERSION };
    if (updates) void updates.tick();
    const base = { ok: true, studioId: who.fullId ?? null, ...plugin };
    if (!who.fullId) {
      if (connected && ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY) {
        const d = unknownWindow(body, who.why, `${body?.session}|${connected}`);
        return { ...base, ...view(who, body), action: 'disconnect', why: d ? d.agentText : `The gateway can't tell which Studio window this is (${who.why}).` };
      }
      return { ...base, ...view(who, body), action: 'keep', ...(plugin.message ? {} : { message: "The gateway can't tell which window this is yet" }) };
    }
    const target = { fullId: who.fullId, machine: who.machine };
    sync.onStudioSeen(target.fullId);
    const held = sync.projectsOf(target.fullId)[0] ?? null;
    let action = 'keep';
    /** @type {string|undefined} */
    let why;
    if (connected && connected !== held && !sync.isConnecting(target.fullId)) {
      const project = projects.find(connected).project;
      if (project && project.id === connected) {
        try {
          sync.claim({ target, project, by: 'plugin' });
          if (live) sync.confirmSync?.(target.fullId, project.id);
          sync.back(project.id);
          activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `${studioLabel(target.fullId)} started syncing ${project.name} in Studio` });
        } catch (e) {
          if (!(e instanceof RuleRefusal)) throw e;
          action = 'disconnect';
          why = shortWhy(e.decision, project);
        }
      }
    } else if (!connected && held && !sync.isConnecting(target.fullId)) {
      // Nobody disconnected it (the panel's Disconnect tells the gateway first): the sync dropped. ROJO_SYNC_REATTACH
      // keeps the lease and reconnects it; after the last try, or with it off, the lease goes as before.
      const project = projects.find(held).project;
      const { release } = project && project.id === held ? sync.dropped(target, project) : { release: true };
      if (release && leases.release(held, target.fullId)) {
        sync.changed();
        activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `${studioLabel(target.fullId)} stopped syncing ${project?.name ?? projectLabel(held)} in Studio` });
      }
    } else if (connected && connected === held) {
      sync.connectDone(target.fullId);
      if (live) sync.confirmSync?.(target.fullId, held);
      sync.back(held);
    }
    return { ...base, ...view(who, body), action, ...(why ? { why } : {}) };
  }

  /** @param {*} body */
  async function connect(body) {
    let who = resolve(body);
    if (!who.fullId && typeof body?.machine === 'string' && body.machine) {
      const refreshed = await sync.refreshMachine?.(body.machine);
      if (refreshed) who = resolve(body);
    }
    if (!who.fullId) {
      const d = /** @type {Decision} */ (unknownWindow(body, who.why));
      return { ok: false, error: d.agentText, refused: true, reason: d.constant };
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
    // The user moving a project from their own Studio to another of their own windows: only with
    // the panel's explicit confirm, and never from a window the gateway opened (an agent's).
    const holder = leases.holderOf(project.id);
    const byUser = takeover && body?.confirm === true && !sync.gatewayWindow(target.fullId)
      && Boolean(holder) && holder?.studioId !== target.fullId && !sync.gatewayWindow(/** @type {*} */ (holder).studioId);
    /** @type {ReturnType<typeof sync.claim>} */
    let claimed;
    try {
      claimed = sync.claim({ target, project, takeover, by: byUser ? 'user' : 'plugin' });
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
    const fullId = who.fullId;
    sync.connectDone(fullId);
    const released = sync.projectsOf(fullId).filter((p) => leases.release(p, fullId));
    for (const p of released) sync.forgetDown(p);
    if (released.length) {
      sync.changed();
      activity.event({ type: 'rojo', machine: who.machine, studio: fullId, message: `${studioLabel(fullId)} stopped syncing ${released.map(projectLabel).join(', ')} from Studio` });
    }
    return { ok: true, released };
  }

  return { projects: list, report, connect, disconnect, resolve };
}
