// @ts-check
// Fixed values for rojo: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/rojo.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

// ---------------------------------------------------------------- servers and ports

/**
 * Rojo Multiplex plugin port.
 *
 * Why: The Rojo Multiplex plugin in Studio looks for the project list on this port.
 * v2: lib/rojo-projects.js:22 (rojo.managerPort); server.js:3286-3303
 * Learned from: 3c6e053
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_projects, rojo_project, rojo_connect, Projects
 * Was the fixed rule rojo.managerPort.
 */
export const ROJO_MANAGER_PORT = 34_871;

/**
 * Retry a busy plugin port every (ms).
 *
 * Why: If another program holds the plugin port, the gateway keeps trying until it is free.
 * v2: server.js:3303
 * Applies to: Projects
 * Was the fixed rule rojo.managerRetryMs.
 */
export const ROJO_MANAGER_RETRY_MS = 10_000;

/**
 * Rojo program. null = none / off.
 *
 * Why: Empty uses RAG_ROJO, then the bundled Rojo 7.7 (with the Windows symlink fix), then rojo on PATH.
 * v2: server.js:2788-2819 (env RAG_ROJO / ROJO_MULTIPLEX_ROJO)
 * Learned from: 3c6e053
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_projects, rojo_project, rojo_connect
 * Was the fixed rule rojo.command.
 */
export const ROJO_COMMAND = null;

/**
 * Give a starting server (ms).
 *
 * Why: A server that has not answered by then is shown as running but not answering.
 * v2: lib/rojo-projects.js:25,312
 * Applies to: rojo_projects, rojo_project, rojo_connect
 * Was the fixed rule rojo.startTimeoutMs.
 */
export const ROJO_START_TIMEOUT_MS = 60_000;

/**
 * Check servers every (ms).
 *
 * Why: Notices crashed or stopped servers quickly while something is changing.
 * v2: lib/rojo-projects.js:24,356
 * Applies to: rojo_projects, rojo_project, rojo_connect
 * Was the fixed rule rojo.pollMs.
 */
export const ROJO_POLL_MS = 2000;

/**
 * Check settled servers every (ms).
 *
 * Why: Once every server is settled, checks slow down to keep the gateway light.
 * v2: lib/rojo-projects.js:351-360 (rojo.idlePollMs, default 5 x pollMs)
 * Learned from: 2026-11-18, lightweight resources
 * Applies to: rojo_projects, rojo_project, rojo_connect
 * Was the fixed rule rojo.idlePollMs.
 */
export const ROJO_IDLE_POLL_MS = 10_000;

/**
 * Server answer time limit (ms).
 *
 * Why: A local Rojo server answers at once; a slow answer means it is not up.
 * v2: lib/rojo-projects.js:127-144
 * Applies to: rojo_projects, rojo_project, rojo_connect
 * Was the fixed rule rojo.probeTimeoutMs.
 */
export const ROJO_PROBE_TIMEOUT_MS = 1000;

/**
 * Restart crashed servers.
 *
 * Why: A server that should be running and died is started again so Studios keep syncing.
 * v2: lib/rojo-projects.js:293-335
 * Applies to: rojo_projects, rojo_project, rojo_connect
 * Was the fixed rule rojo.restart.crashed.
 */
export const ROJO_RESTART_CRASHED = true;

/**
 * First restart after (ms).
 *
 * Why: A crash is retried quickly, then with doubling gaps.
 * v2: lib/rojo-projects.js:329
 * Applies to: rojo_projects, rojo_project, rojo_connect
 * Was the fixed rule rojo.restart.minMs.
 */
export const ROJO_RESTART_MIN_MS = 1000;

/**
 * Longest gap between restarts (ms).
 *
 * Why: A project that keeps crashing is retried at most every 30 s.
 * v2: lib/rojo-projects.js:329
 * Applies to: rojo_projects, rojo_project, rojo_connect
 * Was the fixed rule rojo.restart.maxMs.
 */
export const ROJO_RESTART_MAX_MS = 30_000;

/**
 * Keep servers running across gateway restarts.
 *
 * Why: Servers run detached and are adopted by the next gateway, so Studios stay synced through an update.
 * v2: lib/rojo-projects.js:7-9,525-544
 * Applies to: rojo_projects, rojo_project, rojo_connect
 * Was the fixed rule rojo.adoptAcrossRestarts.
 */
export const ROJO_ADOPT_ACROSS_RESTARTS = true;

/**
 * Only ever stop real Rojo processes.
 *
 * Why: Saved process ids can be reused after a reboot, so a process is stopped only if it is Rojo.
 * v2: lib/rojo-projects.js:149-172
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: rojo_projects, rojo_project, rojo_connect
 * Was the fixed rule rojo.killOnlyRealRojo.
 */
export const ROJO_KILL_ONLY_REAL_ROJO = true;

/**
 * Server log lines kept.
 *
 * Why: Each server's recent output is kept for the Projects page and agents.
 * v2: lib/rojo-projects.js:26
 * Applies to: rojo_projects, rojo_project, rojo_connect
 * Was the fixed rule rojo.maxLogLines.
 */
export const ROJO_MAX_LOG_LINES = 500;

/**
 * Server log file size (bytes).
 *
 * Why: Bounds the log file each server writes.
 * v2: lib/rojo-projects.js:27
 * Applies to: rojo_projects, rojo_project, rojo_connect
 * Was the fixed rule rojo.maxLogBytes.
 */
export const ROJO_MAX_LOG_BYTES = 1_000_000;

// ---------------------------------------------------------------- the plugin API

/**
 * Studio plugins folder.
 *
 * Why: Where the Rojo Multiplex plugin is installed; Windows only today (on a Mac it should be ~/Documents/Roblox/Plugins).
 * v2: lib/rojo-projects.js:495
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Projects
 * Was the fixed rule rojo.plugin.installFolder.
 */
export const ROJO_PLUGIN_INSTALL_FOLDER = '%LOCALAPPDATA%\\Roblox\\Plugins';

/**
 * Plugin version rojo_connect needs.
 *
 * Why: Older plugins cannot accept the initial sync without a click in Studio.
 * v2: lib/rojo-tools.js:10,21-24
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_connect
 * Agents are told: ROJO_PLUGIN_MIN_AUTOMATION_VERSION_TEXT.
 * Was the fixed rule rojo.plugin.minAutomationVersion.
 */
export const ROJO_PLUGIN_MIN_AUTOMATION_VERSION = 2;

/**
 * What agents are told when ROJO_PLUGIN_MIN_AUTOMATION_VERSION acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule rojo.plugin.minAutomationVersion.
 */
export const ROJO_PLUGIN_MIN_AUTOMATION_VERSION_TEXT = "This Studio has an old Rojo Multiplex plugin that cannot accept the sync by itself. Install the current one from the gateway's Projects page and restart this Studio.";

/**
 * Web pages allowed to read the project list.
 *
 * Why: The plugin API answers any origin; that also lets a local web page read project paths (changes stay blocked).
 * v2: lib/rojo-projects.js:485-486
 * Applies to: Projects
 * Was the fixed rule rojo.plugin.corsOrigins.
 */
export const ROJO_PLUGIN_CORS_ORIGINS = Object.freeze(['*']);

// ---------------------------------------------------------------- rojo_connect

/**
 * Wait for a server to start (s).
 *
 * Why: Starting a project before connecting takes a few seconds.
 * v2: lib/rojo-tools.js:72,107,124
 * Applies to: rojo_project, rojo_connect
 * Was the fixed rule rojo.connect.startWaitSeconds.
 */
export const ROJO_CONNECT_START_WAIT_SECONDS = 20;

/**
 * Connect time limit (s).
 *
 * Why: A large first sync takes a while, but a stuck one must end.
 * v2: lib/rojo-tools.js:87,146,152
 * Applies to: rojo_connect
 * Was the fixed rule rojo.connect.timeoutSeconds.
 */
export const ROJO_CONNECT_TIMEOUT_SECONDS = 45;

/**
 * One project per Studio.
 *
 * Why: The plugin syncs one project at a time; disconnect before connecting another.
 * v2: lib/rojo-tools.js:80
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_connect
 * Was the fixed rule rojo.connect.onePerStudio.
 */
export const ROJO_CONNECT_ONE_PER_STUDIO = true;

/**
 * What an agent is told after a takeover.
 *
 * Why: The agent that took a project over learns which window lost it, so nobody is surprised.
 * v2: new in v3
 * Applies to: rojo_connect
 * Was the fixed rule rojo.connect.takeover.notice.
 */
export const ROJO_CONNECT_TAKEOVER_NOTICE = "Took Rojo project '{project}' over from Studio {previous} on '{previousMachine}'; that window no longer syncs it.";

/**
 * Don't sync into the user's own Studio unasked.
 *
 * Why: Syncing replaces folders in that Studio, so agents leave the user's (autoPick off) Studios alone unless asked.
 * v2: lib/rojo-tools.js:80
 * Only told to agents; the gateway does not enforce it.
 * Applies to: rojo_connect
 * Agents are told: ROJO_CONNECT_AVOID_USER_STUDIOS_TEXT.
 * Was the fixed rule rojo.connect.avoidUserStudios.
 */
export const ROJO_CONNECT_AVOID_USER_STUDIOS = true;

/**
 * What agents are told when ROJO_CONNECT_AVOID_USER_STUDIOS acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule rojo.connect.avoidUserStudios.
 */
export const ROJO_CONNECT_AVOID_USER_STUDIOS_TEXT = "Not the user's Studio (autoPick: false) unless they asked.";

/**
 * Ask before stopping someone else's server.
 *
 * Why: Stopping or removing a project disconnects every Studio syncing it.
 * v2: lib/rojo-tools.js:64
 * Only told to agents; the gateway does not enforce it.
 * Applies to: rojo_project
 * Agents are told: ROJO_PROJECT_ASK_BEFORE_STOPPING_OTHERS_TEXT.
 * Was the fixed rule rojo.project.askBeforeStoppingOthers.
 */
export const ROJO_PROJECT_ASK_BEFORE_STOPPING_OTHERS = true;

/**
 * What agents are told when ROJO_PROJECT_ASK_BEFORE_STOPPING_OTHERS acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule rojo.project.askBeforeStoppingOthers.
 */
export const ROJO_PROJECT_ASK_BEFORE_STOPPING_OTHERS_TEXT = 'stop and remove disconnect every Studio syncing it - ask the user before stopping one you did not start.';

// ---------------------------------------------------------------- cross-machine sync (planned, §5.5)

/**
 * Tunnel the plugin port too.
 *
 * Why: With an SSH tunnel, the plugin on the other machine finds the project list at its own localhost, as it does today.
 * v2: new in v3
 * Applies to: rojo_connect
 * Was the fixed rule rojo.links.forwardManagerPort.
 */
export const ROJO_LINKS_FORWARD_MANAGER_PORT = true;

// ------------------------------------------- settings cut on 2026-12-04
// the user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * First project port.
 *
 * Why: Each project gets its own port counting up from here, skipping the plugin port.
 * Same for everyone: project ports count up from one fixed start; nobody changed it.
 * v2: lib/rojo-projects.js:23,237-241 (rojo.portStart)
 * Applies to: rojo_projects, rojo_project, rojo_connect
 * Was the rule rojo.ports.first (a setting until 2026-12-04).
 */
export const ROJO_PORTS_FIRST = 34900;

/**
 * Rojo servers listen on.
 *
 * Why: A Rojo server hands out your source tree; loopback keeps it on the machine that hosts the project.
 * Same for everyone: a Rojo server hands out your source tree, so it only ever listens on loopback.
 * v2: lib/rojo-projects.js:270
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: rojo_projects, rojo_project, rojo_connect
 * Was the rule rojo.serveAddress (a setting until 2026-12-04).
 */
export const ROJO_SERVE_ADDRESS = '127.0.0.1';

/**
 * Stop servers when the app quits.
 *
 * Why: Quitting the app leaves no Rojo servers behind.
 * Same for everyone: nobody wants Rojo servers left running after the app quits.
 * v2: lib/rojo-projects.js:538-544
 * Applies to: rojo_projects, rojo_project, rojo_connect
 * Was the rule rojo.stopOnQuit (a setting until 2026-12-04).
 */
export const ROJO_STOP_ON_QUIT = true;

/**
 * Gateway's own Rojo plugin in every Studio.
 *
 * Why: The gateway installs and controls its own Rojo client plugin in each Studio it manages, so it knows and decides which window syncs which project; off until that plugin ships.
 * Same for everyone: a release switch: off until the gateway's own Rojo plugin ships, on from that release.
 * v2: new in v3 (v2 installs Rojo Multiplex on the hub from the Projects page)
 * Learned from: 2026-12-04 the user: the gateway manages its own Rojo plugin
 * Applies to: rojo_connect, Projects, Map
 * Was the rule rojo.plugin.managed (a setting until 2026-12-04).
 */
export const ROJO_PLUGIN_MANAGED = false;

/**
 * Accept the initial sync automatically.
 *
 * Why: Agents can't click Studio's confirm prompt; accepting replaces the project's managed folders in that Studio.
 * Same for everyone: agents can't click Studio's confirm prompt, so the initial sync is always accepted.
 * v2: lib/rojo-tools.js:25 (accept = true, always on); per machine new in v3
 * Applies to: rojo_connect
 * Was the rule rojo.connect.autoAcceptInitialSync (a setting until 2026-12-04).
 */
export const ROJO_CONNECT_AUTO_ACCEPT_INITIAL_SYNC = true;

/**
 * A project syncs to one Studio window at a time.
 *
 * Why: Two windows syncing one project both get their folders replaced and it is no longer clear which holds the code, so a second window is refused.
 * Same for everyone: two windows syncing one project lose track of which holds the code; always one window.
 * v2: new in v3 (v2 let any number of Studios sync one project)
 * Learned from: 2026-12-04 the user: Rojo connections are exclusive
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: rojo_connect, Map
 * Agents are told: ROJO_CONNECT_EXCLUSIVE_TEXT.
 * Was the rule rojo.connect.exclusive (a setting until 2026-12-04).
 */
export const ROJO_CONNECT_EXCLUSIVE = true;

/**
 * What agents are told when ROJO_CONNECT_EXCLUSIVE acts; {placeholders} are filled in at runtime.
 * Was the agentText of the rule rojo.connect.exclusive.
 */
export const ROJO_CONNECT_EXCLUSIVE_TEXT = "Rojo project '{project}' is already syncing to Studio {holder} on '{holderMachine}' (since {since}), and a project syncs to one Studio window at a time. To move it to this window, call rojo_connect again with takeover: true; {holder} then stops syncing it.";

/**
 * Taking over a syncing project.
 *
 * Why: A window takes a project from the one syncing it only when the request explicitly asks; refuse means the holder must disconnect first.
 * Same for everyone: a window takes a project only when the request explicitly asks, which suits everyone.
 * v2: new in v3
 * Learned from: 2026-12-04 the user: takes over only on explicit request
 * Applies to: rojo_connect
 * Agents are told: ROJO_CONNECT_TAKEOVER_TEXT.
 * Was the rule rojo.connect.takeover (a setting until 2026-12-04).
 */
export const ROJO_CONNECT_TAKEOVER = 'onRequest';

/**
 * What agents are told when ROJO_CONNECT_TAKEOVER acts; {placeholders} are filled in at runtime.
 * Was the agentText of the rule rojo.connect.takeover.
 */
export const ROJO_CONNECT_TAKEOVER_TEXT = "Rojo project '{project}' is syncing to Studio {holder} on '{holderMachine}' (since {since}), and taking a project over is turned off. Disconnect it there first (rojo_connect action disconnect on {holderId}), or ask the user.";

/**
 * Free a project after its window is gone for (ms).
 *
 * Why: A window that drops out of the Studio list keeps its project for two minutes, longer than a machine reconnect (at most 60 s apart plus a 30 s connect), so a blip never loses the sync, but a closed window frees it soon.
 * Same for everyone: outlasts a reconnect blip but frees a closed window soon; nobody tunes it.
 * v2: new in v3 (see HEALTH_RECONNECT_MAX_MS, HEALTH_CONNECT_TIMEOUT_MS in src/constants/health.js)
 * Applies to: rojo_connect, Map
 * Agents are told: ROJO_CONNECT_RELEASE_AFTER_GONE_MS_TEXT.
 * Was the rule rojo.connect.releaseAfterGoneMs (a setting until 2026-12-04).
 */
export const ROJO_CONNECT_RELEASE_AFTER_GONE_MS = 120000;

/**
 * What agents are told when ROJO_CONNECT_RELEASE_AFTER_GONE_MS acts; {placeholders} are filled in at runtime.
 * Was the agentText of the rule rojo.connect.releaseAfterGoneMs.
 */
export const ROJO_CONNECT_RELEASE_AFTER_GONE_MS_TEXT = "Rojo project '{project}' was freed from Studio {holder} on '{holderMachine}': the window was gone for {goneSeconds} s.";
