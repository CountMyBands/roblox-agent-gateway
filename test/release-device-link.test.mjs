// Release builds on a machine reached through its app (src/devices/releaseHost.js in the app, src/machines/releaseBuild.js
// on the hub, scripts/release.mjs's --release-build request): the source in pieces, the build started, its log relayed,
// the zip copied back and its SHA-256 checked. A real hub (createGateway) and a real app (createDeviceClient) on one
// machine, paired by code, sharing one frozen clock (as devices-tunnel.test.mjs). The build itself is a FAKE runner: no npm,
// electron-builder or build script ever runs. The source tar is real (Windows' own tar.exe makes and unpacks it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import fs from 'node:fs';
import path from 'node:path';
import { createGateway } from '../src/core/gateway.js';
import { createDeviceClient } from '../src/devices/client.js';
import { createReleaseHost, runBuild } from '../src/devices/releaseHost.js';
import { buildOverLink, checkReleaseMachine, readReleaseRequest, releaseRequestsFolder, serveReleaseRequest } from '../src/machines/releaseBuild.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { FakePlaceHost, FakeClock } from '../src/machines/placeHostFake.js';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';
import { DEVICES_RELEASE_LOGS_FOLDER, DEVICES_RELEASE_METHODS } from '../src/constants/devices.js';
import { buildRoute, isDevice, macBuilder, prefixLine } from '../scripts/release-lib.mjs';
import { mockMachine, testDeps, tmpDir, waitFor, MOCK } from './helpers.mjs';

const CODE = '626262';
const LINK_CLOCK = new FakeClock();
const CHUNK = 64 * 1024; // pieces small enough that the tar and the zip each take several
const V = '3.0.77';
const SHA = 'abcdef1234567';
const TAR_EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
const sha256 = (/** @type {Buffer} */ b) => crypto.createHash('sha256').update(b).digest('hex');
const quick = { chunkBytes: CHUNK, pollMs: 10 };

/** A source tar (as git archive makes) with the build scripts, a marker and enough bytes for several pieces. @returns {string} */
function sourceTar() {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.writeFileSync(path.join(dir, 'scripts', 'release-build-mac.sh'), '#!/bin/sh\n');
  fs.writeFileSync(path.join(dir, 'scripts', 'release-build-win.mjs'), '// fake\n');
  fs.writeFileSync(path.join(dir, 'marker.txt'), 'this commit');
  fs.writeFileSync(path.join(dir, 'blob.bin'), crypto.randomBytes(5 * CHUNK + 123));
  const out = path.join(tmpDir(), 'src.tar');
  execFileSync(TAR_EXE, ['-cf', out, '-C', dir, '.'], { windowsHide: true });
  return out;
}

/**
 * A fake build: checks the commit was unpacked where the script runs, prints a few lines, writes a zip of several pieces in
 * <cache>/out and prints RELEASE_SHA256 / RELEASE_ZIP as the real scripts do. gate: a promise the build waits for first.
 * @param {{cache: () => string, plans: *[], fail?: string, gate?: Promise<void>, badHash?: boolean}} o
 * @returns {import('../src/devices/releaseHost.js').BuildRunner}
 */
const fakeRunner = (o) => async (plan, onLine) => {
  o.plans.push(plan);
  if (o.gate) await o.gate;
  assert.equal(fs.readFileSync(path.join(plan.cwd, 'marker.txt'), 'utf8'), 'this commit', 'the commit is unpacked where the script runs');
  onLine('[fake] npm ci (package-lock.json changed)');
  onLine('[fake] electron-builder');
  if (o.fail) throw new Error(o.fail);
  const out = path.join(o.cache(), 'out');
  fs.mkdirSync(out, { recursive: true });
  const zip = path.join(out, `RAG-${V}-fake.zip`);
  const bytes = crypto.randomBytes(3 * CHUNK + 7);
  fs.writeFileSync(zip, bytes);
  onLine(`RELEASE_SHA256:${o.badHash ? sha256(Buffer.from('other')) : sha256(bytes)}`);
  onLine(`RELEASE_ZIP:${zip}`);
};

/**
 * A hub and a paired app ('laptop') that builds releases with a fake runner, or an older app with no release.* (release: false).
 * @param {{platform?: string, release?: boolean, fail?: string, gate?: Promise<void>, badHash?: boolean}} [o]
 */
async function linked({ platform = 'win32', release = true, fail, gate, badHash } = {}) {
  const dataDir = tmpDir();
  const gw = await createGateway({
    machines: [mockMachine('win')], dataDir, port: 0, devicePort: 0, mode: 'full',
    deps: testDeps({ addMachines: { randomCode: () => CODE }, devices: { timing: { heartbeatMs: 100, missedHeartbeats: 3, helloTimeoutMs: 500, requestTimeoutMs: 3000 }, now: LINK_CLOCK.now } }),
  });
  const base = gw.url.replace(/\/mcp$/, '');
  const appData = tmpDir();
  const cache = tmpDir();
  /** @type {*[]} */
  const plans = [];
  /** @type {string[]} */
  const lines = [];
  const host = release ? createReleaseHost({ dataDir: appData, cacheDir: cache, platform, execPath: 'app-runtime.exe', run: fakeRunner({ cache: () => cache, plans, fail, gate, badHash }), chunkBytes: CHUNK, log: (l) => lines.push(`Release: ${l}`) }) : null;
  const client = createDeviceClient({
    secrets: new MemorySecretStore(), placeHost: /** @type {*} */ (new FakePlaceHost({ machine: 'laptop', os: platform === 'win32' ? 'windows' : 'mac', remote: false, clock: new FakeClock() })),
    version: '3.0.0-test', hostname: 'laptop', platform, log: (l) => lines.push(l), releaseHost: host,
    timing: { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 3000, missedHeartbeats: 8 }, now: LINK_CLOCK.now, // pairing has this long too: a busy PC needs more than a moment
    studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'laptop-studio' } },
  });
  const close = async () => { await client.stop(); await gw.close(); };
  // Closed when it can't start too: a gateway left running keeps this file from ever ending.
  try {
    const res = await fetch(`${base}/api/devices/pairing`, { method: 'POST', headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() } });
    assert.equal(res.status, 201);
    await client.pair({ hubUrl: `http://127.0.0.1:${gw.devices.listening.port}`, code: CODE });
    client.start();
    await waitFor(() => gw.devices.describe('laptop').connected, 15000, 'the app to connect');
  } catch (e) { await close(); throw e; }
  const work = tmpDir();
  return {
    gw, client, lines, plans, cache, appData, dataDir, work,
    config: () => gw.backends.get('laptop')?.machine,
    /** @param {string} method @param {*} params */
    ask: (method, params) => gw.devices.call('laptop', method, params),
    /** The source put in one piece; its upload id. @param {Buffer} bytes */
    put: async (bytes) => { const upload = crypto.randomBytes(4).toString('hex'); await gw.devices.call('laptop', 'release.put', { upload, index: 0, data: bytes.toString('base64') }); return upload; },
    close,
  };
}

test('a Windows builder through its app: the source in pieces, the build run by the app, its log relayed, the zip back with its SHA-256 checked', async () => {
  const w = await linked();
  try {
    for (const m of DEVICES_RELEASE_METHODS) assert.ok(w.gw.devices.describe('laptop').capabilities.includes(m), `its hello offers ${m}`);
    assert.equal(w.config()?.transport?.kind, 'device');
    const tar = sourceTar();
    const zip = path.join(w.work, 'out.zip');
    /** @type {string[]} */
    const relayed = [];
    const done = await buildOverLink({ devices: w.gw.devices, machine: 'laptop', platform: 'win32-x64', version: V, sha: SHA, tar, zip, onLine: (l) => relayed.push(l), ...quick });
    const bytes = fs.readFileSync(zip);
    assert.deepEqual(done, { sha256: sha256(bytes), size: bytes.length });
    assert.ok(bytes.length > 3 * CHUNK, 'the zip crossed in several pieces');
    // What ran: the app's own runtime as Node, the script from the unpacked commit; never a command from the hub.
    const plan = w.plans[0];
    const incoming = path.join(w.cache, 'incoming');
    assert.deepEqual({ command: plan.command, args: plan.args, cwd: plan.cwd }, { command: 'app-runtime.exe', args: [path.join(incoming, 'scripts', 'release-build-win.mjs'), V, SHA], cwd: incoming });
    assert.equal(plan.env.ELECTRON_RUN_AS_NODE, '1');
    assert.equal(plan.env.NODE_OPTIONS, undefined);
    assert.ok(relayed.includes('[fake] npm ci (package-lock.json changed)') && relayed.includes('[fake] electron-builder'), relayed.join('\n'));
    assert.ok(relayed.some((l) => /^\[hub\] sending the source \(\d+\.\d MB\) to 'laptop'/.test(l)));
    // The app keeps the build's output in its logs folder, and says the start and end in its own log.
    const appLog = fs.readFileSync(path.join(w.appData, ...DEVICES_RELEASE_LOGS_FOLDER, 'build.log'), 'utf8');
    assert.match(appLog, /\[fake\] electron-builder/);
    assert.ok(w.lines.some((l) => /^Release: release build 3\.0\.77 \(abcdef1\) started in /.test(l)), w.lines.join('\n'));
    assert.ok(w.lines.some((l) => /^Release: release build 3\.0\.77 done: RAG-3\.0\.77-fake\.zip/.test(l)), w.lines.join('\n'));
    assert.equal(fs.existsSync(path.join(w.cache, 'source.tar')), false, 'the source tar is gone once built');
  } finally { await w.close(); }
});

test('a Mac builder through its app, from npm run release\'s request: the script in src/ (its node_modules kept), the log and result next to the request', async () => {
  const w = await linked({ platform: 'darwin' });
  try {
    assert.equal(w.config()?.os, 'mac');
    const src = path.join(w.cache, 'src');
    fs.mkdirSync(path.join(src, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(src, 'node_modules', 'kept.txt'), 'kept');
    fs.writeFileSync(path.join(src, 'stale.txt'), 'from the build before');
    const folder = releaseRequestsFolder(w.dataDir);
    fs.mkdirSync(folder, { recursive: true });
    const tar = path.join(w.work, 'src.tar');
    fs.copyFileSync(sourceTar(), tar);
    const zip = path.join(w.work, 'out', 'mac.zip');
    fs.mkdirSync(path.dirname(zip));
    const result = path.join(folder, `${V}-darwin-arm64.json`);
    const file = path.join(folder, `${V}-darwin-arm64.request.json`);
    fs.writeFileSync(file, JSON.stringify({ version: V, sha: SHA, platform: 'darwin-arm64', machine: 'laptop', tar, zip, result }));
    /** @type {string[]} */
    const hubLog = [];
    const said = await serveReleaseRequest({ file, dataDir: w.dataDir, workDir: w.work, devices: w.gw.devices, machineConfig: () => w.config(), log: (l) => hubLog.push(l),
      build: (o) => buildOverLink({ ...o, ...quick }) });
    const bytes = fs.readFileSync(zip);
    assert.deepEqual(JSON.parse(fs.readFileSync(result, 'utf8')), { ok: true, sha256: sha256(bytes), size: bytes.length });
    assert.deepEqual(said, { ok: true, sha256: sha256(bytes), size: bytes.length });
    assert.equal(fs.existsSync(file), false, 'the request is used up');
    assert.match(fs.readFileSync(path.join(folder, `${V}-darwin-arm64.log`), 'utf8'), /\[fake\] npm ci[\s\S]*RELEASE_ZIP:/);
    assert.ok(hubLog.some((l) => /release build 3\.0\.77 \(darwin-arm64\) on 'laptop': done/.test(l)), hubLog.join('\n'));
    const plan = w.plans[0];
    assert.deepEqual({ command: plan.command, args: plan.args, cwd: plan.cwd }, { command: '/bin/sh', args: ['scripts/release-build-mac.sh', V, SHA, w.cache], cwd: src });
    assert.equal(plan.env.ELECTRON_RUN_AS_NODE, undefined);
    assert.equal(fs.readFileSync(path.join(src, 'node_modules', 'kept.txt'), 'utf8'), 'kept');
    assert.equal(fs.existsSync(path.join(src, 'stale.txt')), false, 'the build before is gone but its node_modules');
  } finally { await w.close(); }
});

test('the app refuses a bad version or commit, another platform, a source whose hash or size differs, pieces out of order, and a second build while one runs', async () => {
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise((resolve) => { release = () => resolve(undefined); });
  const w = await linked({ gate });
  try {
    const bytes = crypto.randomBytes(1000);
    const good = { size: bytes.length, sha256: sha256(bytes), version: V, commit: SHA, platform: 'win32-x64' };
    await assert.rejects(w.ask('release.build', { ...good, upload: await w.put(bytes), version: '3.0' }), /not a release version: "3\.0"/);
    await assert.rejects(w.ask('release.build', { ...good, upload: await w.put(bytes), version: '3.0.1; rm -rf /' }), /not a release version/);
    await assert.rejects(w.ask('release.build', { ...good, upload: await w.put(bytes), commit: 'HEAD' }), /not a commit: "HEAD"/);
    await assert.rejects(w.ask('release.build', { ...good, upload: await w.put(bytes), platform: 'darwin-arm64' }), /this machine \(win32\) does not build darwin-arm64/);
    await assert.rejects(w.ask('release.build', { ...good, upload: await w.put(bytes), sha256: sha256(Buffer.from('other')) }), /the source arrived with 1000 bytes and SHA-256 [0-9a-f]{64}, not 1000 and [0-9a-f]{64}: not built/);
    await assert.rejects(w.ask('release.build', { ...good, upload: await w.put(bytes), size: 999 }), /not built/);
    // A refused source is gone: the same upload id finds nothing to build.
    const used = await w.put(bytes);
    await assert.rejects(w.ask('release.build', { ...good, upload: used, size: 1 }), /not built/);
    await assert.rejects(w.ask('release.build', { ...good, upload: used }), /no such source upload/);
    await assert.rejects(w.ask('release.put', { upload: 'ab12', index: 1, data: '' }), /source piece 1 came out of order/);
    await assert.rejects(w.ask('release.put', { upload: '../x', index: 0, data: '' }), /not an upload id/);
    assert.equal(w.plans.length, 0, 'nothing refused reached the build');

    const tar = fs.readFileSync(sourceTar());
    const { job } = await w.ask('release.build', { ...good, size: tar.length, sha256: sha256(tar), upload: await w.put(tar) });
    await waitFor(() => w.plans.length === 1, 5000, 'the build to start');
    await assert.rejects(w.ask('release.put', { upload: 'cd34', index: 0, data: '' }), /a release build \(3\.0\.77\) is still running on this machine/);
    await assert.rejects(w.ask('release.build', { ...good, upload: 'cd34' }), /a release build \(3\.0\.77\) is still running on this machine/);
    assert.equal((await w.ask('release.status', { job, from: 0 })).state, 'running');
    await assert.rejects(w.ask('release.read', { job, offset: 0 }), /the release build is running, with no zip to read/);
    await assert.rejects(w.ask('release.status', { job: 'nope', from: 0 }), /no such release build on this machine/);
    release();
    await waitFor(async () => (await w.ask('release.status', { job, from: 0 })).state === 'done', 5000, 'the build to end');
    // Once it ended the next may come; source bytes that are no tar fail at the unpack, before any build runs.
    const junk = await w.ask('release.build', { ...good, upload: await w.put(bytes) });
    await waitFor(async () => (await w.ask('release.status', { job: junk.job, from: 0 })).state === 'failed', 5000, 'the unpack to fail');
    const ended = await w.ask('release.status', { job: junk.job, from: 0 });
    assert.match(ended.error, /could not unpack the source/);
    assert.match(ended.lines.at(-1), /^release build failed: could not unpack the source/);
    assert.equal(w.plans.length, 1, 'nothing ran for it');
    await assert.rejects(w.ask('release.status', { job, from: 0 }), /no such release build/, 'only the latest build is kept');
  } finally { release(); await w.close(); }
});

test('a build that fails, or prints a zip whose hash is not its own, fails on the hub with the reason; the app logs it', async () => {
  for (const [o, why] of /** @type {const} */ ([[{ fail: 'npm ci exited 1' }, /the build on 'laptop' failed: npm ci exited 1/], [{ badHash: true }, /the build on 'laptop' failed: the zip's SHA-256 is [0-9a-f]{64}, not the [0-9a-f]{64} the build printed/]])) {
    const w = await linked(o);
    try {
      /** @type {string[]} */
      const relayed = [];
      await assert.rejects(buildOverLink({ devices: w.gw.devices, machine: 'laptop', platform: 'win32-x64', version: V, sha: SHA, tar: sourceTar(), zip: path.join(w.work, 'z.zip'), onLine: (l) => relayed.push(l), ...quick }), why);
      assert.ok(relayed.includes('[fake] electron-builder'), 'the log came before the failure');
      assert.ok(w.lines.some((l) => /^Release: release build 3\.0\.77 failed: /.test(l)), w.lines.join('\n'));
    } finally { await w.close(); }
  }
});

test('an app without release.* leaves the hub refusing with "update the app"; an app not connected is unreachable; a machine not reached through its app is refused', async () => {
  const w = await linked({ release: false });
  try {
    assert.equal(w.gw.devices.describe('laptop').capabilities.includes('release.put'), false);
    assert.throws(() => checkReleaseMachine({ machine: 'laptop', config: w.config(), platform: 'win32-x64', devices: w.gw.devices }), /device 'laptop' runs app 3\.0\.0-test, which has no 'release\.put'; update the app there\./);
    const folder = releaseRequestsFolder(w.dataDir);
    fs.mkdirSync(folder, { recursive: true });
    const tar = path.join(w.work, 'src.tar');
    fs.writeFileSync(tar, 'x');
    const result = path.join(folder, 'r.json');
    const ask = () => { const file = path.join(folder, 'q.json'); fs.writeFileSync(file, JSON.stringify({ version: V, sha: SHA, platform: 'win32-x64', machine: 'laptop', tar, zip: path.join(w.work, 'z.zip'), result })); return file; };
    const said = await serveReleaseRequest({ file: ask(), dataDir: w.dataDir, workDir: w.work, devices: w.gw.devices, machineConfig: () => w.config() });
    assert.equal(said.ok, false);
    assert.match(String(said.error), /update the app there/);
    assert.equal(said.unreachable, undefined);
    assert.deepEqual(JSON.parse(fs.readFileSync(result, 'utf8')), said);
    assert.match(fs.readFileSync(path.join(folder, 'r.log'), 'utf8'), /\[hub\] .*update the app there/);

    assert.throws(() => checkReleaseMachine({ machine: 'win', config: w.gw.backends.get('win')?.machine, platform: 'win32-x64', devices: w.gw.devices }), /'win' is not reached through its app/);
    assert.throws(() => checkReleaseMachine({ machine: 'laptop', config: w.config(), platform: 'darwin-arm64', devices: w.gw.devices }), /'laptop' is a Windows PC; it does not build darwin-arm64/);
    const noHub = await serveReleaseRequest({ file: ask(), dataDir: w.dataDir, workDir: w.work, devices: null, unavailable: 'the hub app was not running', machineConfig: () => null });
    assert.deepEqual(noHub, { ok: false, error: "the hub cannot build on 'laptop': the hub app was not running" });

    await w.client.stop();
    await waitFor(() => !w.gw.devices.describe('laptop').connected, 5000, 'the app to go');
    const away = await serveReleaseRequest({ file: ask(), dataDir: w.dataDir, workDir: w.work, devices: w.gw.devices, machineConfig: () => w.config() });
    assert.deepEqual(away, { ok: false, error: "the app on 'laptop' is not connected to the hub", unreachable: true });
  } finally { await w.close(); }
});

test('readReleaseRequest: only a request in the requests folder, a result there, a tar and zip in the release work folder, a plain version, commit, platform and machine', () => {
  const dataDir = tmpDir();
  const work = tmpDir();
  const folder = releaseRequestsFolder(dataDir);
  fs.mkdirSync(folder, { recursive: true });
  const tar = path.join(work, 'src.tar');
  fs.writeFileSync(tar, 'x');
  const good = { version: V, sha: SHA, platform: 'win32-x64', machine: 'laptop', tar, zip: path.join(work, 'z.zip'), result: path.join(folder, 'r.json') };
  let n = 0;
  /** @param {*} body @param {string} [dir] */
  const read = (body, dir = folder) => { const file = path.join(dir, `q${n++}.json`); fs.writeFileSync(file, JSON.stringify(body)); return readReleaseRequest({ file, dataDir, workDir: work }); };
  const r = read(good);
  assert.deepEqual(r, { ...good, log: path.join(folder, 'r.log') });
  assert.throws(() => read(good, tmpDir()), /a release build request must be a \.json file in /);
  assert.throws(() => readReleaseRequest({ file: path.join(folder, '..', 'machines.json'), dataDir, workDir: work }), /must be a \.json file in /);
  assert.throws(() => read({ ...good, result: path.join(dataDir, 'machines.json') }), /result file must be a \.json file in /);
  assert.throws(() => read({ ...good, result: path.join(folder, 'r.txt') }), /result file must be a \.json file in /);
  const refused = (/** @type {*} */ body, /** @type {RegExp} */ why) => assert.throws(() => read(body), (e) => why.test(/** @type {Error} */ (e).message) && /** @type {*} */ (e).result === good.result);
  refused({ ...good, tar: path.join(dataDir, 'rules.json') }, /the request's tar must be in the release work folder/);
  refused({ ...good, tar: path.join(work, '..', 'elsewhere.tar') }, /the request's tar must be in the release work folder/);
  refused({ ...good, zip: path.join(dataDir, 'z.zip') }, /the request's zip must be in the release work folder/);
  refused({ ...good, zip: work }, /the request's zip must be in the release work folder/);
  refused({ ...good, tar: path.join(work, 'missing.tar') }, /the source tar .* is not there/);
  refused({ ...good, version: '3.0.1 && calc' }, /not a release version/);
  refused({ ...good, sha: 'abc' }, /not a commit/);
  refused({ ...good, platform: 'linux-x64' }, /not a release platform/);
  refused({ ...good, machine: '../x' }, /not a machine id/);
  assert.equal(fs.readdirSync(folder).filter((f) => f.startsWith('q')).length, 0, 'every request read is deleted, refused or not');
});

test('release-lib: how a builder is reached comes from its machines.json line; the first Mac through its app builds the Mac app; nothing else builds', () => {
  const hub = { id: 'hubpc', transport: { kind: 'local', command: 'StudioMCP.exe', args: [] } };
  const winApp = { id: 'box', os: 'windows', transport: { kind: 'device', command: '', args: [] } };
  const macApp = { id: 'book', os: 'mac', transport: { kind: 'device', command: '', args: [] } };
  const macSsh = { id: 'laptop', transport: { kind: 'ssh', command: 'ssh.exe', args: ['me@mac', '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP'] } };
  assert.equal(buildRoute(null), 'here');
  assert.equal(buildRoute(undefined), 'here');
  assert.equal(buildRoute(hub), 'here');
  assert.equal(buildRoute(winApp), 'link');
  assert.equal(buildRoute(macApp), 'link');
  assert.throws(() => buildRoute(macSsh), /'laptop' is not reached through its app/);
  assert.throws(() => buildRoute({ id: 'odd', transport: { kind: 'carrier-pigeon' } }), /'odd' is not reached through its app/);
  assert.equal(isDevice(macApp), true);
  assert.equal(isDevice(macSsh), false);
  assert.equal(isDevice(undefined), false);
  assert.equal(macBuilder([hub, winApp, macApp, macSsh])?.id, 'book', 'a Mac paired by code counts');
  assert.equal(macBuilder([hub, macSsh, macApp])?.id, 'book', 'a machine not reached through its app never builds');
  assert.equal(macBuilder([hub, winApp]), undefined, 'a Windows PC through its app is no Mac');
  assert.equal(macBuilder([hub, macApp], 'gone'), undefined, 'a named machine that is not there');
  assert.equal(prefixLine('[mac]', 'npm ci'), '[mac] npm ci');
  assert.equal(prefixLine('[mac]', '[mac] npm ci'), '[mac] npm ci', 'a line the script prefixed is not prefixed again');
  assert.equal(prefixLine('[win]', '[hub] copying'), '[win] [hub] copying');
});

test('the app quits: a running build ends with everything it started, and one still unpacking its source never starts', async () => {
  // The real runner off Windows: its own process group, ended as a tree.
  const child = Object.assign(new EventEmitter(), { pid: 4321, stdout: new PassThrough(), stderr: new PassThrough() });
  /** @type {*} */ let started = null;
  /** @type {*} */ let held = null;
  /** @type {number[]} */ const killed = [];
  const running = runBuild({ command: '/bin/sh', args: ['build.sh'], cwd: '/c', env: {} }, () => {}, (c) => { held = c; }, {
    platform: 'darwin', start: /** @type {*} */ ((/** @type {*[]} */ ...a) => { started = a; return child; }), killTree: async (pid) => { killed.push(pid); child.emit('close', null, 'SIGTERM'); },
  });
  assert.equal(started[2].detached, true);
  await held.kill();
  assert.deepEqual(killed, [4321]);
  await assert.rejects(running, /SIGTERM/);

  // Quitting while the source unpacks: the build is not started once it has.
  const cacheDir = tmpDir();
  /** @type {() => void} */ let unpacked = () => {};
  const waiting = new Promise((resolve) => { unpacked = () => resolve(undefined); });
  let ran = 0;
  const host = createReleaseHost({ dataDir: tmpDir(), cacheDir, platform: 'darwin', unpack: async () => { await waiting; }, run: async () => { ran += 1; } });
  const source = Buffer.from('source');
  host.methods['release.put']({ upload: 'ab', index: 0, data: source.toString('base64') });
  const build = { upload: 'ab', size: source.length, sha256: sha256(source), version: V, commit: SHA, platform: 'darwin-arm64' };
  const { job } = await host.methods['release.build'](build);
  await host.close();
  unpacked();
  const status = () => host.methods['release.status']({ job });
  await waitFor(() => status().state !== 'running', 5000, 'the build to end');
  assert.equal(ran, 0);
  assert.equal(status().state, 'failed');
  assert.match(status().error, /the app is quitting/);
});

test('release.status pages its lines under one piece, so a long log never makes a message too big', async () => {
  const dataDir = tmpDir();
  const cache = tmpDir();
  const many = Array.from({ length: 50 }, (_, i) => `line ${i} ${'x'.repeat(30)}`);
  const host = createReleaseHost({
    dataDir, cacheDir: cache, platform: 'win32', chunkBytes: 200,
    unpack: async () => {},
    run: async (_plan, onLine) => {
      for (const l of many) onLine(l);
      const zip = path.join(cache, 'out', 'z.zip');
      fs.mkdirSync(path.dirname(zip), { recursive: true });
      fs.writeFileSync(zip, 'zip');
      onLine(`RELEASE_SHA256:${sha256(Buffer.from('zip'))}`);
      onLine(`RELEASE_ZIP:${zip}`);
    },
  });
  const bytes = Buffer.from('tar');
  await host.methods['release.put']({ upload: 'aa', index: 0, data: bytes.toString('base64') });
  const { job } = await host.methods['release.build']({ upload: 'aa', size: bytes.length, sha256: sha256(bytes), version: V, commit: SHA, platform: 'win32-x64' });
  await waitFor(() => host.methods['release.status']({ job, from: 0 }).state === 'done', 5000, 'the build');
  /** @type {string[]} */
  const got = [];
  let from = 0;
  let pages = 0;
  for (;;) {
    const s = host.methods['release.status']({ job, from });
    pages++;
    got.push(...s.lines);
    from = s.next;
    if (!s.more) break;
  }
  assert.deepEqual(got.slice(0, many.length), many);
  assert.ok(pages > 5, `several pages (${pages})`);
  assert.deepEqual(host.methods['release.read']({ job, offset: 0 }), { data: Buffer.from('zip').toString('base64') });
  assert.throws(() => host.methods['release.read']({ job, offset: 4 }), /offset 4 is past the zip's 3 bytes/);
});
