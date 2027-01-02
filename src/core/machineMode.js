// @ts-check
// What agents may open on a machine: its Mode (machines.mode, the user 2026-12-19) says whether playtests go there, and
// "Agents may open places here" (studio.launch.agentsMayOpen, the user 2027-01-01) whether open_place may open there.
//   off        nothing: no test copy, no open_place
//   developer  no test copy
//   playtest   agents' test copies and playtests
//   both       the same as playtest (the hub's default)
// The user's own Open and Restart clicks are never held by a mode.
import { MACHINES_MODE_PLAYTESTS } from '../constants/machines.js';

/** @typedef {'off'|'developer'|'playtest'|'both'} MachineMode */

export const MODE_RULE = 'machines.mode';

/**
 * A machine's Mode. @param {{get: (id: string, ctx?: *) => *}} rules @param {string} machine @returns {MachineMode}
 */
export function machineMode(rules, machine) {
  return rules.get(MODE_RULE, { machine });
}

/** Whether agents' test copies and playtests go to this machine (Playtests or Both). @param {{get: (id: string, ctx?: *) => *}} rules @param {string} machine */
export function playtestsHere(rules, machine) {
  return MACHINES_MODE_PLAYTESTS.includes(machineMode(rules, machine));
}

/** Whether agents' open_place may open a Studio on this machine (studio.launch.agentsMayOpen on, and its Mode not Off). @param {{get: (id: string, ctx?: *) => *}} rules @param {string} machine */
export function openPlaceHere(rules, machine) {
  return machineMode(rules, machine) !== 'off' && rules.get('studio.launch.agentsMayOpen', { machine }) === true;
}
