// @ts-check
// Fixed values for launches: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/launches.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

// ------------------------------------------------------------ spacing and de-dupe

/**
 * One launch decision at a time per machine.
 *
 * Why: Launch decisions on a machine are taken in turn, so two callers can never both decide to launch.
 * v2: lib/place-launcher.js:93, 302-311, 445 (machine lock chain)
 * Learned from: 72de798
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: open_place, open_test_copy
 * Was the fixed rule studio.launch.onePerMachineAtOnce.
 */
export const STUDIO_LAUNCH_ONE_PER_MACHINE_AT_ONCE = true;

/**
 * Process age slack for launch records (ms).
 *
 * Why: A process much younger than the recorded launch is someone else's, because the OS reuses process ids.
 * v2: lib/place-launcher.js:332; lib/studio-closer.js:111
 * Was the fixed rule studio.launch.pidReuseSlackMs.
 */
export const STUDIO_LAUNCH_PID_REUSE_SLACK_MS = 60_000;

/**
 * A closed window may reopen at once.
 *
 * Why: A window ended with close_studio did not fail, so the place can be opened again straight away.
 * v2: lib/place-launcher.js:531-539 (markClosed)
 * Learned from: 8185413
 * Applies to: open_place, close_studio
 * Was the fixed rule studio.launch.closedSkipsCooldown.
 */
export const STUDIO_LAUNCH_CLOSED_SKIPS_COOLDOWN = true;

// ------------------------------------------------------------ waiting for the window

/**
 * How long one open_place call waits (ms).
 *
 * Why: One call blocks this long for the window to connect, staying under agents' own call timeouts.
 * v2: lib/place-launcher.js:26 (openPlace.waitMs)
 * Learned from: 72de798
 * Applies to: open_place
 * Was the fixed rule studio.launch.waitMs.
 */
export const STUDIO_LAUNCH_WAIT_MS = 100_000;

/**
 * Longest wait an agent may ask for (ms).
 *
 * Why: Caps wait_seconds so a call never outlives the agent's MCP timeout.
 * v2: lib/place-launcher.js:27, 439 (openPlace.maxWaitMs)
 * Applies to: open_place
 * Was the fixed rule studio.launch.maxWaitMs.
 */
export const STUDIO_LAUNCH_MAX_WAIT_MS = 110_000;

/**
 * Check a starting window every (ms).
 *
 * Why: How often a launching Studio is looked for in the machine's Studio list.
 * v2: lib/place-launcher.js:29 (openPlace.pollMs)
 * Was the fixed rule studio.launch.pollMs.
 */
export const STUDIO_LAUNCH_POLL_MS = 3000;

/**
 * Wait for the new Studio process (ms).
 *
 * Why: How long a launch may take to show up as a new Studio process before it counts as failed.
 * v2: lib/place-launcher.js:33, 415-428 (openPlace.identifyTimeoutMs)
 * Was the fixed rule studio.launch.identifyTimeoutMs.
 */
export const STUDIO_LAUNCH_IDENTIFY_TIMEOUT_MS = 45_000;

/**
 * Look for the new process every (ms).
 *
 * Why: How often the process list is read while a launch is being identified.
 * v2: lib/place-launcher.js:34 (openPlace.identifyPollMs)
 * Was the fixed rule studio.launch.identifyPollMs.
 */
export const STUDIO_LAUNCH_IDENTIFY_POLL_MS = 1500;

/**
 * Guess the youngest new process.
 *
 * Why: When no new process names the place, the youngest new Studio process is taken as the launch.
 * v2: lib/place-launcher.js:423
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule studio.launch.youngestProcessGuess.
 */
export const STUDIO_LAUNCH_YOUNGEST_PROCESS_GUESS = true;

/**
 * Give up on a window that never connects (ms).
 *
 * Why: A window not in the Studio list this long has MCP off or sits on a dialog, and only the user can fix it.
 * v2: lib/place-launcher.js:31, 195-198, 280 (openPlace.connectTimeoutMs; outcome open_without_mcp)
 * Learned from: 72de798
 * Applies to: open_place, open_test_copy
 * Agents are told: STUDIO_LAUNCH_CONNECT_TIMEOUT_MS_TEXT.
 * Was the fixed rule studio.launch.connectTimeoutMs.
 */
export const STUDIO_LAUNCH_CONNECT_TIMEOUT_MS = 180_000;

/**
 * What agents are told when STUDIO_LAUNCH_CONNECT_TIMEOUT_MS acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule studio.launch.connectTimeoutMs.
 */
export const STUDIO_LAUNCH_CONNECT_TIMEOUT_MS_TEXT = "{place} is open in Roblox Studio on '{machine}', but it is not connected to Studio MCP. Only the user can fix this: ask them to look at that Studio window and turn MCP on. Do not call open_place for this place again and do not open Studio any other way.";

// ------------------------------------------------------------ what may be launched

/**
 * Only plain .rbxl/.rbxlx paths.
 *
 * Why: A place file must be an absolute Windows or POSIX path with one of these endings and no quotes or control characters, so it can never smuggle a command.
 * v2: lib/place-launcher.js:139-141; lib/place-hosts.js:29-30, 65-68 (no agent text reaches a shell as code)
 * Learned from: 72de798
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: open_place
 * Agents are told: STUDIO_LAUNCH_PLACE_FILE_RULES_TEXT.
 * Was the fixed rule studio.launch.placeFileRules.
 */
export const STUDIO_LAUNCH_PLACE_FILE_RULES = Object.freeze(['.rbxl', '.rbxlx']);

/**
 * What agents are told when STUDIO_LAUNCH_PLACE_FILE_RULES acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule studio.launch.placeFileRules.
 */
export const STUDIO_LAUNCH_PLACE_FILE_RULES_TEXT = 'Pass an absolute path to a .rbxl or .rbxlx file on that machine (for example C:\\Users\\me\\Game.rbxl or /Users/me/Game.rbxl).';

/**
 * Refuse when the universe can't be looked up.
 *
 * Why: Studio needs the universe id to open a published place; if Roblox can't be asked, the agent must pass it.
 * v2: lib/place-launcher.js:64-70, 372 (10 s timeout; 400/404 = no such place)
 * Learned from: 72de798
 * Applies to: open_place
 * Agents are told: STUDIO_LAUNCH_REFUSE_UNKNOWN_UNIVERSE_TEXT.
 * Was the fixed rule studio.launch.refuseUnknownUniverse.
 */
export const STUDIO_LAUNCH_REFUSE_UNKNOWN_UNIVERSE = true;

/**
 * What agents are told when STUDIO_LAUNCH_REFUSE_UNKNOWN_UNIVERSE acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule studio.launch.refuseUnknownUniverse.
 */
export const STUDIO_LAUNCH_REFUSE_UNKNOWN_UNIVERSE_TEXT = 'Could not look up the universe of place {placeId} ({error}). Pass universe_id as well.';

/**
 * Universe lookup address.
 *
 * Why: Where the gateway asks Roblox which universe a place belongs to.
 * v2: lib/place-launcher.js:65
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule studio.launch.universeLookupUrl.
 */
export const STUDIO_LAUNCH_UNIVERSE_LOOKUP_URL = 'https://apis.roblox.com/universes/v1/places/{placeId}/universe';

// ------------------------------------------------------------ how Studio is started

/**
 * Open Studio in the background.
 *
 * Why: New windows never take the front from the person working on that machine (Mac: open -g).
 * v2: lib/place-hosts.js:106-116 (open -g [-n -a <bundle> --args -task EditFile -localPlaceFile <file>])
 * Learned from: 9b94652
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: open_place, open_test_copy, run_playtest
 * Was the fixed rule studio.launch.inBackground.
 */
export const STUDIO_LAUNCH_IN_BACKGROUND = true;

/**
 * Start Studio outside the gateway (Windows).
 *
 * Why: Studio started through WMI is not the gateway's child, so it survives gateway restarts and shows on its own in Task Manager.
 * v2: lib/place-hosts.js:421-441 (Invoke-CimMethod Win32_Process Create; fallback detached spawn)
 * Learned from: 9c90cb1
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule studio.launch.windowsViaWmi.
 */
export const STUDIO_LAUNCH_WINDOWS_VIA_WMI = true;

/**
 * Launch on remote Windows through a scheduled task.
 *
 * Why: SSH sessions on Windows have no desktop, so Studio is started as the logged-on user through a one-off scheduled task, and only if someone is logged on.
 * v2: lib/place-hosts.js:157-176 (task StudioMCPGateway-Open-<guid>, Interactive principal; needs explorer.exe in a session > 0)
 * Learned from: 72de798
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule studio.launch.remoteWindowsViaTask.
 */
export const STUDIO_LAUNCH_REMOTE_WINDOWS_VIA_TASK = true;

/**
 * Published-place launch string.
 *
 * Why: Studio opens published places from this roblox-studio: link.
 * v2: lib/place-hosts.js:62-63
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule studio.launch.protocolTemplate.
 */
export const STUDIO_LAUNCH_PROTOCOL_TEMPLATE = 'roblox-studio:1+launchmode:edit+task:EditPlace+placeId:{placeId}+universeId:{universeId}';

/**
 * Open Mac place files with the Studio binary.
 *
 * Why: Opening a file through the protocol stub exits after 120 s on Mac Studio, so files are opened with -task EditFile instead.
 * v2: lib/place-hosts.js:10-16, 112-116
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule studio.launch.macFileViaBinary.
 */
export const STUDIO_LAUNCH_MAC_FILE_VIA_BINARY = true;

/**
 * Studio app on a Mac.
 *
 * Why: Where Studio is on a Mac when it is not next to the configured StudioMCP.
 * v2: lib/place-hosts.js:100-104
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule studio.paths.macStudio.
 */
export const STUDIO_PATHS_MAC_STUDIO = '/Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio';

/**
 * Where Windows records Studio.
 *
 * Why: The installed Studio is found through the roblox-studio: link handler in the registry.
 * v2: lib/place-hosts.js:154-155; lib/studio-mcp-path.js:17-24
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule studio.paths.windowsStudioRegistryKey.
 */
export const STUDIO_PATHS_WINDOWS_STUDIO_REGISTRY_KEY = 'HKCU\\Software\\Classes\\roblox-studio\\shell\\open\\command';

/**
 * Studio process names.
 *
 * Why: How Studio processes are recognised on Windows and on a Mac, to list, match and close them.
 * v2: lib/place-hosts.js:126-130, 340-349; command-line place parsing :82-97
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule studio.process.names.
 */
export const STUDIO_PROCESS_NAMES = Object.freeze(['RobloxStudioBeta', '/RobloxStudio.app/Contents/MacOS/RobloxStudio']);

/**
 * Studio window title format.
 *
 * Why: Windows Studio titles name the place or file, which ties a process to a listed Studio without asking it.
 * v2: lib/place-launcher.js:154-155; lib/studio-identity.js:25-29, 39, 81; server.js:1957 (title match); "(placeId: N)" parsing server.js:868, 1912, 1995
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule studio.process.windowTitle.
 */
export const STUDIO_PROCESS_WINDOW_TITLE = '{name} - Roblox Studio';

// ------------------------------------------------------------ undo baseline

/**
 * Wait for the undo baseline (ms).
 *
 * Why: open_place answers only after the window's starting undo history is recorded, so an agent's first edit is never mistaken for load-time history.
 * v2: server.js:2457-2459; lib/place-launcher.js:176-178, 517-525 (baseline taken at first connect, not for test copies)
 * Learned from: 8185413
 * Applies to: open_place, close_studio
 * Was the fixed rule studio.undoBaseline.waitMs.
 */
export const STUDIO_UNDO_BASELINE_WAIT_MS = 15_000;

/**
 * Extra reads until the undo history settles.
 *
 * Why: Studio's first script run leaves a load-time undo step, so the baseline is read again until two reads agree.
 * v2: server.js:2308-2328 (captureUndoBaseline)
 * Learned from: 8185413
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule studio.undoBaseline.extraReads.
 */
export const STUDIO_UNDO_BASELINE_EXTRA_READS = 3;

/**
 * Gateway housekeeping is not an edit.
 *
 * Why: The relay check and copy-out leave undo steps of their own, so the baseline moves past them and they never count as the user's edits.
 * v2: server.js:2328-2345
 * Learned from: 8185413
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: close_studio, copy_instance
 * Was the fixed rule studio.undoBaseline.ignoreHousekeeping.
 */
export const STUDIO_UNDO_BASELINE_IGNORE_HOUSEKEEPING = true;

// ------------------------------------------------------------ close_studio

/**
 * Close only windows the gateway opened.
 *
 * Why: The user's own Studio is left alone unless the agent passes user_studio: true because the user asked.
 * v2: lib/studio-closer.js:130-135
 * Learned from: 8185413
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: close_studio
 * Agents are told: STUDIO_CLOSE_GATEWAY_OPENED_ONLY_TEXT.
 * Was the fixed rule studio.close.gatewayOpenedOnly.
 */
export const STUDIO_CLOSE_GATEWAY_OPENED_ONLY = true;

/**
 * What agents are told when STUDIO_CLOSE_GATEWAY_OPENED_ONLY acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule studio.close.gatewayOpenedOnly.
 */
export const STUDIO_CLOSE_GATEWAY_OPENED_ONLY_TEXT = "'{target}' was not opened by the gateway (it is the user's own Studio, or one opened by hand), so close_studio leaves it alone. Pass user_studio: true only if the user asked you to close this window; otherwise leave it open.";

/**
 * Never close during a playtest.
 *
 * Why: A window with a held playtest turn or not in Edit mode is running a test, so it is not closed.
 * v2: lib/studio-closer.js:137-145
 * Learned from: 8185413
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: close_studio
 * Was the fixed rule studio.close.notDuringPlaytest.
 */
export const STUDIO_CLOSE_NOT_DURING_PLAYTEST = true;

/**
 * Team Create edits count as saved.
 *
 * Why: Team Create sends edits to Roblox as they are made, so closing such a window loses none of them.
 * v2: lib/studio-closer.js:37-41, 79 (Players > 0 in Edit = Team Create)
 * Applies to: close_studio
 * Was the fixed rule studio.close.teamCreateIsSaved.
 */
export const STUDIO_CLOSE_TEAM_CREATE_IS_SAVED = true;

/**
 * Close only the matching process.
 *
 * Why: The recorded process is closed only if it still has the same place and age; otherwise one unique match, and several matches are refused.
 * v2: lib/studio-closer.js:108-122
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: close_studio
 * Was the fixed rule studio.close.exactProcessOnly.
 */
export const STUDIO_CLOSE_EXACT_PROCESS_ONLY = true;

/**
 * Wait before force-killing on a Mac (ms).
 *
 * Why: Studio on a Mac ignores SIGTERM, so it gets SIGKILL after this; on Windows the close is always Stop-Process -Force.
 * v2: lib/place-hosts.js:399-410 (Windows Stop-Process -Force, wait 20 x 250 ms + 500 ms), 462-471 (Mac SIGTERM, 12 x 0.25 s, then SIGKILL)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: close_studio
 * Was the fixed rule studio.close.macKillGraceMs.
 */
export const STUDIO_CLOSE_MAC_KILL_GRACE_MS = 3000;

/**
 * Keep the close_test_copy alias.
 *
 * Why: Older agents still call close_test_copy, which closes test copies only.
 * v2: lib/studio-closer.js:187-192, 210
 * Learned from: 8185413
 * Applies to: close_test_copy
 * Was the fixed rule studio.close.testCopyAlias.
 */
export const STUDIO_CLOSE_TEST_COPY_ALIAS = true;

// ------------------------------------------------------------ launch records and checks (v3 features/launch)

/**
 * How long a finished launch record is kept (ms).
 *
 * Why: Records name the windows the gateway opened (for close_studio and the cooldown) and hold the per-machine launch gap across restarts; a day covers every live window without the file growing forever.
 * v2: lib/place-launcher.js:49, 105-106 (RECORD_TTL_MS = 24 h; unfinished records are never dropped)
 * Applies to: open_place, close_studio
 */
export const STUDIO_LAUNCH_RECORD_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Most launch records kept in launches.json.
 *
 * Why: Caps the file even on a day of many launches; the newest are the ones that matter.
 * v2: lib/place-launcher.js:50, 106 (RECORD_LIMIT)
 * Applies to: open_place, close_studio
 */
export const STUDIO_LAUNCH_RECORD_LIMIT = 300;

/**
 * Time limit for asking Roblox which universe a place is in (ms).
 *
 * Why: A slow or unreachable Roblox API must not hold an open_place call; the agent can pass universe_id instead.
 * v2: lib/place-launcher.js:65 (AbortSignal.timeout(10_000))
 * Applies to: open_place
 */
export const STUDIO_LAUNCH_UNIVERSE_LOOKUP_TIMEOUT_MS = 10_000;

/**
 * open_place checks its arguments before anything reaches a machine.
 *
 * Why: A machine name, exactly one of place_id (a positive whole number) or file (an existing absolute place file), so nothing an agent typed is guessed at or reaches a shell.
 * v2: lib/place-launcher.js:124-143, 365-367 (parseSpec; "There is no file at")
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: open_place, open_test_copy
 * Agents are told: STUDIO_LAUNCH_VALIDATE_ARGS_TEXT.
 */
export const STUDIO_LAUNCH_VALIDATE_ARGS = true;

/**
 * What agents are told when STUDIO_LAUNCH_VALIDATE_ARGS acts; {problem} is the specific complaint.
 */
export const STUDIO_LAUNCH_VALIDATE_ARGS_TEXT = '{problem}';

/**
 * A launch that died before its window connected answers "failed" and counts for the cooldown.
 *
 * Why: The window crashed, hit a prompt, never appeared as a process, or Studio could not be started; only the user can find out why, so agents are told not to retry.
 * v2: lib/place-launcher.js:205, 278, 353, 395, 405
 * Applies to: open_place, open_test_copy
 * Agents are told: STUDIO_LAUNCH_FAILED_TEXT.
 */
export const STUDIO_LAUNCH_FAILED_IS_FINAL = true;

/**
 * What agents are told when STUDIO_LAUNCH_FAILED_IS_FINAL acts; {problem} says what happened.
 */
export const STUDIO_LAUNCH_FAILED_TEXT = '{problem} Tell the user; do not retry open_place for this place.';

// ------------------------------------------- settings cut on 2026-12-04
// the user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * Never open a place twice.
 *
 * Why: A place already listed or already running as a Studio process is never launched again, which stops launch loops.
 * Same for everyone: a second window of the same place only brings launch loops and sign-outs.
 * v2: lib/place-launcher.js:91, 321-349, 443-447 (in-flight map per machine+place; listed or running = no launch)
 * Learned from: 72de798
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: open_place, open_test_copy
 * Agents are told: STUDIO_LAUNCH_NEVER_OPEN_TWICE_TEXT.
 * Was the rule studio.launch.neverOpenTwice (a setting until 2026-12-04).
 */
export const STUDIO_LAUNCH_NEVER_OPEN_TWICE = true;

/**
 * What agents are told when STUDIO_LAUNCH_NEVER_OPEN_TWICE acts; {placeholders} are filled in at runtime.
 * Was the agentText of the rule studio.launch.neverOpenTwice.
 */
export const STUDIO_LAUNCH_NEVER_OPEN_TWICE_TEXT = "Studio is starting {place} on '{machine}' but it is not connected yet. Call open_place again with the same arguments to keep waiting - it never opens a second window.";

/**
 * Cooldown after a launch that never connected (ms).
 *
 * Why: A place whose launch never connected is not relaunched for a while, so agents tell the user instead of looping.
 * Same for everyone: nobody wants a launch that never connected retried in a loop; 10 min gives the user time to look.
 * v2: lib/place-launcher.js:36, 361-364 (openPlace.relaunchCooldownMs); per-place/machine rate caps removed in 841c85e
 * Learned from: 72de798, 841c85e
 * Applies to: open_place, open_test_copy
 * Agents are told: STUDIO_LAUNCH_RELAUNCH_COOLDOWN_MS_TEXT.
 * Was the rule studio.launch.relaunchCooldownMs (a setting until 2026-12-04).
 */
export const STUDIO_LAUNCH_RELAUNCH_COOLDOWN_MS = 600000;

/**
 * What agents are told when STUDIO_LAUNCH_RELAUNCH_COOLDOWN_MS acts; {placeholders} are filled in at runtime.
 * Was the agentText of the rule studio.launch.relaunchCooldownMs.
 */
export const STUDIO_LAUNCH_RELAUNCH_COOLDOWN_MS_TEXT = "The gateway launched {place} on '{machine}' {ago}s ago and it never connected. It will not launch it again for another {wait}s. Tell the user rather than retrying.";

/**
 * Never close a window with unsaved edits.
 *
 * Why: Closing ends the Studio process without saving, so a window with edits, or one the gateway can't judge, needs discard_unsaved: true.
 * Same for everyone: closing a window with unsaved edits loses work; agents pass discard_unsaved only when the user says so.
 * v2: lib/studio-closer.js:38-82, 148-155 (no baseline = unknown = refused, :80; server.js:2322)
 * Learned from: 8185413
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: close_studio
 * Agents are told: STUDIO_CLOSE_UNSAVED_CHECK_TEXT.
 * Was the rule studio.close.unsavedCheck (a setting until 2026-12-04).
 */
export const STUDIO_CLOSE_UNSAVED_CHECK = true;

/**
 * What agents are told when STUDIO_CLOSE_UNSAVED_CHECK acts; {placeholders} are filled in at runtime.
 * Was the agentText of the rule studio.close.unsavedCheck.
 */
export const STUDIO_CLOSE_UNSAVED_CHECK_TEXT = 'Not closed: {why}. Closing ends the Studio process without saving. Ask the user to save or publish it (or to close it themselves). Pass discard_unsaved: true only if the user said to throw the changes away.';
