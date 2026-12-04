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
    id: 'devices.tailscale.publish', title: 'Publish the device port on your tailnet', group,
    type: t.switch(), default: true, setupSpecific: true, applies: 'app-restart', level: 'essential',
    why: "Runs 'tailscale serve' at start so devices can reach the hub away from home; it changes this PC's Tailscale settings.",
    learnedFrom: { ref: '3c6e053' },
    appliesTo: [...views, 'dashboard'], v2: 'lib/devices.js:705-718, 749; server.js:2938, 2944, 2953-2966 (devices.tailscale / transfer.tailscale: off when either is false)',
  }),
  defineRule({
    id: 'devices.tailscale.unpublishOnQuitOnly', title: 'Keep the device port published across restarts', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A gateway restart keeps devices connected; the port is unpublished only when the app quits.',
    appliesTo: views, v2: 'lib/devices.js:749',
  }),
  defineRule({
    id: 'devices.lan.privateRanges', title: 'Addresses that count as LAN', group,
    type: t.list(), default: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'], level: 'platform',
    why: "The hub's LAN address must be a private IPv4, never a public or Tailscale one.",
    appliesTo: views, v2: 'lib/devices.js:49',
  }),
  defineRule({
    id: 'devices.lan.skipAdapters', title: 'Network adapters never used for LAN', group,
    type: t.list(), default: ['vEthernet', 'VirtualBox', 'VMware', 'WSL', 'Hyper-V', 'Tailscale', 'Loopback', 'docker', 'utun', 'bridge'], level: 'platform',
    why: 'Virtual and VPN adapters have private addresses other machines cannot reach.',
    appliesTo: views, v2: 'lib/devices.js:52',
  }),
  defineRule({
    id: 'devices.lan.preferAdapters', title: 'Network adapters preferred for LAN', group,
    type: t.list(), default: ['Ethernet', 'Wi-Fi', 'en<n>'], level: 'advanced',
    why: 'Wired and Wi-Fi adapters are picked first when the hub has several private addresses.',
    appliesTo: views, v2: 'lib/devices.js:59',
  }),
  defineRule({
    id: 'devices.routeOrder', title: 'Order devices try routes in', group,
    type: t.list(), default: ['lan', 'tailscale', 'manual'], level: 'advanced',
    why: 'The LAN is shortest at home; Tailscale works anywhere; manual addresses come last.',
    appliesTo: views, v2: 'lib/devices.js:214-219',
  }),
  defineRule({
    id: 'devices.hubUrlPrefer', title: 'Hub address given to new devices', group,
    type: t.list(), default: ['tailscale', 'lan'], level: 'advanced',
    why: 'The Tailscale address works from anywhere, so it is the fallback a device remembers.',
    appliesTo: views, v2: 'lib/devices.js:224-228',
  }),
  defineRule({
    id: 'devices.listenRetryMs', title: 'Retry a busy device port every', group,
    type: t.duration('ms', { min: 1000 }), default: 5000, level: 'advanced',
    why: 'If something else holds the port, the hub keeps trying until it is free.',
    appliesTo: views, v2: 'lib/devices.js:595',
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
  defineRule({
    id: 'devices.pairNeedsRoute', title: 'Refuse pairing with no way in', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Pairing is refused while Tailscale is not publishing and LAN is off, since the device could never connect.',
    appliesTo: views, v2: 'lib/devices.js:608',
  }),
  defineRule({
    id: 'devices.installHint', title: 'How users are told to install the app', group,
    type: t.text(), default: 'npm run install:device', setupSpecific: true, level: 'advanced',
    why: "Errors about unpaired devices tell the user how to install and pair the companion app.",
    appliesTo: views, v2: 'lib/devices.js:789 (also the hello and pairing errors)',
  }),
  defineRule({
    id: 'devices.tokens.hashedOnly', title: 'Keep only hashes of device tokens', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'Tokens are random 24-byte secrets; the hub stores SHA-256 hashes and compares them in constant time.',
    appliesTo: views, v2: 'lib/devices.js:38-40',
  }),
  defineRule({
    id: 'devices.maxTokensPerDevice', title: 'Tokens kept per device', group,
    type: t.number({ min: 1 }), default: 8, level: 'advanced',
    why: 'Re-pairing adds a token; the oldest are dropped beyond this (one per label).',
    learnedFrom: { ref: '3c6e053' },
    appliesTo: views, v2: 'lib/devices.js:38-39,162-172',
  }),
  defineRule({
    id: 'devices.localClient.autoTrusted', title: "Trust this PC's own client without pairing", group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'The hub starts its own client itself, so it is given a token directly.',
    appliesTo: views, v2: 'lib/devices.js:427-429',
  }),
  defineRule({
    id: 'devices.unpairKeepsLocal', title: "Unpairing never cuts this PC's own client", group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Unpairing revokes network tokens only; the hub keeps its local client.',
    appliesTo: views, v2: 'lib/devices.js:613-621',
  }),

  // ---------------------------------------------------------------- what a device may change
  defineRule({
    id: 'devices.hubOnlyActions', title: 'Only the hub PC may', group,
    type: t.list(), safetyRail: true, level: 'essential',
    default: ['revealSecrets', 'changeAccounts', 'changeUploadSettings', 'addEditRemoveMachines', 'deviceSettings', 'pairUnpairDevices', 'deviceRoutes', 'deviceApprovals', 'addRojoProjects', 'installRojoPlugin', 'quit'],
    why: "A paired device can run agents and view the dashboard, but the hub's secrets and the commands it runs stay with the hub; devices are refused these whatever their token.",
    learnedFrom: { ref: 'e95f30d, 3c6e053' },
    agentText: 'Only the hub PC itself can do this.',
    appliesTo: [...views, 'dashboard'], v2: 'lib/request-guard.js:27-42, 88-90 (HUB_ONLY)',
  }),
  defineRule({
    id: 'devices.changesNeedBearer', title: 'Changes need the token header', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'A cookie rides along on any web page\'s form post, so a device changes things only with its Authorization header.',
    learnedFrom: { ref: '3c6e053' },
    appliesTo: views, v2: 'lib/request-guard.js:91, 97; lib/devices.js:519-523',
  }),
  defineRule({
    id: 'devices.canApprove', title: 'Can approve uploads', group,
    type: t.switch(), default: false, scopes: ['machine'], safetyRail: true, level: 'essential',
    why: 'On: this machine can approve or decline every upload. Off: its dashboard is view-only. Only the hub can change this.',
    learnedFrom: { date: '2026-12-04', ref: "the user: 'If the device has permission to approve uploads it can approve all uploads.'" },
    appliesTo: [...views, 'Uploads'], v2: 'lib/devices.js:112,125 (canApprove, uncommitted); lib/request-guard.js:98',
  }),
  defineRule({
    id: 'devices.hubDrivenOnly', title: 'Devices cannot call the hub', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'Only the hub sends requests over the device link; a request from a device is refused.',
    appliesTo: views, v2: 'lib/devices.js:349-352',
  }),

  // ---------------------------------------------------------------- the link
  defineRule({
    id: 'devices.protocolVersion', title: 'Device protocol version', group,
    type: t.number({ min: 1 }), default: 1, level: 'platform',
    why: 'An app speaking another protocol is refused and told to update.',
    appliesTo: views, v2: 'lib/devices.js:24,375',
  }),
  defineRule({
    id: 'devices.helloTimeoutMs', title: 'A new connection must say hello within', group,
    type: t.duration('ms', { min: 1000 }), default: 10000, level: 'advanced',
    why: 'Sockets that never identify themselves are closed.',
    appliesTo: views, v2: 'lib/devices.js:487',
  }),
  defineRule({
    id: 'devices.oneConnectionPerDevice', title: 'One connection per device', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'When a device reconnects, the newest connection wins and the old one is closed.',
    appliesTo: views, v2: 'lib/devices.js:306-312',
  }),
  defineRule({
    id: 'devices.heartbeatMs', title: 'Heartbeat every', group,
    type: t.duration('ms', { min: 1000 }), default: 15000, scopes: ['machine'], level: 'advanced',
    why: 'Regular pings show a device is still there; the app uses the same interval.',
    appliesTo: views, v2: 'lib/devices.js:27 (devices.heartbeatMs)',
  }),
  defineRule({
    id: 'devices.missedHeartbeats', title: 'Missed heartbeats before a device is down', group,
    type: t.number({ min: 1 }), default: 3, scopes: ['machine'], level: 'advanced',
    why: 'A device silent this many heartbeats is disconnected as "stopped answering".',
    appliesTo: views, v2: 'lib/devices.js:725; client/rag-client.mjs:205-207',
  }),
  defineRule({
    id: 'devices.requestTimeoutMs', title: 'Hub-to-device call time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 30000, scopes: ['machine'], level: 'advanced',
    why: 'A call to a device that never answers must end.',
    appliesTo: views, v2: 'lib/devices.js:28 (devices.requestTimeoutMs)',
  }),
  defineRule({
    id: 'devices.infoTimeoutMs', title: 'Device info time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 10000, level: 'advanced',
    why: 'System info is fetched when a device connects; a slow answer is simply skipped.',
    appliesTo: views, v2: 'lib/devices.js:315',
  }),
  defineRule({
    id: 'devices.actionTimeoutMs', title: 'Dashboard device action time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 15000, level: 'advanced',
    why: 'Update, ping and info from the dashboard must answer or fail promptly.',
    appliesTo: ['Devices'], v2: 'lib/devices.js:770-773',
  }),
  defineRule({
    id: 'devices.maxMessageMB', title: 'Largest device message', group,
    type: t.number({ unit: 'MB', min: 1 }), default: 8, level: 'advanced',
    why: 'Larger messages are dropped (a runaway local client is stopped), so one device cannot flood the hub.',
    appliesTo: views, v2: 'lib/devices.js:410,482',
  }),
  defineRule({
    id: 'devices.shareSystemInfo', title: 'Devices report system info', group,
    type: t.switch(), default: true, scopes: ['machine'], level: 'advanced',
    why: 'Host name, user name, CPU, memory and uptime are sent to the hub for list_devices.',
    appliesTo: views, v2: 'client/rag-client.mjs:48-64',
  }),

  // ---------------------------------------------------------------- this PC's own client
  defineRule({
    id: 'devices.localClient.restartMinMs', title: "Restart this PC's client after", group,
    type: t.duration('ms', { min: 100 }), default: 2000, level: 'advanced',
    why: "The hub's own client is restarted when it exits, with doubling gaps.",
    appliesTo: views, v2: 'lib/devices.js:29 (devices.restartMinMs)',
  }),
  defineRule({
    id: 'devices.localClient.restartMaxMs', title: "Longest gap between client restarts", group,
    type: t.duration('ms', { min: 1000 }), default: 60000, level: 'advanced',
    why: 'A client that keeps failing is retried at most once a minute.',
    appliesTo: views, v2: 'lib/devices.js:30,475 (devices.restartMaxMs)',
  }),
  defineRule({
    id: 'devices.localClient.steadyMs', title: 'Client counts as healthy after', group,
    type: t.duration('ms', { min: 1000 }), default: 60000, level: 'advanced',
    why: 'A client that ran this long resets the restart gap to the shortest.',
    appliesTo: views, v2: 'lib/devices.js:444',
  }),
  defineRule({
    id: 'devices.localClient.stopGraceMs', title: 'Let the client stop for', group,
    type: t.duration('ms', { min: 0 }), default: 1500, level: 'advanced',
    why: 'The client gets a moment to exit cleanly before it is killed.',
    appliesTo: views, v2: 'lib/devices.js:462',
  }),
  defineRule({
    id: 'devices.maxLogLines', title: 'Device log lines kept', group,
    type: t.number({ min: 0 }), default: 300, level: 'advanced',
    why: "Each device's newest log lines are kept in memory for the Devices page, and its log file is cut back to them past the size limit.",
    learnedFrom: { ref: '3c6e053' },
    appliesTo: ['Devices'], v2: 'lib/devices.js:31-32, 150, 155 (devices.maxLogLines; logs/devices/<name>.log)',
  }),
  defineRule({
    id: 'devices.maxLogKB', title: 'Device log file size', group,
    type: t.number({ unit: 'KB', min: 1 }), default: 512, level: 'advanced',
    why: 'A bigger log file is rewritten to its newest lines.',
    appliesTo: ['Devices'], v2: 'lib/devices.js:155',
  }),

  // ---------------------------------------------------------------- the companion app's connection
  defineRule({
    id: 'devices.client.connectTimeoutMs', title: 'Give up on a route after', group,
    type: t.duration('ms', { min: 500 }), default: 5000, scopes: ['machine'], level: 'advanced',
    why: 'A device away from home fails over from the LAN to Tailscale quickly.',
    appliesTo: views, v2: 'client/rag-client.mjs:197',
  }),
  defineRule({
    id: 'devices.client.betterRouteCheckMs', title: 'Look for a better route every', group,
    type: t.duration('ms', { min: 10000 }), default: 120000, scopes: ['machine'], level: 'advanced',
    why: 'A device on Tailscale moves back to the LAN when it gets home (each probe allows 3 s).',
    appliesTo: views, v2: 'client/rag-client.mjs:173-180,208-218; electron/main.cjs:740-761',
  }),
  defineRule({
    id: 'devices.client.reconnectMinMs', title: 'Reconnect after', group,
    type: t.duration('ms', { min: 100 }), default: 1000, scopes: ['machine'], level: 'advanced',
    why: 'A dropped connection is retried quickly, then with doubling gaps.',
    appliesTo: views, v2: 'client/rag-client.mjs:262,289',
  }),
  defineRule({
    id: 'devices.client.reconnectMaxMs', title: 'Longest gap between reconnects', group,
    type: t.duration('ms', { min: 1000 }), default: 30000, scopes: ['machine'], level: 'advanced',
    why: 'A hub that stays away is retried at most every 30 s; 30 s connected resets the gap.',
    appliesTo: views, v2: 'client/rag-client.mjs:289,299',
  }),
  defineRule({
    id: 'devices.client.refusedPauseMs', title: 'Pause after the hub refuses the device', group,
    type: t.duration('ms', { min: 1000 }), default: 30000, scopes: ['machine'], level: 'advanced',
    why: 'An unpaired or rejected device waits before trying again instead of hammering the hub.',
    appliesTo: views, v2: 'client/rag-client.mjs:252-256',
  }),
  defineRule({
    id: 'devices.app.hubProbeTimeoutMs', title: "Device window's hub check time limit", group,
    type: t.duration('ms', { min: 500 }), default: 2500, level: 'advanced',
    why: "The device app's window tries each hub address briefly to pick one that answers.",
    appliesTo: ['Devices'], v2: 'electron/main.cjs:681-701,712',
  }),
  defineRule({
    id: 'devices.app.repickOnlyWhenUnfocused', title: "Switch the window's hub address only when not in use", group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Moving the dashboard to a better address reloads it, so that waits until the window is not focused.',
    appliesTo: ['Devices'], v2: 'electron/main.cjs:740-745',
  }),

  // ---------------------------------------------------------------- app updates on devices
  defineRule({
    id: 'devices.updates.firstCheckMs', title: 'First update check after start', group,
    type: t.duration('ms', { min: 0 }), default: 60000, scopes: ['machine'], level: 'advanced',
    why: 'Devices check soon after starting, once the hub is reachable and the app has settled (it may quit to update).',
    appliesTo: ['Devices', 'Updates'], v2: 'electron/updater.cjs:172-177',
  }),
  defineRule({
    id: 'devices.updates.checkMinutes', title: 'Devices check for updates every', group,
    type: t.duration('min', { min: 1 }), default: 15, scopes: ['machine'], level: 'advanced',
    why: "Keeps devices on the same version as the hub without constant polling; the hub's Update now button makes them check at once.",
    appliesTo: ['Devices', 'Updates'], v2: 'electron/updater.cjs:172-177; electron/main.cjs:776',
  }),
  defineRule({
    id: 'devices.updates.source', title: 'Where devices get updates', group,
    type: t.choice(['hub', 'github']), default: 'hub', level: 'advanced',
    why: 'Devices fetch updates from the hub, which holds the release; they never need GitHub access.',
    appliesTo: ['Devices', 'Updates'], v2: 'electron/updater.cjs:121-139',
  }),
  defineRule({
    id: 'devices.updates.autoInstall', title: 'Install device updates without asking', group,
    type: t.switch(), default: true, scopes: ['machine'], level: 'essential',
    why: 'Keeps every device on the same version as the hub: a newer version is downloaded, verified and installed, and the app restarts by itself.',
    appliesTo: ['Devices', 'Updates'], v2: 'electron/updater.cjs:118-162',
  }),
  defineRule({
    id: 'devices.updates.checkWhenHubAsksMs', title: 'Check after the hub says "update now" within', group,
    type: t.duration('ms', { min: 0 }), default: 500, level: 'advanced',
    why: "The dashboard's Update button on the hub makes the device check almost at once.",
    appliesTo: ['Devices'], v2: 'electron/main.cjs:685',
  }),
  defineRule({
    id: 'devices.updates.verifySha256', title: 'Verify downloads against the release checksum', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'A corrupted or swapped download is never installed (this checks integrity, not who built it).',
    appliesTo: ['Updates'], v2: 'electron/updater.cjs:137-143; lib/updates.js:116-119',
  }),
  defineRule({
    id: 'devices.updates.metaTimeoutMs', title: 'Update check time limit', group,
    type: t.duration('ms', { min: 1000 }), default: 15000, level: 'advanced',
    why: 'Asking the hub for the latest version must answer quickly.',
    appliesTo: ['Updates'], v2: 'electron/updater.cjs:125',
  }),
  defineRule({
    id: 'devices.updates.downloadTimeoutMs', title: 'Update download time limit', group,
    type: t.duration('ms', { min: 10000 }), default: 1800000, level: 'advanced',
    why: 'A large app download over a slow link may take a while, but not forever.',
    appliesTo: ['Updates'], v2: 'electron/updater.cjs:138',
  }),
  defineRule({
    id: 'devices.updates.packagedOnly', title: 'Only installed apps update themselves', group,
    type: t.switch(), default: true, level: 'platform',
    why: 'A development copy run from source is never overwritten by an update.',
    appliesTo: ['Updates'], v2: 'electron/updater.cjs:122',
  }),
  defineRule({
    id: 'devices.updates.macRollback', title: 'Roll back a failed Mac update', group,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'The old app bundle is kept aside and put back if the new one fails to install.',
    appliesTo: ['Updates'], v2: 'electron/updater.cjs:68-88',
  }),
  defineRule({
    id: 'devices.updates.windowsRollback', title: 'Roll back a failed Windows update', group,
    type: t.switch(), default: false, level: 'advanced',
    why: 'Windows updates replace the folder in place with no rollback today (known gap).',
    appliesTo: ['Updates'], v2: 'electron/updater.cjs:89-97',
  }),

  // ---------------------------------------------------------------- releases the hub relays to devices
  defineRule({
    id: 'devices.updates.ghPath', title: 'GitHub CLI program', group,
    type: { ...t.text(), nullable: true }, default: null, level: 'platform',
    why: 'Empty looks in Program Files, /opt/homebrew/bin, /usr/local/bin and /usr/bin, then PATH.',
    appliesTo: ['Updates'], v2: 'lib/updates.js:42-47',
  }),
  defineRule({
    id: 'devices.updates.assetNamePattern', title: 'Allowed release file names', group,
    type: t.text(), default: '^[A-Za-z0-9._-]+$', safetyRail: true, level: 'platform',
    why: 'Release file names are checked before they touch the disk, so a crafted name cannot escape the folder.',
    appliesTo: ['Updates'], v2: 'lib/updates.js:115',
  }),
];
