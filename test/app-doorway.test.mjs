// The doorway (app/doorway.js), which holds agents' calls while the gateway restarts; the app's control of it
// (app/doorwayControl.js); its health check in a worker thread (app/doorwayProbe.js); and its watchdog
// (app/doorwayWatchdog.js). On random loopback ports only, never 4747/4748/4750/4751. The "process" a test starts is
// the doorway module in this process, through a fake spawn.
import './temp.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createDoorway } from '../app/doorway.js';
import { createDoorwayControl, doorwayConfig, DOORWAY_SOURCE } from '../app/doorwayControl.js';
import { createWorkerProbe } from '../app/doorwayProbe.js';
import { createDoorwayWatchdog } from '../app/doorwayWatchdog.js';
import { NETWORK_DOORWAY_HOLD_MS_TEXT, NETWORK_DOORWAY_NEVER_REPLAY_CHANGES_TEXT, NETWORK_DOORWAY_UPDATE_HOLD_TEXT, NETWORK_DOORWAY_WATCHDOG_SILENT_CHECKS } from '../src/constants/network.js';
import { createGateway } from './closing.mjs';
import { BUSY_PC_MS, mcpClient, mockMachine, testDeps, tmpDir, waitFor } from './helpers.mjs';

const LIVE_PORTS = new Set([4747, 4748, 4750, 4751, 4760, 34871]);

const reservePort = () => new Promise((resolve, reject) => {
  const socket = net.createServer();
  socket.once('error', reject);
  socket.listen(0, '127.0.0.1', () => {
    const { port } = /** @type {net.AddressInfo} */ (socket.address());
    socket.close((error) => (error ? reject(error) : resolve(port)));
  });
});

/** Test timings: what a test waits out is short; what only ends a wait that went wrong is long, for a busy PC. */
const FAST = {
  holdMs: 60_000, warmMs: 60_000, warmProbeTimeoutMs: 15_000, retryMs: 50, orphanExitMs: 0, orphanCheckMs: 1000, maxBodyBytes: 1024 * 1024,
  keepAliveMs: 1000, headersTimeoutMs: 15_000, updateRetryMs: 50, streamKeepAliveMs: 100,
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

test('after a restart a held call waits for the machine it names, and one that names none for those connecting; the dashboard waits for nothing', async () => {
  await withDoorway({}, async ({ doorway, origin, upstreamPort }) => {
    const call = (/** @type {number} */ id, /** @type {*} */ args) => post(`${origin}/mcp`, { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'execute_luau', arguments: args } });
    // Held while the gateway is down; nothing else tells the doorway it is back.
    const forAgent = call(1, { target_studio_id: 'agent:1f' });
    await waitFor(() => doorway.held === 1, undefined, 'the doorway to hold the call');
    let looks = 0;
    const win = { name: 'win', state: 'connecting' };
    let agent = /** @type {*} */ ({ name: 'agent', state: 'down', awaited: true }); // paired, its app not back yet
    const gateway = await fakeGateway(upstreamPort, { status: () => { looks++; return { machines: [win, agent] }; } });
    const ran = () => gateway.seen.filter((entry) => entry.url === '/mcp').map((entry) => JSON.parse(entry.body).id);
    // A call that waits reads the machines each time round: a few more looks, and it would have gone on by now.
    const lookedAgain = () => { const from = looks; return waitFor(() => looks >= from + 6, undefined, 'the doorway to look again'); };
    try {
      const others = [call(2, { target_studio_id: 'win:2a' }), call(3, { code: 'x' })];
      assert.equal((await fetch(`${origin}/api/other`)).status, 200, 'the dashboard is not held');
      await waitFor(() => doorway.held === 3, undefined, 'all three calls to be held');
      await lookedAgain();
      assert.deepEqual(ran(), [], 'no call runs while the machine it needs is connecting');
      win.state = 'connected';
      for (const other of others) assert.equal((await other).status, 200);
      await lookedAgain();
      assert.deepEqual(ran().sort(), [2, 3], 'the call for the other machine still waits');
      agent = { name: 'agent', state: 'connected' };
      assert.equal((await forAgent).status, 200);
      assert.equal(ran().at(-1), 1);
      assert.equal(ran().length, 3, 'each ran once');
    } finally { await gateway.close(); }
  });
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

const TIMING = { healthTimeoutMs: 15_000, startWaitMs: 60_000, stopWaitMs: 60_000, pollMs: 25 };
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

// ------------------------------------------------------------ the health check in a worker thread

// 2026-12-08: the app's main thread was busy about 2 s in every 3 for five minutes, every check timed out on it, and the
// watchdog killed and respawned a healthy doorway four times. The stand-in doorway runs in its own thread, so it
// answers while a test blocks the main one.
const PROBE_TIMEOUT_MS = 1000;

// A doorway stand-in in another thread: /__doorway answers (or, with silent, never does).
async function doorwayThread({ silent = false } = {}) {
  const w = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    const http = require('node:http');
    const server = http.createServer((req, res) => {
      if (workerData.silent) return;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ doorway: true, pid: 4242 }));
    });
    server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
  `, { eval: true, workerData: { silent } });
  const port = await new Promise((resolve) => w.once('message', resolve));
  return { port, stop: () => w.terminate() };
}

const probing = (port, extra = {}) => createDoorwayControl({
  dataDir: tmpDir(), ports: /** @type {*} */ ({ public: port }), spawn: /** @type {*} */ (() => { throw new Error('no spawn in this test'); }),
  timing: { healthTimeoutMs: PROBE_TIMEOUT_MS }, ...extra,
});

const block = (ms) => { const end = Date.now() + ms; while (Date.now() < end) { /* the app's main thread, busy */ } };

test('a check asked while the main thread is stalled still sees a healthy doorway', async (t) => {
  const door = await doorwayThread();
  const probe = createWorkerProbe();
  t.after(() => { probe.stop(); return door.stop(); });

  const pending = probing(door.port, { probe }).health();
  block(PROBE_TIMEOUT_MS * 1.5);
  assert.equal((await pending)?.pid, 4242, 'the worker got the answer in time while this thread was busy');
});

test('a doorway that really does not answer is still a miss, and so is a closed port', async (t) => {
  const silent = await doorwayThread({ silent: true });
  const probe = createWorkerProbe();
  t.after(() => { probe.stop(); return silent.stop(); });
  const c = probing(silent.port, { probe, timing: { healthTimeoutMs: 200 } });
  assert.equal(await c.health(), null);
  assert.equal(c.noFreePorts(), null, 'a timeout is not "no free ports"');

  const closed = await doorwayThread();
  const port = closed.port;
  await closed.stop();
  assert.equal(await probing(port, { probe }).health(), null);
});

// ------------------------------------------------------------ the watchdog (fakes only)

// A doorway stand-in: health() answers while `up`, isAlive() reports `alive`
// for its pid, respawn() runs `onRespawn` (default: comes back as a new pid).
function harness(overrides = {}) {
  const world = { up: true, alive: true, pid: 100, respawns: 0, clock: 0, logs: [], changes: [] };
  world.onRespawn = overrides.onRespawn || (async () => { world.pid += 1; world.up = true; world.alive = true; return true; });
  const watch = createDoorwayWatchdog({
    pid: world.pid,
    health: async () => (world.up ? { doorway: true, pid: world.pid } : null),
    isAlive: (pid) => world.alive && pid === world.pid,
    respawn: async () => { world.respawns++; return world.onRespawn(); },
    log: (line) => world.logs.push(line),
    onChange: (snapshot) => world.changes.push(snapshot.state),
    now: () => world.clock,
    backoffMs: [5000, 15000],
    ...overrides.options,
  });
  return { world, watch };
}

test("a dead doorway is respawned on the first check, and both are logged", async () => {
  const { world, watch } = harness();
  world.up = false; world.alive = false;
  const result = await watch.check();
  assert.equal(world.respawns, 1);
  assert.equal(result.state, "up");
  assert.equal(result.pid, 101);
  assert.equal(result.deaths, 1);
  assert.equal(result.respawns, 1);
  assert.deepEqual(world.changes, ["down", "respawning", "up"]);
  assert.match(world.logs[0], /Doorway died \(pid 100 has exited\)/);
  assert.match(world.logs[1], /Doorway respawned in \d+ ms \(pid 101\)/);
});

test("overlapping checks share one respawn", async () => {
  let release;
  const { world, watch } = harness({ onRespawn: () => new Promise((resolve) => { release = () => { world.pid = 200; world.up = true; world.alive = true; resolve(true); }; }) });
  world.up = false; world.alive = false;
  const first = watch.check();
  const second = watch.check();
  assert.equal(first, second);
  await new Promise((resolve) => setImmediate(resolve));
  const third = watch.check();
  assert.equal(third, first);
  release();
  await Promise.all([first, second, third]);
  assert.equal(world.respawns, 1);
  assert.equal(watch.snapshot().pid, 200);
  // The next check after it finished is a fresh one, and finds it healthy.
  assert.equal((await watch.check()).state, "up");
  assert.equal(world.respawns, 1);
});

test("failed respawns back off, then recover", async () => {
  const { world, watch } = harness({ onRespawn: async () => false });
  world.up = false; world.alive = false;

  let result = await watch.check();
  assert.equal(result.state, "failed");
  assert.equal(result.failures, 1);
  assert.equal(result.nextAttemptAt, 5000);
  assert.equal(world.respawns, 1);
  assert.match(world.logs.at(-1), /respawn failed \(attempt 1\); trying again in 5 s/);

  // Within the backoff: no new attempt.
  world.clock = 4999;
  result = await watch.check();
  assert.equal(world.respawns, 1);
  assert.equal(result.state, "failed");

  world.clock = 5000;
  result = await watch.check();
  assert.equal(world.respawns, 2);
  assert.equal(result.failures, 2);
  assert.equal(result.nextAttemptAt, 20000, "second wait is 15 s");

  // The last backoff repeats.
  world.clock = 20000;
  result = await watch.check();
  assert.equal(result.nextAttemptAt, 35000);
  assert.equal(world.respawns, 3);

  // Now it works.
  world.onRespawn = async () => { world.pid = 300; world.up = true; world.alive = true; return true; };
  world.clock = 35000;
  result = await watch.check();
  assert.equal(result.state, "up");
  assert.equal(result.failures, 0);
  assert.equal(result.pid, 300);
  assert.equal(result.nextAttemptAt, null);
  assert.equal(world.changes.at(-1), "up");
});

// 2026-12-08 00:03Z: the hub ran out of ephemeral ports (Tcpip 4231); the check could not even connect, and a healthy
// doorway was taken for hung (NETWORK_LOCAL_PORTS_GONE_CODES).
test("a check that could not open a connection (no free ports) is not a miss: nothing is stopped or replaced, logged once", async () => {
  let code = null;
  const noPorts = [];
  const stopped = [];
  const { world, watch } = harness({ options: { noFreePorts: () => code, onNoPorts: (c) => noPorts.push(c), stopSilent: async (pid) => { stopped.push(pid); return true; } } });
  world.up = false; code = "ENOBUFS";
  for (let i = 0; i < 6; i++) assert.equal((await watch.check()).state, "up");
  assert.equal(world.respawns, 0);
  assert.deepEqual(stopped, []);
  assert.deepEqual(noPorts, ["ENOBUFS"]);
  assert.equal(world.logs.filter((l) => /no free network ports \(ENOBUFS\)/.test(l)).length, 1);
  assert.deepEqual(world.changes, [], "no alert");
  // Ports free up and it answers: a later stretch is logged again.
  world.up = true; code = null;
  await watch.check();
  world.up = false; code = "EADDRINUSE";
  await watch.check();
  assert.deepEqual(noPorts, ["ENOBUFS", "EADDRINUSE"]);
});

// 3.0.198: the new doorway hit EADDRINUSE because the silent one still held the port (NETWORK_DOORWAY_WATCHDOG_STOPS_SILENT).
test("a silent doorway still running is given a few checks, counted afresh once it answers, then stopped before a new one starts", async () => {
  const order = [];
  const { world, watch } = harness({
    onRespawn: async () => { order.push("respawn"); world.pid = 200; world.up = true; world.alive = true; return true; },
    options: { stopSilent: async (pid) => { order.push(`stop ${pid}`); world.alive = false; return true; } },
  });
  for (let i = 0; i < 2; i++) {
    world.up = false;
    for (let n = 1; n < NETWORK_DOORWAY_WATCHDOG_SILENT_CHECKS; n++) await watch.check();
    assert.deepEqual(order, [], "busy, or hung: not touched yet");
    if (i === 0) { world.up = true; await watch.check(); }
  }
  await watch.check();
  assert.deepEqual(order, ["stop 100", "respawn"]);
  assert.equal(watch.snapshot().pid, 200);
  assert.ok(world.logs.includes("Doorway respawned in 0 ms (pid 200)."));
});

// ------------------------------------------------------------ calls held for an update (APP_UPDATE_QUEUES_HELD_CALLS)

test('APP_UPDATE_QUEUES_HELD_CALLS end to end: a playtest call during a pending update waits in the doorway and runs on the next gateway', { timeout: 240_000 }, async () => {
  const ports = await testPorts();
  for (const port of Object.values(ports)) assert.ok(!LIVE_PORTS.has(port));
  // The gateway closes right after the doorway's first ask is answered, and the next ask comes updateRetryMs later, so
  // no ask is ever on its way while the gateway closes (one cut mid-request is never replayed: NEVER_REPLAY_CHANGES).
  let heldNow = () => {};
  const firstHold = new Promise((resolve) => { heldNow = resolve; });
  let delivered = 0;
  const doorway = createDoorway({
    ...doorwayConfig(ports), ...FAST, updateRetryMs: 5000, token: 't', version: 'test',
    log: (line) => { if (/^holding run_playtest/.test(line)) heldNow(); if (/^delivered run_playtest/.test(line)) delivered += 1; },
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
    assert.equal(delivered, 1, 'once');
  } finally {
    await client.close().catch(() => {});
    await gw.close().catch(() => {});
    await doorway.stop('test over');
  }
});
