// @ts-check
// Fixed values for app: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/app.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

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
 * When the app fails to start.
 *
 * Why: v2 writes the error to desktop.log and quits, with no dialog.
 * v2: electron/main.cjs:801-804
 * Was the fixed rule app.startup.onFailure.
 */
export const APP_STARTUP_ON_FAILURE = 'quitAndLog';

/**
 * Start from the shipped config.
 *
 * Why: With no config yet, the app copies the example config.json into the data folder.
 * v2: electron/main.cjs:116-119
 * Was the fixed rule app.firstRun.seedConfig.
 */
export const APP_FIRST_RUN_SEED_CONFIG = true;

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
 * Why: The gateway may be restarting; a device waits 5 s instead, for a hub that may be asleep.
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
 * Why: A signed-out Studio beats waiting uploads, since nothing works until someone signs in; uploads being screened or running need nobody and show nothing.
 * v2: electron/main.cjs:394-411
 * Was the fixed rule app.badge.priority.
 */
export const APP_BADGE_PRIORITY = Object.freeze(['signIn', 'approvals']);

// --------------------------------------------------------------- updates

/**
 * How the hub fetches releases.
 *
 * Why: The repository is private, so the hub uses its own GitHub CLI login and devices never talk to GitHub.
 * v2: lib/updates.js:1-9,42-53
 * Platform fact (Studio, Roblox or the OS).
 * Setup-specific: this is the user's own setup; give it a neutral value before strangers install.
 * Was the fixed rule updates.source.
 */
export const UPDATES_SOURCE = 'ghCli';

/**
 * Release channel.
 *
 * Why: Every change pushed to main is built and released to all devices within minutes; there is no slower channel yet.
 * v2: .github/workflows/release.yml:9-23
 * Was the fixed rule updates.channel.
 */
export const UPDATES_CHANNEL = 'everyPushToMain';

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
