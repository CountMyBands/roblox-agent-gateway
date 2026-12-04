// @ts-check
// Opening Studio: the gap between launches on one machine, longer on a slow
// PC. Never opening a place twice, the relaunch cooldown and the unsaved-edits
// check on close_studio are fixed in src/constants/launches.js.
import { defineRule, t } from '../define.js';

const group = 'launches';

export default [
  defineRule({
    id: 'studio.launch.gapMs', title: 'Gap between Studio launches', group,
    type: t.duration('ms', { min: 0 }), default: 15000, scopes: ['global', 'machine'], safetyRail: true,
    why: 'Two Studios starting together on one machine race for the saved session, and the loser signs your Roblox account out; a slow PC needs a longer gap.',
    learnedFrom: { date: '2026-12-03', ref: 'd372909' },
    applies: 'next-launch', level: 'essential',
    agentText: 'Waiting {remaining} s before this launch.',
    appliesTo: ['open_place', 'open_test_copy', 'run_playtest'],
    v2: 'lib/place-launcher.js:41-45, 383-388 (openPlace.launchGapMs)',
  }),
];
