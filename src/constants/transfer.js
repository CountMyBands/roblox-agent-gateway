// @ts-check
// Fixed values for transfer: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/transfer.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

// ---------------------------------------------------------------- the relay

/**
 * Relay needs its secret token.
 *
 * Why: Only Luau the gateway itself runs knows the token, sent in a header (never a URL) and compared in constant time.
 * v2: server.js:754 (24 random bytes), 3085-3091 (X-Transfer-Token)
 * Learned from: e95f30d
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.relay.requireToken.
 */
export const TRANSFER_RELAY_REQUIRE_TOKEN = true;

/**
 * Largest copy (MB).
 *
 * Why: Bounds what one copy may park on the hub.
 * v2: server.js:150 (TRANSFER_LIMIT)
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.relay.maxMB.
 */
export const TRANSFER_RELAY_MAX_MB = 256;

/**
 * Parked copies expire after (h).
 *
 * Why: Copies nobody pasted are deleted so the hub does not fill up with old models.
 * v2: server.js:149 (TRANSFER_TTL_MS); text at server.js:2627 is a literal "6 hours"
 * Applies to: copy_instance, paste_instance, insert_instance
 * Agents are told: TRANSFER_RELAY_TTL_HOURS_TEXT.
 * Was the fixed rule transfer.relay.ttlHours.
 */
export const TRANSFER_RELAY_TTL_HOURS = 6;

/**
 * What agents are told when TRANSFER_RELAY_TTL_HOURS acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule transfer.relay.ttlHours.
 */
export const TRANSFER_RELAY_TTL_HOURS_TEXT = 'Copies expire after {ttlHours} hours.';

/**
 * Delete expired copies every (ms).
 *
 * Why: How often expired parked copies are removed.
 * v2: server.js:223
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.relay.sweepMs.
 */
export const TRANSFER_RELAY_SWEEP_MS = 600_000;

/**
 * Copy name and source length.
 *
 * Why: Names stored with a parked copy are cut so listings stay small.
 * v2: server.js:237-238
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.relay.metadataMaxChars.
 */
export const TRANSFER_RELAY_METADATA_MAX_CHARS = 200;

/**
 * Copy key format.
 *
 * Why: Keys are random 16-character hex ids; anything else is refused before touching the disk.
 * v2: server.js:151 (TRANSFER_KEY)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.relay.keyPattern.
 */
export const TRANSFER_RELAY_KEY_PATTERN = '^[a-f0-9]{16}$';

/**
 * Allow fetch-and-delete.
 *
 * Why: A Studio may fetch a copy with ?consume=1 so it is deleted as soon as it is served.
 * v2: server.js:3107
 * Applies to: paste_instance
 * Was the fixed rule transfer.relay.consumeOnGet.
 */
export const TRANSFER_RELAY_CONSUME_ON_GET = true;

// ---------------------------------------------------------------- reaching it from other machines

/**
 * First retry of a dropped forward after (ms).
 *
 * Why: A dropped relay forward is retried quickly, then with growing gaps.
 * v2: lib/relay-forward.js:16
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.forward.retryMinMs.
 */
export const TRANSFER_FORWARD_RETRY_MIN_MS = 2000;

/**
 * Longest gap between forward retries (ms).
 *
 * Why: A machine that stays down is retried at most once a minute, forever.
 * v2: lib/relay-forward.js:17,79
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.forward.retryMaxMs.
 */
export const TRANSFER_FORWARD_RETRY_MAX_MS = 60_000;

/**
 * Which relay address to try first.
 *
 * Why: The forwarded 127.0.0.1 address needs no extra Studio permission, so it is tried before the tailnet address.
 * v2: server.js:1062-1067,1148-1167
 * Learned from: 42c7542
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.urlOrder.
 */
export const TRANSFER_URL_ORDER = 'forwardFirst';

/**
 * Tailscale command. null = none / off.
 *
 * Why: Empty looks in Program Files, /Applications and /usr(/local)/bin, then PATH.
 * v2: server.js:732-737
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.tailscale.binary.
 */
export const TRANSFER_TAILSCALE_BINARY = null;

/**
 * Tailscale command time limit (ms).
 *
 * Why: A hung Tailscale CLI must not hold the gateway start (unpublishing gets 10 s).
 * v2: server.js:738,1099
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.tailscale.timeoutMs.
 */
export const TRANSFER_TAILSCALE_TIMEOUT_MS = 20_000;

// ---------------------------------------------------------------- checking a Studio can use it

/**
 * Re-check relay reach every (ms).
 *
 * Why: Studios that fell back to the slow inline path are re-checked now and then to notice a fix.
 * v2: server.js:164 (RELAY_FRESH_MS)
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.check.recheckMs.
 */
export const TRANSFER_CHECK_RECHECK_MS = 600_000;

/**
 * Retry a check that could not run after (ms).
 *
 * Why: A check that failed to run at all is retried sooner than a normal re-check.
 * v2: server.js:165 (RELAY_RETRY_MS)
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.check.retryMs.
 */
export const TRANSFER_CHECK_RETRY_MS = 60_000;

/**
 * Never re-check a Studio that works.
 *
 * Why: Each check leaves an undo step in the user's place, so a working Studio is left alone until its place changes.
 * v2: server.js:1198-1205
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.check.keepWorking.
 */
export const TRANSFER_CHECK_KEEP_WORKING = true;

/**
 * Wait for a forward that is still starting.
 *
 * Why: Checking while the relay forward comes up would settle every Studio there on the slower address.
 * v2: server.js:1231-1233
 * Learned from: 42c7542
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.check.waitForForward.
 */
export const TRANSFER_CHECK_WAIT_FOR_FORWARD = true;

/**
 * Background checks skip test copies.
 *
 * Why: Copies come and go too fast to be worth checking ahead of time; busy or stuck Studios are skipped too.
 * v2: server.js:1224
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.check.skipTestCopies.
 */
export const TRANSFER_CHECK_SKIP_TEST_COPIES = true;

/**
 * Forget checks of closed Studios.
 *
 * Why: A closed Studio's answer is dropped, except on machines whose list just failed, so answers survive outages.
 * v2: server.js:1889-1895
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.check.forgetGoneStudios.
 */
export const TRANSFER_CHECK_FORGET_GONE_STUDIOS = true;

/**
 * Where the user allows Studio internet access.
 *
 * Why: Named in errors when Studio's MCP sandbox blocks the relay, so the user knows where to fix it.
 * v2: server.js:1275-1310
 * Learned from: 42c7542
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.fixText.
 */
export const TRANSFER_FIX_TEXT = 'Assistant Settings > MCP Permissions > Connect to the internet';

// ---------------------------------------------------------------- the inline fallback

/**
 * Fall back to inline transfer.
 *
 * Why: When a Studio can't use HTTP, the copy goes through execute_luau in chunks; only a failed serialization stops a copy.
 * v2: server.js:579-640,1275-1282
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.inline.allowed.
 */
export const TRANSFER_INLINE_ALLOWED = true;

/**
 * Inline stash folder.
 *
 * Why: Chunks wait between calls in a non-archivable folder that is never saved with the place.
 * v2: server.js:629
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.inline.stashFolder.
 * Doc-only: the name src/features/transfer/luau/base64.luau builds.
 */
export const TRANSFER_INLINE_STASH_FOLDER = 'ServerStorage.__StudioGatewayTransfer_<key>';

/**
 * Inline copy chunk (chars).
 *
 * Why: execute_luau answers are cut around 100k characters, so each chunk stays under that.
 * v2: server.js:728
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.inline.copyChunkChars.
 */
export const TRANSFER_INLINE_COPY_CHUNK_CHARS = 90_000;

/**
 * Inline paste chunk (chars).
 *
 * Why: Keeps each paste request comfortably inside one MCP hop, and each piece waits in a StringValue, which takes fewer
 *   than 200,000 characters: pieces of exactly that many failed every file over about 150 KB.
 * v2: server.js:729 (200,000)
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.inline.pasteChunkChars.
 */
export const TRANSFER_INLINE_PASTE_CHUNK_CHARS = 199_000;

// ---------------------------------------------------------------- copy and paste

/**
 * Copy and paste in Edit only.
 *
 * Why: Serializing and pasting run against the Edit datamodel.
 * v2: server.js:1125,1132
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the fixed rule transfer.editModeOnly.
 * Doc-only: always: src/features/transfer/index.js serializes and pastes in the Edit datamodel.
 */
export const TRANSFER_EDIT_MODE_ONLY = true;

/**
 * Services cannot be copied.
 *
 * Why: Roblox can only serialize creatable instances, not the DataModel or its services.
 * v2: server.js:300-308
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: copy_instance
 * Was the fixed rule transfer.servicesCannotBeCopied.
 * Doc-only: a Roblox limit: Studio cannot serialize the DataModel or a service.
 */
export const TRANSFER_SERVICES_CANNOT_BE_COPIED = true;

/**
 * New instances land in.
 *
 * Why: Where pasted, inserted and uploaded-mesh instances land when the agent names no parent.
 * v2: server.js:1392,1469; lib/assets/service.js:123,389 (was also uploads.meshes.defaultParent)
 * Applies to: paste_instance, insert_instance, upload_meshes
 * Was the fixed rule transfer.paste.defaultParent.
 */
export const TRANSFER_PASTE_DEFAULT_PARENT = 'game.Workspace';

/**
 * Delete a copy once pasted.
 *
 * Why: Copies are one-shot unless the agent passes keep: true.
 * v2: server.js:1393,1402-1407
 * Applies to: paste_instance
 * Was the fixed rule transfer.paste.deleteAfter.
 */
export const TRANSFER_PASTE_DELETE_AFTER = true;

/**
 * Keep the copy parked when a paste fails.
 *
 * Why: The agent can fix the destination and paste again, or discard the copy.
 * v2: server.js:1395
 * Applies to: paste_instance
 * Agents are told: TRANSFER_PASTE_KEEP_ON_FAILURE_TEXT.
 * Was the fixed rule transfer.paste.keepOnFailure.
 */
export const TRANSFER_PASTE_KEEP_ON_FAILURE = true;

/**
 * What agents are told when TRANSFER_PASTE_KEEP_ON_FAILURE acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule transfer.paste.keepOnFailure.
 */
export const TRANSFER_PASTE_KEEP_ON_FAILURE_TEXT = "The copy is still parked under key '{key}'; fix the destination problem and paste again, or discard it.";

// ---------------------------------------------------------------- insert_instance

/**
 * Largest model file (MB).
 *
 * Why: Well under the relay limit, so one file cannot clog it (config may only lower it).
 * v2: server.js:156 (INSERT_MAX_BYTES; insertInstance.maxBytes)
 * Applies to: insert_instance
 * Was the fixed rule transfer.insert.maxMB.
 */
export const TRANSFER_INSERT_MAX_MB = 64;

/**
 * Only plain absolute paths inside the folders.
 *
 * Why: Absolute paths, no .. segments, resolved through links and checked to stay inside an allowed folder.
 * v2: server.js:1422-1440
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: insert_instance
 * Was the fixed rule transfer.insert.strictPaths.
 */
export const TRANSFER_INSERT_STRICT_PATHS = true;

/**
 * Only Roblox model files.
 *
 * Why: Only .rbxm or .rbxmx files that really start with <roblox are loaded.
 * v2: server.js:1427-1428,1449-1450
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: insert_instance
 * Was the fixed rule transfer.insert.modelFilesOnly.
 */
export const TRANSFER_INSERT_MODEL_FILES_ONLY = true;

/**
 * Never leave an inserted file on the relay.
 *
 * Why: The file is parked only for the paste and deleted afterwards, whether it worked or not.
 * v2: server.js:1470-1474
 * Applies to: insert_instance
 * Was the fixed rule transfer.insert.alwaysDelete.
 */
export const TRANSFER_INSERT_ALWAYS_DELETE = true;

/**
 * Example path shown to agents.
 *
 * Why: Shows agents the shape of a valid path; it should follow the allowed folders.
 * v2: server.js:1425,2663
 * Setup-specific: this is one person's own setup; give it a neutral value before strangers install.
 * Applies to: insert_instance
 * Was the fixed rule transfer.insert.examplePath.
 */
export const TRANSFER_INSERT_EXAMPLE_PATH = 'C:/Users/you/Documents/GitHub/Project/out/model.rbxmx';

// ---------------------------------------------------------------- added with the v3 transfer feature

/**
 * Relay port while v3 runs beside a live gateway (until the cut-over, or bin/dev.mjs --beside); otherwise the transfer.relay.port rule.
 *
 * Why: v3's relay must never take the live gateway's relay port (4750); like NETWORK_V3_DEV_PORT (5747) it sits at the dev gateway port + 3, and from the cut-over (GATEWAY_RELEASE) besidePort() (src/core/beside.js) picks the rule's port instead.
 * v2: none: new in v3
 * Learned from: the rebuild plan §6.1
 * Applies to: copy_instance, paste_instance, insert_instance
 */
export const TRANSFER_RELAY_V3_DEV_PORT = 5750;

/**
 * Folder in the data folder where parked copies wait.
 *
 * Why: v2 kept them in <data>/transfers (a <key>.rbxm with a <key>.json beside it); the same name keeps the layout familiar.
 * v2: server.js:148 (TRANSFER_DIR)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: copy_instance, paste_instance, insert_instance
 */
export const TRANSFER_RELAY_FOLDER = 'transfers';

/**
 * Random bytes in the relay token (hex-encoded, so twice as many characters).
 *
 * Why: 24 bytes cannot be guessed; used only when no secret store hands the feature a token.
 * v2: server.js:756 (crypto.randomBytes(24))
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: copy_instance, paste_instance, insert_instance
 */
export const TRANSFER_RELAY_TOKEN_BYTES = 24;

/**
 * Random bytes in a copy key (hex-encoded, so 16 characters, as TRANSFER_RELAY_KEY_PATTERN expects).
 *
 * Why: 8 random bytes make keys unique among the few copies parked at a time.
 * v2: server.js:235, 1316 (crypto.randomBytes(8))
 * Applies to: copy_instance, paste_instance, insert_instance
 */
export const TRANSFER_RELAY_KEY_BYTES = 8;

/**
 * Header that carries the relay token.
 *
 * Why: A header, never the URL, so the token stays out of logs and proxies; the Luau the gateway runs sends it.
 * v2: server.js:341, 3096-3099
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: copy_instance, paste_instance, insert_instance
 */
export const TRANSFER_RELAY_TOKEN_HEADER = 'x-transfer-token';

/**
 * Where the Tailscale command is looked for on Windows, before PATH.
 *
 * Why: Tailscale's installer puts it here and does not always add it to PATH; %ProgramFiles% is filled in at runtime.
 * v2: server.js:734-736 (tailscaleBinary)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: copy_instance, paste_instance, insert_instance
 */
export const TRANSFER_TAILSCALE_CANDIDATES_WINDOWS = Object.freeze(['%ProgramFiles%\\Tailscale\\tailscale.exe']);

/**
 * Where the Tailscale command is looked for on Macs and Linux, before PATH.
 *
 * Why: The Mac app bundles the CLI; package installs put it in /usr(/local)/bin.
 * v2: server.js:737 (tailscaleBinary)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: copy_instance, paste_instance, insert_instance
 */
export const TRANSFER_TAILSCALE_CANDIDATES_UNIX = Object.freeze(['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/bin/tailscale', '/usr/local/bin/tailscale']);

/**
 * Time limit for unpublishing the relay port from the tailnet when the app quits (ms).
 *
 * Why: Quitting must not hang on a stuck Tailscale CLI.
 * v2: server.js:1102 (timeout: 10000)
 * Applies to: copy_instance, paste_instance, insert_instance
 */
export const TRANSFER_TAILSCALE_UNPUBLISH_TIMEOUT_MS = 10_000;

/**
 * How much of an unexpected execute_luau answer an error quotes (chars).
 *
 * Why: Enough to see what went wrong without flooding the agent's context.
 * v2: server.js:1144, 1146 (text.slice(0, 500))
 * Applies to: copy_instance, paste_instance, insert_instance
 */
export const TRANSFER_REPORT_SNIPPET_CHARS = 500;

/**
 * Model file extensions insert_instance loads.
 *
 * Why: .rbxm is Roblox's binary model format and .rbxmx its XML one; nothing else is a model file.
 * v2: server.js:1430-1431
 * Platform fact (Studio, Roblox or the OS).
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: insert_instance
 */
export const TRANSFER_INSERT_EXTENSIONS = Object.freeze(['.rbxm', '.rbxmx']);

/**
 * What every Roblox model file starts with.
 *
 * Why: Both formats begin with <roblox (binary: <roblox!), so a renamed non-model file is refused before Studio sees it.
 * v2: server.js:1452-1453
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: insert_instance
 */
export const TRANSFER_INSERT_MAGIC = '<roblox';

/**
 * Bytes read from the start of a model file to find TRANSFER_INSERT_MAGIC.
 *
 * Why: Room for a byte-order mark and leading whitespace before <roblox.
 * v2: server.js:1452 (bytes.subarray(0, 64))
 * Applies to: insert_instance
 */
export const TRANSFER_INSERT_HEAD_BYTES = 64;

/**
 * What agents are told when a model file path is not a plain absolute path.
 *
 * Why: Names the rule's shape with an example path ({example} is TRANSFER_INSERT_EXAMPLE_PATH).
 * v2: server.js:1428-1429
 * Applies to: insert_instance
 */
export const TRANSFER_INSERT_STRICT_PATHS_TEXT = 'file_path must be an absolute path on the hub without .. segments, e.g. {example} (got \'{path}\').';

/**
 * What agents are told when a file is not a Roblox model file.
 *
 * Why: Says which formats insert_instance loads.
 * v2: server.js:1431, 1453
 * Applies to: insert_instance
 */
export const TRANSFER_INSERT_MODEL_FILES_ONLY_TEXT = "insert_instance loads only .rbxm (binary) or .rbxmx (XML) model files; '{path}' {problem}.";

/**
 * Files search_place_file looks into, and insert_instance takes instance_paths from.
 *
 * Why: Places and models share one binary format, which the gateway reads in pieces. The XML forms would have to be read whole.
 * Platform fact (Studio, Roblox or the OS).
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: search_place_file, insert_instance with instance_paths
 */
export const TRANSFER_PLACE_EXTENSIONS = Object.freeze(['.rbxl', '.rbxm']);

/**
 * What agents are told when a file is not one of TRANSFER_PLACE_EXTENSIONS.
 *
 * Why: Says which formats can be looked into, so the agent saves the other ones again as one of them.
 * Applies to: search_place_file, insert_instance with instance_paths
 */
export const TRANSFER_PLACE_EXTENSIONS_TEXT = "Only binary place and model files (.rbxl, .rbxm) can be looked into; '{path}' {problem}.";

/**
 * Rows search_place_file answers when the call gives no limit.
 *
 * Why: Enough to see what a folder holds without filling the agent's context. The answer gives the total, and limit and
 * offset bring the rest.
 * Applies to: search_place_file
 */
export const TRANSFER_PLACE_SEARCH_ROWS = 50;

/**
 * What agents are told when a model file is over TRANSFER_INSERT_MAX_MB.
 *
 * Why: Gives the size and the cap so the agent knows to split or slim the file.
 * v2: server.js:1448
 * Applies to: insert_instance
 */
export const TRANSFER_INSERT_MAX_MB_TEXT = "'{path}' is {bytes} bytes, over insert_instance's {maxBytes}-byte cap.";

/**
 * What agents are told when a Studio cannot use HTTP and the inline fallback is off.
 *
 * Why: TRANSFER_INLINE_ALLOWED is on today; this is the sentence if it is ever turned off.
 * v2: none: v2 always fell back
 * Applies to: copy_instance, paste_instance, insert_instance
 */
export const TRANSFER_INLINE_ALLOWED_TEXT = '{target} cannot use HTTP for the relay ({reason}), and the inline fallback is off.';

/**
 * Name the relay token is kept under in the secret store.
 *
 * Why: v2 kept it in config.json (transfer.token); v3 keeps secrets only in the secret store (the rebuild plan §3.3).
 * v2: server.js:756 (config.transfer.token)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: copy_instance, paste_instance, insert_instance
 */
export const TRANSFER_RELAY_TOKEN_SECRET_NAME = 'transfer:relayToken';

// ------------------------------------------- settings cut on 2026-12-04
// The user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * Transfer relay port.
 *
 * Why: Studios send and fetch copied instances through this local port (the gateway port + 3).
 * Same for everyone: one fixed port beside the gateway port; nobody changed it.
 * v2: server.js:753 (transfer.port, default port + 3)
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the rule transfer.relay.port (a setting until 2026-12-04).
 */
export const TRANSFER_RELAY_PORT = 4750;

/**
 * Forward the relay through each machine's app.
 *
 * Why: A remote machine gets the relay at its own 127.0.0.1, so one Studio HTTP permission works everywhere.
 * Same for everyone: every remote machine is reached through its app, and its forward is how its Studios reach the relay.
 * v2: server.js:1040-1060 (backend relayForward); lib/relay-forward.js
 * Learned from: 42c7542
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the rule transfer.forward.enabled (a setting until 2026-12-04).
 * Doc-only: always on: src/features/transfer/index.js forwards the relay to every remote machine whose app tunnels.
 */
export const TRANSFER_FORWARD_ENABLED = true;

/**
 * Relay address for this machine.
 *
 * Why: Overrides how this machine reaches the relay; empty means the app's forward, then Tailscale.
 * Same for everyone: the app's forward, then Tailscale, always find the relay; nobody set an address by hand.
 * v2: server.js:1064 (backend transferUrl)
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the rule transfer.machineUrl (a setting until 2026-12-04).
 * Doc-only: null is the only value: src/features/transfer/index.js uses the app's forward, then Tailscale.
 */
export const TRANSFER_MACHINE_URL = null;

/**
 * Relay address on the network.
 *
 * Why: Empty finds it automatically: this PC's Tailscale name, else its Tailscale IP.
 * Same for everyone: found from this PC's Tailscale name; nobody set it by hand.
 * v2: server.js:756,1076-1092 (transfer.publicUrl)
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the rule transfer.publicUrl (a setting until 2026-12-04).
 */
export const TRANSFER_PUBLIC_URL = null;

/**
 * Briefly switch on HttpEnabled.
 *
 * Why: HTTP must be on for a Studio to use the relay; the gateway raises it for the request and restores it, leaving an undo step.
 * Same for everyone: without HTTP briefly on, copies fall back to the slow inline way; everyone wants it.
 * v2: server.js:276-290,389-405
 * Applies to: copy_instance, paste_instance, insert_instance
 * Was the rule transfer.allowToggleHttpEnabled (a setting until 2026-12-04).
 * Doc-only: always on: src/features/transfer/index.js passes ALLOW_TOGGLE to the Luau.
 */
export const TRANSFER_ALLOW_TOGGLE_HTTP_ENABLED = true;

// ---------------------------------------------------------------- save_instances

/**
 * Folder beside the parked copies where save_instances writes, one folder per call.
 *
 * Why: The files live and expire with the parked copies (TRANSFER_RELAY_TTL_HOURS); nothing else in the data folder is theirs.
 * v2: none: new in v3
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: save_instances
 */
export const TRANSFER_SAVED_FOLDER = 'saved';

/**
 * Longest file name save_instances writes (characters, before .rbxm).
 *
 * Why: Windows takes 255 in a name; this leaves room for " (2)" and a folder path in front. The answer says when a name was changed.
 * v2: none: new in v3
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: save_instances
 */
export const TRANSFER_SAVED_NAME_MAX_CHARS = 120;

/**
 * Header that carries a save_instances download's key.
 *
 * Why: A header, never the URL, as the relay token; the key opens that one call's files and nothing else.
 * v2: none: new in v3
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: save_instances
 */
export const TRANSFER_SAVED_KEY_HEADER = 'x-transfer-key';

/**
 * Instances one round of save_instances serializes at most.
 *
 * Why: Not a limit on a call, which goes on in rounds until all are saved: an execute_luau answer is cut at about 100,000 characters, and each instance takes up to a few hundred in it.
 * v2: none: new in v3
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: save_instances
 */
export const TRANSFER_SAVED_ROUND_FILES = 200;

/**
 * Bytes after which a round of save_instances sends what it has.
 *
 * Why: Not a limit on a call or an instance (TRANSFER_RELAY_MAX_MB is): one request stays small enough to send in a moment.
 * v2: none: new in v3
 * Applies to: save_instances
 */
export const TRANSFER_SAVED_ROUND_BYTES = 16_777_216;

/**
 * Seconds after which a round of save_instances sends what it has.
 *
 * Why: Not a limit on a call: serializing holds Studio's main thread, and a round this short never reaches the time limit of an execute_luau call.
 * v2: none: new in v3
 * Applies to: save_instances
 */
export const TRANSFER_SAVED_ROUND_SECONDS = 5;

/**
 * Where a .rbxm file keeps how many instances it holds (byte offset, 32-bit little-endian).
 *
 * Why: Compared with the count in Studio, so a file Roblox left instances out of (Archivable off) is never taken for whole.
 * v2: none: new in v3
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: save_instances
 */
export const TRANSFER_RBXM_INSTANCE_COUNT_AT = 20;
