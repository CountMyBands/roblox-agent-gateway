// The MCP instructions (src/core/instructions.js) read exactly like v2's on
// an install whose machines are set up as v2's were (one playtest machine,
// machines labelled as people's own), and stay neutral on a fresh install
// (parity P20). The machine names and labels here are made up.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { instructions, machineOwners } from '../src/core/instructions.js';

/** A router with just what instructions() reads. */
const router = ({ hub, testers, machines }) => ({
  hub: () => hub,
  hubName: () => hub ?? 'hub',
  playtestMachines: () => testers,
  enabled: () => machines.map(([id, label]) => ({ id, label, state: 'connected' })),
});

// v2 server.js:2708-2718 with hub 'pc', playtestMachine 'lap', plus two changes v3 made on purpose: test copies are
// for playtests and reference place files that need Play (Alex, 2026-12-06, AGENT_TEXT_INSTRUCTIONS_PLAYTEST_IN_COPY),
// edits go to whichever Studio has the game open, the hub's first (Alex, 2026-12-07, AGENT_TEXT_INSTRUCTIONS_EDIT_WHERE_OPEN),
// and changed code is synced into a copy with sync_test_copy (Alex, 2026-12-11, AGENT_TEXT_INSTRUCTIONS_PLAYTEST_IN_COPY).
// open_place picks the machine itself (Alex, 2027-01-01, AGENT_TEXT_INSTRUCTIONS_OPEN_PLACE_WHERE).
// v2's lines, plus the one v3 added on purpose: report_gateway_problem.
const V2_RULES = `Rules:
- Open Studio only through open_place (or open_test_copy), never any other way. Close a window you opened with close_studio once you are done with it; leave the user's own Studios open unless they ask you to close one. Leave out machine: open_place picks one nobody is using, and sends it a file from this PC. Name a machine only when the user asked for that one.
- Make in-Studio edits (building, moving instances, editing the place) in a Studio that has the game open: the user's on the hub, 'pc', first, else one open on another machine.
- Playtest in your own test copy (open_test_copy), not in the user's Studio, and close it with close_studio when done. Test copies are for playtests and for a reference place file that needs Play; to view, read, capture or export a place without Play, use open_place and close it afterwards. After you change code, sync it into your copy with sync_test_copy (it works on test copies only). Playtests go to 'lap' only, the one machine in Playtests or Both mode, never any other machine: leave out machine and open_test_copy picks it. If 'lap' is down, wait and retry, or report the test as untested; open_test_copy refuses every other machine. Never playtest on an autoPick: false Studio unless the user asked.
- Run independent tests in parallel, each in its own copy; run them one after another only when one depends on another's result.
- Queue with wait_for_playtest before start_stop_play, and stop play as soon as you are done.
- Drive a playtest only from inside Studio: click and type in the game with user_mouse_input and user_keyboard_input (instance_path aims at a GUI button), change the emulated device and orientation with set_emulated_device, and do the rest with execute_luau. Never move a machine's real mouse or keyboard, click Studio's own UI, or bring a window to the front: those machines have people working on them.
- Use the gateway's tools instead of hand-rolled execute_luau for moving instances (copy_instance/paste_instance), loading .rbxm/.rbxmx files from disk (insert_instance), Rojo syncs (rojo_connect) and animation uploads (upload_animations).
- Every upload to Roblox goes through the gateway's upload tools, and some wait for the user's approval; never use another path or resend a request that is still pending. To withdraw a pending request you no longer want, cancel it with cancel_asset_request instead of asking the user to decline it.
- A path you give a tool is on the PC you run on, and so are the paths in its answer unless it says otherwise. Every image a tool returns is also saved there and the result says where. Copy it where you need it with save_image; never write or decode an image's base64 through PowerShell or another shell (antivirus blocks those commands as malicious).
- Diagnose with gateway_status; restart a machine with gateway_restart only when it is down, never for one unresponsive Studio.
- When the gateway itself misbehaves (not your own mistake or a normal wait), say so with report_gateway_problem.`;

test("P20: machines set up as v2's were get v2's rule lines word for word", () => {
  const text = instructions(createRegistry(), router({ hub: 'pc', testers: ['lap'], machines: [['pc', 'Windows PC (local)'], ['lap', "Ann's laptop (SSH)"], ['den', "Bo's PC (SSH)"]] }));
  assert.equal(text.slice(text.indexOf('Rules:')), V2_RULES);
});

test('P20: a fresh install stays neutral: nobody is said to be at its machines', () => {
  const text = instructions(createRegistry(), router({ hub: 'pc', testers: [], machines: [['pc', 'This PC']] }));
  assert.match(text, /bring a window to the front: someone may be working on that machine\./);
  assert.doesNotMatch(text, /working on them|Playtests go to/);
  // Several playtest machines keep the general sentence.
  const several = instructions(createRegistry(), router({ hub: 'pc', testers: ['a', 'b'], machines: [['pc', 'PC'], ['a', 'A'], ['b', 'B']] }));
  assert.match(several, /Playtests go to the machines in Playtests or Both mode, 'a', 'b', never any other machine: leave out machine and open_test_copy picks one\./);
});

test('rojo.syncOrder decides where edits go first: the hub by default, else the first machine listed that may sync', () => {
  const r = createRegistry();
  r.useValues({ global: { 'rojo.syncOrder': ['den', 'pc'] } });
  const text = instructions(r, router({ hub: 'pc', testers: ['lap'], machines: [['pc', 'PC'], ['lap', 'Laptop'], ['den', 'Den PC']] }));
  assert.match(text, /in a Studio that has the game open: the user's on 'den' first, else one open on another machine\./);
  r.useValues({ global: { 'rojo.syncOrder': ['den', 'pc'] }, machines: { den: { 'rojo.maySync': 'no' } } });
  const skipped = instructions(r, router({ hub: 'pc', testers: ['lap'], machines: [['pc', 'PC'], ['lap', 'Laptop'], ['den', 'Den PC']] }));
  assert.match(skipped, /the user's on the hub, 'pc', first,/);
});

test("machineOwners reads whose a machine is from its label, never the hub's", () => {
  assert.deepEqual(machineOwners([{ id: 'pc', label: "Cy's PC" }, { id: 'lap', label: "Ann's laptop" }, { id: 'x', label: 'Mac mini' }], 'pc'), ['ann']);
  assert.deepEqual(machineOwners([{ id: 'lap', label: 'Laptop' }], 'pc'), []);
});
