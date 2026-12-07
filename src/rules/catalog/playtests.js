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
    id: 'playtests.allowed', title: 'Playtests here', group,
    type: t.switch(), default: false, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "Agents' test copies open, and wait_for_playtest picks Studios, only on machines where this is on, so nobody playtests on a PC someone is using; with it off everywhere, nothing plays, the hub included. Turn it on for every machine that should share the playtests; copies spread over them. An ordinary per-machine permission, not a role.",
    learnedFrom: { date: '2026-12-04', ref: "8185413, 9c90cb1, e53bfad; the user: playtests on several machines; autoPick merged in (Q2 B); 2026-12-07: never the hub or Second PC unless turned on" },
    agentText: "Playtests are not allowed on '{machine}'. They go to {allowed}: leave out machine and open_test_copy picks one. If something can only be tested on {where}, list it as untested and tell the user.",
    appliesTo: [...copies, ...queue, 'instructions'],
    v2: 'server.js:1023-1027 (config.playtestMachine, one machine; unset, unknown or disabled = the hub); lib/test-copies.js:256-262 (the last sentence: lib/test-copies.js:260, parity P26); server.js:2383-2385,2393 (backend autoPick)',
  }),
  defineRule({
    id: 'playtests.scriptedCopies', title: 'Scripted test copies at once', group,
    type: t.number({ min: 1, max: 12 }), default: 3, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "How many of run_playtest's copies one machine runs at once (a 2-player test counts as 3: a server and its players). Each machine with Playtests here on has its own; a run's copies, and all of a multi-client test's, stay on one machine. More than the machine's memory holds makes every copy crawl.",
    learnedFrom: { date: '2026-12-07', ref: 'v2 maxCopies 3 on the 24 GB Mac (11 copies swap-saturated it 2026-12-04); per machine for home-pc and the laptops' },
    appliesTo: ['run_playtest'], v2: 'lib/scripted-playtests.js (MAX_COPIES 3, one machine)',
  }),

  // ---------------------------------------------------------------- who may play where
  // Whether agents may start Play is the start_stop_play tool switch (tools.disabled,
  // everywhere or per machine), as in v2. Its own rule, playtests.agentPlay, was retired
  // 2026-12-04 (the user: remove it); store.js migrates a stored "off" onto the switch and
  // src/features/playtests/agentPlay.js reads the switch.
  // Whether the gateway may pick a machine's Studios for wait_for_playtest is
  // "Playtests here" too: playtests.autoPick was merged into playtests.allowed
  // 2026-12-04 (the user, Q2 B); store.js migrates a stored "off" onto it.

  // ---------------------------------------------------------------- run_playtest's release checks
  defineRule({
    id: 'playtests.scripted.reportDir', title: 'Release-check reports folder', group,
    type: t.text(), default: '', level: 'advanced',
    why: "Where run_playtest writes a release check's report (markdown and JSON); empty puts it in release-checks in the gateway's data folder. ~ is the home folder.",
    appliesTo: ['run_playtest'], v2: 'lib/scripted-playtests.js:34 (scriptedPlaytests.reportDir)',
  }),
];
