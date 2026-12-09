// The relay forward that gives a machine paired by code the relay at its own
// 127.0.0.1, over its app's device link (features/transfer/forward.js), and the
// Tailscale address every remote machine falls back to. No app or Tailscale is
// reached: fake device tunnels and a fake tailscale stand in for them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Router } from '../src/core/router.js';
import { createFeature } from '../src/features/transfer/index.js';
import { TRANSFER_FORWARD_RETRY_MIN_MS, TRANSFER_RELAY_V3_DEV_PORT } from '../src/constants/transfer.js';
import { tmpDir } from './helpers.mjs';
import { besideByDefault } from '../src/core/beside.js';

const DEVICE = { kind: 'device', command: '', args: [] };

/** A machine as the router sees it, without any Studio. */
function backend(id, { remote = false, transport = { kind: 'local', command: process.execPath, args: [] } } = {}) {
  return {
    id, label: id, enabled: true, remote, state: 'connected', generation: 0, machine: { id, transport },
    tools: [{ name: 'execute_luau', inputSchema: { type: 'object', properties: { studio_id: { type: 'string' } } } }],
    call: async () => ({ content: [{ type: 'text', text: 'unused' }] }),
    summary() { return { name: id }; },
  };
}

test("a machine paired by code whose app offers tunnels gets the forward over its app's link; an older app keeps the tailnet only", async () => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const router = new Router({ rules, activity, backends: [backend('win'), backend('pc', { remote: true, transport: DEVICE }), backend('old', { remote: true, transport: DEVICE })] });
  const made = [];
  const devices = {
    canTunnel: (machine) => machine === 'pc',
    tunnel: (machine, o) => {
      const t = { machine, o, state: 'starting', started: 0, stopped: false };
      made.push(t);
      return { start() { t.started += 1; }, stop() { t.stopped = true; t.state = 'stopped'; }, state: () => t.state, error: () => null, attempts: () => t.started, summary: () => ({ state: t.state }) };
    },
  };
  const tailscale = async (args) => (args[0] === 'status' ? { error: null, stdout: JSON.stringify({ Self: { DNSName: 'hub.tail1234.ts.net.' } }), stderr: '' } : { error: new Error('not here'), stdout: '', stderr: 'not here' });
  const feature = createFeature({ rules, activity, router, dataDir: tmpDir(), deps: { relayPort: 0, tailscale, devices } });
  await feature.start();
  const tailnet = `http://hub.tail1234.ts.net:${feature.port}`;
  try {
    assert.deepEqual(made.map((t) => [t.machine, t.o.direction, t.o.port, t.o.remotePort, t.started]), [['pc', 'R', feature.port, feature.port, 1]], 'only pc: win is the hub, old offers no tunnels');
    assert.equal(made[0].o.retryMinMs, TRANSFER_FORWARD_RETRY_MIN_MS);
    // Until the app listens, the tailnet only; then its own 127.0.0.1 first (TRANSFER_URL_ORDER).
    assert.deepEqual(feature.relayUrlsFor('pc'), [tailnet]);
    made[0].state = 'up';
    assert.deepEqual(feature.relayUrlsFor('pc'), [`http://127.0.0.1:${feature.port}`, tailnet]);
    assert.deepEqual(feature.relayUrlsFor('win'), [`http://127.0.0.1:${feature.port}`], 'the hub reaches its own relay at 127.0.0.1');
    assert.deepEqual(feature.relayUrlsFor('old'), [tailnet], 'an app without tunnels keeps the tailnet (and the inline fallback)');
    assert.equal(feature.summary().machines.find((m) => m.name === 'old').forward, undefined);
    assert.equal(feature.summary().machines.find((m) => m.name === 'pc').forward.state, 'up');
    // A retry is a Decision.
    made[0].o.onRetry({ delayMs: TRANSFER_FORWARD_RETRY_MIN_MS, error: "'pc''s app is not connected" });
    const retry = activity.list().find((e) => e.kind === 'decision' && e.constant === 'transfer.TRANSFER_FORWARD_RETRY_MIN_MS');
    assert.equal(retry.machine, 'pc');
    assert.equal(retry.action, 'retry');
    assert.match(retry.summary, /Retrying the relay forward to 'pc' in 2 s \('pc''s app is not connected\)/);
    assert.equal(made[0].o.said.up(), `relay forward up: pc's 127.0.0.1:${feature.port} reaches this PC's relay`);
  } finally {
    await feature.stop();
  }
  assert.equal(made[0].stopped, true, 'stopped with the feature');
  assert.equal(made.length, 1, 'no forward is started again after stop');
  assert.equal(feature.summary().machines.find((m) => m.name === 'pc').forward, undefined, 'stopped forwards are dropped');
});

test('Tailscale: the tailnet name becomes the fallback address; publishing is skipped beside the live gateway and undone only on quit', async () => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const router = new Router({ rules, activity, backends: [backend('win'), backend('mac', { remote: true, transport: DEVICE })] });
  const calls = [];
  const tailscale = async (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'status') return { error: null, stdout: JSON.stringify({ Self: { DNSName: 'hub.tail1234.ts.net.' } }), stderr: '' };
    return { error: null, stdout: '', stderr: '' };
  };

  // relayListenPort: listen on a free port but advertise the dev port, as with a doorway in front.
  // Only while v3 runs beside v2 by default: from the cut-over (GATEWAY_RELEASE) the rule's port applies.
  if (besideByDefault()) {
    const beside = createFeature({ rules, activity, router, dataDir: tmpDir(), deps: { relayListenPort: 0, tailscale } });
    await beside.start();
    try {
      assert.equal(beside.port, TRANSFER_RELAY_V3_DEV_PORT, 'advertises TRANSFER_RELAY_V3_DEV_PORT, never 4750');
      assert.deepEqual(beside.relayUrlsFor('mac'), [`http://hub.tail1234.ts.net:${TRANSFER_RELAY_V3_DEV_PORT}`]);
      assert.match(beside.summary().tailscale, /^skipped/);
      assert.equal(calls.some((c) => c.startsWith('serve')), false, 'never changes Tailscale settings while v3 runs beside v2');
      assert.ok(activity.list().some((e) => e.constant === 'transfer.TRANSFER_RELAY_V3_DEV_PORT' && e.action === 'skip'));
    } finally { await beside.stop(); }
  }

  calls.length = 0;
  const own = createFeature({ rules, activity, router, dataDir: tmpDir(), deps: { relayPort: 0, tailscale } });
  await own.start();
  assert.equal(own.summary().tailscale, 'published');
  assert.ok(calls.includes(`serve --bg --http=${own.port} http://127.0.0.1:${own.port}`));
  await own.stop();
  assert.equal(calls.some((c) => c.endsWith('off')), false, 'a restart keeps the publication');
  await own.start();
  await own.stop({ quitting: true });
  assert.ok(calls.includes(`serve --http=${own.port} off`), 'quitting unpublishes');
});
