// @ts-check
// Whether agents may start Play on a machine's Studios (playtests.agentPlay,
// per machine), and the refusal start_stop_play and wait_for_playtest both
// answer with when they may not, so nobody queues for a turn that could never
// be used. Pure: it only reads rules. The caller records the Decision.
// v2: server.js agentPlay() 2356-2358, playRefusal() 2365-2380 (v2 kept this as
// disabledTools 'start_stop_play' / '<machine>:start_stop_play'; the v3 import
// moves those entries to playtests.agentPlay).
import { fill } from '../../core/text.js';
import {
  AGENT_TEXT_NOTES_AGENT_PLAY_OFF, AGENT_TEXT_REFUSALS_PLAY_DISABLED, AGENT_TEXT_REFUSALS_PLAY_DISABLED_FIX_EVERYWHERE,
  AGENT_TEXT_REFUSALS_PLAY_DISABLED_FIX_MACHINE,
} from '../../constants/agentText.js';
import {
  PLAYTESTS_AGENT_PLAY_SETTING_EVERYWHERE_TEXT, PLAYTESTS_AGENT_PLAY_SETTING_MACHINE_TEXT, PLAYTESTS_AGENT_PLAY_WHERE_EVERYWHERE_TEXT,
  PLAYTESTS_AGENT_PLAY_WHERE_MACHINE_TEXT,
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

const RULE = 'playtests.agentPlay';

/** May agents start Play on this machine's Studios? @param {Registry} rules @param {string} machine */
export const agentPlay = (rules, machine) => rules.get(RULE, { machine }) !== false;

/** Whether agents may start Play anywhere is off for every machine, rather than this one alone. @param {Registry} rules @param {string} machine */
const offEverywhere = (rules, machine) => rules.get(RULE) === false && rules.effective(RULE, { machine }).from !== 'machine';

/** The setting that turned Play off, for notes and refusals. @param {Registry} rules @param {string} machine */
export function playSetting(rules, machine) {
  const title = rules.def(RULE).title;
  return offEverywhere(rules, machine) ? fill(PLAYTESTS_AGENT_PLAY_SETTING_EVERYWHERE_TEXT, { title }) : fill(PLAYTESTS_AGENT_PLAY_SETTING_MACHINE_TEXT, { title, machine });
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
  const everywhere = offEverywhere(rules, machine);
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
