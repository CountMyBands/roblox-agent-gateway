// Rojo sync window resolution and clean window naming:
//   - Two windows on one machine (Hollow Game + Jungle Base): when the second
//     window restarts and its plugin connects before the gateway re-lists
//     Studios, the gateway never binds its placeId to the first window's
//     different place; instead it refreshes the machine's Studio list and
//     binds to the second window (matching "(placeId: N)" even before probing).
//   - Devices map, project picker (/api/rojo/projects/:id/windows), plugin API,
//     and agents' list_roblox_studios all agree on the synced window.
//   - Raw "(placeId: N)" suffixes never appear in Devices rows, holder labels,
//     project picker choices, or saved lease labels.
// Fakes and local mock backends only: never touches a real Studio or machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRojoWorld, FakeRojoProcesses } from '../src/features/rojo/fakes.js';
import { ROJO_GATEWAY_PLUGIN_VERSION, ROJO_PLUGIN_SECRET_HEADER } from '../src/constants/rojo.js';
import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { createFeature as createStudios } from '../src/features/studios/index.js';
import { startGateway, tmpDir, waitFor } from './helpers.mjs';
import { openBrowser } from './browser.mjs';
import { startDashboardServer } from './dashboard-server.mjs';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';

globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:1', port: '1' });
globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history = /** @type {*} */ ({ replaceState: () => {} });
const { buildModel, readableStudioName } = await import('../dashboard/views/devices.js');
const { labelsFrom } = await import('../dashboard/views/activity.js');
import { resolveStudios } from '../src/features/studios/identity.js';

const HARBOR_PLACE_ID = 100000000000001;
const JUNGLE_BASE_PLACE_ID = 100000000000002;

/** @param {number} port @param {string} route @param {object} body @param {string} secret */
function postPlugin(port, route, body, secret) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path: `/api/plugin/${route}`,
      headers: { 'content-type': 'application/json', [ROJO_PLUGIN_SECRET_HEADER]: secret },
    }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

test('restart race: plugin for a second place never binds to the first window holding a different place, refreshes the machine and binds to the second', async (t) => {
  const w = await createRojoWorld({ managerPort: 0 });
  w.studios.add('win:harbor', { name: `its too soon for that (placeId: ${HARBOR_PLACE_ID})`, placeId: HARBOR_PLACE_ID });
  let refreshed = 0;
  let secondWindowOpen = false;
  // Simulate studios.refreshMachine discovering the newly opened Jungle Base Studio (not yet probed: placeId null, only "(placeId: N)" in name).
  w.studios.refreshMachine = async (machine) => {
    if (machine !== 'win') return false;
    refreshed += 1;
    if (secondWindowOpen) {
      w.studios.add('win:jb', { name: `Jungle Base (placeId: ${JUNGLE_BASE_PLACE_ID})`, placeId: null });
      return true;
    }
    return false;
  };
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [HARBOR_PLACE_ID] }) }).project;
  const jb = w.feature.api.add({ projectPath: w.project('jungle-base', { name: 'Jungle Base', servePlaceIds: [JUNGLE_BASE_PLACE_ID] }) }).project;
  await w.feature.start();
  t.after(() => w.feature.stop());

  const port = w.feature.manager.port();
  const secret = await w.feature.pluginSecrets.issue('win');
  const jbBody = (extra = {}) => ({
    session: 'sess-jb-restarted', machine: 'win', placeId: JUNGLE_BASE_PLACE_ID, place: 'Jungle Base',
    pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, ...extra,
  });

  // 1. Before Jungle Base is listed on StudioMCP: must refuse rather than binding to Hollow Game (win:harbor).
  const beforeProjects = await postPlugin(port, 'projects', jbBody(), secret);
  assert.equal(beforeProjects.body.studioId, null, 'must never fall back to win:harbor which holds a different placeId');
  const beforeReport = await postPlugin(port, 'report', jbBody({ connected: jb.id }), secret);
  assert.equal(beforeReport.body.studioId, null);
  // Not listed yet: its sync is left alone for ROJO_GATEWAY_PLUGIN_UNLISTED_GRACE_MS rather than cut (2026-12-07), and still bound to nothing.
  assert.equal(beforeReport.body.action, 'keep');
  assert.equal(w.feature.leases.holderOf(jb.id), null, 'Hollow Game never gets Jungle Base lease');
  assert.ok(refreshed >= 1, 'triggered machine refresh');

  // 2. Now the restarted Jungle Base window is open on StudioMCP (still unprobed: place is null, only "(placeId: ...)" in listed name).
  secondWindowOpen = true;
  const conn = await postPlugin(port, 'connect', jbBody({ project: jb.id }), secret);
  assert.equal(conn.status, 200, JSON.stringify(conn.body));
  assert.equal(conn.body.ok, true);
  assert.equal(conn.body.studioId, 'win:jb', 'connect refreshes the machine and binds to the second window');
  assert.equal(w.feature.leases.holderOf(jb.id)?.studioId, 'win:jb');
  assert.equal(w.feature.leases.holderOf(jb.id)?.label, 'Jungle Base', 'lease label strips (placeId: ...)');
  assert.equal(w.feature.leases.holderOf(harbor.id), null);

  // 3. Subsequent reports and picker rows stay on win:jb with clean names (no "(placeId: ...)").
  const rep = await postPlugin(port, 'report', jbBody({ connected: jb.id }), secret);
  assert.equal(rep.body.studioId, 'win:jb');
  assert.equal(rep.body.window.name, 'Jungle Base');
  assert.equal(rep.body.holds?.id, jb.id);

  const picker = w.feature.sync.candidates(jb.id);
  assert.equal(picker.holder?.target_studio_id, 'win:jb');
  assert.equal(picker.holder?.name, 'Jungle Base');
  const jbRow = picker.windows.find((x) => x.target_studio_id === 'win:jb');
  const harborRow = picker.windows.find((x) => x.target_studio_id === 'win:harbor');
  assert.equal(jbRow.holds, true);
  assert.equal(jbRow.placeMatches, true, 'unprobed window with "(placeId: N)" still matches servePlaceIds');
  assert.equal(jbRow.name, 'Jungle Base');
  assert.equal(harborRow.holds, false);
  assert.equal(harborRow.name, 'its too soon for that');
  assert.ok(picker.windows.every((x) => !/\(placeId:/i.test(String(x.name ?? ''))), 'no picker row has raw (placeId: ...)');
});

// 2027-01-02 03:43Z: a person pressed Connect in a Studio reopened seconds before. Its window was listed, but it was still
// loading its place and the read of it unanswered: the Connect was refused, and the project stayed without a sync.
test('Connect in a window that is still loading its place waits for that window to say which it has, then syncs there; it never goes to another one', async (t) => {
  const report = (placeId) => ({ content: [{ type: 'text', text: JSON.stringify({ placeId, universeId: 1, creatorId: 1, creatorType: 'User', name: 'Jungle Base', isEdit: true }) }], isError: false });
  const settle = () => new Promise((r) => { setTimeout(r, 30); }); // not-a-rule: lets the requests under way move on
  /** Two Studios still loading on one machine, each listed with no name; answer() and giveUp() end the calls one of them has open. */
  const setup = async (tt) => {
    const w = await createRojoWorld({ managerPort: 0 });
    const open = { jb: [], other: [] };
    const win = w.router.backends.get('win');
    win.tools.push({ name: 'list_roblox_studios', inputSchema: { type: 'object', properties: {} } });
    win.call = async (tool, args) => {
      if (tool === 'list_roblox_studios') return { content: [{ type: 'text', text: JSON.stringify({ studios: [{ id: 'jb' }, { id: 'other' }] }) }], isError: false };
      return new Promise((resolve, reject) => { open[args.studio_id].push({ resolve, reject }); });
    };
    const real = createStudios({ rules: w.rules, activity: w.activity, router: w.router, machines: w.router.backends, deps: {} });
    for (const name of ['snapshot', 'refreshMachine', 'readPlaces']) w.studios[name] = real.studios[name];
    const jb = w.feature.api.add({ projectPath: w.project('jungle-base', { name: 'Jungle Base', servePlaceIds: [JUNGLE_BASE_PLACE_ID] }) }).project;
    await w.feature.start();
    tt.after(async () => { real.stop(); await w.feature.stop(); });
    const secret = await w.feature.pluginSecrets.issue('win');
    let ended = false;
    const pressed = postPlugin(w.feature.manager.port(), 'connect', {
      session: 's-new', machine: 'win', placeId: JUNGLE_BASE_PLACE_ID, place: 'Jungle Base', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, project: jb.id,
    }, secret).finally(() => { ended = true; });
    await waitFor(() => open.jb.length && open.other.length);
    return {
      w, jb, pressed, ended: () => ended, open,
      answer: async (id, placeId) => { for (const c of open[id].splice(0)) c.resolve(report(placeId)); await settle(); },
      giveUp: async (id) => { for (const c of open[id].splice(0)) c.reject(new McpError(ErrorCode.RequestTimeout, 'Request timed out')); await settle(); },
    };
  };

  await t.test('the first read goes unanswered, the next one is answered: one press is enough', async (tt) => {
    const s = await setup(tt);
    await s.giveUp('jb');
    await waitFor(() => s.open.jb.length);
    assert.equal(s.ended(), false, 'not refused while its window still loads');
    await s.answer('jb', JUNGLE_BASE_PLACE_ID);
    const { body } = await s.pressed;
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.equal(body.studioId, 'win:jb', 'at once, though the other window has not answered');
    assert.equal(s.w.feature.leases.holderOf(s.jb.id)?.studioId, 'win:jb');
  });

  await t.test('neither window has the place (its own is not listed at all): refused, and nothing syncs', async (tt) => {
    const s = await setup(tt);
    await s.answer('other', HARBOR_PLACE_ID);
    assert.equal(s.ended(), false, 'the last one not read is not taken for it');
    await s.answer('jb', HARBOR_PLACE_ID);
    const { body } = await s.pressed;
    assert.equal(body.reason, 'rojo.ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY');
    assert.equal(s.w.feature.leases.holderOf(s.jb.id), null);
  });
});

test('two windows listed, sync into the second: cached conflicting session is evicted, playSession/startPage are skipped, and legacy (placeId: N) labels are cleaned', async (t) => {
  const w = await createRojoWorld({ managerPort: 0 });
  w.studios
    .add('win:harbor', { name: `Hollow Game (placeId: ${HARBOR_PLACE_ID})`, placeId: HARBOR_PLACE_ID })
    .add('win:jb', { name: `Jungle Base (placeId: ${JUNGLE_BASE_PLACE_ID})`, placeId: null });
  // Also simulate a Start Page and a play-session window in snapshot().
  const origSnap = w.studios.snapshot.bind(w.studios);
  w.studios.snapshot = () => [
    ...origSnap(),
    { target_studio_id: 'win:start', machine: 'win', name: null, displayName: 'Studio Start Page', owner: 'startPage', noPlaceOpen: true, place: null, testCopy: false },
    { target_studio_id: 'win:player1', machine: 'win', name: 'Player 1', displayName: 'Jungle Base (Player 1)', owner: 'playSession', place: null, testCopy: false },
  ];
  const jb = w.feature.api.add({ projectPath: w.project('jungle-base', { name: 'Jungle Base', servePlaceIds: [JUNGLE_BASE_PLACE_ID] }) }).project;
  await w.feature.start();
  t.after(() => w.feature.stop());

  const port = w.feature.manager.port();
  const secret = await w.feature.pluginSecrets.issue('win');

  // Seed a session on win:harbor first, then send a request with Jungle Base's placeId under the same session:
  // the conflicting cached session must be evicted and resolved to win:jb.
  const first = await postPlugin(port, 'report', { session: 's-reused', machine: 'win', placeId: HARBOR_PLACE_ID, place: 'Hollow Game', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION }, secret);
  assert.equal(first.body.studioId, 'win:harbor');
  const second = await postPlugin(port, 'report', { session: 's-reused', machine: 'win', placeId: JUNGLE_BASE_PLACE_ID, place: 'Jungle Base', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION }, secret);
  assert.equal(second.body.studioId, 'win:jb', 'conflicting placeId evicts stale cached session');

  // Picker omits Start Page and playSession windows.
  const picker = w.feature.sync.candidates(jb.id);
  assert.deepEqual(picker.windows.map((x) => x.target_studio_id).sort(), ['win:harbor', 'win:jb']);

  // Dashboard readableStudioName and buildModel strip raw (placeId: N) even from legacy payloads/leases.
  assert.equal(readableStudioName({ name: `Jungle Base (placeId: ${JUNGLE_BASE_PLACE_ID})` }, 'win:jb'), 'Jungle Base');
  const model = buildModel({
    hub: 'win',
    machines: [{ id: 'win', label: 'Windows PC', enabled: true, state: 'connected', reach: { kind: 'thisPC' }, projects: [{ key: String(JUNGLE_BASE_PLACE_ID), name: null, rojo: [jb.id], studios: ['win:jb'], testCopies: [] }] }],
    studios: [{ id: 'win:jb', machine: 'win', name: `Jungle Base (placeId: ${JUNGLE_BASE_PLACE_ID})`, place: null, project: String(JUNGLE_BASE_PLACE_ID), owner: 'user', kind: 'user', status: 'idle', inUse: false, rojo: [jb.id] }],
    rojo: [{ project: jb.id, name: 'Jungle Base', host: 'win', port: jb.port, state: 'running', placeIds: [JUNGLE_BASE_PLACE_ID], holder: { studioId: 'win:jb', machine: 'win', label: `Jungle Base (placeId: ${JUNGLE_BASE_PLACE_ID})` }, syncing: { target_studio_id: 'win:jb', name: `Jungle Base (placeId: ${JUNGLE_BASE_PLACE_ID})` } }],
    testCopies: [],
  });
  const rows = model.columns[0].groups.flatMap((g) => g.rows);
  const studioRow = rows.find((r) => r.kind === 'studio' && r.id === 'win:jb');
  const rojoRow = rows.find((r) => r.kind === 'rojo' && r.id === jb.id);
  assert.equal(studioRow.name, 'Jungle Base');
  assert.equal(rojoRow.holder, 'win:jb');
  assert.equal(rojoRow.holderLabel, 'Windows PC · Jungle Base');
});

test('end-to-end: Windows PC card arrow, project panel, /api/devices-map and list_roblox_studios all agree on syncing into the second window with clean names', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(tmpDir(), 'rojo-win-sync-e2e-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const stateFile = path.join(dataDir, 'mock-state.json');
  const dynMock = path.join(dataDir, 'dyn-mock.mjs');
  fs.writeFileSync(dynMock, `
import fs from 'node:fs';
import readline from 'node:readline';
const stateFile = process.env.DYN_STATE_FILE;
const readState = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const tools = [
  { name: 'list_roblox_studios', description: 'List', inputSchema: { type: 'object', properties: {} } },
  { name: 'execute_luau', description: 'Run Luau', inputSchema: { type: 'object', properties: { studio_id: { type: 'string' }, code: { type: 'string' }, datamodel_type: { type: 'string' } } } },
];
const write = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') return write({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'dyn-mock', version: '1.0.0' } } });
  if (msg.method === 'notifications/initialized') return;
  if (msg.method === 'ping') return write({ jsonrpc: '2.0', id: msg.id, result: {} });
  if (msg.method === 'tools/list') return write({ jsonrpc: '2.0', id: msg.id, result: { tools } });
  if (msg.method === 'tools/call') {
    const { name, arguments: args = {} } = msg.params;
    const state = readState();
    if (name === 'list_roblox_studios') return write({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify({ studios: state.studios }) }] } });
    if (name === 'execute_luau') {
      const code = String(args.code ?? '');
      if (code.includes('game.PlaceId') && code.includes('game.GameId')) {
        const p = state.places[args.studio_id];
        if (!p) return write({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'Studio loading' }], isError: true } });
        return write({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify(p) }] } });
      }
      return write({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'ok' }] } });
    }
  }
});
`);

  // Initially only Hollow Game is open on win.
  fs.writeFileSync(stateFile, JSON.stringify({
    studios: [{ id: '581aa022', name: `its too soon for that (placeId: ${HARBOR_PLACE_ID})` }],
    places: {
      '581aa022': { placeId: HARBOR_PLACE_ID, universeId: 10000000012, creatorId: 900000001, creatorType: 'Group', name: 'Hollow Game', isEdit: true },
    },
  }));

  const reposDir = path.join(dataDir, 'repos');
  fs.mkdirSync(path.join(reposDir, 'harbor'), { recursive: true });
  fs.mkdirSync(path.join(reposDir, 'jungle-base'), { recursive: true });
  const harborFile = path.join(reposDir, 'harbor', 'default.project.json');
  const jbFile = path.join(reposDir, 'jungle-base', 'default.project.json');
  fs.writeFileSync(harborFile, JSON.stringify({ name: 'Hollow Game', servePlaceIds: [HARBOR_PLACE_ID], tree: { $className: 'DataModel' } }));
  fs.writeFileSync(jbFile, JSON.stringify({ name: 'Jungle Base', servePlaceIds: [JUNGLE_BASE_PLACE_ID], tree: { $className: 'DataModel' } }));

  const clock = new FakeClock(Date.now());
  const winHost = new FakePlaceHost({ machine: 'win', clock });
  winHost.addProcess({ pid: 18244, placeId: HARBOR_PLACE_ID, title: 'Hollow Game - Roblox Studio' }, 7200);
  winHost.addProcess({ pid: 29410, placeId: JUNGLE_BASE_PLACE_ID, title: 'Jungle Base - Roblox Studio' }, 18);
  const procs = new FakeRojoProcesses({ serveOnSpawn: true });

  const gw = await startGateway([
    { id: 'win', label: 'Windows PC (local)', enabled: true, transport: { kind: 'local', command: process.execPath, args: [dynMock], env: { DYN_STATE_FILE: stateFile } } },
  ], {
    dataDir,
    mode: 'full',
    deps: {
      placeHost: () => winHost,
      features: {
        rojo: {
          processes: procs.adapter(), rojoCommand: 'rojo-fake', managerPort: 0,
          pluginsDir: path.join(dataDir, 'plugins'), installMissing: false,
        },
      },
    },
  });
  t.after(() => gw.close());

  const rojoFeature = gw.gw.features.rojo;
  await rojoFeature.api.add({ projectPath: harborFile, start: true });
  const jbProj = (await rojoFeature.api.add({ projectPath: jbFile, start: true })).project;
  const pluginPort = rojoFeature.manager.port();
  const secret = await rojoFeature.pluginSecrets.issue('win');

  // Gateway lists only Hollow Game first.
  await gw.call('list_roblox_studios', {});

  // Restarted Jungle Base opens on StudioMCP (place probe fails / not ready yet) and its plugin connects.
  fs.writeFileSync(stateFile, JSON.stringify({
    studios: [
      { id: '581aa022', name: `its too soon for that (placeId: ${HARBOR_PLACE_ID})` },
      { id: '9d47dd84', name: `Jungle Base (placeId: ${JUNGLE_BASE_PLACE_ID})` },
    ],
    places: {
      '581aa022': { placeId: HARBOR_PLACE_ID, universeId: 10000000012, creatorId: 900000001, creatorType: 'Group', name: 'Hollow Game', isEdit: true },
    },
  }));

  const conn = await postPlugin(pluginPort, 'connect', {
    session: 'sess-jb-e2e', machine: 'win', placeId: JUNGLE_BASE_PLACE_ID, place: 'Jungle Base',
    project: jbProj.id, pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION,
  }, secret);
  assert.equal(conn.status, 200, JSON.stringify(conn.body));
  assert.equal(conn.body.studioId, 'win:9d47dd84', 'connect binds to Jungle Base, never Hollow Game');

  // 1. Agents' list_roblox_studios agrees and shows published place titles without "(placeId: ...)".
  const listedRes = await gw.call('list_roblox_studios', {});
  const listedJson = JSON.parse(listedRes.content[0].text);
  const listedHollow = listedJson.studios.find((s) => s.target_studio_id === 'win:581aa022');
  const listedJb = listedJson.studios.find((s) => s.target_studio_id === 'win:9d47dd84');
  assert.equal(listedHollow.name, 'its too soon for that', 'published place title, not Rojo-overwritten game.Name or (placeId: ...)');
  assert.equal(listedJb.name, 'Jungle Base', 'published place title without (placeId: ...)');
  assert.equal(listedHollow.rojo, undefined, 'Hollow Game does not claim Jungle Base Rojo project');
  assert.deepEqual(listedJb.rojo, [jbProj.id], 'Jungle Base window reports Jungle Base Rojo project');

  // 2. /api/devices-map agrees, groups Jungle Base by placeId, and has clean names.
  const mapRes = await gw.api('GET', '/devices-map');
  const mapJbStudio = mapRes.body.studios.find((s) => s.id === 'win:9d47dd84');
  const mapHollowStudio = mapRes.body.studios.find((s) => s.id === 'win:581aa022');
  const mapJbRojo = mapRes.body.rojo.find((r) => r.project === jbProj.id);
  assert.equal(mapJbStudio.name, 'Jungle Base');
  assert.equal(mapJbStudio.project, String(JUNGLE_BASE_PLACE_ID));
  assert.deepEqual(mapJbStudio.rojo, [jbProj.id]);
  assert.deepEqual(mapHollowStudio.rojo, []);
  assert.equal(mapJbRojo.holder?.studioId, 'win:9d47dd84');
  assert.equal(mapJbRojo.syncing?.name, 'Jungle Base');

  // 3. Project picker agrees and strips (placeId: ...).
  const pickerRes = await gw.api('GET', `/rojo/projects/${encodeURIComponent(jbProj.id)}/windows`);
  assert.equal(pickerRes.body.holder?.target_studio_id, 'win:9d47dd84');
  assert.equal(pickerRes.body.holder?.name, 'Jungle Base');
  assert.equal(pickerRes.body.windows.find((w) => w.target_studio_id === 'win:9d47dd84')?.holds, true);
  assert.equal(pickerRes.body.windows.find((w) => w.target_studio_id === 'win:581aa022')?.holds, false);
  assert.ok(pickerRes.body.windows.every((w) => !/\(placeId:/i.test(String(w.name ?? ''))));

  // 4. Devices UI renders the wire to Jungle Base (not Hollow Game), clean window names, and matching project panel.
  const srv = await startDashboardServer({ upstream: { base: gw.base, token: gw.gw.adminToken() } });
  t.after(() => srv.close());
  const b = await openBrowser({ width: 1440, height: 900 });
  t.after(() => b.close());
  await b.goto(`${srv.base}/#/devices&admin=test`);
  await b.waitFor(`document.querySelector('[data-machine="win"] .dv-row') !== null`, 15000, 'Windows card rows');
  await b.eval(`document.querySelector('[data-row="rojo:' + ${JSON.stringify(jbProj.id)} + '"]')?.click()`);
  await b.waitFor(`document.querySelector('.dv-panel .dv-choices') !== null`, 10000, 'project picker panel');

  const ui = await b.eval(`(() => {
    const card = document.querySelector('[data-machine="win"]');
    const studioNames = [...card.querySelectorAll('[data-row^="studio:"] .nm')].map((el) => ({ row: el.closest('[data-row]').dataset.row, text: el.textContent.trim() }));
    const jbRow = card.querySelector('[data-row="studio:win:9d47dd84"]');
    const harborRow = card.querySelector('[data-row="studio:win:581aa022"]');
    const rojoRow = card.querySelector('[data-row="rojo:' + ${JSON.stringify(jbProj.id)} + '"]');
    const wire = document.querySelector('svg.dv-wires path.rojo');
    const panelChoices = [...document.querySelectorAll('.dv-panel .dv-choice')].map((el) => ({
      on: el.classList.contains('on'),
      title: el.querySelector('.ctitle')?.textContent.trim() ?? '',
      sub: el.querySelector('.csub')?.textContent.trim() ?? '',
    }));
    const wireRect = wire ? wire.getBoundingClientRect() : null;
    const jbRect = jbRow ? jbRow.getBoundingClientRect() : null;
    const harborRect = harborRow ? harborRow.getBoundingClientRect() : null;
    const rojoRect = rojoRow ? rojoRow.getBoundingClientRect() : null;
    return {
      cardText: card.textContent,
      studioNames,
      panelChoices,
      wireEndY: wireRect ? wireRect.bottom : null,
      jbMidY: jbRect ? (jbRect.top + jbRect.bottom) / 2 : null,
      harborMidY: harborRect ? (harborRect.top + harborRect.bottom) / 2 : null,
      rojoMidY: rojoRect ? (rojoRect.top + rojoRect.bottom) / 2 : null,
    };
  })()`);

  assert.doesNotMatch(ui.cardText, /placeId:/i, 'Windows PC card never shows raw placeId');
  assert.deepEqual(ui.studioNames.find((s) => s.row === 'studio:win:9d47dd84')?.text, 'Jungle Base');
  assert.deepEqual(ui.studioNames.find((s) => s.row === 'studio:win:581aa022')?.text, 'its too soon for that');
  const activeChoice = ui.panelChoices.find((c) => c.on);
  assert.ok(activeChoice, 'one choice is active in the project panel');
  assert.match(activeChoice.title, /Jungle Base/, 'active choice in project panel is Jungle Base, not Hollow Game');
  assert.doesNotMatch(activeChoice.title, /Hollow Game|placeId:/i);
  // The wire's bottom lands near the Jungle Base row (below Hollow Game), not Hollow Game.
  assert.ok(ui.wireEndY !== null && ui.jbMidY !== null && ui.harborMidY !== null, 'wire and both studio rows rendered');
  assert.ok(Math.abs(ui.wireEndY - ui.jbMidY) < Math.abs(ui.wireEndY - ui.harborMidY),
    `Syncing wire should land on Jungle Base (midY=${ui.jbMidY}), not Hollow Game (midY=${ui.harborMidY}); wireEndY=${ui.wireEndY}`);
});

test('naming rule (Alex 10:43 UTC): Studio window = published place title (file name only for unpublished), Rojo project = project file "name" (never folder name)', async (t) => {
  // 1. resolveStudios: published place never uses file name or (placeId: ...); unpublished falls back to file name.
  const resolved = resolveStudios([
    { target_studio_id: 'win:pub', listedName: `its too soon for that (placeId: ${HARBOR_PLACE_ID})`, placeId: HARBOR_PLACE_ID, placeName: 'Hollow Game', hadEdit: true },
    { target_studio_id: 'win:pub-file', listedName: 'draft.rbxl', placeId: 999999, placeName: 'draft.rbxl', reportedName: 'draft.rbxl', hadEdit: true },
    { target_studio_id: 'win:unpub', listedName: 'local-sandbox.rbxl', unpublished: true, hadEdit: true },
  ], [
    { pid: 101, placeId: HARBOR_PLACE_ID, title: 'its too soon for that - Roblox Studio' },
    { pid: 102, placeId: 999999, title: 'My Published Place - Roblox Studio', file: 'C:\\Games\\draft.rbxl' },
    { pid: 103, file: 'C:\\Games\\local-sandbox.rbxl', title: 'local-sandbox.rbxl - Roblox Studio' },
  ]);
  assert.equal(resolved.get('win:pub').displayName, 'its too soon for that');
  assert.equal(resolved.get('win:pub-file').displayName, 'My Published Place', 'published place uses place title, never its .rbxl file name');
  assert.equal(resolved.get('win:pub-file').agentName, null);
  assert.equal(resolved.get('win:unpub').displayName, 'local-sandbox.rbxl', 'unpublished place falls back to its file name');

  // 2. Activity labelsFrom strips (placeId: ...) and raw studio ids.
  const labels = labelsFrom({
    machines: [{ id: 'win', label: 'Windows PC' }],
    studios: [
      { id: 'win:581aa022', name: `its too soon for that (placeId: ${HARBOR_PLACE_ID})`, place: null },
      { id: 'agent:84261289-fca0-4b02-a8f3-be5cc0b5eca7', name: 'agent:84261289-fca0-4b02-a8f3-be5cc0b5eca7', place: null },
    ],
  });
  assert.equal(labels.studios.get('win:581aa022'), 'its too soon for that');
  assert.equal(labels.studios.get('agent:84261289-fca0-4b02-a8f3-be5cc0b5eca7'), '');

  // 3. Rojo projects: stale folder name in rojo-projects.json refreshes to project file "name", live edits reflect immediately, and picker uses project file "name".
  const dataDir = fs.mkdtempSync(path.join(tmpDir(), 'rojo-naming-'));
  const homeDir = fs.mkdtempSync(path.join(tmpDir(), 'rojo-naming-home-'));
  t.after(() => { fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(homeDir, { recursive: true, force: true }); });
  const gh = path.join(homeDir, 'Documents', 'GitHub');
  fs.mkdirSync(path.join(gh, 'Diamond-Dig'), { recursive: true });
  fs.mkdirSync(path.join(gh, 'Prairie-Fort'), { recursive: true });
  const digFile = path.join(gh, 'Diamond-Dig', 'game.project.json');
  const orchardGame = path.join(gh, 'Prairie-Fort', 'game.project.json');
  const orchardLobby = path.join(gh, 'Prairie-Fort', 'lobby.project.json');
  fs.writeFileSync(digFile, JSON.stringify({ name: 'Diamond Dig', servePlaceIds: [100000000000031], tree: { $className: 'DataModel' } }));
  fs.writeFileSync(orchardGame, JSON.stringify({ name: '[Game] Prairie Fort', servePlaceIds: [10000000000032], tree: { $className: 'DataModel' } }));
  fs.writeFileSync(orchardLobby, JSON.stringify({ name: '[Lobby] Prairie Fort', servePlaceIds: [100000000000033], tree: { $className: 'DataModel' } }));
  // Seed rojo-projects.json with stale folder name "Diamond-Dig".
  fs.writeFileSync(path.join(dataDir, 'rojo-projects.json'), JSON.stringify({
    projects: [{ id: 'diamond-dig-1ee6b81', name: 'Diamond-Dig', projectPath: digFile, port: 34903, desiredRunning: false }],
  }, null, 2));

  const w = await createRojoWorld({ dataDir, deps: { pickerHome: homeDir, pickerOs: 'windows' } });
  await w.feature.start();
  t.after(() => w.feature.stop());

  assert.equal(w.feature.api.list()[0].name, 'Diamond Dig', 'load() replaces stale folder name with .project.json "name"');
  const persisted = JSON.parse(fs.readFileSync(path.join(dataDir, 'rojo-projects.json'), 'utf8'));
  assert.equal(persisted.projects[0].name, 'Diamond Dig', 'refreshed name is saved back to rojo-projects.json');

  const detected = await w.feature.api.pickerDetect('win');
  assert.deepEqual(detected.found.map((f) => f.name).sort(), ['[Game] Prairie Fort', '[Lobby] Prairie Fort'], 'picker names discovered files from their .project.json "name", not their folder');

  // Live edit to .project.json "name" updates publicProject immediately (advance mtime so cache invalidates).
  fs.writeFileSync(digFile, JSON.stringify({ name: 'Diamond Dig v2', servePlaceIds: [100000000000031], tree: { $className: 'DataModel' } }));
  const future = new Date(Date.now() + 5000);
  fs.utimesSync(digFile, future, future);
  assert.equal(w.feature.api.list()[0].name, 'Diamond Dig v2');
});

test('a lease whose window has a place its project does not serve is forgotten (kept from a mis-matched build across a restart), so the project syncs into its own window; the window keeps its own sync', async (t) => {
  const w = await createRojoWorld({ managerPort: 0 });
  w.studios.add('win:harbor', { name: `its too soon for that (placeId: ${HARBOR_PLACE_ID})`, placeId: HARBOR_PLACE_ID });
  w.studios.add('win:jb', { name: `Jungle Base (placeId: ${JUNGLE_BASE_PLACE_ID})`, placeId: JUNGLE_BASE_PLACE_ID });
  w.studios.add('win:copy', { name: 'jungle-base-copy.rbxl', placeId: 0 });
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [HARBOR_PLACE_ID] }) }).project;
  const jb = w.feature.api.add({ projectPath: w.project('jungle-base', { name: 'Jungle Base', servePlaceIds: [JUNGLE_BASE_PLACE_ID] }) }).project;
  const lab = w.feature.api.add({ projectPath: w.project('lab', { name: 'Lab' }) }).project;
  await w.feature.start();
  t.after(() => w.feature.stop());

  // As on 2026-12-05: Jungle Base's lease sits on Alex's Hollow window (a plugin matched to the wrong window, saved and restored).
  w.feature.leases.acquire(jb.id, { id: 'win:harbor', machine: 'win', label: 'its too soon for that' }, { by: 'plugin', now: w.clock.now() });
  w.feature.leases.acquire(lab.id, { id: 'win:copy', machine: 'win' }, { by: 'agent', now: w.clock.now() });
  assert.equal(w.feature.leases.holderOf(jb.id)?.studioId, 'win:harbor');

  w.feature.sync.sweep();
  assert.equal(w.feature.leases.holderOf(jb.id), null, 'the wrong record is forgotten');
  assert.equal(w.feature.leases.holderOf(lab.id)?.studioId, 'win:copy', 'an unpublished window and a project with no servePlaceIds are kept');
  const d = w.activity.list().find((e) => e.constant === 'rojo.ROJO_LEASES_DROP_PLACE_MISMATCH');
  assert.match(d.summary, new RegExp(`Forgot that its too soon for that syncs 'Jungle Base': that window has place ${HARBOR_PLACE_ID} open`));

  // The sweep runs inside every claim too: Jungle Base now goes to its own window, and Hollow Game to Alex's window.
  const own = (/** @type {*} */ p) => w.feature.servers.find(p.id).project;
  w.feature.sync.claim({ target: { fullId: 'win:jb', machine: 'win' }, project: own(jb) });
  assert.equal(w.feature.leases.holderOf(jb.id)?.studioId, 'win:jb');
  w.feature.sync.claim({ target: { fullId: 'win:harbor', machine: 'win' }, project: own(harbor), by: 'plugin' });
  w.feature.sync.sweep();
  assert.equal(w.feature.leases.holderOf(harbor.id)?.studioId, 'win:harbor', 'a matching lease stays');
  assert.equal(w.feature.leases.holderOf(jb.id)?.studioId, 'win:jb');
});

test('after a restart, a sync restored onto the wrong window re-attaches to its own: the plugin syncing Jungle Base is kept, never told to disconnect (2026-12-05, 11:44)', async (t) => {
  const w = await createRojoWorld({ managerPort: 0 });
  w.studios.add('win:harbor', { name: `its too soon for that (placeId: ${HARBOR_PLACE_ID})`, placeId: HARBOR_PLACE_ID });
  w.studios.add('win:jb', { name: `Jungle Base (placeId: ${JUNGLE_BASE_PLACE_ID})`, placeId: JUNGLE_BASE_PLACE_ID });
  w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [HARBOR_PLACE_ID] }) });
  const jb = w.feature.api.add({ projectPath: w.project('jungle-base', { name: 'Jungle Base', servePlaceIds: [JUNGLE_BASE_PLACE_ID] }) }).project;
  // What the restart restored: the lease a build without the placeId check had put on Alex's Hollow window (its plugin
  // session was matched there, so before the restart every report agreed and the sync kept working).
  const { restored } = w.feature.leases.restore([{ project: jb.id, studioId: 'win:harbor', machine: 'win', label: 'its too soon for that', since: w.clock.now(), by: 'plugin', link: 'thisPC' }], { now: w.clock.now(), isListed: () => true });
  assert.equal(restored.length, 1);
  await w.feature.start();
  t.after(() => w.feature.stop());

  const port = w.feature.manager.port();
  const secret = await w.feature.pluginSecrets.issue('win');
  // The new process has no session cache: Jungle Base's plugin is matched by its placeId to its real window.
  const rep = await postPlugin(port, 'report', { session: 'sess-after-restart', machine: 'win', placeId: JUNGLE_BASE_PLACE_ID, place: 'Jungle Base', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, connected: jb.id }, secret);
  assert.equal(rep.body.studioId, 'win:jb');
  assert.equal(rep.body.action, 'keep', `the running sync is kept, not cut: ${rep.body.why ?? ''}`);
  assert.equal(w.feature.leases.holderOf(jb.id)?.studioId, 'win:jb', 'the binding is back on its own window');
});
