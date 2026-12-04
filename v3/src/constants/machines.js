// @ts-check
// Fixed values for machines: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/machines.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

/**
 * Allowed machine names.
 *
 * Why: A machine name is the part of target_studio_id before the colon, so it can only use letters, digits and hyphens; paired devices are named after their machine, so the same pattern applies to them.
 * v2: server.js:179 (safeName); lib/devices.js:37 (NAME_PATTERN for device names; target_studio_id = machine:id, split at the first colon)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Devices, list_devices
 * Was the fixed rule machines.namePattern.
 */
export const MACHINES_NAME_PATTERN = '^[A-Za-z0-9-]+$';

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
 * Was the fixed rule machines.followStudioUpdates.
 */
export const MACHINES_FOLLOW_STUDIO_UPDATES = true;

// ------------------------------------------- settings cut on 2026-12-04
// the user: "If everyone would have it on, or everyone would have it off, it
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
 */
export const MACHINES_HUB_CHANGE_LABEL = 'Change hub…';

/**
 * Machine is remote.
 *
 * Why: Remote machines get the relay forward, no Rojo and never become the hub; auto means "its command is ssh".
 * Same for everyone: a machine is remote exactly when it is reached over SSH; a fact of its connection, not a choice.
 * v2: server.js:1029 (remote: true, or command basename ssh/ssh.exe)
 * Platform fact (Studio, Roblox or the OS).
 * Was the rule machines.remote (a setting until 2026-12-04).
 */
export const MACHINES_REMOTE = 'auto';
