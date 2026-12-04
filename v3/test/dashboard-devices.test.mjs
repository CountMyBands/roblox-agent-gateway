// The Devices view (dashboard/views/devices.js): its model turns
// /api/devices-map into columns, project groups, rows, status words and Rojo
// syncs; and the map's API fields it reads (reach.via, testCopiesMax,
// downSince, lastAgentCallAt, closesAt, rojo placeIds) come from a real
// gateway on mock machines. The view's DOM is checked by screenshots
// (bin/demo.mjs + scripts/shoot.mjs).
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { MOCK, mockMachine, startGateway, tmpDir } from './helpers.mjs';

// The dashboard modules read location/sessionStorage when imported (api.js takes the token from the fragment).
globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:1', port: '1' });
globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history = /** @type {*} */ ({ replaceState: () => {} });
const D = await import('../dashboard/views/devices.js');

const NOW = Date.parse('2026-12-04T12:00:00Z');
const HARBOR = { id: 4417301, universeId: 1, name: 'Hollow Game' };
const ORCHARD = { id: 6630003, universeId: 2, name: 'Prairie Fort' };

/** A /api/devices-map answer shaped like the real one (src/core/API.md). */
function sampleMap() {
  const studio = (id, machine, place, extra = {}) => ({ id, machine, name: place?.name ?? id, place, project: place ? String(place.id) : null, kind: 'user', status: 'idle', inUse: false, heldBy: null, rojo: [], openedAt: null, lastCallAt: null, lastAgentCallAt: '2026-12-04T11:00:00Z', ...extra });
  return {
    gateway: { host: '127.0.0.1', port: 5999, version: 'x', mode: 'full' },
    hub: 'win',
    machines: [
      { id: 'agent', label: "MacBook", enabled: true, state: 'connected', remote: true, roles: ['playtests'], signIn: 'signed_in', reach: { kind: 'ssh', via: 'tailscale' }, downSince: null, testCopiesMax: 3,
        projects: [
          { key: '4417301', name: 'Hollow Game', rojo: [], studios: ['agent:harbor'], testCopies: [{ target: 'agent:alley', purpose: 'Alley combat loop', state: 'open' }] },
          { key: '6630003', name: null, rojo: [], studios: [], testCopies: [{ target: 'agent:wave3', purpose: 'Wave 3 check', state: 'open' }] },
        ] },
      { id: 'win', label: 'Windows PC', enabled: true, state: 'connected', remote: false, roles: ['hub', 'rojoHost'], signIn: 'signed_in', reach: { kind: 'thisPC' }, downSince: null, testCopiesMax: null,
        projects: [
          { key: '4417301', name: 'Hollow Game', rojo: ['hollow-game'], studios: ['win:harbor'], testCopies: [] },
          { key: '5523002', name: 'Diamond Dig', rojo: [], studios: ['win:dig'], testCopies: [] },
        ] },
      { id: 'igloo', label: "Second PC", enabled: true, state: 'connected', remote: true, roles: [], signIn: 'signed_out', reach: { kind: 'ssh', via: 'tailscale' }, downSince: null, testCopiesMax: null,
        projects: [{ key: '6630003', name: 'Prairie Fort', rojo: [], studios: ['igloo:orchard'], testCopies: [] }] },
      { id: 'mini', label: 'Mac mini', enabled: true, state: 'down', remote: true, roles: [], signIn: 'unknown', reach: { kind: 'ssh' }, downSince: new Date(NOW - 4 * 60000).toISOString(), testCopiesMax: null, projects: [] },
    ],
    links: [{ machineId: 'win', transport: 'thisPC', state: 'inUse' }, { machineId: 'agent', transport: 'ssh', state: 'inUse' }, { machineId: 'igloo', transport: 'ssh', state: 'standby' }, { machineId: 'mini', transport: 'ssh', state: 'offline' }],
    studios: [
      studio('win:harbor', 'win', HARBOR, { inUse: true, status: 'busy', rojo: ['hollow-game'] }),
      studio('win:dig', 'win', { id: 5523002, universeId: 3, name: 'Diamond Dig' }),
      studio('agent:harbor', 'agent', HARBOR, { lastAgentCallAt: null }),
      studio('agent:alley', 'agent', HARBOR, { kind: 'testCopy', purpose: 'Alley combat loop', inUse: true, status: 'busy' }),
      studio('agent:wave3', 'agent', ORCHARD, { kind: 'testCopy', purpose: 'Wave 3 check' }),
      studio('igloo:orchard', 'igloo', ORCHARD),
    ],
    testCopies: [
      { target: 'agent:wave3', machine: 'agent', purpose: 'Wave 3 check', state: 'open', placeId: '6630003', closesAt: new Date(NOW + 5.5 * 60000).toISOString() },
      { target: 'agent:alley', machine: 'agent', purpose: 'Alley combat loop', state: 'open', placeId: '4417301', closesAt: new Date(NOW + 9 * 60000).toISOString() },
    ],
    rojo: [
      { project: 'diamond-dig', name: 'diamond-dig', host: 'win', port: 34873, state: 'running', holder: null, also: [], syncing: null, placeIds: [5523002] },
      { project: 'hollow-game', name: 'hollow-game', host: 'win', port: 34872, state: 'running', holder: { studioId: 'win:harbor' }, also: [], syncing: { target_studio_id: 'win:harbor', machine: 'win', name: 'Hollow Game', userStudio: true }, placeIds: [4417301] },
    ],
  };
}

test('link pills: This PC, SSH · Tailscale, SSH · LAN, or plain SSH', () => {
  assert.equal(D.linkText({ kind: 'thisPC' }), 'This PC');
  assert.equal(D.linkText({ kind: 'ssh', via: 'tailscale' }), 'SSH · Tailscale');
  assert.equal(D.linkText({ kind: 'ssh', via: 'lan' }), 'SSH · LAN');
  assert.equal(D.linkText({ kind: 'ssh' }), 'SSH');
});

test('status words: Agent working beats everything calm; copies count down; untouched windows are Yours; broken ones are red', () => {
  assert.equal(D.windowStatus({ inUse: true, status: 'busy' }, { now: NOW }).word, 'Agent working');
  assert.equal(D.windowStatus({ inUse: false, status: 'idle', lastAgentCallAt: null }, { now: NOW }).word, 'Yours');
  assert.equal(D.windowStatus({ inUse: false, status: 'idle', lastAgentCallAt: 'x' }, { now: NOW }).word, 'Idle');
  const closing = D.windowStatus({ inUse: false, status: 'idle' }, { copy: { state: 'open', closesAt: new Date(NOW + 5.2 * 60000).toISOString() }, now: NOW });
  assert.deepEqual([closing.word, closing.tone], ['Closes in 6 min', 'idle']);
  assert.match(closing.tip, /closes by itself in 6 min/);
  assert.equal(D.windowStatus({ inUse: true }, { copy: { state: 'open', closesAt: null }, now: NOW }).word, 'Agent working');
  const broken = D.windowStatus({ inUse: false, status: 'quarantined' }, { now: NOW });
  assert.deepEqual([broken.word, broken.tone], ['Not answering', 'crit']);
  assert.equal(D.minutesLeft(new Date(NOW - 60000).toISOString(), NOW), 1, 'never "Closes in 0 min"');
  for (const s of [D.windowStatus({ inUse: true }, { now: NOW }), closing, broken]) assert.ok(s.tip, 'every status word has a tooltip');
});

test('machine headers: Signed out and Unreachable are errors (red border, dot, word); otherwise a short subtitle', () => {
  const base = { enabled: true, state: 'connected', signIn: 'signed_in', roles: [] };
  assert.equal(D.machineState({ ...base, signIn: 'signed_out' }, { studios: 1, copies: 0, rojo: 0, hub: false, now: NOW }).error.word, 'Signed out');
  const down = D.machineState({ ...base, state: 'down', downSince: new Date(Date.now() - 4 * 60000).toISOString() }, { studios: 0, copies: 0, rojo: 0, hub: false, now: NOW });
  assert.equal(down.error.word, 'Unreachable · 4 min');
  assert.equal(down.offline, true);
  assert.equal(D.machineState({ ...base, state: 'connecting' }, { studios: 0, copies: 0, rojo: 0, hub: false, now: NOW }).error, null, 'a first connect is not an error');
  assert.equal(D.machineState(base, { studios: 2, copies: 0, rojo: 2, hub: true, now: NOW }).sub, '2 Rojo · 2 Studios');
  assert.equal(D.machineState({ ...base, roles: ['playtests'], testCopiesMax: 3 }, { studios: 1, copies: 2, rojo: 0, hub: false, now: NOW }).sub, 'Playtest copies · 2 of 3');
  assert.equal(D.machineState({ ...base, roles: ['playtests'], testCopiesMax: null }, { studios: 1, copies: 2, rojo: 0, hub: false, now: NOW }).sub, 'Playtest copies · 2');
  assert.equal(D.machineState({ ...base, enabled: false }, { studios: 0, copies: 0, rojo: 0, hub: false, now: NOW }).sub, 'Off');
});

test('the model: hub first; groups by project; the Rojo project sits with its place and its holder right below it; copies hang under the place\'s window', () => {
  const m = D.buildModel(sampleMap(), NOW);
  assert.deepEqual(m.columns.map((c) => c.id), ['win', 'agent', 'igloo', 'mini'], 'the hub first, then the API order');
  const win = m.columns[0];
  assert.equal(win.hub, true);
  assert.equal(m.columns.filter((c) => c.hub).length, 1, 'the Hub badge only on the hub');
  assert.deepEqual(win.groups.map((g) => g.name), ['Hollow Game', 'Diamond Dig']);
  const harbor = win.groups[0].rows;
  assert.deepEqual(harbor.map((r) => [r.kind, r.id]), [['rojo', 'hollow-game'], ['studio', 'win:harbor']]);
  assert.equal(harbor[0].inlineHolder, true, 'a short straight wire to its holder');
  assert.equal(harbor[0].holder, 'win:harbor');
  assert.equal(harbor[0].holderLabel, 'Windows PC · Hollow Game');
  assert.equal(harbor[1].status.word, 'Agent working');
  const dig = win.groups[1].rows;
  assert.deepEqual(dig.map((r) => [r.kind, r.status.word]), [['rojo', 'Idle'], ['studio', 'Idle']], 'an idle project has no wire and says Idle');
  assert.equal(win.state.sub, '2 Rojo · 2 Studios');

  const mac = m.columns[1];
  assert.equal(mac.laptop, true);
  assert.equal(mac.state.sub, 'Playtest copies · 2 of 3');
  // Every copy sits in the machine's one "Test copies" group, last, never
  // nested under its place, with a line saying where its place is open
  // (this machine first) (the user, 2026-12-04).
  assert.deepEqual(mac.groups.map((g) => g.name), ['Hollow Game', 'Test copies']);
  const [harborGroup, copiesGroup] = mac.groups;
  assert.deepEqual(harborGroup.rows.map((r) => [r.kind, r.name, r.status.word]), [['studio', 'Hollow Game', 'Yours']]);
  assert.deepEqual(copiesGroup.rows.map((r) => [r.kind, r.name, r.status.word, Boolean(r.nested), r.from]), [
    ['copy', 'Alley combat loop', 'Agent working', false, "from Hollow Game · MacBook"],
    ['copy', 'Wave 3 check', 'Closes in 6 min', false, "from Prairie Fort · Second PC"],
  ]);
  assert.ok(!JSON.stringify(m).includes('"Test copy"'), 'a copy is named by its purpose, never "Test copy"');

  assert.equal(m.columns[2].state.error.word, 'Signed out');
  assert.match(m.columns[3].state.error.word, /^Unreachable · /);
  assert.deepEqual(m.syncs, [{ project: 'hollow-game', from: 'hollow-game', to: 'win:harbor', host: 'win' }], 'one exclusive wire, none for the idle project');
});

test('the model: a Rojo project with no window of its place gets its own group; a stopped one says so', () => {
  const map = sampleMap();
  map.rojo.push({ project: 'lobby-ui', name: 'lobby-ui', host: 'win', port: 34874, state: 'stopped', holder: null, also: [], syncing: null, placeIds: [999] });
  const win = D.buildModel(map, NOW).columns[0];
  const lobby = win.groups.find((g) => g.name === 'lobby-ui');
  assert.deepEqual(lobby.rows.map((r) => [r.kind, r.status.word]), [['rojo', 'Stopped']]);
  assert.equal(win.state.sub, '3 Rojo · 2 Studios');
});

// ------------------------------------------------------------ the API fields, from a real gateway

/** @type {Awaited<ReturnType<typeof startGateway>>} */
let g;
before(async () => {
  const root = fs.mkdtempSync(path.join(tmpDir(), 'repo-'));
  const file = path.join(root, 'default.project.json');
  fs.writeFileSync(file, JSON.stringify({ name: 'hollow-game', servePlaceIds: [HARBOR.id], tree: { $className: 'DataModel' } }));
  const place = { placeId: HARBOR.id, universeId: 7, creatorId: 9, creatorType: 'Group', name: 'Hollow Game' };
  g = await startGateway([
    mockMachine('win', { MOCK_STUDIOS: '[{"id":"harbor","name":"Hollow Game"}]', MOCK_PLACES: JSON.stringify({ harbor: place }), MOCK_ROJO: '1' }, { label: 'Windows PC' }),
    { id: 'agent', label: "MacBook", enabled: true, transport: { kind: 'ssh', command: process.execPath, args: [MOCK, 'macbook.tail1234.ts.net'], env: { MOCK_NAME: 'agent', MOCK_STUDIOS: '[{"id":"harbor","name":"Hollow Game"}]', MOCK_PLACES: JSON.stringify({ harbor: place }) } } },
    { id: 'build', label: 'Build PC', enabled: true, transport: { kind: 'ssh', command: process.execPath, args: [MOCK, '192.168.1.40'], env: { MOCK_NAME: 'build', MOCK_STUDIOS: '[]' } } },
  ], {
    mode: 'full',
    values: [{ rule: 'playtests.allowed', scope: 'machine', target: 'agent', value: true }, { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'agent', value: 3 }],
  });
  const added = await g.api('POST', '/rojo/projects', { projectPath: file, start: true });
  assert.equal(added.status, 201, added.text);
  await g.call('list_roblox_studios', {});
});
after(async () => { await g?.close(); });

test('/api/devices-map gives the Devices view what it reads: how SSH machines are reached, copy limits, agent calls and the projects\' places', async () => {
  await g.call('execute_luau', { target_studio_id: 'win:harbor', datamodel_type: 'Edit', code: 'return 1', intent: 'Check the spawn' });
  const { status, body } = await g.api('GET', '/devices-map');
  assert.equal(status, 200);
  const by = Object.fromEntries(body.machines.map((m) => [m.id, m]));
  assert.deepEqual(by.win.reach, { kind: 'thisPC' });
  assert.deepEqual(by.agent.reach, { kind: 'ssh', via: 'tailscale' });
  assert.deepEqual(by.build.reach, { kind: 'ssh', via: 'lan' });
  assert.ok(!JSON.stringify(body).includes('tail1234') && !JSON.stringify(body).includes('192.168'), 'never the host or address');
  assert.equal(by.agent.testCopiesMax, 3);
  assert.equal(by.win.downSince, null);
  const harbor = body.studios.find((s) => s.id === 'win:harbor');
  assert.ok(harbor.lastAgentCallAt, 'an agent\'s call is recorded');
  assert.equal(body.studios.find((s) => s.id === 'agent:harbor').lastAgentCallAt, null, 'the gateway\'s own place probe is not an agent');
  const rojo = body.rojo.find((r) => r.name === 'hollow-game');
  assert.deepEqual(rojo.placeIds, [HARBOR.id]);

  // The view's model over the real answer: the project groups with the hub's Hollow Game.
  const model = D.buildModel(body);
  const win = model.columns.find((c) => c.id === 'win');
  const group = win.groups.find((x) => x.name === 'Hollow Game');
  assert.deepEqual(group.rows.map((r) => r.kind), ['rojo', 'studio']);
  assert.equal(model.columns.find((c) => c.id === 'agent').state.sub, 'Playtest copies · 0 of 3');
});

test('the project picker: a move through the API puts the one wire on the new window; a refused move answers a message the panel shows', async () => {
  const id = (await g.api('GET', '/rojo/projects')).body.projects[0].id;
  const moved = await g.api('POST', `/rojo/projects/${id}/sync`, { action: 'move', target_studio_id: 'win:harbor' });
  assert.equal(moved.status, 200, moved.text);
  const model = D.buildModel((await g.api('GET', '/devices-map')).body);
  assert.deepEqual(model.syncs.map((s) => s.to), ['win:harbor']);
  const row = model.columns[0].groups.flatMap((x) => x.rows).find((r) => r.kind === 'rojo');
  assert.equal(row.inlineHolder, true);

  const refused = await g.api('POST', `/rojo/projects/${id}/sync`, { action: 'move', target_studio_id: 'agent:harbor' });
  assert.equal(refused.status, 403);
  assert.ok(typeof refused.body.error === 'string' && refused.body.error.length > 0, 'the message the panel shows');
  const none = await g.api('POST', `/rojo/projects/${id}/sync`, { action: 'none' });
  assert.equal(none.status, 200, none.text);
  assert.deepEqual(D.buildModel((await g.api('GET', '/devices-map')).body).syncs, [], 'no wire when idle');
});

test('watching only (observe mode): the dashboard may not move a Rojo sync or send uploads to Roblox either', async () => {
  const router = g.gw.router;
  assert.ok(router, 'the gateway exposes its router');
  const was = router.mode;
  router.mode = 'observe';
  try {
    const id = (await g.api('GET', '/rojo/projects')).body.projects[0].id;
    const move = await g.api('POST', `/rojo/projects/${id}/sync`, { action: 'move', target_studio_id: 'win:harbor' });
    assert.equal(move.status, 409, move.text);
    assert.match(move.body.error, /GATEWAY_MODE/);
    const approve = await g.api('POST', '/uploads/requests/nope/approve', {});
    assert.equal(approve.status, 409, approve.text);
    const start = await g.api('POST', `/rojo/projects/${id}/start`, {});
    assert.equal(start.status, 409, start.text);
  } finally {
    router.mode = was;
  }
});
