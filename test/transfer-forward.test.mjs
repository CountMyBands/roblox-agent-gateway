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
import { TRANSFER_RELAY_V3_DEV_PORT } from '../src/constants/transfer.js';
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
