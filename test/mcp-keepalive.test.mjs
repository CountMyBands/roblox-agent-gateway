// NETWORK_MCP_KEEPALIVE_MS: a long tool call keeps its answer stream talking,
// so an agent's client (which drops a stream silent for 300 s) never gives up
// on a queued run_playtest. With a progressToken it gets progress
// notifications (and resets its own timeout on them); without one, a debug log
// message. The text says what the call is doing. Real MCP client and server
// over the SDK's in-memory transport; the router is a stub.
import './temp.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { LoggingMessageNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { createAgentEndpoint } from '../src/core/agentEndpoint.js';
import { keepAlive } from '../src/core/keepAlive.js';
import { createRegistry } from '../src/rules/catalog/index.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A router whose one tool waits `ms`, saying what it does halfway. */
function stubRouter(ms) {
  const calls = [];
  return {
    calls,
    hub: () => 'win', hubName: () => 'win', playtestMachines: () => ['win'], enabled: () => [{ id: 'win', label: 'PC', state: 'connected' }],
    tools: () => [{ name: 'slow', description: 'waits', inputSchema: { type: 'object', properties: {} } }],
    async call(name, args, ctx) {
      calls.push({ name, ctx });
      ctx.progress?.('queued, 2nd in line');
      await sleep(ms);
      return { content: [{ type: 'text', text: 'done' }] };
    },
  };
}

async function connect(router, keepAliveMs = 40) {
  const endpoint = createAgentEndpoint({ rules: createRegistry(), router: /** @type {*} */ (router), version: 't', keepAliveMs });
  const server = endpoint.makeMcpServer('session-1');
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(b);
  return { client, server };
}

test('push sends a progress notification at once; the router gets push and the request\'s abort signal, which a client cancel aborts', async () => {
  let ctxSeen = null;
  let abortedSeen = false;
  const router = {
    hub: () => 'win', hubName: () => 'win', playtestMachines: () => ['win'], enabled: () => [{ id: 'win', label: 'PC', state: 'connected' }],
    tools: () => [{ name: 'wait', description: 'waits', inputSchema: { type: 'object', properties: {} } }],
    async call(_name, _args, ctx) {
      ctxSeen = ctx;
      ctx.push('2 ahead in line, about 3 min');
      await new Promise((resolve) => { ctx.signal.addEventListener('abort', () => { abortedSeen = true; resolve(undefined); }); });
      return { content: [{ type: 'text', text: 'stopped' }] };
    },
  };
  const endpoint = createAgentEndpoint({ rules: createRegistry(), router: /** @type {*} */ (router), version: 't', keepAliveMs: 60_000 });
  const server = endpoint.makeMcpServer('session-1');
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(b);
  const seen = [];
  const ac = new AbortController();
  try {
    const call = client.callTool({ name: 'wait', arguments: {} }, undefined, { onprogress: (p) => seen.push(p), signal: ac.signal }).catch((e) => e);
    while (!seen.length) await sleep(5);
    assert.match(seen[0].message, /^wait still running \(\d+ s\): 2 ahead in line, about 3 min$/, 'sent at once, not at the next keep-alive tick');
    assert.equal(typeof ctxSeen.push, 'function');
    ac.abort('the user has something new');
    await call;
    while (!abortedSeen) await sleep(5);
    assert.equal(abortedSeen, true, "the client's notifications/cancelled aborted the tool's signal");
  } finally {
    await client.close(); await server.close();
  }
});

test('with a progressToken: progress notifications name what the call does, and keep a client timeout from firing', async () => {
  const router = stubRouter(3000);
  const { client, server } = await connect(router);
  const seen = [];
  try {
    // timeout 1500 ms would fail a silent 3000 ms call; progress resets it.
    const result = await client.callTool({ name: 'slow', arguments: {} }, undefined, { onprogress: (p) => seen.push(p), timeout: 1500, resetTimeoutOnProgress: true });
    assert.equal(result.content[0].text, 'done');
    assert.ok(seen.length >= 3, `progress kept coming (${seen.length})`);
    assert.match(seen.at(-1).message, /^slow still running \(\d+ s\): queued, 2nd in line$/);
    assert.ok(seen.every((p, i) => i === 0 || p.progress > seen[i - 1].progress), 'progress only goes up');
    assert.equal(router.calls[0].ctx.session, 'session-1');
  } finally {
    await client.close(); await server.close();
  }
});

test('without a progressToken: debug log messages move bytes on the stream instead', async () => {
  const { client, server } = await connect(stubRouter(1500));
  const logs = [];
  client.setNotificationHandler(LoggingMessageNotificationSchema, (n) => { logs.push(n.params); });
  try {
    const result = await client.callTool({ name: 'slow', arguments: {} });
    assert.equal(result.content[0].text, 'done');
    assert.ok(logs.length >= 2, `log messages kept coming (${logs.length})`);
    assert.equal(logs[0].level, 'debug');
    assert.match(String(logs[0].data), /slow still running/);
  } finally {
    await client.close(); await server.close();
  }
});

test('a short call sends nothing; the keep-alive stops with the call and when its stream is gone', async () => {
  const { client, server } = await connect(stubRouter(5), 2000);
  const seen = [];
  try {
    await client.callTool({ name: 'slow', arguments: {} }, undefined, { onprogress: (p) => seen.push(p) });
    await sleep(2500);
    assert.equal(seen.length, 0);
  } finally {
    await client.close(); await server.close();
  }
  // A send that fails (the client hung up) ends the keep-alive; nothing throws.
  let ticks = 0;
  const k = keepAlive({ tool: 't', progressToken: 1, everyMs: 10, send: async () => { ticks += 1; throw new Error('stream closed'); } });
  await sleep(60);
  assert.equal(ticks, 1, 'stopped after the first failed send');
  k.stop();
});
