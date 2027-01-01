// Who is connected (src/core/clients.js, server.js, router.js; GET /api/clients):
// initialize records the client's name, a call moves lastCallAt and is in
// flight while it runs, ending the session drops it, silence past
// NETWORK_MCP_CLIENT_STALE_MINUTES drops it, /api/clients never carries a
// session id, header or token, and Activity's call rows carry the client's
// name (the dashboard's Who column and Connect's "Connected" line read them).
// Each machine sees only its own sessions: the hub admin the hub's, a paired
// device (its token on the agent's initialize) its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { mockMachine, startGateway } from './helpers.mjs';

globalThis.location ??= /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:4747' });
globalThis.sessionStorage ??= /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
const A = await import('../dashboard/views/activity.js');
const C = await import('../dashboard/views/connect.js');

const MIN = 60 * 1000;

test('over MCP: initialize records the name, a call moves lastCallAt, DELETE ends the session, /api/clients leaks no id, header or token', async (t) => {
  const g = await startGateway([mockMachine('win')]);
  t.after(() => g.close());
  // helpers.mjs's client initialized as 'test-agent'.
  let body = (await g.api('GET', '/clients')).body;
  assert.deepEqual(body.clients.map((c) => [c.name, c.version, c.lastCallAt]), [['test-agent', '1.0.0', null]]);

  // A second client, named as Claude Code names itself.
  const transport = new StreamableHTTPClientTransport(new URL(g.gw.url));
  const claude = new Client({ name: 'claude-code', version: '2.0.0' });
  await claude.connect(transport);
  assert.ok(transport.sessionId, 'the gateway handed out a session id');
  await claude.callTool({ name: 'list_roblox_studios', arguments: { intent: 'See what is open' } });
  body = (await g.api('GET', '/clients')).body;
  const row = body.clients.find((c) => c.name === 'Claude Code');
  assert.ok(row?.lastCallAt, 'the call moved lastCallAt');
  assert.deepEqual(row.inFlight, []);
  assert.equal(body.latest.name, 'Claude Code');

  // Activity's call row carries the client's name.
  const calls = (await g.activity()).filter((e) => e.type === 'call' && e.tool === 'list_roblox_studios');
  assert.equal(calls.at(-1).client, 'Claude Code');
  // ...and who called it, as the MCP connection says (History: g.api /history has the same row).
  assert.deepEqual([calls.at(-1).session, calls.at(-1).clientName, calls.at(-1).clientVersion], [transport.sessionId, 'claude-code', '2.0.0']);
  const hist = (await g.api('GET', '/history')).body.calls.filter((e) => e.tool === 'list_roblox_studios');
  assert.equal(hist.at(-1).session, transport.sessionId);

  // Names only: no session id, header or token anywhere in the answer.
  const text = JSON.stringify(body);
  assert.ok(!text.includes(transport.sessionId), 'no session id');
  assert.ok(!text.includes(g.gw.adminToken()), 'no admin token');
  assert.ok(!/mcp-session-id|authorization|x-gateway-admin|user-agent|headers/i.test(text), 'no header names');
  assert.deepEqual(Object.keys(row).sort(), ['connectedAt', 'inFlight', 'lastCallAt', 'n', 'name', 'version']);
  assert.equal((await g.api('GET', '/clients', undefined, { as: null })).status, 401, 'needs a token');

  // Connect's footer names the client heard from last.
  assert.deepEqual(C.connectedClient(body), { name: 'Claude Code', at: row.lastCallAt });
  assert.equal(C.connectedClient({ clients: [], latest: null }), null);

  // Ending the session drops it from the list.
  await transport.terminateSession();
  await claude.close();
  body = (await g.api('GET', '/clients')).body;
  assert.deepEqual(body.clients.map((c) => c.name), ['test-agent']);
  assert.equal(body.latest.name, 'Claude Code', 'still the latest client heard from');
  // DELETE without a known session is still refused, as before.
  const res = await fetch(g.gw.url, { method: 'DELETE' });
  assert.equal(res.status, 405);
});

test('each machine sees only its own connections: the hub its own, each paired device its own', async (t) => {
  const g = await startGateway([mockMachine('win'), mockMachine('mac1'), mockMachine('pc2')]);
  t.after(() => g.close());
  const tokenA = (await g.api('POST', '/devices/mac1/tokens')).body.token;
  const tokenB = (await g.api('POST', '/devices/pc2/tokens')).body.token;
  assert.ok(tokenA && tokenB);

  /** An agent whose initialize carries a device's token (or none: the hub's own endpoint). */
  const connect = async (/** @type {string} */ name, /** @type {string|null} */ token) => {
    const transport = new StreamableHTTPClientTransport(new URL(g.gw.url), token ? { requestInit: { headers: { Authorization: `Bearer ${token}` } } } : {});
    const client = new Client({ name, version: '1.0.0' });
    await client.connect(transport);
    t.after(() => client.close());
    await client.callTool({ name: 'list_roblox_studios', arguments: { intent: `${name} looks` } });
    return client;
  };
  await connect('hub-agent', null);
  await connect('mac-agent', tokenA);
  await connect('pc-agent', tokenB);
  // A token that proves nothing does not make a session anyone else's: it stays the hub's.
  await connect('stray-agent', 'not-a-real-token');

  const names = async (/** @type {string|undefined|null} */ as) => {
    const body = (await g.api('GET', '/clients', undefined, as === undefined ? {} : { as })).body;
    return { clients: body.clients.map((c) => c.name).sort(), latest: body.latest?.name ?? null };
  };
  const hub = await names(undefined);
  assert.deepEqual(hub.clients, ['hub-agent', 'stray-agent', 'test-agent'], 'the hub: its own sessions only');
  assert.equal(hub.latest, 'stray-agent');
  assert.deepEqual(await names(tokenA), { clients: ['mac-agent'], latest: 'mac-agent' }, 'device A: its own only');
  assert.deepEqual(await names(tokenB), { clients: ['pc-agent'], latest: 'pc-agent' }, 'device B: its own only');

  // Activity's Who column is unchanged: every call keeps its client's name, whoever it belongs to.
  const who = (await g.activity()).filter((e) => e.type === 'call' && e.tool === 'list_roblox_studios').map((e) => e.client).sort();
  assert.deepEqual(who, ['hub-agent', 'mac-agent', 'pc-agent', 'stray-agent']);

  // Connect on a device names its own client, never the hub's or another device's.
  assert.equal(C.connectedClient((await g.api('GET', '/clients', undefined, { as: tokenA })).body)?.name, 'mac-agent');
});
