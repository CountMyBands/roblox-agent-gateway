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
// machine is reached over the link links.js picks (SSH tunnel first, then
// Tailscale or LAN when allowed); each lease records its link, and every
// lease change is handed to onChange (the feature saves the leases and
// brings the tunnels and serve addresses in line).
// v2: lib/rojo-tools.js toolConnect() (no leases in v2).
import { RuleRefusal } from '../../rules/decision.js';
import { maySync, syncRefusal } from '../../core/rojoAccess.js';
import { textOf } from '../../core/text.js';
import { cleanPlaceName, placeFromListedName, stripPlaceIdSuffix } from '../studios/identity.js';
import { connectScript, readReport } from './luau.js';
import { ROJO_CONNECT_CALL_MARGIN_SECONDS, ROJO_CONNECT_KEEP_USER_STUDIO, ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS, ROJO_LEASES_DROP_PLACE_MISMATCH } from '../../constants/rojo.js';

const SECOND = 1000;

/**
 * @typedef {import('../../rules/decision.js').Decision} Decision
 * @typedef {import('../../rules/decision.js').DecisionInit} DecisionInit
 * @typedef {import('../../core/rojoLease.js').RojoLeases} RojoLeases
 * @typedef {import('../../core/rojoLease.js').Lease} Lease
 * @typedef {import('./projects.js').Projects} Projects
 * @typedef {import('./projects.js').Project} Project
 * @typedef {import('../../core/text.js').ToolResult} ToolResult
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
 * @property {boolean} [testCopy]
 *
 * @typedef {object} SyncDeps
 * @property {{snapshot: () => StudioRow[], refreshMachine?: (machine: string) => Promise<boolean>}} [studios]  the studios feature's state (window names, the picker's windows)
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
  /** Windows whose sync is being set up, until when: their plugin's "not connected" does not free the lease yet. @type {Map<string, number>} */
  const connecting = new Map();
  /** @param {string} fullId */
  const rowOf = (fullId) => snapshot().find((s) => s.target_studio_id === fullId) ?? null;

  /** A window opened by the gateway (agents may take a project from it). @param {string} fullId */
  function gatewayWindow(fullId) {
    if (deps.isGatewayWindow) {
      try { return deps.isGatewayWindow(fullId) === true; } catch { return false; }
    }
    return rowOf(fullId)?.testCopy === true;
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
   * @param {Project} project @param {Target} target @returns {DecisionInit|null}
   */
  function accessRefusal(project, target) {
    const host = projects.hostOf(project);
    const machines = router.enabled().map((b) => b.id);
    const hub = router.hub();
    const no = syncRefusal({ rules, machines, hub, machine: target.machine, host: host ?? 'none', project: project.name });
    if (no) return { ...no, studio: target.fullId };
    const choice = linkFor(project, target.machine);
    if (choice.refusal) return { ...choice.refusal, studio: target.fullId };
    return null;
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
    const freed = leases.sweep(now());
    for (const d of freed) record(d);
    const mismatched = dropPlaceMismatches(rows);
    if (freed.length || mismatched) changed();
    return freed.length + mismatched;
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
   * @param {string} fullId @param {'connect'|'disconnect'|'status'} action
   * @param {{project?: string, timeoutSeconds: number, forward?: Forward, host?: string|null, port?: number|null}} o  host, port: the address the gateway picked
   */
  async function send(fullId, action, { project, timeoutSeconds, forward = router.forward.bind(router), host = null, port = null }) {
    const code = connectScript(action, { project, timeoutSeconds, studioId: fullId, host, port });
    // The script waits up to timeoutSeconds in Studio; the call gets a margin on top, as in v2.
    const timeoutMs = (timeoutSeconds + ROJO_CONNECT_CALL_MARGIN_SECONDS) * SECOND;
    const result = await forward('execute_luau', { target_studio_id: fullId, datamodel_type: 'Edit', code }, { timeoutMs, timeoutRule: `rojo_connect's timeout_seconds (${timeoutSeconds} s) + rojo.ROJO_CONNECT_CALL_MARGIN_SECONDS` });
    return readReport(fullId, result, textOf(result));
  }

  /**
   * Connects a window to a project: checks who may sync, takes the lease
   * (refusing a second window, or a takeover from the user's own Studio),
   * stops the previous holder's sync on a takeover, then runs connect.
   * Throws a RuleRefusal for a refusal; Studio errors come back as {error}.
   * @param {{target: Target, project: Project, takeover?: boolean, by?: string, timeoutSeconds: number, forward?: Forward}} o
   */
  async function connect({ target, project, takeover = false, by = 'agent', timeoutSeconds, forward }) {
    const { lease, outcome, choice, link } = claim({ target, project, takeover, by });
    // From the lease on, the window's own "not connected" reports must not free it while the links get ready.
    expectSync(target.fullId);
    /** @type {{target_studio_id: string, disconnected: boolean, error?: string}|null} */
    let previous = null;
    if (outcome === 'takenOver' && lease.detail?.previousId) {
      const prev = await send(lease.detail.previousId, 'disconnect', { timeoutSeconds, forward });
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
    // The address this window connects to: localhost (this PC or an SSH tunnel), or the Tailscale/LAN address the links set.
    const pub = projects.publicProject(project);
    const run = await send(target.fullId, 'connect', { project: project.id, timeoutSeconds, forward, host: pub.host, port: pub.port });
    connecting.delete(target.fullId);
    if (run.error) return failed(run.error);
    activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `${target.fullId} connected to ${project.name} (port ${project.port}${link === 'thisPC' ? '' : `, over ${link}`})` });
    return { report: run.report, lease, previous, link };
  }

  /**
   * A window's sync is being set up: for ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS
   * its plugin's "not connected" reports leave the lease alone.
   * @param {string} fullId
   */
  function expectSync(fullId) {
    connecting.set(fullId, now() + ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS * SECOND);
  }

  /** @param {string} fullId */
  function isConnecting(fullId) {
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
   * @param {{target: Target, project: Project, takeover?: boolean, by?: string}} o
   */
  function claim({ target, project, takeover = false, by = 'agent' }) {
    const refusal = accessRefusal(project, target);
    if (refusal) refuse(refusal);
    sweep();
    const holder = leases.holderOf(project.id);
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
    if (released.length) {
      changed();
      activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `${target.fullId} disconnected from ${released.join(', ')}` });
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
    return { target_studio_id: l.studioId, machine: l.machine, name, since: new Date(l.since).toISOString(), by: l.by, gone: l.goneAt !== null, userStudio: !gatewayWindow(l.studioId), link: l.link ?? 'thisPC' };
  }

  // ------------------------------------------------------------ the project picker (dashboard)

  /**
   * The windows a project could sync into, for the picker: every listed
   * Studio, the holder first, then windows on the project's place, then the
   * rest; each says whether it may sync and why not.
   * @param {*} query project id, name or label
   */
  function candidates(query) {
    const found = projects.find(query);
    if (found.error) return { error: found.error };
    const project = found.project;
    sweep();
    const holder = leases.holderOf(project.id);
    const placeIds = projects.publicProject(project).placeIds ?? [];
    const windows = snapshot()
      .filter((s) => holder?.studioId === s.target_studio_id || (s.owner !== 'playSession' && s.owner !== 'startPage' && s.noPlaceOpen !== true))
      .map((s) => {
        const target = { fullId: s.target_studio_id, machine: s.machine };
        const no = accessRefusal(project, target);
        const placeId = windowPlaceId(s) || null;
        return {
          target_studio_id: s.target_studio_id, machine: s.machine, name: windowName(s), placeId,
          kind: s.testCopy ? 'testCopy' : gatewayWindow(s.target_studio_id) ? 'opened' : 'user',
          holds: holder?.studioId === s.target_studio_id,
          placeMatches: placeId !== null && placeIds.includes(placeId),
          allowed: !no,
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
      try {
        const out = await connect({ target: { fullId: id, machine: id.slice(0, colon) }, project, takeover: true, by: 'user', timeoutSeconds });
        return out.error ? { ok: false, error: out.error, previous: out.previous } : { ok: true, action, report: out.report, previous: out.previous, holder: holderView(leases.holderOf(project.id)) };
      } catch (e) {
        if (e instanceof RuleRefusal) return { ok: false, error: e.message, reason: e.decision.rule ?? e.decision.constant };
        throw e;
      }
    }
    if (action === 'disconnect' || action === 'none') {
      const holder = leases.holderOf(project.id);
      if (!holder) return action === 'none' ? { ok: true, action, holder: null } : { ok: false, error: `No window syncs ${project.name}.` };
      const out = await disconnect({ target: { fullId: holder.studioId, machine: holder.machine }, timeoutSeconds });
      if (out.error) {
        // A window that is gone syncs nothing: the user's choice still frees it.
        if (holder.goneAt === null) return { ok: false, error: out.error };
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
   * thisPC, sshTunnel, tailscale or lan; thisPC while idle); an SSH tunnel's
   * state rides along in syncing.tunnel.
   */
  function map() {
    const known = projects.list();
    const ids = new Set(known.map((p) => p.id));
    /** @param {Lease|null} l @param {number|null} port */
    const syncing = (l, port) => {
      const view = holderView(l);
      const tunnel = view && l?.link === 'sshTunnel' && port !== null ? deps.links?.tunnelState(l.machine, port) ?? null : null;
      return view && tunnel ? { ...view, tunnel } : view;
    };
    const entries = known.map((p) => {
      const l = leases.holderOf(p.id);
      return {
        project: p.id, name: p.name, label: p.label, host: p.machine, port: p.port, state: p.state, link: l?.link ?? 'thisPC',
        holder: l ? { ...l } : null, also: [], syncing: syncing(l, p.port),
      };
    });
    // Leases on projects no longer configured (removed while synced).
    for (const e of leases.list()) {
      if (!ids.has(e.project)) entries.push({ project: e.project, name: e.project, label: e.project, host: null, port: null, state: 'removed', link: e.holder?.link ?? 'thisPC', holder: e.holder, also: e.also, syncing: syncing(e.holder, null) });
    }
    return entries;
  }

  return {
    connect, claim, send, expectSync, isConnecting, changed, holderView, disconnect, status, candidates, pick, map, projectsOf, syncMachines, accessRefusal, linkFor, gatewayWindow, record, sweep,
    /** The Studio list now (the studios feature's snapshot), for naming a plugin's window. */
    snapshot,
    /** Refreshes one machine's Studio list when a plugin reports a window not yet in snapshot(). @param {string} machine */
    refreshMachine: (machine) => deps.studios?.refreshMachine?.(machine) ?? Promise.resolve(false),
    /** The window reported its sync (or let it go): its grace ends. @param {string} fullId */
    connectDone(fullId) { connecting.delete(fullId); },
    /** Whether the Studio list has this window now. @param {string} fullId */
    isListed: (fullId) => Boolean(rowOf(fullId)),
    /** A Studio left its machine's list: start its grace clock, record any project freed. @param {string} fullId */
    onStudioGone(fullId) {
      const freed = leases.onStudioGone(fullId, now());
      for (const d of freed) record(d);
      if (freed.length) changed();
    },
    /** @param {string} fullId */
    onStudioSeen(fullId) { leases.onStudioSeen(fullId); },
  };
}
