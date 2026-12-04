// @ts-check
// Roblox accounts and the secrets they hold: Open Cloud keys, the
// .ROBLOSECURITY cookie, which account signs what, and where secrets live
// (the account test copies download with is in testCopies.js).
// v2: lib/assets/accounts.js and the account routes in lib/assets/service.js.
// (v2's one-time import from the old rbx-asset-gateway app, lib/assets/migrate.js,
// is not carried: it already ran, and v3 imports accounts from v2 itself.)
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

  // -------------------------------------------------------------- cookie
  defineRule({
    id: 'accounts.cookie.allowed', title: 'Allow a .ROBLOSECURITY cookie', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'Badge icons and cookie place downloads need it, but a cookie is the whole account, so it can be refused outright.',
    appliesTo: ['upload_badges', 'open_test_copy', 'run_playtest', 'Accounts'],
    v2: 'lib/assets/service.js:202,654; lib/test-copies.js:147',
  }),
  defineRule({
    id: 'accounts.reveal.allowed', title: 'Show stored secrets in the dashboard', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'The eye icon fetches one key or cookie on request, from the hub only, and every reveal is logged.',
    appliesTo: ['Accounts'],
    v2: 'lib/assets/service.js:1596-1611; lib/request-guard.js:19-34',
  }),
];
