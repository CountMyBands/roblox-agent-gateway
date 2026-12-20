// @ts-check
// A machine's Mode (machines.mode, the user 2026-12-19): what agents may open on it.
//   off        nothing: no test copy, no open_place
//   developer  agents' open_place; no test copy
//   playtest   agents' test copies and playtests; no open_place
//   both       either (the hub's default, so a one-PC install can develop and playtest)
// The user's own Open and Restart clicks are never held by a mode.
import { MACHINES_MODE_PLAYTESTS, MACHINES_MODE_OPEN_PLACE } from '../constants/machines.js';

/** @typedef {'off'|'developer'|'playtest'|'both'} MachineMode */

export const MODE_RULE = 'machines.mode';

/**
 * A machine's Mode. @param {{get: (id: string, ctx?: *) => *}} rules @param {string} machine @returns {MachineMode}
 */
export function machineMode(rules, machine) {
  return rules.get(MODE_RULE, { machine });
}

/** Whether agents' test copies and playtests go to this machine (Playtest or Both). @param {{get: (id: string, ctx?: *) => *}} rules @param {string} machine */
export function playtestsHere(rules, machine) {
  return MACHINES_MODE_PLAYTESTS.includes(machineMode(rules, machine));
}

/** Whether agents' open_place may open a Studio on this machine (Developer or Both). @param {{get: (id: string, ctx?: *) => *}} rules @param {string} machine */
export function openPlaceHere(rules, machine) {
  return MACHINES_MODE_OPEN_PLACE.includes(machineMode(rules, machine));
}
