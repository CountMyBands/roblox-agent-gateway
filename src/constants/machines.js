// @ts-check
// Fixed values for machines: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/machines.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

/**
 * Allowed machine names.
 *
 * Why: A machine name is the part of target_studio_id before the colon, so it can only use letters, digits, underscores and hyphens (ids made from names are lower snake_case, MACHINES_ID_FROM_NAME; hyphens and capitals are kept for machines named before); paired devices are named after their machine, so the same pattern applies to them.
 * v2: server.js:179 (safeName); lib/devices.js:37 (NAME_PATTERN for device names; target_studio_id = machine:id, split at the first colon)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Devices, list_devices
 * Was the fixed rule machines.namePattern.
 */
export const MACHINES_NAME_PATTERN = '^[A-Za-z0-9_-]+$';

/**
 * How often (ms) the gateway asks a connected machine's Studio MCP for its tools again while the list it gave is empty.
 * It also re-reads the list whenever Studio MCP says it changed (its tools.listChanged notification).
 *
 * Why: a Studio MCP may list its tools only once a Studio has connected to it (2026-12-07; since 2027-01-01 at the latest
 * it lists them with none connected, so a tool list never proves a Studio is). Right after a gateway restart a machine's
 * link can come up before its Studio reconnects: the list is empty, and the gateway kept that until the next reconnect.
 * On 2026-12-07 'home' sat at 0 tools for hours while Studio MCP there offered 41: no place could be read from its
 * window, so Devices hid Restart and greyed Publish ("The gateway doesn't know which place this window has open").
 * v2: none (v2 read the list once per connect)
 * Learned from: the user, 2026-12-07 ("how come theres no restart button", "wtf does this mean")
 * Applies to: tools, Devices
 */
export const MACHINES_EMPTY_TOOLS_RELIST_MS = 15_000;

/**
 * A down link's error (and its link process's last stderr line) → the few words Devices shows after "Not connected",
 * first match wins, case-insensitive. No match: no reason shown (the full error stays in Activity).
 *
 * Why: Devices showed a stale "Studio signed out" on a machine whose link had timed out while it rebooted; the user
 * wants the link's own state with a short reason, not the error text.
 * Same for everyone: what Devices says.
 * v2: none
 * Learned from: the user, 2026-12-07 ("shouldnt this say not connected ot the hub or something", edu rebooting)
 * Applies to: GET /api/devices-map (machines[].downReason), Devices
 */
export const MACHINES_LINK_DOWN_WORDS = Object.freeze([
  ['timed? ?out', 'timed out'],
  ['connection refused', 'refused the connection'],
  ['could not resolve hostname|name or service not known|no such host', "can't find the machine"],
  ['permission denied|publickey|host key verification failed', 'login refused'],
  ['network is unreachable|no route to host', "can't reach the machine"],
  ['connection (?:closed|reset)|closed by remote', 'connection closed'],
]);

/**
 * Accept malformed Studio tool schemas.
 *
 * Why: Some Studio MCP builds put junk keys such as __hidden_json_table into tool schemas, which strict MCP validation would reject.
 * v2: server.js:193-215, 1554 (listToolsLenient strips __hidden_json_table)
 * Learned from: 2026-08
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: tools
 * Was the fixed rule machines.lenientToolSchemas.
 */
export const MACHINES_LENIENT_TOOL_SCHEMAS = true;

/**
 * Junk keys removed from Studio tool schemas.
 *
 * Why: Keys that Studio's Lua JSON encoder leaks into tool schemas; they are removed at any depth so agents' MCP clients accept the tools.
 * v2: server.js:198-209 (stripSchemaArtifacts)
 * Learned from: 2026-08
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: tools
 * Was the fixed rule machines.lenientToolSchemas.stripKeys.
 */
export const MACHINES_LENIENT_TOOL_SCHEMAS_STRIP_KEYS = Object.freeze(['__hidden_json_table']);

/**
 * Follow Studio updates.
 *
 * Why: Studio updates move StudioMCP.exe to a new version folder, and a pinned old path keeps running an outdated MCP server.
 * v2: server.js:1520-1530; lib/studio-mcp-path.js:14-51 (Windows: registry roblox-studio command, else newest Versions folder by StudioMCP.exe mtime)
 * Learned from: 4d204a8
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: a local Windows machine whose command names a Roblox\Versions\version-*\StudioMCP.exe, at every (re)connect (src/machines/studioMcpPath.js); Activity records each change of path once. Machines reached through their app (Mac: MACHINES_MAC_STUDIO_MCP, Windows: MACHINES_WINDOWS_STUDIO_MCP_FILE's mcp.bat) already start the current Studio's server, as in v2.
 * Was the fixed rule machines.followStudioUpdates.
 */
export const MACHINES_FOLLOW_STUDIO_UPDATES = true;

/**
 * A StudioMCP.exe inside one Studio version's folder (a regular expression, case-insensitive); group 1 is the Versions folder.
 *
 * Why: Roblox installs every Studio update into a new %LOCALAPPDATA%\Roblox\Versions\version-<hash> folder, so only a command of this shape goes stale with an update; any other command (a wrapper, a path outside Versions) is left alone.
 * v2: lib/studio-mcp-path.js:14 (VERSIONED)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: MACHINES_FOLLOW_STUDIO_UPDATES
 */
export const MACHINES_STUDIO_VERSIONED_MCP = String.raw`^(.*[\\/]Roblox[\\/]Versions)[\\/]version-[^\\/]+[\\/]StudioMCP\.exe$`;

/**
 * The registry key whose default value is the command the roblox-studio: protocol opens (reg query <key> /ve).
 *
 * Why: Studio's installer points the protocol at the Studio it installed last, so the StudioMCP.exe beside that RobloxStudioBeta.exe is the current one; the newest version folder is only the fallback.
 * v2: lib/studio-mcp-path.js:17-24 (registeredStudioExe)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: MACHINES_FOLLOW_STUDIO_UPDATES
 */
export const MACHINES_STUDIO_PROTOCOL_REGISTRY_KEY = 'HKCU\\Software\\Classes\\roblox-studio\\shell\\open\\command';

/**
 * How long reading the roblox-studio: registry key may take (ms).
 *
 * Why: reg query answers at once; a hung one must not hold the machine's connect, which then falls back to the newest version folder.
 * v2: lib/studio-mcp-path.js:19 (timeout: 10_000)
 * Applies to: MACHINES_FOLLOW_STUDIO_UPDATES
 */
export const MACHINES_STUDIO_REGISTRY_TIMEOUT_MS = 10_000;

// ------------------------------------------- settings cut on 2026-12-04
// The user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * The hub machine is locked: machines.hub changes only through Change hub….
 *
 * Why: Moving the hub moves edits, Rojo and test-copy building to another PC, so the hub changes only through Change hub…, which warns first (the store refuses a change without unlock: true; machines.hub names this as its lockedBy).
 * Same for everyone: the hub only ever changes through Change hub…, which warns first; nobody wants an unguarded hub switch.
 * v2: none: new in v3 (v2 changed the hub only by editing config.json by hand)
 * Learned from: 2026-12-04 the user: the hub machine is locked
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Settings, machines.hub
 * Was the rule machines.hub.locked (a setting until 2026-12-04).
 */
export const MACHINES_HUB_LOCKED = true;

/**
 * What a refused hub change says; {placeholders} are filled in at runtime.
 * Why: Points the person at Change hub… and says what moving the hub moves.
 */
export const MACHINES_HUB_LOCKED_TEXT = 'The hub changes only through Change hub…, which warns first: moving the hub moves edits, Rojo and test-copy building to another PC.';

/**
 * The hub row's button on the Settings page, which opens the warning dialog.
 *
 * Why: the user (2026-12-04): the hub row says "Change hub…", never "Unlock"; the lock itself is not something a person turns off.
 * v2: none: new in v3.
 * Doc-only: the dashboard is static and cannot import src/, so dashboard/views/settings.js writes the same label; keep the two alike.
 */
export const MACHINES_HUB_CHANGE_LABEL = 'Change hub…';

/**
 * Machine is remote.
 *
 * Why: Remote machines get the relay forward, no Rojo and never become the hub; auto means "it is reached through its app".
 * Same for everyone: a machine is remote exactly when it is reached through its gateway app; a fact of its connection, not a choice.
 * v2: server.js:1029 (remote: true, or command basename ssh/ssh.exe)
 * Platform fact (Studio, Roblox or the OS).
 * Was the rule machines.remote (a setting until 2026-12-04).
 * Doc-only: 'auto' is the only mode: Backend.remote (src/machines/backend.js) is true exactly for machines paired with their app.
 */
export const MACHINES_REMOTE = 'auto';

/**
 * Every machine but the hub is reached through its gateway app (the device link), never over SSH. A machines file
 * from before, with a machine whose transport is 'ssh', is moved at the gateway's start: that machine keeps its id,
 * name, OS and settings and becomes a machine reached through its app ({kind: 'device'}, as pairing adds one); the
 * file is copied to machines.json.bak-<time> first, and one Decision names the machines moved. An app already paired
 * with that id gets the whole link at once; a machine whose app is not paired is down until it is paired, from its
 * Settings page (a pairing code for that machine).
 *
 * Why: the user, 2026-12-09: "you should have to install the app and then pair with the hub and then the apps talk to
 * each other maybe not over ssh". Setup is: install the app, pair it with a code, and everything runs over the app's
 * link; there is no SSH fallback and no "connected but no app" state.
 * v2: none: v2 reached most machines over SSH
 * Learned from: the user, 2026-12-09
 * Applies to: the machines file, Devices, Settings, Add a machine
 */
export const MACHINES_APP_LINK_ONLY = true;

// ------------------------------------------- adding a machine (Add a machine: a code for its app)

/**
 * Longest machine name made for a new machine (characters).
 *
 * Why: A name made from a host name or a typed label is cut to this, so target_studio_ids stay short.
 * v2: none: new in v3 (v2's Add device took the name as typed)
 * Applies to: Add a machine, Settings
 */
export const MACHINES_ADD_NAME_MAX_CHARS = 32;

/**
 * What a new machine's shown name may hold.
 *
 * Why: The typed name or the host name a device reports becomes the label (machines.label); one line, no control characters, short.
 * v2: none: new in v3
 * Applies to: Add a machine, Settings
 */
export const MACHINES_ADD_LABEL_PATTERN = '^[^\\u0000-\\u001f\\u007f]{1,64}$';

/**
 * Operating systems a new machine may run.
 *
 * Why: Studio runs only on Windows and macOS, and the place hosts know only those two.
 * v2: lib/place-hosts.js:358-365 (os: windows or mac)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Add a machine
 * Agents are told: MACHINES_ADD_OS_TEXT.
 */
export const MACHINES_ADD_OS = Object.freeze(['windows', 'mac']);

/**
 * What the person is told when MACHINES_ADD_OS acts; {host} is the address.
 * Why: One short line that says what is wrong.
 */
export const MACHINES_ADD_OS_TEXT = "{host} isn't a Mac or a Windows PC.";

/**
 * Machine names are unique, whatever their case.
 *
 * Why: The name is the prefix of every target_studio_id, so two machines may not share it ('Mac' and 'mac' included).
 * v2: server.js:3241 (409 "Backend name already exists.")
 * Applies to: Add a machine
 * Agents are told: MACHINES_ADD_UNIQUE_NAMES_TEXT.
 */
export const MACHINES_ADD_UNIQUE_NAMES = true;

/**
 * What the person is told when MACHINES_ADD_UNIQUE_NAMES acts; {name} is the name.
 * Why: One short line that says what to do.
 */
export const MACHINES_ADD_UNIQUE_NAMES_TEXT = 'A machine is already named {name}. Pick another name.';

// ------------------------------------------- machine ids from names (src/machines/machineId.js, src/machines/rename.js)

/**
 * A machine's id is its name in lower snake_case, unless an id is set for it (machines.id).
 *
 * Why: Agents type the id in every target_studio_id and `machine` argument, so it should read as the name the person
 * gave the machine, not an old nickname. The rule (machineId.js idFromName): text in brackets or parentheses is left
 * out ("Windows PC (local)" → windows_pc: it says how the machine is reached, not which one it is), apostrophes join
 * ("A second user's" → a_second_users), every other character that isn't a letter or digit splits words, a word splits again at its
 * capitals ("MacBook" → mac_book) but a run of capitals is one word ("MIA" → mia, "USBDrive" → usb_drive), digits stay
 * with the word before them ("PC2" → pc2), letters with accents lose them, and words are joined with "_" in small
 * letters. An id typed by hand (machines.id) is made the same way. Renaming a machine renames its id at the next gateway
 * start (MACHINES_RENAME_AT_START).
 * v2: none: v2's names were typed by hand
 * Learned from: the user, 2026-12-07 ("Machine ids must be changeable, and each id is derived from the machine's name";
 * then "lower snake_case, split at capitals")
 * Applies to: Settings, Add a machine, target_studio_id, instructions
 */
export const MACHINES_ID_FROM_NAME = true;

/**
 * A renamed machine's id changes when the gateway next starts, not at once.
 *
 * Why: Every running playtest, test copy, Rojo sync and queued run names its machine by id; changing it under them would
 * cut them. At start nothing runs yet (an update drains first, APP_UPDATE_DRAIN), so one migration
 * (src/machines/rename.js) moves everything keyed by the old id in one go, with a backup and a journal that a start
 * interrupted part-way finishes.
 * v2: none: new in v3
 * Learned from: the user, 2026-12-07 ("Rename must be safe while tests run: never cut a running playtest")
 * Applies to: Settings, machines file, every data file keyed by machine
 */
export const MACHINES_RENAME_AT_START = true;

/**
 * After a machine's id changes, its old id stops working at once: an agent's call naming it (a machine argument or a
 * '<old>:<studio>' target) is refused with the new id (AGENT_TEXT_MACHINE_RENAMED), never routed. The old id is kept on
 * the machine's line (formerIds) only for that answer, and so a Studio plugin or paired app installed before the rename,
 * which its token proves, still connects and learns the new id.
 *
 * Why: the user, 2026-12-08: "remove the 30 days thing if i change something i expect it to not work" (the first version
 *   kept old ids working for 30 days).
 * Applies to: every tool call, the device link, the Studio plugin
 */
export const MACHINES_OLD_ID_REFUSED = true;

/**
 * A name whose id another machine has, or will have after the next start, is refused.
 *
 * Why: Two machines with one id would send calls to the wrong one, and a live old id still routes agents' calls to the
 * machine that had it. A new machine instead gets a number after its id (mia_2).
 * v2: server.js:3241 (409 "Backend name already exists.")
 * Applies to: Settings, Add a machine
 * Agents are told: MACHINES_ID_TAKEN_TEXT.
 */
export const MACHINES_ID_UNIQUE = true;

/**
 * What the person is told when MACHINES_ID_UNIQUE refuses a name; {name} the name typed, {id} its id, {other} the machine that has it.
 * Why: One short line that says what to do.
 */
export const MACHINES_ID_TAKEN_TEXT = "'{name}' would be id {id}, which {other} uses. Pick another name.";

/**
 * Folder in the data folder where each rename's backup and journal are kept.
 *
 * Why: Every file the rename rewrites is copied here first, with a record of what moved, so one rename can be undone
 * by hand (docs/DEVICES.md, Renaming a machine).
 * v2: none: new in v3
 * Applies to: Settings
 */
export const MACHINES_RENAME_BACKUP_FOLDER = 'machine-renames';

/**
 * A machine can be removed from the gateway by the person (Settings › the machine › Remove), except the hub
 * and a machine with calls in flight. Its link stops, it leaves the machines file, a machine paired by code loses
 * its tokens, and its per-machine settings are deleted (each a change in the settings history, the whole a Decision in
 * Activity), so a machine added again under the same id starts from the defaults. Nothing on the machine itself (its
 * app, Studio, the plugin) is touched.
 *
 * Why: Before 2026-12-07 a machine, once added, stayed forever (Unpair only revoked tokens): the onboarding audit
 * found no way to undo Add a machine. Its settings were kept and came back with a new machine of the same id until
 * the user, 2026-12-08. Agents had a remove_machine tool until the user, 2026-12-08: only the person removes a machine,
 * in the app.
 * v2: none: v2 had DELETE /api/backends/:name, the same idea.
 * Applies to: Settings › machine, DELETE /api/machines/:id
 * The person is told: MACHINES_REMOVE_NOT_HUB_TEXT, MACHINES_REMOVE_BUSY_TEXT.
 */
export const MACHINES_REMOVE = true;

/**
 * What the person is told when they try to remove the hub (MACHINES_REMOVE).
 * Why: One short line that says what to do.
 */
export const MACHINES_REMOVE_NOT_HUB_TEXT = "The hub can't be removed. Change the hub first (Settings › General).";

/**
 * What the person is told when the machine has calls in flight (MACHINES_REMOVE); {name} is its name.
 * Why: One short line that says what to do.
 */
export const MACHINES_REMOVE_BUSY_TEXT = '{name} is busy with an agent call. Try again in a moment.';

/**
 * The Studio MCP command on a Mac: what the app on a Mac (and a Mac hub) runs.
 *
 * Why: Studio's MCP server lives inside the app bundle; its path also tells the place hosts the machine is a Mac.
 * v2: dashboard Add device, Mac kind (the v2 screen inventory A8.1)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: the hub's first machine on a Mac (app/shell.js thisPc), bin/device.mjs
 */
export const MACHINES_MAC_STUDIO_MCP = '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP';

/**
 * The file below %LOCALAPPDATA% that starts Studio's MCP server on a Windows PC.
 *
 * Why: Studio writes mcp.bat into %LOCALAPPDATA%\Roblox, which always starts its current StudioMCP.exe.
 * v2: dashboard Add device, Windows PC kind
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: bin/device.mjs
 */
export const MACHINES_WINDOWS_STUDIO_MCP_FILE = 'Roblox\\mcp.bat';

/**
 * Why a machine paired by code has no Studio link yet; {machine} is its name.
 *
 * Why: A machine paired by code is reached only through its gateway app's device link (src/machines/deviceLink.js, on the devices.port rule's port); while the app is not connected the machine is down with this reason, and it comes back by itself when the app reconnects.
 * v2: lib/devices.js (devices connected their RAG client over ws://<hub>:4760/devices)
 * Applies to: Devices, Settings, gateway_status
 */
export const MACHINES_DEVICE_LINK_WAITING_MESSAGE = "machine '{machine}' is reached through its gateway app, which is not connected to the hub";

/**
 * What Studio MCP answers while a machine's link is older than its Studio (a regular expression, case-insensitive),
 * for machines.staleLinkRestart. Matched against the call's error text.
 *
 * Why: Studio MCP's own words, seen on edu ("MCP error -32603: Client proxy is out of date, restart to update").
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: every Studio tool call
 */
export const MACHINES_STALE_LINK_PATTERN = 'Client proxy is out of date';

/**
 * How often (ms) a machine marked by machines.staleLinkRestart is looked at to see whether its runs have ended.
 *
 * Why: a run_playtest copy ends within seconds of its last test; waiting longer only keeps the machine out of the line.
 * v2: none
 * Applies to: machines.staleLinkRestart
 */
export const MACHINES_STALE_LINK_CHECK_MS = 5_000;

/**
 * The shortest time (ms) between two restarts of the same machine's link for machines.staleLinkRestart. A link that
 * still answers "out of date" right after its restart waits this long before the next one, still kept out of the line.
 *
 * Why: a restart that does not help (Studio still updating, the link program itself old) must not loop every few seconds.
 * v2: none
 * Applies to: machines.staleLinkRestart
 */
export const MACHINES_STALE_LINK_RESTART_GAP_MS = 10 * 60_000;

/**
 * Devices' grey note while a machine waits for machines.staleLinkRestart: the card's line and the panel's line
 * (word, then the rest). Nothing for the user to do, so grey.
 *
 * Why: the user 2026-12-05 wants grey when nothing needs them and short captions.
 * v2: none
 * Applies to: Devices (machine card and panel)
 */
export const MACHINES_STALE_LINK_NOTE = Object.freeze({ card: 'Restarts after runs', word: 'Studio updated', rest: 'Its link restarts by itself when its runs end.' });

/**
 * A renamed machine's Studio plugin is installed again with its new id, once: the rename forgets the machine's plugin
 * install record (ROJO_GATEWAY_PLUGIN_UPDATES_FILE), and a plugin that still reports the old id gets a fresh copy
 * installed there. Its window keeps the id it started with (a swap carries the install's id over, Loader.lua) until
 * Studio's next start, so the old id alone never makes it out of date; its secret already names the machine. After that
 * start it reports the new id; nothing keeps the old id as a name.
 *
 * Why: the plugin's machine id is written into its file at install (GatewayConfig.MACHINE), so without a new install it
 *   would say the old id forever, a lasting alias (orchestrator 2026-12-08: "only as a one-time migration, not a lasting alias").
 *   Counting the old id as out of date told every open window to swap on every report, forever (2026-12-08 after the
 *   rename: each swap dropped the window's Rojo sync and reran its place's auto-connect).
 * Applies to: the start's rename step, the Studio plugin's report
 */
export const MACHINES_RENAME_REINSTALLS_PLUGIN = true;

/**
 * How long (ms) the laptop-or-desktop probe may run (src/machines/formFactor.js: a battery query on Windows, pmset on
 * macOS) before the machine reports no form factor and Devices draws the desktop icon.
 *
 * Why: the query answers in well under a second; one that hangs is given up. Nothing waits for it (the app connects meanwhile).
 * v2: none (v2 drew no machine icons)
 * Learned from: the 2026-12-08 dashboard audit (the laptop icon came from the word "laptop" in a machine's name)
 * Applies to: Devices, Settings, list_devices
 */
export const MACHINES_FORM_FACTOR_PROBE_TIMEOUT_MS = 5_000;

/**
 * Windows chassis types (Win32_SystemEnclosure.ChassisTypes, SMBIOS) that mean a laptop: portable, laptop, notebook,
 * sub notebook, tablet, convertible, detachable. Any other type is a desktop.
 *
 * Why: a battery count calls a desktop on a USB UPS a laptop; the chassis type is what the hardware says it is.
 * Platform fact (Studio, Roblox or the OS).
 * v2: none
 * Learned from: the 2026-12-08 dashboard audit (a desktop hub drew as a laptop from its battery count)
 * Applies to: Devices, Settings
 */
export const MACHINES_LAPTOP_CHASSIS_TYPES = Object.freeze([8, 9, 10, 14, 30, 31, 32]);

/**
 * How long (ms) a process asked to end (SIGTERM, on macOS and Linux) gets before it is forced (SIGKILL), with its
 * children (src/core/processes.js). Windows ends the whole tree at once (taskkill /T /F).
 *
 * Why: a polite stop lets Rojo and a Studio link close their files and sockets; one that ignores it must still go, or
 * its port stays taken. The two killers it replaced did one or the other, never both.
 * v2: none (v2 sent SIGTERM only)
 * Learned from: the 2026-12-08 audit (two process-tree killers that disagreed)
 * Applies to: Rojo servers, Studio links, close_studio
 */
export const PROCESS_KILL_GRACE_MS = 3_000;

/**
 * How often (ms) the killer looks whether the process it asked to end has gone, within PROCESS_KILL_GRACE_MS.
 *
 * Why: short enough that a process that ends at once is not waited on for the whole grace.
 * v2: none
 * Learned from: the 2026-12-08 audit
 * Applies to: Rojo servers, Studio links, close_studio
 */
export const PROCESS_KILL_POLL_MS = 100;

// ---------------------------------------------------------------- a machine's Mode (machines.mode)

/**
 * The Modes (machines.mode) whose machine takes agents' test copies and playtests: router.playtestMachines(), so
 * open_test_copy, run_playtest and wait_for_playtest's picks.
 *
 * Why: the user 2026-12-19: Playtest mode "only allows you to open up playtests", Developer mode "doesn't open
 * playtest there"; Both keeps a one-PC install able to playtest (the hub's default).
 * v2: none (was playtests.allowed in v3 until 2026-12-19)
 * Applies to: open_test_copy, run_playtest, wait_for_playtest, instructions, Devices
 */
export const MACHINES_MODE_PLAYTESTS = Object.freeze(['playtest', 'both']);

/**
 * The Modes (machines.mode) whose machine agents' open_place may open a Studio on. Test copies, sync_test_copy and the
 * user's own Open and Restart clicks are not held by a mode.
 *
 * Why: the user 2026-12-19: Developer mode "allows you to ... open up studios there"; Playtest and Off keep agents'
 * windows off a machine kept for test copies or left alone ("Agents only" blocked, the user's answer).
 * v2: none
 * Applies to: open_place
 */
export const MACHINES_MODE_OPEN_PLACE = Object.freeze(['developer', 'both']);

/**
 * What agents are told when open_place is refused by a machine's Mode. {label} the machine's name, {mode} its Mode,
 * {open} the machines agents may open places on (or "no machine").
 *
 * Why: the agent should open the place where it may instead of retrying, and say so when there is nowhere.
 * v2: none
 * Applies to: open_place
 */
export const MACHINES_MODE_OPEN_PLACE_TEXT = "{label} is in {mode} mode, so agents' open_place does not open Studio there. Open it on {open} instead. If none fits, tell the user: only they change a machine's Mode, in Devices or Settings.";

// ---------------------------------------------------------------- agents fixing a machine (src/machines/repairHost.js)

/**
 * The programs an agent with the power Fix may end, by process name.
 *
 * Why: what the gateway itself works with. Anything else on a PC is its owner's; ending it takes the power Commands.
 * v2: none: new in v3
 * Safety rail: protects the user's machines or work.
 * Applies to: machine_fix
 */
export const MACHINES_REPAIR_MAY_END = Object.freeze(['RobloxStudio', 'RobloxStudioBeta', 'StudioMCP', 'RobloxCrashHandler', 'blender', 'rojo']);

/**
 * How many of a machine's programs machine_check names, by the memory they hold.
 *
 * Why: what fills a machine is among the biggest; the rest are counted together.
 * v2: none: new in v3
 * Applies to: machine_check
 */
export const MACHINES_REPAIR_PROGRAMS_SHOWN = 15;

/**
 * How many lines of the app's own log machine_check shows when it is asked for no other number, and the most it gives.
 *
 * Why: the last minutes of a quiet app; more only on purpose, as an agent reads every line.
 * v2: none: new in v3
 * Applies to: machine_check
 */
export const MACHINES_REPAIR_LOG_LINES = 40;
/** The most lines of the app's log one look gives (MACHINES_REPAIR_LOG_LINES). */
export const MACHINES_REPAIR_LOG_LINES_MAX = 400;
/** How much of the end of the app's log is read for them (bytes): 400 long lines. */
export const MACHINES_REPAIR_LOG_BYTES = 256 * 1024;

/**
 * How long a command may run when the agent gives no time, and at most (seconds).
 *
 * Why: most answers come in seconds; ten minutes covers an install. Something longer is started to run on its own.
 * v2: none: new in v3
 * Applies to: machine_command
 */
export const MACHINES_REPAIR_COMMAND_SECONDS = 60;
/** The most a command may run (seconds, MACHINES_REPAIR_COMMAND_SECONDS). */
export const MACHINES_REPAIR_COMMAND_MAX_SECONDS = 600;

/**
 * How much of a command's output comes back (bytes, its end).
 *
 * Why: how it ended is at the end, and a listing of a whole disk would fill an agent's memory.
 * v2: none: new in v3
 * Applies to: machine_command
 */
export const MACHINES_REPAIR_OUTPUT_BYTES = 24 * 1024;

/**
 * A command whose output grows past this is ended (bytes).
 *
 * Why: a command that prints for ever would fill the disk of the machine it was meant to help.
 * v2: none: new in v3
 * Applies to: machine_command
 */
export const MACHINES_REPAIR_OUTPUT_MAX_BYTES = 50 * 1024 * 1024;

/**
 * How much longer than its own work the hub waits for a machine's answer (ms).
 *
 * Why: the machine ends the work itself and says how it went; the link needs a moment for that.
 * v2: none: new in v3
 * Applies to: machine_command, machine_check, machine_fix, machine_restart
 */
export const MACHINES_REPAIR_ANSWER_MARGIN_MS = 15_000;

/**
 * How long a PC waits before it restarts (seconds), with a notice on its screen.
 *
 * Why: whoever just sat down can still stop it (shutdown /a).
 * v2: none: new in v3
 * Safety rail: protects the user's work.
 * Applies to: machine_restart
 */
export const MACHINES_REPAIR_RESTART_NOTICE_SECONDS = 60;

/** How long the app waits before it restarts itself (ms), so its answer still reaches the hub. */
export const MACHINES_REPAIR_APP_RESTART_DELAY_MS = 1500;
