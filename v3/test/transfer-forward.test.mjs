// The SSH reverse forward that gives a remote machine the relay at its own
// 127.0.0.1. ssh is never run: a fake spawn stands in for it.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test, { mock } from 'node:test';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Router } from '../src/core/router.js';
import { createFeature } from '../src/features/transfer/index.js';
import { createRelayForward, relayForwardArgs } from '../src/features/transfer/forward.js';
import { TRANSFER_FORWARD_RETRY_MAX_MS, TRANSFER_FORWARD_RETRY_MIN_MS } from '../src/constants/transfer.js';
import { tmpDir } from './helpers.mjs';

const SSH_ARGS = ['-T', '-i', 'key', '-o', 'BatchMode=yes', 'user@host', 'StudioMCP'];

/** A fake ssh: records how it was started; the test speaks for it. */
function fakeSpawn() {
  const runs = [];
  const spawn = (command, args) => {
    const proc = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stderr.setEncoding = () => {};
    proc.killed = false;
    proc.kill = () => { proc.killed = true; proc.emit('exit', null); };
    runs.push({ command, args, proc });
    return proc;
  };
  return { spawn, runs };
}

/** A machine as the router sees it, without any Studio. */
function backend(id, { remote = false, transport = { kind: 'local', command: process.execPath, args: [] } } = {}) {
  return {
    id, label: id, enabled: true, remote, state: 'connected', generation: 0, machine: { id, transport },
    tools: [{ name: 'execute_luau', inputSchema: { type: 'object', properties: { studio_id: { type: 'string' } } } }],
    call: async () => ({ content: [{ type: 'text', text: 'unused' }] }),
    summary() { return { name: id }; },
  };
}

test('the forward reuses the machine\'s ssh arguments without its remote command', () => {
  assert.deepEqual(relayForwardArgs(SSH_ARGS, 5750), ['-v', '-N', '-o', 'ExitOnForwardFailure=yes', '-R', '127.0.0.1:5750:127.0.0.1:5750', '-T', '-i', 'key', '-o', 'BatchMode=yes', 'user@host']);
});

test('the forward is up only once ssh says so, and a failed one retries with a doubling gap', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const { spawn, runs } = fakeSpawn();
    const lines = [];
    const retries = [];
    const forward = createRelayForward({ name: 'mac', command: 'ssh', args: SSH_ARGS, port: 5750, spawn, log: (l) => lines.push(l), onRetry: (r) => retries.push(r) });
    forward.start();
    assert.equal(runs.length, 1);
    assert.equal(forward.state(), 'starting');

    runs[0].proc.stderr.emit('data', 'Error: remote port forwarding failed for listen port 5750\n');
    runs[0].proc.emit('exit', 255);
    assert.equal(forward.state(), 'down');
    assert.match(forward.error(), /remote port forwarding failed/);
    assert.ok(lines.some((l) => /failed/.test(l)));
    assert.equal(retries[0].delayMs, TRANSFER_FORWARD_RETRY_MIN_MS);
    mock.timers.tick(TRANSFER_FORWARD_RETRY_MIN_MS - 1);
    assert.equal(runs.length, 1);
    mock.timers.tick(1);
    assert.equal(runs.length, 2);

    runs[1].proc.stderr.emit('data', 'debug1: Authentication succeeded (publickey).\ndebug1: remote forward success for: listen 127.0.0.1:5750, connect 127.0.0.1:5750\n');
    assert.equal(forward.state(), 'up');
    assert.equal(forward.summary().error, undefined);

    runs[1].proc.emit('exit', 255);
    assert.equal(forward.state(), 'down');
    assert.equal(retries[1].delayMs, TRANSFER_FORWARD_RETRY_MIN_MS * 2);
    mock.timers.tick(TRANSFER_FORWARD_RETRY_MIN_MS * 2);
    assert.equal(runs.length, 3);

    forward.stop();
    assert.equal(runs[2].proc.killed, true);
    assert.equal(forward.state(), 'stopped');
    mock.timers.tick(TRANSFER_FORWARD_RETRY_MAX_MS * 2);
    assert.equal(runs.length, 3, 'a stopped forward never retries');
  } finally {
    mock.timers.reset();
  }
});

test('the gap never grows past the longest retry gap', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const { spawn, runs } = fakeSpawn();
    const retries = [];
    const forward = createRelayForward({ name: 'mac', command: 'ssh', args: SSH_ARGS, port: 5750, spawn, onRetry: (r) => retries.push(r.delayMs) });
    forward.start();
    for (let i = 0; i < 10; i++) {
      runs.at(-1).proc.emit('exit', 255);
      mock.timers.tick(TRANSFER_FORWARD_RETRY_MAX_MS);
    }
    assert.equal(Math.max(...retries), TRANSFER_FORWARD_RETRY_MAX_MS);
    forward.stop();
  } finally {
    mock.timers.reset();
  }
});

test('the feature forwards only remote ssh machines the rule allows, records retries as Decisions, and stops them', async () => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const ssh = { kind: 'ssh', command: 'ssh', args: SSH_ARGS };
  const router = new Router({
    rules, activity, backends: [
      backend('win'),
      backend('mac', { remote: true, transport: ssh }),
      backend('pc2', { remote: true, transport: ssh }),
      backend('odd', { remote: true, transport: { kind: 'local', command: 'StudioMCP.exe', args: [] } }),
    ],
  });
  rules.useValues({ machines: { pc2: { 'transfer.forward.enabled': false } } });
  const { spawn, runs } = fakeSpawn();
  const tailscale = async () => ({ error: new Error('no tailscale here'), stdout: '', stderr: '' });
  const feature = createFeature({ rules, activity, router, dataDir: tmpDir(), deps: { relayPort: 0, spawn, tailscale } });
  await feature.start();
  try {
    assert.equal(runs.length, 1, 'only mac: win is local, pc2 has the rule off, odd is not ssh');
    assert.equal(runs[0].command, 'ssh');
    assert.ok(runs[0].args.includes(`127.0.0.1:${feature.port}:127.0.0.1:${feature.port}`));
    assert.equal(runs[0].args.includes('StudioMCP'), false);

    // Until ssh reports the forward, the remote machine has no relay address (no tailnet either).
    assert.deepEqual(feature.relayUrlsFor('mac'), []);
    runs[0].proc.stderr.emit('data', 'debug1: remote forward success for: listen 127.0.0.1\n');
    assert.deepEqual(feature.relayUrlsFor('mac'), [`http://127.0.0.1:${feature.port}`]);
    assert.deepEqual(feature.relayUrlsFor('win'), [`http://127.0.0.1:${feature.port}`]);

    runs[0].proc.emit('exit', 255);
    const retry = activity.list().find((e) => e.kind === 'decision' && e.constant === 'transfer.TRANSFER_FORWARD_RETRY_MIN_MS');
    assert.ok(retry, 'a forward retry is a Decision');
    assert.equal(retry.machine, 'mac');
    assert.equal(retry.action, 'retry');
    assert.equal(feature.summary().machines.find((m) => m.name === 'mac').forward.state, 'down');
  } finally {
    await feature.stop();
  }
  assert.equal(runs.length, 1, 'no ssh is started again after stop');
  assert.equal(feature.summary().machines.find((m) => m.name === 'mac').forward, undefined, 'stopped forwards are dropped');
});

test('a machine with its own relay address gets no forward and only that address', async () => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const router = new Router({ rules, activity, backends: [backend('win'), backend('mac', { remote: true, transport: { kind: 'ssh', command: 'ssh', args: SSH_ARGS } })] });
  rules.useValues({ machines: { mac: { 'transfer.machineUrl': 'http://hub.example:9999' } } });
  const { spawn, runs } = fakeSpawn();
  const feature = createFeature({ rules, activity, router, dataDir: tmpDir(), deps: { relayPort: 0, spawn, tailscale: async () => ({ error: new Error('none'), stdout: '', stderr: '' }) } });
  await feature.start();
  try {
    assert.equal(runs.length, 0);
    assert.deepEqual(feature.relayUrlsFor('mac'), ['http://hub.example:9999']);
  } finally { await feature.stop(); }
});

test('Tailscale: the tailnet name becomes the fallback address; publishing is skipped beside the live gateway and undone only on quit', async () => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const router = new Router({ rules, activity, backends: [backend('win'), backend('mac', { remote: true, transport: { kind: 'ssh', command: 'ssh', args: SSH_ARGS } })] });
  const calls = [];
  const tailscale = async (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'status') return { error: null, stdout: JSON.stringify({ Self: { DNSName: 'hub.tail1234.ts.net.' } }), stderr: '' };
    return { error: null, stdout: '', stderr: '' };
  };
  const { spawn } = fakeSpawn();

  // relayListenPort: listen on a free port but advertise the dev port, as with a doorway in front.
  const beside = createFeature({ rules, activity, router, dataDir: tmpDir(), deps: { relayListenPort: 0, spawn, tailscale } });
  await beside.start();
  try {
    assert.equal(beside.port, 5750, 'advertises TRANSFER_RELAY_V3_DEV_PORT, never 4750');
    assert.deepEqual(beside.relayUrlsFor('mac'), ['http://hub.tail1234.ts.net:5750']);
    assert.match(beside.summary().tailscale, /^skipped/);
    assert.equal(calls.some((c) => c.startsWith('serve')), false, 'never changes Tailscale settings while v3 runs beside v2');
    assert.ok(activity.list().some((e) => e.constant === 'transfer.TRANSFER_RELAY_V3_DEV_PORT' && e.action === 'skip'));
  } finally { await beside.stop(); }

  calls.length = 0;
  const own = createFeature({ rules, activity, router, dataDir: tmpDir(), deps: { relayPort: 0, spawn, tailscale } });
  await own.start();
  assert.equal(own.summary().tailscale, 'published');
  assert.ok(calls.includes(`serve --bg --http=${own.port} http://127.0.0.1:${own.port}`));
  await own.stop();
  assert.equal(calls.some((c) => c.endsWith('off')), false, 'a restart keeps the publication');
  await own.start();
  await own.stop({ quitting: true });
  assert.ok(calls.includes(`serve --http=${own.port} off`), 'quitting unpublishes');

  rules.useValues({ global: { 'devices.tailscale.publish': false, 'transfer.publicUrl': 'http://set.by.user:1' } });
  calls.length = 0;
  const off = createFeature({ rules, activity, router, dataDir: tmpDir(), deps: { relayPort: 0, spawn, tailscale } });
  await off.start();
  try {
    assert.equal(off.summary().tailscale, 'disabled');
    assert.deepEqual(calls, [], 'a set address needs no lookup, and publishing is off');
    assert.deepEqual(off.relayUrlsFor('mac'), ['http://set.by.user:1']);
  } finally { await off.stop(); }
});
