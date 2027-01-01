// Time limits from rules, the never-resend rail, reconnecting after the Studio
// MCP server exits, cached tool lists for down machines, lenient tool lists.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mockMachine, sleep, startGateway, textOf, waitFor } from './helpers.mjs';
import { HEALTH_LONG_CALL_TIMEOUT_MS, HEALTH_RECONNECT_INITIAL_MS } from '../src/constants/health.js';
import { PLAYTESTS_TRANSITION_TIMEOUT_MS } from '../src/constants/playtests.js';

const counts = async (gw, machine) => JSON.parse(textOf(await gw.backends.get(machine).call('mock_call_counts', {}, 5000)));
/** The last Decision naming a rule id, or a constant ('area.NAME'). */
const lastDecision = async (g, reason) => (await g.activity()).filter((e) => e.kind === 'decision' && (e.rule === reason || e.constant === reason)).at(-1);
const NEVER_RESEND = 'health.HEALTH_NEVER_RETRY_TIMED_OUT_CALLS';

test('each kind of call gets the time limit its rule sets, and a timed-out call is never resent', async (t) => {
  const g = await startGateway([
    mockMachine('pc', {
      // gamma stays responsive, so the machine never has every Studio quarantined
      MOCK_STUDIOS: '[{"id":"alpha","name":"Alpha"},{"id":"stuck","name":"Stuck","stuck":true},{"id":"gamma","name":"Gamma"}]',
      MOCK_DELAY_TOOLS: '{"start_stop_play":4000}',
    }),
  ], {
    mode: 'full',
    values: [
      { rule: 'health.probeTimeoutMs', scope: 'machine', target: 'pc', value: 500 },
      { rule: 'health.callTimeoutMs', scope: 'machine', target: 'pc', value: 1000 },
    ],
  });
  t.after(() => g.close());

  // get_studio_state: the quick check limit (HEALTH_PROBE_TOOLS / health.probeTimeoutMs).
  let started = Date.now();
  const probe = await g.call('get_studio_state', { target_studio_id: 'pc:stuck' });
  const probeMs = Date.now() - started;
  assert.equal(probe.isError, true);
  assert.ok(probeMs >= 450 && probeMs < 2500, `probe took ${probeMs} ms`);
  // get_studio_state answers with what the gateway knows (the studios feature's timeoutAnswer, as v2); the skip is still a Decision.
  assert.match(textOf(probe), /^- Current Studio Mode: Unknown \(not responding\)/);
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

  // A long-running tool and a Play transition: limits fixed in code, whatever the machine's call timeout.
  assert.deepEqual(g.gw.router.timeoutFor('generate_mesh', 'pc'), { ms: HEALTH_LONG_CALL_TIMEOUT_MS, rule: 'health.HEALTH_LONG_CALL_TIMEOUT_MS' });
  assert.deepEqual(g.gw.router.timeoutFor('start_stop_play', 'pc'), { ms: PLAYTESTS_TRANSITION_TIMEOUT_MS, rule: 'playtests.PLAYTESTS_TRANSITION_TIMEOUT_MS' });

  // Let every delayed call finish in the mock, then count: each was sent exactly once.
  await sleep(3500);
  const c = await counts(g.gw, 'pc');
  assert.equal(c.echo, 1, 'the timed-out echo was not resent');
  // get_studio_state also counts the breaker's own re-checks of the stuck Studio (studios feature), never a resend.
  const agentCalls = (await g.activity()).filter((e) => e.kind === 'event' && e.type === 'call' && e.tool === 'get_studio_state').length;
  assert.equal(agentCalls, 1, 'the agent sent get_studio_state once');
  // The machine's MCP server still answered pings, so it was never restarted.
  assert.equal(await lastDecision(g, 'health.HEALTH_PING_TIMEOUT_MS'), undefined);
  assert.equal(g.gw.backends.get('pc').lastRestart, null);
  // A responsive Studio on the same machine is unaffected (alpha's full timeout quarantined alpha itself).
  const ok = await g.call('get_studio_state', { target_studio_id: 'pc:gamma' });
  assert.equal(ok.isError, false, textOf(ok));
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
