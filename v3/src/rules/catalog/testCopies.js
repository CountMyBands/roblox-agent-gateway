// @ts-check
// open_test_copy: how a throwaway copy of a game is made, delivered, opened
// and cleaned up. Defaults are v2's code defaults (lib/test-copies.js,
// lib/place-hosts.js, server.js).
import { defineRule, t } from '../define.js';

const group = 'testCopies';
const tools = ['open_test_copy', 'run_playtest'];

export default [
  // ---------------------------------------------------------------- making the copy
  defineRule({
    id: 'testCopies.saveHubStudiosFirst', title: "Save the hub's Studios before a copy", group,
    type: t.switch(), default: true, scopes: ['place'], level: 'essential',
    why: "A copy is downloaded from Roblox, so the hub's open Studio of that place is saved first to include the code Rojo synced into it.",
    agentText: "The hub Studio could not be saved first, so this copy is the place as Roblox last saved it (an earlier save or autosave) and may not have the code synced since. Check that your change is in it before trusting a result.",
    appliesTo: tools, v2: 'server.js:2849-2878 (saveLatest); lib/test-copies.js:291-298',
  }),
  defineRule({
    id: 'testCopies.download.account', title: 'Account that downloads the place', group,
    type: t.choice(['activeUploadAccount', 'none']), default: 'activeUploadAccount', safetyRail: true, level: 'essential',
    why: "Downloading a place needs a Roblox credential; today the active upload account's place key or cookie is used.",
    learnedFrom: { ref: '8b1bb59' },
    appliesTo: tools, v2: 'server.js:2835-2839 (credentials)',
  }),

  // ---------------------------------------------------------------- limits
  defineRule({
    id: 'testCopies.maxPerMachine', title: 'Test copies open at once', group,
    type: t.number({ min: 1, nullable: true }), default: null, scopes: ['machine'], level: 'essential',
    why: 'Caps how many throwaway Studios a machine runs; empty means no limit.',
    learnedFrom: { ref: '8b1bb59' },
    agentText: "'{machine}' already has {open} test copies open, its limit. Close yours if you are done with it (close_studio), wait for another agent to close theirs, or use another machine.",
    appliesTo: tools, v2: 'server.js:2841,3215 (backend maxTestCopies); lib/test-copies.js:246-251',
  }),

  // ---------------------------------------------------------------- closing copies
  defineRule({
    id: 'testCopies.idleCloseMinutes', title: 'Close a copy left unused for', group,
    type: t.duration('min', { min: 0 }), default: 10, scopes: ['machine'], level: 'essential',
    why: 'Agents forget to close copies; one no tool has touched for this long is closed and its file deleted (0 never).',
    learnedFrom: { ref: 'e95f30d' },
    appliesTo: tools, v2: 'lib/test-copies.js:38,441-449',
  }),
];
