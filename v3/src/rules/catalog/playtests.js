// @ts-check
// Playtests: the wait_for_playtest queue, start_stop_play, and run_playtest's
// scripted runs. Defaults are v2's code defaults (server.js,
// lib/playtest-queue.js, lib/scripted-playtests.js).
import { defineRule, t } from '../define.js';

const group = 'playtests';
const play = ['start_stop_play'];
const queue = ['wait_for_playtest'];
const scripted = ['run_playtest'];
const copies = ['open_test_copy', 'run_playtest'];

export default [
  // ---------------------------------------------------------------- starting Play
  defineRule({
    id: 'playtests.warmupSeconds', title: 'Play warm-up after a window opens', group,
    type: t.duration('s', { min: 0, max: 300 }), default: 30, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: 'Studio sometimes crashes when Play starts while a place it just opened is still loading, so a young window waits (0 off).',
    learnedFrom: { ref: '9c90cb1 (4% of starts within 30 s crashed vs 0.3% later)' },
    agentText: 'The gateway held this start for {seconds}s: the window had just connected, and Studio crashes when play starts while a place is still loading. No need to wait yourself.',
    appliesTo: play, v2: 'server.js:2413-2438 (playWarmupSeconds)',
  }),
  defineRule({
    id: 'playtests.transitionTimeoutMs', title: 'Start/stop Play time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 300000, scopes: ['machine'], level: 'advanced',
    why: 'Mode changes can take minutes; timing out early would be worse than waiting.',
    appliesTo: play, v2: 'server.js:94-95',
  }),

  // ---------------------------------------------------------------- where test copies go
  // src/core/playtestPick.js applies these (the user, 2026-12-04: playtests may
  // run on several machines).
  defineRule({
    id: 'playtests.allowed', title: 'Agents may open test copies here', group,
    type: t.switch(), default: false, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "Agents' test copies open only on machines where this is on, so nobody playtests on a PC someone is using; with it off everywhere, the hub plays. An ordinary per-machine permission, not a role (the user, 2026-12-04).",
    learnedFrom: { date: '2026-12-04', ref: '8185413, 9c90cb1; the user: playtests on several machines' },
    agentText: "Playtests are not allowed on '{machine}'. They go to {allowed}: leave out machine and open_test_copy picks one.",
    appliesTo: [...copies, 'instructions'],
    v2: 'server.js:1023-1027 (config.playtestMachine, one machine; unset, unknown or disabled = the hub); lib/test-copies.js:256-262',
  }),
  defineRule({
    id: 'playtests.hubWhenNoneAllowed', title: 'Hub plays when no machine allows playtests', group,
    type: t.switch(), default: true, level: 'essential',
    why: 'Until a machine allows playtests, test copies go to the hub, or to a machine the agent names, so a one-PC setup works out of the box.',
    agentText: 'No machine allows playtests, so no test copy was opened. Tell the user to turn on Allow playtests for a machine, or report the test as untested.',
    appliesTo: copies,
    v2: 'server.js:1023-1027 (no playtestMachine: the hub); lib/test-copies.js:256-258 (with the hub as tester, a named machine is not refused)',
  }),
  defineRule({
    id: 'playtests.hubWhenAllowedDown', title: 'Use the hub while no allowed machine can play', group,
    type: t.switch(), default: false, safetyRail: true, level: 'essential',
    why: 'When every machine that allows playtests is down, full or signed out, copies never go to the hub; agents wait or report the test as untested.',
    learnedFrom: { ref: '8185413' },
    agentText: "'{machine}' allows playtests but is not connected right now. Wait a minute and try again; if it stays down, tell the user. Do not playtest on {hub} or any other machine.",
    appliesTo: copies,
    v2: 'lib/test-copies.js:263; server.js:1020-1026',
  }),

  // ---------------------------------------------------------------- who may play where
  defineRule({
    id: 'playtests.agentPlay', title: 'Agents may start Play', group,
    type: t.switch(), default: true, scopes: ['machine'], level: 'essential',
    why: 'Turns agent playtests off on a machine whose Studio is in use by a person.',
    learnedFrom: { ref: '28bec85' },
    agentText: "Play is turned off for agents on '{target}'. This is final - do not queue, wait or retry. Pick another Studio whose agentPlay is true in list_roblox_studios, or ask the user to turn it back on.",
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

  // ---------------------------------------------------------------- the queue
  defineRule({
    id: 'playtests.queue.enforced', title: 'Block Play for agents who did not queue', group,
    type: t.switch(), default: false, level: 'advanced', enforcement: 'advised',
    why: 'The queue only orders agents that cooperate; start_stop_play itself is never refused for skipping it.',
    appliesTo: [...queue, ...play], v2: 'lib/playtest-queue.js:8-11,439-458',
  }),

  // ---------------------------------------------------------------- run_playtest
  defineRule({
    id: 'playtests.scripted.maxCopies', title: 'Scripted test copies at once', group,
    type: t.number({ min: 1 }), default: 3, scopes: ['machine'], level: 'essential',
    why: 'Suites spread over parallel copies finish sooner, but each copy is a full Studio on the playtest machine.',
    learnedFrom: { ref: '1a76bfc' },
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:29,524 (scriptedPlaytests.maxCopies; schema maximum 3)',
  }),
  defineRule({
    id: 'playtests.scripted.bootTimeoutMs', title: 'Test harness start time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 120000, scopes: ['machine'], level: 'advanced',
    why: 'From Play start to the harness reporting ready; a game that never boots must fail, not hang.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:31,358-363',
  }),
  defineRule({
    id: 'playtests.scripted.suiteTimeoutMs', title: 'Suite run time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 600000, level: 'advanced',
    why: "One copy's whole suite run must end even if a test hangs.",
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:32,375',
  }),
  defineRule({
    id: 'playtests.scripted.reportDir', title: 'Release-check report folder', group,
    type: t.text(), default: '~/.t3/userdata/attachments/release-checks', setupSpecific: true, level: 'advanced',
    why: 'Where the markdown and JSON report of a release check is written.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:34',
  }),
  defineRule({
    id: 'playtests.scripted.layout.serverDirs', title: 'Harness folders (server)', group,
    type: t.list(), default: ['src/Common/Server/Services/Core/PlayTest', 'src/Server/Services/Core/PlayTest'],
    scopes: ['place'], setupSpecific: true, level: 'advanced',
    why: "Where the game's repo keeps the server half of the test harness.",
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:37',
  }),
  defineRule({
    id: 'playtests.scripted.layout.clientDirs', title: 'Harness folders (client)', group,
    type: t.list(), default: ['src/Common/Client/Controllers/Core/PlayTest', 'src/Client/Controllers/Core/PlayTest'],
    scopes: ['place'], setupSpecific: true, level: 'advanced',
    why: "Where the game's repo keeps the client half of the test harness.",
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:38',
  }),
];
