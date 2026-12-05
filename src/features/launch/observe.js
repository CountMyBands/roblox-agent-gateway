// @ts-check
// Observe mode (GATEWAY_MODE, held by the router as router.mode): while v3
// runs beside v2, nothing in it may launch a Studio, end one, or write or
// delete a place file on a machine. v2's test copies live in the same folders
// and v3's sweeps would close them and delete their files.
//
// One guard, shared by the launch and test-copies features:
//   - every PlaceHost the launch feature hands out (its hostFor, which
//     open_place, close_studio, open_test_copy and the sweeps all use) has
//     launch, stopStudio and writePlace refused here, so a path added later
//     can't forget the check;
//   - the callers check first too (blocked()), so they answer cleanly instead
//     of failing halfway, and the sweeps' timers are not started at all.
// Each kind of skipped action is recorded once per run as a Decision naming
// tools.GATEWAY_MODE; later skips of the same kind still answer with that
// reason but are not recorded again (the sweep would otherwise log every minute).
import { Decision, RuleRefusal } from '../../rules/decision.js';
import { GATEWAY_MODE } from '../../constants/tools.js';

/**
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('../../machines/placeHost.js').PlaceHost} PlaceHost
 * @typedef {import('../../machines/placeHost.js').Reach} Reach
 * @typedef {import('../../machines/placeHost.js').NoReach} NoReach
 * @typedef {(machine: string, o?: {launch?: boolean}) => Reach|NoReach} HostFor
 *
 * @typedef {object} Skipped  what observe mode stopped
 * @property {string} summary        for Activity, e.g. "Did not close test copy agent:1: observe mode"
 * @property {string} [machine]
 * @property {string} [studio]
 * @property {string} [agentText]    what an agent is told (default: the summary)
 * @property {Record<string, *>} [detail]
 */

/** The PlaceHost methods that change a machine: start or end a Studio, write (and purge) place files. */
const CHANGES = /** @type {const} */ ({ launch: 'launch a Studio', stopStudio: 'end a Studio process', writePlace: 'write a place file' });

/**
 * @param {{router: {mode?: string}|null|undefined, activity: Activity}} o
 *   router.mode is read at every check, so a run whose mode changes is followed at once; a router without one is in GATEWAY_MODE
 */
export function createModeGuard({ router, activity }) {
  /** @type {Set<string>} kinds already recorded this run */
  const noted = new Set();
  /** @type {WeakMap<PlaceHost, PlaceHost>} */
  const wrapped = new WeakMap();

  /** The gateway may act on machines (launch, close, delete). */
  const full = () => (router?.mode ?? GATEWAY_MODE) === 'full';

  /**
   * null in full mode. Otherwise the Decision that stops the action: recorded
   * in Activity the first time for its kind, only made (not recorded) after.
   * @param {string} kind  e.g. 'sweep', 'launch', 'close', 'host.stopStudio'
   * @param {Skipped} what
   * @returns {Decision|null}
   */
  function blocked(kind, what) {
    if (full()) return null;
    const init = /** @type {import('../../rules/decision.js').DecisionInit} */ ({
      constant: 'tools.GATEWAY_MODE', action: 'skip', ...what,
      agentText: `${what.agentText ?? what.summary}. This gateway is in observe mode: it watches only, and never launches, closes or deletes anything on a machine.`,
      detail: { kind, mode: router?.mode ?? GATEWAY_MODE, ...what.detail },
    });
    if (noted.has(kind)) return new Decision(activity.rules, init);
    noted.add(kind);
    return activity.decide(init);
  }

  /**
   * The host with launch, stopStudio and writePlace refused (RuleRefusal) while not in full mode.
   * @param {PlaceHost} host @param {string} machine
   * @returns {PlaceHost}
   */
  function guardHost(host, machine) {
    const known = wrapped.get(host);
    if (known) return known;
    // A Proxy, not a copy: hosts may be class instances with private fields,
    // so every method runs with the host itself as `this`.
    const guarded = /** @type {PlaceHost} */ (new Proxy(host, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target);
        if (typeof value !== 'function') return value;
        const what = typeof prop === 'string' && Object.hasOwn(CHANGES, prop) ? CHANGES[/** @type {keyof typeof CHANGES} */ (prop)] : null;
        if (!what) return value.bind(target);
        return (/** @type {*[]} */ ...args) => {
          const d = blocked(`host.${String(prop)}`, { machine, summary: `Did not ${what} on '${machine}': observe mode`, detail: { method: String(prop) } });
          if (d) return Promise.reject(new RuleRefusal(d));
          return value.apply(target, args);
        };
      },
    }));
    wrapped.set(host, guarded);
    return guarded;
  }

  /** A hostFor whose hosts are guarded. @param {HostFor} hostFor @returns {HostFor} */
  function guardHostFor(hostFor) {
    return (machine, o) => {
      const reach = hostFor(machine, o);
      return 'host' in reach ? { ...reach, host: guardHost(reach.host, machine) } : reach;
    };
  }

  return { full, blocked, guardHost, guardHostFor };
}

/** @typedef {ReturnType<typeof createModeGuard>} ModeGuard */
