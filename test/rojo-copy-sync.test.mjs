// TEST_COPIES_ROJO_SYNC: a test copy's one-time Rojo sync as it opens (src/features/rojo/sync.js copySync). The copy is
// a guest beside the project's holder (src/core/rojoLease.js addGuest): the lease is never taken, moved or freed, the
// holder's window is never asked anything, the tunnel over the copy machine's app and its secret check let the copy's
// machine in only while it syncs, and the copy's plugin reports never claim the lease. TEST_COPIES_ROJO_SYNC_ONCE: the
// plugin's SyncOnce (no session, nothing to disconnect); a plugin without it gets the one-time Connect. Only a gateway
// test copy of one of the project's own places is synced (sync_test_copy's checks). The device link's tunnels, Rojo,
// the plugin and Studio are fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { RojoLeases } from '../src/core/rojoLease.js';
import { ROJO_PLUGIN_SECRET_HEADER } from '../src/constants/rojo.js';

const PLACE = 555;

/** Hollow Game on the hub, held by a Studio on 'agent'; a fresh test copy (PlaceId 0) on 'home'. Both reached through their app. */
async function world({ links = ['thisPC', 'appTunnel'], holder = true } = {}) {
  const w = await createRojoWorld({
    machines: [{ id: 'win' }, { id: 'agent', remote: true }, { id: 'home', remote: true }],
    // Only 'agent' may sync on its own; 'home' (a playtest machine) is never asked: a copy's sync is the gateway's own.
    values: { global: { 'rojo.links.allowed': links }, machines: { agent: { 'rojo.maySync': 'yes' } } },
  });
  w.studios.add('agent:mac', { name: 'Hollow Game', placeId: PLACE }).add('home:copy', { name: 'Hollow Game copy', placeId: 0, testCopy: true })
    // The user's own Studio on a playtest machine with the same place open: never a copy.
    .add('home:user', { name: 'Hollow Game', placeId: PLACE });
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

test("a copy syncs once over its own tunnel through its machine's app beside the holder, with its source place; the lease and the holder are never touched", async () => {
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
  assert.deepEqual(entry.also.map((g) => ({ studioId: g.studioId, guest: g.guest, link: g.link })), [{ studioId: 'home:copy', guest: true, link: 'appTunnel' }]);
  const homeTunnel = () => w.tunnels.made.find((t) => t.machine === 'home' && t.remotePort === w.harbor.port && !t.stopped);
  assert.ok(homeTunnel(), 'a tunnel to home for the project');
  const check = w.relays.guards().find((g) => g.o.targetPort === w.harbor.port)?.o.check;
  const secrets = { home: await w.feature.pluginSecrets.issue('home'), win: await w.feature.pluginSecrets.issue('win') };
  assert.deepEqual(await check(secrets.home), { ok: true });
  assert.equal((await check(secrets.win)).status, 403);

  w.studios.windows.get('home:copy').changes = { added: 3, updated: 2, removed: 1 };
  release();
  const out = await running;
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.link, 'appTunnel');
  assert.equal(out.method, 'once');
  assert.deepEqual(out.changes, { added: 3, updated: 2, removed: 1, unapplied: 0 });
  const scripts = w.scriptsOf('home:copy');
  assert.deepEqual(scripts.map((s) => s.action), ['syncOnce'], 'one SyncOnce: no session, so nothing to disconnect');
  const [once] = scripts;
  assert.match(once.code, new RegExp(`local copyOf = ${PLACE}\\n`), 'the copy\'s source place, for Rojo\'s place check');
  assert.match(once.code, /SyncOnce:Invoke\(/);
  assert.equal(once.host, 'localhost');
  assert.equal(once.port, w.harbor.port);
  assert.deepEqual(w.studios.windows.get('home:copy').synced, [w.harbor.id]);
  // After: no guest, the holder as it was, the holder's window never asked, the home tunnel gone, 'home' let in no more.
  assert.deepEqual(w.feature.leases.list().find((e) => e.project === w.harbor.id).also, []);
  assert.deepEqual(w.feature.leases.holderOf(w.harbor.id), holderBefore);
  assert.equal(w.scriptsOf('agent:mac').length, agentScripts);
  await w.settle();
  assert.equal(homeTunnel(), undefined, 'the project tunnel to home stopped');
  assert.equal((await check(secrets.home)).status, 403);
  assert.ok(w.activity.list().some((e) => e.kind === 'event' && /Hollow Game copy got a one-time sync of Hollow Game \(test copy, \d+ s, 3 added, 2 changed, 1 removed, over appTunnel\)/.test(e.message)));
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

test('a SyncOnce that fails leaves no guest and says why as a Decision; nothing to disconnect', async () => {
  const w = await world();
  w.studios.windows.get('home:copy').connectError = 'Timed out syncing \'Hollow Game\' into this test copy';
  const out = await w.copySync();
  assert.equal(out.ok, false);
  assert.equal(out.method, 'once');
  assert.match(out.error, /Timed out syncing/);
  assert.deepEqual(w.scriptsOf('home:copy').map((s) => s.action), ['syncOnce'], 'no retry, no Connect after a SyncOnce that failed');
  assert.deepEqual(w.feature.leases.list().find((e) => e.project === w.harbor.id).also, []);
  const d = w.decisions().find((x) => x.constant === 'testCopies.TEST_COPIES_ROJO_SYNC');
  assert.match(d.summary, /one-time sync of Hollow Game into Hollow Game copy did not finish, over appTunnel: .*Timed out syncing/);
});

test('a plugin without SyncOnce gets the one-time Connect, disconnected after', async () => {
  const w = await world();
  w.studios.windows.get('home:copy').syncOnce = false;
  const out = await w.copySync();
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.method, 'connect');
  assert.deepEqual(w.scriptsOf('home:copy').map((s) => s.action), ['syncOnce', 'connect', 'disconnect']);
  assert.match(w.scriptsOf('home:copy')[1].code, new RegExp(`local copyOf = ${PLACE}\\n`));
});

test('a one-time Connect that fails (older plugin) is disconnected anyway, leaves no guest, and says why as a Decision', async () => {
  const w = await world();
  w.studios.windows.get('home:copy').syncOnce = false;
  w.studios.windows.get('home:copy').connectError = 'Timed out connecting to \'Hollow Game\' (status: Connecting)';
  const out = await w.copySync();
  assert.equal(out.ok, false);
  assert.match(out.error, /Timed out connecting/);
  assert.deepEqual(w.scriptsOf('home:copy').map((s) => s.action), ['syncOnce', 'connect', 'disconnect'], 'a timed-out session is not left running');
  assert.deepEqual(w.feature.leases.list().find((e) => e.project === w.harbor.id).also, []);
  assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'agent:mac');
  const d = w.decisions().find((x) => x.constant === 'testCopies.TEST_COPIES_ROJO_SYNC');
  assert.match(d.summary, /one-time sync of Hollow Game into Hollow Game copy did not finish, over appTunnel: .*Timed out connecting/);
});

test('TEST_COPIES_ROJO_SYNC_LINKS: a copy no app tunnel reaches is not synced (nothing asked, no guest)', async () => {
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

test('sync_test_copy only syncs test copies: the user\'s own Studio is refused even with the project\'s place open, and nothing is asked of it', async () => {
  const w = await world();
  const out = await w.feature.copySync(w.harbor.id, 'home:user', PLACE, 30);
  assert.deepEqual({ ok: out.ok, refused: out.refused }, { ok: false, refused: true });
  assert.match(out.error, /home:user is not a gateway test copy/);
  assert.equal(w.scriptsOf('home:user').length, 0);
  assert.equal(w.feature.leases.guestOf('home:user'), null);
  // Nor any window the gateway does not know as a copy.
  assert.equal((await w.feature.copySync(w.harbor.id, 'home:nobody', PLACE, 30)).refused, true);
});

test("a copy is synced only for one of the project's own places (its servePlaceIds), naming the project and the copy's game", async () => {
  const w = await world();
  const out = await w.feature.copySync(w.harbor.id, 'home:copy', 777, 30);
  assert.deepEqual({ ok: out.ok, refused: out.refused }, { ok: false, refused: true });
  assert.equal(out.error, `Hollow Game syncs only into copies of its own places (${PLACE}); this copy is of place 777.`);
  assert.equal(w.scriptsOf('home:copy').length, 0);
});

test('lease guests: beside the holder, never a holder, never saved, gone when removed', () => {
  const leases = new RojoLeases({ rules: createRegistry() });
  leases.acquire('p', { id: 'win:a', machine: 'win' }, { now: 1 });
  const g = leases.addGuest('p', { id: 'home:c', machine: 'home', label: 'copy' }, { now: 2, link: 'appTunnel' });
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

test("publish_place's build server syncs into a copy on another machine over that machine's app: the hub lists it to that copy alone, while it syncs", async () => {
  const w = await createRojoWorld({
    machines: [{ id: 'win' }, { id: 'home', remote: true }],
    values: { global: { 'rojo.links.allowed': ['thisPC', 'appTunnel'] } },
    managerPort: 0,
  });
  w.studios.add('home:copy', { name: 'Hollow Game copy', placeId: 0, testCopy: true }).add('home:other', { name: 'Other copy', placeId: 0, testCopy: true });
  await w.feature.start();
  try {
    // A shared project of the same game (its name names it), and the build server: the store's own, never in its list.
    w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [PLACE] }) });
    const added = /** @type {*} */ (w.feature.servers.addBuild(w.project('build-export', { name: 'Hollow Game', servePlaceIds: [PLACE] })));
    const build = added.project;
    assert.ok(await w.feature.servers.waitRunning(build, 5000));
    const secret = await w.feature.pluginSecrets.issue('home');
    /** What the hub's plugin API lists to a window on 'home' (as Gateway.projects() asks, the gateway's stamp in it). @param {string} studioId */
    const listed = async (studioId) => {
      const r = await fetch(`http://127.0.0.1:${w.feature.manager.port()}/api/plugin/projects`, {
        method: 'POST', headers: { 'content-type': 'application/json', [ROJO_PLUGIN_SECRET_HEADER]: secret },
        body: JSON.stringify({ session: `s-${studioId}`, machine: 'home', placeId: 0, place: 'copy', studioId }),
      });
      return (await r.json()).projects.map((/** @type {*} */ p) => p.id);
    };
    assert.ok(!(await listed('home:copy')).includes(build.id), 'not listed before its sync');

    /** @type {() => void} */
    let release = () => {};
    w.studios.windows.get('home:copy').hold = new Promise((resolve) => { release = resolve; });
    const running = w.feature.sync.copySync({ target: { fullId: 'home:copy', machine: 'home' }, project: build, placeId: PLACE, timeoutSeconds: 30 });
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.ok(w.tunnels.made.some((t) => t.machine === 'home' && t.remotePort === build.port && !t.stopped), "a tunnel to home for the build's port");
    const check = w.relays.guards().find((g) => g.o.targetPort === build.port)?.o.check;
    assert.deepEqual(await check?.(secret), { ok: true }, "the build's secret check lets home in");
    assert.ok((await listed('home:copy')).includes(build.id), 'listed to the copy syncing it');
    assert.ok(!(await listed('home:other')).includes(build.id), 'never to another window');
    release();
    const out = await running;
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.link, 'appTunnel');
    assert.ok(!(await listed('home:copy')).includes(build.id), 'not listed once its sync is over');
  } finally {
    await w.feature.stop();
  }
});
