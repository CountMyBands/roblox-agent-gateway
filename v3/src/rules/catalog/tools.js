// @ts-check
// The tool catalog agents see: which tools are listed or refused, how
// Studio's own tools are reshaped before agents get them. One rule per
// policy, not one per tool; tool timeouts are in health.js and playtests.js.
// v2: server.js tools(), callUnified() and /api/tools.
import { defineRule, t } from '../define.js';

const group = 'tools';

export default [
  // ------------------------------------------------------------ disabling
  defineRule({
    id: 'tools.disabled', title: 'Tools turned off', group,
    type: t.list('string'), default: [], scopes: ['machine'],
    why: 'Tools the user does not want agents to call: off everywhere at the global level, or on one machine at the machine level. A call to one is refused.',
    agentText: "Tool '{tool}' is disabled in Roblox Agent Gateway.",
    appliesTo: ['Tools'],
    v2: 'server.js:2444,2477-2479,2606-2614,3042-3044 (config.disabledTools; per machine as "<machine>:<tool>")',
  }),
  defineRule({
    id: 'tools.hideOnlyWhenOffEverywhere', title: 'Hide a tool only when every machine has it off', group,
    fixed: true,
    type: t.switch(), default: true, level: 'advanced',
    why: 'A tool turned off on one machine stays listed for the machines that still allow it; calls to the others are refused.',
    v2: 'server.js:2610-2613',
  }),
  defineRule({
    id: 'tools.disabled.dropUnknown', title: 'Forget turned-off tools nobody offers', group,
    fixed: true,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Saving the Tools page keeps only names some connected machine or the gateway provides.',
    v2: 'server.js:3166-3173',
  }),
  defineRule({
    id: 'tools.shadowed', title: "Studio tools replaced by the gateway's", group,
    type: t.list('string'), default: ['upload_image'], safetyRail: true,
    why: "Roblox's own upload_image uploads from a URL as the Studio's user with no approval, so it is turned off once in favour of upload_images; the user can turn it back on.",
    appliesTo: ['upload_image', 'upload_images'],
    v2: 'server.js:167-170,791-794 (assets.shadowedBackendTools)',
  }),

  // -------------------------------------------------------- the catalog
  defineRule({
    id: 'tools.listOfflineMachines', title: "List tools of machines that are down", group,
    fixed: true,
    type: t.switch(), default: true, level: 'advanced', applies: 'machine-reconnect',
    why: "Each machine's last tool list is cached on disk, so agents keep seeing its tools while it reconnects.",
    v2: 'server.js:1494-1497 (cache/<machine>.tools.json)',
  }),
  defineRule({
    id: 'tools.schemaSource', title: 'Whose version of a shared tool agents see', group,
    fixed: true,
    type: t.choice(['firstEnabledMachine']), default: 'firstEnabledMachine', level: 'advanced',
    why: 'Machines on different Studio versions can describe one tool differently; the first enabled machine in the list wins.',
    v2: 'server.js:2547-2549',
  }),
  defineRule({
    id: 'tools.legacyHidden', title: 'Legacy Studio tools never listed', group,
    fixed: true,
    type: t.list('string'), default: ['set_active_studio'], level: 'platform',
    why: 'An old Studio pointer tool cannot be routed per call; the machine logs a warning to update Studio.',
    v2: 'server.js:1556-1560,2553',
  }),
  defineRule({
    id: 'tools.requireTargetStudioId', title: 'Every Studio tool takes target_studio_id', group,
    fixed: true,
    type: t.switch(), default: true, level: 'platform',
    why: "Routing is stateless: the gateway adds a required target_studio_id to every forwarded tool and fills in Studio's own studio_id from it.",
    agentText: "Machine-prefixed Studio id from list_roblox_studios, e.g. '{hubName}:<id>'.",
    v2: 'server.js:2589-2604',
  }),
  defineRule({
    id: 'tools.listStudios.replaceSchema', title: 'Simplify list_roblox_studios', group,
    fixed: true,
    type: t.switch(), default: true, level: 'advanced',
    why: "Studio's own parameters are dropped for one compact switch, and the description names the machines.",
    agentText: 'Open Studios on every machine ({machines}) with the target_studio_id each Studio call takes; notes explains the flags.',
    appliesTo: ['list_roblox_studios'],
    learnedFrom: { ref: '1a76bfc' },
    v2: 'server.js:2554-2558',
  }),
  defineRule({
    id: 'tools.skills.loadOnDemand', title: 'Load Roblox skill tools on demand', group,
    fixed: true,
    type: t.switch(), default: true, level: 'advanced',
    why: "Studio marks its skill tools always-loaded; stripping that and shortening their text cut each agent's always-loaded tool text from about 4,700 to 500 characters.",
    appliesTo: ['list_roblox_skills', 'get_roblox_skill'],
    learnedFrom: { ref: '1a76bfc' },
    v2: 'server.js:2559-2572',
  }),
  defineRule({
    id: 'tools.skills.listDescription', title: 'list_roblox_skills description', group,
    fixed: true,
    type: t.text(), level: 'advanced',
    default: 'List the Roblox skills (current guides to Roblox APIs and workflows) in a Studio. Load one with get_roblox_skill before Roblox work it covers.',
    why: 'The short description used once the tool is no longer always-loaded.',
    appliesTo: ['list_roblox_skills'],
    v2: 'server.js:2563',
  }),
  defineRule({
    id: 'tools.skills.getDescription', title: 'get_roblox_skill description', group,
    fixed: true,
    type: t.text(), level: 'advanced',
    default: 'Load one Roblox skill by name (from list_roblox_skills) and follow it.',
    why: 'The short description used once the tool is no longer always-loaded.',
    appliesTo: ['get_roblox_skill'],
    v2: 'server.js:2564',
  }),
  defineRule({
    id: 'tools.console.filters', title: 'Add filters to get_console_output', group,
    fixed: true,
    type: t.switch(), default: true, level: 'advanced',
    why: 'errors_only, warnings, since and tail are filtered by the gateway, so agents read only the lines they need.',
    appliesTo: ['get_console_output'],
    learnedFrom: { ref: '1a76bfc' },
    v2: 'server.js:2573-2583',
  }),
  defineRule({
    id: 'tools.startStopPlay.descriptionSuffix', title: 'Added to start_stop_play', group,
    fixed: true,
    type: t.text(), level: 'advanced',
    default: "Queue with wait_for_playtest before starting. Refused at once ('refused', reason 'play_disabled', final) where agentPlay: false.",
    why: 'Tells agents to queue first and that a Play-off refusal is final.',
    appliesTo: ['start_stop_play'],
    v2: 'server.js:2585',
  }),
  defineRule({
    id: 'tools.videoCapture.descriptionSuffix', title: 'Added to video_capture', group,
    fixed: true,
    type: t.text(), level: 'advanced',
    default: "Through the gateway: the stop's artifact paths are on the hub PC (the gateway copies the files there from the Studio's machine; machine_artifacts has the originals), and stopping play with start_stop_play stops a running recording first and keeps its result for your stop call.",
    why: 'Recordings are copied to the hub, and stopping play stops them first.',
    appliesTo: ['video_capture'],
    v2: 'server.js:2587',
  }),
  defineRule({
    id: 'tools.gatewayRestart.example', title: 'Machine-name example in gateway_restart', group,
    fixed: true,
    type: t.text(), default: "Machine name, e.g. '{hubName}'.", level: 'advanced',
    why: 'v2 used one particular machine name as the example; a placeholder shows the real hub.',
    appliesTo: ['gateway_restart'],
    v2: 'server.js:2623',
  }),
  defineRule({
    id: 'tools.gatewayStatus.hideCommands', title: 'gateway_status hides how machines are reached', group,
    fixed: true,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'Agents never see machine commands, ssh arguments, environment or process ids.',
    appliesTo: ['gateway_status'],
    v2: 'server.js:3052',
  }),

  // ------------------------------------------------------- observe or act
  defineRule({
    id: 'gateway.mode', title: 'What the gateway may do', group,
    type: t.choice(['observe', 'full']), default: 'observe', safetyRail: true, level: 'essential',
    why: 'While v3 is built beside the live gateway it only lists Studios and forwards read-only tools, because two gateways launching on one machine bring back the sign-out race; cut-over sets it to full.',
    learnedFrom: { ref: 'docs/REBUILD-PLAN.md §6.3' },
    agentText: "Refused: this gateway is in observe mode and only forwards read-only tools. '{tool}' can launch, close, play, edit or upload, so it was not sent.",
    appliesTo: ['tools'],
    v2: 'none: new in v3 (v2 always acts in full)',
  }),
  defineRule({
    id: 'gateway.readOnlyTools', title: 'Tools that only read', group,
    fixed: true,
    type: t.list('string'), level: 'advanced',
    default: [
      'list_roblox_studios', 'get_studio_state', 'get_console_output', 'inspect_instance',
      'search_game_tree', 'script_read', 'script_search', 'script_grep', 'screen_capture',
      'list_plugin_actions', 'list_roblox_skills', 'get_roblox_skill', 'http_get', 'search_asset',
      'wait_job_finished', 'gateway_status', 'asset_context', 'asset_request_status', 'rojo_projects',
      'list_devices',
    ],
    why: 'The only tools observe mode forwards: Studio marks these read-only, and the gateway ones only report; anything not listed counts as a change.',
    appliesTo: ['tools'],
    v2: 'Studio tool catalog (cache/<machine>.tools.json readOnlyHint: true) plus server.js:105-111 gateway reads',
  }),

  // --------------------------------------------------------------- intent
  defineRule({
    id: 'tools.intent.required', title: 'Calls that change things need an intent', group,
    type: t.switch(), default: true, level: 'advanced',
    why: 'Each call carries one sentence on why, which the user reads in History.',
    agentText: "One specific sentence on why you make this call, shown to the user in History, e.g. 'Check the door opens'.",
    appliesTo: ['History'],
    v2: 'server.js:99-126',
  }),
  defineRule({
    id: 'tools.intent.optionalFor', title: 'Read-only tools that need no intent', group,
    fixed: true,
    type: t.list('string'), level: 'advanced',
    default: [
      'list_roblox_studios', 'get_studio_state', 'get_console_output', 'inspect_instance',
      'search_game_tree', 'script_read', 'script_search', 'script_grep', 'screen_capture',
      'list_plugin_guis', 'capture_plugin_gui', 'http_get', 'search_asset', 'skill',
      'gateway_status', 'asset_context', 'asset_request_status', 'wait_job_finished', 'rojo_projects',
      'list_devices',
    ],
    why: 'Reads change nothing, so an intent is optional; History also counts these as reads.',
    appliesTo: ['History'],
    v2: 'server.js:102-108,849',
  }),
];
