// @ts-check
// AI screening of upload artwork against the Roblox Community Standards,
// before a human (or an automatic approval) acts on a request: on or off,
// which model, how hard it thinks. The prompt, the fallback model and what a
// failed screening does are fixed in src/constants/screening.js.
// v2: lib/assets/review.js and reference/screening-prompt.md.
import { defineRule, t } from '../define.js';

const group = 'screening';
const IMAGE_TOOLS = ['upload_images', 'upload_game_passes', 'upload_products', 'update_game_passes', 'update_products', 'upload_badges'];

export default [
  defineRule({
    id: 'screening.enabled', title: 'Screen upload artwork with AI', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'A second opinion on every image before it goes up under the account; the account has been terminated once before.',
    appliesTo: [...IMAGE_TOOLS, 'Approvals'],
    v2: 'lib/assets/review.js:24 (assets.review.enabled)',
  }),
  defineRule({
    id: 'screening.model', title: 'Screening model', group,
    type: t.text(), default: 'gpt-5.6-luna', setupSpecific: true,
    why: 'The model that judges the artwork.',
    v2: 'lib/assets/review.js:26 (assets.review.model)',
  }),
  defineRule({
    id: 'screening.effort', title: 'Reasoning effort', group,
    type: t.choice(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']), default: 'max', level: 'advanced',
    why: 'More effort reads the artwork more thoroughly, at the cost of time and usage.',
    v2: 'lib/assets/review.js:31,45 (assets.review.effort)',
  }),
];
