// Release builds on a machine reached through its app (src/devices/releaseHost.js in the app, src/machines/releaseBuild.js
// on the hub, scripts/release.mjs's --release-build request): the source in pieces, the build started, its log relayed,
// the zip copied back and its SHA-256 checked. A real hub (createGateway) and a real app (createDeviceClient) on one
// machine, paired by code, sharing one frozen clock (as devices-tunnel.test.mjs). The build itself is a FAKE runner: no npm,
// electron-builder or build script ever runs. The source tar is real (Windows' own tar.exe makes and unpacks it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createReleaseHost } from '../src/devices/releaseHost.js';
import { buildOverLink } from '../src/machines/releaseBuild.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { FakePlaceHost, FakeClock } from '../src/machines/placeHostFake.js';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';
import { DEVICES_RELEASE_LOGS_FOLDER, DEVICES_RELEASE_METHODS } from '../src/constants/devices.js';
import { createDeviceClient, createGateway } from './closing.mjs';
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
    deps: testDeps({ addMachines: { randomCode: () => CODE }, devices: { timing: { heartbeatMs: 100, missedHeartbeats: 3, helloTimeoutMs: 20_000, requestTimeoutMs: 20_000 }, now: LINK_CLOCK.now } }),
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
    timing: { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 5000, missedHeartbeats: 8 }, now: LINK_CLOCK.now,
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
