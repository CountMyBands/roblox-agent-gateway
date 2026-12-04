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
    id: 'app.gpu', title: 'Use the graphics card', group,
    type: t.switch(), default: false, level: 'advanced', applies: 'app-restart', scopes: ['machine'],
    why: 'The dashboard is tables and text; software drawing saves about 200 MB.',
    learnedFrom: { date: '2026-11-18' },
    v2: 'electron/main.cjs:14-16',
  }),

  // ------------------------------------------------------- window and quit
  defineRule({
    id: 'app.window.quitWhenClosed', title: 'Quit when the window closes', group,
    type: t.switch(), default: false,
    why: 'Agents need the gateway while nobody looks at it, so the app keeps running in the tray; Quit is in the tray menu.',
    v2: 'electron/main.cjs:807',
  }),

  // ------------------------------------------------------------------ tray
  defineRule({
    id: 'app.badge.enabled', title: 'Show a badge on the app icon', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A taskbar overlay (Windows) or dock count (Mac) when something needs the user.',
    v2: 'electron/main.cjs:442-448',
  }),

  // --------------------------------------------------------- notifications
  defineRule({
    id: 'app.notify.approval', title: 'Notify when an upload needs approval', group,
    type: t.switch(), default: true, scopes: ['machine'],
    why: 'A waiting upload holds up an agent; this is the one thing worth interrupting for (the taskbar button also flashes). Paired devices notify too, unless turned off on that machine.',
    appliesTo: ['Approvals'],
    v2: 'electron/main.cjs:338-356; devices: electron/main.cjs:612-615 (was app.notify.approvalOnDevices)',
  }),
  defineRule({
    id: 'app.notify.signIn', title: 'Notify when a machine signs out', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A signed-out machine refuses every launch until someone signs in by hand, so the app shows a "Sign in needed" notification, tray item and badge.',
    appliesTo: ['tray', 'notifications'],
    v2: 'electron/main.cjs:404, 420-439 (signed-out badge beats pending approvals)',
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
    type: t.switch(), default: true, setupSpecific: true, applies: 'app-restart',
    why: 'The hub fetches new releases so every paired device can update from it.',
    learnedFrom: { ref: '3c6e053' },
    appliesTo: ['Updates'],
    v2: 'server.js:2965-2977 (updates.enabled)',
  }),
  defineRule({
    id: 'updates.repo', title: 'Release repository', group,
    type: t.text(), default: 'CountMyBands/roblox-agent-gateway', setupSpecific: true, applies: 'app-restart',
    why: 'Where the hub looks for new app releases, through its own GitHub CLI login; it is a private GitHub repository.',
    appliesTo: ['Updates'],
    v2: 'lib/updates.js:17 (updates.repo)',
  }),
  defineRule({
    id: 'updates.hub.selfUpdate', title: 'The hub updates itself', group,
    type: t.switch(), default: false, level: 'advanced', setupSpecific: true,
    why: 'The hub runs from a development checkout and is updated by hand (npm run update), never automatically.',
    v2: 'docs/DEVICES.md:118-122; scripts/update.mjs',
  }),
];
