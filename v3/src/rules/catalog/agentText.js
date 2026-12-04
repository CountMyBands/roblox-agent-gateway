// @ts-check
// What agents are told that a person may change: which MCP instruction
// sentences are sent, in what order (agentText.instructions.order), and the
// sentences about the user's own setup or policy (hubIsUsersPc, editOnHub,
// playtestInCopy). v2: server.js instructions().
//
// Every other sentence, hint, refusal and note describes how the gateway
// works, so its wording is fixed in src/constants/agentText.js
// (AGENT_TEXT_INSTRUCTION_SENTENCES holds the fixed instruction sentences by
// name, for agentText.instructions.order).
//
// Placeholders are filled at runtime. {hub} arrives already quoted (e.g.
// 'main-pc'), as in v2, and {playtestMachines} as every machine that allows
// playtests, each quoted, joined with ", "; {hubName} is the bare hub name;
// {machines} is the machine summary built from
// AGENT_TEXT_INSTRUCTIONS_MACHINE_ENTRY.
import { defineRule, t } from '../define.js';

const group = 'agentText';
const INSTRUCTIONS = 'server.js:2700-2717 (instructions())';

// One editable instructions sentence. Instruction rules are text only, so the
// default level is 'advanced' unless the sentence is one of the key rules.
const sentence = (id, title, text, why, extra = {}) => defineRule({
  id: `agentText.instructions.${id}`, title, group,
  type: t.text(), default: text, level: 'advanced', enforcement: 'advised',
  why, appliesTo: ['MCP instructions'], v2: INSTRUCTIONS, ...extra,
});

export default [
  // ---------------------------------------------------- the instructions
  defineRule({
    id: 'agentText.instructions.order', title: 'Instruction sentences, in order', group,
    type: t.list('string'), level: 'advanced',
    default: [
      'intro', 'hubIsUsersPc', 'routing', 'intent', 'rulesHeading',
      'openClose', 'editOnHub', 'playtestInCopy', 'playtestsWhere', 'playtestsWhereWithHub', 'autoPickOff',
      'parallelTests', 'queuePlay', 'driveInsideStudio', 'noOsInput', 'useGatewayTools',
      'uploadsWaitForApproval', 'cancelNotDecline', 'imagesSavedOnHub', 'noShellBase64', 'restartOnlyWhenDown',
    ],
    why: 'Which instruction sentences agents get and in what order; leave one out to stop sending it.',
    appliesTo: ['MCP instructions'],
    v2: INSTRUCTIONS,
  }),
  sentence('hubIsUsersPc', 'What the hub is',
    "The hub, {hub}, is the user's own PC, with their Studio and repos.",
    "Agents treat the hub with care because it is someone's workstation; this describes one particular setup.",
    { setupSpecific: true, v2: 'server.js:2704' }),
  sentence('editOnHub', 'Edit the game only on the hub',
    "Make in-Studio edits (building, moving instances, editing the place) on the hub, {hub}, where the user's place and Rojo live; never edit the game in another machine's Studio.",
    "Edits elsewhere never reach the user's place or repo and get lost; v2 only tells agents this, it does not enforce it.",
    { level: 'essential', learnedFrom: { ref: '8185413' }, v2: `${INSTRUCTIONS}; server.js:2707` }),
  sentence('playtestInCopy', 'Playtest in your own test copy',
    "Playtest in your own test copy (open_test_copy), not in the user's Studio, and close it with close_studio when done.",
    "Playing in the user's Studio interrupts them and can lose their unsaved work.",
    { level: 'essential' }),
];
