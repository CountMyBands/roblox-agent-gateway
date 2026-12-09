// Rojo across machines (src/features/rojo/links.js, tunnel.js) and Rojo
// leases kept across a gateway restart (src/features/rojo/index.js). A project
// on the hub syncs into a Studio on the Mac over an SSH tunnel (or Tailscale
// or LAN when allowed); the tunnel comes and goes with the leases that need
// it. ssh, Rojo, the plugin and Studio are fakes (src/features/rojo/fakes.js):
// nothing real is started or reached.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRojoWorld, FakePluginStudios, FakeSsh } from '../src/features/rojo/fakes.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { chooseLink } from '../src/core/rojoAccess.js';
import { RojoLeases } from '../src/core/rojoLease.js';
import { tunnelArgs } from '../src/features/rojo/tunnel.js';
import { macPluginInstallScript, hubAddresses, pluginsFolder } from '../src/features/rojo/adapters.js';
import {
  ROJO_CONNECT_RELEASE_AFTER_GONE_MS, ROJO_LEASES_FILE, ROJO_LEASES_SCHEMA_VERSION, ROJO_LINKS_PREFERENCE, ROJO_MANAGER_PORT,
  ROJO_GATEWAY_PLUGIN_FILE_NAME, ROJO_GATEWAY_PLUGIN_VERSION, ROJO_TUNNEL_RETRY_MIN_MS, ROJO_TUNNEL_UP_WAIT_MS,
} from '../src/constants/rojo.js';
import { STUDIO_HOST_RESULT_MARK } from '../src/constants/launches.js';
import { makeSelfSignedCert } from '../src/tls/hubCert.js';

const MAC_SYNCS = { 'rojo.maySync': 'yes' };
const TAILNET_IP = '100.101.102.103';
const LAN_IP = '192.168.1.20';

/** A world with Hollow Game and Sim on the hub, a test copy on win and two Studios on the Mac ('agent', reached over SSH). */
async function world({ links = ['thisPC', 'sshTunnel'], ...o } = {}) {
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

const forwardOf = (/** @type {number} */ port, remote = port) => `127.0.0.1:${remote}:127.0.0.1:${port}`;
/**
 * The ssh -R forward of a project on that machine: its port there reaches the project's secret check on this PC's
 * loopback (ROJO_TUNNEL_SECRET_CHECK), never Rojo itself. @param {*} links @param {{id: string, port: number}} p
 */
const guarded = (links, p) => {
  const g = links.guards().find((/** @type {*} */ x) => x.project === p.id);
  return g ? forwardOf(g.port, p.port) : `no secret check for ${p.id}`;
};

test('an SSH tunnel carries a hub project to a Mac Studio: made on connect, reused, removed with the last lease', async () => {
  const w = await world();
  const r = await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.value.connected, true);
  // One ssh -N -R for the project's port, over the Mac's own ssh arguments minus its remote command.
  assert.deepEqual(w.ssh.live(), [guarded(w.feature.links, w.harbor)]);
  assert.deepEqual(w.ssh.runs[0].args, ['-v', '-N', '-o', 'ExitOnForwardFailure=yes', '-R', guarded(w.feature.links, w.harbor), '-T', 'alex@agent']);
  assert.equal(w.ssh.runs[0].command, 'ssh');
  assert.equal(w.feature.leases.holderOf(w.harbor.id).link, 'sshTunnel');
  // The map says how the holder gets it, and that the tunnel is up.
  const entry = w.feature.api.map().find((e) => e.project === w.harbor.id);
  assert.equal(entry.link, 'sshTunnel');
  assert.deepEqual({ link: entry.syncing.link, tunnel: entry.syncing.tunnel }, { link: 'sshTunnel', tunnel: { state: 'up' } });
  assert.equal(w.feature.api.map().find((e) => e.project === w.sim.id).link, 'thisPC', 'an idle project shows thisPC');
  assert.ok(w.activity.list().some((e) => e.kind === 'event' && /connected to Hollow Game \(port \d+, over sshTunnel\)/.test(e.message)));

  // Connecting again reuses the tunnel: no second ssh.
  assert.equal((await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: w.harbor.id })).isError, false);
  assert.equal(w.ssh.runs.length, 1);

  // A second project to the other Mac window gets its own port's tunnel; the first stays.
  assert.equal((await w.call('rojo_connect', { target_studio_id: 'agent:mac2', project: 'Sim' })).isError, false);
  assert.deepEqual(w.ssh.live().sort(), [guarded(w.feature.links, w.harbor), guarded(w.feature.links, w.sim)].sort());

  // Releasing a lease removes its tunnel; releasing the last removes them all.
  await w.call('rojo_connect', { target_studio_id: 'agent:mac2', action: 'disconnect' });
  assert.deepEqual(w.ssh.live(), [guarded(w.feature.links, w.harbor)]);
  assert.equal(w.ssh.runs.find((x) => w.ssh.forward(x).startsWith(`127.0.0.1:${w.sim.port}:`)).killed, true);
  await w.call('rojo_connect', { target_studio_id: 'agent:mac', action: 'disconnect' });
  assert.deepEqual(w.ssh.live(), []);
  assert.ok(w.activity.list().some((e) => e.kind === 'event' && /Rojo tunnel for Hollow Game's port \d+ to 'agent' stopped: no sync there needs it/.test(e.message)));
});

test('a takeover back to the hub, or a window gone past its grace, takes the tunnel down too', async () => {
  const w = await world();
  await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  assert.deepEqual(w.ssh.live(), [guarded(w.feature.links, w.harbor)]);
  const moved = await w.call('rojo_connect', { target_studio_id: 'win:copy', project: 'Hollow Game', takeover: true });
  assert.equal(moved.isError, false, moved.text);
  assert.equal(w.feature.leases.holderOf(w.harbor.id).link, 'thisPC');
  assert.deepEqual(w.ssh.live(), []);

  await w.call('rojo_connect', { target_studio_id: 'agent:mac2', project: 'Sim' });
  assert.deepEqual(w.ssh.live(), [guarded(w.feature.links, w.sim)]);
  w.feature.onStudioGone('agent:mac2');
  w.clock.advance(ROJO_CONNECT_RELEASE_AFTER_GONE_MS);
  w.feature.onStudioGone('agent:mac2');
  assert.equal(w.feature.leases.holderOf(w.sim.id), null);
  assert.deepEqual(w.ssh.live(), []);
});

test('a dropped tunnel is retried on its own with a doubling gap, as a Decision; the lease stays', async () => {
  const w = await world();
  await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    w.ssh.drop(w.ssh.runs[0]);
    assert.deepEqual(w.ssh.live(), []);
    const retry = w.decisions().find((d) => d.constant === 'rojo.ROJO_TUNNEL_RETRY_MIN_MS');
    assert.equal(retry.action, 'retry');
    assert.equal(retry.machine, 'agent');
    assert.match(retry.summary, /Retrying the Rojo tunnel for Hollow Game's port \d+ to 'agent' in 2 s \(ssh exited with code 255\)/);
    assert.equal(w.feature.api.map().find((e) => e.project === w.harbor.id).syncing.tunnel.state, 'down');
    mock.timers.tick(ROJO_TUNNEL_RETRY_MIN_MS);
    assert.equal(w.ssh.runs.length, 2);
    await new Promise((r) => queueMicrotask(r)); // the fake ssh says it is up
    assert.deepEqual(w.ssh.live(), [guarded(w.feature.links, w.harbor)]);
    assert.equal(w.feature.api.map().find((e) => e.project === w.harbor.id).syncing.tunnel.state, 'up');
    // A second drop waits twice as long.
    w.ssh.drop(w.ssh.runs[1]);
    mock.timers.tick(ROJO_TUNNEL_RETRY_MIN_MS);
    assert.equal(w.ssh.runs.length, 2);
    mock.timers.tick(ROJO_TUNNEL_RETRY_MIN_MS);
    assert.equal(w.ssh.runs.length, 3);
    assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'agent:mac', 'a dropped tunnel never frees the lease');
  } finally {
    w.feature.links.stop();
    mock.timers.reset();
  }
});

test('a tunnel that never comes up fails the connect with why, and frees the lease', async () => {
  const w = await world({ ssh: new FakeSsh({ autoUp: false }) });
  const r = await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  assert.equal(r.isError, true);
  assert.match(r.value.error, new RegExp(`^The SSH tunnel to 'agent' is not up after ${ROJO_TUNNEL_UP_WAIT_MS / 1000} s \\(Hollow Game's port \\d+: ssh has not said it is up\\)`));
  assert.equal(w.studios.scripts.length, 0, 'the plugin is not told to connect to a port that is not there');
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null);
  assert.deepEqual(w.ssh.live(), [], 'nothing needs the tunnel any more');
});

test('G6: the window\'s own "not connected" report while the tunnel is still coming up keeps the lease and the tunnel', async () => {
  let release = () => {};
  const gate = new Promise((r) => { release = r; });
  let entered = () => {};
  const inPrepare = new Promise((r) => { entered = r; });
  let w = null;
  // prepare() waits for the tunnel in sleeps; the first one holds until the test lets it go.
  w = await world({ ssh: new FakeSsh({ autoUp: false }), deps: { sleep: async (ms) => { entered(); await gate; w.clock.advance(ms); } } });
  const pending = w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  await inPrepare;
  assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'agent:mac', 'the lease is taken first');
  // The Mac window's plugin reports every few seconds: nothing synced yet.
  const r = w.feature.api.plugin.report({ machine: 'agent', studioId: 'agent:mac', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, connected: null });
  assert.equal(r.action, 'keep');
  assert.equal(w.feature.leases.holderOf(w.harbor.id)?.studioId, 'agent:mac', 'the report frees nothing while the sync is set up');
  assert.deepEqual(w.ssh.live(), [guarded(w.feature.links, w.harbor)], 'and the tunnel prepare() waits for stays');
  w.ssh.up(w.ssh.runs[0]);
  release();
  const out = await pending;
  assert.equal(out.isError, false, out.text);
  assert.equal(w.ssh.runs.length, 1, 'no cold restart of the tunnel');

  // The same for the panel's Sync (pluginApi.connect).
  await w.call('rojo_connect', { target_studio_id: 'agent:mac', action: 'disconnect' });
  let entered2 = () => {};
  const inPrepare2 = new Promise((r) => { entered2 = r; });
  let release2 = () => {};
  const gate2 = new Promise((r) => { release2 = r; });
  const w2 = await world({ ssh: new FakeSsh({ autoUp: false }), deps: { sleep: async (ms) => { entered2(); await gate2; w2.clock.advance(ms); } } });
  const body = { machine: 'agent', studioId: 'agent:mac', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION };
  const panel = w2.feature.api.plugin.connect({ ...body, project: w2.harbor.id });
  await inPrepare2;
  w2.feature.api.plugin.report({ ...body, connected: null });
  assert.equal(w2.feature.leases.holderOf(w2.harbor.id)?.studioId, 'agent:mac');
  w2.ssh.up(w2.ssh.runs[0]);
  release2();
  assert.equal((await panel).ok, true);
});

test('a link rojo.links.allowed does not allow is refused naming the rule; an allowed one that cannot reach names why', async () => {
  const off = await world({ links: ['thisPC'] });
  const r = await off.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  assert.equal(r.isError, true);
  assert.match(r.text, /Rojo project 'Hollow Game' is hosted on 'win', and a Studio on 'agent' can reach it only through a link that is turned on \(allowed: thisPC\)\. .*\(rule: Ways a project may reach another machine\)$/);
  assert.equal(off.decisions().find((d) => d.action === 'refuse').rule, 'rojo.links.allowed');
  assert.equal(off.ssh.runs.length, 0);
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
  assert.equal(w.ssh.runs.length, 0, 'tailscale needs no project tunnel (and this world has no plugin API to forward)');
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
 * Hollow Game on the hub and 'imac', a machine paired by code whose app answers rojo.forwards (a fake device link),
 * plus the Mac reached over SSH; LAN allowed. The hub's certificate is a real one, made here.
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
    machines: [{ id: 'win' }, { id: 'agent', remote: true }, { id: 'imac', device: true }],
    values: { global: { 'rojo.links.allowed': links }, machines: { agent: MAC_SYNCS, imac: MAC_SYNCS } },
    gatewayWindows: ['agent:mac', 'imac:one'], addresses: { tailscale: null, lan: LAN_IP },
    deps: { devices, hubCert: { ensure: async () => cert, pin: () => cert.pin } },
  });
  w.studios.add('win:copy', { name: 'Hollow Game copy', placeId: 555, testCopy: true }).add('agent:mac', { name: 'Hollow Game', placeId: 555 }).add('imac:one', { name: 'Hollow Game', placeId: 555 });
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [555] }) }).project;
  return { ...w, harbor, calls, state, cert };
}

test('LAN, encrypted: a machine paired by code gets a TLS relay, Studio points at its own loopback, and its app is told the port to carry', async () => {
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
  assert.equal((await check(await w.feature.pluginSecrets.issue('agent'))).status, 403);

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

test('LAN to a machine reached over SSH is refused naming ROJO_LINKS_LAN_ENCRYPTED, never sent in the clear; with the SSH tunnel allowed it uses that', async () => {
  const w = await lanWorld();
  const r = await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  assert.equal(r.isError, true);
  assert.match(r.text, /reaches 'agent' over the LAN only encrypted, through the gateway app on a machine paired by code; 'agent' is reached over SSH, so it syncs over its SSH tunnel\. .*\(fixed in code: rojo\.ROJO_LINKS_LAN_ENCRYPTED\)$/);
  const d = w.decisions().find((x) => x.constant === 'rojo.ROJO_LINKS_LAN_ENCRYPTED');
  assert.equal(d.action, 'refuse');
  assert.match(d.summary, /'agent' is reached over SSH, whose tunnel is the encrypted way there/);
  assert.deepEqual(w.relays.made, [], 'no relay was opened for it');
  const picker = w.feature.api.windows(w.harbor.id).windows.find((x) => x.target_studio_id === 'agent:mac');
  assert.deepEqual({ allowed: picker.allowed, reason: picker.reason }, { allowed: false, reason: 'rojo.ROJO_LINKS_LAN_ENCRYPTED' });

  const both = await lanWorld({ links: ['thisPC', 'sshTunnel', 'lan'] });
  const ok = await both.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  assert.equal(ok.isError, false, ok.text);
  assert.equal(both.feature.leases.holderOf(both.harbor.id).link, 'sshTunnel');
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

test('the SSH tunnel wins when both it and Tailscale are allowed; the rule says LAN and Tailscale go through the relay', () => {
  const r = createRegistry();
  r.useValues({ global: { 'rojo.links.allowed': ['thisPC', 'lan', 'tailscale', 'sshTunnel'] } });
  const reach = { ssh: true, tailscale: TAILNET_IP, lan: LAN_IP };
  const pick = (o) => chooseLink({ rules: r, host: 'win', machine: 'agent', project: 'p', order: ROJO_LINKS_PREFERENCE, reach: { ...reach, ...o } });
  assert.deepEqual(pick({}), { link: 'sshTunnel' });
  assert.deepEqual(pick({ ssh: false }), { link: 'tailscale', address: TAILNET_IP });
  assert.deepEqual(pick({ ssh: false, tailscale: null }), { link: 'lan', address: LAN_IP });
  assert.equal(pick({ ssh: false, tailscale: null, lan: null }).refusal.constant, 'rojo.ROJO_LINKS_PREFERENCE');
  assert.deepEqual(chooseLink({ rules: r, host: 'win', machine: 'win', project: 'p', order: ROJO_LINKS_PREFERENCE, reach }), { link: 'thisPC' });
  assert.deepEqual(createRegistry().get('rojo.links.allowed'), ['thisPC', 'sshTunnel'], 'the SSH tunnel is on by default (Alex, 2026-12-04)');
  assert.match(createRegistry().def('rojo.links.allowed').why, /tailscale and lan offer it .* through the gateway's relay, which lets in only the machine in your gateway that holds the sync/);
  assert.match(createRegistry().def('rojo.links.allowed').why, /on the LAN the gateway app on a machine paired by code carries it encrypted/);
  assert.doesNotMatch(createRegistry().def('rojo.links.allowed').why, /not encrypted/);
  assert.doesNotMatch(createRegistry().def('rojo.links.allowed').why, /can then read your source/);
});

test('the manager port rides along for the plugin\'s project list, once per machine', async () => {
  const { createLinks } = await import('../src/features/rojo/links.js');
  const w = await world();
  const ssh = new FakeSsh();
  const links = createLinks({
    rules: w.rules, activity: w.activity, router: w.router, projects: w.feature.servers, now: w.clock.now, sleep: async () => {},
    managerPort: 5871, spawn: ssh.spawn, addresses: () => ({ tailscale: null, lan: null }),
  });
  const leases = new RojoLeases({ rules: w.rules });
  leases.acquire(w.harbor.id, { id: 'agent:mac', machine: 'agent' }, { link: 'sshTunnel', now: w.clock.now() });
  leases.acquire(w.sim.id, { id: 'agent:mac2', machine: 'agent' }, { link: 'sshTunnel', now: w.clock.now() });
  await links.reconcile(leases.list());
  assert.deepEqual(ssh.live().sort(), [guarded(links, w.harbor), guarded(links, w.sim), forwardOf(5871, ROJO_MANAGER_PORT)].sort());
  leases.release(w.harbor.id, 'agent:mac');
  await links.reconcile(leases.list());
  assert.deepEqual(ssh.live().sort(), [guarded(links, w.sim), forwardOf(5871, ROJO_MANAGER_PORT)].sort());
  assert.deepEqual(links.guards().map((g) => g.project), [w.sim.id], "the released project's secret check closed");
  leases.release(w.sim.id, 'agent:mac2');
  await links.reconcile(leases.list());
  // The gateway's own plugin keeps the list reachable on a machine whose Studios may sync.
  assert.deepEqual(ssh.live(), [forwardOf(5871, ROJO_MANAGER_PORT)]);
  // A machine whose Studios sync only what is picked on the dashboard keeps it too: its panel lists the
  // projects and says so, and a window picked there reports its sync (QA 2026-12-06: "Can't reach the gateway" forever).
  w.rules.useValues({ machines: { agent: { 'rojo.maySync': 'dashboard' } } });
  await links.reconcile(leases.list());
  assert.deepEqual(ssh.live(), [forwardOf(5871, ROJO_MANAGER_PORT)], 'kept where syncs are picked on the dashboard');
  w.rules.useValues({ machines: { agent: { 'rojo.maySync': 'no' } } });
  await links.reconcile(leases.list());
  assert.deepEqual(ssh.live(), [], 'none once its Studios may not sync');
  assert.deepEqual(tunnelArgs(['-T', 'u@h', 'StudioMCP'], { port: 5871, remotePort: ROJO_MANAGER_PORT }), ['-v', '-N', '-o', 'ExitOnForwardFailure=yes', '-R', forwardOf(5871, ROJO_MANAGER_PORT), '-T', 'u@h']);
  links.stop();
});

/**
 * A fake device link for 'imac' (paired by code): canTunnel says whether its app offers tunnels; each tunnel() is
 * recorded, says it is up once started, and can be stopped (machines/linkTunnel.js is the real one).
 */
function appTunnels({ offers = true } = {}) {
  const made = [];
  return {
    made,
    live: () => made.filter((t) => t.started && !t.stopped).map((t) => `${t.direction} ${t.remotePort}->${t.port}`).sort(),
    call: async (_machine, _method, params) => ({ forwards: (params?.forwards ?? []).map((f) => ({ ...f, listening: f.port })) }),
    describe: () => ({ connected: true, connectedAt: '2026-12-09T10:00:00.000Z' }),
    canTunnel: (machine) => offers && machine === 'imac',
    tunnel: (machine, o) => {
      const t = {
        machine, ...o, started: false, stopped: false,
        start() { t.started = true; }, stop() { t.stopped = true; },
        state: () => (t.stopped ? 'stopped' : t.started ? 'up' : 'down'), error: () => null, attempts: () => (t.started ? 1 : 0),
        summary: () => ({ state: t.state(), port: o.port, remotePort: o.remotePort, direction: o.direction, via: 'app' }),
      };
      made.push(t);
      return t;
    },
  };
}

/** Hollow Game on the hub, and 'imac' paired by code with the app tunnels fake; the SSH tunnel link allowed (the default). */
async function appWorld({ offers = true, links = ['thisPC', 'sshTunnel'] } = {}) {
  const devices = appTunnels({ offers });
  const w = await createRojoWorld({
    machines: [{ id: 'win' }, { id: 'agent', remote: true }, { id: 'imac', device: true }],
    values: { global: { 'rojo.links.allowed': links }, machines: { agent: MAC_SYNCS, imac: MAC_SYNCS } },
    gatewayWindows: ['imac:one'], addresses: { tailscale: null, lan: null }, deps: { devices },
  });
  w.studios.add('imac:one', { name: 'Hollow Game', placeId: 555 });
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [555] }) }).project;
  return { ...w, harbor, devices };
}

test("a machine paired by code whose app offers tunnels syncs over the tunnel link through its app: the project's port behind the secret check, no ssh", async () => {
  const w = await appWorld();
  const r = await w.call('rojo_connect', { target_studio_id: 'imac:one', project: 'Hollow Game' });
  assert.equal(r.isError, false, r.text);
  assert.equal(w.feature.leases.holderOf(w.harbor.id).link, 'sshTunnel', 'the link keeps its name in rojo.links.allowed');
  const g = w.feature.links.guards().find((x) => x.project === w.harbor.id);
  assert.ok(g?.port, 'the secret check listens');
  // R: the app's loopback at the project's port reaches the secret check on this PC, never Rojo itself.
  assert.deepEqual(w.devices.live(), [`R ${w.harbor.port}->${g.port}`]);
  assert.equal(w.devices.made[0].machine, 'imac');
  assert.equal(w.devices.made[0].retryMinMs, ROJO_TUNNEL_RETRY_MIN_MS);
  assert.equal(w.ssh.runs.length, 0, 'no ssh is started for it');
  assert.equal(w.studios.scripts.at(-1).host, 'localhost', 'Studio there connects to its own loopback');
  assert.deepEqual(w.feature.api.map().find((e) => e.project === w.harbor.id).syncing.tunnel, { state: 'up' });
  assert.ok(w.activity.list().some((e) => e.kind === 'event' && /Rojo tunnel for Hollow Game's port \d+ to 'imac' started \(over its app's link\)/.test(e.message)));
  await w.call('rojo_connect', { target_studio_id: 'imac:one', action: 'disconnect' });
  assert.deepEqual(w.devices.live(), [], 'the tunnel goes with the last lease');
  assert.equal(w.devices.made[0].stopped, true);
});

test("an older app that offers no tunnels gets none: the tunnel link can't reach it and the connect says why", async () => {
  const w = await appWorld({ offers: false });
  const r = await w.call('rojo_connect', { target_studio_id: 'imac:one', project: 'Hollow Game' });
  assert.equal(r.isError, true);
  assert.match(r.text, /sshTunnel: 'imac' is not reached over SSH or through an app that carries tunnels/);
  assert.deepEqual(w.devices.made, []);
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null);
});

test("wanted(): the project's port, the project list's port and nothing for an app without tunnels", async () => {
  const { createLinks } = await import('../src/features/rojo/links.js');
  for (const offers of [true, false]) {
    const w = await appWorld({ offers });
    const links = createLinks({
      rules: w.rules, activity: w.activity, router: w.router, projects: w.feature.servers, now: w.clock.now, sleep: async () => {},
      managerPort: 5871, spawn: w.ssh.spawn, addresses: () => ({ tailscale: null, lan: null }), devices: w.devices,
    });
    const leases = new RojoLeases({ rules: w.rules });
    leases.acquire(w.harbor.id, { id: 'imac:one', machine: 'imac' }, { link: 'sshTunnel', now: w.clock.now() });
    await links.reconcile(leases.list());
    await links.reconcile(leases.list());
    if (offers) {
      const g = links.guards().find((x) => x.project === w.harbor.id);
      assert.deepEqual(w.devices.live(), [`R ${ROJO_MANAGER_PORT}->5871`, `R ${w.harbor.port}->${g.port}`].sort(), 'the plugin there can read its project list too');
      leases.release(w.harbor.id, 'imac:one');
      await links.reconcile(leases.list());
      assert.deepEqual(w.devices.live(), [`R ${ROJO_MANAGER_PORT}->5871`], 'the project list stays while its Studios may sync');
    } else {
      assert.deepEqual(w.devices.made, [], 'none for an app without tunnels');
    }
    // ssh carries only the Mac's own project list (it is reached over SSH), never anything for 'imac'.
    assert.deepEqual(w.ssh.live(), [forwardOf(5871, ROJO_MANAGER_PORT)]);
    assert.equal(w.ssh.runs.length, 1);
    links.stop();
    assert.deepEqual(w.devices.live(), []);
  }
});

// ------------------------------------------------------------ the plugin on the target machine

test('the plugin installs on a Mac over its SSH link through the process runner; a remote machine whose OS is unknown is refused', async () => {
  const runs = [];
  const run = async (command, args, o) => { runs.push({ command, args, input: o.input, timeoutMs: o.timeoutMs }); return { code: 0, stdout: `${STUDIO_HOST_RESULT_MARK}true
`, stderr: '' }; };
  const w = await createRojoWorld({ machines: [{ id: 'win' }, { id: 'agent', remote: true }], deps: { run } });
  const out = await w.feature.api.installPlugin({ machine: 'agent' });
  assert.deepEqual(out, {
    installed: `~/Documents/Roblox/Plugins/${ROJO_GATEWAY_PLUGIN_FILE_NAME}`,
    machine: 'agent',
  });
  assert.equal(runs.length, 1, 'one file, one command');
  assert.equal(runs[0].command, 'ssh');
  assert.deepEqual(runs[0].args.slice(0, 2), ['-T', 'alex@agent']);
  assert.equal(runs[0].args[2], macPluginInstallScript(ROJO_GATEWAY_PLUGIN_FILE_NAME));
  assert.match(runs[0].args[2], /^d="\$HOME"\/'Documents\/Roblox\/Plugins' && mkdir -p "\$d" && t="\$\(dirname "\$d"\)"\/'\.RobloxAgentGateway\.rbxmx\.part'\.\$\$ && \{ cat > "\$t" && mv -f "\$t" "\$d"\/'RobloxAgentGateway\.rbxmx' \|\| \{ rm -f "\$t"; false; \}; \} && rm -f "\$d"\/'RobloxAgentGateway\.rbxmx\.part'/,
    'staged beside the plugins folder, never inside it, removed if the write fails; an old .part inside is removed');
  assert.match(runs[0].args[2], /'RobloxAgentGateway\.rbxmx\.part' && echo /, 'nothing else is removed');
  assert.doesNotMatch(runs[0].args[2], /RojoMultiplex|AgentGatewayRojo/, 'old-named plugins are left alone (the user, 2026-12-08)');
  const sent = String(runs[0].input);
  assert.match(sent, /^<roblox version="4">/, 'the bytes go on stdin, never on the command line');
  assert.match(sent, new RegExp(`PORT = ${ROJO_MANAGER_PORT},\n\tMACHINE = "agent",\n\tSECRET = "[0-9a-f]{64}",`), 'it finds the gateway at the forwarded plugin port, knows its machine and has its own secret');
  assert.doesNotMatch(runs[0].args.join(' '), /SECRET|[0-9a-f]{64}/, 'the secret never reaches the command line');
  // This PC still installs locally.
  assert.equal((await w.feature.api.installPlugin()).installed, path.join(w.dataDir, 'plugins', ROJO_GATEWAY_PLUGIN_FILE_NAME));
  assert.match((await w.feature.api.installPlugin({ machine: 'nope' })).error, /Unknown machine 'nope'/);

  const failing = await createRojoWorld({ dataDir: w.dataDir, deps: { run: async () => ({ code: 255, stdout: '', stderr: 'ssh: connect to host agent port 22: Connection refused' }) } });
  assert.match((await failing.feature.api.installPlugin({ machine: 'agent' })).error, /failed: ssh: connect to host agent port 22: Connection refused/);
  const norun = await createRojoWorld({ dataDir: w.dataDir });
  assert.match((await norun.feature.api.installPlugin({ machine: 'agent' })).error, /no process runner/);
  // Windows over SSH: test/rojo-install-remote.test.mjs. An OS the gateway can't tell is refused before anything runs.
  const unknownOs = await createRojoWorld({ dataDir: w.dataDir, deps: { run } });
  unknownOs.router.backends.get('agent').machine.transport.args = ['-T', 'alex@agent', 'StudioMCP'];
  assert.match((await unknownOs.feature.api.installPlugin({ machine: 'agent' })).error, /needs its OS \(Mac or Windows\): set the machine's OS in Settings/);
  assert.equal(runs.length, 1);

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
  const w2 = await createRojoWorld({ dataDir: w.dataDir, studios, gatewayWindows: ['agent:mac', 'agent:mac2'], values: { global: { 'rojo.links.allowed': ['thisPC', 'sshTunnel'] }, machines: { agent: MAC_SYNCS } }, ...o });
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
  assert.deepEqual(saved.leases.map((l) => [l.project, l.studioId, l.link, l.label]), [[w.harbor.id, 'win:copy', 'thisPC', 'Hollow Game copy'], [w.sim.id, 'agent:mac2', 'sshTunnel', 'Sim']]);
  w.feature.links.stop(); // the first gateway ends; its ssh goes with it

  const ssh = new FakeSsh();
  const w2 = await restarted(w, { ssh });
  try {
    assert.equal(w2.feature.leases.holderOf(w.harbor.id).studioId, 'win:copy');
    assert.equal(w2.feature.leases.holderOf(w.sim.id).studioId, 'agent:mac2');
    assert.equal(w2.feature.leases.holderOf(w.sim.id).goneAt, null, 'a listed window holds as usual');
    assert.deepEqual(w2.feature.rojoProjectsOf('win:copy'), [w.harbor.id]);
    const kept = w2.decisions().find((d) => d.constant === 'rojo.ROJO_LEASES_KEEP_ACROSS_RESTARTS');
    assert.match(kept.summary, /^Kept 2 Rojo leases from before the restart$/);
    // The SSH tunnel the kept lease needs is back.
    assert.deepEqual(ssh.live(), [guarded(w2.feature.links, w.sim)]);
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
  assert.deepEqual(ssh.live(), [], 'stopping the gateway ends its tunnels');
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
    assert.deepEqual(w2.ssh.live(), [], 'its tunnel goes with it');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.dataDir, ROJO_LEASES_FILE), 'utf8')).leases, [], 'and the file says so');
  } finally {
    await w2.feature.stop();
  }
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

test('RojoLeases.save and restore are pure: no goneAt saved, unknown links read as thisPC', () => {
  const r = createRegistry();
  const a = new RojoLeases({ rules: r });
  a.acquire('harbor', { id: 'agent:m', machine: 'agent', label: 'Hollow' }, { now: 5, by: 'user', link: 'sshTunnel' });
  a.onStudioGone('agent:m', 6);
  assert.deepEqual(a.save(), [{ project: 'harbor', studioId: 'agent:m', machine: 'agent', label: 'Hollow', since: 5, by: 'user', link: 'sshTunnel' }]);
  const b = new RojoLeases({ rules: r });
  const out = b.restore([...a.save(), { project: 'sim', studioId: 'win:x', machine: 'win', since: 1, by: 'agent', link: 'carrier-pigeon' }], { now: 100, isListed: (id) => id === 'win:x' });
  assert.equal(out.restored.length, 2);
  assert.deepEqual({ goneAt: b.holderOf('harbor').goneAt, link: b.holderOf('harbor').link }, { goneAt: 100, link: 'sshTunnel' });
  assert.deepEqual({ goneAt: b.holderOf('sim').goneAt, link: b.holderOf('sim').link }, { goneAt: null, link: 'thisPC' });
  assert.deepEqual(b.restore('not a list', { now: 1, isListed: () => true }), { restored: [], skipped: 0 });
});
