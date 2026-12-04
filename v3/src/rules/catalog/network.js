// @ts-check
// Network: the ports the gateway listens on, the hub's LAN address, who may
// call the admin API, and the doorway that holds requests across restarts.
// The device port, LAN switch, Tailscale publishing and device tokens are in
// devices.js.
import { defineRule, t } from '../define.js';

const group = 'network';

export default [
  // ------------------------------------------------------------ ports
  defineRule({
    id: 'network.port', title: 'Gateway port', group,
    type: t.number({ min: 1, max: 65535 }), default: 4747,
    why: 'Agents connect to http://127.0.0.1:<port>/mcp and the dashboard is served on the same port.',
    applies: 'app-restart', level: 'essential',
    appliesTo: ['mcp', 'dashboard'],
    v2: 'server.js:752, 2982, 3272; electron/main.cjs:122 (config.port)',
  }),

  // ------------------------------------------------------------ LAN
  defineRule({
    id: 'network.lan.address', title: 'LAN address', group,
    type: { ...t.text(), nullable: true }, default: null,
    why: 'The address other machines reach the hub at; empty picks the first private IPv4 on a real adapter, wired and Wi-Fi first.',
    applies: 'app-restart', level: 'platform',
    v2: 'lib/devices.js:48-61 (10/8, 192.168/16, 172.16-31; Ethernet / Wi-Fi / en<n> first)',
  }),

  // ------------------------------------------------------------ who may call the admin API
  defineRule({
    id: 'network.guard.dashboardToken', title: 'Admin actions need the dashboard\'s token', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'Agents run on this PC too, so approving uploads, reading secrets and every other change needs a per-launch token only the dashboard window holds.',
    applies: 'immediately', level: 'essential',
    agentText: 'Refused: only the Roblox Agent Gateway window can do this.',
    appliesTo: ['dashboard'],
    v2: 'lib/dashboard-auth.js (working tree, new per launch, header x-rag-dashboard or HttpOnly cookie); lib/request-guard.js:49-55, 81; server.js:44, 3007',
  }),
];
