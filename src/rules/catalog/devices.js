// @ts-check
// Paired devices: whether devices may reach the hub over the LAN or the
// tailnet, and which machines may approve uploads. The device port, pairing,
// system info and device updates are fixed in src/constants/devices.js.
import { defineRule, t } from '../define.js';

const group = 'devices';
const views = ['Devices', 'list_devices'];

export default [
  defineRule({
    id: 'devices.allowLan', title: 'Devices may connect over the LAN', group,
    type: t.switch(), default: true, applies: 'immediately', safetyRail: true, level: 'essential',
    why: 'Fastest at home, but it opens the device port to the local network (a token is still needed); off keeps devices on the tailnet.',
    learnedFrom: { ref: '8b1bb59' },
    appliesTo: [...views, 'dashboard'], v2: 'lib/devices.js:33-34, 581-584, 700-706 (allowLan; devices.json wins; dashboard toggle re-listens at once)',
  }),
  defineRule({
    id: 'devices.tailscalePublish', title: 'Publish on your tailnet', group,
    type: t.switch(), default: true, applies: 'app-restart', level: 'essential',
    why: "At start the hub runs 'tailscale serve' for its device port and copy relay, so devices away from home and Studios on other machines reach it over your tailnet. It changes this PC's Tailscale settings; off keeps the hub on the LAN and SSH.",
    appliesTo: [...views, 'dashboard', 'copy_instance', 'paste_instance', 'insert_instance'],
    v2: 'lib/devices.js:705-718, 749; server.js:757,1093-1096, 2938, 2944, 2953-2966 (devices.tailscale / transfer.tailscale)',
  }),
  defineRule({
    id: 'devices.canApprove', title: 'Can approve uploads', group,
    type: t.switch(), default: false, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: 'On: this machine can approve or decline every upload. Off: its dashboard is view-only. Only the hub can change this.',
    learnedFrom: { date: '2026-12-04', ref: "The user: 'If the device has permission to approve uploads it can approve all uploads.'" },
    appliesTo: [...views, 'Uploads'], v2: 'lib/devices.js:112,125 (canApprove, uncommitted); lib/request-guard.js:98',
  }),
];
