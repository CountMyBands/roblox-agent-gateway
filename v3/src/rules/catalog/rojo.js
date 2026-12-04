// @ts-check
// Rojo projects: one `rojo serve` per project on the machine that hosts it,
// the plugin API, and rojo_connect. Defaults are v2's code defaults
// (lib/rojo-projects.js, lib/rojo-tools.js, server.js).
//
// Which machines host projects and which sync them are per-machine rules
// (rojo.mayHost, rojo.maySync, read by src/core/rojoAccess.js); their 'auto'
// default is today's behaviour: projects are served on the hub and only hub
// Studios sync. A project syncs to one Studio window at a time
// (rojo.connect.*, enforced by src/core/rojoLease.js). The cross-machine
// links at the end are planned in docs/REBUILD-PLAN.md §5.5.
import { defineRule, t } from '../define.js';

const group = 'rojo';
const tools = ['rojo_projects', 'rojo_project', 'rojo_connect'];

export default [
  // ---------------------------------------------------------------- servers and ports
  defineRule({
    id: 'rojo.ports.first', title: 'First project port', group,
    type: t.number({ min: 1, max: 65535 }), default: 34900, level: 'advanced',
    why: 'Each project gets its own port counting up from here, skipping the plugin port.',
    appliesTo: tools, v2: 'lib/rojo-projects.js:23,237-241 (rojo.portStart)',
  }),
  defineRule({
    id: 'rojo.serveAddress', title: 'Rojo servers listen on', group,
    type: t.text(), default: '127.0.0.1', scopes: ['machine'], safetyRail: true, level: 'essential',
    why: 'A Rojo server hands out your source tree; loopback keeps it on the machine that hosts the project.',
    appliesTo: tools, v2: 'lib/rojo-projects.js:270',
  }),
  defineRule({
    id: 'rojo.stopOnQuit', title: 'Stop servers when the app quits', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Quitting the app leaves no Rojo servers behind.',
    appliesTo: tools, v2: 'lib/rojo-projects.js:538-544',
  }),

  // ---------------------------------------------------------------- the plugin API
  defineRule({
    id: 'rojo.plugin.managed', title: "Gateway's own Rojo plugin in every Studio", group,
    type: t.switch(), default: false, scopes: ['machine'], applies: 'next-launch', level: 'advanced',
    why: 'The gateway installs and controls its own Rojo client plugin in each Studio it manages, so it knows and decides which window syncs which project; off until that plugin ships.',
    learnedFrom: { date: '2026-12-04', ref: 'the user: the gateway manages its own Rojo plugin' },
    appliesTo: ['rojo_connect', 'Projects', 'Map'], v2: 'new in v3 (v2 installs Rojo Multiplex on the hub from the Projects page)',
  }),

  // ---------------------------------------------------------------- rojo_connect
  defineRule({
    id: 'rojo.mayHost', title: 'Machine may host Rojo projects', group,
    type: t.choice(['auto', 'yes', 'no']), default: 'auto', scopes: ['machine'], level: 'essential',
    why: "A host runs a Rojo server for each of its projects from its own disk; auto means yes on the hub only, as today.",
    agentText: "'{machine}' does not host Rojo projects. Projects are hosted on {hostMachines}.",
    learnedFrom: { date: '2026-12-04', ref: 'the user: the hub is not responsible for Rojo' },
    appliesTo: [...tools, 'Projects', 'Map'], v2: 'server.js:1031 (rojoMachines = [hub]); lib/rojo-projects.js serves on the hub only',
  }),
  defineRule({
    id: 'rojo.maySync', title: 'Studios on this machine may sync Rojo projects', group,
    type: t.choice(['auto', 'yes', 'no']), default: 'auto', scopes: ['machine'], level: 'essential',
    why: "Syncing replaces a Studio's project folders; auto means yes where the machine may host projects itself, which today is the hub.",
    agentText: "Studios on '{machine}' may not sync Rojo projects. Pick a Studio on {syncMachines} from list_roblox_studios.",
    learnedFrom: { date: '2026-12-04', ref: 'the user: any Studio on any machine may sync' },
    appliesTo: ['rojo_connect', 'Map'], v2: 'server.js:1031 (rojoMachines = [hub]); lib/rojo-tools.js:50-54,137-138',
  }),
  defineRule({
    id: 'rojo.connect.autoAcceptInitialSync', title: 'Accept the initial sync automatically', group,
    type: t.switch(), default: true, scopes: ['machine', 'place'], level: 'essential',
    why: "Agents can't click Studio's confirm prompt; accepting replaces the project's managed folders in that Studio.",
    appliesTo: ['rojo_connect'], v2: 'lib/rojo-tools.js:25 (accept = true, always on); per machine new in v3',
  }),
  defineRule({
    id: 'rojo.connect.exclusive', title: 'A project syncs to one Studio window at a time', group,
    type: t.switch(), default: true, safetyRail: true, level: 'essential',
    why: 'Two windows syncing one project both get their folders replaced and it is no longer clear which holds the code, so a second window is refused.',
    agentText: "Rojo project '{project}' is already syncing to Studio {holder} on '{holderMachine}' (since {since}), and a project syncs to one Studio window at a time. To move it to this window, call rojo_connect again with takeover: true; {holder} then stops syncing it.",
    learnedFrom: { date: '2026-12-04', ref: 'the user: Rojo connections are exclusive' },
    appliesTo: ['rojo_connect', 'Map'], v2: 'new in v3 (v2 let any number of Studios sync one project)',
  }),
  defineRule({
    id: 'rojo.connect.takeover', title: 'Taking over a syncing project', group,
    type: t.choice(['refuse', 'onRequest']), default: 'onRequest', level: 'essential',
    why: 'A window takes a project from the one syncing it only when the request explicitly asks; refuse means the holder must disconnect first.',
    agentText: "Rojo project '{project}' is syncing to Studio {holder} on '{holderMachine}' (since {since}), and taking a project over is turned off. Disconnect it there first (rojo_connect action disconnect on {holderId}), or ask the user.",
    learnedFrom: { date: '2026-12-04', ref: 'the user: takes over only on explicit request' },
    appliesTo: ['rojo_connect'], v2: 'new in v3',
  }),
  defineRule({
    id: 'rojo.connect.releaseAfterGoneMs', title: 'Free a project after its window is gone for', group,
    type: t.duration('ms', { min: 0 }), default: 120000, scopes: ['machine'], level: 'advanced',
    why: 'A window that drops out of the Studio list keeps its project for two minutes, longer than a machine reconnect (at most 60 s apart plus a 30 s connect), so a blip never loses the sync, but a closed window frees it soon.',
    agentText: "Rojo project '{project}' was freed from Studio {holder} on '{holderMachine}': the window was gone for {goneSeconds} s.",
    appliesTo: ['rojo_connect', 'Map'], v2: 'new in v3 (see HEALTH_RECONNECT_MAX_MS, HEALTH_CONNECT_TIMEOUT_MS in src/constants/health.js)',
  }),

  // ---------------------------------------------------------------- cross-machine sync (planned, §5.5)
  defineRule({
    id: 'rojo.links.allowed', title: 'Ways a project may reach another machine', group,
    type: t.list(), default: ['thisPC'], safetyRail: true, level: 'essential',
    why: "Choose from thisPC, sshTunnel, tailscale and lan; anything beyond this PC exposes your source tree further, so only thisPC is on today.",
    agentText: "Rojo project '{project}' is hosted on '{host}', and a Studio on '{machine}' can reach it only through a link that is turned on (allowed: {links}). Use a Studio on '{host}'.",
    appliesTo: ['rojo_connect', 'Projects', 'Map'], v2: 'new in v3',
  }),
];
