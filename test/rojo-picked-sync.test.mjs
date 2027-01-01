// A Rojo project synced into a Studio on another person's PC (Kim's),
// only when Alex picks that window himself on the dashboard (rojo.maySync
// 'dashboard', set here for Kim's PC: 'auto' lets every machine sync since
// Alex 2026-12-07, ROJO_SYNC_PREFER_HUB_WINDOW). The hub's
// Rojo reaches it through a tunnel over that machine's app (to its loopback),
// as for the Mac; no second checkout. Agents' rojo_connect and the Studio
// plugin's own Sync are refused there. Only the user's pick reconnects.
// The app's tunnels, Rojo, the plugin and Studio are fakes
// (src/features/rojo/fakes.js): nothing real is started or reached.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { mayPickSync, maySync, syncAccess, syncRefusal } from '../src/core/rojoAccess.js';
import { ROJO_SYNC_DOWN_ALERT_MS, ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS } from '../src/constants/rojo.js';

const HARBOR = 555;
const forwardOf = (/** @type {number} */ port, remote = port) => `R ${remote}->${port}`;

/** Hollow Game on the hub; Alex's window on win, Kim's window on his PC (through his app), and a Mac window. */
async function world(o = {}) {
  const w = await createRojoWorld({ machines: [{ id: 'win' }, { id: 'agent', remote: true }, { id: 'igloo', remote: true }], values: { machines: { igloo: { 'rojo.maySync': 'dashboard' } } }, ...o });
  w.studios.add('win:alex', { name: 'Hollow Game', placeId: HARBOR })
    .add('igloo:pc', { name: 'Hollow Game', placeId: HARBOR })
    .add('agent:mac', { name: 'Hollow Game', placeId: HARBOR });
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [HARBOR] }) }).project;
  return { ...w, harbor };
}

test('rojo.maySync: auto and yes sync on any machine (Alex 2026-12-07); dashboard only Alex\'s picks; no never', () => {
  const r = createRegistry();
  r.useValues({ machines: { agent: { 'rojo.maySync': 'yes' }, igloo: { 'rojo.maySync': 'auto' }, other: { 'rojo.maySync': 'no' }, pc: { 'rojo.maySync': 'dashboard' }, win2: { 'rojo.mayHost': 'yes', 'rojo.maySync': 'dashboard' } } });
  assert.deepEqual(['win', 'agent', 'igloo', 'other', 'pc', 'win2'].map((m) => syncAccess(r, m, 'win')), ['any', 'any', 'any', 'none', 'picked', 'picked']);
  assert.deepEqual(['win', 'igloo', 'pc', 'other'].map((m) => [maySync(r, m, 'win'), mayPickSync(r, m, 'win')]), [[true, true], [true, true], [false, true], [false, false]]);
  assert.equal(syncRefusal({ rules: r, machines: ['win', 'igloo'], hub: 'win', machine: 'igloo', host: 'win', project: 'Hollow Game' }), null, 'auto off the hub syncs without a pick');
  const base = { rules: r, machines: ['win', 'pc'], hub: 'win', machine: 'pc', host: 'win', project: 'Hollow Game' };
  const agent = syncRefusal(base);
  assert.equal(agent.rule, 'rojo.maySync');
  assert.match(agent.summary, /sync only a window the user picks on the dashboard/);
  assert.equal(syncRefusal({ ...base, picked: true }), null, 'Alex\'s pick is allowed');
  assert.equal(syncRefusal({ ...base, machine: 'other', picked: true }).rule, 'rojo.maySync', 'no is no, even for Alex');
});

test('Alex picks a window on Kim\'s PC: the picker offers it (pickOnly), the move syncs it over a tunnel through his app to Kim\'s loopback', async () => {
  const w = await world();
  const picker = w.feature.api.windows(w.harbor.id);
  const igloo = picker.windows.find((x) => x.target_studio_id === 'igloo:pc');
  assert.deepEqual([igloo.allowed, igloo.pickOnly, igloo.placeMatches], [true, true, true]);
  assert.equal(picker.windows.find((x) => x.target_studio_id === 'win:alex').pickOnly, undefined, 'the hub syncs anything');
  assert.deepEqual(w.tunnels.made, [], 'nothing is forwarded to Kim\'s PC before a sync there');

  const moved = await w.feature.api.pick(w.harbor.id, { action: 'move', target_studio_id: 'igloo:pc' });
  assert.equal(moved.ok, true, moved.error);
  assert.equal(moved.holder.target_studio_id, 'igloo:pc');
  const lease = w.feature.leases.holderOf(w.harbor.id);
  assert.deepEqual([lease.machine, lease.by, lease.link], ['igloo', 'user', 'appTunnel']);
  // The project's port reaches Kim's loopback through his machine's app.
  // Rojo is reached only through the project's secret check on the hub's loopback (ROJO_TUNNEL_SECRET_CHECK).
  const [guard] = w.feature.links.guards();
  assert.deepEqual([guard.project, guard.state], [w.harbor.id, 'listening']);
  const tunnel = forwardOf(guard.port, w.harbor.port);
  assert.notEqual(guard.port, w.harbor.port);
  assert.deepEqual(w.tunnels.live(), [tunnel]);
  assert.deepEqual(w.tunnels.made.map((t) => t.machine), ['igloo']);
  const made = w.relays.guards()[0].o;
  assert.deepEqual([made.address, made.port, made.targetPort], ['127.0.0.1', 0, w.harbor.port]);
  // It lets in only the plugin secret of the machine holding the sync.
  const iglooSecret = await w.feature.pluginSecrets.issue('igloo');
  const macSecret = await w.feature.pluginSecrets.issue('agent');
  assert.deepEqual(await made.check(iglooSecret), { ok: true });
  assert.equal((await made.check(macSecret)).status, 403);
  assert.equal((await made.check(undefined)).status, 401);
  assert.equal((await made.check('guessed')).status, 401);
  // The window's Rojo was pointed at its own localhost and the project's port.
  const connect = w.studios.scripts.filter((s) => s.fullId === 'igloo:pc' && s.action === 'connect');
  assert.deepEqual(connect.map((s) => [s.host, s.port]), [['localhost', w.harbor.port]]);

  // A settings change keeps Alex's pick.
  assert.deepEqual(w.feature.revalidateLeases(), []);
  // Turning the machine to no frees it, naming the rule.
  w.rules.useValues({ machines: { igloo: { 'rojo.maySync': 'no' } } });
  assert.deepEqual(w.feature.revalidateLeases(), [w.harbor.id]);
  assert.deepEqual(w.tunnels.live(), [], 'its tunnel goes with it');
  assert.deepEqual(w.feature.links.guards(), [], 'and its secret check');
});

test('agents and Kim\'s own plugin never sync into Kim\'s Studios; agents never take Alex\'s pick from there', async () => {
  const w = await world({ managerPort: 0 });
  const agent = await w.call('rojo_connect', { target_studio_id: 'igloo:pc', project: 'Hollow Game' });
  assert.equal(agent.isError, true);
  assert.match(agent.text, /rule: Studios on this machine may sync Rojo projects/);
  assert.equal(w.studios.scripts.length, 0, 'nothing ran in Kim\'s Studio');
  const status = await w.call('rojo_connect', { target_studio_id: 'igloo:pc', action: 'status' });
  assert.equal(status.isError, true, 'agents do not even ask it');

  // The plugin panel in Kim's Studio: no Sync button, and its own Sync is refused.
  const plugin = w.feature.api.plugin;
  const listed = plugin.projects({ machine: 'igloo', studioId: 'igloo:pc', placeId: HARBOR });
  assert.equal(listed.projects.find((p) => p.id === w.harbor.id).action, 'none');
  assert.equal(listed.pickOnly, true, 'the panel says syncs there are picked on the dashboard');
  assert.equal(plugin.projects({ machine: 'win', studioId: 'win:alex', placeId: HARBOR }).pickOnly, undefined, 'the hub syncs anything');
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

test('a sync Alex picked on Kim\'s PC that drops is reconnected over its app tunnel, his pick kept (ROJO_SYNC_REATTACH_USER_PICKS, Alex 2026-12-07); an agent lease there never is (test/rojo-sync-down.test.mjs)', async () => {
  const w = await world({ managerPort: 0 });
  assert.equal((await w.feature.api.pick(w.harbor.id, { action: 'move', target_studio_id: 'igloo:pc' })).ok, true);
  assert.equal(w.feature.leases.holderOf(w.harbor.id).by, 'user');
  const connects = () => w.studios.scripts.filter((x) => x.fullId === 'igloo:pc' && x.action === 'connect').length;
  const before = connects();
  w.clock.advance(ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS * 1000 + 1);
  const out = w.feature.api.plugin.report({ machine: 'igloo', studioId: 'igloo:pc', connected: null });
  assert.equal(out.action, 'keep');
  await new Promise((r) => setTimeout(r, 20)); // not-a-rule: lets the reconnect try finish
  const holder = w.feature.leases.holderOf(w.harbor.id);
  assert.deepEqual([holder?.studioId, holder?.by, holder?.link], ['igloo:pc', 'user', 'appTunnel'], 'the lease stays Alex\'s, over the tunnel');
  assert.equal(connects(), before + 1, 'one reconnect sent to his window');
  assert.ok(w.decisions().some((d) => d.constant === 'rojo.ROJO_SYNC_REATTACH_USER_PICKS'));
  w.clock.advance(ROJO_SYNC_DOWN_ALERT_MS);
  assert.ok(!w.decisions().some((d) => d.constant === 'rojo.ROJO_SYNC_REATTACH'), 'not given up');
});

test('a dashboard pick follows a reopened place and a plugin swap without authorizing another sync', async () => {
  const w = await world();
  const id = w.harbor.id;
  assert.equal((await w.feature.api.pick(id, { action: 'move', target_studio_id: 'igloo:pc' })).ok, true);
  w.feature.sync.sweep();
  w.clock.advance(1);
  w.studios.windows.delete('igloo:pc');
  w.studios.add('igloo:new', { name: 'Hollow Game', placeId: HARBOR });
  w.feature.sync.sweep();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(w.studios.windows.get('igloo:new').connected, id);
  const handoff = { machine: 'igloo', studioId: 'igloo:new', project: id, placeId: HARBOR, swap: 1 };
  const plugin = w.feature.api.plugin;
  assert.equal((await plugin.connect(handoff)).outcome, 'already');
  assert.equal(w.feature.leases.holderOf(id).by, 'user');
  const agent = await w.call('rojo_connect', { target_studio_id: handoff.studioId, project: id });
  assert.equal(agent.isError, true, 'an agent cannot reuse the pick');
  w.studios.add('igloo:other', { name: 'Hollow Game', placeId: HARBOR });
  assert.equal((await plugin.connect({ ...handoff, studioId: 'igloo:other', takeover: true, confirm: true })).reason, 'rojo.maySync');
  const other = w.feature.api.add({ projectPath: w.project('other', { servePlaceIds: [HARBOR] }) }).project;
  assert.equal((await plugin.connect({ ...handoff, project: other.id })).reason, 'rojo.maySync');
  assert.equal(w.feature.leases.holderOf(id).studioId, 'igloo:new');
  plugin.disconnect(handoff);
  assert.equal((await plugin.connect(handoff)).reason, 'rojo.maySync', 'the pick ended');
});

test('rojo.maySync no on Kim\'s PC: the picker refuses his windows too', async () => {
  const w = await world({ values: { machines: { igloo: { 'rojo.maySync': 'no' } } } });
  const igloo = w.feature.api.windows(w.harbor.id).windows.find((x) => x.target_studio_id === 'igloo:pc');
  assert.deepEqual([igloo.allowed, igloo.pickOnly, igloo.reason], [false, undefined, 'rojo.maySync']);
  const refused = await w.feature.api.pick(w.harbor.id, { action: 'move', target_studio_id: 'igloo:pc' });
  assert.deepEqual([refused.ok, refused.reason], [false, 'rojo.maySync']);
  assert.deepEqual(w.tunnels.made, []);
});

test('a machine whose link is down (the user 2026-12-12: four "Unidentified Studio" rows of an offline machine with Move here): its windows leave the picker and the places, the sync there says so, and None frees it', async () => {
  const w = await world();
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
