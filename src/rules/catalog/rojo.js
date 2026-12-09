// @ts-check
// Rojo projects: which machines host projects and which sync them
// (rojo.mayHost, rojo.maySync, read by src/core/rojoAccess.js: 'auto' serves
// projects on the hub and lets every machine's Studios sync), which machine's
// Studio a sync goes to first (rojo.syncOrder, read by features/rojo/sync.js
// preferredWindow), and the ways a project may reach another machine (planned
// in the rebuild plan §5.5). Ports, the loopback-only serve address and
// the one-window-at-a-time lease (src/core/rojoLease.js) are fixed in
// src/constants/rojo.js.
import { defineRule, t } from '../define.js';

const group = 'rojo';
const tools = ['rojo_projects', 'rojo_project', 'rojo_connect'];

export default [
  defineRule({
    id: 'rojo.mayHost', title: 'Machine may host Rojo projects', group,
    type: t.choice(['auto', 'yes', 'no']), default: 'auto', scopes: ['machine'], level: 'essential',
    why: "A host runs a Rojo server for each of its projects from its own disk; auto means yes on the hub only, as today.",
    agentText: "'{machine}' does not host Rojo projects. Projects are hosted on {hostMachines}.",
    learnedFrom: { date: '2026-12-04', ref: 'The user: the hub is not responsible for Rojo' },
    appliesTo: [...tools, 'Projects', 'Map'], v2: 'server.js:1031 (rojoMachines = [hub]); lib/rojo-projects.js serves on the hub only',
  }),
  defineRule({
    id: 'rojo.maySync', title: 'Studios on this machine may sync Rojo projects', group,
    type: t.choice(['auto', 'yes', 'dashboard', 'no']), default: 'auto', scopes: ['machine'], level: 'essential',
    why: "Syncing replaces a Studio's project folders. auto (and yes): any Studio here may sync; the gateway prefers the hub's own Studio of the game, else whichever Studio has it open. dashboard: only a window picked on the dashboard (the project picker's Move here); rojo_connect and the Studio plugin's own Sync are refused there. no: never.",
    agentText: "Studios on '{machine}' may not sync Rojo projects. Pick a Studio on {syncMachines} from list_roblox_studios.",
    learnedFrom: { date: '2026-12-07', ref: "The user: \"it should prefer to pick mine, but if i dont have it open and [another user] does it should just sync there. if no one has it open prefer opening mine. goes for all games cause im the hub\" (replaces 2026-12-06: Second PC only by dashboard pick)" },
    appliesTo: ['rojo_connect', 'Map'], v2: 'server.js:1031 (rojoMachines = [hub]); lib/rojo-tools.js:50-54,137-138',
  }),

  defineRule({
    id: 'rojo.picker.folders', title: 'Folders with game repos', group,
    type: t.list('folder'), default: [], scopes: ['machine'], level: 'advanced',
    why: "Where \"Host a Rojo project here\" looks for project files on this machine (~ is its home folder), and where a pasted git link is cloned (the first folder). Empty: the usual folders for its OS (ROJO_PICKER_PROJECT_FOLDERS, ~/Documents/GitHub first).",
    learnedFrom: { date: '2026-12-07', ref: 'the gateway is for everyone: where repos live is a setting, not a fixed list' },
    appliesTo: ['Devices'], v2: 'none (v2 projects were added by path)',
  }),
  defineRule({
    id: 'rojo.syncOrder', title: 'Sync order', group,
    type: t.machines(), default: [], safetyRail: false, level: 'advanced',
    why: "Which machine's Studio a project syncs into when rojo_connect names no window: the first machine in this list with a Studio of the game open. Empty: the hub first, then the other machines in machine order. Machines left off a list come after it. A sync already running stays where it is; a test copy is never picked.",
    learnedFrom: { date: '2026-12-07', ref: "the user: syncs prefer the hub user's Studio, else whichever Studio has the game open, for every game; no machine named in code (publishable app)" },
    appliesTo: ['rojo_connect'], v2: 'new in v3',
  }),

  // ---------------------------------------------------------------- cross-machine sync (§5.5, features/rojo/links.js)
  defineRule({
    id: 'rojo.links.allowed', title: 'Ways a project may reach another machine', group,
    type: t.list(), default: ['thisPC', 'sshTunnel'], safetyRail: true, level: 'essential',
    why: "Choose from thisPC, sshTunnel, tailscale and lan. sshTunnel forwards the project's port over the machine's own SSH link (on a machine paired by code, over its gateway app's link), so the server stays on loopback; tailscale and lan offer it on this PC's tailnet or local network address through the gateway's relay, which lets in only the machine in your gateway that holds the sync (Rojo itself stays on loopback; on the LAN the gateway app on a machine paired by code carries it encrypted, pinned to this PC's certificate, and a machine reached over SSH uses its tunnel). thisPC and sshTunnel are on by default (a machine's Studios still sync only where rojo.maySync allows); the first allowed one that reaches the machine is used, in that order.",
    agentText: "Rojo project '{project}' is hosted on '{host}', and a Studio on '{machine}' can reach it only through a link that is turned on (allowed: {links}). Use a Studio on '{host}'.",
    learnedFrom: { date: '2026-12-04', ref: 'The user: the SSH tunnel is on by default for everyone' },
    appliesTo: ['rojo_connect', 'Projects', 'Map'], v2: 'new in v3',
  }),
];
