// @ts-check
// The Install Blender and Remove old versions buttons, the hub's end: which Blender and MCP add-on are newest, and an
// install or a removal started on a machine and followed to its end. The machine's end is devices/blenderInstall.js, which
// decides what is installed and from where, and what goes and how.
import { errorText } from '../../core/text.js';
import { sleep as realSleep } from '../../core/sleep.js';
import { newestBlender, newestMcp } from '../../devices/blenderInstall.js';
import { BLENDER_FIND_EVERY_MS, BLENDER_INSTALL_METHODS, BLENDER_NEWEST_EVERY_MS, BLENDER_REMOVE_METHODS, BLENDER_STATUS_POLL_MS } from '../../constants/blender.js';

const RESTARTED = 'its app restarted before it was done. Try again';

/** @typedef {import('../../devices/blenderInstall.js').InstallStatus} InstallStatus */

/**
 * @param {{
 *   activity: import('../../core/activity.js').Activity, router: *, jobs: Pick<import('./jobs.js').Jobs, 'ask'|'isHub'|'saidOn'|'lastSaidOn'|'findOn'|'passing'>,
 *   devices: Pick<import('../../machines/deviceLink.js').DeviceLink, 'offers'>, get?: typeof fetch, now?: () => number, sleep?: (ms: number) => Promise<void>, pollMs?: number,
 * }} o  get: the network (tests pass a fake)
 */
export function createInstalls({ activity, router, jobs, devices, get = fetch, now = Date.now, sleep = realSleep, pollMs = BLENDER_STATUS_POLL_MS }) {
  /** @type {{blender: string, mcp: string}|null} */
  let newest = null;
  let lookAgainAt = 0;
  /** @type {Map<string, Pick<InstallStatus, 'state'|'kind'|'step'|'percent'|'error'>>} each machine's install or removal since the gateway started; one that worked is dropped */
  const installs = new Map();
  /** @type {Set<string>} machines followed now */
  const followed = new Set();
  let closing = false;
  const labelOf = (/** @type {string} */ machine) => router.backends.get(machine)?.label || machine;

  /** Why a machine's app can't do it, or null. @param {string} machine @param {readonly string[]} methods */
  function refusal(machine, methods) {
    const no = jobs.isHub(machine) ? null : methods.map((m) => devices.offers(machine, m)).find((o) => !o.ok);
    return no ? (no.connected ? no.problem ?? 'Its app needs an update first.' : `${labelOf(machine)} is not connected.`) : null;
  }

  /** Looks up what is newest, when that is due. One that can't be reached is asked again soon, and says nothing meanwhile. */
  async function lookUp() {
    if (now() < lookAgainAt) return;
    lookAgainAt = now() + BLENDER_FIND_EVERY_MS;
    try {
      const [blender, mcp] = await Promise.all([newestBlender(get), newestMcp(get)]);
      newest = { blender: blender.version, mcp: mcp.version };
      lookAgainAt = now() + BLENDER_NEWEST_EVERY_MS;
    } catch { /* no internet now */ }
  }

  /** Follows a machine's install or removal to its end. @param {string} machine @param {InstallStatus['kind']} [kind] */
  async function follow(machine, kind = 'install') {
    if (followed.has(machine)) return;
    followed.add(machine);
    try {
      while (!closing) {
        /** @type {InstallStatus} */
        let s;
        try { s = await jobs.ask(machine, 'blender.installStatus', {}); } catch (e) {
          // Its link dropped: the install goes on there.
          if (!jobs.passing(e)) throw e;
          await sleep(pollMs);
          continue;
        }
        if (s.state === 'idle') throw new Error(RESTARTED);
        // An app from before Remove old versions only installs.
        kind = s.kind ?? 'install';
        if (s.state === 'failed') throw new Error(s.error ?? 'it did not say why');
        installs.set(machine, s);
        if (s.state === 'done') {
          activity.event({ type: 'blender', machine, message: kind === 'remove' ? (s.removed.length ? `Removed Blender ${s.removed.join(', ')} from ${labelOf(machine)}; ${s.version} stays` : `${labelOf(machine)} has no old Blender`) : `Blender ${s.version} is installed on ${labelOf(machine)}, with its MCP add-on` });
          break;
        }
        await sleep(pollMs);
      }
    } catch (e) {
      const error = errorText(e);
      installs.set(machine, { state: 'failed', kind, step: null, percent: null, error });
      activity.event({ type: 'blender', machine, message: `${kind === 'remove' ? 'Not every old Blender was removed from' : 'Blender was not installed on'} ${labelOf(machine)}: ${error}` });
    } finally {
      await jobs.findOn(machine);
      if (installs.get(machine)?.state === 'done') installs.delete(machine);
      followed.delete(machine);
    }
  }

  return {
    /** With every look at the machines: what is newest, and an install the gateway lost sight of when it restarted. */
    async look() {
      await lookUp();
      for (const b of router.enabled()) if (jobs.saidOn(b.id)?.install?.state === 'running' && !followed.has(b.id)) void follow(b.id);
    },
    /** What Devices says and offers of a machine's Blender, beside its versions. @param {string} machine */
    of(machine) {
      const said = jobs.lastSaidOn(machine);
      const s = installs.get(machine);
      return {
        mcp: said?.mcp ?? null, newest, canInstall: said?.canInstall === true,
        // Old versions can go: it has more than one, and its app knows how.
        canRemove: new Set(said?.versions ?? []).size > 1 && !refusal(machine, BLENDER_REMOVE_METHODS),
        install: s ? { state: s.state, kind: s.kind ?? 'install', step: s.step, percent: s.percent, error: s.error } : null,
      };
    },
    /** Installs the newest Blender on a machine, or removes its old ones. @param {string} machine @param {InstallStatus['kind']} [kind] @returns {Promise<{ok: true}|{ok: false, error: string}>} */
    async start(machine, kind = 'install') {
      const no = refusal(machine, kind === 'remove' ? BLENDER_REMOVE_METHODS : BLENDER_INSTALL_METHODS);
      if (no) return { ok: false, error: no };
      if (followed.has(machine)) return { ok: true };
      try { installs.set(machine, await jobs.ask(machine, kind === 'remove' ? 'blender.removeOld' : 'blender.install', {})); } catch (e) { return { ok: false, error: errorText(e) }; }
      activity.event({ type: 'blender', machine, message: kind === 'remove' ? `Removing old Blenders from ${labelOf(machine)}` : `Installing Blender on ${labelOf(machine)}` });
      void follow(machine, kind);
      return { ok: true };
    },
    /** Those under way, for an update that waits for them. @param {string} [machine] @returns {string[]} */
    running: (machine) => [...followed].filter((m) => !machine || m === machine).map((m) => (installs.get(m)?.kind === 'remove' ? `old Blenders being removed from ${m}` : `Blender being installed on ${m}`)),
    stop() { closing = true; },
  };
}

/** @typedef {ReturnType<typeof createInstalls>} Installs */
