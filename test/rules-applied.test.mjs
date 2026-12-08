// Settings that apply at once (review finding G4, src/core/rulesApplied.js):
// devices.allowLan opens and closes the device port's LAN listener,
// machines.enabled disconnects and reconnects a machine, and a Rojo lease that
// rojo.links.allowed or rojo.maySync now refuses is released with a Decision
// naming the rule. The device port's own error handling (G15 #1) is here too.
// Fakes throughout; the device port and its "LAN" side listen on loopback
// addresses (127.0.0.1 and 127.0.0.2) on free ports.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { createRulesApplier } from '../src/core/rulesApplied.js';
import { createDeviceLink } from '../src/machines/deviceLink.js';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { makeSelfSignedCert } from '../src/tls/hubCert.js';
import { mockMachine, startGateway, waitFor } from './helpers.mjs';

/** A backend-like machine whose enabled reads machines.enabled, recording start and stop. */
function fakeBackend(rules, id, calls) {
  return {
    id, state: 'connected',
    get enabled() { return rules.get('machines.enabled', { machine: id }) !== false; },
    start() { calls.push(`start ${id}`); this.state = 'connecting'; },
    async stop({ disabled = false } = {}) { calls.push(`stop ${id}${disabled ? ' disabled' : ''}`); this.state = disabled ? 'disabled' : 'down'; },
  };
}

test('G4: each settings change puts the immediate rules into effect: LAN listener, machines on and off, Rojo leases, the playtest queue', async () => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const calls = [];
  const backends = [fakeBackend(rules, 'win', calls), fakeBackend(rules, 'agent', calls)];
  const apply = createRulesApplier({
    rules, activity, backends: () => backends,
    devices: { setLan: async (lan) => { calls.push(`lan ${lan}`); } },
    rojo: { revalidateLeases: () => { calls.push('rojo'); return []; } },
    playtests: { rulesChanged: () => { calls.push('playtests'); } },
  });
  await apply();
  assert.deepEqual(calls, ['playtests', 'rojo'], 'nothing flipped: only the re-reads run');

  calls.length = 0;
  rules.useValues({ global: { 'devices.allowLan': false }, machines: { agent: { 'machines.enabled': false } } });
  await apply();
  assert.deepEqual(calls, ['playtests', 'lan false', 'stop agent disabled', 'rojo']);
  assert.ok(activity.list().some((e) => e.kind === 'event' && e.machine === 'agent' && /turned off in Settings/.test(e.message)));

  calls.length = 0;
  await apply();
  assert.deepEqual(calls, ['playtests', 'rojo'], 'the same values again change nothing');

  calls.length = 0;
  rules.useValues({ global: { 'devices.allowLan': true }, machines: {} });
  await apply();
  assert.deepEqual(calls, ['playtests', 'lan true', 'start agent', 'rojo']);

  // One step failing is recorded; the rest still run.
  calls.length = 0;
  const broken = createRulesApplier({ rules, activity, backends: () => backends, rojo: { revalidateLeases: () => { calls.push('rojo'); return []; } }, playtests: { rulesChanged: () => { throw new Error('queue broke'); } } });
  await broken();
  assert.deepEqual(calls, ['rojo']);
  assert.ok(activity.list().some((e) => e.kind === 'event' && /could not apply the settings change to the playtest queue: queue broke/.test(e.message)));
});

test('G4: devices.allowLan opens and closes the device port\'s LAN listener at once; this PC\'s port stays', async () => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  // The LAN takes TLS only (DEVICES_LINK_TLS), so the LAN side opens only with a certificate; a plain request there is answered 403.
  const link = createDeviceLink({ machines: () => new Map(), activity, rules, authorize: async () => null, lanAt: () => '127.0.0.2', hubTls: async () => makeSelfSignedCert() });
  try {
    const at = await link.listen({ port: 0, lan: false });
    assert.equal(at.lan, null);
    const on = await link.setLan(true);
    assert.equal(on.lan, '127.0.0.2');
    assert.equal(on.port, at.port);
    // Whether the port takes a TCP connection there (the LAN side then wants TLS; plain is closed unanswered).
    const reach = (host) => new Promise((resolve) => {
      const s = net.connect({ host, port: at.port }, () => { s.destroy(); resolve('open'); });
      s.on('error', (e) => resolve(e.code));
    });
    assert.equal(await reach('127.0.0.2'), 'open', 'the LAN side answers');
    const off = await link.setLan(false);
    assert.equal(off.lan, null);
    assert.equal(await reach('127.0.0.2'), 'ECONNREFUSED', 'and is closed at once');
    assert.equal(await reach('127.0.0.1'), 'open', "this PC's side stays open");
    assert.ok(activity.list().some((e) => e.kind === 'event' && /device port closed to the LAN on 127\.0\.0\.2/.test(e.message)));
  } finally { await link.close({ quitting: true }); }
});

test('G15: an error on the device port after it listens is logged, never thrown at the process', async (t) => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  // The device port listens with one TCP server per address (TLS and plain HTTP behind it: DEVICES_LINK_TLS).
  /** @type {net.Server[]} */
  const servers = [];
  const real = net.createServer;
  mock.method(net, 'createServer', (...args) => { const s = real(...args); servers.push(s); return s; });
  t.after(() => mock.restoreAll());
  const link = createDeviceLink({ machines: () => new Map(), activity, rules, authorize: async () => null });
  try {
    await link.listen({ port: 0 });
    const server = servers.find((s) => s.listening);
    assert.ok(server);
    assert.ok(server.listenerCount('error') >= 1, 'a handler stays after listening');
    server.emit('error', Object.assign(new Error('accept EMFILE'), { code: 'EMFILE' }));
    assert.ok(activity.list().some((e) => e.kind === 'event' && /device port on 127\.0\.0\.1:\d+: .*EMFILE/.test(e.message)));
  } finally { await link.close({ quitting: true }); }
});

test('G4: a Rojo lease the rules now refuse is released with a Decision naming the rule; its relay or tunnel goes with it', async () => {
  // 'imac' is paired by code: the LAN (encrypted) reaches only such a machine; its app's forwards are a stand-in.
  const cert = makeSelfSignedCert();
  const w = await createRojoWorld({
    values: { global: { 'rojo.links.allowed': ['thisPC', 'sshTunnel', 'lan'] }, machines: { agent: { 'rojo.maySync': 'yes' }, igloo: { 'rojo.maySync': 'yes' }, imac: { 'rojo.maySync': 'yes' } } },
    machines: [{ id: 'win' }, { id: 'agent', remote: true }, { id: 'igloo', remote: true }, { id: 'imac', device: true }],
    gatewayWindows: ['agent:mac', 'igloo:pc', 'imac:one'], addresses: { tailscale: null, lan: '192.168.1.20' },
    deps: {
      devices: { call: async (_m, _method, p) => ({ forwards: p.forwards }), describe: () => ({ connected: true, connectedAt: 'once' }) },
      hubCert: { ensure: async () => cert, pin: () => cert.pin },
    },
  });
  w.studios.add('agent:mac', { name: 'Hollow Game', placeId: 555 }).add('igloo:pc', { name: 'Sim', placeId: 777 }).add('win:copy', { name: 'Hollow copy', testCopy: true })
    .add('imac:one', { name: 'Hollow Game', placeId: 555 });
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game' }) }).project;
  const sim = w.feature.api.add({ projectPath: w.project('sim', { name: 'Sim' }) }).project;
  const copy = w.feature.api.add({ projectPath: w.project('copy', { name: 'Copy' }) }).project;
  assert.equal((await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' })).isError, false);
  assert.equal((await w.call('rojo_connect', { target_studio_id: 'igloo:pc', project: 'Sim' })).isError, false);
  assert.equal((await w.call('rojo_connect', { target_studio_id: 'win:copy', project: 'Copy' })).isError, false);
  assert.equal(w.feature.leases.holderOf(harbor.id).link, 'sshTunnel');
  // Hollow Game moves to the LAN: SSH tunnels turned off, a new connect from the machine paired by code picks LAN.
  w.rules.useValues({ global: { 'rojo.links.allowed': ['thisPC', 'lan'] }, machines: { agent: { 'rojo.maySync': 'yes' }, igloo: { 'rojo.maySync': 'yes' }, imac: { 'rojo.maySync': 'yes' } } });
  assert.deepEqual(w.feature.revalidateLeases().sort(), [harbor.id, sim.id].sort(), 'the SSH-tunnel leases go');
  assert.equal((await w.call('rojo_connect', { target_studio_id: 'imac:one', project: 'Hollow Game' })).isError, false);
  assert.equal(w.feature.leases.holderOf(harbor.id).link, 'lan');
  assert.deepEqual(w.relays.live(), [`192.168.1.20:${harbor.port}`]);
  const first = w.decisions().filter((d) => d.rule === 'rojo.links.allowed' && /after a settings change/.test(d.summary));
  assert.equal(first.length, 2);
  assert.match(first[0].summary, /its link 'sshTunnel' is no longer allowed/);

  // LAN turned off: Hollow Game's LAN lease goes, and its relay closes; the hub's own window keeps its sync.
  w.rules.useValues({ global: { 'rojo.links.allowed': ['thisPC', 'sshTunnel'] }, machines: { agent: { 'rojo.maySync': 'yes' }, imac: { 'rojo.maySync': 'yes' } } });
  assert.deepEqual(w.feature.revalidateLeases(), [harbor.id]);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(w.relays.live(), [], 'the relay closes with the lease');
  assert.equal(w.feature.leases.holderOf(copy.id).studioId, 'win:copy');
  const lan = w.decisions().filter((d) => d.rule === 'rojo.links.allowed' && /'lan' is no longer allowed/.test(d.summary));
  assert.equal(lan.length, 1);
  assert.equal(lan[0].studio, 'imac:one');

  // A machine's Studios may no longer sync: its lease goes, naming rojo.maySync, and its tunnel with it.
  assert.equal((await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' })).isError, false);
  assert.ok(w.ssh.live().length >= 1);
  w.rules.useValues({ global: { 'rojo.links.allowed': ['thisPC', 'sshTunnel'] }, machines: { agent: { 'rojo.maySync': 'no' } } });
  assert.deepEqual(w.feature.revalidateLeases(), [harbor.id]);
  assert.equal(w.decisions().at(-1).rule, 'rojo.maySync');
  assert.deepEqual(w.ssh.live(), [], 'no tunnel left to the Mac');
  // The Mac's plugin, still syncing, is told to disconnect at its next report.
  const r = w.feature.api.plugin.report({ machine: 'agent', studioId: 'agent:mac', pluginVersion: 99, connected: harbor.id });
  assert.equal(r.action, 'disconnect');
  assert.deepEqual(w.feature.revalidateLeases(), [], 'nothing more to release');
  w.feature.links.stop();
});

test('G4: turning a machine off in Settings disconnects it at once; turning it on connects it', async () => {
  const g = await startGateway([mockMachine('win'), mockMachine('agent')]);
  try {
    const off = await g.api('POST', '/settings', { rule: 'machines.enabled', scope: 'machine', target: 'agent', value: false });
    assert.equal(off.status, 200, off.text);
    await waitFor(() => g.gw.backends.get('agent').state === 'disabled', 5000, 'agent to disconnect');
    assert.equal(g.gw.backends.get('win').state, 'connected');
    const on = await g.api('POST', '/settings', { rule: 'machines.enabled', scope: 'machine', target: 'agent', reset: true });
    assert.equal(on.status, 200, on.text);
    await waitFor(() => g.gw.backends.get('agent').state === 'connected', 20000, 'agent to reconnect');
  } finally {
    await g.close();
  }
});
