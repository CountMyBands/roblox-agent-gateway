// @ts-check
// Network: the ports the gateway listens on, what is reachable from other
// machines (LAN, Tailscale), who may call the admin API, paired devices'
// tokens, and the doorway that holds requests across restarts.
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
    id: 'network.gatewayInternalPort', title: 'Gateway port behind the doorway', group,
    type: t.number({ min: 1, max: 65535, nullable: true }), default: null,
    why: 'With the doorway in front, the gateway itself listens here; empty means the gateway port + 1.',
    applies: 'app-restart', level: 'advanced',
    v2: 'electron/main.cjs:130 (doorway.gatewayPort || port + 1); server.js:2982 (STUDIO_GATEWAY_LISTEN_PORT)',
  }),
  defineRule({
    id: 'network.relayInternalPort', title: 'Relay port behind the doorway', group,
    type: t.number({ min: 1, max: 65535, nullable: true }), default: null,
    why: 'With the doorway in front, the relay itself listens here; empty means the relay port + 1 (gateway port + 4).',
    applies: 'app-restart', level: 'advanced',
    v2: 'electron/main.cjs:131 (doorway.relayPort || relayPort + 1); server.js:2983 (STUDIO_GATEWAY_RELAY_LISTEN_PORT)',
  }),
  defineRule({
    id: 'network.devicePort', title: 'Device port', group,
    type: t.number({ min: 1, max: 65535 }), default: 4760,
    why: 'Paired machines and their dashboards reach the hub on this port.',
    learnedFrom: { ref: '3c6e053' },
    applies: 'app-restart', level: 'advanced',
    appliesTo: ['list_devices', 'machine_screenshot', 'dashboard'],
    v2: 'lib/devices.js:27; server.js:2941-2943 (devices.port, env STUDIO_GATEWAY_DEVICE_PORT)',
  }),
  defineRule({
    id: 'network.loopbackOnly', title: 'Gateway, relay and doorway listen on this PC only', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'The agent endpoint, dashboard and relay bind to 127.0.0.1, so nothing else on the network reaches them except through Tailscale serve.',
    applies: 'app-restart', level: 'advanced',
    v2: 'server.js:3116, 3272; lib/doorway.mjs:28',
  }),
  defineRule({
    id: 'network.jsonBodyLimitBytes', title: 'Largest dashboard or MCP request', group,
    type: t.number({ unit: 'bytes', min: 1024 }), default: 1048576,
    why: 'Bounds the size of a JSON request to the gateway port (large payloads go through the relay).',
    applies: 'app-restart', level: 'advanced',
    v2: 'server.js:3012',
  }),

  // ------------------------------------------------------------ LAN
  defineRule({
    id: 'network.lan.allow', title: 'Listen on the local network', group,
    type: t.switch(), default: true, setupSpecific: true,
    why: 'Lets paired machines at home reach the hub over the LAN; each still needs its device token.',
    learnedFrom: { ref: '8b1bb59' },
    applies: 'immediately', level: 'essential',
    appliesTo: ['dashboard', 'devices'],
    v2: 'lib/devices.js:33-34, 581-584 (devices.allowLan, also in <data>/devices.json)',
  }),
  defineRule({
    id: 'network.lan.address', title: 'LAN address', group,
    type: { ...t.text(), nullable: true }, default: null,
    why: 'The address other machines reach the hub at; empty picks the first private IPv4 on a real adapter, wired and Wi-Fi first.',
    applies: 'app-restart', level: 'platform',
    v2: 'lib/devices.js:48-61 (10/8, 192.168/16, 172.16-31; Ethernet / Wi-Fi / en<n> first)',
  }),
  defineRule({
    id: 'network.lan.skipAdapters', title: 'Adapters never used for the LAN', group,
    type: t.list('string'), default: ['vEthernet', 'VirtualBox', 'VMware', 'WSL', 'Hyper-V', 'Tailscale', 'Loopback', 'docker', 'utun', 'bridge'],
    why: 'Virtual, VPN and loopback adapters have private addresses that other machines can\'t reach.',
    applies: 'app-restart', level: 'platform',
    v2: 'lib/devices.js:52',
  }),
  defineRule({
    id: 'network.devices.routeOrder', title: 'Order devices try the hub\'s addresses', group,
    type: t.list('string'), default: ['lan', 'tailscale', 'manual'],
    why: 'The LAN is the shortest path at home, so devices try it before Tailscale.',
    applies: 'immediately', level: 'advanced',
    v2: 'lib/devices.js:214-219',
  }),
  defineRule({
    id: 'network.devices.hubUrlOrder', title: 'Hub address handed to devices', group,
    type: t.list('string'), default: ['tailscale', 'lan'],
    why: 'The fallback address given to a device prefers Tailscale, which also works away from home.',
    applies: 'immediately', level: 'advanced',
    v2: 'lib/devices.js:225-228',
  }),

  // ------------------------------------------------------------ Tailscale
  defineRule({
    id: 'network.tailscale.publishDevicePort', title: 'Publish the device port on Tailscale', group,
    type: t.switch(), default: true, setupSpecific: true,
    why: 'Runs tailscale serve at startup so paired machines can reach the hub and its dashboard over the whole tailnet; it stays published across restarts until the app quits.',
    learnedFrom: { ref: '3c6e053' },
    applies: 'app-restart', level: 'essential',
    appliesTo: ['dashboard', 'devices'],
    v2: 'server.js:2944, 2956-2966; lib/devices.js:710-713, 749 (off when devices.tailscale or transfer.tailscale is false)',
  }),

  // ------------------------------------------------------------ who may call the admin API
  defineRule({
    id: 'network.guard.loopbackHost', title: 'Answer only to 127.0.0.1 or localhost', group,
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

  // ------------------------------------------------------------ paired devices
  defineRule({
    id: 'network.devices.hubOnlyRoutes', title: 'Things only the hub PC can do', group,
    type: t.list('string'), safetyRail: true,
    default: ['reveal keys and cookie', 'change upload accounts', 'change upload settings', 'add, edit or remove machines', 'device settings, pairing and routes', 'add Rojo projects or install the plugin', 'quit'],
    why: 'A paired device can run agents and view the dashboard, but secrets and the commands the hub runs stay with the hub.',
    learnedFrom: { ref: 'e95f30d, 3c6e053' },
    applies: 'immediately', level: 'advanced',
    agentText: 'Refused: only the hub PC itself can do this.',
    appliesTo: ['dashboard', 'devices'],
    v2: 'lib/request-guard.js:27-42, 88-90 (HUB_ONLY)',
  }),
  defineRule({
    id: 'network.devices.changesNeedBearer', title: 'Device changes need the token header', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'A device\'s cookie rides along on any site\'s form post, so changes from a device need the Authorization header its app sends.',
    learnedFrom: { ref: '3c6e053' },
    applies: 'immediately', level: 'advanced',
    v2: 'lib/request-guard.js:91; lib/devices.js:519-523',
  }),
  defineRule({
    id: 'network.devices.pairFromHubOnly', title: 'Pair devices only from the hub', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'A paired device can never mint tokens for other devices.',
    learnedFrom: { ref: '3c6e053' },
    applies: 'immediately', level: 'advanced',
    v2: 'lib/devices.js:789, 795',
  }),
  defineRule({
    id: 'network.devices.trustLocalClient', title: 'Trust this PC\'s own client', group,
    type: t.switch(), default: true,
    why: 'The client the hub starts for itself gets a token without pairing.',
    applies: 'app-restart', level: 'advanced',
    v2: 'lib/devices.js:429',
  }),
  defineRule({
    id: 'network.devices.maxTokensPerDevice', title: 'Tokens kept per device', group,
    type: t.number({ min: 1 }), default: 8,
    why: 'Old tokens are dropped when a device pairs again; the hub keeps only SHA-256 hashes of them.',
    learnedFrom: { ref: '3c6e053' },
    applies: 'immediately', level: 'advanced',
    v2: 'lib/devices.js:38-39, 165-168',
  }),

  // ------------------------------------------------------------ doorway (holds requests across restarts)
  defineRule({
    id: 'network.doorway.enabled', title: 'Hold requests across restarts', group,
    type: t.switch(), default: true,
    why: 'A small front door owns the public ports, so a gateway restart looks like a short pause to agents instead of an error.',
    learnedFrom: { ref: '72de798' },
    applies: 'app-restart', level: 'advanced',
    v2: 'electron/main.cjs:126 (doorway.enabled); lib/doorway.mjs',
  }),
  defineRule({
    id: 'network.doorway.holdMs', title: 'Hold a request for up to', group,
    type: t.duration('ms', { min: 0 }), default: 120000,
    why: 'How long a request may wait for the gateway to come back during a restart.',
    learnedFrom: { ref: '72de798' },
    applies: 'app-restart', level: 'advanced',
    agentText: 'Roblox Agent Gateway did not come back within {seconds}s. Is the desktop app running?',
    v2: 'lib/doorway.mjs:29, 210; electron/main.cjs:132 (doorway.holdSeconds)',
  }),
  defineRule({
    id: 'network.doorway.warmMs', title: 'After a restart, wait for machines up to', group,
    type: t.duration('ms', { min: 0 }), default: 30000,
    why: 'Agent calls wait until machines have reconnected, so the first call after a restart doesn\'t find them missing.',
    applies: 'app-restart', level: 'advanced',
    v2: 'lib/doorway.mjs:30, 85-95 (polls /api/status until no machine is connecting)',
  }),
  defineRule({
    id: 'network.doorway.orphanExitMs', title: 'Doorway quits with no gateway after', group,
    type: t.duration('ms', { min: 0 }), default: 1800000,
    why: 'A doorway left behind with no gateway and nobody waiting exits on its own.',
    applies: 'app-restart', level: 'advanced',
    v2: 'lib/doorway.mjs:31, 262-271',
  }),
  defineRule({
    id: 'network.doorway.maxBodyBytes', title: 'Largest request the doorway holds', group,
    type: t.number({ unit: 'bytes', min: 1024 }), default: 314572800,
    why: 'Must stay above the relay\'s largest copy (256 MB) so copies pass through.',
    applies: 'app-restart', level: 'advanced',
    v2: 'lib/doorway.mjs:32',
  }),
  defineRule({
    id: 'network.doorway.retryMs', title: 'Doorway retries the gateway every', group,
    type: t.duration('ms', { min: 10 }), default: 250,
    why: 'How often a held request checks whether the gateway is back.',
    applies: 'app-restart', level: 'advanced',
    v2: 'lib/doorway.mjs:33',
  }),
  defineRule({
    id: 'network.doorway.neverReplayChanges', title: 'Never resend a change after a restart', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'Only reads are replayed; a lost upload or tool call is answered "may or may not have run" so it never runs twice.',
    learnedFrom: { ref: '72de798' },
    applies: 'immediately', level: 'advanced',
    agentText: 'The gateway stopped while handling this request ({why}); it may or may not have run. Check the result before retrying.',
    v2: 'lib/doorway.mjs:11-16, 201-205',
  }),
];
