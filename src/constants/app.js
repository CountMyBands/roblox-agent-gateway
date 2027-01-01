// @ts-check
// Fixed values for app: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/app.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

// ------------------------------------------------------------- release

/**
 * This build is the product: it replaces v2 on v2's ports and acts in full.
 *
 * Why: v3 is built beside the live gateway (the rebuild plan §6.1), so until the cut-over it takes its own dev ports and only watches. This is the one switch the cut-over commit flips (scripts/cutover.mjs; the cut-over notes). Every value that differs between "beside v2" and "the product" is built from it: NETWORK_V3_DEV_PORT (5747, then the network.port rule, 4747), TRANSFER_RELAY_V3_DEV_PORT (5750, then the transfer.relay.port rule, 4750) and GATEWAY_MODE (observe, then full). The data folder does not change (DATA_FOLDER_NAME): v2's stays untouched for the rollback.
 * Same for everyone: a build phase, not a preference.
 * v2: none: new in v3
 * Learned from: the rebuild plan §6.1, §6.3
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 */
export const GATEWAY_RELEASE = true;

// ------------------------------------------------------------- startup

/**
 * Start at login only for the installed app.
 *
 * Why: A development run would register "Electron" in the OS startup list.
 * v2: electron/main.cjs:507-511
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule app.launchAtLogin.packagedOnly.
 */
export const APP_LAUNCH_AT_LOGIN_PACKAGED_ONLY = true;

/**
 * One copy of the app at a time.
 *
 * Why: Launching again focuses the running window, or passes it --restart, --stop or --quit.
 * v2: electron/main.cjs:17-22,71,93-103
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule app.singleInstance.
 */
export const APP_SINGLE_INSTANCE = true;

/**
 * Wait for the gateway to answer at start (ms).
 *
 * Why: The window and tray wait this long for the embedded gateway before showing it as starting.
 * v2: electron/main.cjs:300-308
 * Was the fixed rule app.startup.gatewayWaitMs.
 */
export const APP_STARTUP_GATEWAY_WAIT_MS = 15_000;

/**
 * APP_STARTUP_GATEWAY_WAIT_MS counts only until the gateway takes calls; the rest of its start (the hub certificate, the
 * device port) is awaited as it goes, and a step that fails still fails the start.
 *
 * Why: the doorway hands the new gateway the calls it held for an update as soon as it listens, so a limit that fired
 * later quit the app under those calls. 2026-12-13 17:02Z: 22 held calls were delivered at 17:02:32-35Z, the limit fired
 * at 17:02:41Z and the app quit with all of them running.
 * Applies to: the desktop app's start (hub)
 * Learned from: 2026-12-13 16:00Z deploy outage
 */
export const APP_STARTUP_LIMIT_TO_LISTENING = true;

/**
 * When the app fails to start.
 *
 * Why: v2 writes the error to desktop.log and quits, with no dialog.
 * v2: electron/main.cjs:801-804
 * Was the fixed rule app.startup.onFailure.
 */
export const APP_STARTUP_ON_FAILURE = 'quitAndLog';

/**
 * An error nothing caught in the app's main process is written to desktop.log, with its stack, and the app keeps running. It never opens Electron's own error box.
 *
 * Why: With no handler, Electron shows "A JavaScript error occurred in the main process" in a modal box that blocks the whole main process until someone clicks it. On the Mac (3.0.74) one opened at 2026-12-05 ~11:04Z: the device link to the hub, its :4747 and desktop.log all stopped for hours, unseen, while the user works on that Mac.
 * v2: none (Electron's default box)
 * Applies to: the app on the hub and on every device
 * Learned from: 2026-12-05, the Mac's device link dead since 11:04Z (main thread in NSAlert runModal, found with sample over SSH)
 */
export const APP_UNCAUGHT_LOGGED = true;

/** How many characters of an uncaught error's stack desktop.log keeps (APP_UNCAUGHT_LOGGED). */
export const APP_UNCAUGHT_STACK_CHARS = 2000;

/**
 * Every error the app hits also goes to the hub's Activity as "The app hit an error" with its text, on the hub and from every paired machine:
 * an uncaught error or unhandled rejection, a crashed window, an Electron helper process that died, and the text of any box the app opens.
 * A paired machine sends them over its device link, keeping the last APP_ERRORS_QUEUED_MAX while it is not connected.
 *
 * Why: the user: "Keep logs of the app, idk why you're not, I shouldn't have to do that." The Mac's 3.0.74 error box was only ever on their screen;
 * desktop.log alone sits on each machine, where nobody looks until something is already broken.
 * Applies to: the app on the hub and on every device; the hub's Activity
 * Learned from: 2026-12-05, the Mac's frozen error box (pid 33725); the user's answer to Q1
 */
export const APP_ERRORS_TO_ACTIVITY = true;

/** At most this many app errors a minute reach Activity from one machine (APP_ERRORS_TO_ACTIVITY); desktop.log still gets every one. */
export const APP_ERRORS_TO_ACTIVITY_PER_MINUTE = 10;

/** How many characters of an app error Activity shows (APP_ERRORS_TO_ACTIVITY); desktop.log keeps up to APP_UNCAUGHT_STACK_CHARS. */
export const APP_ERROR_ACTIVITY_CHARS = 600;

/** How many app errors a paired machine keeps for the hub while its link is down, newest kept (APP_ERRORS_TO_ACTIVITY). */
export const APP_ERRORS_QUEUED_MAX = 10;

/**
 * desktop.log rolls over at this size: it becomes desktop.log.1 (the older ones move up), keeping APP_DESKTOP_LOG_KEEP old files.
 *
 * Why: The app now logs every error it hits (APP_ERRORS_TO_ACTIVITY), and desktop.log only ever grew.
 * Applies to: desktop.log on every machine
 */
export const APP_DESKTOP_LOG_MAX_MB = 5;

/** How many rolled-over desktop.log files are kept (desktop.log.1 newest), APP_DESKTOP_LOG_MAX_MB. */
export const APP_DESKTOP_LOG_KEEP = 3;

/**
 * Start from the shipped config.
 *
 * Why: With no config yet, the app copies the example config.json into the data folder.
 * v2: electron/main.cjs:116-119
 * Was the fixed rule app.firstRun.seedConfig.
 */
export const APP_FIRST_RUN_SEED_CONFIG = true;

/**
 * The setup checklist's file in the data folder (src/features/setup/index.js): when a Studio on the hub and an agent
 * were first seen, and whether the Devices "Get started" card is hidden.
 *
 * Why: Those two steps stay done once seen, even with Studio closed or no agent connected right now.
 * v2: none: new in v3 (onboarding audit, 2026-12-07)
 */
export const SETUP_FILE = 'setup.json';

/**
 * An install already in use the first time the checklist runs (more than one machine, a Rojo project or a key) starts
 * with the Get started card hidden.
 *
 * Why: The card is for a new install; an upgraded one would show it while Studio happens to be closed.
 * v2: none: new in v3 (onboarding audit, 2026-12-07)
 * Applies to: the Devices Get started card, GET /api/setup
 */
export const SETUP_HIDE_ON_EXISTING_INSTALL = true;

// ------------------------------------------------------- window and quit

/**
 * Closing the window.
 *
 * Why: A closed window is destroyed, so a dashboard nobody looks at holds no memory and polls nothing.
 * v2: electron/main.cjs:517-519,568
 * Learned from: 2026-11-18
 * Was the fixed rule app.window.closeAction.
 */
export const APP_WINDOW_CLOSE_ACTION = 'destroy';

/**
 * Finish calls in progress before quitting.
 *
 * Why: Quitting from anywhere (tray, OS, installer) first lets running calls and uploads finish.
 * v2: electron/main.cjs:639-661,808-812
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Was the fixed rule app.quit.drainFirst.
 */
export const APP_QUIT_DRAIN_FIRST = true;

/**
 * Force the exit after quitting (ms).
 *
 * Why: A quit started by the OS was otherwise ignored after draining, and the process stayed up for good.
 * v2: electron/main.cjs:655-660
 * Was the fixed rule app.quit.forceExitMs.
 */
export const APP_QUIT_FORCE_EXIT_MS = 3000;

/**
 * A window open when the app stops for an update or restart opens again in the next app, if it starts within (ms).
 *
 * Why: An update stops the app (its window goes with it) and starts the new one hidden, so the window the user was using vanished mid-click and left nothing behind. The old app notes its window was showing (APP_REOPEN_WINDOW_FILE); the next start shows its window even with --hidden.
 * Applies to: the desktop app, npm run update
 * Learned from: the user, 2026-12-05 (Uploads went blank during a deploy)
 */
export const APP_REOPEN_WINDOW_WITHIN_MS = 600_000;

/**
 * The window's console errors and renderer crashes go to desktop.log, at most this many lines a minute (0: none).
 *
 * Why: A dashboard page that broke left nothing behind: the app's log never saw the page's own errors, so the
 * next blank page could not be explained. Errors only (not warnings or info), with the window's admin or device
 * token cut out, and capped so a page that throws in a loop cannot fill the disk; a crash or a hung renderer is
 * always logged.
 * Applies to: the desktop app's window, desktop.log
 * Learned from: the user, 2026-12-05 ("i clicked on uploads and the app broke"); asked for by the annotation worker
 */
export const APP_WINDOW_CONSOLE_ERRORS_PER_MINUTE = 20;

/**
 * How long the app's main process may be busy before desktop.log and Activity say so (ms). The main process runs the gateway
 * and owns the window: while it is busy the window cannot repaint or take a click, Windows shows it "Not Responding" with a
 * plain icon, and Electron's 'unresponsive' (a hung page) never fires, so without this nothing was written.
 *
 * Why: the user (2026-12-06, 3.0.184): "the gateway just froze, I was just on the Keys page, and it also lost its icon"; desktop.log had
 * nothing after start-up and the hub answered again afterwards.
 * Applies to: the desktop app (hub and device), desktop.log, Activity
 */
export const APP_MAIN_STALL_LOG_MS = 2000;

/** How often the main-process stall watch looks (APP_MAIN_STALL_LOG_MS), in ms: a late look is a busy stretch. */
export const APP_MAIN_STALL_CHECK_MS = 500;

/** How many Activity lines logged during a busy stretch the stall line names (APP_MAIN_STALL_LOG_MS), newest last. */
export const APP_MAIN_STALL_ACTIVITY_LINES = 3;

/**
 * The shortest wait of the main thread worth keeping for the stall line (APP_MAIN_STALL_LOG_MS), in ms: a flushed file or a
 * process start (src/core/blockingSteps.js).
 *
 * Why: the line said how long the app was busy, never with what; the runs' logs could not tell a slow disk from work of the app's own.
 * Applies to: the stall line in desktop.log and Activity
 */
export const APP_MAIN_STALL_STEP_MIN_MS = 100;

/** How many of those waits are kept (APP_MAIN_STALL_STEP_MIN_MS), the newest ones. */
export const APP_MAIN_STALL_STEPS_KEPT = 50;

/**
 * The app keeps a record of its own run in the data folder (APP_RUN_RECORD_FILE): its pid, version and start, its last
 * sign of life with its memory (every APP_RUN_RECORD_ALIVE_MS), and how it ended: a stop with who asked for it, or the
 * process's own exit code. The next start reads it, and a run that ended with neither gets one line in desktop.log and
 * Activity (app/runRecord.js lastRunLine): when it was last alive, its memory, and that something outside the app ended it.
 * The user is notified too when it was serious (lastRunFailure, PROBLEMS_SERIOUS).
 *
 * Why: the hub was gone from 2026-12-12 17:25Z with nothing in desktop.log after 16:40Z. A process another program ends
 * (taskkill, Task Manager, a job object closing, a crash Windows does not report) can write nothing as it goes, so the
 * only place to say it is the next start.
 * Applies to: the desktop app (hub and device), desktop.log, Activity
 * Learned from: 2026-12-12, the hub killed at ~17:24:46Z when T3 released the idle session whose npm run update had started it
 */
export const APP_RUN_RECORD = true;

/** The run record's file in the data folder (APP_RUN_RECORD). */
export const APP_RUN_RECORD_FILE = 'app-run.json';

/** How often the run record notes the app is alive, with its memory (APP_RUN_RECORD), in ms: a run that is killed ends at most this long after its last note. */
export const APP_RUN_RECORD_ALIVE_MS = 60_000;

/**
 * The share of the JS heap limit in use at a killed run's last sign of life from which the next start's line says it
 * most likely ran out of memory (APP_RUN_RECORD).
 */
export const APP_RUN_RECORD_HEAP_NEAR_LIMIT = 0.9;

/**
 * npm run update (and node scripts/start-app.mjs) start the packaged Windows app through WMI (Win32_Process Create),
 * like Studio launches (STUDIO_LAUNCH_WINDOWS_VIA_WMI), so the app is not the starting shell's child and is in no job
 * object of the program that ran it. Without WMI it is started detached, and the script says the app ends when the
 * program that ran it closes.
 *
 * Why: Node's detached spawn keeps the child in the caller's job object (libuv never asks to break away), and an agent
 * host runs each agent session's shell in a job that kills everything in it when the session closes. The hub started by
 * the 16:06Z deploy was killed at ~17:24:46Z, when T3 released that worker's idle session, and was down 10 minutes.
 * Applies to: npm run update, node scripts/start-app.mjs
 * Learned from: 2026-12-12, hub gone 17:25-17:35Z with nothing in its logs
 */
export const APP_START_WINDOWS_VIA_WMI = true;

/**
 * How long npm run update (and node scripts/start-app.mjs) wait for the app they started to say its start finished
 * (readyAt in its run record, APP_RUN_RECORD) with its process still running, in ms. Only then do they say "up"; an app
 * that exits, or whose process is gone, is said at once, with desktop.log's last lines, and the script exits non-zero.
 * Nothing restarts it.
 *
 * Why: at the 2026-12-13 16:00Z deploy the new app quit at 17:02:41Z ("the gateway did not start within 15000 ms") after
 * its gateway had briefly answered /api/status, and npm run update printed "up. mia: connected …" from that answer and
 * exited 0; agents' calls then waited behind the doorway until 17:06:25Z.
 * Applies to: npm run update, node scripts/start-app.mjs
 * Learned from: 2026-12-13 17:02Z deploy (3.0.217)
 */
export const APP_START_READY_WAIT_MS = 90_000;

/**
 * The gateway's git reads (the repo state a test copy was made next to, a playtest run's code info) and every process
 * the app's runner starts (src/machines/hosts/run.js: PowerShell, sh, gh and the rest) start on a worker thread
 * (src/core/offThreadExec.js), never on the main thread. A test that passes its own spawn runs in-thread.
 *
 * Why: on Windows starting a process blocks the thread that starts it, and on the hub that took 0.5-2.6 s a time. A CPU
 * profile of 2026-12-13 17:45-17:52Z: 45 process starts held the main thread 23 s (5.5% of the time), 40 of them git
 * from these two reads, and each long one was a "main process was busy" line (17:46:23Z 3.1 s, 17:48:03Z 2.2 s): the
 * window froze and every agent's call waited. The other 5 were the runner's PowerShell (up to 2.2 s each). Timed on a
 * clean export (90 starts of git, cmd and node): the main loop's worst delay was 26-41 ms in-thread and 16 ms (the
 * timer's own step) off it.
 * Applies to: run_playtest, open_test_copy, every place host and app tool run, the desktop app's main process
 * Learned from: 2026-12-13 main-process stalls of 2-20 s on the hub
 */
export const APP_EXEC_OFF_MAIN_THREAD = true;

/** How many of desktop.log's last lines npm run update and start-app.mjs print when the app they started did not come up (APP_START_READY_WAIT_MS). */
export const APP_START_FAILED_LOG_LINES = 12;

/** The longest console error kept in desktop.log (characters); longer ones are cut, with an ellipsis. */
export const APP_WINDOW_CONSOLE_ERROR_MAX_CHARS = 2000;

/** The note an app stopping for an update leaves in its data folder when its window was showing (APP_REOPEN_WINDOW_WITHIN_MS). */
export const APP_REOPEN_WINDOW_FILE = 'reopen-window.json';

/**
 * npm run update waits, after packing, until no playtest is running before it stops the app; meanwhile the gateway
 * starts no new playtest (APP_UPDATE_HOLDS_TOOLS): those calls wait for the new gateway (APP_UPDATE_QUEUES_HELD_CALLS).
 *
 * Why: Agents kept starting playtests back to back, so a deploy waited over an hour for a quiet moment, and a deploy
 * that stopped the app anyway would have cut runs off. With an update pending, the runs already going finish, new
 * ones wait for the new gateway (APP_UPDATE_QUEUES_HELD_CALLS), and the update goes as soon as the last one ends. Other calls are
 * short: the stop's own drain (NETWORK_GATEWAY_DRAIN_MS) lets them finish and the doorway holds new ones.
 * Applies to: npm run update, run_playtest, open_test_copy, wait_for_playtest
 * Learned from: 2026-12-05, a deploy held from 10:27 past 11:40 by back-to-back Jungle Base runs (orchestrator: "a deploy drain")
 */
export const APP_UPDATE_WAITS_FOR_PLAYTESTS = true;

/** The tools that start a playtest (or a copy to play in) or a Blender job, which an update pending holds for the new gateway (APP_UPDATE_QUEUES_HELD_CALLS) and waits for. */
export const APP_UPDATE_HOLDS_TOOLS = Object.freeze(['run_playtest', 'open_test_copy', 'wait_for_playtest', 'run_blender', 'open_blender']);

/**
 * What an agent is told when an update pending turns its call away (APP_UPDATE_WAITS_FOR_PLAYTESTS); {tool}, {since}, {count}, {runs}.
 * Over HTTP such calls are held instead (APP_UPDATE_QUEUES_HELD_CALLS); this is for a call made inside the hub's own process.
 *
 * Why: Agents and orchestrators must see the update is not stuck and what it waits for, so a run's owner can choose to stop it (orchestrator, 2026-12-05: "name what it's waiting on and since when").
 */
export const APP_UPDATE_HOLDS_TOOLS_TEXT = 'The gateway is updating (since {since}) and waits for {count} to end: {runs}. So {tool} was turned away and nothing started. Retry in about 2 minutes; whoever owns those runs may stop them to let it go sooner.';

/**
 * While an update is pending, a call it holds (APP_UPDATE_HOLDS_TOOLS) is queued instead of turned away: the gateway
 * answers it "not run, held for the update" (NETWORK_DRAINING_UPDATE) before it reaches any tool, and the doorway (or,
 * for an agent on a paired machine, that machine's app) keeps the agent's call open and sends it again until the new
 * gateway takes it. A held call that cannot run then gets the ordinary error of that call, never a silent drop.
 *
 * Why: the update hold turned away about 225 calls a day during 11–17 deploys a day, and every thread retried them,
 *   which costs a lot (the user 2026-12-08: "queue through updates").
 * Applies to: run_playtest, open_test_copy, wait_for_playtest, npm run update
 * Learned from: the user via Daily Usage, 2026-12-08
 */
export const APP_UPDATE_QUEUES_HELD_CALLS = true;

/**
 * What a held call's answer says when nothing holds it for the update (a client that reaches the gateway directly,
 * not through the doorway or a paired machine's app); {tool}, {since}.
 *
 * Why: such a client sees the hold's 503; it must know nothing ran and that it may send the call again.
 */
export const APP_UPDATE_QUEUES_HELD_CALLS_TEXT = 'The gateway is updating (since {since}), so {tool} did not run yet. Through the gateway port the doorway holds it and runs it on the new gateway; this client reached the gateway directly, so send it again once the update is done.';

/**
 * run_playtest with result_of only collects a run's answer: a pending update neither turns it away nor waits for it.
 *
 * Why: runs go in the background (PLAYTESTS_SCRIPTED_ASYNC_DEFAULT) and are collected with result_of; a collect call starts
 *   nothing, and turning it away would leave a finished run's answer out of reach until the update went (2026-12-06).
 * open_test_copy with a ticket is the same: it collects a copy already asked for, whose place in line outlives the restart.
 * So is wait_for_playtest with a ticket that is in line or has its turn: held, it would lose its place unasked. The update
 * waits for the turn itself, once it has come; one never used still runs out (PLAYTESTS_QUEUE_GRANT_TTL_MS).
 * Applies to: run_playtest (result_of), open_test_copy (ticket), npm run update
 */
export const APP_UPDATE_LETS_COLLECTS_THROUGH = true;

/**
 * run_playtest with cancel only ends a run (its owner's: PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY): a pending update never
 * turns it away, nor waits for it.
 *
 * Why: the hold's own text tells owners they may stop their runs to let the update go sooner, yet the cancel was turned
 *   away "the gateway is updating" during a drain (Jungle Base, 2026-12-07); a cancel helps the drain finish.
 * Applies to: run_playtest (cancel), open_test_copy (ticket with release), npm run update
 */
export const APP_UPDATE_LETS_CANCELS_THROUGH = true;

/** The most runs a turned-away call names (APP_UPDATE_HOLDS_TOOLS_TEXT); the rest are counted. */
export const APP_UPDATE_HOLDS_LIST_MAX = 3;

/** How much of a waited-for call's intent the refusal quotes (characters). */
export const APP_UPDATE_HOLDS_INTENT_CHARS = 60;

/** How long npm run update waits for the running playtests to end before it gives up (ms); without --force it then leaves the app running, and lets playtests start again. 10 min: new runs are held meanwhile, so a long wait blocks every game's playtests (2026-12-06; was 45 min). */
export const APP_UPDATE_WAIT_MAX_MS = 600_000;

/**
 * npm run update --drain: the update gives the playtests that have a copy longer to end (APP_UPDATE_DRAIN_WAIT_MAX_MS, or
 * --drain-minutes) before the usual wait begins. Runs still in line for a copy are never waited for and never end: they
 * keep their place and their code, and go on in the new gateway (PLAYTESTS_SCRIPTED_KEPT_FORMAT).
 *
 * Why: a run with several copies and suites can take longer than the usual wait. Until 2026-12-30 a drain also let queued
 * runs run, as any other hold ended them; that held new playtests back for as long as the whole line took.
 * v2: none: new in v3
 * Applies to: npm run update, run_playtest
 * Learned from: Jungle Base's orchestrator and the gateway orchestrator, 2026-12-07 ("refuse new runs but let queued ones run")
 */
export const APP_UPDATE_DRAIN = true;

/** How long npm run update --drain lets the playtests that have a copy go on before the usual wait begins (ms; APP_UPDATE_DRAIN; --drain-minutes overrides it). */
export const APP_UPDATE_DRAIN_WAIT_MAX_MS = 5_400_000;

/**
 * While an update waits (APP_UPDATE_WAITS_FOR_PLAYTESTS), /api/status's updatePending.notes names each Rojo sync whose
 * window is in Play, and npm run update prints them: the restart cuts that sync, and it comes back only once the window
 * is in Edit (ROJO_SYNC_REATTACH_WAIT_FOR_EDIT), so every test copy of that project meanwhile is its last saved place.
 * They are notes, never something the update waits for: a person may stay in Play for hours.
 *
 * Why: twice on 2026-12-07 (15:21Z, 20:19Z) a deploy paused Hollow Game's sync into a second user's Studio, which was in Play, and
 *   another game's copies ran the same stale place for hours.
 * v2: none: new in v3
 * Applies to: npm run update
 * Learned from: orchestrator, 2026-12-07 (a second user's another game orchestrator)
 */
export const APP_UPDATE_NAMES_SYNCS_IN_PLAY = true;

/** How often (ms) a pending update reads again which synced windows are in Play (APP_UPDATE_NAMES_SYNCS_IN_PLAY): one state read per synced window. */
export const APP_UPDATE_SYNCS_IN_PLAY_EVERY_MS = 15_000;

/** How often npm run update asks whether playtests are still running (ms). */
export const APP_UPDATE_WAIT_POLL_MS = 5000;

/** A pending update the gateway forgets on its own after this long (ms), so an update that died while waiting never keeps playtests held. */
export const APP_UPDATE_PENDING_TTL_MS = 3_000_000;

/**
 * gateway_status's activeCalls (and /api/status) lists every call a pending update holds (APP_UPDATE_QUEUES_HELD_CALLS):
 * its tool, intent, client and since when, with state APP_UPDATE_HELD_CALL_STATE_TEXT. The doorway, or a paired
 * machine's app, asks the gateway again every NETWORK_DOORWAY_UPDATE_RETRY_MS while it holds a call, so a call not
 * asked again within APP_UPDATE_HELD_CALL_SEEN_MS has left (its client gave up) and is no longer listed. The time is
 * the latest the update can still be waiting: since the hold began, APP_UPDATE_DRAIN_WAIT_MAX_MS of drain (--drain)
 * and then APP_UPDATE_WAIT_MAX_MS; it is sooner when the runs it waits for end (a --drain-minutes update is not known here).
 *
 * Why: held calls run nowhere yet, so activeCalls left them out, and an orchestrator took six workers' calls held
 * 20-35 min by a --drain update for hung calls and restarted their turns, which were held again.
 * v2: none: new in v3
 * Applies to: gateway_status, npm run update
 * Learned from: Jungle Base's orchestrator, 2026-12-11 07:38Z (calls since 07:02Z held by the 06:41Z --drain update)
 */
export const APP_UPDATE_LISTS_HELD_CALLS = true;

/** How long (ms) a held call stays listed after it was last asked again (APP_UPDATE_LISTS_HELD_CALLS): a few of the doorway's retries. */
export const APP_UPDATE_HELD_CALL_SEEN_MS = 10_000;

/** A held call's state in activeCalls (APP_UPDATE_LISTS_HELD_CALLS); {until} is a UTC clock time filled in at runtime. */
export const APP_UPDATE_HELD_CALL_STATE_TEXT = 'held for update until {until} at the latest';

/**
 * Open web links in the browser.
 *
 * Why: The app window never opens other sites; http(s) links go to the default browser.
 * v2: electron/main.cjs:550-553
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule app.window.externalLinksInBrowser.
 */
export const APP_WINDOW_EXTERNAL_LINKS_IN_BROWSER = true;

/**
 * The window stays on the dashboard.
 *
 * Why: Navigation away from the dashboard address is blocked.
 * v2: electron/main.cjs:554-556
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule app.window.lockToDashboard.
 */
export const APP_WINDOW_LOCK_TO_DASHBOARD = true;

/**
 * Reload the dashboard after a failed load (ms).
 *
 * Why: The gateway may be restarting; a device waits 5 s instead, for a hub that may be asleep. An HTTP error for the page, its script or a stylesheet counts as a failed load too (a window stayed blank after a 404, 2027-01-01).
 * v2: electron/main.cjs:557-566
 * Was the fixed rule app.window.reloadAfterFailMs.
 */
export const APP_WINDOW_RELOAD_AFTER_FAIL_MS = 1000;

// ------------------------------------------------------------------ tray

/**
 * Tray refresh (ms).
 *
 * Why: How often the tray icon, badge and tooltip are brought up to date.
 * v2: electron/main.cjs:626
 * Was the fixed rule app.tray.pollMs.
 */
export const APP_TRAY_POLL_MS = 5000;

/**
 * Clicking the tray icon opens the window.
 *
 * Why: The tray is the way back to the dashboard after the window is closed.
 * v2: electron/main.cjs:622-623
 * Was the fixed rule app.tray.clickOpensWindow.
 */
export const APP_TRAY_CLICK_OPENS_WINDOW = true;

/**
 * Tray menu.
 *
 * Why: The hub's tray menu, top to bottom; a device shows its connection, Permissions, Reload and Check for Updates instead of the restarts.
 * v2: electron/main.cjs:473-516
 * Was the fixed rule app.tray.menu.
 */
export const APP_TRAY_MENU = Object.freeze([
  'signInAlerts',
  'approvalsWaiting',
  'openWindow',
  'restartGateway',
  'restartAllBackends',
  'launchAtLogin',
  'quit',
]);

/**
 * What the badge shows first.
 *
 * Why: A doorway that is down and would not restart comes first (no agent gets in at all); a signed-out Studio beats waiting uploads, since nothing works until someone signs in; uploads being screened or running need nobody and show nothing.
 * v2: electron/main.cjs:450-467 (pickBadge: doorway, signin, approval)
 * Was the fixed rule app.badge.priority.
 */
export const APP_BADGE_PRIORITY = Object.freeze(['doorway', 'signIn', 'approvals']);

// --------------------------------------------------------------- updates

/**
 * How the hub fetches releases.
 *
 * Why: The repository is private, so the hub uses its own GitHub CLI login and devices never talk to GitHub.
 * v2: lib/updates.js:1-9,42-53
 * Platform fact (Studio, Roblox or the OS).
 * Setup-specific: this is one person's own setup; give it a neutral value before strangers install.
 * Was the fixed rule updates.source.
 */
export const UPDATES_SOURCE = 'ghCli';

/**
 * Release channel.
 *
 * Why: A release is built on the hub by `npm run release` (the Windows app there, the Mac app on a Mac over SSH) when a deploy ships app changes, and devices take it once the hub runs that version; there is no slower channel yet.
 * v2: .github/workflows/release.yml:9-23 (CI built one for every push to main until 2026-12-07, when that used up the account's Actions minutes)
 * Was the fixed rule updates.channel.
 */
export const UPDATES_CHANNEL = 'everyDeploy';

/**
 * Hub checks for releases every (min).
 *
 * Why: New releases reach the hub, and then devices, within this long.
 * v2: lib/updates.js:18 (updates.checkMinutes)
 * Applies to: Updates
 * Was the fixed rule updates.checkMinutes.
 */
export const UPDATES_CHECK_MINUTES = 10;

/**
 * Releases kept on the hub.
 *
 * Why: The current and previous release stay available to devices; older ones are deleted.
 * v2: lib/updates.js:19,127-128 (updates.keepVersions)
 * Applies to: Updates
 * Was the fixed rule updates.keepVersions.
 */
export const UPDATES_KEEP_VERSIONS = 2;

/**
 * Paired devices run exactly the hub's version. The hub offers them only the CI release tagged with its own version (v<version>, the tag
 * `npm run update` stamped it from), never a newer one CI built since; a device installs whatever the hub offers when it differs from its own, older or newer.
 *
 * Why: CI builds a release for every push to main and the hub served the newest, so the user's Mac ran 3.0.104, 3.0.105 and then 3.0.119
 * (pushed commits nobody had deployed) while the hub itself ran 3.0.102. The hub is updated by hand, in batches; its devices now move with it.
 * A hub with no release of its own version (a dev run) offers none.
 * Applies to: Updates (app/releases.js on the hub, app/updater.js on devices)
 * Learned from: 2026-12-05, the Mac on 3.0.105 under a 3.0.102 hub (orchestrator)
 */
export const UPDATES_DEVICES_MATCH_HUB = true;

/**
 * Release download timeout (ms).
 *
 * Why: Release downloads through the GitHub CLI may be large, but a hung call is stopped after this.
 * v2: lib/updates.js:48-53
 * Applies to: Updates
 * Was the fixed rule updates.fetchTimeoutMs.
 */
export const UPDATES_FETCH_TIMEOUT_MS = 600_000;

// ---------------------------------------------------------- Mac signing

/**
 * How the Mac app is signed.
 *
 * Why: Each Mac signs the app with its own local certificate, so the privacy permissions macOS granted survive updates.
 * v2: electron/mac-signing.cjs:85-109; electron/mac/sign-app.sh
 * Learned from: 242c870
 * Was the fixed rule mac.signing.mode.
 */
export const MAC_SIGNING_MODE = 'localIdentity';

/**
 * Retry signing a build after (min).
 *
 * Why: A Mac that cannot sign keeps running unsigned instead of restarting forever.
 * v2: electron/mac-signing.cjs:13-15
 * Was the fixed rule mac.signing.retryMinutes.
 */
export const MAC_SIGNING_RETRY_MINUTES = 30;

/**
 * Reopen hidden after signing.
 *
 * Why: The app quits to be re-signed and comes back in the tray, not in the user's face.
 * v2: electron/mac-signing.cjs:72-79
 * Was the fixed rule mac.signing.reopenHidden.
 */
export const MAC_SIGNING_REOPEN_HIDDEN = true;

// ------------------------------------------- settings cut on 2026-12-04
// The user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * Start hidden at login.
 *
 * Why: A login start goes straight to the tray (--hidden) instead of opening a window.
 * Same for everyone: a login start always goes to the tray.
 * v2: electron/main.cjs:13,450-453,782-783
 * Was the rule app.launchAtLogin.hidden (a setting until 2026-12-04).
 */
export const APP_LAUNCH_AT_LOGIN_HIDDEN = true;

/**
 * Use the graphics card.
 *
 * Why: The dashboard is tables and text; software drawing saves about 200 MB.
 * Same for everyone: the dashboard is tables and text, so software drawing always saves memory.
 * v2: electron/main.cjs:14-16
 * Learned from: 2026-11-18
 * Was the rule app.gpu (a setting until 2026-12-04).
 */
export const APP_GPU = false;

/**
 * Show a badge on the app icon.
 *
 * Why: A taskbar overlay (Windows) or dock count (Mac) when something needs the user.
 * Same for everyone: the badge is the one calm signal that something needs the person.
 * v2: electron/main.cjs:442-448
 * Was the rule app.badge.enabled (a setting until 2026-12-04).
 */
export const APP_BADGE_ENABLED = true;

/**
 * The app's own release repository: the default of the updates.repo setting, and where npm run release publishes.
 *
 * Why: Releases of this app are published there; a hub fetches from the updates.repo setting, which starts here.
 * v2: lib/updates.js:17 (updates.repo)
 * Applies to: Updates, npm run release
 */
export const UPDATES_REPO = 'CountMyBands/roblox-agent-gateway';

/**
 * The hub updates itself.
 *
 * Why: The hub runs from a development checkout and is updated by hand (npm run update), never automatically.
 * Same for everyone: the hub runs from a checkout that is updated by hand.
 * v2: docs/DEVICES.md:118-122; scripts/update.mjs
 * Setup-specific: this is one person's own setup; give it a neutral value before strangers install.
 * Was the rule updates.hub.selfUpdate (a setting until 2026-12-04).
 */
export const UPDATES_HUB_SELF_UPDATE = false;

/**
 * The product name, shown in the sidebar title, window titles, the tray and the OS keychain entry.
 * Why: the user decided on 2026-12-04 that the name stays "Roblox Agent Gateway" everywhere; the sidebar must never shorten it to "Agent Gateway".
 * v2: electron/main.cjs window title "Roblox Agent Gateway".
 */
export const APP_PRODUCT_NAME = 'Roblox Agent Gateway';

// ---------------------------------------------------- app shell (app/)

/**
 * The app's id with the OS (Windows taskbar grouping and notifications; the Mac bundle id).
 *
 * Why: The same id as v2, so the taskbar pin, notification settings and the Mac's privacy permissions (granted to this bundle id) carry over at the cut-over.
 * v2: electron/main.cjs:849 (app.setAppUserModelId); package.json build.appId
 * Platform fact (Studio, Roblox or the OS).
 */
export const APP_ID = 'com.robloxagentgateway.app';

/**
 * On Windows, the installed app checks its Start Menu shortcut at every start and rewrites it when it points anywhere
 * but the running exe (target, icon and AppUserModelID APP_ID). A missing shortcut is never recreated: the user may have
 * deleted it (the user, 2026-12-08).
 *
 * Why: Windows draws a window's taskbar icon from the Start Menu shortcut that carries the window's AppUserModelID. The
 * shortcut was left pointing at a side build that had been deleted (dist/win-unpacked-1b6f485), so the taskbar showed a
 * blank page for the running app even though the exe's own icon was intact. Nothing kept the shortcut in step with the build.
 * v2: none: new in v3
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: the Windows app (app/shell.js)
 * Learned from: the user, 2026-12-07 ("Can you fix the icon on my pc")
 */
export const APP_START_MENU_SHORTCUT = true;

/**
 * Where APP_START_MENU_SHORTCUT keeps the shortcut, under the roaming AppData folder; the file is APP_PRODUCT_NAME.lnk.
 *
 * Why: The per-user Start Menu needs no admin rights, and it is where the shortcut Windows matched to the app already was.
 * v2: none: new in v3
 * Platform fact (Studio, Roblox or the OS).
 */
export const APP_START_MENU_DIR = Object.freeze(['Microsoft', 'Windows', 'Start Menu', 'Programs']);

/**
 * The app's own log in the data folder.
 *
 * Why: The shell's startup, doorway, watchdog, update and Mac permission lines go here, never the console (the installed app has none).
 * v2: electron/main.cjs:109-113 (desktop.log)
 * Applies to: the app shell
 */
export const APP_DESKTOP_LOG_FILE = 'desktop.log';

/**
 * Dashboard window width (px).
 *
 * Why: Fits the Devices map's columns without scrolling on a laptop screen.
 * v2: electron/main.cjs:592-596 (width 1240)
 * Applies to: the app shell
 */
export const APP_WINDOW_WIDTH = 1240;

/**
 * Dashboard window height (px).
 *
 * Why: As v2.
 * v2: electron/main.cjs:592-596 (height 820)
 * Applies to: the app shell
 */
export const APP_WINDOW_HEIGHT = 820;

/**
 * Smallest dashboard window width (px).
 *
 * Why: Below this the sidebar and a view no longer fit side by side.
 * v2: electron/main.cjs:592-596 (minWidth 940)
 * Applies to: the app shell
 */
export const APP_WINDOW_MIN_WIDTH = 940;

/**
 * Smallest dashboard window height (px).
 *
 * Why: As v2.
 * v2: electron/main.cjs:592-596 (minHeight 620)
 * Applies to: the app shell
 */
export const APP_WINDOW_MIN_HEIGHT = 620;

/**
 * Tray icon size (px).
 *
 * Why: The status icons are drawn larger and scaled to the tray's size; the badged ones come drawn at each display scale and load unscaled.
 * v2: electron/main.cjs:417,437 (resize to 20 x 20)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: the app shell
 */
export const APP_TRAY_ICON_PX = 20;

/**
 * Longest tray tooltip (characters).
 *
 * Why: Windows cuts a tray tooltip at 127 characters, so the badge's text leads and the rest is cut.
 * v2: electron/main.cjs:640,670 (.slice(0, 127))
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: the app shell
 */
export const APP_TRAY_TOOLTIP_MAX_CHARS = 127;

/**
 * Time limit for reading the app's signature with codesign (ms).
 *
 * Why: codesign answers in well under a second; a stuck one must not hold the app's start.
 * v2: electron/mac-signing.cjs:37-44 (timeout 20_000)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: the app shell (Mac)
 */
export const MAC_SIGNING_CODESIGN_TIMEOUT_MS = 20_000;

/**
 * Tries to move a downloaded release into place on the hub.
 *
 * Why: Windows refuses to rename a folder while something still holds a file in it open, as antivirus does for a moment after a download is written.
 * v2: lib/updates.js:73-83 (renameWhenFree tries = 20)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Updates
 */
export const UPDATES_RENAME_TRIES = 20;

/**
 * Wait between those tries (ms).
 *
 * Why: As UPDATES_RENAME_TRIES; 20 × 250 ms covers an antivirus scan.
 * v2: lib/updates.js:75 (delayMs = 250)
 * Applies to: Updates
 */
export const UPDATES_RENAME_DELAY_MS = 250;

// ------------------------------------------------------------ problems with the gateway itself (src/features/problems)

/**
 * The file in the data folder that keeps the problems Activity's Problems list shows.
 *
 * Why: a report is read when the user looks, which may be after a restart.
 * v2: none: new in v3
 */
export const PROBLEMS_FILE = 'problems.json';

/**
 * How many characters of a report are kept; the rest is cut.
 *
 * Why: enough for what happened with an error's text, and one row stays readable.
 * v2: none: new in v3
 * Applies to: report_gateway_problem
 */
export const PROBLEMS_TEXT_CHARS = 1000;

/**
 * How many reports are kept; past it the one not reported for longest goes.
 *
 * Why: nobody has to clear the list, so the file must not grow for ever.
 * v2: none: new in v3
 */
export const PROBLEMS_REPORTS_KEPT = 200;

/**
 * The failures serious enough to notify the user of (app.notify.failure), by kind: the notification's title and text.
 * {machine} is the machine's name, {detail} what the gateway or the app logged. Activity's Problems shows both.
 *
 * ended: the hub's app ended without being asked to, told at its next start. Not when Windows restarted or the user signed out.
 * memory: the app on the hub or a paired machine ran out of memory, while it runs or at its next start.
 * file: a saved file the gateway could not read, so what it holds is missing until someone restores it.
 * update: an app update that cannot install, or whose install failed, so the machine stays on its old version.
 *
 * Why: the user has to know, and nothing else tells them. Left out: what fixes itself (a dropped link, a crashed window
 * or helper process, an update check that is tried again) and what has its own alert (approvals, sign-in, the doorway).
 * v2: none: new in v3
 * Learned from: 2026-12-25, the hub ran out of memory and only one line in Activity said so
 */
export const PROBLEMS_SERIOUS = Object.freeze({
  ended: { title: 'The gateway stopped unexpectedly', text: 'The app on {machine} ended without being asked to. It is running again; nothing to do unless it keeps happening.' },
  memory: { title: 'Out of memory', text: '{machine} ran out of memory. Close Studios and programs nobody needs there. If tools keep failing, restart the app there.' },
  file: { title: "A saved file can't be read", text: '{detail}' },
  update: { title: 'An update did not install', text: '{machine}: {detail}' },
});

/**
 * How many serious failures are kept, cleared ones too, so one that is still there at the next start is not told again.
 *
 * Why: the file must not grow for ever.
 * v2: none: new in v3
 */
export const PROBLEMS_FAILURES_KEPT = 100;

/**
 * What an error that ran out of memory says (its name, message and code), matched without case: V8, Node, Windows and macOS.
 *
 * Why: such an error is caught and logged like any other while the app keeps running, half working.
 * v2: none: new in v3
 * Applies to: the app on the hub and on every device
 */
export const PROBLEMS_OUT_OF_MEMORY_PATTERN = 'out of memory|out_of_memory|failed to allocate|allocation failed|cannot allocate|not enough memory|enomem';

/**
 * The file in each app's data folder with the serious failures it has notified of.
 *
 * Why: one notification per failure, not again at every start.
 * v2: none: new in v3
 */
export const PROBLEMS_TOLD_FILE = 'failures-told.json';

/**
 * Prints when the user signed in to Windows (their first Explorer), to tell an app that was ended from one that went with
 * a sign-out or a shutdown.
 *
 * Why: Windows ends the app then without asking it to stop, and with Fast Startup its uptime counts on through a shutdown.
 * v2: none: new in v3
 * Applies to: the app on Windows, at the start after a run that did not stop as asked
 */
export const PROBLEMS_SIGNED_IN_AT_COMMAND = '$s = (Get-Process -Id $PID).SessionId; (Get-Process explorer | Where-Object SessionId -eq $s | Sort-Object StartTime | Select-Object -First 1).StartTime.ToUniversalTime().ToString("o")';

/** How long that look may take, in ms; past it the sign-in time is not known. */
export const PROBLEMS_SIGNED_IN_AT_TIMEOUT_MS = 15_000;
