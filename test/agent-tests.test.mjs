// PLAYTESTS_AGENT_TESTS_TAKE_TURN: a multi-client test an agent starts itself with execute_luau waits its turn as
// run_playtest's does, so its Studios never sign the machine's account out.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createAgentTests, multiClientStart } from '../src/features/scripted/agentTests.js';
import { textResult } from '../src/core/text.js';
import { markFault, faultOf } from '../src/core/fault.js';
import * as P from '../src/constants/playtests.js';
import { mockMachine, startGateway, textOf } from './helpers.mjs';

const START = 'task.spawn(function() game:GetService("StudioTestService"):ExecuteMultiplayerTestAsync(2, {}) end) return "started"';
const TARGET = 'mac:copy1';

/** A machine on a fake clock: children(ms since the call was sent) are the pids Studio started. */
function setup({ children = () => [], tokenWait = 0, windowWait = 0 } = {}) {
  let t = 1_000_000;
  let sentAt = null;
  const log = [];
  const sleep = async (ms) => { t += ms; };
  const feature = createAgentTests({
    now: () => t, sleep,
    tokenTurn: async (machine, label) => { log.push(['token', machine, label]); t += tokenWait; },
    spaced: async (machine, task, label) => { log.push(['window', machine, label]); t += windowWait; try { return await task(); } finally { log.push(['closed', sentAt === null ? null : t - sentAt]); } },
    children: async () => { const c = children(sentAt === null ? null : t - sentAt); return Array.isArray(c) ? { ok: true, pids: c } : c; },
  });
  const send = (result = textResult('started')) => async () => { sentAt = t; log.push(['sent']); return typeof result === 'function' ? result() : result; };
  const closed = async () => { while (!log.some(([k]) => k === 'closed')) await new Promise((r) => setImmediate(r)); return log.find(([k]) => k === 'closed')[1]; };
  return { log, send, closed, run: (code, sendIt, signal) => feature.run({ fullId: TARGET, machine: 'mac', code, ...(signal ? { signal } : {}) }, sendIt), kinds: () => log.map(([k]) => k) };
}

test('multiClientStart: sees the ways agents start one, with the player count when it is a number, and nothing else', () => {
  assert.deepEqual(multiClientStart(START), { players: 2 });
  assert.deepEqual(multiClientStart('local S = game:GetService("StudioTestService") pcall(function() return S:ExecuteMultiplayerTestAsync( 3,{}) end)'), { players: 3 });
  assert.deepEqual(multiClientStart('pcall(S.ExecuteMultiplayerTestAsync, S, 4, {})'), { players: 4 });
  assert.deepEqual(multiClientStart('S:ExecuteMultiplayerTestAsync(count, {})'), { players: null });
  assert.deepEqual(multiClientStart('print("-- not a comment") S:ExecuteMultiplayerTestAsync(2, {})'), { players: 2 });
  assert.equal(multiClientStart('-- S:ExecuteMultiplayerTestAsync(2, {})\nreturn 1'), null);
  assert.equal(multiClientStart('--[==[ S:ExecuteMultiplayerTestAsync(2, {})\n]] ]==] return 1'), null);
  assert.equal(multiClientStart('game:GetService("StudioTestService"):EndTest({})'), null);
  assert.equal(multiClientStart('S:ExecutePlayModeAsync({})'), null);
  assert.equal(multiClientStart(undefined), null);
});

test('any other execute_luau is sent at once, with no turn', async () => {
  const s = setup();
  const result = textResult('4');
  assert.equal(await s.run('return 2 + 2', s.send(result)), result);
  assert.deepEqual(s.kinds(), ['sent']);
});

test("a multi-client test is sent once, on its turn; the machine's launch window stays closed until its server and players run", async () => {
  // MacBook 2026-12-27 23:13Z: the server about 9 s after the call, its players 11 and 14 s after the server.
  const s = setup({ windowWait: 15_000, tokenWait: 20_000, children: (ms) => (ms === null ? [] : [[9_000, 1], [20_000, 2], [23_000, 3]].filter(([at]) => ms >= at).map(([, pid]) => pid)) });
  const answer = await s.run(START, s.send());
  assert.match(textOf(answer), /^started\n/);
  assert.match(textOf(answer), /35 s after you asked/);
  assert.ok(await s.closed() >= 23_000, 'the window closed before every player ran');
  assert.deepEqual(s.kinds(), ['window', 'token', 'sent', 'closed']);
  assert.match(s.log[0][2], /multiplayer test in mac:copy1/);
});

test('the answer never waits for the players, and a test that starts at once says nothing about waiting', async () => {
  const s = setup({ children: (ms) => (ms >= 9_000 ? [1, 2, 3] : []) });
  assert.equal(textOf(await s.run(START, s.send())), 'started');
  assert.ok(!s.kinds().includes('closed'), 'answered while the window was still closed to launches');
  await s.closed();
});

test('a call that answers only when the test ends does not keep the window until then', async () => {
  const s = setup({ children: (ms) => (ms >= 9_000 ? [1, 2, 3] : []) });
  let end;
  const answer = s.run(START, s.send(() => new Promise((resolve) => { end = () => resolve(textResult('done')); })));
  assert.ok(await s.closed() < 30_000);
  end();
  assert.equal(textOf(await answer), 'done');
});

test('an unknown player count: started once no new Studio came for the settle time, never on the server alone', async () => {
  const code = START.replace('(2,', '(count,');
  const s = setup({ children: (ms) => (ms === null ? [] : [[3_000, 1], [15_000, 2], [18_000, 3]].filter(([at]) => ms >= at).map(([, pid]) => pid)) });
  await s.run(code, s.send());
  assert.ok(await s.closed() >= 18_000 + P.PLAYTESTS_AGENT_TESTS_SETTLE_MS);
});

test("Studios left from the copy's test before are not this one's", async () => {
  const s = setup({ children: (ms) => (ms >= 12_000 ? [7, 8, 9, 1, 2, 3] : [7, 8, 9]) });
  await s.run(START, s.send());
  assert.ok(await s.closed() >= 12_000);
});

test('a start Studio refused frees the machine at once; code that started nothing, or a machine that cannot list, after the start time', async () => {
  const refused = setup();
  const error = markFault(textResult('attempt to index nil', true), 'yours');
  const answer = await refused.run(START, refused.send(error));
  assert.equal(answer, error);
  assert.equal(faultOf(answer), 'yours');
  assert.ok(await refused.closed() <= P.PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS);
  for (const children of [() => [], () => ({ ok: false, error: 'not a test copy' })]) {
    const s = setup({ children });
    await s.run(START, s.send());
    const ms = await s.closed();
    assert.ok(ms >= P.PLAYTESTS_SCRIPTED_TOKEN_START_SPREAD_MS && ms < P.PLAYTESTS_SCRIPTED_TOKEN_START_SPREAD_MS + 5_000, `${ms} ms`);
  }
  // A server whose players never come holds the machine no longer than run_playtest's join limit.
  const stalled = setup({ children: (ms) => (ms >= 3_000 ? [1] : []) });
  await stalled.run(START, stalled.send());
  assert.ok(await stalled.closed() <= P.PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS * 1000 + 5_000);
});

test('a held answer keeps whose fault it was; a send that throws reaches the agent; a cancelled call starts nothing', async () => {
  const held = setup({ windowWait: 15_000 });
  const error = markFault(textResult('no', true), 'roblox');
  assert.equal(faultOf(await held.run(START, held.send(error))), 'roblox');
  const thrown = setup();
  await assert.rejects(thrown.run(START, thrown.send(() => Promise.reject(new Error('link down')))), /link down/);
  const cancelled = setup();
  await assert.rejects(cancelled.run(START, cancelled.send(), AbortSignal.abort()));
  assert.ok(!cancelled.kinds().includes('sent'));
});

// Through the real gateway: the router hands an agent's execute_luau over, and the test counts as a Studio start there.
let g;
/** @type {{machine: string, label: string, o: *}[]} the launcher's windows taken */
const windows = [];
before(async () => {
  g = await startGateway([mockMachine('main-pc', {})], {
    deps: { features: { scripted: { sleep: async () => {}, quietWindow: async (machine, task, label, o) => { windows.push({ machine, label, o }); return task(); } } } },
  });
});
after(async () => { await g?.close(); });

test("through the gateway: an agent's multi-client test takes the launcher's window for its machine, counted as a start there; other Luau does not", async () => {
  const plain = await g.call('execute_luau', { target_studio_id: 'main-pc:alpha', code: 'return 1', datamodel_type: 'Edit', intent: 'Add up' });
  assert.equal(plain.isError, false, textOf(plain));
  assert.deepEqual(windows, []);
  const started = await g.call('execute_luau', { target_studio_id: 'main-pc:alpha', code: START, datamodel_type: 'Edit', intent: 'Start two players' });
  assert.equal(started.isError, false, textOf(started));
  assert.deepEqual(windows, [{ machine: 'main-pc', label: "an agent's multiplayer test in main-pc:alpha", o: { starts: true } }]);
});
