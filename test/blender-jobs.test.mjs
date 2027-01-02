// Blender jobs (run_blender, blender_result): the machine's end (src/devices/blenderHost.js), the hub's
// (src/features/blender/), the test slots they share with test copies, and Devices' rows and Stop. A real hub
// (createGateway) and a real app (createDeviceClient) on one machine. No Blender ever starts: its process is a fake that
// writes the log and the results a script would.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createFilesHost } from '../src/devices/filesHost.js';
import { blenderPlaces, newerFirst, safeRelative, threadArgs } from '../src/devices/blenderHost.js';
import { pickBlenderMachines } from '../src/features/blender/pick.js';
import { createJobs } from '../src/features/blender/jobs.js';
import { filesOf } from '../src/features/blender/files.js';
import { adviceFor, hubPathsIn } from '../src/features/blender/advice.js';
import { APP_UPDATE_WAIT_MAX_MS } from '../src/constants/app.js';
import { BLENDER_ANSWERS_FOLDER, BLENDER_START_ARGS } from '../src/constants/blender.js';
import { allow, CHUNK, exports, fakeBlender, mode, renders, scriptOf, sha256, slots, withLaptop } from './blenderFakes.mjs';
import { tmpDir, waitFor } from './helpers.mjs';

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
    assert.equal(scriptOf(p), path.join(p.cwd, 'script.py'));
    // Nothing of it is left on the machine, no room is held, and the answer can be read again.
    await waitFor(() => fs.readdirSync(x.blender.host.workDir).length === 0, 5000, 'its folder there to go');
    assert.equal(x.gw.features.testCopies.copies.blenderSlots('laptop'), 0);
    assert.equal((await x.call('blender_result', { job: r.job })).state, 'done');
  } finally { await x.close(); }
});

test('a job starts with its share of the cores and Cycles on the graphics card, and its answer says what it rendered on', async () => {
  assert.deepEqual([threadArgs(50, 20), threadArgs(5, 4), threadArgs(100, 20), threadArgs(undefined, 20)], [['--threads', '10'], ['--threads', '1'], [], []]);
  let step = 0;
  const blender = fakeBlender({ do: (p) => { renders(p, 'Card One (OPTIX)'); renders(p, 'Card One (OPTIX)'); if (step++) renders(p, 'the processor, as the script or its .blend set'); p.end(0); } });
  const x = await withLaptop({ blender, values: [allow('laptop'), mode('laptop', 'both')] });
  try {
    assert.deepEqual((await x.call('run_blender', { script: 'x' })).cycles_rendered_on, ['Card One (OPTIX)']);
    const [p] = blender.started;
    assert.equal(p.args[p.args.indexOf('--threads') + 1], threadArgs(50)[1]);
    assert.equal(p.args.indexOf('--threads') < p.args.indexOf('--python'), true, 'Blender takes its arguments in order');
    x.gw.store.set({ by: 'test', rule: 'blender.cpuPercent', scope: 'machine', target: 'laptop', value: 100 });
    const both = await x.call('run_blender', { script: 'x' });
    assert.deepEqual(both.cycles_rendered_on, ['Card One (OPTIX)', 'the processor, as the script or its .blend set']);
    assert.equal(blender.started[1].args.includes('--threads'), false);
    assert.deepEqual((await x.call('blender_result', { job: both.job })).cycles_rendered_on, both.cycles_rendered_on, 'kept with the job');
  } finally { await x.close(); }
});

test('best first: nobody there, then in use, then overloaded; the order decides among equals', () => {
  const machine = (/** @type {string} */ id, more = {}) => ({ id, connected: true, versions: ['5.2.0'], free: 2, ...more });
  const rules = /** @type {*} */ ({ get: (/** @type {string} */ rule) => (rule === 'blender.allowed' ? true : rule === 'machines.mode' ? 'both' : rule === 'playtests.order' ? ['a', 'b', 'c', 'd'] : []) });
  const order = (/** @type {*[]} */ ...machines) => pickBlenderMachines({ rules, machines, asked: null, via: null, version: '' }).candidates;
  assert.deepEqual(order(machine('a', { overloaded: 'memory 96%' }), machine('b', { inUse: 'someone is using it' }), machine('c'), machine('d')), ['c', 'd', 'b', 'a']);
  assert.deepEqual(order(machine('a', { inUse: 'graphics card 90%' })), ['a'], 'in use is no refusal');
});

test('an overloaded machine is picked last, and an agent that named it hears who has room', async () => {
  const hub = fakeBlender({ do: exports });
  let cpuPercent = 99;
  const load = { read: async () => ({ cpuPercent, memoryPercent: 10, memoryCritical: false }) };
  const x = await withLaptop({ hub, load, values: [allow('laptop'), allow('win'), mode('laptop', 'both'), mode('win', 'both'), slots('laptop', 2), { rule: 'playtests.order', scope: 'global', value: ['win', 'laptop'] }, { rule: 'health.overload.seconds', scope: 'global', value: 0 }] });
  try {
    const { deviceLoad } = x.gw.features;
    await deviceLoad.readAll();
    assert.ok(deviceLoad.loadOf('win')?.overloaded, 'win is overloaded');
    assert.equal(deviceLoad.loadOf('laptop')?.overloaded, null, 'laptop is not');
    const picked = await x.call('run_blender', { script: 'x' });
    assert.equal(picked.machine, 'laptop', picked.text);
    assert.equal(picked.advice, undefined);
    const named = await x.call('run_blender', { script: 'x', machine: 'win' });
    assert.equal(named.machine, 'win', 'it runs where its agent put it');
    assert.match(named.advice[0], /'win' is overloaded \(processor 99%\), and there is room on: laptop/);
    // Nowhere else to go: it is used all the same.
    x.gw.store.set({ by: 'test', ...allow('laptop', false) });
    const only = await x.call('run_blender', { script: 'x' });
    assert.deepEqual([only.machine, only.advice], ['win', undefined], only.text);
    x.gw.store.set({ by: 'test', ...allow('laptop') });
    cpuPercent = 5;
    await deviceLoad.readAll();
    assert.equal((await x.call('run_blender', { script: 'x' })).machine, 'win', 'the order counts again');
  } finally { await x.close(); }
});

test('a script with full paths of the hub is told how to run anywhere', () => {
  const here = new Set(['C:\\Art', 'C:\\Art\\hat.blend', 'C:/Art', 'C:/Art/out']);
  const win = { at: path.win32, exists: (/** @type {string} */ p) => here.has(p) };
  assert.deepEqual(hubPathsIn('open("C:/Art/hat.fbx"); x = r"C:\\Art\\hat.blend"; y = "C:\\\\Art\\\\new.png"', win), ['C:/Art/hat.fbx', 'C:\\Art\\hat.blend', 'C:\\Art\\new.png']);
  assert.deepEqual(hubPathsIn('f"C:/Art/out/{name}.png"', win), ['C:/Art/out/']);
  assert.deepEqual(hubPathsIn('"D:/gone/a.png" "C:/a.png" "/Users/x/y/z.png" "tex.png" "https://a.b/c/d"', win), [], 'not there, a drive\'s own folder, another system\'s, a plain name, a link');
  assert.deepEqual(hubPathsIn("p = '/Users/me/art/hat.blend'; q = '/tmp/x'", { at: path.posix, exists: () => true }), ['/Users/me/art/hat.blend']);
  const real = path.join(tmpDir(), 'a.png').split(path.sep).join('/');
  assert.match(adviceFor({ script: `x = '${real}'`, asked: null, others: [] })[0], /Pass those files in files/);
  assert.deepEqual(adviceFor({ script: 'print(1)', asked: { id: 'win', why: 'has no room now' }, others: [] }), []);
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

test('an agent on a paired device uses its own machine only, and has to have an app that can send its files', async () => {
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
    assert.match((await x.call('run_blender', { script: 'x', files: [secret] }, 'laptop')).error, /app there is too old to read it/);
    // Nor another agent's job.
    const hubs = await x.call('run_blender', { script: 'x', machine: 'win' });
    assert.equal(hubs.machine, 'win', hubs.text);
    assert.match((await x.call('blender_result', { job: hubs.job }, 'laptop')).error, /There is no Blender job/);
    x.gw.store.set({ by: 'test', rule: 'devices.canRunBlender', scope: 'machine', target: 'laptop', value: true });
    assert.equal((await x.call('run_blender', { script: 'x', machine: 'win' }, 'laptop')).machine, 'win');
  } finally { await x.close(); }
});

test('an agent on a paired PC sends its own files and gets the results there; while the job waits for room its files stay', async () => {
  const appData = tmpDir();
  const filesHost = createFilesHost({ dataDir: appData });
  const art = tmpDir();
  const script = path.join(art, 'job.py');
  fs.writeFileSync(script, 'print("mine")');
  fs.mkdirSync(path.join(art, 'tex'));
  fs.writeFileSync(path.join(art, 'tex', 'a.png'), crypto.randomBytes(CHUNK + 3));
  /** @type {*[]} */ const cwd = [];
  /** @type {*} */ let held = null;
  const blender = fakeBlender({ do: (p) => { if (held === true) { held = p; return; } cwd.push(fs.readdirSync(p.cwd, { recursive: true }).map((f) => String(f).split(path.sep).join('/')).sort()); fs.writeFileSync(path.join(p.out, 'cube.fbx'), 'a cube'); p.say('done\n'); p.end(0); } });
  const x = await withLaptop({ blender, filesHost, values: [allow('laptop'), mode('laptop', 'both'), slots('laptop', 2)] });
  const copies = () => { const d = path.join(x.dataDir, 'from-machines', 'laptop'); return fs.existsSync(d) ? fs.readdirSync(d) : []; };
  try {
    await waitFor(() => x.gw.devices.offers('laptop', 'files.stat').ok, 5000, 'its files');
    const r = await x.call('run_blender', { script_file: script, files: [path.join(art, 'tex')] }, 'laptop');
    assert.equal(r.ok, true, r.text);
    assert.ok(['job.py', 'tex', 'tex/a.png'].every((f) => cwd[0].includes(f)), cwd[0].join());
    const there = path.join(fs.realpathSync.native(appData), 'results', 'blender', r.job);
    assert.deepEqual([r.files_on, r.folder, r.files[0].path, r.log_file], ['laptop', path.join(there, 'out'), path.join(there, 'out', 'cube.fbx'), path.join(there, 'log.txt')]);
    assert.equal(fs.readFileSync(r.files[0].path, 'utf8'), 'a cube');
    assert.deepEqual(copies(), []);
    // No room: the call ends, the job still has to send its files.
    held = true;
    await x.call('run_blender', { script: 'x', wait_seconds: 0 });
    await waitFor(() => held !== true, 5000, 'the job before it');
    const waits = await x.call('run_blender', { script_file: script, wait_seconds: 0 }, 'laptop');
    assert.equal(waits.state, 'waiting', waits.text);
    assert.equal(copies().length, 1);
    x.gw.features.files.sweep();
    assert.equal(copies().length, 1, 'still needed');
    const { end } = held;
    held = null;
    end(0);
    assert.equal((await x.call('blender_result', { job: waits.job, wait_seconds: 20 }, 'laptop')).state, 'done');
    x.gw.features.files.sweep();
    assert.deepEqual(copies(), []);
  } finally { await x.close(); filesHost.close(); }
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
    assert.deepEqual(x.gw.features.scripted.summary().machines.find((/** @type {*} */ m) => m.machine === 'laptop'), { machine: 'laptop', running: 0, slots: 0, blender: 1 }, 'gateway_status says what took them');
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

// 2026-12-30: a machine went away for good 20 s after two jobs started there, and hours later an update waited for them
// until it gave up.
test('an update waits for a job on a machine that just dropped, and no longer once the machine has been away as long as an update waits', async () => {
  const real = Date.now;
  let ahead = 0;
  Date.now = () => real() + ahead;
  try {
    const x = await withLaptop({ blender: fakeBlender({ do: () => {} }), values: [allow('laptop'), mode('laptop', 'both')] });
    try {
      const { blender } = x.gw.features;
      const r = await x.call('run_blender', { script: 'x', purpose: 'Bake', wait_seconds: 0 });
      await waitFor(() => blender.rows()[0]?.state === 'running', 5000, 'it to run');
      await x.app.stop();
      await waitFor(async () => /is away/.test((await x.call('blender_result', { job: r.job, wait_seconds: 0 })).waiting_for ?? ''), 5000, 'the machine to be away');
      assert.equal(blender.running().length, 1, 'it may be back in a moment');
      ahead = APP_UPDATE_WAIT_MAX_MS;
      assert.deepEqual(blender.running(), []);
      assert.equal(blender.running('laptop').length, 1, "that machine's own app still waits for it");
    } finally { await x.close(); }
  } finally { Date.now = real; }
});

test('a job stopped, or a Blender closed, while its machine is away ends at once, and there when it is back', async () => {
  const blender = fakeBlender({ do: (p) => { if (p.args.at(-1).endsWith(BLENDER_ANSWERS_FOLDER)) fs.writeFileSync(path.join(p.args.at(-1), 'ready.json'), '{"ok":true}'); } });
  const x = await withLaptop({ blender, values: [allow('laptop'), mode('laptop', 'both'), slots('laptop', 8)] });
  try {
    const { jobs } = x.gw.features.blender;
    const runs = [];
    for (const [tool, args] of /** @type {[string, *][]} */ ([['run_blender', { script: 'x' }], ['run_blender', { script: 'x' }], ['open_blender', {}]])) runs.push((await x.call(tool, { ...args, wait_seconds: 0 })).job);
    await waitFor(() => runs.every((id) => jobs.get(id)?.state === 'running'), 5000, 'all to run');
    await x.app.stop();
    await waitFor(() => runs.slice(0, 2).every((id) => /is away.*cancel: true/.test(jobs.get(id)?.waitingFor ?? '')), 5000, 'the machine to be away');
    assert.equal((await x.call('blender_result', { job: runs[0], cancel: true, wait_seconds: 5 })).state, 'stopped');
    assert.equal((await x.api('POST', '/blender/stop', { job: runs[1] })).status, 200);
    await waitFor(() => jobs.get(runs[1])?.state === 'stopped', 5000, 'Stop on Devices to end it');
    const closed = await x.call('use_blender', { job: runs[2], close: true, wait_seconds: 5 });
    assert.equal(closed.state, 'done', closed.text);
    assert.deepEqual([x.gw.features.blender.running(), x.gw.features.testCopies.copies.blenderSlots('laptop')], [[], 0], 'nothing waits for them and their room is free');
    assert.equal(blender.started.filter((p) => p.ended).length, 0, 'they still run there');
    // A gateway that starts before that machine is back reads it from disk.
    const saved = (/** @type {string} */ id) => JSON.parse(fs.readFileSync(path.join(jobs.folderOf(id), 'job.json'), 'utf8'));
    assert.deepEqual(runs.map((id) => saved(id).runsOn), [true, true, true]);
    const { router } = x.gw;
    /** @type {string[]} */
    const dropped = [];
    let answers = false;
    const next = createJobs({
      rules: x.gw.rules, activity: x.gw.activity, router, dataDir: x.dataDir, copies: x.gw.features.testCopies.copies, local: fakeBlender().host,
      devices: /** @type {*} */ ({ describe: () => ({ connectedAt: 'now' }), offers: () => ({ ok: false }), updateOf: () => null, call: async (/** @type {string} */ _m, /** @type {string} */ method, /** @type {*} */ p) => { if (!answers) throw new Error('laptop did not answer'); if (method === 'blender.drop') dropped.push(p.job); return {}; } }),
    });
    next.begin();
    await next.look();
    await new Promise((resolve) => { setImmediate(resolve); });
    assert.deepEqual(dropped, [], 'one that did not answer is asked again');
    assert.equal(saved(runs[0]).runsOn, true);
    answers = true;
    await next.look();
    await waitFor(() => dropped.length === 3 && runs.every((id) => !saved(id).runsOn), 5000, 'each to be ended there once');
    assert.deepEqual([...dropped].sort(), [...runs].sort());
    assert.equal(next.get(runs[0])?.state, 'stopped');

    x.app.start();
    await waitFor(() => x.gw.devices.describe('laptop').connected, 15000, 'it to be back');
    await waitFor(async () => { await jobs.look(); return blender.started.every((p) => p.ended); }, 5000, 'them to end there');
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

test('a crash of Blender itself says so, brings its report back, and is not blamed on the machine', async () => {
  const report = path.join(tmpDir(), 'blender.crash.txt');
  fs.writeFileSync(report, '# Python backtrace: script.py line 3');
  /** @type {((p: *) => void)[]} */
  const ends = [(p) => { p.say(`about to\nWriting: ${report}\n`); p.end(null, 'SIGSEGV'); }, (p) => p.end(0xC0000005), (p) => p.end(null, 'SIGKILL'), (p) => p.end(3)];
  const x = await withLaptop({ blender: fakeBlender({ do: (p) => ends.shift()?.(p) }), values: [allow('laptop'), mode('laptop', 'both')] });
  try {
    const mac = await x.call('run_blender', { script: 'x' });
    assert.deepEqual([mac.state, mac.fault], ['failed', 'yours'], mac.text);
    assert.match(mac.error, /Blender itself crashed \(SIGSEGV\).*blender\.crash\.txt among its results/);
    assert.match(fs.readFileSync(mac.files[0].path, 'utf8'), /line 3/);
    const win = await x.call('run_blender', { script: 'x' });
    assert.match(win.error, /crashed \(code 3221225477\).*its log ends/);
    const killed = await x.call('run_blender', { script: 'x' });
    assert.deepEqual([killed.fault, killed.error], ['gateway', 'something else on that machine ended Blender']);
    const three = await x.call('run_blender', { script: 'x' });
    assert.deepEqual([three.fault, three.exit_code], ['yours', 3]);
    assert.match(three.error, /ended with code 3: .*where its log ends/);
  } finally { await x.close(); }
});

test('too long, or closed with its app: Blender is ended and says why', async () => {
  const { host } = fakeBlender({ do: () => {} });
  const m = host.methods;
  const go = async (/** @type {string} */ job, timeoutSeconds = 0) => { await m['blender.put']({ job, file: 's.py', index: 0, data: '' }); await m['blender.start']({ job, files: [{ name: 's.py', size: 0, sha256: sha256(Buffer.alloc(0)) }], script: 's.py', timeoutSeconds }); };
  await go('aa', 0.05);
  await waitFor(() => m['blender.status']({ job: 'aa' }).state === 'failed', 5000, 'the time limit');
  assert.match(m['blender.status']({ job: 'aa' }).error, /ran longer than/);
  assert.equal(m['blender.status']({ job: 'aa' }).yours, true, 'its own limit');
  await go('bb');
  await host.close();
  assert.deepEqual([m['blender.status']({ job: 'bb' }).state, m['blender.status']({ job: 'bb' }).yours], ['stopped', false]);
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
  const none = { state: 'idle', kind: 'install', step: null, percent: null, version: null, removed: [], error: null };
  const x = { starts: 0, now: /** @type {*} */ (none), set: (/** @type {*} */ s) => { x.now = { ...none, ...s }; } };
  return { ...x, get starts() { return x.starts; }, set: x.set, can: true, status: () => x.now, start: () => { x.starts++; x.set({ state: 'running', kind: 'install', step: 'looking' }); return x.now; }, removeOld: () => { x.set({ state: 'running', kind: 'remove', step: 'removing' }); return x.now; }, close: async () => {} };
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
    const link = () => x.gw.devices.describe('laptop');
    const was = link().connectedAt;
    x.dropLink();
    await waitFor(async () => link().connected && link().connectedAt !== was, 15000, 'the link to be back');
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

test('Remove old versions from the dashboard: offered with more than one, followed to its end, and why one stayed', async () => {
  const installer = fakeInstaller();
  const blender = fakeBlender({ versions: ['5.3.1', '5.2.0'], installer, mcp: () => '1.0.3' });
  const x = await withLaptop({ blender });
  try {
    await x.gw.features.blender.jobs.findOn('laptop');
    assert.equal((await blenderAt(x)).canRemove, true);
    assert.equal((await x.api('POST', '/machines/laptop/blender/remove-old')).status, 200);
    assert.deepEqual([(await blenderAt(x)).install.kind, (await blenderAt(x)).install.step], ['remove', 'removing']);
    assert.deepEqual(x.gw.features.blender.running('laptop'), ['old Blenders being removed from laptop']);
    installer.set({ state: 'failed', kind: 'remove', error: 'Blender 5.2.0 stays: it is open' });
    await waitFor(async () => (await blenderAt(x)).install?.state === 'failed', 5000, 'why it stayed');
    await waitFor(() => x.gw.features.blender.running('laptop').length === 0, 5000, 'the end of it');
    await x.api('POST', '/machines/laptop/blender/remove-old');
    fs.rmSync(blender.files[1]);
    installer.set({ state: 'done', kind: 'remove', version: '5.3.1', removed: ['5.2.0'] });
    await waitFor(async () => { const b = await blenderAt(x); return b.install === null && b.versions.length === 1; }, 5000, 'only the newest');
    assert.equal((await blenderAt(x)).canRemove, false);
  } finally { await x.close(); }
});
