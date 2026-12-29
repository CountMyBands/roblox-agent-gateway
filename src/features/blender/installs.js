// @ts-check
// The Install Blender button, the hub's end: which Blender and MCP add-on are newest, and an install started on a machine
// and followed to its end. The machine's end is devices/blenderInstall.js, which decides what is installed and from where.
import { errorText } from '../../core/text.js';
import { sleep as realSleep } from '../../core/sleep.js';
import { newestBlender, newestMcp } from '../../devices/blenderInstall.js';
import { BLENDER_FIND_EVERY_MS, BLENDER_INSTALL_METHODS, BLENDER_NEWEST_EVERY_MS, BLENDER_STATUS_POLL_MS } from '../../constants/blender.js';

const RESTARTED = 'its app restarted before Blender was in. Try again';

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
  /** @type {Map<string, InstallStatus>} each machine's install since the gateway started; one that worked is dropped */
  const installs = new Map();
  /** @type {Set<string>} machines followed now */
  const followed = new Set();
  let closing = false;
  const labelOf = (/** @type {string} */ machine) => router.backends.get(machine)?.label || machine;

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

  /** Follows a machine's install to its end. @param {string} machine */
  async function follow(machine) {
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
        if (s.state === 'failed') throw new Error(s.error ?? 'it did not say why');
        installs.set(machine, s);
        if (s.state === 'done') {
          activity.event({ type: 'blender', machine, message: `Blender ${s.version} is installed on ${labelOf(machine)}, with its MCP add-on` });
          break;
        }
        await sleep(pollMs);
      }
    } catch (e) {
      const error = errorText(e);
      installs.set(machine, { state: 'failed', step: null, percent: null, version: null, error });
      activity.event({ type: 'blender', machine, message: `Blender was not installed on ${labelOf(machine)}: ${error}` });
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
        install: s ? { state: s.state, step: s.step, percent: s.percent, error: s.error } : null,
      };
    },
    /** Starts an install on a machine. @param {string} machine @returns {Promise<{ok: true}|{ok: false, error: string}>} */
    async start(machine) {
      const no = jobs.isHub(machine) ? null : BLENDER_INSTALL_METHODS.map((m) => devices.offers(machine, m)).find((o) => !o.ok);
      if (no) return { ok: false, error: no.connected ? no.problem ?? 'Its app needs an update first.' : `${labelOf(machine)} is not connected.` };
      if (followed.has(machine)) return { ok: true };
      try { installs.set(machine, await jobs.ask(machine, 'blender.install', {})); } catch (e) { return { ok: false, error: errorText(e) }; }
      activity.event({ type: 'blender', machine, message: `Installing Blender on ${labelOf(machine)}` });
      void follow(machine);
      return { ok: true };
    },
    /** The installs under way, for an update that waits for them. @param {string} [machine] @returns {string[]} */
    running: (machine) => [...followed].filter((m) => !machine || m === machine).map((m) => `Blender being installed on ${m}`),
    stop() { closing = true; },
  };
}

/** @typedef {ReturnType<typeof createInstalls>} Installs */
