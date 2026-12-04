// @ts-check
// The desktop app: starting at login, the tray, badges and notifications,
// closing versus quitting, updates, Mac signing and startup failures
// (the Mac permissions window and focus guard are in capture.js, the data
// folder in data.js). v2: electron/*.cjs and lib/updates.js.
import { defineRule, t } from '../define.js';

const group = 'app';

export default [
  // ------------------------------------------------------------- startup
  defineRule({
    id: 'app.launchAtLogin', title: 'Start at login', group,
    type: t.switch(), default: false, scopes: ['machine'],
    why: 'The gateway only works while the app runs; off until the user ticks it in the tray menu (the Mac installer adds a login item).',
    appliesTo: ['Tray'],
    v2: 'electron/main.cjs:450-463,509-511; scripts/install-device.mjs:139-147',
  }),
  defineRule({
    id: 'app.launchAtLogin.hidden', title: 'Start hidden at login', group,
    type: t.switch(), default: true, level: 'advanced', scopes: ['machine'],
    why: 'A login start goes straight to the tray (--hidden) instead of opening a window.',
    v2: 'electron/main.cjs:13,450-453,782-783',
  }),
  defineRule({
    id: 'app.launchAtLogin.packagedOnly', title: 'Start at login only for the installed app', group,
    type: t.switch(), default: true, level: 'platform',
    why: 'A development run would register "Electron" in the OS startup list.',
    v2: 'electron/main.cjs:507-511',
  }),
  defineRule({
    id: 'app.gpu', title: 'Use the graphics card', group,
    type: t.switch(), default: false, level: 'advanced', applies: 'app-restart', scopes: ['machine'],
    why: 'The dashboard is tables and text; software drawing saves about 200 MB.',
    learnedFrom: { date: '2026-11-18' },
    v2: 'electron/main.cjs:14-16',
  }),
  defineRule({
    id: 'app.singleInstance', title: 'One copy of the app at a time', group,
    type: t.switch(), default: true, level: 'platform', applies: 'app-restart',
    why: 'Launching again focuses the running window, or passes it --restart, --stop or --quit.',
    v2: 'electron/main.cjs:17-22,71,93-103',
  }),
  defineRule({
    id: 'app.startup.gatewayWaitMs', title: 'Wait for the gateway to answer at start', group,
    type: t.duration('ms', { min: 1000 }), default: 15000, level: 'advanced', applies: 'app-restart',
    why: 'The window and tray wait this long for the embedded gateway before showing it as starting.',
    v2: 'electron/main.cjs:300-308',
  }),
  defineRule({
    id: 'app.startup.onFailure', title: 'When the app fails to start', group,
    type: t.choice(['quitAndLog', 'showError']), default: 'quitAndLog', level: 'advanced', applies: 'app-restart',
    why: 'v2 writes the error to desktop.log and quits, with no dialog.',
    v2: 'electron/main.cjs:801-804',
  }),
  defineRule({
    id: 'app.dataDir.moveLegacy', title: 'Move the data of the old app name', group,
    type: t.switch(), default: true, level: 'advanced', applies: 'app-restart', setupSpecific: true,
    why: 'The app was renamed from Studio MCP Gateway; its first run moves the old studio-mcp-gateway folder across.',
    learnedFrom: { date: '2026-10-29' },
    v2: 'electron/main.cjs:24-50',
  }),
  defineRule({
    id: 'app.firstRun.seedConfig', title: 'Start from the shipped config', group,
    type: t.switch(), default: true, level: 'advanced', applies: 'app-restart',
    why: 'With no config yet, the app copies the example config.json into the data folder.',
    v2: 'electron/main.cjs:116-119',
  }),

  // ------------------------------------------------------- window and quit
  defineRule({
    id: 'app.window.closeAction', title: 'Closing the window', group,
    type: t.choice(['destroy', 'hide']), default: 'destroy', level: 'advanced',
    why: 'A closed window is destroyed, so a dashboard nobody looks at holds no memory and polls nothing.',
    learnedFrom: { date: '2026-11-18' },
    v2: 'electron/main.cjs:517-519,568',
  }),
  defineRule({
    id: 'app.window.quitWhenClosed', title: 'Quit when the window closes', group,
    type: t.switch(), default: false,
    why: 'Agents need the gateway while nobody looks at it, so the app keeps running in the tray; Quit is in the tray menu.',
    v2: 'electron/main.cjs:807',
  }),
  defineRule({
    id: 'app.quit.drainFirst', title: 'Finish calls in progress before quitting', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'Quitting from anywhere (tray, OS, installer) first lets running calls and uploads finish.',
    v2: 'electron/main.cjs:639-661,808-812',
  }),
  defineRule({
    id: 'app.quit.forceExitMs', title: 'Force the exit after quitting', group,
    type: t.duration('ms', { min: 0 }), default: 3000, level: 'advanced',
    why: 'A quit started by the OS was otherwise ignored after draining, and the process stayed up for good.',
    v2: 'electron/main.cjs:655-660',
  }),
  defineRule({
    id: 'app.window.externalLinksInBrowser', title: 'Open web links in the browser', group,
    type: t.switch(), default: true, safetyRail: true, level: 'platform',
    why: 'The app window never opens other sites; http(s) links go to the default browser.',
    v2: 'electron/main.cjs:550-553',
  }),
  defineRule({
    id: 'app.window.lockToDashboard', title: 'The window stays on the dashboard', group,
    type: t.switch(), default: true, safetyRail: true, level: 'platform',
    why: 'Navigation away from the dashboard address is blocked.',
    v2: 'electron/main.cjs:554-556',
  }),
  defineRule({
    id: 'app.window.reloadAfterFailMs', title: 'Reload the dashboard after a failed load', group,
    type: t.duration('ms', { min: 250 }), default: 1000, level: 'advanced', scopes: ['machine'],
    why: 'The gateway may be restarting; a device waits 5 s instead, for a hub that may be asleep.',
    v2: 'electron/main.cjs:557-566',
  }),

  // ------------------------------------------------------------------ tray
  defineRule({
    id: 'app.tray.pollMs', title: 'Tray refresh', group,
    type: t.duration('ms', { min: 1000 }), default: 5000, level: 'advanced',
    why: 'How often the tray icon, badge and tooltip are brought up to date.',
    v2: 'electron/main.cjs:626',
  }),
  defineRule({
    id: 'app.tray.clickOpensWindow', title: 'Clicking the tray icon opens the window', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'The tray is the way back to the dashboard after the window is closed.',
    v2: 'electron/main.cjs:622-623',
  }),
  defineRule({
    id: 'app.tray.menu', title: 'Tray menu', group,
    type: t.list('string'), level: 'advanced',
    default: ['signInAlerts', 'approvalsWaiting', 'openWindow', 'restartGateway', 'restartAllBackends', 'launchAtLogin', 'quit'],
    why: "The hub's tray menu, top to bottom; a device shows its connection, Permissions, Reload and Check for Updates instead of the restarts.",
    v2: 'electron/main.cjs:473-516',
  }),
  defineRule({
    id: 'app.badge.enabled', title: 'Show a badge on the app icon', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A taskbar overlay (Windows) or dock count (Mac) when something needs the user.',
    v2: 'electron/main.cjs:442-448',
  }),
  defineRule({
    id: 'app.badge.priority', title: 'What the badge shows first', group,
    type: t.list('string'), default: ['signIn', 'approvals'], level: 'advanced',
    why: 'A signed-out Studio beats waiting uploads, since nothing works until someone signs in; uploads being screened or running need nobody and show nothing.',
    v2: 'electron/main.cjs:394-411',
  }),

  // --------------------------------------------------------- notifications
  defineRule({
    id: 'app.notify.approval', title: 'Notify when an upload needs approval', group,
    type: t.switch(), default: true,
    why: 'A waiting upload holds up an agent; this is the one thing worth interrupting for (the taskbar button also flashes).',
    appliesTo: ['Approvals'],
    v2: 'electron/main.cjs:338-356',
  }),
  defineRule({
    id: 'app.notify.approvalOnDevices', title: 'Devices notify about approvals too', group,
    type: t.switch(), default: true, level: 'advanced', scopes: ['machine'],
    why: 'A device learns of new requests by polling and announces them when the count rises.',
    v2: 'electron/main.cjs:612-615',
  }),
  defineRule({
    id: 'app.notify.signIn', title: 'Notify when a Studio signs out', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A signed-out machine refuses every launch until someone signs in by hand.',
    v2: 'electron/main.cjs:421-436',
  }),
  defineRule({
    id: 'app.notify.updating', title: 'Notify when a device updates itself', group,
    type: t.switch(), default: true, level: 'advanced', scopes: ['machine'],
    why: 'The app quits and restarts to install; the notification says why it vanished.',
    v2: 'electron/main.cjs:772-774',
  }),

  // --------------------------------------------------------------- updates
  defineRule({
    id: 'updates.enabled', title: 'Fetch app updates', group,
    type: t.switch(), default: true, applies: 'app-restart',
    why: 'The hub fetches new releases so every paired device can update from it.',
    appliesTo: ['Updates'],
    v2: 'server.js:2972-2977 (updates.enabled)',
  }),
  defineRule({
    id: 'updates.repo', title: 'Release repository', group,
    type: t.text(), default: 'CountMyBands/roblox-agent-gateway', setupSpecific: true, applies: 'app-restart',
    why: 'Where releases come from; it is a private GitHub repository.',
    appliesTo: ['Updates'],
    v2: 'lib/updates.js:17 (updates.repo)',
  }),
  defineRule({
    id: 'updates.source', title: 'How the hub fetches releases', group,
    type: t.choice(['ghCli']), default: 'ghCli', level: 'platform', setupSpecific: true, applies: 'app-restart',
    why: "The repository is private, so the hub uses its own GitHub CLI login and devices never talk to GitHub.",
    v2: 'lib/updates.js:1-9,42-53',
  }),
  defineRule({
    id: 'updates.channel', title: 'Release channel', group,
    type: t.choice(['everyPushToMain']), default: 'everyPushToMain', level: 'advanced',
    why: 'Every change pushed to main is built and released to all devices within minutes; there is no slower channel yet.',
    v2: '.github/workflows/release.yml:9-23',
  }),
  defineRule({
    id: 'updates.checkMinutes', title: 'Hub checks for releases every', group,
    type: t.duration('min', { min: 1 }), default: 10, level: 'advanced',
    why: 'New releases reach the hub within this long.',
    v2: 'lib/updates.js:18 (updates.checkMinutes)',
  }),
  defineRule({
    id: 'updates.keepVersions', title: 'Releases kept on the hub', group,
    type: t.number({ min: 1 }), default: 2, level: 'advanced',
    why: 'The current and previous release stay available to devices; older ones are deleted.',
    v2: 'lib/updates.js:19,127-128 (updates.keepVersions)',
  }),
  defineRule({
    id: 'updates.fetchTimeoutMs', title: 'Release download timeout', group,
    type: t.duration('ms', { min: 1000 }), default: 600000, level: 'advanced',
    why: 'A hung GitHub CLI call is stopped after this.',
    v2: 'lib/updates.js:48-53',
  }),
  defineRule({
    id: 'updates.hub.selfUpdate', title: 'The hub updates itself', group,
    type: t.switch(), default: false, level: 'advanced', setupSpecific: true,
    why: 'The hub runs from a development checkout and is updated by hand (npm run update), never automatically.',
    v2: 'docs/DEVICES.md:118-122; scripts/update.mjs',
  }),
  defineRule({
    id: 'updates.devices.autoInstall', title: 'Devices install updates without asking', group,
    type: t.switch(), default: true, scopes: ['machine'],
    why: 'Keeps every device on the same version as the hub; the app downloads, quits, swaps itself and restarts.',
    appliesTo: ['Updates'],
    v2: 'electron/updater.cjs:118-162',
  }),
  defineRule({
    id: 'updates.devices.firstCheckMs', title: 'First device update check after start', group,
    type: t.duration('ms', { min: 0 }), default: 60000, level: 'advanced', scopes: ['machine'],
    why: 'Lets the app settle before it may quit to update.',
    v2: 'electron/updater.cjs:172-177',
  }),
  defineRule({
    id: 'updates.devices.checkMinutes', title: 'Devices check for updates every', group,
    type: t.duration('min', { min: 1 }), default: 15, level: 'advanced', scopes: ['machine'],
    why: "The hub's Update now button checks at once; otherwise devices poll the hub this often.",
    v2: 'electron/updater.cjs:172-177; electron/main.cjs:776',
  }),
  defineRule({
    id: 'updates.devices.verifySha256', title: 'Check each download against its hash', group,
    type: t.switch(), default: true, safetyRail: true, level: 'platform',
    why: 'A corrupt or swapped download is never installed (this checks integrity, not who built it).',
    v2: 'electron/updater.cjs:136-143; lib/updates.js:116-119',
  }),
  defineRule({
    id: 'updates.devices.macRollback', title: 'Roll back a failed Mac update', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'The old app bundle is kept aside and put back if the new one cannot be installed (Windows has no rollback in v2).',
    v2: 'electron/updater.cjs:68-97',
  }),

  // ---------------------------------------------------------- Mac signing
  defineRule({
    id: 'mac.signing.mode', title: 'How the Mac app is signed', group,
    type: t.choice(['localIdentity', 'adHoc']), default: 'localIdentity', level: 'advanced', scopes: ['machine'], applies: 'app-restart',
    why: "Each Mac signs the app with its own local certificate, so the privacy permissions macOS granted survive updates.",
    learnedFrom: { ref: '242c870' },
    v2: 'electron/mac-signing.cjs:85-109; electron/mac/sign-app.sh',
  }),
  defineRule({
    id: 'mac.signing.retryMinutes', title: 'Retry signing a build after', group,
    type: t.duration('min', { min: 1 }), default: 30, level: 'advanced', scopes: ['machine'],
    why: 'A Mac that cannot sign keeps running unsigned instead of restarting forever.',
    v2: 'electron/mac-signing.cjs:13-15',
  }),
  defineRule({
    id: 'mac.signing.reopenHidden', title: 'Reopen hidden after signing', group,
    type: t.switch(), default: true, level: 'advanced', scopes: ['machine'],
    why: 'The app quits to be re-signed and comes back in the tray, not in the user\'s face.',
    v2: 'electron/mac-signing.cjs:72-79',
  }),
];
