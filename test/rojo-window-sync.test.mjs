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
import http from 'node:http';
import path from 'node:path';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { ROJO_GATEWAY_PLUGIN_VERSION, ROJO_PLUGIN_SECRET_HEADER } from '../src/constants/rojo.js';

globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:1', port: '1' });
globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history = /** @type {*} */ ({ replaceState: () => {} });
const { buildModel, readableStudioName } = await import('../dashboard/views/devices.js');
const { labelsFrom } = await import('../dashboard/views/activity.js');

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
