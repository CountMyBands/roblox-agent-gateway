// The doorway (app/doorway.js) and the app's control of it
// (app/doorwayControl.js), on random loopback ports only: never
// 4747/4748/4750/4751. The "process" a test starts is the doorway module in
// this process, through a fake spawn.
// v2: test/doorway.test.mjs (ported), plus the v3 gateway behind it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createDoorway, DRAINING_HEADER, UPDATE_HOLD } from '../app/doorway.js';
import { createDoorwayControl, doorwayConfig, doorwayPorts, findNode, DOORWAY_SOURCE, NODE_ENV_VAR } from '../app/doorwayControl.js';
import {
  NETWORK_DOORWAY_HOLD_MS, NETWORK_DOORWAY_HOLD_MS_TEXT, NETWORK_DOORWAY_NEVER_REPLAY_CHANGES_TEXT, NETWORK_DOORWAY_RETRY_MS, NETWORK_DOORWAY_WARM_MS, NETWORK_V3_DEV_PORT,
  NETWORK_DRAINING_HEADER, NETWORK_DRAINING_UPDATE, NETWORK_DOORWAY_UPDATE_HOLD_TEXT, NETWORK_DOORWAY_UPDATE_RETRY_MS, NETWORK_MCP_KEEPALIVE_MS,
} from '../src/constants/network.js';
import { TRANSFER_RELAY_PORT, TRANSFER_RELAY_V3_DEV_PORT } from '../src/constants/transfer.js';
import { createGateway } from './closing.mjs';
import { BUSY_PC_MS, mcpClient, mockMachine, sleep, testDeps, tmpDir, waitFor } from './helpers.mjs';
import { besideByDefault, besidePort } from '../src/core/beside.js';

const LIVE_PORTS = new Set([4747, 4748, 4750, 4751, 4760, 34871]);

const reservePort = () => new Promise((resolve, reject) => {
  const socket = net.createServer();
  socket.once('error', reject);
  socket.listen(0, '127.0.0.1', () => {
    const { port } = /** @type {net.AddressInfo} */ (socket.address());
    socket.close((error) => (error ? reject(error) : resolve(port)));
  });
});

/**
 * Test timings: every value the doorway needs. How often it looks again is short; how long it waits for an answer is
 * BUSY_PC_MS, since a check runs below normal priority and a full processor stops it for seconds at a time (2027-01-01).
 * A test of one of those limits gives its own.
 */
const FAST = {
  holdMs: BUSY_PC_MS, warmMs: BUSY_PC_MS, warmProbeTimeoutMs: BUSY_PC_MS / 4, retryMs: 50, orphanExitMs: 0, orphanCheckMs: 1000, maxBodyBytes: 1024 * 1024,
  keepAliveMs: 1000, headersTimeoutMs: BUSY_PC_MS, updateRetryMs: 50, streamKeepAliveMs: 100,
  texts: { hold: NETWORK_DOORWAY_HOLD_MS_TEXT, neverReplay: NETWORK_DOORWAY_NEVER_REPLAY_CHANGES_TEXT, updateHold: NETWORK_DOORWAY_UPDATE_HOLD_TEXT },
};

// A stand-in gateway: answers /api/status from `status`, everything else through `handle`.
function fakeGateway(port, { handle, status = () => ({ machines: [] }) } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      if (req.url === '/api/status') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(status())); return; }
      seen.push({ method: req.method, url: req.url, body });
      if (handle) { handle(req, res, body); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ echoed: body, url: req.url }));
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, seen, close: () => new Promise((done) => { server.closeAllConnections?.(); server.close(() => done()); }) })));
}

async function withDoorway(options, run) {
  const listenPort = await reservePort();
  const upstreamPort = await reservePort();
  const lines = [];
  const doorway = createDoorway({ routes: [{ name: 'gateway', listenPort, upstreamPort, gated: true }], token: 'secret', version: 'test', log: (line) => lines.push(line), ...FAST, ...options });
  await doorway.listen();
  try {
    await run({ doorway, origin: `http://127.0.0.1:${listenPort}`, upstreamPort, lines });
  } finally {
    await doorway.stop('test over');
  }
}

/** The time limit of a test that waits for several things in turn, each up to BUSY_PC_MS. */
const SEVERAL_WAITS_MS = 5 * BUSY_PC_MS;

const post = (url, body, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('the doorway refuses a config without its numbers (they come from src/constants/network.js)', () => {
  assert.throws(() => createDoorway({ routes: [{ name: 'gateway', listenPort: 0, upstreamPort: 1 }] }), /needs holdMs/);
  const { holdMs, ...rest } = FAST;
  assert.throws(() => createDoorway({ routes: [{ name: 'gateway', listenPort: 0, upstreamPort: 1 }], ...rest }), /needs holdMs/);
});

test('forwards requests and streams the response through', async () => {
  await withDoorway({}, async ({ origin, upstreamPort }) => {
    const gateway = await fakeGateway(upstreamPort, {
      handle: (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: one\n\n');
        setTimeout(() => { res.write('data: two\n\n'); res.end(); }, 50);
      },
    });
    try {
      const response = await post(`${origin}/mcp`, { jsonrpc: '2.0', id: 1, method: 'ping' });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'text/event-stream');
      assert.equal(await response.text(), 'data: one\n\ndata: two\n\n');
      assert.equal(gateway.seen.length, 1);
    } finally { await gateway.close(); }
  });
});

test('holds a request while the gateway is down and delivers it once it is back', async () => {
  await withDoorway({}, async ({ doorway, origin, upstreamPort, lines }) => {
    const pending = post(`${origin}/api/thing`, { hello: 'world' });
    await waitFor(() => doorway.held === 1, BUSY_PC_MS, 'the doorway to hold the request');
    await sleep(400);
    assert.equal(doorway.state, 'down');
    assert.equal(doorway.held, 1, 'the request is being held, not refused');
    const gateway = await fakeGateway(upstreamPort);
    try {
      const response = await pending;
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { echoed: JSON.stringify({ hello: 'world' }), url: '/api/thing' });
      assert.equal(gateway.seen.length, 1, 'delivered exactly once');
      assert.ok(lines.some((line) => /unreachable/.test(line)) && lines.some((line) => /back after/.test(line)));
    } finally { await gateway.close(); }
  });
});

test('gives up after the hold window with the agent text, as a JSON-RPC error', async () => {
  await withDoorway({ holdMs: 500 }, async ({ origin }) => {
    const response = await post(`${origin}/mcp`, { jsonrpc: '2.0', id: 7, method: 'tools/call' });
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.id, 7);
    assert.match(body.error.message, /did not come back within [01]s\. Is the desktop app running\?/, 'NETWORK_DOORWAY_HOLD_MS_TEXT, filled in');
  });
});

test('never replays a POST the gateway received and then lost; a GET is retried', async () => {
  await withDoorway({}, async ({ origin, upstreamPort }) => {
    let drops = 1;
    const gateway = await fakeGateway(upstreamPort, {
      handle: (req, res) => {
        if (drops > 0) { drops--; req.socket.destroy(); return; }
        res.writeHead(200); res.end('ok');
      },
    });
    try {
      const lost = await post(`${origin}/mcp`, { jsonrpc: '2.0', id: 3, method: 'tools/call' });
      assert.equal(lost.status, 502);
      assert.match((await lost.json()).error.message, /may or may not have run\. Check the result before retrying/);
      assert.equal(gateway.seen.length, 1, 'the POST reached the gateway once and was not sent again');
      drops = 1;
      const read = await fetch(`${origin}/api/status-ish`);
      assert.equal(read.status, 200);
      assert.equal(gateway.seen.filter((entry) => entry.method === 'GET').length, 2, 'the GET was replayed');
    } finally { await gateway.close(); }
  });
});

test('after a restart, tool calls wait for machines to reconnect (v3 /api/status machines); the dashboard does not', async () => {
  await withDoorway({}, async ({ origin, upstreamPort }) => {
    let connecting = true;
    let looks = 0;
    const gateway = await fakeGateway(upstreamPort, { status: () => { looks++; return { machines: [{ name: 'win', state: connecting ? 'connecting' : 'connected' }] }; } });
    try {
      assert.equal((await fetch(`${origin}/api/anything`)).status, 200, 'the first answer marks the gateway up');
      const call = post(`${origin}/mcp`, { jsonrpc: '2.0', id: 1, method: 'tools/call' });
      assert.equal((await fetch(`${origin}/api/other`)).status, 200, 'non-MCP requests are not gated');
      await waitFor(() => looks > 1, BUSY_PC_MS, 'the doorway to look again whether the machine is back');
      await sleep(300);
      assert.equal(gateway.seen.filter((entry) => entry.url === '/mcp').length, 0, 'the tool call waits while a machine is connecting');
      connecting = false;
      assert.equal((await call).status, 200);
    } finally { await gateway.close(); }
  });
});

test('a call held through a restart waits for the machine it names: a paired one whose app is not back yet, and no other call for it', async () => {
  await withDoorway({}, async ({ doorway, origin, upstreamPort }) => {
    const call = (/** @type {number} */ id, /** @type {*} */ args) => post(`${origin}/mcp`, { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'execute_luau', arguments: args } });
    // Held while the gateway is down; nothing else tells the doorway it is back.
    const forAgent = call(1, { target_studio_id: 'agent:1f' });
    await waitFor(() => doorway.held === 1, 15000, 'the doorway to hold the call');
    let back = false;
    const gateway = await fakeGateway(upstreamPort, { status: () => ({ machines: [{ name: 'win', state: 'connected' }, { name: 'agent', ...(back ? { state: 'connected' } : { state: 'down', awaited: true }) }] }) });
    try {
      assert.equal((await call(2, { target_studio_id: 'win:2a' })).status, 200, 'a call for a machine that is there goes on');
      assert.equal((await call(3, { code: 'x' })).status, 200, 'and so does one that names none');
      const ids = () => gateway.seen.map((entry) => JSON.parse(entry.body).id);
      await sleep(300);
      assert.deepEqual(ids(), [2, 3], 'the held call still waits for its machine');
      back = true;
      assert.equal((await forAgent).status, 200);
      assert.deepEqual(ids(), [2, 3, 1]);
    } finally { await gateway.close(); }
  });
});

test('a machine that stays away holds a call for it only as long as warmMs', async () => {
  // Far apart, so a busy PC's slow answer is never taken for a wait; and a call that waits reads the machines each time round.
  const warmMs = 10_000;
  await withDoorway({ warmMs }, async ({ origin, upstreamPort }) => {
    let looks = 0;
    const gateway = await fakeGateway(upstreamPort, { status: () => { looks++; return { machines: [{ name: 'agent', state: 'down', awaited: true }] }; } });
    try {
      const started = Date.now();
      assert.equal((await post(`${origin}/mcp`, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'open_place', arguments: { machine: 'agent' } } })).status, 200);
      assert.ok(Date.now() - started >= warmMs - 50, 'it waited');
      assert.ok(looks > 1, 'looking whether the machine is back');
      looks = 0;
      const second = Date.now();
      assert.equal((await post(`${origin}/mcp`, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'open_place', arguments: { machine: 'agent' } } })).status, 200);
      assert.equal(looks, 0, 'after that nothing waits');
      assert.ok(Date.now() - second < warmMs / 2, 'and it is answered at once');
    } finally { await gateway.close(); }
  });
});

test('a request whose agent gave up while held is never delivered', async () => {
  // No timing guesses: abort only once the doorway is holding the request, and bring the gateway up only once
  // the doorway has seen the agent hang up and let the request go (held back to 0).
  await withDoorway({}, async ({ doorway, origin, upstreamPort }) => {
    const controller = new AbortController();
    const aborted = fetch(`${origin}/api/upload`, { method: 'POST', body: 'x', signal: controller.signal }).catch(() => null);
    await waitFor(() => doorway.held === 1, 15000, 'the doorway to hold the request');
    controller.abort();
    await aborted;
    await waitFor(() => doorway.held === 0, 15000, 'the doorway to drop the abandoned request');
    const gateway = await fakeGateway(upstreamPort);
    try {
      // A request sent after it goes through; had the abandoned one still been queued, it would show up too.
      assert.equal((await fetch(`${origin}/api/after`, { method: 'POST', body: 'y' })).status, 200);
      assert.deepEqual(gateway.seen.map((entry) => entry.url), ['/api/after'], 'only the later request reached the gateway');
    } finally { await gateway.close(); }
  });
});

test('a held call whose client says it gave up (notifications/cancelled, its connection still open) never runs; another session\'s call with the same id does', async () => {
  await withDoorway({}, async ({ doorway, origin, upstreamPort }) => {
    const call = (/** @type {string} */ session) => post(`${origin}/mcp`, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'run_playtest', arguments: { who: session } } }, { 'mcp-session-id': session });
    const givenUp = call('a').then(() => 'answered', () => 'dropped');
    const other = call('b');
    await waitFor(() => doorway.held === 2, BUSY_PC_MS, 'both calls held');
    const told = await post(`${origin}/mcp`, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 5 } }, { 'mcp-session-id': 'a' });
    assert.equal(told.status, 202);
    assert.equal(await givenUp, 'dropped');
    const gateway = await fakeGateway(upstreamPort);
    try {
      assert.equal((await other).status, 200);
      assert.deepEqual(gateway.seen.map((r) => JSON.parse(r.body).params.arguments.who), ['b'], 'only the call somebody still waits for');
    } finally { await gateway.close(); }
  });
});

test('reports itself, and only stops for the token', async () => {
  await withDoorway({}, async ({ doorway, origin }) => {
    const health = await (await fetch(`${origin}/__doorway`)).json();
    assert.equal(health.doorway, true);
    assert.equal(health.version, 'test');
    assert.equal(health.pid, process.pid);
    assert.equal((await fetch(`${origin}/__doorway/stop`, { method: 'POST' })).status, 401);
    assert.equal((await fetch(`${origin}/__doorway/stop`, { method: 'POST', headers: { 'x-doorway-token': 'wrong' } })).status, 401);
    assert.equal(doorway.state, 'unknown', 'still running');
  });
});

// ------------------------------------------------------------ ports and config

test('ports: beside v2 the dev ports, each with its upstream one above; never the live ports while built beside v2', () => {
  const p = doorwayPorts(4747);
  assert.equal(p.public, besidePort(NETWORK_V3_DEV_PORT) ?? 4747);
  assert.equal(p.gateway, p.public + 1);
  assert.equal(p.relay, besidePort(TRANSFER_RELAY_V3_DEV_PORT) ?? TRANSFER_RELAY_PORT);
  assert.equal(p.relayUpstream, p.relay + 1);
  if (besideByDefault()) for (const port of Object.values(p)) assert.ok(!LIVE_PORTS.has(port), `${port} is a live v2 port`);
  const c = doorwayConfig(p);
  assert.deepEqual(c.routes.map((r) => [r.name, r.listenPort, r.upstreamPort, Boolean(r.gated)]), [['gateway', p.public, p.gateway, true], ['relay', p.relay, p.relayUpstream, false]]);
  assert.equal(c.holdMs, NETWORK_DOORWAY_HOLD_MS);
  assert.equal(c.warmMs, NETWORK_DOORWAY_WARM_MS);
  assert.equal(c.retryMs, NETWORK_DOORWAY_RETRY_MS);
  assert.equal(c.texts.hold, NETWORK_DOORWAY_HOLD_MS_TEXT);
});

test('findNode: the env variable first, then PATH; null when there is none', () => {
  const files = new Set(['/opt/x/node', '/usr/bin/node']);
  assert.equal(findNode({ env: { [NODE_ENV_VAR]: '/opt/x/node', PATH: '/usr/bin' }, platform: 'linux', isFile: (f) => files.has(f.replace(/\\/g, '/')) }), '/opt/x/node');
  assert.equal(findNode({ env: { PATH: '/nowhere:/usr/bin' }, platform: 'linux', isFile: (f) => files.has(f.replace(/\\/g, '/')) })?.replace(/\\/g, '/'), '/usr/bin/node');
  assert.equal(findNode({ env: { PATH: '' }, platform: 'linux', isFile: () => false }), null);
});

// ------------------------------------------------------------ the app's control (fake spawn)

/**
 * A spawn that "starts" the doorway in this process: reads the config the
 * control wrote and listens with it (test timings), as plain node would.
 */
function inProcessSpawn() {
  const started = [];
  const spawn = (command, args, options) => {
    const config = JSON.parse(fs.readFileSync(args[args.indexOf('--config') + 1], 'utf8'));
    const record = { command, args, options, config, doorway: null };
    record.doorway = createDoorway({ ...config, ...FAST, log: () => {}, onStopped: () => {} });
    started.push(record);
    void record.doorway.listen();
    return { pid: 4242, on() {}, unref() {} };
  };
  return { spawn, started };
}

async function testPorts() {
  return { public: await reservePort(), gateway: await reservePort(), relay: await reservePort(), relayUpstream: await reservePort() };
}

const TIMING = { healthTimeoutMs: BUSY_PC_MS / 4, startWaitMs: BUSY_PC_MS, stopWaitMs: BUSY_PC_MS, pollMs: 25 };
/** Ports nothing listens on: the control is given fakes for every request. */
const FAKE_PORTS = { public: 1, gateway: 2, relay: 3, relayUpstream: 4 };

test('control: starts a doorway from a copy in the data folder on plain node, with a clean env, a log file and a stop token', async () => {
  const dataDir = tmpDir();
  const ports = await testPorts();
  const { spawn, started } = inProcessSpawn();
  const lines = [];
  const control = createDoorwayControl({ dataDir, ports, spawn, findNode: () => '/fake/node', log: (l) => lines.push(l), timing: TIMING, env: { PATH: 'x', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--inspect' } });
  try {
    assert.equal(await control.ensure(), true);
    assert.equal(started.length, 1);
    const [s] = started;
    assert.equal(s.command, '/fake/node');
    assert.equal(s.args[0], path.join(dataDir, 'doorway', 'doorway.mjs'), 'runs the copy, not the package');
    assert.deepEqual(fs.readFileSync(s.args[0]), fs.readFileSync(DOORWAY_SOURCE));
    assert.equal(s.options.detached, true);
    assert.equal(s.options.windowsHide, true);
    assert.equal(s.options.env.ELECTRON_RUN_AS_NODE, undefined);
    assert.equal(s.options.env.NODE_OPTIONS, undefined);
    assert.equal(s.options.env.PATH, 'x');
    assert.match(s.config.token, /^[0-9a-f]{48}$/);
    assert.equal(s.config.routes[0].listenPort, ports.public);
    assert.ok(fs.existsSync(path.join(dataDir, 'logs', 'doorway.log')));
    assert.ok(lines.some((l) => /Doorway \w+ started with \/fake\/node/.test(l)));
    assert.ok(!lines.join('\n').includes(s.config.token), 'the token is never logged');

    // Already running with this version and these ports: nothing new starts.
    assert.equal(await control.ensure(), true);
    assert.equal(started.length, 1);
    assert.equal((await control.health()).pid, process.pid);

    // Quit: the token stops it.
    assert.equal(await control.stop(), true);
    assert.equal(await control.health(), null);
  } finally {
    for (const s of started) await s.doorway.stop('test over');
  }
});

test("control: another gateway's doorway on the public ports is never moved without its token, and the app says so", async () => {
  const ports = await testPorts();
  // Another doorway holds the public port and answers only its own token.
  const other = createDoorway({ routes: [{ name: 'gateway', listenPort: ports.public, upstreamPort: ports.gateway, gated: true }], token: 'other-token', version: 'other-doorway', log: () => {}, ...FAST, onStopped: () => {} });
  await other.listen();
  const { spawn, started } = inProcessSpawn();
  const lines = [];
  try {
    const blind = createDoorwayControl({ dataDir: tmpDir(), ports, spawn, findNode: () => '/fake/node', log: (l) => lines.push(l), timing: TIMING });
    assert.equal(await blind.ensure(), false);
    assert.ok(lines.some((l) => /would not stop/.test(l)));
    assert.equal((await blind.health())?.version, 'other-doorway', 'a wrong or missing token changes nothing');
    assert.equal(started.length, 0);
  } finally {
    await other.stop('test over');
    for (const s of started) await s.doorway.stop('test over');
  }
});

test('control: a gateway already on the public port (no doorway) is used directly; nothing starts', async () => {
  const ports = await testPorts();
  const gateway = await fakeGateway(ports.public);
  const { spawn, started } = inProcessSpawn();
  const lines = [];
  try {
    const control = createDoorwayControl({ dataDir: tmpDir(), ports, spawn, findNode: () => '/fake/node', log: (l) => lines.push(l), timing: TIMING });
    assert.equal(await control.ensure(), false);
    assert.equal(started.length, 0);
    assert.ok(lines.some((l) => /held by a gateway without a doorway/.test(l)));
  } finally { await gateway.close(); }
});

test('control: no node, no doorway (and it says how to fix it); turned off, nothing is tried', async () => {
  const ports = await testPorts();
  const { spawn, started } = inProcessSpawn();
  const lines = [];
  const control = createDoorwayControl({ dataDir: tmpDir(), ports, spawn, findNode: () => null, log: (l) => lines.push(l), timing: TIMING });
  assert.equal(await control.ensure(), false);
  assert.match(lines.at(-1), new RegExp(`Install Node or set ${NODE_ENV_VAR}`));
  const off = createDoorwayControl({ dataDir: tmpDir(), ports, spawn, findNode: () => '/fake/node', enabled: false, timing: TIMING });
  assert.equal(await off.ensure(), false);
  assert.equal(started.length, 0);
});

test('control: a doorway that never answers and is gone leaves the app without one, and the old state file is put back', async () => {
  const dataDir = tmpDir();
  const ports = await testPorts();
  const lines = [];
  const control = createDoorwayControl({ dataDir, ports, spawn: () => ({ pid: 4242, on() {}, unref() {} }), findNode: () => '/fake/node', timing: { ...TIMING, startWaitMs: 200 }, isAlive: () => false, log: (l) => lines.push(l) });
  fs.mkdirSync(path.join(dataDir, 'doorway'), { recursive: true });
  fs.writeFileSync(control.statePath, '{"token":"old"}');
  assert.equal(await control.ensure(), false);
  assert.equal(fs.readFileSync(control.statePath, 'utf8'), '{"token":"old"}');
  assert.ok(lines.some((l) => /^Doorway did not start/.test(l)));
});

test('control: a doorway still starting after the wait keeps its own token in doorway.json, so the next stop works (2026-12-08 14:10Z outage)', async () => {
  const dataDir = tmpDir();
  const ports = await testPorts();
  const lines = [];
  const control = createDoorwayControl({ dataDir, ports, spawn: () => ({ pid: 4242, on() {}, unref() {} }), findNode: () => '/fake/node', timing: { ...TIMING, startWaitMs: 200 }, isAlive: (pid) => pid === 4242, log: (l) => lines.push(l) });
  fs.mkdirSync(path.join(dataDir, 'doorway'), { recursive: true });
  fs.writeFileSync(control.statePath, '{"token":"old"}');
  assert.equal(await control.ensure(), false, 'not answering yet: the app runs without it for now');
  const token = JSON.parse(fs.readFileSync(control.statePath, 'utf8')).token;
  assert.notEqual(token, 'old', 'the late doorway answers only this token');
  assert.match(token, /^[0-9a-f]+$/);
  assert.ok(lines.some((l) => /pid 4242\) has not answered within 0 s; it is still running, so doorway.json keeps its token/.test(l)), lines.join('\n'));
});

test('control: at the app\'s start a doorway too slow to come up is stopped before the gateway takes the public port; the watchdog leaves one to come up', async () => {
  const dataDir = tmpDir();
  const ports = await testPorts();
  const lines = [];
  let running = true;
  /** @type {number[]} */
  const killed = [];
  const control = createDoorwayControl({
    dataDir, ports, spawn: () => ({ pid: 4242, on() {}, unref() {} }), findNode: () => '/fake/node', timing: { ...TIMING, startWaitMs: 200 }, isAlive: () => running, log: (l) => lines.push(l),
    processName: async () => 'node.exe', kill: (pid) => { killed.push(pid); running = false; },
  });
  assert.equal(await control.ensure(), false);
  assert.deepEqual(killed, [], 'behind a running gateway it may still come up');
  assert.equal(await control.ensure({ atStart: true }), false);
  assert.deepEqual(killed, [4242]);
  assert.ok(lines.some((l) => /^Stopped doorway pid 4242/.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => /^Doorway did not start/.test(l)));
});

test('control: a refused stop is logged with its reason, and the old doorway stays', async () => {
  const lines = [];
  const asked = [];
  const fetch = async (url, init = {}) => {
    asked.push(`${init.method ?? 'GET'} ${new URL(url).pathname}`);
    if (url.endsWith('/__doorway/stop')) return { ok: false, status: 401, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ doorway: true, version: 'older', pid: 7436, routes: [] }) };
  };
  const dataDir = tmpDir();
  const control = createDoorwayControl({ dataDir, ports: FAKE_PORTS, spawn: () => { throw new Error('must not start a second doorway'); }, fetch, findNode: () => '/fake/node', timing: TIMING, log: (l) => lines.push(l) });
  fs.mkdirSync(path.join(dataDir, 'doorway'), { recursive: true });
  fs.writeFileSync(control.statePath, '{"token":"stale"}');
  assert.equal(await control.ensure(), false);
  assert.ok(asked.includes('POST /__doorway/stop'));
  assert.ok(lines.some((l) => /^The doorway refused to stop \(HTTP 401\): the token in .*doorway\.json is not the running doorway's\.$/.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => /The old doorway would not stop/.test(l)));

  const none = [];
  const noToken = createDoorwayControl({ dataDir: tmpDir(), ports: FAKE_PORTS, spawn: () => ({}), fetch, findNode: () => '/fake/node', timing: TIMING, log: (l) => none.push(l) });
  assert.equal(await noToken.stop(), false);
  assert.ok(none.some((l) => /holds no token/.test(l)));
});

// ------------------------------------------------------------ the v3 gateway behind it

test('a v3 gateway restart behind the doorway: agents on the public port are held across it', { timeout: SEVERAL_WAITS_MS }, async () => {
  const ports = await testPorts();
  for (const port of Object.values(ports)) assert.ok(!LIVE_PORTS.has(port));
  const doorway = createDoorway({ ...doorwayConfig(ports), ...FAST, token: 't', version: 'test', log: () => {} });
  await doorway.listen();
  const dataDir = tmpDir();
  const start = () => createGateway({ machines: [mockMachine('alpha')], dataDir, port: ports.gateway, deps: testDeps({ features: { transfer: { relayPort: undefined, relayListenPort: ports.relayUpstream } } }) });
  let gw = await start();
  const client = mcpClient({ name: 'doorway-restart-test', version: '1.0.0' });
  try {
    await waitFor(() => gw.backends.get('alpha')?.state === 'connected', 20_000, 'alpha');
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${ports.public}/mcp`)));
    const list = async () => JSON.stringify(await client.callTool({ name: 'list_roblox_studios', arguments: { intent: 'test' } }));
    assert.match(await list(), /alpha/);

    // The gateway goes away (an update or a restart): a call made now is held.
    await gw.close();
    const duringGap = list();
    await waitFor(() => doorway.held >= 1, BUSY_PC_MS, 'the doorway to hold the call');
    await sleep(300);
    assert.ok(doorway.held >= 1, 'the call is held by the doorway, not refused');

    gw = await start();
    assert.match(await duringGap, /alpha/, 'delivered to the new gateway');
    assert.match(await list(), /alpha/);
  } finally {
    await client.close().catch(() => {});
    await gw.close().catch(() => {});
    await doorway.stop('test over');
  }
});

test("NETWORK_LOCAL_PORTS_GONE_CODES: noFreePorts names a check that could not open a connection, and clears on the next answer", async () => {
  let fail = null;
  const fetch = async () => { if (fail) throw Object.assign(new TypeError("fetch failed"), { cause: { code: fail } }); return { ok: true, json: async () => ({ doorway: true, pid: 9 }) }; };
  const control = createDoorwayControl({ dataDir: tmpDir(), ports: FAKE_PORTS, spawn: () => ({ pid: 1, on() {}, unref() {} }), fetch, findNode: () => "/fake/node", timing: TIMING });
  assert.equal(control.noFreePorts(), null);
  fail = "ENOBUFS";
  assert.equal(await control.health(), null);
  assert.equal(control.noFreePorts(), "ENOBUFS");
  fail = "ECONNREFUSED";
  await control.health();
  assert.equal(control.noFreePorts(), null, "a refused connection reached the port: the doorway is down, not the PC");
  fail = null;
  assert.equal((await control.health())?.pid, 9);
  assert.equal(control.noFreePorts(), null);
});

test("NETWORK_DOORWAY_WATCHDOG_STOPS_SILENT: stopSilent stops a node process and waits for it to exit; anything else is left alone", async () => {
  const killed = [];
  const alive = new Set([41, 42]);
  const lines = [];
  const control = createDoorwayControl({
    dataDir: tmpDir(), ports: FAKE_PORTS, spawn: () => ({ pid: 1, on() {}, unref() {} }), findNode: () => "/fake/node", timing: TIMING, log: (l) => lines.push(l),
    processName: async (pid) => (pid === 41 ? "node.exe" : pid === 42 ? "chrome.exe" : null),
    kill: (pid) => { killed.push(pid); alive.delete(pid); },
    isAlive: (pid) => alive.has(pid),
  });
  assert.equal(await control.stopSilent(41), true);
  assert.equal(await control.stopSilent(42), false);
  assert.equal(await control.stopSilent(43), false);
  assert.deepEqual(killed, [41]);
  assert.ok(lines.some((l) => /pid 42 is 'chrome.exe', not node; left alone/.test(l)));
});

// ------------------------------------------------------------ calls held for an update (APP_UPDATE_QUEUES_HELD_CALLS)

test('UPDATE_HOLD and DRAINING_HEADER match src/constants/network.js, and the app writes the update hold into the config', () => {
  assert.equal(UPDATE_HOLD, NETWORK_DRAINING_UPDATE);
  assert.equal(DRAINING_HEADER, NETWORK_DRAINING_HEADER);
  const config = doorwayConfig(doorwayPorts(NETWORK_V3_DEV_PORT));
  assert.equal(config.updateRetryMs, NETWORK_DOORWAY_UPDATE_RETRY_MS);
  assert.equal(config.streamKeepAliveMs, NETWORK_MCP_KEEPALIVE_MS);
  assert.equal(config.texts.updateHold, NETWORK_DOORWAY_UPDATE_HOLD_TEXT);
});

const CALL = { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'run_playtest', arguments: { intent: 'x' } } };

test('a call the gateway holds for an update is held past holdMs while the gateway says so, then delivered once; a JSON answer goes out as JSON', { timeout: SEVERAL_WAITS_MS }, async () => {
  let holding = true;
  await withDoorway({ holdMs: 300 }, async ({ origin, upstreamPort, lines, doorway }) => {
    const gw = await fakeGateway(upstreamPort, {
      handle: (req, res, body) => {
        if (holding) { res.writeHead(503, { 'content-type': 'application/json', [DRAINING_HEADER]: UPDATE_HOLD }); res.end('{}'); return; }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(body).id, result: { content: [{ type: 'text', text: 'ran' }] } }));
      },
    });
    try {
      const answer = post(`${origin}/mcp`, CALL, { accept: 'application/json' });
      await waitFor(() => doorway.held === 1, BUSY_PC_MS, 'the doorway to hold the call');
      await sleep(1000);
      assert.equal(doorway.held, 1, 'held three times longer than holdMs, without a stream: the client took none');
      assert.notEqual(doorway.state, 'down', 'a gateway that answers is not marked down');
      holding = false;
      const res = await answer;
      assert.equal(res.status, 200);
      assert.equal((await res.json()).result.content[0].text, 'ran');
      assert.equal(gw.seen.filter((r) => r.url === '/mcp').length > 2, true, 'asked again every updateRetryMs');
      assert.ok(lines.some((l) => /holding run_playtest for the gateway's update/.test(l)));
      assert.ok(lines.some((l) => /delivered run_playtest, held \d+s/.test(l)));
    } finally { await gw.close(); }
  });
});

test('a held call whose client takes a stream gets one at once that keeps talking, then the answer on it; the unreachable deadline starts at the last update answer', { timeout: SEVERAL_WAITS_MS }, async () => {
  let phase = 'update';
  /** @type {() => void} */
  let portClosed = () => {};
  const closedPort = new Promise((done) => { portClosed = () => done(undefined); });
  await withDoorway({}, async ({ origin, upstreamPort }) => {
    let gw = await fakeGateway(upstreamPort, {
      // As server.js: held for the update, then (closing) the draining '1' on what still arrives, then the port closes.
      // The port closes once that draining answer is out, while the doorway waits retryMs before its next try: closed
      // at any other moment, a try already connected but not yet taken is reset, which the doorway rightly reports as
      // a call that may have run (2026-12-13: this test failed about one run in three that way).
      handle: (_req, res) => {
        const closing = phase === 'closing';
        res.writeHead(503, { 'content-type': 'application/json', [DRAINING_HEADER]: closing ? '1' : UPDATE_HOLD });
        if (closing) { phase = 'closed'; res.once('finish', () => gw.server.close(() => portClosed())); }
        res.end('{}');
      },
    });
    const body = { ...CALL, params: { ...CALL.params, _meta: { progressToken: 'p1' } } };
    const res = await post(`${origin}/mcp`, body, { accept: 'application/json, text/event-stream' });
    assert.equal(res.status, 200, 'the stream opens while the call is held');
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const readUntil = async (re) => { while (!re.test(text)) { const { value, done } = await reader.read(); if (done) break; text += decoder.decode(value); } };
    await readUntil(/notifications\/progress/);
    assert.match(text, /"progressToken":"p1"/);
    assert.match(text, /run_playtest is held until the gateway update is done/);
    // The update goes: the old gateway drains and stops, a new one comes up a moment later and runs the call.
    phase = 'closing';
    await closedPort;
    phase = 'restart';
    await sleep(500);
    gw = await fakeGateway(upstreamPort, {
      handle: (_req, out, raw) => {
        out.writeHead(200, { 'content-type': 'text/event-stream' });
        out.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(raw).id, result: { content: [{ type: 'text', text: 'ran on the new gateway' }] } })}\n\n`);
      },
    });
    try {
      await readUntil(/ran on the new gateway/);
      assert.match(text, /"id":7,"result"/);
      assert.equal(phase, 'restart');
    } finally { await gw.close(); }
  });
});

test('a held call whose gateway never comes back ends with the hold text as an event on its stream', { timeout: SEVERAL_WAITS_MS }, async () => {
  let closing = false;
  /** @type {() => void} */
  let portClosed = () => {};
  const closedPort = new Promise((done) => { portClosed = () => done(undefined); });
  await withDoorway({ holdMs: 400 }, async ({ origin, upstreamPort }) => {
    const gw = await fakeGateway(upstreamPort, {
      // The port closes right after an answer, while the doorway waits updateRetryMs before its next ask: closed at any
      // other moment, an ask already connected but not yet taken is reset, and the doorway rightly says that call may
      // have run instead (2026-12-29: this test failed about one run in twenty that way).
      handle: (_req, res) => {
        res.writeHead(503, { [DRAINING_HEADER]: UPDATE_HOLD });
        if (closing) { closing = false; res.once('finish', () => gw.server.close(() => portClosed())); }
        res.end();
      },
    });
    const res = await post(`${origin}/mcp`, CALL, { accept: 'application/json, text/event-stream' });
    await sleep(200);
    closing = true;
    await closedPort;
    const text = await res.text();
    assert.match(text, /event: message\ndata: \{"jsonrpc":"2.0","id":7,"error"/);
    assert.match(text, /did not come back within/);
  });
});

test('APP_UPDATE_QUEUES_HELD_CALLS end to end: a playtest call during a pending update waits in the doorway and runs on the next gateway', { timeout: SEVERAL_WAITS_MS }, async () => {
  const ports = await testPorts();
  for (const port of Object.values(ports)) assert.ok(!LIVE_PORTS.has(port));
  // The gateway closes right after the doorway's first ask is answered, and the next ask comes updateRetryMs later, so
  // no ask is ever on its way while the gateway closes (one cut mid-request is never replayed: NEVER_REPLAY_CHANGES).
  let heldNow = () => {};
  /** @type {string[]} */
  const lines = [];
  const firstHold = new Promise((resolve) => { heldNow = resolve; });
  const doorway = createDoorway({
    ...doorwayConfig(ports), ...FAST, updateRetryMs: 10_000, token: 't', version: 'test',
    log: (line) => { lines.push(line); if (/^holding run_playtest/.test(line)) heldNow(); },
  });
  await doorway.listen();
  const dataDir = tmpDir();
  const start = () => createGateway({ machines: [mockMachine('alpha')], dataDir, port: ports.gateway, deps: testDeps({ features: { transfer: { relayPort: undefined, relayListenPort: ports.relayUpstream } } }) });
  let gw = await start();
  const client = mcpClient({ name: 'update-hold-test', version: '1.0.0' });
  try {
    await waitFor(() => gw.backends.get('alpha')?.state === 'connected', 20_000, 'alpha');
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${ports.public}/mcp`)));
    gw.router.holdForUpdate('npm run update');
    // Other calls go on while the update waits.
    assert.match(JSON.stringify(await client.callTool({ name: 'list_roblox_studios', arguments: { intent: 'test' } })), /alpha/);
    const during = client.callTool({ name: 'run_playtest', arguments: { intent: 'Queue during an update' } });
    await firstHold;
    assert.equal(doorway.held, 1, 'the playtest call is held, not refused');
    await gw.close();
    gw = await start();
    const out = JSON.stringify(await during);
    assert.doesNotMatch(out, /The gateway is updating/, 'it ran on the new gateway');
    assert.equal(lines.filter((l) => /^delivered run_playtest, held \d+s for the gateway's update/.test(l)).length, 1, 'delivered, once');
  } finally {
    await client.close().catch(() => {});
    await gw.close().catch(() => {});
    await doorway.stop('test over');
  }
});
