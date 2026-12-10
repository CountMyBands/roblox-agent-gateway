// @ts-check
// Fixed values for devices: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/devices.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

// ---------------------------------------------------------------- the device port

/**
 * Stay published on the tailnet across restarts.
 *
 * Why: A gateway restart keeps devices connected and the copy relay reachable; both are unpublished only when the app quits.
 * v2: lib/devices.js:749; server.js:1098-1101,3342-3360 (was also transfer.tailscale.unpublishOnQuitOnly)
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.tailscale.unpublishOnQuitOnly.
 */
export const DEVICES_TAILSCALE_UNPUBLISH_ON_QUIT_ONLY = true;

/**
 * Addresses that count as LAN.
 *
 * Why: The hub's LAN address must be a private IPv4, never a public or Tailscale one.
 * v2: lib/devices.js:49
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.lan.privateRanges.
 */
export const DEVICES_LAN_PRIVATE_RANGES = Object.freeze(['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16']);

/**
 * Network adapters never used for LAN.
 *
 * Why: Virtual and VPN adapters have private addresses other machines cannot reach.
 * v2: lib/devices.js:52
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.lan.skipAdapters.
 */
export const DEVICES_LAN_SKIP_ADAPTERS = Object.freeze([
  'vEthernet',
  'VirtualBox',
  'VMware',
  'WSL',
  'Hyper-V',
  'Tailscale',
  'Loopback',
  'docker',
  'utun',
  'bridge',
]);

/**
 * Network adapters preferred for LAN.
 *
 * Why: Wired and Wi-Fi adapters are picked first when the hub has several private addresses.
 * v2: lib/devices.js:59
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.lan.preferAdapters.
 */
export const DEVICES_LAN_PREFER_ADAPTERS = Object.freeze(['Ethernet', 'Wi-Fi', 'en<n>']);

/**
 * Order devices try routes in.
 *
 * Why: The LAN is shortest at home; Tailscale works anywhere; manual addresses come last.
 * v2: lib/devices.js:214-219
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.routeOrder.
 */
export const DEVICES_ROUTE_ORDER = Object.freeze(['lan', 'tailscale', 'manual']);

/**
 * The routes the hub finds by itself for a paired machine's route list (devices.routes): its LAN address and its
 * tailnet name. Anything else in the list is an address added by hand.
 *
 * Why: The user picks the order and adds addresses, as in T3's Environments settings (the user, 2026-12-09); these two
 * are found automatically, so they are named, not typed.
 * v2: none: new in v3
 * Applies to: Devices, Settings
 */
export const DEVICES_ROUTE_FOUND = Object.freeze(['lan', 'tailscale']);

/**
 * A hand-added route's own name in a route list (devices.routes), e.g. "Office VPN": one short line.
 *
 * Why: Settings shows it in place of the address; a line break or a long name would break the row.
 * v2: none: new in v3
 * Applies to: Settings
 */
export const DEVICES_ROUTE_NAME_PATTERN = '^[^\\n\\r]{1,40}$';
/**
 * A hub address added by hand to a route list: an optional ws(s)/http(s) scheme, a host name or IPv4 address, an
 * optional port. With no port the app dials the hub's device port.
 *
 * Why: The app dials it as given, so it must be an address and nothing else (no path, no user, no spaces).
 * v2: none: new in v3
 * Applies to: Settings
 */
export const DEVICES_ROUTE_ADDRESS_PATTERN = '^(?:(?<scheme>wss?|https?):\\/\\/)?(?<host>[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::(?<port>\\d{1,5}))?\\/?$';

/**
 * Hub address given to new devices.
 *
 * Why: The Tailscale address works from anywhere, so it is the fallback a device remembers.
 * v2: lib/devices.js:224-228
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.hubUrlPrefer.
 */
export const DEVICES_HUB_URL_PREFER = Object.freeze(['tailscale', 'lan']);

/**
 * Retry a busy device port every (ms).
 *
 * Why: If something else holds the port, the hub keeps trying until it is free.
 * v2: lib/devices.js:595
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.listenRetryMs.
 */
export const DEVICES_LISTEN_RETRY_MS = 5000;

/**
 * The device port speaks TLS with the hub's certificate, and on the LAN only TLS: plain HTTP only on loopback (this PC) and the tailnet (Tailscale's serve comes in on loopback).
 *
 * Why: the user (2026-12-04, a: right after the cut-over): the link between the hub and a paired machine carries that machine's token, its agents' calls and its files; on the LAN it went in the clear. Until 2026-12-08 the LAN took plain HTTP beside TLS for older apps; the user (2026-12-08, #11 A): the LAN refuses plain HTTP. An app that holds the hub's pin reaches the hub over the LAN only through TLS pinned to the hub's certificate (tls/hubCert.js: no CA, no warnings), its link, its requests and its window alike, and pairs over the LAN through TLS too, checking the certificate against the pin the hub answers with. A plain connection on the LAN is closed unanswered (an Activity line says so; an HTTP answer made apps from before this retry the LAN, or take it as back), and without a certificate the port stays off the LAN; an app with no pin skips its LAN routes. A LAN connection that fails TLS is never retried in the clear: the app moves to its next route (Tailscale, itself encrypted), and machines reached over SSH keep their SSH link whatever happens here.
 * v2: none (v2's device link was plain ws:// on the LAN)
 * Applies to: Devices
 */
export const DEVICES_LINK_TLS = true;

// ---------------------------------------------------------------- pairing and tokens

/**
 * Keep only hashes of device tokens.
 *
 * Why: Tokens are random 24-byte secrets; the hub stores SHA-256 hashes and compares them in constant time.
 * v2: lib/devices.js:38-40
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.tokens.hashedOnly.
 * Doc-only: always: src/core/auth.js keeps and compares only SHA-256 hashes.
 */
export const DEVICES_TOKENS_HASHED_ONLY = true;

// ---------------------------------------------------------------- pairing by code (Add a machine > Code)

/**
 * Digits in a pairing code.
 *
 * Why: Six digits are quick to read off the hub and type on the other machine; with DEVICES_PAIR_CODE_MAX_ATTEMPTS wrong tries per code, a guess wins about once in 200,000 codes.
 * v2: none: new in v3 (v2 paired with a device.json the hub's window saved and npm run install:device copied over SSH)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Devices, Add a machine
 */
export const DEVICES_PAIR_CODE_DIGITS = 6;

/**
 * How long a pairing code works (ms).
 *
 * Why: Long enough to install and open the app on the other machine; a code left on screen stops working by itself.
 * v2: none: new in v3
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Devices, Add a machine
 * Agents are told: DEVICES_PAIR_CODE_TTL_MS_TEXT.
 */
export const DEVICES_PAIR_CODE_TTL_MS = 10 * 60_000;

/**
 * What the joining device is told when DEVICES_PAIR_CODE_TTL_MS acts.
 * Why: One short line that says what to do.
 */
export const DEVICES_PAIR_CODE_TTL_MS_TEXT = 'That code has expired. Make a new one on the hub.';

/**
 * Wrong codes before the pending code stops working.
 *
 * Why: POST /api/pair needs no token, so guessing is cut off: after this many wrong codes the pending code is void and the hub must make a new one.
 * v2: none: new in v3
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Devices, Add a machine
 * Agents are told: DEVICES_PAIR_CODE_MAX_ATTEMPTS_TEXT.
 */
export const DEVICES_PAIR_CODE_MAX_ATTEMPTS = 5;

/**
 * What the joining device is told when DEVICES_PAIR_CODE_MAX_ATTEMPTS acts.
 * Why: One short line that says what to do.
 */
export const DEVICES_PAIR_CODE_MAX_ATTEMPTS_TEXT = 'Too many wrong codes. Make a new one on the hub.';

/**
 * A pairing code works once.
 *
 * Why: The first device that sends it gets a token and the code is gone, so a code seen later on a screen or in a log is useless.
 * v2: none: new in v3 (v2's device.json was deleted once installed: scripts/install-device.mjs:207-208)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Devices, Add a machine
 * Agents are told: DEVICES_PAIR_CODE_SINGLE_USE_TEXT.
 */
export const DEVICES_PAIR_CODE_SINGLE_USE = true;

/**
 * What the joining device is told when a code is wrong, used or none is waiting.
 * Why: One short line that says what to do, and nothing about which of those it was.
 */
export const DEVICES_PAIR_CODE_SINGLE_USE_TEXT = "That code isn't valid. Make a new one on the hub.";

/**
 * Keep only a keyed hash of the pending code.
 *
 * Why: The code is shown once, to the hub's window; the hub keeps an HMAC-SHA-256 under a key made for this run, in memory only, and compares in constant time.
 * v2: none: new in v3 (the same idea as DEVICES_TOKENS_HASHED_ONLY)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Devices, Add a machine
 * Doc-only: always: src/machines/pairing.js keeps only the keyed hash.
 */
export const DEVICES_PAIR_CODES_HASHED_ONLY = true;

/**
 * One pairing code at a time.
 *
 * Why: A new code replaces the one waiting, so only the code on the hub's screen works.
 * v2: none: new in v3
 * Applies to: Devices, Add a machine
 * Doc-only: always: issue() in src/machines/pairing.js replaces the waiting code.
 */
export const DEVICES_PAIR_ONE_CODE_AT_A_TIME = true;

/**
 * A pairing code can be made for a machine the hub already reaches over SSH (Add a machine > Code, For: that machine):
 * the app that uses it joins that machine, under its own name and settings, instead of adding a new one named after its
 * host. Its link is then presence only (DEVICES_LINK_SSH_PRESENCE_ONLY): Studio, launches and test copies stay on SSH,
 * and the app brings the dashboard window, its updates and the machine's CPU and memory to list_devices.
 *
 * Why: SSH playtest PCs were wanted on the app the way a v2-paired SSH machine is (2026-12-07). Pairing by code always added a second
 * machine named after the host (a duplicate of the same PC, with none of its settings), and switching such a PC to the
 * app's own link would drop what playtests use over SSH (Studio's MCP switch, ending a playtest's child Studios).
 * v2: none: v2 paired an SSH machine's app with install:device over SSH (scripts/install-device.mjs)
 * Learned from: 2026-12-07, adding two Windows playtest PCs over SSH
 * Applies to: Add a machine, Devices, POST /api/devices/pairing, POST /api/pair
 * Agents are told: DEVICES_PAIR_ATTACH_TO_SSH_TEXT.
 */
export const DEVICES_PAIR_ATTACH_TO_SSH = true;

/**
 * What the hub's window is told when a code is asked for a machine it can't be made for (DEVICES_PAIR_ATTACH_TO_SSH); {machine} is its name.
 * Why: One line that says what to pick instead.
 */
export const DEVICES_PAIR_ATTACH_TO_SSH_TEXT = "A code can be made only for a machine reached over SSH, and '{machine}' isn't one. Pick New machine.";

/**
 * What the joining app is told when it is not the kind of machine the code was made for (DEVICES_PAIR_ATTACH_TO_SSH); {machine}, {expected} and {actual} are filled in.
 * Why: A Mac's app must never join a Windows PC's entry (or the other way round); one line says to make the code for the right machine.
 */
export const DEVICES_PAIR_ATTACH_OS_TEXT = "This code is for '{machine}', a {expected}, and this is a {actual}. Make a new code for this machine.";

/**
 * Unpairing revokes every token of the machine.
 *
 * Why: Its app and its dashboard are refused until it is paired again; the machine stays listed.
 * v2: lib/devices.js:615-626 (unpair: tokens = [], canApprove off)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Devices, Settings
 */
export const DEVICES_UNPAIR_REVOKES_ALL_TOKENS = true;

// ---------------------------------------------------------------- what a device may change

/**
 * Only the hub PC may.
 *
 * Why: A paired device can run agents and view the dashboard, but the hub's secrets and the commands it runs stay with the hub; devices are refused these whatever their token.
 * v2: lib/request-guard.js:27-42, 88-90 (HUB_ONLY)
 * Learned from: e95f30d, 3c6e053
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Devices, list_devices, dashboard
 * Agents are told: DEVICES_HUB_ONLY_ACTIONS_TEXT.
 * Was the fixed rule devices.hubOnlyActions.
 */
export const DEVICES_HUB_ONLY_ACTIONS = Object.freeze([
  'revealSecrets',
  'changeAccounts',
  'changeUploadSettings',
  'addEditRemoveMachines',
  'deviceSettings',
  'pairUnpairDevices',
  'deviceRoutes',
  'deviceApprovals',
  'addRojoProjects',
  'installRojoPlugin',
  'quit',
]);

/**
 * What agents are told when DEVICES_HUB_ONLY_ACTIONS acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule devices.hubOnlyActions.
 */
export const DEVICES_HUB_ONLY_ACTIONS_TEXT = 'Only the hub PC itself can do this.';

/**
 * Changes need the token header.
 *
 * Why: A cookie rides along on any web page's form post, so a device changes things only with its Authorization header.
 * v2: lib/request-guard.js:91, 97; lib/devices.js:519-523
 * Learned from: 3c6e053
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.changesNeedBearer.
 * Doc-only: always: src/core/auth.js knows a device only by its Authorization: Bearer header; v3 has no cookies.
 */
export const DEVICES_CHANGES_NEED_BEARER = true;

/**
 * Devices cannot call the hub.
 *
 * Why: Only the hub sends requests over the device link; a request from a device is refused. The device's agents' MCP calls (DEVICES_AGENT_MCP_VIA_LINK) are not requests to the hub: they reach only its agent endpoint, under the same rules as any agent.
 * v2: lib/devices.js:349-352
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.hubDrivenOnly.
 */
export const DEVICES_HUB_DRIVEN_ONLY = true;

/**
 * Where device tokens are kept: secret names '<prefix><machine>.<sha256 of the token>'.
 *
 * Why: A paired device's scoped token is stored only as its hash (DEVICES_TOKENS_HASHED_ONLY), in the secret store, so a copy of the data folder cannot sign in as a device.
 * v2: lib/devices.js:38-40 (tokens hashed in devices.json)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Devices, dashboard
 */
export const DEVICES_TOKEN_SECRET_PREFIX = 'devices.token.';

/**
 * Random bytes in a device token (hex, so twice as many characters).
 *
 * Why: 32 bytes cannot be guessed.
 * v2: lib/devices.js (crypto.randomBytes(32))
 * Applies to: Devices, dashboard
 */
export const DEVICES_TOKEN_BYTES = 32;

// ---------------------------------------------------------------- the link

/**
 * Device protocol version.
 *
 * Why: An app speaking another protocol is refused and told to update.
 * v2: lib/devices.js:24,375
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.protocolVersion.
 */
export const DEVICES_PROTOCOL_VERSION = 1;

/**
 * A new connection must say hello within (ms).
 *
 * Why: Sockets that never identify themselves are closed.
 * v2: lib/devices.js:487
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.helloTimeoutMs.
 */
export const DEVICES_HELLO_TIMEOUT_MS = 10_000;

/**
 * One connection per device.
 *
 * Why: When a device reconnects, the newest connection wins and the old one is closed.
 * v2: lib/devices.js:306-312
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.oneConnectionPerDevice.
 */
export const DEVICES_ONE_CONNECTION_PER_DEVICE = true;

/**
 * Heartbeat every (ms).
 *
 * Why: Regular pings show a device is still there; the app uses the same interval.
 * v2: lib/devices.js:27 (devices.heartbeatMs)
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.heartbeatMs.
 */
export const DEVICES_HEARTBEAT_MS = 15_000;

/**
 * Missed heartbeats before a device is down.
 *
 * Why: A device silent this many heartbeats is disconnected as "stopped answering".
 * v2: lib/devices.js:725; client/rag-client.mjs:205-207
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.missedHeartbeats.
 */
export const DEVICES_MISSED_HEARTBEATS = 3;

/**
 * Hub-to-device call time limit (ms).
 *
 * Why: A call to a device that never answers must end.
 * v2: lib/devices.js:28 (devices.requestTimeoutMs)
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.requestTimeoutMs.
 */
export const DEVICES_REQUEST_TIMEOUT_MS = 30_000;

/**
 * Device info time limit (ms).
 *
 * Why: System info is fetched when a device connects; a slow answer is simply skipped.
 * v2: lib/devices.js:315
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.infoTimeoutMs.
 */
export const DEVICES_INFO_TIMEOUT_MS = 10_000;

/**
 * Largest device message (MB).
 *
 * Why: Larger messages are dropped (a runaway local client is stopped), so one device cannot flood the hub.
 * v2: lib/devices.js:410,482
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.maxMessageMB.
 */
export const DEVICES_MAX_MESSAGE_MB = 8;

/**
 * What the link says when a message is over DEVICES_MAX_MESSAGE_MB; {mb} is its size, {max} the limit.
 * Why: One short line, in Activity or the failed call's error.
 */
export const DEVICES_MAX_MESSAGE_MB_TEXT = 'A {mb} MB message is too big for the device link (the most is {max} MB).';

/**
 * Where the device's app connects on the device port (a WebSocket).
 *
 * Why: One fixed path, as in v2, so the port can also answer pairing (POST /api/pair) beside it.
 * v2: lib/devices.js:552 (ws://<hub>:<port>/devices)
 * Applies to: Devices
 */
export const DEVICES_LINK_PATH = '/devices';

/**
 * The device link needs a device token of a machine paired by code.
 *
 * Why: The app proves which machine it is with its token (Authorization: Bearer); a missing, wrong or revoked token is refused before the WebSocket opens, and the admin header counts for nothing here.
 * v2: lib/devices.js:495 (hello token check)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Devices
 * Agents are told: DEVICES_LINK_NEEDS_TOKEN_TEXT.
 */
export const DEVICES_LINK_NEEDS_TOKEN = true;

/**
 * What the device's app is told when DEVICES_LINK_NEEDS_TOKEN acts.
 * Why: One short line that says what to do.
 */
export const DEVICES_LINK_NEEDS_TOKEN_TEXT = 'This machine is not paired with the hub. Pair it again with a code from the hub.';

/**
 * Only a machine paired by code carries its Studio over the device link; this PC's own token opens no link at all.
 *
 * Why: This PC is the hub, so a dashboard token of it opens no link. A machine reached over SSH keeps its Studio on SSH; its app connects for presence only (DEVICES_LINK_SSH_PRESENCE_ONLY).
 * v2: lib/devices.js:494 (no device named …)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Devices
 * Agents are told: DEVICES_LINK_APP_MACHINES_ONLY_TEXT.
 */
export const DEVICES_LINK_APP_MACHINES_ONLY = true;

/**
 * What the app is told when DEVICES_LINK_APP_MACHINES_ONLY acts; {machine} is the machine's name.
 * Why: One short line.
 */
export const DEVICES_LINK_APP_MACHINES_ONLY_TEXT = "The hub reaches '{machine}' another way, not through its app.";

/**
 * The app on a machine reached over SSH connects for presence only.
 *
 * Why: A machine the hub reaches over SSH may still run the app (with a device token of its own). Its link is listed (list_devices) and answers what it advertises (screenshots and permissions on a Mac, update), so machine_screenshot keeps working; it never carries the Studio (SSH does), the place host or its agents' calls (agents there use the hub's own address).
 * v2: lib/devices.js:483-508 (any machine's app connected; Studio stayed on SSH)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Devices, list_devices, machine_screenshot
 * Agents are told: DEVICES_LINK_SSH_PRESENCE_ONLY_TEXT.
 */
export const DEVICES_LINK_SSH_PRESENCE_ONLY = true;

/**
 * What an agent on such a machine is told when it calls through the app's endpoint (DEVICES_LINK_SSH_PRESENCE_ONLY); {machine} is its name.
 * Why: One line that says where to connect instead.
 */
export const DEVICES_LINK_SSH_PRESENCE_ONLY_TEXT = "The hub reaches '{machine}' over SSH, so agents there connect to the hub's own address, not this app's.";

/**
 * What a call to a machine's app fails with when the app did not offer that method in its hello; {machine}, {version} and {method} are filled in.
 *
 * Why: Each app lists what it can do in its hello; the hub asks an older app only for those, and anything else fails at once with a line that says to update, instead of waiting for a timeout.
 * v2: lib/devices.js:361
 * Applies to: Devices, list_devices, machine_screenshot
 */
export const DEVICES_APP_LACKS_METHOD_TEXT = "device '{machine}' runs app {version}, which has no '{method}'; update the app there.";

/**
 * What a call to a machine with no app connected fails with; {machine} is its name.
 *
 * Why: v2's wording ("has no client connected") read as the machine being down, while its Studio was reached over
 * SSH and worked (home, 2026-12-07); it now names the app and says the machine itself may still be fine.
 * v2: lib/devices.js:358-360
 * Learned from: the user, 2026-12-07 ("Can you find all these types of weird bugs please and figure it all out")
 * Applies to: list_devices, machine_screenshot
 */
export const DEVICES_NO_APP_CONNECTED_TEXT = "'{machine}' has no Roblox Agent Gateway app connected (its Studio may still be reached over SSH; list_devices says).";

/**
 * list_devices: one short `note` on a machine whose app and Studio link disagree, or whose Studio link is not up, so an
 * app that isn't paired or connected never reads as the machine being down. {studio} is its Studio link ('connecting',
 * 'down', 'off'). No note while both are up, or on the hub.
 *
 * Why: list_devices said home was "not_installed" (and "connected: 4" of 5) while gateway_status listed home connected
 * with 41 tools: its Studio is reached over SSH and only the app (screenshots, app info) was missing. Each machine now
 * carries `studio` (its Studio link, what agents use) beside `state` (its app's link), the top-level `connected`
 * counts machines whose Studio is reachable, `appsConnected` counts apps, and `state` 'not_installed' is 'not_paired'.
 * Learned from: the user, 2026-12-07 ("Can you find all these types of weird bugs please and figure it all out")
 * Applies to: list_devices, GET /api/devices
 */
export const DEVICES_LIST_STATE_NOTES = Object.freeze({
  notPaired: 'Its Studio is reached over SSH and works. No Roblox Agent Gateway app is paired here; only machine_screenshot and app info need one.',
  appDisconnected: 'Its Studio is reached over SSH and works. Its Roblox Agent Gateway app is not connected right now; only machine_screenshot and app info need it.',
  studioDown: "Its Studio link is {studio}: agents can't use its Studios until it is back (gateway_status says why).",
});

/**
 * What a call to a machine the hub does not know fails with; {machine} is the name given.
 *
 * Why: v2's wording, which agents already know from machine_screenshot.
 * v2: lib/devices.js:358
 * Applies to: machine_screenshot
 */
export const DEVICES_NO_SUCH_DEVICE_TEXT = "no device named '{machine}'.";

/**
 * What an app on another protocol is told (DEVICES_PROTOCOL_VERSION); {theirs} and {ours} are the versions.
 * Why: One short line that says what to do.
 */
export const DEVICES_PROTOCOL_VERSION_TEXT = 'This app speaks device protocol {theirs}; the hub speaks {ours}. Update the app.';

/**
 * What a device is told when it sends a request (DEVICES_HUB_DRIVEN_ONLY).
 * Why: One short line.
 */
export const DEVICES_HUB_DRIVEN_ONLY_TEXT = 'The hub takes no requests over the device link.';

/**
 * Bytes per piece when a place file or a capture crosses the device link.
 *
 * Why: Test-copy places and recordings are often bigger than DEVICES_MAX_MESSAGE_MB, so they cross in pieces; 4 MB is 5.4 MB as base64, under the limit.
 * v2: none: new in v3 (v2 wrote places over SSH stdin as base64 lines)
 * Applies to: Devices, open_test_copy, video_capture
 */
export const DEVICES_LINK_CHUNK_BYTES = 4 * 1024 * 1024;

/**
 * How long (ms) the device's app keeps a place or capture that is part-way across the link with no new piece before dropping it.
 *
 * Why: The hub asks for pieces one after another, each within DEVICES_REQUEST_TIMEOUT_MS, so a transfer quiet for two of those has been given up (a piece timed out, the hub moved on). Its pieces would otherwise sit in the app's memory until the link drops; on a long-lived link, several 100 MB places add up. Swept when the next transfer arrives, so no timer runs.
 * v2: none: new in v3 (v2 wrote places over SSH stdin, with nothing held between calls)
 * Learned from: review G15 (abandoned chunk buffers were only dropped when the link closed)
 * Applies to: Devices, open_test_copy, video_capture
 */
export const DEVICES_LINK_PIECES_ABANDONED_MS = 60_000;

/**
 * The only address a tunnel over the device link listens on or connects to on the app's machine (tunnel.listen, tunnel.connect).
 *
 * Why: A tunnel stands in for `ssh -R` and `ssh -L` to that machine's loopback: a Rojo project's port, the plugin's project list, the transfer relay. Listening on loopback keeps another machine on that network from reaching the hub through it, and connecting only to loopback keeps the hub from using the app to reach anything else on that network. The app refuses any other address the hub names.
 * v2: none: new in v3 (v2 forwarded these ports over SSH only)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: rojo_connect, copy_instance, paste_instance, insert_instance, Devices
 */
export const DEVICES_TUNNEL_ADDRESS = '127.0.0.1';

/**
 * The largest piece of a tunnelled TCP connection's bytes one tunnel-data message carries.
 *
 * Why: Small pieces keep one busy connection (a big paste through the transfer relay) from holding up the link's other messages (heartbeats, Studio MCP, other connections) behind a multi-megabyte frame; 64 KB is what a TCP read gives at once anyway, so most reads cross as one message.
 * v2: none: new in v3 (v2 forwarded these ports over SSH only)
 * Applies to: rojo_connect, copy_instance, paste_instance, insert_instance
 */
export const DEVICES_TUNNEL_CHUNK_BYTES = 64 * 1024;

/**
 * How many bytes may wait in the link's send buffer before the tunnelled connections stop reading (ws.bufferedAmount).
 *
 * Why: A fast local sender (Rojo serving a whole project, a big paste) would otherwise pile its bytes into the WebSocket's memory faster than the route carries them; the connections pause until the buffer is under this again, as TCP itself does.
 * v2: none: new in v3 (v2 forwarded these ports over SSH only)
 * Applies to: rojo_connect, copy_instance, paste_instance, insert_instance
 */
export const DEVICES_TUNNEL_HIGH_WATER_BYTES = 4 * 1024 * 1024;

/**
 * How often (ms) a tunnelled connection paused for DEVICES_TUNNEL_HIGH_WATER_BYTES looks again whether the link's send buffer drained.
 *
 * Why: The ws library has no drain event for its send buffer, so a paused connection checks; short enough that a drained link loses no noticeable time, long enough to cost nothing while it waits.
 * v2: none: new in v3
 * Applies to: rojo_connect, copy_instance, paste_instance, insert_instance
 */
export const DEVICES_TUNNEL_DRAIN_CHECK_MS = 20;

/**
 * Where the device's app keeps its pairing (hub address, machine name, token) in its secret store.
 *
 * Why: The token signs the device in, so it lives in the secret store (SECRETS_STORE), not in a file any program reads as v2's ~/.rag/client.json did; on a Mac the store keeps it in an owner-only file (DEVICES_MAC_PAIRING_IN_FILE).
 * v2: client/rag-client.mjs:22-36 (~/.rag/client.json, mode 0600)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Devices
 */
export const DEVICES_CLIENT_PAIRING_SECRET_NAME = 'device.pairing';

/**
 * On a Mac, the device pairing lives in an owner-only file, not the keychain.
 *
 * Why: A self-signed Mac app has no Apple Team ID, so the login keychain trusts each build rather than the signer, and every update asked for keychain access again (and the app waits on the dialog). The pairing only lets this Mac connect to the hub as itself; the hub's secrets (Open Cloud keys, the cookie) stay in the keychain. A pairing still sealed in the keychain is never read (no prompt): the hub re-pairs such a Mac over SSH (DEVICES_REPAIR_OVER_SSH).
 * v2: client/rag-client.mjs:22-36 (~/.rag/client.json, mode 0600)
 * Applies to: Devices
 * Learned from: the user, 2026-12-05 (keychain prompts on every Mac update; the Mac-permissions worker's finding)
 */
export const DEVICES_MAC_PAIRING_IN_FILE = true;

/** The Mac's pairing file in the app's data folder (DEVICES_MAC_PAIRING_IN_FILE), mode 0600. */
export const DEVICES_MAC_PAIRING_FILE = 'pairing.json';

/**
 * The app's data folder on a Mac, below the home folder (where DEVICES_MAC_PAIRING_FILE goes).
 *
 * Why: The hub writes a re-paired Mac's pairing there over SSH (DEVICES_REPAIR_OVER_SSH); Electron keeps userData in Application Support under the data folder's name (DATA_FOLDER_NAME).
 * Applies to: Devices
 */
export const DEVICES_MAC_DATA_DIR = 'Library/Application Support/agent-gateway-v3';

/**
 * The hub may re-pair the app on a machine it reaches over SSH, with no one at that machine: a Mac gets a fresh pairing written straight into its pairing file; a Windows PC gets a one-time pairing code for that machine, which its app exchanges itself.
 *
 * Why: A Mac whose pairing is sealed in its keychain can only read it through a keychain prompt, which kept coming back for the user. The hub issues a new token, writes {hubUrl, machine, token, hubPin} into the Mac's DEVICES_MAC_PAIRING_FILE (0600) on stdin over the machine's own SSH link, and only then revokes the machine's other tokens, so the app never reads the keychain. A Windows app keeps its pairing sealed by its own process, so the hub makes a code for the machine (DEVICES_PAIR_ATTACH_TO_SSH), writes {code, hubs} on stdin into DEVICES_REPAIR_REQUEST_FILE in the app's data folder and starts the app with --pair-file in the logged-on user's session; the app pairs over the hub's routes (the LAN first, over TLS with the hub's pin) and deletes the file. That put a v2-paired app with no pin back on the hub after the LAN took only TLS (2026-12-08), when its tailnet route could not reach the hub. The code never leaves the hub's process but on that stdin. Run from the hub PC: the app's --repair-device <machine> (only the hub's own process holds the token store); an app older than the hub is refused, since it may not read the request.
 * v2: scripts/install-device.mjs (the token travelled in device.json over SSH)
 * Applies to: Devices
 * Learned from: the user, 2026-12-05 ("the keychain prompt keeps coming back"); 2026-12-08 (re-pair a Windows PC remotely, no one at it)
 */
export const DEVICES_REPAIR_OVER_SSH = true;

/** A Windows app's re-pair request from the hub (DEVICES_REPAIR_OVER_SSH), in its data folder until the app reads and deletes it. */
export const DEVICES_REPAIR_REQUEST_FILE = 'pair-request.json';

/**
 * The first app version that reads the hub's re-pair request (--pair-file, DEVICES_REPAIR_OVER_SSH on Windows); an older app is not asked.
 *
 * Why: An older app takes an unknown flag on a second start as "show the window", so the request would open a window on that PC and pair nothing. Comparing with the hub's own version instead refused a 3.0.204 app, which reads it, once the hub moved on to 3.0.205.
 * v2: none: new in v3
 * Applies to: Devices
 */
export const DEVICES_REPAIR_MIN_APP_VERSION = '3.0.204';

// ---------------------------------------------------------------- the companion app's connection

/**
 * Give up on a route after (ms).
 *
 * Why: A device away from home fails over from the LAN to Tailscale quickly.
 * v2: client/rag-client.mjs:197
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.client.connectTimeoutMs.
 */
export const DEVICES_CLIENT_CONNECT_TIMEOUT_MS = 5000;

/**
 * Look for a better route every (ms).
 *
 * Why: A device on Tailscale moves back to the LAN when it gets home (each probe allows 3 s).
 * v2: client/rag-client.mjs:173-180,208-218; electron/main.cjs:740-761
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.client.betterRouteCheckMs.
 */
export const DEVICES_CLIENT_BETTER_ROUTE_CHECK_MS = 120_000;

/**
 * Reconnect after (ms).
 *
 * Why: A dropped connection is retried quickly, then with doubling gaps.
 * v2: client/rag-client.mjs:262,289
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.client.reconnectMinMs.
 */
export const DEVICES_CLIENT_RECONNECT_MIN_MS = 1000;

/**
 * Longest gap between reconnects (ms).
 *
 * Why: A hub that stays away is retried at most every 30 s; 30 s connected resets the gap.
 * v2: client/rag-client.mjs:289,299
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.client.reconnectMaxMs.
 */
export const DEVICES_CLIENT_RECONNECT_MAX_MS = 30_000;

/**
 * Pause after the hub refuses the device (ms).
 *
 * Why: An unpaired or rejected device waits before trying again instead of hammering the hub.
 * v2: client/rag-client.mjs:252-256
 * Applies to: Devices, list_devices
 * Was the fixed rule devices.client.refusedPauseMs.
 */
export const DEVICES_CLIENT_REFUSED_PAUSE_MS = 30_000;

/**
 * Device app's time limit for one request to the hub (ms): its tray and its own settings.
 *
 * Why: The device app's window used to try each hub address this briefly to pick one that answers; since the window opens on the device link's route (src/devices/routes.js) it is the limit for the app's own requests to the hub.
 * v2: electron/main.cjs:681-701,712
 * Applies to: Devices
 * Was the fixed rule devices.app.hubProbeTimeoutMs.
 */
export const DEVICES_APP_HUB_PROBE_TIMEOUT_MS = 2500;

/**
 * Switch the window's hub address only when not in use.
 *
 * Why: Moving the dashboard to a better address reloads it, so that waits until the window is not focused.
 * v2: electron/main.cjs:740-745
 * Applies to: Devices
 * Was the fixed rule devices.app.repickOnlyWhenUnfocused.
 */
export const DEVICES_APP_REPICK_ONLY_WHEN_UNFOCUSED = true;

/**
 * How often the device window checks that it is on the device link's route (ms).
 *
 * Why: Back on the LAN after a day on Tailscale, the link moves at once; the window follows it within this long (only while nobody is using it), or at once when the link moves while the window is not in use.
 * v2: electron/main.cjs:818-823 (setInterval(..., 2 * 60 * 1000))
 * Applies to: Devices
 */
export const DEVICES_APP_REPICK_MS = 120_000;

/**
 * Reload a device's dashboard after a failed load (ms).
 *
 * Why: The hub may be restarting or asleep, so a device waits longer than the hub's own window (APP_WINDOW_RELOAD_AFTER_FAIL_MS) before trying the hub's addresses again.
 * v2: electron/main.cjs:616-625 (device ? 5000 : 1000)
 * Applies to: Devices
 */
export const DEVICES_APP_RELOAD_AFTER_FAIL_MS = 5000;

/**
 * A paired machine never starts as a hub: when its pairing is there but can't be read, it stays a device and waits.
 *
 * Why: On 2026-12-05 a Mac's app updated, macOS's keychain prompt for its safeStorage key was cancelled, the sealed pairing could not be opened, and the app started as a second hub: it wrote its own machines file and ran its own StudioMCP, and every Mac test copy failed to list for 20 minutes. A machine that holds a pairing (keychain.json keeps the sealed value even when the keychain won't open it), or whose v2 pairing could not be carried over, is a device; its machines file, if one appeared, is ignored. It shows "can't read its pairing" in the tray and the window, asks for keychain access, and tries again (DEVICES_APP_PAIRING_LOCKED_RETRY_MS).
 * v2: none (v2's app read device.json in plain text)
 * Applies to: Devices
 */
export const DEVICES_APP_NEVER_HUB_WHEN_PAIRED = true;

/**
 * How often a paired machine whose pairing can't be read tries again (ms).
 *
 * Why: The keychain opens again once the person allows access (macOS: Always Allow on the "Safe Storage" prompt), and the device should pick up without a restart.
 * v2: none
 * Applies to: Devices
 */
export const DEVICES_APP_PAIRING_LOCKED_RETRY_MS = 30_000;

/**
 * What the tray, the window and the notification say while a paired machine can't read its pairing.
 *
 * Why: The one thing the person must do: allow the app into the keychain. Short, no jargon (the user: no text walls).
 * v2: none
 * Applies to: Devices
 */
export const DEVICES_APP_PAIRING_LOCKED_TEXT = "Can't read this machine's pairing. Allow keychain access for Roblox Agent Gateway (Always Allow), then it reconnects by itself.";

/**
 * A first start with nothing to go on (no machines file, no pairing, no --pair) opens the pairing window instead of making this machine a hub. It becomes the hub only when started with --hub, when v2's hub config is there to import, or when the person picks "Create a network" in that window (its other tab, "Join a network", takes a hub address and code).
 *
 * Why: On 2026-12-07 a freshly unzipped app started by a double-click fell through to the hub and seeded its own machines file, so a new PC meant for Add a machine became a second hub (the failure class of the 2026-12-05 Mac rogue-hub outage), and it had no window to type the code into.
 * v2: none (v2's app asked hub or device in its setup)
 * Applies to: Devices
 */
export const DEVICES_APP_FIRST_START_PAIRS = true;

/**
 * A paired machine's tray has Unpair from hub: one click arms it, a second ("Unpair now") forgets the pairing on this
 * machine and restarts the app, which then shows the pairing window. The hub's side is Settings › the machine ›
 * Remove (MACHINES_REMOVE), or Unpair, which revokes its tokens.
 *
 * Why: Before 2026-12-07 a paired machine could not leave its hub from its own app (the onboarding audit). Two clicks,
 * not a message box: the app logs every box as an error (APP_ERRORS_TO_ACTIVITY) and one once hung the Mac app.
 * v2: none
 * Applies to: the tray on a paired machine
 */
export const DEVICES_APP_UNPAIR = true;

/**
 * The pairing window's content size (px): its two tabs (Create a network, Join a network), the hub address, the code,
 * one line and one button.
 *
 * Why: Small and fixed, like the Mac Permissions window: nothing in it scrolls or grows.
 * v2: none
 * Applies to: Devices
 */
export const DEVICES_APP_PAIRING_WINDOW_WIDTH = 440;

/** The pairing window's content height (px), DEVICES_APP_PAIRING_WINDOW_WIDTH. */
export const DEVICES_APP_PAIRING_WINDOW_HEIGHT = 420;

// ---------------------------------------------------------------- app updates on devices

/**
 * A device's app checks the hub for an update the moment the hub refuses it for speaking another device protocol (DEVICES_PROTOCOL_VERSION), at most once per DEVICES_UPDATES_PROTOCOL_REFUSAL_CHECK_GAP_MS.
 *
 * Why: A refused app has no link, so the hub can't tell it "update now" (Devices' Update app button only makes the hub's version ready on the update relay); without this it waited up to DEVICES_UPDATES_CHECK_MINUTES. The update relay still answers its token, so it can fetch the hub's exact version (UPDATES_DEVICES_MATCH_HUB).
 * Learned from: 2026-12-05 (the user: "a fix button with each device health status")
 * Applies to: Devices, Updates
 */
export const DEVICES_UPDATES_CHECK_ON_PROTOCOL_REFUSAL = true;

/**
 * The shortest time between two DEVICES_UPDATES_CHECK_ON_PROTOCOL_REFUSAL checks (ms).
 *
 * Why: A refused app retries every DEVICES_CLIENT_REFUSED_PAUSE_MS; a check on each retry would ask the hub twice a minute while no update is ready.
 * Learned from: 2026-12-05
 * Applies to: Devices, Updates
 */
export const DEVICES_UPDATES_PROTOCOL_REFUSAL_CHECK_GAP_MS = 120_000;

/**
 * A device's app checks the hub for an update the moment its link comes back after a drop.
 *
 * Why: Every deploy restarts the hub, which drops each device's link, and the restarted hub already offers its new version (npm run release staged it); without this a device waited up to DEVICES_UPDATES_CHECK_MINUTES for its next poll. The check is one small GET; a device on the hub's version downloads nothing.
 * Learned from: 2026-12-07 (the user: "make the runs 10x faster"; deploy to devices took 10-35 min)
 * Applies to: Devices, Updates
 */
export const DEVICES_UPDATES_CHECK_ON_RECONNECT = true;

/**
 * First update check after start (ms).
 *
 * Why: Devices check soon after starting, once the hub is reachable and the app has settled (it may quit to update).
 * v2: electron/updater.cjs:172-177
 * Applies to: Devices, Updates
 * Was the fixed rule devices.updates.firstCheckMs.
 */
export const DEVICES_UPDATES_FIRST_CHECK_MS = 60_000;

/**
 * Devices check for updates every (min).
 *
 * Why: Keeps devices on the same version as the hub without constant polling; the hub's Update now button makes them check at once.
 * v2: electron/updater.cjs:172-177; electron/main.cjs:776
 * Applies to: Devices, Updates
 * Was the fixed rule devices.updates.checkMinutes.
 */
export const DEVICES_UPDATES_CHECK_MINUTES = 15;

/**
 * Where devices get updates.
 *
 * Why: Devices fetch updates from the hub, which holds the release; they never need GitHub access.
 * v2: electron/updater.cjs:121-139
 * Applies to: Devices, Updates
 * Was the fixed rule devices.updates.source.
 */
export const DEVICES_UPDATES_SOURCE = 'hub';

/**
 * Check after the hub says "update now" within (ms).
 *
 * Why: The dashboard's Update button on the hub makes the device check almost at once.
 * v2: electron/main.cjs:685
 * Applies to: Devices
 * Was the fixed rule devices.updates.checkWhenHubAsksMs.
 */
export const DEVICES_UPDATES_CHECK_WHEN_HUB_ASKS_MS = 500;

/**
 * Verify downloads against the release checksum.
 *
 * Why: A corrupted or swapped download is never installed (this checks integrity, not who built it).
 * v2: electron/updater.cjs:137-143; lib/updates.js:116-119
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Updates
 * Was the fixed rule devices.updates.verifySha256.
 */
export const DEVICES_UPDATES_VERIFY_SHA256 = true;

/**
 * Update check time limit (ms).
 *
 * Why: Asking the hub for the latest version must answer quickly.
 * v2: electron/updater.cjs:125
 * Applies to: Updates
 * Was the fixed rule devices.updates.metaTimeoutMs.
 */
export const DEVICES_UPDATES_META_TIMEOUT_MS = 15_000;

/**
 * Update download time limit (ms).
 *
 * Why: A large app download over a slow link may take a while, but not forever.
 * v2: electron/updater.cjs:138
 * Applies to: Updates
 * Was the fixed rule devices.updates.downloadTimeoutMs.
 */
export const DEVICES_UPDATES_DOWNLOAD_TIMEOUT_MS = 1_800_000;

/**
 * Only installed apps update themselves.
 *
 * Why: A development copy run from source is never overwritten by an update.
 * v2: electron/updater.cjs:122
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Updates
 * Was the fixed rule devices.updates.packagedOnly.
 */
export const DEVICES_UPDATES_PACKAGED_ONLY = true;

/**
 * Roll back a failed Mac update.
 *
 * Why: The old app bundle is kept aside and put back if the new one fails to install.
 * v2: electron/updater.cjs:68-88
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Updates
 * Was the fixed rule devices.updates.macRollback.
 */
export const DEVICES_UPDATES_MAC_ROLLBACK = true;

/**
 * Roll back a failed Windows update.
 *
 * Why: Windows updates replace the folder in place with no rollback today (known gap).
 * v2: electron/updater.cjs:89-97
 * Applies to: Updates
 * Was the fixed rule devices.updates.windowsRollback.
 */
export const DEVICES_UPDATES_WINDOWS_ROLLBACK = false;

/**
 * Time limit for unpacking a downloaded update, and for handing the swap to its script (ms).
 *
 * Why: tar or ditto unpack the app in seconds; a stuck one ends the update attempt, and the next check tries again.
 * v2: electron/updater.cjs:24-29 (execFile timeout 5 * 60 * 1000)
 * Applies to: Updates
 */
export const DEVICES_UPDATES_UNPACK_TIMEOUT_MS = 300_000;

// ---------------------------------------------------------------- releases the hub relays to devices

/**
 * GitHub CLI program. null = none / off.
 *
 * Why: Empty looks in Program Files, /opt/homebrew/bin, /usr/local/bin and /usr/bin, then PATH.
 * v2: lib/updates.js:42-47
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Updates
 * Was the fixed rule devices.updates.ghPath.
 */
export const DEVICES_UPDATES_GH_PATH = null;

/**
 * Allowed release file names.
 *
 * Why: Release file names are checked before they touch the disk, so a crafted name cannot escape the folder.
 * v2: lib/updates.js:115
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Updates
 * Was the fixed rule devices.updates.assetNamePattern.
 */
export const DEVICES_UPDATES_ASSET_NAME_PATTERN = '^[A-Za-z0-9._-]+$';

// ---------------------------------------------------------------- release builds through a device's app

/**
 * The device-link methods `npm run release` needs from a builder's app (src/devices/releaseHost.js): the pinned source in
 * pieces, the build started, its progress, the zip in pieces.
 *
 * Why: A builder machine reached through its app (transport 'device') has no SSH to stream the commit in and the zip back, so
 * the same work crosses the link as data only: the app decides what runs (release-build-mac.sh or release-build-win.mjs), the
 * hub never sends a command. The hub refuses a builder whose app's hello does not offer all four (update the app there).
 * v2: none: new in v3 (v2 built releases on GitHub Actions; v3 first over SSH)
 * Applies to: npm run release, list_devices
 */
export const DEVICES_RELEASE_METHODS = Object.freeze(['release.put', 'release.build', 'release.status', 'release.read']);

/**
 * How often (ms) the hub asks a builder's app how its release build is going (release.status).
 *
 * Why: A build takes minutes and a device call must answer within DEVICES_REQUEST_TIMEOUT_MS, so the build runs on its own in
 * the app and the hub asks for its new log lines; once a second shows the log about as live as SSH streamed it, at one small
 * message a second. It is how often the hub looks, not a limit: nothing ends or retries on it.
 * v2: none: new in v3 (an SSH build streamed its output)
 * Applies to: npm run release
 */
export const DEVICES_RELEASE_STATUS_POLL_MS = 1000;

/**
 * The release build cache folder's name: on a Mac under ~/Library/Caches, on Windows under %LOCALAPPDATA% (the builder app
 * builds there; the hub's own work folder for npm run release has the same name).
 *
 * Why: The SSH builds used these folders, so a builder that moves to its app keeps its node_modules and Electron between
 * builds (npm ci only when package-lock.json changed), and the hub checks every path a build request names is inside its own.
 * v2: none: new in v3
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: npm run release
 */
export const DEVICES_RELEASE_CACHE_FOLDER = 'rag-release';

/**
 * Where a builder app keeps its release build's output, under its data folder (build.log, the one before as build.log.1).
 *
 * Why: The build's own lines go to the hub as they come, and stay on the builder too, so a failed build can be read there;
 * the app's desktop.log says each build's start, end or failure.
 * v2: none: new in v3
 * Applies to: npm run release
 */
export const DEVICES_RELEASE_LOGS_FOLDER = Object.freeze(['logs', 'release']);

/**
 * The folder in the hub's data folder where `npm run release` leaves a build request for the running hub (--release-build),
 * and the hub writes the build's log and result.
 *
 * Why: npm run release is a separate process and the device link lives in the hub's own process, which holds the tokens. It
 * reaches it the way npm run update does, by starting the hub's exe with a flag (a second start), never through the admin
 * token or an HTTP route. The hub takes a request only from this folder, and only paths in it and in the release work folder.
 * v2: none: new in v3
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: npm run release
 */
export const DEVICES_RELEASE_REQUESTS_FOLDER = 'release-builds';

/**
 * A release version a build request names (a regular expression's source): major.minor.patch, digits only.
 *
 * Why: The version goes on a build script's command line in the app, so it must be plain digits and dots.
 * v2: none: new in v3
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: npm run release
 */
export const DEVICES_RELEASE_VERSION_PATTERN = '^\\d+\\.\\d+\\.\\d+$';

/**
 * A commit a build request names (a regular expression's source): 7 to 40 lowercase hex digits.
 *
 * Why: The commit goes on a build script's command line in the app, so it must be a plain git hash.
 * v2: none: new in v3
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: npm run release
 */
export const DEVICES_RELEASE_COMMIT_PATTERN = '^[0-9a-f]{7,40}$';

/**
 * What the app answers when the hub sends a release build while one runs there; {version} is the running one.
 * Why: One build at a time per builder (they share one cache folder); the hub's run says so instead of waiting.
 */
export const DEVICES_RELEASE_BUSY_TEXT = 'a release build ({version}) is still running on this machine; run npm run release again once it ends';

// ------------------------------------------- settings cut on 2026-12-04
// The user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * Devices report system info.
 *
 * Why: Host name, user name, CPU, memory and uptime are sent to the hub for list_devices.
 * Same for everyone: it only goes to your own hub, for list_devices.
 * v2: client/rag-client.mjs:48-64
 * Applies to: Devices, list_devices
 * Was the rule devices.shareSystemInfo (a setting until 2026-12-04).
 */
export const DEVICES_SHARE_SYSTEM_INFO = true;

// ---------------------------------------------------------------- agents on a paired device

/**
 * An agent on a paired device reaches the hub only through its app's device link, as that device.
 *
 * Why: The link is already authenticated by the device's token, so agents there need none. The hub runs each call exactly as one on its own endpoint (the same tools, rules, observe-mode refusals and Activity) and the session belongs to that device (clients.js). This is the one thing the app starts on the link; DEVICES_HUB_DRIVEN_ONLY still refuses every other request from it.
 * v2: none: new in v3 (the user, 2026-12-04)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Devices, Connect
 * Agents are told: DEVICES_AGENT_MCP_LINK_DOWN_TEXT.
 * Doc-only: the only path: src/devices/agentMcp.js and src/core/agentEndpoint.js.
 */
export const DEVICES_AGENT_MCP_VIA_LINK = true;

/**
 * What an agent on a paired device is told when its call cannot reach the hub (DEVICES_AGENT_MCP_VIA_LINK); {reason} says why.
 * Why: One line, at once: the call fails fast instead of waiting for a link that is not there.
 */
export const DEVICES_AGENT_MCP_LINK_DOWN_TEXT = "This machine's link to the hub is down ({reason}). Agent calls work again when it reconnects.";

/**
 * How long the app's better-route check waits for each route ahead of the one in use (ms).
 *
 * Why: A route that has not answered in 3 s is not better; DEVICES_CLIENT_BETTER_ROUTE_CHECK_MS says how often it looks.
 * v2: client/rag-client.mjs:174 (answers(): AbortSignal.timeout(3000))
 * Applies to: Devices
 */
export const DEVICES_CLIENT_BETTER_ROUTE_PROBE_MS = 3000;
