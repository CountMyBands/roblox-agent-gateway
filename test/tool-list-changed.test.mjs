// TOOLS_LIST_CHANGED_NOTIFY (orchestrator 2026-12-14: a worker's session started before publish_place shipped found
// no such tool): the gateway declares tools.listChanged and tells a session whose tool list changed since it fetched
// it, once per new list: on its GET /mcp stream (as the stream opens, so after an update or restart, and when settings
// change the list) and on the answer stream of its next tool call (a held call, a paired device's agent).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { createToolListWatch, signatureOf } from '../src/core/toolListChanged.js';
import { startGateway, mockMachine, tmpDir, waitFor } from './helpers.mjs';

const tool = (/** @type {string} */ name, /** @type {*} */ props = {}) => ({ name, description: `${name} now`, inputSchema: { type: 'object', properties: props } });

test('the watch: told once per new list, only a session that listed, and it survives a restart on disk', () => {
  const dir = tmpDir();
  let tools = [tool('a'), tool('b')];
  const w = createToolListWatch({ tools: () => tools, dataDir: dir });
  assert.equal(w.due('never-listed'), false, 'a session that never listed has nothing to compare');
  w.noteListed('s1', tools);
  assert.equal(w.due('s1'), false, 'same list');
  tools = [tool('a'), { ...tool('b'), description: 'other words' }];
  assert.equal(w.due('s1'), false, 'a description is live text, not a new list');
  tools = [tool('a'), tool('b'), tool('new_tool')];
  assert.equal(w.due('s1'), true);
  assert.equal(w.due('s1'), false, 'told once for this list');
  tools = [tool('a'), tool('b', { x: { type: 'string' } }), tool('new_tool')];
  assert.equal(w.due('s1'), true, 'a changed schema is a new list');

  // A gateway started by an update reads what each session last fetched.
  w.noteListed('s2', [tool('a')]);
  const after = createToolListWatch({ tools: () => [tool('a'), tool('new_tool')], dataDir: dir });
  assert.equal(after.due('s2'), true);
  after.forget('s2');
  const again = createToolListWatch({ tools: () => [tool('a'), tool('new_tool')], dataDir: dir });
  assert.equal(again.due('s2'), false, 'an ended session is forgotten');
  assert.equal(signatureOf([tool('b'), tool('a')]), signatureOf([tool('a'), tool('b')]), 'order does not matter');
});

/** An MCP client that counts list_changed notifications. @param {string} url */
async function agent(url) {
  const client = new Client({ name: 'old-session', version: '1.0.0' });
  let heard = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => { heard += 1; });
  let listening = false;
  const transport = new StreamableHTTPClientTransport(new URL(url), { fetch: async (to, init) => { const res = await fetch(to, init); if (init?.method === 'GET' && res.ok) listening = true; return res; } });
  await client.connect(transport);
  return { client, transport, heard: () => heard, listening: () => listening };
}

test('a settings change that hides a tool reaches an open session on its GET stream, and its relist has the change', async () => {
  const g = await startGateway([mockMachine('pc')]);
  const a = await agent(g.gw.url);
  try {
    assert.deepEqual(a.client.getServerCapabilities()?.tools, { listChanged: true });
    const before = (await a.client.listTools()).tools.map((t) => t.name);
    assert.ok(before.includes('gateway_status'));
    await waitFor(() => a.listening(), 60_000, 'the GET stream, which the client opens once initialized');
    g.gw.store.set({ by: 'test', rule: 'tools.disabled', value: ['gateway_status'] });
    await waitFor(() => a.heard() === 1, 5000, 'notifications/tools/list_changed');
    const after = (await a.client.listTools()).tools.map((t) => t.name);
    assert.ok(!after.includes('gateway_status'));
    g.gw.store.set({ by: 'test', rule: 'machines.label', scope: 'machine', target: 'pc', value: 'Desk PC' });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(a.heard(), 1, 'a setting that leaves the list as it was says nothing');
  } finally {
    await a.client.close().catch(() => {});
    await g.close();
  }
});

test('after a restart on the same data folder, sessions started before it hear the list changed: on the next call, and as a GET stream opens', async () => {
  const dataDir = tmpDir();
  const first = await startGateway([mockMachine('pc')], { dataDir });
  const a = await agent(first.gw.url);
  const b = await agent(first.gw.url);
  const ids = [a.transport.sessionId, b.transport.sessionId];
  await a.client.listTools();
  await b.client.listTools();
  await a.client.close().catch(() => {});
  await b.client.close().catch(() => {});
  await first.close();

  // The new gateway lists one tool fewer (a value it starts with stands in for a new build's list).
  const second = await startGateway([mockMachine('pc')], { dataDir, values: [{ rule: 'tools.disabled', value: ['gateway_status'] }] });
  try {
    // Session a carries on (the endpoint is stateless, so no new initialize), as a client does through the doorway:
    // its next call's answer stream says the list changed, before the answer.
    const t = new StreamableHTTPClientTransport(new URL(second.gw.url), { sessionId: ids[0] });
    /** @type {string[]} */
    const seen = [];
    t.onmessage = (m) => { seen.push(/** @type {*} */ (m).method ?? `answer ${/** @type {*} */ (m).id}`); };
    await t.start();
    await t.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'gateway_status', arguments: {} } });
    await waitFor(() => seen.includes('answer 1'), 5000, 'the answer');
    assert.equal(seen.filter((x) => x === 'notifications/tools/list_changed').length, 1);
    assert.ok(seen.indexOf('notifications/tools/list_changed') < seen.indexOf('answer 1'), 'told before the answer');
    await t.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'gateway_status', arguments: {} } });
    await waitFor(() => seen.includes('answer 2'), 5000, 'the second answer');
    assert.equal(seen.filter((x) => x === 'notifications/tools/list_changed').length, 1, 'once per new list');
    await t.close();

    // Session b reconnects only its GET stream: told as it opens.
    const res = await fetch(second.gw.url, { headers: { accept: 'text/event-stream', 'mcp-session-id': /** @type {string} */ (ids[1]) } });
    assert.equal(res.status, 200);
    const reader = /** @type {ReadableStreamDefaultReader<Uint8Array>} */ (res.body?.getReader());
    const { value } = await reader.read();
    assert.match(new TextDecoder().decode(value), /"method":"notifications\/tools\/list_changed"/);
    await reader.cancel();
    // Without a session (or without a stream accepted) GET stays refused.
    assert.equal((await fetch(second.gw.url, { headers: { accept: 'text/event-stream' } })).status, 405);
  } finally {
    await second.close();
  }
});
