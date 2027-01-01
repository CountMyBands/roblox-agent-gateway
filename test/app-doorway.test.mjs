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
import { createDoorwayControl, doorwayConfig, findNode, DOORWAY_SOURCE } from '../app/doorwayControl.js';
import { NETWORK_DOORWAY_HOLD_MS_TEXT, NETWORK_DOORWAY_NEVER_REPLAY_CHANGES_TEXT, NETWORK_DOORWAY_UPDATE_HOLD_TEXT } from '../src/constants/network.js';
import { createGateway } from './closing.mjs';
import { mockMachine, testDeps, tmpDir, waitFor } from './helpers.mjs';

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
  keepAliveMs: 1000, headersTimeoutMs: 5000, updateRetryMs: 50, streamKeepAliveMs: 100,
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

const post = (url, body, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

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

// ------------------------------------------------------------ ports and config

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

// ------------------------------------------------------------ the v3 gateway behind it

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

test('APP_UPDATE_QUEUES_HELD_CALLS end to end: a playtest call during a pending update waits in the doorway and runs on the next gateway', { timeout: 60_000 }, async () => {
  const ports = await testPorts();
  for (const port of Object.values(ports)) assert.ok(!LIVE_PORTS.has(port));
  // The gateway closes right after the doorway's first ask is answered, and the next ask comes updateRetryMs later, so
  // no ask is ever on its way while the gateway closes (one cut mid-request is never replayed: NEVER_REPLAY_CHANGES).
  let heldNow = () => {};
  const firstHold = new Promise((resolve) => { heldNow = resolve; });
  const doorway = createDoorway({
    ...doorwayConfig(ports), ...FAST, holdMs: 30_000, warmMs: 10_000, updateRetryMs: 4000, token: 't', version: 'test',
    log: (line) => { if (/^holding run_playtest/.test(line)) heldNow(); },
  });
  await doorway.listen();
  const dataDir = tmpDir();
  const start = () => createGateway({ machines: [mockMachine('alpha')], dataDir, port: ports.gateway, deps: testDeps({ features: { transfer: { relayPort: undefined, relayListenPort: ports.relayUpstream } } }) });
  let gw = await start();
  const client = new Client({ name: 'update-hold-test', version: '1.0.0' });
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
  } finally {
    await client.close().catch(() => {});
    await gw.close().catch(() => {});
    await doorway.stop('test over');
  }
});
