// Rojo across machines (src/features/rojo/links.js, tunnel.js) and Rojo
// leases kept across a gateway restart (src/features/rojo/index.js). A project
// on the hub syncs into a Studio on the Mac through a tunnel over the Mac's
// gateway app (or Tailscale or LAN when allowed); the tunnel comes and goes
// with the leases that need it. The device link's tunnels, Rojo, the plugin
// and Studio are fakes (src/features/rojo/fakes.js): nothing real is started
// or reached.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRojoWorld, FakeAppTunnels, FakePluginStudios } from '../src/features/rojo/fakes.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { chooseLink } from '../src/core/rojoAccess.js';
import { RojoLeases } from '../src/core/rojoLease.js';
import { hubAddresses, pluginsFolder } from '../src/features/rojo/adapters.js';
import {
  ROJO_CONNECT_RELEASE_AFTER_GONE_MS, ROJO_LEASES_FILE, ROJO_LEASES_SCHEMA_VERSION, ROJO_LINKS_PREFERENCE, ROJO_MANAGER_PORT,
  ROJO_GATEWAY_PLUGIN_FILE_NAME, ROJO_GATEWAY_PLUGIN_VERSION, ROJO_TUNNEL_RETRY_MIN_MS, ROJO_TUNNEL_UP_WAIT_MS,
} from '../src/constants/rojo.js';
import { makeSelfSignedCert } from '../src/tls/hubCert.js';

const MAC_SYNCS = { 'rojo.maySync': 'yes' };
const TAILNET_IP = '100.101.102.103';
const LAN_IP = '192.168.1.20';

/** A world with Hollow Game and Sim on the hub, a test copy on win and two Studios on the Mac ('agent', reached through its app). */
async function world({ links = ['thisPC', 'appTunnel'], ...o } = {}) {
  const w = await createRojoWorld({
    values: { global: { 'rojo.links.allowed': links }, machines: { agent: MAC_SYNCS } },
    gatewayWindows: ['agent:mac', 'agent:mac2'],
    ...o,
  });
  if (!o.studios) {
    w.studios.add('win:copy', { name: 'Hollow Game copy', placeId: 555, testCopy: true })
      .add('agent:mac', { name: 'Hollow Game', placeId: 555 })
      .add('agent:mac2', { name: 'Sim', placeId: 777 });
  }
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [555] }) }).project;
  const sim = w.feature.api.add({ projectPath: w.project('sim', { name: 'Sim', servePlaceIds: [777] }) }).project;
  return { ...w, harbor, sim };
}

/**
 * The tunnel of a project on that machine, as FakeAppTunnels.live() lists it: its port there reaches the project's
 * secret check on this PC's loopback (ROJO_TUNNEL_SECRET_CHECK), never Rojo itself. @param {*} links @param {{id: string, port: number}} p
 */
const guarded = (links, p) => {
  const g = links.guards().find((/** @type {*} */ x) => x.project === p.id);
  return g ? `R ${p.port}->${g.port}` : `no secret check for ${p.id}`;
};

test("a tunnel over the Mac's app carries a hub project to a Mac Studio: made on connect, reused, removed with the last lease", async () => {
  const w = await world();
  const r = await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.value.connected, true);
  // One tunnel for the project's port, through the Mac's app.
  assert.deepEqual(w.tunnels.live(), [guarded(w.feature.links, w.harbor)]);
  assert.equal(w.tunnels.made[0].machine, 'agent');
  assert.equal(w.tunnels.made[0].retryMinMs, ROJO_TUNNEL_RETRY_MIN_MS);
  assert.equal(w.studios.scripts.at(-1).host, 'localhost', 'Studio there connects to its own loopback');
  assert.equal(w.feature.leases.holderOf(w.harbor.id).link, 'appTunnel');
  // The map says how the holder gets it, and that the tunnel is up.
  const entry = w.feature.api.map().find((e) => e.project === w.harbor.id);
  assert.equal(entry.link, 'appTunnel');
  assert.deepEqual({ link: entry.syncing.link, tunnel: entry.syncing.tunnel }, { link: 'appTunnel', tunnel: { state: 'up' } });
  assert.equal(w.feature.api.map().find((e) => e.project === w.sim.id).link, 'thisPC', 'an idle project shows thisPC');
  assert.ok(w.activity.list().some((e) => e.kind === 'event' && /connected to Hollow Game \(port \d+, over appTunnel\)/.test(e.message)));
  assert.ok(w.activity.list().some((e) => e.kind === 'event' && /Rojo tunnel for Hollow Game's port \d+ to 'agent' started \(over its app's link\)/.test(e.message)));

  // Connecting again reuses the tunnel.
  assert.equal((await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: w.harbor.id })).isError, false);
  assert.equal(w.tunnels.made.length, 1);

  // A second project to the other Mac window gets its own port's tunnel; the first stays.
  assert.equal((await w.call('rojo_connect', { target_studio_id: 'agent:mac2', project: 'Sim' })).isError, false);
  assert.deepEqual(w.tunnels.live(), [guarded(w.feature.links, w.harbor), guarded(w.feature.links, w.sim)].sort());

  // Releasing a lease removes its tunnel; releasing the last removes them all.
  await w.call('rojo_connect', { target_studio_id: 'agent:mac2', action: 'disconnect' });
  assert.deepEqual(w.tunnels.live(), [guarded(w.feature.links, w.harbor)]);
  assert.equal(w.tunnels.made.find((t) => t.remotePort === w.sim.port).stopped, true);
  await w.call('rojo_connect', { target_studio_id: 'agent:mac', action: 'disconnect' });
  assert.deepEqual(w.tunnels.live(), []);
  assert.ok(w.activity.list().some((e) => e.kind === 'event' && /Rojo tunnel for Hollow Game's port \d+ to 'agent' stopped: no sync there needs it/.test(e.message)));
});

test('a takeover back to the hub, or a window gone past its grace, takes the tunnel down too', async () => {
  const w = await world();
  await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  assert.deepEqual(w.tunnels.live(), [guarded(w.feature.links, w.harbor)]);
  const moved = await w.call('rojo_connect', { target_studio_id: 'win:copy', project: 'Hollow Game', takeover: true });
  assert.equal(moved.isError, false, moved.text);
  assert.equal(w.feature.leases.holderOf(w.harbor.id).link, 'thisPC');
  assert.deepEqual(w.tunnels.live(), []);

  await w.call('rojo_connect', { target_studio_id: 'agent:mac2', project: 'Sim' });
  assert.deepEqual(w.tunnels.live(), [guarded(w.feature.links, w.sim)]);
  w.feature.onStudioGone('agent:mac2');
  w.clock.advance(ROJO_CONNECT_RELEASE_AFTER_GONE_MS);
  w.feature.onStudioGone('agent:mac2');
  assert.equal(w.feature.leases.holderOf(w.sim.id), null);
  assert.deepEqual(w.tunnels.live(), []);
});

test("a dropped tunnel is retried by the app's link, as a Decision; the lease stays", async () => {
  const w = await world();
  await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  try {
    w.tunnels.drop(w.tunnels.made[0]);
    const retry = w.decisions().find((d) => d.constant === 'rojo.ROJO_TUNNEL_RETRY_MIN_MS');
    assert.equal(retry.action, 'retry');
    assert.equal(retry.machine, 'agent');
    assert.match(retry.summary, new RegExp(`Retrying the Rojo tunnel for Hollow Game's port \\d+ to 'agent' in ${ROJO_TUNNEL_RETRY_MIN_MS / 1000} s \\(the app's link closed\\)`));
    assert.equal(w.feature.api.map().find((e) => e.project === w.harbor.id).syncing.tunnel.state, 'starting');
    w.tunnels.up(w.tunnels.made[0]);
    assert.equal(w.feature.api.map().find((e) => e.project === w.harbor.id).syncing.tunnel.state, 'up');
    assert.equal(w.tunnels.made.length, 1, 'the same tunnel, not a new one');
    assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'agent:mac', 'a dropped tunnel never frees the lease');
  } finally {
    w.feature.links.stop();
  }
});

test('a tunnel that never comes up fails the connect with why, and frees the lease', async () => {
  const w = await world({ tunnels: new FakeAppTunnels({ autoUp: false }) });
  const r = await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  assert.equal(r.isError, true);
  assert.match(r.value.error, new RegExp(`^The tunnel over the app's link to 'agent' is not up after ${ROJO_TUNNEL_UP_WAIT_MS / 1000} s \\(Hollow Game's port \\d+: the app has not said it listens\\)`));
  assert.equal(w.studios.scripts.length, 0, 'the plugin is not told to connect to a port that is not there');
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null);
  assert.deepEqual(w.tunnels.live(), [], 'nothing needs the tunnel any more');
});

test('G6: the window\'s own "not connected" report while the tunnel is still coming up keeps the lease and the tunnel', async () => {
  let release = () => {};
  const gate = new Promise((r) => { release = r; });
  let entered = () => {};
  const inPrepare = new Promise((r) => { entered = r; });
  let w = null;
  // prepare() waits for the tunnel in sleeps; the first one holds until the test lets it go.
  w = await world({ tunnels: new FakeAppTunnels({ autoUp: false }), deps: { sleep: async (ms) => { entered(); await gate; w.clock.advance(ms); } } });
  const pending = w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  await inPrepare;
  assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'agent:mac', 'the lease is taken first');
  // The Mac window's plugin reports every few seconds: nothing synced yet.
  const r = w.feature.api.plugin.report({ machine: 'agent', studioId: 'agent:mac', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, connected: null });
  assert.equal(r.action, 'keep');
  assert.equal(w.feature.leases.holderOf(w.harbor.id)?.studioId, 'agent:mac', 'the report frees nothing while the sync is set up');
  assert.deepEqual(w.tunnels.live(), [guarded(w.feature.links, w.harbor)], 'and the tunnel prepare() waits for stays');
  w.tunnels.up(w.tunnels.made[0]);
  release();
  const out = await pending;
  assert.equal(out.isError, false, out.text);
  assert.equal(w.tunnels.made.length, 1, 'no cold restart of the tunnel');

  // The same for the panel's Sync (pluginApi.connect).
  await w.call('rojo_connect', { target_studio_id: 'agent:mac', action: 'disconnect' });
  let entered2 = () => {};
  const inPrepare2 = new Promise((r) => { entered2 = r; });
  let release2 = () => {};
  const gate2 = new Promise((r) => { release2 = r; });
  const w2 = await world({ tunnels: new FakeAppTunnels({ autoUp: false }), deps: { sleep: async (ms) => { entered2(); await gate2; w2.clock.advance(ms); } } });
  const body = { machine: 'agent', studioId: 'agent:mac', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION };
  const panel = w2.feature.api.plugin.connect({ ...body, project: w2.harbor.id });
  await inPrepare2;
  w2.feature.api.plugin.report({ ...body, connected: null });
  assert.equal(w2.feature.leases.holderOf(w2.harbor.id)?.studioId, 'agent:mac');
  w2.tunnels.up(w2.tunnels.made[0]);
  release2();
  assert.equal((await panel).ok, true);
});

test('a link rojo.links.allowed does not allow is refused naming the rule; an allowed one that cannot reach names why', async () => {
  const off = await world({ links: ['thisPC'] });
  const r = await off.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  assert.equal(r.isError, true);
  assert.match(r.text, /Rojo project 'Hollow Game' is hosted on 'win', and a Studio on 'agent' can reach it only through a link that is turned on \(allowed: thisPC\)\. .*\(rule: Ways a project may reach another machine\)$/);
  assert.equal(off.decisions().find((d) => d.action === 'refuse').rule, 'rojo.links.allowed');
  assert.equal(off.tunnels.made.length, 0);
  const picker = off.feature.api.windows(off.harbor.id).windows.find((x) => x.target_studio_id === 'agent:mac');
  assert.deepEqual({ allowed: picker.allowed, reason: picker.reason }, { allowed: false, reason: 'rojo.links.allowed' });

  // Tailscale allowed, but this PC has no tailnet address.
  const ts = await world({ links: ['thisPC', 'tailscale'] });
  const t = await ts.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  assert.equal(t.isError, true);
  assert.match(t.text, /none of the links allowed for it can reach 'agent' now \(tailscale: 'win' has no tailnet address\)\. .*\(fixed in code: rojo\.ROJO_LINKS_PREFERENCE\)$/);
  assert.equal(ts.feature.leases.holderOf(ts.harbor.id), null);
});

test('Tailscale: Rojo stays on loopback, a relay on the tailnet address lets in only the lease holder\'s machine, and goes after', async () => {
  const w = await world({ links: ['thisPC', 'tailscale'], addresses: { tailscale: TAILNET_IP, lan: LAN_IP } });
  await w.call('rojo_project', { action: 'start', project: 'Hollow Game' });
  const first = w.procs.onPort(w.harbor.port);
  assert.deepEqual(first.args.slice(2, 4), ['--address', '127.0.0.1']);

  const r = await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  assert.equal(r.isError, false, r.text);
  assert.equal(w.feature.leases.holderOf(w.harbor.id).link, 'tailscale');
  // Rojo was not touched: still the same loopback server. The relay listens on that address, on the project's port.
  assert.equal(w.procs.killed.length, 0);
  assert.equal(w.procs.onPort(w.harbor.port).pid, first.pid);
  assert.deepEqual(w.procs.spawned.map((p) => p.args.slice(2, 4)), [['--address', '127.0.0.1']], 'never rojo serve --address on the tailnet');
  assert.deepEqual(w.relays.live(), [`${TAILNET_IP}:${w.harbor.port}`]);
  assert.equal(w.relays.made[0].o.targetPort, w.harbor.port);
  assert.equal(w.relays.made[0].o.tls, undefined, 'Tailscale stays plain HTTP: WireGuard encrypts it, and Studio connects to it directly');
  assert.equal(w.feature.api.list().find((p) => p.id === w.harbor.id).host, TAILNET_IP, 'the project list points the plugin at the relay');
  assert.equal(w.studios.scripts.at(-1).host, TAILNET_IP);
  assert.equal(w.feature.api.map().find((e) => e.project === w.harbor.id).link, 'tailscale');
  assert.equal(w.tunnels.made.length, 0, 'tailscale needs no project tunnel (and this world has no plugin API to forward)');
  // Who it lets in: the Mac's plugin (it holds the lease), not the hub's, not an unknown or missing secret.
  const check = w.relays.made[0].o.check;
  const secrets = { agent: await w.feature.pluginSecrets.issue('agent'), win: await w.feature.pluginSecrets.issue('win') };
  assert.deepEqual(await check(secrets.agent), { ok: true });
  assert.equal((await check(secrets.win)).status, 403);
  assert.equal((await check('ab'.repeat(32))).status, 401);
  assert.equal((await check(undefined)).status, 401);

  // Disconnecting closes the relay and points the list back at localhost.
  await w.call('rojo_connect', { target_studio_id: 'agent:mac', action: 'disconnect' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(w.relays.live(), []);
  assert.equal(w.procs.onPort(w.harbor.port).pid, first.pid, 'Rojo never restarted');
  assert.equal(w.feature.api.list().find((p) => p.id === w.harbor.id).host, 'localhost');
});

/**
 * Hollow Game on the hub and 'imac', a machine reached through its app, whose app answers rojo.forwards (a fake device
 * link), plus 'other', a second machine of the hub's own kind (no app); LAN allowed. The hub's certificate is a real
 * one, made here.
 */
async function lanWorld({ links = ['thisPC', 'lan'], answer = null } = {}) {
  const calls = [];
  const state = { connected: true, connectedAt: '2026-12-04T10:00:00.000Z' };
  const devices = {
    call: async (machine, method, params) => {
      calls.push({ machine, method, params });
      return answer ? answer(params) : { forwards: params.forwards.map((f) => ({ ...f, listening: f.port })) };
    },
    describe: () => ({ ...state }),
  };
  const cert = makeSelfSignedCert();
  const w = await createRojoWorld({
    machines: [{ id: 'win' }, { id: 'other' }, { id: 'imac', device: true }],
    values: { global: { 'rojo.links.allowed': links }, machines: { other: MAC_SYNCS, imac: MAC_SYNCS } },
    gatewayWindows: ['other:one', 'imac:one'], addresses: { tailscale: null, lan: LAN_IP },
    deps: { devices, hubCert: { ensure: async () => cert, pin: () => cert.pin } },
  });
  w.studios.add('win:copy', { name: 'Hollow Game copy', placeId: 555, testCopy: true }).add('other:one', { name: 'Hollow Game', placeId: 555 }).add('imac:one', { name: 'Hollow Game', placeId: 555 });
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [555] }) }).project;
  return { ...w, harbor, calls, state, cert };
}

test('LAN, encrypted: a machine reached through its app gets a TLS relay, Studio points at its own loopback, and its app is told the port to carry', async () => {
  const w = await lanWorld();
  await w.call('rojo_project', { action: 'start', project: 'Hollow Game' });
  const r = await w.call('rojo_connect', { target_studio_id: 'imac:one', project: 'Hollow Game' });
  assert.equal(r.isError, false, r.text);
  assert.equal(w.feature.leases.holderOf(w.harbor.id).link, 'lan');
  // The relay on the LAN address, at the project's port, with the hub's certificate: never plain HTTP.
  assert.deepEqual(w.relays.live(), [`${LAN_IP}:${w.harbor.port}`]);
  assert.equal(typeof w.relays.made[0].o.tls, 'function');
  assert.equal((await w.relays.made[0].o.tls()).pin, w.cert.pin);
  // Studio there connects to its own machine; the app carries it.
  assert.equal(w.feature.api.list().find((p) => p.id === w.harbor.id).host, 'localhost');
  assert.equal(w.studios.scripts.at(-1).host, 'localhost');
  assert.deepEqual(w.calls.map((c) => [c.machine, c.method, c.params.forwards]), [['imac', 'rojo.forwards', [{ port: w.harbor.port, host: LAN_IP, relayPort: w.harbor.port }]]]);
  assert.deepEqual(w.procs.spawned.map((p) => p.args.slice(2, 4)), [['--address', '127.0.0.1']], 'Rojo itself stays on loopback');
  // The relay's check is unchanged: only the holder's secret.
  const check = w.relays.made[0].o.check;
  assert.deepEqual(await check(await w.feature.pluginSecrets.issue('imac')), { ok: true });
  assert.equal((await check(await w.feature.pluginSecrets.issue('other'))).status, 403);

  // Nothing changed: nothing is sent again. The app connects again: it is told again.
  await w.feature.links.reconcile(w.feature.leases.list());
  assert.equal(w.calls.length, 1);
  w.state.connectedAt = '2026-12-04T10:05:00.000Z';
  await w.feature.links.reconcile(w.feature.leases.list());
  assert.equal(w.calls.length, 2);
  assert.deepEqual(w.calls[1].params.forwards, w.calls[0].params.forwards);

  // Disconnecting closes the relay and tells the app to carry nothing.
  await w.call('rojo_connect', { target_studio_id: 'imac:one', action: 'disconnect' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(w.relays.live(), []);
  assert.deepEqual(w.calls.at(-1).params.forwards, []);
  assert.deepEqual(w.feature.links.forwards(), []);
});

test('LAN, encrypted: an app that cannot carry it, or is not connected, fails the connect with why and frees the lease', async () => {
  const w = await lanWorld({ answer: (params) => ({ forwards: params.forwards.map((f) => ({ ...f, listening: f.port, error: "the hub at 192.168.1.20 showed a certificate that is not the one this machine was paired with; pair this machine again" })) }) });
  const r = await w.call('rojo_connect', { target_studio_id: 'imac:one', project: 'Hollow Game' });
  assert.equal(r.isError, true);
  assert.match(r.value.error, /^The gateway could not carry Hollow Game to 'imac' over the LAN, encrypted: port \d+: the hub at .* not the one this machine was paired with; pair this machine again\.$/);
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null);
  assert.equal(w.studios.scripts.length, 0, 'Studio is not pointed at a port nobody carries');

  const old = await lanWorld({ answer: () => { throw new Error("this app has no 'rojo.forwards'; update it"); } });
  const o = await old.call('rojo_connect', { target_studio_id: 'imac:one', project: 'Hollow Game' });
  assert.match(o.value.error, /encrypted: this app has no 'rojo\.forwards'; update it\.$/);

  const off = await lanWorld();
  off.state.connected = false;
  const f = await off.call('rojo_connect', { target_studio_id: 'imac:one', project: 'Hollow Game' });
  assert.match(f.value.error, /encrypted: 'imac''s gateway app is not connected\.$/);
  assert.equal(off.calls.length, 0);
});

test('LAN to a machine with no gateway app is refused naming ROJO_LINKS_LAN_ENCRYPTED, never sent in the clear', async () => {
  const w = await lanWorld();
  const r = await w.call('rojo_connect', { target_studio_id: 'other:one', project: 'Hollow Game' });
  assert.equal(r.isError, true);
  assert.match(r.text, /reaches 'other' over the LAN only encrypted, through the gateway app on a machine paired by code, and 'other' has none\. .*\(fixed in code: rojo\.ROJO_LINKS_LAN_ENCRYPTED\)$/);
  const d = w.decisions().find((x) => x.constant === 'rojo.ROJO_LINKS_LAN_ENCRYPTED');
  assert.equal(d.action, 'refuse');
  assert.match(d.summary, /'other' runs no gateway app to carry it/);
  assert.deepEqual(w.relays.made, [], 'no relay was opened for it');
  const picker = w.feature.api.windows(w.harbor.id).windows.find((x) => x.target_studio_id === 'other:one');
  assert.deepEqual({ allowed: picker.allowed, reason: picker.reason }, { allowed: false, reason: 'rojo.ROJO_LINKS_LAN_ENCRYPTED' });
});

test('a relay that cannot listen fails the connect with why and frees the lease', async () => {
  const w = await lanWorld();
  w.relays.fail = 'could not listen on 192.168.1.20:34900 (EADDRINUSE)';
  const r = await w.call('rojo_connect', { target_studio_id: 'imac:one', project: 'Hollow Game' });
  assert.equal(r.isError, true);
  assert.match(r.value.error, /^The gateway could not offer Hollow Game over the LAN: could not listen on .*EADDRINUSE/);
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null);
  assert.deepEqual(w.relays.live(), []);
  assert.equal(w.studios.scripts.length, 0, 'the plugin is not pointed at an address nothing listens on');
  // The next connect tries again.
  w.relays.fail = null;
  const again = await w.call('rojo_connect', { target_studio_id: 'imac:one', project: 'Hollow Game' });
  assert.equal(again.isError, false, again.text);
  assert.deepEqual(w.relays.live(), [`${LAN_IP}:${w.harbor.port}`]);
});

test('the tunnel through the app wins when both it and Tailscale are allowed; the rule says LAN and Tailscale go through the relay', () => {
  const r = createRegistry();
  r.useValues({ global: { 'rojo.links.allowed': ['thisPC', 'lan', 'tailscale', 'appTunnel'] } });
  const reach = { tunnel: true, tailscale: TAILNET_IP, lan: LAN_IP };
  const pick = (o) => chooseLink({ rules: r, host: 'win', machine: 'agent', project: 'p', order: ROJO_LINKS_PREFERENCE, reach: { ...reach, ...o } });
  assert.deepEqual(pick({}), { link: 'appTunnel' });
  assert.deepEqual(pick({ tunnel: false }), { link: 'tailscale', address: TAILNET_IP });
  assert.deepEqual(pick({ tunnel: false, tailscale: null }), { link: 'lan', address: LAN_IP });
  assert.equal(pick({ tunnel: false, tailscale: null, lan: null }).refusal.constant, 'rojo.ROJO_LINKS_PREFERENCE');
  assert.deepEqual(chooseLink({ rules: r, host: 'win', machine: 'win', project: 'p', order: ROJO_LINKS_PREFERENCE, reach }), { link: 'thisPC' });
  assert.deepEqual(createRegistry().get('rojo.links.allowed'), ['thisPC', 'appTunnel'], 'the tunnel through the app is on by default (Alex, 2026-12-04)');
  assert.match(createRegistry().def('rojo.links.allowed').why, /tailscale and lan offer it .* through the gateway's relay, which lets in only the machine in your gateway that holds the sync/);
  assert.match(createRegistry().def('rojo.links.allowed').why, /on the LAN the gateway app carries it encrypted/);
  assert.doesNotMatch(createRegistry().def('rojo.links.allowed').why, /not encrypted/);
  assert.doesNotMatch(createRegistry().def('rojo.links.allowed').why, /can then read your source/);
});

test('the manager port rides along for the plugin\'s project list, once per machine', async () => {
  const { createLinks } = await import('../src/features/rojo/links.js');
  const w = await world();
  const tunnels = new FakeAppTunnels();
  const links = createLinks({
    rules: w.rules, activity: w.activity, router: w.router, projects: w.feature.servers, now: w.clock.now, sleep: async () => {},
    managerPort: 5871, devices: tunnels, addresses: () => ({ tailscale: null, lan: null }),
  });
  const list = `R ${ROJO_MANAGER_PORT}->5871`;
  const leases = new RojoLeases({ rules: w.rules });
  leases.acquire(w.harbor.id, { id: 'agent:mac', machine: 'agent' }, { link: 'appTunnel', now: w.clock.now() });
  leases.acquire(w.sim.id, { id: 'agent:mac2', machine: 'agent' }, { link: 'appTunnel', now: w.clock.now() });
  await links.reconcile(leases.list());
  assert.deepEqual(tunnels.live(), [guarded(links, w.harbor), guarded(links, w.sim), list].sort());
  leases.release(w.harbor.id, 'agent:mac');
  await links.reconcile(leases.list());
  assert.deepEqual(tunnels.live(), [guarded(links, w.sim), list].sort());
  assert.deepEqual(links.guards().map((g) => g.project), [w.sim.id], "the released project's secret check closed");
  leases.release(w.sim.id, 'agent:mac2');
  await links.reconcile(leases.list());
  // The gateway's own plugin keeps the list reachable on a machine whose Studios may sync.
  assert.deepEqual(tunnels.live(), [list]);
  // A machine whose Studios sync only what is picked on the dashboard keeps it too: its panel lists the
  // projects and says so, and a window picked there reports its sync (QA 2026-12-06: "Can't reach the gateway" forever).
  w.rules.useValues({ machines: { agent: { 'rojo.maySync': 'dashboard' } } });
  await links.reconcile(leases.list());
  assert.deepEqual(tunnels.live(), [list], 'kept where syncs are picked on the dashboard');
  w.rules.useValues({ machines: { agent: { 'rojo.maySync': 'no' } } });
  await links.reconcile(leases.list());
  assert.deepEqual(tunnels.live(), [], 'none once its Studios may not sync');
  links.stop();
});

test("an older app that offers no tunnels gets none: the tunnel link can't reach it and the connect says why", async () => {
  const w = await world({ tunnels: new FakeAppTunnels({ carries: false }) });
  const r = await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  assert.equal(r.isError, true);
  assert.match(r.text, /appTunnel: 'agent' runs no app that carries tunnels/);
  assert.deepEqual(w.tunnels.made, []);
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null);
});

test("wanted(): the project's port, the project list's port, and nothing for an app without tunnels", async () => {
  const { createLinks } = await import('../src/features/rojo/links.js');
  for (const carries of [true, false]) {
    const w = await world();
    const tunnels = new FakeAppTunnels({ carries });
    const links = createLinks({
      rules: w.rules, activity: w.activity, router: w.router, projects: w.feature.servers, now: w.clock.now, sleep: async () => {},
      managerPort: 5871, addresses: () => ({ tailscale: null, lan: null }), devices: tunnels,
    });
    const leases = new RojoLeases({ rules: w.rules });
    leases.acquire(w.harbor.id, { id: 'agent:mac', machine: 'agent' }, { link: 'appTunnel', now: w.clock.now() });
    await links.reconcile(leases.list());
    await links.reconcile(leases.list());
    if (carries) {
      assert.deepEqual(tunnels.live(), [`R ${ROJO_MANAGER_PORT}->5871`, guarded(links, w.harbor)].sort(), 'the plugin there can read its project list too');
      assert.equal(tunnels.made.length, 2, 'a second reconcile starts nothing new');
      leases.release(w.harbor.id, 'agent:mac');
      await links.reconcile(leases.list());
      assert.deepEqual(tunnels.live(), [`R ${ROJO_MANAGER_PORT}->5871`], 'the project list stays while its Studios may sync');
    } else {
      assert.deepEqual(tunnels.made, [], 'none for an app without tunnels');
    }
    links.stop();
    assert.deepEqual(tunnels.live(), []);
  }
});

// ------------------------------------------------------------ the plugin on this PC

test('the plugin installs on this PC in its plugins folder; an unknown machine is refused', async () => {
  const w = await createRojoWorld({ machines: [{ id: 'win' }] });
  assert.equal((await w.feature.api.installPlugin()).installed, path.join(w.dataDir, 'plugins', ROJO_GATEWAY_PLUGIN_FILE_NAME));
  assert.match((await w.feature.api.installPlugin({ machine: 'nope' })).error, /Unknown machine 'nope'/);
  assert.equal(pluginsFolder({}, { platform: 'darwin', home: '/Users/alex' }), path.join('/Users/alex', 'Documents', 'Roblox', 'Plugins'));
});

test('this PC\'s tailnet and LAN addresses come from its network interfaces', () => {
  const nic = (address, internal = false) => ({ address, family: 'IPv4', internal, netmask: '', mac: '', cidr: null });
  assert.deepEqual(hubAddresses(() => ({ lo: [nic('127.0.0.1', true)], eth: [nic('8.8.4.4'), nic('192.168.1.20')], ts: [nic(TAILNET_IP)] })), { tailscale: TAILNET_IP, lan: '192.168.1.20' });
  assert.deepEqual(hubAddresses(() => ({ lo: [nic('127.0.0.1', true)] })), { tailscale: null, lan: null });
});

// ------------------------------------------------------------ leases kept across a restart

/** A second gateway on the same data folder, its own clock `laterMs` after the first's. */
async function restarted(w, { studios = w.studios, laterMs = 0, ...o } = {}) {
  const w2 = await createRojoWorld({ dataDir: w.dataDir, studios, gatewayWindows: ['agent:mac', 'agent:mac2'], values: { global: { 'rojo.links.allowed': ['thisPC', 'appTunnel'] }, machines: { agent: MAC_SYNCS } }, ...o });
  w2.clock.advance(laterMs);
  await w2.feature.start();
  return w2;
}

test('leases are saved and a new gateway has the same holders, links and tunnels', async () => {
  const w = await world();
  await w.call('rojo_connect', { target_studio_id: 'win:copy', project: 'Hollow Game' });
  await w.call('rojo_connect', { target_studio_id: 'agent:mac2', project: 'Sim' });
  const saved = JSON.parse(fs.readFileSync(path.join(w.dataDir, ROJO_LEASES_FILE), 'utf8'));
  assert.equal(saved.schemaVersion, ROJO_LEASES_SCHEMA_VERSION);
  assert.deepEqual(saved.leases.map((l) => [l.project, l.studioId, l.link, l.label]), [[w.harbor.id, 'win:copy', 'thisPC', 'Hollow Game copy'], [w.sim.id, 'agent:mac2', 'appTunnel', 'Sim']]);
  w.feature.links.stop(); // the first gateway ends; its tunnels go with it

  const tunnels = new FakeAppTunnels();
  const w2 = await restarted(w, { tunnels });
  try {
    assert.equal(w2.feature.leases.holderOf(w.harbor.id).studioId, 'win:copy');
    assert.equal(w2.feature.leases.holderOf(w.sim.id).studioId, 'agent:mac2');
    assert.equal(w2.feature.leases.holderOf(w.sim.id).goneAt, null, 'a listed window holds as usual');
    assert.deepEqual(w2.feature.rojoProjectsOf('win:copy'), [w.harbor.id]);
    const kept = w2.decisions().find((d) => d.constant === 'rojo.ROJO_LEASES_KEEP_ACROSS_RESTARTS');
    assert.match(kept.summary, /^Kept 2 Rojo leases from before the restart$/);
    // The tunnel the kept lease needs is back.
    assert.deepEqual(tunnels.live(), [guarded(w2.feature.links, w.sim)]);
    // Still exclusive: another window is refused, naming the kept holder.
    const r = await w2.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
    assert.match(r.text, /already syncing to Studio Hollow Game copy \(win:copy\)/);
    // Long after the grace, a listed window still holds.
    w2.clock.advance(ROJO_CONNECT_RELEASE_AFTER_GONE_MS * 3);
    w2.feature.sweepLeases();
    assert.equal(w2.feature.leases.holderOf(w.harbor.id).studioId, 'win:copy');
  } finally {
    await w2.feature.stop();
  }
  assert.deepEqual(tunnels.live(), [], 'stopping the gateway ends its tunnels');
});

test('a kept lease whose window is not listed gets the full grace from the restart, then is freed', async () => {
  const w = await world();
  await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  w.feature.links.stop();
  // The new gateway starts ten minutes later, with no Studio listed yet.
  const w2 = await restarted(w, { studios: new FakePluginStudios(), laterMs: 10 * 60_000 });
  try {
    const lease = w2.feature.leases.holderOf(w.harbor.id);
    assert.equal(lease.studioId, 'agent:mac');
    assert.equal(lease.goneAt, w2.clock.now(), 'the clock starts at the restart, not at the save');
    w2.clock.advance(ROJO_CONNECT_RELEASE_AFTER_GONE_MS - 1);
    w2.feature.sweepLeases();
    assert.equal(w2.feature.leases.holderOf(w.harbor.id).studioId, 'agent:mac');
    w2.clock.advance(1);
    w2.feature.sweepLeases();
    assert.equal(w2.feature.leases.holderOf(w.harbor.id), null);
    const freed = w2.decisions().find((d) => d.constant === 'rojo.ROJO_CONNECT_RELEASE_AFTER_GONE_MS');
    assert.equal(freed.studio, 'agent:mac');
    assert.deepEqual(w2.tunnels.live(), [], 'its tunnel goes with it');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.dataDir, ROJO_LEASES_FILE), 'utf8')).leases, [], 'and the file says so');
  } finally {
    await w2.feature.stop();
  }
});

test("ROJO_CONNECT_KEEP_WHILE_MACHINE_DOWN: a kept lease whose machine is offline keeps its project however long (2026-12-13 19:43-19:47Z); its tunnel is back when the app returns", async () => {
  const w = await world();
  await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  w.feature.links.stop();
  // The hub restarts while the Mac's app is offline: its link is down and nothing of it is listed.
  const studios = new FakePluginStudios();
  studios.down.add('agent');
  const w2 = await restarted(w, { studios });
  try {
    w2.clock.advance(124_000);
    w2.feature.sweepLeases();
    assert.equal(w2.feature.leases.holderOf(w.harbor.id)?.studioId, 'agent:mac', 'kept 124 s in (freed then before the fix)');
    w2.clock.advance(ROJO_CONNECT_RELEASE_AFTER_GONE_MS * 3);
    w2.feature.sweepLeases();
    assert.equal(w2.feature.leases.holderOf(w.harbor.id)?.studioId, 'agent:mac', 'kept while the machine stays down');
    assert.equal(w2.decisions().find((d) => d.constant === 'rojo.ROJO_CONNECT_RELEASE_AFTER_GONE_MS'), undefined);
    // Another window can't take it meanwhile (only the person's own pick could).
    w2.studios.add('win:copy', { name: 'Hollow Game copy', placeId: 555, testCopy: true });
    assert.match((await w2.call('rojo_connect', { target_studio_id: 'win:copy', project: 'Hollow Game' })).text, /already syncing to Studio Hollow Game \(agent:mac\)/);

    // The app returns with the window: it holds as before, and its tunnel (the plugin's way back to the project's port) is up.
    studios.down.delete('agent');
    studios.add('agent:mac', { name: 'Hollow Game', placeId: 555 });
    w2.feature.sweepLeases();
    await w2.feature.links.reconcile(w2.feature.leases.list());
    assert.equal(w2.feature.leases.holderOf(w.harbor.id)?.studioId, 'agent:mac');
    assert.equal(w2.feature.leases.holderOf(w.harbor.id)?.goneAt, null);
    assert.ok(w2.tunnels.live().includes(guarded(w2.feature.links, w.harbor)), `the project's port reaches the Mac again: ${w2.tunnels.live()}`);
  } finally {
    await w2.feature.stop();
  }
});

test('ROJO_CONNECT_KEEP_WHILE_MACHINE_DOWN: a window closed while its machine was offline is freed once the machine is back and it is still not listed, after the usual grace', async () => {
  const w = await world();
  await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  w.studios.down.add('agent');
  w.studios.windows.delete('agent:mac');
  w.feature.onStudioGone('agent:mac');
  w.clock.advance(10 * 60_000);
  w.feature.sweepLeases();
  assert.equal(w.feature.leases.holderOf(w.harbor.id)?.studioId, 'agent:mac', 'kept while the machine is down');
  // Back, without the window: the clock starts now.
  w.studios.down.delete('agent');
  w.feature.sweepLeases();
  w.clock.advance(ROJO_CONNECT_RELEASE_AFTER_GONE_MS - 1);
  w.feature.sweepLeases();
  assert.equal(w.feature.leases.holderOf(w.harbor.id)?.studioId, 'agent:mac', 'not before the grace from its return');
  w.clock.advance(1);
  w.feature.sweepLeases();
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null);
  const freed = w.decisions().find((d) => d.constant === 'rojo.ROJO_CONNECT_RELEASE_AFTER_GONE_MS');
  assert.equal(freed.studio, 'agent:mac');
});

test('a kept window that is listed again after the restart keeps its project', async () => {
  const w = await world();
  await w.call('rojo_connect', { target_studio_id: 'win:copy', project: 'Hollow Game' });
  const studios = new FakePluginStudios();
  const w2 = await restarted(w, { studios });
  try {
    assert.notEqual(w2.feature.leases.holderOf(w.harbor.id).goneAt, null);
    studios.add('win:copy', { name: 'Hollow Game copy', testCopy: true }); // the machine reconnects and lists it
    w2.clock.advance(ROJO_CONNECT_RELEASE_AFTER_GONE_MS / 2);
    w2.feature.sweepLeases();
    w2.clock.advance(ROJO_CONNECT_RELEASE_AFTER_GONE_MS);
    w2.feature.sweepLeases();
    assert.equal(w2.feature.leases.holderOf(w.harbor.id).studioId, 'win:copy');
    assert.equal(w2.feature.leases.holderOf(w.harbor.id).goneAt, null);
  } finally {
    await w2.feature.stop();
  }
});

test('a missing, corrupt or newer leases file starts with none, never a crash', async () => {
  const w = await world();
  const file = path.join(w.dataDir, ROJO_LEASES_FILE);
  assert.equal(fs.existsSync(file), false);
  const fresh = await restarted(w);
  await fresh.feature.stop();
  assert.equal(fresh.decisions().filter((d) => d.constant === 'rojo.ROJO_LEASES_KEEP_ACROSS_RESTARTS').length, 0, 'a first start is quiet');
  assert.ok(fresh.activity.list().some((e) => e.kind === 'event' && /no saved Rojo leases/.test(e.message)));

  for (const [text, why] of [
    ['{"schemaVersion": 1, "leases": [', /rojo-leases\.json could not be read/],
    ['{"schemaVersion": 1}', /holds no lease list/],
    [JSON.stringify({ schemaVersion: ROJO_LEASES_SCHEMA_VERSION + 1, leases: [] }), /is format 2, not 1/],
  ]) {
    fs.writeFileSync(file, text);
    const w2 = await restarted(w);
    await w2.feature.stop();
    const d = w2.decisions().find((x) => x.constant === 'rojo.ROJO_LEASES_KEEP_ACROSS_RESTARTS');
    assert.equal(d.action, 'skip');
    assert.match(d.summary, why);
    assert.equal(fs.readFileSync(file, 'utf8'), text, 'shutdown leaves the unreadable leases intact');
    assert.equal(w2.feature.leases.list().length, 0);
  }

  // Entries that are not leases, or clash, are left out; the good one is kept.
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, leases: [
    { project: w.harbor.id, studioId: 'win:copy', machine: 'win', since: 1, by: 'agent', link: 'thisPC' },
    { project: w.harbor.id, studioId: 'win:other', machine: 'win', since: 1 },
    { project: w.sim.id, studioId: 'win:copy', machine: 'win', since: 1 },
    { nonsense: true }, 'x',
  ] }));
  const w3 = await restarted(w);
  await w3.feature.stop();
  assert.deepEqual(w3.feature.leases.list().map((e) => [e.project, e.holder.studioId]), [[w.harbor.id, 'win:copy']]);
  assert.match(w3.decisions().find((x) => x.constant === 'rojo.ROJO_LEASES_KEEP_ACROSS_RESTARTS').summary, /Kept 1 Rojo lease from before the restart \(4 unreadable or clashing left out\)/);
});

test("RojoLeases.save and restore are pure: no goneAt saved, a lease saved as 'sshTunnel' reads as 'appTunnel', unknown links read as thisPC", () => {
  const r = createRegistry();
  const a = new RojoLeases({ rules: r });
  a.acquire('harbor', { id: 'agent:m', machine: 'agent', label: 'Hollow' }, { now: 5, by: 'user', link: 'appTunnel' });
  a.onStudioGone('agent:m', 6);
  assert.deepEqual(a.save(), [{ project: 'harbor', studioId: 'agent:m', machine: 'agent', label: 'Hollow', since: 5, by: 'user', link: 'appTunnel' }]);
  const b = new RojoLeases({ rules: r });
  const out = b.restore([
    { ...a.save()[0], link: 'sshTunnel' },
    { project: 'sim', studioId: 'win:x', machine: 'win', since: 1, by: 'agent', link: 'carrier-pigeon' },
  ], { now: 100, isListed: (id) => id === 'win:x' });
  assert.equal(out.restored.length, 2);
  assert.deepEqual({ goneAt: b.holderOf('harbor').goneAt, link: b.holderOf('harbor').link }, { goneAt: 100, link: 'appTunnel' }, 'ROJO_LINKS_RENAMED');
  assert.deepEqual({ goneAt: b.holderOf('sim').goneAt, link: b.holderOf('sim').link }, { goneAt: null, link: 'thisPC' });
  assert.deepEqual(b.restore('not a list', { now: 1, isListed: () => true }), { restored: [], skipped: 0 });
});
