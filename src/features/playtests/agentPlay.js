// @ts-check
// Whether agents may start Play on a machine's Studios: the start_stop_play
// tool switch (tools.disabled, off everywhere or on that machine), and the
// refusal start_stop_play and wait_for_playtest both answer with when they may
// not, so nobody queues for a turn that could never be used. Pure: it only
// reads rules. The caller records the Decision.
// v2: server.js agentPlay() 2356-2358, playRefusal() 2365-2380 (v2 kept this as
// disabledTools 'start_stop_play' / '<machine>:start_stop_play', and so does v3:
// its own rule playtests.agentPlay was retired 2026-12-04, the user).
import { fill } from '../../core/text.js';
import {
  AGENT_TEXT_NOTES_AGENT_PLAY_OFF, AGENT_TEXT_REFUSALS_PLAY_DISABLED, AGENT_TEXT_REFUSALS_PLAY_DISABLED_FIX_EVERYWHERE,
  AGENT_TEXT_REFUSALS_PLAY_DISABLED_FIX_MACHINE,
} from '../../constants/agentText.js';
import {
  PLAYTESTS_AGENT_PLAY_SETTING_EVERYWHERE_TEXT, PLAYTESTS_AGENT_PLAY_SETTING_MACHINE_TEXT, PLAYTESTS_AGENT_PLAY_WHERE_EVERYWHERE_TEXT,
  PLAYTESTS_AGENT_PLAY_WHERE_MACHINE_TEXT, PLAYTESTS_ONLY_GATEWAY_WINDOWS, PLAYTESTS_ONLY_GATEWAY_WINDOWS_TEXT,
} from '../../constants/playtests.js';

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../rules/decision.js').DecisionInit} DecisionInit
 *
 * @typedef {object} PlayRefusal
 * @property {false} ok
 * @property {'refused'} status
 * @property {'play_disabled'} reason
 * @property {string} target_studio_id
 * @property {string} setting   the setting that turned Play off, for people
 * @property {string} error     the agent's sentence (filled in by refusalDecision)
 */

const RULE = 'tools.disabled';
const TOOL = 'start_stop_play';

/** start_stop_play is turned off for every machine. @param {Registry} rules */
const offEverywhere = (rules) => /** @type {string[]} */ (rules.get(RULE)).includes(TOOL);

/**
 * May agents start Play on this machine's Studios? Not when start_stop_play is turned
 * off everywhere or on this machine (a machine turns tools off on top of the global list).
 * @param {Registry} rules @param {string} machine
 */
export const agentPlay = (rules, machine) => !offEverywhere(rules) && !/** @type {string[]} */ (rules.get(RULE, { machine })).includes(TOOL);

/** The setting that turned Play off, for notes and refusals. @param {Registry} rules @param {string} machine */
export function playSetting(rules, machine) {
  return offEverywhere(rules) ? fill(PLAYTESTS_AGENT_PLAY_SETTING_EVERYWHERE_TEXT, { tool: TOOL }) : fill(PLAYTESTS_AGENT_PLAY_SETTING_MACHINE_TEXT, { tool: TOOL, machine });
}

/** list_roblox_studios' note for Studios with agentPlay false. @param {Registry} rules @param {string} machine */
export const agentPlayNote = (rules, machine) => fill(AGENT_TEXT_NOTES_AGENT_PLAY_OFF, { setting: playSetting(rules, machine) });

/**
 * null when agents may start Play on this Studio; otherwise the refusal (JSON
 * as v2 answers it) and the Decision to record when it is actually used.
 * @param {{rules: Registry, fullId: string, label?: string}} o
 * @returns {{refusal: PlayRefusal, decision: DecisionInit}|null}
 */
export function playRefusal({ rules, fullId, label }) {
  const machine = fullId.slice(0, fullId.indexOf(':'));
  if (agentPlay(rules, machine)) return null;
  const everywhere = offEverywhere(rules);
  const where = everywhere ? PLAYTESTS_AGENT_PLAY_WHERE_EVERYWHERE_TEXT : fill(PLAYTESTS_AGENT_PLAY_WHERE_MACHINE_TEXT, { machine, label: label || machine });
  const fix = everywhere ? AGENT_TEXT_REFUSALS_PLAY_DISABLED_FIX_EVERYWHERE : fill(AGENT_TEXT_REFUSALS_PLAY_DISABLED_FIX_MACHINE, { machine });
  const text = fill(AGENT_TEXT_REFUSALS_PLAY_DISABLED, { target: fullId, where, fix });
  return {
    refusal: { ok: false, status: 'refused', reason: 'play_disabled', target_studio_id: fullId, setting: playSetting(rules, machine), error: text },
    decision: {
      rule: RULE, action: 'refuse', machine, studio: fullId,
      summary: `Refused Play on ${fullId}: agents may not start Play ${everywhere ? 'on any machine' : `on '${machine}'`}`,
      agentText: text, detail: { target: fullId, machine, everywhere },
    },
  };
}

/**
 * playtests.placesAgentsCantPlaytest: null unless this window has a place on the user's list open; then the refusal and
 * its Decision. A test copy has no place id of its own: open_test_copy and run_playtest refuse those.
 * @param {{rules: import('../../rules/registry.js').Registry, fullId: string, placeId: number|null|undefined}} o
 * @returns {{refusal: {ok: false, status: 'refused', reason: 'place_off_limits', target_studio_id: string, place_id: number}, decision: DecisionInit}|null}
 */
export function placeRefusal({ rules, fullId, placeId }) {
  if (!placeId || !(rules.get('playtests.placesAgentsCantPlaytest') ?? []).map(String).includes(String(placeId))) return null;
  return {
    refusal: { ok: false, status: 'refused', reason: 'place_off_limits', target_studio_id: fullId, place_id: placeId },
    decision: {
      rule: 'playtests.placesAgentsCantPlaytest', action: 'refuse', machine: fullId.slice(0, fullId.indexOf(':')), studio: fullId,
      summary: `Refused Play on ${fullId}: place ${placeId} is on the Places agents can't playtest list`, detail: { place: placeId },
    },
  };
}

/**
 * PLAYTESTS_ONLY_GATEWAY_WINDOWS: null when agents may start Play in this window; otherwise the refusal and its
 * Decision. Refuses a window on its Start Page and the user's own Studio; one whose owner can't be told passes.
 * @param {{fullId: string, owner: string|null|undefined}} o
 * @returns {{refusal: {ok: false, status: 'refused', reason: 'not_a_test_copy', target_studio_id: string, owner: string, error: string}, decision: DecisionInit}|null}
 */
export function windowRefusal({ fullId, owner }) {
  if (!PLAYTESTS_ONLY_GATEWAY_WINDOWS || (owner !== 'startPage' && owner !== 'user')) return null;
  const machine = fullId.slice(0, fullId.indexOf(':'));
  const what = owner === 'startPage' ? 'a Studio on its Start Page (no place open)' : "the user's own Studio";
  const text = fill(PLAYTESTS_ONLY_GATEWAY_WINDOWS_TEXT, { target: fullId, what });
  return {
    refusal: { ok: false, status: 'refused', reason: 'not_a_test_copy', target_studio_id: fullId, owner, error: text },
    decision: {
      constant: 'playtests.PLAYTESTS_ONLY_GATEWAY_WINDOWS', action: 'refuse', machine, studio: fullId,
      summary: `Refused Play on ${fullId}: it is ${what}, not a window the gateway opened`,
      agentText: text, detail: { target: fullId, owner },
    },
  };
}
