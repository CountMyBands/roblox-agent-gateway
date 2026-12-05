// @ts-check
// The desktop app: whether it starts at login on each machine. The tray,
// badges, notifications, closing versus quitting and updates are fixed in
// src/constants/app.js. v2: electron/*.cjs and lib/updates.js.
import { defineRule, t } from '../define.js';

const group = 'app';

export default [
  // Read by the desktop app (app/shell.js syncLaunchAtLogin) for its own machine; on the
  // machine page's Connection section (dashboard/views/settings.js, bug hunt G13).
  defineRule({
    id: 'app.launchAtLogin', title: 'Start at login', group,
    type: t.switch(), default: false, scopes: ['machine'],
    why: 'The gateway only works while the app runs; off until the user ticks it (the Mac installer adds a login item).',
    appliesTo: ['Tray'],
    v2: 'electron/main.cjs:450-463,509-511; scripts/install-device.mjs:139-147',
  }),
];
