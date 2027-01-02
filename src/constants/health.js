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
 * A machine reached through its gateway app is not restarted while the app itself does not answer (on).
 *
 * Why: the ping after a timed-out call travels over the app's link, so a link that went silent (the hub's network
 *   adapter reset itself for 15 s, 2026-12-11 15:23:08Z) failed it just as a hung StudioMCP would. The gateway then
 *   restarted that machine's StudioMCP for nothing, and the restart's first Studio list missed a running test copy. So
 *   the app is pinged too (HEALTH_PING_TIMEOUT_MS): no answer means the link or the network is down, not the StudioMCP,
 *   and the link's own heartbeat (DEVICES_MISSED_HEARTBEATS) or the app's reconnect brings it back. An app that answers
 *   while its StudioMCP does not (asked again: HEALTH_PING_AGAIN_BEFORE_RESTART) still gets that StudioMCP restarted.
 * Applies to: every call to a machine paired by code (its Backend's restartIfSilent)
 */
export const HEALTH_NO_RESTART_WHILE_APP_SILENT = true;

/** The Decision when HEALTH_NO_RESTART_WHILE_APP_SILENT skips a restart. Placeholders: {machine}, {tool}, {target}, {seconds}. */
export const HEALTH_NO_RESTART_WHILE_APP_SILENT_TEXT = "Did not restart '{machine}' after '{tool}' on {target} timed out: its app did not answer a ping within {seconds} s either, so its link or the network is down, not its Studio MCP server. The link comes back by itself.";

/**
 * A machine's MCP server that did not answer its ping is pinged once more before it is restarted (on).
 *
 * Why: a restart ends every call and test on that machine, and one missed ping does not show the server hangs: a sync
 *   filled the link ahead of it (9 restarts, 2026-12-28 and 29), or the gateway itself stalled for 12 s on a computer out
 *   of memory and read the answer too late (2026-12-29).
 * Applies to: every call that timed out (Backend's restartIfSilent)
 */
export const HEALTH_PING_AGAIN_BEFORE_RESTART = true;

/** The Decision when that second ping is answered. Placeholders: {machine}, {tool}, {target}. */
export const HEALTH_PING_AGAIN_BEFORE_RESTART_TEXT = "Did not restart '{machine}' after '{tool}' on {target} timed out: its Studio MCP server answered a second ping, so the first was only held up.";

/**
 * Longest wait for a machine's link to close when it is stopped (ms).
 *
 * Why: Closing a stdio link ends the Studio MCP process politely (stdin closed, then SIGTERM, about 4 s in the MCP SDK),
 * but a process that never exits, or a link whose close never settles, made stop() wait forever: under load it hung
 * clean checks, and in the live app a stop that never ends would hang an update. After this long the process tree is
 * killed and stop() returns.
 * Learned from: clean checks hung in testcopies-gone and machines-add (2026-12-06)
 */
export const HEALTH_STOP_CLOSE_TIMEOUT_MS = 10_000;

/**
 * How long a Studio MCP server whose link closes has to end by itself, its input closed, before it is killed with every
 * process under it (ms); the kill itself is waited for as long at most.
 *
 * Why: On Windows it runs under cmd.exe (mcp.bat). The MCP SDK waits as long, then ends only cmd.exe: a server that had
 * stopped answering lived on and kept the port every Studio there connects to, so no restart of the link helped.
 * Learned from: a playtest machine that ran out of memory took no test copy for over half an hour (2026-12-31)
 * Applies to: the hub's own Studio MCP server and the one each paired machine's app runs
 */
export const HEALTH_STUDIO_MCP_END_WAIT_MS = 2_000;

/**
 * How long opening a machine's Studio link waits for the Studio MCP servers left over there to be found and ended (ms).
 *
 * Why: A server that hung and outlived the app that started it keeps the port every Studio there connects to, so it has
 * to be gone before the link starts its own. Listing the processes takes a second or two, and much longer on a PC short of
 * memory: the link then opens without waiting, well within the time the hub gives an app to open it
 * (DEVICES_REQUEST_TIMEOUT_MS), and what is still found is ended all the same.
 * Learned from: two playtest machines that took no test copy for hours, until a person could end the process there (2026-12-31)
 * Applies to: the hub's own Studio link and each paired machine's (src/machines/leftoverStudioMcp.js)
 */
export const HEALTH_LEFTOVER_STUDIO_MCP_WAIT_MS = 10_000;

/**
 * Longest wait for each step of stopping the gateway (ms): each feature, the device link, the machines.
 *
 * Why: A step whose stop never settled kept the whole gateway from stopping: clean checks hung after their last test,
 * and in the live app an update would hang with it. A step that runs over is logged by name and the stop goes on.
 * Longer than the longest wait a step has on purpose (run_playtest closing its copies, PLAYTESTS_SCRIPTED_SHUTDOWN_WAIT_MS,
 * and a machine's link, HEALTH_STOP_CLOSE_TIMEOUT_MS), so it only cuts a step that is stuck.
 * Learned from: clean checks hung in testcopies-gone and machines-add (2026-12-06)
 */
export const HEALTH_STOP_STEP_TIMEOUT_MS = 30_000;

/**
 * Send a call again when the link was already gone before it was sent.
 *
 * Why: Such a call certainly never left the hub (backend.js neverSent), so the link is restarted and the call sent then.
 * A call that was on its way when the link broke may have run in Studio: it is never sent again, and its caller is told
 * so (AGENT_TEXT_REFUSALS_LINK_BROKE), as for a call that timed out.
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
 * Studio tools whose own `timeout` argument (seconds) may lengthen the gateway's limit for that call.
 *
 * Why: Studio's execute_luau takes a timeout (its schema: default 300, max 900) and agents set it, but the gateway still
 *   ended every call at health.callTimeoutMs (90 s) and put the Studio in quarantine. 2026-12-14 to 2026-12-24, one
 *   game's agents: 226 calls lost that way, 5.8 hours of waiting with no answer at the end. A longer limit applies only when
 *   the call asks for one, never shortens the usual limit, and stops at HEALTH_FORWARD_TIMEOUT_MAX_MS.
 * Applies to: execute_luau
 */
export const HEALTH_ASKED_TIMEOUT_TOOLS = Object.freeze(['execute_luau']);

/**
 * Added to the limit a call asks for (ms).
 *
 * Why: Studio stops the code itself at the asked time and answers with an error, so its answer must get here first.
 * Applies to: execute_luau
 */
export const HEALTH_ASKED_TIMEOUT_MARGIN_MS = 10_000;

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
 * Why: A timeout while another call to the same Studio is still running adds no strike; that other call will tell. Unless
 * none of them does: with HEALTH_QUARANTINE_AFTER timeouts in a row and no answer to any call since, it counts as stuck
 * (2027-01-01: several agents kept calling a crashed Studio, and over 40 calls in 11 minutes each waited 90 s).
 * v2: server.js:2152-2156
 * Learned from: 72de798
 * Was the fixed rule health.ignoreTimeoutWhileBusy.
 */
export const HEALTH_IGNORE_TIMEOUT_WHILE_BUSY = true;

// ------------------------------------------------------------ host commands (process list, launch, file delivery)

// ------------------------------------------------------------ quarantine (per-Studio circuit breaker)

/**
 * Strikes before a Studio is quarantined.
 *
 * Why: After this many timeouts in a row, calls to that Studio fail at once instead of each waiting out the timeout.
 *   At least one of them must be a call somebody made: the gateway's own place reads and re-checks give up after
 *   health.probeTimeoutMs, and Studio answers nothing for longer than that while it loads a big place on a slow PC.
 *   2027-01-01: 16 test copies still loading were quarantined by those reads alone, and the first real call to each
 *   (its code sync) was refused without being sent, so the copy was closed.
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
export const HEALTH_QUARANTINE_AFTER_TEXT = 'Studio {target} is not responding: likely loading, a modal dialog, or a busy main thread (unresponsive since {since}; last error: {lastError}).{until} The call was not sent. Other Studios on this machine are unaffected: pick another target_studio_id from list_roblox_studios, or ask the user to check that Studio window.';

/**
 * Fills {until} in HEALTH_QUARANTINE_AFTER_TEXT while a re-check is scheduled; {placeholders} are filled in at runtime.
 *
 * Why: Tells the agent when the Studio is checked again and that it rejoins by itself, so it does not keep retrying.
 * v2: lib/target-health.js:132 (message())
 * Applies to: every Studio tool
 */
export const HEALTH_QUARANTINE_UNTIL_TEXT = ' Quarantined until {until}, when the gateway re-checks it in the background; it rejoins by itself as soon as it answers.';

/**
 * Fills {marked} in a timed-out call's answer once its Studio is quarantined.
 *
 * Why: The agent learns that further calls to that Studio fail fast instead of each waiting out the timeout.
 * v2: server.js:2163
 * Applies to: every Studio tool
 */
export const HEALTH_MARKED_QUARANTINED_TEXT = ' It is now quarantined: further calls to it fail fast until it answers again.';

/**
 * Fills {marked} in a timed-out call's answer after its Studio's first strike.
 *
 * Why: One timeout may be a hiccup; the agent learns the Studio is being re-checked right away.
 * v2: server.js:2164
 * Applies to: every Studio tool
 */
export const HEALTH_MARKED_UNRESPONSIVE_TEXT = ' It is now marked unresponsive and is being re-checked.';

/**
 * Longest last-error text kept per unresponsive Studio (characters).
 *
 * Why: The error is repeated in list rows and fail-fast answers, so a long stack trace is cut.
 * v2: lib/target-health.js:61
 */
export const HEALTH_LAST_ERROR_MAX_CHARS = 300;

/**
 * Fills {connection} in AGENT_TEXT_NOTES_UNRESPONSIVE_STATE for a Studio its machine still lists; {placeholders} are filled in at runtime.
 *
 * Why: Tells the agent the window is still open, only not answering.
 * v2: server.js:2176
 * Applies to: get_studio_state
 */
export const HEALTH_UNRESPONSIVE_LISTED_TEXT = "connected (listed by machine '{machine}''s Studio MCP server since {listedSince})";

/**
 * Fills {connection} in AGENT_TEXT_NOTES_UNRESPONSIVE_STATE for a Studio its machine did not list last time; {placeholders} are filled in at runtime.
 *
 * Why: Tells the agent the window may have closed, so it lists Studios again.
 * v2: server.js:2177
 * Applies to: get_studio_state
 */
export const HEALTH_UNRESPONSIVE_NOT_LISTED_TEXT = "not listed by machine '{machine}''s Studio MCP server at the last check (call list_roblox_studios)";

/**
 * Fills {until} in AGENT_TEXT_NOTES_UNRESPONSIVE_STATE for a quarantined Studio; {placeholders} are filled in at runtime.
 *
 * Why: Says calls fail fast and when the Studio is checked again.
 * v2: server.js:2179
 * Applies to: get_studio_state
 */
export const HEALTH_UNRESPONSIVE_UNTIL_TEXT = ' Calls to it fail fast; the gateway re-checks it at {until} and it rejoins by itself as soon as it answers.';

/**
 * Fills {until} in AGENT_TEXT_NOTES_UNRESPONSIVE_STATE before quarantine.
 *
 * Why: After one strike the Studio is re-checked at once, not on a schedule.
 * v2: server.js:2179
 * Applies to: get_studio_state
 */
export const HEALTH_UNRESPONSIVE_RECHECKING_TEXT = ' The gateway is re-checking it.';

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
 * Don't probe busy Studios or ones that aren't answering.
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

/**
 * Datamodels a place read tries, in order.
 *
 * Why: A Studio in Play has no Edit datamodel; its Server datamodel carries the same place identity, and a multi-client player window only exposes Client (where LocalPlayer identifies Player1, Player2, ...).
 * v2: server.js:892-896 (probePlace)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: list_roblox_studios
 */
export const HEALTH_PLACES_PROBE_DATAMODELS = Object.freeze(['Edit', 'Server', 'Client']);

/**
 * Shortest wait before re-reading a machine's process list for a newly listed or unmatched Studio (ms).
 *
 * Why: A newly opened Studio or multi-client play-session child can connect seconds after the last cached process list, so the gateway refreshes once instead of waiting out HEALTH_PROCESS_LIST_CACHE_MS, while throttling bursts.
 * Applies to: list_roblox_studios, Devices
 */
export const HEALTH_PROCESS_LIST_RETRY_MS = 5000;

/**
 * How long before its process seems to have started a window may have been listed and still be that process's (ms).
 *
 * Why: A window can't be older than its Studio, but a process list gives ages in whole seconds and takes a moment to arrive, so a start read from it can be a few seconds late.
 * Learned from: 2026-12-28, an empty Studio's process was taken for an older window left on its Start Page; a test copy opened in that window, and closing the copy ended the other Studio
 * Applies to: list_roblox_studios, Devices, open_test_copy, close_studio
 */
export const HEALTH_WINDOW_BEFORE_PROCESS_SLACK_MS = 5000;

/**
 * A window the gateway closed leaves the Studio list at once, and its machine's list is not believed about it for this long (ms).
 *
 * Why: the user closed a window on 2026-12-05 and the Devices map kept showing it, selected: the list only changed at the
 * next machine listing, and a machine's MCP proxy can list a closed Studio for a few seconds more. So close_studio and
 * the dashboard's Close drop it from the list themselves; a window still listed after this long is really open again.
 * Learned from: orchestrator, 2026-12-05 (Devices health: "Closed windows leave /devices-map right away")
 * Applies to: close_studio, Devices, list_roblox_studios
 */
export const HEALTH_CLOSED_WINDOW_HIDE_MS = 30_000;

/**
 * While the Devices map is being read, each connected machine's Studio list is refreshed in the background at most this often (ms).
 *
 * Why: Windows that close on their own (a crash, the user's own close) used to stay on the map until something else listed
 * that machine, up to a minute later. The map asks every few seconds while it is open, so a refresh this often drops
 * them within a few seconds. Only while someone reads the map, one list call per machine (no Studio is asked), so the
 * gateway stays light when nobody looks.
 * Learned from: orchestrator, 2026-12-05 (Devices health: "Windows that vanish on their own drop within a few seconds")
 * Applies to: Devices
 */
export const HEALTH_MAP_LIST_REFRESH_MS = 4000;

/**
 * list_roblox_studios answers from the gateway's live map of every machine's Studios (the windows each machine listed
 * last, kept current by every list the gateway makes, each Studio disconnect, launches and closes), with `as_of` per
 * machine and overall. Only a connected machine not listed since its link came up, or `fresh: true`, is asked before
 * answering; after answering, machines listed longer ago than HEALTH_MAP_LIST_REFRESH_MS are asked again in the
 * background for the next call. A call whose Studio is no longer open is answered with the window that replaced it
 * (`replaced_by`, the same name in the same list) or the Studios open on its machine now (AGENT_TEXT_NOTES_TARGET_GONE).
 *
 * Why: list_roblox_studios asked every machine and waited for the slowest (p50 0.55 s, p90 10.8 s over 352 calls in 4
 *   days); every Studio call starts from it. The map already holds the answer (10x plan D6).
 * Same for everyone: where the answer comes from, not a preference.
 * Learned from: the 10x plan D6, 2026-12-11
 * Applies to: list_roblox_studios, every Studio tool
 */
export const HEALTH_LIST_FROM_MAP = true;

/**
 * While the Devices map is being read, each idle Studio window's mode (Edit, Play, Run) is read in the background at most
 * this often (ms); /api/devices-map gives it as playMode, and Devices shows a grey play mark on that window's row.
 *
 * Why: Play started by hand in someone's own Studio leaves no trace the gateway sees (no playtest turn, no play-session
 * windows listed), so without asking Studio the map could not show which windows are playing. One get_studio_state read
 * per window, past the breaker (a slow answer never marks a window unresponsive), only while someone reads the map;
 * windows busy with a tool call are skipped and keep their last mode. 0 turns the reads off.
 * Learned from: the user, 2026-12-07 ("add a play icon to show what studios are playing"; "as a status symbol on the right")
 * Applies to: Devices
 */
export const HEALTH_MAP_PLAY_MODE_EVERY_MS = 10_000;

/**
 * A Studio its machine no longer lists stops being "not answering": each list of a machine drops the health record of
 * every Studio on it that the list leaves out, and a re-check that finds the Studio unlisted drops it at once.
 *
 * Why: A call that times out after its window closed (an execute_luau still running when the test copy closed) marked
 * a Studio nobody listed. Records were only dropped when a listed Studio left the list, so this one stayed
 * "unresponsive" for good: gateway_status counted it on its machine, test copies' unresponsive sweep saw it, and its
 * re-check said "skipped" every 15 s forever (home:666cae74 from 13:12Z and edu:0c7d1c21 from 14:33Z, 2026-12-07; StudioMCP had
 * logged "Bound studio … disconnected" 35 s before the timeout).
 * Learned from: the user, 2026-12-07 ("Can you find all these types of weird bugs please and figure it all out")
 * Applies to: gateway_status (unresponsiveStudios), list_roblox_studios, Devices, test copies' unresponsive sweep
 */
export const HEALTH_FORGET_UNLISTED = true;

/**
 * A call waiting on a Studio ends at once when that machine's Studio MCP server logs that the Studio's connection
 * dropped (HEALTH_STUDIO_DISCONNECT_PATTERNS), instead of waiting out its time limit. The agent is told that Studio
 * disconnected (HEALTH_END_CALLS_ON_STUDIO_DISCONNECT_TEXT); no strike counts against it, the call is never resent, and
 * the machine's Studio list is read again.
 *
 * Why: Studio MCP routes a call over the Studio's own websocket; once that drops, the answer can never come. On edu
 * (2026-12-07) Studio MCP logged "Bound studio 0c7d1c21 … disconnected" at 14:32:27 and the agent's execute_luau to it
 * still waited 35 s for "Request timed out", which then marked a closed window unresponsive.
 * Learned from: the user, 2026-12-07 ("Can you find all these types of weird bugs please and figure it all out")
 * Applies to: every Studio-bound tool (execute_luau, get_studio_state, run_playtest's calls, …)
 * Agents are told: HEALTH_END_CALLS_ON_STUDIO_DISCONNECT_TEXT.
 */
export const HEALTH_END_CALLS_ON_STUDIO_DISCONNECT = true;

/**
 * list_roblox_studios gives no placeProblem for a test copy or a playtest's window (server or player).
 *
 * Why: They are unpublished on purpose (PlaceId 0: a copy saved to a file, and the windows Play opens from it), so
 * "this place is not published … Publish it to Roblox" on each of them told agents to fix something that isn't broken,
 * and a copy in Play said "could not read the place … Client datamodel is not available in Edit mode" (live, 2026-12-07,
 * agent:ff5a5b7c and its three playtest windows, edu:f6541a41). The copy's game is in its record (open_test_copy).
 * Learned from: the user, 2026-12-07 ("Can you find all these types of weird bugs please and figure it all out")
 * Applies to: list_roblox_studios
 */
export const HEALTH_NO_PLACE_PROBLEM_FOR_COPIES = true;

/**
 * What agents are told when HEALTH_END_CALLS_ON_STUDIO_DISCONNECT ends their call; {target}, {machine}, {tool} and
 * {seconds} are filled in at runtime.
 */
export const HEALTH_END_CALLS_ON_STUDIO_DISCONNECT_TEXT = "Studio {target} disconnected from {machine}'s Studio MCP while '{tool}' ran ({seconds} s in): it closed, crashed or dropped its connection, so no answer can come. The call was ended at once and not repeated (it may have run). Call list_roblox_studios to see whether it is still open.";

/**
 * Studio MCP stderr lines that say a Studio's connection dropped; group 1 is the Studio's id.
 *
 * Why: Platform fact, from the live logs of 2026-12-07: Studio 0.749's StudioMCP (edu) writes
 * "WARN StudioMCP::ws_server::server: Bound studio <id> disconnected for proxy <id>" and
 * "ERROR StudioMCP::ws_server::server: WebSocket error from studio <id>: IO error: …"; the older studio_mcp_proxy
 * (the Mac, home) writes "WARN studio_mcp_proxy::ws_server::server: WebSocket error from studio <id>: …". Lines that
 * only say a Studio is not connected yet, or a late answer found no waiting proxy, are not a drop.
 * Applies to: HEALTH_END_CALLS_ON_STUDIO_DISCONNECT
 */
export const HEALTH_STUDIO_DISCONNECT_PATTERNS = Object.freeze([
  /\bBound studio ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}) disconnected\b/i,
  /\bWebSocket error from studio ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i,
]);

/**
 * What a Studio MCP server writes when it crashed inside. Such a line goes to the hub's Studio link log from any machine,
 * and a snapshot of that machine is taken.
 *
 * Why: Platform fact, from a playtest machine's own log (2026-12-31): "thread 'tokio-rt-worker' (35144) panicked at …
 * io/driver.rs:207:23:". Its network thread was gone while the process lived on with the port, so no test copy connected
 * there for over seven hours, and only that machine's log said so.
 * Applies to: the Studio link log (src/machines/linkSnapshot.js)
 */
export const HEALTH_STUDIO_MCP_CRASH_PATTERNS = Object.freeze([/\bpanicked at\b/i, /\bfatal runtime error\b/i, /\bmemory allocation of \d+ bytes failed\b/i]);

/**
 * How many lines after a crash line belong to it.
 *
 * Why: the reason comes on the next line ("unexpected error when polling the I/O driver: Os { code: 1450, … }"), then a
 * note. Applies to: HEALTH_STUDIO_MCP_CRASH_PATTERNS
 */
export const HEALTH_STUDIO_MCP_CRASH_LINES = 2;

/** How many of a Studio MCP server's last lines a snapshot has. Why: enough for the minute before a crash on a busy machine. */
export const HEALTH_LINK_LINES_KEPT = 40;

/**
 * The port a Studio MCP server listens on, and every Studio on that computer connects to.
 *
 * Why: Platform fact (Studio's own log: "url: http://localhost:13469/studio"). Who holds it tells a leftover server from a
 * healthy one. Applies to: snapshots of a machine (src/machines/linkSnapshot.js)
 */
export const HEALTH_STUDIO_MCP_PORT = 13_469;

/**
 * How long a restart of a machine's Studio link waits for the snapshot of that machine (ms).
 *
 * Why: the restart ends the server the snapshot is about. It took 4 to 8 s on two busy PCs; on one short of memory it can take
 * much longer, and getting the machine back then comes first (the snapshot is still written when it comes).
 * Applies to: the Studio link log (src/machines/linkLog.js)
 */
export const HEALTH_SNAPSHOT_WAIT_MS = 10_000;

/** How long a machine may take to answer with its snapshot (ms). Why: one short of memory is slow, and that is when it matters. */
export const HEALTH_SNAPSHOT_TIMEOUT_MS = 60_000;

/**
 * How many of a machine's last load readings a snapshot has.
 *
 * Why: one each HEALTH_STATUS_CHECK_EVERY_MS, so the last ten minutes: whether its memory filled slowly or at once.
 * Applies to: the Studio link log
 */
export const HEALTH_SNAPSHOT_LOADS = 40;

/**
 * The Devices map shows a machine's Studio windows only while its link is up.
 *
 * Why: A machine's Studio list is what its Studio MCP said before the link dropped. After a reboot (edu, 2026-12-07) or a
 * dropped link the map kept those windows, "idle" or "Yours", as if they were still open, and a test copy there
 * kept "Closes in N min". While the link is down the card says "Can't see its Studios"; the windows come back from the
 * first list once it reconnects (the gateway still remembers them, with their age, for that list).
 * The same check (the studios feature's linkUp) keeps those windows out of a Rojo project's Synced window picker and
 * its places: on 2026-12-12 the hub's Hollow Game picker offered "Move here" into four "Unidentified Studio" windows of a
 * machine whose link had been down for hours (no name: Studio MCP listed them nameless and the map, which names them
 * from their place, had left them out). A project synced into a window there says so in one grey line, and choosing
 * None frees it (its window can't be reached to stop).
 * Learned from: the user, 2026-12-07 ("Can you find all these types of weird bugs please and figure it all out");
 * the user, 2026-12-12 ("can you fix this showing [another machine's] old studio windows")
 * Applies to: Devices (GET /api/devices-map studios, testCopies, machines[].projects), GET /api/rojo/projects/:id/windows
 * (windows, holder.down), the Projects list's places
 */
export const HEALTH_MAP_WINDOWS_NEED_LINK = true;

/**
 * How long a newly connected unnamed Studio is described as "Opening Studio" on Devices (seconds).
 *
 * Why: A Studio still booting its place has no title yet; naming it plainly until its first place read finishes avoids raw target ids and "Unidentified" noise.
 * Applies to: Devices
 */
export const HEALTH_STARTING_WINDOW_SECONDS = 30;

/**
 * Process candidates shown for a Studio that cannot be named.
 *
 * Why: Enough to tell windows apart without flooding the list.
 * v2: lib/studio-identity.js:72
 * Applies to: list_roblox_studios
 */
export const HEALTH_IDENTITY_MAX_CANDIDATES = 6;

/**
 * Longest problem text kept from a place read (characters).
 *
 * Why: An unexpected execute_luau answer is quoted in placeProblem, cut so the list stays readable.
 * v2: server.js:1145, 1148
 * Applies to: list_roblox_studios
 */
export const HEALTH_PLACES_PROBLEM_MAX_CHARS = 500;

// ------------------------------------------- settings cut on 2026-12-04
// The user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * Long-running tool timeout (ms).
 *
 * Why: Generation and job tools legitimately run for minutes, so they get a longer limit.
 * Same for everyone: generation and job tools run for minutes, and 10 min suits them all.
 * v2: server.js:68, 2127 (CALL_TIMEOUT 10 min; also callOnBackend's default)
 * Was the rule health.longCallTimeoutMs (a setting until 2026-12-04).
 */
export const HEALTH_LONG_CALL_TIMEOUT_MS = 600000;

// ------------------------------------------- added with the v3 wiring pass

/**
 * Longest per-call time limit a gateway tool may give a Studio call (ms).
 *
 * Why: Gateway tools that send Studio calls themselves pass their own limit (run_playtest's 60 s inject, rojo_connect's timeout_seconds + 20 s), as v2's callDirect(..., {timeoutMs}) did; this caps any such limit so no call can hold a Studio longer than the long-running tools may.
 * v2: lib/scripted-playtests.js, lib/rojo-tools.js:152 (per-call timeoutMs, uncapped)
 * Applies to: run_playtest, rojo_connect
 */
export const HEALTH_FORWARD_TIMEOUT_MAX_MS = HEALTH_LONG_CALL_TIMEOUT_MS;

// ------------------------------------------- Devices health status (the user, 2026-12-06)

/**
 * Each Studio window and machine on Devices carries one health status, its worst problem with a fix action:
 * pluginOld, mcpDisconnected, mcpOff, copiesNotConnecting or appTooOld; each logged to Activity once when
 * it starts and once when it clears.
 *
 * Why: the user: "Add status in device for not having the right plugin / mcp disconnected / relay protocol
 * misconfigured". On 2026-12-05 a new account's MCP switch was off for 30 minutes with nothing on Devices saying so.
 * Learned from: orchestrator, 2026-12-06 (Devices health)
 * Applies to: the dashboard's Devices (GET /api/devices-map studios[].health, machines[].health)
 */
export const HEALTH_STATUS_CHECK_EVERY_MS = 15_000;

/**
 * A window Studio's MCP lists but that has stopped answering (unresponsive or quarantined).
 *
 * Why: Its calls fail or hang until Studio is restarted; Devices says so with a Restart.
 * Learned from: orchestrator, 2026-12-06 (Devices health: "mcp disconnected")
 * Applies to: the dashboard's Devices (studios[].health reason mcpDisconnected)
 */
export const HEALTH_STATUS_WINDOW_NOT_ANSWERING = true;

/**
 * What Devices says for HEALTH_STATUS_WINDOW_NOT_ANSWERING.
 */
export const HEALTH_STATUS_WINDOW_NOT_ANSWERING_TEXT = "Studio's MCP isn't answering in this window. Restart it.";

/**
 * A test copy that stops answering is grey "Not answering" on Devices, with no red, flag or Restart.
 *
 * Why: Nothing waits on the user there: the copy is an agent's, its calls fail fast, and the gateway closes it after
 * TEST_COPIES_UNRESPONSIVE_CLOSE_MINUTES. Red is for what the user must act on (the user 2026-12-05: grey when fine, colour only
 * when he must act); a busy playtest copy whose execute_luau ran long turned the card red with "MCP disconnected".
 * Learned from: the user, 2026-12-07 ("Can you find all these types of weird bugs please and figure it all out")
 * Applies to: Devices (studios[].health, the window's status word)
 */
export const HEALTH_STATUS_COPY_NOT_ANSWERING_QUIET = true;

/**
 * A machine the gateway can't reach: its StudioMCP or its app is down.
 *
 * Why: Nothing on that machine can be used until it is back; Devices says so with Reconnect.
 * Learned from: orchestrator, 2026-12-06 (Devices health: "mcp disconnected")
 * Applies to: the dashboard's Devices (machines[].health reason mcpDisconnected)
 */
export const HEALTH_STATUS_MACHINE_DOWN = true;

/**
 * What Devices says for HEALTH_STATUS_MACHINE_DOWN; {placeholders} are filled in at runtime.
 */
export const HEALTH_STATUS_MACHINE_DOWN_TEXT = "{machine} isn't connected to the gateway.";

/**
 * A machine whose app the hub refused for speaking another device protocol (DEVICES_PROTOCOL_VERSION) is one of its
 * problems on Devices (reason appTooOld, fix updateApp: "Update the app").
 *
 * Why: the user's "relay protocol misconfigured": the protocol a machine's app speaks to the hub does not match, and only
 * an app update fixes it. It was called relayMisconfigured, a name it shared with a Studio's copy relay falling back
 * to the inline path, so that window said "Update the app" too (HEALTH_STATUS_RELAY_INLINE_IS_NOTE).
 * Learned from: orchestrator, 2026-12-06 (Devices health); the reason renamed 2026-12-12 (HEALTH_STATUS_RELAY_INLINE_IS_NOTE)
 * Applies to: the dashboard's Devices (machines[].health and machines[].problems reason appTooOld)
 */
export const HEALTH_STATUS_RELAY = true;

/**
 * A Studio whose copy relay check fell back to the slower inline path (the transfer feature's relayCause) is not a
 * problem: copy_instance, paste_instance and insert_instance still work there (TRANSFER_INLINE_ALLOWED), only slower. It
 * has no health reason, no Activity line from the health status and no "needs you" count; Devices shows it as one grey
 * note in the window's panel (studios[].note, key relaySlow) whose text is the setting that would make it fast.
 *
 * Why: the user (2026-12-12 ~12:05Z, "wtf is this error mean?"): a map place window on another person's machine showed a red
 * "Update the app · 41 min" for 41 minutes. Its real cause was Studio's Assistant HTTP allow list missing the relay's
 * address (127.0.0.1:4750), which no app update fixes, and copies there still worked over the inline path.
 * Learned from: orchestrator, 2026-12-12 (relayCause 'allowlist' read from the live gateway)
 * Applies to: GET /api/devices-map studios[].note, the dashboard's Devices window panel
 */
export const HEALTH_STATUS_RELAY_INLINE_IS_NOTE = true;

/**
 * A machine whose Studio is signed out (with a Studio open there: SIGN_IN_SIGNED_OUT_NEEDS_OPEN_STUDIO) is one of its
 * problems on Devices, first while its link is up, with Re-check sign-in. It is not written to Activity by the health
 * status: the sign-in watch writes its own line when a machine signs out and when it signs in again.
 *
 * Why: Devices merged the sign-in state into each machine's problems itself, beside the health and the alerts; one list
 * from the gateway keeps the card, the panel and the topbar saying the same thing. Signed out is red: every launch
 * there waits for a sign-in (the user 2026-12-07: "for signed out thats a critical error so it should be red").
 * Learned from: the UX worker, 2026-12-07 (C11: one problems list per machine on /devices-map)
 * Applies to: GET /api/devices-map machines[].problems (key signedOut, fix recheckSignIn)
 */
export const HEALTH_STATUS_SIGNED_OUT = true;

/**
 * What Devices says for HEALTH_STATUS_SIGNED_OUT; {placeholders} are filled in at runtime.
 */
export const HEALTH_STATUS_SIGNED_OUT_TEXT = 'Studio on {machine} is signed out: launches there wait until someone signs in.';

/**
 * A machine whose processor or memory has stayed full (health.overload.*) is one of its problems on Devices, last, with
 * what is full. It clears by itself. Nothing is held or refused for it: a Blender job goes to a machine that is not
 * overloaded when one has room, else to it all the same; a test copy does so among the machines playtests.order has in
 * the same place (router.overloaded).
 *
 * Why: the user (2026-12-29): "a status thing that says when the device is overloaded".
 * Applies to: GET /api/devices-map machines[].problems (key overloaded), list_devices, the app's notification
 */
export const HEALTH_STATUS_OVERLOADED = true;

/** What Devices says for HEALTH_STATUS_OVERLOADED; {what} is what is full: "processor 98%", "memory 96%" or both. */
export const HEALTH_STATUS_OVERLOADED_TEXT = '{machine} is overloaded: {what}.';

/**
 * How long (ms) a machine's last load reading counts: older than this, nothing is said about its load.
 *
 * Why: a machine that stopped answering must not stay Overloaded, or fine, on what it said minutes ago. Three missed
 * readings (HEALTH_STATUS_CHECK_EVERY_MS).
 * Applies to: GET /api/devices-map machines[].load, list_devices
 */
export const HEALTH_LOAD_STALE_MS = 45_000;

/**
 * How long (ms) macOS may take to answer how full its memory is.
 *
 * Why: sysctl answers in milliseconds; an overloaded machine takes longer, and that is when the reading matters.
 * Applies to: Devices, list_devices
 */
export const HEALTH_LOAD_READ_TIMEOUT_MS = 10_000;

/**
 * macOS's own memory pressure level that counts as full (kern.memorystatus_vm_pressure_level: 1 normal, 2 warning, 4 critical).
 *
 * Why: macOS compresses and swaps long before it runs out, so its own word is a better sign than a percentage; warning is
 * everyday on a busy Mac.
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Devices, list_devices
 */
export const HEALTH_LOAD_MAC_PRESSURE_CRITICAL = 4;

/**
 * While a machine's link is down, its problems list holds only the link's own (mcpDisconnected) and an app the hub
 * refused for its device protocol (appTooOld, first: it is why the link is down, and Update app fixes it).
 * Studio's MCP switch and test-copy streaks read before the drop stay out of the list until the link is back; they still
 * count for health's Activity lines, so a drop never logs them as cleared.
 *
 * Why: what a machine said before its link dropped is stale (a reboot or sign-in may have changed it), and Devices
 * already dropped it on its own (the user 2026-12-07; QA 2026-12-06: only an app that needs updating still says so).
 * Learned from: the UX worker, 2026-12-07 (C11: one problems list per machine on /devices-map)
 * Applies to: GET /api/devices-map machines[].problems
 */
export const HEALTH_STATUS_DOWN_SHOWS_ONLY_LINK = true;
