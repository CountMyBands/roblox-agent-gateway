// @ts-check
// Blender jobs (run_blender): which machines may open Blender, how many test slots one takes and how much processor. How a job is sent, run
// and brought back is fixed in src/constants/blender.js.
import { defineRule, t } from '../define.js';

const group = 'blender';
const tools = ['run_blender', 'open_blender', 'Devices'];
const ASKED = { date: '2026-12-29', ref: 'the user: "just have a setting on each device saying can open Blender"; "Blender slot should count as like a test slot. Maybe two test slots."' };

export default [
  defineRule({
    id: 'blender.allowed', title: 'Can open Blender', group,
    type: t.switch(), default: false, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "On: agents' Blender jobs may run on this machine, in the background with no window, and take test slots while they do. A job is Python the agent wrote, so it can read and change files here as the person signed in could. An agent can also be asked to work in the Blender someone has open here, when its MCP add-on is on. Off: agents open no Blender here.",
    learnedFrom: ASKED, applies: 'immediately',
    agentText: "'{machine}' may not open Blender: \"Can open Blender\" is off for it. Leave out machine, or use one of: {allowed}.",
    appliesTo: tools, v2: 'none: new in v3',
  }),
  defineRule({
    id: 'blender.slots', title: 'Test slots per Blender job', group,
    type: t.number({ min: 1, max: 12 }), default: 2, scopes: ['global', 'machine'], safetyRail: false, level: 'advanced',
    why: "How many of the machine's Test copies at once one Blender job takes while it runs, so Blender and playtests never overfill it together. On a machine with fewer than this, a job has it to itself.",
    learnedFrom: ASKED, applies: 'immediately',
    appliesTo: tools, v2: 'none: new in v3',
  }),
  defineRule({
    id: 'blender.cpuPercent', title: 'Processor per Blender job', group,
    type: t.number({ min: 5, max: 100, unit: '%' }), default: 50, scopes: ['global', 'machine'], safetyRail: false, level: 'advanced',
    why: "How much of the machine's processor one Blender job may use, so whoever sits there can keep working. 50: half of its cores. Renders use the graphics card unless a script says otherwise, so this matters most for bakes on the processor, simulations and heavy modifiers. 100: no limit.",
    learnedFrom: { date: '2026-12-30', ref: 'the user, on why Blender takes so much CPU lately' }, applies: 'immediately',
    appliesTo: tools, v2: 'none: new in v3',
  }),
];
