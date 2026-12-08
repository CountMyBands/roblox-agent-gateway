// @ts-check
// Network: the port agents and the dashboard use. The LAN address, the
// dashboard token guard and the doorway are fixed in
// src/constants/network.js; the LAN switch for devices is in devices.js.
import { defineRule, t } from '../define.js';

const group = 'network';

export default [
  defineRule({
    id: 'network.port', title: 'Gateway port', group,
    type: t.number({ min: 1, max: 65535 }), default: 4747, safetyRail: true,
    why: 'Agents connect to http://127.0.0.1:<port>/mcp and the dashboard is served on the same port; change it if another program holds it.',
    applies: 'app-restart', level: 'essential',
    appliesTo: ['mcp', 'dashboard'],
    v2: 'server.js:752, 2982, 3272; electron/main.cjs:122 (config.port)',
  }),
];
