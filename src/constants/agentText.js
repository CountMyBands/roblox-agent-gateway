// @ts-check
// Fixed values for agentText: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/agentText.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

// ---------------------------------------------------- the instructions

/**
 * Opening line.
 *
 * Why: Tells the agent what the gateway is and which machines it can reach.
 * v2: server.js:2704
 * Only told to agents; the gateway does not enforce it.
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.intro.
 */
export const AGENT_TEXT_INSTRUCTIONS_INTRO = 'Roblox Agent Gateway (RAG) bridges Roblox Studio on several machines into one tool set. Machines: {machines}.';

/**
 * How each machine is listed.
 *
 * Why: One entry per enabled machine, joined with ", "; {hubFlag} is ", hub" on the hub. The state is a snapshot from when the session started.
 * v2: server.js:1481-1484
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.machineEntry.
 */
export const AGENT_TEXT_INSTRUCTIONS_MACHINE_ENTRY = "'{name}' = {label} [{state}{hubFlag}]";

/**
 * When no machine is configured.
 *
 * Why: Stands in for {machines} on a gateway with no enabled machine.
 * v2: server.js:2704
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.noMachines.
 */
export const AGENT_TEXT_INSTRUCTIONS_NO_MACHINES = 'none configured';

/**
 * Hub name in the opening when there is none.
 *
 * Why: Stands in for {hub} in the hub sentence when no hub is configured.
 * v2: server.js:2704
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.hubUnnamedInIntro.
 */
export const AGENT_TEXT_INSTRUCTIONS_HUB_UNNAMED_IN_INTRO = "the gateway's own PC";

/**
 * Hub name in the rules when there is none.
 *
 * Why: Stands in for {hub} in the rule lines when no hub is configured.
 * v2: server.js:2701
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.hubUnnamed.
 */
export const AGENT_TEXT_INSTRUCTIONS_HUB_UNNAMED = 'the hub';

/**
 * {syncFirst} in AGENT_TEXT_INSTRUCTIONS_EDIT_WHERE_OPEN when the first machine in rojo.syncOrder is the hub (the
 * default); another machine first is named alone ('den').
 *
 * Why: Keeps the default line as it was: "the user's on the hub, 'win', first".
 * Applies to: MCP instructions
 */
export const AGENT_TEXT_INSTRUCTIONS_SYNC_FIRST_HUB = 'the hub, {hub},';

/**
 * Every call names its Studio.
 *
 * Why: Routing is stateless, so each call must say which Studio it is for; v2 hard-coded the example as one machine name.
 * v2: server.js:2700-2717 (instructions())
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.routing.
 */
export const AGENT_TEXT_INSTRUCTIONS_ROUTING = "Every Studio-bound call takes a target_studio_id from list_roblox_studios (machine-prefixed, e.g. '{hubName}:<id>'); nothing is remembered between calls.";

/**
 * The refusal for a call that named a machine by an old id (MACHINES_OLD_ID_REFUSED); {old}, {id}.
 * Applies to: every tool call
 */
export const AGENT_TEXT_MACHINE_RENAMED = "Machine '{old}' is now '{id}'. The old id no longer works: use '{id}' (list_roblox_studios has the new target_studio_ids).";

/**
 * Every call says why.
 *
 * Why: The user follows what agents do on the Activity page.
 * v2: server.js:2700-2717 (instructions())
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.intent.
 */
export const AGENT_TEXT_INSTRUCTIONS_INTENT = 'Every call also takes an intent: one specific sentence on why, which the user reads in Activity.';

/**
 * Heading before the rule lines.
 *
 * Why: Separates the overview from the rule lines, each of which follows as "- <sentence>".
 * v2: server.js:2700-2717 (instructions())
 * Only told to agents; the gateway does not enforce it.
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.rulesHeading.
 */
export const AGENT_TEXT_INSTRUCTIONS_RULES_HEADING = 'Rules:';

/**
 * Open and close Studio only through the gateway.
 *
 * Why: Launches are spaced and watched to protect the account; windows agents leave open pile up, and the user's own windows are theirs.
 * v2: server.js:2700-2717 (instructions())
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Only told to agents; the gateway does not enforce it.
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.openClose.
 */
export const AGENT_TEXT_INSTRUCTIONS_OPEN_CLOSE = "Open Studio only through open_place (or open_test_copy), never any other way. Close a window you opened with close_studio once you are done with it; leave the user's own Studios open unless they ask you to close one.";

/**
 * Agents leave the machine to open_place, which picks one nobody is using (features/launch/freeMachine.js).
 *
 * Why: Sent when there is more than one machine, so nothing opens on the PC someone works on (the user 2027-01-01).
 * v2: none
 * Applies to: MCP instructions
 */
export const AGENT_TEXT_INSTRUCTIONS_OPEN_PLACE_WHERE = "Leave out machine: open_place picks one nobody is using, and sends it a file from this PC. Name a machine only when the user asked for that one.";

/**
 * Playtests go only to machines that allow them.
 *
 * Why: Sent when two or more machines are in Playtests or Both mode (machines.mode, the only thing that decides where
 * playtests go, the hub like any machine); open_test_copy enforces it.
 * v2: server.js:2700-2717 (instructions())
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.playtestsWhere.
 */
export const AGENT_TEXT_INSTRUCTIONS_PLAYTESTS_WHERE = 'Playtests go to the machines in Playtests or Both mode, {playtestMachines}, never any other machine: leave out machine and open_test_copy picks one. If none of them can take a copy, wait and retry, or report the test as untested; open_test_copy refuses every other machine.';

/**
 * Playtests go only to the one machine that allows them.
 *
 * Why: Sent instead of AGENT_TEXT_INSTRUCTIONS_PLAYTESTS_WHERE when exactly one machine is in Playtests or Both mode: v2's own sentence (v2 had one playtest machine), with that machine's name filled in at runtime.
 * v2: server.js:2711 (instructions(), config.playtestMachine)
 * Learned from: parity gate P20 (2026-12-04)
 * Applies to: MCP instructions
 */
export const AGENT_TEXT_INSTRUCTIONS_PLAYTESTS_WHERE_ONE = 'Playtests go to {playtestMachines} only, the one machine in Playtests or Both mode, never any other machine: leave out machine and open_test_copy picks it. If {playtestMachines} is down, wait and retry, or report the test as untested; open_test_copy refuses every other machine.';

/**
 * No machine takes playtests.
 *
 * Why: Sent instead of the sentences above when no machine is in Playtests or Both mode: no test copy opens anywhere
 * (PLAYTESTS_NONE_ALLOWED_TEXT), so agents report tests as untested at once.
 * Applies to: MCP instructions
 */
export const AGENT_TEXT_INSTRUCTIONS_PLAYTESTS_NOWHERE = 'No machine takes playtests now (no machine is in Playtests or Both mode): open_test_copy and run_playtest refuse, so report tests as untested and tell the user.';

/**
 * Leave autoPick: false Studios alone.
 *
 * Why: Machines with autoPick off hold Studios people are using.
 * v2: server.js:2700-2717 (instructions())
 * Only told to agents; the gateway does not enforce it.
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.autoPickOff.
 */
export const AGENT_TEXT_INSTRUCTIONS_AUTO_PICK_OFF = 'Never playtest on an autoPick: false Studio unless the user asked.';

/**
 * Run independent tests in parallel.
 *
 * Why: Parallel copies finish testing sooner.
 * v2: server.js:2700-2717 (instructions())
 * Only told to agents; the gateway does not enforce it.
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.parallelTests.
 */
export const AGENT_TEXT_INSTRUCTIONS_PARALLEL_TESTS = "Run independent tests in parallel, each in its own copy; run them one after another only when one depends on another's result.";

/**
 * Queue before starting play.
 *
 * Why: Two agents starting play on one Studio collide; the queue gives each a turn.
 * v2: server.js:2700-2717 (instructions())
 * Only told to agents; the gateway does not enforce it.
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.queuePlay.
 */
export const AGENT_TEXT_INSTRUCTIONS_QUEUE_PLAY = 'Queue with wait_for_playtest before start_stop_play, and stop play as soon as you are done.';

/**
 * Drive playtests from inside Studio.
 *
 * Why: Studio's own input tools reach the game without touching the machine's real mouse and keyboard.
 * v2: server.js:2700-2717 (instructions())
 * Only told to agents; the gateway does not enforce it.
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.driveInsideStudio.
 */
export const AGENT_TEXT_INSTRUCTIONS_DRIVE_INSIDE_STUDIO = 'Drive a playtest only from inside Studio: click and type in the game with user_mouse_input and user_keyboard_input (instance_path aims at a GUI button), change the emulated device and orientation with set_emulated_device, and do the rest with execute_luau.';

/**
 * Never use the real mouse, keyboard or window focus.
 *
 * Why: People work on the machines where Studios run; taking their input or focus disrupts them. {occupied} is AGENT_TEXT_INSTRUCTIONS_OCCUPIED_SOMEONE, or AGENT_TEXT_INSTRUCTIONS_OCCUPIED_BY_OWNERS when the install's machines say whose they are.
 * v2: server.js:2700-2717 (instructions())
 * Learned from: 9b94652
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Only told to agents; the gateway does not enforce it.
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.noOsInput.
 */
export const AGENT_TEXT_INSTRUCTIONS_NO_OS_INPUT = "Never move a machine's real mouse or keyboard, click Studio's own UI, or bring a window to the front: {occupied}.";

/**
 * Who may be at the machines, when nothing says.
 *
 * Why: A fresh install knows nothing about who uses its machines, so it does not claim anyone does.
 * v2: none (v2 always said v2's own words; AGENT_TEXT_INSTRUCTIONS_OCCUPIED_BY_OWNERS)
 * Applies to: MCP instructions
 */
export const AGENT_TEXT_INSTRUCTIONS_OCCUPIED_SOMEONE = 'someone may be working on that machine';

/**
 * Who is at the machines, when they say whose they are.
 *
 * Why: When an enabled machine other than the hub is labelled as someone's own ("<name>'s PC", as the machines a v2 import brings), people are known to work on those machines, and agents are told so in v2's words. {who} is 'people' for two or more owners, else 'someone'. Rendered from the machines at runtime, so a fresh install stays neutral.
 * v2: server.js:2714 (instructions(), the end of the line)
 * Learned from: parity gate P20 (2026-12-04)
 * Applies to: MCP instructions
 */
export const AGENT_TEXT_INSTRUCTIONS_OCCUPIED_BY_OWNERS = 'those machines have {who} working on them';

/**
 * Instruction sentences that continue the line before them instead of starting a rule line of their own.
 *
 * Why: v2 wrote some rules as two or three sentences on one line; split onto lines of their own they read differently (the save_image sentence's "it" lost the image it meant).
 * v2: server.js:2708-2718 (instructions(): one "- " line per rule)
 * Learned from: parity gate P20 (2026-12-04)
 * Applies to: MCP instructions
 */
export const AGENT_TEXT_INSTRUCTIONS_SAME_LINE = Object.freeze(['openPlaceWhere', 'playtestsWhere', 'playtestsWhereOne', 'playtestsNowhere', 'autoPickOff', 'noOsInput', 'cancelNotDecline', 'noShellBase64']);

/**
 * Use the gateway's tools over hand-made Luau.
 *
 * Why: The gateway versions handle relays, size limits and routing that hand-made scripts get wrong.
 * v2: server.js:2700-2717 (instructions())
 * Only told to agents; the gateway does not enforce it.
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.useGatewayTools.
 */
export const AGENT_TEXT_INSTRUCTIONS_USE_GATEWAY_TOOLS = "Use the gateway's tools instead of hand-rolled execute_luau for moving instances (copy_instance/paste_instance), loading .rbxm/.rbxmx files from disk (insert_instance), Rojo syncs (rojo_connect) and animation uploads (upload_animations).";

/**
 * Blender runs through run_blender.
 *
 * Why: Sent when some machine may open Blender (blender.allowed). A Blender an agent starts itself takes no test slot, so
 * nothing keeps it and the playtests from filling one machine together, and it always lands on the agent's own PC.
 * v2: none: new in v3
 * Learned from: the user, 2026-12-29 ("we gotta start delegating Blender")
 * Only told to agents; the gateway does not enforce it.
 * Applies to: MCP instructions
 */
export const AGENT_TEXT_INSTRUCTIONS_BLENDER = 'Run Blender scripts (exports, renders, bakes) with run_blender instead of starting Blender yourself: it picks a machine that has room and brings the files back. To work step by step (look, change, look again), open_blender keeps one open and use_blender runs each step in it.';

/**
 * Uploads go through the approval queue.
 *
 * Why: Uploads are permanent and spend the account; the queue is where the user (or a screening rule) decides.
 * v2: server.js:2700-2717 (instructions())
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Only told to agents; the gateway does not enforce it.
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.uploadsWaitForApproval.
 */
export const AGENT_TEXT_INSTRUCTIONS_UPLOADS_WAIT_FOR_APPROVAL = "Every upload to Roblox goes through the gateway's upload tools, and some wait for the user's approval; never use another path or resend a request that is still pending.";

/**
 * Cancel your own requests.
 *
 * Why: Withdrawing is the agent's job, not the user's.
 * v2: server.js:2700-2717 (instructions())
 * Only told to agents; the gateway does not enforce it.
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.cancelNotDecline.
 */
export const AGENT_TEXT_INSTRUCTIONS_CANCEL_NOT_DECLINE = 'To withdraw a pending request you no longer want, cancel it with cancel_asset_request instead of asking the user to decline it.';

/**
 * Returned images are saved on the hub.
 *
 * Why: Agents can reuse an image by its path instead of handling its data.
 * v2: server.js:2700-2717 (instructions())
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.imagesSavedOnHub.
 */
export const AGENT_TEXT_INSTRUCTIONS_IMAGES_SAVED_ON_HUB = 'A path you give a tool is on the PC you run on, and so are the paths in its answer unless it says otherwise. Every image a tool returns is also saved there and the result says where.';

/**
 * Copy images with save_image, never a shell.
 *
 * Why: Antivirus flags base64 decoding in a shell as an attack and blocks it.
 * v2: server.js:2700-2717 (instructions())
 * Learned from: 81d3625
 * Only told to agents; the gateway does not enforce it.
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.noShellBase64.
 */
export const AGENT_TEXT_INSTRUCTIONS_NO_SHELL_BASE64 = "Copy it where you need it with save_image; never write or decode an image's base64 through PowerShell or another shell (antivirus blocks those commands as malicious).";

/**
 * Restart a machine only when it is down.
 *
 * Why: A restart drops every Studio and playtest on that machine.
 * v2: server.js:2700-2717 (instructions())
 * Only told to agents; the gateway does not enforce it.
 * Applies to: MCP instructions
 * Was the fixed rule agentText.instructions.restartOnlyWhenDown.
 */
export const AGENT_TEXT_INSTRUCTIONS_RESTART_ONLY_WHEN_DOWN = 'Diagnose with gateway_status; restart a machine with gateway_restart only when it is down, never for one unresponsive Studio.';

/**
 * When to report a problem with the gateway.
 *
 * Why: Agents work around a gateway that misbehaves and say nothing, so the user never hears of it.
 * v2: none: new in v3
 * Only told to agents; the gateway does not enforce it.
 * Applies to: MCP instructions
 */
export const AGENT_TEXT_INSTRUCTIONS_REPORT_PROBLEMS = 'When the gateway itself misbehaves (not your own mistake or a normal wait), say so with report_gateway_problem.';

/** The answer to a report_gateway_problem; {times}: how often it was reported, from the second time on. */
export const AGENT_TEXT_PROBLEM_REPORTED = 'Reported{times}. The user reads it later in Activity; carry on with your task.';

// ------------------------------------------------------ datamodel hints

/**
 * Hint: Studio is between modes.
 *
 * Why: Re-sending commands during a mode change makes it take longer.
 * v2: server.js:2252
 * Applies to: execute_luau, start_stop_play, get_studio_state
 * Was the fixed rule agentText.hints.transient.
 */
export const AGENT_TEXT_HINTS_TRANSIENT = 'TRANSIENT: Studio is mid play-mode transition. WAIT and poll get_studio_state on this target until the datamodel you need (Edit/Server/Client) is listed, instead of re-sending commands. Never re-send start_stop_play while a transition is in progress - it makes the window longer.';

/**
 * Hint: a playtest is running.
 *
 * Why: Stops agents waiting forever, or stopping the user's own playtest.
 * v2: server.js:2269
 * Was the fixed rule agentText.hints.playRunning.
 */
export const AGENT_TEXT_HINTS_PLAY_RUNNING = 'PLAYTEST RUNNING: Studio is in Play mode (datamodels: {available}){missing}. This is settled, not a transition - waiting will not change it. Use datamodel_type Server or Client if that fits the task. Otherwise stop the playtest with start_stop_play only if you started it; if the user is playtesting, tell them this needs Edit mode. If you need a playtest of your own, queue for the next one with wait_for_playtest.';

/**
 * Hint: no playtest is running.
 *
 * Why: Stops agents waiting for a Play datamodel that will never appear.
 * v2: server.js:2271
 * Was the fixed rule agentText.hints.editMode.
 */
export const AGENT_TEXT_HINTS_EDIT_MODE = 'EDIT MODE: no playtest is running (datamodels: {available}){missing}. This is settled, not a transition - waiting will not change it. Use datamodel_type Edit, or if the task needs a playtest, queue for one with wait_for_playtest, then start it with start_stop_play once it is your turn.';

/**
 * Hint: the datamodel is there now.
 *
 * Why: The call failed during a transition that has since finished.
 * v2: server.js:2265
 * Was the fixed rule agentText.hints.settledRetry.
 */
export const AGENT_TEXT_HINTS_SETTLED_RETRY = 'Studio has settled in {mode} mode and the {datamodel} datamodel is available now (datamodels: {available}). Retry the call.';

/**
 * Hint: play is still settling.
 *
 * Why: Play started but Studio was not ready within the gateway's wait.
 * v2: server.js:2245
 * Applies to: start_stop_play
 * Was the fixed rule agentText.hints.stillSettling.
 */
export const AGENT_TEXT_HINTS_STILL_SETTLING = 'Note: the transition is still settling after ~100s{latest}. Poll get_studio_state until the datamodel you need is available before running other tools; do NOT re-send start_stop_play.';

// ------------------------------------------------------------ refusals

/**
 * Refusal: agent Play is off.
 *
 * Why: A final refusal, so agents do not queue for a turn that can never come.
 * v2: server.js:2362-2379
 * Learned from: 28bec85
 * Applies to: start_stop_play, wait_for_playtest
 * Was the fixed rule agentText.refusals.playDisabled.
 */
export const AGENT_TEXT_REFUSALS_PLAY_DISABLED = "Play is turned off for agents on '{target}': start_stop_play is disabled {where} in Roblox Agent Gateway, so no agent playtest can start there. This is final - do not queue, wait or retry. {fix}";

/**
 * Fix when Play is off everywhere.
 *
 * Why: Fills {fix} when Play is off on every machine. v3 has no Tools page: it names the setting where it lives (parity P25).
 * v2: server.js:2378
 * Was the fixed rule agentText.refusals.playDisabledFixEverywhere.
 */
export const AGENT_TEXT_REFUSALS_PLAY_DISABLED_FIX_EVERYWHERE = "Ask the user to turn start_stop_play back on (Settings, search for tools).";

/**
 * Fix when Play is off on one machine.
 *
 * Why: Fills {fix} when Play is off on one machine. v3 has no Tools page: it names the setting where it lives (parity P25).
 * v2: server.js:2378
 * Was the fixed rule agentText.refusals.playDisabledFixMachine.
 */
export const AGENT_TEXT_REFUSALS_PLAY_DISABLED_FIX_MACHINE = "Pick another Studio whose agentPlay is true in list_roblox_studios, or ask the user to turn start_stop_play back on for '{machine}' (Settings, search for tools).";

/**
 * Refusal: tool turned off.
 *
 * Why: Answer to a call of a tool the user turned off everywhere.
 * v2: server.js:2444,3042-3044
 * Was the fixed rule agentText.refusals.toolDisabled.
 */
export const AGENT_TEXT_REFUSALS_TOOL_DISABLED = "Tool '{tool}' is disabled in Roblox Agent Gateway.";

/**
 * Refusal: tool turned off on that machine.
 *
 * Why: Answer to a call of a tool the user turned off on one machine.
 * v2: server.js:2477-2479
 * Was the fixed rule agentText.refusals.toolDisabledOnMachine.
 */
export const AGENT_TEXT_REFUSALS_TOOL_DISABLED_ON_MACHINE = "Tool '{tool}' is disabled on machine '{machine}' ({label}) in Roblox Agent Gateway. Choose a target on another machine or enable the tool in the gateway dashboard.";

/**
 * Refusal: machine lacks the tool.
 *
 * Why: Machines on different Studio versions offer different tools.
 * v2: server.js:2476
 * Was the fixed rule agentText.refusals.toolNotOnMachine.
 */
export const AGENT_TEXT_REFUSALS_TOOL_NOT_ON_MACHINE = "Tool '{tool}' is not provided by machine '{machine}' ({label}). Choose a target_studio_id on a machine that provides it.";

/**
 * Refusal: no machine and no part of the gateway has the tool.
 *
 * Why: it was answered with "needs a target_studio_id", so the agent looked for a Studio (machine_check, 16 times by 2027-01-01).
 */
export const AGENT_TEXT_REFUSALS_NO_SUCH_TOOL = "There is no tool '{tool}' here. Use one from this session's tool list.";

/**
 * Refusal: no usable target_studio_id.
 *
 * Why: Routing is stateless, so a call without a machine-prefixed Studio id cannot go anywhere.
 * v2: server.js:2104, 2477
 * Was the fixed rule agentText.refusals.invalidTarget.
 */
export const AGENT_TEXT_REFUSALS_INVALID_TARGET = "Tool '{tool}' needs a target_studio_id. Invalid target_studio_id '{given}'. Call list_roblox_studios and use the full machine-prefixed id, for example '{hubName}:<id>'.";

/**
 * Refusal: agents may not press Play on any machine a test copy could go to.
 *
 * Why: A copy opened there could never be playtested. Only the user can change the setting, so it names it and never
 *   says to wait. {where}: the machines; {settings}: the tool switches that turned Play off.
 * Applies to: open_test_copy, run_playtest
 */
export const AGENT_TEXT_REFUSALS_COPY_PLAY_DISABLED = "Agents may not press Play on {where} (setting: {settings}), so no test copy was opened: nothing could be playtested in it. This is final - do not wait or retry. Ask the user to turn start_stop_play back on (Settings, search for tools), or report the test as untested.";

/**
 * Refusal: no machine that allows playtests can take a copy.
 *
 * Why: With several playtest machines, says why each one was passed over, so the agent knows whether waiting helps.
 * v2: lib/test-copies.js:246-272 (one playtest machine: its own refusal; several are new in v3)
 * Applies to: open_test_copy, run_playtest
 * Was the fixed rule agentText.refusals.noPlaytestMachineFree.
 */
export const AGENT_TEXT_REFUSALS_NO_PLAYTEST_MACHINE_FREE = 'No machine that allows playtests can take a test copy right now: {reasons}. Wait a minute and try again; if it stays this way, tell the user. Do not playtest on any other machine.';

/**
 * A call could not run.
 *
 * Why: Says which Studio and machine failed and why, so the agent can pick another target or report it.
 * v2: server.js:2539
 * Was the fixed rule agentText.refusals.callFailed.
 */
export const AGENT_TEXT_REFUSALS_CALL_FAILED = "Target '{target}' on machine '{machine}' ({label}) could not run '{tool}': {error}";

/**
 * A call got no answer.
 *
 * Why: Timed-out calls may have run, so agents must check rather than blindly resend.
 * v2: server.js:2163-2165
 * Was the fixed rule agentText.refusals.callTimedOut.
 */
export const AGENT_TEXT_REFUSALS_CALL_TIMED_OUT = "Tool '{tool}' got no answer from {target} within {seconds}s; the request was cancelled and not repeated (it may still have run in Studio).{marked} The machine's backend was not restarted, and other Studios on it are unaffected.";

/**
 * The link to the machine broke while a call ran.
 *
 * Why: The call may have run in Studio before the link broke, so agents must check rather than resend it (the gateway does not either).
 */
export const AGENT_TEXT_REFUSALS_LINK_BROKE = "'{tool}' was sent to {target}, but the link to machine '{machine}' ({label}) broke before the answer came ({error}). It may have run in Studio, so it was not sent again: check what it changed before you repeat it. The gateway reconnects to the machine by itself.";

/**
 * Play start or stop got no answer.
 *
 * Why: Mode changes can take minutes; re-sending makes them longer.
 * v2: server.js:2159-2161
 * Applies to: start_stop_play
 * Was the fixed rule agentText.refusals.transitionTimedOut.
 */
export const AGENT_TEXT_REFUSALS_TRANSITION_TIMED_OUT = "'{tool}' did not respond within {minutes} minutes, but the transition may still be completing in Studio. The backend was left running. Poll get_studio_state on '{target}' until the datamodel you need appears; do NOT re-send '{tool}'.";

// --------------------------------------------------------------- notes

/**
 * State of a Studio that did not answer get_studio_state while Play is starting or stopping there, or another call runs.
 *
 * Why: A Studio busy with a transition or a long call is not broken; get_studio_state says so as a state (not an error), so agents wait instead of retrying or switching Studios. {state} is transitioning or busy.
 * Applies to: get_studio_state
 * Learned from: 10x plan F3 (2026-12-11)
 */
export const AGENT_TEXT_NOTES_BUSY_STATE = `- Current Studio Mode: {mode}
- Available DataModels: unknown while it is {state}
- State: {state}
Studio {target} did not answer get_studio_state within {seconds} s because {why}. Ask again once that ends; start_stop_play answers when Play is ready.`;

/**
 * Why a busy Studio did not answer: Play is starting or stopping there.
 * Applies to: get_studio_state
 */
export const AGENT_TEXT_NOTES_BUSY_TRANSITIONING = 'Play is starting or stopping there';

/**
 * Why a busy Studio did not answer: another call to it is still running.
 * Applies to: get_studio_state
 */
export const AGENT_TEXT_NOTES_BUSY_CALL = 'another call to it is still running';

/**
 * State of a Studio that is not answering.
 *
 * Why: get_studio_state answers at once from what the gateway knows instead of timing out.
 * v2: server.js:2172-2184
 * Applies to: get_studio_state
 * Was the fixed rule agentText.notes.unresponsiveState.
 */
export const AGENT_TEXT_NOTES_UNRESPONSIVE_STATE = `- Current Studio Mode: Unknown (not responding)
- Available DataModels: none
Studio {target} is {connection} but not responding{since}: likely loading, a modal dialog, or a busy main thread. Last error: {lastError}.{until} Pick another Studio or ask the user to check that window.`;

/**
 * What a Studio call to a window no longer open is told (HEALTH_LIST_FROM_MAP): {target}, {machine}, {asOf} (when its
 * machine's list was read) and {studios} (the Studios open there now, or 'none').
 * Applies to: every Studio tool
 */
export const AGENT_TEXT_NOTES_TARGET_GONE = "'{target}' is not open on {machine} (its Studio list as of {asOf}). Open there now: {studios}. list_roblox_studios lists every machine.";

/**
 * What a Studio call to a window that reconnected under a new id is told (HEALTH_LIST_FROM_MAP): {target}, {machine},
 * {replacedBy}.
 * Applies to: every Studio tool
 */
export const AGENT_TEXT_NOTES_TARGET_REPLACED = "'{target}' is no longer open on {machine}: the same window is listed as '{replacedBy}' now (replaced_by). Use that id.";

/**
 * List note: Studio not answering.
 *
 * Why: Explains why calls to that Studio fail fast.
 * v2: server.js:2031
 * Applies to: list_roblox_studios
 * Was the fixed rule agentText.notes.unresponsiveStudio.
 */
export const AGENT_TEXT_NOTES_UNRESPONSIVE_STUDIO = 'Connected but not answering (loading, a modal dialog, or a busy main thread). Once a call to it has timed out too, more calls fail fast until it answers again; it rejoins by itself. Pick another Studio or ask the user to check this window.';

/**
 * List note: Play off for agents.
 *
 * Why: Said once per list so agents pick a Studio where Play is allowed.
 * v2: server.js:2021
 * Applies to: list_roblox_studios
 * Was the fixed rule agentText.notes.agentPlayOff.
 */
export const AGENT_TEXT_NOTES_AGENT_PLAY_OFF = 'Play is turned off for agents here ({setting}): wait_for_playtest and start_stop_play are refused at once. Tools that work in Edit mode still work. Pick a Studio with agentPlay: true to playtest.';

/**
 * List note: kept out of automatic picks.
 *
 * Why: Said once per list so agents leave those Studios alone.
 * v2: server.js:2024,2392
 * Learned from: e53bfad
 * Applies to: list_roblox_studios, wait_for_playtest
 * Was the fixed rule agentText.notes.autoPickOff.
 */
export const AGENT_TEXT_NOTES_AUTO_PICK_OFF = 'Kept out of automatic picks (its machine has "autoPick": false): wait_for_playtest never picks it. Do not playtest here unless the user asked you to.';

/**
 * List note: this is the user's own Studio (one the gateway did not open).
 *
 * Why: On 2026-12-05 a playtest run whose copy never connected used the user's own Mac Studios instead; the list now says
 * plainly which windows are the user's. Edits may go here (the user, 2026-12-07: "editing should just pick whatever the open
 * studio is").
 * Learned from: orchestrator, 2026-12-06 (Devices health)
 * Applies to: list_roblox_studios
 */
export const AGENT_TEXT_NOTES_USER_STUDIO ="The user's own Studio: never a test copy, and agents may not start Play in it (PLAYTESTS_ONLY_GATEWAY_WINDOWS). Edit here when it has the game you are editing open; never close or restart it unless the user asked.";

/**
 * List note: this window is on Studio's Start Page (no place open).
 *
 * Why: A Start Page window is no one's copy; on 2026-12-05 a playtest run that never got its copy waited on such
 * windows for 738 s. Says plainly that it is no place to test in.
 * Learned from: orchestrator, 2026-12-06 (Devices health)
 * Applies to: list_roblox_studios
 */
export const AGENT_TEXT_NOTES_START_PAGE = 'Studio on its Start Page: no place is open, so it is no test copy and agents may not start Play in it. If your open_test_copy failed, report that; do not use this window.';

/**
 * List note: this is a test copy.
 *
 * Why: Gives agents permission to playtest in their own copy without asking, and reminds them to close it afterwards.
 * v2: server.js:2023
 * Learned from: 8185413
 * Applies to: list_roblox_studios
 * Was the fixed rule agentText.notes.testCopy.
 */
export const AGENT_TEXT_NOTES_TEST_COPY ='A test copy (open_test_copy): a private copy of the game for the agent that opened it. Playtest here without asking; close it with close_studio when done.';

/**
 * Reminder to close a test copy.
 *
 * Why: Agents forget copies, so stopping Play in one reminds them to close it and finished copies do not linger.
 * v2: server.js:2520-2523
 * Learned from: 8185413
 * Applies to: start_stop_play
 * Was the fixed rule agentText.notes.closeYourCopy.
 */
export const AGENT_TEXT_NOTES_CLOSE_YOUR_COPY = "This is your test copy. If you are done testing, close it now with close_studio { target_studio_id: '{target}' }.";

/**
 * Note: where a returned image was saved.
 *
 * Why: {savedAt} is "Image saved at <path>." (or "Images saved at <paths>."); agents copy images with save_image instead of decoding them in a shell.
 * v2: lib/saved-images.js:69-72
 * Learned from: 81d3625
 * Applies to: save_image
 * Was the fixed rule agentText.notes.imageSaved.
 */
export const AGENT_TEXT_NOTES_IMAGE_SAVED = '{savedAt} To keep, attach or show it, use save_image to copy it where you need it (or attach it by path); never decode or re-save the image through a shell.';

// ------------------------------------------- settings cut on 2026-12-04
// The user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * Instruction sentences, in order.
 *
 * Why: Which instruction sentences agents get and in what order; leave one out to stop sending it.
 * Same for everyone: the instructions are the gateway's own wording, and every sentence is sent.
 * v2: server.js:2700-2717 (instructions())
 * Applies to: MCP instructions
 * Was the rule agentText.instructions.order (a setting until 2026-12-04).
 */
export const AGENT_TEXT_INSTRUCTIONS_ORDER = Object.freeze(['intro', 'hubIsUsersPc', 'routing', 'intent', 'rulesHeading', 'openClose', 'openPlaceWhere', 'editWhereOpen', 'playtestInCopy', 'playtestsWhere', 'playtestsWhereOne', 'playtestsNowhere', 'autoPickOff', 'parallelTests', 'queuePlay', 'driveInsideStudio', 'noOsInput', 'useGatewayTools', 'blender', 'uploadsWaitForApproval', 'cancelNotDecline', 'imagesSavedOnHub', 'noShellBase64', 'restartOnlyWhenDown', 'reportProblems']);

/**
 * What the hub is.
 *
 * Why: Agents treat the hub with care because it is the user's own workstation, where their Studio and repos are; the hub is that PC on every install.
 * Same for everyone: the gateway's own wording about the hub, not a preference.
 * v2: server.js:2704
 * Only told to agents; the gateway does not enforce it.
 * Applies to: MCP instructions
 * Was the rule agentText.instructions.hubIsUsersPc (a setting until 2026-12-04).
 */
export const AGENT_TEXT_INSTRUCTIONS_HUB_IS_USERS_PC = "The hub, {hub}, is the user's own PC, with their Studio and repos.";

/**
 * Edit the game in a Studio that has it open: one on the first machine in rojo.syncOrder (the hub by default) first,
 * else one on another machine. {syncFirst} is that machine (AGENT_TEXT_INSTRUCTIONS_SYNC_FIRST_HUB for the hub).
 *
 * Why: The user editing comes first; when their Studio doesn't have the game open, the Studio that does is the one to
 * edit in, the same order rojo_connect picks a sync window in (ROJO_SYNC_PREFER_HUB_WINDOW, rojo.syncOrder).
 * Playtests still go to test copies (AGENT_TEXT_INSTRUCTIONS_PLAYTEST_IN_COPY), and nobody's own Studio is closed or
 * restarted unasked (AGENT_TEXT_INSTRUCTIONS_OPEN_CLOSE).
 * v2: server.js:2700-2717 (instructions()); server.js:2707 said edits go to the hub only
 * Learned from: 8185413; the user, 2026-12-07 ("editing should just pick whatever the open studio is")
 * Only told to agents; the gateway does not enforce it.
 * Applies to: MCP instructions
 * Was the rule agentText.instructions.editOnHub (a setting until 2026-12-04).
 */
export const AGENT_TEXT_INSTRUCTIONS_EDIT_WHERE_OPEN = "Make in-Studio edits (building, moving instances, editing the place) in a Studio that has the game open: the user's on {syncFirst} first, else one open on another machine.";

/**
 * Playtest in your own test copy.
 *
 * Why: Playing in the user's Studio interrupts them and can lose their unsaved work. Test copies are for playtests: on 2026-12-06 an agent opened one on the Mac for "Pyramid reference captures" (listed under Chrono Game). The user then settled it: a reference place file that needs Play may use a copy, shown as a reference copy (TEST_COPIES_REFERENCE_COPIES); plain viewing goes through open_place.
 * Same for everyone: the gateway's own wording: playing in the user's Studio interrupts them.
 * v2: server.js:2700-2717 (instructions())
 * Only told to agents; the gateway does not enforce it.
 * Applies to: MCP instructions
 * Was the rule agentText.instructions.playtestInCopy (a setting until 2026-12-04).
 * Since 2026-12-11 it names sync_test_copy, so playtest agents know their copy can take changed code (the user).
 */
export const AGENT_TEXT_INSTRUCTIONS_PLAYTEST_IN_COPY = "Playtest in your own test copy (open_test_copy), not in the user's Studio, and close it with close_studio when done. Test copies are for playtests and for a reference place file that needs Play; to view, read, capture or export a place without Play, use open_place and close it afterwards. After you change code, sync it into your copy with sync_test_copy (it works on test copies only).";

// ------------------------------------------------- every sentence by name

/**
 * Every instruction sentence, by the name AGENT_TEXT_INSTRUCTIONS_ORDER uses
 * for it. A name in the order that is not here is skipped.
 *
 * Why: the instructions builder (src/core/instructions.js) looks each name up
 * here; the order and the wording are both fixed (until 2026-12-04 the order
 * and three sentences were settings).
 * v2: server.js:2700-2717 (instructions())
 */
export const AGENT_TEXT_INSTRUCTION_SENTENCES = Object.freeze({
  intro: AGENT_TEXT_INSTRUCTIONS_INTRO,
  machineEntry: AGENT_TEXT_INSTRUCTIONS_MACHINE_ENTRY,
  noMachines: AGENT_TEXT_INSTRUCTIONS_NO_MACHINES,
  hubUnnamedInIntro: AGENT_TEXT_INSTRUCTIONS_HUB_UNNAMED_IN_INTRO,
  hubUnnamed: AGENT_TEXT_INSTRUCTIONS_HUB_UNNAMED,
  syncFirstHub: AGENT_TEXT_INSTRUCTIONS_SYNC_FIRST_HUB,
  routing: AGENT_TEXT_INSTRUCTIONS_ROUTING,
  intent: AGENT_TEXT_INSTRUCTIONS_INTENT,
  rulesHeading: AGENT_TEXT_INSTRUCTIONS_RULES_HEADING,
  openClose: AGENT_TEXT_INSTRUCTIONS_OPEN_CLOSE,
  openPlaceWhere: AGENT_TEXT_INSTRUCTIONS_OPEN_PLACE_WHERE,
  playtestsWhere: AGENT_TEXT_INSTRUCTIONS_PLAYTESTS_WHERE,
  playtestsWhereOne: AGENT_TEXT_INSTRUCTIONS_PLAYTESTS_WHERE_ONE,
  playtestsNowhere: AGENT_TEXT_INSTRUCTIONS_PLAYTESTS_NOWHERE,
  autoPickOff: AGENT_TEXT_INSTRUCTIONS_AUTO_PICK_OFF,
  parallelTests: AGENT_TEXT_INSTRUCTIONS_PARALLEL_TESTS,
  queuePlay: AGENT_TEXT_INSTRUCTIONS_QUEUE_PLAY,
  driveInsideStudio: AGENT_TEXT_INSTRUCTIONS_DRIVE_INSIDE_STUDIO,
  noOsInput: AGENT_TEXT_INSTRUCTIONS_NO_OS_INPUT,
  occupiedSomeone: AGENT_TEXT_INSTRUCTIONS_OCCUPIED_SOMEONE,
  occupiedByOwners: AGENT_TEXT_INSTRUCTIONS_OCCUPIED_BY_OWNERS,
  useGatewayTools: AGENT_TEXT_INSTRUCTIONS_USE_GATEWAY_TOOLS,
  blender: AGENT_TEXT_INSTRUCTIONS_BLENDER,
  uploadsWaitForApproval: AGENT_TEXT_INSTRUCTIONS_UPLOADS_WAIT_FOR_APPROVAL,
  cancelNotDecline: AGENT_TEXT_INSTRUCTIONS_CANCEL_NOT_DECLINE,
  imagesSavedOnHub: AGENT_TEXT_INSTRUCTIONS_IMAGES_SAVED_ON_HUB,
  noShellBase64: AGENT_TEXT_INSTRUCTIONS_NO_SHELL_BASE64,
  restartOnlyWhenDown: AGENT_TEXT_INSTRUCTIONS_RESTART_ONLY_WHEN_DOWN,
  reportProblems: AGENT_TEXT_INSTRUCTIONS_REPORT_PROBLEMS,
  hubIsUsersPc: AGENT_TEXT_INSTRUCTIONS_HUB_IS_USERS_PC,
  editWhereOpen: AGENT_TEXT_INSTRUCTIONS_EDIT_WHERE_OPEN,
  playtestInCopy: AGENT_TEXT_INSTRUCTIONS_PLAYTEST_IN_COPY,
});
