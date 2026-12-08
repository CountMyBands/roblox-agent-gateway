// @ts-check
// The tool catalog agents see: which tools are turned off, everywhere or on
// one machine. The shadowed Studio tools, the observe/full build phase
// (GATEWAY_MODE) and the intent argument are fixed in src/constants/tools.js;
// tool timeouts are in health.js. v2: server.js tools(), callUnified() and
// /api/tools.
import { defineRule, t } from '../define.js';
import { TOOLS_OFF_BY_DEFAULT } from '../../constants/tools.js';

const group = 'tools';

export default [
  defineRule({
    id: 'tools.disabled', title: 'Tools turned off', group,
    // TOOLS_OFF_BY_DEFAULT: Studio's generate tools and subagent start off (the user, 2026-12-06).
    type: t.list('string'), default: [...TOOLS_OFF_BY_DEFAULT], scopes: ['global', 'machine'], safetyRail: true,
    why: 'Tools the user does not want agents to call: off everywhere at the global level, or on one machine at the machine level. A call to one is refused.',
    agentText: "Tool '{tool}' is disabled in Roblox Agent Gateway.",
    appliesTo: ['Tools'],
    v2: 'server.js:2444,2477-2479,2606-2614,3042-3044 (config.disabledTools; per machine as "<machine>:<tool>")',
  }),
];
