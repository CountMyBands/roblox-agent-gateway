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
    id: 'rojo.managerPort', title: 'Rojo Multiplex plugin port', group,
    fixed: true,
    type: t.number({ min: 1, max: 65535 }), default: 34871, applies: 'app-restart', level: 'platform',
    why: 'The Rojo Multiplex plugin in Studio looks for the project list on this port.',
    learnedFrom: { ref: '3c6e053' },
    appliesTo: [...tools, 'Projects'], v2: 'lib/rojo-projects.js:22 (rojo.managerPort); server.js:3286-3303',
  }),
  defineRule({
    id: 'rojo.managerRetryMs', title: 'Retry a busy plugin port every', group,
    fixed: true,
    type: t.duration('ms', { min: 1000 }), default: 10000, level: 'advanced',
    why: 'If another program holds the plugin port, the gateway keeps trying until it is free.',
    appliesTo: ['Projects'], v2: 'server.js:3303',
  }),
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
    id: 'rojo.command', title: 'Rojo program', group,
    fixed: true,
    type: { ...t.text(), nullable: true }, default: null, level: 'platform',
    why: 'Empty uses RAG_ROJO, then the bundled Rojo 7.7 (with the Windows symlink fix), then rojo on PATH.',
    learnedFrom: { ref: '3c6e053' },
    appliesTo: tools, v2: 'server.js:2788-2819 (env RAG_ROJO / ROJO_MULTIPLEX_ROJO)',
  }),
  defineRule({
    id: 'rojo.startTimeoutMs', title: 'Give a starting server', group,
    fixed: true,
    type: t.duration('ms', { min: 1000 }), default: 60000, level: 'advanced',
    why: 'A server that has not answered by then is shown as running but not answering.',
    appliesTo: tools, v2: 'lib/rojo-projects.js:25,312',
  }),
  defineRule({
    id: 'rojo.pollMs', title: 'Check servers every', group,
    fixed: true,
    type: t.duration('ms', { min: 250 }), default: 2000, level: 'advanced',
    why: 'Notices crashed or stopped servers quickly while something is changing.',
    appliesTo: tools, v2: 'lib/rojo-projects.js:24,356',
  }),
  defineRule({
    id: 'rojo.idlePollMs', title: 'Check settled servers every', group,
    fixed: true,
    type: t.duration('ms', { min: 250 }), default: 10000, level: 'advanced',
    why: 'Once every server is settled, checks slow down to keep the gateway light.',
    learnedFrom: { date: '2026-11-18', ref: 'lightweight resources' },
    appliesTo: tools, v2: 'lib/rojo-projects.js:351-360 (rojo.idlePollMs, default 5 x pollMs)',
  }),
  defineRule({
    id: 'rojo.probeTimeoutMs', title: 'Server answer time limit', group,
    fixed: true,
    type: t.duration('ms', { min: 100 }), default: 1000, level: 'advanced',
    why: 'A local Rojo server answers at once; a slow answer means it is not up.',
    appliesTo: tools, v2: 'lib/rojo-projects.js:127-144',
  }),
  defineRule({
    id: 'rojo.restart.crashed', title: 'Restart crashed servers', group,
    fixed: true,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A server that should be running and died is started again so Studios keep syncing.',
    appliesTo: tools, v2: 'lib/rojo-projects.js:293-335',
  }),
  defineRule({
    id: 'rojo.restart.minMs', title: 'First restart after', group,
    fixed: true,
    type: t.duration('ms', { min: 100 }), default: 1000, level: 'advanced',
    why: 'A crash is retried quickly, then with doubling gaps.',
    appliesTo: tools, v2: 'lib/rojo-projects.js:329',
  }),
  defineRule({
    id: 'rojo.restart.maxMs', title: 'Longest gap between restarts', group,
    fixed: true,
    type: t.duration('ms', { min: 1000 }), default: 30000, level: 'advanced',
    why: 'A project that keeps crashing is retried at most every 30 s.',
    appliesTo: tools, v2: 'lib/rojo-projects.js:329',
  }),
  defineRule({
    id: 'rojo.adoptAcrossRestarts', title: 'Keep servers running across gateway restarts', group,
    fixed: true,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Servers run detached and are adopted by the next gateway, so Studios stay synced through an update.',
    appliesTo: tools, v2: 'lib/rojo-projects.js:7-9,525-544',
  }),
  defineRule({
    id: 'rojo.stopOnQuit', title: 'Stop servers when the app quits', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Quitting the app leaves no Rojo servers behind.',
    appliesTo: tools, v2: 'lib/rojo-projects.js:538-544',
  }),
  defineRule({
    id: 'rojo.killOnlyRealRojo', title: 'Only ever stop real Rojo processes', group,
    fixed: true,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: "Saved process ids can be reused after a reboot, so a process is stopped only if it is Rojo.",
    appliesTo: tools, v2: 'lib/rojo-projects.js:149-172',
  }),
  defineRule({
    id: 'rojo.maxLogLines', title: 'Server log lines kept', group,
    fixed: true,
    type: t.number({ min: 0 }), default: 500, level: 'advanced',
    why: "Each server's recent output is kept for the Projects page and agents.",
    appliesTo: tools, v2: 'lib/rojo-projects.js:26',
  }),
  defineRule({
    id: 'rojo.maxLogBytes', title: 'Server log file size', group,
    fixed: true,
    type: t.number({ unit: 'bytes', min: 0 }), default: 1000000, level: 'advanced',
    why: 'Bounds the log file each server writes.',
    appliesTo: tools, v2: 'lib/rojo-projects.js:27',
  }),

  // ---------------------------------------------------------------- the plugin API
  defineRule({
    id: 'rojo.plugin.installFolder', title: 'Studio plugins folder', group,
    fixed: true,
    type: t.text(), default: '%LOCALAPPDATA%\\Roblox\\Plugins', level: 'platform',
    why: 'Where the Rojo Multiplex plugin is installed; Windows only today (on a Mac it should be ~/Documents/Roblox/Plugins).',
    appliesTo: ['Projects'], v2: 'lib/rojo-projects.js:495',
  }),
  defineRule({
    id: 'rojo.plugin.minAutomationVersion', title: 'Plugin version rojo_connect needs', group,
    fixed: true,
    type: t.number({ min: 1 }), default: 2, level: 'platform',
    why: 'Older plugins cannot accept the initial sync without a click in Studio.',
    agentText: 'This Studio has an old Rojo Multiplex plugin that cannot accept the sync by itself. Install the current one from the gateway\'s Projects page and restart this Studio.',
    appliesTo: ['rojo_connect'], v2: 'lib/rojo-tools.js:10,21-24',
  }),
  defineRule({
    id: 'rojo.plugin.managed', title: "Gateway's own Rojo plugin in every Studio", group,
    type: t.switch(), default: false, scopes: ['machine'], applies: 'next-launch', level: 'advanced',
    why: 'The gateway installs and controls its own Rojo client plugin in each Studio it manages, so it knows and decides which window syncs which project; off until that plugin ships.',
    learnedFrom: { date: '2026-12-04', ref: 'the user: the gateway manages its own Rojo plugin' },
    appliesTo: ['rojo_connect', 'Projects', 'Map'], v2: 'new in v3 (v2 installs Rojo Multiplex on the hub from the Projects page)',
  }),
  defineRule({
    id: 'rojo.plugin.corsOrigins', title: 'Web pages allowed to read the project list', group,
    fixed: true,
    type: t.list(), default: ['*'], level: 'advanced',
    why: 'The plugin API answers any origin; that also lets a local web page read project paths (changes stay blocked).',
    appliesTo: ['Projects'], v2: 'lib/rojo-projects.js:485-486',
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
    id: 'rojo.connect.startWaitSeconds', title: 'Wait for a server to start', group,
    fixed: true,
    type: t.duration('s', { min: 0, max: 60 }), default: 20, level: 'advanced',
    why: 'Starting a project before connecting takes a few seconds.',
    appliesTo: ['rojo_project', 'rojo_connect'], v2: 'lib/rojo-tools.js:72,107,124',
  }),
  defineRule({
    id: 'rojo.connect.timeoutSeconds', title: 'Connect time limit', group,
    fixed: true,
    type: t.duration('s', { min: 5, max: 90 }), default: 45, level: 'advanced',
    why: 'A large first sync takes a while, but a stuck one must end.',
    appliesTo: ['rojo_connect'], v2: 'lib/rojo-tools.js:87,146,152',
  }),
  defineRule({
    id: 'rojo.connect.onePerStudio', title: 'One project per Studio', group,
    fixed: true,
    type: t.switch(), default: true, level: 'platform',
    why: 'The plugin syncs one project at a time; disconnect before connecting another.',
    appliesTo: ['rojo_connect'], v2: 'lib/rojo-tools.js:80',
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
    id: 'rojo.connect.takeover.notice', title: 'What an agent is told after a takeover', group,
    fixed: true,
    type: t.text(), level: 'advanced',
    default: "Took Rojo project '{project}' over from Studio {previous} on '{previousMachine}'; that window no longer syncs it.",
    why: 'The agent that took a project over learns which window lost it, so nobody is surprised.',
    appliesTo: ['rojo_connect'], v2: 'new in v3',
  }),
  defineRule({
    id: 'rojo.connect.releaseAfterGoneMs', title: 'Free a project after its window is gone for', group,
    type: t.duration('ms', { min: 0 }), default: 120000, scopes: ['machine'], level: 'advanced',
    why: 'A window that drops out of the Studio list keeps its project for two minutes, longer than a machine reconnect (at most 60 s apart plus a 30 s connect), so a blip never loses the sync, but a closed window frees it soon.',
    agentText: "Rojo project '{project}' was freed from Studio {holder} on '{holderMachine}': the window was gone for {goneSeconds} s.",
    appliesTo: ['rojo_connect', 'Map'], v2: 'new in v3 (see health.reconnect.maxMs, health.connectTimeoutMs)',
  }),
  defineRule({
    id: 'rojo.connect.avoidUserStudios', title: "Don't sync into the user's own Studio unasked", group,
    fixed: true,
    type: t.switch(), default: true, level: 'advanced', enforcement: 'advised',
    why: "Syncing replaces folders in that Studio, so agents leave the user's (autoPick off) Studios alone unless asked.",
    agentText: "Not the user's Studio (autoPick: false) unless they asked.",
    appliesTo: ['rojo_connect'], v2: 'lib/rojo-tools.js:80',
  }),
  defineRule({
    id: 'rojo.project.askBeforeStoppingOthers', title: "Ask before stopping someone else's server", group,
    fixed: true,
    type: t.switch(), default: true, level: 'advanced', enforcement: 'advised',
    why: 'Stopping or removing a project disconnects every Studio syncing it.',
    agentText: 'stop and remove disconnect every Studio syncing it - ask the user before stopping one you did not start.',
    appliesTo: ['rojo_project'], v2: 'lib/rojo-tools.js:64',
  }),

  // ---------------------------------------------------------------- cross-machine sync (planned, §5.5)
  defineRule({
    id: 'rojo.links.allowed', title: 'Ways a project may reach another machine', group,
    type: t.list(), default: ['thisPC'], safetyRail: true, level: 'essential',
    why: "Choose from thisPC, sshTunnel, tailscale and lan; anything beyond this PC exposes your source tree further, so only thisPC is on today.",
    agentText: "Rojo project '{project}' is hosted on '{host}', and a Studio on '{machine}' can reach it only through a link that is turned on (allowed: {links}). Use a Studio on '{host}'.",
    appliesTo: ['rojo_connect', 'Projects', 'Map'], v2: 'new in v3',
  }),
  defineRule({
    id: 'rojo.links.forwardManagerPort', title: 'Tunnel the plugin port too', group,
    fixed: true,
    type: t.switch(), default: true, level: 'advanced',
    why: "With an SSH tunnel, the plugin on the other machine finds the project list at its own localhost, as it does today.",
    appliesTo: ['rojo_connect'], v2: 'new in v3',
  }),
];
