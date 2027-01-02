// @ts-check
// Fixed values for signIn: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/signIn.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

/**
 * Check sign-in before a launch.
 *
 * Why: A machine not checked since the gateway started, or last seen signed out, is checked again before a launch goes through.
 * v2: lib/studio-signin.js:181-192 (problemNow)
 * Learned from: d372909
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: open_place, open_test_copy
 * Was the fixed rule signIn.checkBeforeLaunch.
 */
export const SIGN_IN_CHECK_BEFORE_LAUNCH = true;

/**
 * Every login dialog is a sign-out.
 *
 * Why: A login dialog after a session race really did sign the account out for every Studio on that machine, so no dialog is excused.
 * v2: lib/studio-signin.js:61-85 (newest event wins; dialog = signed_out)
 * Learned from: 2026-12-04, d372909, 0149abe
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Was the fixed rule signIn.dialogMeansSignedOut.
 */
export const SIGN_IN_DIALOG_MEANS_SIGNED_OUT = true;

/**
 * Devices says "signed out" only while a Studio is open on that machine. A sign-out read from the log of a Studio that
 * has since closed (or from before the machine restarted) shows as a quiet "Not signed in" instead, and nothing shows
 * about sign-in while the machine's link is down. Launches there are refused either way (SIGN_IN_REFUSE_LAUNCHES):
 * the next Studio would open on the login dialog.
 *
 * Why: the watch reads the newest Studio log, so the login dialog of a Studio that closed hours ago read as a red
 * "Studio signed out · 2 h" with a Re-check button, on a machine that had just rebooted with no Studio running.
 * Same for everyone: what Devices says.
 * v2: none
 * Learned from: the user, 2026-12-07 ("shouldnt this say not connected ot the hub or something seems like the wrong error", edu)
 * Applies to: GET /api/devices-map (machines[].signIn), Devices, the topbar
 */
export const SIGN_IN_SIGNED_OUT_NEEDS_OPEN_STUDIO = true;

/**
 * A machine with a Studio on its Studio MCP's own list has Studio's MCP server on, whatever the settings file says: the
 * "Studio MCP is off" alert clears at once (and the machine is read again), and the gateway never turns the switch on
 * in a settings file then. That list is asked before every write; when it can't be read, nothing is written and the
 * alert says why. The tools Studio MCP lists say nothing: it lists them all with no Studio connected.
 *
 * Why: the account is read from the newest Studio log that names one. After edu rebooted, its new Studio named no
 * account until 14:29:44Z, so the check read a log from months before, whose account's settings file has no
 * "mcp-server" key (off), and the alert stayed red for up to SIGN_IN_STUDIO_MCP_CHECK_EVERY_MS while that Studio
 * was listed and its 41 tools answered.
 * Same for everyone: what Devices says.
 * v2: none
 * Learned from: the user, 2026-12-07 ("mcp off shouldnt be an error if its able to see what place is open", edu);
 *   2027-01-01 (a playtest machine's new account had it off for over two hours: its Studio MCP listed 50 tools a second
 *   after it started, which this took for a connected Studio, so the switch was neither turned on nor reported)
 * Applies to: GET /api/devices-map (alerts, health, studioAccount), the Studio MCP check (SIGN_IN_STUDIO_MCP_TURN_ON)
 */
export const SIGN_IN_STUDIO_MCP_WORKING_WINS = true;

/**
 * Sign-in beats a dialog logged at the same moment.
 *
 * Why: When a login success and a dialog share a timestamp, the machine counts as signed in.
 * v2: lib/studio-signin.js:79-80
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule signIn.successWinsTie.
 */
export const SIGN_IN_SUCCESS_WINS_TIE = true;

/**
 * An unreadable check keeps the last state.
 *
 * Why: A check that finds no sign-in events never clears a known sign-out.
 * v2: lib/studio-signin.js:131-132
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Was the fixed rule signIn.unknownKeepsState.
 */
export const SIGN_IN_UNKNOWN_KEEPS_STATE = true;

/**
 * Remember sign-outs across restarts.
 *
 * Why: A machine signed out before a restart stays refused until it is checked again.
 * v2: lib/studio-signin.js:102-119; server.js:811 (<data>/sign-in.json, loaded as never checked)
 * Learned from: d372909
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Was the fixed rule signIn.persistState.
 */
export const SIGN_IN_PERSIST_STATE = true;

/**
 * Only the user can sign back in.
 *
 * Why: The gateway never signs in for the user; it tells them which machine needs it and clears the alert once Studio has signed in.
 * v2: lib/studio-signin.js:88, 218 (signedOutMessage; fix text)
 * Learned from: 63ff388
 * Applies to: gateway_status, dashboard
 * Agents are told: SIGN_IN_ONLY_USER_CLEARS_TEXT.
 * Was the fixed rule signIn.onlyUserClears.
 * Doc-only: always: no code signs in for the user; the watch clears the alert once Studio is signed in (src/features/signIn/).
 */
export const SIGN_IN_ONLY_USER_CLEARS = true;

/**
 * What agents are told when SIGN_IN_ONLY_USER_CLEARS acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule signIn.onlyUserClears.
 */
export const SIGN_IN_ONLY_USER_CLEARS_TEXT = 'Studio on {machine} is signed out: sign in';

/**
 * Check only connected machines.
 *
 * Why: Machines that are down or turned off are skipped, since their logs can't be read anyway.
 * v2: server.js:806 (enabled and connected)
 * Learned from: 63ff388
 * Was the fixed rule signIn.connectedMachinesOnly.
 */
export const SIGN_IN_CONNECTED_MACHINES_ONLY = true;

// ------------------------------------------------------------ cadence

/**
 * Check each machine every (ms).
 *
 * Why: Routine check of every connected machine, to notice a sign-out that happened outside a launch.
 * v2: lib/studio-signin.js:26 (signIn.checkEveryMs)
 * Learned from: 63ff388
 * Was the fixed rule signIn.checkEveryMs.
 */
export const SIGN_IN_CHECK_EVERY_MS = 600_000;

/**
 * Check a signed-out machine every (ms).
 *
 * Why: Clears the alert soon after the user signs back in.
 * v2: lib/studio-signin.js:28 (signIn.signedOutCheckEveryMs)
 * Learned from: 63ff388
 * Was the fixed rule signIn.signedOutCheckEveryMs.
 */
export const SIGN_IN_SIGNED_OUT_CHECK_EVERY_MS = 30_000;

/**
 * Reuse a check younger than (ms).
 *
 * Why: Launches close together share one log read instead of each asking the machine.
 * v2: lib/studio-signin.js:30 (signIn.reuseMs)
 * Was the fixed rule signIn.reuseMs.
 */
export const SIGN_IN_REUSE_MS = 10_000;

/**
 * First check after start (ms).
 *
 * Why: Gives machines time to connect before the first round of checks.
 * v2: lib/studio-signin.js:32 (signIn.startupDelayMs)
 * Was the fixed rule signIn.startupDelayMs.
 */
export const SIGN_IN_STARTUP_DELAY_MS = 20_000;

/**
 * Check a new window for the login dialog after (ms).
 *
 * Why: A launch that has not connected after a few seconds is checked for the login dialog, so it fails fast instead of waiting minutes.
 * v2: lib/place-launcher.js:39, 284-291 (openPlace.signInCheckAfterMs)
 * Learned from: 63ff388
 * Applies to: open_place, open_test_copy
 * Agents are told: SIGN_IN_AFTER_LAUNCH_CHECK_MS_TEXT.
 * Was the fixed rule signIn.afterLaunchCheckMs.
 */
export const SIGN_IN_AFTER_LAUNCH_CHECK_MS = 8000;

/**
 * What agents are told when SIGN_IN_AFTER_LAUNCH_CHECK_MS acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule signIn.afterLaunchCheckMs.
 */
export const SIGN_IN_AFTER_LAUNCH_CHECK_MS_TEXT = 'Studio on {label} opened {place} on its login dialog, so it could never connect to Studio MCP. Tell the user to open Roblox Studio on {label} and sign in.';

/**
 * Then check it again every (ms).
 *
 * Why: Keeps watching a starting window for the login dialog until it connects.
 * v2: lib/place-launcher.js:40 (openPlace.signInCheckEveryMs)
 * Was the fixed rule signIn.afterLaunchCheckEveryMs.
 */
export const SIGN_IN_AFTER_LAUNCH_CHECK_EVERY_MS = 15_000;

/**
 * Count dialogs from just before the launch (ms).
 *
 * Why: Only login dialogs from this launch (allowing for clock slack) fail it; older ones were already judged.
 * v2: lib/place-launcher.js:249 (launchedAt - 5 s)
 * Was the fixed rule signIn.launchSlackMs.
 */
export const SIGN_IN_LAUNCH_SLACK_MS = 5000;

// ------------------------------------------------------------ Studio's log format (platform)

/**
 * Log line for the login dialog.
 *
 * Why: Studio writes this when it shows its login dialog; if Roblox rewords it, the state turns "unknown" and the protection is off.
 * v2: lib/studio-signin.js:36-39; lib/place-hosts.js:276
 * Learned from: 63ff388
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule signIn.patterns.dialog.
 */
export const SIGN_IN_PATTERNS_DIALOG = 'StudioKeyEvents\\] show login dialog \\[start\\]';

/**
 * Log line for a successful sign-in.
 *
 * Why: Studio writes this when a sign-in succeeds, which clears the alert.
 * v2: lib/studio-signin.js:38; lib/place-hosts.js:276
 * Learned from: 63ff388
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule signIn.patterns.success.
 */
export const SIGN_IN_PATTERNS_SUCCESS = 'StudioKeyEvents\\] login \\[end\\]\\[success\\]';

/**
 * Log line timestamp.
 *
 * Why: Studio log lines start with an ISO-8601 UTC time, which orders the events.
 * v2: lib/studio-signin.js:40
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule signIn.patterns.lineTime.
 */
export const SIGN_IN_PATTERNS_LINE_TIME = '^(\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?Z)';

/**
 * Newest Studio logs read.
 *
 * Why: Only the newest Studio logs matter for the current session (with the last 6 matching lines of each, 200 characters per line).
 * v2: lib/place-hosts.js:271-283 (SIGNIN_LOGS 8, SIGNIN_LINES 6, 200 chars; crash-handler and player logs left out)
 * Learned from: 63ff388
 * Was the fixed rule signIn.logsToScan.
 */
export const SIGN_IN_LOGS_TO_SCAN = 8;

/**
 * Studio log folders.
 *
 * Why: Where Studio writes its logs on Windows and on a Mac (Mac files named *_Studio_*_last.log).
 * v2: lib/place-hosts.js:277, 280-281
 * Learned from: 63ff388
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule signIn.logFolders.
 */
export const SIGN_IN_LOG_FOLDERS = Object.freeze(['%LOCALAPPDATA%\\Roblox\\logs', '~/Library/Logs/Roblox']);

// ------------------------------------------- Studio's MCP server setting (2026-12-05)
// Studio keeps "Studio as MCP server" per Roblox account, in
// AssistantSettings/<userId>.json ("mcp-server": {"enabled": true}). A Studio
// signed into an account with it off never connects a window to MCP: on
// 2026-12-05 the Mac signed into a new account at 23:23Z and every test copy
// failed "not listed in MCP" for half an hour with nothing telling the user.

/**
 * Where Studio logs which Roblox account it runs as (an extended regular expression, also read by JavaScript).
 *
 * Why: A Mac Studio reads its saved session under keys ending in the user id (RobloxStudioAuth/accessToken<id>); a Windows Studio logs "WebView2 created with user profile ID: <id>" and its AssetImporterConfigs/<id>.ini. The newest log with a match names the account signed in now.
 * Learned from: 2026-12-05 (Mac 0.749 and Windows 0.749 logs)
 * Platform fact (Studio, Roblox or the OS).
 */
export const SIGN_IN_ACCOUNT_PATTERN = 'RobloxStudioAuth/accessToken[0-9]+|user profile ID: [0-9]+|AssetImporterConfigs/[0-9]+\\.ini';

/**
 * How much of each Studio log the account check reads (bytes from the start).
 *
 * Why: Studio logs the account in its first seconds, and logs grow to many megabytes; reading only the start keeps the check light on every machine.
 * Learned from: 2026-12-05 (the user id is logged within the first 2,000 lines)
 */
export const SIGN_IN_ACCOUNT_LOG_HEAD_BYTES = 4_000_000;

/**
 * Studio's per-account Assistant settings folders, on Windows and on a Mac.
 *
 * Why: Each signed-in account has <userId>.json here; "mcp-server": {"enabled": true} is Studio's "Studio as MCP server" switch, and a missing key means off.
 * Learned from: 2026-12-05
 * Platform fact (Studio, Roblox or the OS).
 */
export const SIGN_IN_ASSISTANT_SETTINGS_FOLDERS = Object.freeze(['%LOCALAPPDATA%\\Roblox\\AssistantSettings', '~/Library/Roblox/AssistantSettings']);

/**
 * The backup kept beside a settings file the gateway changes (a suffix).
 *
 * Why: The gateway edits a file Studio owns, so the previous version stays beside it to put back by hand.
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 */
export const SIGN_IN_ASSISTANT_SETTINGS_BACKUP_SUFFIX = '.gateway-backup';

/**
 * Turn Studio's MCP server on for the signed-in account on a playtest machine.
 *
 * Why: Playtest machines exist to run the agents' test copies; with the setting off every copy fails after minutes, and the fix is one key in a settings file. The file is backed up first and replaced in one move; "mcp-prompt-sharing" is set off when missing, as Studio's own switch does. Machines that are not playtest machines are only watched: their Studio is someone's own.
 * Learned from: 2026-12-05 (the Mac's new account had it off for 30 minutes)
 * Applies to: open_test_copy, run_playtest, Devices
 * Agents are told: SIGN_IN_STUDIO_MCP_TURN_ON_TEXT.
 */
export const SIGN_IN_STUDIO_MCP_TURN_ON = true;

/**
 * What the activity feed says when SIGN_IN_STUDIO_MCP_TURN_ON acts; {placeholders} are filled in at runtime.
 */
export const SIGN_IN_STUDIO_MCP_TURN_ON_TEXT = "Turned on Studio's MCP server for {account} on {machine}";

/**
 * Devices' "Turn on MCP" button (POST /api/machines/:id/studio-mcp): turn Studio's MCP server on for the signed-in account on any machine the gateway can reach, win included.
 *
 * Why: the user wanted a fix button beside each Devices health status; the automatic turn-on (SIGN_IN_STUDIO_MCP_TURN_ON) only acts on playtest machines, so a person clicking for their own machine is the consent that rule waits for. Same safe write: backed up beside it, replaced in one move, other keys kept.
 * Learned from: 2026-12-05 (the user: "a fix button with each device health status")
 * Applies to: Devices, POST /api/machines/:id/studio-mcp
 * Agents are told: SIGN_IN_STUDIO_MCP_TURN_ON_BY_HAND_TEXT.
 */
export const SIGN_IN_STUDIO_MCP_TURN_ON_BY_HAND = true;

/**
 * What the activity feed says when SIGN_IN_STUDIO_MCP_TURN_ON_BY_HAND acts; {placeholders} are filled in at runtime.
 */
export const SIGN_IN_STUDIO_MCP_TURN_ON_BY_HAND_TEXT = "Turned on Studio's MCP server for {account} on {machine} (Devices' Turn on button). If a window already open there still doesn't connect, restart it.";

/**
 * The red Devices alert when Studio's MCP server is off and the gateway could not turn it on.
 *
 * Why: Every window there would open without connecting; only a person can fix it.
 * Applies to: Devices, the topbar alert
 * Agents are told: SIGN_IN_STUDIO_MCP_OFF_TEXT.
 */
export const SIGN_IN_STUDIO_MCP_OFF = true;

/**
 * The alert's sentence when SIGN_IN_STUDIO_MCP_OFF acts; {placeholders} are filled in at runtime.
 */
export const SIGN_IN_STUDIO_MCP_OFF_TEXT = "{machine}: Studio's MCP server is off for {account}. In Studio there, open Assistant settings and turn on Studio as MCP server, or sign in with an account that has it on.";

/**
 * The alert's sentence when SIGN_IN_STUDIO_MCP_OFF acts and the switch could not be read (its settings file is damaged or
 * can't be opened) while a Studio open there is not connected; {placeholders} are filled in at runtime.
 */
export const SIGN_IN_STUDIO_MCP_UNREAD_TEXT = "{machine}: the gateway can't read whether Studio's MCP server is on for {account}, and no Studio there is connected to it. In Studio there, open Assistant settings and make sure Studio as MCP server is on.";

/**
 * Why test copies on a machine don't connect, when its switch was off at the last read: on a machine out of the playtest
 * pool and in the "test copies aren't connecting" alert. {why}: why the gateway did not turn it on.
 */
export const SIGN_IN_STUDIO_MCP_OFF_CAUSE_TEXT = "Studio's MCP server is off for the signed-in account; not turned on: {why}";

/** The same when the switch could not be read. {why}: what the read said. */
export const SIGN_IN_STUDIO_MCP_UNREAD_CAUSE_TEXT = "the gateway can't read whether Studio's MCP server is on for the signed-in account: {why}";

/**
 * Turning it on at most this many times an hour per machine and account.
 *
 * Why: If something keeps turning the setting back off (Studio rewriting its file), the gateway stops fighting it and raises the alert instead.
 */
export const SIGN_IN_STUDIO_MCP_TURN_ON_PER_HOUR = 3;

/**
 * Log when a machine's Studio signs into a different Roblox account.
 *
 * Why: The setting and the playtest saves are per account, so a new account explains copies that stop connecting.
 *   Devices shows when, under the machine's Studio account ("<account> since <time>"), as information only; the account
 *   before it is in Activity only (the user 2026-12-12: the panel's "was …" was not needed)
 *   (the user 2026-12-12: a wrong account is a warning, never a hold).
 * Learned from: 2026-12-05
 * Applies to: the activity feed
 * Agents are told: SIGN_IN_ACCOUNT_CHANGED_TEXT.
 */
export const SIGN_IN_ACCOUNT_CHANGED = true;

/**
 * The activity line when SIGN_IN_ACCOUNT_CHANGED acts; {placeholders} are filled in at runtime.
 */
export const SIGN_IN_ACCOUNT_CHANGED_TEXT = 'Studio on {machine} is now signed in as {account} (was {previous})';

/**
 * A machine's Studio account counts only when it comes from a Studio running there now: the log that names it started
 * after the oldest Studio open on that machine (the time in its name, against each process's age). With no Studio open,
 * or when only an older log names an account (a Studio that just started logs it a little later), Devices shows no
 * account, the "MCP server is off" alert stays quiet, no account change is logged and the switch is not turned on.
 * So does a machine whose Studios, their ages or the log's time can't be read: its account is unknown, never the
 * newest log's (the user, 2026-12-08).
 *
 * Why: the check takes the newest of SIGN_IN_LOGS_TO_SCAN logs that names an account. After edu rebooted, its new
 * Studio had not logged one yet, so a log from months before named "The user (@altaccount)"; Devices showed that account while
 * edu's Studio really ran as another one, which could not load Jungle Base's private assets.
 * Same for everyone: what Devices says.
 * v2: none
 * Learned from: 2026-12-07 (edu's panel said @altaccount; its copies' test player was another account)
 * Applies to: GET /api/devices-map (studioAccount, alerts, health), Activity (SIGN_IN_ACCOUNT_CHANGED), SIGN_IN_STUDIO_MCP_TURN_ON
 */
export const SIGN_IN_ACCOUNT_ONLY_FROM_OPEN_STUDIO = true;

/**
 * How much earlier than the oldest open Studio's start an account's log may begin and still count as that Studio's (ms),
 * for SIGN_IN_ACCOUNT_ONLY_FROM_OPEN_STUDIO.
 *
 * Why: the start is the hub's clock minus the process's age (whole seconds, read in a separate call), and the log time
 * is the machine's own clock; five minutes covers the drift between them, while the old logs this rule is for are hours
 * or months older. (A log begins after its process: edu's came 26 s later.)
 * Learned from: 2026-12-07 (edu)
 * Applies to: SIGN_IN_ACCOUNT_ONLY_FROM_OPEN_STUDIO
 */
export const SIGN_IN_ACCOUNT_LOG_SLACK_MS = 300_000;

/**
 * Devices' "Studio's MCP server is off" alert shows only while a Studio is known to be open on that machine: its
 * Studios were listed at the last read and one runs. A machine whose Studios can't be listed shows none, and while
 * the alert shows the machine is read again every SIGN_IN_STUDIO_MCP_ALERT_RECHECK_MS, so it goes within seconds of
 * the last Studio closing. Turning the switch on (SIGN_IN_STUDIO_MCP_TURN_ON) is unchanged.
 *
 * Why: with no Studio open nothing can use Studio's MCP server, so a red alert there asks the user to fix nothing.
 * Same for everyone: what Devices says.
 * v2: none
 * Learned from: 2026-12-07 the user: hide "MCP off" until a Studio opens
 * Applies to: GET /api/devices-map (alerts, health)
 */
export const SIGN_IN_STUDIO_MCP_OFF_NEEDS_OPEN_STUDIO = true;

/**
 * While Devices shows "Studio's MCP server is off", how soon (ms) the machine is read again
 * (SIGN_IN_STUDIO_MCP_OFF_NEEDS_OPEN_STUDIO).
 *
 * Why: the regular read comes every two minutes; one more small read while the alert shows clears it soon after the
 *   last Studio closes or the switch is turned on.
 * Applies to: SIGN_IN_STUDIO_MCP_OFF_NEEDS_OPEN_STUDIO
 */
export const SIGN_IN_STUDIO_MCP_ALERT_RECHECK_MS = 15_000;

/**
 * How often each connected machine's account and MCP setting are read (ms).
 *
 * Why: One small file read and a few log heads per machine; often enough that a new account is fixed before the next test copy, which also checks right away when a copy fails.
 */
export const SIGN_IN_STUDIO_MCP_CHECK_EVERY_MS = 120_000;

/**
 * How often the one Studio-log reader runs its round (ms): the shortest of the sign-in and Studio MCP cadences.
 *
 * Why: Sign-in (SIGN_IN_CHECK_EVERY_MS, SIGN_IN_SIGNED_OUT_CHECK_EVERY_MS) and Studio's MCP switch
 *   (SIGN_IN_STUDIO_MCP_CHECK_EVERY_MS) read the same machines' Studio logs; one timer (src/features/signIn/logReader.js)
 *   reads each machine once per round and hands what it read to both, each on its own cadence as before.
 * Learned from: the whole-app audit's Studio-log unification (C13): the two watches each had their own timer.
 */
export const SIGN_IN_LOG_READ_EVERY_MS = Math.min(SIGN_IN_SIGNED_OUT_CHECK_EVERY_MS, SIGN_IN_CHECK_EVERY_MS, SIGN_IN_STUDIO_MCP_CHECK_EVERY_MS);

/**
 * Where an account's name is looked up ({userId} is filled in).
 *
 * Why: Activity lines and alerts name the account the way people know it, not by number.
 * Platform fact (Studio, Roblox or the OS).
 */
export const SIGN_IN_ACCOUNT_NAME_URL = 'https://users.roblox.com/v1/users/{userId}';

// ------------------------------------------- settings cut on 2026-12-04
// The user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * Watch Studio sign-in.
 *
 * Why: A signed-out Studio opens every window on its login dialog, where no agent can reach it; the watch notices and raises an alert.
 * Same for everyone: a signed-out machine strands every launch on the login dialog; everyone wants to know.
 * v2: server.js:2938-2939 (on unless signIn.enabled: false; off in test gateways)
 * Learned from: 63ff388
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: open_place, open_test_copy, run_playtest, gateway_status, dashboard
 * Was the rule signIn.enabled (a setting until 2026-12-04).
 * Doc-only: always on: src/features/signIn/index.js always watches.
 */
export const SIGN_IN_ENABLED = true;

/**
 * Refuse launches while signed out.
 *
 * Why: Launching into a signed-out machine only piles up windows stuck on the login dialog, so nothing is launched or built until the user signs in.
 * Same for everyone: launching into a signed-out machine only piles up windows stuck on the login dialog.
 * v2: lib/place-launcher.js:355-359; lib/test-copies.js:268-273 (checked before a copy is built)
 * Learned from: 63ff388
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: open_place, open_test_copy, run_playtest
 * Agents are told: SIGN_IN_REFUSE_LAUNCHES_TEXT.
 * Was the rule signIn.refuseLaunches (a setting until 2026-12-04).
 */
export const SIGN_IN_REFUSE_LAUNCHES = true;

/**
 * What agents are told when SIGN_IN_REFUSE_LAUNCHES acts; {placeholders} are filled in at runtime.
 * Was the agentText of the rule signIn.refuseLaunches.
 */
export const SIGN_IN_REFUSE_LAUNCHES_TEXT = '{signedOut}. Nothing was launched: Studio there would open on its login dialog and never connect. Tell the user to open Roblox Studio on {label} and sign in, then try again.';

/**
 * The words of the line Studio logs as it starts when it renews its sign-in token (the old one had run out); the line
 * starts with its time. host.tokenRenewedAt reads the newest such line on a machine for
 * playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN.
 *
 * Why: Studio renews the token only as a Studio starts, once the token is about 14 minutes old, and each renewal makes
 *   the token before it useless; a Studio that started before another's renewal reached the machine's store and then
 *   renewed with the old token was refused and logged the account out.
 * Learned from: 2026-12-13 (MacBook Studio logs: "AuthTokenRefresh, Retrieved new access token for stage:
 *   'AuthenticateOnStartup'", one about every 14 minutes, each within a Studio's first seconds)
 * Applies to: run_playtest (multi-client tests)
 */
export const SIGN_IN_TOKEN_RENEWED_LINE = 'Retrieved new access token';

/**
 * Which Studio logs host.tokenRenewedAt reads: those whose name says they started at most this long ago (ms), newest
 * first, until one holds SIGN_IN_TOKEN_RENEWED_LINE.
 *
 * Why: a renewal older than the token's life (playtests.PLAYTESTS_SCRIPTED_TOKEN_RENEW_LATEST_MS) says nothing about
 *   the next one; skipping older logs keeps the read to a few files on a busy machine.
 * Applies to: run_playtest (multi-client tests)
 */
export const SIGN_IN_TOKEN_RENEWAL_LOOKBACK_MS = 20 * 60_000;

/**
 * How much of each Studio log host.tokenRenewedAt reads (bytes from the start).
 *
 * Why: Studio renews the token in its first seconds as it starts; the line sat 29-47 KB into each log read.
 * Learned from: 2026-12-13 (eight MacBook logs)
 * Applies to: run_playtest (multi-client tests)
 */
export const SIGN_IN_TOKEN_RENEWAL_LOG_HEAD_BYTES = 256_000;

/**
 * When a Studio log's name says it started: the UTC date and time in it (year, month, day, hour, minute, second).
 *
 * Why: Studio names each log after its start ("..._20261213T140800Z_Studio_..._last.log", Mac and Windows alike).
 * Applies to: run_playtest (multi-client tests)
 */
export const SIGN_IN_LOG_START_PATTERN = '_(\\d{4})(\\d{2})(\\d{2})T(\\d{2})(\\d{2})(\\d{2})Z_';
