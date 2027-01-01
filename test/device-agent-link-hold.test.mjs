// A paired machine's agent endpoint (src/devices/agentMcp.js) while the link to the hub is down, or while the hub holds a
// call for its update (503 + NETWORK_DRAINING_HEADER 'update', APP_UPDATE_QUEUES_HELD_CALLS): the call waits for the hub's
// restart and then goes out once, in the order the calls came; it waits no longer than the hold after the link dropped, and
// one that may have run is never sent again. Last: a long call on the hub keeps its answer stream talking too
// (NETWORK_MCP_KEEPALIVE_MS). The real link is in devices-agents.test.mjs. Loopback, port 0.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createAgentEndpoint } from '../src/core/agentEndpoint.js';
import { startAgentMcp } from '../src/devices/agentMcp.js';
import { LinkDown } from '../src/devices/client.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { NETWORK_DRAINING_HEADER, NETWORK_DRAINING_UPDATE } from '../src/constants/network.js';

const TIMING = { updateRetryMs: 20, retryMs: 10, holdMs: 60_000, keepAliveMs: 30 };
const BOTH = 'application/json, text/event-stream';
/** The hub's answer while it holds calls for its update: this one did not run. */
const HELD = { status: 503, headers: { 'content-type': 'application/json', [NETWORK_DRAINING_HEADER]: NETWORK_DRAINING_UPDATE }, body: '{}' };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const until = async (what, ready) => { const by = performance.now() + 60_000; while (!ready()) { if (performance.now() > by) throw new Error(`never: ${what}`); await sleep(3); } };

/** A device client with a link the test moves: state (LinkState); got: what reached the hub; answer: what it says. */
function fakeClient(state = 'disconnected') {
  const c = {
    state: { state, reason: 'connection closed' }, got: [], asked: 0, closing: false,
    answer: (req) => ({ status: 200, headers: { 'content-type': 'application/json', 'mcp-session-id': 'new' }, body: JSON.stringify({ jsonrpc: '2.0', id: req.body.id, result: { n: c.got.length } }) }),
    to: (s, reason = 'connection closed') => { c.state = { state: s, reason }; },
    hubOrigin: () => (c.state.state === 'connected' ? 'http://127.0.0.1:1' : null),
    setAgentMcpUrl() {},
    async agent(req) {
      c.asked += 1;
      if (c.state.state !== 'connected' || c.closing) throw new LinkDown(c.state.reason);
      c.got.push(req.body);
      return c.answer(req);
    },
  };
  return c;
}
const call = (id, name = 'list_devices') => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {} } });

/** The endpoint with that client. send(body): an agent's request; lines: the app's log. */
async function endpoint(t, client, timing = {}) {
  const lines = [];
  const ep = await startAgentMcp({ client, port: 0, log: (l) => lines.push(l), timing: { ...TIMING, ...timing } });
  t.after(() => ep.close());
  return { lines, send: (body, { accept = 'application/json', session = 's1', method = 'POST', signal } = {}) => fetch(ep.url, { method, signal, headers: { 'content-type': 'application/json', accept, ...(session ? { 'mcp-session-id': session } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }) };
}
const held = (e, n) => until(`${n} held`, () => e.lines.filter((l) => /^holding/.test(l)).length === n);

test('calls that come while the hub restarts wait for it, and go out once each, in the order they came', async (t) => {
  const c = fakeClient();
  const e = await endpoint(t, c);
  const answers = [];
  for (let id = 1; id <= 5; id++) { answers.push(e.send(call(id))); await held(e, id); }
  assert.equal(c.got.length, 0);
  c.to('connecting');
  await sleep(40);
  assert.equal(c.asked, 5, 'a waiting call asks for nothing');
  c.to('connected');
  // One that comes just now goes behind them.
  answers.push(e.send(call(6)));
  for (const [i, a] of answers.entries()) { const res = await a; assert.equal(res.status, 200); assert.equal((await res.json()).id, i + 1); }
  assert.deepEqual(c.got.map((b) => b.id), [1, 2, 3, 4, 5, 6]);
  assert.match(e.lines.at(-1), /^delivered list_devices, held \d+s for the link to the hub/);
});

test('the time counts from when the link dropped: a call that comes later waits only for the rest, one after that not at all', async (t) => {
  const c = fakeClient('connected');
  const e = await endpoint(t, c);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() }); // the hold is counted on Date: the test moves it
  await sleep(30);
  c.to('disconnected', 'the hub closed it: it restarts');
  await sleep(30);
  t.mock.timers.tick(TIMING.holdMs - 1000);
  const late = e.send(call(1));
  await held(e, 1);
  t.mock.timers.tick(1000);
  assert.equal((await late).status, 503);
  assert.match((await (await late).json()).error.message, /^This machine's link to the hub is down \(the hub closed it: it restarts\)/);
  assert.equal((await e.send(call(2))).status, 503);
  assert.equal(e.lines.length, 1, 'at once, never held');
  // A link that came back and dropped again starts over.
  c.to('connected');
  await sleep(30);
  c.to('disconnected');
  const again = e.send(call(3));
  await held(e, 2);
  c.to('connected');
  assert.equal((await again).status, 200);
  assert.deepEqual(c.got.map((b) => b.id), [3]);
});

test('an app that is not paired, that the hub refuses or that stops holds nothing, and lets go of what it held', async (t) => {
  for (const state of ['unpaired', 'refused', 'stopped']) {
    const c = fakeClient(state);
    const e = await endpoint(t, c);
    assert.equal((await e.send(call(1))).status, 503, state);
    c.to('disconnected');
    await sleep(30);
    if (state === 'refused') {
      // It dials again, and is refused again: nothing waits for that.
      c.to('connecting');
      assert.equal((await e.send(call(2))).status, 503);
      c.to('connected');
      await sleep(30);
      c.to('disconnected');
    }
    const waits = e.send(call(3));
    await held(e, 1);
    c.to(state, 'it was removed on the hub');
    const res = await waits;
    assert.equal(res.status, 503);
    assert.match((await res.json()).error.message, /it was removed on the hub/);
    assert.equal(c.got.length, 0);
  }
});

test('a call its agent cancels or hangs up on is never sent; the same number in another session is another call', async (t) => {
  const c = fakeClient();
  const e = await endpoint(t, c);
  const mine = e.send(call(7), { accept: BOTH });
  await held(e, 1);
  const other = e.send(call(7), { session: 's2' });
  await held(e, 2);
  const left = new AbortController();
  const hungUp = e.send(call(8), { signal: left.signal }).catch(() => 'gone');
  await held(e, 3);
  left.abort();
  await hungUp;
  const cancel = { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } };
  assert.equal((await e.send(cancel)).status, 202);
  assert.doesNotMatch(await (await mine).text(), /"(result|error)"/, 'its request ends, with no answer');
  // One for a call that did go out goes to the hub, after what waits.
  const unknown = e.send({ ...cancel, params: { requestId: 99 } });
  await held(e, 4);
  c.to('connected');
  assert.equal((await (await other).json()).id, 7);
  await unknown;
  assert.deepEqual(c.got.map((b) => b.id ?? b.params.requestId), [7, 99]);
});

test('a call held for an update that its agent cancels does not run on the new gateway', async (t) => {
  const c = fakeClient('connected');
  let done = false;
  c.answer = (req) => (done || req.body.method !== 'tools/call' ? { status: 200, headers: {}, body: '{}' } : HELD);
  const e = await endpoint(t, c);
  const waits = e.send(call(7, 'run_playtest'), { accept: BOTH });
  await held(e, 1);
  await e.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } });
  await (await waits).text();
  done = true;
  const before = c.got.filter((b) => b.id === 7).length;
  await sleep(80);
  assert.equal(c.got.filter((b) => b.id === 7).length, before);
});

test('the agent is told what its tool call waits for; any other request waits without a word, and keeps the answer\'s headers', async (t) => {
  const c = fakeClient();
  const e = await endpoint(t, c);
  const body = call(1);
  body.params._meta = { progressToken: 't1' };
  const res = await e.send(body, { accept: BOTH });
  assert.match(res.headers.get('content-type'), /event-stream/);
  const first = e.send({ jsonrpc: '2.0', id: 2, method: 'initialize', params: {} }, { accept: BOTH, session: null });
  await held(e, 2);
  await sleep(100);
  c.to('connected');
  const text = await res.text();
  assert.match(text, /"progressToken":"t1".*list_devices waits for the hub \(0 s so far\) and is sent once it is back, so do not send it again\. This machine's link to the hub is down \(connection closed\)/);
  assert.match(text, /"id":1,"result"/);
  assert.equal((await first).headers.get('mcp-session-id'), 'new');
});

test("a call held for the gateway's update says so, waits through the link dropping, and gets the new gateway's answer", async (t) => {
  const c = fakeClient('connected');
  const e = await endpoint(t, c);
  const answer = c.answer;
  c.answer = (req) => {
    if (c.got.length <= 10) return HELD;
    if (c.got.length > 11) return answer(req);
    c.to('disconnected');
    setTimeout(() => c.to('connected'), 60);
    throw new LinkDown('the hub is restarting');
  };
  const body = call(5, 'run_playtest');
  body.params._meta = { progressToken: 't1' };
  const res = await e.send(body, { accept: BOTH });
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const text = await res.text();
  assert.match(text, /notifications\/progress.*"progressToken":"t1".*run_playtest is held until the gateway update is done/s);
  assert.match(text, /"id":5,"result"/);
  assert.equal(c.got.length, 12);
});

test('a call whose link dropped after it was sent may have run: it is not sent again, and its agent is told to check', async (t) => {
  for (const heldBefore of [0, 2]) {
    const c = fakeClient('connected');
    const e = await endpoint(t, c);
    c.answer = () => { if (c.got.length <= heldBefore) return HELD; throw new LinkDown('it closed during the call', { sent: true }); };
    const res = await e.send(call(5, 'run_playtest'), { accept: heldBefore ? BOTH : 'application/json' });
    if (!heldBefore) assert.equal(res.status, 502);
    assert.match(await res.text(), /This machine's link to the hub dropped after this call was sent.*It may have run, so it was not sent again: check what it did before you repeat it/);
    assert.equal(c.got.length, heldBefore + 1, 'never sent again');
  }
});

test('a link that is closing takes no call: it waits as well. Ending a session never waits', async (t) => {
  const c = fakeClient('connected');
  const e = await endpoint(t, c);
  c.closing = true;
  const waits = e.send(call(1));
  await held(e, 1);
  c.to('disconnected');
  assert.equal((await e.send(null, { method: 'DELETE' })).status, 503);
  c.closing = false;
  c.to('connected');
  assert.equal((await waits).status, 200);
  assert.equal(c.got.length, 1);
});

test("a long call on the hub keeps its answer stream talking: progress says what it does, so its agent's client never gives up on the silence", async () => {
  const seen = [];
  const router = {
    hub: () => 'win', hubName: () => 'win', playtestMachines: () => ['win'], enabled: () => [{ id: 'win', label: 'PC', state: 'connected' }],
    tools: () => [{ name: 'slow', description: 'waits', inputSchema: { type: 'object', properties: {} } }],
    // Its one tool ends once the agent was told three times what it does.
    async call(_name, _args, ctx) {
      ctx.progress?.('queued, 2nd in line');
      await until('progress', () => seen.length >= 3);
      return { content: [{ type: 'text', text: 'done' }] };
    },
  };
  const server = createAgentEndpoint({ rules: createRegistry(), router: /** @type {*} */ (router), version: 't', keepAliveMs: 20 }).makeMcpServer('session-1');
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(b);
  try {
    const result = await client.callTool({ name: 'slow', arguments: {} }, undefined, { onprogress: (p) => seen.push(p) });
    assert.equal(result.content[0].text, 'done');
    assert.match(seen.at(-1).message, /^slow still running \(\d+ s\): queued, 2nd in line$/);
    assert.ok(seen.every((p, i) => i === 0 || p.progress > seen[i - 1].progress), 'progress only goes up');
  } finally { await client.close(); await server.close(); }
});
