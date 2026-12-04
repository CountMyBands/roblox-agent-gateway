// Time limits from rules, the never-resend rail, reconnecting after the Studio
// MCP server exits, cached tool lists for down machines, lenient tool lists.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { mockMachine, sleep, startGateway, textOf, tmpDir, waitFor } from './helpers.mjs';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Router } from '../src/core/router.js';
import { HEALTH_LIST_TIMEOUT_MS, HEALTH_RECONNECT_INITIAL_MS } from '../src/constants/health.js';

const counts = async (gw, machine) => JSON.parse(textOf(await gw.backends.get(machine).call('mock_call_counts', {}, 5000)));
/** The last Decision naming a rule id, or a constant ('area.NAME'). */
const lastDecision = async (g, reason) => (await g.activity()).filter((e) => e.kind === 'decision' && (e.rule === reason || e.constant === reason)).at(-1);
const NEVER_RESEND = 'health.HEALTH_NEVER_RETRY_TIMED_OUT_CALLS';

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

  // get_studio_state: the quick check limit (HEALTH_PROBE_TOOLS / health.probeTimeoutMs).
  let started = Date.now();
  const probe = await g.call('get_studio_state', { target_studio_id: 'pc:stuck' });
  const probeMs = Date.now() - started;
  assert.equal(probe.isError, true);
  assert.ok(probeMs >= 450 && probeMs < 2500, `probe took ${probeMs} ms`);
  assert.match(textOf(probe), /got no answer from pc:stuck within 1s; the request was cancelled and not repeated.*\(fixed in code: health\.HEALTH_NEVER_RETRY_TIMED_OUT_CALLS\)/s);
  let d = await lastDecision(g, NEVER_RESEND);
  assert.deepEqual([d.action, d.detail.timeoutMs, d.detail.timeoutRule, d.machine], ['skip', 500, 'health.probeTimeoutMs', 'pc']);

  // An ordinary call: health.callTimeoutMs (set to 1 s for this machine).
  started = Date.now();
  const slow = await g.call('echo', { target_studio_id: 'pc:alpha', delay_ms: 3000, intent: 'slow' });
  const slowMs = Date.now() - started;
  assert.equal(slow.isError, true);
  assert.ok(slowMs >= 950 && slowMs < 2800, `call took ${slowMs} ms`);
  d = await lastDecision(g, NEVER_RESEND);
  assert.deepEqual([d.detail.timeoutMs, d.detail.timeoutRule, d.detail.tool], [1000, 'health.callTimeoutMs', 'echo']);

  // A long-running tool: HEALTH_LONG_RUNNING_TOOLS / health.longCallTimeoutMs.
  g.gw.store.set({ rule: 'health.longCallTimeoutMs', value: 1500, by: 'test' });
  const job = await g.call('generate_mesh', { target_studio_id: 'pc:alpha', prompt: 'a chair', delay_ms: 3000, intent: 'job' });
  assert.equal(job.isError, true);
  d = await lastDecision(g, NEVER_RESEND);
  assert.deepEqual([d.detail.timeoutMs, d.detail.timeoutRule], [1500, 'health.longCallTimeoutMs']);

  // A Play transition: PLAYTESTS_TRANSITION_TOOLS / playtests.transitionTimeoutMs, with its own wording.
  const play = await g.call('start_stop_play', { target_studio_id: 'pc:alpha', is_start: true, intent: 'play' });
  assert.equal(play.isError, true);
  assert.match(textOf(play), /'start_stop_play' did not respond within 0 minutes.*do NOT re-send 'start_stop_play'/s);
  d = await lastDecision(g, NEVER_RESEND);
  assert.deepEqual([d.detail.timeoutMs, d.detail.timeoutRule], [1000, 'playtests.transitionTimeoutMs']);

  // Let every delayed call finish in the mock, then count: each was sent exactly once.
  await sleep(3500);
  const c = await counts(g.gw, 'pc');
  assert.equal(c.echo, 1, 'the timed-out echo was not resent');
  assert.equal(c.generate_mesh, 1);
  assert.equal(c.start_stop_play, 1);
  assert.equal(c.get_studio_state, 1);
  // The machine's MCP server still answered pings, so it was never restarted.
  assert.equal(await lastDecision(g, 'health.HEALTH_PING_TIMEOUT_MS'), undefined);
  assert.equal(g.gw.backends.get('pc').lastRestart, null);
  // A responsive Studio on the same machine is unaffected.
  const ok = await g.call('get_studio_state', { target_studio_id: 'pc:alpha' });
  assert.equal(ok.isError, false, textOf(ok));
});

test('the Studio list gets its own fixed time limit; a slow machine becomes a problem line, the others still list', async () => {
  const rules = createRegistry();
  const timedOut = new McpError(ErrorCode.RequestTimeout, 'Request timed out');
  /** A machine that answers list_roblox_studios at once, or times out. @param {string} id @param {boolean} slow */
  const machine = (id, slow) => ({
    id, label: id, enabled: true, remote: false, state: 'connected', generation: 1, tools: [],
    /** @param {string} tool @param {*} _args @param {number} timeoutMs */
    async call(tool, _args, timeoutMs) {
      assert.equal(tool, 'list_roblox_studios');
      assert.equal(timeoutMs, HEALTH_LIST_TIMEOUT_MS, 'the list waits HEALTH_LIST_TIMEOUT_MS');
      if (slow) throw timedOut;
      return { content: [{ type: 'text', text: JSON.stringify({ studios: [{ id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' }] }) }] };
    },
  });
  const router = new Router({ rules, activity: new Activity(rules), backends: /** @type {*} */ ([machine('fast', false), machine('slow', true)]) });
  assert.deepEqual(router.timeoutFor('list_roblox_studios', 'fast'), { ms: HEALTH_LIST_TIMEOUT_MS, rule: 'health.HEALTH_LIST_TIMEOUT_MS' });
  const list = JSON.parse(textOf(await router.call('list_roblox_studios', {})));
  assert.deepEqual(list.studios.map((s) => s.target_studio_id), ['fast:alpha', 'fast:beta']);
  assert.deepEqual(list.problems, [`slow: no answer within ${HEALTH_LIST_TIMEOUT_MS / 1000} s (health.HEALTH_LIST_TIMEOUT_MS)`]);
});

test('a machine reconnects by itself after its Studio MCP server exits, and its tools stay listed meanwhile', async (t) => {
  const g = await startGateway([mockMachine('pc')]);
  t.after(() => g.close());
  const b = g.gw.backends.get('pc');
  const firstPid = b.pid;
  assert.ok(firstPid, 'the Studio MCP server runs as a child process');
  process.kill(firstPid);
  await waitFor(() => b.state === 'down', 10000, 'the machine to go down');
  // Down, but its last tool list is still offered (TOOLS_LIST_OFFLINE_MACHINES).
  assert.ok((await g.client.listTools()).tools.some((x) => x.name === 'get_studio_state'));
  const down = await lastDecision(g, 'health.HEALTH_RECONNECT_INITIAL_MS');
  assert.ok(down, 'going down is a Decision naming the reconnect constant');
  assert.equal(down.detail.delayMs, HEALTH_RECONNECT_INITIAL_MS, 'first reconnect delay from the constant');
  await waitFor(() => b.state === 'connected', 15000, 'the machine to reconnect');
  assert.notEqual(b.pid, firstPid);
  const r = await g.call('get_studio_state', { target_studio_id: 'pc:alpha' });
  assert.equal(r.isError, false, textOf(r));
});

test('a machine that is down from the start is listed from its cached tools', async (t) => {
  const dataDir = tmpDir();
  fs.mkdirSync(path.join(dataDir, 'cache'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'cache', 'away.tools.json'), JSON.stringify([{ name: 'cached_only_tool', description: 'from cache', inputSchema: { type: 'object', properties: { studio_id: { type: 'string' } } } }]));
  const away = { id: 'away', label: 'Away', enabled: true, transport: { kind: 'local', command: path.join(dataDir, 'missing-studio-mcp.exe'), args: [] } };
  const g = await startGateway([mockMachine('pc'), away], { dataDir });
  t.after(() => g.close());
  await waitFor(() => g.gw.backends.get('away').state === 'down', 10000, 'the missing machine to fail');
  assert.ok((await g.client.listTools()).tools.some((x) => x.name === 'cached_only_tool'));
  const list = JSON.parse(textOf(await g.call('list_roblox_studios')));
  assert.equal(list.problems.length, 1);
  assert.match(list.problems[0], /^away: /);
  assert.ok(fs.existsSync(path.join(dataDir, 'cache', 'pc.tools.json')), 'a connected machine\'s tool list is cached');
});

test('lenient tool lists: a Studio build with junk schemas connects, with the nameless tool dropped', async (t) => {
  const junk = mockMachine('junky', { MOCK_JUNK_SCHEMA: '1' });
  const g = await startGateway([junk], { waitConnected: false });
  t.after(() => g.close());
  await waitFor(() => g.gw.backends.get('junky').state === 'connected', 15000, 'lenient connect');
  assert.ok(g.gw.backends.get('junky').tools.every((x) => typeof x.name === 'string'), 'the nameless tool is dropped');
  assert.ok(g.gw.backends.get('junky').tools.every((x) => !JSON.stringify(x).includes('__hidden_json_table')), 'junk keys are stripped');
});
