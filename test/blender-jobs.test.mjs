// Blender jobs (run_blender, blender_result): the machine's end (src/devices/blenderHost.js), the hub's
// (src/features/blender/), the test slots they share with test copies, and Devices' rows and Stop. A real hub
// (createGateway) and a real app (createDeviceClient) on one machine. No Blender ever starts: its process is a fake that
// writes the log and the results a script would.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { blenderPlaces, createBlenderHost, newerFirst, safeRelative } from '../src/devices/blenderHost.js';
import { filesOf } from '../src/features/blender/files.js';
import WebSocket from 'ws';
import { createGateway } from '../src/core/gateway.js';
import { createDeviceClient } from '../src/devices/client.js';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';
import { BLENDER_OUT_ENV, BLENDER_START_ARGS } from '../src/constants/blender.js';
import { mockMachine, testDeps, tmpDir, waitFor, MOCK } from './helpers.mjs';

const CHUNK = 1024; // small pieces, so every file takes several
const sha256 = (/** @type {Buffer} */ b) => crypto.createHash('sha256').update(b).digest('hex');

/**
 * A machine's Blender host with fake Blenders. do: what a started Blender does (its process: {args, cwd, out, say, end(code)}).
 * @param {{versions?: string[], do?: (p: *) => void, dataDir?: string, installer?: *, mcp?: (version: string) => string|null}} [o]
 */
function fakeBlender({ versions = ['5.2.0', '5.0.0'], do: work = (p) => p.end(0), dataDir = tmpDir(), installer = null, mcp = () => null } = /** @type {*} */ ({})) {
  const dir = tmpDir();
  const files = versions.map((v) => { const f = path.join(dir, `blender-${v}`); fs.writeFileSync(f, v); return f; });
  /** @type {*[]} */
  const started = [];
  const host = createBlenderHost({
    dataDir, chunkBytes: CHUNK, places: () => [...files, path.join(dir, 'gone')], version: async (f) => fs.readFileSync(f, 'utf8'), mcp, installer,
    start: (command, args, o) => {
      const child = new EventEmitter();
      const p = { command, args, cwd: o.cwd, out: o.env[BLENDER_OUT_ENV], say: (/** @type {string} */ t) => fs.writeSync(o.log, t), end: (/** @type {number|null} */ code) => { if (!p.ended) { p.ended = true; setImmediate(() => child.emit('close', code)); } }, ended: false };
      started.push(p);
      /** @type {*} */ (child).pid = 900_000_000 + started.length;
      setImmediate(() => work(p));
      return /** @type {*} */ (child);
    },
    killTree: async (pid) => { started[pid - 900_000_000 - 1].end(null); },
  });
  return { host, started, dataDir, files, add: (/** @type {string} */ v) => { const f = path.join(dir, `blender-${v}`); fs.writeFileSync(f, v); files.unshift(f); } };
}

/** A script's work: a log line and a result of several pieces, then the end. @param {*} p */
const exports = (p) => {
  p.say(`args ${p.args.slice(p.args.indexOf('--') + 1).join('|')}\n`);
  fs.mkdirSync(path.join(p.out, 'sub'));
  fs.writeFileSync(path.join(p.out, 'cube.fbx'), Buffer.alloc(3 * CHUNK + 5, 7));
  fs.writeFileSync(path.join(p.out, 'sub', 'notes.txt'), fs.readFileSync(path.join(p.cwd, 'script.py')));
  p.end(0);
};

/** A gateway with a paired laptop whose app has the given Blender (blender: null: an app from before Blender jobs). */
async function withLaptop({ hub = null, blender = fakeBlender({ do: exports }), values = [], fetch: get = undefined } = /** @type {*} */ ({})) {
  const dataDir = tmpDir();
  const hubHost = new FakePlaceHost({ machine: 'win', os: 'windows', remote: false, clock: new FakeClock() });
  const gw = await createGateway({
    machines: [mockMachine('win')], dataDir, port: 0, devicePort: 0, mode: 'full',
    deps: testDeps({ placeHost: (/** @type {string} */ m) => (m === 'win' ? hubHost : null), features: { blender: { pollMs: 10, chunkBytes: CHUNK, ...(get ? { fetch: get } : {}), ...(hub ? { local: hub.host } : {}) } } }),
  });
  const base = gw.url.replace(/\/mcp$/, '');
  /** @type {WebSocket[]} */
  const sockets = [];
  const app = createDeviceClient({
    connect: (url, o) => { const ws = new WebSocket(url, o); sockets.push(ws); return ws; },
    secrets: new MemorySecretStore(), version: '3.0.0-test', hostname: 'laptop', platform: 'win32', placeHost: /** @type {*} */ (new FakePlaceHost({ machine: 'laptop', os: 'windows', remote: false, clock: new FakeClock() })),
    studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'laptop' } },
    ...(blender ? { blenderHost: blender.host } : {}), timing: { reconnectMinMs: 50, reconnectMaxMs: 200 },
  });
  const api = async (/** @type {string} */ method, /** @type {string} */ route, /** @type {*} */ body) => {
    const res = await fetch(`${base}/api${route}`, { method, headers: { 'content-type': 'application/json', [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json() };
  };
  const made = await api('POST', '/devices/pairing', {});
  await app.pair({ hubUrl: /** @type {string} */ (gw.devices.base), code: made.body.code });
  app.start();
  await waitFor(() => gw.devices.describe('laptop').connected && gw.backends.get('laptop')?.state === 'connected' && gw.backends.get('win')?.state === 'connected', 15000, 'the machines to connect');
  for (const v of values) gw.store.set({ by: 'test', ...v });
  return {
    gw, app, api, dataDir, blender, dropLink: () => sockets.at(-1)?.terminate(),
    /** A tool call as an agent on the hub (via: as one on that device). */
    call: async (/** @type {string} */ name, /** @type {*} */ args, /** @type {string|null} */ via = null) => {
      const session = `s-${via ?? 'hub'}`;
      gw.router.clients.open(session, { name: 'test-agent', version: '1' }, ...(via ? [`device:${via}`] : []));
      const r = await gw.router.call(name, { intent: 'test', ...args }, { session });
      return { ...(r.structuredContent ?? {}), text: r.content?.[0]?.text ?? '', isError: r.isError === true };
    },
    close: async () => { await app.stop(); await gw.close(); },
  };
}
const allow = (/** @type {string} */ target, value = true) => ({ rule: 'blender.allowed', scope: 'machine', target, value });
const slots = (/** @type {string} */ target, /** @type {number} */ value) => ({ rule: 'testCopies.maxPerMachine', scope: 'machine', target, value });
const mode = (/** @type {string} */ target, /** @type {string} */ value) => ({ rule: 'machines.mode', scope: 'machine', target, value });

test('a job runs on a paired machine and its results come back whole, with its log', async () => {
  const x = await withLaptop({ values: [allow('laptop'), mode('laptop', 'developer')] });
  try {
    const extra = path.join(tmpDir(), 'tex.png');
    fs.writeFileSync(extra, crypto.randomBytes(2 * CHUNK + 9));
    const r = await x.call('run_blender', { script: 'print("hi")', files: [extra], args: ['a b', 'c'], purpose: 'Export the cube' });
    assert.equal(r.ok, true, r.text);
    assert.deepEqual([r.state, r.machine, r.blender], ['done', 'laptop', '5.2.0']);
    assert.deepEqual(r.files.map((/** @type {*} */ f) => path.relative(r.folder, f.path).split(path.sep).join('/')), ['cube.fbx', 'sub/notes.txt']);
    assert.equal(fs.readFileSync(r.files[0].path).length, 3 * CHUNK + 5);
    assert.equal(fs.readFileSync(r.files[1].path, 'utf8'), 'print("hi")');
    assert.deepEqual(r.log, ['args a b|c']);
    const [p] = x.blender.started;
    assert.deepEqual(p.args.slice(0, BLENDER_START_ARGS.length), [...BLENDER_START_ARGS]);
    assert.equal(p.args.at(p.args.indexOf('--python') + 1), path.join(p.cwd, 'script.py'));
    // Nothing of it is left on the machine, no room is held, and the answer can be read again.
    await waitFor(() => fs.readdirSync(x.blender.host.workDir).length === 0, 5000, 'its folder there to go');
    assert.equal(x.gw.features.testCopies.copies.blenderSlots('laptop'), 0);
    assert.equal((await x.call('blender_result', { job: r.job })).state, 'done');
  } finally { await x.close(); }
});

test('a script that throws is its agent\'s fault, with the log; a version that is nowhere is refused', async () => {
  const x = await withLaptop({ blender: fakeBlender({ do: (p) => { p.say('RuntimeError: no such mesh\n'); p.end(1); } }), values: [allow('laptop'), mode('laptop', 'both')] });
  try {
    const r = await x.call('run_blender', { script: 'raise' });
    assert.deepEqual([r.ok, r.isError, r.state, r.exit_code, r.fault], [false, true, 'failed', 1, 'yours']);
    assert.deepEqual(r.log, ['RuntimeError: no such mesh']);
    const old = await x.call('run_blender', { script: 'x', version: '4.2' });
    assert.equal(old.ok, false);
    assert.match(old.error, /'laptop' has Blender 5\.2\.0, 5\.0\.0, not 4\.2/);
    assert.equal((await x.call('run_blender', { script: 'x', version: '5.0', wait_seconds: 5 })).blender, '5.0.0');
  } finally { await x.close(); }
});

test('where a job may run: only where Can open Blender is on, never in Off mode, never on an app or machine without one', async () => {
  const x = await withLaptop({ blender: null });
  try {
    const none = await x.call('run_blender', { script: 'x' });
    assert.match(none.error, /Can open Blender/);
    x.gw.store.set({ by: 'test', ...allow('laptop') });
    x.gw.store.set({ by: 'test', ...mode('laptop', 'both') });
    const old = await x.call('run_blender', { script: 'x', machine: 'laptop' });
    assert.equal(old.ok, false, old.text);
    assert.match(old.error, /laptop/);
    x.gw.store.set({ by: 'test', ...allow('win') });
    assert.match((await x.call('run_blender', { script: 'x', machine: 'win' })).error, /Blender is not installed on 'win'/);
    x.gw.store.set({ by: 'test', ...mode('win', 'off') });
    assert.match((await x.call('run_blender', { script: 'x', machine: 'win' })).error, /Off mode/);
    assert.match((await x.call('run_blender', { script: 'x', machine: 'nowhere' })).error, /nowhere/);
  } finally { await x.close(); }
});

test('an agent on a paired device uses its own machine only, and never names files on the hub', async () => {
  const hub = fakeBlender({ do: exports });
  const x = await withLaptop({ hub, values: [allow('laptop'), allow('win'), mode('laptop', 'both')] });
  try {
    const own = await x.call('run_blender', { script: 'x' }, 'laptop');
    assert.equal(own.machine, 'laptop', own.text);
    const other = await x.call('run_blender', { script: 'x', machine: 'win' }, 'laptop');
    assert.equal(other.ok, false);
    assert.match(other.error, /Can run Blender on other machines|own machine/);
    const secret = path.join(tmpDir(), 'secret.txt');
    fs.writeFileSync(secret, 'x');
    assert.match((await x.call('run_blender', { script: 'x', files: [secret] }, 'laptop')).error, /only agents on the hub/);
    // Nor another agent's job.
    const hubs = await x.call('run_blender', { script: 'x', machine: 'win' });
    assert.equal(hubs.machine, 'win', hubs.text);
    assert.match((await x.call('blender_result', { job: hubs.job }, 'laptop')).error, /There is no Blender job/);
    x.gw.store.set({ by: 'test', rule: 'devices.canRunBlender', scope: 'machine', target: 'laptop', value: true });
    assert.equal((await x.call('run_blender', { script: 'x', machine: 'win' }, 'laptop')).machine, 'win');
  } finally { await x.close(); }
});

test('a job takes blender.slots test slots: the next one waits for room, Devices counts and lists it, and Stop ends it', async () => {
  const blender = fakeBlender({ do: (p) => { p.say('working\n'); fs.writeFileSync(path.join(p.out, 'half.txt'), 'half'); } });
  const x = await withLaptop({ blender, values: [allow('laptop'), mode('laptop', 'both'), slots('laptop', 3)] });
  try {
    const first = await x.call('run_blender', { script: 'x', purpose: 'Bake the lights', wait_seconds: 0 });
    await waitFor(() => blender.started.length === 1, 5000, 'the first to start');
    const second = await x.call('run_blender', { script: 'x', purpose: 'Second', wait_seconds: 0 });
    await waitFor(async () => (await x.call('blender_result', { job: second.job, wait_seconds: 0 })).waiting_for, 5000, 'the second to wait');
    assert.equal(blender.started.length, 1);

    await waitFor(async () => (await x.api('GET', '/devices-map')).body.testCopies[0]?.blender?.state === 'running', 5000, 'its row');
    const map = (await x.api('GET', '/devices-map')).body;
    const m = map.machines.find((/** @type {*} */ y) => y.id === 'laptop');
    assert.deepEqual([m.testCopiesOpen, m.testCopiesMax], [2, 3]);
    assert.deepEqual([m.blender.allowed, m.blender.slots, m.blender.versions], [true, 2, ['5.2.0', '5.0.0']]);
    assert.equal(map.testCopies.length, 1, 'one that waits has no row');
    assert.equal(map.links.find((/** @type {*} */ l) => l.machineId === 'laptop').state, 'inUse', 'the machine shows as in use');
    const row = map.testCopies[0];
    assert.deepEqual([row.state, row.slots, row.purpose, row.heldId, row.blender.version], ['blender', 2, 'Bake the lights', `blender:${first.job}`, '5.2.0']);
    // A test copy counts it too.
    assert.equal(x.gw.features.testCopies.copies.openCount('laptop'), 2);
    // An update waits for both.
    assert.equal(x.gw.features.blender.running().length, 2);

    const stopped = await x.api('POST', '/blender/stop', { job: first.job });
    assert.equal(stopped.status, 200);
    const r = await x.call('blender_result', { job: first.job });
    assert.equal(r.state, 'stopped', r.text);
    assert.deepEqual(r.files.map((/** @type {*} */ f) => path.basename(f.path)), ['half.txt'], 'what it wrote so far is kept');
    await waitFor(() => blender.started.length === 2, 5000, 'the second to start once there is room');
    assert.equal((await x.call('blender_result', { job: second.job, cancel: true })).state, 'stopped');
    assert.equal((await x.api('POST', '/blender/stop', { job: second.job })).status, 404);
  } finally { await x.close(); }
});

test('a machine with fewer slots than a job takes gives it the whole machine', async () => {
  const blender = fakeBlender({ do: () => {} });
  const x = await withLaptop({ blender, values: [allow('laptop'), mode('laptop', 'both'), slots('laptop', 1)] });
  try {
    await x.call('run_blender', { script: 'x', wait_seconds: 0 });
    await waitFor(() => blender.started.length === 1, 5000, 'it to start');
    assert.equal(x.gw.features.testCopies.copies.blenderSlots('laptop'), 1);
  } finally { await x.close(); }
});

test('a link that drops while Blender runs is waited for: the job goes on there and its results still come back', async () => {
  /** @type {*} */
  let running;
  const blender = fakeBlender({ do: (p) => { running = p; } });
  const x = await withLaptop({ blender, values: [allow('laptop'), mode('laptop', 'both')] });
  try {
    const r = await x.call('run_blender', { script: 'x', wait_seconds: 0 });
    await waitFor(() => running && x.gw.features.blender.rows()[0]?.state === 'running', 5000, 'it to run');
    const at = x.gw.devices.describe('laptop').connectedAt;
    x.dropLink();
    await waitFor(() => { const d = x.gw.devices.describe('laptop'); return d.connected && d.connectedAt !== at; }, 15000, 'the link to come back');
    exports(running);
    const done = await x.call('blender_result', { job: r.job });
    assert.equal(done.state, 'done', done.text);
    assert.equal(done.files.length, 2);
    assert.equal(blender.started.length, 1, 'never run twice');
  } finally { await x.close(); }
});

test('the machine\'s end takes only plain names, whole files and its own jobs', async () => {
  for (const bad of ['', '../x', '/x', 'a/../b', 'C:\\x', 'a\\b', 'a:b', 'x ', 'x.', '.', 'a//b', 'n\u0000l']) assert.throws(() => safeRelative(bad), undefined, JSON.stringify(bad));
  assert.equal(safeRelative('a b/c.d'), 'a b/c.d');
  const { host, started } = fakeBlender();
  const m = host.methods;
  const data = Buffer.from('print()');
  await m['blender.put']({ job: 'ab', file: 's.py', index: 0, data: data.toString('base64') });
  await assert.rejects(async () => m['blender.put']({ job: 'ab', file: 's.py', index: 2, data: '' }), /out of order/);
  await assert.rejects(async () => m['blender.put']({ job: '../x', file: 's.py', index: 0, data: '' }), /not a job id/);
  await assert.rejects(m['blender.start']({ job: 'ab', files: [{ name: 's.py', size: 7, sha256: 'no' }], script: 's.py' }), /did not arrive whole/);
  await assert.rejects(m['blender.start']({ job: 'ab', files: [], script: 's.py' }), /not one of the job's files/);
  assert.equal(started.length, 0);
  assert.deepEqual(m['blender.status']({ job: 'cd' }), { state: 'unknown' });
  await m['blender.start']({ job: 'ab', files: [{ name: 's.py', size: 7, sha256: sha256(data) }], script: 's.py', version: '5.0' });
  assert.match(started[0].command, /blender-5\.0\.0$/);
  await waitFor(() => m['blender.status']({ job: 'ab' }).state === 'done', 5000, 'its end');
  await host.close();
});

test('too long, or closed with its app: Blender is ended and says why', async () => {
  const { host } = fakeBlender({ do: () => {} });
  const m = host.methods;
  const go = async (/** @type {string} */ job, timeoutSeconds = 0) => { await m['blender.put']({ job, file: 's.py', index: 0, data: '' }); await m['blender.start']({ job, files: [{ name: 's.py', size: 0, sha256: sha256(Buffer.alloc(0)) }], script: 's.py', timeoutSeconds }); };
  await go('aa', 0.05);
  await waitFor(() => m['blender.status']({ job: 'aa' }).state === 'failed', 5000, 'the time limit');
  assert.match(m['blender.status']({ job: 'aa' }).error, /ran longer than/);
  await go('bb');
  await host.close();
  assert.equal(m['blender.status']({ job: 'bb' }).state, 'stopped');
  await assert.rejects(go('cc'), /quitting/);
});

test('what a job sends: one script, folders whole, never two files with one name', () => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'tex', 'deep'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tex', 'a.png'), 'a');
  fs.writeFileSync(path.join(dir, 'tex', 'deep', 'b.png'), 'b');
  fs.writeFileSync(path.join(dir, 'job.py'), 'x');
  const f = filesOf({ script_file: path.join(dir, 'job.py'), files: [path.join(dir, 'tex')] });
  assert.deepEqual([f.script, f.blend, f.files.map((x) => x.name).sort()], ['job.py', null, ['job.py', 'tex/a.png', 'tex/deep/b.png']]);
  assert.throws(() => filesOf({}), /one script/);
  assert.throws(() => filesOf({ script: 'x', script_file: path.join(dir, 'job.py') }), /one script/);
  assert.throws(() => filesOf({ script: 'x', files: ['relative.png'] }), /full path/);
  assert.throws(() => filesOf({ script: 'x', files: [path.join(dir, 'gone')] }), /there is no/);
  assert.throws(() => filesOf({ script_file: path.join(dir, 'job.py'), files: [path.join(dir, 'job.py')] }), /two of the job's files/);
});

test('where Blender is looked for, and which is newest', () => {
  assert.deepEqual(['5.0.0', '4.10.1', '5.2.0', '4.9.0'].sort(newerFirst), ['5.2.0', '5.0.0', '4.10.1', '4.9.0']);
  const root = tmpDir();
  fs.mkdirSync(path.join(root, 'Blender Foundation', 'Blender 9.1'), { recursive: true });
  const win = blenderPlaces({ platform: 'win32', env: { ProgramFiles: root, PATH: 'D:\\tools' }, home: root });
  assert.ok(win.includes(path.win32.join(root, 'Blender Foundation', 'Blender 9.1', 'blender.exe')), win.join());
  assert.ok(win.includes('D:\\tools\\blender.exe'));
  fs.mkdirSync(path.join(root, 'Applications', 'Blender 9.1.app'), { recursive: true });
  const mac = blenderPlaces({ platform: 'darwin', env: { PATH: '/usr/bin' }, home: root });
  assert.ok(mac.some((p) => p.endsWith('Contents/MacOS/Blender')), mac.join());
});

/** An installer whose steps the test sets. */
function fakeInstaller() {
  const none = { state: 'idle', step: null, percent: null, version: null, error: null };
  const x = { starts: 0, now: /** @type {*} */ (none), set: (/** @type {*} */ s) => { x.now = { ...none, ...s }; } };
  return { ...x, get starts() { return x.starts; }, set: x.set, can: true, status: () => x.now, start: () => { x.starts++; x.set({ state: 'running', step: 'looking' }); return x.now; }, close: async () => {} };
}
const blenderAt = async (/** @type {*} */ x) => (await x.api('GET', '/devices-map')).body.machines.find((/** @type {*} */ m) => m.id === 'laptop').blender;

test('Install puts Blender on a machine from the dashboard: how it goes shows, a dropped link is waited for, and the new version counts', async () => {
  const installer = fakeInstaller();
  const blender = fakeBlender({ versions: [], installer, mcp: () => '1.0.3' });
  const x = await withLaptop({ blender });
  try {
    await x.gw.features.blender.jobs.findOn('laptop');
    const before = await blenderAt(x);
    assert.deepEqual([before.versions, before.canInstall, before.install], [[], true, null]);
    assert.equal((await x.api('POST', '/machines/laptop/blender/install')).status, 200);
    assert.equal((await x.api('POST', '/machines/laptop/blender/install')).status, 200);
    assert.equal(installer.starts, 1, 'one at a time');
    assert.deepEqual(x.gw.features.blender.running('laptop'), ['Blender being installed on laptop']);
    installer.set({ state: 'running', step: 'downloading', percent: 40 });
    await waitFor(async () => (await blenderAt(x)).install?.percent === 40, 5000, 'its progress');
    x.dropLink();
    await waitFor(async () => x.gw.devices.describe('laptop').connected, 5000, 'the link to be back');
    assert.deepEqual((await blenderAt(x)).versions, [], 'a link that came back does not make it forgotten');
    installer.set({ state: 'done', version: '5.3.1' });
    blender.add('5.3.1');
    await waitFor(async () => { const b = await blenderAt(x); return b.versions?.[0] === '5.3.1' && b.install === null; }, 15000, 'the new Blender');
    assert.equal((await blenderAt(x)).allowed, false, 'the switch stays its own');
    assert.deepEqual(x.gw.features.blender.running('laptop'), []);
  } finally { await x.close(); }
});

test('an install that fails says why; an app without it, or no such machine, is refused', async () => {
  const installer = fakeInstaller();
  const x = await withLaptop({ blender: fakeBlender({ versions: [], installer }) });
  try {
    await x.api('POST', '/machines/laptop/blender/install');
    installer.set({ state: 'failed', error: 'Not enough disk space' });
    await waitFor(async () => (await blenderAt(x)).install?.state === 'failed', 5000, 'the failure');
    assert.equal((await blenderAt(x)).install.error, 'Not enough disk space');
    assert.equal((await x.api('POST', '/machines/nowhere/blender/install')).status, 404);
  } finally { await x.close(); }
  const old = await withLaptop({ blender: null });
  try {
    const r = await old.api('POST', '/machines/laptop/blender/install');
    assert.equal(r.status, 409);
    assert.ok(r.body.error);
  } finally { await old.close(); }
});
