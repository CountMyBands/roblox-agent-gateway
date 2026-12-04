// @ts-check
// Roblox accounts and the secrets they hold: Open Cloud keys, the
// .ROBLOSECURITY cookie, which account signs what, and where secrets live
// (the account test copies download with is in testCopies.js).
// v2: lib/assets/accounts.js, lib/assets/migrate.js, the account routes in
// lib/assets/service.js.
import { defineRule, t } from '../define.js';

const group = 'accounts';

export default [
  // ------------------------------------------------------------- storage
  defineRule({
    id: 'secrets.store', title: 'Where keys and cookies are stored', group,
    type: t.choice(['osKeychain', 'plaintextFile']), default: 'osKeychain', safetyRail: true, applies: 'app-restart',
    why: 'Keys and session cookies are full-account credentials, so they live in the OS credential store (Keychain, Windows Credential Manager) rather than a JSON file.',
    learnedFrom: { date: '2026-12-04', ref: 'The one deliberate security change approved for v3; v2 kept them in plaintext accounts.json (mode 0600, which Windows ignores).' },
    v2: 'lib/assets/accounts.js:71-74 (plaintext JSON accounts.json, mode 0600)',
  }),

  // ------------------------------------------------------------ accounts
  defineRule({
    id: 'accounts.activeScope', title: 'Which account uploads', group,
    type: t.choice(['oneActiveForAll', 'perProject']), default: 'oneActiveForAll', level: 'advanced',
    why: 'Exactly one account is active; whatever is active when you approve is who the upload is signed as.',
    appliesTo: ['Approvals', 'Accounts'],
    v2: 'lib/assets/accounts.js:10-12,80-90',
  }),
  defineRule({
    id: 'accounts.firstBecomesActive', title: 'The first account added becomes active', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'With one account there is nothing to choose.',
    v2: 'lib/assets/accounts.js:66,135,143',
  }),
  defineRule({
    id: 'accounts.keys.uses', title: 'What a key can be marked for', group,
    type: t.list('string'), default: ['image', 'audio', 'video', 'model', 'animation', 'gamepass', 'product', 'badge', 'place'], level: 'platform',
    why: 'Open Cloud keys carry their own permissions, so each key is marked with the kinds of request it may sign ("place" = test-copy downloads).',
    v2: 'lib/assets/accounts.js:21-32',
  }),
  defineRule({
    id: 'accounts.keys.pickOrder', title: 'Which key signs a request', group,
    type: t.list('string'), default: ['scoped', 'general', 'legacyApiKey'], level: 'advanced',
    why: 'A key marked for that kind of request first, then a key marked for everything, then the old single key.',
    v2: 'lib/assets/accounts.js:149-155',
  }),
  defineRule({
    id: 'accounts.userPlaceNeedsSameUser', title: "A user's place needs that user's key", group,
    type: t.switch(), default: true, level: 'platform',
    why: 'An Open Cloud key can only publish as its own user, so a user-owned place is refused while another user is active.',
    v2: 'lib/assets/service.js:203-205',
  }),
  defineRule({
    id: 'accounts.blankKeepsSecret', title: 'A blank secret field keeps the stored one', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Saving a form whose password fields were left empty must not wipe a key or cookie.',
    v2: 'lib/assets/accounts.js:92-130',
  }),
  defineRule({
    id: 'accounts.stripPastedQuotes', title: 'Strip quotes around pasted secrets', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Values copied from a .env file often arrive in quotes.',
    v2: 'lib/assets/accounts.js:107',
  }),

  // -------------------------------------------------------------- cookie
  defineRule({
    id: 'accounts.cookie.allowed', title: 'Allow a .ROBLOSECURITY cookie', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'Badge icons and cookie place downloads need it, but a cookie is the whole account, so it can be refused outright.',
    appliesTo: ['upload_badges', 'open_test_copy', 'run_playtest', 'Accounts'],
    v2: 'lib/assets/service.js:202,654; lib/test-copies.js:147',
  }),
  defineRule({
    id: 'accounts.cookie.verifyOnSave', title: 'Check who a cookie belongs to', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'The account is labelled from Roblox (users/authenticated), not from a typed name, and a dead cookie is marked as such.',
    v2: 'lib/assets/service.js:1567-1577,1614-1622',
  }),
  defineRule({
    id: 'accounts.cookie.userAgent', title: 'Browser identity on cookie calls', group,
    type: t.text(), default: 'Mozilla/5.0', level: 'platform',
    why: 'Roblox rejects cookie calls from unusual user agents.',
    v2: 'lib/assets/roblox.js:252,273,317; lib/test-copies.js:148',
  }),
  defineRule({
    id: 'accounts.reveal.allowed', title: 'Show stored secrets in the dashboard', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'The eye icon fetches one key or cookie on request, from the hub only, and every reveal is logged.',
    appliesTo: ['Accounts'],
    v2: 'lib/assets/service.js:1596-1611; lib/request-guard.js:19-34',
  }),

  // ------------------------------------------------------ legacy import
  defineRule({
    id: 'accounts.legacyImport.enabled', title: 'Import the old asset gateway once', group,
    type: t.switch(), default: true, setupSpecific: true, applies: 'app-restart',
    why: "On first run, copies accounts, keys, cookies, the upload ledger, history and settings from the standalone rbx-asset-gateway app so deleting it loses nothing.",
    appliesTo: ['Accounts'],
    v2: 'lib/assets/migrate.js:36-101; server.js:2781 (off with STUDIO_GATEWAY_SKIP_IMPORT=1)',
  }),
  defineRule({
    id: 'accounts.legacyImport.folders', title: 'Where the old asset gateway kept its data', group,
    type: t.list('string'), default: ['%APPDATA%\\rbx-asset-gateway', '../rbx-asset-gateway'], level: 'advanced', setupSpecific: true,
    why: 'The newest accounts.json among these folders is imported.',
    v2: 'lib/assets/migrate.js:14-31',
  }),
  defineRule({
    id: 'accounts.legacyImport.onlyWithoutAccounts', title: 'Import only into an empty gateway', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'An import never overwrites accounts this gateway already has.',
    v2: 'lib/assets/migrate.js:37',
  }),
  defineRule({
    id: 'accounts.legacyImport.settings', title: 'Settings taken from the old asset gateway', group,
    type: t.list('string'), default: ['approvalWaitMs', 'requestTtlHours', 'maxHistory', 'notify', 'review', 'autoDecide', 'uploadsLocked'], level: 'advanced',
    why: 'Only upload and screening settings carry over, and only where this gateway has none.',
    v2: 'lib/assets/migrate.js:12; lib/assets/service.js:130',
  }),
  defineRule({
    id: 'accounts.legacyImport.expirePending', title: 'Imported pending requests become expired', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'Their upload runners did not survive the move, so they can never run.',
    v2: 'lib/assets/migrate.js:76-84',
  }),
];
