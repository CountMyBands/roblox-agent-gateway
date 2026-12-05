// Observe mode (GATEWAY_MODE, router.mode !== 'full'): nothing in v3 closes a
// Studio, deletes a place file or launches one (parity gate P2). The test-copy
// sweeps, open_place, close_studio, open_test_copy, the launcher's abandoned-copy
// close and every place host the launch feature hands out all stand down, each
// kind recorded once as a Decision naming tools.GATEWAY_MODE. And v2's copies
// (same folders, v2's names) are never v3's test copies, in any mode.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { createFeature as createTestCopies } from '../src/features/testCopies/index.js';
import { isTestCopyFile } from '../src/machines/placeHost.js';
import { RuleRefusal } from '../src/rules/decision.js';
import { startGateway, mockMachine } from './helpers.mjs';

const MIN = 60000;
const V2_COPY = '/Users/tester/.rag/places/jungle-base-20261203-041302.rbxl';

async function setup({ mode = 'observe', maxPerMachine } = {}) {
  const w = await createFakeWorld({ values: { machines: { agent: { 'playtests.allowed': true, ...(maxPerMachine ? { 'testCopies.maxPerMachine': maxPerMachine } : {}) } } } });
  w.router.mode = mode;
  const launch = createLaunch({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, studios: w.studios, sleep: w.clock.sleep, findUniverse: async (id) => id } });
  const tc = createTestCopies({
    ...w, now: w.clock.now,
    deps: {
      launch, projects: { find: () => ({ project: { id: 'harbor', name: 'Hollow' } }) }, gitState: async () => null,
      fetch: async (url) => (String(url).startsWith('https://cdn') ? new Response('<roblox place bytes here>') : Response.json({ location: 'https://cdn/x' })),
      credentials: () => ({ apiKey: 'K' }), sleep: async () => { throw new Error('waited for room'); },
    },
  });
  const tool = (name) => launch.tools.find((t) => t.name === name);
  const observed = () => w.decisions().filter((d) => d.constant === 'tools.GATEWAY_MODE');
  return { ...w, launch, tc, tool, observed, agent: w.hosts.get('agent') };
}

/** Sweeps enough times, far enough apart, that full mode would close every kind of copy. */
async function sweepALot(s) {
  for (let i = 0; i < 6; i++) { await s.tc.copies.sweep(); s.clock.advance(5 * MIN); }
}

test('observe mode: the sweeps close nothing and delete nothing, a stray copy or an idle one, and say so once', async () => {
  // A copy opened while the gateway acted, then the gateway only watches.
  const s = await setup({ mode: 'full' });
  const r = (await s.tc.tools[0].handler({ project: 'harbor', place_id: 1, purpose: 'left open' })).structuredContent;
  assert.equal(r.opened?.status, 'connected', JSON.stringify(r));
  s.router.mode = 'observe';
  // A stray: a test-copy-looking Studio with its file, no listed window.
  const stray = `${s.agent.placesDir}/harbor-20261204-100000.v3.rbxl`;
  s.agent.files.set(stray, Buffer.from('x'));
  s.agent.addProcess({ file: stray }, 3600);
  // And v2's own copy, open beside it.
  s.agent.files.set(V2_COPY, Buffer.from('x'));
  s.agent.addProcess({ file: V2_COPY }, 3600);

  await sweepALot(s);
  assert.deepEqual(await s.tc.copies.closeIdle([{ target_studio_id: r.opened.target_studio_id }], { machines: ['agent'], unresponsive: [{ targetStudioId: r.opened.target_studio_id, since: new Date(0).toISOString(), quarantined: true }] }), []);
  assert.deepEqual(s.agent.stops, [], 'no Studio stopped');
  assert.equal(s.agent.processes.size, 3);
  assert.ok(s.agent.files.has(stray) && s.agent.files.has(V2_COPY) && s.agent.files.has(r.file), 'no file deleted');
  assert.equal(s.tc.copies.list().length, 1, 'the open copy is still listed');
  const sweeps = s.observed().filter((d) => d.detail.kind === 'sweep');
  assert.equal(sweeps.length, 1, 'one Decision, not one per sweep');
  assert.equal(sweeps[0].action, 'skip');
  assert.match(sweeps[0].summary, /Did not sweep test copies.*observe mode/);

  // Back in full mode the same sweep closes them (unchanged behaviour), and still never v2's copy.
  s.router.mode = 'full';
  await sweepALot(s);
  assert.equal(s.agent.files.has(stray), false);
  assert.equal(s.agent.files.has(r.file), false);
  assert.ok(s.agent.files.has(V2_COPY), "v2's copy is kept in full mode too");
  assert.ok([...s.agent.processes.values()].some((p) => p.file === V2_COPY), "v2's copy is still running");
});

test('observe mode: the sweep timers are not started', async () => {
  const s = await setup();
  s.tc.start();
  s.tc.stop();
  const d = s.observed();
  assert.equal(d.length, 1);
  assert.match(d[0].summary, /Did not start the test-copy sweeps/);
  assert.match(d[0].agentText, /observe mode/);
});

test('observe mode: open_place, close_studio, open_test_copy and close_test_copy launch, close and delete nothing', async () => {
  const s = await setup();
  const copy = `${s.agent.placesDir}/harbor-20261204-100000.v3.rbxl`;
  s.agent.files.set(copy, Buffer.from('x'));
  const opened = (await s.tool('open_place').handler({ machine: 'agent', file: copy })).structuredContent;
  assert.equal(opened.status, 'refused');
  assert.match(opened.message, /observe mode.*fixed in code: tools\.GATEWAY_MODE/);
  const again = (await s.tool('open_place').handler({ machine: 'win', place_id: 5 })).structuredContent;
  assert.equal(again.status, 'refused');
  assert.equal(s.agent.launches.length + s.hosts.get('win').launches.length, 0, 'nothing launched');

  s.studios.add('agent', { id: 'c1', name: 'harbor-20261204-100000.v3.rbxl' });
  const pid = s.agent.addProcess({ file: copy }, 600);
  for (const name of ['close_studio', 'close_test_copy']) {
    const closed = (await s.tool(name).handler({ target_studio_id: 'agent:c1', user_studio: true, discard_unsaved: true })).structuredContent;
    assert.equal(closed.ok, false, name);
    assert.equal(closed.reason, 'observe_mode');
  }
  assert.equal((await s.tc.copies.closeCopy('agent:c1')).ok, false);
  const made = (await s.tc.tools[0].handler({ project: 'harbor', place_id: 1 })).structuredContent;
  assert.equal(made.ok, false);
  assert.match(made.error, /Did not make a test copy/);
  assert.ok(s.agent.processes.has(pid));
  assert.ok(s.agent.files.has(copy));
  assert.deepEqual(s.agent.stops, []);
  assert.equal(s.agent.files.size, 1, 'nothing delivered');

  const kinds = s.observed().map((d) => d.detail.kind).sort();
  assert.deepEqual(kinds, ['close', 'launch', 'open_test_copy'], 'one Decision per kind, however many calls');
});

test('observe mode: a test copy launched before, which never connects, is left open with its file', async () => {
  const s = await setup({ mode: 'full' });
  s.agent.plan = { ...s.agent.plan, connectAfterMs: null };
  const copy = `${s.agent.placesDir}/harbor-20261204-100000.v3.rbxl`;
  s.agent.files.set(copy, Buffer.from('x'));
  const r = (await s.tool('open_place').handler({ machine: 'agent', file: copy, wait_seconds: 0 })).structuredContent;
  assert.equal(r.status, 'starting', JSON.stringify(r));
  s.router.mode = 'observe';
  for (let i = 0; i < 2000 && s.launch.launcher.stateOf('agent', copy)?.outcome === 'starting'; i++) await new Promise((done) => setImmediate(done));
  assert.equal(s.launch.launcher.stateOf('agent', copy).outcome, 'open_without_mcp');
  assert.deepEqual(s.agent.stops, []);
  assert.ok(s.agent.files.has(copy));
  assert.deepEqual(s.observed().map((d) => d.detail.kind), ['closeAbandoned']);
});

test('observe mode: every place host the launch feature hands out refuses launch, stopStudio and writePlace (the lowest layer)', async () => {
  const s = await setup();
  const reach = s.launch.hostFor('agent');
  assert.ok('host' in reach);
  const pid = s.agent.addProcess({ file: V2_COPY }, 600);
  for (const call of [() => reach.host.stopStudio(pid, { file: V2_COPY }), () => reach.host.launch({ placeId: 1 }, { background: true }), () => reach.host.writePlace('x-20261204-100000.v3.rbxl', Buffer.from('x'))]) {
    await assert.rejects(call(), (e) => e instanceof RuleRefusal && /tools\.GATEWAY_MODE/.test(e.message));
  }
  await assert.rejects(reach.host.stopStudio(pid), RuleRefusal, 'a second refusal of the same kind still refuses');
  assert.deepEqual(s.agent.stops, []);
  assert.equal(s.agent.launches.length, 0);
  assert.ok(s.agent.processes.has(pid) && s.agent.files.size === 0);
  // Reads still work, and the host keeps its own state (private fields included).
  assert.equal((await reach.host.listStudioProcesses()).length, 1);
  assert.equal(reach.host.os, 'mac');
  assert.deepEqual(s.observed().map((d) => d.detail.kind).sort(), ['host.launch', 'host.stopStudio', 'host.writePlace']);

  s.router.mode = 'full';
  await s.launch.hostFor('agent').host.stopStudio(pid);
  assert.equal(s.agent.processes.has(pid), false, 'full mode: the same host acts');
});

test("v2's copies are never v3's test copies: not swept, not counted, not closed as abandoned, in any mode", async () => {
  assert.equal(isTestCopyFile(V2_COPY), false);
  assert.equal(isTestCopyFile('C:\\Users\\tester\\AppData\\Local\\RAG\\places\\harbor-2-20261204-120000.rbxl'), false);
  assert.equal(isTestCopyFile('C:\\data\\places\\copies\\harbor-20261204-120000.rbxl'), false);

  for (const mode of ['observe', 'full']) {
    const s = await setup({ mode, maxPerMachine: 1 });
    s.agent.files.set(V2_COPY, Buffer.from('x'));
    const pid = s.agent.addProcess({ file: V2_COPY }, 3600);
    await sweepALot(s);
    assert.ok(s.agent.processes.has(pid), mode);
    assert.ok(s.agent.files.has(V2_COPY), mode);
    assert.deepEqual(s.agent.stops, [], mode);
    if (mode === 'full') {
      // It does not take the machine's one copy slot either.
      const r = (await s.tc.tools[0].handler({ project: 'harbor', place_id: 1 })).structuredContent;
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.match(r.file, /\.v3\.rbxl$/);
    }
  }

  // Opened by hand through open_place and never connecting, a v2-named file is not closed as an abandoned test copy.
  const s = await setup({ mode: 'full' });
  s.agent.plan = { ...s.agent.plan, connectAfterMs: null };
  s.agent.files.set(V2_COPY, Buffer.from('x'));
  let r;
  for (let i = 0; i < 10 && r?.status !== 'open_without_mcp'; i++) r = (await s.tool('open_place').handler({ machine: 'agent', file: V2_COPY, wait_seconds: 600 })).structuredContent;
  assert.equal(r.status, 'open_without_mcp', JSON.stringify(r));
  assert.deepEqual(s.agent.stops, []);
  assert.ok(s.agent.files.has(V2_COPY));
});

test('a gateway in observe mode never starts the sweeps', async () => {
  // Explicit: GATEWAY_MODE itself turns full at the cut-over (GATEWAY_RELEASE), and dev runs beside v2 pass observe.
  const g = await startGateway([mockMachine('win')], { mode: 'observe' });
  try {
    assert.equal(g.gw.router.mode, 'observe');
    const entries = await g.activity();
    assert.ok(entries.some((e) => e.kind === 'decision' && e.constant === 'tools.GATEWAY_MODE' && /Did not start the test-copy sweeps/.test(e.summary)));
  } finally {
    await g.close();
  }
});
