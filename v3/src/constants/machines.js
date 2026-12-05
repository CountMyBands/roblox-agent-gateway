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

// ------------------------------------------- adding a machine (Add a machine > SSH and > Code)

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

/**
 * One machine per SSH address.
 *
 * Why: The same user@host added twice would run two Studio MCP links to one machine.
 * v2: none: new in v3
 * Applies to: Add a machine
 * Agents are told: MACHINES_ADD_ONE_PER_ADDRESS_TEXT.
 */
export const MACHINES_ADD_ONE_PER_ADDRESS = true;

/**
 * What the person is told when MACHINES_ADD_ONE_PER_ADDRESS acts; {address} and {name}.
 * Why: One short line that names the machine it already is.
 */
export const MACHINES_ADD_ONE_PER_ADDRESS_TEXT = '{address} is already added as {name}.';

/**
 * The ssh program when no machine is reached over SSH yet.
 *
 * Why: Windows 10 and later and macOS ship OpenSSH on the PATH; once an SSH machine exists, the newest one's own ssh program is used instead (MACHINES_SSH_REUSE_KEY).
 * v2: dashboard Add device (C:\Program Files\OpenSSH\OpenSSH-Win64\ssh.exe prefilled; docs/rebuild/inventory-screens.md A8.1)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Add a machine
 */
export const MACHINES_SSH_COMMAND = 'ssh';

/**
 * ssh options every SSH machine gets.
 *
 * Why: No terminal, never a password prompt (BatchMode), a 10 s connect limit and keepalives, so a dead link is noticed; the same options v2's machines use.
 * v2: config.json backends[].args; dashboard Add device arguments (docs/rebuild/inventory-screens.md B4)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Add a machine
 */
export const MACHINES_SSH_OPTIONS = Object.freeze(['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3']);

/**
 * Reuse the hub's SSH key setup.
 *
 * Why: Keys are never pasted into the dashboard: a new SSH machine takes the newest SSH machine's ssh program and its -i, -F and IdentitiesOnly options; with none, ssh's own agent and ~/.ssh/config decide.
 * v2: dashboard Add device (the SSH key was prefilled from the newest SSH device; docs/rebuild/inventory-screens.md A8.1)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Add a machine
 */
export const MACHINES_SSH_REUSE_KEY = true;

/**
 * Allowed SSH host names (a regular expression).
 *
 * Why: A host name, a MagicDNS name or an IPv4 address; never starting with '-', so it can never be read as an ssh option.
 * v2: none: new in v3 (v2 took the user@host text as typed)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Add a machine
 */
export const MACHINES_SSH_HOST_PATTERN = '^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$';

/**
 * Allowed SSH user names (a regular expression).
 *
 * Why: Mac and Windows account names; never starting with '-', and nothing a shell or ssh would read as syntax.
 * v2: none: new in v3
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: Add a machine
 */
export const MACHINES_SSH_USER_PATTERN = '^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$';

/**
 * How long each connection test may take (ms).
 *
 * Why: ssh gives up connecting after 10 s (MACHINES_SSH_OPTIONS); the rest is the check itself.
 * v2: none: new in v3
 * Applies to: Add a machine
 */
export const MACHINES_SSH_TEST_TIMEOUT_MS = 30_000;

/**
 * The Studio MCP command a new Mac runs over SSH.
 *
 * Why: Studio's MCP server lives inside the app bundle; its path also tells the place hosts the machine is a Mac.
 * v2: dashboard Add device, Mac (SSH) kind (docs/rebuild/inventory-screens.md A8.1)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Add a machine
 */
export const MACHINES_SSH_REMOTE_MAC = '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP';

/**
 * The Studio MCP command a new Windows PC runs over SSH (cmd syntax: OpenSSH's default shell there).
 *
 * Why: Studio writes mcp.bat into %LOCALAPPDATA%\Roblox, which always starts its current StudioMCP.exe.
 * v2: dashboard Add device, Windows PC (SSH) kind (docs/rebuild/inventory-screens.md A8.1)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Add a machine
 */
export const MACHINES_SSH_REMOTE_WINDOWS = 'cd /d %LOCALAPPDATA%\\Roblox && mcp.bat';

/**
 * The file below %LOCALAPPDATA% that shows Studio is on a Windows PC.
 *
 * Why: MACHINES_SSH_REMOTE_WINDOWS runs it, so without it the machine could never connect.
 * v2: dashboard Add device, Windows PC (SSH) kind
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Add a machine
 * Agents are told: MACHINES_SSH_NO_STUDIO_TEXT.
 */
export const MACHINES_SSH_WINDOWS_STUDIO_FILE = 'Roblox\\mcp.bat';

/**
 * What the person is told when Studio is not found; {host} is the address.
 * Why: One short line that says what to do.
 */
export const MACHINES_SSH_NO_STUDIO_TEXT = "Studio isn't on {host}. Install it and open it once.";

/**
 * Why an SSH connection test failed, from what ssh printed: [pattern (case-insensitive), what to fix].
 *
 * Why: The person gets one plain line that says what to fix, never ssh's own output; {user} and {host} are filled in.
 * v2: none: new in v3 (v2 showed the machine as down with ssh's last stderr lines)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: Add a machine
 * Agents are told: MACHINES_SSH_FAILURES_TEXT when no pattern matches.
 */
export const MACHINES_SSH_FAILURES = Object.freeze([
  Object.freeze(['ENOENT|is not recognized|command not found|cannot find the file', "This PC has no ssh program. Install the OpenSSH client."]),
  Object.freeze(['Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED|No .* host key is known', "Run ssh {user}@{host} here once to trust {host}."]),
  Object.freeze(['Permission denied|Too many authentication failures', "{host} refused this PC's key. Add it to authorized_keys there."]),
  Object.freeze(['Could not resolve hostname|Name or service not known|nodename nor servname|No such host', "Can't find {host}. Check the address."]),
  Object.freeze(['Connection refused', "SSH is off on {host}. Turn on Remote Login or OpenSSH Server."]),
  Object.freeze(['timed out|No route to host|Network is unreachable|Connection reset|Connection closed', "Can't reach {host}. Is it on?"]),
]);

/**
 * What the person is told when no MACHINES_SSH_FAILURES pattern matches.
 * Why: One short line that says how to see the reason.
 */
export const MACHINES_SSH_FAILURES_TEXT = 'SSH failed. Run ssh {user}@{host} here to see why.';

/**
 * Why a machine paired by code has no Studio link yet; {machine} is its name.
 *
 * Why: A machine paired by code is reached only through its gateway app's device link (src/machines/deviceLink.js, on DEVICES_PORT); while the app is not connected the machine is down with this reason, and it comes back by itself when the app reconnects.
 * v2: lib/devices.js (devices connected their RAG client over ws://<hub>:4760/devices)
 * Applies to: Devices, Settings, gateway_status
 */
export const MACHINES_DEVICE_LINK_WAITING_MESSAGE = "machine '{machine}' is reached through its gateway app, which is not connected to the hub";
