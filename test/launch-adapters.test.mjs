// The adapters under open_place and close_studio: the default StudioAccess
// over real router backends (against the mock Studio MCP server), the place
// host resolver, the real place hosts without a process runner, and how a
// machine's OS is told.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mockMachine, startGateway } from './helpers.mjs';
import { createStudioAccess } from '../src/features/launch/studios.js';
import { NotYetPorted, createPlaceHost, isTestCopyFile, osOf, placeHostResolver, sameFile } from '../src/machines/placeHost.js';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createRegistry } from '../src/rules/catalog/index.js';

test('the default StudioAccess lists, reads modes and passes studio_id through the backends', async () => {
  const g = await startGateway([mockMachine('win', { MOCK_STUDIOS: JSON.stringify([{ id: 'a', name: 'Hollow (placeId: 9)' }, { id: 'b', name: 'Copy.rbxl' }]) })]);
  try {
    const studios = createStudioAccess({ router: g.gw.router, rules: g.gw.rules });
    const listed = await studios.listOn('win');
    assert.deepEqual(listed, [{ target_studio_id: 'win:a', name: 'Hollow (placeId: 9)' }, { target_studio_id: 'win:b', name: 'Copy.rbxl' }]);
    assert.equal(await studios.placeIdOf('win:a'), 9);
    assert.equal(await studios.placeIdOf('win:b'), null);
    assert.deepEqual(studios.identityOf('win:b'), { placeId: null, file: 'Copy.rbxl', names: [] });
    assert.deepEqual(await studios.mode('win:a'), { mode: 'Edit', available: ['Edit'] });
    assert.equal(await studios.mode('win:zzz'), null);
    const read = await studios.editState('win:a');
    assert.ok('report' in read, JSON.stringify(read)); // the mock echoes JSON, which has no undo fields
    const all = await studios.listAll(['win']);
    assert.deepEqual([...all.listedMachines], ['win']);
    await assert.rejects(studios.listOn('mars'), /no machine is named 'mars'/);
  } finally {
    await g.close();
  }
});

test('a machine that lists no tools and answers its Studio list with an error has no Studio open; with tools listed the error stands (edu 2026-12-25)', async () => {
  const error = { content: [{ type: 'text', text: 'Unable to reach Roblox Studio right now.' }], isError: true };
  const backend = { tools: [], call: async () => error };
  const studios = createStudioAccess({ router: { backends: new Map([['home', backend]]) }, rules: createRegistry() });
  assert.deepEqual(await studios.listOn('home'), []);
  backend.tools = [{ name: 'execute_luau' }];
  await assert.rejects(studios.listOn('home'), /Unable to reach Roblox Studio/);
  // A call that never answers is still a failed check.
  Object.assign(backend, { tools: [], call: async () => { throw new Error('Request timed out'); } });
  await assert.rejects(studios.listOn('home'), /timed out/);
});

test("without a process runner the real place hosts refuse (NotYetPorted, naming the v2 code); osOf tells each machine's OS", async () => {
  const machine = { id: 'agent', os: 'mac', transport: { kind: /** @type {const} */ ('device'), command: '', args: [] } };
  const host = createPlaceHost({ machine, os: 'mac' });
  await assert.rejects(host.listStudioProcesses(), (e) => e instanceof NotYetPorted && /lib\/place-hosts\.js:472/.test(e.message));
  await assert.rejects(host.launch({ file: '/x.rbxl' }, { background: true }), /macLaunchScript/);
  const rules = createRegistry();
  assert.equal(osOf(machine, rules, true), 'mac');
  assert.equal(osOf({ id: 'igloo', os: 'windows', transport: { kind: 'device', command: '', args: [] } }, rules, true), 'windows');
  assert.equal(osOf({ id: 'odd', transport: { kind: 'device', command: '', args: [] } }, rules, true), null, 'a paired machine that never said its OS');
  rules.useValues({ machines: { agent: { 'machines.os': 'windows' } } });
  assert.equal(osOf(machine, rules, true), 'windows');
});

test('the resolver refuses unknown machines and an OS it cannot tell, and caches hosts', async () => {
  const w = await createFakeWorld({ machines: [{ id: 'win' }, { id: 'odd', remote: true }] });
  const resolve = placeHostResolver({ router: w.router, rules: w.rules });
  assert.equal(resolve('mars').problem.rule, 'machines.enabled');
  assert.equal(resolve('odd').problem.rule, 'machines.os');
  const a = resolve('win');
  assert.equal(a.label, 'win label');
  assert.equal(resolve('win').host, a.host);
});

test('what counts as a test copy', () => {
  assert.ok(isTestCopyFile('C:\\Users\\me\\AppData\\Local\\RAG\\places\\harbor-20261204-120000.v3.rbxl'));
  assert.ok(isTestCopyFile('/Users/me/.rag/places/harbor-2-20261204-120000.v3.rbxl'));
  assert.ok(isTestCopyFile('C:\\data\\places\\copies\\harbor-20261204-120000.v3.rbxl'));
  assert.equal(isTestCopyFile('C:\\Users\\me\\Games\\Hollow.rbxl'), false);
  assert.ok(isTestCopyFile('/Users/me/.rag/places/harbor-20261204-120000.v3.rbxlx'), 'a copy of an XML place is a copy too, so the sweeps clear it (the user, 2026-12-08)');
  assert.equal(isTestCopyFile('/Users/me/.rag/places/harbor-20261204-120000.rbxlx'), false);
  // v2's copies, in the same folders, are never v3's (TEST_COPIES_FILE_ENDING).
  assert.equal(isTestCopyFile('/Users/alex/.rag/places/jungle-base-20261203-041302.rbxl'), false);
  assert.equal(isTestCopyFile('C:\\Users\\me\\AppData\\Local\\RAG\\places\\harbor-2-20261204-120000.rbxl'), false);
  assert.ok(sameFile('C:\\A\\b.rbxl', 'c:/a/B.rbxl'));
});

test('StudioAccess.openInStartPage reports unsupported on older Studio MCP and calls native open_place with studio_id + place_id/file_path when offered', async () => {
  const gOld = await startGateway([mockMachine('win', { MOCK_STUDIOS: JSON.stringify([{ id: 'sp', name: 'Start Page' }]) })]);
  try {
    const studios = createStudioAccess({ router: gOld.gw.router, rules: gOld.gw.rules });
    assert.deepEqual(await studios.openInStartPage('win:sp', { placeId: 42 }), { supported: false });
  } finally {
    await gOld.close();
  }

  const gNew = await startGateway([mockMachine('win', { MOCK_STUDIO_MCP_V2: '1', MOCK_STUDIOS: JSON.stringify([{ id: 'sp', name: 'Start Page' }]) })]);
  try {
    const studios = createStudioAccess({ router: gNew.gw.router, rules: gNew.gw.rules });
    assert.deepEqual(await studios.openInStartPage('win:sp', { placeId: 42, universeId: 7 }), { supported: true, ok: true, target_studio_id: 'win:sp' });
    assert.deepEqual(await studios.openInStartPage('win:sp', { file: 'C:\\tmp\\copy.rbxl' }), { supported: true, ok: true, target_studio_id: 'win:sp' });
  } finally {
    await gNew.close();
  }
});
