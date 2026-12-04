// @ts-check
// The tool catalog agents see: which tools are listed or refused, how
// Studio's own tools are reshaped before agents get them. One rule per
// policy, not one per tool; tool timeouts are in health.js and playtests.js.
// v2: server.js tools(), callUnified() and /api/tools.
import { defineRule, t } from '../define.js';

const group = 'tools';

export default [
  // ------------------------------------------------------------ disabling
  defineRule({
    id: 'tools.disabled', title: 'Tools turned off', group,
    type: t.list('string'), default: [], scopes: ['machine'],
    why: 'Tools the user does not want agents to call: off everywhere at the global level, or on one machine at the machine level. A call to one is refused.',
    agentText: "Tool '{tool}' is disabled in Roblox Agent Gateway.",
    appliesTo: ['Tools'],
    v2: 'server.js:2444,2477-2479,2606-2614,3042-3044 (config.disabledTools; per machine as "<machine>:<tool>")',
  }),
  defineRule({
    id: 'tools.shadowed', title: "Studio tools replaced by the gateway's", group,
    type: t.list('string'), default: ['upload_image'], safetyRail: true,
    why: "Roblox's own upload_image uploads from a URL as the Studio's user with no approval, so it is turned off once in favour of upload_images; the user can turn it back on.",
    appliesTo: ['upload_image', 'upload_images'],
    v2: 'server.js:167-170,791-794 (assets.shadowedBackendTools)',
  }),

  // ------------------------------------------------------- observe or act
  defineRule({
    id: 'gateway.mode', title: 'What the gateway may do', group,
    type: t.choice(['observe', 'full']), default: 'observe', safetyRail: true, level: 'essential',
    why: 'While v3 is built beside the live gateway it only lists Studios and forwards read-only tools, because two gateways launching on one machine bring back the sign-out race; cut-over sets it to full.',
    learnedFrom: { ref: 'docs/REBUILD-PLAN.md §6.3' },
    agentText: "Refused: this gateway is in observe mode and only forwards read-only tools. '{tool}' can launch, close, play, edit or upload, so it was not sent.",
    appliesTo: ['tools'],
    v2: 'none: new in v3 (v2 always acts in full)',
  }),

  // --------------------------------------------------------------- intent
  defineRule({
    id: 'tools.intent.required', title: 'Calls that change things need an intent', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Each call carries one sentence on why, which the user reads in History.',
    agentText: "One specific sentence on why you make this call, shown to the user in History, e.g. 'Check the door opens'.",
    appliesTo: ['History'],
    v2: 'server.js:99-126',
  }),
];
