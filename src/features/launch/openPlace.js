// @ts-check
// An agent's open_place. Naming a machine is the exception: without one, a place that is open or opening somewhere is
// that one, else it opens on a machine nobody is using (freeMachine.js). While none is free the call waits, and then says
// so; it never turns to a PC someone is using. A file on the hub is sent to the machine that was picked.
// The user 2027-01-01: "they should just find a open machine to use".
import path from 'node:path';
import { refusalFault } from '../../core/fault.js';
import { errorText, fill } from '../../core/text.js';
import { baseName } from '../../machines/placeHost.js';
import { hashFile } from '../../machines/hosts/common.js';
import { pickPlaceMachines } from './freeMachine.js';
import {
  STUDIO_LAUNCH_FREE_MACHINE_POLL_MS, STUDIO_LAUNCH_MAX_WAIT_MS, STUDIO_LAUNCH_NO_FREE_MACHINE_TEXT, STUDIO_LAUNCH_NO_MACHINE_ALLOWS_TEXT,
  STUDIO_LAUNCH_SENT_FILE_TEXT, STUDIO_LAUNCH_SENT_PREFIX, STUDIO_LAUNCH_WAIT_MS,
} from '../../constants/launches.js';

const SECOND = 1000;
const CLOSED = 'studio.launch.placesAgentsCantOpen';
/** The stand-in for a machine while the arguments are only checked. */
const ANY = '-';
const NOT_THERE = { there: false, failedLately: false };

/** The name a hub file has on the machine it is sent to: the same file with the same content is the same name. @param {string} file @param {string} sha256 */
export function sentName(file, sha256) {
  const ext = path.extname(file).toLowerCase();
  const slug = baseName(file).slice(0, -ext.length).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).toLowerCase() || 'place'; // not-a-rule: enough of a name to know it by
  return `${STUDIO_LAUNCH_SENT_PREFIX}${slug}-${sha256.slice(0, 12)}${ext}`; // not-a-rule: enough of the hash to tell two versions apart
}

/**
 * @typedef {Omit<import('./freeMachine.js').PlaceMachine, 'id'|'coming'|'failedLately'>} MachineNow
 * @param {{
 *   rules: import('../../rules/registry.js').Registry, activity: import('../../core/activity.js').Activity, router: *,
 *   launcher: import('./launcher.js').Launcher, hostFor: (machine: string) => import('../../machines/placeHost.js').Reach|import('../../machines/placeHost.js').NoReach,
 *   machineNow: (machine: string) => MachineNow, now: () => number, sleep: (ms: number, signal?: AbortSignal) => Promise<void>,
 * }} o  machineNow: what is known of a machine: who uses it and how much room it has
 */
export function createOpenPlace({ rules, activity, router, launcher, hostFor, machineNow, now, sleep }) {
  /** Places picked for a machine and not launched yet, so that two calls at once don't take the same room. @type {Map<string, number>} */
  const coming = new Map();
  /** @param {string} machine @param {number} by */
  const count = (machine, by) => { coming.set(machine, Math.max(0, (coming.get(machine) ?? 0) + by)); };

  /** @param {import('../../rules/decision.js').DecisionInit} init @param {string} status */
  function say(init, status = 'refused') {
    const d = activity.decide(init);
    return { ok: false, status, message: d.forAgent(), fault: refusalFault(d, d.forAgent()) };
  }
  const invalid = (/** @type {string} */ problem) => say({ constant: 'launches.STUDIO_LAUNCH_VALIDATE_ARGS', action: 'refuse', summary: `Refused open_place: ${problem}`, detail: { problem } });

  /**
   * @param {Record<string, *>} args @param {{session?: string, signal?: AbortSignal, progress?: (text: string) => void}} [callCtx]
   * @returns {Promise<Record<string, *> & {ok: boolean, status: string}>}
   */
  return async function openPlace(args, callCtx = {}) {
    const { user_asked: asked, ...rest } = args;
    const hub = router.hub();
    const via = router.clients?.deviceOf?.(callCtx.session) ?? null;
    const home = via ?? hub;
    if (String(args.machine ?? '').trim()) return launcher.open({ ...rest, ...(asked ? { user_asked: asked } : {}) }, { home });

    const checked = await launcher.look({ ...rest, machine: ANY });
    if ('error' in checked) return invalid(checked.error);
    const file = typeof args.file === 'string' && args.file.trim() ? path.normalize(args.file.trim()) : null;
    const what = file ? `'${baseName(file)}'` : `place ${args.place_id}`;
    // An agent on a paired PC names a file of that PC, and only there can it open.
    if (file && via) return launcher.open({ ...rest, machine: via }, { home });
    // A place closed to agents on any machine opens nowhere by itself: a machine has to be named.
    if (!file) {
      const closed = router.enabled().find((/** @type {{id: string}} */ b) => rules.get(CLOSED, { machine: b.id }).includes(String(args.place_id)));
      if (closed) return say({ rule: CLOSED, action: 'refuse', machine: closed.id, summary: `Refused to open ${what}: it is on '${closed.id}' machine's Places agents can't open list`, detail: { place: args.place_id, machine: closed.id, label: closed.label || closed.id } });
    }
    /** @type {string|null} */
    let sha256 = null;
    if (file) {
      try { sha256 = await hashFile(file); } catch (e) { return invalid(`There is no file at '${file}' on '${hub}' that can be read (${errorText(e)}). Check the path with the user.`); }
    }
    /** The same place as it is asked for on one machine; null: a file that was never sent there. @param {string} machine */
    const on = (machine) => {
      if (!file || !sha256 || machine === hub) return { ...rest, machine };
      const sent = launcher.fileNamed(machine, sentName(file, sha256));
      return sent ? { ...rest, machine, file: sent } : null;
    };
    const note = (/** @type {*} */ opened) => (file && opened.machine !== hub && opened.ok ? { ...opened, note: fill(STUDIO_LAUNCH_SENT_FILE_TEXT, { file, machine: opened.machine }) } : opened);

    const requested = Number(args.wait_seconds);
    const waitMs = args.wait_seconds != null && Number.isFinite(requested) ? Math.min(Math.max(0, requested * SECOND), STUDIO_LAUNCH_MAX_WAIT_MS) : STUDIO_LAUNCH_WAIT_MS;
    const deadline = now() + waitMs;
    const left = () => Math.max(0, deadline - now()) / SECOND;

    for (let first = true; ; first = false) {
      const enabled = /** @type {{id: string, state: string}[]} */ (router.enabled());
      const looked = new Map(await Promise.all(enabled.filter((b) => b.state === 'connected').map(async (b) => {
        const to = on(b.id);
        const l = to ? await launcher.look(to).catch(() => null) : null;
        return /** @type {[string, {there: boolean, failedLately: boolean}]} */ ([b.id, l && 'there' in l ? l : NOT_THERE]);
      })));
      // Open somewhere already, the hub first: that window, wherever it is. Nothing new opens.
      const there = [hub, ...enabled.map((b) => b.id)].find((id) => id && looked.get(id)?.there);
      if (there) return note(await launcher.open({ ...on(there), wait_seconds: left() }, { home }));

      const machines = enabled.map((b) => {
        const known = machineNow(b.id);
        const places = launcher.agentPlacesOn(b.id);
        const more = coming.get(b.id) ?? 0;
        return { id: b.id, ...known, taken: known.taken + places.open + more, coming: places.loading + more, failedLately: looked.get(b.id)?.failedLately === true };
      });
      const pick = pickPlaceMachines({ rules, machines, home });
      if (!pick.allowed.length) return say({ rule: 'studio.launch.agentsMayOpen', action: 'refuse', summary: `Refused to open ${what}: no machine takes agents' places`, agentText: STUDIO_LAUNCH_NO_MACHINE_ALLOWS_TEXT });
      const [machine] = pick.candidates;
      if (machine) {
        // Counted until its launch is on record (launcher.agentPlacesOn).
        count(machine, 1);
        let counted = true;
        const launched = () => { if (counted) { counted = false; count(machine, -1); } };
        try {
          activity.event({ type: 'open-place', machine, message: `${what} goes to '${machine}', which nobody is using${pick.why ? ` (${pick.why})` : ''}` });
          const sent = file && sha256 && machine !== hub ? { file: await send(machine, file, sha256) } : {};
          return note(await launcher.open({ ...rest, machine, ...sent, wait_seconds: left() }, { home, onLaunched: launched }));
        } catch (e) {
          return { ok: false, status: 'failed', machine, message: `Could not send ${what} to '${machine}': ${errorText(e)}. Nothing was opened.`, fault: 'gateway' };
        } finally { launched(); }
      }
      if (first) activity.decide({ rule: 'studio.launch.agentsMayOpen', action: 'hold', summary: `Holding ${what} until a machine is free: ${pick.why}`, detail: { why: pick.why, label: 'No machine' }, agentText: STUDIO_LAUNCH_NO_FREE_MACHINE_TEXT });
      if (left() <= 0 || callCtx.signal?.aborted) {
        return say({ rule: 'studio.launch.agentsMayOpen', action: 'refuse', summary: `Did not open ${what}: no machine is free (${pick.why})`, agentText: STUDIO_LAUNCH_NO_FREE_MACHINE_TEXT, detail: { why: pick.why, fault: 'gateway' } }, 'busy');
      }
      callCtx.progress?.(`Waiting for a free machine: ${pick.why}`);
      await sleep(Math.min(STUDIO_LAUNCH_FREE_MACHINE_POLL_MS, left() * SECOND), callCtx.signal);
    }
  };

  /** Puts a hub file on a machine, from what it kept of it when it has it, and answers its path there. @param {string} machine @param {string} file @param {string} sha256 */
  async function send(machine, file, sha256) {
    const reach = hostFor(machine);
    if ('problem' in reach) throw new Error(reach.problem.summary);
    return (await reach.host.writePlace(sentName(file, sha256), { file }, { keepAs: sha256 })).path;
  }
}
