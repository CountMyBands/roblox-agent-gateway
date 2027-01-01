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
import { RuleRefusal } from '../src/rules/decision.js';

const V2_COPY = '/Users/tester/.rag/places/jungle-base-20261203-041302.rbxl';

async function setup({ mode = 'observe', maxPerMachine } = {}) {
  const w = await createFakeWorld({ values: { machines: { agent: { 'machines.mode': 'both', ...(maxPerMachine ? { 'testCopies.maxPerMachine': maxPerMachine } : {}) } } } });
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
