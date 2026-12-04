// @ts-check
// Who syncs each Rojo project. A project syncs to one Studio window at a time
// (rojo.connect.exclusive): a second window is refused, naming the window
// that holds it and how to take over, and takes it only when the request
// explicitly asks and rojo.connect.takeover allows it. A window that drops
// out of the Studio list keeps its projects for
// rojo.connect.releaseAfterGoneMs, so a reconnect does not lose the sync.
//
// Pure: no Studios, no timers. The caller reports what it sees (acquire,
// release, onStudioGone, onStudioSeen) with the time, records the returned
// Decisions (activity.decide), and throws a RuleRefusal for a refused one.
// list() is what the Devices map draws: each project to its one holder.
import { Decision } from '../rules/decision.js';
import { ROJO_CONNECT_ONE_PER_STUDIO, ROJO_CONNECT_TAKEOVER_NOTICE } from '../constants/rojo.js';

/**
 * @typedef {import('../rules/registry.js').Registry} Registry
 *
 * @typedef {object} StudioRef
 * @property {string} id        target_studio_id, e.g. 'win:1a2b'
 * @property {string} machine
 * @property {string} [label]   the window's name for people (its place), if known
 *
 * @typedef {object} Lease
 * @property {string} project
 * @property {string} studioId
 * @property {string} machine
 * @property {string} [label]
 * @property {number} since     ms since the epoch
 * @property {string} by        who asked: an agent session id, or 'user'
 * @property {number|null} goneAt  when the window dropped out of the Studio list; null while it is listed
 *
 * @typedef {'granted'|'already'|'shared'|'refused'|'takenOver'} Outcome
 *   granted: nobody held it; already: this window holds it; shared:
 *   rojo.connect.exclusive is off and another window syncs it too; refused:
 *   another window holds it; takenOver: moved here from the previous holder
 *
 * @typedef {object} Entry
 * @property {string} project
 * @property {Lease|null} holder  the window syncing it (the first, if exclusive was off), or null when idle
 * @property {Lease[]} also       other windows syncing it; only ever filled while rojo.connect.exclusive is off
 */

/** 'Hollow Game (win:1a2b)', or the id alone. @param {{studioId: string, label?: string}} l */
const windowName = (l) => (l.label ? `${l.label} (${l.studioId})` : l.studioId);

export class RojoLeases {
  /** @param {{rules: Registry}} o */
  constructor({ rules }) {
    this.rules = rules;
    /** @type {Map<string, Lease[]>} project → leases, oldest first */
    this.leases = new Map();
  }

  /**
   * A Studio window asks to sync a project. Returns the Decision; its
   * detail.outcome says what happened, and action 'refuse' means the window
   * may not sync (throw new RuleRefusal(decision)). Granting a window a
   * project drops its other projects when ROJO_CONNECT_ONE_PER_STUDIO is on.
   * @param {string} project
   * @param {StudioRef} studio
   * @param {{takeover?: boolean, by?: string, now?: number}} [o]
   * @returns {Decision}
   */
  acquire(project, studio, { takeover = false, by = 'agent', now = Date.now() } = {}) {
    this.sweep(now);
    const leases = this.leases.get(project) ?? [];
    const here = { project, studio: windowName({ studioId: studio.id, label: studio.label }), studioId: studio.id, machine: studio.machine };
    const mine = leases.find((l) => l.studioId === studio.id);
    if (mine) {
      mine.goneAt = null;
      if (studio.label) mine.label = studio.label;
      return this.#decide({ rule: 'rojo.connect.exclusive', action: 'approve', machine: studio.machine, studio: studio.id, summary: `Rojo project '${project}' already syncs to ${here.studio} on '${studio.machine}'`, detail: { ...here, outcome: 'already' } }, true);
    }

    const exclusive = this.rules.get('rojo.connect.exclusive') === true;
    const holder = leases[0];
    if (!holder || !exclusive) {
      const released = this.#grant(project, studio, by, now);
      const shared = Boolean(holder);
      const summary = shared
        ? `Rojo project '${project}' now syncs to ${here.studio} on '${studio.machine}' as well as ${leases.filter((l) => l.studioId !== studio.id).map((l) => `${windowName(l)} on '${l.machine}'`).join(', ')}: one window per project is off`
        : `Rojo project '${project}' now syncs to ${here.studio} on '${studio.machine}'`;
      return this.#decide({ rule: 'rojo.connect.exclusive', action: 'approve', machine: studio.machine, studio: studio.id, summary, detail: { ...here, outcome: shared ? 'shared' : 'granted', released, sharedWith: shared ? leases.filter((l) => l.studioId !== studio.id).map((l) => l.studioId) : [] } }, true);
    }

    const held = { holder: windowName(holder), holderId: holder.studioId, holderMachine: holder.machine, since: new Date(holder.since).toISOString(), holderGone: holder.goneAt !== null };
    const mode = this.rules.get('rojo.connect.takeover');
    if (mode === 'onRequest' && takeover) {
      leases.splice(0, leases.length); // exclusive: the holder is the only lease
      const released = this.#grant(project, studio, by, now);
      return this.#decide({
        rule: 'rojo.connect.takeover', action: 'other', machine: studio.machine, studio: studio.id,
        summary: `Rojo project '${project}' moved from ${held.holder} on '${holder.machine}' to ${here.studio} on '${studio.machine}' (takeover asked for)`,
        agentText: ROJO_CONNECT_TAKEOVER_NOTICE,
        detail: { ...here, outcome: 'takenOver', released, previous: held.holder, previousId: holder.studioId, previousMachine: holder.machine, previousBy: holder.by },
      });
    }
    // Refused. With takeover off, the text says so instead of offering takeover: true.
    const off = mode === 'refuse';
    return this.#decide({
      rule: off && takeover ? 'rojo.connect.takeover' : 'rojo.connect.exclusive', action: 'refuse', machine: studio.machine, studio: studio.id,
      summary: `Refused Rojo sync of '${project}' to ${here.studio} on '${studio.machine}': ${held.holder} on '${holder.machine}' holds it${takeover ? ' and taking over is off' : ''}`,
      ...(off ? { agentText: this.rules.def('rojo.connect.takeover').agentText } : {}),
      detail: { ...here, ...held, outcome: 'refused', takeoverAsked: takeover, takeover: mode },
    });
  }

  /**
   * The window stopped syncing the project (disconnect, or the connect failed).
   * @param {string} project @param {string} studioId @returns {boolean} whether it held it
   */
  release(project, studioId) {
    const leases = this.leases.get(project);
    const i = leases?.findIndex((l) => l.studioId === studioId) ?? -1;
    if (!leases || i < 0) return false;
    leases.splice(i, 1);
    if (!leases.length) this.leases.delete(project);
    return true;
  }

  /**
   * The window is not in the Studio list. Call it on every list that misses
   * it: the first call starts the clock, and once rojo.connect.releaseAfterGoneMs
   * (for the window's machine) has passed, its projects are freed.
   * @param {string} studioId @param {number} [now] @returns {Decision[]} one per project freed
   */
  onStudioGone(studioId, now = Date.now()) {
    for (const l of this.#leasesOf(studioId)) l.goneAt ??= now;
    return this.sweep(now);
  }

  /** The window is listed again: it keeps its projects. @param {string} studioId */
  onStudioSeen(studioId) {
    for (const l of this.#leasesOf(studioId)) l.goneAt = null;
  }

  /**
   * Frees every project whose window has been gone for its machine's
   * rojo.connect.releaseAfterGoneMs. acquire() sweeps first, so an expired
   * holder never blocks a new window.
   * @param {number} [now] @returns {Decision[]}
   */
  sweep(now = Date.now()) {
    /** @type {Decision[]} */
    const freed = [];
    for (const leases of [...this.leases.values()]) {
      for (const l of [...leases]) {
        if (l.goneAt === null) continue;
        const after = /** @type {number} */ (this.rules.get('rojo.connect.releaseAfterGoneMs', { machine: l.machine }));
        if (now - l.goneAt < after) continue;
        this.release(l.project, l.studioId);
        freed.push(this.#decide({
          rule: 'rojo.connect.releaseAfterGoneMs', action: 'other', machine: l.machine, studio: l.studioId,
          summary: `Freed Rojo project '${l.project}' from ${windowName(l)} on '${l.machine}': the window was gone for ${Math.round((now - l.goneAt) / 1000)} s`,
          detail: { project: l.project, holder: windowName(l), holderId: l.studioId, holderMachine: l.machine, goneSeconds: Math.round((now - l.goneAt) / 1000), outcome: 'released' },
        }));
      }
    }
    return freed;
  }

  /** The window syncing a project, or null. @param {string} project @returns {Lease|null} */
  holderOf(project) {
    return this.leases.get(project)?.[0] ?? null;
  }

  /**
   * Each project and its one holder, for the Devices map: the known projects
   * first (idle ones with holder null), then any other held project.
   * @param {string[]} [projects] every project the hosts serve
   * @returns {Entry[]}
   */
  list(projects = []) {
    const ids = [...new Set([...projects, ...this.leases.keys()])];
    return ids.map((project) => {
      const [holder = null, ...also] = (this.leases.get(project) ?? []).map((l) => ({ ...l }));
      return { project, holder, also };
    });
  }

  /** @param {string} project @param {StudioRef} studio @param {string} by @param {number} now @returns {string[]} projects the window dropped */
  #grant(project, studio, by, now) {
    /** @type {string[]} */
    const released = [];
    if (ROJO_CONNECT_ONE_PER_STUDIO) {
      for (const l of this.#leasesOf(studio.id)) if (l.project !== project && this.release(l.project, studio.id)) released.push(l.project);
    }
    const leases = this.leases.get(project) ?? [];
    leases.push({ project, studioId: studio.id, machine: studio.machine, ...(studio.label ? { label: studio.label } : {}), since: now, by, goneAt: null });
    this.leases.set(project, leases);
    return released;
  }

  /** @param {string} studioId */
  #leasesOf(studioId) {
    return [...this.leases.values()].flat().filter((l) => l.studioId === studioId);
  }

  /**
   * Grants and the 'already' answer are plain facts: the agent is told the
   * summary, not the rule's refusal text.
   * @param {import('../rules/decision.js').DecisionInit} init @param {boolean} [plain]
   */
  #decide(init, plain = false) {
    return new Decision(this.rules, plain ? { ...init, agentText: init.summary } : init);
  }
}
