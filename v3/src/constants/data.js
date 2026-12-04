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
 * Why: History keeps enough of each call to see what it did, never a whole script or payload (also arrays 20 items, depth 3, preview 300, error 1500, intent 500 characters).
 * v2: lib/call-history.js:22-27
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
 * Rotate the gateway log past (bytes).
 *
 * Why: At startup a gateway.log bigger than this is moved to one .old copy.
 * v2: server.js:171-174
 * Was the fixed rule data.logs.gatewayRotateBytes.
 */
export const DATA_LOGS_GATEWAY_ROTATE_BYTES = 2_097_152;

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

/**
 * Keep launch records for (h).
 *
 * Why: open_place remembers each launch (process, outcome, undo baseline) for de-dupe and cooldowns; finished records older than this are dropped.
 * v2: lib/place-launcher.js:48-49, 104-106 (<data>/launches.json)
 * Learned from: 72de798
 * Was the fixed rule data.launchRecords.keepHours.
 */
export const DATA_LAUNCH_RECORDS_KEEP_HOURS = 24;

/**
 * Most launch records kept.
 *
 * Why: Caps launches.json; records of launches still in progress are always kept.
 * v2: lib/place-launcher.js:50
 * Was the fixed rule data.launchRecords.max.
 */
export const DATA_LAUNCH_RECORDS_MAX = 300;

// ------------------------------------------- settings cut on 2026-12-04
// the user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * Data folder.
 *
 * Why: Config, history, logs, recordings, images and upload records all live here; empty uses the app's own folder (%APPDATA%\roblox-agent-gateway when installed).
 * Same for everyone: the app's own data folder; nobody moved it.
 * v2: server.js:49-51 (STUDIO_GATEWAY_DATA_DIR, else <repo>/data); electron/main.cjs:111-114 (packaged = userData, dev = the checkout)
 * Learned from: e95f30d
 * Was the rule data.folder (a setting until 2026-12-04).
 */
export const DATA_FOLDER = null;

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
