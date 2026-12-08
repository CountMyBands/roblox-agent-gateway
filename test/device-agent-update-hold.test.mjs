// A paired machine's agent endpoint (src/devices/agentMcp.js) holds a call the
// hub holds for a pending update (503 + NETWORK_DRAINING_HEADER 'update',
// APP_UPDATE_QUEUES_HELD_CALLS), through the hub's restart (the link drops),
// and sends the hub's answer when the new gateway runs it. Loopback, port 0.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startAgentMcp } from '../src/devices/agentMcp.js';
import { LinkDown } from '../src/devices/client.js';
import { NETWORK_DRAINING_HEADER, NETWORK_DRAINING_UPDATE } from '../src/constants/network.js';

const TIMING = { updateRetryMs: 20, retryMs: 20, holdMs: 400, keepAliveMs: 50 };
const CALL = { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'run_playtest', arguments: { intent: 'x' }, _meta: { progressToken: 't1' } } };
const HELD = { status: 503, headers: { 'content-type': 'application/json', [NETWORK_DRAINING_HEADER]: NETWORK_DRAINING_UPDATE }, body: '{}' };
const ran = (text) => ({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 5, result: { content: [{ type: 'text', text }] } })}\n\n` });

/** A device client whose agent() answers from a script of steps: a reply, 'down' (LinkDown), or a function. */
function fakeClient(steps) {
  const calls = [];
  return {
    calls,
    setAgentMcpUrl() {},
    async agent(req) {
      calls.push(req);
      const step = steps.length > 1 ? steps.shift() : steps[0];
      if (step === 'down') throw new LinkDown('the hub is restarting');
      return typeof step === 'function' ? step() : step;
    },
  };
}

const post = (url, body, accept) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept }, body: JSON.stringify(body) });

test('a call held for an update streams keep-alives, waits through the link dropping, and gets the new gateway\'s answer', async () => {
  const steps = [...Array(10).fill(HELD), 'down', 'down', 'down', ran('ran on the new gateway')];
  const client = fakeClient(steps);
  const lines = [];
  const ep = await startAgentMcp({ client, port: 0, log: (l) => lines.push(l), timing: TIMING });
  try {
    const res = await post(ep.url, CALL, 'application/json, text/event-stream');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const text = await res.text();
    assert.match(text, /notifications\/progress.*"progressToken":"t1".*run_playtest is held until the gateway update is done/s);
    assert.match(text, /ran on the new gateway/);
    assert.equal(client.calls.length, 14);
    assert.ok(lines.some((l) => /holding run_playtest for the gateway's update/.test(l)));
    assert.ok(lines.some((l) => /delivered run_playtest/.test(l)));
  } finally { await ep.close(); }
});

test('a held call without a stream waits too and gets the answer as sent; a link that stays down ends it with the hold text', async () => {
  const client = fakeClient([HELD, HELD, { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 5, result: {} }) }]);
  const ep = await startAgentMcp({ client, port: 0, timing: TIMING });
  try {
    const res = await post(ep.url, CALL, 'application/json');
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).result, {});
  } finally { await ep.close(); }

  const stuck = fakeClient([HELD, 'down']);
  const ep2 = await startAgentMcp({ client: stuck, port: 0, timing: TIMING });
  try {
    const res = await post(ep2.url, CALL, 'application/json, text/event-stream');
    const text = await res.text();
    assert.match(text, /event: message\ndata: \{"jsonrpc":"2.0","id":5,"error"/);
    assert.match(text, /did not come back within/);
  } finally { await ep2.close(); }
});

test('a call that is not held, with the link down, still fails at once', async () => {
  const client = fakeClient(['down']);
  const ep = await startAgentMcp({ client, port: 0, timing: TIMING });
  try {
    const res = await post(ep.url, CALL, 'application/json, text/event-stream');
    assert.equal(res.status, 503);
    assert.equal(client.calls.length, 1);
  } finally { await ep.close(); }
});
