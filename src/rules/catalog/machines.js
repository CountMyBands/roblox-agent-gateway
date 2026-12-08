// @ts-check
// Machine roles and what agents may do on each machine: which machine is the
// hub (always behind Change hub…, MACHINES_HUB_LOCKED), and each machine's
// name, OS and on/off. Whether agents may open places on a machine is its
// tool switches (open_place, open_test_copy; machines.allowOpenPlace until
// 2026-12-04). Where playtests go is in playtests.js. Everything else about machines is fixed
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
    id: 'machines.id', title: 'Machine id', group,
    type: t.text(), default: '', scopes: ['machine'],
    why: "The id agents name this machine by (in every target_studio_id). Empty makes it from the machine's name in lower snake_case (Office PC → office_pc, HomeServer → home_server); a typed id is made the same way. A new id takes effect at the next gateway start; the old one then stops working (agents are told the new one).",
    learnedFrom: { date: '2026-12-07', ref: "The user: 'Machine ids must be changeable … The id field: it can be edited.'" },
    applies: 'app-restart', level: 'advanced',
    appliesTo: ['list_roblox_studios', 'instructions', 'target_studio_id'],
    v2: 'none: v2 named machines by hand in config.json backends[].name',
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
    id: 'machines.formFactor', title: 'Machine type', group,
    type: t.choice(['auto', 'laptop', 'desktop']), default: 'auto', scopes: ['machine'],
    why: 'Whether Devices and Settings draw this machine as a laptop or a desktop. Auto uses what the machine reports (a built-in battery means a laptop); set it when that is wrong or the machine has no app to report it.',
    learnedFrom: { date: '2026-12-08', ref: 'dashboard audit: the laptop icon came from the word "laptop" in a machine\'s name' },
    applies: 'immediately', level: 'advanced',
    appliesTo: ['Devices', 'dashboard'],
    v2: 'none',
  }),
  // Read by src/machines/staleLinks.js when a call there fails with "Client proxy is out of date".
  defineRule({
    id: 'machines.staleLinkRestart', title: 'Restart the link after a Studio update', group,
    type: t.switch(), default: true, scopes: ['global', 'machine'],
    why: "Studio updates itself under a running Studio link, and every call there then fails. On: the machine takes no new test copies and its link restarts by itself once nothing runs there. Off: calls fail until someone restarts it.",
    learnedFrom: { date: '2026-12-07', ref: 'an updated Studio failed every run_playtest copy for an hour' },
    applies: 'immediately', level: 'advanced',
    appliesTo: ['open_test_copy', 'run_playtest', 'Devices'],
    v2: 'none',
  }),
];
