// Rojo projects hosted on a machine paired by code, through its app (features/rojo/deviceHost.js on the hub,
// devices/rojoHost.js in the app): what remote.js and picker.js did over SSH on a Mac, as structured rojo.* methods the
// app checks, on a Windows PC or a Mac. One real hub (createGateway) and one real app (createDeviceClient) for the file,
// on one machine, paired by code, sharing one frozen clock (as devices-tunnel.test.mjs), so a busy run never misses a
// heartbeat. The app's Rojo processes are fakes (fakes.js FakeRojoProcesses) and its git a fake runner; its disk is temp
// folders: no Rojo or git is ever started.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { createGateway } from '../src/core/gateway.js';
import { createDeviceClient } from '../src/devices/client.js';
import { createRojoHost } from '../src/devices/rojoHost.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { FakePlaceHost, FakeClock } from '../src/machines/placeHostFake.js';
import { FakeRojoProcesses } from '../src/features/rojo/fakes.js';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';
import { ROJO_LOGS_FOLDER } from '../src/constants/rojo.js';
import { mockMachine, patientFetch, testDeps, tmpDir, waitFor, MOCK } from './helpers.mjs';

const CODE = '515151';
const LINK_CLOCK = new FakeClock();

/** A free port on loopback (taken and let go). */
async function freePort() {
  const s = net.createServer();
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  const { port } = /** @type {*} */ (s.address());
  await new Promise((resolve) => s.close(resolve));
  return port;
}

/** Writes a project file (and its folder) and returns its path. @param {string} file @param {{name?: string, servePlaceIds?: number[]}} [p] */
function project(file, p = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ name: p.name ?? 'project', ...(p.servePlaceIds ? { servePlaceIds: p.servePlaceIds } : {}), tree: { $className: 'DataModel' } }));
  return file;
}

/**
 * The hub and a paired app ('laptop', this machine's own OS) whose app hosts Rojo with fake Rojo processes and a fake git,
 * its home a temp folder.
 */
async function linked() {
  const gw = await createGateway({
    machines: [mockMachine('win')], dataDir: tmpDir(), port: 0, devicePort: 0, mode: 'full',
    deps: testDeps({ addMachines: { randomCode: () => CODE }, devices: { timing: { heartbeatMs: 100, missedHeartbeats: 3, helloTimeoutMs: 20_000, requestTimeoutMs: 20_000 }, now: LINK_CLOCK.now } }),
  });
  const base = gw.url.replace(/\/mcp$/, '');
  const appData = tmpDir();
  const home = tmpDir();
  const procs = new FakeRojoProcesses({ firstPid: 9100 }); // not-a-rule: fake pids
  /** @type {string[][]} */
  const gitRuns = [];
  /** @type {import('../src/machines/hosts/common.js').Run} */
  const run = async (_command, args) => { gitRuns.push(args); return { code: 128, stdout: '', stderr: 'no git here' }; }; // not-a-rule: git's exit code
  /** Where a tunnel's port really is on the app's side (the hub and the app share this machine in a test). @type {Map<number, number>} */
  const ports = new Map();
  /** @type {string[]} */
  const revealed = [];
  const lines = [];
  const host = createRojoHost({ dataDir: appData, processes: procs.adapter(), rojoCommand: 'rojo-fake', run, home, reveal: async (_os, f) => { revealed.push(f); }, log: (l) => lines.push(`Rojo: ${l}`) });
  const client = createDeviceClient({
    secrets: new MemorySecretStore(), placeHost: /** @type {*} */ (new FakePlaceHost({ machine: 'laptop', os: process.platform === 'win32' ? 'windows' : 'mac', remote: false, clock: new FakeClock() })),
    version: '3.0.0-test', hostname: 'laptop', platform: process.platform, log: (l) => lines.push(l), rojoHost: host,
    fetch: patientFetch, formFactor: async () => null, tunnels: { localPort: (port) => ports.get(port) ?? port },
    timing: { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 5000, missedHeartbeats: 8 }, now: LINK_CLOCK.now,
    studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'laptop-studio' } },
  });
  const close = async () => { await client.stop(); await gw.close(); };
  try {
    const res = await fetch(`${base}/api/devices/pairing`, { method: 'POST', headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() } });
    assert.equal(res.status, 201);
    await client.pair({ hubUrl: `http://127.0.0.1:${gw.devices.listening.port}`, code: CODE });
    client.start();
    await waitFor(() => gw.devices.describe('laptop').connected, 15000, 'the app to connect');
    gw.store.set({ by: 'test', rule: 'rojo.mayHost', scope: 'machine', target: 'laptop', value: 'yes' });
  } catch (e) { await close(); throw e; }
  const rojo = gw.features.rojo;
  return {
    gw, lines, procs, home, gitRuns, revealed, ports, rojo, logDir: path.join(appData, ...ROJO_LOGS_FOLDER),
    /** @param {string} method @param {*} params */
    ask: (method, params) => gw.devices.call('laptop', method, params),
    close,
  };
}

/** @type {Awaited<ReturnType<typeof linked>>} */
let w;
before(async () => { w = await linked(); });
after(() => w?.close());

test("the app refuses what it would never serve: a file that is not a project, a relative path, an address but loopback, a log outside its folder; and reads only project files and git's HEAD, stops only Rojo, lists only its home folder and clones no odd link", async () => {
  const folder = path.join(w.home, 'Game');
  const file = project(path.join(folder, 'default.project.json'));
  fs.writeFileSync(path.join(folder, 'notes.txt'), 'secret');
  const start = (/** @type {*} */ o) => w.ask('rojo.start', { file, address: '127.0.0.1', port: 34999, log: 'p.log', ...o }); // not-a-rule: a test port
  await assert.rejects(start({ file: path.join(folder, 'notes.txt') }), /serves only a \.project\.json or \.project\.jsonc file, not notes\.txt/);
  await assert.rejects(start({ file: 'Game/default.project.json' }), /not a full path of a project file on this machine/);
  await assert.rejects(start({ file: `${file}\nx` }), /not a full path/);
  await assert.rejects(start({ address: '0.0.0.0' }), /listens on 127\.0\.0\.1 only, never '0\.0\.0\.0'/);
  await assert.rejects(start({ address: '192.168.1.20' }), /listens on 127\.0\.0\.1 only/);
  await assert.rejects(start({ port: 0 }), /not a port/);
  await assert.rejects(start({ log: '../../evil.log' }), /not a server log name/);
  assert.deepEqual(await start({ file: path.join(folder, 'gone.project.json') }), { error: 'the project file is gone', logDir: w.logDir });
  assert.equal(w.procs.spawned.length, 0, 'nothing was started');

  await assert.rejects(w.ask('rojo.read', { file: path.join(folder, 'notes.txt') }), /answers only a Rojo project file or git's HEAD/);
  assert.match((await w.ask('rojo.read', { file })).text, /DataModel/);
  assert.deepEqual(await w.ask('rojo.read', { file: path.join(folder, '.git', 'HEAD') }), { missing: true });
  assert.deepEqual(await w.ask('rojo.reveal', { folder: path.join(folder, 'nope') }), { ok: false });
  assert.deepEqual(w.revealed, []);

  // It stops only a process that is Rojo.
  const other = w.procs.leftRunning({ port: 1, rojo: false });
  await assert.rejects(w.ask('rojo.kill', { pid: other }), new RegExp(`pid ${other} is not a Rojo process on this machine: not stopped \\(ROJO_KILL_ONLY_REAL_ROJO\\)`));
  await assert.rejects(w.ask('rojo.kill', { pid: '1; rm -rf ~' }), /not a process id/);
  assert.deepEqual(w.procs.killed, [], 'nothing was killed');

  // The "Host a Rojo project here" picker: folders in its own home only, and no link that carries a password or a command reaches git.
  const outside = /** @type {*} */ (await w.rojo.api.pickerList('laptop', tmpDir()));
  assert.deepEqual([outside.refused, outside.reason], [true, 'rojo.ROJO_PICKER_HOME_ONLY'], 'the app checks its own home folder');
  for (const bad of ['https://alex:tok@github.com/alex/x.git', '--upload-pack=touch x', 'file:///etc', 'ext::sh -c touch']) {
    await assert.rejects(w.ask('rojo.picker.clone', { url: bad, folder: '~/Documents/GitHub' }), /not a git link this app clones/, bad);
  }
  assert.deepEqual(w.gitRuns, []);
});

test('a project on a machine paired by code: read, started, checked and stopped there through its app', async () => {
  assert.ok(w.gw.devices.describe('laptop').capabilities.includes('rojo.start'), 'its hello offers rojo.*');
  const folder = path.join(w.home, 'Documents', 'GitHub', 'Hollow-Game');
  const file = project(path.join(folder, 'default.project.json'), { name: 'Hollow Game', servePlaceIds: [555] });
  fs.mkdirSync(path.join(folder, '.git'));
  fs.writeFileSync(path.join(folder, '.git', 'HEAD'), 'ref: refs/heads/main\n');

  const added = await w.rojo.api.add({ projectPath: file, machine: 'laptop', start: true });
  assert.ok(added.project, JSON.stringify(added));
  const p = added.project;
  assert.deepEqual({ name: p.name, machine: p.machine, placeIds: p.placeIds, projectPath: p.projectPath, folderPath: p.folderPath }, { name: 'Hollow Game', machine: 'laptop', placeIds: [555], projectPath: file, folderPath: folder });
  assert.equal(p.label, 'Hollow-Game/Hollow Game', "the label from the folder's name in that machine's path style");

  // Started on the app's machine: its own Rojo, from the project's folder, on loopback at the hub's port.
  await waitFor(() => w.procs.spawned.length === 1, 5000, 'Rojo to start through the app');
  const proc = w.procs.spawned[0];
  assert.deepEqual({ command: proc.command, args: proc.args, cwd: proc.cwd }, { command: 'rojo-fake', args: ['serve', file, '--address', '127.0.0.1', '--port', String(p.port)], cwd: folder });
  // Its log is in the app's own logs folder; the last line is copied into the hub's log at a check.
  fs.mkdirSync(w.logDir, { recursive: true });
  fs.writeFileSync(path.join(w.logDir, `${p.id}.log`), `Rojo server listening on port ${p.port}\n`);
  await waitFor(async () => { await w.rojo.servers.refresh(); return w.rojo.api.list()[0].state === 'running'; }, 5000, 'the project to run');
  const listed = w.rojo.api.list()[0];
  assert.equal(listed.pid, proc.pid);
  assert.equal(listed.hostLog, path.join(w.logDir, `${p.id}.log`));
  const hubProject = w.rojo.servers.find(p.id).project;
  assert.ok(w.rojo.servers.logLines(hubProject).some((l) => /\[rojo\] Rojo server listening on port/.test(l)), "the server's last line is in the hub's log");

  // The Projects drawer: the git branch read there (HEAD only), Open folder shown there.
  assert.equal((await w.rojo.api.info(p.id)).branch, 'main');
  assert.deepEqual(await w.rojo.api.reveal(p.id), { opened: folder, machine: 'laptop' });
  assert.deepEqual(w.revealed, [folder]);

  // Added again: the same project, nothing started twice.
  assert.equal((await w.rojo.api.add({ projectPath: file, machine: 'laptop' })).existing, true);
  assert.equal(w.procs.spawned.length, 1);
  // A file that is not there, or a path that is not absolute, is said so.
  assert.match((await w.rojo.api.add({ projectPath: path.join(w.home, 'none.project.json'), machine: 'laptop' })).error, /There is no project file at .* on 'laptop'/);
  assert.match((await w.rojo.api.add({ projectPath: 'relative/x.project.json', machine: 'laptop' })).error, /not an absolute path on the host/);

  // Stop kills it there (it is still Rojo); start brings it back.
  assert.equal((await w.rojo.api.act(p.id, 'stop')).project.state, 'stopped');
  assert.deepEqual(w.procs.killed, [proc.pid]);
  await w.rojo.api.act(p.id, 'start');
  await waitFor(() => w.procs.spawned.length === 2, 5000, 'Rojo to start again');
  assert.ok(w.lines.some((l) => /started Rojo for .* on 127\.0\.0\.1:\d+ \(pid \d+\)/.test(l)), w.lines.join('\n'));
});

// Last: it ends the hub's own checks of the projects.
test("a Studio on the hub reaches a project served there through the app link's L tunnel, never another machine", async () => {
  // Rojo on the app's machine: a server on loopback the app's end of the tunnel is pointed at (the hub's end listens at
  // the project's port on this same machine in the test).
  const rojoThere = http.createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ projectName: 'Hollow Game', path: req.url })); });
  await new Promise((resolve) => rojoThere.listen(0, '127.0.0.1', resolve));
  const therePort = /** @type {*} */ (rojoThere.address()).port;
  try {
    const file = project(path.join(w.home, 'Hollow-Game', 'default.project.json'), { name: 'Hollow Game' });
    const added = (await w.rojo.api.add({ projectPath: file, machine: 'laptop', start: true })).project;
    // The lease's tunnels set by hand: the polling pass (which reconciles with the leases) is stopped first.
    await w.rojo.servers.shutdown();
    const hubProject = w.rojo.servers.find(added.id).project;
    // A free port for the hub's end, never one a real Rojo on this PC may use.
    hubProject.port = await freePort();
    w.ports.set(hubProject.port, therePort);
    const p = { id: added.id, port: hubProject.port };
    assert.deepEqual(w.rojo.links.choose(hubProject, 'laptop', 'win'), { link: 'appTunnel' }, 'to the hub: the tunnel over the app link');
    assert.ok(w.rojo.links.choose(hubProject, 'laptop', 'elsewhere').refusal, 'never to a third machine');
    await w.rojo.links.reconcile([{ project: p.id, holder: { machine: 'win', link: 'appTunnel', studioId: 'win:harbor' } }]);
    const tunnel = w.rojo.links.list().find((t) => t.machine === 'laptop');
    assert.ok(tunnel, JSON.stringify(w.rojo.links.list()));
    await waitFor(() => w.rojo.links.tunnelState('win', p.port)?.state === 'up', 5000, 'the L tunnel over the app link');
    // A Studio on the hub connects to its own localhost:<port> and reaches Rojo on the app's machine.
    const res = await fetch(`http://127.0.0.1:${p.port}/api/rojo`);
    assert.deepEqual(await res.json(), { projectName: 'Hollow Game', path: '/api/rojo' });
    await w.rojo.links.reconcile([]);
    assert.equal(w.rojo.links.tunnelState('win', p.port), null, 'the tunnel goes with the lease');
  } finally { await new Promise((resolve) => rojoThere.close(resolve)); }
});
