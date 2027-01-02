// @ts-check
// Playtests: where agents' test copies go and who may play where, per
// machine, the Play warm-up a slow PC needs, and run_playtest's copies per run
// and players per multiplayer test, and when an unused Play turn ends. The rest
// of the queue, start_stop_play's time limit and the hub fallbacks are fixed in
// src/constants/playtests.js.
import { defineRule, t } from '../define.js';
import { PLAYTESTS_MACHINE_OUT_TEXT } from '../../constants/playtests.js';

const group = 'playtests';
const play = ['start_stop_play'];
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
  // run on several machines). Which machines take copies at all is each machine's
  // Mode (machines.mode in machines.js; it replaced playtests.allowed, "Playtests here", 2026-12-19).
  defineRule({
    id: 'playtests.order', title: 'Playtest order', group,
    type: t.machines(), default: [], safetyRail: false, level: 'essential',
    why: "Which machine new test copies fill first. Empty: they spread evenly, each to the machine with the most room. A list: the first machine in Playtests or Both mode with room under its Test copies at once takes the copy, and only a full one sends it to the next (a 2-player test the same way). Machines left off the list come after it. Between machines in the same place, an overloaded one comes last. Keeps a machine someone is using free until the others are full.",
    learnedFrom: { date: '2026-12-07', ref: 'The user: "Can you add playtest priority settings … like i can pick where playtests go?" (a machine order)' },
    appliesTo: copies, v2: 'new in v3',
  }),
  defineRule({
    id: 'playtests.placesAgentsCantPlaytest', title: "Places agents can't playtest", group,
    type: t.list('placeId'), default: [], scopes: ['global'], safetyRail: true, level: 'essential',
    why: "Published places agents never make a test copy of or start Play in, on any machine, by place id: one so large that every copy fills a machine's memory, say. Copies opened only to look count too. Your own Studios and clicks are not affected. Only you change this list, here.",
    learnedFrom: { date: '2026-12-29', ref: 'the user 2026-12-29: "ban playtests from the map place, they take up too much memory. if an agent wants to test something its going to have to isolate it"' },
    applies: 'immediately',
    agentText: "Place {place} is on the Places agents can't playtest list in Settings: it is off limits for playtests and test copies on every machine, copies opened only to look included. Test the piece by itself instead: put it in a test copy of another place of the game.",
    appliesTo: [...copies, ...play],
    v2: 'new in v3',
  }),
  defineRule({
    id: 'playtests.takeOutFailingMachines', title: 'Take failing machines out of playtests', group,
    type: t.switch(), default: true, scopes: ['global', 'machine'], safetyRail: false, level: 'advanced',
    why: 'On: a machine that fails twice in a row to open and connect a test copy, or to get a multiplayer test’s server and players up, is tried with an empty place before it gets another playtest (after failed multiplayer tests, with a server and two players in it). If that works, the machine is fine and the failure is put down to the game. If it fails too, the machine gets no more playtests until a later try works; the tries come after longer and longer gaps. With every machine out, test runs wait and say why. Off: it keeps getting playtests, and one already out goes straight back.',
    learnedFrom: { date: '2026-12-28', ref: 'the user approved the playtest overhaul’s step 1: a failing machine is taken out by itself' },
    agentText: PLAYTESTS_MACHINE_OUT_TEXT,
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
    why: "The most players a multiplayer suite plays with (a suite's '-- clients = N' line, or run_playtest's clients). A suite asking for more plays with this many. The server and its players each take one of the machine's Test copies at once, so 2 players take 3.",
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
    id: 'playtests.scripted.settleSeconds', title: 'Wait for a project folder to settle', group,
    type: t.duration('s', { min: 0, max: 300 }), default: 20, level: 'advanced',
    why: "run_playtest copies the project's code once as it starts and tests only that copy. When files change while it is being copied it copies those again. After this long it looks less often, for as long as the run waits in line anyway; a folder that never stood still until its copy was free ends the run untested, naming the files.",
    learnedFrom: { date: '2026-12-28', ref: 'the user approved the playtest overhaul’s step 2: every run tests one frozen, verified set of code' },
    appliesTo: ['run_playtest'], v2: 'new in v3',
  }),
  defineRule({
    id: 'playtests.scripted.exportsMaxMb', title: 'Disk for frozen test code', group,
    type: t.number({ min: 100, max: 100000 }), default: 2048, level: 'advanced',
    why: "The most disk (MB) the frozen code of all test runs going now may take in the gateway's data folder. Files with the same content are stored once, so many runs of one game take little more than one; each is deleted when its run ends. A run that would go over ends untested and says so.",
    learnedFrom: { date: '2026-12-28', ref: 'the user approved the playtest overhaul’s step 2: a cap on the disk its copies use' },
    appliesTo: ['run_playtest'], v2: 'new in v3',
  }),
  defineRule({
    id: 'playtests.scripted.baseBranch', title: 'Base branch for change runs', group,
    type: t.text(), default: 'main', level: 'advanced',
    why: 'The branch run_playtest fetches from origin when it is given change (or source_dir) and puts those files on. Empty is main.',
    learnedFrom: { date: '2026-12-28', ref: 'the user approved the playtest overhaul’s step 2: a change is tested on the newest main' },
    appliesTo: ['run_playtest'], v2: 'new in v3',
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
