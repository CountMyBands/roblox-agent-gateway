// Time limits from rules, the never-resend rail, reconnecting after the Studio
// MCP server exits, cached tool lists for down machines, lenient tool lists.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mockMachine, sleep, startGateway, textOf, tmpDir, waitFor } from './helpers.mjs';

const counts = async (gw, machine) => JSON.parse(textOf(await gw.backends.get(machine).call('mock_call_counts', {}, 5000)));
const lastDecision = async (g, rule) => (await g.activity()).filter((e) => e.kind === 'decision' && e.rule === rule).at(-1);

test('each kind of call gets the time limit its rule sets, and a timed-out call is never resent', async (t) => {
  const g = await startGateway([
    mockMachine('pc', {
      MOCK_STUDIOS: '[{"id":"alpha","name":"Alpha"},{"id":"stuck","name":"Stuck","stuck":true}]',
      MOCK_DELAY_TOOLS: '{"start_stop_play":4000}',
    }),
  ], {
    values: [
      { rule: 'gateway.mode', value: 'full' },
      { rule: 'health.probeTimeoutMs', scope: 'machine', target: 'pc', value: 500 },
      { rule: 'health.callTimeoutMs', scope: 'machine', target: 'pc', value: 1000 },
      { rule: 'playtests.transitionTimeoutMs', scope: 'machine', target: 'pc', value: 1000 },
    ],
  });
  t.after(() => g.close());

  // get_studio_state: the quick check limit (health.probeTools / health.probeTimeoutMs).
  let started = Date.now();
  const probe = await g.call('get_studio_state', { target_studio_id: 'pc:stuck' });
  const probeMs = Date.now() - started;
  assert.equal(probe.isError, true);
  assert.ok(probeMs >= 450 && probeMs < 2500, `probe took ${probeMs} ms`);
  assert.match(textOf(probe), /got no answer from pc:stuck within 1s; the request was cancelled and not repeated.*\(rule: Never resend a timed-out call\)/s);
  let d = await lastDecision(g, 'health.neverRetryTimedOutCalls');
  assert.deepEqual([d.action, d.detail.timeoutMs, d.detail.timeoutRule, d.machine], ['skip', 500, 'health.probeTimeoutMs', 'pc']);

  // An ordinary call: health.callTimeoutMs (set to 1 s for this machine).
  started = Date.now();
  const slow = await g.call('echo', { target_studio_id: 'pc:alpha', delay_ms: 3000, intent: 'slow' });
  const slowMs = Date.now() - started;
  assert.equal(slow.isError, true);
  assert.ok(slowMs >= 950 && slowMs < 2800, `call took ${slowMs} ms`);
  d = await lastDecision(g, 'health.neverRetryTimedOutCalls');
  assert.deepEqual([d.detail.timeoutMs, d.detail.timeoutRule, d.detail.tool], [1000, 'health.callTimeoutMs', 'echo']);

  // A long-running tool: health.longRunningTools / health.longCallTimeoutMs.
  g.gw.store.set({ rule: 'health.longCallTimeoutMs', value: 1500, by: 'test' });
  const job = await g.call('generate_mesh', { target_studio_id: 'pc:alpha', prompt: 'a chair', delay_ms: 3000, intent: 'job' });
  assert.equal(job.isError, true);
  d = await lastDecision(g, 'health.neverRetryTimedOutCalls');
  assert.deepEqual([d.detail.timeoutMs, d.detail.timeoutRule], [1500, 'health.longCallTimeoutMs']);

  // A Play transition: playtests.transitionTools / playtests.transitionTimeoutMs, with its own wording.
  const play = await g.call('start_stop_play', { target_studio_id: 'pc:alpha', is_start: true, intent: 'play' });
  assert.equal(play.isError, true);
  assert.match(textOf(play), /'start_stop_play' did not respond within 0 minutes.*do NOT re-send 'start_stop_play'/s);
  d = await lastDecision(g, 'health.neverRetryTimedOutCalls');
  assert.deepEqual([d.detail.timeoutMs, d.detail.timeoutRule], [1000, 'playtests.transitionTimeoutMs']);

  // Let every delayed call finish in the mock, then count: each was sent exactly once.
  await sleep(3500);
  const c = await counts(g.gw, 'pc');
  assert.equal(c.echo, 1, 'the timed-out echo was not resent');
  assert.equal(c.generate_mesh, 1);
  assert.equal(c.start_stop_play, 1);
  assert.equal(c.get_studio_state, 1);
  // The machine's MCP server still answered pings, so it was never restarted.
  assert.equal(await lastDecision(g, 'health.pingTimeoutMs'), undefined);
  assert.equal(g.gw.backends.get('pc').lastRestart, null);
  // A responsive Studio on the same machine is unaffected.
  const ok = await g.call('get_studio_state', { target_studio_id: 'pc:alpha' });
  assert.equal(ok.isError, false, textOf(ok));
});

test('with the never-resend rail turned off, a timed-out call is sent once more', async (t) => {
  const g = await startGateway([mockMachine('pc')], {
    values: [
      { rule: 'gateway.mode', value: 'full' },
      { rule: 'health.callTimeoutMs', value: 1000 },
      { rule: 'health.neverRetryTimedOutCalls', value: false },
    ],
    unfix: ['health.neverRetryTimedOutCalls'],
  });
  t.after(() => g.close());
  const r = await g.call('echo', { target_studio_id: 'pc:alpha', delay_ms: 1800, intent: 'slow' });
  assert.equal(r.isError, true);
  const retry = (await g.activity()).find((e) => e.kind === 'decision' && e.rule === 'health.neverRetryTimedOutCalls' && e.action === 'retry');
  assert.ok(retry, 'the resend is a Decision');
  await sleep(2000);
  assert.equal((await counts(g.gw, 'pc')).echo, 2);
});

test('the Studio list gets its own time limit; a slow machine becomes a problem line, the others still list', async (t) => {
  const g = await startGateway([mockMachine('fast'), mockMachine('slow', { MOCK_LIST_DELAY_MS: '3000' })], {
    values: [{ rule: 'health.listTimeoutMs', value: 1000 }], unfix: ['health.listTimeoutMs'],
  });
  t.after(() => g.close());
  const started = Date.now();
  const list = JSON.parse(textOf(await g.call('list_roblox_studios')));
  assert.ok(Date.now() - started < 2800);
  assert.deepEqual(list.studios.map((s) => s.target_studio_id), ['fast:alpha', 'fast:beta']);
  assert.deepEqual(list.problems, ['slow: no answer within 1 s (health.listTimeoutMs)']);
});

test('a machine reconnects by itself after its Studio MCP server exits, and its tools stay listed meanwhile', async (t) => {
  const g = await startGateway([mockMachine('pc')], { values: [{ rule: 'health.reconnect.initialMs', value: 1500 }], unfix: ['health.reconnect.initialMs'] });
  t.after(() => g.close());
  const b = g.gw.backends.get('pc');
  const firstPid = b.pid;
  assert.ok(firstPid, 'the Studio MCP server runs as a child process');
  process.kill(firstPid);
  await waitFor(() => b.state === 'down', 10000, 'the machine to go down');
  // Down, but its last tool list is still offered (tools.listOfflineMachines).
  assert.ok((await g.client.listTools()).tools.some((x) => x.name === 'get_studio_state'));
  const down = (await g.activity()).find((e) => e.kind === 'decision' && e.rule === 'health.reconnect.initialMs');
  assert.ok(down, 'going down is a Decision naming the reconnect rule');
  assert.equal(down.detail.delayMs, 1500, 'first reconnect delay from the rule value');
  await waitFor(() => b.state === 'connected', 15000, 'the machine to reconnect');
  assert.notEqual(b.pid, firstPid);
  const r = await g.call('get_studio_state', { target_studio_id: 'pc:alpha' });
  assert.equal(r.isError, false, textOf(r));
});

test('a machine that is down from the start is listed from its cached tools, unless the rule says not to', async (t) => {
  const dataDir = tmpDir();
  fs.mkdirSync(path.join(dataDir, 'cache'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'cache', 'away.tools.json'), JSON.stringify([{ name: 'cached_only_tool', description: 'from cache', inputSchema: { type: 'object', properties: { studio_id: { type: 'string' } } } }]));
  const away = { id: 'away', label: 'Away', enabled: true, transport: { kind: 'local', command: path.join(dataDir, 'missing-studio-mcp.exe'), args: [] } };
  const g = await startGateway([mockMachine('pc'), away], { dataDir, unfix: ['tools.listOfflineMachines'] });
  t.after(() => g.close());
  await waitFor(() => g.gw.backends.get('away').state === 'down', 10000, 'the missing machine to fail');
  assert.ok((await g.client.listTools()).tools.some((x) => x.name === 'cached_only_tool'));
  const list = JSON.parse(textOf(await g.call('list_roblox_studios')));
  assert.equal(list.problems.length, 1);
  assert.match(list.problems[0], /^away: /);
  assert.ok(fs.existsSync(path.join(dataDir, 'cache', 'pc.tools.json')), 'a connected machine\'s tool list is cached');
  g.gw.store.set({ rule: 'tools.listOfflineMachines', value: false, by: 'test' });
  assert.ok(!(await g.client.listTools()).tools.some((x) => x.name === 'cached_only_tool'));
});

test('lenient tool lists: a Studio build with junk schemas connects only while the lenient rule is on', async (t) => {
  const junk = mockMachine('junky', { MOCK_JUNK_SCHEMA: '1' });
  const strict = await startGateway([junk], { waitConnected: false, unfix: ['machines.lenientToolSchemas', 'health.reconnect.initialMs'] });
  t.after(() => strict.close());
  await waitFor(() => strict.gw.backends.get('junky').state === 'connected', 15000, 'lenient connect');
  assert.ok(strict.gw.backends.get('junky').tools.every((x) => typeof x.name === 'string'), 'the nameless tool is dropped');

  strict.gw.store.set({ rule: 'machines.lenientToolSchemas', value: false, by: 'test' });
  strict.gw.store.set({ rule: 'health.reconnect.initialMs', value: 5000, by: 'test' });
  const ok = await strict.gw.backends.get('junky').restart('test: strict tool list');
  assert.equal(ok, false, 'strict MCP validation rejects the malformed list');
  assert.equal(strict.gw.backends.get('junky').state, 'down');
});
