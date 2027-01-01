// Routing, the merged tool catalog and Studio list, refusals and the
// instructions, through the real MCP endpoint against two mock machines.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { mockMachine, startGateway, textOf, tmpDir, waitFor } from './helpers.mjs';
import { GATEWAY_MODE } from '../src/constants/tools.js';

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
