// rojo_connect and the project picker (src/features/rojo/sync.js through the
// feature and a real Router): the plugin script runs through execute_luau,
// a project syncs to one window at a time (refused naming the holder), agents
// take it over only with takeover: true and only from windows the gateway
// opened, the user moves it anywhere from the picker, and the Devices map
// gets each project's host, port and holder. Machines, Studios and the plugin
// are fakes (src/features/rojo/fakes.js).
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { RojoLeases } from '../src/core/rojoLease.js';
import { ROJO_CONNECT_CARRY_PLUGIN_WAIT_MS, ROJO_CONNECT_CARRY_RETRY_MS, ROJO_CONNECT_RELEASE_AFTER_GONE_MS, ROJO_CONNECT_TIMEOUT_SECONDS, ROJO_PLUGIN_MISSING_TEXT, ROJO_PLUGIN_NOT_LOADED_TEXT } from '../src/constants/rojo.js';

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

test('a second window is refused, naming the holder and how to take over; nothing runs there', async () => {
  const w = await harbor();
  await w.call('rojo_connect', { target_studio_id: 'win:copy', project: 'Hollow Game' });
  const r = await w.call('rojo_connect', { target_studio_id: 'win:opened', project: 'Hollow Game' });
  assert.equal(r.isError, true);
  assert.match(r.text, new RegExp(`^Rojo project '${w.id}' is already syncing to Studio Hollow Game copy \\(win:copy\\) on 'win' \\(since 2026-12-04T10:00:00\\.000Z\\).*call rojo_connect again with takeover: true.*\\(fixed in code: rojo\\.ROJO_CONNECT_EXCLUSIVE\\)$`));
  assert.equal(w.studios.scripts.filter((s) => s.fullId === 'win:opened').length, 0);
  assert.deepEqual(w.feature.rojoProjectsOf('win:copy'), [w.id]);
  assert.ok(w.decisions().some((d) => d.constant === 'rojo.ROJO_CONNECT_EXCLUSIVE' && d.action === 'refuse' && d.studio === 'win:opened'));
});

test('takeover: true moves it from a window the gateway opened, disconnecting that window first', async () => {
  const w = await harbor();
  await w.call('rojo_connect', { target_studio_id: 'win:copy', project: 'Hollow Game' });
  const r = await w.call('rojo_connect', { target_studio_id: 'win:opened', project: 'Hollow Game', takeover: true });
  assert.equal(r.isError, false, r.text);
  assert.match(r.value.notice, /^Took Rojo project '.*' over from Studio Hollow Game copy \(win:copy\) on 'win'; that window no longer syncs it\./);
  assert.deepEqual(r.value.previous, { target_studio_id: 'win:copy', disconnected: true });
  assert.deepEqual(w.studios.scripts.slice(1).map((s) => [s.fullId, s.action]), [['win:copy', 'disconnect'], ['win:opened', 'connect']]);
  assert.equal(w.studios.windows.get('win:copy').connected, null);
  assert.deepEqual(w.feature.rojoProjectsOf('win:opened'), [w.id]);
  assert.deepEqual(w.feature.rojoProjectsOf('win:copy'), []);
  assert.ok(w.decisions().some((d) => d.constant === 'rojo.ROJO_CONNECT_TAKEOVER' && d.detail.previousId === 'win:copy'));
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

test('the picker lists candidate windows, moves the sync anywhere (the user may), and disconnects or picks none', async () => {
  const w = await harbor();
  await w.call('rojo_connect', { target_studio_id: 'win:copy', project: 'Hollow Game' });
  const c = w.feature.api.windows(w.id);
  assert.equal(c.project.id, w.id);
  assert.deepEqual({ id: c.holder.target_studio_id, userStudio: c.holder.userStudio, by: c.holder.by }, { id: 'win:copy', userStudio: false, by: 'agent' });
  assert.deepEqual(c.windows.map((x) => [x.target_studio_id, x.kind, x.holds, x.placeMatches, x.compatible, x.allowed]), [
    ['win:copy', 'testCopy', true, true, true, true],
    ['agent:mac', 'user', false, true, true, true],
    ['win:alex', 'user', false, true, true, true],
    ['win:opened', 'opened', false, true, true, true],
    ['win:other', 'user', false, false, false, false],
  ]);
  // A Studio off the hub may sync too (rojo.maySync auto, Alex 2026-12-07): no pick-only mark.
  assert.equal(c.windows.find((x) => x.target_studio_id === 'agent:mac').pickOnly, undefined);
  // ROJO_CONNECT_SAME_GAME_ONLY: another game's window says why, in plain words.
  const other = c.windows.find((x) => x.target_studio_id === 'win:other');
  assert.equal(other.reason, 'rojo.ROJO_CONNECT_SAME_GAME_ONLY');
  assert.match(other.why, /Sim is a different game; Hollow Game only syncs into Hollow Game$/);

  const moved = await w.feature.api.pick(w.id, { action: 'move', target_studio_id: 'win:alex' });
  assert.equal(moved.ok, true);
  assert.equal(moved.holder.target_studio_id, 'win:alex');
  assert.equal(moved.holder.by, 'user');
  assert.equal(moved.holder.userStudio, true);
  assert.deepEqual(moved.previous, { target_studio_id: 'win:copy', disconnected: true });

  // The user 2026-12-15 ("also why am i able to sync test copies"): once no copy holds it, the picker lists no test copy,
  // and a move into one is refused in one plain sentence (ROJO_PICK_TEST_COPY_TEXT); agents keep sync_test_copy.
  assert.equal(w.feature.api.windows(w.id).windows.some((x) => x.target_studio_id === 'win:copy'), false);
  const intoCopy = await w.feature.api.pick(w.id, { action: 'move', target_studio_id: 'win:copy' });
  assert.deepEqual({ ok: intoCopy.ok, refused: intoCopy.refused, reason: intoCopy.reason, error: intoCopy.error },
    { ok: false, refused: true, reason: 'rojo.ROJO_PICK_TEST_COPY_TEXT', error: "Test copies get their code from sync_test_copy, so Hollow Game can't sync live into one" });
  assert.equal(w.feature.leases.holderOf(w.id).studioId, 'win:alex');

  // A move into another game's window is refused with a plain reason, and nothing runs there.
  const otherGame = await w.feature.api.pick(w.id, { action: 'move', target_studio_id: 'win:other' });
  assert.deepEqual({ ok: otherGame.ok, refused: otherGame.refused, differentGame: otherGame.differentGame, reason: otherGame.reason, error: otherGame.error },
    { ok: false, refused: true, differentGame: true, reason: 'rojo.ROJO_CONNECT_SAME_GAME_ONLY', error: 'Sim is a different game; Hollow Game only syncs into Hollow Game' });
  assert.equal(w.studios.scripts.some((s) => s.fullId === 'win:other'), false);
  assert.equal(w.feature.leases.holderOf(w.id).studioId, 'win:alex');

  w.rules.useValues({ machines: { agent: { 'rojo.maySync': 'no' } } });
  const refusedMove = await w.feature.api.pick(w.id, { action: 'move', target_studio_id: 'agent:mac' });
  assert.equal(refusedMove.ok, false);
  assert.equal(refusedMove.refused, true);
  assert.equal(refusedMove.reason, 'rojo.maySync');
  assert.match((await w.feature.api.pick(w.id, { action: 'move' })).error, /move needs target_studio_id/);

  const off = await w.feature.api.pick(w.id, { action: 'disconnect' });
  assert.deepEqual(off, { ok: true, action: 'disconnect', released: 'win:alex', holder: null });
  assert.equal(w.studios.windows.get('win:alex').connected, null);
  assert.match((await w.feature.api.pick(w.id, { action: 'disconnect' })).error, /No window syncs Hollow Game/);
  assert.deepEqual(await w.feature.api.pick(w.id, { action: 'none' }), { ok: true, action: 'none', holder: null });
  assert.equal((await w.feature.api.pick('nope', { action: 'none' })).notFound, true);
  assert.match((await w.feature.api.pick(w.id, { action: 'dance' })).error, /Use move, disconnect or none/);
});

test('the Devices map has each project with its host, port, state and holder (or none)', async () => {
  const leases = new RojoLeases({ rules: (await createRojoWorld()).rules });
  const w = await harbor({ deps: { leases } });
  await w.call('rojo_project', { action: 'start', project: 'Sim' });
  await w.call('rojo_connect', { target_studio_id: 'win:copy', project: 'Hollow Game' });
  const map = w.feature.api.map();
  const byName = Object.fromEntries(map.map((e) => [e.name, e]));
  assert.deepEqual({ host: byName['Hollow Game'].host, port: byName['Hollow Game'].port, link: byName['Hollow Game'].link, holder: byName['Hollow Game'].holder.studioId, also: byName['Hollow Game'].also },
    { host: 'win', port: w.port, link: 'thisPC', holder: 'win:copy', also: [] });
  assert.equal(byName['Hollow Game'].syncing.name, 'Hollow Game copy');
  assert.deepEqual({ state: byName.Sim.state, holder: byName.Sim.holder }, { state: 'running', holder: null });
  assert.equal(leases.holderOf(w.id).studioId, 'win:copy', 'the shared leases (studios feature, api.js) see the same holder');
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

test('a Studio without the plugin, or with an old one, says how to fix it and holds nothing', async () => {
  const w = await harbor();
  w.studios.add('win:bare', { name: 'Bare', plugin: 'missing' }).add('win:old', { name: 'Old', plugin: 'old' });
  const bare = await w.call('rojo_connect', { target_studio_id: 'win:bare', project: 'Hollow Game' });
  assert.equal(bare.isError, true);
  assert.match(bare.value.error, /^win:bare: The gateway's Rojo plugin is not running in this Studio\. Install it from the gateway's Projects page/);
  const old = await w.call('rojo_connect', { target_studio_id: 'win:old', project: 'Hollow Game' });
  assert.match(old.value.error, /^win:old: This Studio has an old Rojo plugin that cannot accept the sync by itself/);
  assert.equal(w.feature.leases.holderOf(w.id), null, 'a failed connect frees the lease');
  w.studios.windows.get('win:copy').fail = 'Studio is busy';
  const failed = await w.call('rojo_connect', { target_studio_id: 'win:copy', project: 'Hollow Game' });
  assert.match(failed.value.error, /^execute_luau on 'win:copy' failed: Studio is busy/);
  assert.match((await w.call('rojo_connect', { target_studio_id: 'win:copy', project: 'nope' })).value.error, /No Rojo project matches 'nope'/);
  assert.match((await w.call('rojo_connect', { target_studio_id: 'win:copy', action: 'jump' })).value.error, /Use connect, disconnect or status/);
});

test('disconnect frees the window\'s project; a closed window frees it after the grace period, as a Decision', async () => {
  const w = await harbor();
  await w.call('rojo_connect', { target_studio_id: 'win:copy', project: 'Hollow Game' });
  const d = await w.call('rojo_connect', { target_studio_id: 'win:copy', action: 'disconnect' });
  assert.equal(d.isError, false);
  assert.deepEqual(d.value.released, [w.id]);
  assert.equal(d.value.disconnected, true);
  assert.equal(w.feature.leases.holderOf(w.id), null);

  await w.call('rojo_connect', { target_studio_id: 'win:opened', project: 'Hollow Game' });
  w.feature.onStudioGone('win:opened');
  w.clock.advance(ROJO_CONNECT_RELEASE_AFTER_GONE_MS);
  w.feature.onStudioGone('win:opened');
  assert.equal(w.feature.leases.holderOf(w.id), null);
  const freed = w.decisions().find((x) => x.constant === 'rojo.ROJO_CONNECT_RELEASE_AFTER_GONE_MS');
  assert.equal(freed.studio, 'win:opened');
});

test('observe mode lists projects but runs no rojo_project or rojo_connect; descriptions state the rules', async () => {
  const w = await harbor({ mode: 'observe' });
  assert.equal((await w.call('rojo_projects')).isError, false);
  const r = await w.call('rojo_connect', { target_studio_id: 'win:copy', project: 'Hollow Game' });
  assert.match(r.text, /GATEWAY_MODE/);
  assert.match((await w.call('rojo_project', { action: 'start', project: 'Sim' })).text, /GATEWAY_MODE/);
  const tools = Object.fromEntries(w.router.tools().map((t) => [t.name, t]));
  assert.match(tools.rojo_connect.description, /^Live-sync a Rojo project into an open Studio on machine 'win' or 'agent'\. Starts the server if needed and accepts the initial sync itself/);
  assert.match(tools.rojo_connect.description, /takeover: true moves it here from a window the gateway opened, never from the user's own Studio\./);
  assert.match(tools.rojo_connect.description, /Leave out target_studio_id to let the gateway pick a Studio with the game open, trying machines in this order: 'win', then 'agent'\.$/);
  assert.equal(tools.rojo_connect.inputSchema.properties.takeover.type, 'boolean');
  assert.match(tools.rojo_connect.inputSchema.properties.target_studio_id.description, /'win:<id>'/);
  assert.match(tools.rojo_project.description, /ask the user before stopping one you did not start\.$/);
  assert.match(tools.rojo_projects.description, /on machine 'win' or 'agent': /);
  assert.deepEqual(tools.rojo_projects.inputSchema.required, [], 'rojo_projects only reads: intent optional');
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

test('ROJO_CONNECT_CARRY_ON_RESTART: carrySyncs connects the closed window\'s projects into the reopened one, unless someone took them meanwhile', async () => {
  const w = await harbor();
  assert.equal((await w.feature.api.pick(w.id, { action: 'move', target_studio_id: 'win:alex' })).ok, true);
  const held = w.feature.syncsHeld('win:alex');
  assert.deepEqual(held, [{ project: w.id, by: 'user' }]);
  w.studios.windows.delete('win:alex');
  w.studios.add('win:alex2', { name: 'Hollow Game', placeId: 555 });
  const out = await w.feature.carrySyncs('win:alex', 'win:alex2', held);
  assert.deepEqual(out, [{ project: w.id, ok: true }]);
  assert.deepEqual(w.feature.rojoProjectsOf('win:alex2'), [w.id]);
  assert.deepEqual(w.feature.rojoProjectsOf('win:alex'), []);
  assert.deepEqual(w.studios.scripts.at(-1) && [w.studios.scripts.at(-1).fullId, w.studios.scripts.at(-1).action, w.studios.scripts.at(-1).project], ['win:alex2', 'connect', w.id]);
  const [carried] = w.decisions().filter((d) => d.constant === 'rojo.ROJO_CONNECT_CARRY_ON_RESTART');
  assert.match(carried.summary, /^Carried the Rojo sync of 'Hollow Game' from win:alex to the reopened win:alex2 after a restart$/);

  // Taken by another window before the reopened one connected: left where it is.
  w.studios.add('win:alex3', { name: 'Hollow Game', placeId: 555 });
  assert.deepEqual(await w.feature.carrySyncs('win:gone', 'win:alex3', [{ project: w.id, by: 'user' }]), []);
  assert.deepEqual(w.feature.rojoProjectsOf('win:alex2'), [w.id]);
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

test('ROJO_PLUGIN_NOT_LOADED: Move here into a window whose plugin is not running, on a machine it is installed on, says Restart, never Install, and says so at once next time', async () => {
  const w = await harbor();
  w.studios.add('win:dead', { name: 'Hollow Game', placeId: 555, plugin: 'missing' });
  // No install on record there: the plugin may really be missing, so the answer stays Install.
  const before = await w.feature.api.pick(w.id, { action: 'move', target_studio_id: 'win:dead' });
  assert.equal(before.ok, false);
  assert.ok(String(before.error).includes(ROJO_PLUGIN_MISSING_TEXT), before.error);
  assert.equal(w.feature.api.pluginProblem('win:dead'), null);

  w.feature.updates.recordInstall('win');
  const out = await w.feature.api.pick(w.id, { action: 'move', target_studio_id: 'win:dead' });
  assert.deepEqual([out.ok, out.error, out.reason, out.refused], [false, ROJO_PLUGIN_NOT_LOADED_TEXT, 'pluginRestart', true]);
  assert.ok(String(out.technical).includes(ROJO_PLUGIN_MISSING_TEXT), 'the script\'s own words stay under Technical');
  assert.equal(w.feature.leases.holderOf(w.id), null, 'nothing holds it');
  assert.deepEqual(w.feature.api.pluginProblem('win:dead'), { reason: 'pluginNotLoaded', text: ROJO_PLUGIN_NOT_LOADED_TEXT }, 'Devices marks the window');
  assert.equal(w.activity.list().filter((e) => /plugin isn't running in this window/.test(e.message ?? '')).length, 1);

  // The next Move here is refused at once, with the same Restart.
  w.studios.windows.get('win:dead').fail = 'must not run a script';
  const again = await w.feature.api.pick(w.id, { action: 'move', target_studio_id: 'win:dead' });
  assert.deepEqual([again.error, again.reason, again.refused], [ROJO_PLUGIN_NOT_LOADED_TEXT, 'pluginRestart', true]);
  delete w.studios.windows.get('win:dead').fail;

  // Agents get the same sentence, naming the window.
  const agent = await w.call('rojo_connect', { target_studio_id: 'win:dead', project: 'Hollow Game' });
  assert.equal(agent.value.error, `win:dead: ${ROJO_PLUGIN_NOT_LOADED_TEXT}`);

  // Its plugin reports again: the mark goes, and Move here syncs.
  w.clock.advance(1000);
  w.studios.windows.get('win:dead').plugin = 'ok';
  w.feature.sync.noteSyncing('win:dead', null, false);
  assert.equal(w.feature.api.pluginProblem('win:dead'), null);
  const moved = await w.feature.api.pick(w.id, { action: 'move', target_studio_id: 'win:dead' });
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.equal(w.feature.leases.holderOf(w.id).studioId, 'win:dead');
});
