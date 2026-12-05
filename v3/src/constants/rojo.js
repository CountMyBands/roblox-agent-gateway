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
 * Plugin API port while v3 is built beside the live gateway. null = ROJO_MANAGER_PORT.
 *
 * Why: The live gateway (v2) serves the Rojo Multiplex plugin on ROJO_MANAGER_PORT; a v3 dev run must never take that port (it would grab it the moment v2 restarts, and the user's plugin would talk to the wrong gateway). Like NETWORK_V3_DEV_PORT (5747) it sits beside the dev gateway port; the cut-over sets it to null.
 * v2: none: new in v3
 * Learned from: docs/REBUILD-PLAN.md §6.1
 * Applies to: rojo_projects, rojo_project, rojo_connect, Projects
 */
export const ROJO_MANAGER_V3_DEV_PORT = 5871;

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
 * Studio plugins folder on Windows.
 *
 * Why: Where the Rojo Multiplex plugin is installed on a Windows machine (the hub today); a Mac uses ROJO_PLUGIN_INSTALL_FOLDER_MAC.
 * v2: lib/rojo-projects.js:495
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Projects
 * Was the fixed rule rojo.plugin.installFolder.
 */
export const ROJO_PLUGIN_INSTALL_FOLDER = '%LOCALAPPDATA%\\Roblox\\Plugins';

/**
 * Studio plugins folder on a Mac.
 *
 * Why: Studio on a Mac loads plugins from here; the plugin install writes the file there, over the machine's SSH link when the Mac is not this PC.
 * v2: none (v2 installs on the hub only)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Projects
 */
export const ROJO_PLUGIN_INSTALL_FOLDER_MAC = '~/Documents/Roblox/Plugins';

/**
 * Plugin install over SSH time limit (ms).
 *
 * Why: Copying the plugin file (well under a megabyte) to another machine takes seconds; a stuck SSH link must not hang the dashboard.
 * v2: none (v2 installs on the hub only)
 * Applies to: Projects
 */
export const ROJO_PLUGIN_INSTALL_TIMEOUT_MS = 60_000;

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
export const ROJO_PLUGIN_MIN_AUTOMATION_VERSION_TEXT = "This Studio has an old Rojo plugin that cannot accept the sync by itself. Install the gateway's plugin from the Projects page and restart this Studio.";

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

// ---------------------------------------------------------------- cross-machine sync (§5.5, features/rojo/links.js)

/**
 * Tunnel the plugin port too.
 *
 * Why: The gateway's plugin reads its project list only at its own localhost:ROJO_MANAGER_PORT, so a Studio on another machine needs that port forwarded back to this PC over its SSH link, whichever link then carries the project itself (also thisPC, for a project hosted on that machine). It is kept to every SSH machine whose Studios may sync; every request through it must carry that machine's plugin secret (ROJO_PLUGIN_API_REQUIRES_SECRET).
 * v2: new in v3
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_connect
 * Was the fixed rule rojo.links.forwardManagerPort.
 */
export const ROJO_LINKS_FORWARD_MANAGER_PORT = true;

/**
 * Which allowed link a cross-machine sync uses, best first.
 *
 * Why: The SSH tunnel keeps everything on loopback, encrypted, and spares Studio its per-host HTTP prompt, so it wins whenever rojo.links.allowed lets it and the machine is reached over SSH; Tailscale and LAN reach Rojo through the gateway's relay on that network's address (ROJO_LINKS_RELAY_KNOWN_MACHINES_ONLY), and LAN traffic is not encrypted, so they come after.
 * v2: new in v3
 * Applies to: rojo_connect, Map
 * Agents are told: ROJO_LINKS_PREFERENCE_TEXT.
 */
export const ROJO_LINKS_PREFERENCE = Object.freeze(['sshTunnel', 'tailscale', 'lan']);

/**
 * What agents are told when no allowed link can reach the machine; {placeholders} are filled in at runtime.
 */
export const ROJO_LINKS_PREFERENCE_TEXT = "Rojo project '{project}' is hosted on '{host}', and none of the links allowed for it can reach '{machine}' now ({why}). Use a Studio on '{host}', or ask the user to allow another link (Settings, Rojo).";

/**
 * Tailscale and LAN syncs go through a relay that lets in only the machine holding the sync.
 *
 * Why: the user: a LAN sync "should only allow devices added to the rag network", the data still going straight over the LAN. Rojo itself stays on loopback (ROJO_SERVE_ADDRESS); for a Tailscale or LAN lease the gateway runs a small relay (features/rojo/relay.js) on this PC's tailnet or LAN address, on the project's port, that passes HTTP and WebSocket traffic to it. Only a request carrying a plugin secret (ROJO_PLUGIN_SECRET_HEADER) of a machine in the gateway gets in (else 401), and only that of the machine whose window holds the project's lease (else 403); Rojo never sees the rest. One Decision per project and kind of refusal. One relay per project while such a lease holds it; nothing polls.
 * v2: none (v2 synced only on the hub)
 * Learned from: 2026-12-04 the user: LAN sync open only to machines added to RAG, over the LAN
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: rojo_connect, Projects, Map
 */
export const ROJO_LINKS_RELAY_KNOWN_MACHINES_ONLY = true;

/**
 * The SSH tunnel's ssh arguments, before the machine's own.
 *
 * Why: A reverse forward of one port, alone in its own ssh process (no remote command, -N), apart from the MCP connection, so a failed forward retries without touching MCP; -v prints the line that says the forward is up, and ExitOnForwardFailure ends a forward that could not bind. The remote side may listen on another port than this PC (the plugin's fixed manager port).
 * v2: none (same shape as transfer.TRANSFER_FORWARD_SSH_ARGS)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_connect, Map
 */
export const ROJO_TUNNEL_SSH_ARGS = '-v -N -o ExitOnForwardFailure=yes -R 127.0.0.1:{remotePort}:127.0.0.1:{port}';

/**
 * First wait before retrying a dropped or failed SSH tunnel (ms).
 *
 * Why: A tunnel that fails (the remote port still held by an ssh that has not quite exited, say) is retried on its own, doubling the gap each time; the same timing as the transfer relay's forward.
 * v2: none (as transfer.TRANSFER_FORWARD_RETRY_MIN_MS)
 * Applies to: rojo_connect, Map
 */
export const ROJO_TUNNEL_RETRY_MIN_MS = 2000;

/**
 * Longest wait between SSH tunnel retries (ms).
 *
 * Why: A machine that stays unreachable is tried once a minute, not hammered.
 * v2: none (as transfer.TRANSFER_FORWARD_RETRY_MAX_MS)
 * Applies to: rojo_connect, Map
 */
export const ROJO_TUNNEL_RETRY_MAX_MS = 60_000;

/**
 * An SSH tunnel up this long resets its retry gap (ms).
 *
 * Why: After a long healthy run, a drop is retried quickly again instead of at the last long gap.
 * v2: none (as transfer.TRANSFER_FORWARD_STEADY_MS)
 * Applies to: rojo_connect
 */
export const ROJO_TUNNEL_STEADY_MS = 60_000;

/**
 * How long rojo_connect waits for a new SSH tunnel to come up (ms).
 *
 * Why: The plugin on the other machine asks for the project list the moment it is told to connect, so the tunnel must be up first; ssh normally reports it within a few seconds.
 * v2: none
 * Applies to: rojo_connect
 */
export const ROJO_TUNNEL_UP_WAIT_MS = 15_000;

/**
 * Leases file, in the data folder.
 *
 * Why: Which window holds which project survives a gateway restart or update, like the servers themselves (ROJO_ADOPT_ACROSS_RESTARTS); one versioned JSON file, written whole and renamed into place.
 * v2: none (v2 had no leases)
 * Applies to: rojo_connect, Map
 */
export const ROJO_LEASES_FILE = 'rojo-leases.json';

/**
 * Leases file format version.
 *
 * Why: A file from a newer gateway is not guessed at: the gateway starts with no leases and says so.
 * v2: none
 * Applies to: rojo_connect, Map
 */
export const ROJO_LEASES_SCHEMA_VERSION = 1;

/**
 * Keep Rojo leases across gateway restarts.
 *
 * Why: A restart or update must not forget which window syncs which project, or a second window could take a project the first is still syncing. A kept lease whose window is not listed gets the full ROJO_CONNECT_RELEASE_AFTER_GONE_MS from the restart, not from when it was saved.
 * v2: none (v2 had no leases)
 * Applies to: rojo_connect, Map
 */
export const ROJO_LEASES_KEEP_ACROSS_RESTARTS = true;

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
 * Why: A Rojo server hands out your source tree; loopback keeps it on the machine that hosts the project, always. A sync to another machine over a Tailscale or LAN link (rojo.links.allowed, both off by default) reaches it through the gateway's relay on that network's address, which lets in only the machine holding the sync (ROJO_LINKS_RELAY_KNOWN_MACHINES_ONLY); an SSH tunnel reaches it on loopback at the other end.
 * Same for everyone: a Rojo server hands out your source tree, so it listens on loopback only.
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
 * Why: The gateway installs its own plugin (features/rojo/plugin/: Rojo's client with the gateway's project list, one plugin for both) in each Studio, so every sync, also one started by hand in Studio, goes through the gateway's leases: the gateway knows and decides which window syncs which project. On: the plugin install writes the gateway's plugin and removes the files the gateway installed before (ROJO_GATEWAY_PLUGIN_OLD_FILE_NAMES), and the plugin API keeps its project list reachable on every SSH machine whose Studios may sync. Off is the fallback (Rojo Multiplex alone, as v2): turn it off here if the gateway's plugin misbehaves, then reinstall the plugin.
 * Same for everyone: a release switch: on from the v3 release; off only as the fallback.
 * v2: new in v3 (v2 installs Rojo Multiplex on the hub from the Projects page)
 * Learned from: 2026-12-04 the user: the gateway manages its own Rojo plugin
 * Applies to: rojo_connect, Projects, Map
 * Was the rule rojo.plugin.managed (a setting until 2026-12-04).
 */
export const ROJO_PLUGIN_MANAGED = true;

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

// ------------------------------------------- the v3 Rojo feature (src/features/rojo/)

/**
 * Projects file, in the data folder.
 *
 * Why: Same name and shape as v2, so the cut-over can carry v2's file (with its pids, so running servers are adopted).
 * v2: lib/rojo-projects.js:184 (rojo-projects.json)
 * Applies to: rojo_projects, rojo_project, rojo_connect, Projects
 */
export const ROJO_PROJECTS_FILE = 'rojo-projects.json';

/**
 * Server logs folder, under the data folder.
 *
 * Why: One log per project, as v2 keeps them.
 * v2: lib/rojo-projects.js:185 (logs/rojo)
 * Applies to: rojo_project, Projects
 */
export const ROJO_LOGS_FOLDER = Object.freeze(['logs', 'rojo']);

/**
 * Runnable Rojo copies folder, under the data folder.
 *
 * Why: Servers outlive the app and Windows locks a running exe, so they run a copy named by its contents; running the bundled file would stop the next build replacing it.
 * v2: server.js:2796-2819 (runnableRojo, rojo-bin)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_project, rojo_connect
 */
export const ROJO_BIN_FOLDER = 'rojo-bin';

/**
 * Bundled plugin file name.
 *
 * Why: The Rojo Multiplex plugin the app ships, installed under this name in Studio's plugins folder.
 * v2: lib/rojo-projects.js:477; server.js:2825
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Projects
 */
export const ROJO_PLUGIN_FILE_NAME = 'RojoMultiplex.rbxm';

/**
 * Wait between checks while waiting for a server (ms).
 *
 * Why: rojo_project start and restart wait for the server to answer, checking twice a second.
 * v2: lib/rojo-projects.js:469
 * Applies to: rojo_project
 */
export const ROJO_WAIT_RUNNING_POLL_MS = 500;

/**
 * Most bytes read from a server's info answer.
 *
 * Why: The info answer is small; a cap keeps a stray program on a project port from filling memory.
 * v2: lib/rojo-projects.js:132
 * Applies to: rojo_projects, rojo_project, rojo_connect
 */
export const ROJO_PROBE_MAX_BYTES = 65_536;

/**
 * Log lines searched for a server's last output.
 *
 * Why: A failing server's last line explains it (shown as the project's detail).
 * v2: lib/rojo-projects.js:259
 * Applies to: rojo_projects, rojo_project
 */
export const ROJO_LAST_OUTPUT_LINES = 40;

/**
 * Log lines quoted when a server does not start.
 *
 * Why: Enough of the log for an agent to see why, without a wall of text.
 * v2: lib/rojo-tools.js:126
 * Applies to: rojo_project
 */
export const ROJO_ERROR_LOG_LINES = 8;

/**
 * Longest wait for a server to start (s).
 *
 * Why: rojo_project's wait_seconds is clamped to 0..this.
 * v2: lib/rojo-tools.js:72,107,124
 * Applies to: rojo_project
 */
export const ROJO_START_WAIT_MAX_SECONDS = 60;

/**
 * Shortest connect time limit (s).
 *
 * Why: rojo_connect's timeout_seconds is clamped to this..ROJO_CONNECT_TIMEOUT_MAX_SECONDS.
 * v2: lib/rojo-tools.js:87,146
 * Applies to: rojo_connect
 */
export const ROJO_CONNECT_TIMEOUT_MIN_SECONDS = 5;

/**
 * Longest connect time limit (s).
 *
 * Why: A stuck first sync must end; the Studio call itself is also bounded by health.callTimeoutMs.
 * v2: lib/rojo-tools.js:87,146
 * Applies to: rojo_connect
 */
export const ROJO_CONNECT_TIMEOUT_MAX_SECONDS = 90;

/**
 * What agents are told when the plugin is missing in a Studio.
 *
 * Why: rojo_connect drives the plugin's automation folder; without the plugin there is nothing to drive.
 * v2: lib/rojo-tools.js:16
 * Applies to: rojo_connect
 */
export const ROJO_PLUGIN_MISSING_TEXT = "The gateway's Rojo plugin is not running in this Studio. Install it from the gateway's Projects page (Install Studio plugin), then restart this Studio.";

/**
 * Agents never take a project from the user's own Studio.
 *
 * Why: Takeover moves the sync away from the window that holds it; agents may do that only from windows the gateway opened (test copies, open_place), never from a Studio the user opened. The user moves it in the project picker.
 * v2: new in v3 (v2 had no leases)
 * Learned from: 2026-12-04 the user: agents never take the sync from the user's own Studio
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: rojo_connect, Map
 * Agents are told: ROJO_CONNECT_KEEP_USER_STUDIO_TEXT.
 */
export const ROJO_CONNECT_KEEP_USER_STUDIO = true;

/**
 * What agents are told when ROJO_CONNECT_KEEP_USER_STUDIO acts; {placeholders} are filled in at runtime.
 */
export const ROJO_CONNECT_KEEP_USER_STUDIO_TEXT = "Rojo project '{project}' is syncing to the user's own Studio {holder} on '{holderMachine}' (since {since}). Agents never take a project from the user's Studio, even with takeover: true. Ask the user to move it (the project picker on the Devices page), or sync another project.";

/**
 * Extra time the rojo_connect Studio call gets beyond timeout_seconds (s).
 *
 * Why: The plugin script waits up to timeout_seconds inside Studio, and the call around it needs a little longer to answer, or the gateway would give up just before the script reports; v2 gave it 20 s.
 * v2: lib/rojo-tools.js:152 ({ timeoutMs: (timeout + 20) * 1000 })
 * Applies to: rojo_connect
 */
export const ROJO_CONNECT_CALL_MARGIN_SECONDS = 20;

// ------------------------------------------- the gateway's own Rojo plugin (features/rojo/plugin/, pluginApi.js)

/**
 * The gateway's plugin file name, in Studio's plugins folder.
 *
 * Why: One plugin, the gateway's: Rojo's client (the user's Rojo Multiplex fork, vendored in features/rojo/plugin/) with the gateway's project list and leases built in. Built with `npm run build:plugin` as Roblox's XML model format, so the install can write each machine's own settings into it; Studio loads it from its plugins folder like a .rbxm.
 * v2: none (v2 installs RojoMultiplex.rbxm; docs/rebuild/rojo-plugin.md)
 * Learned from: 2026-12-04 the user: one gateway plugin, RAG and Rojo together
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Projects
 */
export const ROJO_GATEWAY_PLUGIN_FILE_NAME = 'RobloxAgentGateway.rbxmx';

/**
 * Plugin files the gateway installed before, removed by its install.
 *
 * Why: The gateway's one plugin replaces Rojo Multiplex and the small gateway plugin v3 installed beside it; leaving them would put two Rojo panels in every Studio. Only these exact names, which the gateway (and Rojo Multiplex's own installer) wrote, are removed; the user's other plugins are never touched.
 * v2: lib/rojo-projects.js:486 (RojoMultiplex.rbxm)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Projects
 */
export const ROJO_GATEWAY_PLUGIN_OLD_FILE_NAMES = Object.freeze(['RojoMultiplex.rbxm', 'AgentGatewayRojo.rbxmx']);

/**
 * The gateway's plugin's name in Studio (dock tab and toolbar button).
 *
 * Why: The design council's pick (2026-12-04, Fable r18): "Gateway", what the user already calls it; the Rojo R beside "Projects" says the rest. Written into each copy at install, so renaming needs no rebuild.
 * v2: none
 * Applies to: Projects
 */
export const ROJO_GATEWAY_PLUGIN_NAME = 'Gateway';

/**
 * The gateway's plugin version.
 *
 * Why: The plugin reports it; an older one than this gateway writes is told to ask for a Studio restart after the plugin is reinstalled. Raise it whenever the plugin or its contract with pluginApi.js changes (2: the one plugin with Rojo built in).
 * v2: none
 * Applies to: rojo_connect, Projects
 */
export const ROJO_GATEWAY_PLUGIN_VERSION = 2;

/**
 * The gateway's plugin folder in Studio's CoreGui.
 *
 * Why: The plugin's automation functions (Connect, Disconnect, GetStatus, ListProjects: what rojo_connect drives) and its identity for the gateway (session, window id, version) sit there; execute_luau can reach it and rojo_connect stamps the window's gateway id into it. A new name, so it never meets Rojo Multiplex's or the old gateway plugin's folder in a Studio not yet restarted.
 * v2: lib/rojo-tools.js:16 (CoreGui.RojoMultiplex)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_connect
 */
export const ROJO_GATEWAY_PLUGIN_FOLDER = 'RobloxAgentGateway';

/**
 * Rojo Multiplex's automation folder in Studio's CoreGui.
 *
 * Why: rojo_connect also drives Rojo Multiplex when that is what a Studio runs (the ROJO_PLUGIN_MANAGED fallback, or a Studio not yet restarted after the install).
 * v2: lib/rojo-tools.js:16 (CoreGui.RojoMultiplex)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_connect
 */
export const ROJO_PLUGIN_LEGACY_FOLDER = 'RojoMultiplex';

/**
 * The plugin's automation version (CoreGui folder attribute AutomationVersion).
 *
 * Why: 3: Connect takes the address the gateway picked (host, port). Rojo Multiplex is 2 (Connect takes accept); rojo_connect needs ROJO_PLUGIN_MIN_AUTOMATION_VERSION.
 * v2: lib/rojo-tools.js:10 (2)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_connect
 */
export const ROJO_GATEWAY_PLUGIN_AUTOMATION_VERSION = 3;

/**
 * The header every request from the gateway's plugin carries its machine secret in.
 *
 * Why: Each machine's plugin copy holds a random secret of its own (written at install, kept by the gateway only as a hash, ROJO_PLUGIN_SECRET_PREFIX). It goes on every request: to the plugin API, and to the Rojo server address the gateway hands out, so the Tailscale/LAN relay in front of `rojo serve` lets in only the machine holding the sync (ROJO_LINKS_RELAY_KNOWN_MACHINES_ONLY). The plugin's one place for it is plugin/src/GatewayAuth.lua.
 * v2: none (v2's plugin port had no token)
 * Learned from: 2026-12-04 the user: LAN sync open only to machines added to RAG
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_connect, Projects
 */
export const ROJO_PLUGIN_SECRET_HEADER = 'x-rag-plugin-secret';

/**
 * Random bytes in a machine's plugin secret.
 *
 * Why: 32 bytes (64 hex characters), as the admin and device tokens; unguessable over any network.
 * v2: none
 * Applies to: Projects
 */
export const ROJO_PLUGIN_SECRET_BYTES = 32;

/**
 * Secret store name prefix of the plugin secrets' hashes.
 *
 * Why: Each install's secret is kept only as its SHA-256, in the secret store under '<prefix><machine>.<hash>' (the machine as the value), the same way device tokens are kept, never in a log.
 * v2: none
 * Applies to: Projects
 */
export const ROJO_PLUGIN_SECRET_PREFIX = 'rojo:plugin:';

/**
 * Plugin secrets kept per machine.
 *
 * Why: A new install writes a new secret; the one before stays valid so the Studios still running the earlier copy keep working until they restart. Older ones are dropped.
 * v2: none
 * Applies to: Projects
 */
export const ROJO_PLUGIN_SECRETS_PER_MACHINE = 2;

/**
 * The plugin API answers only requests carrying a valid machine secret.
 *
 * Why: The plugin API is forwarded over SSH to every machine whose Studios may sync, and it took any window id or machine a caller named (review findings G2/N1). With the secret it knows which machine asks, pins the request to that machine, and refuses everything else (one Decision per kind of request). Only while ROJO_PLUGIN_MANAGED: Rojo Multiplex (the fallback) sends no secret.
 * v2: none (v2's plugin port had no token)
 * Learned from: 2026-12-04 the user: only machines added to RAG
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: rojo_connect, Projects
 */
export const ROJO_PLUGIN_API_REQUIRES_SECRET = true;

/**
 * Another machine's plugin gets only the panel's routes on the plugin API.
 *
 * Why: The plugin API's port is forwarded over SSH to every machine whose Studios may sync, so anything on that machine with its plugin's secret reaches it (review finding G2). It gets what the panel needs: the project list, report, Sync, Disconnect, and starting a project its own window holds (rojo_connect's start). Adding, stopping and removing projects and installing plugins stay with the hub (its own plugin, or the dashboard behind the admin token); anything else is refused (403, one Decision per machine and kind of request).
 * v2: none (v2 forwarded no plugin port)
 * Learned from: 2026-12-04 review G2: the tunnel exposed the whole plugin API
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: rojo_connect, Projects
 */
export const ROJO_PLUGIN_API_OTHER_MACHINES_PANEL_ONLY = true;

/**
 * How often the gateway's plugin reports to the gateway (s).
 *
 * Why: A window whose lease was taken over or released disconnects within seconds, and a sync started by hand is checked against the leases as quickly; one small loopback request every few seconds is light.
 * v2: none
 * Applies to: rojo_connect, Map
 */
export const ROJO_GATEWAY_PLUGIN_REPORT_SECONDS = 3;

/**
 * A sync started in the panel accepts the initial sync itself when the project lists this place.
 *
 * Why: As Rojo Multiplex did: a project whose servePlaceIds names the open place is what belongs there, so it syncs without the prompt; one picked for another place still asks, since it may be the wrong game.
 * v2: Rojo Multiplex's plugin (place projects sync without confirmation)
 * Applies to: Projects
 */
export const ROJO_GATEWAY_PLUGIN_AUTO_ACCEPT_PLACE_PROJECT = true;

/**
 * How long a granted lease waits for its window to report the sync (s).
 *
 * Why: Between the lease and the plugin's first "connected" report Rojo is still connecting; a "not connected" report in that time must not free the lease. The longest connect plus its call margin.
 * v2: none
 * Applies to: rojo_connect, Map
 */
export const ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS = ROJO_CONNECT_TIMEOUT_MAX_SECONDS + ROJO_CONNECT_CALL_MARGIN_SECONDS;

/**
 * Only a window the gateway can name may sync through its plugin.
 *
 * Why: A lease names its window; a sync in a window the gateway cannot tell apart (two unpublished places on one machine, say) could not be recorded, so it is refused and disconnected instead of syncing unseen.
 * v2: none (v2 never saw hand-made syncs)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: rojo_connect, Map
 * Agents are told: ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY_TEXT.
 */
export const ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY = true;

/**
 * What the plugin is told when ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY acts; {placeholders} are filled in at runtime.
 */
export const ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY_TEXT = "The gateway can't tell which Studio window this is on '{machine}' ({why}), so it can't sync here by hand. Sync it from the gateway's Devices page.";

// ------------------------------------------- projects hosted on another machine (features/rojo/remote.js)

/**
 * Operating systems a project may be hosted on over SSH.
 *
 * Why: A remote host's `rojo serve` is started, checked and stopped with sh commands over the machine's own SSH link; Macs are the SSH machines today, and a remote Windows host would need PowerShell scripts that are not written.
 * v2: none (v2 hosts on the hub only)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_project, Projects
 */
export const ROJO_REMOTE_HOST_OS = Object.freeze(['mac']);

/**
 * The Rojo program on a remote host.
 *
 * Why: Run from the project's folder so a Rokit, Aftman or Foreman shim picks the Rojo that project pins, as on the hub.
 * v2: none
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_project, rojo_connect
 */
export const ROJO_REMOTE_COMMAND = 'rojo';

/**
 * Folders put before PATH on a remote host.
 *
 * Why: A command over SSH runs without the login shell's PATH, so the usual homes of Rojo and its toolchain managers are added.
 * v2: none
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_project, rojo_connect
 */
export const ROJO_REMOTE_PATH = '$HOME/.rokit/bin:$HOME/.aftman/bin:$HOME/.foreman/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin';

/**
 * Server logs folder on a remote host.
 *
 * Why: A remote server's output stays on its host, one log per project; the gateway copies its last line into the project's log on the hub at each check.
 * v2: none
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_project, Projects
 */
export const ROJO_REMOTE_LOGS_FOLDER = '~/Library/Logs/AgentGateway/rojo';

/**
 * Time limit of one SSH command to a remote host (ms).
 *
 * Why: Starting, checking or stopping a server is one short command; a stuck SSH link must not hold the polling pass or the dashboard.
 * v2: none
 * Applies to: rojo_project, rojo_connect, Projects
 */
export const ROJO_REMOTE_CALL_TIMEOUT_MS = 20_000;

/**
 * Check a running remote server every (ms).
 *
 * Why: Each check is an SSH command; a running server is checked at this pace instead of every polling pass, to keep the gateway light (a starting or failing one is checked every pass).
 * v2: none
 * Learned from: 2026-11-18, lightweight resources
 * Applies to: rojo_projects, rojo_connect
 */
export const ROJO_REMOTE_CHECK_MS = 30_000;

/**
 * Links a project hosted on another machine can use.
 *
 * Why: From a remote host the gateway can carry a project only to the hub, over an SSH forward on the host's own link (ssh -L, the reverse of the hub's tunnels). It does not know the host's tailnet or LAN address, and does not chain tunnels to a third machine, so those syncs are refused.
 * v2: none
 * Applies to: rojo_connect, Map
 * Agents are told: ROJO_REMOTE_HOST_LINKS_TEXT.
 */
export const ROJO_REMOTE_HOST_LINKS = Object.freeze(['sshTunnel']);

/**
 * What agents are told when ROJO_REMOTE_HOST_LINKS acts; {placeholders} are filled in at runtime.
 */
export const ROJO_REMOTE_HOST_LINKS_TEXT = "Rojo project '{project}' is hosted on '{host}', and a project hosted there reaches only Studios on '{host}' itself or on the hub '{hub}' (over an SSH tunnel). Use a Studio on '{host}' or '{hub}'.";

/**
 * The SSH tunnel's ssh arguments when the project's host is the remote machine.
 *
 * Why: The reverse of ROJO_TUNNEL_SSH_ARGS: a local forward over the host's SSH link, so a Studio on the hub connects to localhost:<port> and the server stays on loopback on its host.
 * v2: none
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_connect, Map
 */
export const ROJO_TUNNEL_SSH_ARGS_LOCAL = '-v -N -o ExitOnForwardFailure=yes -L 127.0.0.1:{port}:127.0.0.1:{remotePort}';

/**
 * What ssh -v prints once a local forward listens.
 *
 * Why: The local forward is up once ssh says it listens; the remote forward's line (TRANSFER_FORWARD_UP_PATTERN) never comes for it.
 * v2: none
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_connect
 */
export const ROJO_TUNNEL_LOCAL_UP_PATTERN = 'local forwarding listening on';
