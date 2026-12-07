// A Rojo project synced into a Studio on another person's PC (a second user's),
// only when the user picks that window himself on the dashboard (rojo.maySync
// 'dashboard', set here for Second PC: 'auto' lets every machine sync since
// the user 2026-12-07, ROJO_SYNC_PREFER_HUB_WINDOW). The hub's
// Rojo reaches it over the machine's own SSH link (ssh -N -R to its loopback),
// as for the Mac; no second checkout. Agents' rojo_connect and the Studio
// plugin's own Sync are refused there, and the gateway never reconnects a
// window there by itself. ssh, Rojo, the plugin and Studio are fakes
// (src/features/rojo/fakes.js): nothing real is started or reached.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { mayPickSync, maySync, syncAccess, syncRefusal } from '../src/core/rojoAccess.js';
import { ROJO_SYNC_DOWN_ALERT_MS, ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS } from '../src/constants/rojo.js';

const HARBOR = 555;
const forwardOf = (/** @type {number} */ port, remote = port) => `127.0.0.1:${remote}:127.0.0.1:${port}`;

/** Hollow Game on the hub; the user's window on win, a second user's window on his PC (over SSH), and a Mac window. */
async function world(o = {}) {
  const w = await createRojoWorld({ machines: [{ id: 'win' }, { id: 'agent', remote: true }, { id: 'igloo', remote: true }], values: { machines: { igloo: { 'rojo.maySync': 'dashboard' } } }, ...o });
  w.studios.add('win:alex', { name: 'Hollow Game', placeId: HARBOR })
    .add('igloo:pc', { name: 'Hollow Game', placeId: HARBOR })
    .add('agent:mac', { name: 'Hollow Game', placeId: HARBOR });
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [HARBOR] }) }).project;
  return { ...w, harbor };
}

test('rojo.maySync: auto and yes sync on any machine (the user 2026-12-07); dashboard only the user\'s picks; no never', () => {
  const r = createRegistry();
  r.useValues({ machines: { agent: { 'rojo.maySync': 'yes' }, igloo: { 'rojo.maySync': 'auto' }, other: { 'rojo.maySync': 'no' }, pc: { 'rojo.maySync': 'dashboard' }, win2: { 'rojo.mayHost': 'yes', 'rojo.maySync': 'dashboard' } } });
  assert.deepEqual(['win', 'agent', 'igloo', 'other', 'pc', 'win2'].map((m) => syncAccess(r, m, 'win')), ['any', 'any', 'any', 'none', 'picked', 'picked']);
  assert.deepEqual(['win', 'igloo', 'pc', 'other'].map((m) => [maySync(r, m, 'win'), mayPickSync(r, m, 'win')]), [[true, true], [true, true], [false, true], [false, false]]);
  assert.equal(syncRefusal({ rules: r, machines: ['win', 'igloo'], hub: 'win', machine: 'igloo', host: 'win', project: 'Hollow Game' }), null, 'auto off the hub syncs without a pick');
  const base = { rules: r, machines: ['win', 'pc'], hub: 'win', machine: 'pc', host: 'win', project: 'Hollow Game' };
  const agent = syncRefusal(base);
  assert.equal(agent.rule, 'rojo.maySync');
  assert.match(agent.summary, /sync only a window the user picks on the dashboard/);
  assert.equal(syncRefusal({ ...base, picked: true }), null, 'the user\'s pick is allowed');
  assert.equal(syncRefusal({ ...base, machine: 'other', picked: true }).rule, 'rojo.maySync', 'no is no, even for the user');
});

test('the user picks a window on a second user\'s PC: the picker offers it (pickOnly), the move syncs it over an SSH tunnel to a second user\'s loopback', async () => {
  const w = await world();
  const picker = w.feature.api.windows(w.harbor.id);
  const igloo = picker.windows.find((x) => x.target_studio_id === 'igloo:pc');
  assert.deepEqual([igloo.allowed, igloo.pickOnly, igloo.placeMatches], [true, true, true]);
  assert.equal(picker.windows.find((x) => x.target_studio_id === 'win:alex').pickOnly, undefined, 'the hub syncs anything');
  assert.deepEqual(w.ssh.runs, [], 'nothing is forwarded to a second user\'s PC before a sync there');

  const moved = await w.feature.api.pick(w.harbor.id, { action: 'move', target_studio_id: 'igloo:pc' });
  assert.equal(moved.ok, true, moved.error);
  assert.equal(moved.holder.target_studio_id, 'igloo:pc');
  const lease = w.feature.leases.holderOf(w.harbor.id);
  assert.deepEqual([lease.machine, lease.by, lease.link], ['igloo', 'user', 'sshTunnel']);
  // The project's port and the plugin's project list reach a second user's loopback, over his machine's own ssh arguments minus its remote command.
  // Rojo is reached only through the project's secret check on the hub's loopback (ROJO_TUNNEL_SECRET_CHECK).
  const [guard] = w.feature.links.guards();
  assert.deepEqual([guard.project, guard.state], [w.harbor.id, 'listening']);
  const tunnel = forwardOf(guard.port, w.harbor.port);
  assert.notEqual(guard.port, w.harbor.port);
  assert.deepEqual(w.ssh.live(), [tunnel]);
  const run = w.ssh.runs.find((x) => w.ssh.forward(x) === tunnel);
  assert.deepEqual(run.args, ['-v', '-N', '-o', 'ExitOnForwardFailure=yes', '-R', tunnel, '-T', 'me@igloo']);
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

  // A settings change keeps the user's pick.
  assert.deepEqual(w.feature.revalidateLeases(), []);
  // Turning the machine to no frees it, naming the rule.
  w.rules.useValues({ machines: { igloo: { 'rojo.maySync': 'no' } } });
  assert.deepEqual(w.feature.revalidateLeases(), [w.harbor.id]);
  assert.deepEqual(w.ssh.live(), [], 'its tunnel goes with it');
  assert.deepEqual(w.feature.links.guards(), [], 'and its secret check');
});

test('agents and a second user\'s own plugin never sync into a second user\'s Studios; agents never take the user\'s pick from there', async () => {
  const w = await world({ managerPort: 0 });
  const agent = await w.call('rojo_connect', { target_studio_id: 'igloo:pc', project: 'Hollow Game' });
  assert.equal(agent.isError, true);
  assert.match(agent.text, /rule: Studios on this machine may sync Rojo projects/);
  assert.equal(w.studios.scripts.length, 0, 'nothing ran in a second user\'s Studio');
  const status = await w.call('rojo_connect', { target_studio_id: 'igloo:pc', action: 'status' });
  assert.equal(status.isError, true, 'agents do not even ask it');

  // The plugin panel in a second user's Studio: no Sync button, and its own Sync is refused.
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

  // the user's pick holds; an agent's takeover into his own window on the hub is refused (a second user's window is not the gateway's).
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

test('a sync the user picked on a second user\'s PC that drops is reconnected over its SSH tunnel, his pick kept (ROJO_SYNC_REATTACH_USER_PICKS, the user 2026-12-07); an agent lease there never is (test/rojo-sync-down.test.mjs)', async () => {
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
  assert.deepEqual([holder?.studioId, holder?.by, holder?.link], ['igloo:pc', 'user', 'sshTunnel'], 'the lease stays the user\'s, over the tunnel');
  assert.equal(connects(), before + 1, 'one reconnect sent to his window');
  assert.ok(w.decisions().some((d) => d.constant === 'rojo.ROJO_SYNC_REATTACH_USER_PICKS'));
  w.clock.advance(ROJO_SYNC_DOWN_ALERT_MS);
  assert.ok(!w.decisions().some((d) => d.constant === 'rojo.ROJO_SYNC_REATTACH'), 'not given up');
});

test('rojo.maySync no on a second user\'s PC: the picker refuses his windows too', async () => {
  const w = await world({ values: { machines: { igloo: { 'rojo.maySync': 'no' } } } });
  const igloo = w.feature.api.windows(w.harbor.id).windows.find((x) => x.target_studio_id === 'igloo:pc');
  assert.deepEqual([igloo.allowed, igloo.pickOnly, igloo.reason], [false, undefined, 'rojo.maySync']);
  const refused = await w.feature.api.pick(w.harbor.id, { action: 'move', target_studio_id: 'igloo:pc' });
  assert.deepEqual([refused.ok, refused.reason], [false, 'rojo.maySync']);
  assert.deepEqual(w.ssh.runs, []);
});
