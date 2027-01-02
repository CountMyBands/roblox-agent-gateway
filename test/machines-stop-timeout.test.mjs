// Backend.stop() never waits forever on a link that will not close: after
// HEALTH_STOP_CLOSE_TIMEOUT_MS (shortened here) the link's process tree is
// killed and stop() returns. A stop that never ended hung clean checks under
// load, and would hang an update in the live app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Backend, NotConnected, killProcessTree } from '../src/machines/backend.js';
import { stopStep } from '../src/core/stopStep.js';
import { BUSY_PC_MS, MOCK } from './helpers.mjs';

const CLOSE_MS = 300;
const PROTOCOL = '2025-06-18';

/**
 * A device link that answers the MCP handshake and the tool list, and whose
 * close() never settles, standing for a Studio MCP process that never exits.
 * @param {number} pid
 */
function stuckLink(pid) {
  /** @type {*} */
  const link = {
    pid,
    closeCalls: 0,
    async start() {},
    /** @param {*} msg */
    async send(msg) {
      if (msg.id === undefined) return;
      const result = msg.method === 'initialize'
        ? { protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'stuck', version: '1' } }
        : msg.method === 'tools/list' ? { tools: [{ name: 'list_roblox_studios', inputSchema: { type: 'object' } }] } : {};
      queueMicrotask(() => link.onmessage?.({ jsonrpc: '2.0', id: msg.id, result }));
    },
    close() { link.closeCalls++; return new Promise(() => {}); },
  };
  return link;
}

/** @param {Activity} activity */
const closeDecisions = (activity) => activity.list().filter((e) => e.kind === 'decision' && e.constant === 'health.HEALTH_STOP_CLOSE_TIMEOUT_MS');

test('stop() gives up on a link that never closes and kills its process tree', async (t) => {
  // A real process that never exits on its own.
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60_000)'], { stdio: 'ignore', windowsHide: true });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  t.after(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } });
  assert.ok(child.pid);

  const rules = createRegistry();
  const activity = new Activity(rules);
  const link = stuckLink(/** @type {number} */ (child.pid));
  /** @type {number[]} */
  const killed = [];
  const b = new Backend({ id: 'dev', transport: { kind: 'device', command: '' } }, { rules, activity, deviceLink: { transport: () => link }, studioMcp: null },
    { closeTimeoutMs: CLOSE_MS, killTree: async (pid) => { killed.push(pid); await killProcessTree(pid); } });
  assert.equal(await b.connect(), true, b.lastError ?? '');
  assert.equal(b.state, 'connected');

  const started = Date.now();
  await b.stop({ disabled: true });
  const took = Date.now() - started;
  assert.ok(took >= CLOSE_MS, `waited ${took} ms, at least the close limit`);
  assert.ok(took < BUSY_PC_MS, `stop() returned after ${took} ms instead of waiting forever`);
  assert.equal(link.closeCalls, 1);
  assert.deepEqual(killed, [child.pid]);
  assert.equal(b.state, 'disabled');
  const decisions = closeDecisions(activity);
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].machine, 'dev');
  assert.match(decisions[0].summary, new RegExp(`process ${child.pid} and the processes it started were killed`));

  // The process tree really ended.
  await exited;
});

test('stop() of a link that closes normally kills nothing and logs nothing', async (t) => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  /** @type {number[]} */
  const killed = [];
  const b = new Backend({ id: 'win', transport: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'win' } } }, { rules, activity, studioMcp: null },
    { closeTimeoutMs: 10_000, killTree: async (pid) => { killed.push(pid); } });
  t.after(() => b.stop({ disabled: true }));
  assert.equal(await b.connect(), true, b.lastError ?? '');
  await b.stop({ disabled: true });
  assert.deepEqual(killed, []);
  assert.equal(closeDecisions(activity).length, 0);
});

// ------------------------------------------------------------------ each step of the gateway's stop is bounded (stopAll)

test('stopStep: a stop that never settles is left behind after its time limit, logged by name', async () => {
  const activity = new Activity(createRegistry());
  const started = Date.now();
  const finished = await stopStep('the testCopies feature', () => new Promise(() => {}), { activity, timeoutMs: CLOSE_MS });
  assert.equal(finished, false);
  assert.ok(Date.now() - started < BUSY_PC_MS, 'returned instead of waiting forever');
  const d = activity.list().filter((e) => e.kind === 'decision' && e.constant === 'health.HEALTH_STOP_STEP_TIMEOUT_MS');
  assert.equal(d.length, 1);
  assert.match(d[0].summary, /the testCopies feature did not finish stopping within 0\.3 s/);
  assert.equal(d[0].detail.step, 'the testCopies feature');
});

test('stopStep: a stop that finishes, throws or is missing goes on at once and logs nothing', async () => {
  const activity = new Activity(createRegistry());
  assert.equal(await stopStep('a', () => Promise.resolve(), { activity, timeoutMs: CLOSE_MS }), true);
  assert.equal(await stopStep('b', () => { throw new Error('boom'); }, { activity, timeoutMs: CLOSE_MS }), true);
  assert.equal(await stopStep('c', () => Promise.reject(new Error('boom')), { activity, timeoutMs: CLOSE_MS }), true);
  assert.equal(await stopStep('d', () => undefined, { activity, timeoutMs: CLOSE_MS }), true);
  assert.equal(activity.list().filter((e) => e.kind === 'decision').length, 0);
});

// ------------------------------------------------------------------ a stopped machine stays stopped until start()

test('after stop({disabled: true}) a late call or restart starts no Studio MCP process; start() connects again', async (t) => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const b = new Backend({ id: 'win', transport: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'win' } } }, { rules, activity, studioMcp: null });
  t.after(() => b.stop({ disabled: true }));
  assert.equal(await b.connect(), true, b.lastError ?? '');
  await b.stop({ disabled: true });

  // What hung clean checks: a call after the gateway stopped spawned a mock Studio MCP nobody stopped.
  await assert.rejects(() => b.call('list_roblox_studios', {}, 5000), NotConnected);
  await assert.rejects(() => b.restart('late'), /is stopped/);
  assert.equal(await b.connect(), false);
  assert.equal(b.pid, null);
  assert.equal(b.client, null);
  assert.equal(b.state, 'disabled');

  // Turned on again (rulesApplied): start() connects.
  b.start();
  assert.equal(await b.connect(), true, b.lastError ?? '');
  assert.equal(b.state, 'connected');
});
