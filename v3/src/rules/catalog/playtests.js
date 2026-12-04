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
    id: 'playtests.warmupStartupGraceMs', title: 'Windows open at gateway start count as old', group,
    type: t.duration('ms', { min: 0 }), default: 60000, scopes: ['machine'], level: 'advanced',
    why: 'A window first listed this soon after the gateway started was already open, so Play there is not held.',
    learnedFrom: { ref: '9c90cb1' },
    appliesTo: play, v2: 'server.js:2427',
  }),
  defineRule({
    id: 'playtests.readyPollMs', title: 'Check for Play ready every', group,
    type: t.duration('ms', { min: 500 }), default: 4000, level: 'advanced',
    why: 'After start or stop, the gateway polls Studio so the agent gets one clean READY answer instead of a stream of errors.',
    appliesTo: play, v2: 'server.js:2229',
  }),
  defineRule({
    id: 'playtests.readyMaxMs', title: 'Wait for Play ready at most', group,
    type: t.duration('ms', { min: 0 }), default: 100000, scopes: ['machine'], level: 'advanced',
    why: 'Mode changes are slow on a loaded machine, but the call must answer before the agent client gives up.',
    appliesTo: play, v2: 'server.js:2222',
  }),
  defineRule({
    id: 'playtests.transitionTimeoutMs', title: 'Start/stop Play time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 300000, scopes: ['machine'], level: 'advanced',
    why: 'Mode changes can take minutes; timing out early would be worse than waiting.',
    appliesTo: play, v2: 'server.js:94-95',
  }),
  defineRule({
    id: 'playtests.transitionTools', title: 'Tools that change Play mode', group,
    type: t.list('string'), default: ['start_stop_play'], level: 'platform',
    why: 'These calls start or stop Play, so they get the Start/stop Play time limit, and a slow one adds no strike against its Studio.',
    appliesTo: play, v2: 'server.js:97 (MODE_TRANSITION_TOOLS)',
  }),
  defineRule({
    id: 'playtests.transitionSparesBackend', title: "A slow mode change never restarts the machine's link", group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: "Restarting the machine's Studio connection on a slow start or stop would kill the play session and every Studio there.",
    appliesTo: play, v2: 'server.js:2155-2162',
  }),
  defineRule({
    id: 'playtests.asyncStartPattern', title: 'Studio text meaning "Play is starting"', group,
    type: t.text(), default: "Start play hasn't finished yet", level: 'platform',
    why: 'Studio answers an accepted start with this error text; it means Play is starting, not a failure.',
    appliesTo: play, v2: 'server.js:2507-2509',
  }),
  defineRule({
    id: 'playtests.readyPatterns', title: 'Studio text meaning Play or Edit is ready', group,
    type: t.list(), default: ['server|client', 'edit'], level: 'platform',
    why: "Studio's state text names the datamodels; Server or Client means Play is up, Edit alone means back in Edit.",
    appliesTo: play, v2: 'server.js:2236-2237',
  }),
  defineRule({
    id: 'playtests.transientErrorHints', title: 'Explain "still starting" errors to agents', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Errors seen while Play is starting or stopping get a hint to wait, stop or queue instead of retrying blindly.',
    appliesTo: ['execute_luau', 'start_stop_play'], v2: 'server.js:97,2252-2273,2531',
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
    id: 'playtests.agentPlay.refuseQueue', title: 'Refuse queueing where Play is off', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Nobody waits for a turn that could never be used; the refusal is immediate and final.',
    learnedFrom: { ref: '28bec85' },
    appliesTo: queue, v2: 'server.js:2442-2444; lib/playtest-queue.js:16-19',
  }),
  defineRule({
    id: 'playtests.toolsChangeRefusesQueued', title: 'Turning Play off drops queued agents', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'When Play is switched off, agents already waiting there are told at once instead of waiting out their turn.',
    learnedFrom: { ref: '28bec85' },
    appliesTo: queue, v2: 'server.js:3174',
  }),
  defineRule({
    id: 'playtests.autoPick', title: 'Gateway may pick this machine for playtests', group,
    type: t.switch(), default: true, scopes: ['machine'], level: 'essential',
    why: "Keeps a person's own Studios out of the gateway's automatic picks; agents then playtest there only by naming one.",
    learnedFrom: { ref: 'e53bfad' },
    agentText: "Kept out of automatic picks: machine '{machine}' has autoPick off. Do not playtest here unless the user asked you to.",
    appliesTo: queue, v2: 'server.js:2383-2385,2393',
  }),
  defineRule({
    id: 'playtests.autoPick.skipUnresponsive', title: 'Never pick a Studio that is not answering', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A Studio that stopped answering would hold the agent in a turn it cannot use.',
    appliesTo: queue, v2: 'server.js:2394',
  }),
  defineRule({
    id: 'playtests.autoPick.skipUnknownPlace', title: 'Never pick a Studio whose game is unknown', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'The gateway must know which game a Studio holds before handing it to an agent testing a game.',
    appliesTo: queue, v2: 'server.js:2390,2396',
  }),
  defineRule({
    id: 'playtests.autoPick.refuseAmbiguousPlace', title: 'Refuse to guess the game', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'When the candidates hold more than one game, the agent must say which, so it never tests the wrong one.',
    agentText: "'ambiguous_place': pass place_id or universe_id.",
    appliesTo: queue, v2: 'lib/playtest-queue.js:372-384',
  }),
  defineRule({
    id: 'playtests.autoPick.maxMovesPerCall', title: 'Moves between Studios per call', group,
    type: t.number({ min: 1 }), default: 3, level: 'advanced',
    why: 'The gateway may move a waiting agent to a shorter queue, but not endlessly within one call.',
    appliesTo: queue, v2: 'lib/playtest-queue.js:422',
  }),

  // ---------------------------------------------------------------- the queue
  defineRule({
    id: 'playtests.queue.enforced', title: 'Block Play for agents who did not queue', group,
    type: t.switch(), default: false, level: 'advanced', enforcement: 'advised',
    why: 'The queue only orders agents that cooperate; start_stop_play itself is never refused for skipping it.',
    appliesTo: [...queue, ...play], v2: 'lib/playtest-queue.js:8-11,439-458',
  }),
  defineRule({
    id: 'playtests.queue.waitMs', title: 'One queue call waits', group,
    type: t.duration('ms', { min: 0 }), default: 100000, level: 'advanced',
    why: 'Long enough to save polling, short enough to answer before the agent client times out.',
    appliesTo: queue, v2: 'lib/playtest-queue.js:31 (playtest.waitMs)',
  }),
  defineRule({
    id: 'playtests.queue.maxWaitMs', title: 'Longest wait an agent may ask for', group,
    type: t.duration('ms', { min: 0 }), default: 110000, level: 'advanced',
    why: 'Agent clients usually give up around two minutes.',
    appliesTo: queue, v2: 'lib/playtest-queue.js:32',
  }),
  defineRule({
    id: 'playtests.queue.pollMs', title: 'Re-read Studio state every', group,
    type: t.duration('ms', { min: 500 }), default: 3000, level: 'advanced',
    why: 'The next turn starts soon after a playtest ends.',
    appliesTo: queue, v2: 'lib/playtest-queue.js:34,199',
  }),
  defineRule({
    id: 'playtests.queue.waitingTtlMs', title: 'Drop a ticket nobody polls after', group,
    type: t.duration('ms', { min: 1000 }), default: 60000, level: 'advanced',
    why: 'An agent that went away must not hold a place in line.',
    agentText: "'waiting': call again with your ticket (dropped after {seconds}s unpolled).",
    appliesTo: queue, v2: 'lib/playtest-queue.js:36,170-172',
  }),
  defineRule({
    id: 'playtests.queue.grantTtlMs', title: 'Start Play within this after your turn comes', group,
    type: t.duration('ms', { min: 1000 }), default: 120000, scopes: ['machine'], level: 'advanced',
    why: 'A turn that is never used passes to the next agent; a start already under way keeps it.',
    agentText: "'granted': start play within {seconds}s, stop it as soon as done.",
    appliesTo: queue, v2: 'lib/playtest-queue.js:38,186-187,444-445',
  }),
  defineRule({
    id: 'playtests.queue.endedMemory', title: 'Finished tickets remembered', group,
    type: t.number({ min: 0 }), default: 200, level: 'advanced',
    why: 'An agent polling late is told why its ticket ended instead of "unknown ticket".',
    appliesTo: queue, v2: 'lib/playtest-queue.js:41',
  }),
  defineRule({
    id: 'playtests.queue.labelMaxChars', title: 'Queue label length', group,
    type: t.number({ min: 1 }), default: 120, level: 'advanced',
    why: 'Labels show on the dashboard and in other agents\' answers, so they stay short.',
    appliesTo: queue, v2: 'lib/playtest-queue.js:299,408',
  }),
  defineRule({
    id: 'playtests.studioGoneEndsTurn', title: 'A closed Studio ends its playtest turn', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'When a Studio disappears, its holder and waiting tickets end so the queue does not stall.',
    learnedFrom: { ref: '1a76bfc' },
    appliesTo: queue, v2: 'server.js:1740; lib/playtest-queue.js:122-141',
  }),

  // ---------------------------------------------------------------- stopping Play
  defineRule({
    id: 'playtests.stopPlay.stopsRecordingFirst', title: 'Stopping Play stops a recording first', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A video_capture running when Play stops would be lost; it is stopped first and its result kept for the agent.',
    learnedFrom: { ref: '4d204a8' },
    appliesTo: [...play, 'video_capture'], v2: 'server.js:2487-2490; lib/video-capture.js:106-126',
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
    id: 'playtests.scripted.defaultCopies', title: 'Copies when the agent does not say', group,
    type: t.number({ min: 1 }), default: 1, level: 'advanced',
    why: 'One copy unless the agent asks to spread suites out.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:524',
  }),
  defineRule({
    id: 'playtests.scripted.openGapMs', title: 'Gap between scripted copy launches', group,
    type: t.duration('ms', { min: 0 }), default: 12000, scopes: ['machine'], safetyRail: true, level: 'advanced',
    why: 'Copies launched seconds apart can lose their Studio connection or race the Roblox sign-in.',
    learnedFrom: { ref: '1a76bfc' },
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:30,291-306 (one gap across the gateway)',
  }),
  defineRule({
    id: 'playtests.scripted.copyOpenWaitSeconds', title: 'Wait for a scripted copy to open', group,
    type: t.duration('s', { min: 0 }), default: 150, scopes: ['machine'], level: 'advanced',
    why: 'Downloading, delivering and opening a copy takes a couple of minutes on a busy machine.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:296',
  }),
  defineRule({
    id: 'playtests.scripted.freshCopyEveryRun', title: 'Always use a fresh copy', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A kept copy drifts from the saved place without the repo knowing, so every run opens a new one.',
    learnedFrom: { ref: '9effae8' },
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:3-5,315',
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
    id: 'playtests.scripted.unitTimeoutMs', title: 'Unit test run time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 120000, level: 'advanced',
    why: 'Unit tests run in Edit and should be quick; a hang must end.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:33',
  }),
  defineRule({
    id: 'playtests.scripted.injectTimeoutMs', title: 'Writing tests into the copy, time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 60000, level: 'advanced',
    why: 'Bounds the execute_luau call that writes the harness and tests into the copy.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:329',
  }),
  defineRule({
    id: 'playtests.scripted.readyCheckTimeoutMs', title: 'One harness-ready check, time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 40000, level: 'advanced',
    why: 'Bounds each execute_luau call that asks whether the harness is ready.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:360',
  }),
  defineRule({
    id: 'playtests.scripted.sendTimeoutMs', title: 'Sending the suite request, time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 30000, level: 'advanced',
    why: 'Bounds the execute_luau call that asks the harness to run the suites.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:372',
  }),
  defineRule({
    id: 'playtests.scripted.pollTimeoutMs', title: 'One result poll, time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 40000, level: 'advanced',
    why: 'Bounds each execute_luau call that reads suite results.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:376',
  }),
  defineRule({
    id: 'playtests.scripted.logsTimeoutMs', title: 'Reading console errors, time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 20000, level: 'advanced',
    why: 'Bounds the execute_luau call that collects console errors after a run.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:392',
  }),
  defineRule({
    id: 'playtests.scripted.turnWaitSeconds', title: 'Wait for a scripted playtest turn', group,
    type: t.duration('s', { min: 0 }), default: 100, level: 'advanced',
    why: 'A scripted run queues like any agent; each queue call waits this long.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:342',
  }),
  defineRule({
    id: 'playtests.scripted.turnRetries', title: 'Extra queue polls before giving up', group,
    type: t.number({ min: 0 }), default: 3, level: 'advanced',
    why: 'A copy waiting behind other agents gets a few more polls before the run fails.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:344',
  }),
  defineRule({
    id: 'playtests.scripted.maxErrors', title: 'Console errors kept per copy', group,
    type: t.number({ min: 0 }), default: 15, level: 'advanced',
    why: 'Enough errors to diagnose a failure without flooding the answer.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:40,205',
  }),
  defineRule({
    id: 'playtests.scripted.errorMaxChars', title: 'Length of each kept error', group,
    type: t.number({ min: 1 }), default: 400, level: 'advanced',
    why: 'Long stack traces are cut so the answer stays readable.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:202',
  }),
  defineRule({
    id: 'playtests.scripted.errorsFromBeforePlaySeconds', title: 'Collect errors from before Play started', group,
    type: t.duration('s', { min: 0 }), default: 5, level: 'advanced',
    why: 'Errors raised while Play was starting count toward the run.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:392',
  }),
  defineRule({
    id: 'playtests.scripted.unitsOnFirstCopyOnly', title: 'Unit tests and video on the first copy only', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Unit tests do not depend on Play, so running them once is enough.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:432-433',
  }),
  defineRule({
    id: 'playtests.scripted.unitsWithAllSuites', title: 'Run unit tests when all suites are asked for', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A full test pass includes the unit tests unless the agent says otherwise.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:419-421',
  }),
  defineRule({
    id: 'playtests.scripted.allMeansOnePerRepo', title: '"all" tests each repo once', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Several Rojo projects in one repo share the same tests, so one run per repo is enough.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:468-482',
  }),
  defineRule({
    id: 'playtests.scripted.shutdownWaitMs', title: 'On quit, wait for scripted copies to close', group,
    type: t.duration('ms', { min: 0 }), default: 15000, level: 'advanced',
    why: 'Copies a run opened are closed before the gateway exits, but quitting is never held for long.',
    appliesTo: scripted, v2: 'server.js:3331',
  }),
  defineRule({
    id: 'playtests.scripted.reportDir', title: 'Release-check report folder', group,
    type: t.text(), default: '~/.t3/userdata/attachments/release-checks', setupSpecific: true, level: 'advanced',
    why: 'Where the markdown and JSON report of a release check is written.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:34',
  }),
  defineRule({
    id: 'playtests.scripted.reportName', title: 'Report file name', group,
    type: t.text(), default: '<game>-YYYY-MM-DD-HHMM', level: 'advanced',
    why: 'Reports are named by game and local time so they sort by date.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:459-465',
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
  defineRule({
    id: 'playtests.scripted.layout.files', title: 'Harness file names', group,
    type: t.list(), default: ['Service.lua', 'Controller.lua', 'Runner.lua'], scopes: ['place'], setupSpecific: true, level: 'advanced',
    why: 'The harness modules the gateway injects from disk.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:76-82',
  }),
  defineRule({
    id: 'playtests.scripted.layout.testFolders', title: 'Test folders', group,
    type: t.list(), default: ['Units', 'Suites'], scopes: ['place'], setupSpecific: true, level: 'advanced',
    why: 'Unit tests run in Edit, suites run in Play; .server and .client scripts in them are skipped.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:86-88,104-153',
  }),
  defineRule({
    id: 'playtests.scripted.protocol.folder', title: 'Harness folder in the game', group,
    type: t.text(), default: 'ReplicatedStorage.PlayTest', scopes: ['place'], setupSpecific: true, level: 'advanced',
    why: 'The gateway talks to the harness through attributes (Request, Response) on this folder.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:160-191',
  }),
  defineRule({
    id: 'playtests.scripted.protocol.readyAttribute', title: 'Player attribute meaning "harness ready"', group,
    type: t.text(), default: 'PlayTestReady', scopes: ['place'], setupSpecific: true, level: 'advanced',
    why: 'Suites start only once the harness marks the test player ready and its character has spawned.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:160-171',
  }),
  defineRule({
    id: 'playtests.scripted.uncommittedIgnore', title: 'Changes not counted as uncommitted', group,
    type: t.text(), default: 'PlayTest/(Units|Suites)/', scopes: ['place'], setupSpecific: true, level: 'advanced',
    why: 'Test files being edited do not count as uncommitted game code in the report.',
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:260',
  }),
  defineRule({
    id: 'playtests.scripted.descriptionHint', title: 'Where agents learn the test layout', group,
    type: t.text(), default: 'Layout and format: the playtesting skill', setupSpecific: true, level: 'advanced',
    why: "run_playtest's description points agents at a skill that explains the harness layout.",
    appliesTo: scripted, v2: 'lib/scripted-playtests.js:516',
  }),
];
