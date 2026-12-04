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

// ------------------------------------------- settings cut on 2026-12-04
// the user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * Start hidden at login.
 *
 * Why: A login start goes straight to the tray (--hidden) instead of opening a window.
 * Same for everyone: a login start always goes to the tray.
 * v2: electron/main.cjs:13,450-453,782-783
 * Was the rule app.launchAtLogin.hidden (a setting until 2026-12-04).
 */
export const APP_LAUNCH_AT_LOGIN_HIDDEN = true;

/**
 * Use the graphics card.
 *
 * Why: The dashboard is tables and text; software drawing saves about 200 MB.
 * Same for everyone: the dashboard is tables and text, so software drawing always saves memory.
 * v2: electron/main.cjs:14-16
 * Learned from: 2026-11-18
 * Was the rule app.gpu (a setting until 2026-12-04).
 */
export const APP_GPU = false;

/**
 * Quit when the window closes.
 *
 * Why: Agents need the gateway while nobody looks at it, so the app keeps running in the tray; Quit is in the tray menu.
 * Same for everyone: agents need the gateway while nobody looks at it; Quit is in the tray.
 * v2: electron/main.cjs:807
 * Was the rule app.window.quitWhenClosed (a setting until 2026-12-04).
 */
export const APP_WINDOW_QUIT_WHEN_CLOSED = false;

/**
 * Show a badge on the app icon.
 *
 * Why: A taskbar overlay (Windows) or dock count (Mac) when something needs the user.
 * Same for everyone: the badge is the one calm signal that something needs the person.
 * v2: electron/main.cjs:442-448
 * Was the rule app.badge.enabled (a setting until 2026-12-04).
 */
export const APP_BADGE_ENABLED = true;

/**
 * Notify when an upload needs approval.
 *
 * Why: A waiting upload holds up an agent; this is the one thing worth interrupting for (the taskbar button also flashes). Paired devices notify too, unless turned off on that machine.
 * Same for everyone: a waiting upload holds up an agent; machines that can approve are always told.
 * v2: electron/main.cjs:338-356; devices: electron/main.cjs:612-615 (was app.notify.approvalOnDevices)
 * Applies to: Approvals
 * Was the rule app.notify.approval (a setting until 2026-12-04).
 */
export const APP_NOTIFY_APPROVAL = true;

/**
 * Notify when a machine signs out.
 *
 * Why: A signed-out machine refuses every launch until someone signs in by hand, so the app shows a "Sign in needed" notification, tray item and badge.
 * Same for everyone: a signed-out machine refuses every launch until someone signs in, so it is always worth a notification.
 * v2: electron/main.cjs:404, 420-439 (signed-out badge beats pending approvals)
 * Applies to: tray, notifications
 * Was the rule app.notify.signIn (a setting until 2026-12-04).
 */
export const APP_NOTIFY_SIGN_IN = true;

/**
 * Notify when a device updates itself.
 *
 * Why: The app quits and restarts to install; the notification says why it vanished.
 * Same for everyone: the notification says why the app vanished.
 * v2: electron/main.cjs:772-774
 * Was the rule app.notify.updating (a setting until 2026-12-04).
 */
export const APP_NOTIFY_UPDATING = true;

/**
 * Fetch app updates.
 *
 * Why: The hub fetches new releases so every paired device can update from it.
 * Same for everyone: the hub always fetches releases so every device can update from it.
 * v2: server.js:2965-2977 (updates.enabled)
 * Learned from: 3c6e053
 * Setup-specific: this is the user's own setup; give it a neutral value before strangers install.
 * Applies to: Updates
 * Was the rule updates.enabled (a setting until 2026-12-04).
 */
export const UPDATES_ENABLED = true;

/**
 * Release repository.
 *
 * Why: Where the hub looks for new app releases, through its own GitHub CLI login; it is a private GitHub repository.
 * Same for everyone: where releases come from is the app's own, not a preference.
 * v2: lib/updates.js:17 (updates.repo)
 * Setup-specific: this is the user's own setup; give it a neutral value before strangers install.
 * Applies to: Updates
 * Was the rule updates.repo (a setting until 2026-12-04).
 */
export const UPDATES_REPO = 'CountMyBands/roblox-agent-gateway';

/**
 * The hub updates itself.
 *
 * Why: The hub runs from a development checkout and is updated by hand (npm run update), never automatically.
 * Same for everyone: the hub runs from a checkout that is updated by hand.
 * v2: docs/DEVICES.md:118-122; scripts/update.mjs
 * Setup-specific: this is the user's own setup; give it a neutral value before strangers install.
 * Was the rule updates.hub.selfUpdate (a setting until 2026-12-04).
 */
export const UPDATES_HUB_SELF_UPDATE = false;

/**
 * The product name, shown in the sidebar title, window titles, the tray and the OS keychain entry.
 * Why: the user decided on 2026-12-04 that the name stays "Roblox Agent Gateway" everywhere; the sidebar must never shorten it to "Agent Gateway".
 * v2: electron/main.cjs window title "Roblox Agent Gateway".
 */
export const APP_PRODUCT_NAME = 'Roblox Agent Gateway';
