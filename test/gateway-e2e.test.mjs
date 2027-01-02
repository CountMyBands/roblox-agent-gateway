// The whole gateway, wired: every feature module behind the real router, MCP endpoint and dashboard API with its
// tokens, one gateway for every test here. Two mock Studio MCP servers (test/mock-studio-backend.mjs), fake place hosts
// and Studio windows for launches (src/machines/placeHostFake.js), a fake Roblox, a fake screening provider, the fake
// keychain, and Rojo on fake processes (test/helpers.mjs testDeps). Nothing reaches a real machine, Studio, Roblox or
// the network. Each test leaves the Studios the others use as it found them.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { MOCK, mockMachine, startGateway, textOf, tmpDir } from './helpers.mjs';
import { writeFileAtomic } from '../src/core/files.js';
import { FakeClock, FakePlaceHost, FakeStudios } from '../src/machines/placeHostFake.js';
import { fakeProvider, fakeRoblox, writePng } from './uploads-fakes.mjs';
import { PROBLEMS_FILE, PROBLEMS_TEXT_CHARS } from '../src/constants/app.js';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';
import { HEALTH_FORWARD_TIMEOUT_MAX_MS } from '../src/constants/health.js';
import { PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS, PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS } from '../src/constants/playtests.js';
import { ROJO_CONNECT_CALL_MARGIN_SECONDS, ROJO_FIRST_SYNC_SECONDS } from '../src/constants/rojo.js';
import { createRegistry } from '../src/rules/catalog/index.js';

const PLACE = { placeId: 555, universeId: 777, creatorId: 999, creatorType: 'Group', name: 'Hollow Game' };
/** The places of the two windows the Close button's tests close. */
const HARBOR = { placeId: 4417301, universeId: 7, creatorId: 9, creatorType: 'Group', name: 'Harbor Game' };
const ORCHARD = { ...HARBOR, placeId: 4417302, universeId: 8, name: 'Orchard Game' };
const MODEL = 'Claude Test 1';

/** @type {Awaited<ReturnType<typeof startGateway>>} */
let g;
let roblox;
let files;
/** The fake place host of 'win', and the pids of its two windows. */
let winHost;
const pids = {};
/** The Rojo project's id, once added through the API. */
let projectId;
/** @type {{tool: string, timeoutMs: number, code: string}[]} every call the gateway sent each machine */
const sent = { win: [], agent: [] };
/** What run_playtest closed. */
const closed = [];

/** A repo with a Rojo project file and the Framework PlayTest harness, one unit and one suite. */
function gameRepo() {
  const root = fs.mkdtempSync(path.join(tmpDir(), 'game-'));
  const server = path.join(root, 'src/Common/Server/Services/Core/PlayTest');
  const client = path.join(root, 'src/Common/Client/Controllers/Core/PlayTest');
  for (const dir of [path.join(server, 'Units'), path.join(server, 'Suites'), client]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(server, 'Service.lua'), 'return {}');
  fs.writeFileSync(path.join(client, 'Controller.lua'), 'return {}');
  fs.writeFileSync(path.join(client, 'Runner.lua'), 'return {}');
  fs.writeFileSync(path.join(server, 'Units', 'Math.lua'), 'return {}');
  fs.writeFileSync(path.join(server, 'Suites', 'Round.lua'), 'return {}');
  const file = path.join(root, 'default.project.json');
  fs.writeFileSync(file, JSON.stringify({ name: 'Game', servePlaceIds: [556], tree: { $className: 'DataModel' } }));
  return file;
}

before(async () => {
  files = tmpDir();
  const repo = fs.mkdtempSync(path.join(files, 'repo-'));
  fs.writeFileSync(path.join(repo, 'default.project.json'), JSON.stringify({ name: 'Hollow Game', servePlaceIds: [PLACE.placeId] }));
  // open_test_copy's project; any other is one the Rojo feature holds.
  const projects = { find: (p) => (p === 'harbor' ? { project: { id: 'harbor', name: 'Hollow Game', projectPath: path.join(repo, 'default.project.json') } } : g.gw.features.rojo.projects.find(p)) };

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
  winHost = new FakePlaceHost({ machine: 'win', clock, studios: windows, disk: true });
  for (const [id, place] of [['harbor', HARBOR], ['orchard', ORCHARD]]) {
    pids[id] = winHost.addProcess({ placeId: place.placeId, title: `${place.name} - Roblox Studio` }, 600);
    windows.add('win', { id, name: `${place.name} (placeId: ${place.placeId})`, placeId: place.placeId });
  }
  const hosts = new Map([
    ['win', winHost],
    ['agent', new FakePlaceHost({ machine: 'agent', os: 'mac', clock, studios: windows })],
  ]);

  g = await startGateway([
    mockMachine('win', {
      MOCK_ROJO: '1', MOCK_PLACES: JSON.stringify({ main: PLACE, harbor: HARBOR, orchard: ORCHARD }),
      MOCK_STUDIOS: JSON.stringify([
        { id: 'main', name: 'Hollow Game' }, { id: 'alex', name: 'Game' }, { id: 'other', name: 'Game (2)' },
        ...[['harbor', HARBOR], ['orchard', ORCHARD]].map(([id, p]) => ({ id, name: `${p.name} (placeId: ${p.placeId})` })),
      ]),
    }),
    mockMachine('agent', { MOCK_STUDIOS: JSON.stringify([{ id: 'copy', name: 'Game copy' }]), MOCK_HARNESS: '1' }),
  ], {
    mode: 'full',
    values: [
      { rule: 'machines.mode', scope: 'machine', target: 'agent', value: 'both' },
      { rule: 'uploads.autoUpload.images', value: false },
      // The hub plays by default (hubDefault); here only 'agent' takes copies.
      { rule: 'machines.mode', scope: 'machine', target: 'win', value: 'developer' },
    ],
    deps: {
      fetch: roblox.fetch,
      placeHost: (machine) => hosts.get(machine) ?? null,
      projects,
      features: {
        launch: { studios: windows, sleep: clock.sleep, findUniverse: async (id) => id },
        testCopies: { gitState: async () => ({ commit: 'abc123', branch: 'main', uncommittedFiles: 0 }) },
        uploads: { screeningProvider: fakeProvider(), sleep: async () => {} },
        playtests: { sleep: async () => {} },
        // run_playtest's copy: opened and closed by fakes; everything else (Rojo projects, the queue, Play, execute_luau) is the gateway's own.
        scripted: {
          testCopies: { copies: { open: async (args) => ({ ok: true, purpose: args.purpose, opened: { ok: true, status: 'connected', target_studio_id: 'agent:copy' } }) } },
          closeStudio: async (args) => { closed.push(args.target_studio_id); return { ok: true, closed: true }; },
          sleep: async () => {},
        },
      },
    },
  });
  // Record what reaches each machine, and with which time limit.
  for (const id of ['win', 'agent']) {
    const b = g.gw.backends.get(id);
    const call = b.call.bind(b);
    b.call = (tool, args, timeoutMs) => { sent[id].push({ tool, timeoutMs, code: String(args?.code ?? '') }); return call(tool, args, timeoutMs); };
  }
  const added = await g.api('POST', '/rojo/projects', { projectPath: gameRepo(), start: true });
  assert.equal(added.status, 201, added.text);
  projectId = added.body.project.id;
  await g.call('list_roblox_studios', {});
});
after(async () => { await g?.close(); });

const json = (result) => JSON.parse(textOf(result));
const decisions = async (reason) => (await g.activity()).filter((e) => e.kind === 'decision' && (e.rule === reason || e.constant === reason));

/** For one test, this window counts as one the gateway opened (open_place, open_test_copy): the launcher is asked at call time. */
function openedByGateway(t, studio) {
  const launcher = g.gw.features.launch.launcher;
  const openedAs = launcher.openedAs;
  launcher.openedAs = (id) => (id === studio ? /** @type {*} */ ({ launched: true, targetStudioId: id }) : openedAs(id));
  t.after(() => { launcher.openedAs = openedAs; });
}

test('the catalog: Studio tools, the gateway\'s own tools and the extended Studio tools in one list; hidden ones callable only', async () => {
  const names = (await g.client.listTools()).tools.map((t) => t.name);
  for (const own of ['list_roblox_studios', 'open_place', 'close_studio', 'open_test_copy', 'wait_for_playtest', 'start_stop_play', 'upload_images', 'asset_request_status', 'copy_instance', 'paste_instance', 'insert_instance', 'save_image', 'execute_luau']) {
    assert.ok(names.includes(own), `${own} is listed`);
  }
  const play = (await g.client.listTools()).tools.find((t) => t.name === 'start_stop_play');
  assert.ok(play.inputSchema.properties.target_studio_id, 'an extended Studio tool still takes target_studio_id');
  assert.match(play.description, /wait_for_playtest/, 'and carries the gateway\'s description suffix');
  assert.equal(new Set(names).size, names.length, 'no tool is listed twice');
  assert.match(g.client.getInstructions() ?? '', /^Roblox Agent Gateway \(RAG\) bridges .*Machines: 'win' = win label \[connected, hub\]/, 'a client is told the machines and the rules as it connects');
});

test('the dashboard API needs a token: none is refused (401), a device may read, but changes settings only once the hub lets it (but a device\'s own DEVICES_OWN_MACHINE_SETTINGS: devices-agents.test.mjs)', async () => {
  const none = await g.api('GET', '/devices-map', undefined, { as: null });
  assert.equal(none.status, 401);
  assert.match(none.body.error, /fixed in code: network\.NETWORK_GUARD_DASHBOARD_TOKEN/);
  assert.equal((await g.api('GET', '/activity', undefined, { as: null })).status, 200, 'the read-only feed stays open');
  assert.equal((await g.api('POST', '/devices/nowhere/tokens')).status, 400, 'tokens only for known machines');

  const device = (await g.api('POST', '/devices/agent/tokens')).body.token;
  assert.match(device, /^[0-9a-f]{64}$/);
  assert.equal((await g.api('GET', '/devices-map', undefined, { as: device })).status, 200);
  const write = await g.api('POST', '/settings', { rule: 'testCopies.idleCloseMinutes', scope: 'machine', target: 'agent', value: 2 }, { as: device });
  assert.equal(write.status, 403);
  assert.match(write.body.error, /'agent' may not change this setting: .* \(rule: Can change all settings\)/);
  assert.equal((await g.api('GET', '/devices-map', undefined, { as: 'f'.repeat(64) })).status, 401, 'an unknown token is no caller');
});

test('settings: written through the API, read back with where each value comes from, per machine; the hub needs unlock', async () => {
  const w = await g.api('POST', '/settings', { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'agent', value: 2 });
  assert.equal(w.status, 200, w.text);
  assert.deepEqual(w.body.effective, { value: 2, from: 'machine', changed: true });
  const read = await g.api('GET', '/settings');
  assert.equal(read.status, 200);
  assert.equal(read.body.rules.length, createRegistry().list().length, 'every rule, and only rules');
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
    assert.equal(refused.body.reason, 'devices.canManageKeys');
  }
  // Alex 2026-12-05: no accounts layer.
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
  for (const action of ['decline', 'rescreen']) {
    const no = await g.api('POST', `/uploads/requests/${id}/${action}`, {}, { as: device });
    assert.deepEqual([no.status, no.body.reason], [403, 'devices.canApprove'], action);
  }
  assert.equal((await g.api('GET', `/uploads/requests/${id}`)).body.state, 'pending', 'nothing was decided');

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

test('rojo_connect: one window at a time; a second window is refused naming the holder, and agents never take over from Alex\'s own Studio', async (t) => {
  openedByGateway(t, 'win:other');

  const first = await g.call('rojo_connect', { target_studio_id: 'win:other', project: 'Game', intent: 'Sync Game into my window' });
  assert.equal(first.isError, false, textOf(first));
  assert.equal(json(first).ok, true);
  assert.deepEqual(g.gw.features.rojo.rojoProjectsOf('win:other'), [projectId]);
  const script = sent.win.filter((c) => c.tool === 'execute_luau').at(-1);
  assert.match(script.code, /local action = "connect"/);
  assert.equal(script.timeoutMs, (ROJO_FIRST_SYNC_SECONDS + ROJO_CONNECT_CALL_MARGIN_SECONDS) * 1000, 'the Studio call gets timeout_seconds + the margin, through router.forward');

  // A second window, without takeover: refused, naming the holder; nothing runs.
  let sentBefore = sent.win.length;
  const second = await g.call('rojo_connect', { target_studio_id: 'win:alex', project: 'Game', intent: 'Sync Game here too' });
  assert.equal(second.isError, true);
  assert.match(textOf(second), /already syncing to Studio Game \(2\) \(win:other\) on 'win'.*takeover: true.*\(fixed in code: rojo\.ROJO_CONNECT_EXCLUSIVE\)/s);
  assert.equal(sent.win.length, sentBefore, 'nothing ran');

  // takeover: true moves it from the gateway's window (disconnecting it first) into Alex's.
  const moved = await g.call('rojo_connect', { target_studio_id: 'win:alex', project: 'Game', takeover: true, intent: 'Sync Game into Alex\'s Studio' });
  assert.equal(moved.isError, false, textOf(moved));
  assert.deepEqual(json(moved).previous, { target_studio_id: 'win:other', disconnected: true });
  assert.deepEqual(g.gw.features.rojo.rojoProjectsOf('win:alex'), [projectId]);

  // Now Alex's own Studio holds it: agents can't take it, with or without takeover.
  sentBefore = sent.win.length;
  const takeover = await g.call('rojo_connect', { target_studio_id: 'win:other', project: 'Game', takeover: true, intent: 'Take the sync back' });
  assert.equal(takeover.isError, true);
  assert.match(textOf(takeover), /user's own Studio Game \(win:alex\) on 'win'.*even with takeover: true.*rojo\.ROJO_CONNECT_KEEP_USER_STUDIO/s);
  assert.equal(sent.win.length, sentBefore, 'nothing ran in either window');
  assert.deepEqual(g.gw.features.rojo.rojoProjectsOf('win:alex'), [projectId], 'Alex\'s window keeps it');
  assert.equal((await decisions('rojo.ROJO_CONNECT_KEEP_USER_STUDIO')).at(-1).detail.takeoverAsked, true);

  // The Devices map and the Studio list show who syncs what.
  const map = await g.api('GET', '/devices-map');
  const entry = map.body.rojo.find((r) => r.project === projectId);
  assert.equal(entry.holder.studioId ?? entry.holder.target_studio_id, 'win:alex');
  assert.equal(entry.name, 'Game');
  assert.deepEqual(map.body.studios.find((s) => s.id === 'win:alex').rojo, [projectId]);
});

test('/api/rojo: the picker moves the sync between Alex\'s windows; devices may read but not move; errors map to 404/403/400', async () => {
  const picker = await g.api('GET', `/rojo/projects/${projectId}/windows`);
  assert.equal(picker.status, 200, picker.text);
  assert.equal(picker.body.holder.target_studio_id, 'win:alex');
  assert.equal(picker.body.holder.userStudio, true);
  assert.equal(picker.body.windows[0].target_studio_id, 'win:alex', 'the holder first');
  const other = picker.body.windows.find((w) => w.target_studio_id === 'win:other');
  assert.deepEqual([other.kind, other.allowed], ['user', true]);
  const mac = picker.body.windows.find((w) => w.target_studio_id === 'agent:copy');
  // Off the hub a Studio may sync too (rojo.maySync auto, Alex 2026-12-07: no pickOnly); this mock Mac is not reached
  // over SSH, so no link reaches it.
  assert.deepEqual([mac.allowed, mac.pickOnly, mac.reason], [false, undefined, 'rojo.ROJO_LINKS_PREFERENCE']);

  const device = (await g.api('POST', '/devices/agent/tokens')).body.token;
  assert.equal((await g.api('GET', '/rojo/projects', undefined, { as: device })).status, 200, 'a device may read the projects');
  const refused = await g.api('POST', `/rojo/projects/${projectId}/sync`, { action: 'move', target_studio_id: 'win:other' }, { as: device });
  assert.equal(refused.status, 403);
  assert.equal((await g.api('POST', `/rojo/projects/${projectId}/sync`, { action: 'move' }, { as: null })).status, 401);

  const moved = await g.api('POST', `/rojo/projects/${projectId}/sync`, { action: 'move', target_studio_id: 'win:other' });
  assert.equal(moved.status, 200, moved.text);
  assert.equal(moved.body.ok, true);
  assert.deepEqual(moved.body.previous, { target_studio_id: 'win:alex', disconnected: true });
  assert.equal(moved.body.holder.target_studio_id, 'win:other');
  assert.deepEqual(g.gw.features.rojo.rojoProjectsOf('win:other'), [projectId]);
  assert.deepEqual(g.gw.features.rojo.rojoProjectsOf('win:alex'), []);
  assert.ok((await decisions('rojo.ROJO_CONNECT_TAKEOVER')).some((d) => d.detail.previousId === 'win:alex'), 'a move is a takeover Decision');
  const map = await g.api('GET', '/devices-map');
  const holder = map.body.rojo.find((r) => r.project === projectId).holder;
  assert.equal(holder.studioId ?? holder.target_studio_id, 'win:other');

  const missing = await g.api('GET', '/rojo/projects/nope/windows');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.notFound, undefined, 'the marker is not sent');
  const bad = await g.api('POST', `/rojo/projects/${projectId}/sync`, { action: 'dance' });
  assert.equal(bad.status, 400);
  const notOnHub = await g.api('POST', `/rojo/projects/${projectId}/sync`, { action: 'move', target_studio_id: 'agent:copy' });
  assert.equal(notOnHub.status, 403);
  assert.equal(notOnHub.body.reason, 'rojo.ROJO_LINKS_PREFERENCE');
  const logs = await g.api('GET', `/rojo/projects/${projectId}/logs`);
  assert.equal(logs.status, 200);
  assert.ok(Array.isArray(logs.body.lines));
});

test('run_playtest: units in Edit with their own limit, suites in Play, and the run is listed in /api/playtests testRuns', async (t) => {
  openedByGateway(t, 'agent:copy'); // PLAYTESTS_ONLY_GATEWAY_WINDOWS
  const r = await g.call('run_playtest', { project: 'Game', async: false, intent: 'Release check for Game' });
  const value = json(r);
  assert.equal(r.isError, false, textOf(r));
  assert.equal(value.ok, true);
  assert.deepEqual([value.units.passed, value.suites.passed], [1, 1]);
  await g.gw.features.scripted.idle(); // Play stops and the copy closes after the answer (10x plan E1)
  assert.deepEqual(closed, ['agent:copy']);
  const units = sent.agent.find((c) => c.tool === 'execute_luau' && c.code.includes('RunUnits'));
  const unitPoll = sent.agent.find((c) => c.tool === 'execute_luau' && c.code.includes('UNITS_NOT_STARTED'));
  assert.equal(units.timeoutMs, PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS, 'the unit start reached the machine with its own limit, not health.callTimeoutMs');
  assert.equal(unitPoll.timeoutMs, Math.min(PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS, HEALTH_FORWARD_TIMEOUT_MAX_MS), 'the poll may wait as long as the units still have, up to the longest any call may');
  assert.deepEqual(sent.agent.filter((c) => c.tool === 'start_stop_play').length, 2, 'Play started and stopped');

  const playtests = await g.api('GET', '/playtests');
  assert.equal(playtests.status, 200);
  const [run] = playtests.body.testRuns;
  assert.equal(run.state, 'passed');
  assert.equal(run.project, 'Game');
  assert.equal(run.label, 'run_playtest Game');
  assert.equal(run.intent, 'Release check for Game');
  assert.deepEqual(run.copies, ['agent:copy']);
  assert.deepEqual(run.games[0].units, { passed: 1, failed: 0, skipped: 0, known_red: 0 });
  assert.ok(playtests.body.timeline.some((e) => e.type === 'run-playtest'), 'the run\'s Activity is on the timeline');
});

// ------------------------------------------------------------------ POST /api/studios/close: Devices' Close button, through close_studio's own checks

test("a window the gateway didn't open asks for the dashboard's confirm first, and closes once confirmed", async () => {
  await g.call('list_roblox_studios', {});
  const first = await g.api('POST', '/studios/close', { target_studio_id: 'win:harbor' });
  assert.equal(first.status, 409);
  assert.equal(first.body.needsConfirm, true);
  assert.equal(first.body.reason, 'not_opened_by_gateway');
  assert.equal(first.body.window.name, 'Harbor Game', 'the confirm names the place cleanly without (placeId: ...)');
  assert.equal(first.body.window.machine, 'win');
  assert.equal(first.body.window.machineLabel, 'win label', "the machine's own label");
  assert.equal(first.body.window.pid, pids.harbor);
  assert.equal(winHost.stops.length, 0, 'nothing closes before the confirm');
  const confirmed = await g.api('POST', '/studios/close', { target_studio_id: 'win:harbor', confirm: true });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  assert.equal(confirmed.body.closed, true);
  assert.equal(confirmed.body.pid, pids.harbor);
  assert.equal(winHost.stops.length, 1);
  // HEALTH_CLOSED_WINDOW_HIDE_MS: it leaves the map at once, though the machine's MCP still lists it for a moment.
  const map = await g.api('GET', '/devices-map');
  assert.equal(map.body.studios.some((s) => s.id === 'win:harbor'), false, JSON.stringify(map.body.studios.map((s) => s.id)));
  // Devices health: each machine carries its red alerts (none here) and its Studio account when it can be read.
  const win = map.body.machines.find((x) => x.id === 'win');
  assert.deepEqual(win.alerts, []);
  assert.ok('studioAccount' in win && 'testCopiesOpen' in win);
  // Devices health status: a healthy machine and window carry health: null.
  assert.equal(win.health, null);
  assert.ok(map.body.studios.every((s) => 'health' in s));
  const listed = JSON.parse(textOf(await g.call('list_roblox_studios', {})));
  assert.equal(listed.studios.some((s) => s.target_studio_id === 'win:harbor'), false, 'agents are not handed it either');
});

test('a window in Play: an agent\'s close_studio is refused; the dashboard\'s confirmed Close ends the playtest with it (the user 2027-01-01)', async (t) => {
  await g.call('list_roblox_studios', {});
  const queue = g.gw.features.playtests.playtests;
  const holderOf = queue.holderOf;
  t.after(() => { queue.holderOf = holderOf; });
  queue.holderOf = (id) => (id === 'win:orchard' ? { ticket: 'pt_1', state: 'playing', label: 'tester' } : holderOf(id));
  const stopsBefore = winHost.stops.length;
  const agent = JSON.parse(textOf(await g.call('close_studio', { target_studio_id: 'win:orchard', user_studio: true, discard_unsaved: true })));
  assert.equal(agent.reason, 'playtest_running');
  assert.equal(winHost.stops.length, stopsBefore);
  const closed = await g.api('POST', '/studios/close', { target_studio_id: 'win:orchard', confirm: true });
  assert.equal(closed.status, 200, JSON.stringify(closed.body));
  assert.equal(closed.body.pid, pids.orchard);
});

test('report_gateway_problem: kept in the problems file with its secrets cut out and a long text cut', async () => {
  const said = await g.call('report_gateway_problem', {
    problem: `The window opened at http://127.0.0.1:4000/#admin=abc123 with Bearer xyz789. ${'x'.repeat(PROBLEMS_TEXT_CHARS)}`, tool: 'token=qwe456', where: 'win:main', intent: 'Say what went wrong',
  });
  assert.equal(said.isError, false, textOf(said));
  const raw = fs.readFileSync(path.join(g.dataDir, PROBLEMS_FILE), 'utf8');
  assert.match(raw, /The window opened at/);
  assert.doesNotMatch(raw, /abc123|xyz789|qwe456/);
  const { reports } = (await g.api('GET', '/problems')).body;
  assert.deepEqual(reports.map((r) => [r.text.length, r.studio, r.client]), [[PROBLEMS_TEXT_CHARS, 'win:main', 'test-agent']]);
});

test('gateway_status names each machine and how it is, never how it is reached', async () => {
  const answer = textOf(await g.call('gateway_status', { intent: 'See how the machines are' }));
  const { machines } = JSON.parse(answer);
  assert.deepEqual(machines.map((m) => [m.name, m.state, m.hub === true, m.autoPick]), [['win', 'connected', true, false], ['agent', 'connected', false, true]]);
  for (const m of machines) for (const k of ['command', 'args', 'env', 'pid']) assert.equal(k in m, false, `${m.name} hides ${k}`);
  for (const secret of [MOCK, process.execPath, 'MOCK_']) assert.ok(!answer.includes(JSON.stringify(secret).slice(1, -1)), `${secret} is not in the answer`);
});

// The problems file above and every other store write this way (src/core/files.js).
test('atomic writes flush separate files and clean up when replacement fails', (t) => {
  const dir = tmpDir();
  const file = path.join(dir, 'saved');
  const writes = t.mock.method(fs, 'writeFileSync');
  writeFileAtomic(file, 'old');
  t.mock.method(fs, 'renameSync', () => { throw new Error('busy'); });
  assert.throws(() => writeFileAtomic(file, 'new'), /busy/);
  const [first, second] = writes.mock.calls.map((call) => call.arguments);
  assert.notEqual(first[0], second[0]);
  assert.equal(first[2].flush, true);
  assert.deepEqual(fs.readdirSync(dir), ['saved']);
  assert.equal(fs.readFileSync(file, 'utf8'), 'old');
});
