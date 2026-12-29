// Backend.restartIfSilent: after a timed-out call the machine's MCP server is restarted only when it no longer answers a
// ping, and, for a machine paired by code, only while its app still answers over its link
// (HEALTH_NO_RESTART_WHILE_APP_SILENT). On 2026-12-11 the hub's network adapter reset itself for 15 s: an EDU call timed
// out, its StudioMCP ping went over the dead link and failed, and the gateway restarted EDU's StudioMCP for nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Backend } from '../src/machines/backend.js';
import { HEALTH_PING_TIMEOUT_MS } from '../src/constants/health.js';
import { MOCK } from './helpers.mjs';

const PROTOCOL = '2025-06-18';

/** A device link that answers the MCP handshake and the tool list. */
function okLink() {
  /** @type {*} */
  const link = {
    async start() {},
    /** @param {*} msg */
    async send(msg) {
      if (msg.id === undefined) return;
      const result = msg.method === 'initialize'
        ? { protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'ok', version: '1' } }
        : msg.method === 'tools/list' ? { tools: [{ name: 'list_roblox_studios', inputSchema: { type: 'object' } }] } : {};
      queueMicrotask(() => link.onmessage?.({ jsonrpc: '2.0', id: msg.id, result }));
    },
    async close() { link.onclose?.(); },
  };
  return link;
}

/**
 * A connected Backend for a machine paired by code whose StudioMCP never answers a ping, and whose app answers or not.
 * @param {{appAnswers: boolean}} o
 */
async function deviceBackend({ appAnswers }) {
  const rules = createRegistry();
  const activity = new Activity(rules);
  /** @type {{machine: string, method: string, timeoutMs: number|undefined}[]} */
  const appCalls = [];
  const deviceLink = {
    transport: () => okLink(),
    /** @param {string} machine @param {string} method @param {*} _params @param {{timeoutMs?: number}} [o] */
    call: async (machine, method, _params, o = {}) => {
      appCalls.push({ machine, method, timeoutMs: o.timeoutMs });
      if (!appAnswers) throw new Error(`'${machine}' did not answer ${method} within ${(o.timeoutMs ?? 0) / 1000} s`);
      return { pong: true };
    },
  };
  const b = new Backend({ id: 'edu', transport: { kind: 'device', command: '' } }, { rules, activity, deviceLink, studioMcp: null });
  assert.equal(await b.connect(), true, b.lastError ?? '');
  b.answersPing = async () => false;
  const restarts = [];
  b.restart = async (reason) => { restarts.push(reason); };
  return { b, activity, appCalls, restarts };
}

const decisions = (activity, constant) => activity.list().filter((e) => e.kind === 'decision' && e.constant === constant);

test("a machine paired by code whose app does not answer either is not restarted: its link is down, not its StudioMCP", async () => {
  const { b, activity, appCalls, restarts } = await deviceBackend({ appAnswers: false });
  assert.equal(await b.restartIfSilent('edu:fc1f5db8', 'execute_luau'), 'app-silent');
  assert.deepEqual(restarts, [], 'no restart');
  assert.deepEqual(appCalls, [{ machine: 'edu', method: 'ping', timeoutMs: HEALTH_PING_TIMEOUT_MS }], "the app's own ping, with the ping's time limit");
  const skipped = decisions(activity, 'health.HEALTH_NO_RESTART_WHILE_APP_SILENT');
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].action, 'skip');
  assert.equal(skipped[0].machine, 'edu');
  assert.match(skipped[0].summary, /Did not restart 'edu' after 'execute_luau' on edu:fc1f5db8 timed out: its app did not answer/);
  assert.equal(decisions(activity, 'health.HEALTH_PING_TIMEOUT_MS').length, 0);
  await b.stop({ disabled: true });
});

test('a machine paired by code whose app answers while its StudioMCP does not gets that StudioMCP restarted, as before', async () => {
  const { b, activity, appCalls, restarts } = await deviceBackend({ appAnswers: true });
  assert.equal(await b.restartIfSilent('edu:fc1f5db8', 'execute_luau'), 'restarted');
  assert.deepEqual(restarts, ["no ping answer after 'execute_luau' on edu:fc1f5db8 timed out"]);
  assert.equal(appCalls.length, 1);
  assert.equal(decisions(activity, 'health.HEALTH_PING_TIMEOUT_MS').length, 1);
  assert.equal(decisions(activity, 'health.HEALTH_NO_RESTART_WHILE_APP_SILENT').length, 0);
  await b.stop({ disabled: true });
});

test("a StudioMCP whose ping was only held up on the way (a sync filled the link) is asked again once its app answers, and not restarted", async () => {
  const { b, activity, restarts } = await deviceBackend({ appAnswers: true });
  const answers = [false, true];
  b.answersPing = async () => answers.shift() ?? true;
  assert.equal(await b.restartIfSilent('edu:fc1f5db8', 'get_studio_state'), 'answers');
  assert.deepEqual(restarts, [], 'every other call and test on that machine goes on');
  assert.deepEqual(answers, [], 'it was asked twice');
  const skipped = decisions(activity, 'health.HEALTH_PING_AGAIN_BEFORE_RESTART');
  assert.equal(skipped.length, 1);
  assert.match(skipped[0].summary, /Did not restart 'edu' after 'get_studio_state' on edu:fc1f5db8 timed out: its Studio MCP server answered a second ping/);
  await b.stop({ disabled: true });
});

test('a StudioMCP that answers its ping is never restarted, and its app is not asked', async () => {
  const { b, appCalls, restarts } = await deviceBackend({ appAnswers: false });
  b.answersPing = async () => true;
  assert.equal(await b.restartIfSilent('edu:fc1f5db8', 'execute_luau'), 'answers');
  assert.deepEqual(restarts, []);
  assert.deepEqual(appCalls, []);
  await b.stop({ disabled: true });
});

test("a machine the hub runs itself has no app to ask: a silent StudioMCP is restarted", async (t) => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const b = new Backend({ id: 'win', transport: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'win' } } }, { rules, activity, studioMcp: null });
  t.after(() => b.stop({ disabled: true }));
  assert.equal(await b.connect(), true, b.lastError ?? '');
  b.answersPing = async () => false;
  const restarts = [];
  b.restart = async (reason) => { restarts.push(reason); };
  assert.equal(await b.appAnswers(), true);
  assert.equal(await b.restartIfSilent('win:alpha', 'execute_luau'), 'restarted');
  assert.equal(restarts.length, 1);

  // The gateway itself stalled for longer than the ping's time limit, so the answer was there but not read in time.
  const answers = [false, true];
  b.answersPing = async () => answers.shift() ?? true;
  assert.equal(await b.restartIfSilent('win:alpha', 'execute_luau'), 'answers');
  assert.equal(restarts.length, 1, 'not restarted again');
});
