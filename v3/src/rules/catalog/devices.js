// @ts-check
// Paired devices: the companion app on each machine, its link to the hub,
// pairing and tokens, what a device may change, and how devices get app
// updates. Defaults are v2's code defaults (lib/devices.js,
// lib/request-guard.js, client/rag-client.mjs, electron/main.cjs,
// electron/updater.cjs, lib/updates.js).
import { defineRule, t } from '../define.js';

const group = 'devices';
const views = ['Devices', 'list_devices'];

export default [
  // ---------------------------------------------------------------- the device port
  defineRule({
    id: 'devices.port', title: 'Device port', group,
    type: t.number({ min: 1, max: 65535 }), default: 4760, applies: 'app-restart', level: 'advanced',
    why: 'Companion apps and remote dashboards reach the hub on this port.',
    learnedFrom: { ref: '3c6e053' },
    appliesTo: [...views, 'machine_screenshot', 'dashboard'], v2: 'lib/devices.js:26-27 (devices.port); server.js:2935-2943 (env STUDIO_GATEWAY_DEVICE_PORT)',
  }),
  defineRule({
    id: 'devices.allowLan', title: 'Devices may connect over the LAN', group,
    type: t.switch(), default: true, setupSpecific: true, applies: 'immediately', level: 'essential',
    why: 'Fastest at home, but it opens the device port to the local network (a token is still needed).',
    learnedFrom: { ref: '8b1bb59' },
    appliesTo: [...views, 'dashboard'], v2: 'lib/devices.js:33-34, 581-584, 700-706 (allowLan; devices.json wins; dashboard toggle re-listens at once)',
  }),
  defineRule({
    id: 'devices.tailscale.publish', title: 'Publish on your tailnet', group,
    type: t.switch(), default: true, setupSpecific: true, applies: 'app-restart', level: 'essential',
    why: "Runs 'tailscale serve' at start so devices can reach the hub away from home and remote Studios can reach the copy relay; it changes this PC's Tailscale settings.",
    learnedFrom: { ref: '3c6e053' },
    appliesTo: [...views, 'dashboard', 'copy_instance', 'paste_instance', 'insert_instance'], v2: 'lib/devices.js:705-718, 749; server.js:757,1093-1096, 2938, 2944, 2953-2966 (devices.tailscale / transfer.tailscale; was also transfer.tailscale.publish)',
  }),

  // ---------------------------------------------------------------- pairing and tokens
  defineRule({
    id: 'devices.pairOnlyFromHub', title: 'Pair devices only from the hub PC', group,
    type: t.switch(), default: true, safetyRail: true, level: 'essential',
    why: 'A paired device cannot mint tokens for other devices.',
    learnedFrom: { ref: '3c6e053' },
    agentText: 'Pair a device from the hub PC itself.',
    appliesTo: views, v2: 'lib/devices.js:789, 795; lib/request-guard.js:38',
  }),

  // ---------------------------------------------------------------- what a device may change
  defineRule({
    id: 'devices.canApprove', title: 'Can approve uploads', group,
    type: t.switch(), default: false, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: 'On: this machine can approve or decline every upload. Off: its dashboard is view-only. Only the hub can change this.',
    learnedFrom: { date: '2026-12-04', ref: "the user: 'If the device has permission to approve uploads it can approve all uploads.'" },
    appliesTo: [...views, 'Uploads'], v2: 'lib/devices.js:112,125 (canApprove, uncommitted); lib/request-guard.js:98',
  }),

  // ---------------------------------------------------------------- the link
  defineRule({
    id: 'devices.shareSystemInfo', title: 'Devices report system info', group,
    type: t.switch(), default: true, scopes: ['machine'], level: 'advanced',
    why: 'Host name, user name, CPU, memory and uptime are sent to the hub for list_devices.',
    appliesTo: views, v2: 'client/rag-client.mjs:48-64',
  }),

  // ---------------------------------------------------------------- app updates on devices
  defineRule({
    id: 'devices.updates.autoInstall', title: 'Install device updates without asking', group,
    type: t.switch(), default: true, scopes: ['machine'], level: 'essential',
    why: 'Keeps every device on the same version as the hub: a newer version is downloaded, verified and installed, and the app restarts by itself.',
    appliesTo: ['Devices', 'Updates'], v2: 'electron/updater.cjs:118-162',
  }),
];
