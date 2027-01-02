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
 * While the hub's start publishes the device port on the tailnet (`tailscale serve`, a second or more), its route
 * lists name the Tailscale address it published last (kept in DEVICES_TAILNET_HOST_FILE), not none: a restart leaves
 * the tailnet published (DEVICES_TAILSCALE_UNPUBLISH_ON_QUIT_ONLY), so that address works meanwhile. Once the publish
 * ends the lists carry what it found (or no address, DEVICES_ROUTES_HOLD_UNFOUND).
 *
 * Why: apps welcomed in that second kept a list without the tailnet, and apps made before mergeRoutes skipped the
 * corrected one; a machine off the home network then could not reach the hub after its next start. Apps updating
 * at a deploy are welcomed by the new hub before they install the new app, so only the hub can spare them.
 * Learned from: 2026-12-12 21:24Z deploy, DE offline from 21:32Z
 * Applies to: Devices
 */
export const DEVICES_TAILNET_LAST_HOST_WHILE_PUBLISHING = true;

/**
 * The hub's start does not wait for the device port's tailnet publish (`tailscale status`, then `tailscale serve`, each
 * up to TRANSFER_TAILSCALE_TIMEOUT_MS): the gateway is up once the device port listens, the publish goes on beside it, and
 * connected apps get the tailnet route when it ends (DEVICES_TAILNET_LAST_HOST_WHILE_PUBLISHING meanwhile).
 *
 * Why: the app gives the gateway APP_STARTUP_GATEWAY_WAIT_MS to start, less than one Tailscale call's own limit. At the
 * 2026-12-13 16:00Z deploy the new gateway listened at 17:02:32Z and took the 19 calls the doorway held, but `tailscale
 * serve` had not answered when that limit ran out at 17:02:41Z, so the app quit and the hub was down until 17:06:25Z.
 * Learned from: 2026-12-13 17:02Z deploy (3.0.217)
 * Applies to: the hub's start, Devices
 */
export const DEVICES_TAILNET_PUBLISH_IN_BACKGROUND = true;

/**
 * The file in the hub's data folder that keeps the Tailscale name the device port was last published as.
 *
 * Why: DEVICES_TAILNET_LAST_HOST_WHILE_PUBLISHING needs it at the next start, before `tailscale serve` returns.
 * v2: none: new in v3
 * Applies to: Devices
 */
export const DEVICES_TAILNET_HOST_FILE = 'tailnet-host.json';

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
 * A machine's route list (welcome and routes messages) names every entry of its devices.routes, and a LAN or Tailscale
 * entry the hub can't find right now (the tailnet not published yet, the LAN listener moving) comes without an address
 * ({kind, url: null}, routesComplete: true): the app keeps the address it had for it (routes.js mergeRoutes), never
 * drops it. Only an entry taken off the list makes an app forget a route.
 *
 * Why: 2026-12-12 21:24Z the hub welcomed every app ~1 s before `tailscale serve` returned, so each was told the LAN
 * was its only route and kept that; DE, off the home network, then could not reach the hub after its next start
 * until it was paired again.
 * Learned from: 2026-12-12 21:32Z, DE offline after its 3.0.214 update
 * Applies to: Devices
 */
export const DEVICES_ROUTES_HOLD_UNFOUND = true;

/**
 * The link says why it closed, from both sides: an app closing it on purpose sends a bye with its reason (quitting,
 * restarting, installing an update) and closes with a reason when it moves routes; its next hello tells the hub why
 * its last link ended from its side (the hub went silent, the hub closed it, a cut); the hub's disconnect line gives
 * that reason, or what the connection did (a cut with no goodbye, a close code), never only "connection closed".
 *
 * Why: GUALA's link dropped every 61 s with only "connection closed" in the hub's log; the cause (its self-updater
 * quitting the app a minute after each start) could only be worked out from timings.
 * Learned from: 2026-12-12 21:24-21:50Z, GUALA
 * Applies to: Devices, Activity
 */
export const DEVICES_LINK_SAYS_WHY_CLOSED = true;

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
 * Why: the user (2026-12-04, a: right after the cut-over): the link between the hub and a paired machine carries that machine's token, its agents' calls and its files; on the LAN it went in the clear. Until 2026-12-08 the LAN took plain HTTP beside TLS for older apps; the user (2026-12-08, #11 A): the LAN refuses plain HTTP. An app that holds the hub's pin reaches the hub over the LAN only through TLS pinned to the hub's certificate (tls/hubCert.js: no CA, no warnings), its link, its requests and its window alike, and pairs over the LAN through TLS too, checking the certificate against the pin the hub answers with. A plain connection on the LAN is closed unanswered (an Activity line says so; an HTTP answer made apps from before this retry the LAN, or take it as back), and without a certificate the port stays off the LAN; an app with no pin skips its LAN routes. A LAN connection that fails TLS is never retried in the clear: the app moves to its next route (Tailscale, itself encrypted).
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
 * A pairing code can be made for a machine already listed (Add a machine > Code, For: that machine): the app that uses
 * it joins that machine, under its own name and settings, instead of adding a new one named after its host. Any older
 * token of that machine is revoked, and the app gets the whole link (Studio, launches, test copies, tunnels). This is how
 * an app whose pairing was lost pairs again, and how a machine moved to its app's link (MACHINES_APP_LINK_ONLY) gets its app.
 *
 * Why: Pairing by code always added a second machine named after the host (a duplicate of the same PC, with none of its
 * settings). The user (2026-12-09): "you should have to install the app and then pair with the hub", so a listed
 * machine is reached only once its app pairs, and it keeps its settings when it does.
 * v2: none: v2 paired a machine's app with install:device (scripts/install-device.mjs)
 * Learned from: 2026-12-07, pairing the apps of two listed Windows playtest PCs; 2026-12-09, the move to app links only
 * Applies to: Add a machine, Devices, POST /api/devices/pairing, POST /api/pair
 * Agents are told: DEVICES_PAIR_FOR_MACHINE_TEXT.
 */
export const DEVICES_PAIR_FOR_MACHINE = true;

/**
 * What the hub's window is told when a code is asked for a machine it can't be made for (DEVICES_PAIR_FOR_MACHINE); {machine} is its name.
 * Why: One line that says what to pick instead.
 */
export const DEVICES_PAIR_FOR_MACHINE_TEXT = "A code can be made only for a machine reached through its app, and '{machine}' isn't one. Pick New machine.";

/**
 * What the joining app is told when it is not the kind of machine the code was made for (DEVICES_PAIR_FOR_MACHINE); {machine}, {expected} and {actual} are filled in.
 * Why: A Mac's app must never join a Windows PC's entry (or the other way round); one line says to make the code for the right machine.
 */
export const DEVICES_PAIR_FOR_MACHINE_OS_TEXT = "This code is for '{machine}', a {expected}, and this is a {actual}. Make a new code for this machine.";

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
 * Every permission the hub gives a paired device, one switch each on that machine's Settings page (src/rules/catalog/devices.js):
 * everything the hub's dashboard does is behind one of these, or open to every device.
 *
 * Why: What a device may do is the hub's to hand out, device by device, never a fixed "only the hub" in the code. Each is off until the hub turns it on, and each refusal names the switch.
 * v2: lib/request-guard.js:27-42, 88-90 (HUB_ONLY: a fixed list no setting could open)
 * Learned from: the user, 2026-12-26: "make a change so the hub can delegate all permissions to different devices, stop hiding permissions in code to hub only"
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Devices, Settings, every /api route, the Rojo plugin's routes
 */
export const DEVICES_PERMISSIONS = Object.freeze([
  'devices.canApprove',
  'devices.canReviewDeclined',
  'devices.canControlStudios',
  'devices.canPublish',
  'devices.canManageRojo',
  'devices.canManageKeys',
  'devices.canRunBlender',
  'devices.canChangeOtherModes',
  'devices.canChangeSettings',
  'devices.canManageMachines',
  'devices.canWriteOtherFiles',
]);

/**
 * What one machine's agents may read on another (devices.files.*): which pairs are off, and what stays closed or is let through.
 *
 * Why: Each of these decides what leaves a PC, so only the hub changes them, as with the permissions (DEVICES_PERMISSIONS_FROM_HUB). Unpairing
 * leaves them as they are: an empty list allows more, not less.
 * v2: none: new in v3
 * Learned from: the user, 2027-01-01: reading needs no permission, and only the hub decides
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Settings, POST /api/settings, POST /api/settings/revert, share.*
 */
export const DEVICES_FILE_SETTINGS = Object.freeze(['devices.files.noReading', 'devices.files.readAnyway', 'devices.files.closedFolders', 'devices.files.closedNames']);

/** The settings only the hub changes, whatever a device was given. Applies to: Settings, POST /api/settings, POST /api/settings/revert */
export const DEVICES_HUB_ONLY_SETTINGS = Object.freeze([...DEVICES_PERMISSIONS, ...DEVICES_FILE_SETTINGS]);

/**
 * The permissions themselves (DEVICES_PERMISSIONS) are given and taken away by the hub alone, whatever a device was given.
 *
 * Why: A device that could turn on its own switches, or pair as a machine that has more, would have every permission the moment it had one.
 * v2: none: new in v3
 * Learned from: the user, 2026-12-24: "gateway should be the only one to allow turning permissions"
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Settings, POST /api/settings, POST /api/settings/revert, pairing
 * Agents are told: DEVICES_PERMISSIONS_FROM_HUB_TEXT.
 */
export const DEVICES_PERMISSIONS_FROM_HUB = true;

/**
 * What a device is told when DEVICES_PERMISSIONS_FROM_HUB acts.
 */
export const DEVICES_PERMISSIONS_FROM_HUB_TEXT = 'Only the hub gives permissions to devices.';

/**
 * The settings a paired device's own dashboard may change, for its own machine only.
 *
 * Why: Whoever is at a machine decides its Mode (machines.mode: Off, Developer, Playtests or Both), whether agents may open places there (studio.launch.agentsMayOpen) and how many test copies
 * it runs at once, and whether agents may open Blender there (blender.allowed) and how many slots it takes, and whether an
 * agent the user gave access may look into and fix that machine (machines.agentsMayFix). They can
 * stop its playtests, or lower its copies, without going to the hub. They also pick which
 * notifications its app shows them (app.notify.*). Every other setting, and these settings
 * for any other machine, needs devices.canChangeSettings. These need no permission at all.
 * Another device's Mode is DEVICES_OTHER_MACHINE_SETTINGS.
 * v2: none: new in v3
 * Learned from: the user, 2026-12-18: "devices should be able to turn off their playtests / change their own max playtests";
 * 2026-12-19 the Mode replaced Playtests here; 2026-12-24: "also add notification setting for all devices please"; 2026-12-29: "a setting on each device saying can open Blender"
 * Applies to: Settings, Devices, POST /api/settings, POST /api/settings/revert
 */
export const DEVICES_OWN_MACHINE_SETTINGS = Object.freeze([
  'machines.mode',
  'studio.launch.agentsMayOpen',
  'testCopies.maxPerMachine',
  'blender.allowed',
  'blender.slots',
  'blender.cpuPercent',
  'machines.agentsMayFix',
  'app.notify.approval',
  'app.notify.signIn',
  'app.notify.updating',
  'app.notify.failure',
  'app.notify.overload',
]);

/**
 * The settings a paired device's dashboard may change for other devices, each with the per-machine permission it needs:
 * the setting, then the switch the hub gives or takes away. Never the hub's own value, and never a permission itself, so
 * only the hub turns one on or off.
 *
 * Why: every device changes its own Mode (DEVICES_OWN_MACHINE_SETTINGS); changing another device's is for the ones the
 * hub trusts with it.
 * v2: none: new in v3
 * Learned from: the user, 2026-12-24: "make it a permission switch for the gateway to give out. gateway should be the only
 * one to allow turning permissions", then "the permission should be can change other devices mode"
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Settings, Devices, POST /api/settings, POST /api/settings/revert
 */
export const DEVICES_OTHER_MACHINE_SETTINGS = Object.freeze({
  'machines.mode': 'devices.canChangeOtherModes',
});

/**
 * The tools that need one of a paired device's permissions when an agent on that device calls them: the tool, then the
 * switch. What a call is about can make it free (src/core/deviceSwitches.js): reading, a dry run, the device's own
 * windows, and windows the gateway opened. The Blender tools ask for devices.canRunBlender themselves.
 *
 * Why: an agent there could do what the device's own dashboard may not. The same switch decides for both, so turning one
 * off means it. A tool that is not here does nothing the dashboard keeps behind a switch.
 * v2: none: new in v3
 * Learned from: the user, 2026-12-31: every PC is a full gateway for its own agents, and no PC can widen its own permissions
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: every call from an agent on a paired device
 */
export const DEVICES_TOOL_PERMISSIONS = Object.freeze({
  settings_update: 'devices.canChangeSettings',
  settings_revert: 'devices.canChangeSettings',
  machine_rename: 'devices.canManageMachines',
  gateway_setup: 'devices.canManageMachines',
  gateway_restart: 'devices.canManageMachines',
  set_key: 'devices.canManageKeys',
  rojo_project: 'devices.canManageRojo',
  rojo_connect: 'devices.canManageRojo',
  close_studio: 'devices.canControlStudios',
  close_place: 'devices.canControlStudios',
  save_place: 'devices.canControlStudios',
});

/**
 * The permissions unpairing takes back: each returns to its default, off, so a device paired again starts without them.
 *
 * Why: Whoever pairs that machine next gets only what the hub gives it then.
 * v2: lib/devices.js:615-626 (unpair: tokens = [], canApprove off)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Devices, Settings
 */
export const DEVICES_UNPAIR_RESETS_PERMISSIONS = DEVICES_PERMISSIONS;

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
 * Why: This PC is the hub, so a dashboard token of it opens no link. Every other machine is reached through its app (MACHINES_APP_LINK_ONLY).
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
 * Why: v2's wording ("has no client connected") did not say what to do; it now names the app and where to look.
 * v2: lib/devices.js:358-360
 * Learned from: the user, 2026-12-07 ("Can you find all these types of weird bugs please and figure it all out")
 * Applies to: list_devices, machine_screenshot
 */
export const DEVICES_NO_APP_CONNECTED_TEXT = "'{machine}' has no Roblox Agent Gateway app connected (list_devices says why).";

/**
 * list_devices: one short `note` on a machine whose Studio link is not up ({studio} is its Studio link: 'connecting',
 * 'down', 'off'), or whose app waits to update (DEVICES_UPDATES_WAIT_FOR_TESTS). No note otherwise, or on the hub.
 *
 * Why: list_devices once said a machine was "not_installed" while gateway_status listed it connected. Each machine
 * carries `studio` (its Studio link, what agents use) beside `state` (its app's link), the top-level `connected`
 * counts machines whose Studio is reachable, `appsConnected` counts apps, and `state` 'not_installed' is 'not_paired'.
 * Learned from: the user, 2026-12-07 ("Can you find all these types of weird bugs please and figure it all out")
 * Applies to: list_devices, GET /api/devices
 */
export const DEVICES_LIST_STATE_NOTES = Object.freeze({
  studioDown: "Its Studio link is {studio}: agents can't use its Studios until it is back (gateway_status says why).",
  updateWaiting: 'Its app updates to {version} when the playtests there end; new test copies go to other machines until then.',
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
 *   Everything else on the link (agents' calls, pings) waits behind these bytes, so they stay few: at 4 MB, a sync over a slow internet route held up a machine's pings past HEALTH_PING_TIMEOUT_MS, and the gateway restarted its Studio MCP server and lost every run there (9 times on 2026-12-28 and 29). Under a second at 5 Mbit/s.
 * v2: none: new in v3 (v2 forwarded these ports over SSH only)
 * Applies to: rojo_connect, copy_instance, paste_instance, insert_instance
 */
export const DEVICES_TUNNEL_HIGH_WATER_BYTES = 512 * 1024;

/**
 * How often (ms) a tunnelled connection paused for DEVICES_TUNNEL_HIGH_WATER_BYTES looks again whether the link's send buffer drained.
 *
 * Why: The ws library has no drain event for its send buffer, so a paused connection checks; short enough that a drained link loses no noticeable time, long enough to cost nothing while it waits.
 * v2: none: new in v3
 * Applies to: rojo_connect, copy_instance, paste_instance, insert_instance
 */
export const DEVICES_TUNNEL_DRAIN_CHECK_MS = 5;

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
 * Why: A self-signed Mac app has no Apple Team ID, so the login keychain trusts each build rather than the signer, and every update asked for keychain access again (and the app waits on the dialog). The pairing only lets this Mac connect to the hub as itself; the hub's secrets (Open Cloud keys, the cookie) stay in the keychain. A pairing still sealed in the keychain is never read (no prompt): such a Mac pairs again with a code made for it (DEVICES_PAIR_FOR_MACHINE).
 * v2: client/rag-client.mjs:22-36 (~/.rag/client.json, mode 0600)
 * Applies to: Devices
 * Learned from: the user, 2026-12-05 (keychain prompts on every Mac update; the Mac-permissions worker's finding)
 */
export const DEVICES_MAC_PAIRING_IN_FILE = true;

/** The Mac's pairing file in the app's data folder (DEVICES_MAC_PAIRING_IN_FILE), mode 0600. */
export const DEVICES_MAC_PAIRING_FILE = 'pairing.json';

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
 * Why: A device on Tailscale moves back to the LAN when it gets home (each probe allows 3 s). Moving drops the link, so
 * the app moves only while nothing runs over it: else as soon as the last call, request or tunnelled connection on it ends.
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
 * A device downloads and unpacks an update at once, and installs it when nothing is being tested on it. The hub says
 * when: it knows the playtest turns held there, the run_playtest copies, the copies being made and Studios opening, and
 * the calls running in a test copy. Until then new test copies and run_playtest shares go to other machines. There is
 * no time limit, and the person at the device can install at once from the tray.
 *
 * An open test copy nobody plays or calls does not count: its Studio is not the app's and stays open through the
 * update, and the gateway keeps it (TEST_COPIES_KEEP_RUNNING_UNLISTED). A device installs without waiting when the hub
 * can't answer: it refuses the app, no route to it answers, or it is too old to know this.
 *
 * Why: a device restarted as soon as an update was ready, and cut whatever was being tested there.
 * v2: none
 * Applies to: Updates, open_test_copy, run_playtest, wait_for_playtest, list_devices, Devices
 * Agents are told: DEVICES_UPDATES_WAIT_FOR_TESTS_TEXT.
 */
export const DEVICES_UPDATES_WAIT_FOR_TESTS = true;

/**
 * What DEVICES_UPDATES_WAIT_FOR_TESTS tells agents; {placeholders} are filled in at runtime.
 */
export const DEVICES_UPDATES_WAIT_FOR_TESTS_TEXT = "'{machine}' is about to update its app to {version}: it installs when the playtests there end, and test copies go to other machines until it is back";

/**
 * Devices' grey line on a machine whose app waits to update (DEVICES_UPDATES_WAIT_FOR_TESTS). Nothing for the user to do.
 *
 * Why: the user wants grey when nothing needs them, and short captions.
 * Applies to: Devices (machine card and panel)
 */
export const DEVICES_UPDATES_WAIT_CARD = 'Updates after playtests';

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
 * An update is not installed where the app can't be replaced: a Mac app macOS runs from a read-only copy (App
 * Translocation: opened where it was unzipped, still quarantined), or a folder this user can't write. The app says so
 * once (its log and the hub's Activity, app-error), and a swap that failed since the last start is told once too.
 *
 * Why: GUALA ran the app from where its zip was unzipped; a minute after each start (DEVICES_UPDATES_FIRST_CHECK_MS)
 * the updater quit the app to install, the swap failed, the old app opened again, and its link to the hub dropped
 * every 61 s, with nothing about it on the hub.
 * Learned from: 2026-12-12 21:24-21:50Z, GUALA
 * Applies to: Updates, Devices
 */
export const DEVICES_UPDATES_SKIP_UNREPLACEABLE = true;

/**
 * Roll back a failed Windows update.
 *
 * Why: the files an update replaces or removes are copied to updates/previous in the data folder first, and put back
 *   when the copy fails, so a half-copied app never stays. One version is kept, until the next update. Only the app's
 *   own files are copied or put back: the uninstaller and a person's files in the folder are never touched.
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * v2: electron/updater.cjs:89-97 (none: the new files went over the old ones)
 * Applies to: Updates
 * Was the fixed rule devices.updates.windowsRollback.
 */
export const DEVICES_UPDATES_WINDOWS_ROLLBACK = true;

/**
 * An update also failed when the new app ended before it was ready: the old one is put back and opens again. Its run
 * record says so (APP_RUN_RECORD: ready, or stopped because someone asked), and there is no time limit: a new app that
 * is slow but still running is left alone. A version that failed is not installed again by itself: the app tells the
 * hub once and waits for a different version (the tray can still install it).
 *
 * Why: a new version that ends as it starts left the machine without an app until someone came to it.
 * v2: none
 * Applies to: Updates (Windows with DEVICES_UPDATES_WINDOWS_ROLLBACK, a Mac with DEVICES_UPDATES_MAC_ROLLBACK)
 */
export const DEVICES_UPDATES_ROLLBACK_UNTIL_READY = true;

/**
 * Time limit for unpacking a downloaded update, and for handing the swap to its script (ms).
 *
 * Why: tar or ditto unpack the app in seconds; a stuck one ends the update attempt, and the next check tries again.
 * v2: electron/updater.cjs:24-29 (execFile timeout 5 * 60 * 1000)
 * Applies to: Updates
 */
export const DEVICES_UPDATES_UNPACK_TIMEOUT_MS = 300_000;

/**
 * How long the old app gets to exit once an update is ready, before the update ends it (ms).
 *
 * Why: the app quits in about 3 s. One that hung after its last log line kept its update waiting with no end, and its
 *   machine offline, until someone ended it by hand. Only the app and its own helper processes are ended, never a Studio.
 * Learned from: 2026-12-26, a Windows laptop was offline for 8 minutes in the 3.0.227 update.
 * v2: none (electron/updater.cjs waited with no limit)
 * Applies to: Updates
 */
export const DEVICES_UPDATES_QUIT_WAIT_MS = 60_000;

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
 * Why: One line. A call waits for the link until NETWORK_DOORWAY_HOLD_MS after it dropped, so one through a hub restart goes on. On a
 * device offline for longer, not paired or refused by the hub it fails at once, instead of waiting for a link that is not there.
 */
export const DEVICES_AGENT_MCP_LINK_DOWN_TEXT = "This machine's link to the hub is down ({reason}). Agent calls work again when it reconnects.";

/**
 * What an agent on a paired device is told when the link drops after its call went to the hub; {reason} says why.
 * Why: The hub may have run the call and only its answer was lost, so the app never sends it again by itself, and the agent must check first.
 */
export const DEVICES_AGENT_MCP_LINK_CUT_TEXT = "This machine's link to the hub dropped after this call was sent ({reason}), so its answer is lost. It may have run, so it was not sent again: check what it did before you repeat it.";

/**
 * How long the app's better-route check waits for each route ahead of the one in use (ms).
 *
 * Why: A route that has not answered in 3 s is not better; DEVICES_CLIENT_BETTER_ROUTE_CHECK_MS says how often it looks.
 * v2: client/rag-client.mjs:174 (answers(): AbortSignal.timeout(3000))
 * Applies to: Devices
 */
export const DEVICES_CLIENT_BETTER_ROUTE_PROBE_MS = 3000;

/**
 * A paired machine that let a request time out (deviceLink's own timeout) is passed over for test copies until it answers
 * a request again: every pick (open_test_copy and run_playtest's turn) goes to the other machines meanwhile. Any answer
 * counts, a late one too. As nothing may ask a machine that is passed over, the link's own heartbeat asks it
 * DEVICES_UNANSWERED_RECHECK_METHOD, one at a time, until it answers. A run already given that machine goes back in line
 * for another one (PLAYTESTS_SCRIPTED_MACHINE_FAULT_PATTERN matches the timeout).
 *
 * Why: 2026-12-12 ~18:20Z: DE (connected, flaky) did not answer host.listStudioProcesses within 30 s and run_4502bc14
 *   failed untested; run_9d1a55c1 was picked onto it and failed in host.writePlaceChunk.
 * Applies to: open_test_copy, run_playtest
 * Agents are told: DEVICES_UNANSWERED_SKIPS_PLAYTESTS_TEXT.
 */
export const DEVICES_UNANSWERED_SKIPS_PLAYTESTS = true;

/**
 * What the heartbeat asks a machine that let a request time out (DEVICES_UNANSWERED_SKIPS_PLAYTESTS): its Studio processes.
 *
 * Why: It only reads, and it reaches as far into the machine as a test copy's first step does. A heartbeat's pong, or an
 * MCP message, only shows that the app's link is up, which it also was while the machine left requests unanswered.
 */
export const DEVICES_UNANSWERED_RECHECK_METHOD = 'host.listStudioProcesses';

/**
 * What DEVICES_UNANSWERED_SKIPS_PLAYTESTS tells agents; {placeholders} are filled in at runtime.
 */
export const DEVICES_UNANSWERED_SKIPS_PLAYTESTS_TEXT = "'{machine}' did not answer {method} the last time the gateway asked: test copies go to other machines until it answers again";

// ------------------------------------------------- files of this machine's own agents (devices/filesHost.js)

/**
 * The folder in a paired app's data folder that results of its agents' calls are saved in: pictures, clips, reports.
 *
 * Why: An agent on that machine can open them there. It is the one part of the app's data folder that files.* reads and writes.
 * Applies to: files.*
 */
export const DEVICES_FILES_RESULTS_FOLDER = 'results';

/**
 * How long (ms) the app works on one files.* request before it answers "still waiting"; the hub then asks again.
 *
 * Why: On a Mac the first look into Documents, Desktop or Downloads waits until a person clicks Allow. A request the link
 * gets no answer to (DEVICES_REQUEST_TIMEOUT_MS) also marks the machine as not answering, which keeps test copies off it.
 * Applies to: files.*
 */
export const DEVICES_FILES_ANSWER_HOLD_MS = 5000;

/**
 * How long (ms) a thread that reads files for files.* stays ready without work.
 *
 * Why: A file crosses in many pieces, and starting a thread for each one would slow it down. After that its memory is free.
 * Applies to: files.*
 */
export const DEVICES_FILES_WORKER_IDLE_MS = 10_000;

/**
 * What an agent is told while a Mac waits for a person to allow a folder.
 *
 * Why: Only the person at that Mac can go on, and nothing else says so.
 * Applies to: files.*
 */
export const DEVICES_FILES_MAC_WAITS_TEXT = 'This Mac may be asking on its screen whether Roblox Agent Gateway may open that folder. Someone there has to click Allow.';

/**
 * What an agent is told about a path that no call it is making names.
 *
 * Why: The app opens a file only for a call of its own agents that names it, or a folder above it, and only while that call runs.
 * Applies to: files.*
 */
export const DEVICES_FILES_NOT_NAMED_TEXT = "'{path}' is not in what a running call on this PC names, so the app does not open it.";

/**
 * What an agent is told about a path in the app's own data folder.
 *
 * Why: This machine's pairing is kept there.
 * Applies to: files.*
 */
export const DEVICES_FILES_OWN_DATA_TEXT = "'{path}' is in the gateway app's own data folder, which it never opens for a call.";

/**
 * What an agent is told about a path on another computer (\\server\share, or a drive letter that stands for one).
 *
 * Why: Opening one signs in to that computer with this person's account, and can hang for a long time when it is away.
 * Applies to: files.*
 */
export const DEVICES_FILES_NETWORK_TEXT = "'{path}' is on another computer. Copy it to a disk of this PC first.";

// ------------------------------------------------- files for agents on other PCs (devices/closedPlaces.js, shareHost.js)

/**
 * What a home folder holds that is programs' own data, by system. Whatever starts with a dot there counts too.
 *
 * Why: Browsers, Claude, Codex, gh and git keep their sign-ins there. Naming the places instead of the programs needs no list that gets old.
 * Learned from: the user, 2027-01-01: reading between PCs needs no permission, so sign-ins have to stay home by themselves
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: share.*, files on the hub's disk for agents on other PCs, save_image on another PC
 */
export const DEVICES_SHARE_HOME_DATA = Object.freeze({ win32: Object.freeze(['AppData']), darwin: Object.freeze(['Library']) });

/**
 * The system's own folders, by system; %Name is what that variable of the system says.
 *
 * Why: Services keep their keys there.
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: as DEVICES_SHARE_HOME_DATA
 */
export const DEVICES_SHARE_SYSTEM_FOLDERS = Object.freeze({
  win32: Object.freeze(['%ProgramData', '%SystemRoot']),
  darwin: Object.freeze(['/Library', '/System', '/.vol', '/private', '/usr', '/bin', '/sbin', '/opt', '/cores', '/dev']),
  other: Object.freeze(['/etc', '/var', '/usr', '/bin', '/sbin', '/opt', '/root', '/proc', '/sys', '/dev', '/run', '/boot']),
});

/**
 * Folders that are closed to other PCs wherever they are.
 *
 * Why: A backup of a home folder has the same sign-ins in it, and a checkout's .git may hold the address and token it is fetched with.
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: as DEVICES_SHARE_HOME_DATA, and the code an app takes for an agent on another PC
 */
export const DEVICES_SHARE_CLOSED_FOLDER_NAMES = Object.freeze(['.git', '.ssh', '.aws', '.azure', '.gnupg', '.kube', '.docker']);

/**
 * Names of files that are closed to other PCs wherever they are; * is anything.
 *
 * Why: These are the names tools give to files with keys, tokens and cookies. devices.files.closedNames adds to them.
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: as DEVICES_SHARE_CLOSED_FOLDER_NAMES
 */
export const DEVICES_SHARE_CLOSED_NAMES = Object.freeze([
  '.env', '.env.*', '*.env', 'id_rsa*', 'id_dsa*', 'id_ecdsa*', 'id_ed25519*', '*.pem', '*.key', '*.ppk', '*.pfx', '*.p12', '*.jks', '*.keystore', '*.kdbx',
  '.netrc', '_netrc', '.npmrc', '.pypirc', '.pgpass', '.htpasswd', '.git-credentials', 'credentials*', '.credentials*', 'client_secret*', 'auth.json', 'cookies', 'cookies.*', 'cookies*.txt', 'cookies-journal', 'login data*', 'secrets.*',
]);

/**
 * Ends of names that DEVICES_SHARE_CLOSED_NAMES does not count for.
 *
 * Why: A game's Credentials.lua is a script, cookies.png is a picture of cookies, and Secrets.model.json is one of Rojo's files.
 * Applies to: DEVICES_SHARE_CLOSED_NAMES
 */
export const DEVICES_SHARE_ORDINARY_EXTENSIONS = Object.freeze([
  '.lua', '.luau', '.rbxl', '.rbxlx', '.rbxm', '.rbxmx', '.blend', '.fbx', '.gltf', '.glb', '.obj', '.png', '.jpg', '.jpeg', '.bmp', '.tga', '.mp3', '.ogg', '.wav', '.flac',
  '.meta.json', '.model.json', '.project.json',
]);

/**
 * The forms of keys and tokens a file is looked through for, as regular expressions.
 *
 * Why: A sign-in in a file with an ordinary name. Each has a beginning nothing else has, or stands behind the word token.
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: share.open, files on the hub's disk for agents on other PCs
 */
export const DEVICES_SHARE_SIGN_IN_FORMS = Object.freeze([
  '-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY', 'PuTTY-User-Key-File-',
  '_\\|WARNING:-DO-NOT-SHARE', // the Roblox cookie
  '(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{36}', 'github_pat_[A-Za-z0-9_]{40}', 'glpat-[A-Za-z0-9_-]{20}',
  '(?<![A-Za-z0-9])sk-ant-[A-Za-z0-9_-]{20}', '(?<![A-Za-z0-9-])sk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_-]{32}|[A-Za-z0-9]{32})',
  '(?<![A-Za-z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])', '[Aa][Ww][Ss]_[Ss][Ee][Cc][Rr][Ee][Tt]_[Aa][Cc][Cc][Ee][Ss][Ss]_[Kk][Ee][Yy]["\']?\\s{0,8}[:=]\\s{0,8}["\']?[A-Za-z0-9/+]{40}',
  '(?<![A-Za-z0-9])xox[abeprs]-[A-Za-z0-9-]{20}', '(?<![A-Za-z0-9])AIza[A-Za-z0-9_-]{35}', '(?<![A-Za-z0-9])hf_[A-Za-z0-9]{30}', '(?<![A-Za-z0-9])npm_[A-Za-z0-9]{36}', 'tskey-[a-z]{2,12}-[A-Za-z0-9-]{16}',
  'discord(?:app)?\\.com/api/webhooks/[0-9]{10,24}/[A-Za-z0-9_-]{40}',
  '(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{16,2000}\\.eyJ[A-Za-z0-9_-]{16}', // a signed session
  '(?:[Rr]efresh|[Aa]ccess|[Ii]d|[Aa]uth|[Ss]ession|[Bb]earer)[_-]?[Tt]oken["\']?\\s{0,8}[:=]\\s{0,8}["\'][^"\'\\s]{20}',
]);

/**
 * Files that are not looked through (DEVICES_SHARE_SIGN_IN_FORMS).
 *
 * Why: A place or model file is a game's code: a made-up token in one of its tests would close the whole game.
 * Applies to: share.open
 */
export const DEVICES_SHARE_NOT_LOOKED_THROUGH = Object.freeze(['.rbxl', '.rbxlx', '.rbxm', '.rbxmx']);

/** What an agent is told about a file that no other PC may have. Applies to: share.*, gateway tools with a path on another PC */
export const DEVICES_SHARE_REFUSED_TEXT = "'{path}' can't be used from another PC: {why}";

/** The reason in DEVICES_SHARE_REFUSED_TEXT. It never says what was found. Applies to: DEVICES_SHARE_REFUSED_TEXT */
export const DEVICES_SHARE_WHY_TEXT = Object.freeze({
  data: "it is in the gateway's own data folder there, which is never opened for another PC.",
  folder: 'the user closed that folder to other PCs.',
  name: 'files of that name hold sign-ins. Leave it there, and tell the user if the task needs it.',
  place: 'programs keep their own data and sign-ins in that folder. If the task needs it, ask the user to add its folder to "Folders other PCs may read anyway" for that PC in Settings on the hub.',
  content: 'it has a sign-in in it. Leave it there, and tell the user if the task needs it.',
});

/** What an agent is told when the file is of another kind than its tool takes. Applies to: share.open */
export const DEVICES_SHARE_KIND_TEXT = "'{path}' is not a file that can be used for this. It takes: {kinds}.";

/** What the hub is told by an app that has not heard yet whose agents may read there. Applies to: share.* */
export const DEVICES_SHARE_NO_LIST_TEXT = 'This PC has not heard from the hub yet which PCs may read its files. Try again.';

/** What an agent is told when the user turned reading off for its PC and the one that has the file. Applies to: share.* */
export const DEVICES_SHARE_OFF_TEXT = "Agents on '{from}' may not read files on this PC: the user turned that off on the hub.";

/** What an agent is told about a folder it named that has a closed file in it. Applies to: gateway tools with a folder on another PC */
export const DEVICES_SHARE_IN_FOLDER_TEXT = "'{name}' in '{path}' on '{machine}' can't be used from another PC: files of that name or in that place hold sign-ins. Name the files you need instead of the whole folder.";

/**
 * The kinds of file an argument of a gateway tool takes, where the tool takes only some: nothing else is opened for it on another PC.
 *
 * Why: A path to a place file can't be used to read something else. The upload tools' own kinds are their limits (uploads.js).
 * Applies to: gateway tools with a path on another PC
 */
export const DEVICES_SHARE_KINDS = Object.freeze({
  place_file: Object.freeze(['.rbxl', '.rbxlx']),
  blend_file: Object.freeze(['.blend', '.blend1']),
});

// ------------------------------------------------- a run's code on a paired PC (devices/codeHost.js, scripted/codeThere.js)

/**
 * The hub's settings that count while a paired PC's app freezes a run's code; the hub sends their values with each request.
 *
 * Why: The code is frozen on that PC, and the settings are the hub's. Without them its app would go by their defaults.
 * Applies to: code.start
 */
export const DEVICES_CODE_RULES = Object.freeze(['playtests.scripted.settleSeconds', 'playtests.scripted.exportsMaxMb', 'playtests.scripted.baseBranch', 'transfer.insert.allowedFolders']);

/**
 * Requests for a run's files on their way at once.
 *
 * Why: Each holds up to DEVICES_LINK_CHUNK_BYTES in memory on both PCs, and one at a time leaves a far link waiting between them.
 * Applies to: code.read
 */
export const DEVICES_CODE_READS_AT_ONCE = 4;

/** What a run says when the app on the PC its code is on is from before code.*. Applies to: run_playtest, open_test_copy, sync_test_copy */
export const DEVICES_CODE_APP_TOO_OLD_TEXT = "nothing was tested: the code is on '{machine}', and the Roblox Agent Gateway app there is too old to hand it over. Update the app on that PC.";

/**
 * What a run says when its code leads to a folder that is neither the project's nor one of its linked repos.
 *
 * Why: The app on a paired PC hands over only the project a call names, and a branch may come from any PC. The hub's own projects
 * are read as its live Rojo servers read them.
 * Applies to: code.start
 */
export const DEVICES_CODE_OUTSIDE_TEXT = "'{path}' is outside the project's folder. An app hands over only that folder and the git checkouts it leads to on its own PC.";

/**
 * The form of what code.* carries between the hub and a paired PC's app. Counted up whenever either end asks for or answers
 * something new that a run would go wrong without.
 *
 * Why: The hub and its apps update at different times, and a run tests the wrong thing when one end leaves out what it does not
 * know. Both ends also refuse a name they do not know, so a forgotten count stops a run instead.
 * Applies to: code.start
 */
export const DEVICES_CODE_FORMAT = 2;

/** What a run says when the app its code is on is newer than the hub. Applies to: run_playtest, open_test_copy, sync_test_copy */
export const DEVICES_CODE_HUB_TOO_OLD_TEXT = "nothing was tested: the code is on '{machine}', and the Roblox Agent Gateway app there is newer than the one on the hub. Update the hub.";

/**
 * What a run says that waited for its code on a paired PC when the gateway restarted.
 *
 * Why: An app opens a source_dir or staged_dir only while the call that names it runs, and a restart ends every call. The project
 * folder's own code would be other code than the run was asked to test.
 * Applies to: run_playtest
 */
export const DEVICES_CODE_RESTARTED_TEXT = "nothing was tested: the gateway restarted before it had the code of '{folder}' from '{machine}', and the app there opens that folder only while the call that names it runs. Run it again.";

/** What a run says when a paired PC's code did not come. Applies to: run_playtest, open_test_copy, sync_test_copy */
export const DEVICES_CODE_FAILED_TEXT = "nothing was tested: the code on '{machine}' could not be taken: {why}";

/**
 * What an agent is told when a folder and the project it is for are on two PCs the gateway cannot put together.
 *
 * Why: A project on a paired PC is read there by its own app, which opens nothing on another PC. Folders from PC to PC come with the last
 * step of docs/EVERY-PC.md.
 * Applies to: run_playtest (source_dir, staged_dir)
 */
export const DEVICES_CODE_TWO_PCS_TEXT = "{argument} '{path}' is on '{machine}', and {project} is a project on '{host}'. Name a project of '{machine}', or one of the hub's.";

// ------------------------------------------------- whose disk a path is on (core/callerFiles.js)

/**
 * The gateway tools' arguments that are paths to copy, per tool: an agent on a paired PC names its own file, and the hub works
 * on a copy of it. 'list[]' is each entry that is text, 'list[].key' that key of each entry.
 *
 * Why: One list says what a path in a call means, so no tool can forget it. insert_instance, search_place_file and save_image
 * read and write on the caller's PC themselves, and run_playtest and rojo_project use its folders where they are: they are not listed.
 * Applies to: every tool named
 */
export const DEVICES_FILES_ARGUMENTS = Object.freeze({
  upload_images: { copied: ['images[]', 'images[].file', 'folder'] },
  upload_audios: { copied: ['audios[]', 'audios[].file', 'folder'] },
  upload_models: { copied: ['models[]', 'models[].file', 'folder'] },
  upload_meshes: { copied: ['meshes[]', 'meshes[].file', 'folder'] },
  upload_game_passes: { copied: ['game_passes[].icon'] },
  upload_products: { copied: ['products[].icon'] },
  upload_badges: { copied: ['badges[].icon'] },
  update_game_passes: { copied: ['game_passes[].icon'] },
  update_products: { copied: ['products[].icon'] },
  open_test_copy: { copied: ['place_file'] },
  run_blender: { copied: ['script_file', 'blend_file', 'files[]'] },
  open_blender: { copied: ['blend_file', 'files[]'] },
  use_blender: { copied: ['files[]'] },
  run_playtest: { copied: ['place_file'] },
});

/**
 * The hub's folder for copies of files that agents on paired PCs name, one folder per machine and call.
 *
 * Why: The tools work on files on the hub's disk. A copy goes as soon as the call, and what the call started, no longer needs it.
 * Applies to: DEVICES_FILES_ARGUMENTS
 */
export const DEVICES_FILES_COPIES_FOLDER = 'from-machines';

/**
 * How often (ms) the hub looks for copies nothing needs any more, and has every paired PC delete results past their keeping time.
 *
 * Why: The same pace as the sweeps of the hub's own results. The keeping times are the settings for the hub's results.
 * Applies to: DEVICES_FILES_COPIES_FOLDER, files.tidy
 */
export const DEVICES_FILES_SWEEP_MS = 3_600_000;

/**
 * What an agent is told after "there is no such file", or a path that is none on its PC.
 *
 * Why: A path that used to mean the hub's disk must not fail without a word on whose disk was looked at.
 * Applies to: every path an agent on a paired PC gives
 */
export const DEVICES_FILES_WHOSE_TEXT = "A path means '{machine}', the PC this agent runs on. A file on the hub is '{hub}:' and its path there.";

/**
 * What an agent is told when a path names a third PC.
 *
 * Why: Files from PC to PC come with the last step of docs/EVERY-PC.md.
 * Applies to: every path
 */
export const DEVICES_FILES_OTHER_PC_TEXT = "'{path}' is on '{machine}', and files there can't be used from '{here}' yet.";

/**
 * What an agent is told when the app on its PC is from before files.*.
 *
 * Why: Its path is on that PC, which the hub cannot read then. Reading the hub's disk instead would be another file.
 * Applies to: every path an agent on a paired PC gives
 */
export const DEVICES_FILES_APP_TOO_OLD_TEXT = "'{path}' is on '{machine}', the PC this agent runs on, and the Roblox Agent Gateway app there is too old to read it. Update the app on that PC.";

/**
 * What a result says when its files could not be brought to the caller's PC.
 *
 * Why: The path in it is then one on the hub, which must not be taken for one on the caller's PC.
 * Applies to: every result with files, for an agent on a paired PC
 */
export const DEVICES_FILES_LEFT_ON_HUB_TEXT = "These files are on the hub, '{hub}', not on '{machine}': {why}";

// ---------------------------------------------------------------- people: who may do what (src/core/people.js)

/**
 * What a person may be given, one switch each, and the older per-machine permissions (DEVICES_PERMISSIONS) each one stands for.
 *
 * Why: Five things people understand, instead of ten switches on every PC. Everything that asks for an older permission
 * gets the answer of the person who uses that PC. devices.canRunBlender and devices.canWriteOtherFiles are in none: they say what a PC's agents may do on other PCs, and stay that PC's own.
 * v2: none: new in v3
 * Learned from: the user, 2027-01-01: "Permissions belong to people, not PCs ... about five per person: publish games, approve uploads, control Studios, fix PCs, change settings"
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Settings, every /api route that names a permission, agents on a paired PC
 */
export const PEOPLE_POWERS = Object.freeze({
  publish: Object.freeze({ title: 'Publish games', line: 'Update a live game on Roblox with the main PC’s key.', covers: Object.freeze(['devices.canPublish']) }),
  approve: Object.freeze({ title: 'Approve uploads', line: 'Say yes or no to every upload, declined ones too.', covers: Object.freeze(['devices.canApprove', 'devices.canReviewDeclined']) }),
  studios: Object.freeze({ title: 'Control Studios', line: 'Save, restart and close Studio on every PC, and manage the projects.', covers: Object.freeze(['devices.canControlStudios', 'devices.canManageRojo']) }),
  pcs: Object.freeze({ title: 'Fix PCs', line: 'Add, rename, update and remove PCs.', covers: Object.freeze(['devices.canManageMachines']) }),
  settings: Object.freeze({ title: 'Change settings', line: 'Every setting and key. Never these permissions.', covers: Object.freeze(['devices.canChangeSettings', 'devices.canChangeOtherModes', 'devices.canManageKeys']) }),
});

/**
 * What a bot may be given, under the same names as a person's, and the powers each one stands for (TOOLS_ACCESS_POWERS). A bot
 * given only some of them before keeps exactly those until its switch is changed.
 *
 * Why: a bot counts as a person. The other three do nothing for one: no bot approves uploads, and publishing a game and
 * controlling Studios go through the tools every agent has.
 * v2: none: new in v3
 * Learned from: the user, 2027-01-01: "A bot counts as a person: its own login, only ever its own, and everything it does is in the history under its name"
 * Safety rail: protects the user's machines and settings.
 * Applies to: Settings, agent_access
 */
export const PEOPLE_BOT_POWERS = Object.freeze({
  pcs: Object.freeze({ title: 'Fix PCs', line: 'Look into them, end what is stuck, restart them, and run any command there.', covers: Object.freeze(['look', 'fix', 'commands', 'restart']) }),
  settings: Object.freeze({ title: 'Change settings', line: 'Never uploads, the tools that are off, or these permissions.', covers: Object.freeze(['settings']) }),
});

/**
 * Where who may do what is kept: one value in the secret store.
 *
 * Why: what a person may do is not in a plain file, where an agent working on this PC could write itself more.
 * v2: none: new in v3
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Settings
 */
export const PEOPLE_SECRET_NAME = 'people.access';

/**
 * The header Tailscale's serve puts on a request with the login of the person whose PC sent it. Serve drops one a caller sends itself.
 *
 * Why: it is how the hub knows who uses a PC without asking that PC. Trusted only on a connection from this PC itself, where
 * serve comes in; on the local network anyone could write it.
 * v2: none: new in v3
 * Platform fact (Studio, Roblox or the OS).
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: the device port
 */
export const PEOPLE_LOGIN_HEADER = 'tailscale-user-login';

/**
 * The login Tailscale gives PCs that belong to nobody (tagged ones).
 *
 * Why: it is not a person, so it is not listed as one.
 * v2: none: new in v3
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Settings
 */
export const PEOPLE_NOBODY_LOGIN = 'tagged-devices';

/**
 * How long the list of people read from Tailscale is used before it is read again (ms).
 *
 * Why: someone just added shows up when the page is opened again, and an open page does not start Tailscale's command at every refresh.
 * v2: none: new in v3
 * Applies to: Settings
 */
export const PEOPLE_LIST_KEEP_MS = 10_000;

/**
 * Why something was refused when the person who uses the PC lacks a permission.
 */
export const PEOPLE_OFF_TEXT = "'{power}' is off for {name}, who uses '{device}'";

/**
 * What an agent or a dashboard is told after PEOPLE_OFF_TEXT.
 */
export const PEOPLE_REFUSED_TEXT = '. It is switched on under Settings, People, on the main PC.';
