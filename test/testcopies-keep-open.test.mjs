// testCopies.keepStudioOpen: closing a test copy saves its throwaway file, sends its Studio back to the home screen
// (close_place) and keeps it open; the next copy opens its own fresh file there (open_place), so no Studio starts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { createStudioAccess } from '../src/features/launch/studios.js';
import { createFeature as createSignIn } from '../src/features/signIn/index.js';
import { createFeature as createTestCopies } from '../src/features/testCopies/index.js';
import { baseName } from '../src/machines/placeHost.js';
import { TEST_COPIES_STRAY_CLOSE_MINUTES, TEST_COPIES_WARM_SETTLE_MS } from '../src/constants/testCopies.js';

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

/** Wires FakeStudios to behave like Studio MCP 0.7xx (close_place -> new Start Page id; open_place -> new place id). */
function enablePlaceSwitch(studios, machine = 'agent') {
  let seq = 1;
  const closed = [];
  const opened = [];
  studios.onClosePlace = async (fullId) => {
    closed.push(fullId);
    studios.remove(fullId);
    const spId = `sp-${seq++}`;
    studios.add(machine, { id: spId, name: 'Studio Start Page', noPlace: true });
    return { supported: true, ok: true };
  };
  studios.onOpenInStartPage = async (fullId, spec) => {
    opened.push({ fullId, spec });
    studios.remove(fullId);
    const winId = `warm-win-${seq++}`;
    studios.add(machine, { id: winId, name: spec.file ? baseName(spec.file) : `Place ${spec.placeId}` });
    return { supported: true, ok: true, target_studio_id: `${machine}:${winId}` };
  };
  return { closed, opened };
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
  const signIn = createSignIn({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost } });
  const launch = createLaunch({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, studios: w.studios, signIn: signIn.watch, sleep: w.clock.sleep, findUniverse: async (id) => id } });
  const tc = createTestCopies({
    ...w, now: w.clock.now,
    deps: { launch, signIn: signIn.watch, projects, sleep: w.clock.sleep, fetch: roblox.fetch, credentials: () => ({ apiKey: 'KEY', cookie: 'COOKIE' }), gitState: async () => ({ commit: 'abc123', branch: 'main', uncommittedFiles: 0 }) },
  });
  const open = async (args, callCtx) => (await tc.tools[0].handler(args, callCtx)).structuredContent;
  const close = async (id) => (await launch.tools.find((t) => t.name === 'close_studio').handler({ target_studio_id: id })).structuredContent;
  const sw = enablePlaceSwitch(w.studios, 'agent');
  const sweep = async () => {
    const listedAt = w.clock.now();
    const listed = await w.studios.listAll(['agent']);
    return tc.copies.closeIdle(listed.studios, { machines: ['agent'], listedMachines: listed.listedMachines, listedAt });
  };
  const kept = () => tc.copies.warmWindows();
  const set = (/** @type {string} */ id, /** @type {*} */ value) => w.rules.useValues({ machines: { agent: { ...w.rules.values.machines.agent, [id]: value } } });
  return { ...w, set, host: w.hosts.get('agent'), launch, tc, open, close, sw, sweep, kept };
}

test('a closed copy leaves its Studio on its home screen, and the next copy opens a fresh file in it: no Studio starts or ends', async () => {
  const s = await setup({ maxPerMachine: 1 });
  const r1 = await s.open({ project: 'harbor' });
  assert.equal(r1.ok, true, JSON.stringify(r1));
  const { pid } = s.tc.copies.testCopyOf(r1.opened.target_studio_id);
  const c1 = await s.close(r1.opened.target_studio_id);
  assert.deepEqual([c1.ok, c1.closed], [true, true], JSON.stringify(c1));
  assert.deepEqual(s.studios.saved, [r1.opened.target_studio_id], 'saved first, so Studio asks nothing');
  assert.equal(s.tc.copies.list().length, 0, 'its slot is free');
  assert.equal(s.kept().length, 1);
  const home = s.launch.launcher.openedAs(s.kept()[0].windowId);
  assert.deepEqual([home.launched, home.homeScreen, home.pid], [true, true, pid]);

  const before = s.clock.now();
  const r2 = await s.open({ project: 'harbor' });
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.notEqual(r2.file, r1.file, 'its own fresh file');
  assert.equal(s.sw.opened[0].spec.file, r2.file);
  assert.equal(s.clock.now() - before, 0, 'no wait for the gap between Studio starts');
  assert.equal(s.tc.copies.testCopyOf(r2.opened.target_studio_id).pid, pid);
  assert.equal(s.kept().length, 0);
  assert.deepEqual([s.host.launches.length, s.host.stops.length], [1, 0]);
});

test('a reopened window is told by its file while Studio still lists it without a name', async () => {
  const s = await setup();
  await s.close((await s.open({ project: 'harbor' })).opened.target_studio_id);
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
  assert.deepEqual([s.host.launches.length, s.host.stops.length], [1, 0]);
});

test('a large place that keeps Studio quiet for 40 s, or a window listed under another id than Studio named, still counts as reopened', async () => {
  for (const [wait, otherId] of [[40_000, false], [0, true]]) {
    const s = await setup();
    await s.close((await s.open({ project: 'harbor' })).opened.target_studio_id);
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
    assert.deepEqual([s.host.launches.length, s.host.stops.length], [1, 0]);
  }
});

test('one Studio takes copy after copy, with no limit of its own', async () => {
  const s = await setup({ maxPerMachine: 1 });
  for (let i = 0; i < 25; i++) {
    const r = await s.open({ project: 'harbor' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal((await s.close(r.opened.target_studio_id)).closed, true);
  }
  assert.deepEqual([s.host.launches.length, s.host.stops.length, s.kept().length], [1, 0, 1]);
});

test('one kept Studio for each test copy at once, and a lower limit ends the extra ones', async () => {
  const s = await setup({ maxPerMachine: 3 });
  const open = [];
  for (let i = 0; i < 3; i++) open.push(await s.open({ project: 'harbor' }));
  for (const r of open) await s.close(r.opened.target_studio_id);
  assert.equal(s.kept().length, 3);
  assert.equal(s.host.stops.length, 0);
  const again = await s.open({ project: 'harbor' });
  assert.equal(s.kept().length, 2, 'open and kept together never pass the limit');
  await s.close(again.opened.target_studio_id);
  s.set('testCopies.maxPerMachine', 1);
  await s.sweep();
  assert.deepEqual([s.kept().length, s.host.stops.length], [1, 2]);
});

test('a kept Studio stays open while nobody uses it, and an unused copy leaves its Studio open too', async () => {
  const s = await setup({ idleCloseMinutes: 5 });
  await s.open({ project: 'harbor' });
  await s.sweep();
  s.clock.advance(6 * MINUTE);
  const closed = await s.sweep();
  assert.equal(closed.length, 1, 'the unused copy is closed');
  assert.equal(s.kept().length, 1);
  for (let i = 0; i < 12; i++) { s.clock.advance(60 * MINUTE); await s.sweep(); }
  assert.deepEqual([s.kept().length, s.host.stops.length], [1, 0], 'twelve hours later it is still there, and never a stray');
  const r = await s.open({ project: 'harbor' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(s.host.launches.length, 1);
});

test('a copy in a Studio kept for more than a day stays the gateway\'s copy', async () => {
  const s = await setup({ maxPerMachine: 1 });
  await s.close((await s.open({ project: 'harbor' })).opened.target_studio_id);
  s.clock.advance(30 * 60 * MINUTE);
  const r = await s.open({ project: 'harbor' });
  assert.equal(s.tc.copies.list().length, 1);
  assert.equal(s.tc.copies.testCopyOf(r.opened.target_studio_id)?.file, r.file);
  assert.equal((await s.close(r.opened.target_studio_id)).closed, true);
  assert.deepEqual([s.host.launches.length, s.host.stops.length], [1, 0]);
});

test('testCopies.keepStudioOpen off: copies end their Studio, and turning it off ends the kept ones', async () => {
  const off = await setup({ keep: false });
  await off.close((await off.open({ project: 'harbor' })).opened.target_studio_id);
  assert.deepEqual([off.kept().length, off.host.stops.length, off.sw.closed.length], [0, 1, 0]);

  const s = await setup();
  await s.close((await s.open({ project: 'harbor' })).opened.target_studio_id);
  s.set('testCopies.keepStudioOpen', false);
  await s.sweep();
  assert.deepEqual([s.kept().length, s.host.stops.length], [0, 1]);
});

test('the machine leaving playtests, or the gateway stopping, ends the kept Studios', async () => {
  const s = await setup();
  await s.close((await s.open({ project: 'harbor' })).opened.target_studio_id);
  s.set('machines.mode', 'developer');
  await s.sweep();
  assert.deepEqual([s.kept().length, s.host.stops.length], [0, 1]);

  const stopping = await setup();
  await stopping.close((await stopping.open({ project: 'harbor' })).opened.target_studio_id);
  await stopping.tc.stop();
  assert.deepEqual([stopping.kept().length, stopping.host.stops.length], [0, 1]);
});

test('Studio still closing its last place: open_place is asked again, not given up', async () => {
  const s = await setup();
  await s.close((await s.open({ project: 'harbor' })).opened.target_studio_id);
  const real = s.studios.onOpenInStartPage;
  let refused = 0;
  s.studios.onOpenInStartPage = async (id, spec) => (refused++ < 2 ? { supported: true, ok: false, error: 'Failed to open the place: GetPlaceInfoFailure: Does not meet open place requirements' } : real(id, spec));
  assert.equal((await s.open({ project: 'harbor' })).ok, true);
  assert.deepEqual([refused, s.host.launches.length], [3, 1]);
});

test('the copy gets the id Studio names, not the old one that still answers for a few seconds', async () => {
  const s = await setup();
  await s.close((await s.open({ project: 'harbor' })).opened.target_studio_id);
  s.studios.onOpenInStartPage = async (id, spec) => {
    const old = s.studios.get(id);
    Object.assign(old, { name: baseName(spec.file), noPlace: false });
    void s.clock.sleep(2_000).then(() => { s.studios.remove(id); s.studios.add('agent', { id: 'renamed', name: baseName(spec.file) }); });
    return { supported: true, ok: true, target_studio_id: 'agent:renamed' };
  };
  const r = await s.open({ project: 'harbor' });
  assert.equal(r.opened.target_studio_id, 'agent:renamed', JSON.stringify(r));
});

test('the home screen is taken only once its id has settled, and never one of two', async () => {
  const s = await setup();
  const r = await s.open({ project: 'harbor' });
  const id = r.opened.target_studio_id;
  s.studios.onClosePlace = async () => {
    s.studios.remove(id);
    s.studios.add('agent', { id: 'first', name: 'first', noPlace: true });
    void s.clock.sleep(TEST_COPIES_WARM_SETTLE_MS / 2).then(() => { s.studios.remove('agent:first'); s.studios.add('agent', { id: 'second', name: 'second', noPlace: true }); });
    return { supported: true, ok: true };
  };
  await s.close(id);
  assert.equal(s.kept()[0]?.windowId, 'agent:second');

  // Someone opens Studio by hand at the same moment: nobody can tell which is the copy's, so the copy's process ends.
  const two = await setup();
  const c = await two.open({ project: 'harbor' });
  const { pid } = two.tc.copies.testCopyOf(c.opened.target_studio_id);
  const real = two.studios.onClosePlace;
  two.studios.onClosePlace = async (x) => { two.studios.add('agent', { id: 'theirs', name: 'theirs', noPlace: true }); return real(x); };
  assert.equal((await two.close(c.opened.target_studio_id)).closed, true);
  assert.deepEqual([two.kept().length, two.host.stops.map((x) => x.pid)], [0, [pid]]);
});

test('any step that fails ends the Studio as before; a kept Studio that opens nothing gives way to a new one', async () => {
  for (const [name, spoil] of /** @type {[string, (s: *, id: string) => void][]} */ ([
    ['save', (s, id) => { s.studios.get(id).saveStatus = 'Failed'; }],
    ['close', (s) => { s.studios.onClosePlace = async () => ({ supported: true, ok: false, error: 'busy' }); }],
    ['no home screen', (s) => { s.studios.onClosePlace = async (id) => { s.studios.remove(id); return { supported: true, ok: true }; }; }],
  ])) {
    const s = await setup();
    const r = await s.open({ project: 'harbor' });
    spoil(s, r.opened.target_studio_id);
    assert.equal((await s.close(r.opened.target_studio_id)).closed, true, name);
    assert.deepEqual([s.kept().length, s.host.stops.length], [0, 1], name);
  }
  const s = await setup({ maxPerMachine: 1 });
  await s.close((await s.open({ project: 'harbor' })).opened.target_studio_id);
  const [{ pid }] = s.kept();
  s.studios.onOpenInStartPage = async () => ({ supported: true, ok: false, error: 'The requested `studio_id` is not connected' });
  const r2 = await s.open({ project: 'harbor' });
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.deepEqual([s.host.launches.length, s.host.stops.map((x) => x.pid), s.kept().length], [2, [pid], 0]);
});

test('a kept Studio whose window leaves the list is let go once it stays away', async () => {
  const s = await setup();
  await s.close((await s.open({ project: 'harbor' })).opened.target_studio_id);
  s.clock.advance(MINUTE);
  s.studios.remove(s.kept()[0].windowId);
  await s.sweep();
  assert.equal(s.kept().length, 1, 'a short gap in the list is not the end of it');
  s.clock.advance(TEST_COPIES_STRAY_CLOSE_MINUTES * MINUTE);
  await s.sweep();
  assert.deepEqual([s.kept().length, s.host.stops.length], [0, 1]);
});

test('Studio access: reads the home screen from the list, and the id open_place names', async () => {
  const s = await setup();
  const answers = {
    list_roblox_studios: { studios: [{ id: 'a', name: null, state: 'Place is not open' }, { id: 'b', name: 'x.rbxl', state: '- Current Studio Mode: Edit' }] },
    open_place: { opened: true, studio_id: 'c' }, close_place: { closed: true },
  };
  const props = { properties: { studio_id: {} } };
  const backends = new Map([
    ['old', { tools: [{ name: 'save_place', inputSchema: props }], call: async () => ({ content: [] }) }],
    ['new', { tools: [{ name: 'open_place', inputSchema: props }, { name: 'close_place', inputSchema: props }], call: async (/** @type {string} */ name) => ({ content: [{ type: 'text', text: JSON.stringify(answers[name]) }] }) }],
  ]);
  const access = createStudioAccess({ router: { backends }, rules: s.rules });
  assert.deepEqual([access.supportsPlaceSwitch('old'), access.supportsPlaceSwitch('new')], [false, true]);
  assert.deepEqual((await access.listOn('new')).map((w) => Boolean(w.noPlace)), [true, false]);
  assert.deepEqual(await access.openInStartPage('new:a', { file: '/x.rbxl' }), { supported: true, ok: true, target_studio_id: 'new:c' });
  assert.deepEqual(await access.closePlace('old:a'), { supported: false });
  assert.deepEqual(await access.closePlace('new:a'), { supported: true, ok: true });
});
