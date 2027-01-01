// A paired device's own side of the hub: its agents' MCP endpoint
// (src/devices/agentMcp.js, passed over the device link to the hub's agent
// endpoint, src/core/agentEndpoint.js), the hub's dashboard on the device port
// for its token (src/machines/deviceLink.js), and the device port on the
// tailnet (a fake Tailscale CLI through the injected runner) with the app's
// move back to a better route. Everything runs in-process on loopback ports
// the OS picks; made-up tailnet names are mapped to 127.0.0.1 by the
// client's fetch and connect, so nothing touches the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import WebSocket from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createDeviceLink, defaultAgentAddress } from '../src/machines/deviceLink.js';
import { resolveAgentMcpPort } from '../src/devices/agentMcp.js';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { Activity } from '../src/core/activity.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { NETWORK_ADMIN_TOKEN_HEADER, NETWORK_DRAINING_HEADER, NETWORK_DRAINING_UPDATE } from '../src/constants/network.js';
import {
  DEVICES_AGENT_MCP_LINK_DOWN_TEXT, DEVICES_CLIENT_PAIRING_SECRET_NAME, DEVICES_HUB_ONLY_SETTINGS, DEVICES_OWN_MACHINE_SETTINGS,
} from '../src/constants/devices.js';
import { closing, createGateway, startDevice } from './closing.mjs';
import { MOCK, mockMachine, testDeps, patientFetch, tmpDir, waitFor } from './helpers.mjs';

const CODE = '424242';
// No infoTimeoutMs: the hub's system-info request keeps its default (DEVICES_INFO_TIMEOUT_MS); the tests wait for its
// answer, and a 1 s limit in real time gave up on a busy machine before the in-process app could answer.
const HEARTBEAT = { heartbeatMs: 100, missedHeartbeats: 3, helloTimeoutMs: 20_000, requestTimeoutMs: 20_000 };
// The link's clock on both sides: heartbeats are judged on it, and it moves only when a test moves it, so a busy
// machine never drops a link the test did not cut.
const LINK_CLOCK = new FakeClock();
const CLIENT_TIMING = { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 5000, missedHeartbeats: 8 };
const RESERVED = new Set([4747, 4748, 4750, 4760, 5747, 5760, 5761, 34871]);
const TAILNET = 'hub.tail1234.ts.net';

/** A TCP proxy in front of a port; blackhole drops every byte both ways. @param {number} target */
async function proxy(target) {
  const sockets = new Set();
  const state = { blackhole: false, cutAfter: /** @type {number|null} */ (null) };
  const server = net.createServer((c) => {
    const up = net.connect(target, '127.0.0.1');
    sockets.add(c); sockets.add(up);
    c.on('data', (d) => {
      if (state.cutAfter !== null && (state.cutAfter -= d.length) <= 0) { state.cutAfter = null; for (const s of sockets) s.destroy(); return; }
      if (!state.blackhole) up.write(d);
    });
    up.on('data', (d) => { if (!state.blackhole) c.write(d); });
    const end = () => { c.destroy(); up.destroy(); sockets.delete(c); sockets.delete(up); };
    for (const s of [c, up]) { s.on('close', end); s.on('error', end); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = /** @type {*} */ (server.address()).port;
  return closing({
    state, port, base: `http://127.0.0.1:${port}`,
    /** Cuts them once the app has sent that much more. @param {number} bytes */
    cutAfter: (bytes) => { state.cutAfter = bytes; },
    /** Cuts every open connection (the app sees its link drop). */
    cut: () => { for (const s of sockets) s.destroy(); },
    close: () => new Promise((resolve) => { for (const s of sockets) s.destroy(); server.close(resolve); }),
  });
}

/**
 * A fake Tailscale CLI (the injected runner): status names this PC, serve succeeds. calls: every run.
 * @param {{host?: string|null, serveFails?: boolean}} [o]
 */
function fakeTailscale({ host = TAILNET, serveFails = false } = {}) {
  /** @type {string[][]} */
  const calls = [];
  /** @type {import('../src/machines/hosts/common.js').Run} */
  const run = async (_command, args) => {
    calls.push(args);
    if (args[0] === 'status') return host ? { code: 0, stdout: JSON.stringify({ Self: { DNSName: `${host}.` } }), stderr: '' } : { code: 1, stdout: '', stderr: 'not logged in' };
    if (args[0] === 'serve') return serveFails ? { code: 1, stdout: '', stderr: 'serve config denied' } : { code: 0, stdout: '', stderr: '' };
    return { code: 1, stdout: '', stderr: 'unknown' };
  };
  return { run, calls };
}

/** Maps the made-up tailnet name to loopback for the app's fetch and WebSocket. @param {string} url */
const local = (url) => String(url).replace(TAILNET, '127.0.0.1');

/**
 * A hub with this PC 'win', a code waiting and (optionally) a fake Tailscale.
 * @param {{mode?: 'observe'|'full', tailscale?: ReturnType<typeof fakeTailscale>}} [o]
 */
async function hub({ mode = 'full', tailscale } = {}) {
  const gw = await createGateway({
    machines: [mockMachine('win')], dataDir: tmpDir(), port: 0, devicePort: 0, mode,
    deps: testDeps({ addMachines: { randomCode: () => CODE }, devices: { timing: HEARTBEAT, now: LINK_CLOCK.now, ...(tailscale ? { run: tailscale.run } : {}) } }),
  });
  await waitFor(() => gw.backends.get('win')?.state === 'connected', 20000, 'the hub machine');
  await gw.devices.tailnetSettled(); // the start does not wait for it (DEVICES_TAILNET_PUBLISH_IN_BACKGROUND)
  const base = gw.url.replace(/\/mcp$/, '');
  /** @param {string} method @param {string} route @param {*} [body] */
  const api = async (method, route, body) => {
    const res = await fetch(`${base}/api${route}`, { method, headers: { 'content-type': 'application/json', [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const issued = await api('POST', '/devices/pairing');
  assert.equal(issued.status, 201);
  assert.ok(!RESERVED.has(gw.devices.listening.port));
  return { gw, api, base, issued: issued.body };
}

/**
 * The app on a paired device, started as the app shell starts it (startDevice):
 * the device client, the mock Studio MCP, a fake place host, and its agent endpoint on a free port.
 * @param {string} name @param {{timing?: object}} [o]
 */
async function device(name = 'imac', { timing = {} } = {}) {
  const secrets = new MemorySecretStore();
  const lines = [];
  const app = await startDevice({
    secrets, version: '3.0.0-test', hostname: name, platform: 'darwin', agentMcpPort: 0, timing: { ...CLIENT_TIMING, ...timing }, now: LINK_CLOCK.now,
    placeHost: new FakePlaceHost({ machine: name, os: 'mac', remote: false, clock: new FakeClock() }),
    studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: `${name}-studio`, MOCK_STUDIOS: JSON.stringify([{ id: 'harbor', name: 'Hollow Game' }]) } },
    log: (l) => lines.push(l),
    fetch: (url, o) => patientFetch(local(String(url)), o),
    connect: (url, o) => new WebSocket(local(url), o),
  });
  assert.ok(app.agentMcp && !RESERVED.has(app.agentMcp.port), 'its agent endpoint on a free port');
  return { app, secrets, lines, token: async () => JSON.parse(String(await secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME))).token };
}

/** An agent on the device: an MCP client of its own endpoint, with no token. @param {string} url @param {string} [name] */
async function agentOn(url, name = 'claude-code') {
  const client = new Client({ name, version: '2.1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  return client;
}

/** A dashboard call on the device port with a device token (or the admin header, or nothing). */
async function onDevicePort(gw, method, route, { token = null, admin = false, body } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  if (admin) headers[NETWORK_ADMIN_TOKEN_HEADER] = gw.adminToken();
  const res = await fetch(`${gw.devices.base}${route}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text, headers: res.headers };
}

const textOf = (r) => (r?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');

// ------------------------------------------------------------------ 1. agents on a paired device

test('an agent on the device lists tools and calls one through its own endpoint, as that device; its session is the device\'s only', async () => {
  const { gw, api } = await hub();
  const d = await device('imac');
  let agent = null;
  try {
    await d.app.client.pair({ hubUrl: gw.devices.base, code: CODE });
    await waitFor(() => gw.backends.get('imac')?.state === 'connected', 15000, 'the paired machine');
    await waitFor(() => gw.devices.status().imac?.app?.agentMcp, 5000, 'its agent address');
    assert.equal(gw.devices.status().imac.app.agentMcp, d.app.agentMcp.url, 'the hub knows its agent address');

    agent = await agentOn(d.app.agentMcp.url);
    const tools = await agent.listTools();
    assert.ok(tools.tools.some((t) => t.name === 'list_roblox_studios'));
    assert.deepEqual(tools.tools.map((t) => t.name).sort(), gw.router.tools().map((t) => t.name).sort(), 'the same tools as on the hub');
    const listed = await agent.callTool({ name: 'list_roblox_studios', arguments: { intent: 'See the Studios from the iMac' } });
    assert.ok(!listed.isError, textOf(listed));
    assert.match(textOf(listed), /imac:harbor/);
    assert.match(textOf(listed), /win:/);

    // Its session belongs to the device: listed in its own /api/clients (device port, its token), never the hub's.
    const token = await d.token();
    const mine = await onDevicePort(gw, 'GET', '/api/clients', { token });
    assert.equal(mine.status, 200);
    assert.deepEqual(mine.body.clients.map((c) => c.name), ['Claude Code']);
    assert.deepEqual((await api('GET', '/clients')).body.clients, [], 'the hub lists none of it');
    // Activity names the client and the device it came through; a hub call names no device.
    const call = gw.activity.list().findLast((e) => e.kind === 'event' && e.type === 'call' && e.tool === 'list_roblox_studios');
    assert.equal(call.client, 'Claude Code');
    assert.equal(call.via, 'imac');
    const hubAgent = await agentOn(gw.url, 'codex-mcp-client');
    await hubAgent.callTool({ name: 'list_roblox_studios', arguments: {} });
    await hubAgent.close();
    const fromHub = gw.activity.list().findLast((e) => e.kind === 'event' && e.type === 'call' && e.tool === 'list_roblox_studios');
    assert.equal(fromHub.client, 'Codex');
    assert.equal(fromHub.via, undefined);

    // Ending the session from the device drops it from the device's list.
    await agent.close();
    agent = null;
    // Nothing logged the token, on either side.
    assert.ok(!JSON.stringify(gw.activity.list()).includes(token));
    assert.ok(!d.lines.join('\n').includes(token));
  } finally {
    await agent?.close().catch(() => {});
    await d.app.stop();
    await gw.close();
  }
});

test("stopping the hub: the features stop while the paired machines are still reached (run_playtest closes its copies there), the device link after them; a device's new call runs nothing and is held for the next gateway", async () => {
  const { gw } = await hub();
  const d = await device('imac');
  /** @type {string[]} */
  const order = [];
  /** @type {*} */
  let during = null;
  try {
    await d.app.client.pair({ hubUrl: gw.devices.base, code: CODE });
    await waitFor(() => gw.backends.get('imac')?.state === 'connected', 15000, 'the paired machine');
    const token = await d.token();
    const { scripted } = /** @type {*} */ (gw.features);
    const stop = scripted.stop.bind(scripted);
    scripted.stop = async () => {
      const calls = () => gw.activity.list().filter((e) => e.type === 'call' && e.tool === 'list_roblox_studios').length;
      const before = calls();
      const [listed, held, page] = await Promise.all([
        gw.backends.get('imac')?.call('list_roblox_studios', {}, 3000),
        d.app.client.agent({ method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'list_roblox_studios', arguments: { intent: 'Look while the hub stops' } } } }),
        onDevicePort(gw, 'GET', '/api/clients', { token }),
      ]);
      during = { listed: textOf(listed), held, page: page.status, ran: calls() - before };
      order.push('scripted');
      await stop();
    };
    const close = gw.devices.close;
    gw.devices.close = async (/** @type {*} */ o) => { order.push('device link'); await close(o); };
    for (const name of ['testCopies', 'launch', 'studios']) {
      const f = /** @type {*} */ (gw.features)[name];
      const was = f.stop?.bind(f);
      f.stop = async () => { order.push(name); await was?.(); };
    }
  } finally {
    await gw.close();
    await d.app.stop();
  }
  assert.deepEqual(order, ['scripted', 'testCopies', 'launch', 'studios', 'device link']);
  assert.match(during.listed, /harbor/, 'the paired machine still answers');
  assert.equal(during.held.status, 503);
  assert.equal(during.held.headers[NETWORK_DRAINING_HEADER], NETWORK_DRAINING_UPDATE);
  assert.equal(JSON.parse(during.held.body).id, 7);
  assert.equal(during.ran, 0);
  assert.equal(during.page, 503);
});

test('an agent on the device hears a call\'s progress while it runs; its session keeps its owner after a hub restart, another machine\'s never counts', async () => {
  const { gw } = await hub();
  const d = await device('imac');
  let agent = null;
  /** @type {() => void} */
  let finish = () => {};
  try {
    await d.app.client.pair({ hubUrl: gw.devices.base, code: CODE });
    await waitFor(() => gw.backends.get('imac')?.state === 'connected', 15000, 'the paired machine');
    agent = await agentOn(d.app.agentMcp.url);
    const real = gw.router.call.bind(gw.router);
    /** @type {*[]} */
    const seen = [];
    const gate = new Promise((resolve) => { finish = () => resolve(undefined); });
    gw.router.call = /** @type {*} */ (async (/** @type {string} */ name, /** @type {*} */ args, /** @type {*} */ ctx) => {
      seen.push(ctx.session);
      if (args.intent !== 'slow') return real(name, args, ctx);
      ctx.push('2 ahead in line');
      await gate;
      return { content: [{ type: 'text', text: 'done' }] };
    });
    /** @type {string[]} */
    const heard = [];
    const slow = agent.callTool({ name: 'list_roblox_studios', arguments: { intent: 'slow' } }, undefined, { onprogress: (p) => heard.push(String(p.message)) });
    await waitFor(() => heard.length, 5000, 'the progress while the call still runs');
    assert.match(heard[0], /2 ahead in line/);
    finish();
    assert.equal(textOf(await slow), 'done');

    // An app from before this never asks for parts: it gets the whole answer at the end.
    const whole = await d.app.client.agent({ method: 'POST', headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' }, body: { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'list_roblox_studios', arguments: { intent: 'whole' } } } });
    assert.equal(whole.streamed, undefined);
    assert.match(whole.body, /"id":9/);

    // A restarted hub knows no session: the agent's own id is its device's again, not nobody's.
    const id = seen[0];
    assert.ok(id);
    gw.router.clients.sessions.clear();
    await agent.callTool({ name: 'list_roblox_studios', arguments: { intent: 'after' } });
    assert.equal(seen.at(-1), id, 'the call still says whose it is');
    assert.equal(gw.router.clients.deviceOf(id), 'imac');
    // An id another machine holds still counts as none.
    gw.router.clients.sessions.clear();
    gw.router.clients.open(id, { name: 'codex-mcp-client' });
    await agent.callTool({ name: 'list_roblox_studios', arguments: { intent: 'borrowed' } });
    assert.equal(seen.at(-1), undefined);
  } finally {
    finish();
    await agent?.close().catch(() => {});
    await d.app.stop();
    await gw.close();
  }
});

test('observe mode: an agent on the device gets the same refusal as one on the hub', async () => {
  const { gw } = await hub({ mode: 'observe' });
  const d = await device('laptop');
  let agent = null; let hubAgent = null;
  try {
    await d.app.client.pair({ hubUrl: gw.devices.base, code: CODE });
    await waitFor(() => gw.backends.get('laptop')?.state === 'connected', 15000, 'the paired machine');
    agent = await agentOn(d.app.agentMcp.url);
    hubAgent = await agentOn(gw.url);
    const args = { name: 'execute_luau', arguments: { target_studio_id: 'win:x', code: 'return 1', intent: 'try a change' } };
    const there = await agent.callTool(args);
    const here = await hubAgent.callTool(args);
    assert.equal(there.isError, true);
    assert.equal(textOf(there), textOf(here), 'word for word');
    assert.match(textOf(there), /GATEWAY_MODE/);
  } finally {
    await agent?.close().catch(() => {});
    await hubAgent?.close().catch(() => {});
    await d.app.stop();
    await gw.close();
  }
});

test('a dropped link: a new call waits for it and runs once; one that was being written is never sent again, and its agent is told to check', async () => {
  const { gw } = await hub();
  const net1 = await proxy(gw.devices.listening.port);
  const d = await device('mini', { timing: { connectTimeoutMs: 400 } }); // a dial into the silenced network ends this soon, so the next one can work
  let agent = null;
  try {
    await d.app.client.pair({ hubUrl: net1.base, code: CODE });
    await waitFor(() => gw.backends.get('mini')?.state === 'connected', 15000, 'the paired machine');
    agent = await agentOn(d.app.agentMcp.url);
    assert.ok(!(await agent.callTool({ name: 'list_roblox_studios', arguments: {} })).isError);

    /** @type {string[]} */
    const ran = [];
    const real = gw.router.call.bind(gw.router);
    gw.router.call = /** @type {*} */ ((name, args, ctx) => { ran.push(args.intent); return real(name, args, ctx); });

    // The network goes: the link drops, and the next call waits, also while it dials again.
    net1.state.blackhole = true;
    net1.cut();
    await waitFor(() => d.app.client.state.state !== 'connected', 5000, 'the app to see the link drop');
    let answered = false;
    const waits = agent.callTool({ name: 'list_roblox_studios', arguments: { intent: 'waits' } }).finally(() => { answered = true; });
    await waitFor(() => d.lines.some((l) => /holding list_roblox_studios until the link to the hub is back/.test(l)), 5000, 'the call to wait');
    await new Promise((r) => { setTimeout(r, 300); });
    assert.equal(answered, false);

    // The network comes back: it runs, in the same agent session.
    net1.state.blackhole = false;
    const again = await waits;
    assert.ok(!again.isError, textOf(again));
    assert.deepEqual(ran, ['waits']);

    // Cut while a call is on its way out: part of it may be there, so it is not sent again.
    net1.cutAfter(200_000);
    const big = await agent.callTool({ name: 'list_roblox_studios', arguments: { intent: 'cut', more: 'x'.repeat(800_000) } }).then(() => null, (e) => e);
    assert.match(String(big?.message), /dropped after this call was sent.*It may have run, so it was not sent again/);
    await waitFor(() => d.app.client.state.state === 'connected', 15000, 'the app to reconnect');
    await agent.callTool({ name: 'list_roblox_studios', arguments: { intent: 'next' } });
    assert.deepEqual(ran, ['waits', 'next']);
  } finally {
    await agent?.close().catch(() => {});
    await d.app.stop();
    await net1.close();
    await gw.close();
  }
});

test('the device endpoint answers only to a loopback Host and fails fast before pairing', async () => {
  const d = await device('nohub');
  try {
    const url = new URL(d.app.agentMcp.url);
    const rebound = await new Promise((resolve) => {
      const req = net.connect(Number(url.port), '127.0.0.1', () => req.write('POST /mcp HTTP/1.1\r\nHost: evil.example\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}'));
      let text = ''; req.on('data', (c) => { text += c; }); req.on('end', () => resolve(text)); req.on('error', () => resolve(text));
    });
    assert.match(String(rebound), /^HTTP\/1\.1 403/);
    const res = await fetch(d.app.agentMcp.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.error.message, DEVICES_AGENT_MCP_LINK_DOWN_TEXT.replace('{reason}', 'this machine is not paired'));
    assert.equal(body.id, 1);
  } finally { await d.app.stop(); }
});

test("agent ports: the hub's own agent port, its default before the hub says", () => {
  const gatewayDefault = createRegistry().get('network.port');
  assert.equal(resolveAgentMcpPort(), gatewayDefault);
  assert.equal(resolveAgentMcpPort(5123), 5123, 'the port the hub said');
  assert.equal(defaultAgentAddress(), `http://127.0.0.1:${gatewayDefault}/mcp`);
  assert.equal(defaultAgentAddress(5123), 'http://127.0.0.1:5123/mcp');
});

// ------------------------------------------------------------------ 2. the hub's dashboard on the device port

test('the dashboard on the device port: a device reads the views, cannot change settings or pair, approves only with canApprove', async () => {
  const { gw, api } = await hub();
  const d = await device('studio-imac');
  try {
    await d.app.client.pair({ hubUrl: gw.devices.base, code: CODE });
    await waitFor(() => gw.backends.get('studio_imac')?.state === 'connected', 15000, 'the paired machine');
    await waitFor(() => gw.devices.status()['studio_imac']?.app?.agentMcp, 5000, 'its agent address');
    const token = await d.token();

    // The static dashboard, with the strict CSP; it holds no secrets.
    const page = await onDevicePort(gw, 'GET', '/');
    assert.equal(page.status, 200);
    assert.match(page.text, /<html/i);
    assert.match(String(page.headers.get('content-security-policy')), /script-src 'self'/);
    assert.ok(!page.text.includes(token));

    // The views' data.
    for (const route of ['/api/status', '/api/activity', '/api/devices-map', '/api/uploads', '/api/history', '/api/playtests', '/api/settings', '/api/settings/history', '/api/clients', '/api/tools']) {
      const r = await onDevicePort(gw, 'GET', route, { token });
      assert.equal(r.status, 200, `${route}: ${r.text.slice(0, 200)}`);
    }
    const uploads = await onDevicePort(gw, 'GET', '/api/uploads', { token });
    assert.deepEqual(uploads.body.you, { hub: false, device: 'studio_imac', canApprove: false });
    // Its Connect window: its own agent address.
    const connect = await onDevicePort(gw, 'GET', '/api/connect', { token });
    assert.deepEqual(connect.body, { machine: 'studio_imac', mcpUrl: d.app.agentMcp.url });

    // What the hub did not give it is refused, naming the permission.
    const setting = await onDevicePort(gw, 'POST', '/api/settings', { token, body: { rule: 'uploads.locked', value: true } });
    assert.equal(setting.status, 403);
    assert.equal(setting.body.reason, 'devices.canChangeSettings');
    assert.match(setting.body.error, /'studio_imac' may not change this setting: turn on "Can change all settings" for it on the hub\./);
    assert.equal((await onDevicePort(gw, 'POST', '/api/devices/pairing', { token })).status, 403);
    assert.equal((await onDevicePort(gw, 'DELETE', '/api/devices/win/tokens', { token })).status, 403);
    assert.equal((await onDevicePort(gw, 'POST', '/api/devices/win/tokens', { token })).status, 403);

    // Its own playtests (DEVICES_OWN_MACHINE_SETTINGS): Playtests here and Test copies at once on its own machine only,
    // without canApprove; never another machine's, never another setting, never unlocking.
    const mine = await onDevicePort(gw, 'GET', '/api/settings', { token });
    assert.deepEqual(mine.body.you, { hub: false, device: 'studio_imac', mayChange: [...DEVICES_OWN_MACHINE_SETTINGS], mayChangeOthers: {}, permissions: [], fromHub: [...DEVICES_HUB_ONLY_SETTINGS] });
    assert.deepEqual((await onDevicePort(gw, 'GET', '/api/devices-map', { token })).body.you, mine.body.you);
    const off = await onDevicePort(gw, 'POST', '/api/settings', { token, body: { rule: 'machines.mode', scope: 'machine', target: 'studio_imac', value: 'both' } });
    assert.equal(off.status, 200, off.text);
    assert.equal(gw.rules.get('machines.mode', { machine: 'studio_imac' }), 'both');
    const fewer = await onDevicePort(gw, 'POST', '/api/settings', { token, body: { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'studio_imac', value: 2 } });
    assert.equal(fewer.status, 200, fewer.text);
    assert.equal(gw.rules.get('testCopies.maxPerMachine', { machine: 'studio_imac' }), 2);
    assert.ok(gw.activity.list().some((e) => e.kind === 'event' && e.type === 'setting' && /testCopies\.maxPerMachine on studio_imac set to 2 from the dashboard \(the app on 'studio_imac'\)/.test(e.message)));
    const undo = await onDevicePort(gw, 'POST', '/api/settings/revert', { token, body: { id: fewer.body.change.id } });
    assert.equal(undo.status, 200, undo.text);
    assert.equal(gw.rules.get('testCopies.maxPerMachine', { machine: 'studio_imac' }), 3, 'back to the default');
    const reset = await onDevicePort(gw, 'POST', '/api/settings/revert', { token, body: { rule: 'machines.mode', scope: 'machine', target: 'studio_imac' } });
    assert.equal(reset.status, 200, reset.text);
    assert.equal(gw.rules.get('machines.mode', { machine: 'studio_imac' }), 'developer');
    for (const body of [
      { rule: 'machines.mode', scope: 'machine', target: 'win', value: 'developer' }, // another machine's
      { rule: 'testCopies.maxPerMachine', value: 5 }, // not a machine value
      { rule: 'testCopies.idleCloseMinutes', scope: 'machine', target: 'studio_imac', value: 1 }, // another setting
      { rule: 'machines.mode', scope: 'machine', target: 'studio_imac', value: 'both', unlock: true }, // unlocking
    ]) {
      const r = await onDevicePort(gw, 'POST', '/api/settings', { token, body });
      assert.equal(r.status, 403, JSON.stringify(body));
      assert.ok(['devices.canChangeSettings', 'devices.canChangeOtherModes'].includes(r.body.reason), r.text);
    }
    const hubChange = await api('POST', '/settings', { rule: 'machines.mode', scope: 'machine', target: 'win', value: 'developer' });
    assert.equal(hubChange.status, 200);
    assert.equal((await onDevicePort(gw, 'POST', '/api/settings/revert', { token, body: { id: hubChange.body.change.id } })).status, 403, "another machine's change");
    assert.equal((await onDevicePort(gw, 'POST', '/api/settings/revert', { token, body: { rule: 'machines.mode', scope: 'machine', target: 'win' } })).status, 403);
    assert.equal(gw.rules.get('machines.mode', { machine: 'win' }), 'developer', 'the hub keeps its value');

    // Problems with the gateway: read on any device, cleared only by one the hub lets manage machines.
    assert.deepEqual((await onDevicePort(gw, 'GET', '/api/problems', { token })).body, { reports: [], failures: [] });
    const clearing = await onDevicePort(gw, 'DELETE', '/api/problems/x', { token });
    assert.deepEqual([clearing.status, clearing.body.reason], [403, 'devices.canManageMachines']);

    // Its own notifications (the user 2026-12-24), never another machine's or every machine's.
    for (const rule of ['app.notify.approval', 'app.notify.signIn', 'app.notify.updating', 'app.notify.failure', 'app.notify.overload']) {
      const quiet = await onDevicePort(gw, 'POST', '/api/settings', { token, body: { rule, scope: 'machine', target: 'studio_imac', value: false } });
      assert.equal(quiet.status, 200, quiet.text);
      assert.equal(gw.rules.get(rule, { machine: 'studio_imac' }), false);
      assert.equal(gw.rules.get(rule, { machine: 'win' }), true, 'only its own');
      for (const body of [{ rule, value: false }, { rule, scope: 'machine', target: 'win', value: false }]) assert.equal((await onDevicePort(gw, 'POST', '/api/settings', { token, body })).status, 403, JSON.stringify(body));
      const back = await onDevicePort(gw, 'POST', '/api/settings/revert', { token, body: { rule, scope: 'machine', target: 'studio_imac' } });
      assert.equal(back.status, 200, back.text);
      assert.equal(gw.rules.get(rule, { machine: 'studio_imac' }), true);
    }

    // Approving: view-only until the hub turns canApprove on for it.
    const before = await onDevicePort(gw, 'POST', '/api/uploads/requests/nope/decline', { token, body: {} });
    assert.equal(before.status, 403);
    assert.equal(before.body.reason, 'devices.canApprove');
    assert.equal((await api('POST', '/settings', { rule: 'devices.canApprove', scope: 'machine', target: 'studio_imac', value: true })).status, 200);
    const after = await onDevicePort(gw, 'POST', '/api/uploads/requests/nope/decline', { token, body: {} });
    assert.equal(after.status, 400, 'past the gate: there is no such request');
    assert.match(after.body.error, /No request nope/);
    assert.equal((await onDevicePort(gw, 'GET', '/api/uploads', { token })).body.you.canApprove, true);

    // No token, a wrong one, or the admin header: refused, the open reads included; the dashboard's files stay public.
    assert.equal((await onDevicePort(gw, 'GET', '/api/status')).status, 401);
    assert.equal((await onDevicePort(gw, 'GET', '/api/activity', { token: 'f'.repeat(64) })).status, 401);
    const admin = await onDevicePort(gw, 'GET', '/api/settings', { admin: true });
    assert.equal(admin.status, 401, 'the admin header opens nothing on the device port');
    assert.equal((await onDevicePort(gw, 'POST', '/api/settings', { admin: true, body: { rule: 'uploads.locked', value: true } })).status, 401);
    assert.equal(gw.rules.get('uploads.locked'), false, 'nothing changed');
    // A dashboard polling without a token is recorded once per address in a row.
    const count = () => gw.activity.list().filter((e) => e.kind === 'decision' && e.constant === 'network.NETWORK_GUARD_DASHBOARD_TOKEN').length;
    const was = count();
    await onDevicePort(gw, 'GET', '/api/status');
    await onDevicePort(gw, 'GET', '/api/status');
    assert.equal(count(), was);

    // Nothing logged the token.
    assert.ok(!JSON.stringify(gw.activity.list()).includes(token));
    assert.ok(!JSON.stringify(gw.store.history()).includes(token));
    assert.ok(!d.lines.join('\n').includes(token));
  } finally {
    await d.app.stop();
    await gw.close();
  }
});

// ------------------------------------------------------------------ 3. Tailscale

test('the device port is published on the tailnet through the runner; the welcome and the Code window name it; unpublished only on quit', async () => {
  const ts = fakeTailscale();
  const { gw, issued } = await hub({ tailscale: ts });
  const port = gw.devices.listening.port;
  try {
    assert.deepEqual(ts.calls[0], ['status', '--json']);
    assert.deepEqual(ts.calls[1], ['serve', '--bg', `--http=${port}`, `http://127.0.0.1:${port}`]);
    assert.deepEqual(gw.devices.tailnet, { state: 'published', host: TAILNET });
    // The Code window offers the tailnet address first (DEVICES_HUB_URL_PREFER).
    assert.deepEqual(issued.hub, { kind: 'tailscale', url: `http://${TAILNET}:${port}` });
    assert.deepEqual(gw.adding.pairing.status().hub, { kind: 'tailscale', url: `http://${TAILNET}:${port}` });
    assert.deepEqual(gw.devices.routes(), [{ kind: 'tailscale', url: `ws://${TAILNET}:${port}/devices` }]);
  } finally {
    // A restart keeps it published (DEVICES_TAILSCALE_UNPUBLISH_ON_QUIT_ONLY).
    await gw.close();
  }
  assert.equal(ts.calls.length, 2, 'a restart does not unpublish');

  const ts2 = fakeTailscale();
  const second = await hub({ tailscale: ts2 });
  const port2 = second.gw.devices.listening.port;
  await second.gw.close({ quitting: true });
  assert.deepEqual(ts2.calls.at(-1), ['serve', `--http=${port2}`, 'off'], 'quitting unpublishes');
});

test('no Tailscale, a failing serve, or a dev run beside v2: nothing published, and the Code window offers no tailnet address', async () => {
  const none = await hub({ tailscale: fakeTailscale({ host: null }) });
  try {
    assert.equal(none.gw.devices.tailnet.state, 'unavailable');
    assert.equal(none.issued.hub, null, 'loopback only: no address to offer');
  } finally { await none.gw.close({ quitting: true }); }

  const failing = await hub({ tailscale: fakeTailscale({ serveFails: true }) });
  try {
    assert.match(failing.gw.devices.tailnet.state, /^failed: serve config denied/);
    assert.equal(failing.issued.hub, null);
  } finally { await failing.gw.close({ quitting: true }); }

  // A dev run beside a live gateway: the link is told to skip, and says why in a Decision; the runner is never used.
  const rules = createRegistry();
  const activity = new Activity(rules);
  const ts = fakeTailscale();
  const link = createDeviceLink({ machines: () => new Map(), activity, rules, authorize: async () => null, tailscale: { run: ts.run, skip: { constant: 'network.NETWORK_V3_DEV_PORT', why: 'a dev run beside a live gateway' } } });
  try {
    await link.listen({ port: 0 });
    assert.equal(link.tailnet.state, 'skipped');
    assert.equal(ts.calls.length, 0);
    assert.ok(activity.list().some((e) => e.kind === 'decision' && e.constant === 'network.NETWORK_V3_DEV_PORT' && e.action === 'skip'));
  } finally { await link.close({ quitting: true }); }
});

test('the app moves back to a better route when it answers again', async () => {
  const ts = fakeTailscale();
  const { gw } = await hub({ tailscale: ts });
  const manual = await proxy(gw.devices.listening.port);
  const d = await device('travel', { timing: { betterRouteCheckMs: 150, betterRouteProbeMs: 3000 } });
  try {
    // Paired through an address typed by hand: the first connection is the manual route.
    await d.app.client.pair({ hubUrl: manual.base, code: CODE });
    await waitFor(() => gw.backends.get('travel')?.state === 'connected', 15000, 'the paired machine');
    // The welcome named the tailnet route, which ranks above a manual one (DEVICES_ROUTE_ORDER): the app moves to it.
    await waitFor(() => d.app.client.state.state === 'connected' && d.app.client.state.route === 'tailscale', 10000, 'the move to the tailnet');
    assert.ok(d.lines.some((l) => l.startsWith('tailscale answers again; moving to it from manual')), d.lines.join('\n'));
    // The app's window follows the link (routes.js): the origin is now the tailnet's.
    assert.equal(d.app.client.hubOrigin(), `http://${TAILNET}:${gw.devices.listening.port}`);
    const kept = JSON.parse(String(await d.secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME)));
    assert.deepEqual(kept.routes, [{ kind: 'tailscale', url: `ws://${TAILNET}:${gw.devices.listening.port}/devices` }]);
    await waitFor(() => gw.backends.get('travel')?.state === 'connected', 15000, 'the machine back up');
  } finally {
    await d.app.stop();
    await manual.close();
    await gw.close({ quitting: true });
  }
});

// ------------------------------------------------------------------ the dashboard's part

test('the dashboard: the Code window shows host:port, and Connect on a paired machine shows its own agent address', async () => {
  // The dashboard modules read location/sessionStorage when imported; this page is a paired machine's.
  globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://hub.tail1234.ts.net:5760' });
  globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => JSON.stringify({ kind: 'device', token: 'not-a-real-token' }), setItem: () => {} });
  globalThis.history = /** @type {*} */ ({ replaceState: () => {} });
  const A = await import('../dashboard/views/addMachine.js');
  const C = await import('../dashboard/views/connect.js');
  const V = await import('../dashboard/views/activity.js');
  const labels = { machines: new Map([['studio-imac', 'Studio-iMac']]), studios: new Map() };
  assert.equal(V.whoCalled({ client: 'Claude Code', via: 'studio-imac' }, labels), 'Claude Code · Studio-iMac');
  assert.equal(V.whoCalled({ client: 'Claude Code' }, labels), 'Claude Code', 'a hub call: the name alone');
  assert.equal(V.feedRows([{ kind: 'event', type: 'call', tool: 'list_roblox_studios', client: 'Claude Code', via: 'studio-imac', at: new Date().toISOString() }], { filter: 'all' }, labels)[0].who, 'Claude Code · Studio-iMac');
  assert.equal(A.hubShown({ kind: 'tailscale', url: `http://${TAILNET}:5760` }), `${TAILNET}:5760`);
  assert.equal(A.hubShown(null), '');
  assert.equal(await C.ownMcpUrl(async () => ({ machine: 'studio-imac', mcpUrl: 'http://127.0.0.1:5761/mcp' })), 'http://127.0.0.1:5761/mcp', 'its app\'s address, not the device port');
  assert.equal(await C.ownMcpUrl(async () => ({ machine: 'agent', mcpUrl: null })), null, 'a machine without the app has none');
  assert.equal(await C.ownMcpUrl(async () => { throw Object.assign(new Error('nope'), { status: 404 }); }), 'http://hub.tail1234.ts.net:5760/mcp', 'no such route: the hub\'s own port');
});
