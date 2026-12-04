// @ts-check
// AI screening of upload artwork against the Roblox Community Standards,
// before a human (or an automatic approval) acts on a request: on or off,
// which model (and which one when it can't answer), how hard it thinks. The
// prompt and what a failed screening does are fixed in src/constants/screening.js.
// v2: lib/assets/review.js and reference/screening-prompt.md.
import { defineRule, t } from '../define.js';

const group = 'screening';
const IMAGE_TOOLS = ['upload_images', 'upload_game_passes', 'upload_products', 'update_game_passes', 'update_products', 'upload_badges'];

export default [
  defineRule({
    id: 'screening.enabled', title: 'Screen upload artwork with AI', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'A second opinion on every image before it goes up under the account; Roblox removes content and deletes accounts for artwork a moderator reads badly.',
    appliesTo: [...IMAGE_TOOLS, 'Approvals'],
    v2: 'lib/assets/review.js:24 (assets.review.enabled)',
  }),
  defineRule({
    id: 'screening.model', title: 'Screening model', group,
    type: t.text(), default: '',
    why: "The model that judges the artwork; empty uses the screening program's own default model.",
    v2: 'lib/assets/review.js:26 (assets.review.model)',
  }),
  defineRule({
    id: 'screening.fallbackModel', title: 'Fallback screening model', group,
    type: t.text(), default: '', level: 'advanced',
    why: 'Used when the screening model cannot answer (its usage is spent), because a screening that silently stops is worse than a second-choice one; empty means no fallback.',
    v2: 'lib/assets/review.js:30,477-492 (assets.review.fallbackModel)',
  }),
  defineRule({
    id: 'screening.effort', title: 'Reasoning effort', group,
    type: t.choice(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']), default: 'max', level: 'advanced',
    why: 'More effort reads the artwork more thoroughly, at the cost of time and usage.',
    v2: 'lib/assets/review.js:31,45 (assets.review.effort)',
  }),
];
