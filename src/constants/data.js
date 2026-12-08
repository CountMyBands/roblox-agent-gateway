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
 * Why: v3 keeps its own folder before and after the cut-over (GATEWAY_RELEASE does not change it), so v2's folder (roblox-agent-gateway) is never written to and the rollback (quit v3, start v2) finds v2's config and data as they were (docs/REBUILD-PLAN.md §6.3 step 5). v3 reads v2's folder only through the import (src/import/v2.js). The app shell sets its data folder to this name explicitly, never from package.json's name or productName, which may match v2's.
 * v2: electron/main.cjs:117 (app.getPath("userData"), %APPDATA%\roblox-agent-gateway)
 * Learned from: docs/REBUILD-PLAN.md §6.1; docs/CUTOVER.md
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

// ------------------------------------------------------- the v2 import
// src/import/apply.js and firstRun.js: v2's install carried into v3 once.

/**
 * v2's data folder name, under the OS's app-data folder (%APPDATA% on Windows, ~/Library/Application Support on a Mac).
 *
 * Why: The first-run import (src/import/firstRun.js) looks for v2 here; it only ever reads it, so a rollback starts v2 on its own untouched data.
 * v2: electron/main.cjs:115-118 (packaged: app.getPath('userData'), the app named roblox-agent-gateway)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: the v2 import
 */
export const DATA_V2_FOLDER_NAME = 'roblox-agent-gateway';

/**
 * The machines file in v3's data folder: the list of machines the gateway starts with (gateway.js loadMachines), and where Add a machine adds one.
 *
 * Why: The v2 import writes v2's backends here, in loadMachines' shape, so the app shell starts the gateway with them.
 * v2: config.json backends
 * Applies to: the v2 import, the app shell
 */
export const DATA_MACHINES_FILE = 'machines.json';

/**
 * The readable report the v2 import writes into v3's data folder: every value it carried (name, v2 value, v3 value), secret names only.
 *
 * Why: the user sees exactly what moved and what didn't, once, without opening the app. Rewritten only by an import that changed something.
 * v2: none: new in v3
 * Applies to: the v2 import
 */
export const DATA_V2_IMPORT_REPORT_FILE = 'migrated-from-v2.txt';

/**
 * The v2 import's record in v3's data folder (JSON): when it ran, from where, the backup, the counts and any secret still waiting.
 *
 * Why: The first-run step runs again only while a secret is waiting (an Open Cloud key that needs the desktop app to unseal it); otherwise it never runs twice.
 * v2: none: new in v3
 * Applies to: the v2 import
 */
export const DATA_V2_IMPORT_RECORD_FILE = 'migrated-from-v2.json';

/**
 * Who the v2 import's changes are attributed to: the rules history's "by", and the one Activity entry the import makes.
 *
 * Why: A setting carried from v2 says so in its history, so the user can tell it from a change they made in v3 (and revert it like any other).
 * v2: none: new in v3
 * Applies to: the v2 import, Settings history, Activity
 */
export const DATA_V2_IMPORT_BY = 'Migrated from v2';

/**
 * Where the v2 import backs up v3's data folder before it writes: a sibling folder named <data folder><this><time>.
 *
 * Why: An import into a folder that already holds something can be undone by putting the backup back; an empty folder needs no backup.
 * v2: none: new in v3
 * Applies to: the v2 import
 */
export const DATA_V2_IMPORT_BACKUP_SUFFIX = '.before-v2-import-';

/**
 * The error a v2 upload request that was not finished carries in v3 (carried as expired).
 *
 * Why: v3 cannot run an upload v2 had queued (its runner died with v2), and nothing was sent to Roblox, so it is closed with this instead of showing as waiting for a decision that would fail.
 * v2: lib/assets/requests.js (a restart left pending requests with nothing to run)
 * Applies to: the v2 import, Uploads
 */
export const DATA_V2_IMPORT_UNFINISHED_TEXT = "Carried over from v2 before it finished; v3 can't run v2's uploads, so nothing was sent. Ask for it again.";
