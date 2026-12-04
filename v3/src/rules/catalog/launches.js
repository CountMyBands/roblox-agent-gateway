// @ts-check
// Opening and closing Studio: open_place, how a launch is spaced, watched and
// given up on, how windows are kept in the background, and the checks
// close_studio makes before it ends a Studio process.
import { defineRule, t } from '../define.js';

const group = 'launches';

export default [
  // ------------------------------------------------------------ spacing and de-dupe
  defineRule({
    id: 'studio.launch.gapMs', title: 'Gap between Studio launches', group,
    type: t.duration('ms', { min: 0 }), default: 15000, scopes: ['machine'], safetyRail: true,
    why: 'Two Studios starting together on one machine race for the saved session, and the loser signs your Roblox account out.',
    learnedFrom: { date: '2026-12-03', ref: 'd372909' },
    applies: 'next-launch', level: 'essential',
    agentText: 'Waiting {remaining} s before this launch.',
    appliesTo: ['open_place', 'open_test_copy', 'run_playtest'],
    v2: 'lib/place-launcher.js:41-45, 383-388 (openPlace.launchGapMs)',
  }),
  defineRule({
    id: 'studio.launch.neverOpenTwice', title: 'Never open a place twice', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'A place already listed or already running as a Studio process is never launched again, which stops launch loops.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'essential',
    agentText: 'Studio is starting {place} on \'{machine}\' but it is not connected yet. Call open_place again with the same arguments to keep waiting - it never opens a second window.',
    appliesTo: ['open_place', 'open_test_copy'],
    v2: 'lib/place-launcher.js:91, 321-349, 443-447 (in-flight map per machine+place; listed or running = no launch)',
  }),
  defineRule({
    id: 'studio.launch.relaunchCooldownMs', title: 'Cooldown after a launch that never connected', group,
    type: t.duration('ms', { min: 0 }), default: 600000, scopes: ['machine'],
    why: 'A place whose launch never connected is not relaunched for a while, so agents tell the user instead of looping.',
    learnedFrom: { ref: '72de798, 841c85e' },
    applies: 'immediately', level: 'essential',
    agentText: 'The gateway launched {place} on \'{machine}\' {ago}s ago and it never connected. It will not launch it again for another {wait}s. Tell the user rather than retrying.',
    appliesTo: ['open_place', 'open_test_copy'],
    v2: 'lib/place-launcher.js:36, 361-364 (openPlace.relaunchCooldownMs); per-place/machine rate caps removed in 841c85e',
  }),

  // ------------------------------------------------------------ close_studio
  defineRule({
    id: 'studio.close.unsavedCheck', title: 'Never close a window with unsaved edits', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'Closing ends the Studio process without saving, so a window with edits, or one the gateway can\'t judge, needs discard_unsaved: true.',
    learnedFrom: { ref: '8185413' },
    applies: 'immediately', level: 'essential',
    agentText: 'Not closed: {why}. Closing ends the Studio process without saving. Ask the user to save or publish it (or to close it themselves). Pass discard_unsaved: true only if the user said to throw the changes away.',
    appliesTo: ['close_studio'],
    v2: 'lib/studio-closer.js:38-82, 148-155 (no baseline = unknown = refused, :80; server.js:2322)',
  }),
];
