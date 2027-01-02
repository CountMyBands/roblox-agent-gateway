// Routing, refusals, tool switches, time limits, and who is connected (GET /api/clients), through the real MCP
// endpoint against mock machines; and what a call's caller is told when its link breaks or goes out of date.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { mcpClient, mockMachine, startGateway, textOf, tmpDir, waitFor } from './helpers.mjs';
import { HEALTH_LONG_CALL_TIMEOUT_MS, HEALTH_RECONNECT_INITIAL_MS } from '../src/constants/health.js';
import { PLAYTESTS_TRANSITION_TIMEOUT_MS } from '../src/constants/playtests.js';
import { GATEWAY_MODE } from '../src/constants/tools.js';

globalThis.location ??= /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:4747' });
globalThis.sessionStorage ??= /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
const { connectedClient } = await import('../dashboard/views/connect.js');

/** @type {Awaited<ReturnType<typeof startGateway>>} */
let g;
before(async () => {
  g = await startGateway([
    mockMachine('main-pc', { MOCK_DESC: 'FIRST', MOCK_JUNK_SCHEMA: '1', MOCK_SAVE: '1' }),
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
  const own = g.gw.router.hooks.placeSaved;
  assert.equal(typeof own, 'function', 'the launch feature hears of saves');
  t.after(() => { g.gw.router.use({ hooks: { placeSaved: own } }); });
  const heard = [];
  g.gw.router.use({ hooks: { placeSaved: async (id, result) => { await new Promise((r) => setTimeout(r, 20)); heard.push([id, textOf(result)]); throw new Error('its own problem'); } } });
  const saved = await g.call('save_place', { target_studio_id: 'main-pc:alpha', intent: 'Save it' });
  assert.equal(saved.isError, false, textOf(saved));
  assert.deepEqual(heard, [['main-pc:alpha', textOf(saved)]]);
  await g.call('get_studio_state', { target_studio_id: 'main-pc:alpha', intent: 'Check the mode' });
  assert.equal(heard.length, 1, 'saves alone');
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

test('turned-off tools: hidden when off everywhere (Studio\'s generate tools from the start), refused per machine with the rule named', async (t) => {
  const offered = (await g.client.listTools()).tools.map((x) => x.name);
  assert.ok(!offered.includes('generate_mesh') && offered.includes('echo'), 'TOOLS_OFF_BY_DEFAULT: off until the user turns it on');
  const mesh = await g.call('generate_mesh', { target_studio_id: 'main-pc:alpha', prompt: 'a chair', intent: 'Make a chair' });
  assert.equal(textOf(mesh), "Tool 'generate_mesh' is disabled in Roblox Agent Gateway. (rule: Tools turned off)");
  await withRules(t, [
    { rule: 'tools.disabled', value: ['echo'] },
    { rule: 'tools.disabled', scope: 'machine', target: 'test-mac', value: ['echo', 'get_studio_state'] },
  ]);
  const names = (await g.client.listTools()).tools.map((x) => x.name);
  assert.ok(!names.includes('echo'), 'off everywhere: hidden');
  assert.ok(names.includes('generate_mesh'), 'turned on, listed again');
  assert.ok(names.includes('get_studio_state'), 'still offered by main-pc');
  const r = await g.call('get_studio_state', { target_studio_id: 'test-mac:gamma' });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /disabled on machine 'test-mac' \(test-mac label\).*\(rule: Tools turned off\)/s);
  assert.equal((await decisions('tools.disabled')).at(-1).machine, 'test-mac');
});

test('a call for an unknown or turned-off machine, or for none, is refused, and told which rule stopped it', async (t) => {
  const bare = await g.call('get_studio_state', { target_studio_id: 'alpha' });
  assert.equal(bare.isError, true);
  assert.match(textOf(bare), /Invalid target_studio_id 'alpha'.*for example 'main-pc:<id>'.*\(fixed in code: tools\.TOOLS_REQUIRE_TARGET_STUDIO_ID\)/s);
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
  const updated = path.join(tmpDir(), 'studio-updated');
  const m = await startGateway([mockMachine('main-pc', { MOCK_EXIT_ON_CODE: 'delete-one', MOCK_RAN_FILE: ran, MOCK_STALE_PROXY_FILE: updated })], { mode: 'full' });
  t.after(() => m.close());
  const out = await m.call('execute_luau', { target_studio_id: 'main-pc:alpha', datamodel_type: 'Edit', code: 'delete-one', intent: 'Delete one part' });
  assert.equal(out.isError, true);
  assert.match(textOf(out), /^'execute_luau' was sent to main-pc:alpha, but the link to machine 'main-pc' \(main-pc label\) broke before the answer came/);
  assert.match(textOf(out), /It may have run in Studio, so it was not sent again: check what it changed before you repeat it\./);
  assert.ok((await m.client.listTools()).tools.some((x) => x.name === 'execute_luau'), 'its tools stay listed meanwhile (TOOLS_LIST_OFFLINE_MACHINES)');
  await waitFor(() => m.gw.backends.get('main-pc')?.state === 'connected', undefined, 'the link to come back by itself');
  const down = (await m.activity()).filter((e) => e.constant === 'health.HEALTH_RECONNECT_INITIAL_MS');
  assert.equal(down[0]?.detail.delayMs, HEALTH_RECONNECT_INITIAL_MS, 'the first wait before it tries again');
  assert.equal(fs.readFileSync(ran, 'utf8'), 'delete-one\n', 'it reached Studio once');
  const check = () => m.call('execute_luau', { target_studio_id: 'main-pc:alpha', datamodel_type: 'Edit', code: 'return 1', intent: 'Check' });
  const after = await check();
  assert.notEqual(after.isError, true, textOf(after));

  // Studio updates itself under the link: every call there fails until the link restarts, which it does by itself once
  // nothing runs there (machines.staleLinkRestart; its own check every few seconds, asked for here).
  fs.writeFileSync(updated, '');
  const stale = await check();
  assert.equal(stale.isError, true);
  assert.match(textOf(stale), /Client proxy is out of date/);
  await m.gw.features.staleLinks.tick();
  const again = await check();
  assert.notEqual(again.isError, true, textOf(again));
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

// ------------------------------------------------------------------ who is connected

test('over MCP: initialize records the name, a call moves lastCallAt, DELETE ends the session, /api/clients leaks no id, header or token', async () => {
  const transport = new StreamableHTTPClientTransport(new URL(g.gw.url));
  const claude = mcpClient({ name: 'claude-code', version: '2.0.0' });
  await claude.connect(transport);
  assert.ok(transport.sessionId, 'the gateway handed out a session id');
  let body = (await g.api('GET', '/clients')).body;
  assert.deepEqual(body.clients.map((c) => [c.name, c.version]).sort(), [['Claude Code', '2.0.0'], ['test-agent', '1.0.0']]);
  assert.equal(body.clients.find((c) => c.name === 'Claude Code').lastCallAt, null);
  await claude.callTool({ name: 'list_roblox_studios', arguments: { intent: 'See what is open' } });
  body = (await g.api('GET', '/clients')).body;
  const row = body.clients.find((c) => c.name === 'Claude Code');
  assert.ok(row?.lastCallAt, 'the call moved lastCallAt');
  assert.deepEqual(row.inFlight, []);
  assert.equal(body.latest.name, 'Claude Code');

  // Activity's call row carries the client's name, and who called it, as the MCP connection says (History has the same row).
  const call = (await g.activity()).filter((e) => e.type === 'call' && e.tool === 'list_roblox_studios').at(-1);
  assert.deepEqual([call.client, call.session, call.clientName, call.clientVersion], ['Claude Code', transport.sessionId, 'claude-code', '2.0.0']);
  const hist = (await g.api('GET', '/history')).body.calls.filter((e) => e.tool === 'list_roblox_studios');
  assert.equal(hist.at(-1).session, transport.sessionId);

  // Names only: no session id, header or token anywhere in the answer.
  const text = JSON.stringify(body);
  assert.ok(!text.includes(transport.sessionId), 'no session id');
  assert.ok(!text.includes(g.gw.adminToken()), 'no admin token');
  assert.ok(!/mcp-session-id|authorization|x-gateway-admin|user-agent|headers/i.test(text), 'no header names');
  assert.deepEqual(Object.keys(row).sort(), ['connectedAt', 'inFlight', 'lastCallAt', 'n', 'name', 'version']);
  assert.equal((await g.api('GET', '/clients', undefined, { as: null })).status, 401, 'needs a token');

  // Connect's footer names the client heard from last.
  assert.deepEqual(connectedClient(body), { name: 'Claude Code', at: row.lastCallAt });
  assert.equal(connectedClient({ clients: [], latest: null }), null);

  // Ending the session drops it from the list.
  await transport.terminateSession();
  await claude.close();
  body = (await g.api('GET', '/clients')).body;
  assert.deepEqual(body.clients.map((c) => c.name), ['test-agent']);
  assert.equal(body.latest.name, 'Claude Code', 'still the latest client heard from');
  // DELETE without a known session is refused.
  assert.equal((await fetch(g.gw.url, { method: 'DELETE' })).status, 405);
});

test('each machine sees only its own connections: the hub its own, each paired device its own', async (t) => {
  const tokenA = (await g.api('POST', '/devices/test-mac/tokens')).body.token;
  const tokenB = (await g.api('POST', '/devices/spare/tokens')).body.token;
  assert.ok(tokenA && tokenB);
  /** An agent whose initialize carries a device's token (or none: the hub's own endpoint). */
  const connect = async (/** @type {string} */ name, /** @type {string|null} */ token) => {
    const transport = new StreamableHTTPClientTransport(new URL(g.gw.url), token ? { requestInit: { headers: { Authorization: `Bearer ${token}` } } } : {});
    const client = mcpClient({ name, version: '1.0.0' });
    await client.connect(transport);
    t.after(async () => { await transport.terminateSession().catch(() => {}); await client.close(); });
    await client.callTool({ name: 'list_roblox_studios', arguments: { intent: `${name} looks` } });
  };
  await connect('hub-agent', null);
  await connect('mac-agent', tokenA);
  await connect('pc-agent', tokenB);
  // A token that proves nothing does not make a session anyone else's: it stays the hub's.
  await connect('stray-agent', 'not-a-real-token');

  const names = async (/** @type {string} */ as) => {
    const { body } = await g.api('GET', '/clients', undefined, { as });
    return { clients: body.clients.map((c) => c.name).sort(), latest: body.latest?.name ?? null };
  };
  assert.deepEqual(await names('hub'), { clients: ['hub-agent', 'stray-agent', 'test-agent'], latest: 'stray-agent' }, 'the hub: its own sessions only');
  assert.deepEqual(await names(tokenA), { clients: ['mac-agent'], latest: 'mac-agent' }, 'device A: its own only');
  assert.deepEqual(await names(tokenB), { clients: ['pc-agent'], latest: 'pc-agent' }, 'device B: its own only');
  // Activity's Who column names every call's client, whoever it belongs to.
  const who = (await g.activity()).filter((e) => e.type === 'call' && e.tool === 'list_roblox_studios').slice(-4).map((e) => e.client);
  assert.deepEqual(who, ['hub-agent', 'mac-agent', 'pc-agent', 'stray-agent']);
});

// ------------------------------------------------------------------ time limits

test('each kind of call gets the time limit its rule sets, and a timed-out call is never resent', async (t) => {
  // Its own gateway: every list of Studios would wait for the stuck one.
  const m = await startGateway([mockMachine('main-pc', {
    MOCK_ENDS_WITH_INPUT: '1', MOCK_STUDIOS: '[{"id":"alpha","name":"Alpha"},{"id":"stuck","name":"Stuck","stuck":true},{"id":"slow","name":"Slow"}]',
  })], { mode: 'full' });
  t.after(() => m.close());
  const limitTo = (rule, value) => m.gw.store.set({ by: 'test', rule, scope: 'machine', target: 'main-pc', value });
  limitTo('health.probeTimeoutMs', 500);
  limitTo('health.callTimeoutMs', 1000);
  const limit = async () => { const d = (await m.activity()).filter((e) => e.constant === 'health.HEALTH_NEVER_RETRY_TIMED_OUT_CALLS').at(-1); return [d.action, d.detail.timeoutMs, d.detail.timeoutRule, d.detail.tool, d.machine]; };

  // get_studio_state: the quick check limit. It answers with what the gateway knows; the skip is still a Decision.
  const probe = await m.call('get_studio_state', { target_studio_id: 'main-pc:stuck' });
  assert.equal(probe.isError, true);
  assert.match(textOf(probe), /^- Current Studio Mode: Unknown \(not responding\)/);
  assert.deepEqual(await limit(), ['skip', 500, 'health.probeTimeoutMs', 'get_studio_state', 'main-pc']);

  // An ordinary call: health.callTimeoutMs. The Studio never answers it.
  const slow = await m.call('echo', { target_studio_id: 'main-pc:slow', delay_ms: 600_000, intent: 'slow' });
  assert.equal(slow.isError, true);
  assert.deepEqual(await limit(), ['skip', 1000, 'health.callTimeoutMs', 'echo', 'main-pc']);
  const counts = JSON.parse(textOf(await m.gw.backends.get('main-pc').call('mock_call_counts', {}, 60_000)));
  assert.equal(counts.echo, 1, 'the timed-out echo was not resent');

  // A long-running tool and a Play transition: limits fixed in code, whatever the machine's call timeout.
  assert.deepEqual(m.gw.router.timeoutFor('generate_mesh', 'main-pc'), { ms: HEALTH_LONG_CALL_TIMEOUT_MS, rule: 'health.HEALTH_LONG_CALL_TIMEOUT_MS' });
  assert.deepEqual(m.gw.router.timeoutFor('start_stop_play', 'main-pc'), { ms: PLAYTESTS_TRANSITION_TIMEOUT_MS, rule: 'playtests.PLAYTESTS_TRANSITION_TIMEOUT_MS' });

  // The machine's MCP server still answered pings, so it was never restarted, and another Studio there is unaffected.
  assert.equal((await m.activity()).some((e) => e.constant === 'health.HEALTH_PING_TIMEOUT_MS'), false);
  assert.equal(m.gw.backends.get('main-pc').lastRestart, null);
  for (const rule of ['health.probeTimeoutMs', 'health.callTimeoutMs']) limitTo(rule, undefined);
  const ok = await m.call('get_studio_state', { target_studio_id: 'main-pc:alpha' });
  assert.equal(ok.isError, false, textOf(ok));
});
