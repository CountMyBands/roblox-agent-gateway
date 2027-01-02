// @ts-check
// Fixed values for rojo: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/rojo.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

// ---------------------------------------------------------------- servers and ports

/**
 * The gateway's plugin API port.
 *
 * Why: The gateway's plugin in Studio looks for the project list on this port.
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
 * Why: Empty uses RAG_ROJO, then the bundled Rojo 7.7 (with the Windows symlink fix), then rojo on PATH. Only a hub
 * built with npm run prepare:rojo bundles Rojo, so PATH is how any other install finds it. v2's env name
 * ROJO_MULTIPLEX_ROJO is no longer read (the user, 2026-12-08).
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
 * Why: Where the gateway's plugin is installed on a Windows machine; a Mac uses ROJO_PLUGIN_INSTALL_FOLDER_MAC.
 * v2: lib/rojo-projects.js:495
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Projects
 * Was the fixed rule rojo.plugin.installFolder.
 */
export const ROJO_PLUGIN_INSTALL_FOLDER = '%LOCALAPPDATA%\\Roblox\\Plugins';

/**
 * Studio plugins folder on a Mac.
 *
 * Why: Studio on a Mac loads plugins from here; the plugin install writes the file there, through the Mac's app when the Mac is not this PC.
 * v2: none (v2 installs on the hub only)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Projects
 */
export const ROJO_PLUGIN_INSTALL_FOLDER_MAC = '~/Documents/Roblox/Plugins';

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
 * Plugin version a test copy's one-time sync needs (TEST_COPIES_ROJO_SYNC): its automation Connect takes copyOf.
 *
 * Why: older plugins refuse a project with servePlaceIds in a local file (PlaceId 0), which every copy is.
 * Applies to: TEST_COPIES_ROJO_SYNC
 */
export const ROJO_PLUGIN_COPY_SYNC_AUTOMATION_VERSION = 4;

/**
 * Plugin version a test copy's sync with no live connection needs (TEST_COPIES_ROJO_SYNC_ONCE): its automation folder
 * has SyncOnce. A copy whose plugin is older gets the one-time Connect instead (ROJO_PLUGIN_COPY_SYNC_AUTOMATION_VERSION).
 *
 * Why: SyncOnce came with plugin automation version 5.
 * Applies to: TEST_COPIES_ROJO_SYNC_ONCE, sync_test_copy
 */
export const ROJO_PLUGIN_SYNC_ONCE_AUTOMATION_VERSION = 5;

/**
 * Why a project's sync is refused for a copy of a place the project does not list in its servePlaceIds (the project's
 * own allowed places, core/rojoAccess.js placeRefusal); {project}, {places} (its places, or "no places") and {game}
 * (the copy's game) are filled in at runtime.
 * Applies to: sync_test_copy, TEST_COPIES_ROJO_SYNC
 * Learned from: the user, 2026-12-11 ("make it only allowed for playtests of games that are allowed for that project")
 */
export const ROJO_SYNC_OWN_PLACES_ONLY_TEXT = '{project} syncs only into copies of its own places ({places}); this copy is of {game}.';

/**
 * Why a test copy's sync is refused for any window that is not a gateway test copy (open_test_copy or run_playtest),
 * the user's own Studios included, even one with the project's place open; {window} is filled in at runtime.
 * Applies to: sync_test_copy, TEST_COPIES_ROJO_SYNC
 * Learned from: the user, 2026-12-11 ("make sure the sync tool only works for test copies for right now, i dont want agents manually syncing")
 */
export const ROJO_SYNC_TEST_COPIES_ONLY_TEXT = '{window} is not a gateway test copy: sync_test_copy only syncs test copies opened by open_test_copy or run_playtest.';

/**
 * What agents are told when ROJO_PLUGIN_MIN_AUTOMATION_VERSION acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule rojo.plugin.minAutomationVersion.
 */
export const ROJO_PLUGIN_MIN_AUTOMATION_VERSION_TEXT = "This Studio has an old Rojo plugin that cannot accept the sync by itself. Install the gateway's plugin from the Projects page and restart this Studio.";

/**
 * The plugin API answers Studio only: no CORS headers, no preflight, and a request carrying an Origin header is refused.
 *
 * Why: Browsers send Origin on every cross-origin fetch; Studio's HttpService never does. With CORS open to any origin (v2's '*', ROJO_PLUGIN_CORS_ORIGINS until 2026-12-08), any web page open on the PC could read the project list and its paths. Nothing in the dashboard or the app calls this port; the dashboard uses its own /api on the gateway port.
 * v2: lib/rojo-projects.js:485-486 (CORS '*'; v2 answered every origin)
 * Learned from: (the user, 2026-12-08) safety sweep
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: rojo_connect, Projects
 * Agents are told: ROJO_PLUGIN_API_STUDIO_ONLY_TEXT.
 */
export const ROJO_PLUGIN_API_STUDIO_ONLY = true;

/**
 * What a caller is told when ROJO_PLUGIN_API_STUDIO_ONLY acts.
 */
export const ROJO_PLUGIN_API_STUDIO_ONLY_TEXT = "Refused: the Rojo plugin port answers Studio's plugin only, never a web page.";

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
 * How long a window gets to answer a disconnect or a status question (s). A connect has ROJO_FIRST_SYNC_SECONDS.
 *
 * Why: neither moves any of the project, but the window may be busy; one that is stuck must not hold whoever asked.
 * v2: lib/rojo-tools.js:87,146,152
 * Applies to: rojo_connect
 * Was the fixed rule rojo.connect.timeoutSeconds.
 */
export const ROJO_CONNECT_TIMEOUT_SECONDS = 45;

/**
 * The last resort for a first sync, a live window's connect or a test copy's one-time sync (s): only a Studio that no longer
 * answers gets this far. While the sync moves it goes on; a transfer that stands still ends on its own, over another
 * machine's link after ROJO_RELAY_STALL_MS, and any at the 120 s Studio gives one request.
 *
 * Why: the whole sync had 45 s (a window) or 60 s (a copy), moving or not. At the end of it the tunnel was closed, which cut
 *   the transfer, and the next try began at the first byte again. On 2027-01-01 a 147 MB project could not get into a copy
 *   on a machine whose line carries 9 MB/s while others used it too. Two requests can be large (the tree, then the models that
 *   are replaced whole), each at most 120 s; the rest is Studio applying it, 6 s for that project. Studio's own tool ends a
 *   script after 300 s, and this has to answer before that.
 * Applies to: rojo_connect, sync_test_copy, open_test_copy, run_playtest, Projects
 */
export const ROJO_FIRST_SYNC_SECONDS = 280;

/**
 * A relayed transfer of which nothing moved for this long is ended (ms).
 *
 * Why: a link that hangs must not hold a sync. Rojo needs under 1 s to begin its answer for a big project, several on a full
 *   processor, and the hub itself can stand still for 30 s when it is short of memory (PLAYTESTS_SCRIPTED_GIT_TIMEOUT_MS).
 * Applies to: rojo_connect, sync_test_copy, open_test_copy, run_playtest
 */
export const ROJO_RELAY_STALL_MS = 60_000;

/**
 * Rojo's answers from this size on leave the relay compressed, when the client takes that (bytes). Studio takes zstd and gzip.
 *
 * Why: the line to another machine is what a first sync waits for. A project's 147 MB cross as 40 MB, for 0.6 s of processor
 *   time; into a copy on another network the whole sync took 13 s, where the plain transfer alone took 18 s. Below this size
 *   there is nothing to win.
 * Applies to: rojo_connect, sync_test_copy, open_test_copy, run_playtest
 */
export const ROJO_RELAY_COMPRESS_MIN_BYTES = 64 * 1024;

/**
 * How much of an answer is compressed at a time (bytes).
 *
 * Why: each piece is one turn on a thread beside the gateway's own, and on a full processor every turn waits. In the 64 KB
 *   pieces the answer comes in, 147 MB took 11 s there; this is also all of it the hub holds at once.
 * Applies to: rojo_connect, sync_test_copy, open_test_copy, run_playtest
 */
export const ROJO_RELAY_COMPRESS_PIECE_BYTES = 1024 * 1024;

/** How hard it is compressed (zstd's and gzip's level): the fastest. The next ones cost twice the processor time for 15% less. */
export const ROJO_RELAY_COMPRESS_LEVEL = 1;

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
 * A Rojo project syncs only into a window of its own game: one whose published place is in the project's servePlaceIds.
 *
 * Why: Rojo replaces the folders it manages, so a sync into another game's window would overwrite that game's code.
 * On 2026-12-05 the Devices panel offered "Move here" for a window it labelled "different game". Every way in is
 * refused (the dashboard's move, rojo_connect, the plugin's own Connect and a plugin report claiming a lease), with no
 * agent override. A window known to hold no published place (its place answered PlaceId 0: a local file) is refused
 * too for a project with servePlaceIds (ROJO_CONNECT_SAME_GAME_ONLY_LOCAL_FILE_TEXT): Rojo and the plugin refuse to
 * sync it there anyway, so a lease there could only come from a plugin matched to the wrong window. A test copy is
 * judged as before (its code comes from its one-time copy sync, which takes no lease). A window whose place was not
 * read yet, and a project with no servePlaceIds, are allowed. The Devices map marks each window compatible: true/false so the panel offers
 * Move here only where the project may sync.
 * Learned from: orchestrator, 2026-12-05 (Devices health: "Never sync a project into a different game"); orchestrator,
 * 2026-12-11 (two projects were granted into a second user's unpublished local file while they synced into the user's
 * own places; the gateway then reconnected into the local file for twenty minutes)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: rojo_connect, Map, Projects, the Studio plugin
 * Agents are told: ROJO_CONNECT_SAME_GAME_ONLY_TEXT.
 */
export const ROJO_CONNECT_SAME_GAME_ONLY = true;

/**
 * The plain reason ROJO_CONNECT_SAME_GAME_ONLY gives, on the dashboard and to agents; {window}, {project} and {place} are filled in at runtime.
 */
export const ROJO_CONNECT_SAME_GAME_ONLY_TEXT = '{window} is a different game; {project} only syncs into {place}';

/**
 * The dashboard's Move here never syncs a Rojo project live into a test copy: a copy gets its code once, from
 * sync_test_copy (a one-time copy sync from a pinned snapshot), and a live sync moved into it would change an agent's
 * running test under it. The picker never lists copies (the user 2026-12-15: "also why am i able to sync test copies");
 * this is what the dashboard's sync route answers when one is named anyway. {project} is filled in at runtime.
 */
export const ROJO_PICK_TEST_COPY_TEXT = "Test copies get their code from sync_test_copy, so {project} can't sync live into one";

/**
 * The plain reason ROJO_CONNECT_SAME_GAME_ONLY gives for a window with no published place; {window}, {project} and {place} are filled in at runtime.
 */
export const ROJO_CONNECT_SAME_GAME_ONLY_LOCAL_FILE_TEXT = '{window} is not a published place (a local file); {project} only syncs into {place}';

/**
 * Where a project syncs when no window is named (rojo_connect without target_studio_id): a Studio of the game on the
 * first machine in rojo.syncOrder (empty, the default: the hub, then the other machines) whose Studios may sync
 * (rojo.maySync), the user's own before one the gateway opened; never a test copy, a play session or a Start Page.
 * With none open, nothing syncs: the agent is told to open the game on the first machine of that order (open_place)
 * and call again. A project that already syncs stays where it is; when the game later opens on a machine earlier in
 * the order, the sync stays put too (never pulled from a window mid-work) and the Studio plugin's Move here moves it
 * in one click.
 *
 * Why: the hub's user is the one editing. Syncs go to their Studio when they have the game open, else to the one that
 * does, with no dashboard pick needed; with none open, theirs is the one to open. The order is a setting so no
 * machine is named in code.
 * Applies to: rojo_connect
 * Learned from: the user, 2026-12-07 (the hub user's Studio first, else whichever Studio has the game open, else open
 * it on the hub; every game), then rojo.syncOrder the same day (no special rules for one machine)
 * Agents are told: ROJO_SYNC_PREFER_HUB_WINDOW_TEXT, and ROJO_SYNC_PREFER_HUB_WINDOW_NONE_TEXT when no Studio has it open.
 */
export const ROJO_SYNC_PREFER_HUB_WINDOW = true;

/**
 * rojo_connect's description line for ROJO_SYNC_PREFER_HUB_WINDOW; {order} is rojo.syncOrder's machines, first to
 * last ("'win', then 'agent', 'den'").
 */
export const ROJO_SYNC_PREFER_HUB_WINDOW_TEXT = 'Leave out target_studio_id to let the gateway pick a Studio with the game open, trying machines in this order: {order}.';

/**
 * What rojo_connect answers under ROJO_SYNC_PREFER_HUB_WINDOW when no Studio has the project's game open; {first} is
 * the first machine in rojo.syncOrder.
 */
export const ROJO_SYNC_PREFER_HUB_WINDOW_NONE_TEXT = "No Studio has {project} open, so nothing was synced. Open it on '{first}' with open_place ({place}), then call rojo_connect again without target_studio_id.";

/**
 * Ask before stopping someone else's server.
 *
 * Why: Stopping or removing a project disconnects every Studio syncing it.
 * v2: lib/rojo-tools.js:64
 * Only told to agents; the gateway does not enforce it.
 * Applies to: rojo_project
 * Agents are told: ROJO_PROJECT_ASK_BEFORE_STOPPING_OTHERS_TEXT.
 * Was the fixed rule rojo.project.askBeforeStoppingOthers.
 * Doc-only: only told to agents, in rojo_project's description (src/features/rojo/index.js reads ROJO_PROJECT_ASK_BEFORE_STOPPING_OTHERS_TEXT); nothing enforces it.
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
 * Why: The gateway's plugin reads its project list only at its own localhost:ROJO_MANAGER_PORT, so a Studio on another machine needs that port forwarded back to this PC through its app, whichever link then carries the project itself (also thisPC, for a project hosted on that machine). It is kept to every such machine whose Studios may sync, on their own or only as picked on the dashboard (rojo.maySync dashboard, or auto off the host: the panel there lists the projects and says so); every request through it must carry that machine's plugin secret (ROJO_PLUGIN_API_REQUIRES_SECRET).
 * v2: new in v3
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_connect
 * Was the fixed rule rojo.links.forwardManagerPort.
 */
export const ROJO_LINKS_FORWARD_MANAGER_PORT = true;

/**
 * Which allowed link a cross-machine sync uses, best first.
 *
 * Why: The app's tunnel keeps everything on loopback, carried inside the device link, and spares Studio its per-host HTTP prompt, so it wins whenever rojo.links.allowed lets it and the machine's app carries tunnels; Tailscale and LAN reach Rojo through the gateway's relay on that network's address (ROJO_LINKS_RELAY_KNOWN_MACHINES_ONLY), the LAN encrypted between the gateway's apps (ROJO_LINKS_LAN_ENCRYPTED), so they come after.
 * v2: new in v3
 * Applies to: rojo_connect, Map
 * Agents are told: ROJO_LINKS_PREFERENCE_TEXT.
 */
export const ROJO_LINKS_PREFERENCE = Object.freeze(['appTunnel', 'tailscale', 'lan']);

/**
 * Links renamed in saved settings and leases: an old name read back is taken as its new one.
 *
 * Why: The link through a machine's SSH connection became the link through its app when every machine moved to its app's link (MACHINES_APP_LINK_ONLY); rojo.links.allowed values saved as 'sshTunnel' are rewritten by the settings migration (rules/store.js) and a lease saved with it is restored as 'appTunnel'.
 * v2: none
 * Learned from: the user, 2026-12-09 ("you should have to install the app and then pair with the hub")
 * Applies to: rojo_connect, Settings, Rojo
 */
export const ROJO_LINKS_RENAMED = Object.freeze({ sshTunnel: 'appTunnel' });

/**
 * What agents are told when no allowed link can reach the machine; {placeholders} are filled in at runtime.
 */
export const ROJO_LINKS_PREFERENCE_TEXT = "Rojo project '{project}' is hosted on '{host}', and none of the links allowed for it can reach '{machine}' now ({why}). Use a Studio on '{host}', or ask the user to allow another link (Settings, Rojo).";

/**
 * Tailscale and LAN syncs go through a relay that lets in only the machine holding the sync.
 *
 * Why: the user: a LAN sync "should only allow devices added to the rag network", the data still going straight over the LAN. Rojo itself stays on loopback (ROJO_SERVE_ADDRESS); for a Tailscale or LAN lease the gateway runs a small relay (features/rojo/relay.js) on this PC's tailnet or LAN address, on the project's port, that passes HTTP and WebSocket traffic to it (on the LAN only over TLS, ROJO_LINKS_LAN_ENCRYPTED). Only a request carrying a plugin secret (ROJO_PLUGIN_SECRET_HEADER) of a machine in the gateway gets in (else 401), and only that of the machine whose window holds the project's lease (else 403); Rojo never sees the rest. One Decision per project and kind of refusal. One relay per project while such a lease holds it; nothing polls.
 * v2: none (v2 synced only on the hub)
 * Learned from: 2026-12-04 the user: LAN sync open only to machines added to RAG, over the LAN
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: rojo_connect, Projects, Map
 */
export const ROJO_LINKS_RELAY_KNOWN_MACHINES_ONLY = true;

/**
 * A tunnel to another machine reaches Rojo only through a secret-checking relay on this PC's loopback.
 *
 * Why: the user (2026-12-06, B): while the hub's Rojo is forwarded to another machine (Second PC, the Mac), any program there could read the project or change its scripts through Rojo's API at its own 127.0.0.1:<port>, so the link needs a secret first. Rojo itself has no authentication, so the check sits in front of it: for each project a tunnel carries, the gateway runs the same relay as Tailscale and LAN (features/rojo/relay.js, ROJO_LINKS_RELAY_KNOWN_MACHINES_ONLY) on 127.0.0.1 at a free port, and the tunnel on that machine points at the relay, never at Rojo. Only a request carrying the plugin secret of the machine whose window holds the project's lease gets through (else 401/403, one Decision per kind); the secret is not passed on. The gateway's plugin already sends its machine's secret on every HTTP request and on the WebSocket (plugin/src/GatewayAuth.lua), so nothing changes for the user. A program on that machine that reads the plugin file in that user's Roblox plugins folder can still find the secret; a new install writes a new one.
 * v2: none (v2 synced only on the hub)
 * Learned from: 2026-12-06 the user: "add a secret check to that link first" (the Second PC sync risk)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: rojo_connect, Projects, Map
 */
export const ROJO_TUNNEL_SECRET_CHECK = true;

/**
 * LAN sync is encrypted: TLS between the gateway's own apps, pinned to the hub's certificate.
 *
 * Why: the user (Q17): Rojo sync over the LAN must be encrypted, by default. Studio's Rojo client can't pin a certificate and refuses a self-signed one, so the encrypted hop is between the gateway's processes: the hub's LAN relay serves only TLS with the hub's certificate (src/tls/hubCert.js; no plain-HTTP listener on the LAN address), and on a machine paired by code the gateway app listens on that machine's loopback at the project's port and carries each connection to the relay over TLS pinned to the certificate's SHA-256 fingerprint (src/devices/rojoForward.js), so Studio is pointed at localhost there. The pin travels with pairing only (machines/pairing.js): a pairing made before pins is never given one later (it pairs again: the user, 2026-12-08), and a different one is never taken. The plugin secret is checked by the relay as before, inside TLS. A machine with no gateway app is refused a LAN sync, naming this, rather than sent in the clear. Tailscale stays as it was: WireGuard already encrypts it, and Studio connects to the tailnet relay directly.
 * v2: none (v2 synced only on the hub)
 * Learned from: 2026-12-04 the user (Q17): LAN sync encrypted, by default
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: rojo_connect, Projects, Map
 * Agents are told: ROJO_LINKS_LAN_ENCRYPTED_TEXT.
 */
export const ROJO_LINKS_LAN_ENCRYPTED = true;

/**
 * What agents are told when ROJO_LINKS_LAN_ENCRYPTED refuses a LAN sync to a machine with no gateway app; {placeholders} are filled in at runtime.
 */
export const ROJO_LINKS_LAN_ENCRYPTED_TEXT = "Rojo project '{project}' reaches '{machine}' over the LAN only encrypted, through the gateway app on a machine paired by code, and '{machine}' has none. Ask the user to pair it (Add a machine), or use a Studio on '{host}'.";

/**
 * First wait before retrying a dropped or failed tunnel (ms).
 *
 * Why: A tunnel that fails (the remote port still held by a listener that has not quite closed, say) is retried on its own, doubling the gap each time; the same timing as the transfer relay's forward.
 * v2: none (as transfer.TRANSFER_FORWARD_RETRY_MIN_MS)
 * Applies to: rojo_connect, Map
 */
export const ROJO_TUNNEL_RETRY_MIN_MS = 2000;

/**
 * Longest wait between tunnel retries (ms).
 *
 * Why: A machine that stays unreachable is tried once a minute, not hammered.
 * v2: none (as transfer.TRANSFER_FORWARD_RETRY_MAX_MS)
 * Applies to: rojo_connect, Map
 */
export const ROJO_TUNNEL_RETRY_MAX_MS = 60_000;

/**
 * How long rojo_connect waits for a new tunnel to come up (ms).
 *
 * Why: The plugin on the other machine asks for the project list the moment it is told to connect, so the tunnel must be up first; the app normally reports it within a few seconds.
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
 * Why: A restart or update must not forget which window syncs which project, or a second window could take a project the first is still syncing. A kept lease whose window is not listed gets the full ROJO_CONNECT_RELEASE_AFTER_GONE_MS from the restart, not from when it was saved, and none of it runs while its machine is down (ROJO_CONNECT_KEEP_WHILE_MACHINE_DOWN).
 * v2: none (v2 had no leases)
 * Applies to: rojo_connect, Map
 */
export const ROJO_LEASES_KEEP_ACROSS_RESTARTS = true;

/**
 * A lease whose window has a different place open than every place its project serves (servePlaceIds; both known) is freed.
 *
 * Why: Rojo refuses to sync a place its project does not serve, so such a lease is never a real sync: it comes from a
 * plugin matched to the wrong window. One did on 2026-12-05: Jungle Base's plugin, matched to the user's own Hollow Game window
 * by a build without the placeId check (9acb0c2), took Jungle Base's lease there at 10:37 and kept it across the restart,
 * so every rojo_connect into Jungle Base was refused ("the user's own Studio holds it") and its test copies ran old code
 * for over an hour. Checked on every sweep (each poll and every claim); only the gateway's record goes, the window's own
 * sync is never touched. A window with no published place (a test copy) and a project with no servePlaceIds are kept.
 * Applies to: rojo_connect, the Studio plugin, Map
 * Learned from: orchestrator, 2026-12-05 ("The gateway has a stale Rojo binding")
 */
export const ROJO_LEASES_DROP_PLACE_MISMATCH = true;

/**
 * A window whose sync drops on its own (its plugin reports it no longer syncs, without the person disconnecting) is
 * reconnected by the gateway, keeping its lease meanwhile: up to ROJO_SYNC_REATTACH_TRIES tries, ROJO_SYNC_REATTACH_EVERY_MS apart.
 *
 * Why: A dropped sync used to free the lease at the plugin's next report, silently, and nothing ever reconnected it, so
 * the place kept old code and every test copy made from it ran that (orchestrator, 2026-12-05: "Re-attach after
 * restarts"). A person's Disconnect (the panel, or rojo_connect disconnect) tells the gateway and is never undone; a
 * sync still down after the last try lets the lease go as before and stays marked down (ROJO_SYNC_DOWN_ALERT_MS).
 * Only a sync its plugin reported Connected is reconnected: a lease that never got there was a connect that failed
 * (a dead address, a declined prompt), and its lease goes; a lease kept across a gateway restart counts as connected.
 * Applies to: the Studio plugin, rojo_connect, Map, Projects
 * Learned from: orchestrator, 2026-12-05 (Jungle Base stalled at an old Build after a restart); QA, 2026-12-06 (a failed Connect was reconnected)
 */
export const ROJO_SYNC_REATTACH = true;

/** How many times the gateway reconnects a dropped sync before it lets the lease go (ROJO_SYNC_REATTACH). */
export const ROJO_SYNC_REATTACH_TRIES = 4;

/**
 * A reconnect try that is refused, not failed, ends the lease at once with one Decision instead of being tried again:
 * the gateway's own rules refuse the window (ROJO_CONNECT_SAME_GAME_ONLY, who may sync, the link), or the window's
 * plugin answers with one of its refusals (ROJO_SYNC_REATTACH_REFUSED_PATTERN). The sync stays marked down until
 * someone connects it again, as after the last try.
 *
 * Why: a refusal says the same thing every time, so trying again only repeats it. A lease the gateway had wrongly
 * placed in a second user's unpublished local file was reconnected about every 3 s for twenty minutes, each answer
 * "<project> only syncs into its own place", and every line said "try 1 of 4" (each report that seemed to bring it
 * back started a new count).
 * Applies to: the Studio plugin, rojo_connect, Map
 * Learned from: orchestrator, 2026-12-11 (Jungle Base's and Hollow Game's syncs into the local file 05:23-05:44Z)
 */
export const ROJO_SYNC_REATTACH_REFUSED = true;

/**
 * The plugin's answers to a connect that are refusals (its place check, AutomationApi.lua): a reconnect that gets one
 * ends the lease (ROJO_SYNC_REATTACH_REFUSED). A regular expression source, matched case-insensitively.
 */
export const ROJO_SYNC_REATTACH_REFUSED_PATTERN = 'only syncs into its own place|does not serve place|copyOf is only for a test copy';

/**
 * A dropped sync whose window is in Play is not reconnected until the window is back in Edit, and waiting spends no
 * try (ROJO_SYNC_REATTACH_TRIES): the gateway looks again every ROJO_SYNC_REATTACH_PLAY_CHECK_MS and keeps the lease.
 *
 * Why: A connect sent to a window in Play runs in the Play session and fails, so every try failed, and after the last
 * one the lease went: Jungle Base's sync dropped in the 00:27Z update while the user was in Play (00:12-00:37Z) and was
 * gone when he stopped, so test copies ran old code until someone reconnected it by hand. The update itself drops the
 * plugin's Rojo socket (Studio logs "Failed ws recv" on the project's port seconds after every gateway restart).
 * Applies to: the Studio plugin, rojo_connect, Map
 * Learned from: orchestrator, 2026-12-07 ("Jungle Base sync down" at 00:36Z, after the 00:27Z update)
 */
export const ROJO_SYNC_REATTACH_WAIT_FOR_EDIT = true;

/**
 * On a machine whose Studios sync only what the user picks (rojo.maySync: a dashboard-only machine such as Second PC), a
 * dropped sync is reconnected like any other (ROJO_SYNC_REATTACH, ROJO_SYNC_REATTACH_WAIT_FOR_EDIT) when its lease is one
 * The user made themselves (by 'user': the dashboard's picker or Connect). An agent's lease there is never reconnected: agents
 * still cannot pick or connect a window on such a machine.
 *
 * Why: Every gateway restart cuts each plugin's Rojo socket, and a pick-only machine's sync then stayed down: Hollow
 * Game's sync into a second user's window dropped two seconds after the 04:03Z update and its lease went, so it was down until
 * someone picked it again.
 * v2: none: new in v3
 * Applies to: Map, the Studio plugin
 * Learned from: the user, 2026-12-07 (yes to reconnecting their own picks on Second PC after a restart or a link reset)
 */
export const ROJO_SYNC_REATTACH_USER_PICKS = true;

/** How often the gateway looks whether a window in Play is back in Edit, to reconnect its dropped sync (ms; ROJO_SYNC_REATTACH_WAIT_FOR_EDIT). */
export const ROJO_SYNC_REATTACH_PLAY_CHECK_MS = 5_000;

/** How long the gateway waits between reconnect tries of a dropped sync (ms; ROJO_SYNC_REATTACH): a crashed Rojo server is restarted within this. */
export const ROJO_SYNC_REATTACH_EVERY_MS = 15_000;

/**
 * A dropped sync still down after this long (ms) is written to Activity once, and shows as down on Devices and Projects (syncDown) until it is back.
 *
 * Why: the user must act when a sync stays down (its place goes stale and so does every test copy of it), and a sync that
 * reconnects within seconds needs nothing from him. Calm UI: colour only when he must act. Only a drop the gateway is
 * reconnecting (ROJO_SYNC_REATTACH, not on a pick-only machine, not after the last try), or one an agent's test copy of
 * the project needs (opened since the drop: syncDown.needed), gets the Decision and syncDown.retrying or needed; any
 * other drop is the user's choice to leave and stays quiet (syncDown with retrying: false, needed: false; no Decision).
 * Applies to: Activity, Map, Projects, rojo_projects
 * Learned from: orchestrator, 2026-12-05 ("Make a dropped sync visible"); the user, 2026-12-06 (a second user's window, yellow
 * "dropped · retrying, 0 tries" after a deploy released it: "why are these warnings tho what if i just dont want to sync right now")
 */
export const ROJO_SYNC_DOWN_ALERT_MS = 30_000;

/** How long the gateway waits for one hub window's Rojo status when checking a test copy's code (s; TEST_COPIES_WARN_STALE_CODE). */
export const ROJO_SYNC_CHECK_SECONDS = 5;

/**
 * What a test copy's answer says when its code may be old (TEST_COPIES_WARN_STALE_CODE); {project}, {window}, {since},
 * {windows}. paused: the sync dropped while its window was in Play (a gateway restart cuts every plugin's Rojo socket),
 * and it reconnects only once that window is back in Edit (ROJO_SYNC_REATTACH_WAIT_FOR_EDIT).
 */
export const ROJO_SYNC_STALE_COPY_TEXT = Object.freeze({
  down: "{project}'s Rojo sync into {window} has been down since {since}, so this copy may have old code.",
  paused: "{project}'s Rojo sync into {window} is paused since {since}: that Studio is in Play, and the sync comes back by itself once it is in Edit. Until then this copy may have old code.",
  notSynced: 'No Studio on the hub is syncing {project} right now ({windows}), so this copy may have old code.',
  noWindow: "No Studio on the hub has {project}'s place open, so this copy is the place as it was last saved, which may be old code.",
});

// ------------------------------------------- settings cut on 2026-12-04
// The user: "If everyone would have it on, or everyone would have it off, it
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
 * Why: A Rojo server hands out your source tree; loopback keeps it on the machine that hosts the project, always. A sync to another machine over a Tailscale or LAN link (rojo.links.allowed, both off by default) reaches it through the gateway's relay on that network's address, which lets in only the machine holding the sync (ROJO_LINKS_RELAY_KNOWN_MACHINES_ONLY); a tunnel through a machine's app reaches it on loopback at the other end.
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
 * Why: A window that drops out of the Studio list keeps its project for two minutes, longer than a machine reconnect (at most 60 s apart plus a 30 s connect), so a blip never loses the sync, but a closed window frees it soon. It does not run while the window's machine is down (ROJO_CONNECT_KEEP_WHILE_MACHINE_DOWN).
 * Same for everyone: outlasts a reconnect blip but frees a closed window soon; nobody tunes it.
 * v2: new in v3 (see HEALTH_RECONNECT_MAX_MS, HEALTH_CONNECT_TIMEOUT_MS in src/constants/health.js)
 * Applies to: rojo_connect, Map
 * Agents are told: ROJO_CONNECT_RELEASE_AFTER_GONE_MS_TEXT.
 * Was the rule rojo.connect.releaseAfterGoneMs (a setting until 2026-12-04).
 */
export const ROJO_CONNECT_RELEASE_AFTER_GONE_MS = 120000;

/**
 * Keep a project's lease while its window's machine is down.
 *
 * Why: A machine whose app is offline cannot list its windows, so its window's leaving the list says nothing about the
 * window: the ROJO_CONNECT_RELEASE_AFTER_GONE_MS clock does not run while the machine is down. The lease goes only when
 * the machine is back and the window is still not listed (closed) for that long, or when someone picks another window
 * for the project. Adds no wait, retry or timer; a machine taken out of the gateway is not down.
 * Learned from: 2026-12-13 19:43-19:47Z: a hub restart kept Kim's lease (Hollow Game) while Kim's app was offline;
 *   the clock started at the restart freed it after 124 s, before the app came back; the user 2026-12-14: keep it.
 * Applies to: rojo_connect, Map
 */
export const ROJO_CONNECT_KEEP_WHILE_MACHINE_DOWN = true;

/**
 * A project whose window is no longer open is freed at once when another window on the same machine asks for it, without waiting ROJO_CONNECT_RELEASE_AFTER_GONE_MS.
 *
 * Why: The two-minute wait is for list blips, when a machine's whole list drops while it reconnects. A window missing from a live list (its machine lists other windows) while a new window of the project's place on the same machine asks is a closed window that was reopened; making the new one wait only blocks the sync, and the agents' rojo_connect was refused as "the user's own Studio holds it".
 * v2: none
 * Learned from: 2026-12-06 09:28Z: Jungle Base's Studio was restarted from its panel; the reopened window's rojo_connect at 09:29:34Z was refused for the closed window, and 9 workers waited
 * Applies to: rojo_connect, the plugin's Connect, Map
 */
export const ROJO_CONNECT_FREE_GONE_HOLDER = true;

/**
 * A window whose place is closed and opened again comes back under a new Studio id; its sync follows it there. When a
 * lease's window leaves the Studio list and exactly one window of the same place, on the same machine, of the same
 * kind (the user's own, or one the gateway opened; never a test copy), first appears after the old one was last listed
 * and holds no sync, the lease moves to it, kept as the same person's, and the gateway connects it once. Anything less
 * certain (no new window, two of them, a window that was already open) moves nothing: the lease waits out
 * ROJO_CONNECT_RELEASE_AFTER_GONE_MS as before.
 *
 * Why: the reopened window's own plugin connects on open only when the old window is already off the list, and it
 *   seldom is that fast, so nothing synced the new window and the lease named a window that no longer existed (the
 *   panel said "can't tell which window this is"). A reopen is the user's own action on the same window; it should not
 *   cost them the sync.
 * Learned from: 2026-12-08 02:31:57Z: the user saved and reopened a place on the hub; its sync stayed down until an
 *   agent connected the new window by hand at 02:34:37Z.
 * Applies to: the Rojo leases, the periodic sync check
 */
export const ROJO_SYNC_FOLLOWS_REOPENED_WINDOW = true;

/**
 * The Restart button on a window (Devices, the window panel) carries the window's Rojo syncs to the reopened window of the same place.
 *
 * Why: A restart closes the window and opens the same place as a new window with a new target_studio_id; the sync stayed with the closed one, so the reopened place had no sync and test copies made from it ran old code until someone reconnected it. The same projects are connected into the reopened window as soon as it connects (the same project, folder and place: nothing else changes).
 * v2: none
 * Learned from: 2026-12-06 09:28Z: Jungle Base restarted from its panel lost its sync for three minutes; two test runs used old code
 * Applies to: POST /api/studio-action (restart), rojo_connect, Map
 */
export const ROJO_CONNECT_CARRY_ON_RESTART = true;

/**
 * How long a carried sync (ROJO_CONNECT_CARRY_ON_RESTART) waits for the reopened window's gateway plugin to start (ms).
 *
 * Why: Studio lists a window in MCP before it runs its user plugins, so the carry's first connect can find no gateway plugin yet. That connect failed with "plugin not running" and dropped the sync for good. The carry now tries again, ROJO_CONNECT_CARRY_RETRY_MS apart, until the plugin answers or this much time has passed.
 * v2: none
 * Learned from: 2026-12-06 20:36Z: three windows restarted back to back on win; the third loaded its plugin 25 s after launch, after the carry had already run, and Hollow Game's sync ended at None
 * Applies to: POST /api/studio-action (restart), Map
 */
export const ROJO_CONNECT_CARRY_PLUGIN_WAIT_MS = 60_000;

/**
 * The gap between a carried sync's tries while the reopened window's plugin is still starting (ms).
 *
 * Why: The connect script only checks whether the plugin is there, so a try is cheap. A few seconds apart picks up the plugin soon after it starts.
 * v2: none
 * Learned from: 2026-12-06 20:36Z (ROJO_CONNECT_CARRY_PLUGIN_WAIT_MS)
 * Applies to: POST /api/studio-action (restart)
 */
export const ROJO_CONNECT_CARRY_RETRY_MS = 3000;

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
 * The Rojo servers of test runs' frozen code running now (their pids), in the data folder.
 *
 * Why: such a server never outlives its run; one left by a gateway that crashed is ended by the next, which needs its pid.
 * Applies to: run_playtest
 */
export const ROJO_EXPORTS_FILE = 'rojo-exports.json';

/**
 * How long the server of a run's frozen code may take to load before the run gives up on it (ms).
 *
 * Why: a big game serves about 2 s after its start, but on a hub with no processor time or memory left Rojo was still
 * loading at 60 s. Ended then, the run tested nothing, and its next try loaded everything from the start again, which
 * made the hub busier still (22 runs in one hour, 2026-12-31).
 * Applies to: run_playtest
 */
export const ROJO_EXPORT_START_TIMEOUT_MS = 300_000;

/**
 * How often a starting server of a run's frozen code is asked whether it serves yet (ms).
 *
 * Why: every copy's sync waits for it, and it serves a big game about 2 s after its start.
 * Applies to: run_playtest
 */
export const ROJO_EXPORT_POLL_MS = 100;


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
 * Why: as long as a first sync may take at most.
 * v2: lib/rojo-tools.js:87,146
 * Applies to: rojo_connect
 */
export const ROJO_CONNECT_TIMEOUT_MAX_SECONDS = ROJO_FIRST_SYNC_SECONDS;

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
 * Why: One plugin, the gateway's: Rojo's client (the author's Rojo Multiplex fork, vendored in features/rojo/plugin/) with the gateway's project list and leases built in. Built with `npm run build:plugin` as Roblox's XML model format, so the install can write each machine's own settings into it; Studio loads it from its plugins folder like a .rbxm.
 * v2: none (v2 installs RojoMultiplex.rbxm; the Rojo plugin design notes)
 * Learned from: 2026-12-04 the user: one gateway plugin, RAG and Rojo together
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Projects
 */
export const ROJO_GATEWAY_PLUGIN_FILE_NAME = 'RobloxAgentGateway.rbxmx';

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
 * Why: The plugin reports it; one older than this gateway writes is out of date, and the gateway reinstalls it on its machine (ROJO_GATEWAY_PLUGIN_AUTO_UPDATE). Raise it whenever the plugin or its contract with pluginApi.js changes (2: the one plugin with Rojo built in; 3: it also reports its build and shows "Restart Studio to finish the update"). A rebuild without a contract change is caught by the build id each copy carries.
 * v2: none
 * Applies to: rojo_connect, Projects
 */
export const ROJO_GATEWAY_PLUGIN_VERSION = 3;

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
 * The plugin's automation version (CoreGui folder attribute AutomationVersion).
 *
 * Why: 5: SyncOnce, a test copy's sync with no live connection (ROJO_PLUGIN_SYNC_ONCE_AUTOMATION_VERSION). 4: Connect takes copyOf (a test copy's one-time sync, ROJO_PLUGIN_COPY_SYNC_AUTOMATION_VERSION). 3: Connect takes
 * the address the gateway picked (host, port). Rojo Multiplex is 2 (Connect takes accept); rojo_connect needs
 * ROJO_PLUGIN_MIN_AUTOMATION_VERSION. The installed plugin reports this value (model.js writes it into GatewayConfig),
 * not src/GatewayConfig.lua's: 3.0.197 left it at 3, so every copy's sync was refused as an old plugin.
 * v2: lib/rojo-tools.js:10 (2)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_connect, TEST_COPIES_ROJO_SYNC
 */
export const ROJO_GATEWAY_PLUGIN_AUTOMATION_VERSION = 5;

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
 * Why: A new install writes a new secret; the one before stays valid so the Studios still running the earlier copy keep working until they restart. Older ones are dropped, but only once no open Studio on that machine may still use them: each request names its window, and a secret beyond the count lives exactly while a listed window proves it, or while a listed window has not yet said which it uses (no time window; a Studio that swaps builds in, ROJO_GATEWAY_PLUGIN_SWAP, keeps the secret it started with).
 * v2: none
 * Applies to: Projects
 */
export const ROJO_PLUGIN_SECRETS_PER_MACHINE = 2;

/**
 * The plugin API answers only requests carrying a valid machine secret.
 *
 * Why: The plugin API is forwarded to every machine whose Studios may sync, and it took any window id or machine a caller named (review findings G2/N1). With the secret it knows which machine asks, pins the request to that machine, and refuses everything else (one Decision per kind of request and window, naming the window, else its place).
 * The secret store is the record: a secret the gateway's memory doesn't know is looked up there before it is refused. Two installs
 * started in one tick right after a restart each read the store into a map of their own, the later replaced the earlier, and the
 * hub's new secret was lost from memory: every hub Studio opened after it was refused on every poll for four hours, until the next
 * restart, and Activity had one line for it, naming no window.
 * v2: none (v2's plugin port had no token)
 * Learned from: 2026-12-04 the user: only machines added to RAG; orchestrator, 2026-12-11 (the hub's plugin refused 16:52-21:00Z)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: rojo_connect, Projects
 */
export const ROJO_PLUGIN_API_REQUIRES_SECRET = true;

/**
 * A window whose plugin the plugin API refused for no valid machine secret shows "old plugin" this long after the last refusal (ms).
 *
 * Why: A plugin from before the gateway's install (or from before it was reinstalled) is refused on every poll, and only restarting that
 * window loads the gateway's current plugin. The refusal answers reason: 'oldPlugin' with a plain sentence, and Devices marks the window
 * (pluginProblem) so the dashboard can offer Restart; the mark goes once that window's requests pass or stop.
 * Learned from: orchestrator, 2026-12-05 (Devices health: "Plugin-mismatch reason")
 * Applies to: the Studio plugin, Devices, Projects
 * Agents are told: ROJO_PLUGIN_OLD_WINDOW_SEEN_MS_TEXT.
 */
export const ROJO_PLUGIN_OLD_WINDOW_SEEN_MS = 120_000;

/**
 * The sentence the plugin and Devices show when ROJO_PLUGIN_OLD_WINDOW_SEEN_MS acts.
 */
export const ROJO_PLUGIN_OLD_WINDOW_SEEN_MS_TEXT = 'This window runs an old plugin. Restart it to sync.';

/**
 * A connect whose window has no gateway plugin running (ROJO_PLUGIN_MISSING_TEXT), on a machine where the gateway has
 * installed it, says the plugin isn't loaded in that window and to restart the window (reason 'pluginRestart'), never
 * "install it". The window is marked (pluginProblem, reason 'pluginNotLoaded') so Devices and the next Move here say
 * so at once, until that window's plugin is heard from again or the window closes.
 *
 * Why: q4 sprint's plugin died from a swap loop that ran it out of memory; Move here then said "Plugin not installed ·
 * Install", but it was installed, and only restarting the window brought it back. A window opened before the install
 * is the same: installing again does nothing for it.
 * Learned from: the user, 2026-12-08 ("this doesnt work", Move here into q4 sprint)
 * Applies to: rojo_connect, Devices and Projects' Move here (POST /api/rojo/projects/:id/sync), GET /api/devices-map
 * Agents are told: ROJO_PLUGIN_NOT_LOADED_TEXT.
 */
export const ROJO_PLUGIN_NOT_LOADED = true;

/**
 * The sentence for ROJO_PLUGIN_NOT_LOADED.
 */
export const ROJO_PLUGIN_NOT_LOADED_TEXT = 'The plugin stopped in this window. Restart it to sync.';

/**
 * Another machine's plugin gets only the panel's routes on the plugin API.
 *
 * Why: The plugin API's port is forwarded to every machine whose Studios may sync, so anything on that machine with its plugin's secret reaches it (review finding G2). It gets what the panel needs: the project list, report, Sync, Disconnect, and starting a project its own window holds (rojo_connect's start). Adding, stopping and removing projects and installing plugins take the hub, or a machine the hub gave devices.canManageRojo; anything else is refused (403, one Decision per machine and kind of request).
 * v2: none (v2 forwarded no plugin port)
 * Learned from: 2026-12-04 review G2: the tunnel exposed the whole plugin API
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: rojo_connect, Projects
 */
export const ROJO_PLUGIN_API_OTHER_MACHINES_PANEL_ONLY = true;

/**
 * A synced project counts as connected (syncing.connected on /api/devices-map) only while its window's plugin said, at
 * most this long ago (ms), that Rojo is Connected to it; the connect script's own answer counts as one such report.
 *
 * Why: a lease is the gateway's record, not proof: a deploy cuts every plugin's Rojo socket, and a lease kept across
 * the restart, or one whose window's plugin stopped reporting, read "Syncing" on Projects and Devices while nothing
 * synced. The plugin reports every ROJO_GATEWAY_PLUGIN_REPORT_SECONDS, so a few missed reports end it.
 * v2: none
 * Applies to: GET /api/devices-map (rojo[].syncing.connected), Projects, Devices
 * Learned from: the user via the UX thread, 2026-12-07 (Projects said Hollow Game was Syncing after the 00:27Z deploy cut its
 * sync into a second user's "its too soon for that")
 */
export const ROJO_SYNC_CONNECTED_REPORT_MS = 15_000;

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
 * Why: Between the lease and the plugin's first "connected" report Rojo is still connecting; a "not connected" report in that time must not free the lease. Once the plugin reports the connect, the lease follows its reports.
 *   A connect the gateway runs itself keeps its lease until it answers, however long its first sync takes (ROJO_FIRST_SYNC_SECONDS):
 *   the plugin says "not connected" while its Settings page is open, and a freed lease closes the tunnel under the transfer.
 * v2: none
 * Applies to: rojo_connect, Map
 */
export const ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS = 110;

/**
 * Only a window the gateway can name may sync through its plugin.
 *
 * Why: A lease names its window; a sync in a window the gateway cannot tell apart (two unpublished places on one machine, say) could not be recorded, so it is refused and disconnected instead of syncing unseen.
 * A published place's plugin is matched by guess (no window there has its place read yet) only to the one window whose
 * place is not read, and never to one whose name names another place: a second user's window of another game, whose
 * every execute_luau failed so its place was never read, was the one such window on their PC, and Hollow Game's plugin
 * from a window not listed yet was bound to it. Two plugins then reported for one window, one syncing and one not:
 * each report that seemed to bring it back started a new count (ROJO_SYNC_REATTACH), and the gateway reconnected it about
 * every 3 s for three hours, while every Hollow Game test copy tried to save that window first.
 * v2: none (v2 never saw hand-made syncs)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: rojo_connect, Map
 * Agents are told: ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY_TEXT.
 * Learned from: orchestrator, 2026-12-11 (a sync into the wrong window, 12:09-15:19Z)
 */
export const ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY = true;

/**
 * How long (ms) a sync in a window that no listed Studio window fits yet is left alone before ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY
 * refuses it. A plugin whose stamp (the StudioId rojo_connect wrote) names a window holding a lease on its machine is
 * that window at once, listed or not.
 *
 * Why: the Studio list lags a gateway restart and a window just opened. On 2026-12-07 at 04:10:46Z, 0.5 s after an
 * update restarted the gateway, Jungle Base's plugin reported before win's list had loaded ("no Studio window is listed
 * there"): the gateway refused it, the plugin cut a healthy sync, the gateway reconnected it 3 s later, and the panel
 * kept the refusal's paragraph under a working sync (the user: "what is this?"). A window the gateway really can't tell
 * apart (two windows of one place) is still refused at once.
 * v2: none
 * Applies to: the gateway's Studio plugin (every report)
 * Learned from: orchestrator, 2026-12-07 (the user's screenshot of the Jungle Base panel)
 */
export const ROJO_GATEWAY_PLUGIN_UNLISTED_GRACE_MS = 60_000;

/**
 * The one short line the plugin panel shows when ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY refuses a sync there; the reason
 * is in the Decision (Activity, logs/rojo-sync.jsonl). Calm UI: one grey line, never a paragraph (the user, 2026-12-07).
 */
export const ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY_PANEL_TEXT = 'Lost track of this window. Sync it from Devices.';

/** What the plugin panel's rows say while no listed window fits this one yet (ROJO_GATEWAY_PLUGIN_UNLISTED_GRACE_MS): one short grey line. */
export const ROJO_GATEWAY_PLUGIN_UNLISTED_PANEL_TEXT = 'Matching this window…';

/**
 * The plugin panel in a published place lists only the projects whose servePlaceIds name that place (plus the one the window already syncs).
 *
 * Why: the user (2026-12-05): "other projects that dont list this place id shouldnt be listed here". A project for another game is never the one to sync into this place, so it is not offered at all, not even collapsed. An unpublished place (PlaceId 0) matches nothing and keeps the full list. Agents' rojo_connect is unchanged.
 * v2: none (v2's panel listed every project)
 * Applies to: the gateway's Studio plugin (POST /api/plugin/projects and every report answer)
 */
export const ROJO_GATEWAY_PLUGIN_ONLY_PLACE_PROJECTS = true;

/**
 * What the plugin is told when ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY acts; {placeholders} are filled in at runtime.
 */
export const ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY_TEXT = "The gateway can't tell which Studio window this is on '{machine}' ({why}), so it can't sync here by hand. Sync it from the gateway's Devices page.";

// ------------------------------------------- keeping the plugin current (features/rojo/pluginUpdates.js)

/**
 * An out-of-date plugin is reinstalled on its machine by itself.
 *
 * Why: the user (2026-12-04, Q14 b): when a machine's Studio plugin is out of date, the gateway reinstalls it. A plugin is out of date when it reports an older ROJO_GATEWAY_PLUGIN_VERSION, or a build id other than the build this gateway installs (each copy carries its build's id in GatewayConfig). The first report from that machine starts the install, through the same paths as Install Studio plugin (this PC, or a machine paired by code); at most once per machine and build (ROJO_GATEWAY_PLUGIN_UPDATES_FILE), so a failed or unloaded install never loops. Each install writes a new machine secret and ROJO_PLUGIN_SECRETS_PER_MACHINE keeps the one before, which is why there is no automatic retry: a second would lock out the Studios still running the old copy.
 * v2: none (v2 installs Rojo Multiplex by hand only)
 * Learned from: 2026-12-04 the user (Q14 b): the gateway reinstalls an out-of-date plugin itself
 * Applies to: Projects, Devices
 */
export const ROJO_GATEWAY_PLUGIN_AUTO_UPDATE = true;

/**
 * The file that remembers which plugin build each machine was given.
 *
 * Why: At most one automatic install per machine and build, across gateway restarts too: {schemaVersion, machines: {<machine>: {build, version, at, ok, error?}}}, written whole and renamed into place. A missing or unreadable file starts empty (one more install per machine at worst).
 * v2: none
 * Applies to: Projects
 */
export const ROJO_GATEWAY_PLUGIN_UPDATES_FILE = 'rojo-plugin-updates.json';

/**
 * How long after an install the gateway waits for open Studios to load the new plugin on their own (s).
 *
 * Why: Studio reloads a local plugin whose file changed when "Reload plugins on file changed" is on (Studio Settings; Rojo's own plugin workflow relies on it), so a window may update with no restart. One that still reports the old build after this wait shows ROJO_GATEWAY_PLUGIN_RESTART_TEXT; the gateway never restarts it (the user, 2026-12-08).
 * v2: none
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Projects, Devices
 */
export const ROJO_GATEWAY_PLUGIN_RELOAD_WAIT_SECONDS = 30;

/**
 * A running plugin with the loader swaps in the gateway's new build by itself: no Studio restart, no click.
 *
 * Why: the user (2026-12-07): "also please auto update the plugins please". Studio loads a plugin file only at start, and its "Reload plugins on file changed" setting is off by default and out of a plugin's reach (Lua can't read or write it: it needs the RobloxEngine capability), so an install alone never reaches an open Studio. The plugin's entry script is a small loader (plugin/src/Loader.lua) that runs the rest from a tree it can replace: told by its report answer (swap: <build>), it fetches the gateway's build (POST /api/plugin/code, swapModel), deserializes it with SerializationService, keeps its own secret, port and machine, unmounts the old panel and mounts the new one under the same toolbar button. A sync in that window is reconnected at once by the new code (same lease, no Accept click). Never in Play, during a Move here confirm or Rojo's Accept; a swap that fails is reported (swapFailed) and that window shows ROJO_GATEWAY_PLUGIN_RESTART_TEXT. A plugin from before the loader still needs one restart, by the person.
 * v2: none
 * Learned from: 2026-12-07 the user: auto update the plugins; probes in a test copy: XML models deserialize, required from an unparented or plugin-parented tree, and a toolbar button id can never be created twice in one Studio session (the loader keeps it)
 * Applies to: Projects, Devices
 */
export const ROJO_GATEWAY_PLUGIN_SWAP = true;

/**
 * What a window still running an out-of-date plugin shows (the plugin's footer, Devices' window row).
 *
 * Why: The new plugin is on that machine; this window loads it once Studio restarts. The gateway never restarts it itself, not even a window it opened (the user, 2026-12-08: removed ROJO_GATEWAY_PLUGIN_RESTART_GATEWAY_WINDOWS). Grey, no colour: nothing breaks meanwhile.
 * Learned from: 2026-12-06 07:49Z: a plugin-update restart reopened two windows and lost their Rojo syncs; 2026-12-08 the user: never restart idle Studios after a plugin update
 * v2: none
 * Applies to: Projects, Devices
 */
export const ROJO_GATEWAY_PLUGIN_RESTART_TEXT = 'Restart Studio to finish the update';

// ------------------------------------------- projects hosted on another machine (features/rojo/remote.js)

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
 * Folders where a paired machine's app looks for ROJO_REMOTE_COMMAND before its bundled Rojo (src/devices/rojoHost.js findRojo; on Windows only the $HOME ones).
 *
 * Why: An app started at login runs without the login shell's PATH, so the usual homes of Rojo and its toolchain managers are named; a Rojo found there wins over the bundled one so a project's Rokit, Aftman or Foreman pin is kept.
 * v2: none
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_project, rojo_connect
 */
export const ROJO_REMOTE_PATH = '$HOME/.rokit/bin:$HOME/.aftman/bin:$HOME/.foreman/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin';

/**
 * Time limit of one call to a remote host's app (ms).
 *
 * Why: Starting, checking or stopping a server is one short command; a stuck link must not hold the polling pass or the dashboard.
 * v2: none
 * Applies to: rojo_project, rojo_connect, Projects
 */
export const ROJO_REMOTE_CALL_TIMEOUT_MS = 20_000;

/**
 * Check a running remote server every (ms).
 *
 * Why: Each check is a call to the host's app; a running server is checked at this pace instead of every polling pass, to keep the gateway light (a starting or failing one is checked every pass).
 * v2: none
 * Learned from: 2026-11-18, lightweight resources
 * Applies to: rojo_projects, rojo_connect
 */
export const ROJO_REMOTE_CHECK_MS = 30_000;

/**
 * Links a project hosted on another machine can use.
 *
 * Why: From a remote host the gateway can carry a project only to the hub, over a tunnel through the host's app (the reverse of the hub's tunnels). It does not know the host's tailnet or LAN address, and does not chain tunnels to a third machine, so those syncs are refused.
 * v2: none
 * Applies to: rojo_connect, Map
 * Agents are told: ROJO_REMOTE_HOST_LINKS_TEXT.
 */
export const ROJO_REMOTE_HOST_LINKS = Object.freeze(['appTunnel']);

/**
 * What agents are told when ROJO_REMOTE_HOST_LINKS acts; {placeholders} are filled in at runtime.
 */
export const ROJO_REMOTE_HOST_LINKS_TEXT = "Rojo project '{project}' is hosted on '{host}', and a project hosted there reaches only Studios on '{host}' itself or on the hub '{hub}' (through a tunnel over its app). Use a Studio on '{host}' or '{hub}'.";

// ------------------------------------------- the "Host a Rojo project here" picker (features/rojo/picker.js)

/**
 * Folders searched for Rojo project files on a machine, per OS (`~` is that machine's home), when its rojo.picker.folders setting is empty; a pasted git link is cloned into the first.
 *
 * Why: The picker offers the projects already on the machine without anyone typing a path; game repos live in a handful of usual folders, so only those are searched, never the whole disk. A machine whose repos live elsewhere lists its own in Settings.
 * v2: none (v2's projects were added by path)
 * Applies to: Devices (Host a Rojo project here)
 */
export const ROJO_PICKER_PROJECT_FOLDERS = Object.freeze({
  windows: Object.freeze(['~/Documents/GitHub', '~/Documents/Games', '~/Documents/Projects']),
  mac: Object.freeze(['~/Documents/GitHub', '~/Documents/Games', '~/Games', '~/Developer', '~/Projects']),
});

/**
 * How many folder levels below each of ROJO_PICKER_PROJECT_FOLDERS the picker looks for project files.
 *
 * Why: A repo's project file sits in its top folder (GitHub/Hollow-Game/default.project.json), sometimes one folder lower; deeper is packages and build output, and costs time on every open.
 * v2: none
 * Applies to: Devices (Host a Rojo project here)
 */
export const ROJO_PICKER_SCAN_DEPTH = 2;

/**
 * Most project files the picker lists as found on one machine.
 *
 * Why: Keeps the list readable and the app's answer small; recent projects are listed before found ones anyway.
 * v2: none
 * Applies to: Devices (Host a Rojo project here)
 */
export const ROJO_PICKER_SCAN_MAX = 60;

/**
 * Most folders the picker opens on the hub while it looks for project files.
 *
 * Why: A projects folder full of large repos must not make the window slow to open; the search stops here and lists what it found.
 * v2: none
 * Applies to: Devices (Host a Rojo project here)
 */
export const ROJO_PICKER_SCAN_MAX_FOLDERS = 2000;

/**
 * Folder names the picker never looks inside when it searches (hidden folders, starting with a dot, are skipped too).
 *
 * Why: Package folders hold other people's project files, not games to host.
 * v2: none
 * Applies to: Devices (Host a Rojo project here)
 */
export const ROJO_PICKER_SKIP_FOLDERS = Object.freeze(['node_modules', 'Packages', 'DevPackages', 'ServerPackages']);

/**
 * Most entries the picker lists from one folder while a path is typed.
 *
 * Why: The suggestions are filtered by what is typed; a folder with thousands of entries is cut here (the answer says it was cut).
 * v2: none
 * Applies to: Devices (Host a Rojo project here)
 */
export const ROJO_PICKER_LIST_MAX = 400;

/**
 * The picker lists folders only inside the machine's home folder, or inside a project the gateway already knows there.
 *
 * Why: Browsing is read-only, but it is another machine's disk: the user's own folders are where games live, and system folders are none of the dashboard's business.
 * v2: none
 * Safety rail: protects the user's machines or work.
 * Applies to: Devices (Host a Rojo project here)
 * Agents are told: ROJO_PICKER_HOME_ONLY_TEXT.
 */
export const ROJO_PICKER_HOME_ONLY = true;

/**
 * What the dashboard is told when ROJO_PICKER_HOME_ONLY acts; {placeholders} are filled in at runtime.
 */
export const ROJO_PICKER_HOME_ONLY_TEXT = "Only folders in the home folder on '{machine}' can be browsed here, or inside a project the gateway already knows there.";

/**
 * Time limit of one clone (ms).
 *
 * Why: A game repo with art can take a minute or two over a slow link; past this the clone is stopped and the window says so.
 * v2: none
 * Applies to: Devices (Host a Rojo project here)
 */
export const ROJO_PICKER_CLONE_TIMEOUT_MS = 180_000;

/**
 * What the picker takes as a git link: https://, ssh:// or git@host:owner/repo, with no password or token in it.
 *
 * Why: Anything else is a path or a name; a link carrying a token would be written into Activity and the repo's config, so it is not taken.
 * v2: none
 * Safety rail: protects the user's machines or work.
 * Applies to: Devices (Host a Rojo project here)
 */
export const ROJO_PICKER_GIT_URL_PATTERN = '^(?:https://[A-Za-z0-9.-]+(?::\\d+)?/|ssh://(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9.-]+(?::\\d+)?/|[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:)[A-Za-z0-9._~/-]+$';

/**
 * File in the data folder that remembers the projects added on each machine.
 *
 * Why: The picker's Recent list keeps a project after it was removed, so hosting it again is one click.
 * v2: none
 * Applies to: Devices (Host a Rojo project here)
 */
export const ROJO_PICKER_RECENT_FILE = 'rojo-recent.json';

/**
 * Most recent projects remembered per machine.
 *
 * Why: The Recent list is for the few projects in use; older ones are still found by the search or by path.
 * v2: none
 * Applies to: Devices (Host a Rojo project here)
 */
export const ROJO_PICKER_RECENT_MAX = 12;

/**
 * Most Rojo sync log lines the Projects drawer's log window shows for one project.
 *
 * Why: The newest lines say what happened to its syncs lately; the whole log stays in logs/rojo-sync.jsonl.
 * v2: none
 * Applies to: Projects (a project's Log)
 */
export const ROJO_LOG_SYNC_LINES = 200;

/**
 * How much of the end of the Rojo sync log one Log window reads (bytes).
 *
 * Why: The log holds every project's lines (up to DATA_LOGS_ROJO_SYNC_MAX_BYTES); its end has the recent ones without reading it all on each open.
 * v2: none
 * Applies to: Projects (a project's Log)
 */
export const ROJO_LOG_SYNC_READ_BYTES = 262_144;
