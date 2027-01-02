// Routing, the merged tool catalog and Studio list, refusals and the
// instructions, through the real MCP endpoint against two mock machines.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRegistry } from '../src/rules/catalog/index.js';
import { resolvePort } from '../src/core/server.js';
import { mcpClient, mockMachine, startGateway, textOf, tmpDir, waitFor } from './helpers.mjs';
import { GATEWAY_MODE, TOOLS_SKILLS_LIST_DESCRIPTION } from '../src/constants/tools.js';
import { NETWORK_V3_DEV_PORT } from '../src/constants/network.js';
import { besidePort } from '../src/core/beside.js';

/** @type {Awaited<ReturnType<typeof startGateway>>} */
let g;
before(async () => {
  g = await startGateway([
    mockMachine('main-pc', { MOCK_DESC: 'FIRST', MOCK_JUNK_SCHEMA: '1' }),
    mockMachine('test-mac', { MOCK_DESC: 'SECOND', MOCK_LEGACY: '1', MOCK_STUDIOS: '[{"id":"gamma","name":"Gamma"},{"id":"delta"}]' }),
    mockMachine('spare', {}, { enabled: false }),
  ], {
    // The hub plays by default (hubDefault); these tests start with Playtests here off everywhere.
    values: [{ rule: 'machines.mode', scope: 'machine', target: 'main-pc', value: 'developer' }],
  });
});
after(async () => { await g?.close(); });

/** Sets rule values for one test and puts back what was stored before afterwards (nothing, or the setup's value). */
async function withRules(t, values) {
  const stored = values.map((v) => {
    const e = g.gw.rules.effective(v.rule, v.scope === 'machine' ? { machine: v.target } : {});
    return e.from === (v.scope === 'machine' ? 'machine' : 'user') ? e.value : undefined;
  });
  for (const v of values) g.gw.store.set({ by: 'test', ...v });
  t.after(() => { values.forEach((v, i) => g.gw.store.set({ by: 'test', ...v, value: stored[i] })); });
}

/** Decisions naming a rule id, or a constant ('area.NAME'). */
const decisions = async (reason) => (await g.activity()).filter((e) => e.kind === 'decision' && (e.rule === reason || e.constant === reason));

test('each call goes to the machine its target_studio_id names, with studio_id filled in and intent kept back', async () => {
  const a = await g.call('get_studio_state', { target_studio_id: 'main-pc:alpha', intent: 'Check the mode' });
  assert.equal(a.isError, false, textOf(a));
  assert.match(textOf(a), /Machine: main-pc\n- Studio: alpha/);
  const b = await g.call('get_studio_state', { target_studio_id: 'test-mac:gamma', intent: 'Check the mode' });
  assert.equal(b.isError, false, textOf(b));
  assert.match(textOf(b), /Machine: test-mac\n- Studio: gamma/);
});

test('a save_place is noted for close_studio before the agent hears of it, and never changes its answer', async (t) => {
  const own = await startGateway([mockMachine('solo', { MOCK_SAVE: '1' })]);
  t.after(() => own.close());
  assert.equal(typeof own.gw.router.hooks.placeSaved, 'function', 'the launch feature hears of saves');
  const heard = [];
  own.gw.router.use({ hooks: { placeSaved: async (id, result) => { await new Promise((r) => setTimeout(r, 20)); heard.push([id, textOf(result)]); throw new Error('its own problem'); } } });
  const saved = await own.call('save_place', { target_studio_id: 'solo:alpha', intent: 'Save it' });
  assert.equal(saved.isError, false, textOf(saved));
  assert.deepEqual(heard, [['solo:alpha', textOf(saved)]]);
  await own.call('get_studio_state', { target_studio_id: 'solo:alpha', intent: 'Check the mode' });
  assert.equal(heard.length, 1, 'saves alone');
});

test('list_roblox_studios merges every enabled machine, machine-prefixed, and compact gives one row each', async () => {
  const full = JSON.parse(textOf(await g.call('list_roblox_studios')));
  assert.deepEqual(full.studios.map((s) => s.target_studio_id), ['main-pc:alpha', 'main-pc:beta', 'test-mac:gamma', 'test-mac:delta']);
  // The studios feature serves the list (v2's shape): a window with no title and no known place is described, not named by its id.
  assert.match(full.studios.find((s) => s.target_studio_id === 'test-mac:delta').name, /^Unidentified Studio/);
  assert.deepEqual(full.machines.map((m) => [m.name, m.state, m.hub ?? false]), [['main-pc', 'connected', true], ['test-mac', 'connected', false]]);
  assert.equal(full.problems, undefined);
  const compact = JSON.parse(textOf(await g.call('list_roblox_studios', { compact: true })));
  // Playtests are off everywhere, so nothing is picked, the hub included (Playtests here alone decides; it merged autoPick).
  assert.deepEqual(compact.machines, ['main-pc:connected,hub,noAutoPick', 'test-mac:connected,noAutoPick']);
  assert.deepEqual(compact.studios[0], ['main-pc:alpha', 'Alpha', null, 'noAutoPick,userStudio']);
});

test('tool catalog: the first machine\'s schema wins, target_studio_id replaces studio_id, junk is stripped, legacy and turned-off tools are hidden', async () => {
  // listTools validates strictly, so junk keys or a nameless tool would fail here.
  const { tools } = await g.client.listTools();
  const by = Object.fromEntries(tools.map((t) => [t.name, t]));
  assert.match(by.get_studio_state.description, /^FIRST /);
  const luau = by.execute_luau.inputSchema;
  assert.ok(luau.properties.target_studio_id, 'target_studio_id added');
  assert.match(luau.properties.target_studio_id.description, /'main-pc:<id>'/);
  assert.equal(luau.properties.studio_id, undefined, 'studio_id hidden from agents');
  assert.equal(luau.properties.__hidden_json_table, undefined);
  assert.equal(luau.__hidden_json_table, undefined);
  assert.deepEqual([...luau.required].sort(), ['code', 'datamodel_type', 'intent', 'target_studio_id']);
  assert.equal(by.set_active_studio, undefined, 'legacy pointer tool never listed');
  assert.deepEqual(Object.keys(by.list_roblox_studios.inputSchema.properties), ['compact', 'fresh', 'intent']);
  assert.match(by.list_roblox_studios.description, /\(main-pc, test-mac\)/);
  assert.ok(!by.list_roblox_studios.inputSchema.required?.includes('intent'), 'reads need no intent');
  assert.equal(by.list_roblox_skills._meta, undefined, 'always-loaded flag stripped');
  assert.equal(by.list_roblox_skills.description, TOOLS_SKILLS_LIST_DESCRIPTION);
});

test('turned-off tools: hidden when off everywhere, refused per machine with the rule named', async (t) => {
  await withRules(t, [
    { rule: 'tools.disabled', value: ['echo'] },
    { rule: 'tools.disabled', scope: 'machine', target: 'test-mac', value: ['echo', 'get_studio_state'] },
  ]);
  const names = (await g.client.listTools()).tools.map((x) => x.name);
  assert.ok(!names.includes('echo'), 'off everywhere: hidden');
  assert.ok(names.includes('get_studio_state'), 'still offered by main-pc');
  const r = await g.call('get_studio_state', { target_studio_id: 'test-mac:gamma' });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /disabled on machine 'test-mac' \(test-mac label\).*\(rule: Tools turned off\)/s);
  assert.equal((await decisions('tools.disabled')).at(-1).machine, 'test-mac');
});

test("Studio's generate tools and subagent start off (TOOLS_OFF_BY_DEFAULT): hidden and refused like any tool switch; turned on, listed again", async (t) => {
  let names = (await g.client.listTools()).tools.map((x) => x.name);
  assert.ok(!names.includes('generate_mesh'), 'off by default: not listed');
  assert.ok(names.includes('execute_luau'), 'execute_luau stays on');
  const r = await g.call('generate_mesh', { target_studio_id: 'main-pc:alpha', prompt: 'a chair', intent: 'Make a chair' });
  assert.equal(textOf(r), "Tool 'generate_mesh' is disabled in Roblox Agent Gateway. (rule: Tools turned off)");
  assert.equal((await decisions('tools.disabled')).at(-1).detail.tool, 'generate_mesh');
  await withRules(t, [{ rule: 'tools.disabled', value: [] }]);
  names = (await g.client.listTools()).tools.map((x) => x.name);
  assert.ok(names.includes('generate_mesh'), 'turned on in the grid');
});

test('an unknown or turned-off machine is refused by a Decision naming machines.enabled', async (t) => {
  const r = await g.call('get_studio_state', { target_studio_id: 'nowhere:alpha' });
  assert.equal(r.isError, true);
  assert.equal(textOf(r), "Machine 'nowhere' is not enabled in the gateway. (rule: Machine enabled)");
  const off = await g.call('get_studio_state', { target_studio_id: 'spare:alpha' });
  assert.match(textOf(off), /Machine 'spare' is not enabled.*\(rule: Machine enabled\)/);
  await withRules(t, [{ rule: 'machines.enabled', scope: 'machine', target: 'test-mac', value: false }]);
  const ruledOff = await g.call('get_studio_state', { target_studio_id: 'test-mac:gamma' });
  assert.match(textOf(ruledOff), /Machine 'test-mac' is not enabled/);
  const d = await decisions('machines.enabled');
  assert.deepEqual(d.slice(-3).map((x) => [x.action, x.detail.machine, x.detail.known]), [['refuse', 'nowhere', false], ['refuse', 'spare', true], ['refuse', 'test-mac', true]]);
});

test('a missing or unprefixed target_studio_id is refused naming TOOLS_REQUIRE_TARGET_STUDIO_ID', async () => {
  const r = await g.call('get_studio_state', { target_studio_id: 'alpha' });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /Invalid target_studio_id 'alpha'.*for example 'main-pc:<id>'.*\(fixed in code: tools\.TOOLS_REQUIRE_TARGET_STUDIO_ID\)/s);
  assert.equal((await decisions('tools.TOOLS_REQUIRE_TARGET_STUDIO_ID')).at(-1).detail.given, 'alpha');
});

test("Roblox's guides are read without naming a Studio, where agents' places go first, and a tool nobody has is called that", async (t) => {
  const reads = async (/** @type {string} */ m) => JSON.parse(textOf(await g.gw.backends.get(m).call('mock_call_counts', {}, 5000))).list_roblox_skills ?? 0;
  for (const [off, asked] of [['main-pc', 'test-mac'], ['test-mac', 'main-pc']]) {
    await withRules(t, [{ rule: 'studio.launch.agentsMayOpen', scope: 'machine', target: off, value: false }, { rule: 'studio.launch.agentsMayOpen', scope: 'machine', target: asked, value: true }]);
    const before = [await reads(off), await reads(asked)];
    await g.call('list_roblox_skills', {});
    assert.deepEqual([await reads(off), await reads(asked)], [before[0], before[1] + 1], `${off} takes no agents' places`);
  }
  for (const given of [undefined, 'test-mac']) {
    const r = await g.call('list_roblox_skills', { target_studio_id: given });
    assert.equal(r.isError, false, textOf(r));
  }
  assert.match(textOf(await g.call('machine_look', {})), /There is no tool 'machine_look' here/);
});

test('a tool the target machine does not offer is refused', async () => {
  const r = await g.call('get_console_output', { target_studio_id: 'main-pc:alpha' });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /not provided by machine 'main-pc'/);
});

test('observe mode refuses a mutating tool naming GATEWAY_MODE, and sends nothing; full mode forwards it', async (t) => {
  assert.equal(g.gw.router.mode, GATEWAY_MODE, 'v3 starts in GATEWAY_MODE: observe until the cut-over, full after');
  g.gw.router.mode = 'observe';
  t.after(() => { g.gw.router.mode = GATEWAY_MODE; });
  const before = JSON.parse(textOf(await g.gw.backends.get('main-pc').call('mock_call_counts', {}, 5000)));
  for (const [tool, args] of [['execute_luau', { code: 'return 1', datamodel_type: 'Edit' }], ['start_stop_play', { is_start: true }]]) {
    const r = await g.call(tool, { target_studio_id: 'main-pc:alpha', intent: 'try', ...args });
    assert.equal(r.isError, true);
    assert.match(textOf(r), new RegExp(`observe mode.*'${tool}'.*\\(fixed in code: tools\\.GATEWAY_MODE\\)`, 's'));
  }
  const afterCounts = JSON.parse(textOf(await g.gw.backends.get('main-pc').call('mock_call_counts', {}, 5000)));
  assert.equal(afterCounts.execute_luau, before.execute_luau, 'nothing reached the machine');
  assert.equal(afterCounts.start_stop_play, before.start_stop_play);
  const refused = await decisions('tools.GATEWAY_MODE');
  // A Decision naming a constant records the constant's value (GATEWAY_MODE), not the mode this test set.
  assert.deepEqual(refused.slice(-2).map((d) => [d.action, d.detail.tool, d.machine, d.value]), [['refuse', 'execute_luau', 'main-pc', GATEWAY_MODE], ['refuse', 'start_stop_play', 'main-pc', GATEWAY_MODE]]);

  g.gw.router.mode = 'full';
  const ok = await g.call('execute_luau', { target_studio_id: 'test-mac:gamma', code: 'return 2', datamodel_type: 'Edit', intent: 'try' });
  assert.equal(ok.isError, false, textOf(ok));
  assert.deepEqual(JSON.parse(textOf(ok)), { machine: 'test-mac', studio: 'gamma', ran: 'return 2' });
});

test('instructions are assembled from the fixed sentences with machine names filled in', async (t) => {
  const text = g.client.getInstructions();
  assert.match(text, /^Roblox Agent Gateway \(RAG\) bridges .* Machines: 'main-pc' = main-pc label \[connected, hub\], 'test-mac' = test-mac label \[connected\]\./);
  assert.match(text, /The hub, 'main-pc', is the user's own PC/);
  assert.match(text, /e\.g\. 'main-pc:<id>'/);
  assert.match(text, /\nRules:\n- Open Studio only through open_place/);
  assert.doesNotMatch(text, /Playtests go to/, 'no machine allows playtests');
  assert.doesNotMatch(text, /spare/, 'turned-off machines are left out');

  await withRules(t, [
    { rule: 'machines.mode', scope: 'machine', target: 'test-mac', value: 'both' },
    { rule: 'machines.mode', scope: 'machine', target: 'spare', value: 'both' },
  ]);
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const fresh = mcpClient({ name: 'second-agent', version: '1' });
  await fresh.connect(new StreamableHTTPClientTransport(new URL(g.gw.url)));
  const changed = fresh.getInstructions();
  await fresh.close();
  assert.match(changed, / Playtests go to 'test-mac' only, the one machine in Playtests or Both mode, never any other machine: leave out machine and open_test_copy picks it\. If 'test-mac' is down/, "turned-off machines are left out; one playtest machine gets v2's sentence");
  assert.match(changed, /- Playtest in your own test copy \(open_test_copy\), not in the user's Studio/);
  assert.match(changed, /says where\. Copy it where you need it with save_image/, "fixed sentences keep their place in the order, on v2's lines");

  // Several machines, the hub among them: every one is listed and the hub is not refused.
  // Three copies on the hub too (its own default is one), so the pick orders by open copies, not by room.
  await withRules(t, [{ rule: 'machines.mode', scope: 'machine', target: 'main-pc', value: 'both' }, { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'main-pc', value: 3 }]);
  const third = mcpClient({ name: 'third-agent', version: '1' });
  await third.connect(new StreamableHTTPClientTransport(new URL(g.gw.url)));
  const both = third.getInstructions();
  await third.close();
  assert.match(both, / Playtests go to the machines in Playtests or Both mode, 'main-pc', 'test-mac', never any other machine:/);
  assert.doesNotMatch(both, /never 'main-pc'/);
  assert.deepEqual(g.gw.router.playtestMachines(), ['main-pc', 'test-mac']);
  const pick = g.gw.router.pickPlaytestMachines({ state: { 'main-pc': { copies: 2 }, 'test-mac': { copies: 1 } } });
  assert.deepEqual(pick.candidates, ['test-mac', 'main-pc'], 'fewest open copies first');
});

test('a call whose link broke while it ran is never sent again: its caller is told it may have run (HEALTH_RETRY_AFTER_TRANSPORT_FAILURE)', async (t) => {
  // The mock writes a line as a call arrives, then its process ends before it answers.
  const ran = path.join(tmpDir(), 'ran.txt');
  const m = await startGateway([mockMachine('main-pc', { MOCK_EXIT_ON_CODE: 'delete-one', MOCK_RAN_FILE: ran })], { mode: 'full' });
  t.after(() => m.close());
  const out = await m.call('execute_luau', { target_studio_id: 'main-pc:alpha', datamodel_type: 'Edit', code: 'delete-one', intent: 'Delete one part' });
  assert.equal(out.isError, true);
  assert.match(textOf(out), /^'execute_luau' was sent to main-pc:alpha, but the link to machine 'main-pc' \(main-pc label\) broke before the answer came/);
  assert.match(textOf(out), /It may have run in Studio, so it was not sent again: check what it changed before you repeat it\./);
  await waitFor(() => m.gw.backends.get('main-pc')?.state === 'connected', 15000, 'the link to come back by itself');
  assert.equal(fs.readFileSync(ran, 'utf8'), 'delete-one\n', 'it reached Studio once');
  const after = await m.call('execute_luau', { target_studio_id: 'main-pc:alpha', datamodel_type: 'Edit', code: 'return 1', intent: 'Check' });
  assert.notEqual(after.isError, true, textOf(after));
});

test('a call that never left (the link was already gone) is sent once on a new link', async (t) => {
  const m = await startGateway([mockMachine('main-pc')], { mode: 'full' });
  t.after(() => m.close());
  const backend = /** @type {*} */ (m.gw.backends.get('main-pc'));
  const real = backend.call.bind(backend);
  let tries = 0;
  backend.call = (/** @type {*[]} */ ...a) => { tries += 1; return tries === 1 ? Promise.reject(new Error('Not connected')) : real(...a); };
  const out = await m.call('execute_luau', { target_studio_id: 'main-pc:alpha', datamodel_type: 'Edit', code: 'return 1', intent: 'Read' });
  assert.notEqual(out.isError, true, textOf(out));
  assert.equal(tries, 2);
});

test('the activity feed is read-only and answers only to a loopback Host', async () => {
  const base = g.gw.url.replace(/\/mcp$/, '');
  const entries = await g.activity();
  assert.ok(entries.some((e) => e.kind === 'event' && /connected \(\d+ tools\)/.test(e.message)));
  assert.ok(entries.every((e) => e.kind !== 'decision' || (e.rule && e.ruleTitle) || e.constant), 'every Decision names its rule or constant');
  assert.notEqual((await fetch(`${base}/api/activity`, { method: 'POST' })).status, 200);
  const status = await new Promise((resolve, reject) => {
    const req = http.request(`${base}/api/activity`, { headers: { host: 'evil.example:80' } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end();
  });
  assert.equal(status, 403);
  assert.equal((await decisions('network.NETWORK_GUARD_LOOPBACK_HOST')).at(-1).detail.host, 'evil.example');
});

test('the default port: the dev port while it is set, else the gateway port rule', () => {
  const r = createRegistry();
  assert.equal(resolvePort(r), besidePort(NETWORK_V3_DEV_PORT) ?? r.get('network.port'), 'the dev port (5747) until the cut-over (GATEWAY_RELEASE)');
  assert.equal(resolvePort(r, null), r.get('network.port'), 'the cut-over sets NETWORK_V3_DEV_PORT to null');
  r.useValues({ global: { 'network.port': 4800 } });
  assert.equal(resolvePort(r, null), 4800);
});

test("a machine's tool switches stop open_place and open_test_copy there through their machine argument (TOOLS_MACHINE_ARGUMENT)", async (t) => {
  g.gw.router.mode = 'full';
  t.after(() => { g.gw.router.mode = GATEWAY_MODE; });
  await withRules(t, [{ rule: 'tools.disabled', scope: 'machine', target: 'test-mac', value: ['open_place', 'open_test_copy'] }]);
  for (const [tool, args] of [['open_place', { machine: 'test-mac', place_id: 1 }], ['open_test_copy', { machine: ' test-mac ', project: 'Hollow' }]]) {
    const r = await g.call(tool, { ...args, intent: 'try' });
    assert.equal(r.isError, true, tool);
    assert.ok(textOf(r).startsWith(`Tool '${tool}' is disabled on machine 'test-mac' (test-mac label)`), textOf(r));
    assert.ok(textOf(r).endsWith('(rule: Tools turned off)'), textOf(r));
    const d = (await decisions('tools.disabled')).at(-1);
    assert.deepEqual([d.action, d.machine, d.detail.tool], ['refuse', 'test-mac', tool]);
  }
  const elsewhere = await g.call('open_place', { machine: 'main-pc', place_id: 1, intent: 'try' });
  assert.doesNotMatch(textOf(elsewhere), /is disabled on machine/, 'another machine is not stopped by it');
});

test("every call's History record names whose fault a failure was and the start of its text (TOOLS_FAULTS, DATA_HISTORY_ERROR_CHARS)", async () => {
  const calls = async () => (await g.activity()).filter((e) => e.kind === 'event' && e.type === 'call');
  await g.call('get_studio_state', { target_studio_id: 'main-pc:alpha', intent: 'Fault: fine' });
  await g.call('get_studio_state', { target_studio_id: 'alpha', intent: 'Fault: no prefix' });
  await g.call('get_studio_state', { target_studio_id: 'nowhere:alpha', intent: 'Fault: no such machine' });
  await g.call('get_studio_state', { target_studio_id: 'spare:alpha', intent: 'Fault: machine turned off' });
  const byIntent = new Map((await calls()).map((c) => [c.intent, c]));
  const fine = byIntent.get('Fault: fine');
  assert.equal(fine.fault, 'none');
  assert.equal(fine.error, undefined);
  assert.equal(byIntent.get('Fault: no prefix').fault, 'yours');
  assert.match(byIntent.get('Fault: no prefix').error, /Invalid target_studio_id 'alpha'/);
  assert.equal(byIntent.get('Fault: no such machine').fault, 'yours');
  assert.equal(byIntent.get('Fault: machine turned off').fault, 'user');
  assert.ok(byIntent.get('Fault: machine turned off').error.length <= 300);
});
