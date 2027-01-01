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
import { createAgentEndpoint } from '../src/core/agentEndpoint.js';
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
