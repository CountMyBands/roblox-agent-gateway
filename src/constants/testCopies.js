// @ts-check
// Fixed values for testCopies: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/testCopies.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

// ---------------------------------------------------------------- making the copy

/**
 * Save time limit (ms) for a save the window panel asks for (Save, and the save before Publish), and the pre-copy save's
 * limit when its setting testCopies.hubSaveTimeoutSeconds can't be read.
 *
 * Why: A big Team Create save can take minutes; cutting it off marks the Studio as unresponsive mid-save.
 * v2: server.js:74
 * Learned from: server.js HUB_SAVE_TIMEOUT (uncommitted); the pre-copy save's limit became the setting testCopies.hubSaveTimeoutSeconds (Gateway 10x plan B2, 2026-12-12)
 * Applies to: the window panel's Save and Publish; open_test_copy, run_playtest (fallback only)
 * Was the fixed rule testCopies.hubSaveTimeoutMs.
 */
export const TEST_COPIES_HUB_SAVE_TIMEOUT_MS = 300_000;

/**
 * Before the pre-copy save asks a Studio to save (TEST_COPIES_SAVE_HUB_STUDIOS_FIRST), it asks it for its state
 * (get_studio_state, within the quick check timeout health.probeTimeoutMs). A Studio that gives no answer is not saved
 * (its window reads 'NotAnswering', with the reason): the copy goes on as after a failed save, and its answer warns.
 *
 * Why: 44 of 226 fresh copy opens had a failed hub save, each taking about 2 minutes to fail (138 s median open vs 28 s):
 *   the saved Studio was not answering (its execute_luau failed too), and its save waited out the save timeout every time.
 * Learned from: Gateway 10x plan B2 (astra-facts.md, playtest-runs.json 2026-12-11)
 * Applies to: open_test_copy, run_playtest
 */
export const TEST_COPIES_HUB_SAVE_PROBE_FIRST = true;

/**
 * Download route.
 *
 * Why: The Open Cloud key is tried first; the .ROBLOSECURITY cookie is the fallback when the key cannot download places.
 * v2: lib/test-copies.js:147-162
 * Applies to: open_test_copy, run_playtest
 * Agents are told: TEST_COPIES_DOWNLOAD_VIA_TEXT.
 * Was the fixed rule testCopies.download.via.
 */
export const TEST_COPIES_DOWNLOAD_VIA = 'keyThenCookie';

/**
 * What agents are told when no TEST_COPIES_DOWNLOAD_VIA route (nor a TEST_COPIES_DOWNLOAD_FALLBACK_KEYS key) could download the place; {placeholders} are filled in at runtime ({tried}: each route's error, or TEST_COPIES_DOWNLOAD_NOTHING_TEXT).
 * Was the agentText of the fixed rule testCopies.download.via.
 * v2: lib/test-copies.js:162
 */
export const TEST_COPIES_DOWNLOAD_VIA_TEXT = "Could not download place {placeId}{tried}. Downloading a place needs an Open Cloud key with the Legacy Assets 'manage' permission (legacy-asset:manage), in the Keys tab's Place downloads slot (or any key with that permission), or a .ROBLOSECURITY cookie. Or pass place_file: a .rbxl saved on the hub PC.";

/** {tried} in TEST_COPIES_DOWNLOAD_VIA_TEXT when there was nothing to try at all. */
export const TEST_COPIES_DOWNLOAD_NOTHING_TEXT = ' (no key in the Place downloads slot, no cookie, and no other key with legacy-asset:manage)';

/**
 * Whenever the Place downloads slot can't download a place, for any reason (empty, its key held or moderated, Roblox refused it or it
 * failed), the download (a test copy's snapshot, Publish's read of the latest version) is tried with each other key whose last check
 * grants TEST_COPIES_DOWNLOAD_SCOPE and is not held, after the slot's key and the cookie. Download only: no slot moves, and Publish and
 * every upload stay on their own slots, never a fallback.
 *
 * Why: the account that downloads places was banned for 3 days on 2026-12-05 23:11Z and every Jungle Base test copy failed with
 * "User is moderated"; a second account's key reads the same group places. Then (2026-12-06) an empty slot failed every test copy with "the
 * active account has neither an Open Cloud key nor a cookie" though a key that could read the place sat in another slot (the user: "any reason").
 * Learned from: 2026-12-05, an account's ban (orchestrator, urgent); 2026-12-06, the empty-slot outage
 * Applies to: open_test_copy, run_playtest, the window panel's Publish download
 */
export const TEST_COPIES_DOWNLOAD_FALLBACK_KEYS = true;

/** The Open Cloud permission a key needs to download a place (TEST_COPIES_DOWNLOAD_FALLBACK_KEYS): [scope, operation]. */
export const TEST_COPIES_DOWNLOAD_SCOPE = Object.freeze(['legacy-asset', 'manage']);

/**
 * What agents are told when a place cannot be downloaded because Roblox moderated the download account (KEYS_HOLD_MODERATED) and no
 * fallback key could download it either; {placeId}, {label} (the held key) and {tried} are filled in at runtime. Said at once, with no
 * retry: retrying cannot help until the hold is cleared.
 */
export const TEST_COPIES_DOWNLOAD_MODERATED_TEXT = "Could not download place {placeId}: the download account is moderated (Roblox refuses the key '{label}' with 'User is moderated'){tried}. Do not retry: no test copy of this place can be made until the hold on that key is cleared in Keys, or a key that can read the place is added. Or pass place_file: a .rbxl saved on the hub PC.";

/**
 * What agents are told when the Place downloads key is on hold by hand (KEYS_MANUAL_HOLD_TEXT) and no fallback key could download the
 * place either; {placeId}, {label} and {tried} are filled in at runtime. Not "moderated": a person held it, Roblox did not.
 */
export const TEST_COPIES_DOWNLOAD_HELD_TEXT = "Could not download place {placeId}: the Place downloads key '{label}' is on hold in Keys{tried}. Do not retry: no test copy of this place can be made until that hold is cleared in Keys (Clear hold), or a key that can read the place is added. Or pass place_file: a .rbxl saved on the hub PC.";

/**
 * Place download time limit (ms).
 *
 * Why: A large place over a slow link takes a while, but a hung download must end.
 * v2: lib/test-copies.js:49,131
 * Applies to: open_test_copy, run_playtest
 * Was the fixed rule testCopies.download.timeoutMs.
 */
export const TEST_COPIES_DOWNLOAD_TIMEOUT_MS = 300_000;

/**
 * Smallest believable download (bytes).
 *
 * Why: A near-empty answer from Roblox is an error page, not a place.
 * v2: lib/test-copies.js:155
 * Applies to: open_test_copy, run_playtest
 * Was the fixed rule testCopies.download.minBytes.
 */
export const TEST_COPIES_DOWNLOAD_MIN_BYTES = 16;

/**
 * One download per place at a time.
 *
 * Why: Copies started together share one download instead of fetching the same place several times.
 * v2: lib/test-copies.js:123,171-183
 * Applies to: open_test_copy, run_playtest
 * Was the fixed rule testCopies.download.shareConcurrent.
 */
export const TEST_COPIES_DOWNLOAD_SHARE_CONCURRENT = true;

/**
 * Take the place from the project.
 *
 * Why: When a Rojo project names exactly one servePlaceIds entry, that is the place to copy; otherwise the agent must say which.
 * v2: lib/test-copies.js:228-235,282-285
 * Applies to: open_test_copy
 * Agents are told: TEST_COPIES_PLACE_ID_FROM_PROJECT_TEXT.
 * Was the fixed rule testCopies.placeIdFromProject.
 */
export const TEST_COPIES_PLACE_ID_FROM_PROJECT = true;

/**
 * What agents are told when TEST_COPIES_PLACE_ID_FROM_PROJECT acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule testCopies.placeIdFromProject.
 */
export const TEST_COPIES_PLACE_ID_FROM_PROJECT_TEXT = 'Which place? {project} has no single servePlaceIds entry to take it from; pass place_id (the published place) or place_file (a .rbxl on the hub PC).';

/**
 * A test copy is built only from one of its project's own places (servePlaceIds), never another game's.
 *
 * Why: A copy is named and tested as its project, so one built from another place would test the wrong game under the
 * right name. On 2026-12-05 the user saw a copy they took for Jungle Base's showing "its too soon for that"; it was a Hollow
 * Game copy, rightly built from Hollow Game's own place (whose title that is), but nothing stopped an
 * agent's place_id from naming another game. A project with no servePlaceIds can't be judged and is allowed. A
 * place_file is judged by its name (TEST_COPIES_PLACE_FILE_MATCHES_PROJECT), since a place file holds no place id.
 * Learned from: orchestrator, 2026-12-05 (Devices health: "Copies are always built from the project's own place")
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: open_test_copy, run_playtest
 * Agents are told: TEST_COPIES_ONLY_PROJECT_PLACES_TEXT.
 */
export const TEST_COPIES_ONLY_PROJECT_PLACES = true;

/**
 * A test copy an agent used and closed without a playtest (no Play started in it, no run_playtest) is written to Activity, so the user can see a copy opened for the wrong job. Nothing is refused.
 *
 * Why: Test copies are for playtests; a place only looked at, read, captured or exported belongs in an open_place window. On 2026-12-06 a Mac copy "Pyramid reference captures" showed under Chrono Game and the user said it should not have been a test copy.
 * Learned from: 2026-12-06 (the user: "that shouldn't have been opened as a test copy")
 * Applies to: open_test_copy, close_studio, the idle sweep
 * Agents are told: TEST_COPIES_UNPLAYED_TEXT.
 */
export const TEST_COPIES_FLAG_UNPLAYED = true;

/**
 * What Activity says when TEST_COPIES_FLAG_UNPLAYED acts; {placeholders} are filled in at runtime.
 */
export const TEST_COPIES_UNPLAYED_TEXT = 'Test copy {name} was used without a playtest (no Play, no run_playtest). Test copies are for playtests; to view, read, capture or export a place, agents use open_place.';

/**
 * A copy open_test_copy makes from a place_file that is not one of its project's own places (not in the project's
 * folder, and its name says neither the project nor a place it serves, and says something: see
 * TEST_COPIES_REFERENCE_PLAIN_WORDS) is a reference copy: it is named after the file
 * ("Pt 2 Build the Pyramid (reference copy)"), shows under Studio windows on Devices with no project, and is left out
 * of the Devices card's test-copy count. It still counts against testCopies.maxPerMachine (the machine's real Studio
 * load), and agents may Play in it like any copy.
 *
 * Why: On 2026-12-06 an agent opened "Pt 2 Build the Pyramid.rbxl" with open_test_copy under Chrono Game to take
 * captures in Play; Devices showed it as a Chrono Game test copy. The user: "that's just a place on my computer that you
 * can just open. It's not technically a test copy, it's just a reference copy, so it could go into Studio Windows."
 * Learned from: the user, 2026-12-06 (via the orchestrator)
 * Applies to: open_test_copy, list_roblox_studios, the Devices map
 */
export const TEST_COPIES_REFERENCE_COPIES = true;

/**
 * Words that say nothing about which place a file is ("Saved 20261205.rbxl", "place backup.rbxl"). A place_file named
 * only with these, numbers and one- or two-letter words is taken as the project's own place, never a reference copy (TEST_COPIES_REFERENCE_COPIES).
 *
 * Why: When a download fails, agents are told to pass place_file (TEST_COPIES_DOWNLOAD_VIA_TEXT), and they save the
 * project's own place under a plain name; that copy is a real test copy and must stay in the test-copy count.
 * Learned from: 2026-12-06, building TEST_COPIES_REFERENCE_COPIES
 * Applies to: open_test_copy, run_playtest
 */
export const TEST_COPIES_REFERENCE_PLAIN_WORDS = Object.freeze(['place', 'places', 'saved', 'save', 'copy', 'backup', 'test', 'tests', 'testing', 'playtest', 'download', 'downloaded', 'snapshot', 'latest', 'current', 'temp', 'tmp', 'game', 'old', 'new', 'final', 'local', 'main', 'build', 'rbxl', 'rbxlx', 'the', 'and', 'for', 'my', 'of']);

/** What list_roblox_studios calls a reference copy (TEST_COPIES_REFERENCE_COPIES): its place file's name, then "(reference copy)". */
export const TEST_COPIES_REFERENCE_AGENT_NAME = '{name} (reference copy)';

/**
 * What agents are told when TEST_COPIES_ONLY_PROJECT_PLACES refuses; {placeholders} are filled in at runtime.
 */
export const TEST_COPIES_ONLY_PROJECT_PLACES_TEXT = "Place {placeId} is not {project}'s: its project serves only {served}. Leave place_id out to copy {project}'s own place, or name the project whose place it is.";

/**
 * place_file must be a place file on the hub.
 *
 * Why: A copy from disk is read from the hub only, and only from a .rbxl or .rbxlx file.
 * v2: lib/test-copies.js:277-280
 * Applies to: open_test_copy
 * Was the fixed rule testCopies.placeFile.hubOnly.
 */
export const TEST_COPIES_PLACE_FILE_HUB_ONLY = true;

/**
 * Built copies kept on the hub.
 *
 * Why: Older copy files on the hub are deleted so they do not pile up.
 * v2: lib/test-copies.js:35,196-203 (testCopies.keep)
 * Applies to: open_test_copy, run_playtest
 * Was the fixed rule testCopies.keepOnHub.
 */
export const TEST_COPIES_KEEP_ON_HUB = 10;

/**
 * Repo state check time limit (ms).
 *
 * Why: Each copy reports the repo commit it was made next to; a slow git must not hold the copy up.
 * v2: lib/test-copies.js:186-194
 * Applies to: open_test_copy
 * Was the fixed rule testCopies.gitStateTimeoutMs.
 */
export const TEST_COPIES_GIT_STATE_TIMEOUT_MS = 15_000;

// ---------------------------------------------------------------- delivering it

/**
 * Give up on a stalled delivery after (ms).
 *
 * Why: A delivery that makes no progress fails fast instead of hanging the call.
 * v2: lib/place-hosts.js:213,227-229
 * Learned from: 4ee1ceb
 * Applies to: open_test_copy, run_playtest
 * Was the fixed rule testCopies.deliver.stallMs.
 */
export const TEST_COPIES_DELIVER_STALL_MS = 30_000;

/**
 * Copy folder on Windows machines.
 *
 * Why: Where delivered copies land on a Windows machine.
 * v2: lib/place-hosts.js:49
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: open_test_copy, run_playtest
 * Was the fixed rule testCopies.machineFolder.windows.
 */
export const TEST_COPIES_MACHINE_FOLDER_WINDOWS = '%LOCALAPPDATA%\\RAG\\places';

/**
 * Copy folder on Macs.
 *
 * Why: Where delivered copies land on a Mac; the Mac focus guard watches only Studios opened on a file in this folder, so the user's own Studios are left alone.
 * v2: lib/place-hosts.js:50; recorder/mac-control.swift:74,103-112 (was also focusGuard.testCopyMatch)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: open_test_copy, run_playtest
 * Was the fixed rule testCopies.machineFolder.mac.
 */
export const TEST_COPIES_MACHINE_FOLDER_MAC = '~/.rag/places';

/**
 * Clear the copy folder of files older than (days).
 *
 * Why: Copies left behind by crashes are deleted on each delivery so they don't fill the machine's disk.
 * A copy built with open: false (delivered, never opened) keeps its record on the hub as long as its file may still be on the machine:
 * open_place on its file opens it as that test copy, with its purpose, and its record leaves with the file. It is never listed as a test
 * copy nor counted on the machine card ("N of M") until it is opened (copies.list({built: true}) still finds it). No shorter window
 * (the user, 2026-12-08).
 * v2: lib/place-hosts.js:51,331,458
 * Applies to: open_test_copy, run_playtest
 * Was the fixed rule testCopies.machineFolder.purgeDays.
 */
export const TEST_COPIES_MACHINE_FOLDER_PURGE_DAYS = 3;

/**
 * Raise "test copies aren't connecting" after this many copies in a row on a machine failed to connect.
 *
 * Why: One failed copy is noise; two in a row (never listed in MCP, on the Start Page, on the login dialog) mean
 * something on that machine stops every copy, and only a person can fix most causes. The alert names the likely cause
 * and clears on the next copy that connects.
 * Learned from: 2026-12-05 (Mac copies failed for 30 minutes after Studio signed into an account with its MCP server off; nothing told the user)
 * Applies to: open_test_copy, run_playtest, Devices, the topbar alert
 * Agents are told: TEST_COPIES_NOT_CONNECTING_AFTER_TEXT.
 */
export const TEST_COPIES_NOT_CONNECTING_AFTER = 2;

/**
 * The alert's sentence when TEST_COPIES_NOT_CONNECTING_AFTER acts; {placeholders} are filled in at runtime.
 */
export const TEST_COPIES_NOT_CONNECTING_AFTER_TEXT = "{machine}: test copies aren't connecting";

// ---------------------------------------------------------------- what a copy is

/**
 * Copy file name.
 *
 * Why: Copies get distinct, dated names the sweeps can recognise; two made in the same second get a counter. The ending is v3's own (TEST_COPIES_FILE_ENDING), so v3 never takes v2's copies for its own.
 * v2: lib/test-copies.js:87-88,213-218 (v2 names them <slug>-[n-]<yyyymmdd>-<hhmmss>.rbxl)
 * Learned from: 8185413; 2026-12-04 parity gate P2
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: open_test_copy, run_playtest
 * Was the fixed rule testCopies.fileName.
 * Doc-only: the name is built in features/testCopies/copies.js (build) from TEST_COPIES_FILE_SLUG_MAX_CHARS and TEST_COPIES_FILE_ENDING; TEST_COPIES_RECOGNISE_PATTERN recognises it.
 */
export const TEST_COPIES_FILE_NAME = '<project slug, 40>-[n-]<yyyymmdd>-<hhmmss>.v3.rbxl';

/**
 * How a v3 copy's file name ends.
 *
 * Why: v2 and v3 put copies in the same folders (~/.rag/places on a Mac, RAG\places under %LOCALAPPDATA% on Windows), and v2 names its copies <slug>-<yyyymmdd>-<hhmmss>.rbxl, its slug only a-z, 0-9 and '-'. The '.v3' before the extension has a dot v2's names never have, so v3's sweeps never close or delete a v2 copy (such as ~/.rag/places/jungle-base-20261203-041302.rbxl), and v2's own pattern never matches a v3 copy either. A copy of an .rbxlx place ends .v3.rbxlx.
 * v2: none: new in v3 (v2: lib/test-copies.js:215 names a copy <slug>-<stamp>.rbxl)
 * Learned from: 2026-12-04 parity gate P2 (v3's sweep matched v2's Mac copies)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: open_test_copy, run_playtest, close_studio
 */
export const TEST_COPIES_FILE_ENDING = '.v3.rbxl';

/**
 * What counts as a test copy.
 *
 * Why: Only windows whose file matches this may be closed by the sweeps and have their file deleted, never a place the user opened, and never v2's copies: the name must end in TEST_COPIES_FILE_ENDING, which v2 never writes. Copies of an XML place (.v3.rbxlx) count too, so the sweeps close and delete them like any other copy (they were left behind before, the user, 2026-12-08). close_studio closes every process showing one such file.
 * v2: lib/place-hosts.js:55 (isTestCopyFile; v2's pattern ends -<hhmmss>.rbxl, v3's -<hhmmss>.v3.rbxl)
 * Learned from: 8b1bb59; 2026-12-04 parity gate P2; agent:af92694c, 2026-12-05 (one copy shown by several processes)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: open_test_copy, run_playtest, close_studio, the dashboard's Close
 * Was the fixed rule testCopies.recognisePattern.
 */
export const TEST_COPIES_RECOGNISE_PATTERN = '[\\\\/](?:RAG[\\\\/]places|\\.rag[\\\\/]places|places[\\\\/]copies)[\\\\/][a-z0-9-]+-\\d{8}-\\d{6}\\.v3\\.rbxlx?$';

/**
 * Next step given with a new copy.
 *
 * Why: Tells the agent how to use the copy and what does not work in a local file.
 * v2: lib/test-copies.js:333-337
 * Applies to: open_test_copy
 * Was the fixed rule testCopies.nextStepText.
 */
export const TEST_COPIES_NEXT_STEP_TEXT = 'This Studio is yours: playtest in {target} (wait_for_playtest with that target_studio_id, then start_stop_play), and call close_studio with it as soon as you are done. It is a local file (PlaceId 0), so DataStores, teleports and uploads do not work there.';

/**
 * Test copy name length.
 *
 * Why: A copy is named after its purpose (the agent's label, else the call's intent) on the Devices map and in Activity, so the name stays one short line.
 * v2: none: new in v3 (v2 copies had no purpose; queue labels are cut at 120, lib/playtest-queue.js:299)
 * Learned from: 2026-12-04, the user: test copies named by purpose
 * Applies to: open_test_copy, run_playtest, Devices, Activity
 * Was the fixed rule testCopies.purposeMaxChars.
 */
export const TEST_COPIES_PURPOSE_MAX_CHARS = 80;

/**
 * What list_roblox_studios calls a test copy: its game from the copy's record, then "(test copy)", then ": <purpose>" when the purpose fits TEST_COPIES_AGENT_NAME_PURPOSE_MAX_CHARS. Never the copy's .rbxl file name.
 *
 * Why: the user's naming rule, no file names anywhere: a copy opens from a .rbxl, so Studio reports no place id and the file name ("jungle-base-20261205-165336.v3.rbxl") was its name.
 * v2: none (v2 listed the file name)
 * Learned from: 2026-12-05, the orchestrator after the 3.0.99 deploy (Q2 = A)
 * Applies to: list_roblox_studios
 */
export const TEST_COPIES_AGENT_NAME = '{game} (test copy)';

/** The longest purpose list_roblox_studios adds to a test copy's name (TEST_COPIES_AGENT_NAME); a longer one is left out, not cut. */
export const TEST_COPIES_AGENT_NAME_PURPOSE_MAX_CHARS = 40;

// ---------------------------------------------------------------- closing copies

/**
 * Every call counts as use.
 *
 * Why: Any tool call on a copy, before and after it runs, restarts its idle clock.
 * v2: server.js:3028,3038
 * Applies to: open_test_copy, run_playtest
 * Was the fixed rule testCopies.touchOnEveryCall.
 * Doc-only: the router touches the copy before and after every call that names it, always (src/core/router.js #run, hooks.touch; gateway.js wires it to testCopies.copies.touch).
 */
export const TEST_COPIES_TOUCH_ON_EVERY_CALL = true;

/**
 * Close a copy Studio lost for (min).
 *
 * Why: A copy window that never connected, or lost its connection, is closed once it has been unlisted this long.
 * v2: lib/test-copies.js:43,452-479
 * Learned from: 63ff388
 * Applies to: open_test_copy, run_playtest
 * Was the fixed rule testCopies.strayCloseMinutes.
 */
export const TEST_COPIES_STRAY_CLOSE_MINUTES = 2;

/**
 * A test copy whose window leaves its machine's Studio list is let go only once its Studio process is gone: the
 * machine's process list is read first. One still running stays the gateway's copy (listed, counted, closed like any
 * copy) until its window lists again, or the stray sweep closes it (TEST_COPIES_STRAY_CLOSE_MINUTES) if it never does;
 * one whose machine cannot list its processes now is kept and asked again at the next sweep. false: let go at once,
 * as before.
 *
 * Why: on 2026-12-11 at 15:23Z a playtest machine's Studio link restarted mid-run; the copy's window was missing from
 *   the first list after it, so the gateway let it go while its Studio ran on and the run kept using it. Untracked, it
 *   showed as no copy, was counted only as an unknown process, and nothing but the run's own warm timer closed it.
 * Applies to: open_test_copy, run_playtest
 * Learned from: the user, 2026-12-11 ("why theres a test copy open on edu and its not showing the gateway")
 */
export const TEST_COPIES_KEEP_RUNNING_UNLISTED = true;

/**
 * A test-copy Studio process the gateway has no copy for (one it closed that would not exit, or a stray it could not
 * close) takes a place under testCopies.maxPerMachine in run_playtest's slots too, as last listed (a pick or the stray
 * sweep), not only when a copy is picked.
 *
 * Why: two EDU copies quarantined at 00:11Z on 2026-12-10 survived Stop-Process; the test copies counted EDU 2 of 2
 * full while run_playtest still gave it its 2 slots, so a run waited for room there with no end and every launch on
 * every machine waited behind it for 2.5 h.
 * Applies to: run_playtest, open_test_copy
 */
export const TEST_COPIES_COUNT_UNTRACKED_PROCESSES = true;

/**
 * Never take a window younger than (min).
 *
 * Why: A window still starting up is never mistaken for a lost one.
 * v2: lib/test-copies.js:44,468 (orphanMinAgeMinutes)
 * Learned from: 63ff388
 * Applies to: open_test_copy, run_playtest
 * Was the fixed rule testCopies.strayMinAgeMinutes.
 */
export const TEST_COPIES_STRAY_MIN_AGE_MINUTES = 4;

/**
 * Close a copy unresponsive for (min).
 *
 * Why: A copy that stopped answering, with no playtest or call in it, is closed so it stops holding a slot (0 never).
 * v2: lib/test-copies.js:47,430-439
 * Learned from: 63ff388
 * Applies to: open_test_copy, run_playtest
 * Was the fixed rule testCopies.unresponsiveCloseMinutes.
 */
export const TEST_COPIES_UNRESPONSIVE_CLOSE_MINUTES = 5;

/**
 * Check copies every (ms).
 *
 * Why: How often idle, lost and unresponsive copies are looked for.
 * v2: server.js:2928
 * Learned from: e95f30d
 * Applies to: open_test_copy, run_playtest
 * Was the fixed rule testCopies.sweepMs.
 */
export const TEST_COPIES_SWEEP_MS = 60_000;

/**
 * Look for lost copies every Nth check.
 *
 * Why: Listing every Studio process on each machine is heavier, so it runs on every second check.
 * v2: server.js:2912
 * Learned from: 63ff388
 * Applies to: open_test_copy, run_playtest
 * Was the fixed rule testCopies.straySweepEvery.
 */
export const TEST_COPIES_STRAY_SWEEP_EVERY = 2;

/**
 * First check after start (ms).
 *
 * Why: Copies left by a gateway that restarted are found soon after start.
 * v2: server.js:2930
 * Applies to: open_test_copy, run_playtest
 * Was the fixed rule testCopies.firstSweepMs.
 */
export const TEST_COPIES_FIRST_SWEEP_MS = 30_000;

/**
 * Never close a copy in use.
 *
 * Why: A copy with a playtest held or a call running is never closed, whatever its timers say.
 * v2: server.js:2920 (isActive); lib/test-copies.js:434,445
 * Learned from: 63ff388
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: open_test_copy, run_playtest
 * Was the fixed rule testCopies.neverCloseActive.
 */
export const TEST_COPIES_NEVER_CLOSE_ACTIVE = true;

/**
 * Only judge machines that answered.
 *
 * Why: A machine whose Studio list failed would make every copy there look lost, so it is skipped.
 * v2: server.js:2913-2918 (listedMachines); lib/test-copies.js:454-455
 * Learned from: 63ff388
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: open_test_copy, run_playtest
 * Was the fixed rule testCopies.sweepOnlyListedMachines.
 */
export const TEST_COPIES_SWEEP_ONLY_LISTED_MACHINES = true;

/**
 * Leave windows still opening alone.
 *
 * Why: A copy the launcher is still watching is never taken as lost.
 * v2: lib/test-copies.js:463
 * Learned from: 63ff388
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: open_test_copy, run_playtest
 * Was the fixed rule testCopies.spareStartingWindows.
 */
export const TEST_COPIES_SPARE_STARTING_WINDOWS = true;

/**
 * Close only the exact copy process.
 *
 * Why: The recorded process must still hold the same file, so a reused process id is never killed.
 * v2: lib/test-copies.js:382
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: open_test_copy, run_playtest, close_studio
 * Was the fixed rule testCopies.closeMatchesPidAndFile.
 */
export const TEST_COPIES_CLOSE_MATCHES_PID_AND_FILE = true;

/**
 * Delete the copy file when it closes.
 *
 * Why: A closed copy's file and its .lock are removed so nothing is left behind.
 * v2: lib/place-hosts.js:400-402,467; lib/test-copies.js:387
 * Learned from: e95f30d
 * Applies to: open_test_copy, run_playtest, close_studio
 * Was the fixed rule testCopies.deleteOnClose.
 */
export const TEST_COPIES_DELETE_ON_CLOSE = true;

/**
 * Close copies whose launch never connected.
 *
 * Why: A copy window that never connected is killed and its file deleted so it does not sit on a login or error dialog.
 * v2: lib/place-launcher.js:220-236,255-256
 * Learned from: 63ff388
 * Applies to: open_test_copy, open_place
 * Was the fixed rule testCopies.closeAbandoned.
 */
export const TEST_COPIES_CLOSE_ABANDONED = true;

// ---------------------------------------------------------------- naming and downloading (v3 features/testCopies)

/**
 * Longest project slug at the front of a copy's file name (characters).
 *
 * Why: Keeps copy file names short on every OS while still saying which game they are.
 * v2: lib/test-copies.js:87 (slug ... .slice(0, 40))
 * Applies to: open_test_copy, run_playtest
 */
export const TEST_COPIES_FILE_SLUG_MAX_CHARS = 40;

/**
 * How long a copy's file name stays reserved after it is handed out (ms).
 *
 * Why: Two copies built in the same second must not share a file; names are stamped to the second, so a minute is plenty.
 * v2: lib/test-copies.js:125, 217-218 (naming set, 60_000)
 * Applies to: open_test_copy, run_playtest
 */
export const TEST_COPIES_NAME_RESERVE_MS = 60_000;

/**
 * Open Cloud asset delivery address for a place download.
 *
 * Why: Where Roblox hands out a place's latest saved version for an Open Cloud key with legacy-asset:manage.
 * v2: lib/test-copies.js:52 (OPEN_CLOUD_DELIVERY)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: open_test_copy, run_playtest
 */
export const TEST_COPIES_DOWNLOAD_URL_OPEN_CLOUD = 'https://apis.roblox.com/asset-delivery-api/v1/assetId/{placeId}';

/**
 * Cookie asset delivery address for a place download.
 *
 * Why: Where Roblox hands out a place's latest saved version for an account's .ROBLOSECURITY cookie.
 * v2: lib/test-copies.js:53 (COOKIE_DELIVERY)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: open_test_copy, run_playtest
 */
export const TEST_COPIES_DOWNLOAD_URL_COOKIE = 'https://assetdelivery.roblox.com/v2/assetId/{placeId}';

/**
 * Longest Roblox error detail kept in a download failure (characters).
 *
 * Why: Enough of Roblox's error body to say what went wrong, without pasting an HTML page into the agent's answer.
 * v2: lib/test-copies.js:135 (text.slice(0, 200))
 * Applies to: open_test_copy, run_playtest
 */
export const TEST_COPIES_DOWNLOAD_ERROR_CHARS = 200;

// ------------------------------------------- settings cut on 2026-12-04
// The user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * Save the hub's Studios before a copy.
 *
 * Why: A copy is downloaded from Roblox, so the hub's open Studio of that place is saved first to include the code Rojo synced into it.
 * Same for everyone: a copy without the code Rojo just synced tests the wrong thing.
 * v2: server.js:2849-2878 (saveLatest); lib/test-copies.js:291-298
 * Applies to: open_test_copy, run_playtest
 * Agents are told: TEST_COPIES_SAVE_HUB_STUDIOS_FIRST_TEXT.
 * Was the rule testCopies.saveHubStudiosFirst (a setting until 2026-12-04).
 */
export const TEST_COPIES_SAVE_HUB_STUDIOS_FIRST = true;

/**
 * What agents are told when TEST_COPIES_SAVE_HUB_STUDIOS_FIRST acts; {placeholders} are filled in at runtime.
 * Was the agentText of the rule testCopies.saveHubStudiosFirst.
 */
export const TEST_COPIES_SAVE_HUB_STUDIOS_FIRST_TEXT = 'The hub Studio could not be saved first, so this copy is the place as Roblox last saved it (an earlier save or autosave) and may not have the code synced since. Check that your change is in it before trusting a result.';

/**
 * A copy's answer warns when its project's Rojo sync is not live in a hub Studio of its place: the sync dropped, no hub
 * window is connected to the project, or none has the place open (ROJO_SYNC_STALE_COPY_TEXT). Each hub window of the
 * place is asked for its Rojo status, so a window whose plugin never reports (an old plugin) still counts when it syncs.
 *
 * Why: For an hour on 2026-12-05 every Jungle Base copy ran old code while its sync was down, and no answer said so;
 * agents trusted the results. The copy is still made (the warning is for the agent to read before trusting a result).
 * Applies to: open_test_copy, run_playtest
 * Learned from: orchestrator, 2026-12-05 ("Make stale copies loud")
 */
export const TEST_COPIES_WARN_STALE_CODE = true;

/**
 * With TEST_COPIES_WARN_STALE_CODE's warning, a copy of a published place also says which saved place it is: the time
 * the gateway first downloaded these exact bytes (a sidecar beside the hub's snapshot remembers it across downloads), so
 * "unchanged since" shows how old its code may be. The answer gains stale_source: true, and so does run_playtest's.
 * {placeId}, {since}.
 *
 * Why: another game's copies were the same saved place for hours while its sync into a second user's Studio waited for Play to end;
 *   the warning named the drop but not that every copy since was the very same file.
 * Applies to: open_test_copy, run_playtest
 * Learned from: orchestrator, 2026-12-07 (another game, sync paused after a deploy)
 */
export const TEST_COPIES_STALE_SOURCE_TEXT = 'It is built from place {placeId} as last saved on Roblox: every download since {since} has been this same file.';

/**
 * Each test copy of a project's place gets one Rojo sync of the project's files right after it opens, before the
 * answer (and so before run_playtest's units and Play): the copy has the code on disk now, not only what was saved
 * on Roblox. The copy joins the project as a guest beside its holder (core/rojoLease.js): no lease is taken, moved
 * or freed, the holder's window is never touched, and the copy is disconnected once Rojo says it synced. The plugin
 * gets the copy's source place for Rojo's place check (copyOf); the copy keeps PlaceId 0 and two-way sync is off.
 * A sync that fails leaves the copy open with TEST_COPIES_WARN_STALE_CODE's warning and stale_source, saying why.
 *
 * Why: copies were built from the place as last saved on Roblox, so while a sync was paused or down (another game: a second user's
 *   Studio in Play) every copy ran old code.
 * Applies to: open_test_copy, run_playtest
 * Learned from: the user, 2026-12-07 ("Do a one-time Rojo sync into each test copy as it opens, so copies are never stale")
 */
export const TEST_COPIES_ROJO_SYNC = true;

/**
 * TEST_COPIES_ROJO_SYNC on every copy of a served project (true), or only on one whose code may be stale
 * (TEST_COPIES_WARN_STALE_CODE warned; false).
 *
 * Why: the user wants copies never stale; a sync whose files match the copy changes nothing and takes a few seconds.
 * Applies to: TEST_COPIES_ROJO_SYNC
 */
export const TEST_COPIES_ROJO_SYNC_EVERY_COPY = true;

/**
 * How long (s) a copy's one-time sync may take: the plugin's wait for Rojo to say it synced (TEST_COPIES_ROJO_SYNC).
 *
 * Why: a big project's first sync into a fresh window takes some seconds over a tunnel; a minute covers it while
 *   a run waiting on the copy is not held long.
 * Applies to: TEST_COPIES_ROJO_SYNC
 */
export const TEST_COPIES_ROJO_SYNC_TIMEOUT_SECONDS = 60;

/**
 * The links a copy's one-time sync may use (TEST_COPIES_ROJO_SYNC): the copy on the project's host, or a tunnel through
 * its machine's app. A copy another link would need (Tailscale, the LAN) is not synced and says so.
 *
 * Why: those links move the project's advertised address for its holder too; the app's tunnel does not.
 * Applies to: TEST_COPIES_ROJO_SYNC
 */
export const TEST_COPIES_ROJO_SYNC_LINKS = Object.freeze(['thisPC', 'appTunnel']);

/**
 * A copy's sync (TEST_COPIES_ROJO_SYNC, and sync_test_copy) runs with no live Rojo connection: the plugin reads the
 * project's tree from its Rojo server once and applies Rojo's own first sync (every instance the project maps, changes
 * and removals, replacing what will not change in place), then stops: no session, no WebSocket, no Connected status
 * for the report loop to end. A copy whose plugin is older than ROJO_PLUGIN_SYNC_ONCE_AUTOMATION_VERSION gets the
 * one-time Connect as before. false: always the one-time Connect.
 *
 * Why: the one-time Connect dropped ("disconnected before it connected") when the plugin's report loop ended the
 *   session before Rojo said it synced; a sync that needs no live connection has nothing to drop.
 * Applies to: open_test_copy, run_playtest, sync_test_copy
 * Learned from: the user, 2026-12-11 ("a reliable sync into a test copy that needs no live Rojo connection")
 */
export const TEST_COPIES_ROJO_SYNC_ONCE = true;

/**
 * What a copy's answer says when its one-time sync failed (TEST_COPIES_ROJO_SYNC); {project}, {why}. It goes before
 * TEST_COPIES_WARN_STALE_CODE's warning.
 * Applies to: TEST_COPIES_ROJO_SYNC
 */
export const TEST_COPIES_ROJO_SYNC_FAILED_TEXT = 'Its one-time Rojo sync of {project} did not finish ({why}), so its code is what was last saved on Roblox and may be old; it may also be partly synced.';

/**
 * Which hub Studios the pre-copy save asks: only those the status reports idle or busy.
 *
 * Why: A save waits up to TEST_COPIES_HUB_SAVE_TIMEOUT_MS; asking a quarantined or unresponsive Studio held every open_test_copy (and run_playtest) for minutes per window and nearly always failed anyway. Those are skipped, so the copy comes from Roblox's last save and TEST_COPIES_SAVE_HUB_STUDIOS_FIRST_TEXT warns when none was saved. A window the status has not listed yet ('gone' there) was just listed by the save's own list, so it counts as idle.
 * Same for everyone: nobody wants a copy held 5 minutes on a Studio that is not answering.
 * v2: server.js:2851-2857 (saveLatest saves only Studios listed with state "ok")
 * Learned from: parity gate P22 (2026-12-04)
 * Applies to: open_test_copy, run_playtest
 */
export const TEST_COPIES_SAVE_ONLY_STATUSES = Object.freeze(['idle', 'busy']);

/**
 * Account that downloads the place.
 *
 * Why: Downloading a place needs a Roblox credential; today the active upload account's place key or cookie is used.
 * Same for everyone: the active upload account is the only credential there is to download with.
 * v2: server.js:2835-2839 (credentials)
 * Learned from: 8b1bb59
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: open_test_copy, run_playtest
 * Was the rule testCopies.download.account (a setting until 2026-12-04).
 * Doc-only: the gateway always hands the test copies the active upload account's place key and cookie (src/core/gateway.js, testCopies deps.credentials).
 */
export const TEST_COPIES_DOWNLOAD_ACCOUNT = 'activeUploadAccount';

// ---------------------------------------------------------------- room on a machine (testCopies.maxPerMachine)

/**
 * How long open_test_copy waits for room on a full machine (ms).
 *
 * Why: Agents asked for copies faster than others closed theirs, and an immediate refusal left their tests unrun. A short wait catches most closes. It is kept short because agent clients give up around two minutes, and building and launching the copy need the rest of that time. After the wait, the agent is told to call again.
 * Copies still being built, delivered or launched count against the limit. Before this, several agents could pass the check together and overshoot it (11 copies on a 24 GB Mac, swap full, 2026-12-04).
 * Learned from: 2026-12-04, Mac overloaded by test copies
 * Applies to: open_test_copy, run_playtest
 * Agents are told: TEST_COPIES_ROOM_WAIT_TEXT.
 */
export const TEST_COPIES_ROOM_WAIT_MS = 60_000;

/**
 * An open_test_copy still waiting for room after TEST_COPIES_ROOM_WAIT_MS answers a ticket ({ok: true, status: 'queued',
 * ticket, position}) instead of a refusal, and keeps its place in line: the copy is made when room frees. open_test_copy
 * { ticket } waits up to wait_seconds (default TEST_COPIES_ROOM_WAIT_MS) and answers the copy, or the ticket's progress;
 * { ticket, release: true } leaves the line. Tickets live in memory (a restart ends them). false: the old refusal.
 *
 * Why: 37 of 41 recent open_test_copy errors were this wait running out; calling again put the agent at the back of the line.
 * Learned from: Gateway 10x plan C3 (2026-12-12)
 * Applies to: open_test_copy
 * Agents are told: TEST_COPIES_TICKET_NEXT_TEXT.
 */
export const TEST_COPIES_TICKET_AFTER_ROOM_WAIT = true;

/**
 * What a ticket's answer tells the agent to do next (TEST_COPIES_TICKET_AFTER_ROOM_WAIT); {ticket}.
 */
export const TEST_COPIES_TICKET_NEXT_TEXT = 'Every playtest machine is full, so your copy waits its turn and keeps its place in line. Call open_test_copy { ticket: "{ticket}" } to wait for it (it answers the copy once it opens); { ticket, release: true } gives up the place.';

/**
 * How many uncollected tickets are kept (TEST_COPIES_TICKET_AFTER_ROOM_WAIT): past it, the oldest whose copy is made
 * are forgotten (their copies stay open until closed or swept as unused).
 *
 * Why: an agent that never comes back for its ticket must not grow the gateway's memory without bound.
 * Learned from: Gateway 10x plan C3 (2026-12-12)
 * Applies to: open_test_copy
 */
export const TEST_COPIES_TICKETS_KEPT = 50;

/** Random bytes in an open_test_copy ticket id (TEST_COPIES_TICKET_AFTER_ROOM_WAIT): an id, not a secret. */
export const TEST_COPIES_TICKET_ID_BYTES = 4;

/**
 * Re-check a full machine's open Studios every (ms) while waiting for room.
 *
 * Why: A copy closed through the gateway wakes waiters at once; this poll catches copies that crashed or were closed outside the gateway. One process list per poll is cheap.
 * Learned from: 2026-12-04, Mac overloaded by test copies
 * Applies to: open_test_copy, run_playtest
 */
export const TEST_COPIES_ROOM_POLL_MS = 5_000;

/**
 * How long picking a machine for a test copy waits for each machine's sign-in check (ms).
 *
 * Why: Picks run one at a time and check every enabled machine's sign-in. A machine whose sign-in is not known to be fine is read through its app, and one slow machine (a swap-saturated Mac) held every agent's open_test_copy for as long as its read took: 10 s per pick, measured with fakes (bug hunt N2). Past this wait the pick uses what is known so far (unknown) and the check finishes in the background; the launch still checks sign-in before it opens anything (SIGN_IN_CHECK_BEFORE_LAUNCH).
 * Learned from: 2026-12-04 bug hunt N2
 * Applies to: open_test_copy, run_playtest
 */
export const TEST_COPIES_PICK_SIGN_IN_WAIT_MS = 2_000;

/**
 * Copies waiting for room on a full machine take it in the order they asked: a newcomer queues behind anyone waiting
 * for the same room and never takes room that frees ahead of them. A copy asked for one machine waits only behind
 * those asking for that machine or for any; a full Mac never holds a copy that run_playtest sends to another machine.
 *
 * Why: every waiter looked again whenever a copy closed, so whoever looked first won; runs retried in a busy loop and
 *   about 120 run_playtest calls a day failed after the 60 s wait while others jumped ahead (2026-12-06). run_playtest
 *   now waits in this line until room frees (PLAYTESTS_SCRIPTED_WAIT_FOR_ROOM).
 * Learned from: 2026-12-06 Daily Usage: 1,400 run_playtest calls, up to 12 threads at once
 * Applies to: open_test_copy, run_playtest
 */
export const TEST_COPIES_ROOM_FIRST_COME_FIRST_SERVED = true;

/**
 * What open_test_copy is told when its TEST_COPIES_ROOM_WAIT_MS ran out while others were ahead of it in line
 * (TEST_COPIES_ROOM_FIRST_COME_FIRST_SERVED); {ahead} and {seconds}.
 */
export const TEST_COPIES_ROOM_QUEUE_TEXT = '{ahead} other test copies were waiting for room ahead of this call, and room did not reach it in the {seconds}s it waited. Call open_test_copy again to keep waiting; for scripted tests use run_playtest, which keeps its place in line.';

/**
 * What agents are told when TEST_COPIES_ROOM_WAIT_MS runs out; {placeholders} are filled in at runtime.
 */
export const TEST_COPIES_ROOM_WAIT_TEXT = '{full}, and none closed in the {seconds}s this call waited. Copies close as other agents finish: call open_test_copy again to keep waiting, or close yours first if you are done with it (close_studio).';

/**
 * A place_file whose name says it is another game is refused: a file named after a place id the project doesn't serve
 * (the gateway's own downloads are named <placeId>.rbxl, and "placeId 123" or "place_123" count too), or one named
 * after another Rojo project and not this one (the longest project name found in the file name wins).
 *
 * Why: place_file skipped TEST_COPIES_ONLY_PROJECT_PLACES, so an agent could build a "Jungle Base" copy from another
 * game's downloaded place. A .rbxl holds no place id, so its name is the only evidence; a name that says nothing about
 * its place or project is allowed.
 * Learned from: orchestrator, 2026-12-05 (Devices health item 4: "refuse a place_file whose name or place doesn't match")
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: open_test_copy, run_playtest
 * Agents are told: TEST_COPIES_PLACE_FILE_MATCHES_PROJECT_TEXT.
 */
export const TEST_COPIES_PLACE_FILE_MATCHES_PROJECT = true;

/**
 * What agents are told when TEST_COPIES_PLACE_FILE_MATCHES_PROJECT refuses; {placeholders} are filled in at runtime.
 */
export const TEST_COPIES_PLACE_FILE_MATCHES_PROJECT_TEXT = "{file} looks like {other}, not {project}. Copy {project} from its own place (leave place_file out), or name the project the file belongs to.";

/**
 * When open_test_copy's copy failed to open (never connected, Start Page, signed out, closed), its answer says so in
 * plain words: ok false, error with the reason, and a next step that rules out using any other window.
 *
 * Why: On 2026-12-05 the Jungle Base copies never connected (Studio's MCP server was off for the Mac's new account)
 * and the Guns playtest run then sat on the user's own Start Page windows for 738 s. A failed copy's answer said "not
 * connected yet; keep waiting", which read like a copy still on its way.
 * Learned from: orchestrator, 2026-12-06 (Devices health: "when open_test_copy fails, the result says so plainly")
 * Applies to: open_test_copy, run_playtest
 * Agents are told: TEST_COPIES_OPEN_FAILED_TEXT.
 */
export const TEST_COPIES_OPEN_FAILED_PLAIN = true;

/**
 * What agents are told when TEST_COPIES_OPEN_FAILED_PLAIN applies; {placeholders} are filled in at runtime.
 */
export const TEST_COPIES_OPEN_FAILED_TEXT = 'The test copy failed to open on {machine}, so there is no copy to playtest in. Do not use another window (not the user\'s own Studios, not one on its Start Page): follow the error, or report the test as untested with it.';

/**
 * A multi-client test's server and clients count toward a machine's test copies (testCopies.maxPerMachine), each as
 * one copy: a Mac with a copy running a two-client test has room for that many fewer copies.
 *
 * Why: each is a Studio process about as heavy as a copy (ps on 'agent', 2026-12-06: 350-630 MB each at start), and the
 *   cap is the most Studios the Mac holds without critical memory pressure (2026-12-06 readings: warn from 4 Studios).
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: open_test_copy, run_playtest
 */
export const TEST_COPIES_COUNT_PLAY_PROCESSES = true;

/**
 * How long one git command of publish_place's build export may run (a fetch of the game repo or a linked repo, a
 * read-tree, a checkout-index of the whole commit).
 *
 * Why: a fetch over a slow link takes tens of seconds; a git that hangs (a credential prompt nobody sees) must end the
 *   publish with its error instead of holding the place's publish line for ever.
 * Learned from: the user, 2026-12-14 ("publish builds ... to this place": publish_place builds from a pushed commit)
 * Applies to: publish_place
 */
export const TEST_COPIES_PUBLISH_GIT_TIMEOUT_MS = 120_000;

/**
 * The most output one git command of publish_place's export may print (ls-tree -r -z of a whole commit).
 *
 * Why: Node's default 1 MB cuts a large game's tree listing short.
 * Applies to: publish_place
 */
export const TEST_COPIES_PUBLISH_GIT_MAX_BUFFER_BYTES = 64 * 1024 * 1024;

/**
 * The git remote publish_place builds from: the commit must be on this remote's default branch (its HEAD), and a
 * linked repo's files come from that remote's default branch unless linked_commits pins a commit.
 *
 * A linked repo (one the game's symlinks lead into) gives the pushed tip of the branch checked out there (its upstream
 * on this remote), else this remote's default branch; a pin (linked_commits) must be on one of them. One with no such
 * remote at all (kept only on this PC) gives its checked-out branch's last commit. Never a working folder.
 *
 * Why: "publish exactly the given pushed commit, never a working tree" (the user, 2026-12-14): a commit only on the
 *   hub's checkout was never pushed, and the shared checkout's folder holds other workers' edits. A shared framework
 *   repo the game links into is checked out on another branch than its remote's default (2026-12-14: the default
 *   lacked 36 linked files), or has no remote at all, and its committed files are still exact.
 * Applies to: publish_place
 * Agents are told: TEST_COPIES_PUBLISH_NOT_PUSHED_TEXT.
 */
export const TEST_COPIES_PUBLISH_REMOTE = 'origin';

/**
 * What publish_place answers for a commit that is not on the remote's default branch; {commit}, {repo}, {branch}.
 */
export const TEST_COPIES_PUBLISH_NOT_PUSHED_TEXT = 'Commit {commit} is not on {branch} in {repo}: publish_place publishes only a commit that is pushed to the default branch. Push it, then call publish_place with its sha.';

/**
 * What publish_place answers when the build would not hold the whole Rojo tree: a symlink whose target is in no repo
 * on this PC (or not at the commit used), a $path the project file names that is in neither the commit nor the
 * project's folder; {count}, {list}. Nothing is published: never a partial tree.
 *
 * Why: a $path missing from the Rojo tree must fail the publish loudly and never be skipped (the game's orchestrator,
 *   2026-12-14): Rojo serves a project with a missing path without the instances it maps, and that build would go live.
 * Applies to: publish_place
 */
export const TEST_COPIES_PUBLISH_MISSING_TEXT = 'The build would be missing {count} path(s), so nothing was published: {list}.';

/**
 * The folder under the gateway's data folder where publish_place exports a commit (and the previous publish's commit)
 * and merges its build; each build's folder is deleted when its publish ends.
 * Applies to: publish_place
 */
export const TEST_COPIES_PUBLISH_BUILDS_FOLDER = 'publish-builds';

/**
 * How long publish_place waits for its own `rojo serve` of the export to answer, to read the tree Rojo would sync
 * (the instances, the properties its snapshot sets, ignoreUnknownInstances), before it gives up on that publish.
 *
 * Why: a big project's first serve reads every file; a server that never answers is a broken export, reported as one.
 * Applies to: publish_place
 */
export const TEST_COPIES_PUBLISH_SERVE_WAIT_MS = 60_000;

/**
 * How long one `rojo build` or one Lune merge of publish_place may run.
 *
 * Why: a large place (27 MB, 47,572 instances) builds in about 15 s and merges in about 5 s on the hub (2026-12-14);
 *   a tool that hangs must end the publish with its error instead of holding the place's publish line for ever.
 * Applies to: publish_place
 */
export const TEST_COPIES_PUBLISH_TOOL_TIMEOUT_MS = 300_000;

/**
 * The Lune program publish_place merges with, or null: then RAG_LUNE, the app's bundled Lune (bin/lune, npm run
 * prepare:lune, pinned and checked by scripts/fetch-lune.mjs), then lune on PATH.
 *
 * Why: the user (2026-12-14, "allow lune"): publish_place merges the build into the downloaded place on the hub with
 *   Lune, the way a friend's working publish does, instead of syncing a Studio test copy. Nothing is installed: the
 *   app carries its own copy, as it carries Rojo.
 * Applies to: publish_place
 */
export const TEST_COPIES_PUBLISH_LUNE_COMMAND = null;

/**
 * Properties Lune writes under an older saved name than Roblox does (Roblox reads both); publish_place's carry check
 * counts a property as kept when its saved name is there. Class.Property of the download: the name Lune writes.
 *
 * Why: Lune 0.11.1 and 0.11.2 read Sound.RollOffMaxDistance and RollOffMinDistance and write them back as
 *   xmlRead_MaxDistance_3 and EmitterSize, the same values (a real place, 2026-12-14).
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: publish_place
 */
export const TEST_COPIES_PUBLISH_MERGE_SAVED_NAMES = Object.freeze({
  'Sound.RollOffMaxDistance': 'Sound.xmlRead_MaxDistance_3',
  'Sound.RollOffMinDistance': 'Sound.EmitterSize',
});

/**
 * publish_place refuses a merge whose file would lose anything of the downloaded place that Lune can't write: a
 * property (with a value) it drops, a string or binary value it changes, a custom physical property's
 * AcousticAbsorption, or an instance. The answer names each (TEST_COPIES_PUBLISH_LOSS_TEXT). Checked by writing the
 * downloaded place through Lune unmerged and comparing both files part by part.
 *
 * Why: the user (2026-12-14): the Lune merge must keep everything Rojo doesn't manage. Lune 0.11.x drops
 *   Terrain.VoxelGridAssetContentMap and the 6th field (AcousticAbsorption) of a custom PhysicalProperties; a real
 *   place had both only at their empty or default values, so nothing was lost there, but another place could.
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: publish_place
 */
export const TEST_COPIES_PUBLISH_MERGE_REFUSES_LOSS = true;

/**
 * What publish_place answers when the merged file would lose part of the place (TEST_COPIES_PUBLISH_MERGE_REFUSES_LOSS);
 * {list}.
 */
export const TEST_COPIES_PUBLISH_LOSS_TEXT = 'Did not publish: Lune cannot write part of this place, so the merged file would lose it: {list}. Publish this place from Studio.';

/**
 * publish_place refuses when the downloaded place's code differs from the code of the commit publish_place last
 * published there (someone published from Studio, outside git): every script of that commit's build is compared with
 * the place's script at the same path, and the answer names each one changed or missing. There is no override; the
 * person decides from the answer. A place publish_place has never published is not checked, and the answer says so.
 *
 * Why: the user (2026-12-14): a publish must never overwrite live code someone published outside git.
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: publish_place
 * Agents are told: TEST_COPIES_PUBLISH_DRIFT_TEXT.
 */
export const TEST_COPIES_PUBLISH_DRIFT_REFUSES = true;

/**
 * What publish_place answers on drift (TEST_COPIES_PUBLISH_DRIFT_REFUSES); {commit}, {list}.
 */
export const TEST_COPIES_PUBLISH_DRIFT_TEXT = "Did not publish: the place's code is not what {commit} (the last commit publish_place published there) had, so someone published it outside git: {list}. Ask the user what to do; publish_place has no override.";

/**
 * publish_place refuses a merge that would remove more from the place than the commit removes: each instance the merge
 * removes (Rojo removes what it doesn't know under a project node without ignoreUnknownInstances) must be in the build
 * of the commit publish_place last published there and gone from this commit's build. A place with no earlier publish
 * on record explains no removal. The answer names each one (unexplained_removals). The one way past it: accept_removals,
 * a list the user approved after seeing a refused dry run, equal to those removals exactly (each entry as often as it
 * is removed, nothing more; TEST_COPIES_PUBLISH_ACCEPT_REMOVALS_TEXT otherwise). No wildcard. The answer and History
 * name what was accepted, and the publish is recorded, so the next one checks drift and removals against it.
 *
 * Why: the user (2026-12-14): the dry run must make sure nothing unexpected is deleted.
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: publish_place
 * Agents are told: TEST_COPIES_PUBLISH_REMOVES_TEXT.
 */
export const TEST_COPIES_PUBLISH_REMOVALS_REFUSE = true;

/**
 * What publish_place answers when the merge removes more than the commit does (TEST_COPIES_PUBLISH_REMOVALS_REFUSE);
 * {list}.
 */
export const TEST_COPIES_PUBLISH_REMOVES_TEXT = 'Did not publish: the merge would remove instances the commit does not remove: {list}. Add them to the repo, or remove them from the place in Studio, then publish again; or, only once the user has seen this list and approved deleting them, publish again with accept_removals set to exactly unexplained_removals.';

/**
 * What publish_place answers when accept_removals is not exactly the removals no record explains in this build
 * (TEST_COPIES_PUBLISH_REMOVALS_REFUSE): the same entries, each as often, nothing more; {missing} and {extra}.
 */
export const TEST_COPIES_PUBLISH_ACCEPT_REMOVALS_TEXT = 'Did not publish: accept_removals is not exactly the removals this build makes that no earlier publish explains. Not in accept_removals: {missing}. In accept_removals but not removed by this build: {extra}. Show the user the dry run\'s unexplained_removals and use exactly that list once they approve it.';

/**
 * Where publish_place records, per place, the last commit it published there (with its linked repos' commits and the
 * version Roblox gave), under the gateway's data folder: the drift and removal checks build that commit. A place with
 * no record yet takes the last publish in History.
 * Applies to: publish_place
 */
export const TEST_COPIES_PUBLISH_RECORD_FILE = 'published-places.json';

/**
 * What publish_place's answer says about live servers after a publish.
 *
 * Why: the user asked for a check that live servers run the new version, if Roblox exposes it. Open Cloud and the
 *   public games APIs list a place's servers without the place version they run (2026-12-14), so there is nothing to
 *   read; the answer says so instead of polling.
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: publish_place
 */
export const TEST_COPIES_PUBLISH_LIVE_CHECK_TEXT = "Roblox has no API that says which version live servers run, so this isn't checked: servers started from now on run the new version, and running ones keep theirs until they close.";

/**
 * What publish_place takes as a commit: a sha of 7 to 40 hex characters (a branch or tag name is refused, so the
 * answer always names exactly what went up).
 * Applies to: publish_place
 */
export const TEST_COPIES_PUBLISH_COMMIT_PATTERN = '^[0-9a-fA-F]{7,40}$';

/**
 * The longest build_label publish_place keeps (History and the answer).
 * Applies to: publish_place
 */
export const TEST_COPIES_PUBLISH_LABEL_MAX_CHARS = 80;

/**
 * What publish_place adds when the Publish key is missing or can't publish the game.
 * Applies to: publish_place
 */
export const TEST_COPIES_PUBLISH_NO_KEY_TEXT = 'publish_place signs with the Publish key: in Keys, add an Open Cloud API key with universe-places:write for this game and assign it to Publish.';
