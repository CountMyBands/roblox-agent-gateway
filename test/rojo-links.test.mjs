// Rojo across machines (src/features/rojo/links.js, tunnel.js) and Rojo
// leases kept across a gateway restart (src/features/rojo/index.js). A project
// on the hub syncs into a Studio on the Mac through a tunnel over the Mac's
// gateway app (or Tailscale or LAN when allowed); the tunnel comes and goes
// with the leases that need it. The device link's tunnels, Rojo, the plugin
// and Studio are fakes (src/features/rojo/fakes.js): nothing real is started
// or reached.
//
// The encrypted LAN sync is also tried end to end (relay.js,
// src/devices/rojoForward.js, src/tls/hubCert.js): the relay speaks only TLS
// with the hub's certificate and lets in only the plugin secret of the machine
// that holds the lease; that machine's app listens on loopback and carries
// Studio's plain HTTP and WebSocket to it over TLS pinned to that certificate.
// A fake Rojo, the relay and the forwarder listen on 127.0.0.1, on free ports.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import zlib from 'node:zlib';
import { createRojoWorld, FakeAppTunnels, FakePluginStudios } from '../src/features/rojo/fakes.js';
import { createLinks } from '../src/features/rojo/links.js';
import { createRelay } from '../src/features/rojo/relay.js';
import { RojoLeases } from '../src/core/rojoLease.js';
import { createRojoForwards } from '../src/devices/rojoForward.js';
import { ROJO_CONNECT_RELEASE_AFTER_GONE_MS, ROJO_LEASES_FILE, ROJO_LEASES_SCHEMA_VERSION, ROJO_MANAGER_PORT, ROJO_GATEWAY_PLUGIN_VERSION, ROJO_PLUGIN_SECRET_HEADER, ROJO_TUNNEL_RETRY_MIN_MS, ROJO_TUNNEL_UP_WAIT_MS } from '../src/constants/rojo.js';
import { makeSelfSignedCert } from '../src/tls/hubCert.js';
import { waitFor } from './helpers.mjs';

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
async function lanWorld() {
  const calls = [];
  const state = { connected: true, connectedAt: '2026-12-04T10:00:00.000Z' };
  const devices = {
    call: async (machine, method, params) => {
      calls.push({ machine, method, params });
      return { forwards: params.forwards.map((f) => ({ ...f, listening: f.port })) };
    },
    describe: () => ({ ...state }),
  };
  const cert = makeSelfSignedCert();
  const w = await createRojoWorld({
    machines: [{ id: 'win' }, { id: 'other' }, { id: 'imac', device: true }],
    values: { global: { 'rojo.links.allowed': ['thisPC', 'lan'] }, machines: { other: MAC_SYNCS, imac: MAC_SYNCS } },
    gatewayWindows: ['other:one', 'imac:one'], addresses: { tailscale: null, lan: LAN_IP },
    deps: { devices, hubCert: { ensure: async () => cert, pin: () => cert.pin } },
  });
  w.studios.add('win:copy', { name: 'Hollow Game copy', placeId: 555, testCopy: true }).add('other:one', { name: 'Hollow Game', placeId: 555 }).add('imac:one', { name: 'Hollow Game', placeId: 555 });
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [555] }) }).project;
  return { ...w, harbor, calls, state, cert };
}

test('LAN, encrypted: a machine reached through its app gets a TLS relay, Studio points at its own loopback, and its app is told the port to carry; one with no app is refused', async () => {
  const w = await lanWorld();
  const clear = await w.call('rojo_connect', { target_studio_id: 'other:one', project: 'Hollow Game' });
  assert.equal(clear.isError, true);
  assert.match(clear.text, /only encrypted, through the gateway app on a machine paired by code, and 'other' has none\. .*\(fixed in code: rojo\.ROJO_LINKS_LAN_ENCRYPTED\)$/);
  assert.deepEqual(w.relays.made, [], 'never sent in the clear: no relay was opened for it');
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

test('the manager port rides along for the plugin\'s project list, once per machine', async () => {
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

// ------------------------------------------------------------ the LAN, end to end

/** A stand-in Rojo on a free loopback port: answers HTTP, echoes a WebSocket's bytes, and records what reached it. */
async function fakeRojo(t) {
  const hits = [];
  const upgrades = [];
  const server = http.createServer((req, res) => {
    hits.push({ method: req.method, url: req.url, headers: req.headers });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ projectName: 'Hollow Game', serverVersion: '7.7.0' }));
  });
  const open = new Set();
  server.on('upgrade', (req, socket) => {
    upgrades.push({ url: req.url, headers: req.headers });
    open.add(socket);
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.on('data', (d) => socket.write(d));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  // An upgraded socket no longer belongs to the server: it is ended here, or close() would wait for it.
  t.after(() => { for (const s of open) s.destroy(); server.closeAllConnections(); return new Promise((r) => server.close(r)); });
  return { port: server.address().port, hits, upgrades };
}

/** Studio's plain HTTP request to its own machine. @param {number} port @param {string|null} secret @param {string} [path] */
function get(port, secret, path = '/api/rojo') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, agent: false, headers: secret ? { [ROJO_PLUGIN_SECRET_HEADER]: secret } : {} }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** A WebSocket upgrade; on success sends `hello` and resolves with the echo. @param {number} port @param {string|null} secret @param {string} [path] */
function socket(port, secret, path = '/api/socket/0') {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path, agent: false,
      headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', ...(secret ? { [ROJO_PLUGIN_SECRET_HEADER]: secret } : {}) },
    });
    req.on('upgrade', (res, s) => {
      s.once('data', (d) => { s.destroy(); resolve({ status: res.statusCode, echo: String(d) }); });
      s.write('hello');
    });
    req.on('response', (res) => { res.resume(); resolve({ status: res.statusCode, echo: null }); });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Hollow Game on the hub, synced over the LAN into a Studio on 'imac', a machine paired by code. The relay really
 * listens (TLS, on loopback, port 0) in front of the fake Rojo; the device link is a stand-in that hands the hub's
 * rojo.forwards straight to a real forwarder (on loopback, port 0) holding the given pin (default the hub's).
 */
async function relayWorld(t, { pin = null } = {}) {
  const rojo = await fakeRojo(t);
  const cert = makeSelfSignedCert();
  /** @type {import('../src/features/rojo/relay.js').Relay[]} */
  const made = [];
  const relayPort = () => made.at(-1)?.address()?.port;
  // The app: its LAN address (LAN_IP) is mapped to the loopback relay, as a LAN would route it.
  const tlsCalls = [];
  const forwards = createRojoForwards({
    pin: () => pin ?? cert.pin, localPort: () => 0,
    connect: (o) => { tlsCalls.push({ host: o.host, port: o.port }); return tls.connect({ ...o, host: '127.0.0.1', port: relayPort() }); },
  });
  t.after(() => forwards.close());
  const sent = [];
  const devices = { call: async (machine, method, params) => { sent.push({ machine, method, params }); return forwards.set(params.forwards); }, describe: () => ({ connected: true, connectedAt: 'once' }) };
  const w = await createRojoWorld({
    machines: [{ id: 'win' }, { id: 'imac', device: true }],
    values: { global: { 'rojo.links.allowed': ['thisPC', 'lan'] }, machines: { imac: { 'rojo.maySync': 'yes' } } },
    gatewayWindows: ['imac:one'], addresses: { tailscale: null, lan: LAN_IP },
    // Where it listens and what it forwards to are moved to loopback test ports; who it lets in, and TLS, are the real ones.
    deps: {
      devices, hubCert: { ensure: async () => cert, pin: () => cert.pin },
      relay: (o) => { const r = createRelay({ ...o, address: '127.0.0.1', port: 0, targetPort: rojo.port }); made.push(r); return r; },
    },
  });
  t.after(() => w.feature.stop());
  w.studios.add('imac:one', { name: 'Hollow Game', placeId: 555 }).add('win:copy', { name: 'Hollow Game copy', placeId: 555, testCopy: true });
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [555] }) }).project;
  const secrets = { imac: await w.feature.pluginSecrets.issue('imac'), win: await w.feature.pluginSecrets.issue('win') };
  assert.equal((await w.call('rojo_project', { action: 'start', project: 'Hollow Game' })).isError, false);
  const r = await w.call('rojo_connect', { target_studio_id: 'imac:one', project: 'Hollow Game' });
  const relay = made.at(-1);
  return { ...w, rojo, harbor, secrets, relay, connect: r, cert, forwards, sent, tlsCalls, relayPort: relay?.address()?.port, local: forwards.list()[0]?.listening };
}

test('LAN: Studio\'s plain HTTP on its own machine reaches Rojo through the forwarder and the TLS relay; secrets checked inside TLS', async (t) => {
  const w = await relayWorld(t);
  assert.equal(w.connect.isError, false, w.connect.text);
  assert.equal(w.relay.state(), 'listening');
  assert.equal(w.relay.secure(), true);
  assert.equal(w.feature.api.list()[0].host, 'localhost', 'Studio is pointed at its own machine');
  assert.deepEqual(w.procs.spawned.map((p) => p.args.slice(2, 4)), [['--address', '127.0.0.1']], 'Rojo itself stays on loopback');
  assert.deepEqual(w.sent.map((s) => s.params.forwards), [[{ port: w.harbor.port, host: LAN_IP, relayPort: w.harbor.port }]]);
  assert.equal(w.forwards.list()[0].error, undefined, 'the app checked the relay\'s certificate before Studio was told to connect');
  assert.ok(w.tlsCalls.every((c) => c.host === LAN_IP && c.port === w.harbor.port), 'the app dials the hub\'s LAN address at the project\'s port');

  const none = await get(w.local, null);
  assert.equal(none.status, 401);
  assert.doesNotMatch(none.text, /Hollow Game/);
  assert.equal((await get(w.local, 'ab'.repeat(32))).status, 401);
  const other = await get(w.local, w.secrets.win);
  assert.equal(other.status, 403);
  assert.match(other.text, /'win' does not hold this project's sync \('imac' does\)/);
  assert.equal(w.rojo.hits.length, 0, 'Rojo saw none of them');

  const ok = await get(w.local, w.secrets.imac, '/api/read/1,2');
  assert.equal(ok.status, 200);
  assert.match(ok.text, /"projectName":"Hollow Game"/);
  assert.deepEqual(w.rojo.hits.map((h) => [h.method, h.url]), [['GET', '/api/read/1,2']]);
  assert.equal(w.rojo.hits[0].headers[ROJO_PLUGIN_SECRET_HEADER], undefined, 'the secret stays with the relay');

  const refused = w.decisions().filter((d) => d.constant === 'rojo.ROJO_LINKS_RELAY_KNOWN_MACHINES_ONLY');
  assert.deepEqual(refused.map((d) => d.detail.status).sort(), [401, 403], 'one Decision per kind of refusal, not per request');
  assert.ok(refused.every((d) => d.action === 'refuse' && d.detail.link === 'lan'));

  // The WebSocket: only for the holder too, byte for byte, and a secret in a URL counts for nothing (Studio logs URLs).
  assert.deepEqual(await socket(w.local, w.secrets.win), { status: 403, echo: null });
  const inUrl = `?rag_plugin_secret=${w.secrets.imac}`;
  assert.deepEqual(await socket(w.local, null, `/api/socket/0${inUrl}`), { status: 401, echo: null });
  assert.equal((await get(w.local, null, `/api/rojo${inUrl}`)).status, 401);
  assert.doesNotMatch(JSON.stringify(w.activity.list()), new RegExp(w.secrets.imac));
  assert.equal(w.rojo.upgrades.length, 0);
  assert.deepEqual(await socket(w.local, w.secrets.imac), { status: 101, echo: 'hello' });
  assert.equal(w.rojo.upgrades[0].headers[ROJO_PLUGIN_SECRET_HEADER], undefined);

  // A machine no longer in the gateway is let in no more.
  w.router.backends.delete('imac');
  assert.equal((await get(w.local, w.secrets.imac)).status, 401);
});

test('LAN: an app holding another pin refuses the hub\'s relay: the connect fails with why and nothing reaches Rojo', async (t) => {
  const w = await relayWorld(t, { pin: makeSelfSignedCert().pin });
  assert.equal(w.connect.isError, true);
  assert.match(w.connect.value.error, /^The gateway could not carry Hollow Game to 'imac' over the LAN, encrypted: port \d+: the hub at 192\.168\.1\.20:\d+ showed a certificate that is not the one this machine was paired with; pair this machine again\.$/);
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null);
  assert.equal(w.studios.scripts.length, 0, 'Studio was never pointed at it');
  assert.equal(w.rojo.hits.length + w.rojo.upgrades.length, 0);
  // The lease went, so the app is told to carry nothing.
  await waitFor(() => w.sent.at(-1).params.forwards.length === 0);
  assert.deepEqual(w.forwards.list(), []);
});

test('a LAN relay with no certificate does not start: the LAN is never served unencrypted', async () => {
  const r = createRelay({ address: '127.0.0.1', port: 0, targetPort: 1, check: async () => ({ ok: true }), tls: async () => null });
  const out = await r.start();
  assert.match(out.error, /never served unencrypted/);
  assert.equal(r.state(), 'failed');
  assert.equal(r.address(), null, 'nothing listens');
});

/** A relay that lets everyone in, before a stand-in Rojo. @param {import('node:test').TestContext} t @param {http.RequestListener} rojo @param {object} [o] */
async function openRelay(t, rojo, o = {}) {
  const server = http.createServer(rojo);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const relay = createRelay({ address: '127.0.0.1', port: 0, targetPort: server.address().port, check: async () => ({ ok: true }), ...o });
  assert.deepEqual(await relay.start(), {});
  t.after(async () => { await relay.close(); server.closeAllConnections(); await new Promise((r) => server.close(r)); });
  return relay.address().port;
}

/** One request and its answer as it came over the wire. @param {number} port @param {Record<string, string>} headers @param {string} [path] */
const raw = (port, headers, path = '/api/read/1') => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path, agent: false, headers }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }));
    res.on('error', reject);
  }).on('error', reject);
});

test('a large answer crosses compressed for a client that takes it, and is the same answer', async (t) => {
  const tree = Buffer.from(Array.from({ length: 40_000 }, (_, i) => `part ${i % 977} of the yard; `).join(''));
  const port = await openRelay(t, (req, res) => { const body = req.url === '/api/rojo' ? Buffer.from('small') : tree; res.writeHead(200, { 'content-type': 'application/msgpack', 'content-length': body.length }); res.end(body); });

  const studio = { 'accept-encoding': 'deflate, gzip, zstd' };
  const zstd = await raw(port, studio);
  assert.equal(zstd.headers['content-encoding'], 'zstd');
  assert.equal(zstd.headers['content-length'], undefined, "the plain answer's length is not claimed for it");
  assert.ok(zstd.body.length < tree.length / 3);
  assert.ok(zlib.zstdDecompressSync(zstd.body).equals(tree));

  const gzip = await raw(port, { 'accept-encoding': 'gzip, zstd;q=0' });
  assert.equal(gzip.headers['content-encoding'], 'gzip');
  assert.ok(zlib.gunzipSync(gzip.body).equals(tree));

  for (const [headers, path, body] of [[{}, '/api/read/1', tree], [studio, '/api/rojo', Buffer.from('small')]]) {
    const plain = await raw(port, headers, path);
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.equal(plain.headers['content-length'], String(body.length));
    assert.ok(plain.body.equals(body));
  }
});

test('a transfer goes on for as long as the client takes some of it, and one that stands still is ended', async (t) => {
  const stallMs = 800;
  const said = [];
  const big = Buffer.alloc(48 * 1024 * 1024, 7);
  const port = await openRelay(t, (req, res) => {
    res.writeHead(200);
    if (req.url !== '/stuck') res.end(big); else res.write(big.subarray(0, 1000));
  }, { stallMs, log: (line) => said.push(line) });

  // Takes a little at a time: in all over twice the limit, but never nothing for that long.
  const slow = await new Promise((resolve, reject) => {
    const began = performance.now();
    let got = 0;
    http.get({ host: '127.0.0.1', port, path: '/slow', agent: false }, (res) => {
      let rest = big.length / 12;
      res.on('data', (c) => { got += c.length; if (got < rest) return; rest += big.length / 12; res.pause(); setTimeout(() => res.resume(), stallMs / 4); });
      res.on('end', () => resolve({ got, ms: performance.now() - began }));
      res.on('error', reject);
    }).on('error', reject);
  });
  assert.equal(slow.got, big.length);
  assert.ok(slow.ms > stallMs * 2, `${slow.ms} ms`);
  assert.deepEqual(said, []);

  await assert.rejects(raw(port, {}, '/stuck'), 'Rojo stops in the middle: the client hears of it instead of waiting for the rest');
  assert.equal(said.length, 1);

  // Stops reading. What the relay could still put into buffers on this PC does not count as moving.
  const reader = net.connect(port, '127.0.0.1');
  t.after(() => reader.destroy());
  reader.on('error', () => {});
  reader.write('GET /full HTTP/1.1\r\nhost: x\r\n\r\n');
  await new Promise((resolve) => { reader.once('data', () => { reader.pause(); resolve(undefined); }); });
  const by = performance.now() + stallMs * 10;
  while (said.length < 2 && performance.now() < by) await new Promise((r) => { setTimeout(r, 50); });
  assert.match(String(said[1]), /nothing of it moved for/);
});
