// @ts-check
// The tool catalog agents see: which tools are turned off, everywhere or on
// one machine. The shadowed Studio tools, the observe/full build phase
// (GATEWAY_MODE) and the intent argument are fixed in src/constants/tools.js;
// tool timeouts are in health.js. v2: server.js tools(), callUnified() and
// /api/tools.
import { defineRule, t } from '../define.js';
import { TOOLS_STUDIO_GENERATE } from '../../constants/tools.js';

const group = 'tools';

export default [
  defineRule({
    id: 'tools.disabled', title: 'Tools turned off', group,
    type: t.list('string'), default: [], scopes: ['global', 'machine'],
    why: 'Tools the user does not want agents to call: off everywhere at the global level, or on one machine at the machine level. A call to one is refused.',
    agentText: "Tool '{tool}' is disabled in Roblox Agent Gateway.",
    appliesTo: ['Tools'],
    v2: 'server.js:2444,2477-2479,2606-2614,3042-3044 (config.disabledTools; per machine as "<machine>:<tool>")',
  }),
  // the user (2026-12-06): Studio's generate tools save to whatever account Studio is signed into: "No, they can't use them."
  defineRule({
    id: 'tools.studioGenerateBlocked', title: "Block Studio's generate tools", group,
    type: t.switch(), default: true, safetyRail: true,
    why: "Studio's AI generate tools (meshes, textures, materials, avatars, scenes, animations) create assets on Roblox under whatever account Studio is signed into, with no key, screening or approval. On: agents never see them and every call is refused.",
    agentText: "Studio's generate tools are turned off in Roblox Agent Gateway.",
    appliesTo: [...TOOLS_STUDIO_GENERATE],
    learnedFrom: { date: '2026-12-06' }, v2: 'new in v3 (v2 listed them like any Studio tool)',
  }),
];
