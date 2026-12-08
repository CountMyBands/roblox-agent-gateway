// The whole gateway, wired: every feature module behind the real router and
// MCP endpoint, the dashboard API with its tokens, two mock Studio MCP
// servers (test/mock-studio-backend.mjs), fake place hosts and Studio windows
// for launches (src/machines/placeHostFake.js), a fake Roblox, a fake
// screening provider and the fake keychain. Nothing reaches a real machine,
// Studio, Roblox or the network.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mockMachine, startGateway, textOf, tmpDir } from './helpers.mjs';
import { FakeClock, FakePlaceHost, FakeStudios } from '../src/machines/placeHostFake.js';
import { fakeProvider, fakeRoblox, writePng } from './uploads-fakes.mjs';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';

const PLACE = { placeId: 555, universeId: 777, creatorId: 999, creatorType: 'Group', name: 'Hollow Game' };
const MODEL = 'Claude Test 1';

/** @type {Awaited<ReturnType<typeof startGateway>>} */
let g;
let roblox;
let files;

before(async () => {
  files = tmpDir();
  const repo = fs.mkdtempSync(path.join(files, 'repo-'));
  fs.writeFileSync(path.join(repo, 'default.project.json'), JSON.stringify({ name: 'Hollow Game', servePlaceIds: [PLACE.placeId] }));
  const projects = { find: (p) => (p === 'harbor' ? { project: { id: 'harbor', name: 'Hollow Game', projectPath: path.join(repo, 'default.project.json') } } : { error: `No Rojo project '${p}'.` }) };

  // Roblox: uploads (uploads-fakes) plus place downloads for test copies.
  roblox = fakeRoblox();
  const placeBytes = (id) => new Response(Buffer.from(`<roblox place ${id}: enough bytes to be a place>`));
  roblox.routes.places = (call) => {
    if (call.host === 'apis.roblox.com' && call.path.startsWith('/asset-delivery-api/')) {
      return new Response(JSON.stringify({ location: `https://cdn.test/place/${call.path.split('/').pop()}` }), { headers: { 'content-type': 'application/json' } });
    }
    if (call.host === 'cdn.test') return placeBytes(call.path.split('/').pop());
    return undefined;
  };

  // Launches land in pretend Studio windows on pretend machines.
  const clock = new FakeClock();
  const windows = new FakeStudios();
  const hosts = new Map([
    ['win', new FakePlaceHost({ machine: 'win', clock, studios: windows, disk: true })],
    ['agent', new FakePlaceHost({ machine: 'agent', os: 'mac', clock, studios: windows })],
  ]);

  g = await startGateway([
    mockMachine('win', { MOCK_STUDIOS: '[{"id":"main","name":"Hollow Game"}]', MOCK_PLACES: JSON.stringify({ main: PLACE }) }),
    mockMachine('agent', { MOCK_STUDIOS: '[]' }),
  ], {
    mode: 'full',
    values: [
      { rule: 'playtests.allowed', scope: 'machine', target: 'agent', value: true },
      { rule: 'uploads.autoUpload.images', value: false },
      // The hub plays by default (hubDefault); here only 'agent' takes copies.
      { rule: 'playtests.allowed', scope: 'machine', target: 'win', value: false },
    ],
    deps: {
      fetch: roblox.fetch,
      placeHost: (machine) => hosts.get(machine) ?? null,
      projects,
      features: {
        launch: { studios: windows, sleep: clock.sleep, findUniverse: async (id) => id },
        testCopies: { gitState: async () => ({ commit: 'abc123', branch: 'main', uncommittedFiles: 0 }) },
        uploads: { screeningProvider: fakeProvider(), sleep: async () => {} },
      },
    },
  });
});
after(async () => { await g?.close(); });

const json = (result) => JSON.parse(textOf(result));

test('the catalog: Studio tools, the gateway\'s own tools and the extended Studio tools in one list; hidden ones callable only', async () => {
  const names = (await g.client.listTools()).tools.map((t) => t.name);
  for (const own of ['list_roblox_studios', 'open_place', 'close_studio', 'open_test_copy', 'wait_for_playtest', 'start_stop_play', 'upload_images', 'asset_request_status', 'copy_instance', 'paste_instance', 'insert_instance', 'save_image', 'execute_luau']) {
    assert.ok(names.includes(own), `${own} is listed`);
  }
  assert.ok(!names.includes('close_test_copy'), 'the old name is never listed');
  const play = (await g.client.listTools()).tools.find((t) => t.name === 'start_stop_play');
  assert.ok(play.inputSchema.properties.target_studio_id, 'an extended Studio tool still takes target_studio_id');
  assert.match(play.description, /wait_for_playtest/, 'and carries the gateway\'s description suffix');
  assert.equal(new Set(names).size, names.length, 'no tool is listed twice');
});

test('list_roblox_studios comes from the studios feature, with each Studio\'s place', async () => {
  const listed = json(await g.call('list_roblox_studios', {}));
  assert.deepEqual(listed.studios.map((s) => s.target_studio_id), ['win:main']);
  assert.equal(listed.studios[0].place?.placeId, PLACE.placeId);
  assert.deepEqual(listed.machines.map((m) => [m.name, m.hub ?? false]), [['win', true], ['agent', false]]);
});

test('the dashboard API needs a token: none is refused (401), a device may read, only the hub may change settings', async () => {
  const none = await g.api('GET', '/devices-map', undefined, { as: null });
  assert.equal(none.status, 401);
  assert.match(none.body.error, /fixed in code: network\.NETWORK_GUARD_DASHBOARD_TOKEN/);
  assert.equal((await g.api('GET', '/activity', undefined, { as: null })).status, 200, 'the read-only feed stays open');
  assert.equal((await g.api('POST', '/devices/nowhere/tokens')).status, 400, 'tokens only for known machines');

  const device = (await g.api('POST', '/devices/agent/tokens')).body.token;
  assert.match(device, /^[0-9a-f]{64}$/);
  assert.equal((await g.api('GET', '/devices-map', undefined, { as: device })).status, 200);
  const write = await g.api('POST', '/settings', { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'agent', value: 2 }, { as: device });
  assert.equal(write.status, 403);
  assert.match(write.body.error, /Only the hub PC itself can do this\. \(fixed in code: devices\.DEVICES_HUB_ONLY_ACTIONS\)/);
  assert.equal((await g.api('GET', '/devices-map', undefined, { as: 'f'.repeat(64) })).status, 401, 'an unknown token is no caller');
});

test('settings: written through the API, read back with where each value comes from, per machine; the hub needs unlock', async () => {
  const w = await g.api('POST', '/settings', { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'agent', value: 2 });
  assert.equal(w.status, 200, w.text);
  assert.deepEqual(w.body.effective, { value: 2, from: 'machine', changed: true });
  const read = await g.api('GET', '/settings');
  assert.equal(read.status, 200);
  assert.equal(read.body.rules.length, 40, 'every rule, and only rules (Playtest order, 2026-12-07; Machine id, 2026-12-07; Sync order, Save the synced Studio first, 2026-12-07)');
  const max = read.body.rules.find((r) => r.id === 'testCopies.maxPerMachine');
  assert.deepEqual(max.machines.agent, { value: 2, from: 'machine', changed: true });
  assert.equal(max.machines.win.from, 'hub default', "the hub's own default (one copy at a time)");
  assert.ok(read.body.rules.every((r) => r.why && r.title && r.type), 'each rule says what it is and why');
  assert.equal((await g.api('GET', '/settings/history')).body.changes.at(-1).by, 'dashboard');

  const locked = await g.api('POST', '/settings', { rule: 'machines.hub', value: 'win' });
  assert.equal(locked.status, 409);
  assert.equal(locked.body.lock, 'machines.MACHINES_HUB_LOCKED');
  const unlocked = await g.api('POST', '/settings', { rule: 'machines.hub', value: 'win', unlock: true });
  assert.equal(unlocked.status, 200, unlocked.text);
  assert.equal(unlocked.body.change.unlocked, 'machines.MACHINES_HUB_LOCKED');
  assert.equal((await g.api('POST', '/settings', { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'agent', value: 'lots' })).status, 400);
  assert.equal((await g.api('POST', '/settings', { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'agent', reset: true })).status, 200);
});

test('keys: saved by the hub through the API, never returning a secret; no accounts routes', async () => {
  // In every upload slot: only a slot's key signs, and the Generic key only with scopes this test can't check (no network).
  const saved = await g.api('POST', '/keys', { label: 'Main', value: 'KEY-GENERAL', uses: ['image', 'audio', 'video', 'model', 'animation', 'gamepass', 'product', 'badge', 'place'] });
  assert.equal(saved.status, 200, saved.text);
  const list = await g.api('GET', '/keys');
  assert.equal(list.body.keys.length, 1);
  assert.ok(!JSON.stringify(list.body).includes('KEY-GENERAL'), 'the key never leaves');
  assert.equal(list.body.keys[0].set, true);
  const device = (await g.api('POST', '/devices/agent/tokens')).body.token;
  for (const [method, route, body] of [['GET', '/keys'], ['POST', '/keys', { value: 'Sneaky' }]]) {
    const refused = await g.api(method, route, body, { as: device });
    assert.equal(refused.status, 403, `${method} ${route}`);
    assert.match(refused.body.error, /DEVICES_HUB_ONLY_ACTIONS/);
  }
  // the user 2026-12-05: no accounts layer.
  assert.equal((await g.api('GET', '/accounts')).status, 404);
});

test('open_test_copy records its purpose from the intent, and the copy appears on the Devices map under its place', async () => {
  const r = await g.call('open_test_copy', { project: 'harbor', intent: 'Verify the edge cleanup fix' });
  const out = json(r);
  assert.equal(out.ok, true, textOf(r));
  assert.equal(out.machine, 'agent');
  assert.equal(out.purpose, 'Verify the edge cleanup fix');
  assert.equal(out.snapshot.via, 'Open Cloud key', 'downloaded with the active account\'s key');
  assert.ok(roblox.calls.some((c) => c.headers['x-api-key'] === 'KEY-GENERAL' && c.path.startsWith('/asset-delivery-api/')));
  assert.equal(out.opened.status, 'connected');
  const target = out.opened.target_studio_id;
  assert.match(target, /^agent:/);

  const map = await g.api('GET', '/devices-map');
  assert.equal(map.status, 200);
  assert.deepEqual(map.body.testCopies.map((c) => [c.target, c.purpose, c.state]), [[target, 'Verify the edge cleanup fix', 'open']]);
  const agent = map.body.machines.find((m) => m.id === 'agent');
  assert.deepEqual(agent.roles, ['playtests']);
  const group = agent.projects.find((p) => p.key === String(PLACE.placeId));
  // file, placeId and project name the copy exactly, so a copy with no window yet never borrows another game's card.
  assert.deepEqual(group.testCopies, [{ target, purpose: 'Verify the edge cleanup fix', state: 'open', file: map.body.testCopies[0].file, placeId: String(PLACE.placeId), project: 'Hollow Game' }]);
  assert.match(group.testCopies[0].file, /hollow-game-.*\.rbxl$/);
  const win = map.body.machines.find((m) => m.id === 'win');
  assert.ok(win.roles.includes('hub'));
  assert.deepEqual(win.projects.find((p) => p.key === String(PLACE.placeId))?.studios, ['win:main'], 'the hub Studio groups by its place');
  assert.deepEqual(map.body.links.map((l) => l.machineId), ['win', 'agent']);

  const playtests = await g.api('GET', '/playtests');
  assert.equal(playtests.body.copies[0].purpose, 'Verify the edge cleanup fix');
  assert.ok(playtests.body.timeline.some((e) => e.type === 'call' && e.tool === 'open_test_copy' && e.intent === 'Verify the edge cleanup fix'));
  const history = await g.api('GET', '/history');
  assert.ok(history.body.calls.some((c) => c.tool === 'open_test_copy'));

  // HEALTH_CLOSED_WINDOW_HIDE_MS: close_studio on the copy takes it off the Devices map and the list at once.
  // TEST_COPIES_FLAG_UNPLAYED: used (a read) but never played in, so Activity says so when it closes; nothing is refused.
  await g.call('execute_luau', { target_studio_id: target, code: 'return 1', intent: 'Read the edge settings' });
  const unplayed = () => g.activity().then((all) => all.filter((e) => e.kind === 'decision' && e.constant === 'testCopies.TEST_COPIES_FLAG_UNPLAYED'));
  assert.equal((await unplayed()).length, 0);
  const closed = json(await g.call('close_studio', { target_studio_id: target, intent: 'Done with the edge cleanup check' }));
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const flagged = await unplayed();
  assert.equal(flagged.length, 1);
  assert.equal(flagged[0].studio, target);
  assert.equal(flagged[0].summary, 'Test copy "Verify the edge cleanup fix" was used without a playtest (no Play, no run_playtest). Test copies are for playtests; to view, read, capture or export a place, agents use open_place.');
  const after = await g.api('GET', '/devices-map');
  assert.equal(after.body.studios.some((s) => s.id === target), false, JSON.stringify(after.body.studios.map((s) => s.id)));
  assert.equal(after.body.testCopies.some((c) => c.target === target && c.state === 'open'), false, JSON.stringify(after.body.testCopies));
  assert.equal(after.body.machines.find((m) => m.id === 'agent').testCopiesOpen, 0);
  const listed = json(await g.call('list_roblox_studios', {}));
  assert.equal(listed.studios.some((s) => s.target_studio_id === target), false);
});

test('uploads: approved per image through the API; a device without permission is refused (403)', async () => {
  const pending = await g.call('upload_images', {
    target_studio_id: 'win:main', intent: 'Upload loot icons', model: MODEL, description: 'Loot.',
    images: [{ file: writePng(files, 'gold_coin.png') }, { file: writePng(files, 'rusty_shovel.png') }],
  });
  const first = json(pending);
  assert.equal(first.state, 'pending', textOf(pending));
  const id = first.request_id;
  await g.gw.features.uploads.service.settled();
  const list = await g.api('GET', '/uploads');
  assert.equal(list.body.pending.length, 1);
  const preview = await fetch(`${g.base}${list.body.pending[0].batch[0].url}`, { headers: { [NETWORK_ADMIN_TOKEN_HEADER]: g.gw.adminToken() } });
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await fetch(`${g.base}${list.body.pending[0].batch[0].url}`)).status, 401, 'no token, no preview');

  const device = (await g.api('POST', '/devices/agent/tokens')).body.token;
  const refused = await g.api('POST', `/uploads/requests/${id}/approve`, {}, { as: device });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.reason, 'devices.canApprove');
  assert.match(refused.body.error, /\(rule: Can approve uploads\)/);
  assert.equal((await g.api('GET', `/uploads/requests/${id}`)).body.state, 'pending', 'nothing was approved');

  const done = await g.api('POST', `/uploads/requests/${id}/approve`, { declineImages: [1], reason: 'wrong colour' });
  assert.equal(done.status, 200, done.text);
  assert.equal(done.body.state, 'completed');
  assert.equal(done.body.approvedBy, 'hub');
  const items = done.body.result.items;
  assert.equal(items[0].ok, true);
  assert.deepEqual([items[1].ok, items[1].error], [false, 'declined: wrong colour']);
  assert.equal(roblox.calls.filter((c) => c.path === '/assets/v1/assets').length, 1, 'only the approved image went to Roblox');
  const status = json(await g.call('asset_request_status', { request_id: id }));
  assert.equal(status.state, 'completed');
});

test('observe mode refuses open_place naming GATEWAY_MODE, and runs read-only tools', async (t) => {
  g.gw.router.mode = 'observe';
  t.after(() => { g.gw.router.mode = 'full'; });
  const r = await g.call('open_place', { machine: 'agent', place_id: PLACE.placeId, intent: 'Open the game' });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /observe mode.*'open_place'.*\(fixed in code: tools\.GATEWAY_MODE\)/s);
  const listed = await g.call('list_roblox_studios', {});
  assert.equal(listed.isError, false, 'reads still run');
  const d = (await g.activity()).filter((e) => e.kind === 'decision' && e.constant === 'tools.GATEWAY_MODE').at(-1);
  assert.deepEqual([d.action, d.detail.tool], ['refuse', 'open_place']);
});
