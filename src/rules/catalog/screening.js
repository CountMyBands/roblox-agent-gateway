// @ts-check
// AI screening of upload artwork against the Roblox Community Standards,
// before a human (or an automatic approval) acts on a request: on or off,
// which engine and model (and which when it can't answer), how hard it thinks. The
// prompt and what a failed screening does are fixed in src/constants/screening.js.
// v2: lib/assets/review.js and reference/screening-prompt.md.
import { defineRule, t } from '../define.js';
import {
  SCREENING_CLAUDE_ENDPOINT_PATTERN_TEXT, SCREENING_ENDPOINT_PATTERN, SCREENING_CODEX_ENDPOINT_PATTERN_TEXT,
  SCREENING_ENGINE_DEFAULT_MODEL, SCREENING_MODEL_SUGGESTIONS, SCREENING_PROMPT_DEFAULT,
  SCREENING_PROMPT_FILE_PATTERN, SCREENING_PROMPT_FILE_PATTERN_TEXT, SCREENING_PROMPT_FILE_REQUIRED_TEXT,
} from '../../constants/screening.js';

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
  // Built-in default prompt (reference/screening-prompt.md) or a custom prompt file on the hub (the user, 2026-12-18).
  // Always required and checked for readability so screening never runs without instructions.
  defineRule({
    id: 'screening.promptFile', title: 'Screening prompt', group,
    type: t.text({ required: true, requiredText: SCREENING_PROMPT_FILE_REQUIRED_TEXT, pattern: SCREENING_PROMPT_FILE_PATTERN, patternText: SCREENING_PROMPT_FILE_PATTERN_TEXT }),
    default: SCREENING_PROMPT_DEFAULT, level: 'advanced', safetyRail: true,
    why: 'The instructions the screening model judges artwork with: the built-in default prompt, or a custom prompt file on the hub. A readable prompt is always required; a missing or unreadable one holds uploads for a person.',
    appliesTo: [...IMAGE_TOOLS, 'Approvals'],
    v2: 'reference/screening-prompt.md (lib/assets/review.js:113,157-168)',
  }),
  // Which AI judges, and which one answers when it can't (the user, 2026-12-04:
  // "Make sure they can use claude code or codex"). Each engine runs as its
  // own command-line program under the user's own login: providers/claude.js
  // and providers/codex.js; the labels are SCREENING_ENGINE_LABELS.
  defineRule({
    id: 'screening.engine', title: 'Screening engine', group,
    type: t.choice(['claude', 'codex']), default: 'codex', level: 'advanced',
    why: 'The AI program that judges the artwork, under your own login: people have Claude Code or Codex, rarely both. When it is not installed, every request waits for a person, saying so.',
    v2: 'lib/assets/review.js:25 (assets.review.command; v2 ran only Codex)',
  }),
  defineRule({
    id: 'screening.model', title: 'Screening model', group,
    type: t.text({ suggest: { by: 'screening.engine', values: SCREENING_MODEL_SUGGESTIONS, defaults: SCREENING_ENGINE_DEFAULT_MODEL } }), default: '', level: 'advanced',
    why: 'The model the screening engine judges with; empty uses the default named in the list (SCREENING_ENGINE_DEFAULT_MODEL: Haiku for Claude Code).',
    v2: 'lib/assets/review.js:26 (assets.review.model)',
  }),
  // A custom endpoint for Codex (the user, 2026-12-17): empty uses Codex's own sign-in.
  defineRule({
    id: 'screening.codexEndpoint', title: 'Codex endpoint', group,
    type: t.text({ pattern: SCREENING_ENDPOINT_PATTERN, patternText: SCREENING_CODEX_ENDPOINT_PATTERN_TEXT }), default: '', level: 'advanced', safetyRail: true,
    why: 'An OpenAI-compatible address (e.g. a proxy, ending in /v1) that Codex screens through instead of your Codex sign-in; its API key goes on the Keys page. Empty: Codex uses its own sign-in.',
    appliesTo: ['Approvals', 'Keys'],
    v2: 'none',
  }),
  // A custom endpoint for Claude Code (the user, 2026-12-17: "do claude code too"): empty uses the Claude sign-in.
  defineRule({
    id: 'screening.claudeEndpoint', title: 'Claude Code endpoint', group,
    type: t.text({ pattern: SCREENING_ENDPOINT_PATTERN, patternText: SCREENING_CLAUDE_ENDPOINT_PATTERN_TEXT }), default: '', level: 'advanced', safetyRail: true,
    why: 'An Anthropic-compatible address (e.g. a proxy, without /v1) that Claude Code screens through instead of your Claude sign-in; its API key goes on the Keys page, and without one no screening runs. Empty: Claude Code uses its own sign-in.',
    appliesTo: ['Approvals', 'Keys'],
    v2: 'none',
  }),
  defineRule({
    id: 'screening.fallbackEngine', title: 'Fallback engine', group,
    type: t.choice(['none', 'claude', 'codex']), default: 'none', level: 'advanced',
    why: 'Judges when the screening engine cannot answer (its usage is spent, the service refuses), because a screening that silently stops is worse than a second-choice one; it may be the other program. None: a person decides.',
    v2: 'lib/assets/review.js:30,477-492 (assets.review.fallbackModel; v2 fell back only within Codex)',
  }),
  defineRule({
    id: 'screening.fallbackModel', title: 'Fallback model', group,
    type: t.text({ suggest: { by: 'screening.fallbackEngine', values: SCREENING_MODEL_SUGGESTIONS, defaults: SCREENING_ENGINE_DEFAULT_MODEL } }), default: '', level: 'advanced',
    why: 'The model the fallback engine judges with; empty uses the default named in the list (SCREENING_ENGINE_DEFAULT_MODEL).',
    v2: 'lib/assets/review.js:30,477-492 (assets.review.fallbackModel)',
  }),
  defineRule({
    id: 'screening.effort', title: 'Reasoning effort', group,
    type: t.choice(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']), default: 'max', level: 'advanced',
    why: 'More effort reads the artwork more thoroughly, at the cost of time and usage.',
    v2: 'lib/assets/review.js:31,45 (assets.review.effort)',
  }),
];
