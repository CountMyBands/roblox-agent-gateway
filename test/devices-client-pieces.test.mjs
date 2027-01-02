// The device app's side of the hub's requests (src/devices/client.js, review
// finding G15 #3): two StudioMCP opens can't leave two processes running, and
// place or capture pieces the hub gave up on don't stay in the app's memory.
// The hub is a fake socket handed to the real client (its connect option); the
// "StudioMCP" is a small script in a temp folder that only notes its pid.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME, DEVICES_LINK_PIECES_ABANDONED_MS } from '../src/constants/devices.js';
import { HEALTH_LINK_LINES_KEPT } from '../src/constants/health.js';
import { createDeviceClient } from './closing.mjs';
import { tmpDir, waitFor } from './helpers.mjs';

/** The higher route a pairing names (app()'s better). */
const BETTER = 'ws://127.0.0.1:2/devices';

/** A hub that welcomes the app and asks it things, over a fake socket. */
class FakeHubSocket extends EventEmitter {
  OPEN = 1;
  readyState = 1;
  nextId = 1;
  /** @type {Map<number, (m: *) => void>} */
  waiting = new Map();
  /** What its StudioMCP wrote that the app passed on. @type {string[]} */
  stderr = [];
  constructor() { super(); setImmediate(() => this.emit('open')); }
  /** @param {string} text */
  send(text) {
    const m = JSON.parse(text);
    if (m.type === 'hello') setImmediate(() => this.emit('message', JSON.stringify({ type: 'welcome', machine: m.machine, heartbeatMs: 60_000 })));
    if (m.type === 'mcp-stderr') this.stderr.push(m.line);
    if (m.type === 'response') { this.waiting.get(m.id)?.(m); this.waiting.delete(m.id); }
  }
  /** One request from the hub; resolves with its result, rejects with its error. @param {string} method @param {*} [params] */
  ask(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
      this.emit('message', JSON.stringify({ type: 'request', id, method, params }));
    });
  }
  close() { this.terminate(); }
  terminate() { if (this.readyState === 3) return; this.readyState = 3; this.emit('close'); }
}

/** A route nothing answers on yet: its socket fails as a refused dial does. */
class NoRoute extends EventEmitter {
  OPEN = 1;
  readyState = 3;
  constructor() { super(); setImmediate(() => { this.emit('error', new Error('connect ECONNREFUSED')); this.emit('close', 1006, ''); }); }
  send() {}
  close() {}
  terminate() {}
}

/**
 * A paired app connected to a fake hub; clock moves its now(). better: the pairing also names a higher route, which
 * answers only while better.up.
 */
async function app(t, { better = null, endLeftovers = null, writes = [] } = /** @type {{better?: {up: boolean}|null, endLeftovers?: import('../src/machines/leftoverStudioMcp.js').EndLeftovers|null, writes?: string[]}} */ ({})) {
  const dir = tmpDir();
  const script = path.join(dir, 'studio-mcp.mjs');
  const pids = path.join(dir, 'pids.txt');
  fs.writeFileSync(script, "import fs from 'node:fs';\nfs.appendFileSync(process.argv[2], `${process.pid}\\n`);\nprocess.stdin.on('end', () => process.exit(0));\nprocess.stdin.resume();\nsetInterval(() => {}, 1 << 30);\n" + `process.stderr.write(${JSON.stringify(writes.map((l) => `${l}\n`).join(''))});\n`, 'utf8');
  const secrets = new MemorySecretStore();
  await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ hubUrl: 'http://127.0.0.1:1', machine: 'mac', token: 'x'.repeat(64), ...(better ? { routes: [{ kind: 'tailscale', url: BETTER }] } : {}) }));
  const host = /** @type {*} */ (new FakePlaceHost({ machine: 'mac', os: 'mac', remote: false, clock: new FakeClock() }));
  host.captures = new Map();
  host.readCapture = async (/** @type {string} */ rel) => host.captures.get(String(rel)) ?? Buffer.alloc(0);
  const clock = { at: Date.now() };
  /** @type {FakeHubSocket|null} */
  let hub = null;
  const lines = [];
  const client = createDeviceClient({
    secrets, placeHost: host, version: '3.0.0-test', hostname: 'mac', platform: 'darwin', now: () => clock.at, log: (l) => lines.push(l),
    studioMcp: { kind: 'local', command: process.execPath, args: [script, pids] },
    connect: (url) => {
      if (url === BETTER && !better?.up) return /** @type {*} */ (new NoRoute());
      hub = new FakeHubSocket();
      return /** @type {*} */ (hub);
    },
    fetch: /** @type {*} */ (async () => { if (!better?.up) throw new Error('nothing there'); return { ok: true }; }),
    timing: { betterRouteCheckMs: 25 }, endLeftovers, linkSnapshot: async () => ({ memory: { freeMb: 554, totalMb: 32604 } }),
  });
  client.start();
  await waitFor(() => client.state.state === 'connected', 5000, 'the app to connect');
  const alive = () => (fs.existsSync(pids) ? fs.readFileSync(pids, 'utf8').split('\n').filter(Boolean).map(Number) : [])
    .filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
  t.after(async () => {
    await client.stop();
    for (const pid of alive()) { try { process.kill(pid); } catch { /* gone */ } }
  });
  const started = () => (fs.existsSync(pids) ? fs.readFileSync(pids, 'utf8').split('\n').filter(Boolean).length : 0);
  return { client, host, clock, hub: /** @type {FakeHubSocket} */ (/** @type {*} */ (hub)), currentHub: () => /** @type {FakeHubSocket} */ (/** @type {*} */ (hub)), alive, pids, lines, started };
}

test('a better route that answers is moved to only once nothing runs over the link: not under a request or an MCP call', async (t) => {
  const better = { up: false };
  const a = await app(t, { better });
  assert.equal(a.client.state.route, 'manual');
  const first = a.hub;
  await first.ask('mcp.open', { channel: 1 });
  const process = (/** @type {*} */ message) => first.emit('message', JSON.stringify({ type: 'mcp', channel: 1, message }));
  // One call its Studio MCP has not answered, and one request the app still works on.
  process({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'execute_luau' } });
  /** @type {(v: *) => void} */
  let finish = () => {};
  a.host.listStudioProcesses = () => new Promise((resolve) => { finish = resolve; });
  const listing = first.ask('host.listStudioProcesses');
  better.up = true;
  await waitFor(() => a.lines.some((l) => /^tailscale answers again; moving to it from manual once nothing runs over this link$/.test(l)), 5000, 'the better route to be found');
  finish([]);
  assert.deepEqual(await listing, []);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(a.client.state.route, 'manual', 'the MCP call still runs');
  assert.equal(first.readyState, 1);
  // The hub gave up on the call (its time limit): the link is idle, and moves at once.
  process({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } });
  await waitFor(() => a.client.state.state === 'connected' && a.client.state.route === 'tailscale', 5000, 'the move');
});

test('a StudioMCP that crashed inside: the hub is told the crash and its reason, not the noise, and a snapshot has every line', async (t) => {
  const crash = ["thread 'tokio-rt-worker' (35144) panicked at tokio/src/runtime/io/driver.rs:207:23:", 'unexpected error when polling the I/O driver: Os { code: 1450, kind: Uncategorized, message: "Insufficient system resources exist to complete the requested service." }', 'note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace'];
  const noise = Array.from({ length: HEALTH_LINK_LINES_KEPT }, (_, i) => `WARN ${i} Timed out waiting for tools to become available`);
  const a = await app(t, { writes: ['WARN before', ...crash, ...noise.slice(crash.length)] });
  await a.hub.ask('mcp.open', { channel: 1 });
  await waitFor(() => a.lines.some((l) => l.endsWith(/** @type {string} */ (noise.at(-1)))), 10000, 'its last line');
  assert.deepEqual(a.hub.stderr, crash);
  const said = await a.hub.ask('studioMcp.snapshot');
  assert.deepEqual(said.memory, { freeMb: 554, totalMb: 32604 });
  assert.deepEqual(said.lines, [...crash, ...noise.slice(crash.length)], 'the newest, oldest first');
});

test('a StudioMCP open that waited its turn starts nothing once the app has stopped: no process outlives the app', async (t) => {
  const a = await app(t);
  await a.hub.ask('mcp.open', { channel: 1 });
  await waitFor(() => a.started() === 1, 10000, 'the first StudioMCP to note its pid');
  // The hub asks again (its first open timed out), and the app stops before that open's turn comes.
  void a.hub.ask('mcp.open', { channel: 2 }).catch(() => {});
  await a.client.stop();
  await waitFor(() => a.lines.some((l) => l === 'Studio MCP: not started, the app stopped its link'), 10000, 'the queued open to give up');
  assert.equal(a.started(), 1, 'no second StudioMCP was started after the stop');
  await waitFor(() => a.alive().length === 0, 5000, 'the first StudioMCP to end with the app');
});

test('the StudioMCPs left over there are ended before the app starts its own, and its log says so; none starts once the link closed meanwhile', async (t) => {
  let looks = 0;
  const second = Promise.withResolvers();
  const a = await app(t, { endLeftovers: async (say, link) => {
    looks += 1;
    assert.equal(link.command, process.execPath, 'told what the link starts');
    assert.equal(a.alive().length, 0, 'before this app starts its own');
    say('ended one', []);
    if (looks === 2) await second.promise;
  } });
  await a.hub.ask('mcp.open', { channel: 1 });
  assert.ok(a.lines.includes('Studio MCP: ended one'));
  await waitFor(() => a.started() === 1, 10000, 'the StudioMCP to note its pid');
  void a.hub.ask('mcp.open', { channel: 2 }).catch(() => {});
  await waitFor(() => looks === 2, 10000, 'the second look');
  await a.client.stop();
  second.resolve(undefined);
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  assert.equal(a.started(), 1, 'nobody would end one started now');
});

test('a StudioMCP open asked on a link that has since closed starts nothing; the next link opens as before', async (t) => {
  const a = await app(t);
  const first = a.hub;
  await first.ask('mcp.open', { channel: 1 });
  await waitFor(() => a.started() === 1, 10000, 'the first StudioMCP to note its pid');
  // A second open is queued behind the first's close, then its link drops (the app dials again on its own).
  void first.ask('mcp.open', { channel: 2 }).catch(() => {});
  first.terminate();
  await waitFor(() => a.lines.some((l) => l === 'Studio MCP: not started, the link that asked for it closed'), 10000, 'the queued open to give up');
  assert.equal(a.started(), 1, 'no StudioMCP for a link that is gone');
  await waitFor(() => a.alive().length === 0, 5000, "the first StudioMCP to end with its link");
  // On the new link the hub's open starts one, as always.
  await waitFor(() => a.client.state.state === 'connected' && a.currentHub() !== first, 10000, 'the app to connect again');
  await a.currentHub().ask('mcp.open', { channel: 3 });
  await waitFor(() => a.started() === 2 && a.alive().length === 1, 10000, 'the new link\'s StudioMCP');
});

test('G15: two StudioMCP opens at once leave one process running, not two', async (t) => {
  const a = await app(t);
  const opened = await Promise.allSettled([a.hub.ask('mcp.open', { channel: 1 }), a.hub.ask('mcp.open', { channel: 2 })]);
  assert.deepEqual(opened.map((o) => o.status), ['fulfilled', 'fulfilled']);
  await waitFor(() => fs.existsSync(a.pids) && fs.readFileSync(a.pids, 'utf8').split('\n').filter(Boolean).length === 2, 10000, 'both starts to note their pid');
  await waitFor(() => a.alive().length === 1, 5000, 'the first StudioMCP to be closed by the second open');
  // The one left is channel 2's: closing channel 1 leaves it, closing 2 ends it.
  await a.hub.ask('mcp.close', { channel: 1 });
  assert.equal(a.alive().length, 1);
  await a.hub.ask('mcp.close', { channel: 2 });
  await waitFor(() => a.alive().length === 0, 5000, 'the StudioMCP to end');
});

test('G15: a place upload that goes wrong, or that the hub abandons, is dropped from the app\'s memory', async (t) => {
  const a = await app(t);
  const piece = Buffer.from('abc').toString('base64');
  // Out of order: what came is dropped at once, so the upload can't be finished from half its pieces.
  await a.hub.ask('host.writePlaceChunk', { upload: 'u1', index: 0, data: piece });
  await assert.rejects(a.hub.ask('host.writePlaceChunk', { upload: 'u1', index: 2, data: piece }), /came out of order/);
  await assert.rejects(a.hub.ask('host.writePlace', { upload: 'u1', name: 'x.rbxl', size: 3, pieces: 1 }), /arrived with 0 bytes in 0 pieces/);

  // A quiet upload is swept when the next transfer arrives; a busy one is kept.
  await a.hub.ask('host.writePlaceChunk', { upload: 'quiet', index: 0, data: piece });
  a.clock.at += DEVICES_LINK_PIECES_ABANDONED_MS - 1000;
  await a.hub.ask('host.writePlaceChunk', { upload: 'busy', index: 0, data: piece });
  a.clock.at += 2000;
  await a.hub.ask('host.writePlaceChunk', { upload: 'busy', index: 1, data: piece });
  await assert.rejects(a.hub.ask('host.writePlace', { upload: 'quiet', name: 'q.rbxl', size: 3, pieces: 1 }), /arrived with 0 bytes/);
  const done = await a.hub.ask('host.writePlace', { upload: 'busy', name: 'b.rbxl', size: 6, pieces: 2 });
  assert.ok(done, 'the busy upload finishes');
});

test('G15: a capture read the hub abandons is dropped; an empty one is never kept', async (t) => {
  const a = await app(t);
  a.host.captures.set('clip', Buffer.from('hello'));
  a.host.captures.set('empty', Buffer.alloc(0));
  const empty = await a.hub.ask('host.readCapture', { relative: 'empty' });
  assert.equal(empty.pieces, 0);
  await assert.rejects(a.hub.ask('host.readChunk', { id: empty.id, index: 0 }), /no such capture read/, 'nothing was kept for it');

  const quiet = await a.hub.ask('host.readCapture', { relative: 'clip' });
  a.clock.at += DEVICES_LINK_PIECES_ABANDONED_MS + 1;
  await assert.rejects(a.hub.ask('host.readChunk', { id: quiet.id, index: 0 }), /no such capture read/);
  const read = await a.hub.ask('host.readCapture', { relative: 'clip' });
  const got = await a.hub.ask('host.readChunk', { id: read.id, index: 0 });
  assert.equal(Buffer.from(got.data, 'base64').toString(), 'hello');
});

test('testsEnded: a hub too old to say when the playtests end is not waited for; one that says is, over a moved link too, and a stopped app installs nothing', async (t) => {
  const better = { up: false };
  const a = await app(t, { better });
  const old = a.client.testsEnded('3.2.0');
  assert.deepEqual([old.waits, await old.done], [false, true]);

  /** What the app said about its update, on the link it is on now. @param {FakeHubSocket} hub */
  const newHub = (hub) => {
    /** @type {*[]} */ const said = [];
    const send = hub.send.bind(hub);
    hub.send = (text) => { const m = JSON.parse(text); if (m.type === 'update-ready') said.push(m.version); send(text); };
    hub.emit('message', JSON.stringify({ type: 'welcome', machine: 'mac', heartbeatMs: 60_000, updateWait: true }));
    return said;
  };
  const said = newHub(a.hub);
  const first = a.client.testsEnded('3.2.0');
  assert.equal(first.waits, true);
  const second = a.client.testsEnded('3.2.1');
  assert.equal(await first.done, false, 'another version took its place');
  a.hub.emit('message', JSON.stringify({ type: 'update-go', version: '3.2.0' }));
  a.client.updateOff();
  assert.equal(await second.done, false, 'a late answer for the version before is not for this one');
  assert.deepEqual(said, ['3.2.0', '3.2.1', null]);
  const third = a.client.testsEnded('3.2.1');
  a.hub.emit('message', JSON.stringify({ type: 'update-go', version: '3.2.1' }));
  assert.equal(await third.done, true);

  // The link drops and the next one is to an older hub: nothing to wait for there.
  const moved = a.client.testsEnded('3.2.1');
  a.hub.terminate();
  assert.equal(await moved.done, true);
  newHub(a.currentHub());
  const last = a.client.testsEnded('3.2.1');
  await a.client.stop();
  assert.equal(await last.done, false);
});

test('stop() while the link is still being set up ends: no connection opens after it', async () => {
  const secrets = new MemorySecretStore();
  await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ hubUrl: 'http://127.0.0.1:9', machine: 'laptop', token: 't', routes: [{ kind: 'tailnet', url: 'ws://127.0.0.1:9' }] }));
  let dialled = 0;
  const app = createDeviceClient({
    secrets, studioMcp: { kind: 'local', command: process.execPath, args: [] }, version: '3.0.0-test', hostname: 'laptop', platform: 'win32',
    connect: () => { dialled += 1; return /** @type {*} */ ({ on: () => {}, terminate: () => {}, readyState: 0, OPEN: 1, bufferedAmount: 0 }); },
    onState: (s) => { if (s.state === 'connecting') void ended.resolve(app.stop('the app is quitting')); },
  });
  const ended = /** @type {{promise: Promise<void>, resolve: (v: *) => void}} */ (Promise.withResolvers());
  app.start();
  let limit;
  const how = await Promise.race([ended.promise.then(() => 'stopped'), new Promise((resolve) => { limit = setTimeout(() => resolve('still waiting'), 60_000); })]).finally(() => clearTimeout(limit));
  assert.deepEqual([how, dialled], ['stopped', 0]);
});
