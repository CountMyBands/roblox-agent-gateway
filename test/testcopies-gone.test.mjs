// Through the whole gateway (real router, studios feature, test copies and
// the dashboard API; mock Studio MCP servers, fake place hosts and windows):
// a test copy whose window goes away without close_studio (it crashed, or
// someone closed it by hand) frees its slot at once (bug hunt G3), and
// gateway_status lists every call in flight, not only Studio calls (G17).
// Nothing reaches a real machine, Studio, Roblox or the network.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mockMachine, startGateway, textOf, tmpDir, waitFor } from './helpers.mjs';
import { FakeClock, FakePlaceHost, FakeStudios } from '../src/machines/placeHostFake.js';

/** @type {Awaited<ReturnType<typeof startGateway>>} */
let g;
let windows;
let hosts;
let placeFile;
/** gitState blocks while this is set, so a call can be caught in flight. */
let hold = null;
let held = null;

before(async () => {
  const files = tmpDir();
  const repo = fs.mkdtempSync(path.join(files, 'repo-'));
  fs.writeFileSync(path.join(repo, 'default.project.json'), JSON.stringify({ name: 'Hollow Game' }));
  placeFile = path.join(files, 'Hollow.rbxl');
  fs.writeFileSync(placeFile, '<roblox place: enough bytes to be a place>');
  const projects = { find: (p) => (p === 'harbor' ? { project: { id: 'harbor', name: 'Hollow Game', projectPath: path.join(repo, 'default.project.json') } } : { error: `No Rojo project '${p}'.` }) };

  const clock = new FakeClock();
  windows = new FakeStudios();
  hosts = new Map([
    ['win', new FakePlaceHost({ machine: 'win', clock, studios: windows, disk: true })],
    ['agent', new FakePlaceHost({ machine: 'agent', os: 'mac', clock, studios: windows })],
  ]);
  g = await startGateway([
    mockMachine('win', { MOCK_STUDIOS: '[]' }),
    mockMachine('agent', { MOCK_STUDIOS: '[]' }),
  ], {
    mode: 'full',
    values: [
      { rule: 'machines.mode', scope: 'machine', target: 'agent', value: 'both' },
      { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'agent', value: 1 },
      // The hub plays by default (hubDefault); here only 'agent' takes copies.
      { rule: 'machines.mode', scope: 'machine', target: 'win', value: 'developer' },
    ],
    deps: {
      placeHost: (machine) => hosts.get(machine) ?? null,
      projects,
      features: {
        launch: { studios: windows, sleep: clock.sleep, findUniverse: async (id) => id },
        testCopies: {
          gitState: async () => { if (hold) { held?.(); await hold; } return null; },
          // Waiting for room would mean the dead copy still held the slot.
          sleep: async () => { throw new Error('waited for room: the slot was never freed'); },
        },
      },
    },
  });
});
after(async () => { await g?.close(); });

const json = (result) => JSON.parse(textOf(result));

test('G3: a test copy that crashes (or is closed by hand) frees its slot at once: the next copy opens without waiting, and the map drops it', async () => {
  const S = g.gw.features.studios.studios;
  const first = json(await g.call('open_test_copy', { project: 'harbor', place_file: placeFile, intent: 'First run' }));
  assert.equal(first.ok, true, JSON.stringify(first));
  const target = first.opened.target_studio_id;
  assert.match(target, /^agent:/);
  // The agent machine's Studio list shows the window (as the router's list does)...
  S.noteListed('agent', [{ id: target.slice('agent:'.length), name: path.basename(first.file) }]);
  assert.deepEqual((await g.api('GET', '/devices-map')).body.testCopies.map((c) => [c.target, c.state]), [[target, 'open']]);

  // ...then Studio dies without close_studio: the process ends and the window leaves the list.
  const host = hosts.get('agent');
  for (const [pid, p] of host.processes) if (p.file === first.file) host.processes.delete(pid);
  windows.remove(target);
  await g.call('list_roblox_studios', { fresh: true }); // the mock lists nothing on 'agent': the studios feature sees the window go

  assert.deepEqual((await g.api('GET', '/devices-map')).body.testCopies, [], 'not left as starting or open');
  assert.equal(g.gw.features.launch.launcher.openedAs(target).outcome, 'closed');
  assert.ok((await g.activity()).some((e) => e.type === 'test-copy' && /left the Studio list .*slot is free/.test(e.message)));

  const second = json(await g.call('open_test_copy', { project: 'harbor', place_file: placeFile, intent: 'Second run' }));
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.machine, 'agent');
  assert.ok(!(await g.activity()).some((e) => e.kind === 'decision' && e.rule === 'testCopies.maxPerMachine'), 'never held or refused for room');
  await g.call('close_studio', { target_studio_id: second.opened.target_studio_id, intent: 'Done' });
});

test('G17: gateway_status lists every call in flight, a gateway tool (open_test_copy) included, not only Studio calls', async () => {
  let release;
  hold = new Promise((resolve) => { release = resolve; });
  const reached = new Promise((resolve) => { held = resolve; });
  const pending = g.call('open_test_copy', { project: 'harbor', place_file: placeFile, intent: 'Slow build' });
  await Promise.race([reached, pending]);
  try {
    const status = json(await g.call('gateway_status', { intent: 'What is running' }));
    const tools = status.activeCalls.map((c) => c.tool);
    assert.ok(tools.includes('open_test_copy'), JSON.stringify(status.activeCalls));
    assert.equal(status.activeCalls.find((c) => c.tool === 'open_test_copy').intent, 'Slow build');
  } finally {
    hold = null;
    release();
  }
  const done = json(await pending);
  assert.equal(done.ok, true, JSON.stringify(done));
  await g.call('close_studio', { target_studio_id: done.opened.target_studio_id, intent: 'Done' });
  await waitFor(async () => !json(await g.call('gateway_status', {})).activeCalls.some((c) => c.tool === 'open_test_copy'), 5000, 'the call to end');
});

test('TEST_COPIES_REFERENCE_COPIES: a copy of a reference place file is a Studio window on the map, named after its file, outside the test-copy count; agents may Play in it', async () => {
  const S = g.gw.features.studios.studios;
  const pyramid = path.join(path.dirname(placeFile), 'Pt 2 Build the Pyramid.rbxl');
  fs.writeFileSync(pyramid, '<roblox place: enough bytes to be a place>');
  const ref = json(await g.call('open_test_copy', { project: 'harbor', place_file: pyramid, intent: 'Pyramid reference captures' }));
  assert.equal(ref.ok, true, JSON.stringify(ref));
  assert.equal(ref.kind, 'reference');
  const target = ref.opened.target_studio_id;
  S.noteListed('agent', [{ id: target.slice('agent:'.length), name: path.basename(ref.file) }]);

  const map = (await g.api('GET', '/devices-map')).body;
  const row = map.studios.find((s) => s.id === target);
  assert.deepEqual([row.kind, row.owner, row.name, row.project, row.purpose], ['reference', 'testCopy', 'Pt 2 Build the Pyramid', null, 'Pyramid reference captures']);
  assert.deepEqual(map.testCopies, [], 'not a test copy on the map');
  assert.deepEqual(map.referenceCopies.map((c) => [c.target, c.kind, c.reference]), [[target, 'reference', 'Pt 2 Build the Pyramid']]);
  const agent = map.machines.find((m) => m.id === 'agent');
  assert.deepEqual([agent.testCopiesOpen, agent.referenceCopiesOpen], [0, 1]);
  const groups = agent.projects.filter((p) => p.studios.includes(target));
  assert.deepEqual(groups.map((p) => [p.key, p.testCopies.length]), [[null, 0]], 'under Studio windows, in no project');
  const listed = json(await g.call('gateway_status', { intent: 'What is open' })).testCopies.find((c) => c.target === target);
  assert.deepEqual([listed.reference, listed.project], ['Pt 2 Build the Pyramid', undefined], 'gateway_status names no game for it');

  // What agents see it as (list_roblox_studios names windows as the snapshot does), and it is still the agent's own copy to Play in.
  const entry = S.snapshot().find((s) => s.target_studio_id === target);
  assert.equal(entry.name, 'Pt 2 Build the Pyramid (reference copy): Pyramid reference captures');
  assert.equal(entry.owner, 'testCopy', 'its agent may Play in it without asking');
  assert.equal(entry.testCopy, true);
  await g.call('close_studio', { target_studio_id: target, intent: 'Done' });
});
