// testCopies.keepStudioOpen: closing a test copy ends its Studio, and an empty one starts and waits on its home screen;
// the next copy opens its own fresh file there (open_place).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createFeature as createStatus } from '../src/features/status/index.js';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { createStudioAccess } from '../src/features/launch/studios.js';
import { createFeature as createSignIn } from '../src/features/signIn/index.js';
import { createFeature as createTestCopies } from '../src/features/testCopies/index.js';
import { baseName } from '../src/machines/placeHost.js';
import { TEST_COPIES_EMPTY_STUDIO_READY_MS, TEST_COPIES_EMPTY_STUDIO_SETTLE_MS, TEST_COPIES_STRAY_CLOSE_MINUTES, TEST_COPIES_STRAY_MIN_AGE_MINUTES } from '../src/constants/testCopies.js';

const PLACE = 555;
const MINUTE = 60 * 1000;

function fakeRoblox() {
  const fetch = async (url) => {
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (String(url).includes('apis.roblox.com/asset-delivery-api')) return json({ location: `https://cdn.test/place/${url.split('/').pop()}` });
    if (String(url).startsWith('https://cdn.test/place/')) return new Response(Buffer.from(`<roblox place ${url.split('/').pop()} bytes>`));
    return json({}, 404);
  };
  return { fetch };
}

/** Studio's open_place on a home screen: the window gets a new id and shows the file, in the same process. */
function enableOpenPlace(studios, host, machine = 'agent') {
  let seq = 1;
  const opened = [];
  studios.onOpenInStartPage = async (fullId, spec) => {
    opened.push({ fullId, spec });
    const pid = host.windowPids.get(fullId.slice(machine.length + 1));
    studios.remove(fullId);
    const winId = `warm-win-${seq++}`;
    host.windowPids.set(winId, pid);
    if (host.processes.has(pid)) host.processes.get(pid).title = `${spec.file ? spec.file : `Place ${spec.placeId}`} - Roblox Studio`;
    studios.add(machine, { id: winId, name: spec.file ? baseName(spec.file) : `Place ${spec.placeId}` });
    return { supported: true, ok: true, target_studio_id: `${machine}:${winId}` };
  };
  return { opened };
}

async function setup(o = {}) {
  const values = {
    machines: {
      agent: {
        'machines.mode': 'playtest',
        'studio.launch.gapMs': 15_000,
        ...(o.maxPerMachine !== undefined ? { 'testCopies.maxPerMachine': o.maxPerMachine } : {}),
        ...(o.keep !== undefined ? { 'testCopies.keepStudioOpen': o.keep } : {}),
        ...(o.idleCloseMinutes !== undefined ? { 'testCopies.idleCloseMinutes': o.idleCloseMinutes } : {}),
      },
    },
  };
  const w = await createFakeWorld({ values, ...o });
  w.router.mode = 'full';
  const repo = fs.mkdtempSync(path.join(w.dataDir, 'repo-'));
  fs.writeFileSync(path.join(repo, 'default.project.jsonc'), '{"name":"Hollow Game","servePlaceIds":[555]}\n');
  const projects = {
    find: (p) => (p === 'harbor' ? { project: { id: 'harbor', name: 'Hollow Game', projectPath: path.join(repo, 'default.project.jsonc') } } : { error: `No Rojo project '${p}'.` }),
    list: () => [{ id: 'harbor', name: 'Hollow Game' }],
  };
  const roblox = fakeRoblox();
  const host = w.hosts.get('agent');
  const startPageWindowOf = async (/** @type {string} */ machine, /** @type {number} */ pid) => (w.studios.windows.get(machine) ?? []).filter((x) => x.noPlace && host.windowPids.get(x.id) === pid).map((x) => `${machine}:${x.id}`)[0] ?? null;
  const signIn = createSignIn({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost } });
  const launch = createLaunch({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, studios: w.studios, signIn: signIn.watch, sleep: w.clock.sleep, findUniverse: async (id) => id, startPageWindowOf } });
  const tc = createTestCopies({
    ...w, now: w.clock.now,
    deps: { launch, signIn: signIn.watch, projects, sleep: w.clock.sleep, fetch: roblox.fetch, credentials: () => ({ apiKey: 'KEY', cookie: 'COOKIE' }), gitState: async () => ({ commit: 'abc123', branch: 'main', uncommittedFiles: 0 }) },
  });
  const open = async (args, callCtx) => (await tc.tools[0].handler(args, callCtx)).structuredContent;
  const close = async (id) => (await launch.tools.find((t) => t.name === 'close_studio').handler({ target_studio_id: id })).structuredContent;
  const sw = enableOpenPlace(w.studios, host);
  const sweep = async () => {
    const listedAt = w.clock.now();
    const listed = await w.studios.listAll(['agent']);
    return tc.copies.closeIdle(listed.studios, { machines: ['agent'], listedMachines: listed.listedMachines, listedAt });
  };
  const kept = () => tc.copies.warmWindows();
  const set = (/** @type {string} */ id, /** @type {*} */ value) => w.rules.useValues({ machines: { agent: { ...w.rules.values.machines.agent, [id]: value } } });
  /** Lets background work run for this many seconds of the fake clock. */
  const pass = async (/** @type {number} */ secs) => { for (let i = 0; i < secs; i++) await w.clock.sleep(1000); };
  /** One copy opened and closed, and its empty Studio up. */
  const once = async () => { const r = await open({ project: 'harbor' }); assert.equal(r.ok, true, JSON.stringify(r)); await close(r.opened.target_studio_id); await pass(40); return r; };
  const homes = () => host.launches.filter((l) => l.spec.startPage).length;
  return { ...w, startPageWindowOf, set, host, launch, tc, open, close, sw, sweep, kept, pass, once, homes };
}

test('a closed copy ends its Studio and an empty one starts in its stead; the next copy opens a fresh file in it', async () => {
  const s = await setup({ maxPerMachine: 1 });
  const r1 = await s.open({ project: 'harbor' });
  const { pid } = s.tc.copies.testCopyOf(r1.opened.target_studio_id);
  const c1 = await s.close(r1.opened.target_studio_id);
  assert.deepEqual([c1.ok, c1.closed, c1.pid], [true, true, pid], JSON.stringify(c1));
  assert.deepEqual(s.host.stops.map((x) => x.pid), [pid], 'the used Studio ends');
  assert.equal(s.tc.copies.list().length, 0, 'its slot is free');
  await s.pass(40);
  assert.equal(s.kept().length, 1);
  const [warm] = s.kept();
  assert.notEqual(warm.pid, pid, 'a new process');
  const home = s.launch.launcher.openedAs(warm.windowId);
  assert.deepEqual([home.launched, home.homeScreen, home.pid], [true, true, warm.pid]);
  assert.deepEqual([warm.pid, pid].map((p) => s.launch.launcher.isPrewarmed('agent', p)), [true, false], 'Devices lists it under Tasks');
  assert.ok(s.host.launches[1].at - s.host.launches[0].at >= 15_000, 'the gap between Studio starts holds');

  const before = s.clock.now();
  const r2 = await s.open({ project: 'harbor' });
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.notEqual(r2.file, r1.file, 'its own fresh file');
  assert.equal(s.sw.opened[0].spec.file, r2.file);
  assert.equal(s.clock.now() - before, 0, 'no wait: nothing starts');
  assert.equal(s.tc.copies.testCopyOf(r2.opened.target_studio_id).pid, warm.pid);
  assert.deepEqual([s.kept().length, s.host.launches.length], [0, 2]);
  assert.equal(s.launch.launcher.isPrewarmed('agent', warm.pid), false, 'a test copy from now on');
  assert.equal((await s.close(r2.opened.target_studio_id)).pid, warm.pid, 'closed by its pid: its command line names no file');
  assert.ok(s.host.stops.some((x) => x.pid === warm.pid && x.file === r2.file), 'its file is deleted with it');
});

test('every copy gets an empty Studio, never a used one', async () => {
  const s = await setup({ maxPerMachine: 1 });
  const pids = new Set();
  for (let i = 0; i < 8; i++) {
    const r = await s.open({ project: 'harbor' });
    pids.add(s.tc.copies.testCopyOf(r.opened.target_studio_id).pid);
    await s.close(r.opened.target_studio_id);
    await s.pass(40);
  }
  assert.deepEqual([pids.size, s.host.stops.length, s.kept().length, s.homes()], [8, 8, 1, 8]);
  const at = s.host.launches.map((l) => l.at);
  assert.ok(at.every((t, i) => !i || t - at[i - 1] >= 15_000), 'never two starts within the gap');
});

test('a copy asked for while the empty Studio still starts waits for it, and a second one starts its own', async () => {
  const s = await setup({ maxPerMachine: 2 });
  const r1 = await s.open({ project: 'harbor' });
  await s.close(r1.opened.target_studio_id);
  const [a, b] = await Promise.all([s.open({ project: 'harbor' }), s.open({ project: 'harbor' })]);
  assert.deepEqual([a.ok, b.ok], [true, true], JSON.stringify([a, b]));
  assert.deepEqual([s.homes(), s.host.launches.length, s.sw.opened.length], [1, 3, 1]);
  assert.equal(s.kept().length, 0);
});

test('a copy in a Studio that started empty takes its slot, though its process names no file', async () => {
  const s = await setup({ maxPerMachine: 1 });
  await s.once();
  const r = await s.open({ project: 'harbor' });
  const { pid } = s.tc.copies.testCopyOf(r.opened.target_studio_id);
  assert.equal((await s.host.listStudioProcesses()).find((p) => p.pid === pid).file, null);
  const full = await s.open({ project: 'harbor', wait_seconds: 0 });
  assert.notEqual(full.opened?.ok, true, JSON.stringify(full));
  assert.ok(full.ticket, 'it waits for room');
  assert.equal(s.host.launches.length, 2);
  await s.tc.stop();
});

test('a reopened Studio does not hide a newer start: the gap counts from the machine\'s last one', async () => {
  const s = await setup({ maxPerMachine: 4 });
  await s.once();
  s.clock.advance(5 * MINUTE);
  const other = await s.launch.launcher.openStartPage('agent');
  assert.equal(other.ok, true, JSON.stringify(other));
  await s.open({ project: 'harbor' }); // in the empty Studio, started minutes ago
  await s.open({ project: 'harbor' }); // a Studio of its own
  const at = s.host.launches.map((l) => l.at);
  assert.ok(at.at(-1) - at.at(-2) >= 15_000, JSON.stringify(at));
});

test('a reopened window is told by its file while Studio still lists it without a name', async () => {
  const s = await setup();
  await s.once();
  const open = s.studios.onOpenInStartPage;
  s.studios.onOpenInStartPage = async (id, spec) => {
    const res = await open(id, spec);
    const w = s.studios.get(res.target_studio_id);
    Object.assign(w, { name: w.id, file: baseName(spec.file) });
    return res;
  };
  const r = await s.open({ project: 'harbor' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.opened.name, baseName(r.file));
  assert.equal(s.host.launches.length, 2);
});

test('a large place that keeps Studio quiet for 40 s, or a window listed under another id than Studio named, still counts as opened', async () => {
  for (const [wait, otherId] of [[40_000, false], [0, true]]) {
    const s = await setup();
    await s.once();
    const open = s.studios.onOpenInStartPage;
    s.studios.onOpenInStartPage = async (id, spec) => {
      const res = await open(id, spec);
      const w = s.studios.get(res.target_studio_id);
      if (otherId) return { ...res, target_studio_id: 'agent:never-listed' };
      s.studios.remove(res.target_studio_id);
      const at = s.clock.now() + wait;
      const listOn = s.studios.listOn.bind(s.studios);
      s.studios.listOn = async (m) => { if (w && s.clock.now() >= at && !s.studios.get(res.target_studio_id)) s.studios.add('agent', w); return listOn(m); };
      return res;
    };
    const r = await s.open({ project: 'harbor' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.match(r.opened.target_studio_id, /^agent:warm-win-/);
    assert.equal(s.host.launches.length, 2);
  }
});

test('one empty Studio for each test copy at once, and a lower limit ends the extra ones', async () => {
  const s = await setup({ maxPerMachine: 3 });
  const open = [];
  for (let i = 0; i < 3; i++) open.push(await s.open({ project: 'harbor' }));
  for (const r of open) await s.close(r.opened.target_studio_id);
  await s.pass(120);
  assert.equal(s.kept().length, 3);
  const again = await s.open({ project: 'harbor' });
  assert.equal(s.kept().length, 2, 'open and waiting together never pass the limit');
  await s.close(again.opened.target_studio_id);
  await s.pass(40);
  assert.equal(s.kept().length, 3);
  const stops = s.host.stops.length;
  s.set('testCopies.maxPerMachine', 1);
  await s.sweep();
  assert.deepEqual([s.kept().length, s.host.stops.length - stops], [1, 2]);
});

test('an empty Studio stays open while nobody uses it, and an unused copy makes room for one too', async () => {
  const s = await setup({ idleCloseMinutes: 5 });
  await s.open({ project: 'harbor' });
  await s.sweep();
  s.clock.advance(6 * MINUTE);
  assert.equal((await s.sweep()).length, 1, 'the unused copy is closed');
  await s.pass(40);
  assert.equal(s.kept().length, 1);
  for (let i = 0; i < 36; i++) { s.clock.advance(60 * MINUTE); await s.sweep(); }
  assert.deepEqual([s.kept().length, s.host.stops.length], [1, 1], 'a day and a half later it is still there, and never a stray');
  const r = await s.open({ project: 'harbor' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(s.tc.copies.testCopyOf(r.opened.target_studio_id)?.file, r.file);
  assert.equal(s.host.launches.length, 2);
});

test('testCopies.keepStudioOpen off: no empty Studio starts, and turning it off ends the waiting ones', async () => {
  const off = await setup({ keep: false });
  await off.once();
  assert.deepEqual([off.kept().length, off.host.launches.length, off.host.stops.length], [0, 1, 1]);

  const s = await setup();
  await s.once();
  s.set('testCopies.keepStudioOpen', false);
  await s.sweep();
  assert.deepEqual([s.kept().length, s.host.processes.size], [0, 0]);
});

test('the machine leaving playtests, or the gateway stopping, ends the empty Studios, one still starting too', async () => {
  const s = await setup();
  await s.once();
  s.set('machines.mode', 'developer');
  await s.sweep();
  assert.deepEqual([s.kept().length, s.host.processes.size], [0, 0]);

  const waiting = await setup();
  await waiting.once();
  await waiting.tc.stop();
  assert.deepEqual([waiting.kept().length, waiting.host.processes.size], [0, 0]);

  const starting = await setup();
  const r = await starting.open({ project: 'harbor' });
  starting.host.plan.connectAfterMs = 30_000;
  await starting.close(r.opened.target_studio_id);
  while (starting.homes() < 1) await starting.clock.sleep(1000);
  await starting.pass(3);
  assert.equal(starting.host.processes.size, 1);
  await starting.tc.stop();
  await starting.pass(60);
  assert.deepEqual([starting.kept().length, starting.host.processes.size], [0, 0]);
});

test('a machine out of the playtest pool keeps no empty Studio, after a copy or a Blender job, until it is back', async () => {
  const s = await setup({ maxPerMachine: 2 });
  let out = false;
  s.router.outOfPlaytests = () => out;
  await s.once();
  const [warm] = s.kept();
  assert.ok(warm);
  const r = await s.open({ project: 'harbor' });
  await s.pass(40);
  const blender = () => s.tc.copies.claimBlender({ id: 'b', asked: null, purpose: 'Export', machines: () => ({ candidates: ['agent'] }), weight: () => 1 });
  await s.close(r.opened.target_studio_id);
  await s.pass(40);
  assert.equal(s.kept().length, 1);

  out = true;
  const before = s.homes();
  const job = await blender();
  await s.sweep();
  assert.equal(s.kept().length, 0, 'ended: no copy goes there');
  job.release();
  await s.pass(60);
  assert.equal(s.homes(), before, 'none starts once Blender is done');

  out = false;
  await s.once();
  assert.equal(s.kept().length, 1, 'back in the pool: the next copy leaves one again');
});

test('no empty Studio waits while the machine\'s memory is full; one due meanwhile starts once there is room, and one ended for it does not come back by itself', async () => {
  const s = await setup({ maxPerMachine: 2 });
  let full = null;
  s.router.memoryFull = () => full;
  await s.once();
  assert.equal(s.kept().length, 1);
  full = 97;
  await s.sweep();
  assert.equal(s.kept().length, 0, 'the waiting one ends');
  const homes = s.homes();
  full = null;
  for (let i = 0; i < 3; i++) { await s.sweep(); await s.pass(40); }
  assert.equal(s.homes(), homes, 'no starting and ending over and over');

  // The memory reads full from before the used Studio ended, as after every large copy.
  full = 98;
  const r = await s.open({ project: 'harbor' });
  assert.equal(r.ok, true, 'a copy still opens');
  await s.close(r.opened.target_studio_id);
  await s.pass(40);
  await s.sweep();
  assert.equal(s.homes(), homes, 'not while it is full');
  full = null;
  await s.sweep();
  await s.pass(40);
  assert.deepEqual([s.homes(), s.kept().length], [homes + 1, 1], 'it starts once there is room');
  await s.sweep();
  await s.pass(40);
  assert.equal(s.homes(), homes + 1, 'once');
});

test('an empty Studio a gateway that crashed left behind is ended by the next one', async () => {
  const s = await setup();
  await s.once();
  const [{ pid }] = s.kept();
  s.launch.launcher.drain();
  const next = createLaunch({ ...s, now: s.clock.now, deps: { placeHost: s.placeHost, studios: s.studios, sleep: s.clock.sleep, findUniverse: async (/** @type {*} */ id) => id } });
  next.launcher.resumeLeftover();
  await s.pass(3);
  assert.deepEqual([s.host.stops.at(-1).pid, s.host.processes.size], [pid, 0]);
});

test('Studio not ready for a place yet: open_place is asked again, not given up', async () => {
  const s = await setup();
  await s.once();
  const real = s.studios.onOpenInStartPage;
  let refused = 0;
  s.studios.onOpenInStartPage = async (id, spec) => (refused++ < 2 ? { supported: true, ok: false, error: 'Failed to open the place: GetPlaceInfoFailure: Does not meet open place requirements' } : real(id, spec));
  assert.equal((await s.open({ project: 'harbor' })).ok, true);
  assert.deepEqual([refused, s.host.launches.length], [3, 2]);
});

test('the copy gets the id Studio names, not the old one that still answers for a few seconds', async () => {
  const s = await setup();
  await s.once();
  s.studios.onOpenInStartPage = async (id, spec) => {
    const old = s.studios.get(id);
    Object.assign(old, { name: baseName(spec.file), noPlace: false });
    void s.clock.sleep(2_000).then(() => { s.studios.remove(id); s.studios.add('agent', { id: 'renamed', name: baseName(spec.file) }); });
    return { supported: true, ok: true, target_studio_id: 'agent:renamed' };
  };
  const r = await s.open({ project: 'harbor' });
  assert.equal(r.opened.target_studio_id, 'agent:renamed', JSON.stringify(r));
});

test('the home screen counts only once its id has settled, and one never listed is ended', async () => {
  const s = await setup();
  const r = await s.open({ project: 'harbor' });
  const add = s.studios.add.bind(s.studios);
  s.studios.add = (m, w) => {
    const out = add(m, w);
    if (w.noPlace && w.id !== 'second') void s.clock.sleep(TEST_COPIES_EMPTY_STUDIO_SETTLE_MS / 2).then(() => { s.host.windowPids.set('second', s.host.windowPids.get(w.id)); s.studios.remove(`${m}:${w.id}`); add(m, { id: 'second', name: 'second', noPlace: true }); });
    return out;
  };
  await s.close(r.opened.target_studio_id);
  await s.pass(40);
  assert.equal(s.kept()[0]?.windowId, 'agent:second');

  const never = await setup();
  const c = await never.open({ project: 'harbor' });
  never.host.plan.connectAfterMs = null;
  await never.close(c.opened.target_studio_id);
  await never.pass(30 + TEST_COPIES_EMPTY_STUDIO_READY_MS / 1000);
  assert.deepEqual([never.homes(), never.kept().length, never.host.processes.size], [1, 0, 0]);
});

test('Studio opened by hand at the same moment on a machine that answers no pid: neither is taken or ended', async () => {
  const s = await setup();
  const r = await s.open({ project: 'harbor' });
  s.host.plan.reportPid = false;
  const launch = s.host.launch.bind(s.host);
  s.host.launch = async (spec, o) => { s.host.addProcess({ placeId: null, universeId: null, file: null }); return launch(spec, o); };
  await s.close(r.opened.target_studio_id);
  await s.pass(90);
  assert.deepEqual([s.kept().length, s.host.stops.length, s.host.processes.size], [0, 1, 2]);
});

test('an empty Studio that opens nothing gives way to a new one', async () => {
  const s = await setup({ maxPerMachine: 1 });
  await s.once();
  const [{ pid }] = s.kept();
  s.studios.onOpenInStartPage = async () => ({ supported: true, ok: false, error: 'The requested `studio_id` is not connected' });
  const r2 = await s.open({ project: 'harbor' });
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.deepEqual([s.host.launches.length, s.host.stops.at(-1).pid, s.kept().length], [3, pid, 0]);
});

test('an empty Studio whose window leaves the list is let go once it stays away', async () => {
  const s = await setup();
  await s.once();
  s.clock.advance(MINUTE);
  s.studios.remove(s.kept()[0].windowId);
  await s.sweep();
  assert.equal(s.kept().length, 1, 'a short gap in the list is not the end of it');
  s.clock.advance(TEST_COPIES_STRAY_CLOSE_MINUTES * MINUTE);
  await s.sweep();
  assert.deepEqual([s.kept().length, s.host.processes.size], [0, 0]);
});

test('a copy in a Studio that started empty whose window never lists again is closed as a stray', async () => {
  const s = await setup();
  await s.once();
  const r = await s.open({ project: 'harbor' });
  s.studios.remove(r.opened.target_studio_id);
  for (let i = 0; i <= TEST_COPIES_STRAY_CLOSE_MINUTES + TEST_COPIES_STRAY_MIN_AGE_MINUTES + 1; i++) { await s.sweep(); s.clock.advance(MINUTE); }
  assert.deepEqual([s.tc.copies.list().length, s.host.processes.size], [0, 0]);
});

test('Studio access: reads the home screen from the list, and the id open_place names', async () => {
  const s = await setup();
  const answers = {
    list_roblox_studios: { studios: [{ id: 'a', name: null, state: 'Place is not open' }, { id: 'b', name: 'x.rbxl', state: '- Current Studio Mode: Edit' }] },
    open_place: { opened: true, studio_id: 'c' },
  };
  const props = { properties: { studio_id: {} } };
  const backends = new Map([
    ['old', { tools: [{ name: 'save_place', inputSchema: props }], call: async () => ({ content: [] }) }],
    ['new', { tools: [{ name: 'open_place', inputSchema: props }], call: async (/** @type {string} */ name) => ({ content: [{ type: 'text', text: JSON.stringify(answers[name]) }] }) }],
  ]);
  const access = createStudioAccess({ router: { backends }, rules: s.rules });
  assert.deepEqual([access.opensInStartPage('old'), access.opensInStartPage('new')], [false, true]);
  assert.deepEqual((await access.listOn('new')).map((w) => Boolean(w.noPlace)), [true, false]);
  assert.deepEqual(await access.openInStartPage('new:a', { file: '/x.rbxl' }), { supported: true, ok: true, target_studio_id: 'new:c' });
});

/**
 * Someone at that machine opens their own place in the empty Studio that waits there: the same process, a new window id.
 * tells: what still says so: 'title' (Windows), 'studio' (no title, as on a Mac) or 'nothing' (it does not answer either).
 */
function personOpens(s, tells = 'title') {
  const [{ pid, windowId }] = s.kept();
  const title = { title: 'My Map - Roblox Studio', studio: null, nothing: null }[tells];
  Object.assign(s.host.processes.get(pid), { title });
  if (tells === 'title') {
    s.studios.remove(windowId);
    s.host.windowPids.set('person', pid);
    s.studios.add('agent', { id: 'person', name: 'My Map', undo: 'Insert Part' });
  } else Object.assign(s.studios.get(windowId), { name: 'My Map', noPlace: false, undo: 'Insert Part', answers: tells === 'studio' });
  return pid;
}
const stillOpen = (s, pid) => {
  assert.equal(s.host.processes.has(pid), true, 'the Studio with the place in it is still open');
  assert.equal(s.host.stops.some((x) => x.pid === pid), false);
  assert.equal(s.kept().some((w) => w.pid === pid), false, 'it is the person\'s now, not the gateway\'s');
};
const WAYS = {
  'a new copy wants it': async (s) => { const r = await s.open({ project: 'harbor' }); assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(s.host.launches.at(-1).spec.startPage ?? false, false, 'the copy opened in a Studio of its own'); },
  'making room': async (s) => { s.set('testCopies.maxPerMachine', 1); await s.sweep(); },
  'the machine leaves playtests': async (s) => { s.set('machines.mode', 'off'); await s.sweep(); },
  'the setting is turned off': async (s) => { s.set('testCopies.keepStudioOpen', false); await s.sweep(); },
  'Studio is signed out there': async (s) => { s.host.logSignIn('dialog'); await s.open({ project: 'harbor' }); await s.sweep(); },
  'its window left the list': async (s) => { await s.sweep(); s.clock.advance((TEST_COPIES_STRAY_CLOSE_MINUTES + 1) * MINUTE); await s.sweep(); s.clock.advance((TEST_COPIES_STRAY_CLOSE_MINUTES + 1) * MINUTE); await s.sweep(); },
  'the gateway stops': async (s) => { await s.tc.copies.closeAllWarm(); },
};
/** One kept Studio, or two on a machine that will have room for only one. */
async function withKept(way) {
  const s = await setup({ maxPerMachine: way === 'making room' ? 2 : 1 });
  if (way === 'making room') {
    const copies = [await s.open({ project: 'harbor' }), await s.open({ project: 'harbor' })];
    for (const c of copies) await s.close(c.opened.target_studio_id);
    await s.pass(90);
    assert.equal(s.kept().length, 2);
  } else await s.once();
  return s;
}
for (const [way, end] of Object.entries(WAYS)) {
  for (const tells of ['title', 'studio', 'nothing']) {
    // Without a title its window keeps its id here, so it never leaves the list.
    if (way === 'its window left the list' && tells !== 'title') continue;
    test(`a place someone opened in a kept Studio stays open when ${way} (told by ${tells})`, async () => {
      const s = await withKept(way);
      const pid = personOpens(s, tells);
      await end(s);
      stillOpen(s, pid);
    });
  }
  test(`a kept Studio's process number that another Studio got is never ended when ${way}`, async () => {
    const s = await withKept(way);
    const [{ pid, windowId }] = s.kept();
    s.clock.advance(5 * MINUTE);
    s.studios.remove(windowId);
    s.host.addProcess({ pid, title: null });
    await end(s);
    stillOpen(s, pid);
  });
}

test('a place someone is just opening in a kept Studio, which still says none is open, keeps it open', async () => {
  const s = await setup({ maxPerMachine: 1 });
  await s.once();
  const [{ pid }] = s.kept();
  const ask = s.studios.editState.bind(s.studios);
  s.studios.editState = async (id) => { const said = await ask(id); s.host.processes.get(pid).title = 'C:\\Maps\\My Map.rbxl - Roblox Studio'; return said; };
  await s.tc.copies.closeAllWarm();
  stillOpen(s, pid);
});

test('a kept Studio still busy with the copy it took, or that opened it late, ends, on a machine with no titles too, so none pile up', async () => {
  for (const title of ['Roblox Studio', null, 'late']) {
    const s = await setup({ maxPerMachine: 1 });
    await s.once();
    const [{ pid, windowId }] = s.kept();
    s.host.processes.get(pid).title = title === 'late' ? 'Roblox Studio' : title;
    s.studios.onOpenInStartPage = async (_id, spec) => { s.studios.get(windowId).answers = false; if (title === 'late') s.host.processes.get(pid).title = `${spec.file} - Roblox Studio`; return { supported: true, ok: false, error: 'MCP error -32001: Request timed out' }; };
    const r = await s.open({ project: 'harbor' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(s.host.processes.has(pid), false, String(title));
  }
});

test('the machine drops off while a kept Studio opens a copy: once it is back, that Studio ends with the copy in it, a person\'s place in it stays, and more may start', async () => {
  for (const [has, ends] of [['copy', true], ['copy in its log', true], ['nothing', true], ['other', false]]) {
    const s = await setup({ maxPerMachine: 1 });
    await s.once();
    const [{ pid, windowId }] = s.kept();
    const gone = new Error("machine 'agent' is reached through its gateway app, which is not connected to the hub");
    let file = null;
    s.studios.onOpenInStartPage = async (_id, spec) => {
      file = spec.file;
      Object.assign(s.host.failures, { listStudioProcesses: gone, stopStudio: gone, launch: gone });
      s.studios.remove(windowId);
      return { supported: true, ok: false, error: 'MCP error -32000: Connection closed' };
    };
    assert.equal((await s.open({ project: 'harbor' })).ok, false, 'the machine is gone');
    assert.equal(s.host.processes.has(pid), true, has);
    assert.equal(s.tc.copies.emptyStudiosHeld('agent').pid, pid, `${has}: not forgotten`);
    await s.sweep();
    assert.equal(s.tc.copies.emptyStudiosHeld('agent').pid, pid, `${has}: still gone`);

    s.host.failures = {};
    const home = s.host.processes.get(pid);
    if (has === 'copy') home.title = `${file} - Roblox Studio`;
    if (has === 'copy in its log') { home.title = null; s.host.logPlaces.push({ pid, file, placeId: null, log: 'x' }); }
    if (has === 'other') home.title = 'C:\\Maps\\My Map.rbxl - Roblox Studio';
    await s.sweep();
    assert.equal(s.host.processes.has(pid), !ends, has);
    assert.equal(s.tc.copies.emptyStudiosHeld('agent'), null, has);
    await s.once();
    assert.equal(s.kept().length, 1, `${has}: the next one starts`);
  }
});

test('a Studio looked at again later ends only while something names the copy it was asked to open, on the last look too', async () => {
  for (const has of ['a place nothing names', 'a last look that fails']) {
    const s = await setup({ maxPerMachine: 1 });
    await s.once();
    const [{ pid, windowId }] = s.kept();
    const gone = new Error("machine 'agent' is reached through its gateway app, which is not connected to the hub");
    let file = null;
    s.studios.onOpenInStartPage = async (_id, spec) => {
      file = spec.file;
      Object.assign(s.host.failures, { listStudioProcesses: gone, stopStudio: gone, launch: gone });
      return { supported: true, ok: false, error: 'MCP error -32000: Connection closed' };
    };
    await s.open({ project: 'harbor' });
    s.host.failures = {};
    const home = s.host.processes.get(pid);
    const list = s.host.listStudioProcesses.bind(s.host);
    let looks = 0;
    if (has === 'a place nothing names') {
      // A Mac: no title, its log says nothing, and Studio answers that some place is open.
      home.title = null;
      Object.assign(s.studios.get(windowId), { name: 'My Map', noPlace: false, answers: true });
    } else {
      home.title = `${file} - Roblox Studio`;
      s.host.listStudioProcesses = async () => { if (++looks > 1) throw new Error('timed out'); return list(); };
    }
    assert.deepEqual(await s.launch.launcher.lookAtUnknown('agent'), []);
    if (has === 'a last look that fails') assert.equal(looks, 2, 'looked again right before the stop');
    assert.equal(s.host.processes.has(pid), true, `${has}: stays open`);
    assert.equal(s.tc.copies.emptyStudiosHeld('agent').pid, pid, `${has}: still held`);

    // Once something names the copy, it ends.
    s.host.listStudioProcesses = list;
    home.title = `${file} - Roblox Studio`;
    await s.launch.launcher.lookAtUnknown('agent');
    assert.deepEqual([s.host.processes.has(pid), s.tc.copies.emptyStudiosHeld('agent')], [false, null], has);
  }
});

/** A kept Studio on a machine with no window titles that answers nothing as the gateway lets it go: left open, and nothing can tell. */
async function untold() {
  const s = await withKept('the setting is turned off');
  const [kept] = s.kept();
  s.host.processes.get(kept.pid).title = null;
  s.studios.get(kept.windowId).answers = false;
  s.set('testCopies.keepStudioOpen', false);
  await s.sweep();
  s.set('testCopies.keepStudioOpen', true);
  assert.equal(s.host.processes.has(kept.pid), true);
  assert.equal(s.kept().length, 0);
  return { ...s, ...kept };
}
const holds = (s) => s.decisions().filter((d) => d.constant === 'testCopies.TEST_COPIES_UNKNOWN_EMPTY_STUDIO_HOLDS_MORE');

test('while an empty Studio cannot be told, no more start there: copies start their own, and the reason shows', async () => {
  const s = await untold();
  const homes = s.homes();
  for (let i = 0; i < 4; i++) { await s.once(); await s.sweep(); }
  assert.equal(s.homes(), homes, 'none piled up');
  assert.deepEqual([...s.host.processes.keys()], [s.pid]);
  const held = s.tc.copies.emptyStudiosHeld('agent');
  assert.equal(held.pid, s.pid);
  assert.match(held.why, /an empty Studio the gateway started there may still be open, and it cannot tell \(whether a place is open in it could not be told\)/);
  assert.equal(holds(s).length, 1, 'said once');
  const status = createStatus({ ...s, now: s.clock.now, deps: { testCopies: s.tc.copies } }).status.forAgents().machines;
  assert.deepEqual(status.find((m) => m.name === 'agent').emptyStudiosHeld, held);
  assert.ok(status.filter((m) => m.name !== 'agent').every((m) => !('emptyStudiosHeld' in m)), 'per machine');
});

test('an empty Studio that can be told again takes the next copy, and more may start', async () => {
  const s = await untold();
  s.studios.get(s.windowId).answers = true;
  await s.sweep();
  assert.deepEqual([s.kept().map((w) => w.pid), s.tc.copies.emptyStudiosHeld('agent')], [[s.pid], null]);
  const launches = s.host.launches.length;
  const r = await s.open({ project: 'harbor' });
  assert.equal(s.tc.copies.testCopyOf(r.opened.target_studio_id).pid, s.pid);
  assert.equal(s.host.launches.length, launches);
  await s.close(r.opened.target_studio_id);
  await s.pass(40);
  assert.equal(s.kept().length, 1, 'the next one starts as before');
});

test('one that can be told again but is not needed ends', async () => {
  const s = await untold();
  await s.open({ project: 'harbor' });
  s.studios.get(s.windowId).answers = true;
  await s.sweep();
  assert.deepEqual([s.host.processes.has(s.pid), s.kept().length, s.tc.copies.emptyStudiosHeld('agent')], [false, 0, null]);
});

test('one a person opened a place in is theirs, and one closed there is let go: either way more may start', async () => {
  for (const end of ['place', 'closed']) {
    const s = await untold();
    if (end === 'closed') { s.host.processes.delete(s.pid); s.studios.remove(s.windowId); } else Object.assign(s.studios.get(s.windowId), { name: 'My Map', noPlace: false, undo: 'Insert Part', answers: true });
    await s.sweep();
    assert.equal(s.tc.copies.emptyStudiosHeld('agent'), null, end);
    assert.equal(s.host.stops.some((x) => x.pid === s.pid), false);
    assert.equal(s.kept().some((w) => w.pid === s.pid), false);
    await s.once();
    assert.equal(s.kept().length, 1);
  }
});

/** The next gateway on the same data. */
function restarted(s) {
  s.launch.launcher.shutdown();
  const launch = createLaunch({ ...s, now: s.clock.now, deps: { placeHost: s.placeHost, studios: s.studios, sleep: s.clock.sleep, findUniverse: async (id) => id, startPageWindowOf: s.startPageWindowOf } });
  return launch.launcher;
}

test('a gateway restart forgets none: one that could not be told still counts, and one not told at the stop does too', async () => {
  const s = await untold();
  const next = restarted(s);
  assert.deepEqual(next.unknownEmpties('agent').map((u) => u.pid), [s.pid]);
  s.clock.advance(3 * 24 * 60 * MINUTE);
  await next.openStartPage('agent');
  assert.deepEqual(restarted({ ...s, launch: { launcher: next } }).unknownEmpties('agent').map((u) => u.pid), [s.pid], 'nor is it dropped for being old');

  const stop = await withKept('the gateway stops');
  const [{ pid, windowId }] = stop.kept();
  stop.host.processes.get(pid).title = null;
  stop.studios.get(windowId).answers = false;
  await stop.tc.copies.closeAllWarm();
  assert.deepEqual(restarted(stop).unknownEmpties('agent').map((u) => u.pid), [pid]);
});

/** A copy closed, and the machine answers nothing to the start of the empty Studio: did it come up (up)? */
async function unanswered({ up = true, byHand = false } = {}) {
  const s = await setup({ maxPerMachine: 1 });
  const r = await s.open({ project: 'harbor' });
  const launch = s.host.launch.bind(s.host);
  s.host.launch = async (spec, o) => {
    s.host.launch = launch;
    if (up) await launch(spec, o);
    if (byHand) s.host.addProcess({ title: null });
    await s.clock.sleep(30_000);
    throw new Error("'agent' did not answer host.launch within 30 s");
  };
  await s.close(r.opened.target_studio_id);
  await s.pass(60);
  assert.equal(s.kept().length, 0);
  assert.match(s.tc.copies.emptyStudiosHeld('agent').why, /did not answer when it was started/);
  await s.sweep();
  assert.equal(s.kept().length, 0, 'not while another could still come up');
  return s;
}

test('a start the machine never answered for is found once it is sure, and takes the next copy', async () => {
  const s = await unanswered();
  const [pid] = s.host.processes.keys();
  await s.pass(180);
  await s.sweep();
  assert.deepEqual([s.kept().map((w) => w.pid), s.tc.copies.emptyStudiosHeld('agent')], [[pid], null]);
  assert.equal(s.host.processes.size, 1);
});

test('a start that never came up holds nothing for long', async () => {
  const s = await unanswered({ up: false });
  await s.pass(180);
  await s.sweep();
  assert.equal(s.tc.copies.emptyStudiosHeld('agent'), null);
  await s.once();
  assert.equal(s.kept().length, 1);
});

test('Studio opened by hand during an unanswered start: neither is ever touched, also once only one is left', async () => {
  const s = await unanswered({ byHand: true });
  const pids = [...s.host.processes.keys()];
  assert.equal(pids.length, 2);
  await s.pass(180);
  await s.sweep();
  assert.ok(s.tc.copies.emptyStudiosHeld('agent'));
  s.host.processes.delete(pids[0]);
  await s.sweep();
  assert.deepEqual([[...s.host.processes.keys()], s.kept().length], [[pids[1]], 0]);
  s.host.processes.delete(pids[1]);
  await s.sweep();
  assert.equal(s.tc.copies.emptyStudiosHeld('agent'), null);
});
