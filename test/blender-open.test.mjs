// A Blender kept open for an agent (open_blender, use_blender): its steps, files, pictures, end and refusals, over a real
// hub and app link; the one a person has open (on_screen); and the Blenders no job started. No Blender ever starts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createBlenderList } from '../src/devices/blenderOpen.js';
import { decodePowerShell } from '../src/machines/hosts/common.js';
import { BLENDER_ANSWERS_FOLDER, BLENDER_CLOSED_SCENE } from '../src/constants/blender.js';
import { allow, exports, fakeBlender, mode, slots, withLaptop } from './blenderFakes.mjs';
import { tmpDir, waitFor } from './helpers.mjs';

/**
 * A kept-open Blender's end of it: ready at once, then each step answered by `on` (its default: the code back as result, a
 * picture when one is asked for).
 * @param {(step: *, p: *) => *} [on]
 */
const session = (on = () => undefined) => (/** @type {*} */ p) => {
  const [out, answers] = p.args.slice(p.args.indexOf('--') + 1);
  const leave = (/** @type {string} */ name, /** @type {*} */ a) => fs.writeFileSync(path.join(answers, `${name}.json`), JSON.stringify(a));
  assert.equal(path.basename(answers), BLENDER_ANSWERS_FOLDER);
  leave('ready', { ok: true });
  p.steps.on('step', (/** @type {*} */ s) => {
    const said = on(s, { ...p, out, leave });
    if (said === null) return; // it still runs
    if (s.picture) { fs.mkdirSync(path.dirname(s.picture), { recursive: true }); fs.writeFileSync(s.picture, 'png bytes'); }
    leave(s.step, { ok: true, result: s.code.startsWith('result = {') ? { file: null, object_count: 3 } : s.code, printed: '', error: null, ...said });
  });
};
const names = (/** @type {*} */ r) => (r.files ?? []).map((/** @type {*} */ f) => path.basename(f.path));

test('open, steps with files both ways, a picture, close: its room is held while it is open, and given back', async () => {
  const blender = fakeBlender({ do: session((s, p) => {
    if (s.code === 'write') fs.writeFileSync(path.join(p.out, 'a.glb'), 'one');
    if (s.code === 'again') fs.writeFileSync(path.join(p.out, 'b.glb'), 'two');
    if (s.code === 'read') return { result: fs.readFileSync(path.join(p.cwd, 'tex.png'), 'utf8') };
    return undefined;
  }) });
  const x = await withLaptop({ blender, values: [allow('laptop'), mode('laptop', 'both'), slots('laptop', 3)] });
  try {
    const o = await x.call('open_blender', { purpose: 'Shape the lamp' });
    assert.deepEqual([o.ok, o.state, o.machine, o.blender, o.object_count], [true, 'open', 'laptop', '5.2.0', 3], o.text);
    assert.equal(x.gw.features.testCopies.copies.blenderSlots('laptop'), 2);
    const row = (await x.api('GET', '/devices-map')).body.testCopies[0];
    assert.deepEqual([row.purpose, row.blender.kept, row.slots], ['Shape the lamp', true, 2]);

    const one = await x.call('use_blender', { job: o.job, code: 'write' });
    assert.deepEqual([one.ok, one.step, one.result, names(one)], [true, 2, 'write', ['a.glb']], one.text);
    assert.equal(fs.readFileSync(one.files[0].path, 'utf8'), 'one', 'it is on the hub while Blender stays open');
    assert.deepEqual(names(await x.call('use_blender', { job: o.job, code: 'again' })), ['b.glb'], 'only what is new');
    const tex = path.join(tmpDir(), 'tex.png');
    fs.writeFileSync(tex, 'pixels');
    assert.equal((await x.call('use_blender', { job: o.job, code: 'read', files: [tex] })).result, 'pixels');

    x.gw.router.clients.open('s-hub', { name: 'test-agent', version: '1' });
    const seen = await x.gw.router.call('use_blender', { intent: 'test', job: o.job, picture: true }, { session: 's-hub' });
    const image = seen.content.find((/** @type {*} */ c) => c.type === 'image');
    assert.equal(Buffer.from(image.data, 'base64').toString(), 'png bytes');

    const last = await x.call('use_blender', { job: o.job, code: 'bye', close: true });
    assert.deepEqual([last.ok, last.result, last.state], [true, 'bye', 'done'], last.text);
    assert.equal(blender.started.length, 1);
    await waitFor(() => x.gw.features.testCopies.copies.blenderSlots('laptop') === 0, 5000, 'its room back');
    const after = await x.call('blender_result', { job: o.job });
    assert.deepEqual([after.state, names(after)], ['done', ['a.glb', 'b.glb', 'step-5.png']]);
    assert.match((await x.call('use_blender', { job: o.job, code: 'x' })).error, /is not open/);
  } finally { await x.close(); }
});

test('a step that throws is its agent\'s; one that takes long is waited for, and nothing runs beside it; Stop ends it', async () => {
  /** @type {*} */
  let slow;
  const blender = fakeBlender({ do: session((s, p) => {
    if (s.code === 'raise') return { ok: false, result: null, error: 'RuntimeError: no' };
    if (s.code === 'slow') { slow = () => p.leave(s.step, { ok: true, result: 'at last', printed: 'done\n', error: null }); return null; }
    return undefined;
  }) });
  const x = await withLaptop({ blender, values: [allow('laptop'), mode('laptop', 'both')] });
  try {
    const { job } = await x.call('open_blender', {});
    const bad = await x.call('use_blender', { job, code: 'raise' });
    assert.deepEqual([bad.ok, bad.isError, bad.fault, bad.error, bad.state], [false, true, 'yours', 'RuntimeError: no', 'open']);
    const long = await x.call('use_blender', { job, code: 'slow', wait_seconds: 0.2 });
    assert.deepEqual([long.ok, long.state], [true, 'running']);
    assert.match((await x.call('use_blender', { job, code: 'x' })).error, /Step 3 still runs/);
    slow();
    const got = await x.call('use_blender', { job });
    assert.deepEqual([got.result, got.printed], ['at last', 'done\n']);
    await x.call('use_blender', { job, code: 'slow', wait_seconds: 0 });
    assert.equal((await x.api('POST', '/blender/stop', { job })).status, 200);
    const gone = await x.call('use_blender', { job });
    assert.equal(gone.ok, false, gone.text);
    await waitFor(async () => (await x.call('blender_result', { job })).state === 'stopped', 5000, 'its end');
  } finally { await x.close(); }
});

/**
 * A kept-open Blender that saves its scene when it is asked to; scene: what is in it, or null when it can't be saved.
 * @param {{scene: string|null}} o @param {(step: *, p: *) => *} [on] its other steps
 */
const saves = (o, on = () => undefined) => session((s, p) => {
  if (!s.code.includes('save_as_mainfile')) return on(s, p);
  if (o.scene === null) return { ok: false, result: null, error: 'Traceback\nRuntimeError: No space left on device' };
  fs.writeFileSync(path.join(p.out, BLENDER_CLOSED_SCENE), o.scene);
  return undefined;
});
const savedAt = (/** @type {string} */ error) => /saved as (.+?closed-scene\.blend)/.exec(error)?.[1] ?? '';

test('an update waits for a step that runs and its answer to be read, then saves the scene to the hub and closes: its agent hears why and where', async () => {
  /** @type {*} */
  let finish;
  const blender = fakeBlender({ do: saves({ scene: 'the lamp' }, (s, p) => { if (s.code !== 'bake') return undefined; finish = () => p.leave(s.step, { ok: true, result: 'baked', printed: '', error: null }); return null; }) });
  const x = await withLaptop({ blender, values: [allow('laptop'), mode('laptop', 'both')] });
  try {
    const { job } = await x.call('open_blender', { purpose: 'Shape the lamp' });
    const l = x.gw.features.blender.jobs.liveOf(job);
    await x.call('use_blender', { job, code: 'bake', wait_seconds: 0 });
    await waitFor(() => finish, 5000, 'the step to run');
    x.gw.router.holdForUpdate('test', { drain: true });
    const waits = [`Blender job ${job} on laptop (Shape the lamp)`];
    const looks = () => new Promise((resolve) => { setTimeout(resolve, 100); }); // several looks at 10 ms each
    await looks();
    assert.deepEqual([l.leaving, x.gw.router.updateHold()?.waitingFor], [null, waits], 'the step runs');
    finish();
    await l.step.going;
    await looks();
    assert.deepEqual([l.leaving, x.gw.router.updateHold()?.waitingFor], [null, waits], 'nobody has read its answer yet');
    assert.equal((await x.call('use_blender', { job })).result, 'baked');
    await l.ended;
    assert.deepEqual(x.gw.router.updateHold()?.waitingFor, [], 'the update goes');
    const gone = await x.call('use_blender', { job, code: 'x' });
    assert.match(gone.error, /closed for an update; .*open_blender with it as blend_file/);
    assert.equal(gone.fault, 'gateway');
    assert.equal(fs.readFileSync(savedAt(gone.error), 'utf8'), 'the lamp');
  } finally { await x.close(); }
});

test('a scene that can\'t be saved, or does not reach the hub, keeps its Blender open and the update waiting, which says why', async () => {
  const o = /** @type {{scene: string|null}} */ ({ scene: null });
  const blender = fakeBlender({ do: saves(o) });
  const x = await withLaptop({ blender, values: [allow('laptop'), mode('laptop', 'both')] });
  try {
    const { job } = await x.call('open_blender', {});
    const l = x.gw.features.blender.jobs.liveOf(job);
    x.gw.router.holdForUpdate('test', { drain: true });
    await waitFor(() => l.unsaved, 5000, 'the save to fail');
    assert.match(x.gw.router.updateHold()?.waitingFor.join() ?? '', /could not be saved \(RuntimeError: No space left on device\)/);
    assert.equal((await x.call('use_blender', { job, code: 'still here' })).result, 'still here');
    // Saved there, but it can't be written on the hub: a folder is in its place.
    o.scene = 'the lamp';
    const file = path.join(x.gw.features.blender.jobs.folderOf(job), 'out', BLENDER_CLOSED_SCENE);
    fs.mkdirSync(file);
    const before = l.unsaved;
    before.at = 0;
    await waitFor(() => l.unsaved !== before, 5000, 'the second try');
    assert.match(x.gw.router.updateHold()?.waitingFor.join() ?? '', /could not be saved \(E/);
    assert.equal(l.job.state, 'running');
    fs.rmdirSync(file);
    l.unsaved.at = 0;
    await l.ended;
    assert.equal(fs.readFileSync(file, 'utf8'), 'the lamp');
    assert.deepEqual(x.gw.router.updateHold()?.waitingFor, []);
  } finally { await x.close(); }
});

test('an app\'s own update closes an open Blender the same way', async () => {
  const x = await withLaptop({ blender: fakeBlender({ do: saves({ scene: 'the lamp' }) }), values: [allow('laptop'), mode('laptop', 'both')] });
  try {
    const { job } = await x.call('open_blender', {});
    const l = x.gw.features.blender.jobs.liveOf(job);
    const waits = x.app.testsEnded('3.0.1-test');
    await l.ended;
    // The hub looks again at the app's next message.
    await x.gw.devices.call('laptop', 'ping', {});
    assert.equal(await waits.done, true, 'the app may update');
    assert.match((await x.call('use_blender', { job, code: 'x' })).error, /closed for an update/);
  } finally { await x.close(); }
});

test('left unused it closes like a test copy, and says so', async () => {
  const o = /** @type {{scene: string|null}} */ ({ scene: 'the lamp' });
  const x = await withLaptop({ blender: fakeBlender({ do: saves(o) }), values: [allow('laptop'), mode('laptop', 'both')] });
  try {
    const unused = async () => {
      const { job } = await x.call('open_blender', {});
      const l = x.gw.features.blender.jobs.liveOf(job);
      l.usedAt -= 1000 * 60_000;
      await l.ended;
      return { job, error: (await x.call('use_blender', { job, code: 'x' })).error };
    };
    const { job, error } = await unused();
    assert.match(error, /unused for \d+ min/);
    assert.equal(fs.readFileSync(savedAt(error), 'utf8'), 'the lamp');
    o.scene = null;
    assert.match((await unused()).error, /unused for \d+ min; its scene could not be saved/, 'no agent is left to wait for');
    assert.equal((await x.call('blender_result', { job })).state, 'done');
  } finally { await x.close(); }
});

test('a step goes on through a dropped link and runs once', async () => {
  let runs = 0;
  /** @type {*} */
  let finish;
  const blender = fakeBlender({ do: session((s, p) => { if (s.code !== 'slow') return undefined; runs++; finish = () => p.leave(s.step, { ok: true, result: 7, printed: '', error: null }); return null; }) });
  const x = await withLaptop({ blender, values: [allow('laptop'), mode('laptop', 'both')] });
  try {
    const { job } = await x.call('open_blender', {});
    await x.call('use_blender', { job, code: 'slow', wait_seconds: 0 });
    await waitFor(() => finish, 5000, 'the step to run');
    const at = x.gw.devices.describe('laptop').connectedAt;
    x.dropLink();
    await waitFor(() => { const d = x.gw.devices.describe('laptop'); return d.connected && d.connectedAt !== at; }, 15000, 'the link to come back');
    finish();
    assert.equal((await x.call('use_blender', { job })).result, 7);
    assert.equal(runs, 1);
  } finally { await x.close(); }
});

test('who may use one: the agent that opened it; a job with its own script takes no steps', async () => {
  const x = await withLaptop({ blender: fakeBlender({ do: (p) => (p.args.some((/** @type {string} */ a) => a.endsWith('steps.py')) ? session()(p) : exports(p)) }), values: [allow('laptop'), mode('laptop', 'both')] });
  try {
    const { job } = await x.call('open_blender', {});
    x.gw.router.clients.open('s-other', { name: 'other', version: '1' });
    const other = await x.gw.router.call('use_blender', { intent: 'test', job, code: 'x' }, { session: 's-other' });
    assert.match(other.structuredContent.error, /Only the agent that started/);
    assert.match((await x.call('use_blender', { job, code: 'x' }, 'laptop')).error, /no such job/);
    await x.call('use_blender', { job, close: true });
    const script = await x.call('run_blender', { script: 'x' });
    assert.match((await x.call('use_blender', { job: script.job, code: 'x' })).error, /script of its own/);
    assert.match((await x.call('use_blender', { job: 'ffff', code: 'x' })).error, /no such job/);
  } finally { await x.close(); }
});

test('on_screen works in the Blender a person has open: no slots, one agent at a time, and a clear answer when none is open', async () => {
  /** @type {string[]} */
  const asked = [];
  let open = true;
  const screen = async (/** @type {string} */ code) => {
    asked.push(code);
    if (!open) throw new Error('no Blender with its MCP add-on is open there: someone at that machine opens Blender first');
    if (code.includes('version_string')) return { status: 'ok', result: { version: '5.3.1' } };
    return { status: 'ok', result: { ok: true, result: code.includes('object_count') ? { file: 'lamp.blend', object_count: 1 } : 'moved', printed: '', error: null } };
  };
  const blender = fakeBlender({ screen });
  const x = await withLaptop({ blender, values: [allow('laptop'), mode('laptop', 'both')] });
  try {
    assert.match((await x.call('open_blender', { on_screen: true })).error, /name the machine/);
    const o = await x.call('open_blender', { on_screen: true, machine: 'laptop' });
    assert.deepEqual([o.ok, o.state, o.blender, o.file], [true, 'open', '5.3.1', 'lamp.blend'], o.text);
    assert.equal(x.gw.features.testCopies.copies.blenderSlots('laptop'), 0);
    assert.equal((await x.api('GET', '/devices-map')).body.testCopies[0].slots, 0);
    assert.equal((await x.call('use_blender', { job: o.job, code: 'move()' })).result, 'moved');
    assert.match((await x.call('open_blender', { on_screen: true, machine: 'laptop' })).error, /another agent works in the Blender open there/);
    assert.equal((await x.call('use_blender', { job: o.job, close: true })).state, 'done');
    assert.equal(blender.started.length, 0, 'nothing was started, and nothing was closed');
    assert.match(asked.at(-1) ?? '', /sys\.modules\.pop/);
    // An update only lets go of a person's Blender: nothing is saved or closed in it.
    const again = await x.call('open_blender', { on_screen: true, machine: 'laptop' });
    x.gw.router.holdForUpdate('test', { drain: true });
    await x.gw.features.blender.jobs.liveOf(again.job)?.ended;
    assert.match((await x.call('use_blender', { job: again.job, code: 'x' })).error, /\(closed for an update\)/);
    assert.match(asked.at(-1) ?? '', /sys\.modules\.pop/);
    assert.equal(asked.some((code) => /save_as_mainfile|quit_blender/.test(code)), false);
    assert.deepEqual(x.gw.router.updateHold()?.waitingFor, []);
    x.gw.router.pendingUpdate = null;
    open = false;
    assert.match((await x.call('open_blender', { on_screen: true, machine: 'laptop' })).error, /no Blender with its MCP add-on is open/);
  } finally { await x.close(); }
});

test('Devices has every Blender open there that no job started, and never a job\'s own', async () => {
  const blender = fakeBlender({ do: () => {}, list: async () => [
    { pid: 900_000_001, file: 'x', blend: null, background: true, startedAt: null },
    { pid: 42, file: blender.files[0], blend: 'house.blend', background: false, startedAt: '2026-12-29T18:00:00.000Z' },
  ] });
  const x = await withLaptop({ blender, values: [allow('laptop'), mode('laptop', 'both')] });
  try {
    await x.call('run_blender', { script: 'x', wait_seconds: 0 });
    await waitFor(() => blender.started.length === 1, 5000, 'the job');
    await x.gw.features.blender.jobs.look();
    const m = (await x.api('GET', '/devices-map')).body.machines.find((/** @type {*} */ y) => y.id === 'laptop');
    assert.deepEqual(m.blender.open, [{ id: '42', version: '5.2.0', blend: 'house.blend', background: false, startedAt: '2026-12-29T18:00:00.000Z' }]);
  } finally { await x.close(); }
});

test('the list of open Blenders: Windows asks for details once per Blender, a Mac reads ps; one saying its version is none', async () => {
  let running = '"blender.exe","42","Console","1","2,170,588 K"\n"blender.exe","43","Console","1","9 K"\n';
  let details = 0;
  const win = createBlenderList({ platform: 'win32', ask: async (command, args) => {
    if (command === 'tasklist') return running;
    details++;
    assert.match(decodePowerShell(String(args.at(-1))), /Win32_Process/);
    return JSON.stringify([
      { pid: 42, file: 'C:\\B\\blender.exe', line: '"C:\\B\\blender.exe" "C:\\Users\\kim\\My House.blend"', at: '2026-12-29T18:00:00Z' },
      { pid: 43, file: 'C:\\B\\blender.exe', line: '"C:\\B\\blender.exe" --version', at: null },
    ]);
  } });
  assert.deepEqual(await win(), [{ pid: 42, file: 'C:\\B\\blender.exe', blend: 'My House.blend', background: false, startedAt: '2026-12-29T18:00:00Z' }]);
  await win();
  assert.equal(details, 1);
  running = 'INFO: No tasks are running which match the specified criteria.';
  assert.deepEqual(await win(), []);
  const [mac, ...more] = await createBlenderList({ platform: 'darwin', ask: async () => ' 77  01:02:03 /Applications/Blender 5.3.app/Contents/MacOS/Blender --background -- x.blend\n 78 00:01 /bin/zsh\n' })();
  assert.deepEqual([mac.pid, mac.file, mac.blend, mac.background, more.length], [77, '/Applications/Blender 5.3.app/Contents/MacOS/Blender', null, true, 0]);
  assert.ok(Math.abs(Date.now() - Date.parse(String(mac.startedAt)) - 3_723_000) < 5000);
});
