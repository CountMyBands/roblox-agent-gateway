// @ts-check
// Fixed values for network: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/network.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

// ------------------------------------------------------------ ports

/**
 * Port while v3 runs beside a live gateway (until the cut-over, or bin/dev.mjs --beside); otherwise the network.port rule (4747).
 *
 * Why: v3 listens here during development so it never takes the live gateway's port; from the cut-over (GATEWAY_RELEASE) besidePort() (src/core/beside.js) picks the gateway port instead, unless a dev run asks for --beside.
 * v2: none: new in v3
 * Learned from: the rebuild plan §6.1
 * Applies to: mcp, activity
 * Was the fixed rule network.v3DevPort.
 */
export const NETWORK_V3_DEV_PORT = 5747;

/**
 * Gateway port behind the doorway. null = none / off.
 *
 * Why: With the doorway in front, the gateway itself listens here; empty means the gateway port + 1.
 * v2: electron/main.cjs:130 (doorway.gatewayPort || port + 1); server.js:2982 (STUDIO_GATEWAY_LISTEN_PORT)
 * Was the fixed rule network.gatewayInternalPort.
 */
export const NETWORK_GATEWAY_INTERNAL_PORT = null;

/**
 * Relay port behind the doorway. null = none / off.
 *
 * Why: With the doorway in front, the relay itself listens here; empty means the relay port + 1 (gateway port + 4).
 * v2: electron/main.cjs:131 (doorway.relayPort || relayPort + 1); server.js:2983 (STUDIO_GATEWAY_RELAY_LISTEN_PORT)
 * Was the fixed rule network.relayInternalPort.
 */
export const NETWORK_RELAY_INTERNAL_PORT = null;

/**
 * How many ports above the public port the gateway listens behind the doorway.
 *
 * Why: The doorway takes the public ports (the gateway port and the relay port) and the gateway and relay each listen one above theirs, so 4747 → 4748 and 4750 → 4751, as in v2.
 * v2: electron/main.cjs:130-131 (port + 1, relayPort + 1)
 * Applies to: the app shell
 */
export const NETWORK_INTERNAL_PORT_OFFSET = 1;

/**
 * Gateway, relay and doorway listen on this PC only.
 *
 * Why: The agent endpoint, dashboard and relay bind to 127.0.0.1, so nothing else on the network reaches them except through Tailscale serve; remote Studios reach the relay through their app's link or Tailscale, never the open LAN.
 * v2: server.js:3116, 3119 (relay), 3272; lib/doorway.mjs:28
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: mcp, dashboard, copy_instance, paste_instance, insert_instance
 * Was the fixed rule network.loopbackOnly.
 */
export const NETWORK_LOOPBACK_ONLY = true;

/**
 * Largest dashboard or MCP request (bytes).
 *
 * Why: Bounds the size of a JSON request to the gateway port (large payloads go through the relay).
 * v2: server.js:3012
 * Was the fixed rule network.jsonBodyLimitBytes.
 */
export const NETWORK_JSON_BODY_LIMIT_BYTES = 1_048_576;

/**
 * A long tool call says it is still running every (ms).
 *
 * Why: An agent's MCP client gives up on a call whose answer stream is silent for 300 s (Node's fetch body timeout), and a queued run_playtest can wait longer than that. While any call runs, the gateway sends a progress notification on its stream (with the client's progressToken), or a debug log message when the client sent none, saying what the call is doing.
 * v2: none (v2 sent nothing while a call ran)
 * Applies to: every tool call; run_playtest, open_test_copy and wait_for_playtest wait longest
 * Learned from: Jungle Base workers, 2026-12-05 (every queued run_playtest from Claude Code failed after 300 s silent)
 */
export const NETWORK_MCP_KEEPALIVE_MS = 20_000;

// ------------------------------------------------------------ who may call the admin API

/**
 * Answer only to 127.0.0.1 or localhost.
 *
 * Why: A web page that rebinds its own name to this PC is refused, because its Host header names another site.
 * v2: lib/request-guard.js:22, 72-73
 * Learned from: e95f30d
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: dashboard
 * Agents are told: NETWORK_GUARD_LOOPBACK_HOST_TEXT.
 * Was the fixed rule network.guard.loopbackHost.
 */
export const NETWORK_GUARD_LOOPBACK_HOST = true;

/**
 * What agents are told when NETWORK_GUARD_LOOPBACK_HOST acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule network.guard.loopbackHost.
 */
export const NETWORK_GUARD_LOOPBACK_HOST_TEXT = 'Refused: the dashboard answers only to 127.0.0.1 or localhost.';

// ------------------------------------------------------------ doorway (holds requests across restarts)

/**
 * Hold requests across restarts.
 *
 * Why: A small front door owns the public ports, so a gateway restart looks like a short pause to agents instead of an error.
 * v2: electron/main.cjs:126 (doorway.enabled); lib/doorway.mjs
 * Learned from: 72de798
 * Was the fixed rule network.doorway.enabled.
 */
export const NETWORK_DOORWAY_ENABLED = true;

/**
 * Hold a request for up to (ms).
 *
 * Why: How long a request may wait for the gateway to come back during a restart.
 * v2: lib/doorway.mjs:29, 210; electron/main.cjs:132 (doorway.holdSeconds)
 * Learned from: 72de798
 * Agents are told: NETWORK_DOORWAY_HOLD_MS_TEXT.
 * Was the fixed rule network.doorway.holdMs.
 */
export const NETWORK_DOORWAY_HOLD_MS = 120_000;

/**
 * What agents are told when NETWORK_DOORWAY_HOLD_MS acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule network.doorway.holdMs.
 */
export const NETWORK_DOORWAY_HOLD_MS_TEXT = 'Roblox Agent Gateway did not come back within {seconds}s. Is the desktop app running?';

/**
 * After a restart, wait for machines up to (ms).
 *
 * Why: A call that names a machine waits until that machine is back (a paired one: its app's link too), so a machine that
 * is off holds up only calls for it; one that names none waits until no machine is still connecting. So a call held
 * through a restart doesn't find its machine missing.
 * v2: lib/doorway.mjs:30, 85-95 (polls /api/status until no machine is connecting)
 * Was the fixed rule network.doorway.warmMs.
 */
export const NETWORK_DOORWAY_WARM_MS = 30_000;

/**
 * Doorway quits with no gateway after (ms).
 *
 * Why: A doorway left behind with no gateway and nobody waiting exits on its own.
 * v2: lib/doorway.mjs:31, 262-271
 * Was the fixed rule network.doorway.orphanExitMs.
 */
export const NETWORK_DOORWAY_ORPHAN_EXIT_MS = 1_800_000;

/**
 * Largest request the doorway holds (bytes).
 *
 * Why: Must stay above the relay's largest copy (256 MB) so copies pass through.
 * v2: lib/doorway.mjs:32
 * Was the fixed rule network.doorway.maxBodyBytes.
 */
export const NETWORK_DOORWAY_MAX_BODY_BYTES = 314_572_800;

/**
 * Doorway retries the gateway every (ms).
 *
 * Why: How often a held request checks whether the gateway is back.
 * v2: lib/doorway.mjs:33
 * Was the fixed rule network.doorway.retryMs.
 */
export const NETWORK_DOORWAY_RETRY_MS = 250;

/**
 * Never resend a change after a restart.
 *
 * Why: Only reads are replayed; a lost upload or tool call is answered "may or may not have run" so it never runs twice.
 * v2: lib/doorway.mjs:11-16, 201-205
 * Learned from: 72de798
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Agents are told: NETWORK_DOORWAY_NEVER_REPLAY_CHANGES_TEXT.
 * Was the fixed rule network.doorway.neverReplayChanges.
 */
export const NETWORK_DOORWAY_NEVER_REPLAY_CHANGES = true;

/**
 * What agents are told when NETWORK_DOORWAY_NEVER_REPLAY_CHANGES acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule network.doorway.neverReplayChanges.
 */
export const NETWORK_DOORWAY_NEVER_REPLAY_CHANGES_TEXT = 'The gateway stopped while handling this request ({why}); it may or may not have run. Check the result before retrying.';

/**
 * After a restart, how long one machines check may take while warming (ms).
 *
 * Why: The doorway asks the new gateway's /api/status whether any machine is still connecting; a slow answer is treated as "not yet" and asked again.
 * v2: lib/doorway.mjs:89 (fetchJson(..., 2000))
 * Applies to: mcp
 */
export const NETWORK_DOORWAY_WARM_PROBE_TIMEOUT_MS = 2000;

/**
 * How long the doorway keeps an idle agent connection open (ms).
 *
 * Why: Agents reuse a connection between calls; a short keep-alive frees sockets of agents that went away.
 * v2: lib/doorway.mjs:251 (server.keepAliveTimeout = 5000)
 * Applies to: mcp
 */
export const NETWORK_DOORWAY_KEEP_ALIVE_MS = 5000;

/**
 * How long a caller has to send its request headers to the doorway (ms).
 *
 * Why: The request itself may be held for the whole hold window (no request timeout), but a client that never finishes its headers is cut off.
 * v2: lib/doorway.mjs:253-254 (requestTimeout = 0, headersTimeout = 60_000)
 * Applies to: mcp
 */
export const NETWORK_DOORWAY_HEADERS_TIMEOUT_MS = 60_000;

/**
 * How often an orphaned doorway checks whether to leave (ms).
 *
 * Why: NETWORK_DOORWAY_ORPHAN_EXIT_MS is checked on this timer; it needs no precision.
 * v2: lib/doorway.mjs:263-268 (setInterval(..., 30_000))
 * Applies to: mcp
 */
export const NETWORK_DOORWAY_ORPHAN_CHECK_MS = 30_000;

/**
 * How long the app waits for the doorway's /__doorway answer (ms).
 *
 * Why: The doorway answers at once when it is alive; a check that waits longer would hold up the tray timer.
 * v2: electron/main.cjs:162-179 (fetchJson(..., 1500))
 * Applies to: the app shell, the doorway watchdog
 */
export const NETWORK_DOORWAY_HEALTH_TIMEOUT_MS = 1500;

/**
 * How long the app waits for a doorway it started to answer (ms).
 *
 * Why: Plain node starts in well under a second; past this the app runs without a doorway and says so in desktop.log.
 * v2: electron/main.cjs:246 (until(doorwayHealth, 8000))
 * Applies to: the app shell
 */
export const NETWORK_DOORWAY_START_WAIT_MS = 8000;

/**
 * How long the app waits for a doorway it asked to stop to go (ms).
 *
 * Why: A stopping doorway first answers the requests it holds; an older one that will not go is left alone and the app runs without a doorway.
 * v2: electron/main.cjs:191-197 (until(..., 15000))
 * Applies to: the app shell
 */
export const NETWORK_DOORWAY_STOP_WAIT_MS = 15_000;

/**
 * How often the app asks while it waits for the doorway to start or stop (ms).
 *
 * Why: Short enough that startup is not slowed, long enough not to spin.
 * v2: electron/main.cjs:181 (until(..., stepMs = 200))
 * Applies to: the app shell
 */
export const NETWORK_DOORWAY_POLL_MS = 200;

/**
 * Random bytes in the doorway's stop token (hex, so twice as many characters).
 *
 * Why: Only the app that started the doorway may stop it (POST /__doorway/stop with x-doorway-token); 24 bytes cannot be guessed.
 * v2: electron/main.cjs:233 (crypto.randomBytes(24))
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: the app shell
 */
export const NETWORK_DOORWAY_TOKEN_BYTES = 24;

/**
 * The header a closing gateway puts on the requests it turns away.
 *
 * Why: On the way out (an app restart or update) the gateway stops taking new work and answers anything that still arrives on an open connection with 503 and this header, which tells the doorway nothing was done, so it holds the request for the next gateway instead of passing the refusal on. The doorway (app/doorway.js DRAINING_HEADER) cannot import this file, so it holds the same name.
 * v2: server.js:2990-3008 (DRAINING_HEADER, trackRequests); lib/doorway.mjs:24,157-161
 * Applies to: mcp, dashboard
 */
export const NETWORK_DRAINING_HEADER = 'x-gateway-draining';

/**
 * NETWORK_DRAINING_HEADER's value on a call a pending update holds (APP_UPDATE_QUEUES_HELD_CALLS); a closing gateway sends '1'.
 *
 * Why: the gateway answering it is up and stays up until the update goes, so the doorway holds such a call without
 *   counting the wait against NETWORK_DOORWAY_HOLD_MS (that is for a gateway that cannot be reached) and asks again every
 *   NETWORK_DOORWAY_UPDATE_RETRY_MS. The doorway (app/doorway.js UPDATE_HOLD) cannot import this file, so it holds the same value.
 * Applies to: mcp, the doorway, paired machines' agent endpoints
 */
export const NETWORK_DRAINING_UPDATE = 'update';

/**
 * How often a call held for an update asks the gateway again (ms).
 *
 * Why: an update waits for running playtests, often many minutes; each held call asks again until the new gateway takes
 *   it. Asking every NETWORK_DOORWAY_RETRY_MS (a restart's few seconds) would send several requests a second per held
 *   call for that whole time.
 * Applies to: the doorway, paired machines' agent endpoints
 */
export const NETWORK_DOORWAY_UPDATE_RETRY_MS = 2000;

/**
 * What a call held for an update says on its stream every NETWORK_MCP_KEEPALIVE_MS while it waits; {tool}, {seconds}.
 *
 * Why: a held call's client gives up on a stream that is silent for 300 s, and an update can wait longer than that for
 *   running playtests, so the doorway (and a paired machine's agent endpoint) opens the answer as a stream and keeps it
 *   talking, as the gateway does for a long call; the agent sees why its call has not started.
 * Applies to: the doorway, paired machines' agent endpoints
 */
export const NETWORK_DOORWAY_UPDATE_HOLD_TEXT = '{tool} is held until the gateway update is done ({seconds} s so far); it runs on the new gateway, so do not send it again.';

/**
 * How long a closing gateway lets calls already inside finish (ms).
 *
 * Why: A restart or update from the app first lets running tool calls and uploads finish (APP_QUIT_DRAIN_FIRST), for up to this long, before the process goes; new calls meanwhile wait in the doorway. Tests and dev runs close at once.
 * v2: server.js:3337,3343-3360 (DRAIN_MS = 90_000)
 * Applies to: mcp, the app shell
 */
export const NETWORK_GATEWAY_DRAIN_MS = 90_000;

/**
 * How often a draining gateway looks whether the calls inside have finished (ms).
 *
 * Why: Short, so a restart is not slowed once the last call ends.
 * v2: server.js:3358 (sleep(100))
 * Applies to: mcp, the app shell
 */
export const NETWORK_GATEWAY_DRAIN_POLL_MS = 100;

// ------------------------------------------------------------ the doorway's watchdog (in the app)

/**
 * The app checks the doorway every (ms).
 *
 * Why: The doorway is its own process and can die while the app runs (on 2026-12-04 a machine-wide crash killed it and nothing served the public ports until someone relaunched it by hand); the app checks it on the tray's timer and starts a new one.
 * v2: electron/main.cjs:685-688 (the tray's 5 s timer); electron/doorway-watchdog.cjs:1-5
 * Learned from: 2026-12-04 (doorway died, no respawn)
 * Applies to: the app shell
 */
export const NETWORK_DOORWAY_WATCHDOG_CHECK_MS = 5000;

/**
 * Missed checks before a doorway whose process still runs counts as gone.
 *
 * Why: A doorway that has exited is replaced at once; one whose process is still there but does not answer (hung, or its pid now belongs to something else) gets this many checks first, then is stopped (NETWORK_DOORWAY_WATCHDOG_STOPS_SILENT) before a new one starts. A check that could not even open a connection (NETWORK_LOCAL_PORTS_GONE_CODES) is not a miss.
 * v2: electron/doorway-watchdog.cjs:7-11,39
 * Applies to: the app shell
 */
export const NETWORK_DOORWAY_WATCHDOG_SILENT_CHECKS = 3;

/**
 * Waits between failed doorway respawns (ms); the last one repeats.
 *
 * Why: A port held by something else would otherwise be retried every 5 s for ever; the gaps grow to a minute. While a respawn has failed, the app icon shows the badge, the dashboard shows the alert, and the window moves to the gateway's own port.
 * v2: electron/doorway-watchdog.cjs:23 (DEFAULT_BACKOFF_MS)
 * Applies to: the app shell
 */
export const NETWORK_DOORWAY_WATCHDOG_BACKOFF_MS = Object.freeze([5000, 15_000, 30_000, 60_000]);

/**
 * A doorway whose process still runs but has missed NETWORK_DOORWAY_WATCHDOG_SILENT_CHECKS checks is stopped (its pid,
 * once the OS says that pid is a node process) and the app waits for it to exit before starting a new one.
 *
 * Why: the new doorway could never listen while the old one held the port (EADDRINUSE), so a hung doorway was never
 *   replaced, only retried with growing gaps while the alert stayed up.
 * Learned from: 2026-12-08 00:04Z (3.0.198): "could not listen: listen EADDRINUSE: address already in use 127.0.0.1:4747".
 * Applies to: the app shell
 */
export const NETWORK_DOORWAY_WATCHDOG_STOPS_SILENT = true;

/**
 * Connection errors that mean this PC could not open a connection at all (Windows' ephemeral ports used up, Tcpip
 * event 4231), not that the far end is down. A doorway check that fails with one is not a miss: the doorway cannot be
 * judged, so it is neither stopped nor replaced, and the app logs a port census (NETWORK_PORT_CENSUS_TOP) once.
 *
 * Why: the hub ran out of ephemeral ports; every new connection failed for about a minute (the doorway check, Rojo,
 *   Open Cloud), so the watchdog took a healthy doorway for hung, tried to replace it (EADDRINUSE), and showed the red
 *   "Agents' port 4747 stopped answering" alert.
 * Learned from: 2026-12-08 00:03:37Z, Tcpip 4231 on the hub (logged about 30 times since 2026-10-17).
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: the app shell
 */
export const NETWORK_LOCAL_PORTS_GONE_CODES = Object.freeze(['ENOBUFS', 'EADDRINUSE', 'EADDRNOTAVAIL']);

/**
 * How many remote ports and processes a port census names (the most TIME_WAIT sockets by remote port, the most open
 * connections by process), logged when NETWORK_LOCAL_PORTS_GONE_CODES acts, so the next exhaustion names its source.
 *
 * Why: the 2026-12-08 exhaustion had cleared before anyone could see what held the ports.
 * Applies to: the app shell
 */
export const NETWORK_PORT_CENSUS_TOP = 5;

// ------------------------------------------- settings cut on 2026-12-04
// The user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * LAN address.
 *
 * Why: The address other machines reach the hub at; empty picks the first private IPv4 on a real adapter, wired and Wi-Fi first.
 * Same for everyone: found automatically: the first private IPv4 on a real adapter.
 * v2: lib/devices.js:48-61 (10/8, 192.168/16, 172.16-31; Ethernet / Wi-Fi / en<n> first)
 * Platform fact (Studio, Roblox or the OS).
 * Was the rule network.lan.address (a setting until 2026-12-04).
 */
export const NETWORK_LAN_ADDRESS = null;

/**
 * Admin actions need the dashboard's token.
 *
 * Why: Agents run on this PC too, so approving uploads, reading secrets and every other change needs a per-launch token only the dashboard window holds.
 * Same for everyone: agents run on this PC too, so admin actions always need the dashboard's token.
 * v2: lib/dashboard-auth.js (working tree, new per launch, header x-rag-dashboard or HttpOnly cookie); lib/request-guard.js:49-55, 81; server.js:44, 3007
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: dashboard
 * Agents are told: NETWORK_GUARD_DASHBOARD_TOKEN_TEXT.
 * Was the rule network.guard.dashboardToken (a setting until 2026-12-04).
 */
export const NETWORK_GUARD_DASHBOARD_TOKEN = true;

/**
 * What agents are told when NETWORK_GUARD_DASHBOARD_TOKEN acts; {placeholders} are filled in at runtime.
 * Was the agentText of the rule network.guard.dashboardToken.
 */
export const NETWORK_GUARD_DASHBOARD_TOKEN_TEXT = 'Refused: only the Roblox Agent Gateway window can do this.';

/**
 * The header the dashboard sends the admin token in.
 *
 * Why: The admin API trusts a per-install random token sent as a header, never an Origin or a cookie (a cookie rides along on any page's form post), so a local agent or web page without the token is refused.
 * v2: lib/dashboard-auth.js (x-rag-dashboard, per launch); the rebuild plan §3.3 (per install, OS keychain, header)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: dashboard
 */
export const NETWORK_ADMIN_TOKEN_HEADER = 'x-gateway-admin';

/**
 * Where the admin token is kept: its name in the secret store (src/secrets/).
 *
 * Why: One token per install, made on first start and kept in the OS keychain, so only the app and its dashboard hold it; a store that cannot be used gives a token for this run only.
 * v2: none: v2 made a new token per launch (lib/dashboard-auth.js)
 * Applies to: dashboard
 */
export const NETWORK_ADMIN_TOKEN_SECRET_NAME = 'gateway.adminToken';

/**
 * Random bytes in the admin token (hex, so twice as many characters).
 *
 * Why: 32 bytes cannot be guessed.
 * v2: lib/dashboard-auth.js (crypto.randomBytes(32))
 * Applies to: dashboard
 */
export const NETWORK_ADMIN_TOKEN_BYTES = 32;

// ------------------------------------------------------------ the hub's certificate (encrypted LAN sync)

/**
 * The hub's certificate file in the data folder (PEM; its private key is in the secret store).
 *
 * Why: the user (Q17): Rojo sync over the LAN must be encrypted, by default. The gateway apps carry it over TLS pinned to this one certificate (src/tls/hubCert.js): self-signed, made once on first need, never rotated by itself, so no CA and no browser warnings. Its SHA-256 fingerprint is the pin a machine paired by code keeps with its pairing. Losing the file or the key makes a new certificate, and the paired machines must be paired again.
 * v2: none: new in v3 (v2 synced only on the hub)
 * Learned from: 2026-12-04 the user (Q17): LAN sync encrypted by default
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: rojo_connect, Add a machine > Code
 */
export const NETWORK_HUB_CERT_FILE = 'hub-cert.pem';

/**
 * Where the hub certificate's private key is kept: its name in the secret store (src/secrets/).
 *
 * Why: The key never goes in a plain file; a secret store that cannot be used gives a certificate for this run only (the paired machines' pin then does not match until the store works again).
 * v2: none: new in v3
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: rojo_connect
 */
export const NETWORK_HUB_CERT_KEY_SECRET_NAME = 'gateway.hubCertKey';

/**
 * The hub certificate's name (its subject and issuer common name).
 *
 * Why: Nothing checks it (the pin is the certificate's fingerprint); it says what the certificate is to a person who looks.
 * v2: none: new in v3
 * Applies to: rojo_connect
 */
export const NETWORK_HUB_CERT_COMMON_NAME = 'Roblox Agent Gateway hub';

/**
 * The hub certificate's key curve (an ECDSA key; Node names it prime256v1, also called P-256).
 *
 * Why: Node's own crypto makes and signs with it, every TLS stack takes it, and its keys are small; no new native dependency.
 * v2: none: new in v3
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_connect
 */
export const NETWORK_HUB_CERT_CURVE = 'prime256v1';

/**
 * The hub certificate's end date: RFC 5280's "no well-defined expiration" date.
 *
 * Why: It is never rotated by itself (a rotation would unpair every machine), and a pinned certificate gains nothing from expiring; the pin, not the date, is what the apps check.
 * v2: none: new in v3
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: rojo_connect
 */
export const NETWORK_HUB_CERT_NOT_AFTER = '9999-12-31T23:59:59Z';

/**
 * The oldest TLS version the encrypted LAN link takes.
 *
 * Why: Both ends are the gateway's own Node (the hub's relay and the paired machine's app), so the newest version is always there.
 * v2: none: new in v3
 * Applies to: rojo_connect
 */
export const NETWORK_HUB_TLS_MIN_VERSION = 'TLSv1.3';

/**
 * Give up on a TLS connection to the hub that has not finished its handshake after (ms).
 *
 * Why: A pinned connection that hangs (the hub gone, a firewall dropping packets) closes instead of holding Studio's request open.
 * v2: none: new in v3
 * Applies to: rojo_connect
 */
export const NETWORK_HUB_TLS_CONNECT_TIMEOUT_MS = 10_000;

// ------------------------------------------------------------ who is connected (MCP sessions)

/**
 * Minutes after its last request an MCP client drops out of the connected list.
 *
 * Why: The agent endpoint is stateless, so a client that quits without saying so is only noticed by its silence. An agent can think or wait for the user for a long time between calls, so the list keeps a client for a working session; later calls from it still run, they just show as an unnamed agent.
 * v2: none: v2 kept no list of connected clients
 * Learned from: v3 gap B (Connect's "Connected" line, Activity's Who column), 2026-12-04
 * Applies to: mcp, Connect, Activity
 */
export const NETWORK_MCP_CLIENT_STALE_MINUTES = 240;

/**
 * Longest client name or version kept from an MCP client's initialize (characters).
 *
 * Why: The name is shown in Connect and Activity; a client may send anything, so it is cut to a readable length.
 * v2: none: new in v3
 * Applies to: mcp, Connect, Activity
 */
export const NETWORK_MCP_CLIENT_NAME_MAX_CHARS = 60;

/**
 * Display names for MCP clients that send only a package-style name in initialize (clientInfo.name → shown name).
 *
 * Why: Activity's Who column and Connect show the agent as people know it ("Claude Code", not "claude-code"); a client that sends a title, or a name not listed here, is shown as it sent it.
 * v2: none: new in v3
 * Platform fact (the names these clients send).
 * Applies to: mcp, Connect, Activity
 */
export const NETWORK_MCP_CLIENT_DISPLAY_NAMES = Object.freeze({
  'claude-code': 'Claude Code',
  'claude-ai': 'Claude',
  'codex-mcp-client': 'Codex',
  'gemini-cli-mcp-client': 'Gemini CLI',
  'cursor-vscode': 'Cursor',
  'Visual Studio Code': 'VS Code',
});
