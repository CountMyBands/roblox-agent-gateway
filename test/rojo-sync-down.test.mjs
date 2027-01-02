// A window's Rojo sync that drops on its own (no Disconnect from the panel or an agent):
//   - the gateway keeps the lease and reconnects it (ROJO_SYNC_REATTACH), every ROJO_SYNC_REATTACH_EVERY_MS,
//     up to ROJO_SYNC_REATTACH_TRIES tries, then lets the lease go;
//   - down past ROJO_SYNC_DOWN_ALERT_MS: one Decision for Alex, and /api/devices-map's entry carries syncDown
//     (what Devices and Projects colour a row by);
//   - codeWarning: why a test copy of the place may hold old code (down, not synced anywhere, no window);
//   - a window in Play is not reconnected until it is back in Edit, and waiting spends no try (ROJO_SYNC_REATTACH_WAIT_FOR_EDIT).
// Fakes only: never touches a real Studio or machine.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import {
  ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS, ROJO_GATEWAY_PLUGIN_VERSION, ROJO_PLUGIN_SECRET_HEADER, ROJO_SYNC_CONNECTED_REPORT_MS, ROJO_SYNC_DOWN_ALERT_MS,
  ROJO_SYNC_REATTACH_EVERY_MS, ROJO_SYNC_REATTACH_PLAY_CHECK_MS, ROJO_SYNC_REATTACH_TRIES,
} from '../src/constants/rojo.js';

const JB_PLACE = 100000000000002;
const settle = () => new Promise((r) => setTimeout(r, 20)); // not-a-rule: lets a reconnect try that was started finish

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
  assert.equal((await w.report(false)).action, 'keep');
  assert.equal(w.feature.leases.holderOf(w.jb.id)?.studioId, 'win:jb', 'the lease stays while it is reconnected');
  assert.equal(w.connects(), before + 1, 'one reconnect try');
  assert.equal(w.win.connected, w.jb.id);
  assert.ok(w.activity.list().some((e) => /stopped syncing Jungle Base on its own; reconnecting it/.test(e.message ?? '')));
  assert.equal(w.entry().syncDown, null, 'not coloured before ROJO_SYNC_DOWN_ALERT_MS');
  await w.report(true);
  w.clock.advance(ROJO_SYNC_DOWN_ALERT_MS * 2);
  w.feature.sync.sweep();
  assert.equal(w.entry().syncDown, null, 'back: no longer down');
  assert.equal(w.decisions().filter((d) => d.constant === 'rojo.ROJO_SYNC_DOWN_ALERT_MS').length, 0);
});

test('a drop records the Rojo error and only Connected ends the incident, even on a fresh claim', async (t) => {
  const w = await world(t);
  w.win.fail = 'Studio is busy';
  const plugin = w.feature.api.plugin;
  const body = { machine: 'win', studioId: 'win:jb' };
  plugin.report({ ...body, status: 'Error', errorMessage: 'Socket closed\n  Bearer private' });
  await settle();
  const messages = () => w.activity.list().map((e) => e.message ?? '').join('\n');
  assert.match(messages(), /stopped syncing Jungle Base: Socket closed Bearer \[hidden\]/);
  assert.doesNotMatch(messages(), /private/);
  w.clock.advance(ROJO_SYNC_DOWN_ALERT_MS);
  w.feature.sync.sweep();
  const first = w.entry().syncDown;
  assert.equal(first.reason, 'Socket closed Bearer [hidden]');
  for (const status of ['Connecting', 'Confirming']) {
    plugin.report({ ...body, connected: w.jb.id, status });
    assert.deepEqual(w.entry().syncDown, first);
  }
  w.feature.leases.release(w.jb.id, 'win:jb');
  plugin.report({ ...body, connected: w.jb.id, status: 'Connecting' });
  assert.deepEqual(w.entry().syncDown, first);
  assert.doesNotMatch(messages(), /is back, after/);
  plugin.report({ ...body, connected: w.jb.id, status: 'Connected' });
  assert.equal(w.entry().syncDown, null);
  assert.match(messages(), /is back, after/);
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

test('a drop the gateway will not reconnect (a pick-only machine) is quiet: syncDown retrying false, no Decision; a test copy opened since makes it needed (Alex 2026-12-06: "what if i just dont want to sync right now")', async (t) => {
  const w = await createRojoWorld({ managerPort: 0, values: { machines: { agent: { 'rojo.maySync': 'dashboard' } } } });
  // On a machine that syncs only what Alex picks (rojo.maySync dashboard): the gateway never reconnects it by itself.
  w.studios.add('agent:igloo', { name: `Jungle Base (placeId: ${JB_PLACE})`, placeId: JB_PLACE });
  const jb = w.feature.api.add({ projectPath: w.project('jungle-base', { name: 'Jungle Base', servePlaceIds: [JB_PLACE] }) }).project;
  await w.feature.start();
  t.after(() => w.feature.stop());
  const own = w.feature.servers.find(jb.id).project;
  assert.equal(w.feature.sync.pickOnly('agent'), true);
  assert.deepEqual(w.feature.sync.dropped({ fullId: 'agent:igloo', machine: 'agent' }, own), { release: true }, 'its lease goes at once');
  assert.ok(w.activity.list().some((e) => /stopped syncing Jungle Base on its own$/.test(e.message ?? '')), 'no "reconnecting it"');
  w.clock.advance(ROJO_SYNC_DOWN_ALERT_MS * 4);
  w.feature.sync.sweep();
  const down = w.feature.sync.downOf(jb.id);
  assert.deepEqual([down.studioId, down.retrying, down.tries, down.needed], ['agent:igloo', false, 0, false], 'quiet: not retrying, nobody needs it');
  const alerts = () => w.decisions().filter((d) => d.constant === 'rojo.ROJO_SYNC_DOWN_ALERT_MS');
  assert.equal(alerts().length, 0, 'no Decision for a drop Alex may leave');

  // An agent opens a test copy of the place meanwhile: the copy may have old code, so the drop now matters.
  assert.match(await w.feature.sync.codeWarning(jb.id, ['agent:igloo']), /has been down since/);
  assert.equal(w.feature.sync.downOf(jb.id).needed, true);
  assert.equal(alerts().length, 1);
  assert.match(alerts()[0].summary, /dropped \d+ s ago and is not back; a test copy of it was opened since\./);
  await w.feature.sync.codeWarning(jb.id, ['agent:igloo']);
  assert.equal(alerts().length, 1, 'one Decision, not one per copy');
});

test('a reconnect try still on its way when the sync comes back is not logged as a failure (Hollow Game on igloo, 15:34Z 2026-12-07)', async (t) => {
  const w = await world(t);
  assert.equal((await w.report(true)).action, 'keep');
  const before = w.connects();
  /** @type {() => void} */
  let release = () => {};
  w.win.hold = new Promise((r) => { release = () => r(undefined); });
  w.win.connectError = 'Target is not reachable (DMN_ID_EDIT)';
  w.win.connected = null;
  assert.equal((await w.report(false)).action, 'keep');
  assert.equal(w.connects(), before + 1, 'one reconnect try, its connect still on its way');
  // The plugin syncs again by itself before that connect answers.
  w.win.connected = w.jb.id;
  await w.report(true);
  assert.equal(w.entry().syncDown, null, 'back before the try answered');
  release();
  await settle();
  const failed = w.activity.list().filter((e) => /reconnecting Jungle Base .*failed/.test(e.message ?? ''));
  assert.deepEqual(failed.map((e) => e.message), [], 'no false "failed (try 1 of N)"');
  assert.equal(w.entry().syncDown, null);
  assert.equal(w.feature.leases.holderOf(w.jb.id)?.studioId, 'win:jb');
  // No other try is sent once it is back.
  w.clock.advance(ROJO_SYNC_REATTACH_EVERY_MS * 2);
  await w.report(true);
  assert.equal(w.connects(), before + 1);
});

test("ROJO_SYNC_REATTACH_WAIT_FOR_EDIT: a sync that drops while its window is in Play keeps its lease, spends no try, and is reconnected once the window is back in Edit (Jungle Base, 00:27Z update, 2026-12-07)", async (t) => {
  const w = await world(t);
  assert.equal((await w.report(true)).action, 'keep');
  const before = w.connects();
  w.win.mode = 'Play';
  w.win.connected = null; // the update cut Rojo's socket while Alex was in Play
  assert.equal((await w.report(false)).action, 'keep');
  // Far longer than every try would take: none is spent and the lease stays.
  for (let i = 0; i < (ROJO_SYNC_REATTACH_TRIES + 2) * 4; i += 1) { w.clock.advance(ROJO_SYNC_REATTACH_EVERY_MS); await w.report(false); }
  assert.equal(w.connects(), before, 'no connect is sent to a window in Play');
  assert.equal(w.feature.leases.holderOf(w.jb.id)?.studioId, 'win:jb', 'the lease is kept while the window is in Play');
  assert.equal(w.decisions().filter((d) => d.constant === 'rojo.ROJO_SYNC_REATTACH').length, 0, 'never gave up');
  const waits = w.decisions().filter((d) => d.constant === 'rojo.ROJO_SYNC_REATTACH_WAIT_FOR_EDIT');
  assert.equal(waits.length, 1, 'said once, not per report');
  assert.match(waits[0].summary, /^Jungle Base is in Play: reconnecting Jungle Base waits until it is back in Edit \(its lease is kept\)$/);
  assert.equal(w.entry().syncDown.retrying, true, 'still down, and still being reconnected');
  assert.equal(w.entry().syncDown.waitingPlay, true, 'Devices shows "Resumes after Play" in grey, nothing for Alex to do');

  // Alex stops Play: the next look reconnects it, with every try still left.
  w.win.mode = 'Edit';
  w.clock.advance(ROJO_SYNC_REATTACH_PLAY_CHECK_MS);
  await w.report(false);
  assert.equal(w.connects(), before + 1, 'reconnected once back in Edit');
  assert.equal(w.win.connected, w.jb.id);
  assert.ok(w.activity.list().some((e) => /Jungle Base is back in Edit: reconnecting Jungle Base/.test(e.message ?? '')));
  assert.ok(w.activity.list().some((e) => /reconnected Jungle Base in Jungle Base \(try 1\)/.test(e.message ?? '')), 'the first try, none spent while in Play');
  await w.report(true);
  assert.equal(w.entry().syncDown, null, 'back');
  assert.equal(w.feature.leases.holderOf(w.jb.id)?.studioId, 'win:jb');
});

test('ROJO_SYNC_CONNECTED_REPORT_MS: syncing.connected is true only while the holder\'s plugin lately said Rojo is Connected; a held lease whose plugin went quiet reads false (Alex 2026-12-07: Hollow "Syncing" after a deploy cut it)', async (t) => {
  const w = await world(t);
  const syncing = () => w.entry().syncing;
  // The connect script's own answer said it syncs; once that is older than ROJO_SYNC_CONNECTED_REPORT_MS with no report, it is not confirmed.
  w.clock.advance(ROJO_SYNC_CONNECTED_REPORT_MS + 1);
  assert.equal(syncing().connected, false, 'nothing said so within ROJO_SYNC_CONNECTED_REPORT_MS');
  await w.report(true);
  assert.equal(syncing().connected, true);
  assert.equal(syncing().target_studio_id, 'win:jb');
  // The plugin goes quiet (a restart cut its socket, its report link is gone): still held, no longer confirmed.
  w.clock.advance(ROJO_SYNC_CONNECTED_REPORT_MS + 1);
  assert.equal(w.feature.leases.holderOf(w.jb.id)?.studioId, 'win:jb', 'the lease is kept');
  assert.equal(syncing().connected, false);
  // Rojo still connecting is not syncing.
  const port = w.feature.manager.port();
  const secret = await w.feature.pluginSecrets.issue('win');
  await postPlugin(port, 'report', { session: 's-jb', machine: 'win', placeId: JB_PLACE, place: 'Jungle Base', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, connected: w.jb.id, status: 'Connecting' }, secret);
  assert.equal(syncing().connected, false);
  await postPlugin(port, 'report', { session: 's-jb', machine: 'win', placeId: JB_PLACE, place: 'Jungle Base', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, connected: w.jb.id, status: 'Connected' }, secret);
  assert.equal(syncing().connected, true);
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
  for (const by of ['agent', 'plugin', 'session-123']) {
    const w = await pickOnlyWorld(t, by);
    assert.equal(w.feature.leases.holderOf(w.jb.id)?.by, by);
    const before = w.connects();
    w.win.connected = null;
    await w.report(false);
    for (let i = 0; i < ROJO_SYNC_REATTACH_TRIES + 1; i += 1) { w.clock.advance(ROJO_SYNC_REATTACH_EVERY_MS); await w.report(false); }
    assert.equal(w.connects(), before, `no connect for a lease by '${by}'`);
    assert.equal(w.feature.leases.holderOf(w.jb.id), null, 'its lease goes');
    assert.equal(w.decisions().filter((d) => d.constant === 'rojo.ROJO_SYNC_REATTACH_USER_PICKS').length, 0);
    assert.ok(w.activity.list().some((e) => /stopped syncing Jungle Base on its own$/.test(e.message ?? '')), 'no "reconnecting it"');
  }
});

test('a sync paused for Play: a copy made meanwhile says it is paused, a pending update names it, and its return is said (Sunset, 2026-12-07)', async (t) => {
  const w = await world(t);
  assert.equal((await w.report(true)).action, 'keep');
  // Live and in Play: an update now would pause it (APP_UPDATE_NAMES_SYNCS_IN_PLAY).
  w.win.mode = 'Play';
  const live = await w.feature.sync.syncsInPlay();
  assert.equal(live.length, 1);
  assert.match(live[0], /^Jungle Base's Rojo sync into .+ on 'win': that Studio is in Play, so a restart now pauses the sync until it is back in Edit$/);
  w.win.mode = 'Edit';
  assert.deepEqual(await w.feature.sync.syncsInPlay(), [], 'a window in Edit is not named');

  // The restart cuts it while the window is in Play.
  w.win.mode = 'Play';
  w.win.connected = null;
  await w.report(false);
  const warning = await w.feature.sync.codeWarning(w.jb.id, []);
  assert.match(warning ?? '', /^Jungle Base's Rojo sync into .+ is paused since \d\d:\d\d:\d\dZ: that Studio is in Play, and the sync comes back by itself once it is in Edit\. Until then this copy may have old code\.$/);
  const paused = await w.feature.sync.syncsInPlay();
  assert.equal(paused.length, 1, 'named once, as already paused');
  assert.match(paused[0], /is already paused while that Studio is in Play/);

  w.win.mode = 'Edit';
  w.clock.advance(ROJO_SYNC_REATTACH_PLAY_CHECK_MS);
  await w.report(false);
  await w.report(true);
  assert.equal(w.entry().syncDown, null);
  assert.ok(w.activity.list().some((e) => /Jungle Base's Rojo sync into .+ is back, after \d+ s; test copies made from now on have its code/.test(e.message ?? '')), 'its return is in Activity');
});
