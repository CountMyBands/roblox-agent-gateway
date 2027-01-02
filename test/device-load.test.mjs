// How busy each machine is (src/machines/load.js, src/features/deviceLoad): what a machine reads of itself, when it
// counts as overloaded, and what Devices, the tray answer and the panel say of it. It only says so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCardMeter, createLoadMeter, macMemory } from '../src/machines/load.js';
import { createFeature, gauge, settle } from '../src/features/deviceLoad/index.js';
import { machineProblems as healthProblems } from '../src/features/deviceHealth/index.js';
import { HEALTH_LOAD_STALE_MS, HEALTH_STATUS_CHECK_EVERY_MS } from '../src/constants/health.js';
import { mockMachine, startGateway } from './helpers.mjs';

globalThis.location ??= /** @type {*} */ ({ hash: '', pathname: '/', search: '' });
const { blenderIsOpen, blenderRow, blenderSays, buildModel, machineProblems, modeRows, openBlenderRow } = await import('../dashboard/views/devices.js');

const GB = 1024 ** 3;

test('a machine reads its processor between two looks, and its memory', async () => {
  let idle = 0; let user = 0;
  const m = createLoadMeter({ platform: 'win32', cpus: () => [{ times: { idle, user, sys: 0, nice: 0, irq: 0 } }], totalmem: () => 32 * GB, freemem: () => 8 * GB, card: async () => 7, idle: () => 90 });
  assert.deepEqual(await m.read(), { cpuPercent: null, memoryPercent: 75, memoryCritical: false, memoryBytes: 32 * GB, freeBytes: 8 * GB, gpuPercent: 7, idleSeconds: 90 }, 'the first look has nothing to compare with');
  idle += 25; user += 75;
  assert.equal((await m.read()).cpuPercent, 75);
});

test("a Mac's memory is what macOS itself says is left, never os.freemem", async () => {
  const mac = (/** @type {*} */ said) => createLoadMeter({ platform: 'darwin', cpus: () => [], totalmem: () => 24 * GB, freemem: () => 0, mac: async () => said, card: async () => null }).read();
  assert.deepEqual(await mac({ availablePercent: 32, pressure: 2, freeBytes: 3 * GB }), { cpuPercent: null, memoryPercent: 68, memoryCritical: false, memoryBytes: 24 * GB, freeBytes: 3 * GB, gpuPercent: null, idleSeconds: null });
  assert.equal((await mac({ availablePercent: 32, pressure: 4 })).memoryCritical, true);
  assert.equal((await mac(null)).memoryPercent, null, 'unknown, not full');
  assert.equal((await mac(null)).freeBytes, null);

  const level = 'kern.memorystatus_level: 33\nkern.memorystatus_vm_pressure_level: 1\n';
  const sysctl = (/** @type {string} */ out, /** @type {*} */ e = null) => macMemory(/** @type {*} */ ((/** @type {*} */ _c, /** @type {*} */ _a, /** @type {*} */ _o, /** @type {*} */ done) => done(e, out)));
  const pages = 'hw.pagesize: 16384\nvm.page_free_count: 3770\nvm.page_speculative_count: 8532\n';
  assert.deepEqual(await sysctl(`${level}${pages}vm.page_pageable_external_count: 154672\n`), { availablePercent: 33, pressure: 1, freeBytes: (3770 + 8532 + 154672) * 16384 });
  assert.deepEqual(await sysctl(level + pages, new Error('unknown oid')), { availablePercent: 33, pressure: 1, freeBytes: null }, 'a macOS that leaves one out still says how full it is');
  assert.equal(await sysctl('', new Error('timed out')), null);
});

test('how busy the graphics card is: the busiest one, a Mac its own way, and a machine without one is asked once', async () => {
  let asked = 0;
  const meter = (/** @type {string} */ platform, /** @type {*} */ e, out = '') => createCardMeter(platform, /** @type {*} */ ((/** @type {*} */ _c, /** @type {*} */ _a, /** @type {*} */ _o, /** @type {*} */ done) => { asked++; done(e, out); }));
  assert.equal(await meter('win32', null, '4\n73\n')(), 73);
  assert.equal(await meter('darwin', null, '"PerformanceStatistics" = {"Device Utilization %"=61,"Tiler Utilization %"=90}')(), 61);
  assert.equal(await meter('win32', null, '[N/A]\n')(), null);
  asked = 0;
  const none = meter('win32', Object.assign(new Error('no'), { code: 'ENOENT' }));
  assert.deepEqual([await none(), await none(), asked], [null, null, 1]);
});

test('a machine is in use while someone is at it or its graphics card is busy, on every machine alike', async () => {
  const x = feature();
  const calm = { cpuPercent: 10, memoryPercent: 50, memoryCritical: false };
  /** @type {[*, string|null][]} */
  const cases = [[calm, null], [{ ...calm, idleSeconds: 10 }, 'someone is using it'], [{ ...calm, idleSeconds: 300, gpuPercent: 49 }, null], [{ ...calm, idleSeconds: 9999, gpuPercent: 80 }, 'graphics card 80%']];
  for (const [load, inUse] of cases) {
    x.load.laptop = load; x.load.win = load;
    await x.f.readAll();
    assert.deepEqual([x.f.loadOf('laptop')?.inUse, x.f.loadOf('win')?.inUse], [inUse, inUse]);
  }
});

test('a gauge is over once every reading was past for the whole time, and fine at the first that is not', () => {
  const g = gauge();
  settle(g, true, 0, 60); settle(g, true, 59, 60);
  assert.equal(g.over, false);
  settle(g, false, 59.5, 60); settle(g, true, 60, 60);
  assert.equal(g.over, false, 'one calm reading starts it over');
  settle(g, true, 120, 60);
  assert.deepEqual([g.over, g.since], [true, 60]);
  settle(g, false, 130, 60);
  assert.deepEqual([g.over, g.since], [false, null], 'one calm reading clears it');
  settle(g, true, 131, 60); settle(g, true, 190, 60);
  assert.equal(g.over, false, 'and it takes the whole time again');
});

/** A deviceLoad over fakes: win is the hub, laptop a paired machine, old an app with no load.read. */
function feature() {
  let t = 1_000_000;
  /** @type {Record<string, *>} */
  const load = { win: { cpuPercent: 10, memoryPercent: 50, memoryCritical: false }, laptop: { cpuPercent: 10, memoryPercent: 50, memoryCritical: false } };
  const asked = [];
  /** @type {Record<string, number>} */
  const values = { 'health.overload.cpuPercent': 95, 'health.overload.memoryPercent': 95, 'health.overload.seconds': 60, 'health.inUse.minutes': 5, 'health.inUse.gpuPercent': 50 };
  const f = createFeature({
    rules: /** @type {*} */ ({ get: (/** @type {string} */ id) => values[id] }), now: () => t,
    router: { enabled: () => [{ id: 'win' }, { id: 'laptop', remote: true }, { id: 'old', remote: true }] },
    deps: {
      meter: { read: async () => load.win },
      devices: /** @type {*} */ ({
        offers: (/** @type {string} */ id) => ({ ok: id !== 'old' }),
        call: async (/** @type {string} */ id, /** @type {string} */ method, /** @type {*} */ _p, /** @type {*} */ o) => { asked.push([id, method, o]); if (!load[id]) throw new Error('did not answer'); return load[id]; },
      }),
    },
  });
  return { f, load, asked, step: async (/** @type {number} */ ms) => { t += ms; await f.readAll(); }, pass: (/** @type {number} */ ms) => { t += ms; } };
}

test('a machine is overloaded once its processor or memory was full for the whole time, and fine as soon as it is not', async () => {
  const x = feature();
  await x.step(0);
  assert.equal(x.f.loadOf('laptop')?.overloaded, null);
  assert.equal(x.f.loadOf('old'), null, 'an older app says nothing');
  assert.deepEqual(x.asked[0], ['laptop', 'load.read', { quiet: true }], 'a missed reading never marks a machine as not answering');
  x.load.laptop = { cpuPercent: 99, memoryPercent: 97, memoryCritical: false };
  for (let i = 0; i < 4; i++) await x.step(HEALTH_STATUS_CHECK_EVERY_MS);
  assert.equal(x.f.loadOf('laptop')?.overloaded, null, 'not yet');
  await x.step(HEALTH_STATUS_CHECK_EVERY_MS);
  const over = x.f.loadOf('laptop')?.overloaded;
  assert.equal(over?.what, 'processor 99%, memory 97%');
  assert.equal(Date.parse(over?.since ?? ''), 1_000_000 + HEALTH_STATUS_CHECK_EVERY_MS, 'since it filled, not since it was said');
  assert.equal(x.f.loadOf('win')?.overloaded, null);
  x.load.laptop = { cpuPercent: 20, memoryPercent: 97, memoryCritical: false };
  await x.step(HEALTH_STATUS_CHECK_EVERY_MS);
  assert.equal(x.f.loadOf('laptop')?.overloaded?.what, 'memory 97%', 'only what is still full');
  x.load.laptop = { cpuPercent: 20, memoryPercent: 33, memoryCritical: false };
  await x.step(HEALTH_STATUS_CHECK_EVERY_MS);
  assert.equal(x.f.loadOf('laptop')?.overloaded, null, 'gone with the first reading below');
  x.load.laptop = { cpuPercent: 99, memoryPercent: 97, memoryCritical: false };
  for (let i = 0; i < 5; i++) await x.step(HEALTH_STATUS_CHECK_EVERY_MS);
  assert.ok(x.f.loadOf('laptop')?.overloaded);
  // It stops answering: nothing is said from an old reading, and what came before does not count when it is back.
  x.load.laptop = null;
  x.pass(HEALTH_LOAD_STALE_MS + 1);
  await x.f.readAll();
  assert.equal(x.f.loadOf('laptop'), null);
  x.load.laptop = { cpuPercent: 99, memoryPercent: 97, memoryCritical: false };
  await x.step(0);
  assert.equal(x.f.loadOf('laptop')?.overloaded, null);
});

test('Devices says a machine is overloaded, after anything that stops it working', () => {
  const m = { id: 'laptop', label: 'Laptop', enabled: true, connected: true, overloaded: { since: '2026-12-29T10:00:00Z', what: 'memory 97%' } };
  assert.deepEqual(healthProblems(m).map((p) => [p.reason, p.text, p.fix]), [['overloaded', 'Laptop is overloaded: memory 97%.', null]]);
  assert.equal(healthProblems({ ...m, mcpOff: { text: 'off' } })[0].reason, 'mcpOff');
  assert.deepEqual(healthProblems({ ...m, connected: false }).map((p) => p.reason).includes('overloaded'), false);
  const shown = machineProblems({ id: 'laptop', state: 'connected', load: { overloaded: { what: 'memory 97%' } }, problems: [{ key: 'overloaded', text: 'x', fix: null, since: 's' }] });
  assert.deepEqual(shown, [{ key: 'overloaded', level: 'needs', line: 'Overloaded: memory 97%', button: null, since: 's' }]);
  assert.deepEqual(machineProblems({ id: 'laptop', state: 'connected', load: { memoryPercent: 33, overloaded: null }, problems: [{ key: 'overloaded', text: 'x', fix: null, since: 's' }] }), [], 'its load says it is over: gone at once');
});

test("the hub's own load is on Devices, in list_devices and in the tray's answer", async () => {
  let load = { cpuPercent: 12, memoryPercent: 40, memoryCritical: false, memoryBytes: GB };
  const g = await startGateway([mockMachine('win')], { mode: 'full', values: [{ rule: 'health.overload.seconds', value: 1 }], deps: { features: { deviceLoad: { meter: { read: async () => load } } } } });
  try {
    const f = g.gw.features.deviceLoad;
    await f.readAll();
    const map = (await g.api('GET', '/devices-map')).body.machines[0];
    assert.deepEqual([map.load.cpuPercent, map.load.memoryPercent, map.load.overloaded], [12, 40, null]);
    assert.deepEqual((await g.api('GET', '/tray')).body.loads, [{ machine: 'win', label: 'win label', overloaded: null }]);
    assert.equal(g.gw.router.overloaded('win'), false);
    load = { ...load, memoryPercent: 99 };
    await f.readAll();
    await new Promise((r) => setTimeout(r, 1100));
    await f.readAll();
    assert.deepEqual((await g.api('GET', '/tray')).body.loads, [{ machine: 'win', label: 'win label', overloaded: 'memory 99%' }]);
    assert.equal(g.gw.router.overloaded('win'), true, 'the picks see it');
    const listed = (await g.call('list_devices', { intent: 'test' })).content[0].text;
    assert.match(listed, /"load":\s*\{[^}]*"overloaded":\s*\{[^}]*"what":\s*"memory 99%"/, listed);
    assert.match(listed, /"blender":\s*\{\s*"allowed":\s*false/);
  } finally { await g.close(); }
});

test('the machine panel: Can open Blender in every Mode but Off, with what the machine has', () => {
  assert.deepEqual(modeRows('developer', false), { copies: false, places: true, blender: true });
  assert.deepEqual(modeRows('developer', true), { copies: true, places: true, blender: true }, 'its jobs take test slots');
  assert.deepEqual(modeRows('off', true), { copies: false, places: false, blender: false });
  assert.deepEqual([blenderSays({ versions: ['5.2.0', '5.0.0'] }), blenderSays({ versions: [] }), blenderSays({ versions: null }), blenderSays(null)], ['5.2.0, 5.0.0', 'Not installed', '', '']);
});

test('a Blender job is a row of its own in the Tasks box, under no game', () => {
  const job = { target: '', machine: 'laptop', file: '', project: '', purpose: 'Bake the lights', kind: 'test', openedAt: '2026-12-29T10:00:00Z', lastUsedAt: '2026-12-29T10:00:00Z', heldId: 'blender:ab', state: 'blender', slots: 2, blender: { job: 'ab', state: 'running', version: '5.2.0' } };
  const model = buildModel({
    hub: 'win', links: [], studios: [], rojo: [], testCopies: [job],
    machines: [{ id: 'laptop', label: 'Laptop', enabled: true, state: 'connected', testCopiesMax: 3, testCopiesOpen: 2, referenceCopiesOpen: 0, projects: [], reach: { kind: 'device' } }],
  });
  const [box] = model.columns[0].groups;
  assert.deepEqual([box.name, box.count, box.full, box.active], ['Tasks', '2 of 3', false, true]);
  assert.deepEqual(box.rows.map((/** @type {*} */ r) => [r.kind, r.blender, r.id, r.name, r.from]), [['copy', true, 'held:blender:ab', 'Bake the lights', 'Blender 5.2.0 · 2 slots']]);
  assert.equal(blenderRow({ ...job, purpose: null, slots: 1, blender: { job: 'ab', state: 'sending', version: null } }).from, 'Blender · 1 slot');
});

test('a Blender someone opened stays selected while it is open: its row id is found on the map, and gone once it closed', () => {
  const b = { id: 'p1', version: '5.3.1', blend: 'Harbor props.blend', background: false, startedAt: null };
  const { id } = openBlenderRow('igloo', b);
  const map = (/** @type {*[]} */ open) => ({ machines: [{ id: 'orchard' }, { id: 'igloo', blender: { open } }] });
  assert.equal(blenderIsOpen(map([b]), id), true);
  assert.equal(blenderIsOpen(map([]), id), false);
  assert.equal(blenderIsOpen(map([b]), openBlenderRow('orchard', b).id), false, 'the same one on another machine is another');
  assert.equal(blenderIsOpen(null, id), false);
});
