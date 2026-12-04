// @ts-check
// Sign-in watch: whether Studio is signed in on each machine, read from
// Studio's own logs, and the launches refused while it is not.
import { defineRule, t } from '../define.js';

const group = 'signIn';

export default [
  defineRule({
    id: 'signIn.enabled', title: 'Watch Studio sign-in', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'A signed-out Studio opens every window on its login dialog, where no agent can reach it; the watch notices and raises an alert.',
    learnedFrom: { ref: '63ff388' },
    applies: 'app-restart', level: 'essential',
    appliesTo: ['open_place', 'open_test_copy', 'run_playtest', 'gateway_status', 'dashboard'],
    v2: 'server.js:2938-2939 (on unless signIn.enabled: false; off in test gateways)',
  }),
  defineRule({
    id: 'signIn.refuseLaunches', title: 'Refuse launches while signed out', group,
    type: t.switch(), default: true, scopes: ['machine'], safetyRail: true,
    why: 'Launching into a signed-out machine only piles up windows stuck on the login dialog, so nothing is launched or built until the user signs in.',
    learnedFrom: { ref: '63ff388' },
    applies: 'immediately', level: 'essential',
    agentText: '{signedOut}. Nothing was launched: Studio there would open on its login dialog and never connect. Tell the user to open Roblox Studio on {label} and sign in, then try again.',
    appliesTo: ['open_place', 'open_test_copy', 'run_playtest'],
    v2: 'lib/place-launcher.js:355-359; lib/test-copies.js:268-273 (checked before a copy is built)',
  }),
];
