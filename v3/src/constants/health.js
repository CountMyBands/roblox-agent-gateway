// @ts-check
// Fixed values for health: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/health.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

// ------------------------------------------------------------ connecting to a machine

/**
 * First reconnect after a machine drops (ms).
 *
 * Why: A machine whose Studio MCP server is down is retried forever, starting this soon and doubling each time.
 * v2: server.js:1501, 1567, 1588-1590, 1616 (backoff 1 s, doubling)
 * Was the fixed rule health.reconnect.initialMs.
 */
export const HEALTH_RECONNECT_INITIAL_MS = 1000;

/**
 * Longest wait between reconnects (ms).
 *
 * Why: Caps the reconnect backoff so a machine that comes back is found within a minute.
 * v2: server.js:1589 (60 s cap)
 * Was the fixed rule health.reconnect.maxMs.
 */
export const HEALTH_RECONNECT_MAX_MS = 60_000;

/**
 * Connect timeout (ms).
 *
 * Why: How long the handshake with a machine's Studio MCP server may take before it counts as down.
 * v2: server.js:1549
 * Was the fixed rule health.connectTimeoutMs.
 */
export const HEALTH_CONNECT_TIMEOUT_MS = 30_000;

/**
 * Tool list timeout (ms).
 *
 * Why: How long fetching a machine's tool list may take while connecting.
 * v2: server.js:1554
 * Was the fixed rule health.toolsListTimeoutMs.
 */
export const HEALTH_TOOLS_LIST_TIMEOUT_MS = 30_000;

/**
 * Ping after a timed-out call (ms).
 *
 * Why: After a call times out the machine's MCP server is pinged, and only restarted if it doesn't answer, so one slow Studio never restarts the machine.
 * v2: server.js:76, 1620-1645
 * Learned from: 72de798
 * Was the fixed rule health.pingTimeoutMs.
 */
export const HEALTH_PING_TIMEOUT_MS = 5000;

/**
 * Resend a call once after the link breaks.
 *
 * Why: When the MCP server process or its pipe dies mid-call, nothing reached Studio, so the link is restarted and the call sent once more.
 * v2: server.js:1693-1705, 2139-2145
 * Was the fixed rule health.retryAfterTransportFailure.
 */
export const HEALTH_RETRY_AFTER_TRANSPORT_FAILURE = true;

// ------------------------------------------------------------ call timeouts

/**
 * Tools that get the long timeout.
 *
 * Why: These Studio tools wait on Roblox-side jobs that take minutes.
 * v2: server.js:86-91 (LONG_RUNNING_TOOLS)
 * Was the fixed rule health.longRunningTools.
 */
export const HEALTH_LONG_RUNNING_TOOLS = Object.freeze(['generate_mesh', 'generate_material', 'generate_procedural_model', 'wait_job_finished']);

/**
 * Studio list timeout (ms).
 *
 * Why: list_roblox_studios is answered by the machine's MCP server itself, so it gets its own limit.
 * v2: server.js:72 (STUDIO_TIMEOUT), 1789, 1806, 1918, 2194
 * Applies to: list_roblox_studios
 * Was the fixed rule health.listTimeoutMs.
 */
export const HEALTH_LIST_TIMEOUT_MS = 30_000;

/**
 * Tools that get the quick check timeout.
 *
 * Why: A live Studio answers these in milliseconds, so a short wait is enough to call it not responding.
 * v2: server.js:2132 (get_studio_state uses probeTimeoutMs)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: get_studio_state
 * Was the fixed rule health.probeTools.
 */
export const HEALTH_PROBE_TOOLS = Object.freeze(['get_studio_state']);

/**
 * Never resend a timed-out call.
 *
 * Why: A call that timed out may still have run in Studio, so sending it again could make the same edit twice.
 * v2: server.js:2148-2165
 * Learned from: 72de798
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Agents are told: HEALTH_NEVER_RETRY_TIMED_OUT_CALLS_TEXT.
 * Was the fixed rule health.neverRetryTimedOutCalls.
 */
export const HEALTH_NEVER_RETRY_TIMED_OUT_CALLS = true;

/**
 * What agents are told when HEALTH_NEVER_RETRY_TIMED_OUT_CALLS acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule health.neverRetryTimedOutCalls.
 */
export const HEALTH_NEVER_RETRY_TIMED_OUT_CALLS_TEXT = "Tool '{tool}' got no answer from {target} within {seconds}s; the request was cancelled and not repeated (it may still have run in Studio).";

/**
 * A busy Studio is not a stuck one.
 *
 * Why: A timeout while another call to the same Studio is still running adds no strike; that other call will tell.
 * v2: server.js:2152-2156
 * Learned from: 72de798
 * Was the fixed rule health.ignoreTimeoutWhileBusy.
 */
export const HEALTH_IGNORE_TIMEOUT_WHILE_BUSY = true;

// ------------------------------------------------------------ host commands (process list, launch, file delivery)

/**
 * Machine command timeout (ms).
 *
 * Why: Limit for each PowerShell, shell or ssh command the gateway runs on a machine (process lists, launches, log scans).
 * v2: lib/place-hosts.js:38 (RUN_TIMEOUT)
 * Learned from: 72de798
 * Was the fixed rule health.hostCommandTimeoutMs.
 */
export const HEALTH_HOST_COMMAND_TIMEOUT_MS = 60_000;

/**
 * File read timeout (ms).
 *
 * Why: Limit for copying a file (such as a recording) back from a machine.
 * v2: lib/place-hosts.js:39, 198 (READ_TIMEOUT)
 * Was the fixed rule health.hostReadTimeoutMs.
 */
export const HEALTH_HOST_READ_TIMEOUT_MS = 300_000;

// ------------------------------------------------------------ quarantine (per-Studio circuit breaker)

/**
 * Strikes before a Studio is quarantined.
 *
 * Why: After this many timeouts in a row, calls to that Studio fail at once instead of each waiting out the timeout.
 * v2: lib/target-health.js:19-21, 64, 148-153; server.js:2122-2123, 2175-2185 (synthetic get_studio_state answer)
 * Learned from: 72de798
 * Applies to: list_roblox_studios, get_studio_state
 * Agents are told: HEALTH_QUARANTINE_AFTER_TEXT.
 * Was the fixed rule health.quarantineAfter.
 */
export const HEALTH_QUARANTINE_AFTER = 2;

/**
 * What agents are told when HEALTH_QUARANTINE_AFTER acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule health.quarantineAfter.
 */
export const HEALTH_QUARANTINE_AFTER_TEXT = 'Studio {target} is not responding: likely loading, a modal dialog, or a busy main thread. The call was not sent. Other Studios on this machine are unaffected: pick another target_studio_id from list_roblox_studios, or ask the user to check that Studio window.';

/**
 * First re-check of a quarantined Studio (ms).
 *
 * Why: A quarantined Studio is checked again in the background, starting this soon and doubling, and rejoins as soon as it answers.
 * v2: lib/target-health.js:22-23, 71, 80-84 (the first timeout gets an immediate re-check); server.js:2188-2215 (recheckTarget: list, then get_studio_state)
 * Learned from: 72de798
 * Was the fixed rule health.quarantineRecheckMs.
 */
export const HEALTH_QUARANTINE_RECHECK_MS = 15_000;

/**
 * Longest wait between re-checks (ms).
 *
 * Why: Caps the re-check backoff so a recovered Studio rejoins within two minutes.
 * v2: lib/target-health.js:24 (maxQuarantineMs)
 * Was the fixed rule health.quarantineRecheckMaxMs.
 */
export const HEALTH_QUARANTINE_RECHECK_MAX_MS = 120_000;

/**
 * At most one all-stuck restart per (ms).
 *
 * Why: Stops a machine whose Studios stay stuck from being restarted over and over.
 * v2: lib/target-health.js:25-27; server.js:1654
 * Learned from: 72de798
 * Was the fixed rule health.allStuckRestartCooldownMs.
 */
export const HEALTH_ALL_STUCK_RESTART_COOLDOWN_MS = 600_000;

// ------------------------------------------------------------ cached facts about Studios

/**
 * Re-read a Studio's place after (ms).
 *
 * Why: Which place each Studio has open is refreshed in the background when the Studio list is read and the answer is older than this.
 * v2: server.js:161 (PLACE_FRESH_MS), 1831, 2004
 * Learned from: 72de798
 * Applies to: list_roblox_studios
 * Was the fixed rule health.places.refreshMs.
 */
export const HEALTH_PLACES_REFRESH_MS = 60_000;

/**
 * Re-read the place before an upload after (ms).
 *
 * Why: An upload's owner comes from the Studio's place, so an older answer is read again before anything is uploaded.
 * v2: server.js:166-167 (PLACE_MAX_AGE_MS), 901-902, 925-928
 * Learned from: 72de798
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: upload_images, upload_animations, insert_asset
 * Was the fixed rule health.places.maxAgeForUploadsMs.
 */
export const HEALTH_PLACES_MAX_AGE_FOR_UPLOADS_MS = 600_000;

/**
 * First list waits for place reads (ms).
 *
 * Why: The first Studio list waits briefly for place reads so it already names each place (the quick check timeout plus 1 s).
 * v2: server.js:1847 (probeTimeoutMs + 1000)
 * Applies to: list_roblox_studios
 * Was the fixed rule health.places.firstListWaitMs.
 */
export const HEALTH_PLACES_FIRST_LIST_WAIT_MS = 9000;

/**
 * Don't probe busy or quarantined Studios.
 *
 * Why: Background reads never pile onto a Studio that is already working or not answering.
 * v2: server.js:1829-1831, 2004
 * Learned from: 72de798
 * Was the fixed rule health.places.skipBusyStudios.
 */
export const HEALTH_PLACES_SKIP_BUSY_STUDIOS = true;

/**
 * Reuse a machine's process list for (ms).
 *
 * Why: The Studio process list (used to name Studios that can't be asked) is read from the OS at most this often.
 * v2: server.js:79 (PROCESS_FRESH_MS), 1752-1756
 * Learned from: 72de798
 * Was the fixed rule health.processListCacheMs.
 */
export const HEALTH_PROCESS_LIST_CACHE_MS = 60_000;

/**
 * Remember a place owner's name for (ms).
 *
 * Why: Owner names are looked up on Roblox in the background and reused, so the Studio list never waits on Roblox.
 * v2: server.js:962-973 (6 h when found)
 * Learned from: 8b1bb59
 * Was the fixed rule health.creatorNameCacheMs.
 */
export const HEALTH_CREATOR_NAME_CACHE_MS = 21_600_000;

/**
 * Retry a failed owner lookup after (ms).
 *
 * Why: A lookup that found no name is tried again sooner than a found one.
 * v2: server.js:967 (10 min when not found)
 * Was the fixed rule health.creatorNameMissCacheMs.
 */
export const HEALTH_CREATOR_NAME_MISS_CACHE_MS = 600_000;
