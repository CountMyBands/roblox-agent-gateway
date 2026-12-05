// @ts-check
// The gateway's side of its own Rojo plugin (plugin/main.luau), served on the
// plugin API (manager.js: POST /api/plugin/report, /connect, /disconnect).
// The leases stay the one record of who syncs what:
//
//   report      every few seconds the plugin says what Rojo syncs in its
//               window. A sync the window holds is kept; one started by hand
//               (Multiplex's own widget) takes the lease under the same rules
//               as agents (sync.claim, by 'plugin'), or is told to disconnect,
//               saying why ("Synced to MacBook › Hollow Game now"); a
//               lease whose window stopped syncing is released. The answer
//               also offers the project for the window's place.
//   connect     the plugin's Connect: the lease first (one window at a time,
//               takeover only when asked, never from the user's own Studio:
//               ROJO_CONNECT_KEEP_USER_STUDIO), the links readied, then the
//               plugin connects Rojo Multiplex to that project only.
//   disconnect  the plugin's Disconnect: the window's leases go.
//
// The plugin names its machine (written into each machine's copy at install)
// and its place. Which window it is comes from the id rojo_connect stamps into
// its folder, else the session it was matched to before, else the one listed
// window on that machine with its place (or, failing that, its name, or the
// only window there). A window it can't name can't hold a lease, so its sync
// is refused (ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY).
import { RuleRefusal } from '../../rules/decision.js';
import {
  ROJO_CONNECT_TIMEOUT_SECONDS, ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY, ROJO_GATEWAY_PLUGIN_VERSION,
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
 * }} o
 */
export function createPluginApi({ activity, router, projects, leases, sync, links = null }) {
  /** session → the window it was matched to @type {Map<string, string>} */
  const sessions = new Map();
  /** Decisions already recorded for a session's unknown-window sync (so a report every few seconds records it once). @type {Set<string>} */
  const decided = new Set();

  const machineOf = (/** @type {string} */ fullId) => fullId.slice(0, Math.max(0, fullId.indexOf(':')));
  const labelOf = (/** @type {string} */ machine) => router.backends?.get(machine)?.label || machine;

  /**
   * Which listed window the plugin is in.
   * @param {*} body @returns {Who}
   */
  function resolve(body) {
    const rows = sync.snapshot();
    const listed = (/** @type {string} */ id) => rows.some((r) => r.target_studio_id === id);
    const machine = typeof body?.machine === 'string' ? body.machine : '';
    const session = typeof body?.session === 'string' ? body.session.slice(0, SESSION_CHARS) : '';
    /** @param {string} id @returns {Who} */
    const found = (id) => {
      if (session) sessions.set(session, id);
      return { fullId: id, machine: machineOf(id) };
    };
    const stamped = typeof body?.studioId === 'string' ? body.studioId : '';
    if (stamped && listed(stamped) && (!machine || machineOf(stamped) === machine)) return found(stamped);
    const before = session ? sessions.get(session) : undefined;
    if (before && listed(before)) return found(before);
    if (!machine) return { why: 'the plugin did not say which machine it is on' };
    const mine = rows.filter((r) => r.machine === machine);
    if (!mine.length) return { why: 'no Studio window is listed there' };
    /** @param {StudioRow[]} list */
    const one = (list) => (list.length === 1 ? list[0].target_studio_id : null);
    const placeId = Number(body?.placeId) || 0;
    if (placeId > 0) {
      const same = mine.filter((r) => r.place?.placeId === placeId);
      if (same.length > 1) return { why: `${same.length} windows there have place ${placeId} open` };
      if (same.length === 1) return found(same[0].target_studio_id);
    }
    const place = typeof body?.place === 'string' ? body.place : '';
    const byName = place ? one(mine.filter((r) => r.name === place)) : null;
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
    if (exclusive && holder) return `Synced to ${labelOf(holder.machine)} › ${holder.label ?? holder.studioId} now`;
    return d.agentText;
  }

  /**
   * The project the plugin's Connect offers: the one the window holds, else
   * the one project serving its place. heldBy: who has it now; canTakeOver:
   * whether this window may take it (only from a window the gateway opened).
   * @param {{fullId: string, machine: string}} target @param {*} placeId
   */
  function offerFor(target, placeId) {
    const held = sync.projectsOf(target.fullId)[0];
    const list = projects.list();
    const mine = held ? list.find((p) => p.id === held) : null;
    if (mine) return { offer: { id: mine.id, name: mine.name }, canTakeOver: false, message: null };
    const id = Number(placeId) || 0;
    const serving = id > 0 ? list.filter((p) => (p.placeIds ?? []).includes(id)) : [];
    if (serving.length !== 1) return { offer: null, canTakeOver: false, message: null };
    const pub = serving[0];
    const found = projects.find(pub.id).project;
    if (!found) return { offer: null, canTakeOver: false, message: null };
    const no = sync.accessRefusal(found, target);
    if (no) return { offer: null, canTakeOver: false, message: `Can't sync ${pub.name} here` };
    const holder = leases.holderOf(pub.id);
    if (!holder) return { offer: { id: pub.id, name: pub.name }, canTakeOver: false, message: null };
    return {
      offer: { id: pub.id, name: pub.name, heldBy: `${labelOf(holder.machine)} › ${holder.label ?? holder.studioId}` },
      canTakeOver: sync.gatewayWindow(holder.studioId),
      message: null,
    };
  }

  /** @param {*} body */
  function report(body) {
    const who = resolve(body);
    const connected = typeof body?.connected === 'string' && body.connected ? body.connected : null;
    const update = Number(body?.pluginVersion) < ROJO_GATEWAY_PLUGIN_VERSION;
    const base = { ok: true, studioId: who.fullId ?? null, update, ...(update ? { message: 'Restart Studio to use the updated plugin' } : {}) };
    if (!who.fullId) {
      if (connected && ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY) {
        const d = unknownWindow(body, who.why, `${body?.session}|${connected}`);
        return { ...base, holds: null, offer: null, canTakeOver: false, action: 'disconnect', why: d ? d.agentText : `The gateway can't tell which Studio window this is (${who.why}).` };
      }
      return { ...base, holds: null, offer: null, canTakeOver: false, action: 'keep', ...(update ? {} : { message: "The gateway can't tell which window this is yet" }) };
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
          activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `${target.fullId} started syncing ${project.name} in Studio` });
        } catch (e) {
          if (!(e instanceof RuleRefusal)) throw e;
          action = 'disconnect';
          why = shortWhy(e.decision, project);
        }
      }
    } else if (!connected && held && !sync.isConnecting(target.fullId)) {
      if (leases.release(held, target.fullId)) {
        sync.changed();
        activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `${target.fullId} stopped syncing ${held} in Studio` });
      }
    } else if (connected && connected === held) {
      sync.connectDone(target.fullId);
    }
    const now = sync.projectsOf(target.fullId)[0] ?? null;
    const holds = now ? projects.list().find((p) => p.id === now) ?? null : null;
    const { offer, canTakeOver, message } = offerFor(target, body?.placeId);
    return {
      ...base, holds: holds ? { id: holds.id, name: holds.name } : null, offer, canTakeOver, action,
      ...(why ? { why } : {}), ...(!base.message && message ? { message } : {}),
    };
  }

  /** @param {*} body */
  async function connect(body) {
    const who = resolve(body);
    if (!who.fullId) {
      const d = /** @type {Decision} */ (unknownWindow(body, who.why));
      return { ok: false, error: d.agentText, refused: true, reason: d.constant };
    }
    const target = { fullId: who.fullId, machine: who.machine };
    const wanted = typeof body?.project === 'string' && body.project ? body.project : offerFor(target, body?.placeId).offer?.id;
    if (!wanted) return { ok: false, error: "No Rojo project serves this place. Add one in the gateway, or sync from its Devices page." };
    const found = projects.find(wanted);
    if (found.error) return { ok: false, error: found.error };
    const project = found.project;
    /** @type {ReturnType<typeof sync.claim>} */
    let claimed;
    try {
      claimed = sync.claim({ target, project, takeover: body?.takeover === true, by: 'plugin' });
    } catch (e) {
      if (!(e instanceof RuleRefusal)) throw e;
      return { ok: false, error: shortWhy(e.decision, project), refused: true, reason: e.decision.rule ?? e.decision.constant };
    }
    const previous = claimed.outcome === 'takenOver' ? claimed.lease.detail?.previousId : null;
    if (previous) {
      // Its own plugin also lets go at its next report; this reaches a window without one.
      void sync.send(previous, 'disconnect', { timeoutSeconds: ROJO_CONNECT_TIMEOUT_SECONDS }).catch(() => {});
    }
    if (links) {
      const ready = await links.prepare({ project, machine: target.machine, choice: /** @type {*} */ (claimed.choice), entries: leases.list() });
      if (ready.error) {
        if (claimed.outcome !== 'already' && leases.release(project.id, target.fullId)) sync.changed();
        return { ok: false, error: ready.error };
      }
    }
    sync.expectSync(target.fullId);
    activity.event({ type: 'rojo', machine: target.machine, studio: target.fullId, message: `${target.fullId} is syncing ${project.name} from Studio${claimed.link === 'thisPC' ? '' : ` (over ${claimed.link})`}` });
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
    if (released.length) {
      sync.changed();
      activity.event({ type: 'rojo', machine: who.machine, studio: fullId, message: `${fullId} stopped syncing ${released.join(', ')} from Studio` });
    }
    return { ok: true, released };
  }

  return { report, connect, disconnect, resolve };
}
