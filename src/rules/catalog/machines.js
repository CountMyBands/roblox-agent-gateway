// @ts-check
// Machine roles and what agents may do on each machine: which machine is the
// hub (always behind Change hub…, MACHINES_HUB_LOCKED), and each machine's
// name, OS and on/off. Whether agents may open places on a machine is its
// tool switches (open_place, open_test_copy; machines.allowOpenPlace until
// 2026-12-04, store.js RETIRED_TO_TOOL_SWITCH). Where playtests go is in playtests.js. Everything else about machines is fixed
// in src/constants/machines.js.
import { defineRule, t } from '../define.js';

const group = 'machines';

export default [
  defineRule({
    id: 'machines.hub', title: 'Hub machine', group,
    type: { ...t.text(), nullable: true }, default: null,
    why: 'The hub is where the gateway runs, where edits and Rojo happen, and where test copies are built; empty means the first local machine. It changes only through Change hub…, which warns first.',
    learnedFrom: { ref: '8185413, bb35567' },
    applies: 'app-restart', level: 'essential',
    appliesTo: ['open_test_copy', 'rojo_connect', 'list_roblox_studios', 'instructions'],
    v2: 'server.js:1015-1018 (config.hub; a remote machine named as hub is swapped for the first local one); lib/devices.js:197',
    lockedBy: 'machines.MACHINES_HUB_LOCKED',
  }),

  // ------------------------------------------------------- each machine's page
  defineRule({
    id: 'machines.label', title: 'Machine name', group,
    type: t.text(), default: '', scopes: ['machine'],
    why: 'The name agents and the dashboard show for this machine; empty uses its id.',
    applies: 'immediately', level: 'essential',
    appliesTo: ['list_roblox_studios', 'instructions', 'dashboard'],
    v2: 'server.js:1479 (label, else name)',
  }),
  defineRule({
    id: 'machines.enabled', title: 'Machine enabled', group,
    type: t.switch(), default: true, scopes: ['machine'],
    why: 'A turned-off machine is left out of routing, the Studio list, the tool list and the agent instructions, and its link is closed at once; turning it on connects it.',
    applies: 'immediately', level: 'essential',
    agentText: "Machine '{machine}' is not enabled in the gateway.",
    appliesTo: ['list_roblox_studios', 'instructions', 'tools'],
    v2: 'server.js:1500, 1510, 2106 (enabled: false)',
  }),
  defineRule({
    id: 'machines.os', title: 'Operating system', group,
    type: t.choice(['auto', 'windows', 'mac']), default: 'auto', scopes: ['machine'],
    why: 'Launching, killing, log reading and file delivery all differ per OS; auto guesses from the Studio MCP command, and a machine it cannot place needs this set.',
    applies: 'machine-reconnect', level: 'advanced',
    v2: 'lib/place-hosts.js:358-365 (os key; local = process.platform; remote: .app/ or /Applications/ = mac, mcp.bat, %LOCALAPPDATA% or \\Roblox = windows)',
  }),
  defineRule({
    id: 'machines.keepDisplayAwake', title: 'Keep the display on while test copies are open', group,
    type: t.choice(['auto', 'on', 'off']), default: 'auto', scopes: ['machine'],
    why: "A display that sleeps slows Studio's Play there. On, the gateway asks the machine to keep its display on while test copies are open, and stops when the last one closes; auto is on for Windows and off for a Mac (someone works on it).",
    learnedFrom: { ref: 'MACHINES_DISPLAY_KEEP_AWAKE' },
    applies: 'immediately', level: 'advanced',
    appliesTo: ['open_test_copy', 'run_playtest'],
    v2: 'none',
  }),
];
