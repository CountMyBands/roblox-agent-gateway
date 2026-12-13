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
import { Clients, displayName, HUB_OWNER, ownerOf } from '../src/core/clients.js';
import { Router } from '../src/core/router.js';
import { Activity } from '../src/core/activity.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { NETWORK_MCP_CLIENT_STALE_MINUTES } from '../src/constants/network.js';

globalThis.location ??= /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:4747' });
globalThis.sessionStorage ??= /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
const A = await import('../dashboard/views/activity.js');
const C = await import('../dashboard/views/connect.js');

const MIN = 60 * 1000;

test('a client is shown by its title, its known display name, or the name it sent', () => {
  assert.equal(displayName({ name: 'claude-code', version: '2.1.0' }), 'Claude Code');
  assert.equal(displayName({ name: 'codex-mcp-client' }), 'Codex');
  assert.equal(displayName({ name: 'my-agent', title: 'My Agent' }), 'My Agent');
  assert.equal(displayName({ name: 'my-agent' }), 'my-agent');
  assert.equal(displayName({}), null);
  assert.equal(displayName({ name: 'x'.repeat(500) }).length < 100, true, 'a long name is cut');
});

test('Clients: open, calls in flight, close, and silence drops a session', () => {
  let now = Date.parse('2026-12-04T10:00:00Z');
  const c = new Clients({ now: () => now });
  // PLAYTESTS_SESSION_END_ENDS_TURN listens: each session that ends, by DELETE or silence, is told once.
  const endedIds = [];
  c.onEnded((id) => endedIds.push(id));
  c.onEnded(() => { throw new Error('a listener that fails'); });
  c.open('s1', { name: 'claude-code', version: '2.0' });
  assert.deepEqual(c.list().map((x) => [x.name, x.version, x.lastCallAt]), [['Claude Code', '2.0', null]]);
  now += 1000;
  const h = c.begin('s1', 'execute_luau', { intent: 'Move the lights', target: 'win:1' });
  const row = c.list()[0];
  assert.equal(row.lastCallAt, new Date(now).toISOString());
  assert.deepEqual(row.inFlight.map((x) => [x.tool, x.intent, x.target]), [['execute_luau', 'Move the lights', 'win:1']]);
  assert.deepEqual(c.activeCalls().map((x) => [x.tool, x.client]), [['execute_luau', 'Claude Code']]);
  // A busy session is never dropped for silence.
  now += (NETWORK_MCP_CLIENT_STALE_MINUTES + 1) * MIN;
  assert.equal(c.list().length, 1);
  c.end(h);
  assert.deepEqual(c.list(), [], 'silent past NETWORK_MCP_CLIENT_STALE_MINUTES with nothing in flight: dropped');
  assert.equal(c.latest()?.name, 'Claude Code', 'the latest client heard from is remembered');
  // A call with no known session runs and shows as unnamed.
  const anon = c.begin(undefined, 'list_roblox_studios');
  assert.deepEqual(c.activeCalls().map((x) => x.client), [null]);
  c.end(anon);
  c.open('s2', { name: 'gemini-cli-mcp-client' });
  assert.equal(c.close('s2'), true);
  assert.equal(c.close('s2'), false);
  assert.equal(c.close(undefined), false);
  assert.deepEqual(c.list(), []);
  assert.deepEqual(endedIds, ['s1', 's2']);
});

test('the router lists a call as in flight while it runs and names its client in Activity', async () => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const router = new Router({ rules, activity, backends: [] });
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise((resolve) => { release = () => resolve(undefined); });
  router.use({ tools: [{ name: 'slow_read', description: 'waits', inputSchema: { type: 'object' }, readOnly: true, handler: async () => { await gate; return { content: [{ type: 'text', text: 'done' }] }; } }] });
  router.clients.open('sess', { name: 'claude-code', version: '9' });
  const running = router.call('slow_read', { intent: 'Wait a bit' }, { session: 'sess' });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(router.activeCalls().map((x) => [x.tool, x.intent, x.client]), [['slow_read', 'Wait a bit', 'Claude Code']]);
  assert.equal(router.clients.list()[0].inFlight.length, 1);
  assert.ok(router.clients.list()[0].lastCallAt);
  release();
  await running;
  assert.deepEqual(router.activeCalls(), [], 'done: no longer in flight');
  const call = activity.list().find((e) => e.type === 'call');
  assert.equal(call.client, 'Claude Code');
  // Caller identity in History: the session id the call carried and its initialize's clientInfo as sent.
  assert.deepEqual([call.session, call.clientName, call.clientVersion], ['sess', 'claude-code', '9']);
  // Activity's Who column shows it; a call with no client stays "Agent"; decisions stay "Gateway".
  const rows = A.feedRows([...activity.list(), { kind: 'event', type: 'call', tool: 'x', at: new Date().toISOString() }, { kind: 'decision', rule: 'tools.disabled', action: 'refuse', summary: 's', at: new Date().toISOString() }], { filter: 'all' });
  assert.deepEqual(rows.map((r) => r.who), ['Gateway', 'Unnamed client', 'Claude Code']);
  // A call in an unknown session keeps its id and nothing else; one without a session has neither.
  release();
  await router.call('slow_read', { intent: 'x' }, { session: 'gone' });
  await router.call('slow_read', { intent: 'y' });
  const later = activity.list().filter((e) => e.type === 'call').slice(-2);
  assert.deepEqual(later.map((e) => [e.session, e.clientName, e.clientVersion]), [['gone', undefined, undefined], [undefined, undefined, undefined]]);
});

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

test('Clients: owners keep separate lists and latest clients', () => {
  const c = new Clients();
  c.open('h', { name: 'claude-code' });
  c.open('a', { name: 'codex-mcp-client' }, ownerOf({ device: 'mac1' }));
  assert.equal(ownerOf({ hub: true }), HUB_OWNER);
  assert.equal(ownerOf(null), HUB_OWNER);
  assert.deepEqual(c.seenBy({ hub: true }).clients.map((x) => x.name), ['Claude Code']);
  assert.deepEqual(c.seenBy({ device: 'mac1' }).clients.map((x) => x.name), ['Codex']);
  assert.deepEqual(c.seenBy({ device: 'pc2' }), { clients: [], latest: null });
  assert.equal(c.seenBy({ device: 'mac1' }).latest?.name, 'Codex');
  assert.equal(c.list().length, 2, 'the gateway itself still sees every session');
});

test('the Connect dialog names each kind of connected client once, with no count (the user 2026-12-11: "just remove that")', () => {
  const at = '2026-12-11T09:00:00.000Z';
  const clients = [
    ...Array.from({ length: 4 }, () => ({ name: 'claude-code', connectedAt: at })),
    { name: 'codex-mcp-client', connectedAt: at }, { name: 'codex-mcp-client', connectedAt: at },
  ];
  const s = C.liveSessions({ clients });
  assert.equal(s.summary, 'Claude Code, Codex');
  assert.doesNotMatch(s.summary, /\d/);
  assert.equal(C.liveSessions({ clients: [] }).summary, '');
});
