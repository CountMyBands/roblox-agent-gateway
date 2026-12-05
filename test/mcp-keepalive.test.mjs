// NETWORK_MCP_KEEPALIVE_MS: a long tool call keeps its answer stream talking,
// so an agent's client (which drops a stream silent for 300 s) never gives up
// on a queued run_playtest. With a progressToken it gets progress
// notifications (and resets its own timeout on them); without one, a debug log
// message. The text says what the call is doing. Real MCP client and server
// over the SDK's in-memory transport; the router is a stub.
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

async function connect(router) {
  const endpoint = createAgentEndpoint({ rules: createRegistry(), router: /** @type {*} */ (router), version: 't', keepAliveMs: 40 });
  const server = endpoint.makeMcpServer('session-1');
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(b);
  return { client, server };
}

test('with a progressToken: progress notifications name what the call does, and keep a client timeout from firing', async () => {
  const router = stubRouter(400);
  const { client, server } = await connect(router);
  const seen = [];
  try {
    // timeout 150 ms would fail a silent 400 ms call; progress resets it.
    const result = await client.callTool({ name: 'slow', arguments: {} }, undefined, { onprogress: (p) => seen.push(p), timeout: 150, resetTimeoutOnProgress: true });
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
  const { client, server } = await connect(stubRouter(200));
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
  const { client, server } = await connect(stubRouter(5));
  const seen = [];
  try {
    await client.callTool({ name: 'slow', arguments: {} }, undefined, { onprogress: (p) => seen.push(p) });
    await sleep(120);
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
