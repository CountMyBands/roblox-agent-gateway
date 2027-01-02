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
 * open_place without a machine looks again this often while no machine is free (ms).
 *
 * Why: someone leaving their PC or a test ending frees one; the readings behind it come every 15 s.
 * v2: none
 * Applies to: open_place
 */
export const STUDIO_LAUNCH_FREE_MACHINE_POLL_MS = 10_000;

/**
 * Memory that must be free on a machine before open_place picks it (bytes).
 *
 * Why: a Studio with a game's place open takes 3 to 5 GB. One opened into less makes every Studio there crawl.
 * v2: none
 * Learned from: 2027-01-01, a PC with 32 GB filled past its memory by copies of a big place
 * Applies to: open_place
 */
export const STUDIO_LAUNCH_PLACE_NEEDS_BYTES = 6 * 1024 ** 3;

/**
 * How long a Studio that just started counts as still taking its memory (ms).
 *
 * Why: a place fills its memory over its first minutes, so what the machine says is free is not free yet.
 * v2: none
 * Applies to: open_place
 */
export const STUDIO_LAUNCH_PLACE_LOADS_MS = 120_000;

/**
 * What agents are told when no machine is free for open_place. {why} what each machine is doing.
 *
 * Why: it must wait or tell the user, never turn to the PC someone is working on.
 * v2: none
 * Learned from: the user, 2027-01-01: "they should just find a open machine to use"
 * Applies to: open_place
 */
export const STUDIO_LAUNCH_NO_FREE_MACHINE_TEXT = 'No machine is free to open it now ({why}). Nothing was opened. Call open_place again with the same arguments in a few minutes, or carry on with work that needs no Studio. Do not open it on a PC someone is using.';

/**
 * What agents are told when no machine lets agents open places.
 * v2: none
 * Applies to: open_place
 */
export const STUDIO_LAUNCH_NO_MACHINE_ALLOWS_TEXT = 'No machine lets agents open places. Tell the user: "Agents may open places here" in Settings, on a machine\'s page, turns it on.';

/**
 * What agents are told when open_place names a machine someone is using. {label} its name.
 * v2: none
 * Applies to: open_place
 */
export const STUDIO_LAUNCH_IN_USE_TEXT = 'Someone is using {label}, so nothing was opened there. Leave out machine and open_place picks one nobody is using. Only if the user asked for that PC in so many words: pass their words as user_asked.';

/**
 * How the name of a place file open_place sent to another machine begins.
 *
 * Why: that machine deletes the ones nobody used for a few days by it (TEST_COPIES_MACHINE_FOLDER_PURGE_DAYS), and never a person's own file.
 * v2: none
 * Applies to: open_place
 */
export const STUDIO_LAUNCH_SENT_PREFIX = 'rag-open-';

/**
 * What agents are told about a file open_place sent to another machine. {file} the file on the hub, {machine} where it opened.
 *
 * Why: work saved in that window would otherwise be taken for saved in the file.
 * v2: none
 * Applies to: open_place
 */
export const STUDIO_LAUNCH_SENT_FILE_TEXT = "This is a copy of {file} on '{machine}'. Saving there does not change your file: bring your work back with save_instances before you close it.";

/**
 * Check a starting window every (ms).
 *
 * Why: How often a launching Studio is looked for in the machine's Studio list. 1 s: about 700 windows open a day
 *   (8,134 copies, 2026-12-12 to 2026-12-24), and each waited half a poll on average after it was up.
 * v2: lib/place-launcher.js:29 (openPlace.pollMs, 3 s)
 * Was the fixed rule studio.launch.pollMs.
 */
export const STUDIO_LAUNCH_POLL_MS = 1000;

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

/**
 * A multi-client test's server and players count as Studio starts for studio.launch.gapMs, both ways.
 *
 * Studio starts a test's server and players itself (StartClients), not the gateway, so the launcher never saw them: a
 * copy could launch on the machine while they started, and they could start right after a launch there. Now they start
 * inside the launcher's window for their machine (its lock, once studio.launch.gapMs has passed since the machine's
 * last launch), and the next launch there waits studio.launch.gapMs from when they finished starting (all joined, or
 * given up). A Decision says each wait, with the run's label (STUDIO_LAUNCH_GAP_BEFORE_TEST_TEXT,
 * STUDIO_LAUNCH_GAP_AFTER_TEST_TEXT). Uses the gap setting itself: no new setting, cap or retry.
 *
 * Why: Studios starting close together on one machine race for the saved session and the loser signs the account out
 *   (studio.launch.gapMs); a multi-client test's starts were outside that gap.
 * Learned from: the user 2026-12-14 (answer B to "space out other Studio starts too", after 68058a5f)
 * Applies to: run_playtest (multi-client tests), open_test_copy, open_place
 */
export const STUDIO_LAUNCH_GAP_COUNTS_TEST_STARTS = true;

/**
 * The Decision when a multi-client test's starts wait for studio.launch.gapMs after a launch on their machine.
 * Applies to: run_playtest, Activity
 */
export const STUDIO_LAUNCH_GAP_BEFORE_TEST_TEXT = "{label}: waiting {seconds}s to start the multi-client test's server and players on '{machine}': a Studio was launched there {ago}s ago, and Studios starting close together sign Studio out";

/**
 * The Decision when a launch waits for studio.launch.gapMs after a multi-client test's starts on its machine.
 * Applies to: open_test_copy, open_place, Activity
 */
export const STUDIO_LAUNCH_GAP_AFTER_TEST_TEXT = "{key}: waiting {seconds}s after a multi-client test's server and players started on '{machine}' ({label}), since Studios starting close together sign Studio out";

/**
 * A file launch whose window Studio MCP lists with no title (its id stands in for the name) is that launch's window
 * when the window's Studio process is the one the launch started: the launch connects instead of waiting for a name
 * that never comes. Only untitled windows no other launch holds are checked, each once it shows a process.
 *
 * Why: a Studio that joins Studio MCP while its place is still loading stays listed by its id, so a launch matched
 *   by file name alone timed out on a working copy and the gateway closed it ("not listed in MCP 181s").
 * Learned from: 2026-12-07 (five Hollow Game and Jungle Base test copies on 'home' between 19:20Z and 19:44Z; each
 *   joined Studio MCP four to six seconds after launch, mid-load)
 * Applies to: open_place, open_test_copy
 */
export const STUDIO_LAUNCH_MATCH_UNTITLED_BY_PID = true;

/**
 * Look for the launch's own untitled window (STUDIO_LAUNCH_MATCH_UNTITLED_BY_PID) at most every (ms).
 *
 * Why: each look may list the machine's Studio processes through its app; the window polls every STUDIO_LAUNCH_POLL_MS.
 * Applies to: open_place, open_test_copy
 */
export const STUDIO_LAUNCH_MATCH_UNTITLED_EVERY_MS = 10_000;

/**
 * Fail a launch whose Studio sits on the Start Page (ms after it started).
 *
 * Why: A Studio that came up on its Start Page with no place loaded never lists the place, so waiting out STUDIO_LAUNCH_CONNECT_TIMEOUT_MS only delays the answer; a window first listed after the launch that still answers "Place is not open" this long after the start is that launch.
 * Learned from: 2026-12-05 (Mac test copies sat on the Start Page while orchestrators waited minutes for each)
 * Applies to: open_place, open_test_copy
 * Agents are told: STUDIO_LAUNCH_START_PAGE_FAIL_MS_TEXT.
 */
export const STUDIO_LAUNCH_START_PAGE_FAIL_MS = 30_000;

/**
 * What agents are told when STUDIO_LAUNCH_START_PAGE_FAIL_MS acts; {placeholders} are filled in at runtime.
 */
export const STUDIO_LAUNCH_START_PAGE_FAIL_MS_TEXT = "Studio on '{machine}' came up on its Start Page instead of opening {place}, so it will never connect.{closed} You may open one new copy; if that fails the same way, stop and tell the user Studio on '{machine}' is opening on its Start Page.";

/**
 * How often a starting launch looks for its Studio on the Start Page (ms).
 *
 * Why: Each look reads the place of the windows that appeared since the launch, so it runs every few polls rather than every poll.
 * Applies to: open_place, open_test_copy
 */
export const STUDIO_LAUNCH_START_PAGE_CHECK_EVERY_MS = 10_000;

/**
 * A Studio the gateway launched (open_place, not one the user opened from the dashboard) that came up on its Start Page is
 * closed when STUDIO_LAUNCH_START_PAGE_FAIL_MS finds it at most this long after its launch (ms), test copy or not, and
 * only while it is still that launch's process on the Start Page; found later, it is left open. Whether such a window
 * (not a test copy) is closed at all is the setting studio.launch.closeStartPage (on by default). close_studio also
 * treats such a window as the gateway's (launcher.openedAs knows its Start Page window), with nothing unsaved in it.
 * 0: only test copies (TEST_COPIES_CLOSE_ABANDONED).
 *
 * Why: an agent's open_place of a published place on 'agent' came up on the Start Page at 05:37Z on 2026-12-06 and,
 *   not being a test copy, stayed open two hours, holding memory on a Mac already swapping, and close_studio refused
 *   it as not the gateway's. Within the first checks after the launch no place has loaded and nobody has used it yet.
 * Learned from: 2026-12-06 (pid 57698 on 'agent')
 * Applies to: open_place, open_test_copy, close_studio
 */
export const STUDIO_LAUNCH_START_PAGE_CLOSE_WITHIN_MS = 60_000;

/**
 * A Studio process whose window answers "Place is not open" when asked now has no place open, whatever its command line
 * or its own log last named: open_place never counts it as the place's window (STUDIO_LAUNCH_NEVER_OPEN_TWICE) and opens
 * the place in a new window. Studio has no way to open a place inside a running Studio, so it is never "that same
 * window". A window the user opened is left as it is.
 *
 * Why: at 10:01Z on 2026-12-12 the map place closed in the window the gateway had launched for it on the hub, which fell
 *   back to its Start Page. Its process still named the place on its command line, so two open_place calls answered
 *   "open in Roblox Studio but not connected to Studio MCP. Only the user can fix this", and an agent asked the user to
 *   close that window. The place opened at 10:31Z only after the user had closed it.
 * Learned from: 2026-12-12 (pid 63372 on the hub, place 100000000000021)
 * Applies to: open_place, open_test_copy
 */
export const STUDIO_LAUNCH_START_PAGE_HOLDS_NO_PLACE = true;

/**
 * When open_place reopens a place and finds the window the gateway launched for it sitting on its Start Page
 * (STUDIO_LAUNCH_START_PAGE_HOLDS_NO_PLACE), it closes that window first: no place is open there, so nothing in it can
 * be lost, and Studio cannot load the place into it. Only while the process is still that launch's (processMatch.js),
 * never a window the user opened (byUser) or a test copy, and not with studio.launch.closeStartPage off.
 *
 * Why: the same 2026-12-12 hub window would otherwise stay open beside the place's new window, holding memory, and the
 *   user was asked to close it by hand.
 * Learned from: 2026-12-12 (pid 63372 on the hub)
 * Applies to: open_place
 */
export const STUDIO_LAUNCH_REOPEN_CLOSES_OWN_START_PAGE = true;

/**
 * When a Studio the gateway launched sits on its Start Page (right after launch or after its place closed), try
 * opening the target place or file inside that window with Studio's own open_place tool before falling back to
 * closing it and launching a new Studio process. Never touches a window the user opened (byUser).
 *
 * Why: Studio now connects over MCP from the Start Page and offers open_place(studio_id, place_id|file_path); loading
 *   the place in place recovers Start Page launches without killing the window, waiting studio.launch.gapMs, or
 *   starting another Studio process (and risking the concurrent-launch sign-out race). Older Studio builds without
 *   native open_place fall back seamlessly to the existing kill-and-launch path.
 * Learned from: 2026-12-16 Studio MCP update (Start Page open_place)
 * Applies to: open_place, open_test_copy
 */
export const STUDIO_LAUNCH_OPEN_IN_START_PAGE = true;

/**
 * How long Studio's native open_place on a Start Page window may take before falling back to the normal launch path (ms).
 *
 * Why: Studio's open_place returns once the place has loaded and other tools can work on it; 60 s covers large places
 *   while bounding a stuck call.
 * Applies to: open_place, open_test_copy
 */
export const STUDIO_LAUNCH_OPEN_IN_START_PAGE_TIMEOUT_MS = 60_000;

/**
 * How often open_place on a home screen is asked while Studio is still closing its last place.
 *
 * Why: Studio refuses a file with "Does not meet open place requirements" until the last place has closed, a moment
 *   later ("We are already trying to close a place" in its log). Nothing was opened, so asking again is safe.
 * Learned from: 2026-12-28 home-screen trial (run 5, round 12: asked 2 ms too early)
 * Applies to: open_place, open_test_copy
 */
export const STUDIO_LAUNCH_OPEN_IN_START_PAGE_TRIES = 5;

/**
 * The pause between those tries (ms).
 *
 * Why: The last place finished closing 2 ms after the refusal seen; a second is ample.
 * Learned from: 2026-12-28 home-screen trial (run 5, round 12)
 * Applies to: open_place, open_test_copy
 */
export const STUDIO_LAUNCH_OPEN_IN_START_PAGE_RETRY_MS = 1_000;

/**
 * How long the window open_place named may take to be listed with its place (ms).
 *
 * Why: Studio can give the window a new id as it opens a file and reconnects under it within a few seconds. Its
 *   answer names the id to use; the old one stops working seconds later. A large place keeps Studio from answering for
 *   20 s or more after that, and ending it then costs a new start: the very thing a kept Studio is for.
 * Learned from: 2026-12-28 home-screen trial (runs 2 and 3 kept the old id); 2026-12-28 live (20 s kept ending Studios that had the place open)
 * Applies to: open_place, open_test_copy
 */
export const STUDIO_LAUNCH_OPEN_IN_START_PAGE_LISTED_MS = 60_000;

/**
 * A Studio window the gateway did not launch itself but that shows a test-copy file the gateway launched on that
 * machine (its window names that file: Studio reopened the copy by itself, after a hung relaunch or a crash recovery)
 * is that test copy: launcher.openedAs answers the copy's launch for it (with no pid of its own), so close_studio,
 * the Studio list and the test-copy sweeps treat it as the gateway's. Only files matching TEST_COPIES_RECOGNISE_PATTERN
 * that a gateway launch opened count; any other window stays the user's.
 *
 * Why: a two-client relaunch of a Jungle Base copy hung at about 07:35Z on 2026-12-06 and Studio reopened
 *   jungle-base-20261206-073457.v3.rbxl read-only in a new window; close_studio refused it as not the gateway's.
 * Learned from: 2026-12-06 (agent:8b08fc0a on 'agent')
 * Applies to: close_studio, list_roblox_studios, open_test_copy
 */
export const STUDIO_LAUNCH_ADOPT_REOPENED_COPIES = true;

/**
 * How long a window must have been listed before its "Place is not open" counts as the Start Page (ms).
 *
 * Why: A copy still loading its place answers "Place is not open" for a few seconds, and several copies start side by side; only a window that keeps answering it this long after it appeared is on the Start Page.
 * Applies to: open_place, open_test_copy
 */
export const STUDIO_LAUNCH_START_PAGE_SETTLE_MS = 15_000;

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
 * Doc-only: the Mac place host always opens a file with the Studio binary's -task EditFile (src/machines/hosts/mac.js).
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

/**
 * How long (ms) one machine's Studio process list is shared by every caller that asks for it.
 *
 * Why: Several features list a machine's Studio processes on their own timers (the launcher's watch, test copies' room
 * check and sweep, the sign-in watch, the window panel, screenshots), and each listing spawns tasklist/PowerShell or
 * ps, through the device link for another machine. Calls landing within this long share one listing (and calls
 * made while one is running wait for it). Kept short, so a list is never older than a couple of seconds, far under
 * STUDIO_LAUNCH_PID_REUSE_SLACK_MS (a process's age in it is judged against its launch). The gateway's own launches
 * and closes through a host forget its list at once, and callers that act on the list (close_studio, restart, the
 * launcher's never-open-twice check and new-pid search, closing a test copy) ask for a fresh one.
 * v2: none (each caller listed on its own)
 * Learned from: the whole-app audit, 2026-12-08 (S17)
 * Applies to: open_place, open_test_copy, close_studio, run_playtest, Devices, machine_screenshot
 */
export const STUDIO_PROCESS_LIST_CACHE_MS = 2000;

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
 * Why: A window with a held playtest turn or not in Edit mode is running a test, so an agent never closes it. The
 *   user's own Close and Restart on the dashboard end the playtest with the window (userActions.js).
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
 * A window Studio itself says has no place open is closed by ending any Studio on that machine that is proven empty, when nothing tells which of them it is. Proven: its title is Studio's home screen (Windows), or its own log never opened a place (Mac). One the gateway keeps for the next test copy, or that can't be proven empty, is never taken.
 *
 * Why: Studio names no process for a window on its home screen, so with two or more open none could be closed from the gateway. Empty ones are alike: nothing is lost, and one fewer is open whichever ends.
 * Learned from: 2026-12-30 (eleven empty Studios on one Mac, and Close refused every one)
 * Applies to: close_studio, Devices' Close and Restart
 */
export const STUDIO_CLOSE_EMPTY_ARE_ALIKE = true;

/**
 * When a Windows Studio process shows neither its place on its command line nor a window title, its place is read from its own Studio log (the log started with it, STUDIO_HOST_LOG_PROCESS_SLACK_SECONDS; the last STUDIO_HOST_LOG_OPEN_PLACE_PATTERN line), so Close, Restart and the window panel can find it.
 *
 * Why: A Windows PC's processes can show no window titles (a Studio started in another session's desktop), and a place opened from Studio's Start Page leaves the command line empty; Second PC had two such Studios and Restart on "its too soon for that" failed "could not find the matching Studio process". The match still has to be unique (STUDIO_CLOSE_EXACT_PROCESS_ONLY).
 * Learned from: 2026-12-06 (the user's Restart on an Second PC window)
 * Applies to: close_studio, Devices' Close and Restart, the window panel's process line
 */
export const STUDIO_CLOSE_MATCH_BY_LOG = true;

/**
 * A Studio log belongs to the process that started within this many seconds of the time in its file name (s).
 *
 * Why: Studio names its log after the moment it starts (…_20261204T115110Z_Studio_…), within a second of the process; the slack covers a slow start without reaching another Studio started later (the gateway spaces its own launches further apart than this). The closest log wins.
 * Learned from: 2026-12-06 (Second PC: processes and their logs one second apart)
 * Platform fact (Studio, Roblox or the OS).
 */
export const STUDIO_HOST_LOG_PROCESS_SLACK_SECONDS = 10;

/**
 * The line a Studio log writes each time a place opens in that process (a regular expression; group 1: a place id or a file path).
 *
 * Why: The last one is the place the process shows now, also when it was opened from the Start Page; Studio logs nothing when a place closes.
 * Learned from: 2026-12-06 (68 of 68 logs on the hub: "[FLog::StudioKeyEvents] open place (identifier = <placeId>) [start]")
 * Platform fact (Studio, Roblox or the OS).
 */
export const STUDIO_HOST_LOG_OPEN_PLACE_PATTERN = 'open place \\(identifier = ([^)]+)\\)';

/**
 * The start of that line, also when it names no place (a new, unsaved one): a Studio log without it never had a place open.
 *
 * Learned from: 2026-12-30 (Mac logs: "open place (identifier = )" for a new place; none at all in eleven Studios that stayed on their home screen)
 * Platform fact (Studio, Roblox or the OS).
 */
export const STUDIO_HOST_LOG_OPEN_PLACE_START = 'open place (identifier';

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
 * Pick up the launches an earlier gateway process left unfinished.
 *
 * Why: A Studio launched just before a restart connects after the old process has gone. Nobody in the new
 * process watches its launch, so the window shows up unidentified, its test copy holds a slot as "starting"
 * for good, and only the stray sweep ends it. With this on, the new process watches each such launch once its
 * machine is connected, exactly as open_place would have: the window is adopted when it connects, and
 * a test copy that never connects is closed (TEST_COPIES_CLOSE_ABANDONED).
 * Learned from: 2026-12-05, a Mac copy opened during a deploy (jungle-base, pid 28674) stayed unidentified
 * Applies to: open_place, open_test_copy, the test-copy sweep
 */
export const STUDIO_LAUNCH_RESUME_AFTER_RESTART = true;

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
 * Why: Caps the file even on a day of many launches; the newest are the ones that matter. A launch whose window is still
 * open does not count and is never dropped: 300 launches can pass in under two hours, and the gateway then took windows it
 * had opened itself for the user's own and could not close them (2026-12-31).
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
// The user: "If everyone would have it on, or everyone would have it off, it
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
 * An undo step Studio names for an agent's tool call: each has its own number, so the same name is the same step.
 *
 * Why: After save_place, close_studio takes a window for saved while this is still its last undo step (a screenshot leaves
 * one too, 2026-12-30). A step a person makes ("Move") is named alike every time: a second one could not be told from
 * the saved one, so a window whose last step is a person's is asked about as before.
 * Applies to: close_studio
 */
export const STUDIO_CLOSE_AGENT_STEP_PATTERN = '^Assistant \\d+$';

/**
 * What agents are told when STUDIO_CLOSE_UNSAVED_CHECK acts; {placeholders} are filled in at runtime.
 * Was the agentText of the rule studio.close.unsavedCheck.
 */
export const STUDIO_CLOSE_UNSAVED_CHECK_TEXT = 'Not closed: {why}. Closing ends the Studio process without saving. If only you changed it, save it with save_place, then close it at once. Otherwise ask the user to save or publish it (or to close it themselves). Pass discard_unsaved: true only if the user said to throw the changes away.';

// ------------------------------------------------------------ reaching a machine's OS (place hosts)
// What src/machines/hosts/ runs on a machine for what Studio MCP cannot do:
// list Studio processes, check a file, launch, end a process, write a test
// copy, read Studio's logs and captures. Each is a fact about PowerShell,
// sh, macOS or Windows, kept exactly as v2 ran it.

/**
 * The marker a host script prints before its one-line JSON result.
 *
 * Why: Shell and PowerShell output carries noise (profiles, warnings); the last line starting with this marker is the answer.
 * v2: lib/place-hosts.js:41, 118-122 (MARK, extractJson)
 * Platform fact (Studio, Roblox or the OS).
 */
export const STUDIO_HOST_RESULT_MARK = 'GATEWAY_JSON:';

/**
 * How long one host command may run (ms).
 *
 * Why: Process lists, file checks, launches and closes finish in seconds; a command still running after a minute is stuck.
 * v2: lib/place-hosts.js:39 (RUN_TIMEOUT)
 */
export const STUDIO_HOST_RUN_TIMEOUT_MS = 60_000;

/**
 * Most text output kept from one host command (bytes).
 *
 * Why: A process list with long command lines fits easily; anything bigger is a runaway command.
 * v2: lib/place-hosts.js:183 (execFile maxBuffer)
 */
export const STUDIO_HOST_OUTPUT_MAX_BYTES = 4 * 1024 * 1024;

/**
 * Lines of a failed command's stderr quoted in its error.
 *
 * Why: The last few lines say what went wrong (a PowerShell error, a missing file) without a wall of text.
 * v2: lib/place-hosts.js:185, 205, 250
 */
export const STUDIO_HOST_ERROR_LINES = 3;

/**
 * Characters of stderr kept while a command runs.
 *
 * Why: Only the tail is ever quoted, so a chatty command cannot grow memory.
 * v2: lib/place-hosts.js:200, 243
 */
export const STUDIO_HOST_STDERR_KEEP_CHARS = 4000;

/**
 * Characters of output quoted when a command printed no result.
 *
 * Why: Enough to see what came back instead of the marker (an error page, a login banner).
 * v2: lib/place-hosts.js:120 (extractJson)
 */
export const STUDIO_HOST_NO_RESULT_OUTPUT_CHARS = 300;

/**
 * PowerShell's serialized-error noise left out of quoted stderr.
 *
 * Why: PowerShell run without a console writes progress and errors as CLIXML, which says nothing readable.
 * v2: lib/place-hosts.js:205, 250
 * Platform fact (Studio, Roblox or the OS).
 */
export const STUDIO_HOST_STDERR_NOISE_PATTERN = 'CLIXML|<Objs ';

/**
 * Bytes written to a command's stdin at a time (bytes).
 *
 * Why: Feeding a test copy in chunks lets the stall watchdog see progress.
 * v2: lib/place-hosts.js:214 (INPUT_CHUNK)
 * Learned from: 4ee1ceb
 */
export const STUDIO_HOST_INPUT_CHUNK_BYTES = 256 * 1024;

/**
 * PowerShell on this PC.
 *
 * Why: Local Windows reads and launches run through Windows PowerShell.
 * v2: lib/place-hosts.js:379
 * Platform fact (Studio, Roblox or the OS).
 */
export const STUDIO_HOST_POWERSHELL_LOCAL = 'powershell.exe';

/**
 * PowerShell's arguments in front of the encoded script.
 *
 * Why: No profile (fast, no surprises), no prompts, no execution policy refusal; the script travels UTF-16LE base64, so nothing in it reaches a shell as code.
 * v2: lib/place-hosts.js:67, 376
 * Platform fact (Studio, Roblox or the OS).
 */
export const STUDIO_HOST_POWERSHELL_ARGS = Object.freeze(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand']);

/**
 * The shell that runs a local Mac host script.
 *
 * Why: Mac reads and launches are sh one-liners, the same on the hub and in the app on a Mac.
 * v2: lib/place-hosts.js:446
 * Platform fact (Studio, Roblox or the OS).
 */
export const STUDIO_HOST_SH = Object.freeze(['/bin/sh', '-c']);

/**
 * How a Mac lists its processes.
 *
 * Why: pid, elapsed time and the full command line (-ww: never cut), with no header; Studio windows are picked out by their binary.
 * v2: lib/place-hosts.js:472
 * Platform fact (Studio, Roblox or the OS).
 */
export const STUDIO_HOST_MAC_PROCESS_LIST = 'ps -axww -o pid=,etime=,command=';

/**
 * How a Mac lists its processes with their parents, to find the Studios a Studio started (a multi-client test's
 * server, and the clients the server starts).
 *
 * Why: a test's server and clients carry no place or file of the copy's on their command line; only the parent pid
 *   ties them to it (ps on 'agent', 2026-12-06: StartServer's parent is the copy's Studio, each client's the server).
 * Platform fact (Studio, Roblox or the OS).
 */
export const STUDIO_HOST_MAC_PROCESS_TREE = 'ps -axww -o pid=,ppid=,command=';

/**
 * Closing a Studio ends the Studios it started first (a multi-client test's server and clients), then the Studio.
 *
 * Why: a copy's test server and clients outlive the copy when it is killed, and stay open with no window of the
 *   gateway's to close them (strays from hand-driven two-client tests, 2026-12-06).
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: close_studio, open_test_copy, run_playtest
 */
export const STUDIO_CLOSE_ENDS_PLAY_CHILDREN = true;

/**
 * Check whether an ended Studio is gone every (ms).
 *
 * Why: A close answers as soon as the process is gone; on a Mac SIGKILL follows after STUDIO_CLOSE_MAC_KILL_GRACE_MS of these checks.
 * v2: lib/place-hosts.js:405 (Windows Start-Sleep 250 ms), 468 (Mac sleep 0.25)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: close_studio, open_test_copy
 */
export const STUDIO_HOST_STOP_POLL_MS = 250;

/**
 * Wait for a Windows Studio to end after Stop-Process -Force (ms).
 *
 * Why: A forced stop ends Studio within moments; one still listed after this is reported as not closed.
 * v2: lib/place-hosts.js:405 (20 x 250 ms)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: close_studio, open_test_copy
 */
export const STUDIO_HOST_WINDOWS_STOP_WAIT_MS = 5000;

/**
 * Pause after a Studio ends before its files are touched (ms).
 *
 * Why: Windows releases the place file's handles a moment after the process is gone; a Mac gets the same pause after SIGKILL.
 * v2: lib/place-hosts.js:407 (Windows), 469 (Mac sleep 0.5)
 * Platform fact (Studio, Roblox or the OS).
 */
export const STUDIO_HOST_STOP_SETTLE_MS = 500;

/**
 * Matching lines read from each Studio log for sign-in.
 *
 * Why: Only the newest login events of a log matter; SIGN_IN_LOGS_TO_SCAN says how many logs.
 * v2: lib/place-hosts.js:275 (SIGNIN_LINES)
 * Learned from: 63ff388
 */
export const STUDIO_HOST_SIGN_IN_LINES = 6;

/**
 * Characters kept of each sign-in log line.
 *
 * Why: The timestamp and the event are at the start; the rest is noise.
 * v2: lib/place-hosts.js:278, 283
 * Learned from: 63ff388
 */
export const STUDIO_HOST_SIGN_IN_LINE_CHARS = 200;

/**
 * Which log files are Studio's own (a regular expression on the file name).
 *
 * Why: Studio's logs end _Studio_<id>_last.log; crash handler and player logs are left out.
 * v2: lib/place-hosts.js:277, 281
 * Learned from: 63ff388
 * Platform fact (Studio, Roblox or the OS).
 */
export const STUDIO_HOST_SIGN_IN_LOG_NAME = '_Studio_[A-Za-z0-9]+_last\\.log$';

/**
 * The place file a Mac Studio log names (grep -E), printed as PLACE <path>.
 *
 * Why: Ties a login dialog to the test copy it opened on.
 * v2: lib/place-hosts.js:278
 * Platform fact (Studio, Roblox or the OS).
 */
export const STUDIO_HOST_SIGN_IN_PLACE_GREP = '-localPlaceFile .*\\.rbxlx?';

/**
 * What a test copy written to a machine may be called (a regular expression).
 *
 * Why: Only a plain file name with a place extension reaches the machine's places folder, never a path.
 * v2: lib/place-hosts.js:52 (PLACE_FILE_NAME), 286-289
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: open_test_copy, run_playtest
 */
export const STUDIO_HOST_PLACE_FILE_NAME = '^[A-Za-z0-9._-]+\\.rbxlx?$';

/**
 * A Mac StudioMCP path whose folder also holds the Studio binary (a regular expression; group 1 is the folder).
 *
 * Why: Studio is started from the same app bundle as the StudioMCP the machine runs; anything else uses STUDIO_PATHS_MAC_STUDIO.
 * v2: lib/place-hosts.js:99-104 (macStudioBinary)
 * Platform fact (Studio, Roblox or the OS).
 */
export const STUDIO_HOST_MAC_STUDIO_MCP = '^(\\/\\S*\\/Contents\\/MacOS)\\/StudioMCP$';

/**
 * Where %LOCALAPPDATA% is when the environment does not say, below the home folder.
 *
 * Why: Windows' default location for per-user app data.
 * v2: lib/place-hosts.js:381, 394
 * Platform fact (Studio, Roblox or the OS).
 */
export const STUDIO_HOST_WINDOWS_LOCAL_APP_DATA = Object.freeze(['AppData', 'Local']);

/**
 * Error when a Windows machine has no Studio to start.
 *
 * Why: The installed Studio is found through the roblox-studio: link handler; without one there is nothing to launch.
 * v2: lib/place-hosts.js:173, 431
 * Platform fact (Studio, Roblox or the OS).
 */
export const STUDIO_HOST_WINDOWS_NOT_INSTALLED_MESSAGE = 'Roblox Studio is not installed for this user (no roblox-studio: protocol handler).';

/**
 * Error when a Mac has no Studio binary where it should be; {studio} is the path.
 *
 * Why: Place files open through the binary itself (STUDIO_LAUNCH_MAC_FILE_VIA_BINARY), so it must exist.
 * v2: lib/place-hosts.js:477
 * Platform fact (Studio, Roblox or the OS).
 */
export const STUDIO_HOST_MAC_NOT_INSTALLED_MESSAGE = 'Roblox Studio is not installed at {studio}.';

/**
 * Restart on a window whose place or file the gateway can't know closes it, as Close does, and opens Studio again on
 * that machine on its Start Page, so the user picks the place there; Restart is never hidden.
 *
 * Why: the panel hid Restart and asked the user to close and reopen the window by hand. The place is looked up from how the
 * gateway opened it, its listed name, the place Studio reports, then the window's process (command line, or its own
 * Studio log for one opened from the Start Page); only when all of these say nothing does it fall back to the Start Page.
 * Same for everyone: what a button does.
 * v2: none
 * Learned from: the user, 2026-12-07 ("how come theres no restart button", on a window on 'home')
 * Applies to: POST /api/studio-action (restart), GET /api/studio-action/check
 */
export const STUDIO_USER_RESTART_START_PAGE = true;

/**
 * How long the Restart button's request waits for the reopen to get going before it answers (ms).
 *
 * Why: Reopening waits for the gap after the machine's previous launch, looks up the place and waits until the new Studio process appears. That can take a minute, and the button sat on "Restarting…" all that time with the closed window still listed. The request now answers once the window is closed and the reopen has started. Refusals that come quickly (signed out, cooldown) still answer the click. Devices shows a "Restarting…" row until the new window connects, or one line on why it didn't.
 * Same for everyone: how long a click waits, not a preference.
 * v2: none: v2's dashboard had no window buttons
 * Learned from: the user, 2026-12-06 20:37Z: "I just restarted a window on Second PC and it didn't disappear"
 * Applies to: POST /api/studio-action (restart), GET /api/devices-map (restarting)
 */
export const STUDIO_USER_RESTART_ANSWER_MS = 3000;

/**
 * How long Devices keeps a "Didn't reopen" row for a restart whose window never came back (ms).
 *
 * Why: A reopen that fails after the click has been answered (it never connected, or it was refused late) has nowhere else to say why. The row shows the reason long enough to be seen, then goes; Activity keeps the line.
 * Same for everyone: display timing, not a preference.
 * v2: none
 * Learned from: the user, 2026-12-06 (STUDIO_USER_RESTART_ANSWER_MS)
 * Applies to: GET /api/devices-map (restarting)
 */
export const STUDIO_USER_RESTART_SHOW_FAILED_MS = 600_000;

/**
 * A user's restart is done once the machine's Studio list shows a new window (first listed after the click, not a
 * test copy, not the closed one) on the same place or file: its name carries the place id, or is the place's name, or
 * is the file's name. Its "Restarting…" or "Didn't reopen" row goes at that list, whether or not the launch matched
 * that window itself.
 *
 * Why: the row cleared only when the launch's own record connected (launcher.openedAs). A launch that could not tell
 *   the new window was its own (a Windows PC can list a window by its place's name alone, and the place read can
 *   fail while the window loads) gave up after STUDIO_LAUNCH_CONNECT_TIMEOUT_MS, and a failed row ignored the window
 *   connecting after that: up to about 13 minutes of "Restarting" for a window already open.
 * Learned from: 2026-12-08 (UX, a restart on a second PC)
 * Applies to: GET /api/devices-map (restarting)
 */
export const STUDIO_USER_RESTART_CLEARS_ON_LIST = true;

/**
 * What the dashboard's window buttons (Save, Restart, Stop) say back, and what Activity records as the user's.
 *
 * Why: these are the user's own clicks on a Studio window or test copy (userActions.js), so the answer names the window and says plainly what happened or why not; {name} is the window, {error} the reason.
 * Same for everyone: wording, not a preference.
 * v2: none: v2's dashboard had no window buttons
 * Learned from: the user, 2026-12-04: "give me buttons on studio windows and playtest copies to stop, publish, save, and relaunch"
 * Applies to: POST /api/studio-action
 */
export const STUDIO_USER_ACTION_TEXTS = Object.freeze({
  // A button clicked on a window that had just closed (its machine no longer lists it).
  windowClosed: 'That window has already closed',
  saved: 'Saved {name}',
  saveNeedsUser: 'Could not save {name}: Studio is waiting for someone at that machine (a dialog is open)',
  saveBusy: 'Could not save {name}: Studio is busy, try again in a moment',
  saveFailed: 'Could not save {name}: {error}',
  // Save and Publish need Edit mode: the dashboard asks, then sends stop_playtest.
  playing: 'A playtest is running in {name}',
  stopPlayFailed: 'Could not stop the playtest in {name}: {error}',
  stopped: 'Stopped {name}',
  stopFailed: 'Could not stop {name}: {error}',
  restarted: 'Restarting {name}',
  // Truly unknown: not how it was opened, its listed name, nor the place it reported. One plain line on what to do instead.
  restartUnknownPlace: 'Could not restart {name}: the gateway does not know which place or file it has open. Close it in Studio and open it again there.',
  // The Restart button's one-line reason when it can't be used (GET /api/studio-action/check).
  restartOff: "The gateway doesn't know which place this window has open: close it in Studio and open it again there",
  // STUDIO_USER_RESTART_START_PAGE: the place was unknown, so Studio reopens with no place.
  restartedStartPage: 'Closed {name}; Studio is opening on its Start Page',
  restartFailed: 'Could not restart {name}: {error}',
  reopenFailed: 'Stopped {name} but could not open it again: {error}',
  // close_studio's no_process, in the user's words: the action's own verb comes first (Could not restart/stop {name}: ...).
  noProcess: "the gateway can't tell which Studio on that machine is this window",
  published: 'Published {name}{version}',
  publishFailed: 'Could not publish {name}: {error}',
  // Roblox answered busy (STUDIO_PUBLISH_BUSY_STATUSES): calm, nothing was published, the user tries again themselves.
  publishBusy: 'Roblox was busy, so nothing was published. Try again in a few minutes.',
  // The button's one-line reasons when Publish can't be used (and the refusals behind them).
  publishCopy: 'A test copy is never published',
  publishFile: 'Opened from a file, not from Roblox',
  publishNoPlace: 'Not a published place',
  publishNoKey: "No key in the Keys tab's Publish slot",
  publishNeedsScope: 'The key needs universe-places Write: add it at create.roblox.com › Open Cloud › API Keys',
  publishNotThisGame: "The key's universe-places Write does not include this game: add it at create.roblox.com › Open Cloud › API Keys",
  publishKeyOff: 'The Open Cloud key is turned off or expired: turn it on at create.roblox.com › Open Cloud › API Keys',
  publishNotSetUp: 'Publishing is not set up on this gateway',
});

/**
 * Open Cloud Place Publishing: where a place file becomes the place's live version.
 *
 * Why: Studio has no publish tool and the plugin can't publish, so the window panel's Publish posts the saved place here (versionType=Published updates the live game).
 * v2: none: v2 could not publish
 * Platform fact (Studio, Roblox or the OS).
 * Learned from: the user, 2026-12-05: "yes, build it" (Publish on the window panel)
 * Applies to: POST /api/studio-action (publish)
 */
export const STUDIO_PUBLISH_URL = 'https://apis.roblox.com/universes/v1/{universeId}/places/{placeId}/versions?versionType=Published';

/**
 * Open Cloud key introspection: what an API key may do.
 *
 * Why: Publish is disabled, with the reason, when the active account's key lacks universe-places Write, instead of failing after the save and download.
 * v2: none: v2 could not publish
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: GET /api/studio-action/check, POST /api/studio-action (publish)
 */
export const STUDIO_PUBLISH_KEY_CHECK_URL = 'https://apis.roblox.com/api-keys/v1/introspect';

/**
 * The key permission publishing needs.
 *
 * Why: Open Cloud Place Publishing accepts only keys with the universe-places API system's Write operation.
 * v2: none: v2 could not publish
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: GET /api/studio-action/check
 */
export const STUDIO_PUBLISH_SCOPE = Object.freeze({ name: 'universe-places', operation: 'write' });

/**
 * Longest wait for each Open Cloud call while publishing (ms).
 *
 * Why: A place file can be tens of MB; two minutes covers the upload on a slow line without leaving the button spinning forever.
 * v2: none: v2 could not publish
 * Applies to: POST /api/studio-action (publish)
 */
export const STUDIO_PUBLISH_TIMEOUT_MS = 120_000;

/**
 * Longest Roblox error detail kept in a publish failure (characters).
 *
 * Why: Enough of Roblox's answer to say what went wrong, without pasting an HTML page into the panel.
 * v2: none: v2 could not publish
 * Applies to: POST /api/studio-action (publish)
 */
export const STUDIO_PUBLISH_ERROR_CHARS = 200;

/**
 * Place Publishing answers that mean Roblox was busy, not that something is wrong: 409 (Roblox's "Save failed. Server is busy and unable to process your upload request. Please try again in a couple minutes."), 429 (too many requests) and 503 (unavailable).
 *
 * Why: the user, 2026-12-05, after a 409 on Jungle Base (a Team Create place, seconds after its Studio save): the panel said it in red with "HTTP 409"; a busy Roblox is not a failure they must act on, so it reads calmly ("Roblox was busy, so nothing was published"), with Try again; Roblox's own words are in Activity, never shown. Never retried automatically: a publish is public.
 * v2: none: v2 could not publish
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: POST /api/studio-action (publish), the window panel
 */
export const STUDIO_PUBLISH_BUSY_STATUSES = Object.freeze([409, 429, 503]);

/**
 * Studio's machine-wide settings file, on Windows and on a Mac. Every Studio on the machine reads it as it starts and
 * keeps what it read; a Studio writes it at once when one of its settings changes, settings().Network's among them.
 *
 * Why: run_playtest's network emulation sets IncomingReplicationLag in one copy, which writes it here: a Studio started
 *   meanwhile (another copy, a multi-client test's server and players, the user's own) would start with it. The
 *   gateway puts the file's value back itself (measured on a PC 2026-12-10: the file changed the moment the copy set it;
 *   a copy launched then started with it; a running Studio kept its own value when another changed it).
 * Learned from: 2026-12-10
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: run_playtest's network option
 */
export const STUDIO_HOST_GLOBAL_SETTINGS_FILES = Object.freeze(['%LOCALAPPDATA%\\Roblox\\GlobalSettings_13.xml', '~/Library/Roblox/GlobalSettings_13.xml']);

/**
 * The one network emulation setting Studio has: settings().Network.IncomingReplicationLag, seconds of delay added to
 * everything a Studio receives, from 0 to 10 (Studio clamps anything else). Its line in the settings file is
 * <double name="IncomingReplicationLag">seconds</double>.
 *
 * Why: NetworkSettings has no packet loss, jitter or bandwidth setting, and no other settings branch has one
 *   (ReflectionService scan, 2026-12-10). In Play it applies at once and all the time: 0.3 s measured 0.31-0.36 s and
 *   1 s measured 1.03-1.04 s from a server change to the client; set back to 0 mid-Play, 0.01-0.05 s.
 * Learned from: 2026-12-10
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: run_playtest's network option
 */
export const STUDIO_HOST_REPLICATION_LAG_SETTING = 'IncomingReplicationLag';
