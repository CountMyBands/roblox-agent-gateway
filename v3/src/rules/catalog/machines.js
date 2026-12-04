// @ts-check
// Machine roles and routing: which machine is the hub (locked against
// accidental changes), what agents may do on each machine, and how the tool
// list is assembled. Where playtests go is in playtests.js.
import { defineRule, t } from '../define.js';

const group = 'machines';

export default [
  defineRule({
    id: 'machines.hub', title: 'Hub machine', group,
    type: { ...t.text(), nullable: true }, default: null,
    why: 'The hub is where the gateway runs, where edits and Rojo happen, and where test copies are built; empty means the first local machine.',
    learnedFrom: { ref: '8185413, bb35567' },
    applies: 'app-restart', level: 'essential',
    appliesTo: ['open_test_copy', 'rojo_connect', 'list_roblox_studios', 'instructions'],
    v2: 'server.js:1015-1018 (config.hub; a remote machine named as hub is swapped for the first local one); lib/devices.js:197',
    lockedBy: 'machines.hub.locked',
  }),
  defineRule({
    id: 'machines.hub.locked', title: 'Hub machine is locked', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'Moving the hub moves edits, Rojo and test-copy building to another PC, so the hub changes only through an explicit unlock with a warning.',
    learnedFrom: { date: '2026-12-04', ref: 'the user: the hub machine is locked' },
    applies: 'immediately', level: 'advanced',
    appliesTo: ['Settings', 'machines.hub'],
    v2: 'none: new in v3 (v2 changed the hub only by editing config.json by hand)',
  }),
  defineRule({
    id: 'machines.remote', title: 'Machine is remote', group,
    type: t.choice(['auto', 'local', 'remote']), default: 'auto', scopes: ['machine'],
    why: 'Remote machines get the relay forward, no Rojo and never become the hub; auto means "its command is ssh".',
    applies: 'machine-reconnect', level: 'platform',
    v2: 'server.js:1029 (remote: true, or command basename ssh/ssh.exe)',
  }),
  defineRule({
    id: 'machines.os', title: 'Machine operating system', group,
    type: t.choice(['auto', 'windows', 'mac']), default: 'auto', scopes: ['machine'],
    why: 'Launching, killing, log reading and file delivery all differ per OS; auto guesses from the Studio MCP command.',
    applies: 'machine-reconnect', level: 'platform',
    v2: 'lib/place-hosts.js:358-365 (os key; local = process.platform; remote: .app/ or /Applications/ = mac, mcp.bat, %LOCALAPPDATA% or \\Roblox = windows)',
  }),
  defineRule({
    id: 'machines.namePattern', title: 'Allowed machine names', group,
    fixed: true,
    type: t.text(), default: '^[A-Za-z0-9-]+$',
    why: 'A machine name is the part of target_studio_id before the colon, so it can only use letters, digits and hyphens; paired devices are named after their machine, so the same pattern applies to them.',
    applies: 'immediately', level: 'platform',
    appliesTo: ['Devices', 'list_devices'],
    v2: 'server.js:179 (safeName); lib/devices.js:37 (NAME_PATTERN for device names; target_studio_id = machine:id, split at the first colon)',
  }),
  defineRule({
    id: 'machines.label', title: 'Machine label', group,
    type: t.text(), default: '', scopes: ['machine'],
    why: 'The name agents and the dashboard show for a machine; empty uses the machine name.',
    applies: 'immediately', level: 'advanced',
    appliesTo: ['list_roblox_studios', 'instructions', 'dashboard'],
    v2: 'server.js:1479 (label, else name)',
  }),
  defineRule({
    id: 'machines.enabled', title: 'Machine enabled', group,
    type: t.switch(), default: true, scopes: ['machine'],
    why: 'A turned-off machine is left out of routing, the Studio list, the tool list and the agent instructions.',
    applies: 'machine-reconnect', level: 'essential',
    agentText: "Machine '{machine}' is not enabled in the gateway.",
    appliesTo: ['list_roblox_studios', 'instructions', 'tools'],
    v2: 'server.js:1500, 1510, 2106 (enabled: false)',
  }),
  defineRule({
    id: 'machines.allowOpenPlace', title: 'Agents may open places', group,
    type: t.switch(), default: true, scopes: ['machine'],
    why: 'Stops agents launching Studio on a machine where only the user opens places.',
    applies: 'immediately', level: 'advanced',
    agentText: "Opening places is turned off for machine '{machine}' ({label}). Ask the user to open it.",
    appliesTo: ['open_place', 'open_test_copy'],
    v2: 'server.js:1963-1967 (backend openPlace: false)',
  }),
  defineRule({
    id: 'machines.lenientToolSchemas', title: 'Accept malformed Studio tool schemas', group,
    fixed: true,
    type: t.switch(), default: true,
    why: 'Some Studio MCP builds put junk keys such as __hidden_json_table into tool schemas, which strict MCP validation would reject.',
    learnedFrom: { date: '2026-08' },
    applies: 'machine-reconnect', level: 'platform',
    appliesTo: ['tools'],
    v2: 'server.js:193-215, 1554 (listToolsLenient strips __hidden_json_table)',
  }),
  defineRule({
    id: 'machines.lenientToolSchemas.stripKeys', title: 'Junk keys removed from Studio tool schemas', group,
    fixed: true,
    type: t.list('string'), default: ['__hidden_json_table'],
    why: 'Keys that Studio\'s Lua JSON encoder leaks into tool schemas; they are removed at any depth so agents\' MCP clients accept the tools.',
    learnedFrom: { date: '2026-08' },
    applies: 'machine-reconnect', level: 'platform',
    appliesTo: ['tools'],
    v2: 'server.js:198-209 (stripSchemaArtifacts)',
  }),
  defineRule({
    id: 'machines.followStudioUpdates', title: 'Follow Studio updates', group,
    fixed: true,
    type: t.switch(), default: true,
    why: 'Studio updates move StudioMCP.exe to a new version folder, and a pinned old path keeps running an outdated MCP server.',
    learnedFrom: { ref: '4d204a8' },
    applies: 'machine-reconnect', level: 'platform',
    v2: 'server.js:1520-1530; lib/studio-mcp-path.js:14-51 (Windows: registry roblox-studio command, else newest Versions folder by StudioMCP.exe mtime)',
  }),
];
