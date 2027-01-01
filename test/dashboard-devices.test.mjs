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
import { appMachine, mockMachine, startGateway, tmpDir, waitFor } from './helpers.mjs';
import { FakeRojoProcesses } from '../src/features/rojo/fakes.js';
import { createRojoHost } from '../src/devices/rojoHost.js';

// The dashboard modules read location/sessionStorage when imported (api.js takes the token from the fragment).
globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:1', port: '1' });
globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history = /** @type {*} */ ({ replaceState: () => {}, pushState: () => {} });
const D = await import('../dashboard/views/devices.js');
const P = await import('../dashboard/views/devicesPhone.js');
const H = await import('../dashboard/views/hostRojo.js');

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
      { id: 'agent', label: "Alex's MacBook", formFactor: 'laptop', enabled: true, state: 'connected', remote: true, roles: ['playtests'], signIn: 'signed_in', reach: { kind: 'device', via: 'tailscale' }, downSince: null, testCopiesMax: 3,
        projects: [
          { key: '4417301', name: 'Hollow Game', rojo: [], studios: ['agent:harbor'], testCopies: [{ target: 'agent:alley', purpose: 'Alley combat loop', state: 'open' }] },
          { key: '6630003', name: null, rojo: [], studios: [], testCopies: [{ target: 'agent:wave3', purpose: 'Wave 3 check', state: 'open' }] },
        ] },
      { id: 'win', label: 'Windows PC', enabled: true, state: 'connected', remote: false, roles: ['hub', 'rojoHost'], signIn: 'signed_in', reach: { kind: 'thisPC' }, downSince: null, testCopiesMax: null,
        projects: [
          { key: '4417301', name: 'Hollow Game', rojo: ['hollow-game'], studios: ['win:harbor'], testCopies: [] },
          { key: '5523002', name: 'Diamond Dig', rojo: [], studios: ['win:dig'], testCopies: [] },
        ] },
      { id: 'igloo', label: "Kim's PC", enabled: true, state: 'connected', remote: true, roles: [], signIn: 'signed_out', problems: [{ key: 'signedOut', since: null, text: 'Studio there is signed out.', cause: null, fix: 'recheckSignIn' }], reach: { kind: 'device', via: 'tailscale' }, downSince: null, testCopiesMax: null,
        projects: [{ key: '6630003', name: 'Prairie Fort', rojo: [], studios: ['igloo:orchard'], testCopies: [] }] },
      { id: 'mini', label: 'Mac mini', enabled: true, state: 'down', remote: true, roles: [], signIn: 'unknown', reach: { kind: 'device' }, downSince: new Date(NOW - 4 * 60000).toISOString(), testCopiesMax: null, projects: [] },
    ],
    links: [{ machineId: 'win', transport: 'thisPC', state: 'inUse' }, { machineId: 'agent', transport: 'device', state: 'inUse' }, { machineId: 'igloo', transport: 'device', state: 'standby' }, { machineId: 'mini', transport: 'device', state: 'offline' }],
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
    appMachine('agent', { MOCK_STUDIOS: '[{"id":"harbor","name":"Hollow Game"}]', MOCK_PLACES: JSON.stringify({ harbor: place }) }, { label: "Alex's MacBook" }),
    appMachine('build', { MOCK_STUDIOS: '[]' }, { label: 'Build PC', os: 'windows' }),
  ], {
    mode: 'full',
    values: [{ rule: 'machines.mode', scope: 'machine', target: 'agent', value: 'both' }, { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'agent', value: 3 }],
  });
  const added = await g.api('POST', '/rojo/projects', { projectPath: file, start: true });
  assert.equal(added.status, 201, added.text);
  await g.call('list_roblox_studios', {});
});
after(async () => { await g?.close(); });

test('a project hosted on another machine, end to end: added through the API, served there by its app, drawn in its column, its picker lists every machine\'s windows; observe mode refuses the add (409) and the dialog says only Not available', async (t) => {
  // The app hosting it runs here, so its machine is this PC's OS and its project file a real one in a temp folder.
  const hereOs = process.platform === 'win32' ? 'windows' : 'mac';
  const appDir = tmpDir();
  const HARBOR_FILE = path.join(appDir, 'Games', 'hollow-game', 'default.project.json');
  fs.mkdirSync(path.dirname(HARBOR_FILE), { recursive: true });
  fs.writeFileSync(HARBOR_FILE, JSON.stringify({ name: 'hollow-game', servePlaceIds: [HARBOR.id], tree: { $className: 'DataModel' } }));
  const served = new FakeRojoProcesses({ firstPid: 7000 });
  const rojoHost = createRojoHost({ dataDir: appDir, processes: served.adapter(), rojoCommand: 'rojo-fake', home: appDir, reveal: async () => {} });
  const place = { placeId: HARBOR.id, universeId: 7, creatorId: 9, creatorType: 'Group', name: 'Hollow Game' };
  const m = await startGateway([
    mockMachine('win', { MOCK_STUDIOS: '[{"id":"harbor","name":"Hollow Game"}]', MOCK_PLACES: JSON.stringify({ harbor: place }), MOCK_ROJO: '1' }, { label: 'Windows PC' }),
    appMachine('agent', { MOCK_STUDIOS: '[{"id":"harbor","name":"Hollow Game"}]', MOCK_PLACES: JSON.stringify({ harbor: place }), MOCK_ROJO: '1' }, { label: "Alex's MacBook", os: hereOs, rojoHost }),
    appMachine('igloo', { MOCK_STUDIOS: '[{"id":"pc","name":"Hollow Game"}]', MOCK_PLACES: JSON.stringify({ pc: place }) }, { label: "Kim's PC", os: 'windows' }),
  ], {
    mode: 'full',
    values: [{ rule: 'rojo.mayHost', scope: 'machine', target: 'agent', value: 'yes' }],
  });
  t.after(() => m.close());
  await m.call('list_roblox_studios', {});

  const added = await m.api('POST', '/rojo/projects', H.hostBody('agent', HARBOR_FILE));
  assert.equal(added.status, 201, added.text);
  const id = added.body.project.id;
  assert.equal(added.body.project.machine, 'agent');
  await waitFor(() => [...served.procs.values()].some((p) => p.alive && p.port === added.body.project.port), 10000, 'its app to serve it');

  const moved = await m.api('POST', `/rojo/projects/${id}/sync`, { action: 'move', target_studio_id: 'agent:harbor' });
  assert.equal(moved.status, 200, moved.text);
  const map = (await m.api('GET', '/devices-map')).body;
  const roles = Object.fromEntries(map.machines.map((x) => [x.id, x.roles]));
  assert.ok(roles.agent.includes('rojoHost') && roles.win.includes('rojoHost') && !roles.igloo.includes('rojoHost'));
  const model = D.buildModel(map);
  const row = model.columns.find((c) => c.id === 'agent').groups.flatMap((g) => g.rows).find((r) => r.kind === 'rojo');
  assert.equal(row?.id, id, "the project in its host's column");
  assert.deepEqual(D.rowTarget(row), { kind: 'project', id });
  assert.deepEqual(model.syncs.map((s) => [s.host, s.to]), [['agent', 'agent:harbor']]);
  assert.equal(D.hostAction(model.columns.find((c) => c.id === 'agent'), { hub: true })?.enabled, true);
  assert.equal(D.hostAction(model.columns.find((c) => c.id === 'igloo'), { hub: true })?.enabled, false);

  // The picker: windows on every machine; the one that can't reach it says why.
  const picker = (await m.api('GET', `/rojo/projects/${id}/windows`)).body;
  assert.equal(picker.project.machine, 'agent', 'the picker names the host');
  const w = Object.fromEntries(picker.windows.map((x) => [x.target_studio_id, x]));
  assert.equal(w['agent:harbor'].holds, true);
  assert.equal(w['igloo:pc'].allowed, false);
  assert.ok(w['igloo:pc'].why, 'a refused window says why (on hover)');

  // Observe mode: the add is refused, here and on the hub when it would start a server.
  m.gw.router.mode = 'observe';
  const viaApi = async (/** @type {string} */ path, /** @type {*} */ body) => {
    const r = await m.api('POST', path, body);
    if (r.status >= 400) throw Object.assign(new Error(r.body?.error ?? r.text), { status: r.status, body: r.body });
    return r.body;
  };
  const out = await H.addProject({ machine: 'agent', projectPath: path.join(appDir, 'Games', 'other', 'default.project.json'), post: viaApi });
  assert.deepEqual([out.ok, /** @type {*} */ (out).status], [false, 409]);
  assert.equal(H.resultLine(out).text, 'Not available');
  const hub = await m.api('POST', '/rojo/projects', H.hostBody('win', 'C:/nowhere/default.project.json'));
  assert.equal(hub.status, 409, 'starting a server on the hub is refused too');
  assert.equal((await m.api('POST', '/rojo/projects', { projectPath: 'C:/nowhere/x.txt' })).status, 400, 'adding without starting still answers for itself');
});

test('Close (POST /api/studios/close): a failure shows the route\'s error without its "(fixed in code" tail', () => {
  const err = (/** @type {number} */ status, /** @type {*} */ body) => Object.assign(new Error(body.error ?? 'x'), { status, body });
  assert.equal(D.closeErrorText(err(500, { ok: false, status: 'failed', error: "No Studio process on 'agent' matches it (fixed in code: closer.js)" })), "No Studio process on 'agent' matches it");
  assert.equal(D.closeErrorText(err(400, { error: 'bad target' })), 'bad target');
  assert.equal(D.closeErrorText({}), 'It could not be closed');
  // The confirm names the exact window from the 409's window (rebuild worker, cef8ac0).
  assert.equal(D.closeAskText('Jungle Base', { target_studio_id: 'agent:6553', name: 'Jungle Base', machine: 'agent', machineLabel: "Alex's MacBook", place: { id: 100000000000002, name: 'Jungle Base' }, pid: 6553, age: 60, openedAt: null }), "Close 'Jungle Base' on Alex's MacBook?", 'never its pid (the user 2026-12-15: "remove technical stuff")');
  assert.equal(D.closeAskText('Hollow Game', { name: null, machineLabel: 'Windows PC' }), "Close 'Hollow Game' on Windows PC?");
  assert.equal(D.closeAskText('Hollow Game', null), "Close 'Hollow Game'?");
});

test('QA 2026-12-06: Alex\'s own window asks before Restart and Close (also while an agent works there, never calling it a test copy); a copy restarts and closes at once', () => {
  const map = sampleMap();
  const mine = D.windowActions(map, 'win:dig', { control: true, mayPublish: true, now: NOW, publish: { off: null } });
  const act = (/** @type {*} */ wa, /** @type {string} */ key) => wa.actions.find((/** @type {*} */ a) => a.key === key);
  assert.deepEqual(D.actionAsk(act(mine, 'restart'), { agentWorking: false, copy: false }), { kind: 'restart' }, 'Restart throws unsaved edits away: it asks');
  assert.deepEqual(D.actionAsk(act(mine, 'stop'), { agentWorking: false, copy: false }), { kind: 'stop', win: null, agentWorking: false });
  assert.deepEqual(D.actionAsk(act(mine, 'stop'), { agentWorking: true, copy: false }), { kind: 'stop', win: null, agentWorking: true }, 'an agent at work in Alex\'s window: the window confirm (Save first), not "Close this test copy"');
  assert.deepEqual(D.actionAsk(act(mine, 'publish'), { agentWorking: false, copy: false }), { kind: 'publish' });
  assert.equal(D.actionAsk(act(mine, 'save'), { agentWorking: false, copy: false }), null);
  const copy = D.windowActions(map, 'agent:wave3', { control: true, mayPublish: true, now: NOW });
  assert.equal(D.actionAsk(act(copy, 'restart'), { agentWorking: false, copy: true }), null);
  assert.equal(D.actionAsk(act(copy, 'stop'), { agentWorking: false, copy: true }), null);
  assert.equal(D.actionAsk(act(copy, 'stop'), { agentWorking: true, copy: true, playing: true }), null, 'a copy is throwaway: its playtest ends with it');
  assert.equal(D.actionAsk(act(copy, 'restart'), { agentWorking: true, copy: true, playing: true }), null);
  for (const wa of [mine, copy]) assert.deepEqual(D.actionAsk(act(wa, 'save'), { agentWorking: true, copy: wa === copy, playing: true }), { kind: 'save' }, 'Save has to stop the playtest, so it asks');
});
