// @ts-check
// The desktop app: whether it starts at login on each machine, and where the
// hub gets app releases for paired devices. The tray, badges, notifications
// and closing versus quitting are fixed in src/constants/app.js.
// v2: electron/*.cjs and lib/updates.js.
import { defineRule, t } from '../define.js';
import { UPDATES_REPO } from '../../constants/app.js';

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
];
