// @ts-check
// Where open_place opens when the agent names no machine. Pure: the machines and what is known of them come in; out come
// the ones that could take it now, best first, or why none can.
//
//   A machine takes agents' places when "Agents may open places here" (studio.launch.agentsMayOpen) is on for it and its
//   Mode is not Off. Of those: one that is connected, signed in, that nobody is using, and that has room (its test copies,
//   Blender jobs and agents' places together stay within testCopies.maxPerMachine, and enough memory is free).
//   The agent's own machine (the hub, or the paired PC it runs on) comes last, and there it does not matter that someone
//   is using it: that is whoever the agent works for, and they switched it on. So a one-PC install works too.
import { machineMode, openPlaceHere, playtestsHere } from '../../core/machineMode.js';
import { quoted } from '../../core/text.js';
import { STUDIO_LAUNCH_PLACE_NEEDS_BYTES } from '../../constants/launches.js';

/**
 * @typedef {object} PlaceMachine
 * @property {string} id
 * @property {boolean} connected
 * @property {string|null} [away]          why nothing new goes there for now (its app updates, its Studio link restarts), or null
 * @property {boolean} [signedOut]
 * @property {boolean} person              someone is at it, or it has not said lately
 * @property {boolean} [overloaded]
 * @property {boolean} [busyCard]          its graphics card is busy
 * @property {number|null} freeBytes       memory free there, null when it has not said
 * @property {number} taken                slots in use: test copies, Blender jobs, agents' places, and those on their way
 * @property {number} [coming]             places on their way there, whose memory is not in use yet
 * @property {boolean} [failedLately]      this place was opened there and never connected, a short while ago
 *
 * @typedef {{candidates: string[], why: string, allowed: string[]}} PlacePick
 *   why: the reason of each machine that can't take it now; allowed: the machines that may take places at all
 */

const GB = 1024 ** 3; // not-a-rule: bytes per GB

/**
 * @param {{rules: import('../../rules/registry.js').Registry, machines: PlaceMachine[], home: string|null}} o
 *   machines: the enabled ones; home: the machine the agent runs on
 * @returns {PlacePick}
 */
export function pickPlaceMachines({ rules, machines, home }) {
  const toolOff = (/** @type {string} */ machine) => rules.get('tools.disabled', { machine }).includes('open_place');
  const pool = machines.filter((m) => openPlaceHere(rules, m.id) && !toolOff(m.id));
  /** Why a machine can't take a place now, or null. @param {PlaceMachine} m */
  const no = (m) => {
    if (!m.connected) return 'not connected';
    if (m.away) return m.away;
    if (m.signedOut) return 'signed out of Studio';
    if (m.failedLately) return 'this place did not open there a moment ago';
    if (m.id === home) return null;
    if (m.person) return 'someone is using it';
    if (m.overloaded) return 'overloaded';
    const limit = rules.get('testCopies.maxPerMachine', { machine: m.id });
    if (limit !== null && m.taken >= limit) return `${m.taken} of ${limit} in use`;
    const free = m.freeBytes === null ? null : m.freeBytes - (m.coming ?? 0) * STUDIO_LAUNCH_PLACE_NEEDS_BYTES;
    if (free !== null && free < STUDIO_LAUNCH_PLACE_NEEDS_BYTES) return `only ${Math.max(0, Math.floor(free / GB))} GB of memory free`;
    return null;
  };
  const looked = pool.map((m) => ({ m, why: no(m) }));
  const last = (/** @type {PlaceMachine} */ m) => (m.id === home ? 1 : 0);
  const forTests = (/** @type {PlaceMachine} */ m) => (playtestsHere(rules, m.id) ? 0 : 1);
  const ok = looked.filter((x) => !x.why).map((x) => x.m)
    .sort((a, b) => last(a) - last(b) || forTests(a) - forTests(b) || Number(a.busyCard === true) - Number(b.busyCard === true) || a.taken - b.taken || (b.freeBytes ?? 0) - (a.freeBytes ?? 0));
  return { candidates: ok.map((m) => m.id), why: looked.filter((x) => x.why).map((x) => `${quoted(x.m.id)}: ${x.why}`).join('; '), allowed: pool.map((m) => m.id) };
}

/** Whether agents may open places there at all, in words for a refusal. @param {import('../../rules/registry.js').Registry} rules @param {string} machine */
export const placesOff = (rules, machine) => (machineMode(rules, machine) === 'off' ? 'mode' : openPlaceHere(rules, machine) ? null : 'switch');
