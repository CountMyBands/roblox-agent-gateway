// @ts-check
// Playtests: where agents' test copies go and who may play where, per
// machine, the Play warm-up a slow PC needs, and run_playtest's copies per run
// and players per multiplayer test, and when an unused Play turn ends. The rest
// of the queue, start_stop_play's time limit and the hub fallbacks are fixed in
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
    why: 'A window that just opened waits this long before Play, so its place finishes loading first (0 off); a slow PC needs longer.',
    learnedFrom: { ref: '9c90cb1 (2026-11: 4% of starts within 30 s crashed vs 0.3% later); 2026-12-07 recheck: past 30 s the rate stays ~0.3% at any age, so a longer wait does not prevent the remaining crashes (PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES retries them)' },
    agentText: 'The gateway held this start for {seconds}s so the window that just connected could finish loading its place. No need to wait yourself.',
    appliesTo: play, v2: 'server.js:2413-2438 (playWarmupSeconds)',
  }),

  // ---------------------------------------------------------------- where test copies go
  // src/core/playtestPick.js applies these (the user, 2026-12-04: playtests may
  // run on several machines).
  defineRule({
    id: 'playtests.allowed', title: 'Playtests here', group,
    type: t.switch(), default: false, hubDefault: true, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: "Agents' test copies open, and wait_for_playtest picks Studios, only on machines where this is on, so nobody playtests on a PC someone is using; with it off everywhere, nothing plays. The hub has it on by default, with one test copy at a time (Test copies at once), so a one-PC install can playtest; other machines start off. Turn it on for every machine that should share the playtests; copies spread over them. An ordinary per-machine permission, not a role.",
    learnedFrom: { date: '2026-12-04', ref: "8185413, 9c90cb1, e53bfad; the user: playtests on several machines; autoPick merged in (Q2 B); 2026-12-07: never the hub or Second PC unless turned on; 2026-12-07 onboarding: \"by default allow 1 playtest slot on the hub machine\" (hubDefault; a stored value wins)" },
    agentText: "Playtests are not allowed on '{machine}'. They go to {allowed}: leave out machine and open_test_copy picks one. If something can only be tested on {where}, list it as untested and tell the user.",
    appliesTo: [...copies, ...queue, 'instructions'],
    v2: 'server.js:1023-1027 (config.playtestMachine, one machine; unset, unknown or disabled = the hub); lib/test-copies.js:256-262 (the last sentence: lib/test-copies.js:260, parity P26); server.js:2383-2385,2393 (backend autoPick)',
  }),
  defineRule({
    id: 'playtests.robloxAccount', title: 'Roblox account for playtests', group,
    type: t.text(), default: '', scopes: ['global', 'machine'], safetyRail: true, level: 'essential',
    why: "The Roblox account Studio must be signed into on a machine for its test copies: its user id or its name. Read from Studio's logs before every launch; a machine on another account takes no test copies (open_test_copy and run_playtest pass it over), a copy that opens there on another account is closed at once, and Devices shows it red. Empty: any signed-in account plays.",
    learnedFrom: { date: '2026-12-12', ref: 'The MacBook Studio signed into another account for 44 minutes and 28 copies (21 runs) ran on it unnoticed; the user: "its logged into the wrong account, invalidate all the tests"' },
    agentText: "Studio on '{machine}' is signed into {account}, not {expected} (the Roblox account set for its playtests): it takes no test copies until Studio there is signed into {expected}.",
    appliesTo: [...copies, 'Devices'],
    v2: 'none',
  }),
  defineRule({
    id: 'playtests.order', title: 'Playtest order', group,
    type: t.machines(), default: [], safetyRail: false, level: 'essential',
    why: "Which machine new test copies fill first. Empty: they spread evenly, each to the machine with the most room. A list: the first machine with Playtests here on and room under its Test copies at once takes the copy, and only a full one sends it to the next (a 2-player test the same way). Machines left off the list come after it. Keeps a machine someone is using free until the others are full.",
    learnedFrom: { date: '2026-12-07', ref: 'The user: "Can you add playtest priority settings … like i can pick where playtests go?" (a machine order)' },
    appliesTo: copies, v2: 'new in v3',
  }),
  // run_playtest's own cap, playtests.scriptedCopies ("Scripted test copies at once"), was merged into
  // testCopies.maxPerMachine ("Test copies at once") 2026-12-07 (the user: one cap for every copy).

  // ---------------------------------------------------------------- who may play where
  // Whether agents may start Play is the start_stop_play tool switch (tools.disabled,
  // everywhere or per machine), as in v2. Its own rule, playtests.agentPlay, was retired
  // 2026-12-04 (the user: remove it); src/features/playtests/agentPlay.js reads the switch.
  // Whether the gateway may pick a machine's Studios for wait_for_playtest is
  // "Playtests here" too: playtests.autoPick was merged into playtests.allowed
  // 2026-12-04 (the user, Q2 B).

  // ---------------------------------------------------------------- the playtest queue
  // An unused Play turn ends after testCopies.idleCloseMinutes, the one idle time for copies and turns
  // (the user 2026-12-10: "B, share the setting"; playtests.queue.idleTurnMinutes is gone, rules schema 9).

  // ---------------------------------------------------------------- run_playtest's release checks
  defineRule({
    id: 'playtests.scripted.maxCopiesPerRun', title: 'Copies per run', group,
    type: t.number({ min: 1, max: 12 }), default: 3, level: 'advanced',
    why: "The most test copies one run_playtest spreads its suites over at once (its copies argument). Each copy still counts toward its machine's Test copies at once.",
    learnedFrom: { ref: '1a76bfc; the user 2026-12-07: a setting, not a fixed limit' },
    appliesTo: ['run_playtest'], v2: 'lib/scripted-playtests.js:29,524 (scriptedPlaytests.maxCopies; schema maximum 3)',
  }),
  defineRule({
    id: 'playtests.scripted.maxClients', title: 'Players in a multiplayer test', group,
    type: t.number({ min: 1, max: 8 }), default: 2, level: 'advanced',
    why: "The most players a multiplayer suite plays with (a suite's '-- clients = N' line, or run_playtest's clients). A suite asking for more plays with this many. The server and its players take this many plus one of the machine's Test copies at once.",
    learnedFrom: { date: '2026-12-06', ref: 'a server plus 2 players was the most the playtest Mac held without memory pressure; the user 2026-12-07: a setting, not a fixed limit' },
    appliesTo: ['run_playtest'], v2: 'new in v3',
  }),
  defineRule({
    id: 'playtests.scripted.reportDir', title: 'Release-check reports folder', group,
    type: t.text(), default: '', level: 'advanced',
    why: "Where run_playtest writes a release check's report (markdown and JSON); empty puts it in release-checks in the gateway's data folder. ~ is the home folder.",
    appliesTo: ['run_playtest'], v2: 'lib/scripted-playtests.js:34 (scriptedPlaytests.reportDir)',
  }),
  defineRule({
    id: 'playtests.transitionWaitSeconds', title: 'Wait for Play to start or stop', group,
    type: t.duration('s', { min: 0, max: 100 }), default: 30, scopes: ['global', 'machine'], level: 'advanced',
    why: 'While start_stop_play is starting or stopping Play in a Studio, an agent’s execute_luau, search_game_tree or script_read there waits up to this long for Play to be ready (or Edit to be back), then runs (0 off: sent at once). Sent mid-transition they fail on a missing datamodel or time out.',
    learnedFrom: { date: '2026-12-11', ref: '10x plan F3: calls sent while Play started failed or timed out and were retried' },
    appliesTo: ['execute_luau', 'search_game_tree', 'script_read'], v2: 'new in v3',
  }),
  defineRule({
    id: 'playtests.scripted.answerChars', title: 'Length of a test run’s answer', group,
    type: t.number({ min: 500, max: 60000 }), default: 3000, level: 'advanced',
    why: "A finished run_playtest answers its verdict and counts, then its failing case lines first, console errors next and passing lines only with verbose, up to about this many characters; playtest_result {run, from} pages the rest and full_answer names the whole answer's file on the hub. Longer answers cost the agent more context on every read; agents cut long ones off and asked again.",
    learnedFrom: { date: '2026-12-11', ref: '10x plan D3: result_of answers ran p50 6 K, p90 29 K, max 61 K characters; about 1,047 near-instant re-reads to see failure lines' },
    appliesTo: ['run_playtest', 'playtest_result'], v2: 'new in v3',
  }),
  defineRule({
    id: 'playtests.scripted.collectWaitSeconds', title: 'Wait for a run’s answer', group,
    type: t.duration('s', { min: 0, max: 900 }), default: 300, level: 'advanced',
    why: "How long one run_playtest result_of call waits for a background run to end when the agent gives no wait_seconds; it answers the moment the run ends. Longer means fewer calls for a long run; shorter means a message sent to the agent meanwhile reaches it sooner, since it waits until the call answers. At most 900 (PLAYTESTS_SCRIPTED_RESULT_OF_WAIT_SECONDS).",
    learnedFrom: { date: '2026-12-09', ref: 'the user via Daily Usage: a blocking wait over MCP, default about 5 min, because messages to the agent queue until the call returns' },
    appliesTo: ['run_playtest'], v2: 'new in v3',
  }),
];
