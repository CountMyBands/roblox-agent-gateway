// The desktop app's update path and the gateway pieces it adds: the hub's
// release relay (app/releases.js) with a fake release source, the device
// updater (app/updater.js) with a fake hub and a fake runner, the routes the
// app mounts on the gateway (/api/updates, /api/tray, the status "desktop"
// field), and the gateway's drain on close (src/core/server.js). Nothing
// reaches GitHub, nothing is installed, no process starts.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import express from 'express';
import { cannotReplace, compareVersions, failedSwap, findUnpacked, installTarget, swapScript, createUpdater, platformKey } from '../app/updater.js';
import { createReleases, assetFor } from '../app/releases.js';
import { createGateway } from '../src/core/gateway.js';
import { startServer } from '../src/core/server.js';
import { NETWORK_ADMIN_TOKEN_HEADER, NETWORK_DRAINING_HEADER } from '../src/constants/network.js';
import { UPDATES_KEEP_VERSIONS } from '../src/constants/app.js';
import { testDeps, tmpDir } from './helpers.mjs';

const temps = [];
const temp = () => { const d = tmpDir(); temps.push(d); return d; };
after(() => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

test('compareVersions: numeric parts, a leading v, junk sorts lowest', () => {
  assert.equal(compareVersions('1.2.10', '1.2.9'), 1);
  assert.equal(compareVersions('v3.0.1', '3.0.1'), 0);
  assert.equal(compareVersions('2.9.9', '3.0.0'), -1);
  assert.equal(compareVersions('junk', '0.0.1'), -1);
});

test('installTarget and findUnpacked', () => {
  assert.equal(installTarget('/Applications/Roblox Agent Gateway.app/Contents/MacOS/Roblox Agent Gateway', 'darwin'), '/Applications/Roblox Agent Gateway.app');
  assert.equal(installTarget('/usr/local/bin/thing', 'darwin'), null);
  assert.equal(installTarget(path.join('C:', 'Apps', 'RAG', 'app.exe'), 'win32'), path.join('C:', 'Apps', 'RAG'));
  const staging = temp();
  fs.mkdirSync(path.join(staging, 'win-unpacked'));
  fs.writeFileSync(path.join(staging, 'win-unpacked', 'app.exe'), '');
  assert.equal(findUnpacked(staging, 'app.exe', 'win32'), path.join(staging, 'win-unpacked'));
  assert.equal(findUnpacked(staging, 'other.exe', 'win32'), null);
  fs.mkdirSync(path.join(staging, 'Roblox Agent Gateway.app'));
  assert.equal(findUnpacked(staging, 'x', 'darwin'), path.join(staging, 'Roblox Agent Gateway.app'));
});

test('swapScript: waits for the old process, copies, reopens; the Mac keeps the old app until the copy works', () => {
  const mac = swapScript({ platform: 'darwin', pid: 4242, unpacked: '/s/New.app', target: "/Applications/It's.app", exe: '/x', log: '/l', rollback: true, sign: { script: '/d/sign.sh', dir: '/d' } });
  assert.match(mac, /kill -0 4242/);
  assert.match(mac, /mv '\/Applications\/It'\\''s\.app' "\$old"/, 'quoted, and moved aside first');
  assert.match(mac, /putting the old app back/);
  assert.match(mac, /sh '\/d\/sign\.sh'/);
  assert.match(mac, /^open '\/Applications\/It'\\''s\.app'$/m);
  const macNoRollback = swapScript({ platform: 'darwin', pid: 1, unpacked: '/s', target: '/t.app', exe: '/x', log: '/l', rollback: false });
  assert.doesNotMatch(macNoRollback, /putting the old app back/);
  const win = swapScript({ platform: 'win32', pid: 77, unpacked: 'C:\\s', target: "C:\\Apps\\O'Neil", exe: 'C:\\Apps\\app.exe', log: 'C:\\l.txt', rollback: true });
  assert.match(win, /Get-Process -Id 77/);
  assert.match(win, /robocopy 'C:\\s' 'C:\\Apps\\O''Neil'/);
  assert.match(win, /LASTEXITCODE -ge 8/);
  assert.doesNotMatch(swapScript({ platform: 'win32', pid: 1, unpacked: 'a', target: 'b', exe: 'c', log: 'd', rollback: false }), /putting the old app back/);
});

/** A release source like ghReleases, from memory. */
function fakeSource(releases) {
  let current = 0;
  return {
    next() { current = Math.min(current + 1, releases.length - 1); },
    async latest() { const r = releases[current]; return { tag: `v${r.version}`, manifest: r.manifest }; },
    async release(tag) { const r = releases.find((x) => `v${x.version}` === tag); if (!r) throw new Error(`release not found: ${tag}`); return { tag, manifest: r.manifest }; },
    async download(tag, name, dir) { fs.writeFileSync(path.join(dir, name), (releases.find((x) => `v${x.version}` === tag) ?? releases[current]).files[name]); },
  };
}
function release(version, { badHash = false } = {}) {
  const name = `Roblox-Agent-Gateway-${version}-win32-x64.zip`;
  const body = `zip of ${version}`;
  return { version, files: { [name]: body }, manifest: { version, assets: [{ platform: 'win32-x64', name, size: body.length, sha256: badHash ? sha('other') : sha(body) }] } };
}

test('releases: downloads and checks the newest release, keeps a few, refuses a wrong hash', async () => {
  const dataDir = temp();
  const versions = ['3.0.1', '3.0.2', '3.0.3', '3.0.4'].map((v) => release(v));
  const source = fakeSource([...versions, release('3.0.5', { badHash: true })]);
  const entries = [];
  const rel = createReleases({ dataDir, releases: source, log: (e) => entries.push(e) });
  let s = await rel.check();
  assert.equal(s.latest.version, '3.0.1');
  assert.equal(s.lastError, null);
  for (let i = 0; i < 3; i++) { source.next(); s = await rel.check(); }
  assert.equal(s.latest.version, '3.0.4');
  const kept = fs.readdirSync(path.join(dataDir, 'updates'));
  assert.equal(kept.length, UPDATES_KEEP_VERSIONS, `keeps ${UPDATES_KEEP_VERSIONS}: ${kept}`);
  source.next();
  s = await rel.check();
  assert.equal(s.latest.version, '3.0.4', 'a release whose file does not match is not offered');
  assert.match(s.lastError, /SHA-256/);
  assert.equal(assetFor(s.latest, 'win32-x64').name, 'Roblox-Agent-Gateway-3.0.4-win32-x64.zip');
  // A restart picks up what is already downloaded.
  assert.equal(createReleases({ dataDir, releases: null, run: null }).summary().latest.version, '3.0.4');
});

test('UPDATES_DEVICES_MATCH_HUB: the hub offers only the release of its own version, never a newer one CI built since, and keeps it across a restart', async () => {
  const dataDir = temp();
  const source = fakeSource(['3.0.2', '3.0.3', '3.0.4'].map((v) => release(v)));
  source.next(); source.next(); // the newest on GitHub is 3.0.4
  const rel = createReleases({ dataDir, releases: source, hubVersion: '3.0.2' });
  let s = await rel.check();
  assert.equal(s.latest.version, '3.0.2', "the hub's own version, not the newest");
  assert.equal(s.lastError, null);
  s = await rel.check();
  assert.equal(s.latest.version, '3.0.2');
  // A folder of a newer release left from before the pin is never picked on a restart.
  fs.mkdirSync(path.join(dataDir, 'updates', '3.0.9'));
  fs.writeFileSync(path.join(dataDir, 'updates', '3.0.9', 'latest.json'), JSON.stringify(release('3.0.9').manifest));
  assert.equal(createReleases({ dataDir, releases: null, run: null, hubVersion: '3.0.2' }).summary().latest.version, '3.0.2');
  // A hub whose version has no release (a dev run) offers nothing.
  const none = createReleases({ dataDir: temp(), releases: source, hubVersion: '3.0.7' });
  s = await none.check();
  assert.equal(s.latest, null);
  assert.match(s.lastError, /not found/);
});

test('the gateway serves the app: /api/updates, /api/tray and the desktop alert on /api/status', async () => {
  const dataDir = temp();
  const rel = createReleases({ dataDir, releases: fakeSource([release('3.1.0')]) });
  await rel.check();
  let alert = null;
  const gw = await createGateway({ machines: [], dataDir, port: 0, deps: testDeps() }, { desktop: () => alert, releases: rel });
  const base = gw.url.replace(/\/mcp$/, '');
  const admin = { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() };
  try {
    assert.equal((await fetch(`${base}/api/updates`)).status, 401, 'needs a token');
    const updates = await (await fetch(`${base}/api/updates`, { headers: admin })).json();
    assert.equal(updates.latest.version, '3.1.0');
    const file = await fetch(`${base}/api/updates/download/${encodeURIComponent(updates.latest.assets[0].name)}`, { headers: admin });
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('x-sha256'), updates.latest.assets[0].sha256);
    assert.equal(await file.text(), 'zip of 3.1.0');
    assert.equal((await fetch(`${base}/api/updates/download/nope.zip`, { headers: admin })).status, 404);

    assert.equal((await fetch(`${base}/api/tray`)).status, 401);
    const tray = await (await fetch(`${base}/api/tray`, { headers: admin })).json();
    assert.deepEqual(Object.keys(tray).sort(), ['approvals', 'desktop', 'machines', 'signIn']);
    assert.equal(tray.desktop, null);

    let status = await (await fetch(`${base}/api/status`)).json();
    assert.equal(status.desktop, null, 'no alert while the doorway is fine');
    alert = { doorway: { state: 'failed', port: 4747, since: 1, failures: 2, lastError: 'respawn failed' } };
    status = await (await fetch(`${base}/api/status`)).json();
    assert.equal(status.desktop.doorway.state, 'failed');
  } finally {
    await gw.close();
  }
});

test('updater: a newer release from the hub is downloaded, checked, unpacked and swapped in, then the app quits', async () => {
  const dataDir = temp();
  const version = '3.2.0';
  const name = `Roblox-Agent-Gateway-${version}-${platformKey('win32', 'x64')}.zip`;
  const body = 'new app';
  const calls = [];
  let quit = 0;
  const hub = 'http://hub.test:4760';
  const fakeFetch = async (url, o) => {
    calls.push(['fetch', url, o.headers.authorization]);
    if (url === `${hub}/api/updates`) return { ok: true, json: async () => ({ latest: { version, assets: [{ platform: 'win32-x64', name, sha256: sha(body) }] } }) };
    if (url === `${hub}/api/updates/download/${encodeURIComponent(name)}`) return { ok: true, status: 200, body: new Response(body).body };
    return { ok: false, status: 404 };
  };
  const run = async (command, args) => {
    calls.push(['run', command, args[0]]);
    if (command === 'tar') { const staging = args[args.indexOf('-C') + 1]; fs.mkdirSync(path.join(staging, 'win-unpacked')); fs.writeFileSync(path.join(staging, 'win-unpacked', 'Roblox Agent Gateway.exe'), ''); }
    return { code: 0, stdout: '', stderr: '' };
  };
  const updater = createUpdater({
    isPackaged: true, version: '3.1.0', hubOrigin: () => hub, token: async () => 'fake-device-token', dataDir, run, quit: () => { quit++; },
    fetch: fakeFetch, execPath: path.join('C:', 'Apps', 'RAG', 'Roblox Agent Gateway.exe'), platform: 'win32', arch: 'x64', pid: 4321,
  });
  assert.equal(await updater.check(), version);
  assert.equal(quit, 1);
  assert.ok(calls.filter((c) => c[0] === 'fetch').every((c) => c[2] === 'Bearer fake-device-token'));
  assert.deepEqual(calls.filter((c) => c[0] === 'run').map((c) => c[1]), ['tar', 'powershell.exe'], 'unpacked and swapped through the runner');
  const script = fs.readFileSync(path.join(dataDir, 'updates', 'swap.ps1'), 'utf8');
  assert.match(script, /Get-Process -Id 4321/);

  // UPDATES_DEVICES_MATCH_HUB: an older release is installed too when it is the hub's (the Mac on 3.0.105 under a 3.0.102 hub).
  quit = 0;
  const newer = createUpdater({
    isPackaged: true, version: '3.3.0', hubOrigin: () => hub, token: async () => 'fake-device-token', dataDir, run, quit: () => { quit++; },
    fetch: fakeFetch, execPath: path.join('C:', 'Apps', 'RAG', 'Roblox Agent Gateway.exe'), platform: 'win32', arch: 'x64', pid: 4321,
  });
  assert.equal(await newer.check(), version, "moved back to the hub's version");
  assert.equal(quit, 1);

  // The same version, or a dev run: nothing happens.
  const same = createUpdater({ isPackaged: true, version, hubOrigin: hub, token: () => null, dataDir, run, quit: () => { quit++; }, fetch: fakeFetch, platform: 'win32', arch: 'x64' });
  assert.equal(await same.check(), null);
  const dev = createUpdater({ isPackaged: false, version: '0.0.1', hubOrigin: hub, token: () => null, dataDir, run, quit: () => { quit++; }, fetch: fakeFetch, platform: 'win32', arch: 'x64' });
  assert.equal(await dev.check(), null);
  assert.equal(quit, 1);
});

test('updater: with devices.updates.autoInstall off a newer version is only announced; the tray\'s pick (install) installs it (the user, 2026-12-08)', async () => {
  const dataDir = temp();
  const version = '3.2.0';
  const name = `Roblox-Agent-Gateway-${version}-${platformKey('win32', 'x64')}.zip`;
  const body = 'new app';
  const hub = 'http://hub.test:4760';
  const fetched = [];
  const fakeFetch = async (url) => {
    fetched.push(url);
    if (url === `${hub}/api/updates`) return { ok: true, json: async () => ({ latest: { version, assets: [{ platform: 'win32-x64', name, sha256: sha(body) }] } }) };
    if (url === `${hub}/api/updates/download/${encodeURIComponent(name)}`) return { ok: true, status: 200, body: new Response(body).body };
    return { ok: false, status: 404 };
  };
  const ran = [];
  const run = async (command, args) => {
    ran.push(command);
    if (command === 'tar') { const staging = args[args.indexOf('-C') + 1]; fs.mkdirSync(path.join(staging, 'win-unpacked')); fs.writeFileSync(path.join(staging, 'win-unpacked', 'Roblox Agent Gateway.exe'), ''); }
    return { code: 0, stdout: '', stderr: '' };
  };
  let auto = false;
  let quit = 0;
  const ready = [];
  const updater = createUpdater({
    isPackaged: true, version: '3.1.0', hubOrigin: () => hub, token: async () => 't', dataDir, run, quit: () => { quit++; },
    autoInstall: async () => auto, onAvailable: (o) => ready.push(o.version),
    fetch: fakeFetch, execPath: path.join('C:', 'Apps', 'RAG', 'Roblox Agent Gateway.exe'), platform: 'win32', arch: 'x64', pid: 4321,
  });
  assert.equal(await updater.check(), null, 'not installed');
  assert.deepEqual(ready, [version], 'announced as ready');
  assert.deepEqual([ran, quit], [[], 0]);
  assert.ok(!fetched.some((u) => u.includes('/download/')), 'nothing downloaded');
  // The person picks it in the tray: installed whatever the switch says.
  assert.equal(await updater.check({ install: true }), version);
  assert.equal(quit, 1);
  // The switch turned on: the next check installs by itself.
  auto = true;
  assert.equal(await updater.check(), version);
  assert.equal(quit, 2);
  assert.deepEqual(ready, [version]);
});

test('updater: an app macOS runs from a read-only copy (App Translocation) is never swapped; the hub is told once (GUALA 2026-12-12)', async () => {
  // GUALA ran the app where its zip was unzipped: each start the update quit the app, the swap failed and the old app
  // opened again, so its link dropped every 61 s.
  const dataDir = temp();
  const bundle = '/private/var/folders/xy/T/AppTranslocation/3F2A/d/Roblox Agent Gateway.app';
  const fetched = [];
  const blocked = [];
  const updater = createUpdater({
    isPackaged: true, version: '3.0.213', hubOrigin: 'http://hub.test', token: () => 't', dataDir, run: async () => assert.fail('nothing runs'), quit: () => assert.fail('must not quit'),
    onBlocked: (text) => blocked.push(text),
    fetch: async (url) => { fetched.push(url); return { ok: true, json: async () => ({ latest: { version: '3.0.214', assets: [{ platform: 'darwin-arm64', name: 'a.zip', sha256: 'x' }] } }) }; },
    execPath: `${bundle}/Contents/MacOS/Roblox Agent Gateway`, platform: 'darwin', arch: 'arm64',
  });
  assert.equal(await updater.check(), null);
  assert.equal(await updater.check(), null);
  assert.equal(blocked.length, 1, 'told once, not at every check');
  assert.match(blocked[0], /^Update 3\.0\.214 can't install \(this is 3\.0\.213\): macOS runs this app from a read-only copy \(App Translocation\).*move Roblox Agent Gateway\.app into Applications/);
  assert.ok(!fetched.some((u) => u.includes('/download/')), 'nothing downloaded');
});

test('cannotReplace: a folder this user can\'t write blocks the swap; a missing one does not', () => {
  const denied = (/** @type {string} */ code) => () => { throw Object.assign(new Error(code), { code }); };
  assert.match(String(cannotReplace('/Applications/RAG.app', 'darwin', denied('EACCES'))), /^this user can't write \/Applications \(EACCES\)/);
  assert.equal(cannotReplace('/Applications/RAG.app', 'darwin', denied('ENOENT')), null);
  assert.equal(cannotReplace('/Applications/RAG.app', 'darwin', () => {}), null);
  assert.match(String(cannotReplace('/private/var/folders/a/T/AppTranslocation/1/d/RAG.app', 'darwin', () => {})), /App Translocation/);
});

test('failedSwap: the last swap\'s failure is read from update.log once; a good swap is not reported', () => {
  const dir = temp();
  const log = path.join(dir, 'update.log');
  fs.writeFileSync(log, [
    '[Sat Dec 12 21:20:00 2026] waiting for pid 10 to exit', '[Sat Dec 12 21:20:01 2026] updated /Applications/RAG.app',
    '[Sat Dec 12 21:25:40 2026] waiting for pid 11 to exit', 'mv: rename /x/RAG.app to /x/RAG.app.old: Read-only file system',
    '[Sat Dec 12 21:25:41 2026] update failed; putting the old app back', '',
  ].join('\n'));
  assert.match(String(failedSwap(log)), /waiting for pid 11 .*Read-only file system .*update failed; putting the old app back/);
  assert.equal(failedSwap(log), null, 'told once');
  fs.appendFileSync(log, '[Sat Dec 12 21:30:00 2026] waiting for pid 12 to exit\n[Sat Dec 12 21:30:01 2026] updated /Applications/RAG.app\n');
  assert.equal(failedSwap(log), null, 'the last swap worked');
  assert.equal(failedSwap(path.join(dir, 'none.log')), null);
});

test('updater: a download that does not match its hash is thrown away and nothing is swapped', async () => {
  const dataDir = temp();
  const ran = [];
  const updater = createUpdater({
    isPackaged: true, version: '3.1.0', hubOrigin: 'http://hub.test', token: () => 't', dataDir, run: async (c) => { ran.push(c); return { code: 0 }; }, quit: () => assert.fail('must not quit'),
    fetch: async (url) => (url.endsWith('/api/updates')
      ? { ok: true, json: async () => ({ latest: { version: '3.9.0', assets: [{ platform: 'win32-x64', name: 'a.zip', sha256: sha('right') }] } }) }
      : { ok: true, status: 200, body: new Response('wrong').body }),
    execPath: path.join('C:', 'A', 'app.exe'), platform: 'win32', arch: 'x64',
  });
  assert.equal(await updater.check(), null);
  assert.deepEqual(ran, []);
  assert.ok(!fs.existsSync(path.join(dataDir, 'updates', 'a.zip')));
});

test('server drain: a request inside finishes; one that arrives while draining gets 503 and the draining header', async () => {
  const events = [];
  const activity = { decide: () => ({ forAgent: () => 'refused' }), event: (e) => events.push(e), list: () => [] };
  const api = express.Router();
  api.get('/slow', (_req, res) => { setTimeout(() => res.json({ done: true }), 300); });
  api.get('/fast', (_req, res) => { res.json({ fast: true }); });
  const server = await startServer({ rules: /** @type {*} */ ({ get: () => 0 }), router: /** @type {*} */ ({ clients: { close: () => false } }), activity, version: 'test', port: 0, api });
  assert.ok(![4747, 4748, 4750, 4760, 34871].includes(server.port));
  // One connection, two pipelined requests: the second is read only after the drain began.
  const socket = net.connect(server.port, '127.0.0.1');
  await new Promise((resolve) => socket.once('connect', resolve));
  let received = '';
  socket.on('data', (d) => { received += d; });
  const ended = new Promise((resolve) => socket.on('close', resolve));
  socket.write('GET /api/slow HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(server.inflight, 1);
  const closing = server.close({ drainMs: 5000 });
  socket.write('GET /api/fast HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
  await closing;
  await ended;
  assert.match(received, /HTTP\/1\.1 200[\s\S]*"done":true/);
  assert.match(received, new RegExp(`HTTP/1\\.1 503[\\s\\S]*${NETWORK_DRAINING_HEADER}: 1`, 'i'));
  assert.doesNotMatch(received, /"fast":true/, 'the late request was not run');
  assert.ok(events.some((e) => /draining/.test(e.message)));
});

test('server close without a drain is immediate (tests and dev runs)', async () => {
  const server = await startServer({ rules: /** @type {*} */ ({ get: () => 0 }), router: /** @type {*} */ ({ clients: { close: () => false }, status: () => ({}) }), activity: /** @type {*} */ ({ decide: () => ({}), event() {}, list: () => [] }), version: 'test', port: 0 });
  const t = Date.now();
  await server.close();
  assert.ok(Date.now() - t < 1000);
});
