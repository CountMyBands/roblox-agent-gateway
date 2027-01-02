// TEST_COPIES_ROJO_SYNC: a test copy's one-time Rojo sync as it opens (src/features/rojo/sync.js copySync). The copy is
// a guest beside the project's holder (src/core/rojoLease.js addGuest): the lease is never taken, moved or freed, the
// holder's window is never asked anything, the tunnel over the copy machine's app and its secret check let the copy's
// machine in only while it syncs, and the copy's plugin reports never claim the lease. TEST_COPIES_ROJO_SYNC_ONCE: the
// plugin's SyncOnce (no session, nothing to disconnect); a plugin without it gets the one-time Connect. Only a gateway
// test copy of one of the project's own places is synced (sync_test_copy's checks).
//
// Then what a test run's copies sync: its frozen code (src/features/rojo/exports.js), on a Rojo server of its own beside
// the project's live one, up only while someone uses it, known only to the copy syncing it, and gone with its run: when
// it closes, when the gateway stops, and after a crash. The device link's tunnels, Rojo, the plugin and Studio are fakes.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { readScripts } from '../src/features/rojo/adapters.js';
import { sourceHash } from '../src/features/scripted/layers.js';
import { ROJO_EXPORTS_FILE, ROJO_GATEWAY_PLUGIN_VERSION, ROJO_PLUGIN_SECRET_HEADER, ROJO_START_TIMEOUT_MS } from '../src/constants/rojo.js';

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
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [PLACE], tree: { $className: 'DataModel', ServerStorage: { Server: { $path: 'src' } } } }) }).project;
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

test("a second sync of a busy copy leaves the first sync's guest and tunnel alone", async () => {
  const w = await world();
  const hold = Promise.withResolvers();
  const copy = w.studios.windows.get('home:copy');
  copy.hold = hold.promise;
  const first = w.copySync();
  await w.settle();
  const tunnel = w.tunnels.made.find((t) => t.machine === 'home' && t.remotePort === w.harbor.port);
  copy.hold = null;
  try {
    const second = await w.copySync();
    assert.equal(second.refused, true);
    assert.match(second.error, /already running/);
    assert.equal(w.scriptsOf('home:copy').length, 1);
    assert.equal(tunnel.stopped, false);
    assert.equal(w.feature.leases.list().find((e) => e.project === w.harbor.id).also[0].studioId, 'home:copy');
  } finally {
    hold.resolve();
    await first;
  }
  assert.equal((await first).ok, true);
  assert.equal((await w.copySync()).ok, true, 'the window is available again');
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
  assert.equal(stopped.nothing, undefined, 'its files are not in the copy: run_playtest does not test it');
  assert.equal(w.scriptsOf('home:copy').length, before, 'nothing asked of the copy');
  // A project whose file maps nothing from disk: the saved place is all the code there is.
  const bare = w.feature.api.add({ projectPath: w.project('bare', { name: 'Bare Game', servePlaceIds: [PLACE], tree: { $className: 'DataModel', Lighting: { $properties: { Brightness: 2 } } } }) }).project;
  const none = await w.feature.copySync(bare.id, 'home:copy', PLACE, 30);
  assert.deepEqual([none.ok, none.skipped, none.nothing], [false, true, true], JSON.stringify(none));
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

// ------------------------------------------------------------ a run's frozen code

const MARKER = 2 ** 47 + 5;

/** Hollow Game served on the hub, a copy on each of two machines, and a run's frozen project to export. */
async function exportWorld(o = {}) {
  const w = await createRojoWorld({
    machines: [{ id: 'win' }, { id: 'home', remote: true }], values: { global: { 'rojo.links.allowed': ['thisPC', 'appTunnel'] } }, ...o,
  });
  w.studios.add('win:copy', { name: 'Hollow Game copy', placeId: 0, testCopy: true }).add('home:copy', { name: 'Hollow Game copy', placeId: 0, testCopy: true });
  const live = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [PLACE], tree: { $className: 'DataModel', ServerStorage: { Server: { $path: 'src' } } } }) }).project;
  await w.call('rojo_project', { action: 'start', project: 'Hollow Game' });
  const projectFile = w.project('frozen', { name: 'Hollow Game', servePlaceIds: [PLACE, MARKER] });
  const open = (over = {}) => w.feature.exports.open({ id: 'run_1', from: { id: live.id, name: 'Hollow Game', folderPath: live.folderPath }, projectFile, placeIds: [PLACE], marker: MARKER, ...over });
  const running = () => w.procs.spawned.filter((p) => p.alive);
  return { ...w, live, projectFile, open, running, file: path.join(w.dataDir, ROJO_EXPORTS_FILE) };
}

test('an export has a server of its own while it is used, on a free port, and none once nobody uses it', async () => {
  const w = await exportWorld();
  const before = w.running().length;
  w.procs.takenPorts.add(w.live.port + 1);
  const served = w.open();
  assert.equal(w.running().length, before, 'none until someone needs it');
  const [a, b] = await Promise.all([served.use(), served.use()]);
  assert.equal(w.running().length, before + 1, 'two uses, one server');
  const proc = w.running().at(-1);
  assert.equal(proc.args[1], w.projectFile, 'it serves the frozen project, not the live one');
  assert.ok(proc.port > w.live.port + 1, "neither the live server's port nor one something else has");
  assert.equal(JSON.parse(fs.readFileSync(w.file, 'utf8')).servers[0].pid, proc.pid);
  assert.ok(!w.feature.servers.list().some((p) => p.id === 'run_1'), 'in no list of projects');
  await a();
  await a();
  assert.equal(proc.alive, true, 'the other use still needs it');
  await b();
  assert.equal(proc.alive, false);
  assert.equal(w.running().length, before, "the project's own server runs on");
  assert.deepEqual(JSON.parse(fs.readFileSync(w.file, 'utf8')).servers, []);
  await served.close();
  await assert.rejects(served.use(), /no longer served/);
  assert.ok('error' in w.feature.servers.find('run_1'));
});

test("a server that is not the run's own is never taken for it, and one Rojo refuses to serve says Rojo's reason", async () => {
  const w = await exportWorld();
  const served = w.open({ marker: MARKER + 1 });
  await assert.rejects(served.use(), (e) => e.fault === 'gateway' && /did not answer in time/.test(e.message));
  assert.equal(w.running().length, 1, 'it was ended');

  const broken = w.open({ id: 'run_2' });
  const spawn = w.procs.spawn.bind(w.procs);
  w.procs.spawn = (o) => { const r = spawn(o); w.procs.crash(r.pid); fs.writeFileSync(o.logPath, '\u001b[31m[ERROR rojo] File does not exist: src\u001b[0m\n'); return r; };
  await assert.rejects(broken.use(), (e) => e.fault === 'yours' && /could not serve the run's code: \[ERROR rojo\] File does not exist: src$/.test(e.message));
});

test('a server still loading on a busy hub is waited for, never ended and started anew; a run that ends stops waiting', async () => {
  const w = await exportWorld();
  const before = w.procs.spawned.length;
  const probe = w.procs.probe.bind(w.procs);
  const from = w.clock.now();
  w.procs.probe = async (port) => (w.clock.now() - from < ROJO_START_TIMEOUT_MS * 3 ? null : probe(port));
  const served = w.open();
  const done = await served.use();
  assert.equal(w.procs.spawned.length, before + 1, 'the one server, which kept what it had loaded');
  assert.ok(w.clock.now() - from >= ROJO_START_TIMEOUT_MS * 3);
  await done();

  // It never answers, and the run ends meanwhile.
  const late = w.open({ id: 'run_2' });
  let asked = 0;
  /** @type {Promise<void>|undefined} */
  let closing;
  w.procs.probe = async () => { if (++asked === 3) closing = late.close(); return null; };
  await assert.rejects(late.use(), /the run has ended/);
  await closing;
  assert.ok(asked < 6, 'at once, not after the whole wait');
  assert.equal(w.running().length, 1, "only the project's own server is left");
});

test('the list of scripts: what Rojo serves, folders without any left out unless they change what is kept', async () => {
  const w = await exportWorld();
  w.procs.tree = { name: 'game', className: 'DataModel', keeps: true, children: [
    { name: 'ServerStorage', className: 'ServerStorage', keeps: true, children: [
      { name: 'Server', className: 'Folder', children: [{ name: 'Round', className: 'ModuleScript', source: 'return 1' }, { name: 'Empty', className: 'Folder' }] },
      { name: 'Assets', className: 'Folder', keeps: true },
    ] },
    { name: 'Lighting', className: 'Lighting', keeps: true },
  ] };
  const served = w.open();
  const root = await served.scripts();
  assert.deepEqual(root, { name: 'game', className: 'DataModel', keeps: true, hash: null, children: [
    { name: 'ServerStorage', className: 'ServerStorage', keeps: true, hash: null, children: [
      { name: 'Server', className: 'Folder', keeps: false, hash: null, children: [{ name: 'Round', className: 'ModuleScript', keeps: false, hash: sourceHash('return 1'), children: [] }] },
    ] },
  ] });
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.equal(w.running().length, 1, 'and its server ends again');
});

test("a real server's answer is read on a thread of its own: the scripts with their hashes, or why it could not be read", async (t) => {
  // Just enough MessagePack to stand in for Rojo's answers.
  const str = (s) => Buffer.concat([Buffer.from([0xd9, s.length]), Buffer.from(s)]);
  const enc = (v) => (typeof v === 'string' ? str(v) : typeof v === 'boolean' ? Buffer.from([v ? 0xc3 : 0xc2]) : Array.isArray(v) ? Buffer.concat([Buffer.from([0x90 | v.length]), ...v.map(enc)])
    : Buffer.concat([Buffer.from([0x80 | Object.keys(v).length]), ...Object.entries(v).flatMap(([k, x]) => [str(k), enc(x)])]));
  const instances = {
    r: { Name: 'game', ClassName: 'DataModel', Children: ['s'], Properties: {}, Metadata: { ignoreUnknownInstances: true } },
    s: { Name: 'ServerStorage', ClassName: 'ServerStorage', Children: ['m', 'e'], Properties: {}, Metadata: { ignoreUnknownInstances: true } },
    m: { Name: 'Round', ClassName: 'ModuleScript', Children: [], Properties: { Source: { String: 'return 1\r\n' } }, Metadata: { ignoreUnknownInstances: true } },
    e: { Name: 'Map', ClassName: 'Part', Children: [], Properties: {}, Metadata: { ignoreUnknownInstances: true } },
  };
  let status = 200;
  const server = http.createServer((req, res) => { res.statusCode = req.url === '/api/rojo' ? 200 : status; res.end(enc(req.url === '/api/rojo' ? { rootInstanceId: 'r' } : { sessionId: 'x', instances })); });
  t.after(() => server.close());
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  const names = (root) => [root.className, root.children[0].name, ...root.children[0].children.map((c) => [c.name, c.hash])];
  assert.deepEqual(names(await readScripts(port, true)), ['DataModel', 'ServerStorage', ['Round', sourceHash('return 1\n')]]);
  assert.deepEqual(names(await readScripts(port, false)), ['DataModel', 'ServerStorage', ['Round', '']]);
  status = 500;
  await assert.rejects(readScripts(port, true), /Rojo answered 500 for \/api\/read\/r/);
});

test("live: the scripts a project's live server serves now, and those of another project for the same place; never one that is off, elsewhere or for another place", async () => {
  const w = await exportWorld();
  const add = async (dir, name, places) => {
    const p = w.feature.api.add({ projectPath: w.project(dir, { name, servePlaceIds: places, tree: { $className: 'DataModel', ServerStorage: { Server: { $path: 'src' } } } }) }).project;
    await w.call('rojo_project', { action: 'start', project: name });
    return p;
  };
  const beside = await add('orchard', 'Hollow Game (Kim)', [PLACE]);
  const other = await add('igloo', 'Another Game', [777]);
  const tree = (name) => ({ name: 'game', className: 'DataModel', keeps: true, children: [{ name: 'ServerStorage', className: 'ServerStorage', keeps: true, children: [{ name, className: 'ModuleScript', source: 'return 1' }] }] });
  for (const [p, name] of [[w.live, 'Mine'], [beside, 'Theirs'], [other, 'Unrelated']]) w.procs.trees.set(p.port, tree(name));
  const names = async (id) => (await w.feature.exports.live(id)).map((root) => root.children[0].children[0].name);
  assert.deepEqual(await names(w.live.id), ['Mine', 'Theirs']);
  assert.deepEqual(await names(other.id), ['Unrelated']);
  await w.call('rojo_project', { action: 'stop', project: 'Hollow Game (Kim)' });
  assert.deepEqual(await names(w.live.id), ['Mine']);
  await w.call('rojo_project', { action: 'stop', project: w.live.id });
  await assert.rejects(w.feature.exports.live(w.live.id), /Hollow Game's live Rojo server is stopped/);
  await assert.rejects(w.feature.exports.live('gone'), /no Rojo project 'gone'/);
});

test('a gateway that stops ends its export servers; one that crashed has them ended by the next, and nothing else', async () => {
  const w = await exportWorld();
  await w.open().use();
  assert.equal(w.running().length, 2);
  await w.feature.exports.stop();
  assert.equal(w.running().length, 1);
  await assert.rejects(w.open({ id: 'run_3' }).use(), /stopping/);

  const left = w.procs.leftRunning({ port: 40001 });
  const other = w.procs.leftRunning({ port: 40002, rojo: false });
  const own = w.procs.spawned[0].pid;
  fs.writeFileSync(w.file, JSON.stringify({ servers: [{ pid: left, id: 'run_9' }, { pid: other, id: 'run_9' }, { pid: own, id: 'run_9' }] }));
  await w.feature.exports.start();
  assert.equal(w.procs.procs.get(left).alive, false);
  assert.equal(w.procs.procs.get(other).alive, true, 'a pid that is something else now');
  assert.equal(w.procs.procs.get(own).alive, true, "the project's own server");
});

function plugin(port, route, body, secret) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: `/api/plugin/${route}`, method: 'POST', headers: { host: `localhost:${port}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), [ROJO_PLUGIN_SECRET_HEADER]: secret } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve(JSON.parse(text)));
    });
    req.on('error', reject);
    req.end(data);
  });
}

test("a copy syncs the export by its id like any project's; its plugin is told of it only then, and no other window ever is", async (t) => {
  const w = await exportWorld({ managerPort: 0 });
  await w.feature.start();
  t.after(() => w.feature.stop());
  const served = w.open();
  const release = await served.use();
  let go = () => {};
  w.studios.windows.get('home:copy').hold = new Promise((resolve) => { go = resolve; });
  const running = w.feature.copySync('run_1', 'home:copy', PLACE, 30);
  for (let i = 0; i < 10; i++) await new Promise((resolve) => { setImmediate(resolve); });

  const port = w.feature.manager.port();
  const ids = async (machine, over) => {
    const got = await plugin(port, 'projects', { session: `s-${machine}-${over.placeId}`, machine, pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, place: 'x', ...over }, await w.feature.pluginSecrets.issue(machine));
    return got.projects.map((p) => p.id);
  };
  assert.ok((await ids('home', { placeId: 0 })).includes('run_1'), 'the copy (a local file) can look it up while it syncs');
  assert.ok(!(await ids('win', { placeId: 0 })).includes('run_1'), 'not a window on another machine');
  assert.ok(!(await ids('home', { placeId: PLACE })).includes('run_1'), 'not a published place');
  go();
  const out = await running;
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(w.studios.windows.get('home:copy').synced, ['run_1']);
  assert.equal(w.studios.scripts.at(-1).port, w.running().at(-1).port, "through the export's own port");
  assert.ok(!(await ids('home', { placeId: 0 })).includes('run_1'), 'and not once it is over');
  assert.equal(w.feature.leases.holderOf('run_1'), null);
  // A copy of a place file has no place: it syncs as the run's marker, and only when the run serves its code for that.
  assert.equal((await w.feature.copySync('run_1', 'home:copy', MARKER, 30)).refused, true);
  await served.close();
  const ofFile = w.open({ placeIds: [MARKER] });
  const done = await ofFile.use();
  assert.equal((await w.feature.copySync('run_1', 'home:copy', MARKER, 30)).ok, true);
  await done();
  await release();
  await served.close();
  assert.ok(!w.feature.leases.list().some((e) => e.project === 'run_1'), 'nothing of it is kept');
});
