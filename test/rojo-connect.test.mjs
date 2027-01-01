// rojo_connect and the project picker (src/features/rojo/sync.js through the
// feature and a real Router): the plugin script runs through execute_luau,
// a project syncs to one window at a time (refused naming the holder), agents
// take it over only with takeover: true and only from windows the gateway
// opened, the user moves it anywhere from the picker, and the Devices map
// gets each project's host, port and holder. Under it, pure: how long a lease
// outlives its window (src/core/rojoLease.js) and which machines may sync
// (src/core/rojoAccess.js). Last, a sync into a Studio on another person's PC
// (Kim's), only when Alex picks that window on the dashboard (rojo.maySync
// 'dashboard'). Machines, Studios and the plugin are fakes
// (src/features/rojo/fakes.js).
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { maySync, syncRefusal } from '../src/core/rojoAccess.js';
import { RojoLeases } from '../src/core/rojoLease.js';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { ROJO_CONNECT_CARRY_PLUGIN_WAIT_MS, ROJO_CONNECT_CARRY_RETRY_MS, ROJO_CONNECT_RELEASE_AFTER_GONE_MS, ROJO_CONNECT_TIMEOUT_SECONDS, ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS, ROJO_PLUGIN_MISSING_TEXT } from '../src/constants/rojo.js';

/** A world with the Hollow Game project and windows: Alex's own Studio, an open_place window and a test copy on win, one Studio on the Mac. */
async function harbor(o = {}) {
  const w = await createRojoWorld({ gatewayWindows: ['win:opened'], ...o });
  w.studios.add('win:alex', { name: 'Hollow Game', placeId: 555 })
    .add('win:opened', { name: 'Hollow Game', placeId: 555 })
    .add('win:copy', { name: 'Hollow Game copy', placeId: 555, testCopy: true })
    .add('win:other', { name: 'Sim', placeId: 777 })
    .add('agent:mac', { name: 'Hollow Game', placeId: 555 });
  const { project } = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [555] }) });
  w.feature.api.add({ projectPath: w.project('sim', { name: 'Sim', servePlaceIds: [777] }) });
  return { ...w, id: project.id, port: project.port };
}

test('connect runs the plugin script (accepting the initial sync) and the window holds the project', async () => {
  const w = await harbor();
  const r = await w.call('rojo_connect', { target_studio_id: 'win:copy', project: 'Hollow Game' });
  assert.equal(r.isError, false, r.text);
  assert.deepEqual({ ok: r.value.ok, action: r.value.action, target: r.value.target_studio_id, connected: r.value.connected, projectId: r.value.projectId, pluginVersion: r.value.pluginVersion, name: r.value.project.name },
    { ok: true, action: 'connect', target: 'win:copy', connected: true, projectId: w.id, pluginVersion: 2, name: 'Hollow Game' });
  assert.equal(r.value.notice, undefined);
  const [script] = w.studios.scripts;
  assert.deepEqual({ fullId: script.fullId, action: script.action, project: script.project, accept: script.accept }, { fullId: 'win:copy', action: 'connect', project: w.id, accept: 'true' });
  assert.match(script.code, new RegExp(`timeout = ${ROJO_CONNECT_TIMEOUT_SECONDS},`));
  // The address comes from the gateway: this PC's project, on loopback.
  assert.deepEqual({ host: script.host, port: script.port }, { host: 'localhost', port: w.port });
  assert.deepEqual(w.feature.rojoProjectsOf('win:copy'), [w.id]);
  const granted = w.decisions().find((d) => d.constant === 'rojo.ROJO_CONNECT_EXCLUSIVE');
  assert.equal(granted.detail.outcome, 'granted');
  assert.equal(granted.studio, 'win:copy');

  // Asking again from the same window is fine.
  assert.equal((await w.call('rojo_connect', { target_studio_id: 'win:copy', project: w.id })).isError, false);

  const status = await w.call('rojo_connect', { target_studio_id: 'win:copy', action: 'status' });
  assert.deepEqual({ connected: status.value.connected, syncing: status.value.syncing }, { connected: true, syncing: [w.id] });
});

test("agents never take a project from the user's own Studio, with or without takeover", async () => {
  const w = await harbor();
  // Alex synced his own Studio from the picker.
  const moved = await w.feature.api.pick(w.id, { action: 'move', target_studio_id: 'win:alex' });
  assert.equal(moved.ok, true, moved.error);
  for (const takeover of [false, true]) {
    const r = await w.call('rojo_connect', { target_studio_id: 'win:copy', project: 'Hollow Game', takeover });
    assert.equal(r.isError, true);
    assert.match(r.text, /syncing to the user's own Studio Hollow Game \(win:alex\) on 'win'.*Agents never take a project from the user's Studio, even with takeover: true\. Ask the user to move it .*\(fixed in code: rojo\.ROJO_CONNECT_KEEP_USER_STUDIO\)$/);
  }
  assert.deepEqual(w.feature.rojoProjectsOf('win:alex'), [w.id]);
  assert.equal(w.studios.scripts.filter((s) => s.fullId === 'win:copy').length, 0);
  assert.equal(w.decisions().filter((d) => d.constant === 'rojo.ROJO_CONNECT_KEEP_USER_STUDIO').length, 2);
  // An agent may still sync the user's Studio itself when nobody holds the project (only told to avoid it).
  const sim = await w.call('rojo_connect', { target_studio_id: 'win:other', project: 'Sim' });
  assert.equal(sim.isError, false);
});

test('ROJO_CONNECT_SAME_GAME_ONLY: rojo_connect never syncs into another game, even with takeover; an unpublished window may; the map marks each window compatible', async () => {
  const w = await harbor();
  w.studios.add('win:local', { name: 'Untitled copy', placeId: null });
  for (const takeover of [false, true]) {
    const r = await w.call('rojo_connect', { target_studio_id: 'win:other', project: 'Hollow Game', takeover });
    assert.equal(r.isError, true);
    assert.match(r.text, /^Sim is a different game; Hollow Game only syncs into Hollow Game \(fixed in code: rojo\.ROJO_CONNECT_SAME_GAME_ONLY\)$/);
  }
  assert.equal(w.studios.scripts.length, 0, 'nothing ran in Studio');
  assert.equal(w.feature.leases.holderOf(w.id), null);
  assert.ok(w.decisions().some((d) => d.constant === 'rojo.ROJO_CONNECT_SAME_GAME_ONLY' && d.action === 'refuse' && d.studio === 'win:other'));
  // A window with no published place (PlaceId 0, a local copy) is allowed.
  const local = await w.call('rojo_connect', { target_studio_id: 'win:local', project: 'Hollow Game' });
  assert.equal(local.isError, false, local.text);
  // The map: every window per project, compatible false only for another game's.
  const map = Object.fromEntries(w.feature.api.map().map((e) => [e.name, e]));
  const compat = (name) => Object.fromEntries(map[name].candidates.map((c) => [c.target_studio_id, c.compatible]));
  assert.deepEqual(compat('Hollow Game'), { 'win:alex': true, 'win:opened': true, 'win:copy': true, 'win:other': false, 'agent:mac': true, 'win:local': true });
  assert.deepEqual(compat('Sim'), { 'win:alex': false, 'win:opened': false, 'win:copy': false, 'win:other': true, 'agent:mac': false, 'win:local': true });
  assert.equal(map['Hollow Game'].candidates.find((c) => c.target_studio_id === 'win:other').why, 'Sim is a different game; Hollow Game only syncs into Hollow Game');
});

test('Studios on machines that may not sync are refused by rule; across machines only over an allowed link', async () => {
  const w = await harbor({ values: { machines: { agent: { 'rojo.maySync': 'no' } } } });
  const r = await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  assert.equal(r.isError, true);
  assert.match(r.text, /Studios on 'agent' may not sync Rojo projects\. Pick a Studio on 'win' from list_roblox_studios\. \(rule: Studios on this machine may sync Rojo projects\)/);
  const d = await w.call('rojo_connect', { target_studio_id: 'agent:mac', action: 'disconnect' });
  assert.match(d.text, /Studios on 'agent' may not sync/);
  assert.equal(w.studios.scripts.length, 0);
  assert.match((await w.call('rojo_connect', { target_studio_id: 'nonsense', project: 'Hollow Game' })).text, /target_studio_id/);

  // With a link allowed the sync goes through (test/rojo-links.test.mjs has the rest).
  const linked = await harbor({ values: { global: { 'rojo.links.allowed': ['thisPC', 'appTunnel'] }, machines: { agent: { 'rojo.maySync': 'yes' } } } });
  const x = await linked.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  assert.equal(x.isError, false, x.text);
  assert.equal(linked.feature.leases.holderOf(linked.id).link, 'appTunnel');
  const noLink = await harbor({ values: { global: { 'rojo.links.allowed': ['thisPC'] }, machines: { agent: { 'rojo.maySync': 'yes' } } } });
  assert.match((await noLink.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' })).text, /rule: Ways a project may reach another machine/);
});

test('ROJO_CONNECT_FREE_GONE_HOLDER: a window closed while holding a project frees it at once for a window of the same machine (no two-minute wait)', async () => {
  const w = await harbor();
  assert.equal((await w.feature.api.pick(w.id, { action: 'move', target_studio_id: 'win:alex' })).ok, true);
  // Alex restarts his Studio: the old window leaves the list, the same place opens as a new one.
  w.studios.windows.delete('win:alex');
  w.studios.add('win:alex2', { name: 'Hollow Game', placeId: 555 });
  const r = await w.call('rojo_connect', { target_studio_id: 'win:alex2', project: 'Hollow Game' });
  assert.equal(r.isError, false, r.text);
  assert.deepEqual(w.feature.rojoProjectsOf('win:alex2'), [w.id]);
  const freed = w.decisions().filter((d) => d.constant === 'rojo.ROJO_CONNECT_FREE_GONE_HOLDER');
  assert.equal(freed.length, 1);
  assert.match(freed[0].summary, /^Freed Rojo project 'Hollow Game' from .*win:alex.* at once: that window is no longer open there, and win:alex2 asked for it$/);
  // A window still listed is never freed this way: the user's own Studio keeps it.
  const other = await w.call('rojo_connect', { target_studio_id: 'win:copy', project: 'Hollow Game' });
  assert.equal(other.isError, true);
  assert.match(other.text, /ROJO_CONNECT_KEEP_USER_STUDIO/);
  // Nor a window on another machine: the Mac waits out ROJO_CONNECT_RELEASE_AFTER_GONE_MS.
  w.studios.windows.delete('win:alex2');
  const mac = await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  assert.equal(mac.isError, true, mac.text);
  assert.equal(w.decisions().filter((d) => d.constant === 'rojo.ROJO_CONNECT_FREE_GONE_HOLDER').length, 1);
});

test('ROJO_CONNECT_CARRY_PLUGIN_WAIT_MS: a reopened window whose gateway plugin is still starting gets the sync once the plugin runs, not "None" (2026-12-06 20:36Z, Hollow Game)', async () => {
  const w = await harbor();
  assert.equal((await w.feature.api.pick(w.id, { action: 'move', target_studio_id: 'win:alex' })).ok, true);
  const held = w.feature.syncsHeld('win:alex');
  w.studios.windows.delete('win:alex');
  // Listed in MCP before Studio runs its plugins: the first tries find no gateway plugin; it starts on the third.
  w.studios.add('win:alex2', { name: 'Hollow Game', placeId: 555, plugin: 'missing' });
  const push = w.studios.scripts.push.bind(w.studios.scripts);
  /** @type {Record<string, number>} */
  const tries = {};
  w.studios.scripts.push = (/** @type {*} */ s) => {
    tries[s.fullId] = (tries[s.fullId] ?? 0) + 1;
    if (s.fullId === 'win:alex2' && tries[s.fullId] === 3) /** @type {*} */ (w.studios.windows.get('win:alex2')).plugin = 'ok';
    return push(s);
  };
  assert.deepEqual(await w.feature.carrySyncs('win:alex', 'win:alex2', held), [{ project: w.id, ok: true }]);
  assert.equal(tries['win:alex2'], 3);
  assert.deepEqual(w.feature.rojoProjectsOf('win:alex2'), [w.id]);
  const carried = w.decisions().filter((d) => d.constant === 'rojo.ROJO_CONNECT_CARRY_ON_RESTART');
  assert.equal(carried.length, 1, 'one Decision, for the carry that worked');
  assert.match(carried[0].summary, /^Carried the Rojo sync of 'Hollow Game' from win:alex to the reopened win:alex2 after a restart$/);

  // A plugin that never starts: tried every ROJO_CONNECT_CARRY_RETRY_MS until ROJO_CONNECT_CARRY_PLUGIN_WAIT_MS, then one Decision says why.
  w.studios.windows.delete('win:alex2');
  w.studios.add('win:alex3', { name: 'Hollow Game', placeId: 555, plugin: 'missing' });
  const never = await w.feature.carrySyncs('win:alex2', 'win:alex3', [{ project: w.id, by: 'user' }]);
  assert.equal(never.length, 1);
  assert.equal(never[0].ok, false);
  assert.ok(String(never[0].error).includes(ROJO_PLUGIN_MISSING_TEXT), never[0].error);
  assert.equal(tries['win:alex3'], ROJO_CONNECT_CARRY_PLUGIN_WAIT_MS / ROJO_CONNECT_CARRY_RETRY_MS + 1);
  const last = w.decisions().filter((d) => d.constant === 'rojo.ROJO_CONNECT_CARRY_ON_RESTART');
  assert.equal(last.length, 2, 'one more Decision, not one per try');
  assert.match(last[1].summary, /^Could not carry the Rojo sync of 'Hollow Game'/);
});

// ------------------------------------------------------------ leases and rules, pure

/** A registry with rule values: {global: {...}, machines: {m: {...}}}. */
function rules(values = {}) {
  const r = createRegistry();
  r.useValues(values);
  return r;
}
const WIN = { id: 'win:a1', machine: 'win', label: 'Hollow Game' };
const MAC = { id: 'agent:b2', machine: 'agent', label: 'Hollow Game' };
const T0 = Date.parse('2026-12-04T10:00:00Z');

test('a window that is gone keeps its project for ROJO_CONNECT_RELEASE_AFTER_GONE_MS, then the project is freed', () => {
  const after = ROJO_CONNECT_RELEASE_AFTER_GONE_MS;
  const leases = new RojoLeases({ rules: rules() });
  leases.acquire('hollow-game', WIN, { now: T0 });
  assert.deepEqual(leases.onStudioGone('win:a1', T0 + 1000), []);
  assert.equal(leases.list()[0].holder.goneAt, T0 + 1000);
  assert.equal(leases.acquire('hollow-game', MAC, { now: T0 + 20000 }).detail.holderGone, true, 'still held during the grace period');
  // back in the list: the clock resets
  leases.onStudioSeen('win:a1');
  assert.deepEqual(leases.onStudioGone('win:a1', T0 + 40000), []);
  assert.deepEqual(leases.onStudioGone('win:a1', T0 + 40000 + after - 1), []);
  const freed = leases.onStudioGone('win:a1', T0 + 40000 + after);
  assert.equal(freed.length, 1);
  assert.equal(freed[0].constant, 'rojo.ROJO_CONNECT_RELEASE_AFTER_GONE_MS');
  assert.equal(freed[0].valueFrom, 'constant');
  assert.match(freed[0].forAgent(), new RegExp(`freed from Studio Hollow Game \\(win:a1\\) on 'win': the window was gone for ${after / 1000} s`));
  assert.deepEqual(leases.list(['hollow-game']), [{ project: 'hollow-game', holder: null, also: [] }]);
  assert.equal(leases.acquire('hollow-game', MAC, { now: T0 + 40000 + after + 1 }).detail.outcome, 'granted');
});

test('per-machine rules let any machine sync, but across machines only over an allowed link', () => {
  const machines = ['win', 'agent', 'igloo'];
  const r = rules({ global: { 'rojo.links.allowed': ['thisPC'] }, machines: { agent: { 'rojo.maySync': 'yes' }, igloo: { 'rojo.mayHost': 'yes' }, win: { 'rojo.maySync': 'no' } } });
  assert.deepEqual(machines.filter((m) => maySync(r, m, 'win')), ['agent', 'igloo']);
  const winRefused = syncRefusal({ rules: r, machines, hub: 'win', machine: 'win', host: 'win', project: 'p' });
  assert.equal(winRefused.rule, 'rojo.maySync');
  assert.equal(winRefused.detail.syncMachines, "'agent' or 'igloo'");
  const noLink = syncRefusal({ rules: r, machines, hub: 'win', machine: 'agent', host: 'igloo', project: 'p' });
  assert.equal(noLink.rule, 'rojo.links.allowed');
  const r2 = rules({ global: { 'rojo.links.allowed': ['thisPC', 'sshTunnel'] }, machines: { agent: { 'rojo.maySync': 'yes' } } });
  assert.equal(syncRefusal({ rules: r2, machines, hub: 'win', machine: 'agent', host: 'win', project: 'p' }), null);
  assert.equal(syncRefusal({ rules: r2, machines, hub: 'win', machine: 'agent', host: 'igloo', project: 'p' }).rule, 'rojo.mayHost');
});

// ------------------------------------------------------------ a window on another person's PC

/** Hollow Game on the hub; Alex's window on win, Kim's window on his PC (through his app), and a Mac window. */
async function pickWorld() {
  const w = await createRojoWorld({ machines: [{ id: 'win' }, { id: 'agent', remote: true }, { id: 'igloo', remote: true }], managerPort: 0, values: { machines: { igloo: { 'rojo.maySync': 'dashboard' } } } });
  w.studios.add('win:alex', { name: 'Hollow Game', placeId: 555 })
    .add('igloo:pc', { name: 'Hollow Game', placeId: 555 })
    .add('agent:mac', { name: 'Hollow Game', placeId: 555 });
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [555] }) }).project;
  return { ...w, harbor };
}

test('agents and Kim\'s own plugin never sync into Kim\'s Studios; agents never take Alex\'s pick from there', async () => {
  const w = await pickWorld();
  const agent = await w.call('rojo_connect', { target_studio_id: 'igloo:pc', project: 'Hollow Game' });
  assert.equal(agent.isError, true);
  assert.match(agent.text, /rule: Studios on this machine may sync Rojo projects/);
  assert.equal(w.studios.scripts.length, 0, 'nothing ran in Kim\'s Studio');
  const status = await w.call('rojo_connect', { target_studio_id: 'igloo:pc', action: 'status' });
  assert.equal(status.isError, true, 'agents do not even ask it');

  // The plugin panel in Kim's Studio: no Sync button, and its own Sync is refused.
  const plugin = w.feature.api.plugin;
  const listed = plugin.projects({ machine: 'igloo', studioId: 'igloo:pc', placeId: 555 });
  assert.equal(listed.projects.find((p) => p.id === w.harbor.id).action, 'none');
  assert.equal(listed.pickOnly, true, 'the panel says syncs there are picked on the dashboard');
  assert.equal(plugin.projects({ machine: 'win', studioId: 'win:alex', placeId: 555 }).pickOnly, undefined, 'the hub syncs anything');
  const own = await plugin.connect({ machine: 'igloo', studioId: 'igloo:pc', project: w.harbor.id });
  assert.deepEqual([own.ok, own.reason], [false, 'rojo.maySync']);
  // A sync started there by hand is told to disconnect.
  const hand = plugin.report({ machine: 'igloo', studioId: 'igloo:pc', connected: w.harbor.id });
  assert.equal(hand.action, 'disconnect');
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null);

  // Alex's pick holds; an agent's takeover into his own window on the hub is refused (Kim's window is not the gateway's).
  assert.equal((await w.feature.api.pick(w.harbor.id, { action: 'move', target_studio_id: 'igloo:pc' })).ok, true);
  const taken = await w.call('rojo_connect', { target_studio_id: 'win:alex', project: 'Hollow Game', takeover: true });
  assert.equal(taken.isError, true);
  assert.match(taken.text, /ROJO_CONNECT_KEEP_USER_STUDIO/);
  assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'igloo:pc');
  // Its plugin reporting the sync keeps it.
  w.clock.advance(ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS * 1000);
  assert.equal(plugin.report({ machine: 'igloo', studioId: 'igloo:pc', connected: w.harbor.id }).action, 'keep');
  assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'igloo:pc');
});

test('a dashboard pick follows a reopened place and a plugin swap without authorizing another sync', async () => {
  const w = await pickWorld();
  const id = w.harbor.id;
  assert.equal((await w.feature.api.pick(id, { action: 'move', target_studio_id: 'igloo:pc' })).ok, true);
  w.feature.sync.sweep();
  w.clock.advance(1);
  w.studios.windows.delete('igloo:pc');
  w.studios.add('igloo:new', { name: 'Hollow Game', placeId: 555 });
  w.feature.sync.sweep();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(w.studios.windows.get('igloo:new').connected, id);
  const handoff = { machine: 'igloo', studioId: 'igloo:new', project: id, placeId: 555, swap: 1 };
  const plugin = w.feature.api.plugin;
  assert.equal((await plugin.connect(handoff)).outcome, 'already');
  assert.equal(w.feature.leases.holderOf(id).by, 'user');
  const agent = await w.call('rojo_connect', { target_studio_id: handoff.studioId, project: id });
  assert.equal(agent.isError, true, 'an agent cannot reuse the pick');
  w.studios.add('igloo:other', { name: 'Hollow Game', placeId: 555 });
  assert.equal((await plugin.connect({ ...handoff, studioId: 'igloo:other', takeover: true, confirm: true })).reason, 'rojo.maySync');
  const other = w.feature.api.add({ projectPath: w.project('other', { servePlaceIds: [555] }) }).project;
  assert.equal((await plugin.connect({ ...handoff, project: other.id })).reason, 'rojo.maySync');
  assert.equal(w.feature.leases.holderOf(id).studioId, 'igloo:new');
  plugin.disconnect(handoff);
  assert.equal((await plugin.connect(handoff)).reason, 'rojo.maySync', 'the pick ended');
});

test('a machine whose link is down (the user 2026-12-12: four "Unidentified Studio" rows of an offline machine with Move here): its windows leave the picker and the places, the sync there says so, and None frees it', async () => {
  const w = await pickWorld();
  const moved = await w.feature.api.pick(w.harbor.id, { action: 'move', target_studio_id: 'igloo:pc' });
  assert.equal(moved.ok, true, moved.error);
  w.studios.add('igloo:old', { name: null });
  w.studios.down.add('igloo');
  const picker = w.feature.api.windows(w.harbor.id);
  assert.deepEqual(picker.windows.map((x) => x.target_studio_id).filter((id) => id.startsWith('igloo:')), [], 'nothing on the offline machine is offered, its sync window included');
  assert.deepEqual(picker.windows.map((x) => x.target_studio_id).sort(), ['agent:mac', 'win:alex']);
  assert.deepEqual([picker.holder.target_studio_id, picker.holder.down], ['igloo:pc', true], 'the holder says its machine is down');
  const places = w.feature.api.listWithPlaces().find((p) => p.id === w.harbor.id).places[0];
  assert.deepEqual(places.windows.map((x) => x.target_studio_id).sort(), ['agent:mac', 'win:alex'], 'a place is not open on an offline machine');
  // Its window can't be reached to stop: None still frees the project.
  w.studios.windows.get('igloo:pc').fail = 'not reachable';
  const none = await w.feature.api.pick(w.harbor.id, { action: 'none' });
  assert.equal(none.ok, true, none.error);
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null);
  // Back up: its windows are offered again, and the holder no longer says down.
  w.studios.down.delete('igloo');
  assert.ok(w.feature.api.windows(w.harbor.id).windows.some((x) => x.target_studio_id === 'igloo:pc'));
});
