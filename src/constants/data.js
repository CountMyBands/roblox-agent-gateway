// @ts-check
// Fixed values for data: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/data.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

// ------------------------------------------------------------ call history

/**
 * Rotate the history file past (bytes).
 *
 * Why: At startup a history file bigger than this is moved to one .old copy, so it never grows without bound.
 * v2: lib/call-history.js:17, 68 (history.maxFileBytes)
 * Learned from: 72de798
 * Was the fixed rule data.history.maxFileBytes.
 */
export const DATA_HISTORY_MAX_FILE_BYTES = 5_242_880;

/**
 * Longest text kept per argument.
 *
 * Why: History keeps enough of each call to see what it did, never a whole script or payload. v3's saved calls hold no arguments or results, so every text field (intent, message) is clipped to this (v2 also kept arguments: arrays 20 items, depth 3, preview 300, error 1500, intent 500 characters).
 * v2: lib/call-history.js:22-27; v3: src/core/history.js
 * Applies to: history
 * Was the fixed rule data.history.maxTextChars.
 */
export const DATA_HISTORY_MAX_TEXT_CHARS = 400;

/**
 * History shows agent calls only.
 *
 * Why: The gateway's own probes, transfer chunks and polling go to the activity log, not History.
 * v2: lib/call-history.js:3-6
 * Learned from: 72de798
 * Applies to: history
 * Was the fixed rule data.history.agentCallsOnly.
 */
export const DATA_HISTORY_AGENT_CALLS_ONLY = true;

/**
 * The first this many characters of a failed call's error text are kept on its History record (`error`), beside its
 * `fault` (TOOLS_FAULTS).
 *
 * Why: a record that said only isError could not tell a red test from a dead Studio; 300 characters name the cause
 * without keeping whole payloads (the plan's number).
 * Same for everyone: what History keeps.
 * v2: lib/call-history.js kept an error preview of 1,500 characters
 * Learned from: the 10x plan D2, 2026-12-11
 * Applies to: History (history.jsonl)
 */
export const DATA_HISTORY_ERROR_CHARS = 300;

// ------------------------------------------------------------ logs


/**
 * Activity entries kept in memory.
 *
 * Why: The live activity feed keeps the newest entries only.
 * v2: server.js:80 (RING_SIZE), 1490
 * Applies to: activity
 * Was the fixed rule data.logs.activityEntries.
 */
export const DATA_LOGS_ACTIVITY_ENTRIES = 500;

/**
 * Log Studio MCP servers' error output.
 *
 * Why: Every line a machine's MCP server writes to stderr goes to the log, for diagnosing connection problems.
 * v2: server.js:1539-1546
 * Was the fixed rule data.logs.backendStderr.
 */
export const DATA_LOGS_BACKEND_STDERR = true;

/**
 * The Rojo sync log, under the data folder's logs: every Rojo Activity line (a sync granted, claimed, dropped, reconnected, refused, released) and every rojo.* Decision, one JSON object per line, kept across restarts.
 *
 * Why: Sync activity lived only in the in-memory feed and History keeps agent calls only, so after Jungle Base's sync dropped across the 00:27Z update nothing on disk said which path let it go.
 * v2: none: new in v3
 * Learned from: orchestrator, 2026-12-07 ("Put the reason in the log (sync activity isn't in history.jsonl; the app should log it)")
 * Applies to: Rojo syncs, activity
 */
export const DATA_LOGS_ROJO_SYNC_FILE = 'rojo-sync.jsonl';

/**
 * Move the Rojo sync log to one .old copy past (bytes).
 *
 * Why: Checked when the log opens and on every append, so the log never grows without bound and the newest lines stay in the live file.
 * v2: none: new in v3
 * Applies to: Rojo syncs
 */
export const DATA_LOGS_ROJO_SYNC_MAX_BYTES = 2_097_152;

/**
 * The device log, under the data folder's logs: every device Activity line (an app connected or gone, a refused or closed connection with its machine and route, an app's error) and every devices.* Decision, one JSON object per line, kept across restarts.
 *
 * Why: Those lived only in the in-memory feed (History keeps agent calls only), so after 3.0.202 closed the LAN to plain connections nothing on disk said which machine was turned away or on which route.
 * v2: none: new in v3
 * Learned from: orchestrator, 2026-12-08 ("the hub must log each refusal with machine and route")
 * Applies to: paired machines, activity
 */
export const DATA_LOGS_DEVICES_FILE = 'devices.jsonl';

/**
 * The routes each paired machine has reached the hub on, in the data folder: per machine, each entry of its route list
 * (devices.routes: 'lan', 'tailscale' or an address added by hand) that has carried its link or answered its app's
 * check, with when it first did. Kept across restarts.
 *
 * Why: Devices says "<route> route fails" only for a route that has worked from that machine before: a route that never
 * could (the LAN of a machine in another place) is no news, and the line was noise ("no shit its connected over
 * tailscale").
 * v2: none: new in v3
 * Learned from: the user, 2026-12-13 (a machine away from home read "LAN route fails" while it was on Tailscale)
 * Applies to: Devices
 */
export const DATA_DEVICE_ROUTES_FILE = 'device-routes.json';

/**
 * Move the device log to one .old copy past (bytes).
 *
 * Why: Checked when the log opens and on every append, so the log never grows without bound and the newest lines stay in the live file.
 * v2: none: new in v3
 * Applies to: paired machines
 */
export const DATA_LOGS_DEVICES_MAX_BYTES = 2_097_152;

/**
 * The Studio link log, under the data folder's logs: what happened to each machine's Studio MCP server (connected, down,
 * restarted and why, its tool count, what it wrote, taken out of the playtests, Studio's account and MCP switch there), and a snapshot of the machine when it
 * crashed, before a restart, and when test copies stop connecting. One JSON object per line, kept across restarts.
 *
 * Why: two playtest machines took no test copy for hours, and nothing on the hub's disk said why: those lines were only in
 * the in-memory feed, and the one that named the crash was in the other machine's own log.
 * v2: none: new in v3
 * Learned from: the user, 2026-12-31 ("make sure theres logging so we can guess how these freezes happen and have data to act on")
 * Applies to: every machine's Studio link (src/machines/linkLog.js)
 */
export const DATA_LOGS_STUDIO_LINK_FILE = 'studio-link.jsonl';

/**
 * Move the Studio link log to one .old copy past (bytes).
 *
 * Why: Checked when the log opens and on every append, so the log never grows without bound. Studio MCP servers write a
 * few thousand lines a day, so this keeps about two weeks with the .old copy.
 * v2: none: new in v3
 * Applies to: the Studio link log
 */
export const DATA_LOGS_STUDIO_LINK_MAX_BYTES = 8_388_608;

/**
 * The playtest pipeline log, under the data folder's logs: one JSON object per measured step of a test copy's life
 * (kind: hub-save, download, slot, play-start, units-answer), kept across restarts.
 *
 * Why: The hub save's failure reason, the download location and bytes, how long each holder kept a copy slot, and Play
 * crashes against window age lived nowhere on disk, so the speed plan could not tell what a fix bought or which cache would pay.
 * v2: none: new in v3
 * Learned from: Gateway 10x plan batch 1 (B2 hub save logging, B4 download location and sha256, C2 slot-holder accounting, E6 warm-up measurement)
 * Applies to: test copies, run_playtest
 */
export const DATA_LOGS_PLAYTEST_PIPELINE_FILE = 'playtest-pipeline.jsonl';

/**
 * Move the playtest pipeline log to one .old copy past (bytes).
 *
 * Why: Checked when the log opens and on every append, so the log never grows without bound and the newest lines stay in the live file.
 * v2: none: new in v3
 * Applies to: test copies, run_playtest
 */
export const DATA_LOGS_PLAYTEST_PIPELINE_MAX_BYTES = 8_388_608;

// ------------------------------------------------------------ recordings and images

/**
 * Look for old recordings every (ms).
 *
 * Why: How often the recordings folder on the hub is swept for old videos.
 * v2: lib/video-capture.js:29
 * Applies to: video_capture
 * Was the fixed rule data.recordings.sweepMs.
 */
export const DATA_RECORDINGS_SWEEP_MS = 3_600_000;

/**
 * Look for old images at most every (ms).
 *
 * Why: Old images are pruned when a new one is saved, but no more often than this.
 * v2: lib/saved-images.js:24
 * Was the fixed rule data.images.pruneEveryMs.
 */
export const DATA_IMAGES_PRUNE_EVERY_MS = 3_600_000;

// ------------------------------------------------------------ launch records



// ------------------------------------------- settings cut on 2026-12-04
// The user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * Data folder.
 *
 * Why: Config, history, logs, recordings, images and upload records all live here; empty uses the app's own folder (DATA_FOLDER_NAME under %APPDATA% when installed).
 * Same for everyone: the app's own data folder; nobody moved it.
 * v2: server.js:49-51 (STUDIO_GATEWAY_DATA_DIR, else <repo>/data); electron/main.cjs:111-114 (packaged = userData, dev = the checkout)
 * Learned from: e95f30d
 * Was the rule data.folder (a setting until 2026-12-04).
 */
export const DATA_FOLDER = null;

/**
 * The app's own data folder name, under %APPDATA% (Windows) or ~/Library/Application Support (macOS).
 *
 * Why: v3 keeps its own folder before and after the cut-over (GATEWAY_RELEASE does not change it), so v2's folder (roblox-agent-gateway) is never written to and the rollback (quit v3, start v2) finds v2's config and data as they were (the rebuild plan §6.3 step 5). The app shell sets its data folder to this name explicitly, never from package.json's name or productName, which may match v2's.
 * v2: electron/main.cjs:117 (app.getPath("userData"), %APPDATA%\roblox-agent-gateway)
 * Learned from: the rebuild plan §6.1; the cut-over notes
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 */
export const DATA_FOLDER_NAME = 'agent-gateway-v3';

/**
 * Calls kept in History.
 *
 * Why: How many finished agent calls the History page keeps and reloads at startup.
 * Same for everyone: 2000 calls is plenty of History; nobody changed it.
 * v2: lib/call-history.js:15 (history.limit)
 * Learned from: 72de798
 * Applies to: history
 * Was the rule data.history.limit (a setting until 2026-12-04).
 */
export const DATA_HISTORY_LIMIT = 2000;

// ------------------------------------------------------- v2's data folder

/**
 * v2's data folder name, under the OS's app-data folder (~/Library/Application Support on a Mac).
 *
 * Why: A Mac that ran v2 keeps its signing identity in <v2 data>/signing, and macOS keeps each privacy grant with the certificate the app was signed with, so the app signs with that identity (app/macSigning.js) and the grants given to v2 keep working. Only ever read. (The first-run v2 import that also read this folder is gone: the user, 2026-12-08.)
 * v2: electron/main.cjs:115-118 (packaged: app.getPath('userData'), the app named roblox-agent-gateway)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: the Mac signing identity
 */
export const DATA_V2_FOLDER_NAME = 'roblox-agent-gateway';

/**
 * The machines file in v3's data folder: the list of machines the gateway starts with (gateway.js loadMachines), and where Add a machine adds one.
 *
 * Why: The hub's first start seeds it with this PC (APP_FIRST_RUN_SEED_CONFIG), in loadMachines' shape, so the app shell starts the gateway with it.
 * v2: config.json backends
 * Applies to: the app shell, Add a machine
 */
export const DATA_MACHINES_FILE = 'machines.json';

/**
 * Everything done with an agent's extra powers, in <data>/logs: who, what, on which machine, why and how it went.
 *
 * Why: the user reads back what an agent did to a machine, also weeks later.
 * v2: none: new in v3
 * Applies to: machine_check, machine_fix, machine_command, machine_restart, settings_update, settings_revert, Settings
 */
export const DATA_LOGS_AGENT_ACCESS_FILE = 'agent-access.jsonl';

/**
 * That log is moved to one .old copy past this size (bytes).
 *
 * Why: a line is under 2 KB, so this keeps thousands of them.
 * v2: none: new in v3
 * Applies to: Settings
 */
export const DATA_LOGS_AGENT_ACCESS_MAX_BYTES = 5 * 1024 * 1024;

/**
 * How many of its newest lines Settings shows.
 *
 * Why: what happened lately; the file has the rest.
 * v2: none: new in v3
 * Applies to: Settings
 */
export const DATA_LOGS_AGENT_ACCESS_SHOWN = 50;
