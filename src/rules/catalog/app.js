// @ts-check
// The desktop app: whether it starts at login on each machine, its
// notifications, whether closing its window quits it, and where the hub gets
// app releases for paired devices. The tray and badges are fixed in
// src/constants/app.js.
// v2: electron/*.cjs and lib/updates.js.
import { defineRule, t } from '../define.js';
import { UPDATES_REPO } from '../../constants/app.js';

const group = 'app';

export default [
  // Read by the desktop app (app/shell.js syncLaunchAtLogin) for its own machine; on the
  // machine page's Connection section (dashboard/views/settings.js, bug hunt G13).
  defineRule({
    id: 'app.launchAtLogin', title: 'Start at login', group,
    type: t.switch(), default: true, scopes: ['machine'],
    why: "The gateway only works while the app runs, and a machine is reached only through its app, so it starts at login on every machine (the hub and each paired one) until it is turned off here (the user, 2026-12-09).",
    appliesTo: ['Tray'],
    v2: 'electron/main.cjs:450-463,509-511; scripts/install-device.mjs:139-147',
  }),
  // Read by the app shell when it starts the hub (app/releases.js).
  defineRule({
    id: 'updates.enabled', title: 'Get app updates for devices', group,
    type: t.switch(), default: true, applies: 'app-restart', level: 'advanced',
    why: "The hub fetches the release of its own version so every paired machine's app can update from it; devices never reach GitHub themselves. Off: devices are updated by hand.",
    appliesTo: ['Devices', 'Updates'], v2: 'server.js:2965-2977 (updates.enabled)',
  }),
  defineRule({
    id: 'updates.repo', title: 'Release repository', group,
    type: t.text(), default: UPDATES_REPO, applies: 'app-restart', level: 'advanced',
    why: "The GitHub repository (owner/name) the hub fetches releases from, with this PC's GitHub CLI login.",
    appliesTo: ['Devices', 'Updates'], v2: 'lib/updates.js:17 (updates.repo)',
  }),
  // Desktop notifications, read by the app (app/shell.js) for its own machine, like app.launchAtLogin. Each app has its
  // own: no value for every machine, and Settings shows them only for the app it is open in (General, the user 2026-12-30).
  defineRule({
    id: 'app.notify.approval', title: 'Notify: upload needs approval', group,
    type: t.switch(), default: true, scopes: ['machine'],
    why: 'A waiting upload holds up an agent, so the app notifies and flashes its taskbar button. Only on machines that can approve.',
    applies: 'immediately', level: 'advanced',
    appliesTo: ['Approvals', 'Tray'],
    v2: 'electron/main.cjs:338-356, 612-615 (app.notify.approval, app.notify.approvalOnDevices)',
  }),
  defineRule({
    id: 'app.notify.signIn', title: 'Notify: Studio signed out', group,
    type: t.switch(), default: true, scopes: ['machine'],
    why: 'A signed-out Studio refuses every launch until someone signs in by hand. The tray and badge say so either way.',
    applies: 'immediately', level: 'advanced',
    appliesTo: ['Tray'],
    v2: 'electron/main.cjs:404, 420-439 (app.notify.signIn)',
  }),
  defineRule({
    id: 'app.notify.updating', title: 'Notify: app is updating', group,
    type: t.switch(), default: true, scopes: ['machine'],
    why: 'The app quits and restarts to install an update; the notification says why it vanished.',
    applies: 'immediately', level: 'advanced',
    appliesTo: ['Updates'],
    v2: 'electron/main.cjs:772-774 (app.notify.updating)',
  }),
  defineRule({
    id: 'app.notify.failure', title: 'Notify: serious failure', group,
    type: t.switch(), default: true, scopes: ['machine'],
    why: "Out of memory, the gateway stopping unexpectedly, a saved file that can't be read or an update that did not install: nothing else says so. Each is told once and stays under Activity › Problems.",
    applies: 'immediately', level: 'advanced',
    appliesTo: ['Tray', 'Activity'],
    v2: 'none: new in v3',
  }),
  defineRule({
    id: 'app.notify.overload', title: 'Notify: machine overloaded', group,
    type: t.switch(), default: true, scopes: ['machine'],
    why: 'A machine whose processor or memory stays full makes everything on it crawl. Each time one starts is told once; Devices shows it for as long as it lasts.',
    learnedFrom: { date: '2026-12-29', ref: 'the user: "notifications or like a status thing that says when the device is overloaded"' },
    applies: 'immediately', level: 'advanced',
    appliesTo: ['Tray', 'Devices'],
    v2: 'none: new in v3',
  }),
  // Read by the app (app/shell.js, its own switches) for its own machine, when its last window closes.
  defineRule({
    id: 'app.window.quitWhenClosed', title: 'Quit when the window closes', group,
    type: t.switch(), default: false, scopes: ['global', 'machine'], level: 'advanced',
    why: "Agents reach the gateway only while the app runs, so closing its window leaves it running in the tray; Quit is in the tray menu. On: closing the window quits the app, and agents can't reach this machine until it starts again.",
    learnedFrom: { date: '2026-12-08', ref: 'was the constant APP_WINDOW_QUIT_WHEN_CLOSED (a setting until 2026-12-04); the user 2026-12-08: a setting again' },
    applies: 'immediately',
    appliesTo: ['Tray'],
    v2: 'electron/main.cjs:807 (app.window.quitWhenClosed)',
  }),
];
