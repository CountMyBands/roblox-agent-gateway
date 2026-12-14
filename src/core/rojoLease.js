// @ts-check
// Who syncs each Rojo project. A project syncs to one Studio window at a time
// (ROJO_CONNECT_EXCLUSIVE): a second window is refused, naming the window
// that holds it and how to take over, and takes it only when the request
// explicitly asks (ROJO_CONNECT_TAKEOVER). A window that drops out of the
// Studio list keeps its projects for ROJO_CONNECT_RELEASE_AFTER_GONE_MS, so
// a reconnect does not lose the sync; that clock does not run while the
// window's machine is down (ROJO_CONNECT_KEEP_WHILE_MACHINE_DOWN). All three are fixed in
// src/constants/rojo.js.
//
// Pure: no Studios, no timers. The caller reports what it sees (acquire,
// release, onStudioGone, onStudioSeen) with the time, records the returned
// Decisions (activity.decide), and throws a RuleRefusal for a refused one.
// list() is what the Devices map draws: each project to its one holder.
// save() and restore() carry the holders across a gateway restart; the
// caller reads and writes the file (features/rojo/index.js).
//
// Guests (TEST_COPIES_ROJO_SYNC): a test copy's one-time sync of its project
// right after it opens. A guest is no lease: it never blocks, takes or frees
// the holder, is never saved, and goes when the sync is done. list() shows the
// guests as `also`, so the links (tunnels, secret checks) carry them too.
import { Decision } from '../rules/decision.js';
import { ROJO_CONNECT_KEEP_WHILE_MACHINE_DOWN, ROJO_CONNECT_ONE_PER_STUDIO, ROJO_CONNECT_RELEASE_AFTER_GONE_MS, ROJO_CONNECT_TAKEOVER_NOTICE, ROJO_LINKS_RENAMED } from '../constants/rojo.js';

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
 * @property {RojoLink} link    how the project reaches the window (core/rojoAccess.js chooseLink): 'thisPC' on the host itself
 * @property {boolean} [guest]  a test copy's one-time sync (TEST_COPIES_ROJO_SYNC), not a lease
 *
 * @typedef {import('./rojoAccess.js').RojoLink} RojoLink
 *
 * @typedef {object} SavedLease  a lease as kept across a restart (no goneAt: the restart starts its own clock)
 * @property {string} project
 * @property {string} studioId
 * @property {string} machine
 * @property {string} [label]
 * @property {number} since
 * @property {string} by
 * @property {RojoLink} link
 *
 * @typedef {'granted'|'already'|'shared'|'refused'|'takenOver'} Outcome
 *   granted: nobody held it; already: this window holds it; shared:
 *   never now (ROJO_CONNECT_EXCLUSIVE), kept for old records; refused:
 *   another window holds it; takenOver: moved here from the previous holder
 *
 * @typedef {object} Entry
 * @property {string} project
 * @property {Lease|null} holder  the window syncing it , or null when idle
 * @property {Lease[]} also       test copies getting their one-time sync of it now (guests, TEST_COPIES_ROJO_SYNC); never a
 *   second holder: a project syncs to one window (ROJO_CONNECT_EXCLUSIVE)
 */

/** The links a lease may record (rojo.links.allowed's items). */
const LINKS = new Set(['thisPC', 'appTunnel', 'tailscale', 'lan']);
/** A link a saved lease may still name by its old name (ROJO_LINKS_RENAMED), as its new name. @param {*} link */
const linkNow = (link) => (typeof link === 'string' && Object.hasOwn(ROJO_LINKS_RENAMED, link) ? ROJO_LINKS_RENAMED[/** @type {keyof typeof ROJO_LINKS_RENAMED} */ (link)] : link);

/** 'Hollow Game (win:1a2b)', or the id alone. @param {{studioId: string, label?: string}} l */
const windowName = (l) => (l.label ? `${l.label} (${l.studioId})` : l.studioId);

export class RojoLeases {
  /**
   * @param {{rules: Registry, machineDown?: (machine: string) => boolean}} o  machineDown: whether a machine's link is
   *   down now (ROJO_CONNECT_KEEP_WHILE_MACHINE_DOWN); the Rojo feature's sync sets it
   */
  constructor({ rules, machineDown = () => false }) {
    this.rules = rules;
    this.machineDown = machineDown;
    /** @type {Map<string, Lease[]>} project → leases, oldest first */
    this.leases = new Map();
    /** @type {Map<string, Lease[]>} project → test copies syncing it once now (TEST_COPIES_ROJO_SYNC); never saved */
    this.guests = new Map();
  }

  /**
   * A test copy starts its one-time sync of a project (TEST_COPIES_ROJO_SYNC). The holder is untouched.
   * @param {string} project @param {StudioRef} studio @param {{now?: number, link?: RojoLink}} [o] @returns {Lease}
   */
  addGuest(project, studio, { now = Date.now(), link = 'thisPC' } = {}) {
    if (!LINKS.has(link)) throw new Error(`unknown Rojo link '${link}'`);
    this.removeGuest(project, studio.id);
    /** @type {Lease} */
    const guest = { project, studioId: studio.id, machine: studio.machine, ...(studio.label ? { label: studio.label } : {}), since: now, by: 'testCopy', goneAt: null, link, guest: true };
    this.guests.set(project, [...(this.guests.get(project) ?? []), guest]);
    return { ...guest };
  }

  /** The copy's one-time sync is over. @param {string} project @param {string} studioId @returns {boolean} whether it was one */
  removeGuest(project, studioId) {
    const list = this.guests.get(project) ?? [];
    const rest = list.filter((g) => g.studioId !== studioId);
    if (rest.length === list.length) return false;
    if (rest.length) this.guests.set(project, rest);
    else this.guests.delete(project);
    return true;
  }

  /** The project a window is syncing once as a test copy, or null. @param {string} studioId @returns {string|null} */
  guestOf(studioId) {
    for (const [project, list] of this.guests) if (list.some((g) => g.studioId === studioId)) return project;
    return null;
  }

  /** The test copies syncing a project once now. @param {string} project @returns {Lease[]} */
  guestsOf(project) {
    return (this.guests.get(project) ?? []).map((g) => ({ ...g }));
  }

  /**
   * A Studio window asks to sync a project. Returns the Decision; its
   * detail.outcome says what happened, and action 'refuse' means the window
   * may not sync (throw new RuleRefusal(decision)). Granting a window a
   * project drops its other projects when ROJO_CONNECT_ONE_PER_STUDIO is on.
   * @param {string} project
   * @param {StudioRef} studio
   * @param {{takeover?: boolean, by?: string, now?: number, link?: RojoLink}} [o]  link: how the project reaches this window (default thisPC)
   * @returns {Decision}
   */
  acquire(project, studio, { takeover = false, by = 'agent', now = Date.now(), link = 'thisPC' } = {}) {
    this.sweep(now);
    const leases = this.leases.get(project) ?? [];
    const here = { project, studio: windowName({ studioId: studio.id, label: studio.label }), studioId: studio.id, machine: studio.machine };
    const mine = leases.find((l) => l.studioId === studio.id);
    if (mine) {
      mine.goneAt = null;
      mine.link = link;
      if (studio.label) mine.label = studio.label;
      return this.#decide({ constant: 'rojo.ROJO_CONNECT_EXCLUSIVE', action: 'approve', machine: studio.machine, studio: studio.id, summary: `Rojo project '${project}' already syncs to ${here.studio} on '${studio.machine}'`, detail: { ...here, outcome: 'already' } }, true);
    }

    // One window per project, always (ROJO_CONNECT_EXCLUSIVE).
    const holder = leases[0];
    if (!holder) {
      const released = this.#grant(project, studio, by, now, link);
      return this.#decide({ constant: 'rojo.ROJO_CONNECT_EXCLUSIVE', action: 'approve', machine: studio.machine, studio: studio.id, summary: `Rojo project '${project}' now syncs to ${here.studio} on '${studio.machine}'`, detail: { ...here, outcome: 'granted', released, sharedWith: [] } }, true);
    }

    const held = { holder: windowName(holder), holderId: holder.studioId, holderMachine: holder.machine, since: new Date(holder.since).toISOString(), holderGone: holder.goneAt !== null };
    // Taken over only when the request asks (ROJO_CONNECT_TAKEOVER: 'onRequest').
    if (takeover) {
      leases.splice(0, leases.length); // exclusive: the holder is the only lease
      const released = this.#grant(project, studio, by, now, link);
      return this.#decide({
        constant: 'rojo.ROJO_CONNECT_TAKEOVER', action: 'other', machine: studio.machine, studio: studio.id,
        summary: `Rojo project '${project}' moved from ${held.holder} on '${holder.machine}' to ${here.studio} on '${studio.machine}' (takeover asked for)`,
        agentText: ROJO_CONNECT_TAKEOVER_NOTICE,
        detail: { ...here, outcome: 'takenOver', released, previous: held.holder, previousId: holder.studioId, previousMachine: holder.machine, previousBy: holder.by },
      });
    }
    // Refused: the text offers takeover: true.
    return this.#decide({
      constant: 'rojo.ROJO_CONNECT_EXCLUSIVE', action: 'refuse', machine: studio.machine, studio: studio.id,
      summary: `Refused Rojo sync of '${project}' to ${here.studio} on '${studio.machine}': ${held.holder} on '${holder.machine}' holds it`,
      detail: { ...here, ...held, outcome: 'refused', takeoverAsked: false },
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
   * it: the first call starts the clock, and once ROJO_CONNECT_RELEASE_AFTER_GONE_MS
   * (for the window's machine) has passed, its projects are freed. The clock
   * does not run while the window's machine is down (ROJO_CONNECT_KEEP_WHILE_MACHINE_DOWN).
   * @param {string} studioId @param {number} [now] @returns {Decision[]} one per project freed
   */
  onStudioGone(studioId, now = Date.now()) {
    for (const l of this.#leasesOf(studioId)) if (!this.#machineDown(l)) l.goneAt ??= now;
    return this.sweep(now);
  }

  /** The window is listed again: it keeps its projects. @param {string} studioId */
  onStudioSeen(studioId) {
    for (const l of this.#leasesOf(studioId)) l.goneAt = null;
  }

  /**
   * Starts the clock of every lease whose window is not listed while its machine is up: a machine back from being down
   * whose window closed meanwhile (its window left the list while nothing could tell). A listed window, or one on a
   * machine still down, is left as it is.
   * @param {(studioId: string) => boolean} isListed @param {number} [now]
   */
  noteUnlisted(isListed, now = Date.now()) {
    for (const leases of this.leases.values()) for (const l of leases) if (l.goneAt === null && !this.#machineDown(l) && !isListed(l.studioId)) l.goneAt = now;
  }

  /** ROJO_CONNECT_KEEP_WHILE_MACHINE_DOWN: the lease's machine is down now. @param {Lease} l */
  #machineDown(l) {
    if (!ROJO_CONNECT_KEEP_WHILE_MACHINE_DOWN) return false;
    try { return this.machineDown(l.machine) === true; } catch { return false; }
  }

  /**
   * Frees every project whose window has been gone for its machine's
   * ROJO_CONNECT_RELEASE_AFTER_GONE_MS while that machine was up. acquire()
   * sweeps first, so an expired holder never blocks a new window. A lease whose
   * machine is down keeps its project, its clock back at zero
   * (ROJO_CONNECT_KEEP_WHILE_MACHINE_DOWN): it starts again once the machine is
   * back and the window is still not listed (noteUnlisted).
   * @param {number} [now] @returns {Decision[]}
   */
  sweep(now = Date.now()) {
    /** @type {Decision[]} */
    const freed = [];
    for (const leases of [...this.leases.values()]) {
      for (const l of [...leases]) {
        if (l.goneAt === null) continue;
        if (this.#machineDown(l)) { l.goneAt = null; continue; }
        if (now - l.goneAt < ROJO_CONNECT_RELEASE_AFTER_GONE_MS) continue;
        this.release(l.project, l.studioId);
        freed.push(this.#decide({
          constant: 'rojo.ROJO_CONNECT_RELEASE_AFTER_GONE_MS', action: 'other', machine: l.machine, studio: l.studioId,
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
    const ids = [...new Set([...projects, ...this.leases.keys(), ...this.guests.keys()])];
    return ids.map((project) => {
      const [holder = null, ...more] = (this.leases.get(project) ?? []).map((l) => ({ ...l }));
      return { project, holder, also: [...more, ...this.guestsOf(project)] };
    });
  }

  /**
   * Every lease, as kept across a restart (goneAt left out: see restore).
   * @returns {SavedLease[]}
   */
  save() {
    return [...this.leases.values()].flat().map((l) => ({
      project: l.project, studioId: l.studioId, machine: l.machine, ...(l.label ? { label: l.label } : {}), since: l.since, by: l.by, link: l.link,
    }));
  }

  /**
   * Puts back leases kept from before a restart. A lease whose window is not
   * listed now starts its ROJO_CONNECT_RELEASE_AFTER_GONE_MS clock at `now`
   * (the restart), never at when it was saved; a listed one is held as usual.
   * Entries that are not leases, or that would break one window per project,
   * are skipped. Leases already held win over kept ones.
   * @param {*} saved @param {{now: number, isListed: (studioId: string) => boolean}} o
   * @returns {{restored: SavedLease[], skipped: number}}
   */
  restore(saved, { now, isListed }) {
    /** @type {SavedLease[]} */
    const restored = [];
    let skipped = 0;
    for (const e of Array.isArray(saved) ? saved : []) {
      const ok = e && typeof e.project === 'string' && e.project && typeof e.studioId === 'string' && e.studioId.includes(':')
        && typeof e.machine === 'string' && Number.isFinite(e.since);
      if (!ok || this.leases.get(e.project)?.length) { skipped += 1; continue; }
      if (ROJO_CONNECT_ONE_PER_STUDIO && this.#leasesOf(e.studioId).length) { skipped += 1; continue; }
      /** @type {Lease} */
      const lease = {
        project: e.project, studioId: e.studioId, machine: e.machine, ...(typeof e.label === 'string' && e.label ? { label: e.label } : {}),
        since: e.since, by: typeof e.by === 'string' ? e.by : 'agent', link: LINKS.has(linkNow(e.link)) ? linkNow(e.link) : 'thisPC',
        goneAt: isListed(e.studioId) ? null : now,
      };
      this.leases.set(e.project, [lease]);
      restored.push({ project: lease.project, studioId: lease.studioId, machine: lease.machine, ...(lease.label ? { label: lease.label } : {}), since: lease.since, by: lease.by, link: lease.link });
    }
    return { restored, skipped };
  }

  /** @param {string} project @param {StudioRef} studio @param {string} by @param {number} now @param {RojoLink} link @returns {string[]} projects the window dropped */
  #grant(project, studio, by, now, link) {
    /** @type {string[]} */
    const released = [];
    if (ROJO_CONNECT_ONE_PER_STUDIO) {
      for (const l of this.#leasesOf(studio.id)) if (l.project !== project && this.release(l.project, studio.id)) released.push(l.project);
    }
    const leases = this.leases.get(project) ?? [];
    leases.push({ project, studioId: studio.id, machine: studio.machine, ...(studio.label ? { label: studio.label } : {}), since: now, by, goneAt: null, link });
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
