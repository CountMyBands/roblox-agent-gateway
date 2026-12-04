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
  defineRule({
    id: 'network.v3DevPort', title: 'Port while built beside the live gateway', group,
    fixed: true,
    type: t.number({ min: 1, max: 65535, nullable: true }), default: 5747,
    why: 'v3 listens here during development so it never takes the live gateway\'s port; cut-over empties it so the gateway port is used.',
    learnedFrom: { ref: 'docs/REBUILD-PLAN.md §6.1' },
    applies: 'app-restart', level: 'advanced',
    appliesTo: ['mcp', 'activity'],
    v2: 'none: new in v3',
  }),
  defineRule({
    id: 'network.gatewayInternalPort', title: 'Gateway port behind the doorway', group,
    fixed: true,
    type: t.number({ min: 1, max: 65535, nullable: true }), default: null,
    why: 'With the doorway in front, the gateway itself listens here; empty means the gateway port + 1.',
    applies: 'app-restart', level: 'advanced',
    v2: 'electron/main.cjs:130 (doorway.gatewayPort || port + 1); server.js:2982 (STUDIO_GATEWAY_LISTEN_PORT)',
  }),
  defineRule({
    id: 'network.relayInternalPort', title: 'Relay port behind the doorway', group,
    fixed: true,
    type: t.number({ min: 1, max: 65535, nullable: true }), default: null,
    why: 'With the doorway in front, the relay itself listens here; empty means the relay port + 1 (gateway port + 4).',
    applies: 'app-restart', level: 'advanced',
    v2: 'electron/main.cjs:131 (doorway.relayPort || relayPort + 1); server.js:2983 (STUDIO_GATEWAY_RELAY_LISTEN_PORT)',
  }),
  defineRule({
    id: 'network.loopbackOnly', title: 'Gateway, relay and doorway listen on this PC only', group,
    fixed: true,
    type: t.switch(), default: true, safetyRail: true,
    why: 'The agent endpoint, dashboard and relay bind to 127.0.0.1, so nothing else on the network reaches them except through Tailscale serve; remote Studios reach the relay through an SSH forward or Tailscale, never the open LAN.',
    applies: 'app-restart', level: 'advanced',
    appliesTo: ['mcp', 'dashboard', 'copy_instance', 'paste_instance', 'insert_instance'],
    v2: 'server.js:3116, 3119 (relay), 3272; lib/doorway.mjs:28',
  }),
  defineRule({
    id: 'network.jsonBodyLimitBytes', title: 'Largest dashboard or MCP request', group,
    fixed: true,
    type: t.number({ unit: 'bytes', min: 1024 }), default: 1048576,
    why: 'Bounds the size of a JSON request to the gateway port (large payloads go through the relay).',
    applies: 'app-restart', level: 'advanced',
    v2: 'server.js:3012',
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
    id: 'network.guard.loopbackHost', title: 'Answer only to 127.0.0.1 or localhost', group,
    fixed: true,
    type: t.switch(), default: true, safetyRail: true,
    why: 'A web page that rebinds its own name to this PC is refused, because its Host header names another site.',
    learnedFrom: { ref: 'e95f30d' },
    applies: 'immediately', level: 'advanced',
    agentText: 'Refused: the dashboard answers only to 127.0.0.1 or localhost.',
    appliesTo: ['dashboard'],
    v2: 'lib/request-guard.js:22, 72-73',
  }),
  defineRule({
    id: 'network.guard.sameOrigin', title: 'Changes only from the dashboard\'s own page', group,
    fixed: true,
    type: t.switch(), default: true, safetyRail: true,
    why: 'A change request whose Origin is another site is refused, so no web page can post forms to the gateway.',
    learnedFrom: { ref: 'e95f30d' },
    applies: 'immediately', level: 'advanced',
    agentText: 'Refused: changes are accepted only from the dashboard itself.',
    appliesTo: ['dashboard'],
    v2: 'lib/request-guard.js:74-80',
  }),
  defineRule({
    id: 'network.guard.dashboardToken', title: 'Admin actions need the dashboard\'s token', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'Agents run on this PC too, so approving uploads, reading secrets and every other change needs a per-launch token only the dashboard window holds.',
    applies: 'immediately', level: 'essential',
    agentText: 'Refused: only the Roblox Agent Gateway window can do this.',
    appliesTo: ['dashboard'],
    v2: 'lib/dashboard-auth.js (working tree, new per launch, header x-rag-dashboard or HttpOnly cookie); lib/request-guard.js:49-55, 81; server.js:44, 3007',
  }),

  // ------------------------------------------------------------ doorway (holds requests across restarts)
  defineRule({
    id: 'network.doorway.enabled', title: 'Hold requests across restarts', group,
    fixed: true,
    type: t.switch(), default: true,
    why: 'A small front door owns the public ports, so a gateway restart looks like a short pause to agents instead of an error.',
    learnedFrom: { ref: '72de798' },
    applies: 'app-restart', level: 'advanced',
    v2: 'electron/main.cjs:126 (doorway.enabled); lib/doorway.mjs',
  }),
  defineRule({
    id: 'network.doorway.holdMs', title: 'Hold a request for up to', group,
    fixed: true,
    type: t.duration('ms', { min: 0 }), default: 120000,
    why: 'How long a request may wait for the gateway to come back during a restart.',
    learnedFrom: { ref: '72de798' },
    applies: 'app-restart', level: 'advanced',
    agentText: 'Roblox Agent Gateway did not come back within {seconds}s. Is the desktop app running?',
    v2: 'lib/doorway.mjs:29, 210; electron/main.cjs:132 (doorway.holdSeconds)',
  }),
  defineRule({
    id: 'network.doorway.warmMs', title: 'After a restart, wait for machines up to', group,
    fixed: true,
    type: t.duration('ms', { min: 0 }), default: 30000,
    why: 'Agent calls wait until machines have reconnected, so the first call after a restart doesn\'t find them missing.',
    applies: 'app-restart', level: 'advanced',
    v2: 'lib/doorway.mjs:30, 85-95 (polls /api/status until no machine is connecting)',
  }),
  defineRule({
    id: 'network.doorway.orphanExitMs', title: 'Doorway quits with no gateway after', group,
    fixed: true,
    type: t.duration('ms', { min: 0 }), default: 1800000,
    why: 'A doorway left behind with no gateway and nobody waiting exits on its own.',
    applies: 'app-restart', level: 'advanced',
    v2: 'lib/doorway.mjs:31, 262-271',
  }),
  defineRule({
    id: 'network.doorway.maxBodyBytes', title: 'Largest request the doorway holds', group,
    fixed: true,
    type: t.number({ unit: 'bytes', min: 1024 }), default: 314572800,
    why: 'Must stay above the relay\'s largest copy (256 MB) so copies pass through.',
    applies: 'app-restart', level: 'advanced',
    v2: 'lib/doorway.mjs:32',
  }),
  defineRule({
    id: 'network.doorway.retryMs', title: 'Doorway retries the gateway every', group,
    fixed: true,
    type: t.duration('ms', { min: 10 }), default: 250,
    why: 'How often a held request checks whether the gateway is back.',
    applies: 'app-restart', level: 'advanced',
    v2: 'lib/doorway.mjs:33',
  }),
  defineRule({
    id: 'network.doorway.neverReplayChanges', title: 'Never resend a change after a restart', group,
    fixed: true,
    type: t.switch(), default: true, safetyRail: true,
    why: 'Only reads are replayed; a lost upload or tool call is answered "may or may not have run" so it never runs twice.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'advanced',
    agentText: 'The gateway stopped while handling this request ({why}); it may or may not have run. Check the result before retrying.',
    v2: 'lib/doorway.mjs:11-16, 201-205',
  }),
];
