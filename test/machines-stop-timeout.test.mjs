// Backend.stop() never waits forever on a link that will not close: after
// HEALTH_STOP_CLOSE_TIMEOUT_MS (shortened here) the link's process tree is
// killed and stop() returns. A stop that never ended hung clean checks under
// load, and would hang an update in the live app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Backend, killProcessTree } from '../src/machines/backend.js';
import { BUSY_PC_MS } from './helpers.mjs';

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

// ------------------------------------------------------------------ each step of the gateway's stop is bounded (stopAll)

// ------------------------------------------------------------------ a stopped machine stays stopped until start()
