// @ts-check
// Fixed values for tools: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/tools.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.
import { GATEWAY_RELEASE } from './app.js';

// ------------------------------------------------------------ disabling

/**
 * Hide a tool only when every machine has it off.
 *
 * Why: A tool turned off on one machine stays listed for the machines that still allow it; calls to the others are refused.
 * v2: server.js:2610-2613
 * Was the fixed rule tools.hideOnlyWhenOffEverywhere.
 */
export const TOOLS_HIDE_ONLY_WHEN_OFF_EVERYWHERE = true;


// -------------------------------------------------------- the catalog

/**
 * List tools of machines that are down.
 *
 * Why: Each machine's last tool list is cached on disk, so agents keep seeing its tools while it reconnects.
 * v2: server.js:1494-1497 (cache/<machine>.tools.json)
 * Was the fixed rule tools.listOfflineMachines.
 */
export const TOOLS_LIST_OFFLINE_MACHINES = true;

/**
 * Whose version of a shared tool agents see.
 *
 * Why: Machines on different Studio versions can describe one tool differently; the first enabled machine in the list wins.
 * v2: server.js:2547-2549
 * Was the fixed rule tools.schemaSource.
 */
export const TOOLS_SCHEMA_SOURCE = 'firstEnabledMachine';

/**
 * Legacy Studio tools never listed.
 *
 * Why: An old Studio pointer tool cannot be routed per call; the machine logs a warning to update Studio.
 * v2: server.js:1556-1560,2553
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule tools.legacyHidden.
 */
export const TOOLS_LEGACY_HIDDEN = Object.freeze(['set_active_studio']);

/**
 * Every Studio tool takes target_studio_id.
 *
 * Why: Routing is stateless: the gateway adds a required target_studio_id to every forwarded tool and fills in Studio's own studio_id from it.
 * v2: server.js:2589-2604
 * Platform fact (Studio, Roblox or the OS).
 * Agents are told: TOOLS_REQUIRE_TARGET_STUDIO_ID_TEXT.
 * Was the fixed rule tools.requireTargetStudioId.
 */
export const TOOLS_REQUIRE_TARGET_STUDIO_ID = true;

/**
 * Studio tools that read Roblox's own guides, the same in every Studio: target_studio_id may be left out, and any open
 * Studio answers, one on the hub only when no other machine has one.
 *
 * Why: get_best_practices was refused 16 times in two days (2026-12-31) for an id that changes nothing in its answer.
 */
export const TOOLS_ANY_STUDIO = Object.freeze(['get_best_practices', 'list_roblox_skills', 'get_roblox_skill']);

/**
 * What agents are told when TOOLS_REQUIRE_TARGET_STUDIO_ID acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule tools.requireTargetStudioId.
 */
export const TOOLS_REQUIRE_TARGET_STUDIO_ID_TEXT = "Machine-prefixed Studio id from list_roblox_studios, e.g. '{hubName}:<id>'.";

/**
 * Simplify list_roblox_studios.
 *
 * Why: Studio's own parameters are dropped for one compact switch, and the description names the machines.
 * v2: server.js:2554-2558
 * Learned from: 1a76bfc
 * Applies to: list_roblox_studios
 * Agents are told: TOOLS_LIST_STUDIOS_REPLACE_SCHEMA_TEXT.
 * Was the fixed rule tools.listStudios.replaceSchema.
 */
export const TOOLS_LIST_STUDIOS_REPLACE_SCHEMA = true;

/**
 * What agents are told when TOOLS_LIST_STUDIOS_REPLACE_SCHEMA acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule tools.listStudios.replaceSchema.
 */
export const TOOLS_LIST_STUDIOS_REPLACE_SCHEMA_TEXT = 'Open Studios on every machine ({machines}) with the target_studio_id each Studio call takes; notes explains the flags.';

/**
 * Load Roblox skill tools on demand.
 *
 * Why: Studio marks its skill tools always-loaded; stripping that and shortening their text cut each agent's always-loaded tool text from about 4,700 to 500 characters.
 * v2: server.js:2559-2572
 * Learned from: 1a76bfc
 * Applies to: list_roblox_skills, get_roblox_skill
 * Was the fixed rule tools.skills.loadOnDemand.
 */
export const TOOLS_SKILLS_LOAD_ON_DEMAND = true;

/**
 * list_roblox_skills description.
 *
 * Why: The short description used once the tool is no longer always-loaded.
 * v2: server.js:2563
 * Applies to: list_roblox_skills
 * Was the fixed rule tools.skills.listDescription.
 */
export const TOOLS_SKILLS_LIST_DESCRIPTION = 'List the Roblox skills (current guides to Roblox APIs and workflows) in a Studio. Load one with get_roblox_skill before Roblox work it covers.';

/**
 * get_roblox_skill description.
 *
 * Why: The short description used once the tool is no longer always-loaded.
 * v2: server.js:2564
 * Applies to: get_roblox_skill
 * Was the fixed rule tools.skills.getDescription.
 */
export const TOOLS_SKILLS_GET_DESCRIPTION = 'Load one Roblox skill by name (from list_roblox_skills) and follow it.';

/**
 * Add filters to get_console_output.
 *
 * Why: errors_only, warnings, since and tail are filtered by the gateway, so agents read only the lines they need.
 * v2: server.js:2573-2583
 * Learned from: 1a76bfc
 * Applies to: get_console_output
 * Was the fixed rule tools.console.filters.
 */
export const TOOLS_CONSOLE_FILTERS = true;

/**
 * Added to start_stop_play.
 *
 * Why: Tells agents to queue first and that a Play-off refusal is final.
 * v2: server.js:2585
 * Applies to: start_stop_play
 * Was the fixed rule tools.startStopPlay.descriptionSuffix.
 */
export const TOOLS_START_STOP_PLAY_DESCRIPTION_SUFFIX = "Queue with wait_for_playtest before starting. Refused at once ('refused', reason 'play_disabled', final) where agentPlay: false.";

/**
 * Added to screen_capture.
 *
 * Why: Studio's own screen_capture renders without BillboardGuis (loot labels, ProximityPrompt billboards, any BillboardGui, even AlwaysOnTop), in Play too, and has no option for them; the OS window capture does show them.
 * v2: none
 * Applies to: screen_capture, machine_screenshot
 * Learned from: Jungle Base workers, 2026-12-05 (a red AlwaysOnTop BillboardGui missing from a Mac copy's capture at 09:36)
 */
export const TOOLS_SCREEN_CAPTURE_DESCRIPTION_SUFFIX = 'It leaves out BillboardGuis (name labels, ProximityPrompt billboards and the like), in Play too. To see those, use machine_screenshot on the same Studio (the OS window, on a Mac running the gateway app).';

/**
 * Added to video_capture.
 *
 * Why: Recordings are copied to the hub, and stopping play stops them first.
 * v2: server.js:2587
 * Applies to: video_capture
 * Was the fixed rule tools.videoCapture.descriptionSuffix.
 */
export const TOOLS_VIDEO_CAPTURE_DESCRIPTION_SUFFIX = "Through the gateway: the stop's artifact paths are on the PC you run on (the gateway copies the files there from the Studio's machine; machine_artifacts has the originals), and stopping play with start_stop_play stops a running recording first and keeps its result for your stop call.";

/**
 * Machine-name example in gateway_restart.
 *
 * Why: v2 used one particular machine name as the example; a placeholder shows the real hub.
 * v2: server.js:2623
 * Applies to: gateway_restart
 * Was the fixed rule tools.gatewayRestart.example.
 */
export const TOOLS_GATEWAY_RESTART_EXAMPLE = "Machine name, e.g. '{hubName}'.";

/**
 * gateway_status hides how machines are reached.
 *
 * Why: Agents never see machine commands, arguments, environment or process ids.
 * v2: server.js:3052
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: gateway_status
 * Was the fixed rule tools.gatewayStatus.hideCommands.
 */
export const TOOLS_GATEWAY_STATUS_HIDE_COMMANDS = true;

// ------------------------------------------------------- observe or act

/**
 * Tools that only read.
 *
 * Why: The only tools observe mode forwards: Studio marks these read-only, and the gateway ones only report; anything not listed counts as a change.
 * v2: Studio tool catalog (cache/<machine>.tools.json readOnlyHint: true) plus server.js:105-111 gateway reads
 * Applies to: tools
 * Was the fixed rule gateway.readOnlyTools.
 */
export const GATEWAY_READ_ONLY_TOOLS = Object.freeze([
  'list_roblox_studios',
  'get_studio_state',
  'get_console_output',
  'inspect_instance',
  'search_game_tree',
  'search_place_file',
  'script_read',
  'script_search',
  'script_grep',
  'screen_capture',
  'list_plugin_actions',
  'list_roblox_skills',
  'get_roblox_skill',
  'http_get',
  'search_asset',
  'wait_job_finished',
  'gateway_status',
  'asset_context',
  'asset_request_status',
  'rojo_projects',
  'list_devices',
  'settings_list',
  'settings_get',
]);

// --------------------------------------------------------------- intent

/**
 * Read-only tools that need no intent.
 *
 * Why: Reads change nothing, so an intent is optional; History also counts these as reads.
 * v2: server.js:102-108,849
 * Applies to: History
 * Was the fixed rule tools.intent.optionalFor.
 */
export const TOOLS_INTENT_OPTIONAL_FOR = Object.freeze([
  'list_roblox_studios',
  'get_studio_state',
  'get_console_output',
  'inspect_instance',
  'search_game_tree',
  'search_place_file',
  'script_read',
  'script_search',
  'script_grep',
  'screen_capture',
  'list_plugin_guis',
  'capture_plugin_gui',
  'http_get',
  'search_asset',
  'skill',
  'gateway_status',
  'asset_context',
  'asset_request_status',
  'wait_job_finished',
  'rojo_projects',
  'list_devices',
  'settings_list',
  'settings_get',
]);

// ------------------------------------------- settings cut on 2026-12-04
// The user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * Studio tools replaced by the gateway's.
 *
 * Why: Roblox's own upload_image uploads from a URL as the Studio's user with no approval, so the gateway never lists it and refuses every call to it; agents upload with upload_images, which waits for approval. Nobody can turn it back on (v2's dashboard could).
 * Same for everyone: Roblox's upload_image skips the approval gate, so it is always replaced by upload_images.
 * v2: server.js:167-170,791-794 (assets.shadowedBackendTools)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: upload_image, upload_images
 * Was the rule tools.shadowed (a setting until 2026-12-04).
 */
export const TOOLS_SHADOWED = Object.freeze(['upload_image']);

/**
 * Tools that start OFF in the Tools grid (tools.disabled's default, and added once to a saved list by rules.json schema 6): Studio's
 * AI generate tools, which create assets on Roblox under whatever account Studio is signed into with no key, screening or approval
 * (auto_setup_avatar rigs and uploads an avatar's parts; segment_mesh makes new meshes from one), and subagent, Studio's own
 * Assistant, which can call them inside Studio. They are ordinary tool switches: agents don't see them and calls get the usual
 * tool-off refusal; a person can turn one on in Settings > Tools.
 *
 * Why: the user (2026-12-06): "don't make this a setting, the relevant tools should just be off by default.... you can block subagent
 * too but not execute luau".
 * Learned from: 2026-12-06, the user via the orchestrator
 * Applies to: the tools listed here; execute_luau, wait_job_finished and store_image stay on
 */
export const TOOLS_OFF_BY_DEFAULT = Object.freeze([
  'auto_setup_avatar', 'generate_animation', 'generate_avatar', 'generate_material', 'generate_mesh', 'generate_procedural_model',
  'generate_scene', 'generate_texture', 'segment_mesh', 'subagent',
]);

/**
 * What the gateway may do.
 *
 * Why: While v3 is built beside the live gateway it only lists Studios and forwards read-only tools, because two gateways launching on one machine bring back the sign-out race; cut-over sets it to full.
 * Same for everyone: a build phase, not a preference: observe while v3 runs beside v2, full from the cut-over.
 * v2: none: new in v3 (v2 always acts in full)
 * Learned from: the rebuild plan §6.3
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: tools
 * Agents are told: GATEWAY_MODE_TEXT.
 * The cut-over commit makes this 'full' (GATEWAY_RELEASE). Until then a gateway built for a
 * test or a dev run may pass its own mode (createGateway({mode}), new
 * Router({mode})); the router holds it as router.mode and everything reads it there.
 * Was the rule gateway.mode (a setting until 2026-12-04).
 */
export const GATEWAY_MODE = GATEWAY_RELEASE ? 'full' : 'observe';

/**
 * What agents are told when GATEWAY_MODE acts; {placeholders} are filled in at runtime.
 * Was the agentText of the rule gateway.mode.
 */
export const GATEWAY_MODE_TEXT = "Refused: this gateway is in observe mode and only forwards read-only tools. '{tool}' can launch, close, play, edit or upload, so it was not sent.";

/**
 * Calls that change things need an intent.
 *
 * Why: Each call carries one sentence on why, which the user reads in History.
 * Same for everyone: every call carries the reason the user reads in History.
 * v2: server.js:99-126
 * Applies to: History
 * Agents are told: TOOLS_INTENT_REQUIRED_TEXT.
 * Was the rule tools.intent.required (a setting until 2026-12-04).
 * Doc-only: always on: src/core/router.js adds intent to every listed tool (TOOLS_INTENT_REQUIRED_TEXT).
 */
export const TOOLS_INTENT_REQUIRED = true;

/**
 * What agents are told when TOOLS_INTENT_REQUIRED acts; {placeholders} are filled in at runtime.
 * Was the agentText of the rule tools.intent.required.
 */
export const TOOLS_INTENT_REQUIRED_TEXT = "One specific sentence on why you make this call, shown to the user in Activity, e.g. 'Check the door opens'.";

/**
 * Gateway tools that name their machine in a `machine` argument rather than a target_studio_id.
 *
 * Why: a machine's own tool switches (tools.disabled on that machine) must also stop these tools there; without a target_studio_id the router reads the machine from this argument. open_test_copy's automatic pick also passes over a machine where it is off. The gateway's own launches (restarting a Studio it opened) do not go through the router, so they keep working.
 * Same for everyone: which tools take a machine argument is fixed by their schemas.
 * v2: server.js:1963-1967 (backend openPlace: false stopped both tools per machine; v3 uses the machine's tool switches instead)
 * Learned from: the user, 2026-12-04: "Per-machine tool switches take over" (machines.allowOpenPlace removed)
 * Applies to: open_place, open_test_copy, run_blender, open_blender
 */
export const TOOLS_MACHINE_ARGUMENT = Object.freeze(['open_place', 'open_test_copy', 'run_blender', 'open_blender']);

/**
 * Each tool's name in plain English, as Settings shows it above the tool's id.
 *
 * Why: tool ids (start_stop_play, open_test_copy) are what agents call, not what a person reads; every tool list in Settings (All machines and each machine page) shows this name on top and the id in small grey monospace under it. A tool missing here shows its id with the underscores turned into spaces.
 * Same for everyone: names of the tools, not a preference.
 * v2: none: v2's dashboard showed only the ids
 * Learned from: the user, 2026-12-04: "the tool should read as basic English with the tool ID identifier thing underneath it"
 * Applies to: the Settings tool lists (GET /api/tools names)
 */
export const TOOLS_PLAIN_NAMES = Object.freeze({
  asset_context: 'Read upload context',
  asset_request_status: 'Check an upload request',
  auto_setup_avatar: 'Set up an avatar',
  blender_result: 'Read a Blender job',
  cancel_asset_request: 'Cancel an upload request',
  character_navigation: 'Walk the character',
  close_studio: 'Close a Studio window',
  copy_instance: 'Copy objects',
  create_skill: 'Create a skill',
  edit_skill: 'Edit a skill',
  execute_luau: 'Run Luau code',
  gateway_restart: 'Restart a machine',
  gateway_status: 'Check the gateway',
  generate_animation: 'Generate an animation',
  generate_avatar: 'Generate an avatar',
  generate_material: 'Generate a material',
  generate_mesh: 'Generate a mesh',
  generate_procedural_model: 'Generate a model',
  generate_scene: 'Generate a scene',
  generate_texture: 'Generate a texture',
  get_console_output: 'Read the Output window',
  get_roblox_skill: 'Load a skill',
  get_studio_state: "Check Studio's mode",
  http_get: 'Fetch a web page',
  insert_asset: 'Insert a catalog asset',
  insert_instance: 'Insert a model file',
  inspect_instance: 'Inspect an object',
  list_devices: 'List devices',
  list_plugin_actions: 'List plugin actions',
  list_roblox_skills: 'List skills',
  list_roblox_studios: 'List open Studios',
  machine_screenshot: 'Screenshot a machine',
  multi_edit: 'Edit a script',
  open_blender: 'Open a Blender',
  open_cloud_invoke: 'Call Open Cloud',
  open_place: 'Open a place',
  open_plugin: 'Open a plugin',
  open_test_copy: 'Open a test copy',
  sync_test_copy: 'Sync a test copy',
  paste_instance: 'Paste objects',
  report_gateway_problem: 'Report a gateway problem',
  rojo_connect: 'Connect Rojo',
  rojo_project: 'Read a Rojo project',
  rojo_projects: 'List Rojo projects',
  run_blender: 'Run a Blender job',
  run_playtest: 'Run scripted tests',
  playtest_result: 'Read a test run',
  save_image: 'Save an image',
  save_instances: 'Save objects as files',
  save_place: 'Save the place',
  screen_capture: 'Screenshot Studio',
  script_grep: 'Search script text',
  script_read: 'Read a script',
  script_search: 'Find scripts',
  search_asset: 'Search the catalog',
  search_place_file: 'Look inside a saved place',
  search_game_tree: 'Search the Explorer',
  segment_mesh: 'Split a mesh',
  set_emulated_device: 'Emulate a device',
  start_stop_play: 'Start or stop Play',
  store_image: 'Store an image',
  subagent: 'Run a helper agent',
  submit_feedback: 'Send feedback to Roblox',
  update_badges: 'Update badges',
  update_game_passes: 'Update game passes',
  update_products: 'Update products',
  upload_animations: 'Upload animations',
  upload_audios: 'Upload audio',
  upload_badges: 'Upload badges',
  upload_game_passes: 'Upload game passes',
  upload_images: 'Upload images',
  upload_meshes: 'Upload meshes',
  upload_models: 'Upload models',
  upload_products: 'Upload products',
  upload_videos: 'Upload videos',
  user_keyboard_input: 'Type in the game',
  user_mouse_input: 'Click in the game',
  video_capture: 'Record video',
  wait_for_playtest: 'Wait for a playtest turn',
  wait_job_finished: 'Wait for a generation',
});

// ------------------------------------------------------------ whose fault a failed call was (src/core/fault.js)

/**
 * The faults a History record can name: none (the call did not fail), yours (the calling agent's input or its own
 * code), user (a setting or choice of the user's), gateway (the gateway, its links or its capacity), roblox (Studio,
 * StudioMCP or Roblox's services).
 *
 * Why: isError alone counted a run_playtest that found a failing test, an agent's bad argument and a crashed Studio
 * the same; the failure gate counts gateway + roblox per tool, so each History record says whose it was.
 * Same for everyone: the classes of the failure gate.
 * v2: none (v2 kept isError only)
 * Learned from: the 10x plan D2, 2026-12-11 (diagnosis: 1,314 "errors" were run_playtest reads of runs whose tests failed)
 * Applies to: History (history.jsonl), every tool
 */
export const TOOLS_FAULTS = Object.freeze(['none', 'yours', 'user', 'gateway', 'roblox']);

/**
 * A failed call's fault when nothing marked it and no TOOLS_FAULT_PATTERNS matches.
 *
 * Why: the router marks Studio's own error answers (yours, unless a pattern says roblox), its refusals, timeouts and
 * broken links where they start; what is left is a gateway feature's own failure, counted against the gateway until
 * its text shows it is someone else's (History keeps the first DATA_HISTORY_ERROR_CHARS of it to tell).
 * Same for everyone: a classification, not a preference.
 * v2: none
 * Learned from: the 10x plan D2, 2026-12-11
 * Applies to: History
 */
export const TOOLS_FAULT_DEFAULT = 'gateway';

/**
 * A refusal by a setting (a Decision naming a rule) is the user's: they set it.
 *
 * Why: tools.disabled, machines.enabled and the like are the user's own choices; TOOLS_FAULT_BY_REASON names the
 * exceptions.
 * Same for everyone: a classification, not a preference.
 * v2: none
 * Learned from: the 10x plan D2, 2026-12-11
 * Applies to: History
 */
export const TOOLS_FAULT_RULE_REFUSAL = 'user';

/**
 * A refusal's fault by the reason it names (a constant's 'area.NAME' or a rule id), where TOOLS_FAULT_RULE_REFUSAL or
 * the text would say otherwise.
 *
 * Why: a missing target, a tool the machine lacks, a wrong file name or a window that isn't the caller's to close is the
 * caller's mistake; an update holding calls, a full machine or one that can't take work yet is the gateway's; a
 * signed-out Studio, unsaved work and observe mode need the user.
 * Same for everyone: a classification, not a preference.
 * v2: none
 * Learned from: the 10x plan D2, 2026-12-11
 * Applies to: History
 */
export const TOOLS_FAULT_BY_REASON = Object.freeze({
  'tools.TOOLS_REQUIRE_TARGET_STUDIO_ID': 'yours',
  'tools.TOOLS_SHADOWED': 'yours',
  'agentText.AGENT_TEXT_REFUSALS_TOOL_NOT_ON_MACHINE': 'yours',
  'app.APP_UPDATE_WAITS_FOR_PLAYTESTS': 'gateway',
  'tools.GATEWAY_MODE': 'user',
  'health.HEALTH_QUARANTINE_AFTER': 'roblox',
  'capture.IMAGES_SAVE_IMAGE_EXTENSIONS': 'yours',
  'capture.IMAGES_SAVE_IMAGE_OVERWRITE_NEEDS_FLAG': 'yours',
  'capture.IMAGES_SAVE_IMAGE_SOURCE_MUST_BE_SAVED': 'yours',
  'launches.STUDIO_CLOSE_GATEWAY_OPENED_ONLY': 'yours',
  'launches.STUDIO_CLOSE_NOT_DURING_PLAYTEST': 'yours',
  'launches.STUDIO_CLOSE_UNSAVED_CHECK': 'user',
  'launches.STUDIO_LAUNCH_REFUSE_UNKNOWN_UNIVERSE': 'yours',
  'launches.STUDIO_LAUNCH_VALIDATE_ARGS': 'yours',
  'signIn.SIGN_IN_REFUSE_LAUNCHES': 'user',
  'testCopies.TEST_COPIES_ONLY_PROJECT_PLACES': 'yours',
  'testCopies.TEST_COPIES_PLACE_FILE_HUB_ONLY': 'yours',
  'testCopies.TEST_COPIES_PLACE_FILE_MATCHES_PROJECT': 'yours',
  'testCopies.TEST_COPIES_PLACE_ID_FROM_PROJECT': 'yours',
  'testCopies.maxPerMachine': 'gateway',
  'devices.DEVICES_UNANSWERED_SKIPS_PLAYTESTS': 'gateway',
  'machines.hub': 'gateway',
  'machines.staleLinkRestart': 'gateway',
  'playtests.PLAYTESTS_MACHINE_NEEDS_TOOL': 'gateway',
});

/**
 * A failed call's fault by its text, first match wins, when nothing marked it: [fault, pattern (case-insensitive)].
 *
 * Why: most feature answers are not marked where they start yet; their wording says whose they are (a timed-out or
 * crashed Studio is Roblox's, a dropped link or a full machine the gateway's, a bad argument or a Luau error the
 * caller's). A Studio error answer no pattern matches is the caller's (the router marks it so). A gateway feature gives
 * its own `fault` where the failure is made; a pattern is for words that are Studio's or Roblox's own.
 * Same for everyone: a classification, not a preference.
 * v2: none
 * Learned from: the 10x plan D2, 2026-12-11 (thread errors in diagnosis.md)
 * Applies to: History
 */
export const TOOLS_FAULT_PATTERNS = Object.freeze([
  ['roblox', String.raw`got no answer from|stopped answering|went away|did not respond within|no answer within|not responding|quarantined|Studio disconnected|quit unexpectedly|crashed|hasn't finished yet|Place is not open|Target is not reachable|No OnInvoke handler|another screen_capture was still in progress|access token was rejected|HTTP 5\d\d|Roblox (?:is down|returned an error|service)`],
  ['gateway', String.raw`^Gateway could not run|is not connected|link (?:broke|is down)|waits for its link|limit reached|waiting ahead|gateway restarted|update is waiting|could not save`],
  ['user', String.raw`has not been granted|turned off|declined|rejected by the user|agentPlay: false|Playtests here is off|in (?:Playtests?|Off|Editing|Developer) mode|in Playtests? or Both mode`],
  ['yours', String.raw`\bInvalid |needs an? |has no child '|^Name the|No run_playtest|No Rojo project|no machine is named|is not enabled in the gateway|Only the session|already ended|must be|is \d+ to \d+|not a valid|unknown (?:argument|tool|property|field)|attempt to (?:index|call|perform|compare|concatenate)|:\d+: |SyntaxError|Expected .+ got`],
]);

// ------------------------------------------------------------ settings over MCP (src/core/settings.js)

/** What an agent is told when it tries to change a safety rail (a rule marked safetyRail in src/rules/catalog/). */
export const SETTINGS_AGENTS_SAFETY_RAIL_TEXT = "'{title}' ({rule}) is a safety rail: only the user changes it, in the dashboard's Settings. Tell the user what to change and why.";

/** What an agent is told when it tries to change a locked rule (lockedBy). */
export const SETTINGS_AGENTS_LOCKED_TEXT = "'{title}' ({rule}) is locked: only the user changes it, in the dashboard's Settings, after its warning. Tell the user what to change and why.";

/** What an undo answers when the setting no longer holds the value that change set: someone changed it since, and undoing would drop theirs. */
export const SETTINGS_CHANGED_SINCE_TEXT = "'{title}' was changed again since, so this was not undone.";

/**
 * Agents' MCP clients hear when the gateway's tool list changed: the gateway declares tools.listChanged and sends
 * notifications/tools/list_changed to a session whose list now differs from the one it last fetched, once per new
 * list, on its GET /mcp stream (as that stream opens, so after an update or a hub restart, and when the settings
 * change the list) and on the answer stream of its next tool call (src/core/toolListChanged.js). false: never told.
 *
 * Why: a client lists tools once, at the start of its session. On 2026-12-14 a worker's session started before
 *   publish_place shipped found no such tool ("No matching deferred tools found"), so every running worker needed a
 *   fresh session to use a new tool.
 * Learned from: orchestrator, 2026-12-14
 * Applies to: every agent session (POST and GET /mcp, and agents on paired devices)
 */
export const TOOLS_LIST_CHANGED_NOTIFY = true;

/**
 * The file in the gateway's data folder that keeps each session's last-fetched tool list (a signature, not the list),
 * so a gateway started by an update or a hub restart knows what each running session saw.
 * Applies to: TOOLS_LIST_CHANGED_NOTIFY
 */
export const TOOLS_LIST_CHANGED_FILE = 'mcp-tool-lists.json';

/**
 * A session whose list nobody fetched for this long is dropped from TOOLS_LIST_CHANGED_FILE when the gateway starts.
 *
 * Why: a session that ended without saying so (its client quit) would stay in the file for ever; an agent session
 *   lasting longer than this lists again when its client restarts it.
 * Applies to: TOOLS_LIST_CHANGED_NOTIFY
 */
export const TOOLS_LIST_CHANGED_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------- agents that may do more (src/core/agentAccess.js)

/**
 * The header an agent's key comes in, on every request to the agent endpoint.
 *
 * Why: its own header, so a paired machine's app can pass it on beside that machine's own sign-in, and a client that
 * knows nothing of it is simply an agent without extra powers.
 * v2: none: new in v3
 * Applies to: agent_access, machine_check, machine_fix, machine_command, machine_restart, settings_update, settings_revert
 */
export const TOOLS_ACCESS_KEY_HEADER = 'x-gateway-agent-key';

/**
 * Random bytes in an agent's key (hex, so twice as many characters).
 *
 * Why: 32 bytes cannot be guessed, as a device's token (DEVICES_TOKEN_BYTES).
 * v2: none: new in v3
 * Applies to: agent_access
 */
export const TOOLS_ACCESS_KEY_BYTES = 32;

/**
 * Where the agents with access are kept: one value in the secret store.
 *
 * Why: what an agent may do is not in a plain file, where an agent working on this PC could write itself more.
 * v2: none: new in v3
 * Safety rail: protects the user's machines and settings.
 * Applies to: agent_access, Settings
 */
export const TOOLS_ACCESS_SECRET_NAME = 'agents.access';

/**
 * The powers a person can give an agent, in the order Settings shows them: each one's name there and the line under it.
 *
 * Why: one switch each, so an agent that only watches never gets to run commands.
 * v2: none: new in v3
 * Learned from: the user, 2026-12-31: "We need to like give her some kind of special permission. Make it like a production app because we might have more agents in the future that might need to fix this kind of stuff"
 * Safety rail: protects the user's machines and settings.
 * Applies to: agent_access, Settings
 */
export const TOOLS_ACCESS_POWERS = Object.freeze({
  look: Object.freeze({ title: 'Look', line: 'Programs, memory, disk space and the app’s log.' }),
  fix: Object.freeze({ title: 'Fix', line: 'End a stuck Studio or Blender, restart the gateway app.' }),
  settings: Object.freeze({ title: 'Settings', line: 'Protected ones too. Never uploads or permissions.' }),
  commands: Object.freeze({ title: 'Commands', line: 'Run anything there, as the person signed in.' }),
  restart: Object.freeze({ title: 'Restart PC', line: 'Only while nobody uses it and nothing runs.' }),
});

/**
 * The settings no agent changes, whatever it was given: those whose id starts with one of these.
 *
 * Why: the rest can be put back with Undo. These decide who may do what (permissions, this access itself, the hub), what
 * reaches Roblox under the user's account and money (uploads, screening), and which tools and places the user keeps from
 * agents. A wrong port, a closed network or a tool turned off can also cut off every agent and paired app,
 * the one that changed it too, which then can't put it back.
 * v2: none: new in v3
 * Learned from: the user, 2026-12-07: a safety rail is changed "never by an agent"; 2026-12-31: an agent given Settings may, these excepted
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: settings_update, settings_revert, settings_list
 */
export const TOOLS_ACCESS_SETTINGS_NEVER = Object.freeze(['devices.can', 'devices.files.', 'devices.port', 'devices.allowLan', 'network.port', 'tools.disabled', 'machines.agentsMayFix', 'machines.hub', 'uploads.', 'screening.', 'studio.launch.agentsMayOpen', 'studio.launch.placesAgentsCantOpen', 'playtests.placesAgentsCantPlaytest']);

/**
 * How long a name people know an agent by may be (characters).
 *
 * Why: it is a name in a list, not a description.
 * v2: none: new in v3
 * Applies to: agent_access
 */
export const TOOLS_ACCESS_NAME_MAX_CHARS = 40;

/**
 * How much of an agent's reason for asking is kept (characters).
 *
 * Why: the person deciding reads a line or two.
 * v2: none: new in v3
 * Applies to: agent_access
 */
export const TOOLS_ACCESS_WHY_MAX_CHARS = 300;

/**
 * How many agents may wait for a first answer at once.
 *
 * Why: any agent can ask, and a list of dozens would hide the one that matters.
 * v2: none: new in v3
 * Applies to: agent_access
 */
export const TOOLS_ACCESS_ASK_MAX = 5;

/**
 * How long a first ask nobody answered keeps its name (ms).
 *
 * Why: an agent that gave up should not hold a place for ever; a week covers a holiday weekend.
 * v2: none: new in v3
 * Applies to: agent_access
 */
export const TOOLS_ACCESS_ASK_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** What an agent without a key is told when it needs a power. */
export const TOOLS_ACCESS_NO_KEY_TEXT = "This needs the power '{title}' ({power}), which a person gives one agent at a time. If it is your job, ask for it with agent_access; otherwise tell the user what you found.";

/** What an agent is told whose key nobody has. */
export const TOOLS_ACCESS_UNKNOWN_KEY_TEXT = 'The key you sent is not known: your access was removed, or the key is wrong. Tell the user. To ask again, call agent_access without the key.';

/** What a paused agent is told. */
export const TOOLS_ACCESS_PAUSED_TEXT = "'{name}' is paused: the user stopped your extra powers under Settings, Agent access. Do nothing that needs them.";

/** What an agent is told that has a key and not this power. */
export const TOOLS_ACCESS_NO_POWER_TEXT = "'{name}' does not have the power '{title}' ({power}). Ask for it with agent_access and say why, or tell the user.";

/** What an agent is told when its powers do not count on a machine. */
export const TOOLS_ACCESS_MACHINE_TEXT = "'{name}' may do this only on: {machines}. This is {where}.";

/** What an agent is told for a setting no agent changes. */
export const SETTINGS_AGENTS_NEVER_TEXT = "'{title}' ({rule}) is never changed by an agent, whatever access it has: only the user does, in the dashboard's Settings. Tell the user what to change and why.";
