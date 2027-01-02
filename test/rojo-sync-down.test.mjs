// A window's Rojo sync that drops on its own (no Disconnect from the panel or an agent):
//   - the gateway keeps the lease and reconnects it (ROJO_SYNC_REATTACH), every ROJO_SYNC_REATTACH_EVERY_MS,
//     up to ROJO_SYNC_REATTACH_TRIES tries, then lets the lease go;
//   - down past ROJO_SYNC_DOWN_ALERT_MS: one Decision for Alex, and /api/devices-map's entry carries syncDown
//     (what Devices and Projects colour a row by);
//   - codeWarning: why a test copy of the place may hold old code (down, not synced anywhere, no window);
//   - a window in Play is not reconnected until it is back in Edit, and waiting spends no try (ROJO_SYNC_REATTACH_WAIT_FOR_EDIT).
// And which window a sync belongs to once windows closed or the gateway restarted:
//   - a place closed and opened again comes back under a new Studio id, and its sync follows it there, still the same
//     person's (ROJO_SYNC_FOLLOWS_REOPENED_WINDOW); anything less certain moves nothing;
//   - a plugin is never bound to a window with another place, and a lease found on one is forgotten.
// Fakes only: never touches a real Studio or machine.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { createFeature as createStudios } from '../src/features/studios/index.js';
import { ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS, ROJO_GATEWAY_PLUGIN_VERSION, ROJO_PLUGIN_SECRET_HEADER, ROJO_SYNC_DOWN_ALERT_MS, ROJO_SYNC_REATTACH_EVERY_MS, ROJO_SYNC_REATTACH_PLAY_CHECK_MS, ROJO_SYNC_REATTACH_TRIES } from '../src/constants/rojo.js';
import { waitFor } from './helpers.mjs';

const HARBOR_PLACE = 100000000000001;
const JB_PLACE = 100000000000002;
/** Lets a reconnect try that was started finish: with fakes only, a few turns of the event loop. */
const settle = async () => { for (let n = 0; n < 20; n += 1) await new Promise((r) => setImmediate(r)); };

/** @param {number} port @param {string} route @param {object} body @param {string} secret */
function postPlugin(port, route, body, secret) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path: `/api/plugin/${route}`,
      headers: { 'content-type': 'application/json', [ROJO_PLUGIN_SECRET_HEADER]: secret },
    }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

/** Jungle Base synced into its own window by an agent, its plugin reporting. @param {*} t */
async function world(t) {
  const w = await createRojoWorld({ managerPort: 0 });
  w.studios.add('win:jb', { name: `Jungle Base (placeId: ${JB_PLACE})`, placeId: JB_PLACE });
  const jb = w.feature.api.add({ projectPath: w.project('jungle-base', { name: 'Jungle Base', servePlaceIds: [JB_PLACE] }) }).project;
  const lab = w.feature.api.add({ projectPath: w.project('lab', { name: 'Lab' }) }).project;
  await w.feature.start();
  t.after(() => w.feature.stop());
  const own = w.feature.servers.find(jb.id).project;
  const r = await w.feature.sync.connect({ target: { fullId: 'win:jb', machine: 'win' }, project: own, timeoutSeconds: 5 });
  assert.equal(r.error, undefined, r.error);
  w.clock.advance((ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS + 1) * 1000);
  const port = w.feature.manager.port();
  const secret = await w.feature.pluginSecrets.issue('win');
  const win = /** @type {*} */ (w.studios.windows.get('win:jb'));
  /** The plugin's report: syncing (true) or not. @param {boolean} syncing */
  const report = async (syncing) => {
    const out = await postPlugin(port, 'report', { session: 's-jb', machine: 'win', placeId: JB_PLACE, place: 'Jungle Base', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, connected: syncing ? jb.id : null }, secret);
    await settle();
    return out.body;
  };
  const entry = () => w.feature.api.map().find((/** @type {*} */ e) => e.project === jb.id);
  const connects = () => w.studios.scripts.filter((s) => s.fullId === 'win:jb' && s.action === 'connect').length;
  return { ...w, jb, lab, win, report, entry, connects };
}

test('a panel Disconnect in the first report after an outage releases only that project without reconnecting', async (t) => {
  const w = await world(t);
  const before = w.connects();
  w.win.connected = null;
  const body = { machine: 'win', studioId: 'win:jb', status: 'NotConnected', disconnected: w.jb.id };
  const plugin = w.feature.api.plugin;
  assert.equal(plugin.report({ ...body, machine: 'unknown' }).disconnected, undefined, 'no acknowledgement from an unresolved window');
  assert.equal(plugin.report({ ...body, disconnected: w.lab.id }).holds.id, w.jb.id, 'a late report cannot release another project');
  const answer = plugin.report(body);
  assert.equal(answer.disconnected, w.jb.id);
  assert.equal(answer.holds, null);
  assert.equal(plugin.report(body).disconnected, w.jb.id, 'also acknowledged if the previous response was lost');
  await settle();
  assert.equal(w.connects(), before);
  assert.equal(w.feature.leases.holderOf(w.jb.id), null);
  assert.equal(w.entry().syncDown, null);
  assert.ok(!w.activity.list().some((e) => /stopped syncing Jungle Base on its own/.test(e.message ?? '')));
});

test('a sync that drops on its own keeps its lease and is reconnected; the plugin syncing again ends it, with no alert', async (t) => {
  const w = await world(t);
  assert.equal((await w.report(true)).action, 'keep');
  const before = w.connects();
  w.win.connected = null; // Rojo's session ended in Studio (the server restarted, say)
  assert.equal(w.feature.api.plugin.report({ machine: 'win', studioId: 'win:jb', status: 'Error', errorMessage: 'Socket closed\n  Bearer private' }).action, 'keep');
  await settle();
  assert.equal(w.feature.leases.holderOf(w.jb.id)?.studioId, 'win:jb', 'the lease stays while it is reconnected');
  assert.equal(w.connects(), before + 1, 'one reconnect try');
  assert.equal(w.win.connected, w.jb.id);
  const log = w.activity.list().map((e) => e.message ?? '').join('\n');
  assert.match(log, /stopped syncing Jungle Base: Socket closed Bearer \[hidden\]/);
  assert.doesNotMatch(log, /private/, 'a token in Rojo\'s error is never logged');
  assert.equal(w.entry().syncDown, null, 'not coloured before ROJO_SYNC_DOWN_ALERT_MS');
  await w.report(true);
  w.clock.advance(ROJO_SYNC_DOWN_ALERT_MS * 2);
  w.feature.sync.sweep();
  assert.equal(w.entry().syncDown, null, 'back: no longer down');
  assert.equal(w.decisions().filter((d) => d.constant === 'rojo.ROJO_SYNC_DOWN_ALERT_MS').length, 0);
});

test('a sync still down after ROJO_SYNC_DOWN_ALERT_MS: one Decision, syncDown on its map entry, a copy warning; after the last try the lease goes', async (t) => {
  const w = await world(t);
  w.win.connected = null;
  w.win.fail = 'Studio is busy';
  await w.report(false);
  assert.equal(w.entry().syncDown, null);
  w.clock.advance(ROJO_SYNC_DOWN_ALERT_MS + 1000);
  w.feature.sync.sweep();
  const alerts = w.decisions().filter((d) => d.constant === 'rojo.ROJO_SYNC_DOWN_ALERT_MS');
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].summary, /Jungle Base's Rojo sync into Jungle Base dropped \d+ s ago and is not back; the gateway keeps reconnecting it/);
  const down = w.entry().syncDown;
  assert.equal(down.studioId, 'win:jb');
  assert.equal(down.machine, 'win');
  assert.equal(down.retrying, true);
  assert.match(down.since, /^\d{4}-\d\d-\d\dT/);
  assert.match(await w.feature.sync.codeWarning(w.jb.id, ['win:jb']), /^Jungle Base's Rojo sync into Jungle Base has been down since \d\d:\d\d:\d\dZ, so this copy may have old code\.$/);

  for (let i = 0; i < ROJO_SYNC_REATTACH_TRIES + 1; i += 1) { w.clock.advance(ROJO_SYNC_REATTACH_EVERY_MS); await w.report(false); }
  assert.equal(w.feature.leases.holderOf(w.jb.id), null, 'gave up: the lease goes');
  const gaveUp = w.decisions().filter((d) => d.constant === 'rojo.ROJO_SYNC_REATTACH');
  assert.equal(gaveUp.length, 1);
  assert.match(gaveUp[0].summary, new RegExp(`after ${ROJO_SYNC_REATTACH_TRIES} tries`));
  assert.equal(w.entry().syncDown.retrying, false, 'still coloured: Alex must act');
  assert.equal(w.decisions().filter((d) => d.constant === 'rojo.ROJO_SYNC_DOWN_ALERT_MS').length, 1, 'one alert, not one per report');

  // Someone connects it again: it starts over, and it is no longer down.
  w.win.fail = undefined;
  const r = await w.feature.sync.connect({ target: { fullId: 'win:jb', machine: 'win' }, project: w.feature.servers.find(w.jb.id).project, timeoutSeconds: 5 });
  assert.equal(r.error, undefined);
  assert.equal(w.entry().syncDown, null);
  assert.ok(w.activity.list().some((e) => /Jungle Base's Rojo sync into Jungle Base is back, after \d+ s/.test(e.message ?? '')), 'an alerted sync logs that it is back');
});

test('codeWarning: null when a window of the place syncs the project; why not otherwise; projects with no servePlaceIds are not judged', async (t) => {
  const w = await world(t);
  assert.equal(await w.feature.sync.codeWarning(w.jb.id, ['win:jb']), null);
  w.win.connected = null;
  assert.equal(await w.feature.sync.codeWarning(w.jb.id, ['win:jb']), 'No Studio on the hub is syncing Jungle Base right now (Jungle Base), so this copy may have old code.');
  assert.equal(await w.feature.sync.codeWarning(w.jb.id, []), "No Studio on the hub has Jungle Base's place open, so this copy is the place as it was last saved, which may be old code.");
  assert.equal(await w.feature.sync.codeWarning(w.lab.id, []), null);
  assert.equal(await w.feature.sync.codeWarning('no-such-project', []), null);
});

test('a connect keeps its lease for as long as it runs, whatever the plugin reports meanwhile; one that fails lets it go', async (t) => {
  const w = await world(t);
  const target = { fullId: 'win:jb', machine: 'win' };
  const port = w.feature.manager.port();
  const secret = await w.feature.pluginSecrets.issue('win');
  /** @param {string|null} connected @param {string} status */
  const says = async (connected, status) => {
    const { body } = await postPlugin(port, 'report', { session: 's-jb', machine: 'win', placeId: JB_PLACE, place: 'Jungle Base', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, connected, status }, secret);
    await settle();
    return body.action;
  };
  const holder = () => w.feature.leases.holderOf(w.jb.id)?.studioId ?? null;
  /** @param {string} [error] */
  const slowConnect = async (error) => {
    await w.feature.sync.disconnect({ target, timeoutSeconds: 5 });
    assert.equal(holder(), null);
    /** @type {() => void} */
    let finish = () => {};
    w.win.hold = new Promise((r) => { finish = () => r(undefined); });
    w.win.connectError = error;
    const project = w.feature.servers.find(w.jb.id).project;
    const done = w.feature.sync.connect({ target, project, timeoutSeconds: 280 });
    await settle();
    assert.equal(await says(w.jb.id, 'Connecting'), 'keep');
    w.clock.advance((ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS + 1) * 1000);
    assert.equal(await says(w.jb.id, 'Connecting'), 'keep');
    assert.equal(holder(), 'win:jb', 'its first sync is still running past the grace');
    assert.equal(await says(null, 'NotConnected'), 'keep');
    assert.equal(holder(), 'win:jb', "the panel's Settings page is open: the plugin names no project, the transfer still runs");
    finish();
    return done;
  };
  const before = w.connects();
  assert.equal((await slowConnect()).error, undefined);
  assert.equal(await says(w.jb.id, 'Connected'), 'keep');
  assert.equal(holder(), 'win:jb');
  assert.equal(w.connects(), before + 1, 'nothing reconnected it meanwhile');

  assert.match((await slowConnect('Target is not reachable')).error ?? '', /not reachable/);
  assert.equal(holder(), null, 'the connect failed: its lease goes');
});

test('a connect that never reached Connected is not a drop: the lease goes and nothing reconnects it (QA 2026-12-06)', async (t) => {
  const w = await world(t);
  // Free Jungle Base, then a caller's Connect to a dead address: the plugin reports the project while it connects.
  await w.feature.sync.disconnect({ target: { fullId: 'win:jb', machine: 'win' }, timeoutSeconds: 5 });
  const port = w.feature.manager.port();
  const secret = await w.feature.pluginSecrets.issue('win');
  const body = { session: 's-jb2', machine: 'win', placeId: JB_PLACE, place: 'Jungle Base', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION };
  w.clock.advance((ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS + 1) * 1000);
  await postPlugin(port, 'report', { ...body, connected: w.jb.id, status: 'Connecting' }, secret);
  assert.equal(w.feature.leases.holderOf(w.jb.id)?.studioId, 'win:jb', 'connecting claims the lease');
  const before = w.connects();
  w.win.connected = null;
  await postPlugin(port, 'report', { ...body, connected: null, status: 'Error' }, secret);
  await settle();
  assert.equal(w.connects(), before, 'no reconnect try');
  assert.equal(w.feature.leases.holderOf(w.jb.id), null, 'the lease goes');
  assert.ok(w.activity.list().some((e) => /never connected to Jungle Base; its lease goes \(not reconnected\)/.test(e.message ?? '')));
  // QA 2026-12-06: a connect that never got there is "connecting", never "started syncing".
  const rojoLines = () => w.activity.list().map((e) => e.message ?? '').filter((m) => /Jungle Base in Studio$/.test(m));
  assert.deepEqual(rojoLines(), ['Jungle Base is connecting to Jungle Base in Studio']);

  // Once it is Connected, a drop is a drop again.
  await postPlugin(port, 'report', { ...body, connected: w.jb.id, status: 'Connecting' }, secret);
  w.win.connected = w.jb.id;
  await postPlugin(port, 'report', { ...body, connected: w.jb.id, status: 'Connected' }, secret);
  await postPlugin(port, 'report', { ...body, connected: w.jb.id, status: 'Connected' }, secret);
  assert.deepEqual(rojoLines().slice(1), ['Jungle Base is connecting to Jungle Base in Studio', 'Jungle Base started syncing Jungle Base in Studio'], "'started syncing' once, when Rojo says Connected");
  w.win.connected = null;
  await postPlugin(port, 'report', { ...body, connected: null, status: 'NotConnected' }, secret);
  await settle();
  assert.equal(w.connects(), before + 1, 'a sync that was connected is reconnected');
  assert.equal(w.feature.leases.holderOf(w.jb.id)?.studioId, 'win:jb');
});

/** Jungle Base synced into a window on a pick-only machine ('agent' here: rojo.maySync dashboard), by `by`. @param {*} t @param {string} by */
async function pickOnlyWorld(t, by) {
  const w = await createRojoWorld({ managerPort: 0, values: { machines: { agent: { 'rojo.maySync': 'dashboard' } } } });
  w.studios.add('agent:igloo', { name: `Jungle Base (placeId: ${JB_PLACE})`, placeId: JB_PLACE });
  const jb = w.feature.api.add({ projectPath: w.project('jungle-base', { name: 'Jungle Base', servePlaceIds: [JB_PLACE] }) }).project;
  await w.feature.start();
  t.after(() => w.feature.stop());
  assert.equal(w.feature.sync.pickOnly('agent'), true);
  const own = w.feature.servers.find(jb.id).project;
  const target = { fullId: 'agent:igloo', machine: 'agent' };
  if (by === 'user') {
    const r = await w.feature.sync.connect({ target, project: own, by: 'user', picked: true, timeoutSeconds: 5 });
    assert.equal(r.error, undefined, r.error);
  } else {
    // An agent never gets a lease there through rojo_connect; one restored from disk (an older gateway) is the only way.
    w.feature.leases.acquire(jb.id, { id: 'agent:igloo', machine: 'agent' }, { by, now: w.clock.now() });
  }
  w.clock.advance((ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS + 1) * 1000);
  const port = w.feature.manager.port();
  const secret = await w.feature.pluginSecrets.issue('agent');
  const win = /** @type {*} */ (w.studios.windows.get('agent:igloo'));
  /** @param {boolean} syncing */
  const report = async (syncing) => {
    const out = await postPlugin(port, 'report', { session: 's-igloo', machine: 'agent', placeId: JB_PLACE, place: 'Jungle Base', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, connected: syncing ? jb.id : null }, secret);
    await settle();
    return out.body;
  };
  const connects = () => w.studios.scripts.filter((s) => s.fullId === 'agent:igloo' && s.action === 'connect').length;
  return { ...w, jb, win, report, connects };
}

test("ROJO_SYNC_REATTACH_USER_PICKS: on a pick-only machine, a sync Alex picked himself that drops (a gateway restart cut it) keeps its lease and is reconnected, waiting out Play first (Alex, 2026-12-07: Hollow on Kim's PC)", async (t) => {
  const w = await pickOnlyWorld(t, 'user');
  assert.equal(w.feature.leases.holderOf(w.jb.id)?.by, 'user');
  await w.report(true);
  const before = w.connects();
  w.win.mode = 'Play';
  w.win.connected = null;
  assert.equal((await w.report(false)).action, 'keep');
  assert.equal(w.feature.leases.holderOf(w.jb.id)?.studioId, 'agent:igloo', 'the lease is kept');
  assert.ok(w.activity.list().some((e) => /stopped syncing Jungle Base on its own; reconnecting it$/.test(e.message ?? '')));
  const restores = w.decisions().filter((d) => d.constant === 'rojo.ROJO_SYNC_REATTACH_USER_PICKS');
  assert.equal(restores.length, 1);
  assert.match(restores[0].summary, /on 'agent' stopped syncing Jungle Base, which was picked there on the dashboard: the gateway reconnects it/);
  for (let i = 0; i < ROJO_SYNC_REATTACH_TRIES * 3; i += 1) { w.clock.advance(ROJO_SYNC_REATTACH_EVERY_MS); await w.report(false); }
  assert.equal(w.connects(), before, 'nothing is sent while the window is in Play');
  assert.equal(w.decisions().filter((d) => d.constant === 'rojo.ROJO_SYNC_REATTACH_WAIT_FOR_EDIT').length, 1);

  w.win.mode = 'Edit';
  w.clock.advance(ROJO_SYNC_REATTACH_PLAY_CHECK_MS);
  await w.report(false);
  assert.equal(w.connects(), before + 1, 'reconnected once back in Edit');
  assert.equal(w.win.connected, w.jb.id);
  assert.ok(w.activity.list().some((e) => /reconnected Jungle Base in .* \(try 1\)/.test(e.message ?? '')));
  await w.report(true);
  assert.equal(w.feature.sync.downOf(w.jb.id), null, 'back');
  assert.equal(w.feature.leases.holderOf(w.jb.id)?.by, 'user', 'still Alex\'s pick');
});

test('ROJO_SYNC_REATTACH_USER_PICKS: an agent\'s lease on a pick-only machine is never reconnected: it goes at once, nothing is sent', async (t) => {
  const w = await pickOnlyWorld(t, 'agent');
  const before = w.connects();
  w.win.connected = null;
  await w.report(false);
  for (let i = 0; i < ROJO_SYNC_REATTACH_TRIES + 1; i += 1) { w.clock.advance(ROJO_SYNC_REATTACH_EVERY_MS); await w.report(false); }
  assert.equal(w.connects(), before);
  assert.equal(w.feature.leases.holderOf(w.jb.id), null, 'its lease goes');
  assert.ok(w.activity.list().some((e) => /stopped syncing Jungle Base on its own$/.test(e.message ?? '')), 'no "reconnecting it"');
});

// ------------------------------------------------------------ a place closed and opened again

// 2026-12-08 02:31:57Z: the user reopened a place on the hub; its sync stayed down, the lease naming the closed window,
// until an agent connected the new window by hand.
/** Jungle Base synced into the user's own window 'win:old', with one look at the list behind it. @param {*} t */
async function reopenedWorld(t) {
  const w = await createRojoWorld({});
  w.studios.add('win:old', { name: 'Jungle Base', placeId: JB_PLACE });
  const jb = w.feature.api.add({ projectPath: w.project('jungle-base', { name: 'Jungle Base', servePlaceIds: [JB_PLACE] }) }).project;
  await w.feature.start();
  t.after(() => w.feature.stop());
  const own = w.feature.servers.find(jb.id).project;
  const r = await w.feature.sync.connect({ target: { fullId: 'win:old', machine: 'win' }, project: own, by: 'user', timeoutSeconds: 5 });
  assert.equal(r.error, undefined, r.error);
  w.clock.advance((ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS + 1) * 1000);
  w.feature.sync.sweep();
  /** The next look at the list, after the follow (if any) has connected. */
  const look = async () => { w.clock.advance(3000); w.feature.sync.sweep(); await settle(); };
  const holder = () => w.feature.leases.holderOf(jb.id);
  const connects = (id) => w.studios.scripts.filter((s) => s.fullId === id && s.action === 'connect').length;
  return { ...w, jb, look, holder, connects };
}

test('the place closed and opened again: the sync moves to the new window, still the user\'s, and connects there once', async (t) => {
  const w = await reopenedWorld(t);
  w.studios.windows.delete('win:old');
  w.studios.add('win:new', { name: 'Jungle Base', placeId: JB_PLACE });
  await w.look();
  assert.equal(w.holder()?.studioId, 'win:new');
  assert.equal(w.holder()?.by, 'user', 'kept as the user\'s own sync');
  assert.equal(w.connects('win:new'), 1);
  assert.equal(w.studios.windows.get('win:new')?.connected, w.jb.id);
  const moved = w.decisions().filter((d) => d.constant === 'rojo.ROJO_SYNC_FOLLOWS_REOPENED_WINDOW');
  assert.equal(moved.length, 1);
  assert.match(moved[0].summary, /was closed and its place opened again as Jungle Base: Jungle Base now syncs there/);
  await w.look();
  assert.equal(w.connects('win:new'), 1, 'connected once, never again by this rule');
});

test('nothing moves when it is not certain: a window that was already open, two new ones, a test copy, another place', async (t) => {
  await t.test('a window of the place that was open before the old one closed', async (tt) => {
    const w = await reopenedWorld(tt);
    w.studios.add('win:also', { name: 'Jungle Base', placeId: JB_PLACE });
    await w.look();
    w.studios.windows.delete('win:old');
    await w.look();
    assert.equal(w.holder()?.studioId, 'win:old');
    assert.equal(w.connects('win:also'), 0);
  });
  await t.test('two new windows of the place', async (tt) => {
    const w = await reopenedWorld(tt);
    w.studios.windows.delete('win:old');
    w.studios.add('win:a', { name: 'Jungle Base', placeId: JB_PLACE });
    w.studios.add('win:b', { name: 'Jungle Base', placeId: JB_PLACE });
    await w.look();
    assert.equal(w.holder()?.studioId, 'win:old');
  });
  await t.test('a test copy, and a window of another place', async (tt) => {
    const w = await reopenedWorld(tt);
    w.studios.windows.delete('win:old');
    w.studios.add('win:copy', { name: 'Jungle Base (test copy)', placeId: JB_PLACE, testCopy: true });
    w.studios.add('win:lab', { name: 'Lab', placeId: HARBOR_PLACE });
    await w.look();
    assert.equal(w.holder()?.studioId, 'win:old');
    assert.equal(w.connects('win:copy') + w.connects('win:lab'), 0);
  });
});

// ------------------------------------------------------------ never the wrong window

test('restart race: plugin for a second place never binds to the first window holding a different place, refreshes the machine and binds to the second', async (t) => {
  const w = await createRojoWorld({ managerPort: 0 });
  w.studios.add('win:harbor', { name: `its too soon for that (placeId: ${HARBOR_PLACE})`, placeId: HARBOR_PLACE });
  let refreshed = 0;
  let secondWindowOpen = false;
  // Simulate studios.refreshMachine discovering the newly opened Jungle Base Studio (not yet probed: placeId null, only "(placeId: N)" in name).
  w.studios.refreshMachine = async (machine) => {
    if (machine !== 'win') return false;
    refreshed += 1;
    if (secondWindowOpen) {
      w.studios.add('win:jb', { name: `Jungle Base (placeId: ${JB_PLACE})`, placeId: null });
      return true;
    }
    return false;
  };
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [HARBOR_PLACE] }) }).project;
  const jb = w.feature.api.add({ projectPath: w.project('jungle-base', { name: 'Jungle Base', servePlaceIds: [JB_PLACE] }) }).project;
  await w.feature.start();
  t.after(() => w.feature.stop());

  const port = w.feature.manager.port();
  const secret = await w.feature.pluginSecrets.issue('win');
  const jbBody = (extra = {}) => ({
    session: 'sess-jb-restarted', machine: 'win', placeId: JB_PLACE, place: 'Jungle Base',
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
  w.studios.add('win:harbor', { name: `its too soon for that (placeId: ${HARBOR_PLACE})`, placeId: HARBOR_PLACE });
  w.studios.add('win:jb', { name: `Jungle Base (placeId: ${JB_PLACE})`, placeId: JB_PLACE });
  w.studios.add('win:copy', { name: 'jungle-base-copy.rbxl', placeId: 0 });
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [HARBOR_PLACE] }) }).project;
  const jb = w.feature.api.add({ projectPath: w.project('jungle-base', { name: 'Jungle Base', servePlaceIds: [JB_PLACE] }) }).project;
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
  assert.match(d.summary, new RegExp(`Forgot that its too soon for that syncs 'Jungle Base': that window has place ${HARBOR_PLACE} open`));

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
  w.studios.add('win:harbor', { name: `its too soon for that (placeId: ${HARBOR_PLACE})`, placeId: HARBOR_PLACE });
  w.studios.add('win:jb', { name: `Jungle Base (placeId: ${JB_PLACE})`, placeId: JB_PLACE });
  w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [HARBOR_PLACE] }) });
  const jb = w.feature.api.add({ projectPath: w.project('jungle-base', { name: 'Jungle Base', servePlaceIds: [JB_PLACE] }) }).project;
  // What the restart restored: the lease a build without the placeId check had put on Alex's Hollow window (its plugin
  // session was matched there, so before the restart every report agreed and the sync kept working).
  const { restored } = w.feature.leases.restore([{ project: jb.id, studioId: 'win:harbor', machine: 'win', label: 'its too soon for that', since: w.clock.now(), by: 'plugin', link: 'thisPC' }], { now: w.clock.now(), isListed: () => true });
  assert.equal(restored.length, 1);
  await w.feature.start();
  t.after(() => w.feature.stop());

  const port = w.feature.manager.port();
  const secret = await w.feature.pluginSecrets.issue('win');
  // The new process has no session cache: Jungle Base's plugin is matched by its placeId to its real window.
  const rep = await postPlugin(port, 'report', { session: 'sess-after-restart', machine: 'win', placeId: JB_PLACE, place: 'Jungle Base', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, connected: jb.id }, secret);
  assert.equal(rep.body.studioId, 'win:jb');
  assert.equal(rep.body.action, 'keep', `the running sync is kept, not cut: ${rep.body.why ?? ''}`);
  assert.equal(w.feature.leases.holderOf(jb.id)?.studioId, 'win:jb', 'the binding is back on its own window');
});

// 2027-01-02 03:43Z: a person pressed Connect in a Studio reopened seconds before. Its window was listed, but it was still
// loading its place and the read of it unanswered: the Connect was refused, and the project stayed without a sync.
test('Connect in a window that is still loading its place waits for that window to say which it has, then syncs there; it never goes to another one', async (t) => {
  const report = (placeId) => ({ content: [{ type: 'text', text: JSON.stringify({ placeId, universeId: 1, creatorId: 1, creatorType: 'User', name: 'Jungle Base', isEdit: true }) }], isError: false });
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
    const jb = w.feature.api.add({ projectPath: w.project('jungle-base', { name: 'Jungle Base', servePlaceIds: [JB_PLACE] }) }).project;
    await w.feature.start();
    tt.after(async () => { real.stop(); await w.feature.stop(); });
    const secret = await w.feature.pluginSecrets.issue('win');
    let ended = false;
    const pressed = postPlugin(w.feature.manager.port(), 'connect', {
      session: 's-new', machine: 'win', placeId: JB_PLACE, place: 'Jungle Base', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, project: jb.id,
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
    await s.answer('jb', JB_PLACE);
    const { body } = await s.pressed;
    assert.equal(body.ok, true, JSON.stringify(body));
    assert.equal(body.studioId, 'win:jb', 'at once, though the other window has not answered');
    assert.equal(s.w.feature.leases.holderOf(s.jb.id)?.studioId, 'win:jb');
  });

  await t.test('neither window has the place (its own is not listed at all): refused, and nothing syncs', async (tt) => {
    const s = await setup(tt);
    await s.answer('other', HARBOR_PLACE);
    assert.equal(s.ended(), false, 'the last one not read is not taken for it');
    await s.answer('jb', HARBOR_PLACE);
    const { body } = await s.pressed;
    assert.equal(body.reason, 'rojo.ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY');
    assert.equal(s.w.feature.leases.holderOf(s.jb.id), null);
  });
});
