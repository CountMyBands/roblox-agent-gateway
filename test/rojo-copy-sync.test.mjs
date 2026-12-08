// TEST_COPIES_ROJO_SYNC: a test copy's one-time Rojo sync as it opens (src/features/rojo/sync.js copySync). The copy is
// a guest beside the project's holder (src/core/rojoLease.js addGuest): the lease is never taken, moved or freed, the
// holder's window is never asked anything, the SSH tunnel and its secret check let the copy's machine in only while it
// syncs, and the copy's plugin reports never claim the lease. ssh, Rojo, the plugin and Studio are fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { RojoLeases } from '../src/core/rojoLease.js';

const PLACE = 555;

/** Hollow Game on the hub, held by a Studio on 'agent'; a fresh test copy (PlaceId 0) on 'home'. Both reached over SSH. */
async function world({ links = ['thisPC', 'sshTunnel'], holder = true } = {}) {
  const w = await createRojoWorld({
    machines: [{ id: 'win' }, { id: 'agent', remote: true }, { id: 'home', remote: true }],
    // Only 'agent' may sync on its own; 'home' (a playtest machine) is never asked: a copy's sync is the gateway's own.
    values: { global: { 'rojo.links.allowed': links }, machines: { agent: { 'rojo.maySync': 'yes' } } },
  });
  w.studios.add('agent:mac', { name: 'Hollow Game', placeId: PLACE }).add('home:copy', { name: 'Hollow Game copy', placeId: 0, testCopy: true });
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [PLACE] }) }).project;
  // Served, as a project whose copies get a sync is.
  await w.call('rojo_project', { action: 'start', project: 'Hollow Game' });
  if (holder) {
    const held = await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
    assert.equal(held.isError, false, held.text);
  }
  const internal = /** @type {*} */ (w.feature.servers.find(harbor.id)).project;
  /** @param {Partial<{placeId: number, timeoutSeconds: number}>} [o] */
  const copySync = (o = {}) => w.feature.sync.copySync({ target: { fullId: 'home:copy', machine: 'home' }, project: internal, placeId: PLACE, timeoutSeconds: 30, ...o });
  const scriptsOf = (/** @type {string} */ id) => w.studios.scripts.filter((s) => s.fullId === id);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return { ...w, harbor, copySync, scriptsOf, settle };
}

test('a copy syncs once over its own SSH tunnel beside the holder, with its source place; the lease and the holder are never touched', async () => {
  const w = await world();
  const holderBefore = w.feature.leases.holderOf(w.harbor.id);
  const agentScripts = w.scriptsOf('agent:mac').length;
  /** @type {() => void} */
  let release = () => {};
  w.studios.windows.get('home:copy').hold = new Promise((resolve) => { release = resolve; });
  const running = w.copySync();
  for (let i = 0; i < 5; i += 1) await w.settle();

  // While it syncs: a guest beside the holder, its own tunnel to 'home', and the secret check lets 'home' in.
  const entry = w.feature.leases.list().find((e) => e.project === w.harbor.id);
  assert.equal(entry.holder.studioId, 'agent:mac');
  assert.deepEqual(entry.also.map((g) => ({ studioId: g.studioId, guest: g.guest, link: g.link })), [{ studioId: 'home:copy', guest: true, link: 'sshTunnel' }]);
  assert.ok(w.ssh.live().some((f) => f.startsWith(`127.0.0.1:${w.harbor.port}:`)) && w.ssh.runs.some((r) => r.args.includes('alex@home') && !r.killed), 'a tunnel to home for the project');
  const check = w.relays.guards().find((g) => g.o.targetPort === w.harbor.port)?.o.check;
  const secrets = { home: await w.feature.pluginSecrets.issue('home'), win: await w.feature.pluginSecrets.issue('win') };
  assert.deepEqual(await check(secrets.home), { ok: true });
  assert.equal((await check(secrets.win)).status, 403);

  release();
  const out = await running;
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.link, 'sshTunnel');
  const [connect, disconnect] = w.scriptsOf('home:copy');
  assert.equal(connect.action, 'connect');
  assert.match(connect.code, new RegExp(`local copyOf = ${PLACE}\\n`), 'the copy\'s source place, for Rojo\'s place check');
  assert.equal(connect.host, 'localhost');
  assert.equal(connect.port, w.harbor.port);
  assert.equal(disconnect.action, 'disconnect', 'disconnected once it synced');
  // After: no guest, the holder as it was, the holder's window never asked, the home tunnel gone, 'home' let in no more.
  assert.deepEqual(w.feature.leases.list().find((e) => e.project === w.harbor.id).also, []);
  assert.deepEqual(w.feature.leases.holderOf(w.harbor.id), holderBefore);
  assert.equal(w.scriptsOf('agent:mac').length, agentScripts);
  await w.settle();
  assert.ok(!w.ssh.runs.some((r) => r.args.includes('alex@home') && r.args.some((a) => String(a).endsWith(`:${w.harbor.port}`) || String(a).startsWith(`127.0.0.1:${w.harbor.port}:`)) && !r.killed), 'the project tunnel to home stopped');
  assert.equal((await check(secrets.home)).status, 403);
  assert.ok(w.activity.list().some((e) => e.kind === 'event' && /Hollow Game copy got a one-time sync of Hollow Game \(test copy, \d+ s, over sshTunnel\)/.test(e.message)));
  assert.ok(!w.feature.leases.save().some((l) => l.studioId === 'home:copy'), 'a guest is never saved');
});

test("a copy's plugin reports never claim the lease: kept while it syncs, told to disconnect after", async () => {
  const w = await world();
  await w.call('rojo_connect', { target_studio_id: 'agent:mac', action: 'disconnect' });
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null, 'nobody holds it: a claim would have been granted');
  /** @type {() => void} */
  let release = () => {};
  w.studios.windows.get('home:copy').hold = new Promise((resolve) => { release = resolve; });
  const running = w.copySync();
  for (let i = 0; i < 5; i += 1) await w.settle();
  const report = () => w.feature.api.plugin.report({ session: 's-copy', machine: 'home', studioId: 'home:copy', placeId: 0, connected: w.harbor.id, status: 'Connected' });
  assert.equal(report().action, 'keep');
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null);
  release();
  assert.equal((await running).ok, true);
  // A late report that still says connected: told to let go, and still no lease.
  const late = report();
  assert.equal(late.action, 'disconnect');
  assert.match(late.why, /A test copy syncs once/);
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null);
});

test('a copy sync that fails is disconnected anyway, leaves no guest, and says why as a Decision', async () => {
  const w = await world();
  w.studios.windows.get('home:copy').connectError = 'Timed out connecting to \'Hollow Game\' (status: Connecting)';
  const out = await w.copySync();
  assert.equal(out.ok, false);
  assert.match(out.error, /Timed out connecting/);
  assert.deepEqual(w.scriptsOf('home:copy').map((s) => s.action), ['connect', 'disconnect'], 'a timed-out session is not left running');
  assert.deepEqual(w.feature.leases.list().find((e) => e.project === w.harbor.id).also, []);
  assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'agent:mac');
  const d = w.decisions().find((x) => x.constant === 'testCopies.TEST_COPIES_ROJO_SYNC');
  assert.match(d.summary, /one-time sync of Hollow Game into Hollow Game copy did not finish, over sshTunnel: .*Timed out connecting/);
});

test('TEST_COPIES_ROJO_SYNC_LINKS: a copy no SSH tunnel reaches is not synced (nothing asked, no guest)', async () => {
  const w = await world({ links: ['thisPC'], holder: false });
  const out = await w.copySync();
  assert.equal(out.ok, false);
  assert.match(out.error, /Refused Rojo sync of 'Hollow Game'/);
  assert.equal(w.scriptsOf('home:copy').length, 0);
  assert.equal(w.feature.leases.guestOf('home:copy'), null);
});

test('the Rojo feature syncs a copy of a served project by id, and skips one not served (nothing started for a copy)', async () => {
  const w = await world();
  assert.equal((await w.feature.copySync('nope', 'home:copy', PLACE, 30)).ok, false);
  const served = await w.feature.copySync(w.harbor.id, 'home:copy', PLACE, 30);
  assert.equal(served.ok, true, JSON.stringify(served));
  await w.call('rojo_project', { action: 'stop', project: 'Hollow Game' });
  const before = w.scriptsOf('home:copy').length;
  const stopped = await w.feature.copySync(w.harbor.id, 'home:copy', PLACE, 30);
  assert.deepEqual({ ok: stopped.ok, skipped: stopped.skipped }, { ok: false, skipped: true });
  assert.match(stopped.error, /Rojo server is stopped/);
  assert.equal(w.scriptsOf('home:copy').length, before, 'nothing asked of the copy');
});

test('lease guests: beside the holder, never a holder, never saved, gone when removed', () => {
  const leases = new RojoLeases({ rules: createRegistry() });
  leases.acquire('p', { id: 'win:a', machine: 'win' }, { now: 1 });
  const g = leases.addGuest('p', { id: 'home:c', machine: 'home', label: 'copy' }, { now: 2, link: 'sshTunnel' });
  assert.equal(g.guest, true);
  assert.equal(leases.holderOf('p').studioId, 'win:a');
  assert.deepEqual(leases.list().map((e) => [e.holder?.studioId, e.also.map((x) => x.studioId)]), [['win:a', ['home:c']]]);
  assert.equal(leases.guestOf('home:c'), 'p');
  assert.deepEqual(leases.save().map((l) => l.studioId), ['win:a']);
  // A guest alone (nobody holds the project) is still no holder.
  leases.addGuest('q', { id: 'edu:c', machine: 'edu' }, { now: 3 });
  assert.equal(leases.holderOf('q'), null);
  assert.equal(leases.removeGuest('p', 'home:c'), true);
  assert.equal(leases.removeGuest('p', 'home:c'), false);
  assert.equal(leases.guestOf('home:c'), null);
  assert.throws(() => leases.addGuest('p', { id: 'x:y', machine: 'x' }, { link: /** @type {*} */ ('pigeon') }));
});
