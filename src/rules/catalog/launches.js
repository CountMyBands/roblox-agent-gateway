// @ts-check
// Opening Studio: the gap between launches on one machine, longer on a slow
// PC, how long agents wait to reopen a place that never connected, and whether
// a Studio stuck on its Start Page is closed, and which places agents may not
// open on a machine. Never opening a place twice and
// the unsaved-edits check on close_studio are fixed in src/constants/launches.js.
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
  defineRule({
    id: 'studio.launch.relaunchCooldownMinutes', title: 'Wait before reopening a place that never connected', group,
    type: t.duration('min', { min: 0, max: 1440 }), default: 10, scopes: ['global', 'machine'], level: 'advanced',
    why: "A place whose launch never connected is not reopened by agents' open_place for this long, so agents tell the user instead of retrying in a loop. The user's own Open and Restart clicks never wait. 0 lets agents retry at once.",
    learnedFrom: { date: '2026-12-08', ref: '72de798, 841c85e; was the constant STUDIO_LAUNCH_RELAUNCH_COOLDOWN_MS; the user 2026-12-08: a setting, and it never holds their own clicks' },
    applies: 'immediately',
    agentText: "The gateway launched {place} on '{machine}' {ago}s ago and it never connected ({why}). It will not launch it again for another {wait}s. Tell the user rather than retrying.",
    appliesTo: ['open_place', 'open_test_copy'],
    v2: 'lib/place-launcher.js:36, 361-364 (openPlace.relaunchCooldownMs)',
  }),
  defineRule({
    id: 'studio.launch.closeStartPage', title: 'Close Studio stuck on the Start Page', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A Studio an agent opened that comes up on its Start Page within a minute of launching, with no place loaded, is closed, so it does not sit holding memory. Off: it stays open until someone closes it. Test copies and windows the user opened are not affected.',
    learnedFrom: { date: '2026-12-08', ref: "2026-12-06 (pid 57698 on a playtest Mac stayed open two hours); the user 2026-12-08: a setting" },
    appliesTo: ['open_place', 'close_studio'],
    v2: 'new in v3',
  }),
  // src/core/machineMode.js reads it (openPlaceHere): the launcher's refusal, and where open_place goes by itself
  // (features/launch/freeMachine.js).
  defineRule({
    id: 'studio.launch.agentsMayOpen', title: 'Agents may open places here', group,
    type: t.switch(), default: true, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "Whether agents' open_place may open a Studio on this machine. They pick a machine nobody is using by themselves. Off: nothing opens here unless you ask for this machine. Test copies follow the Mode, and your own Open and Restart clicks are not affected.",
    learnedFrom: { date: '2027-01-01', ref: 'the user: agents kept opening editing places on the PC they work on: "they should just find a open machine to use"' },
    applies: 'immediately',
    agentText: "{label} does not take agents' places, so nothing was opened there. Leave out machine and open_place picks one nobody is using. Only if the user asked for that PC in so many words: pass their words as user_asked.",
    appliesTo: ['open_place', 'instructions', 'Devices'],
    v2: 'new in v3',
  }),
  defineRule({
    id: 'studio.launch.placesAgentsCantOpen', title: "Places agents can't open", group,
    type: t.list('placeId'), default: [], scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "Published places agents' open_place never opens on this machine, by place id: a live game someone works in there, say. Your own Open and Restart clicks, test copies and playtests are not affected. Only you change this list, here.",
    learnedFrom: { date: '2026-12-13', ref: "the user 2026-12-13: an agent opened a live game's place with open_place on a machine where only people work in it" },
    applies: 'immediately',
    agentText: "Place {place} is on {label}'s Places agents can't open list in Settings, so open_place does not open it there.",
    appliesTo: ['open_place'],
    v2: 'new in v3',
  }),
];
