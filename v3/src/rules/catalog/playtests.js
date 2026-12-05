// @ts-check
// Playtests: where agents' test copies go and who may play where, per
// machine, plus the Play warm-up a slow PC needs. The queue, start_stop_play's
// time limit, the hub fallbacks and run_playtest's limits are fixed in
// src/constants/playtests.js.
import { defineRule, t } from '../define.js';

const group = 'playtests';
const play = ['start_stop_play'];
const queue = ['wait_for_playtest'];
const copies = ['open_test_copy', 'run_playtest'];

export default [
  // ---------------------------------------------------------------- starting Play
  defineRule({
    id: 'playtests.warmupSeconds', title: 'Play warm-up after a window opens', group,
    type: t.duration('s', { min: 0, max: 300 }), default: 30, scopes: ['global', 'machine'], safetyRail: true, level: 'essential',
    why: 'Studio sometimes crashes when Play starts while a place it just opened is still loading, so a young window waits (0 off); a slow PC needs longer.',
    learnedFrom: { ref: '9c90cb1 (4% of starts within 30 s crashed vs 0.3% later)' },
    agentText: 'The gateway held this start for {seconds}s: the window had just connected, and Studio crashes when play starts while a place is still loading. No need to wait yourself.',
    appliesTo: play, v2: 'server.js:2413-2438 (playWarmupSeconds)',
  }),

  // ---------------------------------------------------------------- where test copies go
  // src/core/playtestPick.js applies these (the user, 2026-12-04: playtests may
  // run on several machines).
  defineRule({
    id: 'playtests.allowed', title: 'Agents may open test copies here', group,
    type: t.switch(), default: false, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "Agents' test copies open only on machines where this is on, so nobody playtests on a PC someone is using; with it off everywhere, the hub plays. An ordinary per-machine permission, not a role.",
    learnedFrom: { date: '2026-12-04', ref: '8185413, 9c90cb1; the user: playtests on several machines' },
    agentText: "Playtests are not allowed on '{machine}'. They go to {allowed}: leave out machine and open_test_copy picks one. If something can only be tested on {where}, list it as untested and tell the user.",
    appliesTo: [...copies, 'instructions'],
    v2: 'server.js:1023-1027 (config.playtestMachine, one machine; unset, unknown or disabled = the hub); lib/test-copies.js:256-262 (the last sentence: lib/test-copies.js:260, parity P26)',
  }),

  // ---------------------------------------------------------------- who may play where
  defineRule({
    id: 'playtests.agentPlay', title: 'Agents may start Play', group,
    type: t.switch(), default: true, scopes: ['global', 'machine'], level: 'essential',
    why: 'Turns agent playtests off on a machine whose Studio is in use by a person.',
    learnedFrom: { ref: '28bec85' },
    agentText: "Play is turned off for agents on '{target}'. This is final - do not queue, wait or retry. Pick another Studio whose agentPlay is true in list_roblox_studios, or ask the user to turn it back on for '{machine}' (Settings › Agents may start Play on '{machine}').",
    appliesTo: [...play, ...queue], v2: 'server.js:2353-2377 (disabledTools <m>:start_stop_play); lib/playtest-queue.js:99-109',
  }),
  defineRule({
    id: 'playtests.autoPick', title: 'Gateway may pick this machine for playtests', group,
    type: t.switch(), default: true, scopes: ['machine'], level: 'essential',
    why: "Keeps a person's own Studios out of the gateway's automatic picks; agents then playtest there only by naming one.",
    learnedFrom: { ref: 'e53bfad' },
    agentText: "Kept out of automatic picks: machine '{machine}' has autoPick off. Do not playtest here unless the user asked you to.",
    appliesTo: queue, v2: 'server.js:2383-2385,2393',
  }),

  // ---------------------------------------------------------------- run_playtest's release checks
  defineRule({
    id: 'playtests.scripted.reportDir', title: 'Release-check reports folder', group,
    type: t.text(), default: '', level: 'advanced',
    why: "Where run_playtest writes a release check's report (markdown and JSON); empty puts it in release-checks in the gateway's data folder. ~ is the home folder.",
    appliesTo: ['run_playtest'], v2: 'lib/scripted-playtests.js:34 (scriptedPlaytests.reportDir)',
  }),
];
