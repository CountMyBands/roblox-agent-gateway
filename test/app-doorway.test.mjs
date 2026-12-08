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
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createDoorway } from '../app/doorway.js';
import { createDoorwayControl, doorwayConfig, doorwayPorts, findNode, DOORWAY_SOURCE, NODE_ENV_VAR } from '../app/doorwayControl.js';
import { createGateway } from '../src/core/gateway.js';
import {
  NETWORK_DOORWAY_HOLD_MS, NETWORK_DOORWAY_HOLD_MS_TEXT, NETWORK_DOORWAY_NEVER_REPLAY_CHANGES_TEXT, NETWORK_DOORWAY_RETRY_MS, NETWORK_DOORWAY_WARM_MS, NETWORK_V3_DEV_PORT,
} from '../src/constants/network.js';
import { TRANSFER_RELAY_PORT, TRANSFER_RELAY_V3_DEV_PORT } from '../src/constants/transfer.js';
import { mockMachine, sleep, testDeps, tmpDir, waitFor } from './helpers.mjs';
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

/** Test timings: every value the doorway needs, short. */
const FAST = {
  holdMs: 3000, warmMs: 1500, warmProbeTimeoutMs: 500, retryMs: 50, orphanExitMs: 0, orphanCheckMs: 1000, maxBodyBytes: 1024 * 1024,
  keepAliveMs: 1000, headersTimeoutMs: 5000, texts: { hold: NETWORK_DOORWAY_HOLD_MS_TEXT, neverReplay: NETWORK_DOORWAY_NEVER_REPLAY_CHANGES_TEXT },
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
    const gateway = await fakeGateway(upstreamPort, { status: () => ({ machines: [{ name: 'win', state: connecting ? 'connecting' : 'connected' }] }) });
    try {
      assert.equal((await fetch(`${origin}/api/anything`)).status, 200, 'the first answer marks the gateway up');
      const call = post(`${origin}/mcp`, { jsonrpc: '2.0', id: 1, method: 'tools/call' });
      assert.equal((await fetch(`${origin}/api/other`)).status, 200, 'non-MCP requests are not gated');
      await sleep(300);
      assert.equal(gateway.seen.filter((entry) => entry.url === '/mcp').length, 0, 'the tool call waits while a machine is connecting');
      connecting = false;
      assert.equal((await call).status, 200);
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

const TIMING = { healthTimeoutMs: 500, startWaitMs: 3000, stopWaitMs: 3000, pollMs: 25 };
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

test("control at the cut-over: v2's doorway on the public ports is stopped with v2's own token, then v3's starts (parity N4)", async () => {
  const dataDir = tmpDir();
  const v2Dir = tmpDir();
  const ports = await testPorts();
  // v2's doorway: outlives v2's app, holds the public port, answers only the token in v2's doorway.json.
  const v2 = createDoorway({ routes: [{ name: 'gateway', listenPort: ports.public, upstreamPort: ports.gateway, gated: true }], token: 'v2-token', version: 'v2-doorway', log: () => {}, ...FAST, onStopped: () => {} });
  await v2.listen();
  const v2State = path.join(v2Dir, 'doorway', 'doorway.json');
  fs.mkdirSync(path.dirname(v2State), { recursive: true });
  fs.writeFileSync(v2State, JSON.stringify({ routes: [], token: 'v2-token' }));
  const { spawn, started } = inProcessSpawn();
  const lines = [];
  try {
    // Without v2's token the old doorway can't be moved, and the app says so (the bug the probe found).
    const blind = createDoorwayControl({ dataDir: tmpDir(), ports, spawn, findNode: () => '/fake/node', log: (l) => lines.push(l), timing: TIMING });
    assert.equal(await blind.ensure(), false);
    assert.ok(lines.some((l) => /would not stop/.test(l)));
    assert.equal((await blind.health())?.version, 'v2-doorway', 'a wrong or missing token changes nothing');

    const control = createDoorwayControl({ dataDir, ports, spawn, findNode: () => '/fake/node', log: (l) => lines.push(l), timing: TIMING, otherStateFiles: [v2State, path.join(tmpDir(), 'missing.json')] });
    assert.equal(await control.ensure(), true);
    assert.equal(started.length, 1);
    assert.notEqual((await control.health())?.version, 'v2-doorway', "v3's doorway holds the port now");
    // Rollback direction: v3's own token stops v3's doorway (v2's app then starts its own).
    assert.equal(await control.stop(), true);
  } finally {
    await v2.stop('test over');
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

test('control: a doorway that never answers leaves the app without one, and the old state file is put back', async () => {
  const dataDir = tmpDir();
  const ports = await testPorts();
  const control = createDoorwayControl({ dataDir, ports, spawn: () => ({ pid: 1, on() {}, unref() {} }), findNode: () => '/fake/node', timing: { ...TIMING, startWaitMs: 200 } });
  fs.mkdirSync(path.join(dataDir, 'doorway'), { recursive: true });
  fs.writeFileSync(control.statePath, '{"token":"old"}');
  assert.equal(await control.ensure(), false);
  assert.equal(fs.readFileSync(control.statePath, 'utf8'), '{"token":"old"}');
});

// ------------------------------------------------------------ the v3 gateway behind it

test('a v3 gateway restart behind the doorway: agents on the public port are held across it', { timeout: 60_000 }, async () => {
  const ports = await testPorts();
  for (const port of Object.values(ports)) assert.ok(!LIVE_PORTS.has(port));
  const doorway = createDoorway({ ...doorwayConfig(ports), ...FAST, holdMs: 30_000, warmMs: 10_000, token: 't', version: 'test', log: () => {} });
  await doorway.listen();
  const dataDir = tmpDir();
  const start = () => createGateway({ machines: [mockMachine('alpha')], dataDir, port: ports.gateway, deps: testDeps({ features: { transfer: { relayPort: undefined, relayListenPort: ports.relayUpstream } } }) });
  let gw = await start();
  const client = new Client({ name: 'doorway-restart-test', version: '1.0.0' });
  try {
    await waitFor(() => gw.backends.get('alpha')?.state === 'connected', 20_000, 'alpha');
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${ports.public}/mcp`)));
    const list = async () => JSON.stringify(await client.callTool({ name: 'list_roblox_studios', arguments: { intent: 'test' } }));
    assert.match(await list(), /alpha/);

    // The gateway goes away (an update or a restart): a call made now is held.
    await gw.close();
    const duringGap = list();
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
