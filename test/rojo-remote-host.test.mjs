// A Rojo project hosted on a machine other than the hub
// (src/features/rojo/remote.js, projects.js addRemote, links.js): its folder
// is on the Mac ('agent', reached over SSH), its `rojo serve` is started,
// checked, adopted and stopped there through the process runner, a Studio on
// the Mac syncs it on that machine (thisPC), a Studio on the hub reaches it
// over an SSH forward the other way (ssh -L), and anywhere else is refused
// naming ROJO_REMOTE_HOST_LINKS. The Mac, its files and its processes, ssh,
// Studio and Rojo are fakes (fakes.js FakeRemoteHost, FakeSsh): nothing real
// is reached.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRojoWorld, FakeRemoteHost } from '../src/features/rojo/fakes.js';
import { checkRemotePath, scripts } from '../src/features/rojo/remote.js';
import { mockMachine, startGateway } from './helpers.mjs';
import { ROJO_REMOTE_CHECK_MS, ROJO_REMOTE_LOGS_FOLDER } from '../src/constants/rojo.js';

// The dashboard's Devices view reads location/sessionStorage when imported.
globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:1', port: '1' });
globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history = /** @type {*} */ ({ replaceState: () => {} });
const D = await import('../dashboard/views/devices.js');

const HARBOR_FILE = "/Users/alex/Games/Hollow Game's/default.project.json";
const MACHINES = [{ id: 'win' }, { id: 'agent', remote: true }, { id: 'igloo', remote: true }];
const VALUES = {
  global: { 'rojo.links.allowed': ['thisPC', 'sshTunnel'] },
  machines: { agent: { 'rojo.mayHost': 'yes' }, igloo: { 'rojo.maySync': 'yes' } },
};

/** The Mac hosting Hollow Game, with a Studio on each machine. */
async function world(o = {}) {
  const remote = o.remote ?? new FakeRemoteHost();
  if (!remote.files.has(HARBOR_FILE)) remote.project(HARBOR_FILE, { name: 'Hollow Game', servePlaceIds: [555] });
  const w = await createRojoWorld({ machines: MACHINES, values: VALUES, remote, ...o });
  if (!o.studios) {
    w.studios.add('agent:mac', { name: 'Hollow Game', placeId: 555 })
      .add('win:harbor', { name: 'Hollow Game', placeId: 555 })
      .add('igloo:pc', { name: 'Hollow Game', placeId: 555 });
  }
  return { ...w, remote };
}

test('a project added on the Mac is read and served there, over its SSH link; a Studio on the Mac syncs it on that machine', async () => {
  const w = await world();
  const added = await w.feature.api.add({ projectPath: HARBOR_FILE, machine: 'agent', start: true });
  assert.ok(added.project, JSON.stringify(added));
  const p = added.project;
  assert.deepEqual({ name: p.name, machine: p.machine, placeIds: p.placeIds, projectPath: p.projectPath, label: p.label }, { name: 'Hollow Game', machine: 'agent', placeIds: [555], projectPath: HARBOR_FILE, label: "Hollow Game's/Hollow Game" });
  assert.equal(p.hostLog, `${ROJO_REMOTE_LOGS_FOLDER}/${p.id}.log`);
  assert.deepEqual(w.remote.calls.map((c) => c.op), ['read', 'start']);
  // Over the Mac's own ssh arguments, the path quoted, never on this PC.
  const start = w.remote.calls[1].script;
  assert.match(start, /cd '\/Users\/alex\/Games\/Hollow Game'\\''s'/);
  assert.match(start, /nohup "\$R" serve '\/Users\/alex\/Games\/Hollow Game'\\''s\/default\.project\.json' --address '127\.0\.0\.1' --port \d+ >> /);
  assert.equal(w.procs.spawned.length, 0, 'no Rojo on this PC');
  await new Promise((r) => setImmediate(r)); // the pid comes back over SSH
  assert.deepEqual(w.remote.serving(), [p.port]);
  await w.feature.servers.refresh();
  const listed = w.feature.api.list()[0];
  assert.equal(listed.state, 'running');
  assert.equal(listed.pid, w.remote.procs.onPort(p.port).pid);
  assert.ok(w.feature.servers.logLines(w.feature.servers.find(p.id).project).some((l) => /\[rojo\] Rojo server listening on port/.test(l)), "the server's last line is copied into the hub's log");
  // A running remote server is checked every ROJO_REMOTE_CHECK_MS, not every pass.
  const checks = () => w.remote.calls.filter((c) => c.op === 'check').length;
  const before = checks();
  await w.feature.servers.refresh();
  assert.equal(checks(), before);
  w.clock.advance(ROJO_REMOTE_CHECK_MS);
  await w.feature.servers.refresh();
  assert.equal(checks(), before + 1);

  // Adding it again is the same project; an added project with no file there says so.
  assert.equal((await w.feature.api.add({ projectPath: HARBOR_FILE, machine: 'agent' })).existing, true);
  assert.match((await w.feature.api.add({ projectPath: '/Users/alex/none.project.json', machine: 'agent' })).error, /no project file at \/Users\/alex\/none\.project\.json on 'agent'/);
  assert.match((await w.feature.api.add({ projectPath: 'relative/x.project.json', machine: 'agent' })).error, /not an absolute path on the host/);
  assert.equal((await w.feature.api.add({ projectPath: HARBOR_FILE, machine: 'nope' })).notFound, true);

  // The Studio on the Mac syncs it there: thisPC, no tunnel.
  const r = await w.call('rojo_connect', { target_studio_id: 'agent:mac', project: 'Hollow Game' });
  assert.equal(r.isError, false, r.text);
  assert.equal(w.feature.leases.holderOf(p.id).link, 'thisPC');
  assert.deepEqual(w.ssh.live(), []);

  // The map puts the project in its host's column, its one line to the Mac's window.
  const map = { hub: 'win', machines: MACHINES.map((m) => ({ id: m.id, label: m.id, projects: [] })), studios: [{ id: 'agent:mac', machine: 'agent', place: { id: 555, name: 'Hollow Game' }, project: '555' }], rojo: w.feature.api.map() };
  assert.equal(map.rojo[0].host, 'agent');
  const model = D.buildModel(map);
  const rows = (id) => model.columns.find((c) => c.id === id).groups.flatMap((g) => g.rows);
  assert.deepEqual(rows('agent').filter((x) => x.kind === 'rojo').map((x) => x.id), [p.id]);
  assert.deepEqual(rows('win').filter((x) => x.kind === 'rojo'), []);
  assert.deepEqual(model.syncs.map(({ link, ...s }) => s), [{ project: p.id, from: p.id, to: 'agent:mac', host: 'agent' }]);
});

test('a Studio on the hub reaches it over an SSH forward from the Mac (ssh -L); any other machine is refused naming ROJO_REMOTE_HOST_LINKS', async () => {
  const w = await world();
  const p = (await w.feature.api.add({ projectPath: HARBOR_FILE, machine: 'agent', start: true })).project;
  const r = await w.call('rojo_connect', { target_studio_id: 'win:harbor', project: 'Hollow Game' });
  assert.equal(r.isError, false, r.text);
  assert.equal(w.feature.leases.holderOf(p.id).link, 'sshTunnel');
  // A local forward over the Mac's own ssh arguments: this PC's port reaches the Mac's.
  assert.deepEqual(w.ssh.liveWithDirection(), [`L 127.0.0.1:${p.port}:127.0.0.1:${p.port}`]);
  assert.deepEqual(w.ssh.runs[0].args, ['-v', '-N', '-o', 'ExitOnForwardFailure=yes', '-L', `127.0.0.1:${p.port}:127.0.0.1:${p.port}`, '-T', 'alex@agent']);
  const entry = w.feature.api.map().find((e) => e.project === p.id);
  assert.deepEqual({ host: entry.host, link: entry.link, tunnel: entry.syncing.tunnel }, { host: 'agent', link: 'sshTunnel', tunnel: { state: 'up' } });
  await w.call('rojo_connect', { target_studio_id: 'win:harbor', action: 'disconnect' });
  assert.deepEqual(w.ssh.live(), [], 'the forward goes with the lease');

  // Kim's PC: two SSH machines apart, refused with why.
  const igloo = await w.call('rojo_connect', { target_studio_id: 'igloo:pc', project: 'Hollow Game' });
  assert.equal(igloo.isError, true);
  assert.match(igloo.text, /hosted on 'agent', and a project hosted there reaches only Studios on 'agent' itself or on the hub 'win'/);
  assert.match(igloo.text, /fixed in code: rojo\.ROJO_REMOTE_HOST_LINKS/);
  const d = w.decisions().find((x) => x.constant === 'rojo.ROJO_REMOTE_HOST_LINKS');
  assert.equal(d.detail.why, "'igloo' is not the hub 'win'");
  // The picker says so too, for the dashboard.
  const picker = w.feature.api.windows(p.id).windows;
  assert.deepEqual(Object.fromEntries(picker.map((x) => [x.target_studio_id, x.allowed ? true : x.reason])), { 'agent:mac': true, 'win:harbor': true, 'igloo:pc': 'rojo.ROJO_REMOTE_HOST_LINKS' });

  // With no link between machines allowed, the hub is refused by the rule.
  w.rules.useValues({ ...VALUES, global: { 'rojo.links.allowed': ['thisPC'] } });
  const hub = await w.call('rojo_connect', { target_studio_id: 'win:harbor', project: 'Hollow Game' });
  assert.equal(hub.isError, true);
  assert.match(hub.text, /rule: /);
  assert.ok(w.decisions().some((x) => x.rule === 'rojo.links.allowed' && x.action === 'refuse' && x.machine === 'win'));
});

test('a remote server survives a gateway restart and is adopted; stop, quit and an unreachable Mac behave', async () => {
  const w = await world();
  const p = (await w.feature.api.add({ projectPath: HARBOR_FILE, machine: 'agent', start: true })).project;
  await new Promise((r) => setImmediate(r));
  const pid = w.remote.procs.onPort(p.port).pid;
  await w.feature.stop(); // a gateway restart: the server keeps running there
  assert.deepEqual(w.remote.serving(), [p.port]);

  const w2 = await world({ dataDir: w.dataDir, remote: w.remote, studios: w.studios });
  await w2.feature.start();
  try {
    const adopted = w2.decisions().find((x) => x.constant === 'rojo.ROJO_ADOPT_ACROSS_RESTARTS');
    assert.equal(adopted.machine, 'agent');
    assert.match(adopted.summary, new RegExp(`pid ${pid}`));
    const again = w2.feature.api.list()[0];
    assert.deepEqual({ id: again.id, machine: again.machine, pid: again.pid, state: again.state, projectPath: again.projectPath, placeIds: again.placeIds }, { id: p.id, machine: 'agent', pid, state: 'running', projectPath: HARBOR_FILE, placeIds: [555] });
    assert.ok(w.remote.calls.some((c) => c.op === 'isrojo'), 'the pid is checked to still be Rojo there');

    // The Mac drops off: its server is not taken for dead; the project says why.
    w.remote.reachable = false;
    w2.clock.advance(ROJO_REMOTE_CHECK_MS);
    await w2.feature.servers.refresh();
    const off = w2.feature.api.list()[0];
    assert.equal(off.pid, pid);
    assert.match(off.detail, /Can't reach 'agent' to check its Rojo server: could not reach 'agent': ssh: connect to host agent port 22: Connection refused/);
    // Removing it then would leave its server running unseen: the project stays, saying why.
    assert.match((await w2.feature.api.remove(p.id)).error, /Could not stop Rojo \(pid \d+\) on 'agent'/);
    assert.equal(w2.feature.api.list()[0].pid, pid);
    w.remote.reachable = true;

    // Stop kills it there (it is still Rojo); start brings it back; quitting stops it.
    assert.equal((await w2.feature.api.act(p.id, 'stop')).project.state, 'stopped');
    assert.deepEqual(w.remote.serving(), []);
    assert.ok(w.remote.calls.some((c) => c.op === 'kill' && c.script.includes(`kill -TERM ${pid}`)));
    await w2.feature.api.act(p.id, 'start');
    await new Promise((r) => setImmediate(r));
    assert.equal(w.remote.serving().length, 1);
    await w2.feature.shutdown({ quit: true });
    assert.deepEqual(w.remote.serving(), []);
  } finally {
    await w2.feature.stop();
  }
});

test('a project is hosted on the Mac only while rojo.mayHost allows it, and only on a Mac', async () => {
  const w = await world({ values: { global: VALUES.global, machines: {} } });
  const out = await w.feature.api.add({ projectPath: HARBOR_FILE, machine: 'agent' });
  assert.equal(out.refused, true);
  assert.equal(out.reason, 'rojo.mayHost');
  assert.deepEqual(w.remote.calls, [], 'nothing reaches the Mac');
  const win = await world({ values: { ...VALUES, machines: { agent: { 'rojo.mayHost': 'yes', 'machines.os': 'windows' } } } });
  assert.match((await win.feature.api.add({ projectPath: HARBOR_FILE, machine: 'agent' })).error, /built for Macs only/);
  const norun = await world({ deps: { run: undefined } });
  assert.match((await norun.feature.api.add({ projectPath: HARBOR_FILE, machine: 'agent' })).error, /no process runner/);
  // A machine paired by code is reached through its app instead (devices-rojo-host.test.mjs), on Windows too: never
  // over SSH, so with no device link it says that, and an app that lacks rojo.* is told to update.
  const paired = await world({ values: { ...VALUES, machines: { agent: { 'rojo.mayHost': 'yes', 'machines.os': 'windows' } } } });
  paired.router.backends.get('agent').machine.transport = { kind: 'device', command: '' };
  assert.match((await paired.feature.api.add({ projectPath: 'C:\\Games\\Hollow\\default.project.json', machine: 'agent' })).error, /no device link, so it cannot reach 'agent' to run Rojo there/);
  const old = await world({ deps: { devices: { call: async () => ({}), offers: () => ({ ok: false, connected: true }) } } });
  old.router.backends.get('agent').machine.transport = { kind: 'device', command: '' };
  assert.equal((await old.feature.api.add({ projectPath: HARBOR_FILE, machine: 'agent' })).error, "The app on 'agent' is too old to host Rojo projects: update it there.");
  assert.equal((await old.feature.api.pickerDetect('agent')).error, "The app on 'agent' is too old to host Rojo projects: update it there.");
  assert.deepEqual([...paired.remote.calls, ...old.remote.calls], [], 'nothing goes over SSH to a machine paired by code');
  // Only numbers and sh-quoted absolute paths ever reach a command there.
  assert.throws(() => scripts.kill(/** @type {*} */ ('1; rm -rf ~')), /not a number/);
  assert.throws(() => checkRemotePath('/a\nb.project.json'), /not an absolute path/);
  assert.match(scripts.read("/x/it's.project.json"), /f='\/x\/it'\\''s\.project\.json'/);
});

test('watching only (observe mode): adding a project on another machine is refused with 409; on this PC it is not gated', async (t) => {
  const g = await startGateway([mockMachine('win'), mockMachine('agent')], { mode: 'observe' });
  t.after(() => g.close());
  const remote = await g.api('POST', '/rojo/projects', { projectPath: HARBOR_FILE, machine: 'agent' });
  assert.equal(remote.status, 409, remote.text);
  assert.match(remote.body.error, /GATEWAY_MODE/);
  const local = await g.api('POST', '/rojo/projects', { projectPath: 'C:/nowhere/x.txt' });
  assert.equal(local.status, 400, 'the hub add answers for itself');
});

test('G9: a remote log line with ANSI colours or control characters comes back intact (base64) and never marks the host unreachable', async () => {
  const w = await world();
  w.remote.lastLine = '\u001b[32mRojo server listening\u001b[0m\ton "port"\\ \u0007done';
  const p = (await w.feature.api.add({ projectPath: HARBOR_FILE, machine: 'agent', start: true })).project;
  await new Promise((r) => setImmediate(r)); // the pid comes back over SSH
  await w.feature.servers.refresh();
  const project = w.feature.servers.find(p.id).project;
  assert.equal(project.unreachable, false, project.detail ?? '');
  assert.equal(w.feature.api.list()[0].state, 'running');
  assert.match(w.remote.calls.find((c) => c.op === 'check').script, /l=\$\(tail -n 1 "\$d"\/'[^']+' 2>\/dev\/null \| cut -c1-300 \| base64 \| tr -d '\\n'\)/);
  const copied = w.feature.servers.logLines(project).find((l) => l.includes('[rojo]'));
  assert.match(copied, /\[rojo\] Rojo server listening\ton "port"\\ \u0007done$/, 'colours stripped, the rest kept as written');
});

test("a remote Mac with no Rojo on PATH runs the gateway app's own; a Rojo on PATH still wins", async (t) => {
  const { spawnSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { tmpDir } = await import('./helpers.mjs');
  const { pickRojo } = await import('../src/features/rojo/remote.js');
  const { ROJO_REMOTE_BUNDLED_ROJO } = await import('../src/constants/rojo.js');
  const { APP_PRODUCT_NAME } = await import('../src/constants/app.js');
  const sh = spawnSync('sh', ['-c', 'echo ok'], { encoding: 'utf8' });
  if (sh.stdout?.trim() !== 'ok') { t.skip('no sh here'); return; }
  const home = tmpDir();
  const exe = (/** @type {string} */ file) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '#!/bin/sh\necho rojo\n'); fs.chmodSync(file, 0o755); }; // not-a-rule: file mode
  // HOME and PATH are set inside sh (a Windows sh is found on the normal PATH); the answer is "<HOME>|<R>".
  const pick = (/** @type {string} */ extra) => {
    const out = spawnSync('sh', ['-c', `HOME=$(cd "$1" && pwd); PATH="$HOME/$2:/usr/bin:/bin"; ${pickRojo}; printf '%s|%s' "$HOME" "$R"`, 'sh', home, extra], { encoding: 'utf8' }).stdout;
    const [h, r] = String(out).split('|');
    return r?.startsWith(h) ? `~${r.slice(h.length)}` : r;
  };
  assert.equal(pick('nowhere'), 'rojo', 'nothing anywhere: plain rojo, so the log says command not found');
  exe(path.join(home, 'Applications', `${APP_PRODUCT_NAME}.app`, ...ROJO_REMOTE_BUNDLED_ROJO.split('/')));
  assert.equal(pick('nowhere'), `~/Applications/${APP_PRODUCT_NAME}.app/${ROJO_REMOTE_BUNDLED_ROJO}`);
  exe(path.join(home, 'bin', 'rojo'));
  assert.equal(pick('bin'), 'rojo', "a Rojo on PATH (a project's Rokit pin) wins");
  fs.rmSync(home, { recursive: true, force: true });
});
