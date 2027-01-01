// A paired machine's agent endpoint (src/devices/agentMcp.js) holds a call the
// hub holds for a pending update (503 + NETWORK_DRAINING_HEADER 'update',
// APP_UPDATE_QUEUES_HELD_CALLS), through the hub's restart (the link drops),
// and sends the hub's answer when the new gateway runs it. Loopback, port 0.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { startAgentMcp } from '../src/devices/agentMcp.js';
import { LinkDown } from '../src/devices/client.js';
import { NETWORK_DRAINING_HEADER, NETWORK_DRAINING_UPDATE } from '../src/constants/network.js';

const TIMING = { updateRetryMs: 20, retryMs: 20, holdMs: 400, keepAliveMs: 50 };
const CALL = { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'run_playtest', arguments: { intent: 'x' }, _meta: { progressToken: 't1' } } };
const HELD = { status: 503, headers: { 'content-type': 'application/json', [NETWORK_DRAINING_HEADER]: NETWORK_DRAINING_UPDATE }, body: '{}' };
const ran = (text) => ({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 5, result: { content: [{ type: 'text', text }] } })}\n\n` });

/** A device client whose agent() answers from a script of steps: a reply, 'down' (LinkDown, for backMs: without it for good), or a function. */
function fakeClient(steps, { backMs = null } = {}) {
  const calls = [];
  const client = {
    calls,
    state: { state: 'connected' },
    hubOrigin: () => (client.state.state === 'connected' ? 'http://127.0.0.1:1' : null),
    setAgentMcpUrl() {},
    async agent(req, o) {
      if (client.state.state !== 'connected') throw new LinkDown('the hub is restarting');
      calls.push(req);
      const step = steps.length > 1 ? steps.shift() : steps[0];
      if (step === 'down') {
        client.state = { state: 'disconnected' };
        if (backMs !== null) setTimeout(() => { client.state = { state: 'connected' }; }, backMs);
        throw new LinkDown('the hub is restarting');
      }
      if (step === 'cut') throw new LinkDown('it closed during the call', { sent: true });
      return typeof step === 'function' ? step(o) : step;
    },
  };
  return client;
}

const post = (url, body, accept) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept }, body: JSON.stringify(body) });

test('a call held for an update streams keep-alives, waits through the link dropping, and gets the new gateway\'s answer', async () => {
  const steps = [...Array(10).fill(HELD), 'down', ran('ran on the new gateway')];
  const client = fakeClient(steps, { backMs: 60 });
  const lines = [];
  const ep = await startAgentMcp({ client, port: 0, log: (l) => lines.push(l), timing: TIMING });
  try {
    const res = await post(ep.url, CALL, 'application/json, text/event-stream');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const text = await res.text();
    assert.match(text, /notifications\/progress.*"progressToken":"t1".*run_playtest is held until the gateway update is done/s);
    assert.match(text, /ran on the new gateway/);
    assert.equal(client.calls.length, 12);
    assert.ok(lines.some((l) => /holding run_playtest for the gateway's update/.test(l)));
    assert.ok(lines.some((l) => /delivered run_playtest/.test(l)));
  } finally { await ep.close(); }
});

test('a held call whose link dropped after it was asked again may have run: it is not sent again, and its agent is told to check', async () => {
  const client = fakeClient([HELD, HELD, 'cut', ran('ran twice')]);
  const ep = await startAgentMcp({ client, port: 0, timing: TIMING });
  try {
    const res = await post(ep.url, CALL, 'application/json, text/event-stream');
    const text = await res.text();
    assert.match(text, /"id":5,"error".*It may have run, so it was not sent again: check what it did before you repeat it/);
    assert.equal(client.calls.length, 3, 'never sent again');
  } finally { await ep.close(); }

  const plain = fakeClient(['cut']);
  const ep2 = await startAgentMcp({ client: plain, port: 0, timing: TIMING });
  try {
    const res = await post(ep2.url, CALL, 'application/json');
    assert.equal(res.status, 502);
    assert.match((await res.json()).error.message, /^This machine's link to the hub dropped after this call was sent/);
  } finally { await ep2.close(); }
});
