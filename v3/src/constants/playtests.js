// @ts-check
// Fixed values for playtests: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/playtests.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

// ---------------------------------------------------------------- starting Play

/**
 * Windows open at gateway start count as old (ms).
 *
 * Why: A window first listed this soon after the gateway started was already open, so Play there is not held.
 * v2: server.js:2427
 * Learned from: 9c90cb1
 * Applies to: start_stop_play
 * Was the fixed rule playtests.warmupStartupGraceMs.
 */
export const PLAYTESTS_WARMUP_STARTUP_GRACE_MS = 60_000;

/**
 * Check for Play ready every (ms).
 *
 * Why: After start or stop, the gateway polls Studio so the agent gets one clean READY answer instead of a stream of errors.
 * v2: server.js:2229
 * Applies to: start_stop_play
 * Was the fixed rule playtests.readyPollMs.
 */
export const PLAYTESTS_READY_POLL_MS = 4000;

/**
 * Wait for Play ready at most (ms).
 *
 * Why: Mode changes are slow on a loaded machine, but the call must answer before the agent client gives up.
 * v2: server.js:2222
 * Applies to: start_stop_play
 * Was the fixed rule playtests.readyMaxMs.
 */
export const PLAYTESTS_READY_MAX_MS = 100_000;

/**
 * Tools that change Play mode.
 *
 * Why: These calls start or stop Play, so they get the Start/stop Play time limit, and a slow one adds no strike against its Studio.
 * v2: server.js:97 (MODE_TRANSITION_TOOLS)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: start_stop_play
 * Was the fixed rule playtests.transitionTools.
 */
export const PLAYTESTS_TRANSITION_TOOLS = Object.freeze(['start_stop_play']);

/**
 * A slow mode change never restarts the machine's link.
 *
 * Why: Restarting the machine's Studio connection on a slow start or stop would kill the play session and every Studio there.
 * v2: server.js:2155-2162
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: start_stop_play
 * Was the fixed rule playtests.transitionSparesBackend.
 */
export const PLAYTESTS_TRANSITION_SPARES_BACKEND = true;

/**
 * Studio text meaning "Play is starting".
 *
 * Why: Studio answers an accepted start with this error text; it means Play is starting, not a failure.
 * v2: server.js:2507-2509
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: start_stop_play
 * Was the fixed rule playtests.asyncStartPattern.
 */
export const PLAYTESTS_ASYNC_START_PATTERN = "Start play hasn't finished yet";

/**
 * Studio text meaning Play or Edit is ready.
 *
 * Why: Studio's state text names the datamodels; Server or Client means Play is up, Edit alone means back in Edit.
 * v2: server.js:2236-2237
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: start_stop_play
 * Was the fixed rule playtests.readyPatterns.
 */
export const PLAYTESTS_READY_PATTERNS = Object.freeze(['server|client', 'edit']);

/**
 * Explain "still starting" errors to agents.
 *
 * Why: Errors seen while Play is starting or stopping get a hint to wait, stop or queue instead of retrying blindly.
 * v2: server.js:97,2252-2273,2531
 * Applies to: execute_luau, start_stop_play
 * Was the fixed rule playtests.transientErrorHints.
 */
export const PLAYTESTS_TRANSIENT_ERROR_HINTS = true;

// ---------------------------------------------------------------- who may play where

/**
 * Refuse queueing where Play is off.
 *
 * Why: Nobody waits for a turn that could never be used; the refusal is immediate and final.
 * v2: server.js:2442-2444; lib/playtest-queue.js:16-19
 * Learned from: 28bec85
 * Applies to: wait_for_playtest
 * Was the fixed rule playtests.agentPlay.refuseQueue.
 */
export const PLAYTESTS_AGENT_PLAY_REFUSE_QUEUE = true;

/**
 * Turning Play off drops queued agents.
 *
 * Why: When Play is switched off, agents already waiting there are told at once instead of waiting out their turn.
 * v2: server.js:3174
 * Learned from: 28bec85
 * Applies to: wait_for_playtest
 * Was the fixed rule playtests.toolsChangeRefusesQueued.
 */
export const PLAYTESTS_TOOLS_CHANGE_REFUSES_QUEUED = true;

/**
 * Never pick a Studio that is not answering.
 *
 * Why: A Studio that stopped answering would hold the agent in a turn it cannot use.
 * v2: server.js:2394
 * Applies to: wait_for_playtest
 * Was the fixed rule playtests.autoPick.skipUnresponsive.
 */
export const PLAYTESTS_AUTO_PICK_SKIP_UNRESPONSIVE = true;

/**
 * Never pick a Studio whose game is unknown.
 *
 * Why: The gateway must know which game a Studio holds before handing it to an agent testing a game.
 * v2: server.js:2390,2396
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: wait_for_playtest
 * Was the fixed rule playtests.autoPick.skipUnknownPlace.
 */
export const PLAYTESTS_AUTO_PICK_SKIP_UNKNOWN_PLACE = true;

/**
 * Refuse to guess the game.
 *
 * Why: When the candidates hold more than one game, the agent must say which, so it never tests the wrong one.
 * v2: lib/playtest-queue.js:372-384
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: wait_for_playtest
 * Agents are told: PLAYTESTS_AUTO_PICK_REFUSE_AMBIGUOUS_PLACE_TEXT.
 * Was the fixed rule playtests.autoPick.refuseAmbiguousPlace.
 */
export const PLAYTESTS_AUTO_PICK_REFUSE_AMBIGUOUS_PLACE = true;

/**
 * What agents are told when PLAYTESTS_AUTO_PICK_REFUSE_AMBIGUOUS_PLACE acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule playtests.autoPick.refuseAmbiguousPlace.
 */
export const PLAYTESTS_AUTO_PICK_REFUSE_AMBIGUOUS_PLACE_TEXT = "'ambiguous_place': pass place_id or universe_id.";

/**
 * Moves between Studios per call.
 *
 * Why: The gateway may move a waiting agent to a shorter queue, but not endlessly within one call.
 * v2: lib/playtest-queue.js:422
 * Applies to: wait_for_playtest
 * Was the fixed rule playtests.autoPick.maxMovesPerCall.
 */
export const PLAYTESTS_AUTO_PICK_MAX_MOVES_PER_CALL = 3;

// ---------------------------------------------------------------- the queue

/**
 * One queue call waits (ms).
 *
 * Why: Long enough to save polling, short enough to answer before the agent client times out.
 * v2: lib/playtest-queue.js:31 (playtest.waitMs)
 * Applies to: wait_for_playtest
 * Was the fixed rule playtests.queue.waitMs.
 */
export const PLAYTESTS_QUEUE_WAIT_MS = 100_000;

/**
 * Longest wait an agent may ask for (ms).
 *
 * Why: Agent clients usually give up around two minutes.
 * v2: lib/playtest-queue.js:32
 * Applies to: wait_for_playtest
 * Was the fixed rule playtests.queue.maxWaitMs.
 */
export const PLAYTESTS_QUEUE_MAX_WAIT_MS = 110_000;

/**
 * Re-read Studio state every (ms).
 *
 * Why: The next turn starts soon after a playtest ends.
 * v2: lib/playtest-queue.js:34,199
 * Applies to: wait_for_playtest
 * Was the fixed rule playtests.queue.pollMs.
 */
export const PLAYTESTS_QUEUE_POLL_MS = 3000;

/**
 * Drop a ticket nobody polls after (ms).
 *
 * Why: An agent that went away must not hold a place in line.
 * v2: lib/playtest-queue.js:36,170-172
 * Applies to: wait_for_playtest
 * Agents are told: PLAYTESTS_QUEUE_WAITING_TTL_MS_TEXT.
 * Was the fixed rule playtests.queue.waitingTtlMs.
 */
export const PLAYTESTS_QUEUE_WAITING_TTL_MS = 60_000;

/**
 * What agents are told when PLAYTESTS_QUEUE_WAITING_TTL_MS acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule playtests.queue.waitingTtlMs.
 */
export const PLAYTESTS_QUEUE_WAITING_TTL_MS_TEXT = "'waiting': call again with your ticket (dropped after {seconds}s unpolled).";

/**
 * Start Play within this after your turn comes (ms).
 *
 * Why: A turn that is never used passes to the next agent; a start already under way keeps it.
 * v2: lib/playtest-queue.js:38,186-187,444-445
 * Applies to: wait_for_playtest
 * Agents are told: PLAYTESTS_QUEUE_GRANT_TTL_MS_TEXT.
 * Was the fixed rule playtests.queue.grantTtlMs.
 */
export const PLAYTESTS_QUEUE_GRANT_TTL_MS = 120_000;

/**
 * What agents are told when PLAYTESTS_QUEUE_GRANT_TTL_MS acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule playtests.queue.grantTtlMs.
 */
export const PLAYTESTS_QUEUE_GRANT_TTL_MS_TEXT = "'granted': start play within {seconds}s, stop it as soon as done.";

/**
 * Finished tickets remembered.
 *
 * Why: An agent polling late is told why its ticket ended instead of "unknown ticket".
 * v2: lib/playtest-queue.js:41
 * Applies to: wait_for_playtest
 * Was the fixed rule playtests.queue.endedMemory.
 */
export const PLAYTESTS_QUEUE_ENDED_MEMORY = 200;

/**
 * Queue label length.
 *
 * Why: Labels show on the dashboard and in other agents' answers, so they stay short.
 * v2: lib/playtest-queue.js:299,408
 * Applies to: wait_for_playtest
 * Was the fixed rule playtests.queue.labelMaxChars.
 */
export const PLAYTESTS_QUEUE_LABEL_MAX_CHARS = 120;

/**
 * A closed Studio ends its playtest turn.
 *
 * Why: When a Studio disappears, its holder and waiting tickets end so the queue does not stall.
 * v2: server.js:1740; lib/playtest-queue.js:122-141
 * Learned from: 1a76bfc
 * Applies to: wait_for_playtest
 * Was the fixed rule playtests.studioGoneEndsTurn.
 */
export const PLAYTESTS_STUDIO_GONE_ENDS_TURN = true;

// ---------------------------------------------------------------- stopping Play

/**
 * Stopping Play stops a recording first.
 *
 * Why: A video_capture running when Play stops would be lost; it is stopped first and its result kept for the agent.
 * v2: server.js:2487-2490; lib/video-capture.js:106-126
 * Learned from: 4d204a8
 * Applies to: start_stop_play, video_capture
 * Was the fixed rule playtests.stopPlay.stopsRecordingFirst.
 */
export const PLAYTESTS_STOP_PLAY_STOPS_RECORDING_FIRST = true;

// ---------------------------------------------------------------- run_playtest

/**
 * Copies when the agent does not say.
 *
 * Why: One copy unless the agent asks to spread suites out.
 * v2: lib/scripted-playtests.js:524
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.defaultCopies.
 */
export const PLAYTESTS_SCRIPTED_DEFAULT_COPIES = 1;

/**
 * Gap between scripted copy launches (ms).
 *
 * Why: Copies launched seconds apart can lose their Studio connection or race the Roblox sign-in.
 * v2: lib/scripted-playtests.js:30,291-306 (one gap across the gateway)
 * Learned from: 1a76bfc
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.openGapMs.
 */
export const PLAYTESTS_SCRIPTED_OPEN_GAP_MS = 12_000;

/**
 * Wait for a scripted copy to open (s).
 *
 * Why: Downloading, delivering and opening a copy takes a couple of minutes on a busy machine.
 * v2: lib/scripted-playtests.js:296
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.copyOpenWaitSeconds.
 */
export const PLAYTESTS_SCRIPTED_COPY_OPEN_WAIT_SECONDS = 150;

/**
 * Always use a fresh copy.
 *
 * Why: A kept copy drifts from the saved place without the repo knowing, so every run opens a new one.
 * v2: lib/scripted-playtests.js:3-5,315
 * Learned from: 9effae8
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.freshCopyEveryRun.
 */
export const PLAYTESTS_SCRIPTED_FRESH_COPY_EVERY_RUN = true;

/**
 * Unit test run time limit (ms).
 *
 * Why: Unit tests run in Edit and should be quick; a hang must end.
 * v2: lib/scripted-playtests.js:33
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.unitTimeoutMs.
 */
export const PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS = 120_000;

/**
 * Writing tests into the copy, time limit (ms).
 *
 * Why: Bounds the execute_luau call that writes the harness and tests into the copy.
 * v2: lib/scripted-playtests.js:329
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.injectTimeoutMs.
 */
export const PLAYTESTS_SCRIPTED_INJECT_TIMEOUT_MS = 60_000;

/**
 * One harness-ready check, time limit (ms).
 *
 * Why: Bounds each execute_luau call that asks whether the harness is ready.
 * v2: lib/scripted-playtests.js:360
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.readyCheckTimeoutMs.
 */
export const PLAYTESTS_SCRIPTED_READY_CHECK_TIMEOUT_MS = 40_000;

/**
 * Sending the suite request, time limit (ms).
 *
 * Why: Bounds the execute_luau call that asks the harness to run the suites.
 * v2: lib/scripted-playtests.js:372
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.sendTimeoutMs.
 */
export const PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS = 30_000;

/**
 * One result poll, time limit (ms).
 *
 * Why: Bounds each execute_luau call that reads suite results.
 * v2: lib/scripted-playtests.js:376
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.pollTimeoutMs.
 */
export const PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS = 40_000;

/**
 * Reading console errors, time limit (ms).
 *
 * Why: Bounds the execute_luau call that collects console errors after a run.
 * v2: lib/scripted-playtests.js:392
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.logsTimeoutMs.
 */
export const PLAYTESTS_SCRIPTED_LOGS_TIMEOUT_MS = 20_000;

/**
 * Wait for a scripted playtest turn (s).
 *
 * Why: A scripted run queues like any agent; each queue call waits this long.
 * v2: lib/scripted-playtests.js:342
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.turnWaitSeconds.
 */
export const PLAYTESTS_SCRIPTED_TURN_WAIT_SECONDS = 100;

/**
 * Extra queue polls before giving up.
 *
 * Why: A copy waiting behind other agents gets a few more polls before the run fails.
 * v2: lib/scripted-playtests.js:344
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.turnRetries.
 */
export const PLAYTESTS_SCRIPTED_TURN_RETRIES = 3;

/**
 * Console errors kept per copy.
 *
 * Why: Enough errors to diagnose a failure without flooding the answer.
 * v2: lib/scripted-playtests.js:40,205
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.maxErrors.
 */
export const PLAYTESTS_SCRIPTED_MAX_ERRORS = 15;

/**
 * Length of each kept error.
 *
 * Why: Long stack traces are cut so the answer stays readable.
 * v2: lib/scripted-playtests.js:202
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.errorMaxChars.
 */
export const PLAYTESTS_SCRIPTED_ERROR_MAX_CHARS = 400;

/**
 * Collect errors from before Play started (s).
 *
 * Why: Errors raised while Play was starting count toward the run.
 * v2: lib/scripted-playtests.js:392
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.errorsFromBeforePlaySeconds.
 */
export const PLAYTESTS_SCRIPTED_ERRORS_FROM_BEFORE_PLAY_SECONDS = 5;

/**
 * Unit tests and video on the first copy only.
 *
 * Why: Unit tests do not depend on Play, so running them once is enough.
 * v2: lib/scripted-playtests.js:432-433
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.unitsOnFirstCopyOnly.
 */
export const PLAYTESTS_SCRIPTED_UNITS_ON_FIRST_COPY_ONLY = true;

/**
 * Run unit tests when all suites are asked for.
 *
 * Why: A full test pass includes the unit tests unless the agent says otherwise.
 * v2: lib/scripted-playtests.js:419-421
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.unitsWithAllSuites.
 */
export const PLAYTESTS_SCRIPTED_UNITS_WITH_ALL_SUITES = true;

/**
 * "all" tests each repo once.
 *
 * Why: Several Rojo projects in one repo share the same tests, so one run per repo is enough.
 * v2: lib/scripted-playtests.js:468-482
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.allMeansOnePerRepo.
 */
export const PLAYTESTS_SCRIPTED_ALL_MEANS_ONE_PER_REPO = true;

/**
 * On quit, wait for scripted copies to close (ms).
 *
 * Why: Copies a run opened are closed before the gateway exits, but quitting is never held for long.
 * v2: server.js:3331
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.shutdownWaitMs.
 */
export const PLAYTESTS_SCRIPTED_SHUTDOWN_WAIT_MS = 15_000;

/**
 * Report file name.
 *
 * Why: Reports are named by game and local time so they sort by date.
 * v2: lib/scripted-playtests.js:459-465
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.reportName.
 */
export const PLAYTESTS_SCRIPTED_REPORT_NAME = '<game>-YYYY-MM-DD-HHMM';

/**
 * Harness file names.
 *
 * Why: The harness modules the gateway injects from disk.
 * v2: lib/scripted-playtests.js:76-82
 * Setup-specific: this is the user's own setup; give it a neutral value before strangers install.
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.layout.files.
 */
export const PLAYTESTS_SCRIPTED_LAYOUT_FILES = Object.freeze(['Service.lua', 'Controller.lua', 'Runner.lua']);

/**
 * Test folders.
 *
 * Why: Unit tests run in Edit, suites run in Play; .server and .client scripts in them are skipped.
 * v2: lib/scripted-playtests.js:86-88,104-153
 * Setup-specific: this is the user's own setup; give it a neutral value before strangers install.
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.layout.testFolders.
 */
export const PLAYTESTS_SCRIPTED_LAYOUT_TEST_FOLDERS = Object.freeze(['Units', 'Suites']);

/**
 * Harness folder in the game.
 *
 * Why: The gateway talks to the harness through attributes (Request, Response) on this folder.
 * v2: lib/scripted-playtests.js:160-191
 * Setup-specific: this is the user's own setup; give it a neutral value before strangers install.
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.protocol.folder.
 */
export const PLAYTESTS_SCRIPTED_PROTOCOL_FOLDER = 'ReplicatedStorage.PlayTest';

/**
 * Player attribute meaning "harness ready".
 *
 * Why: Suites start only once the harness marks the test player ready and its character has spawned.
 * v2: lib/scripted-playtests.js:160-171
 * Setup-specific: this is the user's own setup; give it a neutral value before strangers install.
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.protocol.readyAttribute.
 */
export const PLAYTESTS_SCRIPTED_PROTOCOL_READY_ATTRIBUTE = 'PlayTestReady';

/**
 * Changes not counted as uncommitted.
 *
 * Why: Test files being edited do not count as uncommitted game code in the report.
 * v2: lib/scripted-playtests.js:260
 * Setup-specific: this is the user's own setup; give it a neutral value before strangers install.
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.uncommittedIgnore.
 */
export const PLAYTESTS_SCRIPTED_UNCOMMITTED_IGNORE = 'PlayTest/(Units|Suites)/';

/**
 * Where agents learn the test layout.
 *
 * Why: run_playtest's description points agents at a skill that explains the harness layout.
 * v2: lib/scripted-playtests.js:516
 * Setup-specific: this is the user's own setup; give it a neutral value before strangers install.
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.descriptionHint.
 */
export const PLAYTESTS_SCRIPTED_DESCRIPTION_HINT = 'Layout and format: the playtesting skill';
