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
 * The longest Play warm-up (playtests.warmupSeconds) a run_playtest run's own copy waits (seconds). A shorter setting, or
 * 0, still counts; start_stop_play by an agent keeps the whole setting.
 *
 * Why: the setting (30 s) guards against Studio crashing as Play starts in a window that just opened (9c90cb1: 4% of
 *   starts within 30 s, 0.3% later). An agent's own copy is lost to such a crash, but run_playtest already sends the
 *   crashed share back for a fresh copy (PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES). 2026-12-12 to 2026-12-24 the hold took
 *   about 24 hours over 5,010 first Play starts (median 30 s, against 6.6 s for a later session in the same window), far
 *   more than retrying 4% of them would.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_WARMUP_MAX_SECONDS = 10;

/**
 * Check for Play ready every (ms).
 *
 * Why: After start or stop, the gateway polls Studio so the agent gets one clean READY answer instead of a stream of errors.
 *   1 s: Play is usually ready 4-8 s after the start (450 later sessions, 2026-12-12 to 2026-12-24: median 6.6 s), and with
 *   looks 4 s apart a Play ready just after one look waited for the next.
 * v2: server.js:2229 (4 s)
 * Applies to: start_stop_play
 * Was the fixed rule playtests.readyPollMs.
 */
export const PLAYTESTS_READY_POLL_MS = 1000;

/**
 * First look for Play ready (or back in Edit) after Studio takes a start or stop (ms); each look after waits twice as
 * long, up to PLAYTESTS_READY_POLL_MS.
 *
 * Why: a stop usually settles within a second or two, but the first look came only after PLAYTESTS_READY_POLL_MS, so every
 *   stop took at least 4 s (Gateway 10x plan E2, 2026-12-12: stop p50 under 2.5 s).
 * v2: none: new in v3
 * Applies to: start_stop_play, run_playtest
 */
export const PLAYTESTS_READY_FIRST_POLL_MS = 500;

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
 * Agent calls that wait while start_stop_play is starting or stopping Play in the same Studio.
 *
 * Why: Sent mid-transition they fail on a missing datamodel or time out, and the agent then retries or re-sends Play. Held until Play is ready (or Edit is back), they run once and answer. playtests.transitionWaitSeconds sets how long they wait (0 off).
 * Applies to: execute_luau, search_game_tree, script_read
 * Learned from: 10x plan F3 (2026-12-11)
 */
export const PLAYTESTS_TRANSITION_BARRIER_TOOLS = Object.freeze(['execute_luau', 'search_game_tree', 'script_read']);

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
 * Doc-only: always: src/features/playtests/queue.js refuses at once where Play is off (its Decision names tools.disabled: start_stop_play turned off).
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
 * Agents start Play (wait_for_playtest, start_stop_play) only in a window the gateway opened: never in one on its
 * Start Page, and never in the user's own Studio; wait_for_playtest's automatic pick skips both.
 *
 * Why: On 2026-12-05 at 23:53Z the Mac's new account had Studio's MCP server off, so the Jungle Base copies never
 * connected; the only Mac Studios listed were the user's own two, open since Dec 3. The Guns playtest run then sat on
 * them for 738 s instead of reporting its copy as failed. A window whose owner can't be told is allowed.
 * Learned from: orchestrator, 2026-12-06 (Devices health: "no agent-facing pick ever offers a Start Page window or a
 * user's own window as an agent's copy")
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: wait_for_playtest, start_stop_play
 * Agents are told: PLAYTESTS_ONLY_GATEWAY_WINDOWS_TEXT.
 */
export const PLAYTESTS_ONLY_GATEWAY_WINDOWS = true;

/**
 * What agents are told when PLAYTESTS_ONLY_GATEWAY_WINDOWS refuses; {placeholders} are filled in at runtime.
 */
export const PLAYTESTS_ONLY_GATEWAY_WINDOWS_TEXT = "'{target}' is {what}, not a test copy you opened, so agents may not start Play in it. Playtest in your own copy: open_test_copy, then its target_studio_id. If open_test_copy failed, report the test as untested with its error; do not use another window.";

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
 * Why wait_for_playtest passes over a Studio on a machine without "Playtests here".
 *
 * Why: The gateway picks Studios only where agents playtest (machines.mode Playtest or Both, or the hub with none); the rest hold Studios people are using.
 * v2: server.js:2383-2385,2393 (backend autoPick: false)
 * Learned from: the user, 2026-12-04 (Q2 B): autoPick merged into one "Playtests here" switch per machine
 * Applies to: wait_for_playtest
 * Was the agentText of the rule playtests.autoPick.
 */
export const PLAYTESTS_AUTO_PICK_NOT_HERE_TEXT = "Kept out of automatic picks: playtests are off on machine '{machine}'. Do not playtest here unless the user asked you to.";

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

/**
 * A playtest turn ends when its Studio's machine is down or not connected.
 *
 * Why: Nothing can stop or read Play there, so the turn would never see Edit come back; it held every update's drain
 * (npm run update -- --drain waits on every held turn). Ending it frees no one to start over a running Play: the next
 * ticket is granted only once the Studio is read settled in Edit.
 * Learned from: 2026-12-09 21:00Z deploy, a drain waiting on a Play turn that was never going to end
 * Applies to: wait_for_playtest, run_playtest
 */
export const PLAYTESTS_MACHINE_DOWN_ENDS_TURN = true;

/**
 * A playtest turn run_playtest took ends when its run ends.
 *
 * Why: A run that lost its copy, crashed or could not stop Play never ends its turn through Edit coming back, and the
 * turn would hold every update's drain with no run left to end it.
 * Learned from: 2026-12-09 21:00Z deploy, a drain waiting on a Play turn that was never going to end
 * Applies to: run_playtest
 */
export const PLAYTESTS_RUN_END_ENDS_TURN = true;

/**
 * A playtest turn an agent took ends when the agent's MCP session ends (DELETE /mcp, or the session dropped after
 * NETWORK_MCP_CLIENT_STALE_MINUTES of silence).
 *
 * Why: No call can come from that session again to stop Play or release the turn, so it would hold every update's drain.
 * Learned from: 2026-12-09 21:00Z deploy, a drain waiting on a Play turn that was never going to end
 * Applies to: wait_for_playtest
 */
export const PLAYTESTS_SESSION_END_ENDS_TURN = true;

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
 * A run asking for several copies (copies: n) spreads its suites only over copies that can start now: while anyone
 * waits in line for a copy, all of a game's suites go into one copy; otherwise into no more copies than the scripted
 * slots free. A copy standing in for several runs the
 * suites each of them would have run in a fresh Play session of its own (started, then stopped, one after another,
 * each suite with its own PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS), so suites kept apart by copies stay apart; the answer says
 * packed: true and PLAYTESTS_SCRIPTED_PACKED_TEXT. false: always the copies asked for.
 *
 * Why: every extra copy costs about 100 s to open and boot (playtest-runs.json, 2026-12-06: 13 of 60 games split over
 *   2-3 copies), time the runs behind it wait; splitting only pays when the slots would otherwise sit idle. Callers
 *   split stateful suites over copies to keep them apart (Jungle Base, 2026-12-06), so packing never shares a Play session.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_SPLIT_ONLY_INTO_FREE_SLOTS = true;

/**
 * What a packed run's answer says (packed_note; PLAYTESTS_SCRIPTED_SPLIT_ONLY_INTO_FREE_SLOTS); {placeholders} are filled in at runtime.
 */
export const PLAYTESTS_SCRIPTED_PACKED_TEXT = 'Ran in {copies} instead of {asked} because {why}; the suites meant for each of the {asked} copies still ran in a fresh Play session of their own, one after another.';


/**
 * Most runs that play in one copy. A run whose code, place and settings are those of a run still waiting for its copy, or
 * opening it, adds its suites there, each run's in Play sessions of their own, and gets its own results.
 *
 * Why: agents send several run_playtest calls for the same code at once, each opening a Studio for a suite or two: 85 of
 *   the 1,512 windows opened on 2027-01-01. More runs than this in one copy would keep the last one waiting too long.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_RUNS_IN_ONE_COPY = 4;
/** How much of a session id's hash the pipeline log's run lines carry: enough to tell which runs one agent started. */
export const PLAYTESTS_SCRIPTED_SESSION_MARK_CHARS = 8;
/** What the answer of a run that shared its copy says (notes); {runs}: the others. */
export const PLAYTESTS_SCRIPTED_SHARED_COPY_TEXT = 'It shared its test copy with {runs} (same code and settings): console errors may come from their suites.';
/** What a run waiting in another run's copy says it is doing; {run}: that run, {doing}: what that one is doing. */
export const PLAYTESTS_SCRIPTED_SHARING_COPY_TEXT = 'playing in the copy of {run}, which tests the same code: {doing}';
/**
 * What the answer of a run that opened nothing says (repeat_note): an earlier run, {run}, ended {minutes} min ago with the
 * same tests, settings, code and place, every one of them answered, and its answer is given again.
 */
export const PLAYTESTS_SCRIPTED_REPEAT_TEXT = 'Nothing ran again: {run} ran these tests on this same code and place {minutes} min ago, and this is its answer. Give again: true to run them once more.';

/**
 * How long a multi-client session's server and clients get to close by themselves after the test ends, before the
 * gateway ends them (ms).
 *
 * Why: StudioTestService:EndTest closes the test's Studios a moment after it answers; any still there after this
 *   (a hang, a timeout, a crash of the test) would stay open on the Mac with no window of the gateway's to close
 *   (two strays and a hung relaunch from hand-driven two-client tests, 2026-12-06).
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_GRACE_MS = 10_000;

/**
 * Check whether a multi-client session's server and clients have closed every (ms), within
 * PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_GRACE_MS.
 *
 * Why: the session's slots are given back as soon as its processes are gone.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_POLL_MS = 2_000;

/**
 * How long a multi-client test's server and every client get to be running as Studios beside the copy after the test
 * starts (seconds); a test whose players never joined by then is ended, tried again up to
 * PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_TRIES times in all, then fails with "the test players never joined". A test one
 * of whose Studios goes away before every player is up (it crashed as it started Play: PLAYTESTS_SCRIPTED_PLAY_CRASH_PATTERN)
 * is ended at that look, not at the limit, and counts as a try the same way.
 *
 * Why: a test server that stalls opening the place never starts its players, nor the gateway's script in it that
 *   gives up on missing players, so the copy held every scripted slot on the Mac for 11 minutes doing nothing
 *   (NetTest, 12:46-12:57Z 2026-12-06; a healthy server and both players are up within 10 s). Orchestrator:
 *   "fail fast at about 90 s, end it cleanly, free its slots, retry once if cheap".
 * Applies to: run_playtest (a machine that cannot list a Studio's children skips the check)
 */
export const PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS = 90;

/**
 * How often the gateway looks for a multi-client test's server and players while they join (ms), within
 * PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS.
 *
 * Why: one process list on the machine per look; the players are usually up within seconds.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS = 3_000;

/**
 * How many times a multi-client test is started when its players never join (PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS),
 * the first try included.
 *
 * Why: the stall seen was one-off (the same copy's next test had its server and both players up in 4 s), so one more
 *   try is cheap; more would hold the Mac's slots for minutes again.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_TRIES = 2;

/**
 * Why a multi-client test was not run when every one of its Studios ran but its server had fewer players than the test's
 * after PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS ({connected} of {clients}, {seconds}). Never tried again
 * (PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_TRIES is for players whose Studios never started).
 *
 * Why: run_5d159e76 (2026-12-08): ActionsTwoPlayers' two player Studios opened in Edit and never joined; the join
 *   check counted the running Studios, called them joined, and the test failed 120 s later as "0 of 2 clients had the
 *   PlayTest harness ready". Orchestrator: count connected clients, report this, add no retry.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_CLIENTS_NEVER_CONNECTED_TEXT = "{connected} of {clients} test players connected to the test's server {seconds} s after it started: the others' Studios opened but never connected (opened in Edit)";

/**
 * How many runs needing one copy slot may go ahead of a multi-client run at the front of the line, into slots that
 * would otherwise sit free while it waits for all the slots it needs (its server and players, clients + 1). After that the
 * machine drains for it: nobody else starts there until it fits. Only one machine is kept free like this, the one expected to
 * have the slots first; the others take the runs behind it as before.
 *
 * Why: strictly first come, first served, a two-player run at the front kept two of the three slots empty for 20+
 *   minutes behind one long copy while nineteen runs waited (another game, 2026-12-07). Letting a bounded number go
 *   ahead fills those slots now and delays the multi-client run by at most about one copy's run; with no bound,
 *   runs going ahead could keep it waiting for good. Until 2027-01-02 every machine big enough was kept free, though the
 *   run starts on one: about a sixth of all slots sat empty while 14 runs waited.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS = 2;

/**
 * How often runs waiting in line for a scripted copy slot look again for a machine (ms), besides whenever a slot
 * frees: a machine may join, reconnect, sign back in, or get Playtests here or more slots turned on.
 *
 * Why: slots are per machine (testCopies.maxPerMachine) and only a freed slot moved the line, so a machine that came
 *   back while every run waited went unused until some other copy closed (multi-machine playtests, 2026-12-07).
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_MACHINE_RECHECK_MS = 15_000;

/**
 * How long runs wait in line while no machine can take a scripted copy (ms), though some machine has Playtests here
 * on: it is down, signed out or has open_test_copy off. Past this each goes on to open its copy, which refuses with the
 * reason. While one is out of the playtest pool only until its trial passes (playtests.takeOutFailingMachines), they wait
 * on and their progress says why. With Playtests here off everywhere they are refused at once (PLAYTESTS_NONE_ALLOWED_TEXT).
 *
 * Why: a Mac or PC dropping for a minute (a reconnect, a gateway update) must not fail every run in line; one that
 *   stays down must not hold them for good either.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_NO_MACHINE_WAIT_MS = 120_000;

/**
 * The line in a suite module that asks for clients, as a regular expression over the module's source; its group is
 * the number. A Luau comment, so the module itself is unchanged: `-- clients = 2` in either half of the suite.
 *
 * The harness contract: any game's PlayTest suites follow it (features/scripted/README.md).
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_CLIENTS_LINE = '^\\s*--\\s*clients\\s*=\\s*(\\d+)\\s*$';

/**
 * The key of StudioTestService's test arguments that carries a multi-client session's request to the gateway's
 * script in the test server; a test started without it (by hand, or a game's own) leaves that script idle.
 *
 * The harness contract (features/scripted/README.md).
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_MULTI_CLIENT_ARGS_KEY = 'GatewayRunPlaytest';

/**
 * Player attribute giving each client of a multi-client session its number (1, 2, ...; players by name), so a client
 * half knows which client it is (1 is the one t.player() and t.client() name on the server).
 *
 * The harness contract (features/scripted/README.md).
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_CLIENT_NUMBER_ATTRIBUTE = 'PlayTestClient';

/**
 * Name of the gateway's own scripts written into a copy for multi-client sessions: a Script in ServerScriptService
 * that runs the suites in the test server, and a LocalScript in StarterPlayerScripts that answers each client's
 * console errors. Both are idle in any other Play and are removed after the session.
 *
 * The harness contract (features/scripted/README.md).
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_MULTI_CLIENT_SCRIPT = 'GatewayMultiClient';

/**
 * How long a multi-client session's server waits for each client's console errors at the end (s).
 *
 * Why: a client that stopped answering must not hold the report; its errors are left out instead.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_MULTI_CLIENT_LOG_WAIT_SECONDS = 5;

/**
 * The RemoteFunction in the harness's folder (PLAYTESTS_SCRIPTED_PROTOCOL_FOLDER) through which the server runs a
 * client's suite halves: invoked with {Kind = "Suite", Names = {...}}, the client answers {Cases, Found} or {Error}.
 * A multi-client session runs every client's halves through it.
 *
 * The harness contract: any game's PlayTest harness follows these names (features/scripted/README.md).
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_PROTOCOL_CLIENT_API = 'ClientAPI';

/**
 * The line in a suite module that keeps it out of every run that doesn't name it, as a regular expression over the
 * module's source: `-- manual` in either half. Such a suite runs only when the run's `suites` lists it, never in a
 * suites 'all' (or project 'all') pass; the answer lists it under `manual_skipped`, and the release-check report says
 * "1 manual suite skipped".
 *
 * Why: some suites are benches, not checks (Jungle Base's NetTest: about 110 s of phases in a multi-client copy of
 *   its own that holds every scripted slot), too long and heavy for every release check (orchestrator, 2026-12-06).
 * The harness contract (features/scripted/README.md).
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_MANUAL_LINE = '^\\s*--\\s*manual\\s*$';

/**
 * The line in a module of PlayTest/Suites or PlayTest/Units that says it is no suite or unit but code the others share,
 * as a regular expression over the module's source: `-- helper`, a whole line, in either half of a suite. Such a module
 * is written into the copy, so it can be required as ever, but is never listed or run; naming it in `suites` is refused
 * (PLAYTESTS_SCRIPTED_HELPER_NAMED_TEXT).
 *
 * Why: helper modules at the top of a game's Suites folder were asked for as suites in every suites 'all' pass, and one
 *   with no case is a failure of its own.
 * The harness contract (features/scripted/README.md).
 * Applies to: run_playtest, open_test_copy
 * Learned from: 2026-12-28, the playtest overhaul (74 such files in one game)
 */
export const PLAYTESTS_SCRIPTED_HELPER_LINE = '^\\s*--\\s*helper\\s*$';

/**
 * What a run whose `suites` names a helper is told; nothing opens. {names}, {are}: "Tools is a helper" or "Tools, Shapes are
 * helpers", {suites}: "a suite" or "suites".
 *
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_HELPER_NAMED_TEXT = "{names} {are}, not {suites}: a module with a '-- helper' line, or the harness's own hook, has no cases to run. Name the suites that use it.";

/**
 * The line in a multi-client suite module that asks for the gateway's wire meter, as a regular expression over the
 * module's source: `-- wire = true` in either half. The gateway then samples each client's network byte counters
 * through the session (PLAYTESTS_SCRIPTED_WIRE_SAMPLE_SECONDS) and answers per-phase rates as `[Client n]` lines in
 * the suites' `wire`. Ignored in a suite without clients.
 *
 * Why: Stats.Network's counters need plugin capability, so a game's own suite can't read them, and
 *   Stats.DataReceiveKbps reads 0 in Studio (Jungle Base Docs/TwoClient.md, 2026-12-06).
 * The harness contract (features/scripted/README.md).
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_WIRE_LINE = '^\\s*--\\s*wire\\s*=\\s*true\\s*$';

/**
 * The line in a suite module that names the place whose settings row the suite plays with, as a regular expression over the
 * module's source; its group is the place id. `-- place = 123456` on its own line in either half, read as `-- clients = N` is.
 * A suite without one plays as the project's own place. Read only when the game has a playtest file
 * (PLAYTESTS_SCRIPTED_GAME_FILE).
 *
 * The harness contract (features/scripted/README.md).
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_PLACE_LINE = '^[ \\t]*--[ \\t]*place[ \\t]*=[ \\t]*([1-9]\\d*)[ \\t\\r]*$';
/**
 * A comment line meant as a place line (PLAYTESTS_SCRIPTED_PLACE_LINE), written right or not: `place` with an equals sign after
 * it, or with nothing but a number. One that is not written right is refused, never passed over.
 *
 * Why: a suite that quietly played with another place's settings would be tested in the wrong state.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_PLACE_LINE_MEANT = '^[ \\t]*--[ \\t]*place[ \\t]*(?:=.*|\\d+[ \\t\\r]*)$';
/**
 * Comment lines that look like one of the suite lines (manual, helper, clients, wire, place) but may carry more than the
 * line allows, so nothing reads them: the answer names those of the suites a run asked for (marks_not_read).
 *
 * Why: suites with text after `-- manual` ran in every suites 'all' pass, and nothing said the line was not read. A word
 *   alone is ordinary prose, so only the word with a bracket, a colon, an equals sign or a number after it counts.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_MARK_LIKE = '^[ \\t]*--[ \\t]*(?:(?:manual|helper)[ \\t]*[(:=]|(?:clients|wire|place)[ \\t]*[=\\d]).*$';
/** What run_playtest says about lines nothing read (PLAYTESTS_SCRIPTED_MARK_LIKE). {lines}: "Round: '-- manual (long)'", one after another. Applies to: run_playtest */
export const PLAYTESTS_SCRIPTED_MARKS_NOT_READ_TEXT = "these lines look like suite lines but were not read, since each must stand alone on its line ('-- manual', '-- helper', '-- clients = N', '-- wire = true', '-- place = N'): {lines}";

/**
 * A game's own file for run_playtest, at the root of its repo, part of the run's frozen code. It says how a run plays with
 * the settings of one of the game's places: which setting names that place, and how to read back which row it gave.
 *
 *   { "settings": "src/Shared/Settings",
 *     "place": { "set": "Places.StandIn", "name": "Places.Here.Name" },
 *     "refuse": { "Places.Default.": "why, and what to use instead" },
 *     "alsoPlays": { "default.project.json": [123456] } }
 *
 * settings: the settings module or folder, as overrides_module names one. place.set: the key that takes the place id;
 * place.name: the key that reads the name of the row in play. refuse: override keys no run may pass, by how they start.
 * alsoPlays: more places whose suites a project's suites 'all' pass plays, besides its servePlaceIds.
 *
 * Why: a test copy has no place id, so a game that keys its settings by place reads its default row there, which may be
 *   no live place's. The game names its keys here; the gateway knows none of them.
 * The harness contract (features/scripted/README.md).
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_GAME_FILE = 'playtest.json';
/** Applies to: run_playtest. {file}: the game's playtest file, which cannot be used. See PLAYTESTS_SCRIPTED_GAME_FILE. */
export const PLAYTESTS_SCRIPTED_GAME_FILE_INVALID_TEXT = 'nothing was tested: {file} {why}';
/** run_playtest's `place` when the run leaves the place unset: the game's settings as a test copy reads them by itself. Applies to: run_playtest */
export const PLAYTESTS_SCRIPTED_PLACE_UNSET = 'none';
/** A run's place_row when the game has no playtest file (PLAYTESTS_SCRIPTED_GAME_FILE). Applies to: run_playtest */
export const PLAYTESTS_SCRIPTED_PLACE_ROW_NOT_SET_TEXT = 'not set';
/** Applies to: run_playtest. What it says of place lines and no playtest file. {suites}: their names; {file}: PLAYTESTS_SCRIPTED_GAME_FILE. */
export const PLAYTESTS_SCRIPTED_PLACE_LINES_UNUSED_TEXT = "the '-- place' line of {suites} was not used: the game has no {file}";
/** Applies to: run_playtest. run_playtest's place in a game with no playtest file. {file}: PLAYTESTS_SCRIPTED_GAME_FILE. */
export const PLAYTESTS_SCRIPTED_PLACE_NEEDS_FILE_TEXT = "place needs the game's {file} at the root of its repo: it names the setting that takes the place id. Nothing was run";
/** Applies to: run_playtest. A run that needs the project's own place, and the project names none or several. {project}, {places}: the ids, or "no place". */
export const PLAYTESTS_SCRIPTED_PLACE_WHICH_TEXT = '{project} lists {places} in servePlaceIds, so say which place the run plays as: pass place with its id';
/** Applies to: run_playtest. An override key the game's playtest file refuses. {key}, {why}: the game's own words. */
export const PLAYTESTS_SCRIPTED_OVERRIDE_REFUSED_TEXT = "override '{key}' was refused by the game: {why}";
/** Applies to: run_playtest. The place key passed by hand with another value than the run's. {key}, {value}: as passed; {place}: what the run plays as. */
export const PLAYTESTS_SCRIPTED_PLACE_BY_HAND_TEXT = "override '{key}': {value} does not agree with the run, which plays as {place}. Leave it out; to change the place, pass place or give the suite a '-- place = N' line";
/** Applies to: run_playtest. A suite's place line that cannot be read, or two that differ. {suite}, {lines}: the lines as written. */
export const PLAYTESTS_SCRIPTED_PLACE_LINE_BAD_TEXT = "{suite}'s place cannot be told from {lines}: write one '-- place = N' line, with nothing after the number, the same in both halves";
/** Applies to: run_playtest. The game's settings have no row for the run's place. {place}: its id; {row}: the row it read either way. */
export const PLAYTESTS_SCRIPTED_PLACE_NO_ROW_TEXT = 'the settings have no row for place {place}: with and without it they read the row {row}, so nothing was tested as that place';
/** Applies to: run_playtest. Settings that did not take. {side}: "the copy", "the server", "client 1"; {what}: each key, what it should be and what it is. */
export const PLAYTESTS_SCRIPTED_SETTINGS_NOT_TAKEN_TEXT = 'the settings of this run did not take on {side}: {what}';
/** Applies to: run_playtest. A suites 'all' pass leaves out suites of places the project does not play. {suites}: "A belongs to place 1, B to place 2". */
export const PLAYTESTS_SCRIPTED_OTHER_PLACE_TEXT = '{count} left out: {suites} (named in suites, they run here unless another project of this repo serves their place)';
/** Applies to: run_playtest. A suite that played as a place its project is not for. {suites}, {place}, {project}. */
export const PLAYTESTS_SCRIPTED_FOREIGN_PLACE_TEXT = "{suites} played with the settings of place {place}, in the place file of {project}, which is not that place's";
/**
 * A named suite whose place line is none of its project's places, while exactly one other registered project in the same
 * folder serves that place: nothing opens, and run_in in the answer has the calls to make instead. {suites}: "A belongs to
 * place 1, B to place 2"; {project}: the one asked; {split}: "A in Orchard (project 'id')", one project after another.
 *
 * Why: what such a suite needs is in its own project's place, so in another's a good suite goes red.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_OTHER_PROJECT_TEXT = 'nothing was tested: {suites}, which {project} does not play and another project of this repo does. Run each in its own project, the rest of the call as it was: {split}. To play them all here anyway, pass place';

/**
 * Workspace attribute the wire meter cuts its samples on: the suite's server half sets it to the phase's name; each
 * change closes one row and opens the next ("Start" until it is first set).
 *
 * The harness contract, in the gateway's own words like PLAYTESTS_SCRIPTED_WIRE_STATE_ATTRIBUTE; only this name is read
 * (the user, 2026-12-08).
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_WIRE_PHASE_ATTRIBUTE = 'GatewayWirePhase';

/**
 * Workspace attribute a suite bumps (any new value) when it moves or spawns something: the wire meter counts the
 * PLAYTESTS_SCRIPTED_WIRE_BURST_SECONDS after each bump (and after the meter starts) as a burst, apart from the
 * steady rate.
 *
 * The harness contract, in the gateway's own words; only this name is read (the user, 2026-12-08).
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_WIRE_MOVED_ATTRIBUTE = 'GatewayWireMoved';

/**
 * How long after a move or spawn (PLAYTESTS_SCRIPTED_WIRE_MOVED_ATTRIBUTE) the wire meter's samples count as a burst (s).
 *
 * Why: a spawn's first replication is a burst; the steady rate, the one held to a bar, is everything outside it
 *   (Jungle Base Docs/TwoClient.md, BURST = 3).
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_WIRE_BURST_SECONDS = 3;

/**
 * How often the wire meter reads each client's byte counters (s); a row's peak is the highest rate over one of these.
 *
 * Why: as Jungle Base's sampler (Docs/TwoClient.md): fine enough for a peak, cheap enough not to show in the rates.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_WIRE_SAMPLE_SECONDS = 0.5;

/**
 * Workspace attribute through which the gateway and its script in a metered test's server keep in step: the server
 * sets "ready" once the clients are numbered and waits for the gateway's "go" (its samplers run in every client);
 * after the suites it sets "done" (the samplers close their last row) and waits for the gateway's "collected".
 *
 * The harness contract (features/scripted/README.md).
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_WIRE_STATE_ATTRIBUTE = 'GatewayWire';

/**
 * How long a metered test's server waits for the gateway's samplers to start before running the suites unmetered (s),
 * and, after them, for the gateway to collect the rows before ending the test.
 *
 * Why: the gateway finds the test's client Studios in its list and starts a sampler in each, which takes several
 *   calls; a gateway that never comes (a cut-off run) must not hold the test open past its suite time.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_WIRE_WAIT_SECONDS = 60;

/**
 * Gap between scripted copy launches on one machine (ms). Copies on other machines launch meanwhile.
 *
 * Why: Copies launched seconds apart can lose their Studio connection or race the Roblox sign-in, which the Studios of one
 *   machine share; two machines share neither.
 * v2: lib/scripted-playtests.js:30,291-306 (one gap across the gateway, until 2026-12-30)
 * Learned from: 1a76bfc
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.openGapMs.
 */
export const PLAYTESTS_SCRIPTED_OPEN_GAP_MS = 12_000;

/**
 * Scripted copies on one machine open one at a time only up to their launch: the next copy's turn comes once the previous copy's
 * Studio is launched (after the launcher's own studio.launch.gapMs spacing), not once it has connected.
 * PLAYTESTS_SCRIPTED_OPEN_GAP_MS still spaces them. false: each waits for the previous one's connection too.
 *
 * Why: a copy takes about a minute to connect after its launch, so opens one after another, connection included,
 *   capped the Mac at about 50 new copies an hour, close to the about 39 an hour the line needed at peak
 *   (playtest-runs.json, 2026-12-06); the sign-out race is about launches close together, which the gaps still prevent.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_OPEN_CHAIN_UNTIL_LAUNCHED = true;

/**
 * A scripted copy waiting for room on its machine (PLAYTESTS_SCRIPTED_WAIT_FOR_ROOM) gives up its launch turn while it
 * waits: the copies behind it open meanwhile, on any machine with room. The launcher still spaces launches on one
 * machine (studio.launch.gapMs).
 *
 * Why: launches go one at a time, so one copy waiting for room on a full EDU held every launch on every machine for
 * 2.5 h (2026-12-10 00:05Z-02:50Z) while the Mac had free slots.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_ROOM_WAIT_FREES_LAUNCH_TURN = true;

/**
 * A scripted copy waiting for room on a machine that can no longer hold it (its "Test copies at once" all taken by
 * Studios outside run_playtest's slots, such as copies that would not close: TEST_COPIES_COUNT_UNTRACKED_PROCESSES)
 * stops waiting there once another machine has room for it; the share goes back to its run's place in line for that
 * machine (it matches PLAYTESTS_SCRIPTED_MACHINE_FAULT_PATTERN). With room on no other machine it keeps waiting there,
 * and with no slot left for run_playtest on any machine, runs wait in line (none is let in to a machine with no slot).
 *
 * Why: such room may never free (the 2026-12-10 EDU copies survived Stop-Process), and the run would wait with no end.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_ROOM_GONE_TEXT = "'{machine}' has no room left for this copy: {why}";

/**
 * How long the gateway waits for a copy to drop its unit report once it has read it (ms; units-ack.luau). Best effort:
 * a lost ack leaves the report in the copy until it closes.
 *
 * Why: units-poll.luau destroyed the report before answering, so an answer lost on the way read as UNITS_NOT_STARTED
 *   and the units ran a second time; the report now stays until the gateway says it has it (Gateway 10x plan F1, 2026-12-12).
 * v2: none: new in v3
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_UNITS_ACK_TIMEOUT_MS = 15_000;

/**
 * What run_playtest says (units_skipped) when named suites ran without the game's unit tests.
 *
 * Why: units run only when asked (unit: true) or with every suite (a release check); a run of named suites that left
 *   them out said nothing, so agents could not tell skipped from passed (Gateway 10x plan C1, 2026-12-12).
 * v2: none: new in v3
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_UNITS_ONLY_WHEN_ASKED_TEXT = 'The unit tests did not run: named suites run without them. Add unit: true to run them too.';

/**
 * Unit test run time limit (ms): from the start of the units (PLAYTESTS_SCRIPTED_UNITS_BOX_PREFIX) until a poll reads
 * their report.
 *
 * Why: Unit tests run in Edit and should be quick; a hang must end. A game's whole set outgrew the 120 s it had: from
 *   2026-12-20 to 12-24 no unfiltered unit run of one large game answered in time (53 ended at the limit with no
 *   results), and one module alone took 86 s. The report is read only once every unit is done, so a set that runs
 *   over loses all of its results.
 *   Each poll may wait as long as is left of it, never less than PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS: a Studio answers
 *   nothing while a unit works without a pause, and with 40 s per poll 25 copies were closed as lost in the middle of
 *   their units from 2027-01-01 to 01-02, on slower machines; one had answered 1.5 s after its poll was given up.
 *   A Studio that closes still ends the poll at once (health.HEALTH_END_CALLS_ON_STUDIO_DISCONNECT), and no single
 *   poll waits longer than health.HEALTH_FORWARD_TIMEOUT_MAX_MS.
 *   It was 600 s until 2027-01-02: on the slowest machine two whole sets of 4,800 cases took about 570 s, and of 11
 *   that were cut off there about 4 would have needed 604 to 628 s. A set that runs over is a failed run, not one that
 *   goes to another machine.
 * v2: lib/scripted-playtests.js:33
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.unitTimeoutMs.
 */
export const PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS = 900_000;

/**
 * Longest unit report sent back whole (characters); a longer one keeps every case that did not pass and only counts the passing ones (PassedOmitted).
 *
 * Why: execute_luau answers are cut around 100k characters (TRANSFER_INLINE_COPY_CHUNK_CHARS). Jungle Base's 77 unit modules listed every passing case, the answer was cut, it could not be read, and the run said only "FAIL (units) > (run)" with 600 characters of passing cases, never the failing one (JB Engine, 2026-12-07: run_0368ee53, run_1260ffae).
 * v2: none: new in v3
 * Applies to: run_playtest
 * Learned from: Jungle Base's orchestrator, 2026-12-07
 */
export const PLAYTESTS_SCRIPTED_UNIT_REPORT_MAX_CHARS = 90_000;

/**
 * Longest message kept per case that did not pass, in a unit report too long to send whole (characters; PLAYTESTS_SCRIPTED_UNIT_REPORT_MAX_CHARS).
 *
 * Why: Enough for a Luau error and its stack, so many failures still fit under the cut.
 * v2: none: new in v3
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_UNIT_REPORT_MESSAGE_CHARS = 2_000;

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
 * Where the tests being written into a copy wait until the last part swaps them into the harness: a folder of this name
 * in this service of the copy's Edit DataModel.
 *
 * Why: a game's tests can be bigger than one device-link message (DEVICES_MAX_MESSAGE_MB; Jungle Base 8.4 MB,
 * 2026-12-11), so they are written in parts of at most devices.DEVICES_LINK_CHUNK_BYTES each (their execute_luau code,
 * JSON-escaped as it crosses the link). Each part writes into this folder, away from the harness (findFolders never
 * finds it: it holds no PlayTest folder); the last swaps it in at once, so a part that fails leaves the copy's harness as
 * it was and the run fails with nothing half-written. The next write clears what a failed one left here.
 * v2: none: new in v3 (v2 wrote everything in one message)
 * Applies to: run_playtest, open_test_copy harness
 */
export const PLAYTESTS_SCRIPTED_INJECT_STAGING_SERVICE = 'ServerStorage';

/**
 * The staging folder's name (PLAYTESTS_SCRIPTED_INJECT_STAGING_SERVICE).
 *
 * Why: a name no game uses, so the write never takes or clears a game's own folder.
 * v2: none: new in v3
 * Applies to: run_playtest, open_test_copy harness
 */
export const PLAYTESTS_SCRIPTED_INJECT_STAGING_NAME = 'RAG_TestsBeingWritten';

/**
 * What a run says when one test module alone is bigger than a part (PLAYTESTS_SCRIPTED_INJECT_STAGING_SERVICE); {module}
 * names it, {mb} its size and {max} a part's.
 *
 * Why: a module is never split, so the run names the one to make smaller instead of failing on the link.
 * v2: none: new in v3
 * Applies to: run_playtest, open_test_copy harness
 */
export const PLAYTESTS_SCRIPTED_INJECT_MODULE_TOO_BIG_TEXT = 'the test module {module} is {mb} MB as sent, more than one part of the write ({max} MB): make it smaller or split it';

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
 * Why: Bounds each execute_luau call that reads suite results. A poll of the unit tests may wait longer
 *   (PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS).
 * v2: lib/scripted-playtests.js:376
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.pollTimeoutMs.
 */
export const PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS = 40_000;

/**
 * How many times in a row a suite poll, a unit start or a unit poll that fails with a transient Studio error
 * (PLAYTESTS_TRANSIENT_ERROR_PATTERN: "Target is not reachable", a datamodel not available) is tried again before the
 * suites or units fail with it. Any answer in between resets the count; the suite and unit time limits still hold. A
 * unit start whose answer was lost is followed by a poll, and sent again only when no run has its id.
 *
 * Why: two Jungle Base NpcHeadSpin runs (run_92acd447, run_2237809e, 2026-12-07) failed at 50 s of suites with
 *   "ExecuteLuau.runCode sent to DMN_ID_PLAYSERVER failed - Target is not reachable", while the gateway's own hint said
 *   the Server datamodel was available again and to retry; one hiccup of the play server ended the whole run.
 *   Jungle Base's full runs then failed 5-8 s into the units on edu (4 of 4) and home (1 of 3, 2026-12-07) with the
 *   same error from DMN_ID_EDIT: the one long call that ran every unit lost its answer.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES = 3;

/**
 * The wait before a suite poll that failed with a transient Studio error is tried again (ms).
 *
 * Why: the play server answers again within a few seconds once it settles; trying at once would only fail again.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS = 3_000;

/**
 * Where a unit run started in the background keeps its state and report until it is read (the service), and the name
 * its box starts with (the run's id follows). The units start in a thread of their own (units.luau, one short call)
 * and are read by polls (units-poll.luau), each waiting up to PLAYTESTS_SCRIPTED_RESULT_WAIT_SECONDS inside Studio, all
 * within PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS. A start or poll that fails with a transient Studio error
 * (PLAYTESTS_TRANSIENT_ERROR_PATTERN) is tried again after PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS, up to
 * PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES in a row, each a Decision; a start whose answer was lost is sent again only
 * once a poll says no run has its id, so the units never run twice.
 *
 * Why: whole PlayTest/Units runs failed 5-8 s in with "ExecuteLuau.runCode sent to DMN_ID_EDIT failed - Target is not
 *   reachable … No OnInvoke handler responded" on edu (4 of 4) and home (1 of 3), never on the Mac, while the Edit
 *   datamodel answered again at once (run_cccf30f6, run_98df66e4, run_255324e3, run_ca1a99c5; JB 2026-12-07). One long
 *   call lost its answer; short calls that can be sent again do not lose the run.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_UNITS_BOX_SERVICE = 'ServerStorage';
/** The name a background unit run's box starts with, its id after it (PLAYTESTS_SCRIPTED_UNITS_BOX_SERVICE). Applies to: run_playtest */
export const PLAYTESTS_SCRIPTED_UNITS_BOX_PREFIX = '__RAGUnits_';

/**
 * run_playtest overrides ({"Body.Machine": true}, with overrides_module) change settings in the run's own copies only:
 * in each copy, in Edit, before the harness, Units and Play, the settings ModuleScript's source is wrapped so its own
 * code runs unchanged and the keys are then set on the table it returns (frozen tables along a key's path are copied
 * and frozen again). A Folder of settings modules works too: a key's first name is the child module. A key that does not resolve fails the run before Units and Play. Nothing on disk changes, and
 * such a copy closes after the run, like every copy.
 *
 * Why: Jungle Base runs "dry flips", a full pass with one unfinished switch on (2026-12-07). Staging the switch on disk
 *   tainted every other run in that window three times that day; setting it from a test is too late for bodies built
 *   at boot, and the suite kit resets non-default switches between suites.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY = true;
/** Attribute the wrapped settings module carries once wrapped (the hash its source had), so a resent apply wraps it only once. Applies to: run_playtest */
export const PLAYTESTS_SCRIPTED_OVERRIDES_MARK_ATTRIBUTE = '__RAGOverrides';
/** Attribute where the wrapped module, required in Edit, leaves each key's old value (JSON) for the run's answer. Applies to: run_playtest */
export const PLAYTESTS_SCRIPTED_OVERRIDES_APPLIED_ATTRIBUTE = '__RAGOverridesApplied';
/** Attribute where the wrapped module, required in Edit, leaves why a key could not be set. Applies to: run_playtest */
export const PLAYTESTS_SCRIPTED_OVERRIDES_ERROR_ATTRIBUTE = '__RAGOverridesError';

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
 * Doc-only: the name writeReport() in src/features/scripted/index.js builds.
 */
export const PLAYTESTS_SCRIPTED_REPORT_NAME = '<game>-YYYY-MM-DD-HHMM';

/**
 * Harness file names.
 *
 * Why: The harness modules the gateway injects from disk.
 * v2: lib/scripted-playtests.js:76-82
 * The harness contract: any game's PlayTest harness follows these names (features/scripted/README.md); they name no one's own folders.
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.layout.files.
 */
export const PLAYTESTS_SCRIPTED_LAYOUT_FILES = Object.freeze(['Service.lua', 'Controller.lua', 'Runner.lua']);

/**
 * Test folders.
 *
 * Why: Unit tests run in Edit, suites run in Play; .server and .client scripts in them are skipped.
 * v2: lib/scripted-playtests.js:86-88,104-153
 * The harness contract: any game's PlayTest harness follows these names (features/scripted/README.md); they name no one's own folders.
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.layout.testFolders.
 */
export const PLAYTESTS_SCRIPTED_LAYOUT_TEST_FOLDERS = Object.freeze(['Units', 'Suites']);

/**
 * The module in PlayTest/Suites that is no suite: the harness runs its Before and After around every case. It is written
 * into the copy with the suites and never asked for as one.
 *
 * Why: it has no cases, so a run of every suite would count it as a suite in which nothing passed.
 * The harness contract: any game's PlayTest harness follows this name (features/scripted/README.md).
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_LAYOUT_HOOK_MODULE = 'CaseHook';

/**
 * Harness folder in the game.
 *
 * Why: The gateway talks to the harness through attributes (Request, Response) on this folder.
 * v2: lib/scripted-playtests.js:160-191
 * The harness contract: any game's PlayTest harness follows these names (features/scripted/README.md); they name no one's own folders.
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.protocol.folder.
 */
export const PLAYTESTS_SCRIPTED_PROTOCOL_FOLDER = 'ReplicatedStorage.PlayTest';

/**
 * Player attribute meaning "harness ready".
 *
 * Why: Suites start only once the harness marks the test player ready and its character has spawned.
 * v2: lib/scripted-playtests.js:160-171
 * The harness contract: any game's PlayTest harness follows these names (features/scripted/README.md); they name no one's own folders.
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.protocol.readyAttribute.
 */
export const PLAYTESTS_SCRIPTED_PROTOCOL_READY_ATTRIBUTE = 'PlayTestReady';

/**
 * Where agents learn the test layout.
 *
 * Why: run_playtest's description tells agents where a game's harness lives, and points those with a playtesting skill at it for the format.
 * v2: lib/scripted-playtests.js:516 (v2 named the user's own "playtesting skill" only)
 * Applies to: run_playtest
 * Was the fixed rule playtests.scripted.descriptionHint.
 */
export const PLAYTESTS_SCRIPTED_DESCRIPTION_HINT = "The harness is a PlayTest folder under the game repo's src; a playtesting skill, if you have one, explains the format";

// ---------------------------------------------------------------- start_stop_play: readiness and hints

/**
 * Studio error texts meaning "Play is still starting or stopping" (a regular expression, case-insensitive).
 *
 * Why: A call that fails with one of these gets a hint (wait, or which mode Studio settled in) instead of a bare error.
 * v2: server.js:99 (TRANSIENT_PLAY_ERRORS), 2526-2529
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: execute_luau, start_stop_play, every Studio tool
 */
export const PLAYTESTS_TRANSIENT_ERROR_PATTERN = "Start play hasn't finished yet|Target is not reachable \\(|datamodel is not available";

/**
 * The datamodels each mode has once it has finished coming up.
 *
 * Why: Anything short of the full set, or a mode not listed, still counts as a transition.
 * v2: server.js:131 (SETTLED_DATAMODELS)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: start_stop_play, wait_for_playtest
 */
export const PLAYTESTS_SETTLED_DATAMODELS = Object.freeze({ Edit: Object.freeze(['Edit']), Play: Object.freeze(['Client', 'Server']) });

/**
 * One get_studio_state read while waiting for Play or Edit to be ready, time limit (ms).
 *
 * Why: A Studio coming in or out of Play is slow on purpose, so each read gets as long as a Studio list.
 * v2: server.js:2233, 2259 (STUDIO_TIMEOUT)
 * Applies to: start_stop_play
 */
export const PLAYTESTS_READY_STATE_TIMEOUT_MS = 30_000;

/**
 * Longest get_studio_state text quoted in a READY answer (characters).
 *
 * Why: The agent sees what Studio reported without a wall of text.
 * v2: server.js:2238-2239
 * Applies to: start_stop_play
 */
export const PLAYTESTS_READY_REPORT_MAX_CHARS = 300;

/**
 * Longest get_studio_state text quoted when the transition is still settling (characters).
 *
 * Why: Same as the READY quote, shorter because it follows a longer note.
 * v2: server.js:2245
 * Applies to: start_stop_play
 */
export const PLAYTESTS_READY_LATEST_MAX_CHARS = 200;

/**
 * Added to start_stop_play's answer once Play is up; {placeholders} are filled in at runtime.
 *
 * Why: One clean READY answer instead of a window of "not reachable" errors.
 * v2: server.js:2238
 * Applies to: start_stop_play
 */
export const PLAYTESTS_READY_PLAY_TEXT = 'Play mode is READY - get_studio_state reports: {state}';

/**
 * Added to start_stop_play's answer once Edit is back; {placeholders} are filled in at runtime.
 *
 * Why: Same as the Play READY answer, for stopping.
 * v2: server.js:2239
 * Applies to: start_stop_play
 */
export const PLAYTESTS_READY_EDIT_TEXT = 'Edit mode is READY - get_studio_state reports: {state}';

/**
 * start_stop_play's whole answer when Studio said "Start play hasn't finished yet" and Play then came up; {placeholders} are filled in at runtime.
 *
 * Why: Studio words an accepted start as an error; the agent is told it worked.
 * v2: server.js:2512
 * Applies to: start_stop_play
 */
export const PLAYTESTS_ASYNC_START_ACCEPTED_TEXT = 'start_stop_play accepted; Studio reported the transition as in progress and the gateway waited for it. {readiness}';

/**
 * Fills {latest} in AGENT_TEXT_HINTS_STILL_SETTLING; {placeholders} are filled in at runtime.
 *
 * Why: Quotes the latest state so the agent knows how far the transition got.
 * v2: server.js:2245
 * Applies to: start_stop_play
 */
export const PLAYTESTS_STILL_SETTLING_LATEST_TEXT = ' (latest get_studio_state: {state})';

// ---------------------------------------------------------------- agent Play wording

/**
 * Fills {where} in AGENT_TEXT_REFUSALS_PLAY_DISABLED when Play is off for every machine.
 *
 * Why: Says the refusal is not about this one machine.
 * v2: server.js:2370
 * Applies to: start_stop_play, wait_for_playtest
 */
export const PLAYTESTS_AGENT_PLAY_WHERE_EVERYWHERE_TEXT = 'on every machine';

/**
 * Fills {where} in AGENT_TEXT_REFUSALS_PLAY_DISABLED when Play is off on one machine; {placeholders} are filled in at runtime.
 *
 * Why: Names the machine so the agent can pick a Studio elsewhere.
 * v2: server.js:2370
 * Applies to: start_stop_play, wait_for_playtest
 */
export const PLAYTESTS_AGENT_PLAY_WHERE_MACHINE_TEXT = "on machine '{machine}' ({label})";

/**
 * The setting named in a Play-off refusal and list note when it is off for every machine; {placeholders} are filled in at runtime.
 *
 * Why: v2 named its config entry; v3 names the tool switch that turned Play off (Settings › All machines › Tools).
 * v2: server.js:2375 (setting: config.json disabledTools 'start_stop_play')
 * Applies to: start_stop_play, wait_for_playtest, list_roblox_studios
 */
export const PLAYTESTS_AGENT_PLAY_SETTING_EVERYWHERE_TEXT = "the tool {tool}, turned off for every machine";

/**
 * The setting named in a Play-off refusal and list note when it is off on one machine; {placeholders} are filled in at runtime.
 *
 * Why: v2 named its config entry; v3 names the tool switch that turned Play off (Settings › <machine> › Tools).
 * v2: server.js:2375 (setting: config.json disabledTools '<machine>:start_stop_play')
 * Applies to: start_stop_play, wait_for_playtest, list_roblox_studios
 */
export const PLAYTESTS_AGENT_PLAY_SETTING_MACHINE_TEXT = "the tool {tool}, turned off for machine '{machine}'";

// ---------------------------------------------------------------- wait_for_playtest wording

/**
 * wait_for_playtest's description; {placeholders} are filled in at runtime.
 *
 * Why: Says the whole protocol in one place, since agents read only the description.
 * v2: lib/playtest-queue.js:470
 * Applies to: wait_for_playtest
 */
export const PLAYTESTS_QUEUE_DESCRIPTION_TEXT = "Queue for a Studio's playtest; call before start_stop_play { is_start: true }. 'granted': start play within {grantSeconds}s, stop it as soon as done. 'waiting': call again with your ticket (dropped after {waitingSeconds}s unpolled). 'refused' (not queued): 'play_disabled' is final - use a Studio with agentPlay: true; 'ambiguous_place': pass place_id or universe_id; 'no_studio': none fits. Omit target_studio_id to let the gateway pick; use the target_studio_id of the latest answer for every playtest call. Never use autoPick: false Studios unless the user asked. release: true with ticket leaves.";

/**
 * Description of wait_for_playtest's wait_seconds; {placeholders} are filled in at runtime.
 *
 * Why: States the allowed range and the default.
 * v2: lib/playtest-queue.js:479
 * Applies to: wait_for_playtest
 */
export const PLAYTESTS_QUEUE_WAIT_SECONDS_DESCRIPTION_TEXT = 'Seconds to block, 0-{maxSeconds}. Default {defaultSeconds}; 0 joins or reports without waiting.';

/**
 * Opening of every answer for a ticket the gateway picked a Studio for; {placeholders} are filled in at runtime.
 *
 * Why: The agent must use the picked Studio's id for every call of its playtest.
 * v2: lib/playtest-queue.js:242
 * Applies to: wait_for_playtest
 */
export const PLAYTESTS_QUEUE_PICKED_USE_TEXT = "The gateway picked '{target}' for you: pass target_studio_id '{target}' to start_stop_play, execute_luau, video_capture and every other call for this playtest. ";

/**
 * How to end a turn, quoted in granted and playing answers; {placeholders} are filled in at runtime.
 *
 * Why: The next agent's turn begins only when this one's Studio is back in Edit mode.
 * v2: lib/playtest-queue.js:243
 * Applies to: wait_for_playtest
 */
export const PLAYTESTS_QUEUE_STOP_TEXT = "stop it with start_stop_play { target_studio_id: '{target}', is_start: false } as soon as you are done - your turn ends when the Studio is back in Edit mode, and the next agent's begins";

/**
 * Next step when the turn is granted; {placeholders} are filled in at runtime.
 *
 * Why: Tells the agent to start now, how to stop, and how to give the turn back.
 * v2: lib/playtest-queue.js:249
 * Applies to: wait_for_playtest
 */
export const PLAYTESTS_QUEUE_GRANTED_NEXT_TEXT = "YOUR TURN: {use}'{target}' is in Edit mode and no other queued agent is playtesting. Start the playtest now with start_stop_play { target_studio_id: '{target}', is_start: true }, then {stop}. If you no longer need it, call wait_for_playtest with release: true and this ticket.";

/**
 * Next step while the agent's playtest runs; {placeholders} are filled in at runtime.
 *
 * Why: Reminds the agent to stop Play when done.
 * v2: lib/playtest-queue.js:253
 * Applies to: wait_for_playtest
 */
export const PLAYTESTS_QUEUE_PLAYING_NEXT_TEXT = "{use}It is your turn on '{target}' and it is in Play mode; {stop}.";

/**
 * Next step while waiting on a Studio the agent named; {placeholders} are filled in at runtime.
 *
 * Why: The agent must keep polling with its ticket, and not start Play meanwhile.
 * v2: lib/playtest-queue.js:267
 * Applies to: wait_for_playtest
 */
export const PLAYTESTS_QUEUE_WAITING_NEXT_TEXT = "STILL WAITING: call wait_for_playtest again with ticket '{ticket}' to keep your place (it long-polls). A ticket not polled for {waitingSeconds}s is dropped. Do not start a playtest on this Studio meanwhile.";

/**
 * Next step while waiting on a Studio the gateway picked; {placeholders} are filled in at runtime.
 *
 * Why: The gateway may move the ticket, so the agent always uses the latest target_studio_id.
 * v2: lib/playtest-queue.js:266
 * Applies to: wait_for_playtest
 */
export const PLAYTESTS_QUEUE_WAITING_PICKED_NEXT_TEXT = "STILL WAITING on '{target}', which the gateway picked for you: call wait_for_playtest again with ticket '{ticket}' to keep your place (it long-polls; target_studio_id may be left out). If this Studio closes or Play is turned off for agents there, the gateway moves you to another one, so always use the target_studio_id of the latest answer. A ticket not polled for {waitingSeconds}s is dropped. Do not start a playtest anywhere meanwhile.";

/**
 * Note when nobody queued holds the Studio but it is not settled in Edit; {placeholders} are filled in at runtime.
 *
 * Why: Someone is playtesting outside the queue (or a transition is under way); the queue moves once Edit is back.
 * v2: lib/playtest-queue.js:263
 * Applies to: wait_for_playtest
 */
export const PLAYTESTS_QUEUE_OUTSIDE_NOTE_TEXT = "No queued agent holds '{target}', but it is in {mode} mode (datamodels: {available}) - a playtest started outside the queue, by the user or an agent, or a transition in progress. The queue moves once it is back in Edit mode.";

/**
 * Note when the Studio's state could not be read; {placeholders} are filled in at runtime.
 *
 * Why: The Studio may have closed; the agent should not wait forever.
 * v2: lib/playtest-queue.js:264
 * Applies to: wait_for_playtest
 */
export const PLAYTESTS_QUEUE_UNREADABLE_NOTE_TEXT = "Could not read the state of '{target}' just now; if it has been closed, stop waiting.";

/**
 * Refusal when no Studio may be picked; {placeholders} are filled in at runtime.
 *
 * Why: Polling again will not help until a fitting Studio is open, and a Studio kept out of picks is never a fallback.
 * v2: lib/playtest-queue.js:366
 * Applies to: wait_for_playtest
 */
export const PLAYTESTS_QUEUE_NO_STUDIO_TEXT = 'No Studio the gateway may pick {asked} and ready for an agent playtest (see studios for why each was passed over). Nothing was queued; polling again will not help until that changes. If the place is not open anywhere, open it with open_place on a machine whose Studios agents may playtest in, or ask the user. Do not fall back to a Studio kept out of automatic picks unless the user told you to use it.';

/**
 * Refusal when the candidates hold several places; {placeholders} are filled in at runtime.
 *
 * Why: The gateway never guesses which game the agent is testing.
 * v2: lib/playtest-queue.js:381
 * Applies to: wait_for_playtest
 */
export const PLAYTESTS_QUEUE_AMBIGUOUS_TEXT = 'The Studios the gateway may pick hold {count} different places, so it will not guess which game you mean. Call wait_for_playtest again with the place_id (or universe_id) of the game you are testing. Nothing was queued.';

/**
 * Refusal after PLAYTESTS_AUTO_PICK_MAX_MOVES_PER_CALL moves in one call; {placeholders} are filled in at runtime.
 *
 * Why: A call that keeps losing its Studio answers instead of moving forever.
 * v2: lib/playtest-queue.js:425
 * Applies to: wait_for_playtest
 */
export const PLAYTESTS_QUEUE_TOO_MANY_MOVES_TEXT = 'The gateway had to move you between Studios {moves} times in one call. Nothing is queued now; call wait_for_playtest again.';

// ---------------------------------------------------------------- get_console_output filters

/**
 * Console lines that count as errors when Studio's own console is filtered (a regular expression, case-insensitive).
 *
 * Why: Back in Edit mode the Play datamodels' typed logs are gone, and Studio's own console text has no message types, so errors are picked out by their usual wording.
 * v2: server.js:86 (CONSOLE_PROBLEM)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: get_console_output
 */
export const PLAYTESTS_CONSOLE_ERROR_PATTERN = "\\berror\\b|exception|stack begin|^Script '.*', Line \\d+|attempt to |failed|infinite yield";

/**
 * Console lines that count as errors or warnings when Studio's own console is filtered (a regular expression, case-insensitive).
 *
 * Why: errors_only with warnings: true adds warnings and deprecations to the error wording.
 * v2: server.js:87 (CONSOLE_PROBLEM_OR_WARNING)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: get_console_output
 */
export const PLAYTESTS_CONSOLE_WARNING_PATTERN = "\\berror\\b|exception|stack begin|^Script '.*', Line \\d+|attempt to |failed|infinite yield|warn|deprecated";

/**
 * Lines a filtered console answer returns at most, when tail does not say.
 *
 * Why: Enough to diagnose, small enough for an agent's context.
 * v2: server.js:2081, 2096 (limit: tail || 200)
 * Applies to: get_console_output
 */
export const PLAYTESTS_CONSOLE_LINE_LIMIT = 200;

/**
 * Longest single log message in a filtered answer (characters).
 *
 * Why: Long stack traces are cut so one line cannot flood the answer.
 * v2: lib/scripted-playtests.js:202 (string.sub(entry.message, 1, 400))
 * Applies to: get_console_output
 */
export const PLAYTESTS_CONSOLE_MESSAGE_MAX_CHARS = 400;

/**
 * Longest error quoted when a datamodel's log could not be read (characters).
 *
 * Why: The failure is shown inline among the log lines, so it stays short.
 * v2: server.js:2082
 * Applies to: get_console_output
 */
export const PLAYTESTS_CONSOLE_READ_ERROR_MAX_CHARS = 200;

// ------------------------------------------- settings cut on 2026-12-04
// The user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * Start/stop Play time limit (ms).
 *
 * Why: Mode changes can take minutes; timing out early would be worse than waiting.
 * Same for everyone: Play mode changes take as long as they take; timing out early helps nobody.
 * v2: server.js:94-95
 * Applies to: start_stop_play
 * Was the rule playtests.transitionTimeoutMs (a setting until 2026-12-04).
 */
export const PLAYTESTS_TRANSITION_TIMEOUT_MS = 300000;

/**
 * The Studio tool a machine must list before it takes a playtest: a connected machine whose tool list lacks it is
 * passed over (a Decision says why), as a machine that is down is. A machine that lists no tools at all still takes
 * copies, after the others: Studio MCP lists its tools only once a Studio has connected, so with none open there the
 * copy is what brings them (edu refused every copy for 19 hours, 2026-12-25). The copy then waits for the list
 * (TEST_COPIES_TOOLS_LISTED_WAIT_MS) before anything runs in it.
 *
 * Why: home joined with "Playtests here" on while the gateway still listed 0 of its tools (the list is read when the
 *   machine connects, before Studio there was open); every copy there connected and then had execute_luau refused,
 *   failing three Jungle Base runs within a minute (2026-12-07 11:57Z).
 * Learned from: home-pc's first playtests, 2026-12-07
 * Applies to: open_test_copy, run_playtest
 */
export const PLAYTESTS_MACHINE_NEEDS_TOOL = 'execute_luau';

/**
 * What agents are told when no machine is in Playtest or Both mode (machines.mode): no test copy opens anywhere. Where
 * playtests go is that setting alone, per machine, for every machine the same (default off); no machine plays as a
 * fallback (the user 2026-12-07: "It's win or Second PC" should not be a separate rule).
 * Applies to: open_test_copy, run_playtest
 */
export const PLAYTESTS_NONE_ALLOWED_TEXT = 'No machine is in Playtest or Both mode, so no test copy was opened. Tell the user to set a machine\'s Mode to Playtest or Both (Devices, or Settings > the machine), or report the test as untested.';

/**
 * What agents are told when the one machine with Playtests here on that could take a copy is not connected; copies
 * never go to a machine with it off instead. {machine} is filled in at runtime.
 * Applies to: open_test_copy, run_playtest
 */
export const PLAYTESTS_MACHINE_DOWN_TEXT = "'{machine}' allows playtests but is not connected right now. Wait a minute and try again; if it stays down, tell the user. Do not playtest on any other machine.";

/**
 * Block Play for agents who did not queue.
 *
 * Why: The queue only orders agents that cooperate; start_stop_play itself is never refused for skipping it.
 * Same for everyone: the queue orders agents that cooperate; Play is never refused for skipping it (nobody turned it on).
 * v2: lib/playtest-queue.js:8-11,439-458
 * Only told to agents; the gateway does not enforce it.
 * Applies to: wait_for_playtest, start_stop_play
 * Was the rule playtests.queue.enforced (a setting until 2026-12-04).
 * Doc-only: false is the only value: start_stop_play never checks for a turn (src/features/playtests/play.js).
 */
export const PLAYTESTS_QUEUE_ENFORCED = false;


/**
 * Test harness start time limit (ms).
 *
 * Why: From Play start to the harness reporting ready; a game that never boots must fail, not hang.
 * Same for everyone: a game that never boots must fail, and 2 min suits every game.
 * v2: lib/scripted-playtests.js:31,358-363
 * Applies to: run_playtest
 * Was the rule playtests.scripted.bootTimeoutMs (a setting until 2026-12-04).
 */
export const PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS = 120000;

/**
 * Suite run time limit (ms): each suite's own, from its request to its answer (a Play session sends its suites one
 * request each, playSuites); a multi-client test (one suite) gets it for its suite too.
 *
 * Why: A hung suite must end; 10 min suits every suite. It used to cover a whole Play session, so a packed or
 * whole-game session of about 60 suites (9,250 s of Jungle Base's suites over 3 sessions, run_5d159e76, 2026-12-08)
 * ran out with no suite reported.
 * Same for everyone.
 * v2: lib/scripted-playtests.js:32,375
 * Applies to: run_playtest
 * Was the rule playtests.scripted.suiteTimeoutMs (a setting until 2026-12-04).
 */
export const PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS = 600000;

/**
 * What a suite after a hung one in the same Play session says (PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS); {suite} is the
 * hung one, {seconds} its limit.
 *
 * Why: The hung suite may still be running in the game, and suites sent beside it could pass or fail because of it;
 * so the rest are named, not sent, and the run still answers for every suite.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_NOT_RUN_TEXT = 'not run: {suite} gave no answer within {seconds}s and may still be running in this Play session; run this suite again on its own';

/**
 * Release-check folder in the gateway's data folder, used while playtests.scripted.reportDir is empty.
 *
 * Why: A release check's report (markdown and JSON) needs a home on every install; the data folder always exists. A person who wants it elsewhere sets playtests.scripted.reportDir.
 * v2: lib/scripted-playtests.js:34 (v2's default was the user's own T3 attachments folder; the import carries it onto their install)
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_REPORT_DATA_SUBDIR = 'release-checks';

/**
 * Folder a game's harness lives in: a folder with this name under the repo's src (PLAYTESTS_SCRIPTED_LAYOUT_SEARCH_ROOT).
 *
 * Why: run_playtest finds the harness by its folder name wherever the repo keeps it, so no one's folder layout is built in. The server half is the PlayTest folder holding Service.lua, the client half the one holding Controller.lua.
 * v2: lib/scripted-playtests.js:37-38 (SERVER_DIRS, CLIENT_DIRS: the user's Framework paths, src/Common/Server/Services/Core/PlayTest and src/Common/Client/Controllers/Core/PlayTest, which this search finds)
 * The harness contract: any game's PlayTest harness follows these names (features/scripted/README.md); they name no one's own folders.
 * Applies to: run_playtest
 * Was the rule playtests.scripted.layout.serverDirs / clientDirs (settings until 2026-12-04).
 */
export const PLAYTESTS_SCRIPTED_LAYOUT_HARNESS_FOLDER = 'PlayTest';

/**
 * Folder in the game repo the harness search starts from.
 *
 * Why: Rojo projects keep game code under src; searching only there keeps the search short and out of build output and packages.
 * v2: lib/scripted-playtests.js:37-38 (every v2 harness path starts with src/)
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_LAYOUT_SEARCH_ROOT = 'src';

/**
 * How many folders deep under src the harness search looks.
 *
 * Why: Deep enough for a framework that nests services (src/Common/Server/Services/Core/PlayTest is 5 deep), shallow enough to stay quick on a big repo.
 * v2: none: v2 tried two fixed paths
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_LAYOUT_SEARCH_DEPTH = 7;

/**
 * How many folders deep under PlayTest/Units and PlayTest/Suites the test modules are written into a copy, as Rojo
 * syncs them: a folder is a Folder, a folder with an init.lua(u) is that module with the rest inside it. Only the
 * top-level modules are units or suites; the ones below are theirs to require (a shared test kit in Suites/Kit/).
 *
 * Why: Jungle Base's Suites/Kit/Handshake.lua was missing in the copy ("Kit is not a valid member of Suites", run
 *   8b4544c3, 2026-12-06); deep enough for any kit, and a bound against a folder link that loops.
 * Applies to: run_playtest, open_test_copy harness: true
 */
export const PLAYTESTS_SCRIPTED_LAYOUT_MODULE_DEPTH = 4;

// ------------------------------------------- run_playtest: the run itself (src/features/scripted/)

/**
 * How long one harness-ready check waits inside Studio (s).
 *
 * Why: Each ready check is one execute_luau call that loops in the game this long before answering WAITING, so the gateway polls a few times a minute instead of hammering Studio.
 * v2: lib/scripted-playtests.js:162 (READY_LUAU deadline os.clock() + 20)
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_READY_WAIT_SECONDS = 20;

/**
 * Gap between looks at the harness-ready flag inside one ready check (s).
 *
 * Why: A quarter second notices the ready player quickly without busy-waiting the server.
 * v2: lib/scripted-playtests.js:168 (task.wait(0.25))
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_READY_POLL_SECONDS = 0.25;

/**
 * How long one result poll waits inside Studio for the harness's Response (s).
 *
 * Why: Each poll is one execute_luau call that loops in the game this long before answering PENDING; each suite's wait is bounded by PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS.
 * v2: lib/scripted-playtests.js:182 (pollLuau deadline os.clock() + 20)
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_RESULT_WAIT_SECONDS = 20;

/**
 * Most of a suite's report one poll answers (bytes); a longer report is read in parts of this size, one poll after another.
 *
 * Why: Studio cuts an execute_luau answer at 100,000 bytes and ends it with "... (truncated)" (measured 2026-12-29). A suite whose cases carry long metrics came back cut, so its report could not be read and a suite whose every case passed was saved as failed (2026-12-28).
 * v2: none: new in v3
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_REPORT_PART_BYTES = 90_000;

/**
 * What a suite's case says when its report reached the gateway cut short or garbled: it is not run, never failed.
 *
 * Why: The suite did answer, so nothing is known to be wrong with the game; only its answer was lost on the way.
 * v2: none: new in v3
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_REPORT_UNREADABLE_TEXT = 'the report could not be read ({why}), so its results are unknown';

/**
 * Gap between looks at the harness's Response inside one poll (s).
 *
 * Why: Picks the answer up within a fifth of a second of the harness writing it.
 * v2: lib/scripted-playtests.js:189 (task.wait(0.2))
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_RESULT_POLL_SECONDS = 0.2;

/**
 * Longest Studio reply quoted in a run_playtest error (characters).
 *
 * Why: A failed open, queue, Play start, device change, clip or suite request quotes Studio's reply, cut so the answer stays readable.
 * v2: lib/scripted-playtests.js:300,348,351,355,369,373
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_QUOTE_CHARS = 300;

/**
 * Longest reply kept as a failed case's message or a clip answer (characters).
 *
 * Why: When the harness answers something that is not a report, that text becomes the failing case's message; long enough for a Luau stack trace.
 * v2: lib/scripted-playtests.js:337,380,385
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_FAILURE_MESSAGE_CHARS = 600;

/**
 * Longest reply quoted when writing the tests into a copy failed (characters).
 *
 * Why: The inject script's own error says which PlayTest folder is missing; this keeps it whole.
 * v2: lib/scripted-playtests.js:330
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_INJECT_FAILURE_CHARS = 400;

/**
 * Longest reply recorded when closing a run's copy failed (characters).
 *
 * Why: Goes to Activity only; the sweeps close a copy that stayed open.
 * v2: lib/scripted-playtests.js:310
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_CLOSE_FAILURE_CHARS = 200;

/**
 * How often a run's copy that could not be stopped and closed is tried again (ms).
 *
 * Why: A run that broke on a dropped machine link could neither stop Play nor close its copy, and nothing tried again:
 * the copy sat in Play for nearly 3 hours holding its Play turn, the idle sweep left it (it held Play), and every
 * gateway update waited on it. The run stops Play and closes the copy again this often until it works.
 * Learned from: run_586315a7, agent:4443fa90 left in Play from 21:12Z to 00:03Z (2026-12-06)
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_STRANDED_RETRY_MS = 30_000;

/**
 * How long a run keeps trying to stop and close a copy it could not (ms).
 *
 * Why: Long enough for a machine whose link dropped to come back (the Mac took 18 minutes on 2026-12-06), short
 * enough that a copy nobody can reach is left to a person; giving up is recorded in Activity.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_STRANDED_GIVE_UP_MS = 3_600_000;

/**
 * Harness boot problems shown in a run's answer.
 *
 * Why: The unit runner reports modules that failed to load; the first ten say what is wrong without flooding the answer.
 * v2: lib/scripted-playtests.js:441
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_BOOT_PROBLEMS_SHOWN = 10;

/**
 * How long one git command on a run's source may print nothing (ms); fetching and reading every file have PLAYTESTS_SCRIPTED_FETCH_TIMEOUT_MS.
 *
 * Why: a hung git must not hold the run. But a PC short of memory can stand still as a whole: the hub did for 30.6 s and for
 * 23.9 s on 2027-01-01 (08:38Z and 08:39Z), computing nothing, and right after each a git command that takes under a second
 * ended its run at the 15 s this was. Twice the longer of the two.
 * v2: lib/scripted-playtests.js:252 (execFile git timeout 15_000)
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_GIT_TIMEOUT_MS = 60_000;

/**
 * Why git gave no answer while a run's code was read. {why}: no output in time, no start, or a crash.
 *
 * Why: "timed out after 15s" left the caller to guess whether their code was at fault.
 * Applies to: run_playtest, open_test_copy, sync_test_copy
 */
export const PLAYTESTS_SCRIPTED_GIT_STOPPED_TEXT = 'git gave no answer: {why}. That is the gateway, not your code';

/**
 * Largest text git may print for a run's source (bytes); file contents have no limit of their own.
 *
 * Why: git status of a big repo with many untracked files can be large; 16 MiB is far beyond any real one.
 * v2: lib/scripted-playtests.js:252 (maxBuffer 16 * 1024 * 1024)
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_GIT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;

/**
 * Scripted runs kept, with their answers, for result_of and the dashboard.
 *
 * Why: /api/playtests shows the latest runs (testRuns), newest first; older ones are in the reports folder when a report was asked for.
 *   Runs go in the background (PLAYTESTS_SCRIPTED_ASYNC_DEFAULT), so an answer must still be kept when its caller comes back for it:
 *   about 1,400 runs a day, up to 12 threads at once in the afternoon, so 20 could push a run out within minutes (2026-12-06).
 * v2: none: new in v3 (v2 kept no run history)
 * Applies to: run_playtest, dashboard
 */
export const PLAYTESTS_SCRIPTED_RECENT_RUNS = 200;

/**
 * run_playtest runs in the background unless the caller passes async: false: the call answers at once with the run's
 * id and state, and result_of collects the answer later.
 *
 * Why: a blocking call held its caller's turn for the whole run: median 4.1 min, up to 26 min, 75% of it waiting for a
 *   copy, opening it and closing it. One thread's turn ran past 1.5 h with the user's messages and steers stuck behind it
 *   (Daily Usage, 2026-12-06). The run never depended on its caller: it finishes and keeps its answer either way.
 * v2: none: new in v3
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_ASYNC_DEFAULT = true;

/**
 * run_playtest waits in the test copies' line (TEST_COPIES_ROOM_FIRST_COME_FIRST_SERVED) until the Mac has room, instead
 * of giving up after TEST_COPIES_ROOM_WAIT_MS. A run with no copy yet goes back to the run line when an update
 * starts waiting, and on in the next gateway (PLAYTESTS_SCRIPTED_KEPT_FORMAT).
 *
 * Why: about 120 runs a day ended with "'agent' already has 4 test copies open, its limit, and none closed in the 60s"
 *   and their threads retried in a busy loop, losing their place each time (Daily Usage, 2026-12-06). Runs go in the
 *   background (PLAYTESTS_SCRIPTED_ASYNC_DEFAULT), so waiting costs the caller nothing.
 * v2: none: new in v3
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_WAIT_FOR_ROOM = true;

/**
 * The wait estimate's guess at how long one copy holds its slot (s), before any copy has finished since the start.
 *
 * Why: a copy takes about 2 to 4 minutes from opening to closed (Daily Usage, 2026-12-06: median call 4.1 min, most of it the copy);
 *   after the first copies the estimate uses their own times (PLAYTESTS_SCRIPTED_ESTIMATE_SAMPLES).
 * v2: none: new in v3
 * Applies to: run_playtest (queue position and estimated wait)
 */
export const PLAYTESTS_SCRIPTED_ESTIMATE_DEFAULT_SECONDS = 180;

/**
 * How many recent copies the wait estimate averages (how long each held its slot).
 *
 * Why: recent enough to follow the afternoon rush, enough not to swing on one slow run (2026-12-06).
 * v2: none: new in v3
 * Applies to: run_playtest (estimated wait)
 */
export const PLAYTESTS_SCRIPTED_ESTIMATE_SAMPLES = 20;

/**
 * The longest result_of may wait for a running run to end (seconds; wait_seconds, 0 to this). Left out, it waits
 * playtests.scripted.collectWaitSeconds. It answers the moment the run ends, else its state once the wait is up.
 *
 * Why: a short wait (45 s until 2026-12-08) made background callers poll: on 2026-12-07 about 1,200 timer-started
 *   turns and 2,561 result_of calls, each re-reading the caller's whole context (background spend about $2,100 that
 *   day, against $200-700 before). One long blocking call replaces them, as the 20+ min async: false calls did; the
 *   call's keep-alive (NETWORK_MCP_KEEPALIVE_MS) holds it open. The user 2026-12-08: up to 900.
 * Applies to: run_playtest (result_of, wait_seconds)
 */
export const PLAYTESTS_SCRIPTED_RESULT_OF_WAIT_SECONDS = 900;

/**
 * How often a waiting result_of call reports the run on its own stream (ms): notifications/progress against the call's
 * progressToken with the run's state, its place in line and estimated wait, what each copy is doing (the suite and Play
 * session), and the cases passed and failed so far.
 *
 * Why: a caller blocked on result_of should see the run move (the user 2026-12-09: progress every few seconds), not only the
 *   20 s keep-alive (NETWORK_MCP_KEEPALIVE_MS). Notifications cost the caller no tokens.
 * Applies to: run_playtest (result_of)
 */
export const PLAYTESTS_SCRIPTED_RESULT_OF_PROGRESS_MS = 5000;

/**
 * What a background run's state answer tells its caller to do next; {project}, {run} and {seconds}
 * (playtests.scripted.collectWaitSeconds).
 *
 * Why: the caller must know how to collect the answer without polling (Daily Usage 2026-12-08: sleep timers and
 *   result_of loops were the day's biggest background cost).
 */
export const PLAYTESTS_SCRIPTED_COLLECT_TEXT = "Running in the background. Do your other work first. When you have nothing else to do, block on playtest_result {run: '{run}'}: it waits up to {seconds} s and answers the moment the run ends. Never poll it in a loop or set sleep timers.";

/**
 * What a compact run_playtest answer says when lines are left over (playtests.scripted.answerChars); {run} and {from}.
 *
 * Why: result_of answers ran p50 6 K, p90 29 K, max 61 K characters and were cut on the agent's side, so agents asked
 *   again "to read the full failure lines" (about 1,047 near-instant calls in 4 days). The rest pages instead.
 * Applies to: run_playtest, playtest_result
 * Learned from: the 10x plan D3, 2026-12-11
 */
export const PLAYTESTS_SCRIPTED_PAGE_TEXT = "playtest_result {run: '{run}', from: {from}} gives the next lines.";

/**
 * The shortest a single line is cut to when it alone is longer than playtests.scripted.answerChars (characters).
 *
 * Why: a stack trace longer than the whole budget still shows its start, so the answer always names the first failure.
 * Applies to: run_playtest, playtest_result
 * Learned from: the 10x plan D3, 2026-12-11
 */
export const PLAYTESTS_SCRIPTED_ANSWER_MIN_CHARS = 200;

/**
 * Whose fault an untested run is when its reason's text names none (TOOLS_FAULT_PATTERNS): the gateway's.
 *
 * Why: a run that could not test is the gateway's to explain until its reason shows otherwise (a dead Studio is
 *   Roblox's, a missing harness the caller's); History's fault table keeps the reason to tell (10x plan D1, D2).
 * Same for everyone: a classification, not a preference.
 * Applies to: run_playtest (verdict untested), History
 * Learned from: the 10x plan D1, 2026-12-11
 */
export const PLAYTESTS_SCRIPTED_UNTESTED_FAULT = 'gateway';

/**
 * Folder in the data folder where each recent run's whole answer is written as <run id>.json (full_answer), removed
 * when the run leaves the recent runs (PLAYTESTS_SCRIPTED_RECENT_RUNS).
 *
 * Why: the compact answer (playtests.scripted.answerChars) leaves out each copy's timing, sync and the lines past the
 *   budget; one file per run keeps all of it readable on the hub without asking the gateway again.
 * Applies to: run_playtest, playtest_result
 * Learned from: the 10x plan D3, 2026-12-11
 */
export const PLAYTESTS_SCRIPTED_ANSWERS_SUBDIR = 'playtest-answers';

/**
 * run_playtest idempotency_key: the same key returns the run it started (state or answer), never a second run. The key
 * and a digest of the run's arguments are saved with the run (PLAYTESTS_SCRIPTED_RUNS_FILE) before it joins the line,
 * so a call cut off by a timeout, a dropped link or a restart, sent again, gets the same run id. Kept as long as the
 * run is among the recent runs (PLAYTESTS_SCRIPTED_RECENT_RUNS).
 *
 * Why: an agent whose call timed out could not tell whether its run started, and a resubmit launched it twice.
 * Applies to: run_playtest
 * Learned from: the 10x plan D4, 2026-12-11
 */
export const PLAYTESTS_SCRIPTED_IDEMPOTENCY_KEYS = true;

/** What a run_playtest whose idempotency_key names a run with other arguments answers; {key} and {run}. */
export const PLAYTESTS_SCRIPTED_IDEMPOTENCY_KEYS_TEXT = "idempotency_key '{key}' already names {run}, started with other arguments. Use a new key for a new run, or playtest_result {run: '{run}'} for that one.";

/**
 * What the answers of a run with an idempotency_key add (not_saved) while the runs could not be written to disk; {why}.
 *
 * Why: the key promises that a call sent again gets the run it started. That holds across a restart only for a run that
 *   is on disk (PLAYTESTS_SCRIPTED_RUNS_FILE), so an agent is never told a resend is safe when it is not.
 * Applies to: run_playtest, playtest_result
 */
export const PLAYTESTS_SCRIPTED_KEY_NOT_SAVED_TEXT = 'This run could not be saved on the hub ({why}). Its idempotency_key returns it only until the gateway restarts: after a restart, the same call starts another run.';

/**
 * What run_playtest says of a project project 'all' left out as its files are on another machine (hosted_elsewhere); {project},
 * {host} and {id}.
 *
 * Why: 'all' is every project on the PC the agent runs on. The same game on two PCs is two projects, and testing both in one call
 *   would double every run nobody asked for.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_HOSTED_ELSEWHERE_TEXT = "{project} was not tested: its files are on '{host}', and 'all' tests the projects of the PC you run on. To test it, name it: '{id}'.";

/**
 * File in the data folder that keeps the recent runs (PLAYTESTS_SCRIPTED_RECENT_RUNS) and their answers.
 *
 * Why: result_of must still find a run after the gateway restarts (an update): an agent whose call was cut off asks for its answer later.
 *   A run still going when the gateway stopped comes back as untested, saying so (no test of it answered), and is saved so.
 * v2: none: new in v3
 * Applies to: run_playtest (result_of), dashboard
 */
export const PLAYTESTS_SCRIPTED_RUNS_FILE = 'playtest-runs.json';

/**
 * The form in which a run waiting in line is kept for the next gateway: what it was asked (PLAYTESTS_SCRIPTED_RUNS_FILE)
 * and its frozen code (PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR). Counted up whenever either changes: a run kept in a later
 * form ends untested, saying so. 2: a place file, or code on a paired PC.
 *
 * Why: an update used to end every run still in line, and each went to the back of the line when asked for again. A run
 *   with no copy yet now takes none while an update waits, and goes on in the next gateway from the code it was asked to
 *   test. The same holds for a gateway that crashed and for a restarted PC.
 * Applies to: run_playtest, npm run update
 */
export const PLAYTESTS_SCRIPTED_KEPT_FORMAT = 2;

/**
 * The form of a kept run that has nothing the later form added. This gateway reads both.
 *
 * Why: an older gateway that is put back goes on with these runs as before. One it would test without its place file, or from a
 *   folder of the hub instead of the PC it was asked for, it must not take up.
 * Applies to: run_playtest, npm run update
 */
export const PLAYTESTS_SCRIPTED_KEPT_FORMAT_PLAIN = 1;

/** A run kept over a restart whose request or code cannot be used. {why}. Applies to: run_playtest */
export const PLAYTESTS_SCRIPTED_KEPT_CODE_LOST_TEXT = 'nothing was tested: the gateway restarted while this run waited in line, and what was kept of it cannot be used ({why}). Run it again';

/** What a run with no copy yet says while an update waits. Applies to: run_playtest */
export const PLAYTESTS_SCRIPTED_HELD_TEXT = 'waiting for a gateway update to finish; this run keeps its place and its code, and goes on by itself after it';

/**
 * In the answer of a run that waited through an update or a restart (held_in_line). {why}: which; {code}:
 * PLAYTESTS_SCRIPTED_HELD_CODE_TEXT. Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_HELD_IN_LINE_TEXT = 'This run {why}{code}';
/** {why} of PLAYTESTS_SCRIPTED_HELD_IN_LINE_TEXT for an update. {seconds}: how long. Applies to: run_playtest */
export const PLAYTESTS_SCRIPTED_HELD_UPDATE_TEXT = 'waited {seconds} s for a gateway update';
/** {why} of PLAYTESTS_SCRIPTED_HELD_IN_LINE_TEXT when the gateway stopped without one. {time}: when it was back (UTC). Applies to: run_playtest */
export const PLAYTESTS_SCRIPTED_HELD_RESTART_TEXT = 'was still in line when the gateway restarted, and went on at {time} UTC';
/** {code} of PLAYTESTS_SCRIPTED_HELD_IN_LINE_TEXT. {time}: code.taken_at (UTC); {minutes}: how old its code was as its first copy opened. Applies to: run_playtest */
export const PLAYTESTS_SCRIPTED_HELD_CODE_TEXT = '; its code is the project as it was at {time} UTC, {minutes} min before its copy opened';

/** code.changed_since_call and asked_changed when the gateway stopped before it had read the project folder once. {time}: when it was read (UTC). Applies to: run_playtest */
export const PLAYTESTS_SCRIPTED_CALL_CODE_UNKNOWN_TEXT = 'The gateway restarted before it had read the project folder for this run: it tested the folder as it was at {time} UTC, and what changed since the call is not known';

/**
 * run_playtest's cancel: <run id> ends a run, and only the agent session that started it may: a run still queued
 * leaves the line at once, and a running one has Play stopped and its copies closed. Each cancel, and each refused one,
 * is a Decision in History.
 *
 * Why: run_playtest had no way to stop a run. An accidental all-suites run (seven Play sessions) held a copy for over
 * half an hour while an update drained behind it, and its owner could only close its copies by hand as they appeared.
 * Only the owner: one agent must never end another's run.
 * v2: none: new in v3
 * Applies to: run_playtest
 * Learned from: Jungle Base's orchestrator, 2026-12-07 (run_8b24923c)
 */
export const PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY = true;

/**
 * Once the agent session that started a run has ended (DELETE /mcp, or dropped after NETWORK_MCP_CLIENT_STALE_MINUTES of
 * silence), any agent session may cancel the run (PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY still holds while it is live).
 *
 * Why: four runs whose sessions were gone held the line on 2026-12-10 and nobody could cancel them ("Only the session
 * that started run_0a696de7 may cancel it").
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_CANCEL_WHEN_OWNER_GONE = true;

/** What a run ended by run_playtest's cancel answers to anyone collecting it (PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY). */
export const PLAYTESTS_SCRIPTED_CANCEL_TEXT = 'Cancelled by the session that started it (run_playtest cancel).';

/**
 * What a copy's share of a cancelled run answers, whatever error the cancel itself caused there; {step} is what the share
 * was doing (its progress line, e.g. "playing suites Intro in edu:…").
 *
 * Why: on 2026-12-12 seven EDU runs cancelled by their own sessions just before Play reported "Play did not start: No
 * Roblox Studio instances are connected" or "The requested `studio_id` is not connected" (the cancel had closed the
 * copy), and EDU was suspected of breaking Play with its lid closed.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_CANCEL_AT_TEXT = 'Cancelled by the session that started it (run_playtest cancel), while {step}.';

/**
 * What a copy's share of a run answers once the user pressed Close, Restart or Save on that copy on the dashboard, and why
 * its suites left were not run; {step} is what the share was doing. It never goes back in line for a fresh copy.
 *
 * Why: the dashboard's buttons were all off while a playtest ran, and a run whose copy just goes away takes it for a
 * crash and opens another one. The run's other copies go on.
 * Applies to: run_playtest
 * Learned from: the user, 2027-01-01 (a test copy on a laptop: "why do i have to stop the playtest to use the buttons")
 */
export const PLAYTESTS_SCRIPTED_COPY_TAKEN_TEXT = 'The user ended this playtest from the dashboard, while {step}. Ask before running it again.';

/**
 * Label of a scripted run: its playtest-queue label and its test copies' purpose; {project} is the game's name.
 *
 * Why: Agents behind a run in the queue and the Devices map both see what the copy is for.
 * v2: lib/scripted-playtests.js:342 (label: `run_playtest ${project.name}`)
 * Applies to: run_playtest, wait_for_playtest, Devices
 */
export const PLAYTESTS_SCRIPTED_RUN_LABEL = 'run_playtest {project}';

/**
 * What a run_playtest copy that did not get the run's code answers; {why} is what its Rojo sync did (it failed, was
 * refused, or could not apply every change). Nothing runs in it: the code saved in the place is never tested instead. The
 * share gets one fresh copy (PLAYTESTS_SCRIPTED_DELIVERY_REQUEUES), then the run ends untested. A copy of a project whose
 * file maps no files has nothing to sync: the place's own code is all there is. open_test_copy keeps such a copy, with a warning.
 *
 * Why: such a copy ran the code last saved in the place, and its passes were read as passes of the code on disk.
 * Applies to: run_playtest
 * Learned from: the user, 2026-12-28 (the playtest overhaul, steps 1 and 2)
 */
export const PLAYTESTS_SCRIPTED_NOT_CURRENT_CODE_TEXT = "the copy did not get this run's code, so nothing was tested in it: its Rojo sync {why}";

/**
 * Fresh copies a run_playtest share gets when a copy did not hold exactly the run's code (its sync failed, or a script was
 * missing, different or extra); every one is given the same frozen code.
 *
 * Why: a delivery that went wrong once usually works in a fresh copy; one that goes wrong twice is worth reading about.
 * Applies to: run_playtest
 * Learned from: the user, 2026-12-28 (the playtest overhaul, step 2)
 */
export const PLAYTESTS_SCRIPTED_DELIVERY_REQUEUES = 1;

/**
 * A note of a run whose tests went on in a fresh copy (PLAYTESTS_SCRIPTED_DELIVERY_REQUEUES).
 *
 * Why: which machine held the wrong code, and what was wrong with it, is worth reading about even when the run passed.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_DELIVERY_TEXT = "{suites} ran in a fresh copy on '{to}': the one on '{from}' did not hold this run's code ({why}).";

/**
 * Said beside what the clients confirmed, when the server has listed scripts they do not.
 *
 * Why: what a client cannot see is stated, never passed over.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_CLIENT_SEES_TEXT = 'a client never gets server-only code, so only the server confirmed that; scripts the game removes as it boots were confirmed before Play';

/** What a project that maps no files tests. Applies to: run_playtest */
export const PLAYTESTS_SCRIPTED_NOTHING_MAPPED_TEXT = "the project maps no files: the game code is the place's own, as saved; the harness and tests are the project folder's";

/**
 * Where each run's frozen code is kept while it runs, in the data folder (sources.js).
 *
 * Why: every copy of a run tests one set of code, whatever happens to the project folder meanwhile. Deleted when the run ends.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR = 'playtest-exports';

/**
 * Where the gateway keeps the base branch it fetched for change and source_dir runs, in the data folder: one bare git repo
 * per checkout, borrowing the checkout's own objects.
 *
 * Why: a fetch in someone's checkout would move its remote branches; no checkout is ever written to.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_BASES_SUBDIR = 'playtest-bases';

/**
 * Files read and written at once while a run's code is frozen.
 *
 * Why: 6,000 files take about 2 s with 16 or more; more than this gains nothing.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_EXPORT_PARALLEL_FILES = 32;

/**
 * Runs that take their code at the same moment: reading the project's files, and the script list Rojo makes of them.
 *
 * Why: alone a game of 7,000 files took 24 s, eight at once took 60 s each, and some 25 at once (every call an update had held)
 *   over 200 s, so no copy opened for 3.5 minutes. With six the first copies open after about a minute and as many runs get
 *   their code per minute.
 * Applies to: run_playtest, open_test_copy and sync_test_copy (ref)
 * Learned from: the update of 2027-01-02, 07:32Z
 */
export const PLAYTESTS_SCRIPTED_CODE_AT_ONCE = 6;

/**
 * A call that started a run answers after this long at the latest (ms), though the run still takes its code.
 *
 * Why: agents' programs give up on a call after a minute or less, and then have no run id to ask with. Within this time a
 *   mistake in the call or the code is still answered at once.
 * Applies to: run_playtest
 * Learned from: two calls without a run id after the update of 2027-01-02
 */
export const PLAYTESTS_SCRIPTED_ANSWER_BY_MS = 20_000;

/**
 * Wait before looking again at a project folder that changed while its code was being frozen (ms).
 *
 * Why: files are saved in bursts; the limit on the whole is the setting playtests.scripted.settleSeconds.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_EXPORT_SETTLE_PAUSE_MS = 250;

/**
 * Wait before looking again once playtests.scripted.settleSeconds is over and the run waits in line for its copy (ms).
 *
 * Why: the run would wait in line anyway, so it keeps looking for a quiet moment; one look at a project of 6,000 files costs
 *   about half a second of processor time, and several runs may wait for an hour.
 * Applies to: run_playtest
 * Learned from: three whole-folder runs untested in one morning while other agents were adding suites, 2026-12-30
 */
export const PLAYTESTS_SCRIPTED_EXPORT_LATE_PAUSE_MS = 5000;

/**
 * Said first in the answer when a suite the run asked for, its unit tests or its overrides_module changed between the call
 * and the moment its code was taken. {what}: which; {time}: that moment (UTC).
 *
 * Why: a run's code may be taken well after the call, and its caller may have gone on editing: it must not take the answer
 *   for one about what it had when it asked.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_ASKED_CHANGED_TEXT = '{what} changed after this run was asked for: it tested the project folder as it was at {time} UTC (code.changed_since_call has every file)';

/**
 * The lowest marker a run's frozen project file carries among its place ids; a random one from here up names one run.
 *
 * Why: the Rojo server answering with it is the run's own, never another program or project on the same port. No Roblox
 * place id is near this size, and it is still a whole number everywhere.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_EXPORT_MARKER_MIN = 2 ** 47;

/**
 * File contents asked of git in one go (bytes), for change and source_dir runs.
 *
 * Why: one git process per few thousand files, without holding a whole big game in memory at once.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_BLOB_BATCH_BYTES = 32 * 1024 * 1024;

/**
 * Links followed one after another before one counts as going round in circles.
 *
 * Why: the same number the operating systems use.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_LINK_HOPS = 40;

/**
 * Fetching the base branch, or reading a whole game's files from git, time limit (ms).
 *
 * Why: a fetch goes over the internet; a remote that never answers must not hold the run for ever.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_FETCH_TIMEOUT_MS = 120_000;

/**
 * What a run tested, in words, by where its code came from.
 *
 * Why: a result means something only beside the code it is about.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_SOURCE_WHAT_TEXT = Object.freeze({
  folder: 'the project folder as it was when the run started',
  change: '{branch} at {commit}, plus {files} from the project folder',
  source_dir: 'source_dir merged with {branch} at {commit}',
  staged: '{branch} at {commit}, plus {staged} from staged_dir',
  staged_change: '{branch} at {commit}, plus {staged} from staged_dir and {files} from the project folder',
});

/**
 * run_playtest staged_dir: the file in that folder that says what the run takes from it (staged.js): its code folder, the
 * repo files its work removes, and each model with where it goes, its top instances' names and how many instances it holds.
 *
 * Why: work that is not in the project folder yet (an import with its code and its models) could only be tried by hand in
 *   an agent's own copy, which proves nothing about the code that ran. A list says what the owner expects, so a wrong file,
 *   place or count stops the run instead of being tested.
 * Applies to: run_playtest
 * Learned from: Hollow Game's interface imports, 2026-12-30
 */
export const PLAYTESTS_SCRIPTED_STAGED_LIST = 'staged.json';
/** Applies to: run_playtest. See PLAYTESTS_SCRIPTED_STAGED_LIST. */
export const PLAYTESTS_SCRIPTED_STAGED_NO_LIST_TEXT = 'nothing was tested: staged_dir {folder} has no {list}, the list of what the run takes from it';
/** Applies to: run_playtest. See PLAYTESTS_SCRIPTED_STAGED_LIST. */
export const PLAYTESTS_SCRIPTED_STAGED_LIST_WRONG_TEXT = "nothing was tested: staged_dir's {list} is not right: {what}";
/** Applies to: run_playtest. See PLAYTESTS_SCRIPTED_STAGED_LIST. */
export const PLAYTESTS_SCRIPTED_STAGED_OUTSIDE_TEXT = 'nothing was tested: {path} leads out of staged_dir or the project';
/** Applies to: run_playtest. See PLAYTESTS_SCRIPTED_STAGED_LIST. */
export const PLAYTESTS_SCRIPTED_STAGED_MODEL_WRONG_TEXT = 'nothing was tested: the model {file} cannot be used: {what}';
/** Applies to: run_playtest. See PLAYTESTS_SCRIPTED_STAGED_LIST. */
export const PLAYTESTS_SCRIPTED_STAGED_CHANGED_TEXT = 'nothing was tested: staged_dir changed while the run took it. Run again once it is quiet';
/** Applies to: run_playtest. See PLAYTESTS_SCRIPTED_STAGED_LIST. */
export const PLAYTESTS_SCRIPTED_STAGED_BOTH_TEXT = 'nothing was tested: change and staged_dir both have {names}. Leave each file to one of them';
/** Applies to: run_playtest. See PLAYTESTS_SCRIPTED_STAGED_LIST. A code folder one level too high or too low looks like this. */
export const PLAYTESTS_SCRIPTED_STAGED_UNUSED_TEXT = 'nothing was tested: the project uses none of the code in staged_dir ({names}). Its files must lie by their path in the repo';
/** Applies to: run_playtest. See PLAYTESTS_SCRIPTED_STAGED_LIST. */
export const PLAYTESTS_SCRIPTED_STAGED_GONE_TEXT = '{names} is not in {branch}, so it cannot be removed';

/**
 * Where a copy holds the staged models until all are there and checked, and that folder's name.
 *
 * Why: a model is counted and its place looked at before it goes in, so a wrong one is never half in. ServerStorage reaches no client.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_STAGED_MODELS_SERVICE = 'ServerStorage';
/** Applies to: run_playtest. See PLAYTESTS_SCRIPTED_STAGED_MODELS_SERVICE. */
export const PLAYTESTS_SCRIPTED_STAGED_MODELS_NAME = '__RAGStagedModels';
/** A copy the staged models could not be brought into: a fresh one takes its place. Applies to: run_playtest. See PLAYTESTS_SCRIPTED_STAGED_MODELS_SERVICE. */
export const PLAYTESTS_SCRIPTED_STAGED_MODELS_NOT_IN_TEXT = 'the staged models could not be brought into the copy: {why}';
/** The place does not take a staged model as its list says. Applies to: run_playtest. See PLAYTESTS_SCRIPTED_STAGED_LIST. */
export const PLAYTESTS_SCRIPTED_STAGED_MODEL_NOT_PLACED_TEXT = 'nothing was tested: a staged model did not go in: {what}';
/** The frozen models' folder in a run's export. Applies to: run_playtest. See PLAYTESTS_SCRIPTED_STAGED_LIST. */
export const PLAYTESTS_SCRIPTED_STAGED_MODELS_SUBDIR = 'models';

/**
 * Answers of a run whose code could not be frozen; nothing opens. {names}: the files.
 *
 * Why: a mistake in the source goes straight back to its author, by file name, before any machine is used.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_SOURCE_MISSING_TEXT = 'nothing was tested: the project uses files that are not there: {names}';
/** Applies to: run_playtest. See PLAYTESTS_SCRIPTED_SOURCE_MISSING_TEXT; the limit is playtests.scripted.settleSeconds. */
export const PLAYTESTS_SCRIPTED_SOURCE_UNSETTLED_TEXT = 'nothing was tested: the project folder kept changing for {seconds} s, until a copy was free for the run, so no one version of it could be taken: {names}. Run again once it is quiet';
/** Applies to: run_playtest. See PLAYTESTS_SCRIPTED_SOURCE_MISSING_TEXT. */
export const PLAYTESTS_SCRIPTED_SOURCE_CONFLICT_TEXT = 'nothing was tested: source_dir has conflicts to resolve first: {names}';
/** Applies to: run_playtest. See PLAYTESTS_SCRIPTED_SOURCE_MISSING_TEXT. */
export const PLAYTESTS_SCRIPTED_SOURCE_FETCH_TEXT = 'nothing was tested: could not fetch {branch}: {why}';
/**
 * What a ref is, in words, when its code is tested or synced into a copy. {ref} at {commit}; {branch} at {main}: the base
 * branch a branch or pull request is merged with, when that has anything it does not.
 *
 * Why: agents on any PC test what they pushed, and a result is only about the exact commits it names.
 * Applies to: run_playtest, open_test_copy, sync_test_copy
 */
export const PLAYTESTS_SCRIPTED_REF_WHAT_TEXT = Object.freeze({ exact: '{ref} at {commit}', merged: '{ref} at {commit}, merged with {branch} at {main}' });
/** A ref that is no branch name, pull request or commit. Applies to: run_playtest, open_test_copy, sync_test_copy. See PLAYTESTS_SCRIPTED_REF_WHAT_TEXT. */
export const PLAYTESTS_SCRIPTED_REF_WRONG_TEXT = "'{ref}' is not a branch name, a pull request ('#12') or a commit";
/** Applies to: run_playtest, open_test_copy, sync_test_copy. See PLAYTESTS_SCRIPTED_REF_WHAT_TEXT. */
export const PLAYTESTS_SCRIPTED_REF_NOT_THERE_TEXT = "{repo}'s remote has no {ref}: push it first, and name a branch as the remote does, without origin/";
/** Applies to: run_playtest, open_test_copy, sync_test_copy. See PLAYTESTS_SCRIPTED_REF_WHAT_TEXT. */
export const PLAYTESTS_SCRIPTED_REF_SHORT_COMMIT_TEXT = 'the hub does not have a commit {ref}: give the whole commit id, so it can be fetched, or refs/heads/{ref} if it is a branch';
/** Applies to: run_playtest, open_test_copy, sync_test_copy. See PLAYTESTS_SCRIPTED_REF_WHAT_TEXT. */
export const PLAYTESTS_SCRIPTED_REF_FETCH_TEXT = 'could not fetch {ref} of {repo}: {why}';
/** Applies to: run_playtest, open_test_copy, sync_test_copy. See PLAYTESTS_SCRIPTED_REF_WHAT_TEXT. */
export const PLAYTESTS_SCRIPTED_REF_CONFLICT_TEXT = '{ref} conflicts with {branch} in {names}: merge {branch} into it and push, then ask again';
/** linked_refs names a repo the project's links do not lead to. Applies to: run_playtest, open_test_copy, sync_test_copy. See PLAYTESTS_SCRIPTED_REF_WHAT_TEXT. */
export const PLAYTESTS_SCRIPTED_REF_LINKED_UNKNOWN_TEXT = 'linked_refs names {names}, which the project does not use. The repos it uses: {repos}';

/** Applies to: run_playtest. See PLAYTESTS_SCRIPTED_SOURCE_MISSING_TEXT; the limit is playtests.scripted.exportsMaxMb. */
export const PLAYTESTS_SCRIPTED_EXPORTS_FULL_TEXT = "nothing was tested: the frozen code of the runs going now fills the {max} MB set for it ('Disk for frozen test code'). Run again once another run has ended";

/**
 * Answer of a copy whose scripts are not exactly the run's, before Play. {what}: the scripts missing, different and extra.
 *
 * Why: a result from a mix of old and new code says nothing about either.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_SOURCES_WRONG_TEXT = "the copy did not hold exactly this run's code, so nothing was tested in it: {what}";
/** Applies to: run_playtest. See PLAYTESTS_SCRIPTED_SOURCES_WRONG_TEXT: the same once Play has booted. {side}: the server, or a client. */
export const PLAYTESTS_SCRIPTED_SOURCES_WRONG_IN_PLAY_TEXT = "{side} did not run exactly this run's code, so no suite was started: {what}";

/**
 * What the name of a project's list of place-only scripts ends in, beside its project file: default.project.json has
 * default.place-scripts.json.
 *
 * Why: a script saved in the place itself is in no file, so an old one there could reach a test unseen. Named after the
 * project file, since a repo may hold several projects, each with a place of its own.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_PLACE_SCRIPTS_SUFFIX = '.place-scripts.json';

/**
 * What the name of the file that names a project's own place file ends in, beside its project file: core.project.json has
 * core.place-file.json, {"file": "../places/core.rbxl"}. run_playtest then makes its copies from that file.
 *
 * Why: a small test place need not be published to be tested in. Rojo refuses a project file with a field it does not
 * know, so it cannot be named there.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_PLACE_FILE_SUFFIX = '.place-file.json';
/** Applies to: run_playtest. {file}: the file that names the project's place file, which cannot be used. See PLAYTESTS_SCRIPTED_PLACE_FILE_SUFFIX. */
export const PLAYTESTS_SCRIPTED_PLACE_FILE_INVALID_TEXT = 'nothing was tested: {file} {why}';
/** Applies to: run_playtest. See PLAYTESTS_SCRIPTED_PLACE_FILE_SUFFIX. */
export const PLAYTESTS_SCRIPTED_PLACE_FILE_KIND_TEXT = 'nothing was tested: {file} is not a .rbxl or .rbxlx place file';
/** Applies to: run_playtest. See PLAYTESTS_SCRIPTED_PLACE_FILE_SUFFIX. */
export const PLAYTESTS_SCRIPTED_PLACE_FILE_GONE_TEXT = 'nothing was tested: there is no place file at {file}';
/** Applies to: run_playtest. A place file that is saved again and again while the run copies it. */
export const PLAYTESTS_SCRIPTED_PLACE_FILE_UNSETTLED_TEXT = 'nothing was tested: {file} kept changing for {seconds} s while it was copied. Run again once it is saved';
/** The folder in a run's frozen code that holds its place file. Applies to: run_playtest */
export const PLAYTESTS_SCRIPTED_PLACE_FILE_SUBDIR = 'place';

/**
 * Answer of a copy with scripts only the place has that are not on the project's list. {file}: the list.
 *
 * Why: such a script may be old code. The saved place holds it, so another copy would too: none is opened.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_PLACE_SCRIPTS_UNLISTED_TEXT = 'nothing was tested: the place has {count} that no file in the run\'s code or the project folder makes and that {file} does not list: {names}. Delete what is old from the place; list what belongs there, by path and class{live}';
/** Applies to: run_playtest. The end of PLAYTESTS_SCRIPTED_PLACE_SCRIPTS_UNLISTED_TEXT ({live}) when the live project folder's scripts could not be read, so one of them may be among those named. */
export const PLAYTESTS_SCRIPTED_LIVE_FOLDER_UNREAD_TEXT = '. The project folder\'s own scripts could not be told apart from these: {why}';
/**
 * Why scripts were taken out of a run's copies before the check (the answer's code.removed).
 *
 * Why: a copy starts as the place was saved, with whatever the live sync had put in it: other work in the project folder
 *   that is not in the run's code. Rojo leaves such a script where the project or a folder's own settings
 *   (ignoreUnknownInstances) tell it to keep what it does not know, and then every run on the newest main was refused for it.
 * Applies to: run_playtest
 * Learned from: ten change runs in a row untested over three scripts of another agent's unfinished work, 2026-12-30
 */
export const PLAYTESTS_SCRIPTED_REMOVED_TEXT = 'the project folder had these when the place was saved, but the run\'s code does not: taken out of its copies before the check';
/** Applies to: run_playtest. {file}: the project's list of place-only scripts, which cannot be read. See PLAYTESTS_SCRIPTED_PLACE_SCRIPTS_SUFFIX. */
export const PLAYTESTS_SCRIPTED_PLACE_SCRIPTS_INVALID_TEXT = 'nothing was tested: {file} {why}';
/**
 * What the answer says of a project without a list of its place-only scripts.
 *
 * Why: such a project's place-only scripts are counted and named but never stop a run, which its author should know.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_PLACE_SCRIPTS_NO_LIST_TEXT = 'missing: scripts only the place has are named (place_only) but do not stop the run. To stop on any the project does not expect, list those it does in {file} beside its project file';

/**
 * Place-only scripts the whole answer names, ready for the project's list; past this they are only counted.
 *
 * Why: a project that maps no files has every script of its place here, thousands in a big game.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_PLACE_SCRIPTS_SHOWN = 1000;

/**
 * Names shown when scripts or files are listed in an answer; the rest are counted.
 *
 * Why: a copy that got none of its code would list thousands.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_SOURCES_NAMED = 10;

/**
 * How much of each script's SHA-256 is compared (hex characters).
 *
 * Why: 64 bits tell any two scripts apart, and the list stays a few hundred KB for 6,000 of them.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_SOURCES_HASH_CHARS = 16;

/**
 * Services never looked into for a copy's scripts.
 *
 * Why: Roblox's own scripts live there; they are no part of a place.
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_SOURCES_SKIP_SERVICES = Object.freeze(['CoreGui', 'CorePackages']);

/**
 * The attribute a checked copy carries on ReplicatedStorage: the run and its list of scripts. Play's server and clients
 * read it back, so what they run came from the copy that was checked.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_SOURCES_STAMP_ATTRIBUTE = 'GatewayTestedCode';

/**
 * Reading every script of a copy, time limit (ms).
 *
 * Why: 5,800 scripts (83 MB) take 0.3 to 0.7 s, 2.5 s while other players still start; past this Studio is stuck.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_SOURCES_TIMEOUT_MS = 60_000;

/**
 * The attribute a multi-client test's server and the gateway talk through before the suites: "ready" (every player has
 * booted), then "go" (every side runs the run's code) or "stop".
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_SOURCES_STATE_ATTRIBUTE = 'GatewayCode';

/**
 * How long a multi-client test's server waits for the gateway to have checked every side's code (seconds).
 *
 * Why: the gateway finds the test's Studios and reads each one's scripts meanwhile, a few seconds in all; a gateway that
 * is gone must not leave the test open for ever.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_SOURCES_WAIT_SECONDS = 120;

/**
 * Error texts meaning "this machine can't run a playtest", not "the test failed" (a regular expression, case-insensitive):
 * Studio tools missing on the copy's machine (agentText.AGENT_TEXT_REFUSALS_TOOL_NOT_ON_MACHINE), the machine's tools
 * not listed yet (PLAYTESTS_MACHINE_NEEDS_TOOL), Playtests here turned off between the run's turn and its copy, or the
 * machine's Studio link older than its Studio ("Client proxy is out of date, restart to update"), a paired machine's app
 * that let a host call time out or is passed over for it (DEVICES_UNANSWERED_SKIPS_PLAYTESTS), or whose link dropped,
 * or a machine whose Studios could not be listed before the launch, so nothing was launched there, or one taken out of
 * the playtest pool or being checked meanwhile (PLAYTESTS_MACHINE_OUT_TEXT, PLAYTESTS_MACHINE_CHECKING_TEXT).
 * A run_playtest copy that fails with one before any test ran goes back to its run's place in line for another machine
 * (PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES), never again to one that failed it while another can take playtests.
 *
 * Why: home's 0-tools state failed six Jungle Base runs in two minutes (2026-12-07 11:57-11:59Z, run_75eb62ef,
 *   run_c2b869b6, run_fd0ccf88, run_3790c746, run_3cea7c36, run_1b4368a6); each reported a failure though no test ran,
 *   and each agent had to notice and send its run again (the user: "make sure all the tests rerun"). On edu (2026-12-07
 *   14:33Z, edu:a30cbb17) every execute_luau answered "Client proxy is out of date" after Studio updated under a running
 *   link, and the run was reported as a test failure.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_MACHINE_FAULT_PATTERN = "is not provided by machine '|lists no execute_luau yet|Playtests are not allowed on '|Client proxy is out of date|has no room left for this copy|cannot emulate network delay|did not answer host\\.|did not answer \\S+ the last time the gateway asked|which is not connected to the hub|Could not check '[^']+' for |is out of the playtest pool|is being checked before it takes more playtests";

/**
 * How many times in a row a machine fails to open and connect a test copy, or to bring up a whole multi-client test (its
 * server and every player, after PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_TRIES), before it is checked
 * (playtests.takeOutFailingMachines): a trial (a copy of an empty place, testCopies.TEST_COPIES_TRIAL_PLACE, asked for what
 * failed: PLAYTESTS_MACHINE_TRIAL_CLIENTS) runs there at once, and no new copy goes there until it has. It passes: the machine stays in the playtest pool, and the failure is put
 * down to that game's place or session (PLAYTESTS_MACHINE_GAME_FAULT_TEXT). It fails: the machine is out of the pool.
 * The two are counted apart, and one that worked starts its count again. A refusal, a cancelled run, a person's own
 * launch, a signed-out Studio and the gateway stopping count for neither.
 *
 * Why: one failure is often chance (Studio crashes about once in 300 Plays); two in a row are the machine or the game, and
 *   only a place that is no game's tells which: one broken game must not empty the pool for every other. A machine that
 *   is left in ends every run sent there untested.
 * Applies to: open_test_copy, run_playtest
 * Learned from: 2026-12-28, the playtest overhaul (the user approved taking failing machines out by themselves)
 */
export const PLAYTESTS_MACHINE_OUT_AFTER_FAILURES = 2;

/**
 * How long after a machine is taken out of the playtest pool (the check's trial failed: PLAYTESTS_MACHINE_OUT_AFTER_FAILURES)
 * its next trial runs (ms): the same trial again (PLAYTESTS_MACHINE_TRIAL_CLIENTS), and the machine is back once one passes. A trial takes room under testCopies.maxPerMachine and its turn under
 * studio.launch.gapMs like any copy, and none starts while an update waits; one that could not start says nothing about
 * the machine and is tried again after PLAYTESTS_SCRIPTED_MACHINE_RECHECK_MS (after the same gap if a Studio was started).
 *
 * Why: long enough for a Studio that is restarting or a machine that is catching up, short enough that a chance failure
 *   costs little.
 * Applies to: open_test_copy, run_playtest
 */
export const PLAYTESTS_MACHINE_TRIAL_FIRST_GAP_MS = 120_000;

/**
 * How much longer a machine out of the playtest pool waits for its next trial after each one that failed (times the gap
 * before), up to PLAYTESTS_MACHINE_TRIAL_MAX_GAP_MS.
 *
 * Why: a machine that needs a person must not have a Studio started on it every two minutes.
 * Applies to: open_test_copy, run_playtest
 */
export const PLAYTESTS_MACHINE_TRIAL_GAP_GROWTH = 2;

/**
 * The longest a machine out of the playtest pool waits between trials (ms).
 *
 * Why: a machine someone fixed comes back within the hour with nobody telling the gateway.
 * Applies to: open_test_copy, run_playtest
 */
export const PLAYTESTS_MACHINE_TRIAL_MAX_GAP_MS = 3_600_000;

/**
 * The longest a machine out of the playtest pool waits between trials while runs wait for a machine (ms), in place of
 * PLAYTESTS_MACHINE_TRIAL_MAX_GAP_MS. It counts from the last trial, so a machine already past it is tried at once.
 *
 * Why: a machine someone fixed would sit out for up to an hour more while runs stand in line for it.
 * Applies to: open_test_copy, run_playtest
 */
export const PLAYTESTS_MACHINE_TRIAL_WAITED_MAX_GAP_MS = 600_000;

/**
 * Why a machine is checked, or out of the playtest pool, by what it failed to bring up: 'copy' or 'session'. {times}, {why}.
 *
 * Applies to: gateway_status, Activity, open_test_copy, run_playtest
 */
export const PLAYTESTS_MACHINE_OUT_WHY_TEXT = Object.freeze({
  copy: '{times} test copies in a row did not open and connect there ({why})',
  session: '{times} multiplayer tests in a row did not get their server and every player up there ({why})',
});

/**
 * How many clients a trial starts beside its server in the empty place, on a machine that did not get multi-client tests
 * up. All of them must join within PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS, at the first try. It takes room for all of
 * its Studios under testCopies.maxPerMachine, as a run's own such test does; with none it is pending. On a machine that did
 * not open copies, the trial's copy opens, connects, plays solo and stops.
 *
 * Why: a solo trial passes on a machine that opens every place but loses players, and its failures would be put down to
 *   the games; two are the fewest that show one of several going missing.
 * Applies to: open_test_copy, run_playtest
 * Learned from: 2026-12-28, one machine whose two-player tests came up incomplete 4 times of 6
 */
export const PLAYTESTS_MACHINE_TRIAL_CLIENTS = 2;

/**
 * What a machine did in a trial that passed, by what it had failed to bring up: 'copy' or 'session'. {clients}.
 *
 * Applies to: Activity, run_playtest
 */
export const PLAYTESTS_MACHINE_TRIAL_DID_TEXT = Object.freeze({ copy: 'opened and played an empty place', session: 'got a server and {clients} players up in an empty place' });

/**
 * What a failure is put down to when a trial passes on the machine it happened on, by what failed.
 *
 * Applies to: Activity, run_playtest
 */
export const PLAYTESTS_MACHINE_GAME_FAULT_TEXT = Object.freeze({ copy: "the game's place", session: "the game's multiplayer test" });

/**
 * What a run whose failure set off a check of its machine (PLAYTESTS_MACHINE_OUT_AFTER_FAILURES) says of the outcome, in
 * its error. {machine}; {did}: PLAYTESTS_MACHINE_TRIAL_DID_TEXT; {what}: PLAYTESTS_MACHINE_GAME_FAULT_TEXT.
 *
 * Applies to: run_playtest
 */
export const PLAYTESTS_MACHINE_VERDICT_TEXT = Object.freeze({
  passed: "'{machine}' then {did}, so this is put down to {what}, not the machine",
  failed: "an empty place failed on '{machine}' too, so this is put down to the machine, now out of the playtest pool: run the test again",
  'not now': "whether '{machine}' or {what} is at fault is not known yet: the machine is checked with an empty place as soon as it can be",
});

/**
 * What an agent that asks for a machine being checked (PLAYTESTS_MACHINE_OUT_AFTER_FAILURES) is told. {machine}, {why},
 * {when}. It matches PLAYTESTS_SCRIPTED_MACHINE_FAULT_PATTERN, as PLAYTESTS_MACHINE_OUT_TEXT does.
 *
 * Applies to: open_test_copy, run_playtest
 */
export const PLAYTESTS_MACHINE_CHECKING_TEXT = "'{machine}' is being checked before it takes more playtests: {why}, so an empty place is tried there first ({when}). Leave out machine to get another one, or try again in a few minutes.";

/**
 * What an agent that asks for a machine out of the playtest pool is told. {machine}, {why}, {when}. It matches
 * PLAYTESTS_SCRIPTED_MACHINE_FAULT_PATTERN, so a run_playtest share already on its way there goes to another machine.
 *
 * Applies to: open_test_copy, run_playtest
 */
export const PLAYTESTS_MACHINE_OUT_TEXT = "'{machine}' is out of the playtest pool: {why}. It comes back by itself once a trial passes there ({when}). Leave out machine to get another one, or report the test as untested.";

/**
 * How many times one run_playtest copy goes back in line after its machine could not run it
 * (PLAYTESTS_SCRIPTED_MACHINE_FAULT_PATTERN, before any test ran), each a Decision, before the run reports the error.
 * Its place is the one its run was asked for, never ahead of a run asked for earlier: at the front, runs that kept losing a
 *   copy there passed every older two-player run, which waited up to two hours for places on one machine (2026-12-31).
 *
 * Why: home's 0-tools state failed six Jungle Base runs at once (2026-12-07 11:57Z); the machine was at fault, not the
 *   game, so the run is tried on another machine instead of reported as a test failure. Two bounds a machine that keeps
 *   failing after it was passed over.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES = 2;

/**
 * Error texts meaning "the copy's Studio went away" (a regular expression, case-insensitive): Studio MCP said its
 * connection dropped while a call ran (health.HEALTH_END_CALLS_ON_STUDIO_DISCONNECT_TEXT). When it ends the copy's
 * start of Play, or its first harness-ready check after Play started, or a multi-client test's start or report polls,
 * before any suite answered, the run's share goes back in line for a fresh copy (PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES)
 * instead of reporting a failure. A multi-client test's own server or player Studio that crashes is
 * PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS's: the test is ended at once and started again in the same copy.
 *
 * Why: Studio on macOS segfaults now and then in the first seconds of Play (an RBX Worker thread, the same stack in
 *   0.748 and 0.749; macOS shows "Roblox Studio quit unexpectedly"). On the MacBook, 13 of 4,039 copies that played
 *   between 2026-11-30 and 2026-12-07 crashed 0.4-3.9 s after Play started. The rate is the same whether Play started
 *   35 s or minutes after the copy opened, so the Play warm-up (playtests.warmupSeconds) does not prevent it. Each
 *   crash failed its run ("Play did not start: ... disconnected", run_4f93f313, 2026-12-07 22:29Z) and an agent had
 *   to send the run again.
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_PLAY_CRASH_PATTERN = "disconnected from .+ Studio MCP while '";

/**
 * How many times one run_playtest copy goes back in line after its Studio went away as Play started
 * (PLAYTESTS_SCRIPTED_PLAY_CRASH_PATTERN, before any suite was sent), each a Decision, before the run reports the error.
 * It goes back to its run's place in line (as PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES), and may go to the same machine:
 * the crash is Studio's, not the machine's.
 *
 * Why: the crash is rare (about one Play start in 300 on the MacBook, 2026-11-30 to 2026-12-07), so one new copy
 *   almost always plays; a second crash in a row is reported, so a game that crashes Studio every time is not retried
 *   for ever.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES = 1;

/**
 * Error texts meaning "the copy stopped answering, or its machine dropped" (a regular expression, case-insensitive): a
 * call that got no answer in time (agentText.AGENT_TEXT_REFUSALS_CALL_TIMED_OUT), a Studio the gateway marked
 * unresponsive and now answers for (health.HEALTH_QUARANTINE_AFTER_TEXT), a Studio that dropped its connection
 * mid-call (health.HEALTH_END_CALLS_ON_STUDIO_DISCONNECT_TEXT), a machine that is not connected (machines/backend.js),
 * and a machine whose link closed under the call (the MCP client's "Connection closed", error -32000).
 * When one ends a run_playtest copy's call after its tests were written in, the suites that had not answered yet are
 * not reported as failures: they go back in line for a copy on another machine (PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES),
 * and so do unit tests that had not reported.
 *
 * Why: a playtest machine blue-screened at 03:53Z on 2026-12-09 and restarted twice by 04:10Z; run_5374b721 had a suite
 *   on it, which came back as "FAIL <suite> > (run): Tool 'execute_luau' got no answer from <copy> within 40s", a test
 *   failure no test caused, and the agent had to see that and send the suite again (run_998f9854). The same machine
 *   blue-screened again at 11:10Z; run_44929c9d and run_1d4cb67f had copies there, and their suites came back as
 *   "could not run 'execute_luau': MCP error -32000: Connection closed", which the first pattern did not cover.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_COPY_LOST_PATTERN = "got no answer from .+ within|is not responding|disconnected from .+ Studio MCP while '|is not connected|could not run '[a-z_]+': MCP error -32000: Connection closed";

/**
 * How many times one run_playtest copy's unanswered suites go back in line after the copy stopped answering or its
 * machine dropped mid-run (PLAYTESTS_SCRIPTED_COPY_LOST_PATTERN), each a Decision. They go back to their run's place in
 * line (as PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES), never to the machine that lost them while another can take playtests; the suites that answered keep their results.
 * The run says where they ran again (PLAYTESTS_SCRIPTED_COPY_LOST_TEXT). A second loss is reported: each suite left is
 * listed as not run with PLAYTESTS_SCRIPTED_COPY_LOST_NOT_RUN_TEXT, and the run is untested unless a case really failed.
 *
 * Why: the user, 2026-12-09, after that machine's crash: a run whose copy's machine goes down should run those suites again,
 *   not hand the agent a failure to rerun by hand. Once: a suite that hangs its Studio every time is reported after
 *   one more try, not moved from machine to machine.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES = 1;

/** The run's note when lost suites ran again (PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES); {suites}, {to}, {from} and {why} are filled in. */
export const PLAYTESTS_SCRIPTED_COPY_LOST_TEXT = "{suites} ran again on '{to}' after the copy on '{from}' stopped answering mid-run ({why}).";

/** Why a suite was not run when its copy stopped answering and it was not run again (PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES); {machine} and {why} are filled in. */
export const PLAYTESTS_SCRIPTED_COPY_LOST_NOT_RUN_TEXT = "not run: the copy on '{machine}' stopped answering ({why})";

/**
 * Why unit tests gave no report when Studio took the call and never answered it; {why} is that call's error.
 *
 * Why: a busy or frozen Studio and a unit test that never yields look the same from outside, so the text says what is
 *   known and what to look at, and calls neither a dropped connection nor a failed test.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_UNITS_SILENT_TEXT = 'the unit tests gave no report: Studio did not answer while they ran ({why}). A unit test that never yields freezes Studio like this too, so check them if it happens again';

/**
 * Error lines a copy logs when Studio there could not load one of the game's assets (a regular expression,
 * case-insensitive): an animation, sound, mesh or image Roblox refused to that Studio's account.
 * PLAYTESTS_SCRIPTED_ASSET_FAULT_MIN_ERRORS different ones in one copy give its run an asset_warning (sounds: an
 * audio_warning) saying what didn't load. They never stop the machine taking copies (the user 2026-12-07: "Remove A game's
 * assets won't load there"; the per-game machine fault and the account blocks are gone).
 *
 * Why: JB copies on edu logged "Failed to load animation … serverplaceid=0" for 15 animations the same runs loaded on
 *   agent and home (2026-12-07, run_772788bd, edu:f9d1db33): Studio there was not authorised as its panel showed, and
 *   every run of the game that landed there tested without its animations. Its Cars runs then logged only "Failed to
 *   fetch TexturePack in Workspace.Pedestrians…" (run_466ab816, run_d9b85833), which the animation-only pattern missed:
 *   textures, SurfaceAppearances, packages, models, images and InsertService/LoadAsset refusals count too.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_ASSET_FAULT_PATTERN = 'Failed to load animation|Animation failed to load|Failed to load sound|Failed to load mesh|Failed to load texture|Failed to fetch TexturePack|Failed to load SurfaceAppearance|Failed to load package|Failed to load model|Failed to load image|not authorized to access asset|(InsertService|LoadAsset)[^\\n]*(not authorized|denied|permission|failed)|assetdelivery\\.roblox\\.com/v1/asset\\?id=';

/**
 * Asset-load errors (PLAYTESTS_SCRIPTED_ASSET_FAULT_PATTERN) that are a sound's (a regular expression,
 * case-insensitive): PLAYTESTS_SCRIPTED_ASSET_FAULT_MIN_ERRORS sounds in one copy give the run an audio_warning, apart
 * from the asset_warning of other assets.
 *
 * Why: the Mac was faulted for Jungle Base twice on "Failed to load sound … User is not authorized to access Asset"
 *   (run_6221f7e9, 2026-12-07) while its cars drove fine: the sounds belong to another group (Patio Games), and private
 *   audio fails in an unpublished copy for any account outside it, on every machine alike. With edu and home out too,
 *   Jungle Base had no machine for half an hour at a time.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_ASSET_AUDIO_PATTERN = 'Failed to load sound|\\baudio\\b|SoundId';

/**
 * Error lines in which Roblox refused an asset to the account Studio runs as (a regular expression, case-insensitive),
 * apart from assets that failed to load for another reason. One is enough: beside a failed case it is a likely cause.
 *
 * Why: a run on a machine whose account had no permission for a game's sounds failed its sound checks, and the answer gave
 *   the failed cases without saying so; whoever read it looked for the mistake in the code.
 * Applies to: run_playtest, playtest_result
 */
export const PLAYTESTS_SCRIPTED_ASSET_REFUSED_PATTERN = 'not authorized to access asset|no permission to load asset';

/**
 * The line right before a run's failed cases when a copy they failed in was refused assets
 * (PLAYTESTS_SCRIPTED_ASSET_REFUSED_PATTERN). {account} is " (Studio signed in as <name>)" when the gateway has read it,
 * else empty. The verdict stays failed: only the reader can tell whether a check needed one of these assets. Their ids are
 * in the whole answer, at the copy (assets_refused.ids).
 * Applies to: run_playtest, playtest_result
 */
export const PLAYTESTS_SCRIPTED_ASSETS_REFUSED_TEXT = 'ASSETS REFUSED on {machine}{account}: Roblox gave that account no permission for {count} of the assets this copy asked for. A failed check that needs one of them can fail for that alone, whatever the code does. Asset ids: copies[].assets_refused in full_answer';

/**
 * How many different assets (PLAYTESTS_SCRIPTED_ASSET_FAULT_PATTERN, by asset id or instance; sounds counted apart)
 * one copy must fail before its run carries an asset_warning (or an audio_warning).
 *
 * Why: one missing asset is usually the game's own (a deleted or private id) and fails on every machine alike; edu
 *   failed 15 at once (2026-12-07). Three keeps a single bad id from warning on every run.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_ASSET_FAULT_MIN_ERRORS = 3;

/**
 * A run's asset_warning (PLAYTESTS_SCRIPTED_ASSET_FAULT_MIN_ERRORS assets failed in one copy), the same words list_devices gives
 * for that machine until its account changes or a later copy of the game there loads them; {account} is
 * " (Studio signed in as <name>)" when the gateway has read it, else empty. A warning only: nothing holds the machine.
 *
 * Why: the user 2026-12-12, after MacBook's Studio ran a wrong account's copies for 44 minutes: "it should just be like a
 *   warning saying assets arent loading" (instead of a setting that holds the machine). Off Devices since the user
 *   2026-12-30: "remove assets arent loading or whatever doesnt make sense to keep that there".
 * Applies to: run_playtest, list_devices
 */
export const PLAYTESTS_SCRIPTED_ASSET_WARNING_TEXT = "Assets aren't loading on {machine}{account}: {count} of {game}'s assets did not load in this copy ({line}); checks that need them may be off";

/**
 * run_playtest network: {incomingReplicationLag: seconds} plays its suites under that much delay on everything each
 * Studio of the test receives (Studio's only network emulation setting, launches.STUDIO_HOST_REPLICATION_LAG_SETTING):
 * one value for the run, so a multi-client test's server and every player get the same. 0 or no network is today's
 * behaviour. This is the most Studio takes.
 *
 * Why: a ragdoll's stutter showed in live play and never in Studio suites at 0 ms (2026-12-10); Studio clamps the
 *   setting to 0-10 s.
 * Learned from: 2026-12-10
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_NETWORK_LAG_MAX_SECONDS = 10;

/**
 * A copy emulating network delay keeps it to itself: Studio writes the setting to the machine's settings file
 * (launches.STUDIO_HOST_GLOBAL_SETTINGS_FILES), which every Studio started there reads, so the gateway sets it inside one
 * window per machine and puts the file's value back before the window ends. In the window no Studio starts there: no
 * launch (the launcher's machine lock, after studio.launch.gapMs from the machine's last launch, so a Studio still
 * starting has read the file) and no multi-client test's Studios. A solo copy sets the delay in its own Studio and the
 * file is put back at once; a multi-client test's server and players read it from the file as they start, so the file
 * holds it until they have joined. After the run the copy's own value goes back too, and the file is checked (and put
 * back if anything wrote it since), before the copy closes. A copy's Studio may write its settings again mid-run, so
 * while a run plays with the delay on a machine every Studio start there (each launch: the launcher's beforeLaunch; each
 * multi-client test's start) is preceded by a check of the file. Studio may also write the delay a moment after a
 * window put the file back: that check, and the one after the run, put it back, and the copy plays on. A copy that may
 * hold the delay (its set failed after reaching Studio) still gets its own value back after the run. While a run plays
 * with the delay on a machine, a window takes the machine's value from that run (or from a put-back still owed), never
 * from a file a copy's Studio wrote. What a window would put back is kept on disk
 * (PLAYTESTS_SCRIPTED_NETWORK_RESTORE_FILE) until it is back: a gateway that stops mid-window puts it back when it
 * starts, and a put-back that did not take is done before the next Studio starts there. Such a copy closes after the
 * run, like every copy. Copies on one machine with different
 * delays run at once: each Studio keeps the value it set.
 *
 * Why: the user 2026-12-10: no leaks into the next copy or into the user's own Studio on that machine. run_f095fadb
 *   (2026-12-10): a Mac's copy wrote the delay to the file just after the window put it back; the copy failed with
 *   "still holds IncomingReplicationLag 0.2, not 0", and nothing set it back or checked the file again.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE = true;

/**
 * Where the machine settings network windows would put back are kept until they are back, in the data folder:
 * {"<machine>": seconds}.
 *
 * Why: a gateway that stops between setting a delay and putting the file back must still put it back, and so must a
 *   run whose machine could not be reached as it ended.
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_NETWORK_RESTORE_FILE = 'network-restore.json';

/**
 * Why a machine cannot run a copy with network delay: its link offers no way to read and write Studio's settings file.
 * It matches PLAYTESTS_SCRIPTED_MACHINE_FAULT_PATTERN, so the share goes to another machine.
 *
 * Why: the delay is set only where the file can be put back (PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE).
 * Applies to: run_playtest
 */
export const PLAYTESTS_SCRIPTED_NETWORK_NO_HOST_TEXT = "'{machine}' cannot emulate network delay: {why}";

/**
 * Before a multi-client test starts its server and players on a machine, the gateway reads when Studio there last
 * renewed its sign-in token (host.tokenRenewedAt, signIn.SIGN_IN_TOKEN_RENEWED_LINE). When the token may run out while
 * the test's Studios start (from PLAYTESTS_SCRIPTED_TOKEN_RENEW_EARLIEST_MS after that renewal, within
 * PLAYTESTS_SCRIPTED_TOKEN_START_SPREAD_MS from now), it starts the test once the token has surely run out
 * (PLAYTESTS_SCRIPTED_TOKEN_RENEW_LATEST_MS after the renewal): the test's server, which Studio starts seconds before
 * the players, then renews it alone and the players start with the new one. A Decision says when it waits. A machine
 * whose app cannot tell (an older app, no log) starts at once.
 *
 * Why: Studio starts a test's players a second apart. When the token ran out between them, the first player renewed it
 *   and the next one, holding the old token from its start, was refused ("Token has been revoked"); that player's
 *   Studio then logged the account out ("Deleting and logging out security cookies") and saved the next account in
 *   Studio's own account list as the one every later Studio there signs in as. The MacBook ran test copies on another,
 *   banned account 2026-12-12 08:35-09:18Z and from 14:09Z 2026-12-13 (the user: "it just logs into <that account> and
 *   freezes the ban message on my screen"). Every Mac sign-out since 2026-12-09 was a test player refused this way.
 * Learned from: 2026-12-13 (MacBook logs ..._20261212T083349Z_Studio_c6df6 and ..._20261213T140800Z_Studio_e9979)
 * Applies to: run_playtest (multi-client tests)
 */
export const PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN = true;

/**
 * The earliest a Studio starting renews the sign-in token after its last renewal (ms), for
 * PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN.
 *
 * Why: on a machine starting Studios every minute, renewals came 13 min 58.8 s to 13 min 59.8 s apart at the closest
 *   (the token lives 15 minutes; Studio renews it in its last minute), so the turn allows for a renewal from a little
 *   before that.
 * Learned from: 2026-12-13 (MacBook renewals 12:25:30, 12:39:29, 13:40:03, 13:54:02, 14:08:01Z)
 * Applies to: run_playtest (multi-client tests)
 */
export const PLAYTESTS_SCRIPTED_TOKEN_RENEW_EARLIEST_MS = 13 * 60_000 + 45_000;

/**
 * By when after its last renewal any Studio starting surely renews the sign-in token (ms), for
 * PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN: a test that would start too close to the renewal starts then.
 *
 * Why: the closest renewals came within 14 minutes of each other (PLAYTESTS_SCRIPTED_TOKEN_RENEW_EARLIEST_MS), so a few
 *   seconds past that the token has run out for every Studio that starts.
 * Learned from: 2026-12-13 (MacBook renewals)
 * Applies to: run_playtest (multi-client tests)
 */
export const PLAYTESTS_SCRIPTED_TOKEN_RENEW_LATEST_MS = 14 * 60_000 + 5_000;

/**
 * How long a multi-client test's Studios take to start and sign in, from the gateway's start (ms): the window in which
 * the sign-in token must not run out (PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN).
 *
 * Why: the server signed in about 2 s after the start and its two players about 6 and 7 s after; the window allows for
 *   more players and a slow machine.
 * Learned from: 2026-12-13 (MacBook test 14:07:54Z: server signed in 14:07:55.9, players 14:08:00.9 and 14:08:02.1)
 * Applies to: run_playtest (multi-client tests)
 */
export const PLAYTESTS_SCRIPTED_TOKEN_START_SPREAD_MS = 30_000;

/**
 * The Decision when PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN waits.
 * Applies to: run_playtest, Activity
 */
export const PLAYTESTS_SCRIPTED_TOKEN_TURN_TEXT = "{label}: waiting {seconds}s to start the multi-client test on '{machine}': Studio's sign-in token there runs out about now (renewed {renewed}), and players starting together as it runs out sign the account out; after it, the test's server renews it alone";

/**
 * A multi-client test an agent starts itself with execute_luau (PLAYTESTS_AGENT_TESTS_API in its code) waits its turn as
 * run_playtest's does: in the launcher's window for its machine, studio.launch.gapMs after the last Studio start there
 * (STUDIO_LAUNCH_GAP_COUNTS_TEST_STARTS), and never as Studio's sign-in token runs out
 * (PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN). The call is sent once, unchanged, and answers as soon as Studio does;
 * the next launch on the machine waits until the test's Studios have started. A Decision says each wait. Any other
 * execute_luau goes at once.
 *
 * Why: these starts were outside both guards. The MacBook was signed out twice on 2026-12-27: at 20:31Z a test's server
 *   started one second after a copy, and at 23:13Z a test's two players started as the token ran out. Three more
 *   sign-outs there since 2026-12-24 were a test's server and a copy starting together.
 * Learned from: the user, 2026-12-27 ("is there anyway we can stop these machines form signing out")
 * Applies to: execute_luau
 * Agents are told: PLAYTESTS_AGENT_TESTS_HELD_TEXT.
 */
export const PLAYTESTS_AGENT_TESTS_TAKE_TURN = true;

/**
 * The StudioTestService method that starts a multi-client test's server and players as Studios of their own, for
 * PLAYTESTS_AGENT_TESTS_TAKE_TURN.
 *
 * Why: its other tests play inside the Studio they are started in, so they sign nothing in. Every multi-client start
 *   agents wrote on 2026-12-26 and 2026-12-27 names it.
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: execute_luau
 */
export const PLAYTESTS_AGENT_TESTS_API = 'ExecuteMultiplayerTestAsync';

/**
 * An agent's multi-client test whose player count its code does not give as a number has started once no new Studio of
 * it came for this long (ms), for PLAYTESTS_AGENT_TESTS_TAKE_TURN.
 *
 * Why: Studio starts a test's players 1 to 3 seconds apart, about 11 seconds after its server.
 * Learned from: 2026-12-27 (MacBook logs: server 23:12:59Z, players 23:13:10Z and 23:13:13Z)
 * Applies to: execute_luau
 */
export const PLAYTESTS_AGENT_TESTS_SETTLE_MS = 10_000;

/**
 * An agent is told its test's start was held from this long on (ms).
 *
 * Why: a shorter wait is only the checks themselves.
 * Applies to: execute_luau
 */
export const PLAYTESTS_AGENT_TESTS_HELD_NOTE_FROM_MS = 2_000;

/** What an agent is told when its test's start was held (PLAYTESTS_AGENT_TESTS_TAKE_TURN); {placeholders} are filled in at runtime. */
export const PLAYTESTS_AGENT_TESTS_HELD_TEXT = "The gateway started this multiplayer test {seconds} s after you asked: Studios that start together on '{machine}' can sign its Roblox account out, so they take turns.";

/** Whose wait a Decision names for an agent's own multi-client test (PLAYTESTS_AGENT_TESTS_TAKE_TURN); {target} is its Studio. */
export const PLAYTESTS_AGENT_TESTS_LABEL_TEXT = "an agent's multiplayer test in {target}";

/**
 * A run's account_warning, and the grey line Devices shows for that machine while Studio there still runs as that
 * account: a copy ran on another Roblox account than the machine's copy before it. {account} and {previous} are the
 * accounts. A warning only: nothing holds the machine (only "Playtests here" and the copy limit do).
 *
 * Why: when a test player's sign-in fails, Studio logs the account out and switches the machine to the next account in
 *   its own account list (PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN): the MacBook ran copies on a banned account and
 *   nothing in the runs' answers said so. Orchestrator 2026-12-13: "Warn only. When a copy starts on a different
 *   account than the machine's last one, the test result and the Devices card say which account it is."
 * Applies to: run_playtest, Devices
 */
export const PLAYTESTS_SCRIPTED_ACCOUNT_WARNING_TEXT = 'Studio on {machine} ran this copy signed in as {account}, not {previous} as for its copies before: checks that need that account (its assets, its permissions) may be off';
