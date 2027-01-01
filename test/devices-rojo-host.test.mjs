// Rojo projects hosted on a machine paired by code, and its "Host a Rojo project here" picker, through its app
// (features/rojo/deviceHost.js on the hub, devices/rojoHost.js in the app): what remote.js and picker.js did over SSH
// on a Mac, as structured rojo.* methods the app checks, on a Windows PC or a Mac. A real hub (createGateway) and a
// real app (createDeviceClient) on one machine, paired by code, sharing one frozen clock (as devices-tunnel.test.mjs),
// so a busy run never misses a heartbeat. The app's Rojo processes are fakes (fakes.js FakeRojoProcesses) and its git
// a fake runner; its disk is temp folders: no Rojo or git is ever started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { createRojoHost } from '../src/devices/rojoHost.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { FakePlaceHost, FakeClock } from '../src/machines/placeHostFake.js';
import { FakeRojoProcesses } from '../src/features/rojo/fakes.js';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';
import { ROJO_LOGS_FOLDER } from '../src/constants/rojo.js';
import { createDeviceClient, createGateway } from './closing.mjs';
import { mockMachine, testDeps, tmpDir, waitFor, MOCK } from './helpers.mjs';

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
 * A hub and a paired app ('laptop', this machine's own OS) whose app hosts Rojo (rojoHost: true, the default) with fake
 * Rojo processes and a fake git, its home a temp folder; or an older app that offers no rojo.* (rojoHost: false).
 * @param {{rojoHost?: boolean, tunnels?: {localPort: (port: number) => number}}} [o]  tunnels: where a tunnel's port really is on
 *   the app's side (the hub and the app share this machine in a test)
 */
async function linked({ rojoHost = true, tunnels } = {}) {
  const gw = await createGateway({
    machines: [mockMachine('win')], dataDir: tmpDir(), port: 0, devicePort: 0, mode: 'full',
    deps: testDeps({ addMachines: { randomCode: () => CODE }, devices: { timing: { heartbeatMs: 100, missedHeartbeats: 3, helloTimeoutMs: 20_000, requestTimeoutMs: 20_000 }, now: LINK_CLOCK.now } }),
  });
  const base = gw.url.replace(/\/mcp$/, '');
  const appData = tmpDir();
  const home = tmpDir();
  const procs = new FakeRojoProcesses({ firstPid: 9100 }); // not-a-rule: fake pids
  /** @type {{command: string, args: string[]}[]} */
  const gitRuns = [];
  /** @type {Map<string, Record<string, string>>} git link → the files a clone gets */
  const repos = new Map();
  /** @type {import('../src/machines/hosts/common.js').Run} */
  const run = async (command, args) => {
    gitRuns.push({ command, args });
    const url = args.at(-2);
    const files = repos.get(url);
    if (!files) return { code: 128, stdout: '', stderr: `fatal: repository '${url}' not found` }; // not-a-rule: git's exit code
    for (const [rel, text] of Object.entries(files)) { const f = path.join(args.at(-1), ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); }
    return { code: 0, stdout: '', stderr: '' };
  };
  /** @type {string[]} */
  const revealed = [];
  const lines = [];
  const host = rojoHost ? createRojoHost({ dataDir: appData, processes: procs.adapter(), rojoCommand: 'rojo-fake', run, home, reveal: async (_os, f) => { revealed.push(f); }, log: (l) => lines.push(`Rojo: ${l}`) }) : null;
  const client = createDeviceClient({
    secrets: new MemorySecretStore(), placeHost: /** @type {*} */ (new FakePlaceHost({ machine: 'laptop', os: process.platform === 'win32' ? 'windows' : 'mac', remote: false, clock: new FakeClock() })),
    version: '3.0.0-test', hostname: 'laptop', platform: process.platform, log: (l) => lines.push(l), rojoHost: host,
    timing: { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 5000, missedHeartbeats: 8 }, now: LINK_CLOCK.now,
    studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'laptop-studio' } },
    ...(tunnels ? { tunnels } : {}),
  });
  const res = await fetch(`${base}/api/devices/pairing`, { method: 'POST', headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() } });
  assert.equal(res.status, 201);
  await client.pair({ hubUrl: `http://127.0.0.1:${gw.devices.listening.port}`, code: CODE });
  client.start();
  await waitFor(() => gw.devices.describe('laptop').connected, 15000, 'the app to connect');
  gw.store.set({ by: 'test', rule: 'rojo.mayHost', scope: 'machine', target: 'laptop', value: 'yes' });
  const rojo = gw.features.rojo;
  return {
    gw, client, lines, procs, home, appData, gitRuns, repos, revealed, rojo, logDir: path.join(appData, ...ROJO_LOGS_FOLDER),
    /** @param {string} method @param {*} params */
    ask: (method, params) => gw.devices.call('laptop', method, params),
    close: async () => { await client.stop(); await gw.close(); },
  };
}

test('a project on a machine paired by code: read, started, checked and stopped there through its app', async () => {
  const w = await linked();
  try {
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
  } finally {
    await w.close();
  }
});

test("a Studio on the hub reaches a project served there through the app link's L tunnel, never another machine", async () => {
  // Rojo on the app's machine: a server on loopback the app's end of the tunnel is pointed at (the hub's end listens at
  // the project's port on this same machine in the test).
  const rojoThere = http.createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ projectName: 'Hollow Game', path: req.url })); });
  await new Promise((resolve) => rojoThere.listen(0, '127.0.0.1', resolve));
  const therePort = /** @type {*} */ (rojoThere.address()).port;
  /** @type {number|null} */
  let projectPort = null;
  const w = await linked({ tunnels: { localPort: (port) => (port === projectPort ? therePort : port) } });
  try {
    const file = project(path.join(w.home, 'Hollow-Game', 'default.project.json'), { name: 'Hollow Game' });
    const added = (await w.rojo.api.add({ projectPath: file, machine: 'laptop', start: true })).project;
    // The lease's tunnels set by hand: the polling pass (which reconciles with the leases) is stopped first.
    await w.rojo.servers.shutdown();
    const hubProject = w.rojo.servers.find(added.id).project;
    // A free port for the hub's end, never one a real Rojo on this PC may use.
    hubProject.port = await freePort();
    projectPort = hubProject.port;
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
  } finally {
    await w.close();
    await new Promise((resolve) => rojoThere.close(resolve));
  }
});

test("the app refuses what it would never serve: a file that is not a project, a relative path, an address but loopback, a log outside its folder; and reads only project files and git's HEAD", async () => {
  const w = await linked();
  try {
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
  } finally {
    await w.close();
  }
});

test('kill and isRojo: the app stops only a process that is Rojo', async () => {
  const w = await linked();
  try {
    const other = w.procs.leftRunning({ port: 1, rojo: false });
    assert.deepEqual(await w.ask('rojo.isRojo', { pid: other }), { rojo: false, alive: true });
    await assert.rejects(w.ask('rojo.kill', { pid: other }), new RegExp(`pid ${other} is not a Rojo process on this machine: not stopped \\(ROJO_KILL_ONLY_REAL_ROJO\\)`));
    await assert.rejects(w.ask('rojo.kill', { pid: '1; rm -rf ~' }), /not a process id/);
    assert.deepEqual(w.procs.killed, [], 'nothing was killed');
    const rojo = w.procs.leftRunning({ port: 2 });
    assert.deepEqual(await w.ask('rojo.kill', { pid: rojo }), { ok: true });
    assert.deepEqual(w.procs.killed, [rojo], 'a Rojo left from before is stopped');
  } finally {
    await w.close();
  }
});
