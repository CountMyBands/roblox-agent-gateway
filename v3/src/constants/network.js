// @ts-check
// Fixed values for network: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/network.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

// ------------------------------------------------------------ ports

/**
 * Port while built beside the live gateway.
 *
 * Why: v3 listens here during development so it never takes the live gateway's port; cut-over empties it so the gateway port is used.
 * v2: none: new in v3
 * Learned from: docs/REBUILD-PLAN.md §6.1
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
 * Gateway, relay and doorway listen on this PC only.
 *
 * Why: The agent endpoint, dashboard and relay bind to 127.0.0.1, so nothing else on the network reaches them except through Tailscale serve; remote Studios reach the relay through an SSH forward or Tailscale, never the open LAN.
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

/**
 * Changes only from the dashboard's own page.
 *
 * Why: A change request whose Origin is another site is refused, so no web page can post forms to the gateway.
 * v2: lib/request-guard.js:74-80
 * Learned from: e95f30d
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: dashboard
 * Agents are told: NETWORK_GUARD_SAME_ORIGIN_TEXT.
 * Was the fixed rule network.guard.sameOrigin.
 */
export const NETWORK_GUARD_SAME_ORIGIN = true;

/**
 * What agents are told when NETWORK_GUARD_SAME_ORIGIN acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule network.guard.sameOrigin.
 */
export const NETWORK_GUARD_SAME_ORIGIN_TEXT = 'Refused: changes are accepted only from the dashboard itself.';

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
 * Why: Agent calls wait until machines have reconnected, so the first call after a restart doesn't find them missing.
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

// ------------------------------------------- settings cut on 2026-12-04
// the user: "If everyone would have it on, or everyone would have it off, it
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
 * v2: lib/dashboard-auth.js (x-rag-dashboard, per launch); docs/REBUILD-PLAN.md §3.3 (per install, OS keychain, header)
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
