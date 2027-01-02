// Devices (dashboard/views/devices.js, hostRojo.js) against a real gateway on mock machines: a project hosted on another
// machine from the add to its place on the page, which window actions ask first, and a call to a Studio that
// disconnects (Alex, 2026-12-07: what Devices says must still be true). How the page looks in a browser:
// dashboard-resilience.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { appMachine, mockMachine, startGateway, textOf, tmpDir, waitFor } from './helpers.mjs';
import { FakeRojoProcesses } from '../src/features/rojo/fakes.js';
import { createRojoHost } from '../src/devices/rojoHost.js';

// The dashboard modules read location/sessionStorage when imported (api.js takes the token from the fragment).
globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:1', port: '1' });
globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history = /** @type {*} */ ({ replaceState: () => {}, pushState: () => {} });
const D = await import('../dashboard/views/devices.js');
const H = await import('../dashboard/views/hostRojo.js');

const NOW = Date.parse('2026-12-04T12:00:00Z');
const HARBOR = { id: 4417301, universeId: 1, name: 'Hollow Game' };

/** A /api/devices-map answer shaped like the real one (src/core/API.md): the user's own window, and a test copy about to close. */
function sampleMap() {
  const studio = (id, machine, place, extra = {}) => ({ id, machine, name: place.name, place, project: String(place.id), kind: 'user', status: 'idle', inUse: false, heldBy: null, rojo: [], openedAt: null, lastCallAt: null, lastAgentCallAt: '2026-12-04T11:00:00Z', ...extra });
  const machine = (id, label, extra) => ({ id, label, enabled: true, state: 'connected', signIn: 'signed_in', downSince: null, testCopiesMax: null, projects: [], ...extra });
  return {
    gateway: { host: '127.0.0.1', port: 5999, version: 'x', mode: 'full' },
    hub: 'win',
    machines: [
      machine('agent', "Alex's MacBook", { remote: true, roles: ['playtests'], reach: { kind: 'device', via: 'tailscale' }, testCopiesMax: 3 }),
      machine('win', 'Windows PC', { remote: false, roles: ['hub', 'rojoHost'], reach: { kind: 'thisPC' } }),
    ],
    links: [{ machineId: 'win', transport: 'thisPC', state: 'inUse' }, { machineId: 'agent', transport: 'device', state: 'inUse' }],
    studios: [
      studio('win:dig', 'win', { id: 5523002, universeId: 3, name: 'Diamond Dig' }),
      studio('agent:wave3', 'agent', { id: 6630003, universeId: 2, name: 'Prairie Fort' }, { kind: 'testCopy', purpose: 'Wave 3 check' }),
    ],
    testCopies: [{ target: 'agent:wave3', machine: 'agent', purpose: 'Wave 3 check', state: 'open', placeId: '6630003', closesAt: new Date(NOW + 5.5 * 60000).toISOString() }],
    rojo: [],
  };
}

test('a project hosted on another machine, end to end: added through the API, served there by its app, drawn in its column, its picker lists every machine\'s windows; observe mode refuses the add', async (t) => {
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
  assert.ok(!JSON.stringify(map).includes(m.gw.adminToken()), 'the map never holds the admin token');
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
  // The question names the window it closes, never its process id.
  assert.equal(D.closeAskText('Jungle Base', { target_studio_id: 'agent:6553', name: 'Jungle Base', machineLabel: "Alex's MacBook", pid: 6553 }), "Close 'Jungle Base' on Alex's MacBook?");
});

test('a call to a Studio that disconnects ends at once with "disconnected", not a 35 s timeout, and is never sent again (HEALTH_END_CALLS_ON_STUDIO_DISCONNECT, 2026-12-07)', async (t) => {
  const id = '0c7d1c21-2ece-475a-a379-4af85d7f6f19';
  const env = { MOCK_STUDIOS: JSON.stringify([{ id, name: 'Jungle Base (test copy)', dropsAfterMs: 300, dropsOnCode: 'agent-read' }, { id: 'keep', name: 'Hollow Game' }]) };
  // On the hub, and on a paired machine, whose app passes Studio MCP's line on.
  const m = await startGateway([mockMachine('win', env), appMachine('igloo', env)]);
  t.after(() => m.close());
  await m.call('list_roblox_studios', {});
  const studios = m.gw.features.studios.studios;
  for (const machine of ['win', 'igloo']) {
    const target = `${machine}:${id}`;
    // A call that waited for its time limit would say it timed out instead.
    const out = await m.call('execute_luau', { target_studio_id: target, datamodel_type: 'Edit', code: 'return "agent-read"', intent: 'Read a value from the copy' });
    assert.equal(out.isError, true);
    assert.ok(textOf(out).startsWith(`Studio ${target} disconnected from ${machine}'s Studio MCP while 'execute_luau' ran (`), textOf(out));
    assert.match(textOf(out), / s in\): it closed, crashed or dropped its connection, so no answer can come\./);
    assert.equal(studios.isUnresponsive(target), false, 'no strike: it did not time out');
    // The machine's list is read again at once: the window is gone without waiting for the next map read.
    await waitFor(() => !studios.isListed(target), undefined, `${target} to leave the list`);
    assert.equal(studios.isListed(`${machine}:keep`), true);
  }
  const activity = await m.activity();
  assert.equal(activity.filter((/** @type {*} */ e) => e.kind === 'event' && e.type === 'health' && /ended 'execute_luau' at once/.test(e.message)).length, 2);
  assert.equal(activity.some((/** @type {*} */ e) => e.kind === 'decision' && e.constant === 'health.HEALTH_RETRY_AFTER_TRANSPORT_FAILURE'), false, 'never resent');
});
