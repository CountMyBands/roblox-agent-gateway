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
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { failedSwap, failedVersion, filesBelow, swapScript, createUpdater, platformKey } from '../app/updater.js';
import { createReleases } from '../app/releases.js';
import { startServer } from '../src/core/server.js';
import { NETWORK_ADMIN_TOKEN_HEADER, NETWORK_DRAINING_HEADER } from '../src/constants/network.js';
import { createGateway } from './closing.mjs';
import { testDeps, tmpDir } from './helpers.mjs';

const temps = [];
const temp = () => { const d = tmpDir(); temps.push(d); return d; };
after(() => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

/** Files from {"folder/name": text}. @param {string} root @param {Record<string, string>} files */
function lay(root, files) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

test('the Windows swap ends an old app that hangs while it quits, and leaves what it opened and any other program alone', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
  const target = temp();
  const exe = path.join(target, 'app.exe');
  fs.copyFileSync(process.execPath, exe);
  const unpacked = lay(temp(), { 'app.exe': 'new' });
  const dir = temp();
  const log = path.join(dir, 'update.log');
  const alive = (/** @type {number} */ pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const swap = (/** @type {number} */ pid) => {
    const file = path.join(dir, 'swap.ps1');
    fs.writeFileSync(file, swapScript({ platform: 'win32', pid, unpacked, target, exe, log, quitWaitMs: 500 }).split('\n').filter((line) => !line.startsWith('Start-Process')).join('\n').replaceAll('/R:5 /W:2', '/R:5 /W:1'));
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { windowsHide: true, encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
  };
  // The stuck app, with a helper of its own (the same exe) and a program it opened (another exe), as a Studio is.
  const idle = 'setInterval(() => {}, 1000)';
  const app = spawn(exe, ['-e', `const { spawn } = require('node:child_process');
    const start = (file) => spawn(file, ['-e', ${JSON.stringify(idle)}], { windowsHide: true, stdio: 'ignore', detached: true }).pid;
    console.log(JSON.stringify([start(process.execPath), start(${JSON.stringify(process.execPath)})]));
    ${idle}`], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  const [helper, opened] = JSON.parse(String((await once(app.stdout, 'data'))[0]));
  try {
    // The pid is another program's by now: not waited for, not ended.
    const other = path.join(temp(), 'other.exe');
    const guarded = swapScript({ platform: 'win32', pid: opened, unpacked, target: path.dirname(other), exe: other, log, quitWaitMs: 500 });
    fs.writeFileSync(path.join(dir, 'other.ps1'), guarded.split('\n').filter((line) => !line.startsWith('Start-Process')).join('\n'));
    assert.equal(spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, 'other.ps1')], { windowsHide: true, timeout: 60_000 }).status, 0);
    assert.ok(alive(opened), "another program's process is left alone");
    assert.doesNotMatch(fs.readFileSync(log, 'utf8'), /so it was ended/);

    swap(Number(app.pid));
    assert.equal(alive(Number(app.pid)), false);
    assert.equal(alive(helper), false, 'its own helper goes with it');
    assert.ok(alive(opened), 'what it opened stays');
    assert.equal(fs.readFileSync(exe, 'utf8'), 'new', 'and the update went in');
    assert.match(fs.readFileSync(log, 'utf8'), /had not exited after 0\.5 s, so it was ended/);
    assert.equal(failedSwap(log), null);
  } finally {
    for (const pid of [app.pid, helper, opened]) try { process.kill(Number(pid)); } catch { /* gone */ }
  }
});

/**
 * A device's app folder, data folder and a new version, with a stand-in app: a copy of node.exe that does what the
 * version's app.asar says. Every start is a line in starts.txt. The folder names are not ASCII, as a person's can be.
 */
function standIn() {
  const root = path.join(temp(), 'Jörg [1]');
  const target = path.join(root, 'app');
  const unpacked = path.join(root, 'new');
  const data = path.join(root, 'data');
  const exe = path.join(target, 'app.exe');
  const version = (/** @type {string} */ name, /** @type {string} */ does) => JSON.stringify({ name, does });
  lay(target, { 'resources/app.asar': version('old', 'ready'), 'gone.dll': 'old', 'Uninstall App.exe': 'installer', 'resources/mine.txt': 'mine' });
  lay(unpacked, { 'resources/app.asar': version('new', 'ready'), 'new.dll': 'new', 'resources/extra/new.txt': 'new' });
  fs.mkdirSync(data);
  fs.copyFileSync(process.execPath, exe);
  fs.copyFileSync(process.execPath, path.join(unpacked, 'app.exe'));
  fs.utimesSync(path.join(unpacked, 'app.exe'), new Date(), new Date());
  const behaviour = path.join(root, 'app.cjs');
  fs.writeFileSync(behaviour, `const fs = require('node:fs'), path = require('node:path');
    if (path.basename(process.execPath) === 'app.exe') {
      const app = JSON.parse(fs.readFileSync(path.join(path.dirname(process.execPath), 'resources', 'app.asar'), 'utf8'));
      const data = process.env.STAND_IN_DATA;
      fs.appendFileSync(path.join(data, 'starts.txt'), app.name + '\\n');
      const run = { pid: process.pid, startedAt: new Date().toISOString() };
      const write = () => fs.writeFileSync(path.join(data, 'app-run.json'), JSON.stringify(run));
      const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
      write();
      if (app.does === 'crash') process.exit(3);
      if (app.does === 'slow') sleep(4000);
      if (app.does === 'stopped') run.stopped = { at: run.startedAt, how: 'quit', by: 'the tray menu' }; else run.readyAt = new Date().toISOString();
      write();
      sleep(app.does === 'slow' ? 1000 : 0);
      process.exit(0);
    }`);
  const log = path.join(data, 'update.log');
  const text = (/** @type {string} */ file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
  return {
    target, unpacked, data, exe, log, version,
    previous: path.join(data, 'previous'),
    starts: () => text(path.join(data, 'starts.txt')).split('\n').filter(Boolean),
    asar: () => JSON.parse(text(path.join(target, 'resources', 'app.asar'))).name,
    /** The swap, its last step included: the stand-in starts with no window. */
    swap() {
      const script = swapScript({ platform: 'win32', pid: spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid, unpacked, target, exe, log, version: '3.2.0', previous: path.join(data, 'previous'), runRecord: path.join(data, 'app-run.json'), remove: ['gone.dll'] });
      const file = path.join(data, 'swap.ps1');
      fs.writeFileSync(file, `\uFEFF${script.replaceAll('Start-Process -FilePath', 'Start-Process -WindowStyle Hidden -FilePath').replaceAll('/R:5 /W:2', '/R:1 /W:1')}`);
      const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { windowsHide: true, encoding: 'utf8', timeout: 90_000, env: { ...process.env, STAND_IN_DATA: data, NODE_OPTIONS: `--require "${behaviour.replaceAll('\\', '/')}"` } });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stderr, '');
    },
    /** @param {string[]} want */
    async started(want) {
      const until = Date.now() + 60_000;
      while (this.starts().length < want.length && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 100));
      assert.deepEqual(this.starts(), want);
    },
  };
}
const OLD_FILES = ['Uninstall App.exe', 'app.exe', 'gone.dll', 'resources/app.asar', 'resources/mine.txt'];
const NEW_FILES = ['Uninstall App.exe', 'app.exe', 'new.dll', 'resources/app.asar', 'resources/extra/new.txt', 'resources/mine.txt'];
const windowsOnly = { skip: process.platform !== 'win32' && 'Windows only' };

test('the Windows swap, run for real: a new app that ends before it is ready goes out again whole, the old one opens, and the next good version keeps one previous version', windowsOnly, async () => {
  const app = standIn();
  const oldExe = fs.statSync(app.exe).mtimeMs;
  lay(app.unpacked, { 'resources/app.asar': app.version('new', 'crash') });
  app.swap();
  await app.started(['new', 'old']);
  assert.deepEqual(filesBelow(app.target), OLD_FILES, 'what the new version added is gone, what it removed is back, the rest was never touched');
  assert.equal(app.asar(), 'old');
  assert.equal(fs.statSync(app.exe).mtimeMs, oldExe);
  assert.equal(failedVersion(app.log), '3.2.0');
  const told = String(failedSwap(app.log));
  assert.match(told, /update failed: 3\.2\.0 ended before it was ready \(exit code 3\); putting the old app back$/);
  assert.equal(failedSwap(app.log), null, 'told once');
  assert.equal(failedVersion(app.log), '3.2.0', 'and still known');

  lay(app.unpacked, { 'resources/app.asar': app.version('newer', 'ready') });
  app.swap();
  await app.started(['new', 'old', 'newer']);
  assert.deepEqual(filesBelow(app.target), NEW_FILES);
  assert.deepEqual(filesBelow(app.previous), ['app.exe', 'gone.dll', 'resources/app.asar'], "only the app's own old files, never the uninstaller or the person's");
  assert.equal(failedVersion(app.log), null);

  lay(app.unpacked, { 'resources/app.asar': app.version('newest', 'ready') });
  app.swap();
  assert.equal(app.asar(), 'newest');
  assert.equal(JSON.parse(fs.readFileSync(path.join(app.previous, 'resources', 'app.asar'), 'utf8')).name, 'newer', 'one previous version, the last one');
  assert.ok(!fs.existsSync(path.join(app.previous, 'gone.dll')));
});

test('the Windows swap, run for real: a slow start, and an app its person quit while it started, are not failures', windowsOnly, async () => {
  const app = standIn();
  for (const does of ['slow', 'stopped']) {
    lay(app.unpacked, { 'resources/app.asar': app.version(does, does) });
    app.swap();
    assert.equal(app.asar(), does);
  }
  await app.started(['slow', 'stopped']);
  assert.equal(failedSwap(app.log), null);
});

test('the Windows swap, run for real: a file nothing can replace puts the old app back; a program still running from the folder is replaced and runs on', windowsOnly, async () => {
  const app = standIn();
  const held = path.join(app.target, 'resources', 'held.txt');
  lay(app.target, { 'resources/held.txt': 'old' });
  lay(app.unpacked, { 'resources/held.txt': 'newer' });
  const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$f = [IO.File]::Open('${held}', 'Open', 'Read', 'Read'); 'held'; [void][Console]::In.ReadLine(); $f.Close()`], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const gone = once(holder, 'exit');
  try {
    await once(holder.stdout, 'data');
    app.swap();
    await app.started(['old']);
    assert.deepEqual(filesBelow(app.target), [...OLD_FILES.slice(0, 4), 'resources/held.txt', 'resources/mine.txt']);
    assert.equal(app.asar(), 'old');
    assert.match(String(failedSwap(app.log)), /in use: resources\\held\.txt .*update failed: 3\.2\.0 could not be copied; putting the old app back/);
  } finally { holder.stdin.end('\n'); await gone; }

  const server = path.join(app.target, 'resources', 'rojo.exe');
  fs.copyFileSync(process.execPath, server);
  lay(app.unpacked, { 'resources/rojo.exe': 'new' });
  const running = spawn(server, ['-e', "console.log('up'); setInterval(() => {}, 1000)"], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  const ended = once(running, 'exit');
  try {
    await once(running.stdout, 'data');
    app.swap();
    assert.equal(failedSwap(app.log), null);
    assert.equal(fs.readFileSync(server, 'utf8'), 'new');
    assert.equal(fs.readFileSync(held, 'utf8'), 'newer');
    assert.equal(running.exitCode, null, 'it still runs');
    assert.equal(filesBelow(app.target).filter((f) => f.endsWith('.rag-replaced')).length, 1);
  } finally { running.kill(); await ended; }
  app.swap();
  assert.deepEqual(filesBelow(app.target).filter((f) => f.endsWith('.rag-replaced')), [], 'gone at the next update');
});

const shell = spawnSync('sh', ['-c', 'exit 0'], { windowsHide: true }).status === 0;
test("the Mac's swap, run with stand-ins for open, ditto and ps: a new app that ends before it is ready goes out, one that is slow or stopped stays", { skip: !shell && 'needs sh' }, () => {
  const root = temp();
  const posix = (/** @type {string} */ file) => file.replaceAll('\\', '/');
  const target = path.join(root, 'A.app');
  const data = path.join(root, 'data');
  const bin = path.join(root, 'bin');
  lay(bin, {
    ditto: '#!/bin/sh\n[ -d "$1" ] || exit 1\ncp -R "$1" "$2"\n',
    ps: '#!/bin/sh\nexit 0\n',
    // What the app in the bundle does, for as long as open -W waits for it.
    open: `#!/bin/sh
[ "$1" = -W ] && shift
does=$(cat "$1/does")
echo "$does" >> '${posix(data)}/starts.txt'
record='${posix(data)}/app-run.json'
printf '{"pid":1,"startedAt":"%s"}' "$does" > "$record"
case "$does" in
  crash) exit 0;;
  slow) sleep 2; printf '{"pid":1,"startedAt":"%s","readyAt":"x"}' "$does" > "$record"; sleep 30;;
  stopped) printf '{"pid":1,"startedAt":"%s","stopped":{"how":"quit"}}' "$does" > "$record";;
esac
`,
  });
  for (const f of fs.readdirSync(bin)) fs.chmodSync(path.join(bin, f), 0o755);
  lay(target, { does: 'old' });
  lay(data, { 'app-run.json': '{"pid":1,"startedAt":"before","readyAt":"x"}' });
  const log = path.join(data, 'update.log');
  const swap = (/** @type {string} */ does) => {
    const unpacked = does === 'missing' ? path.join(root, 'nowhere') : lay(path.join(root, does), { does });
    const script = path.join(data, 'swap.sh');
    fs.writeFileSync(script, swapScript({ platform: 'darwin', pid: 99999999, unpacked: posix(unpacked), target: posix(target), exe: posix(path.join(target, 'Contents', 'MacOS', 'A')), log: posix(log), version: '3.2.0', runRecord: posix(path.join(data, 'app-run.json')) }));
    const r = spawnSync('sh', ['-c', `PATH="$(cd '${posix(bin)}' && pwd):$PATH"; . '${posix(script)}'`], { windowsHide: true, encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
    return fs.readFileSync(path.join(target, 'does'), 'utf8');
  };
  assert.equal(swap('crash'), 'old');
  assert.match(String(failedSwap(log)), /update failed: 3\.2\.0 ended before it was ready; putting the old app back$/);
  assert.equal(swap('missing'), 'old');
  assert.match(String(failedSwap(log)), /update failed: 3\.2\.0 could not be copied; putting the old app back$/);
  assert.equal(swap('slow'), 'slow');
  assert.equal(swap('stopped'), 'stopped');
  assert.equal(failedSwap(log), null);
  assert.ok(!fs.existsSync(`${target}.old`));
  assert.deepEqual(fs.readFileSync(path.join(data, 'starts.txt'), 'utf8').trim().split('\n'), ['crash', 'old', 'old', 'slow', 'stopped']);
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
    assert.deepEqual(Object.keys(tray).sort(), ['approvals', 'desktop', 'failures', 'loads', 'machines', 'signIn']);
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

test('updater: an unpacked update waits for the playtests here, not busy meanwhile: another version replaces it, the switch turned off drops it, the tray installs it at once', async () => {
  const dataDir = temp();
  const updates = path.join(dataDir, 'updates');
  let offered = /** @type {string|null} */ ('3.2.0');
  let auto = true;
  let fails = false;
  let quit = 0;
  let off = 0;
  const asked = /** @type {{version: string, end: (go: boolean) => void}[]} */ ([]);
  const ready = [];
  const updater = createUpdater({
    isPackaged: true, version: '3.1.0', hubOrigin: 'http://hub.test', token: () => 't', dataDir, quit: () => { quit++; }, autoInstall: () => auto,
    onAvailable: (o) => ready.push(o),
    testsEnded: (version) => { asked.at(-1)?.end(false); return { waits: true, done: new Promise((resolve) => asked.push({ version, end: resolve })) }; },
    updateOff: () => { off++; asked.at(-1)?.end(false); },
    platform: 'win32', arch: 'x64', execPath: path.join(temp(), 'app.exe'),
    fetch: async (url) => (url.endsWith('/api/updates')
      ? { ok: true, json: async () => ({ latest: offered && { version: offered, assets: [{ platform: 'win32-x64', name: `RAG-${offered}-win32-x64.zip`, sha256: sha('x') }] } }) }
      : { ok: true, status: 200, body: new Response('x').body }),
    run: async (command, args) => {
      if (command === 'tar') lay(args[args.indexOf('-C') + 1], { 'app.exe': '' });
      return fails && command === 'powershell.exe' ? { code: 1, stdout: '', stderr: 'no' } : { code: 0, stdout: '', stderr: '' };
    },
  });
  const waiting = async (/** @type {number} */ n) => { while (asked.length < n) await new Promise((resolve) => setImmediate(resolve)); };

  const first = updater.check();
  await waiting(1);
  assert.deepEqual(ready, [{ version: '3.2.0', waiting: true }], 'the tray offers it');
  assert.ok(fs.existsSync(path.join(updates, 'staging-3.2.0', 'app.exe')), 'unpacked at once');
  assert.equal(await updater.check(), null, 'the same version still waits');
  assert.deepEqual([quit, asked.length, off], [0, 1, 0]);

  offered = '3.2.1';
  const second = updater.check();
  assert.equal(await first, null, 'another version takes its place');
  await waiting(2);
  assert.deepEqual(fs.readdirSync(updates).sort(), ['RAG-3.2.1-win32-x64.zip', 'staging-3.2.1']);
  auto = false;
  assert.equal(await updater.check(), null);
  assert.equal(await second, null, 'switched off: it no longer waits');
  assert.equal(off, 2);

  auto = true;
  const third = updater.check();
  await waiting(3);
  fails = true;
  asked[2].end(true);
  assert.equal(await third, null);
  assert.deepEqual([quit, off], [0, 3], 'the swap did not start: this machine takes test copies again');
  fails = false;

  const fourth = updater.check();
  await waiting(4);
  asked[3].end(true);
  assert.equal(await fourth, '3.2.1', 'the playtests ended');
  assert.equal(quit, 1);

  const fifth = updater.check();
  await waiting(5);
  assert.equal(await updater.check({ install: true }), '3.2.1', "the tray's pick waits for nothing");
  asked[4].end(true);
  assert.equal(await fifth, null, 'and it is installed once');
  assert.deepEqual([quit, off], [2, 3]);

  const last = updater.check();
  await waiting(6);
  updater.stop();
  assert.equal(await last, null, 'an app that quits for another reason installs nothing');
  assert.equal(quit, 2);
});

test('updater: a version that did not start here is told once and not installed again by itself; another version is, and the tray can still pick it', async () => {
  const dataDir = temp();
  const updates = path.join(dataDir, 'updates');
  lay(updates, { 'update.log': '**********\n[12/27/2026 10:00:00] waiting for pid 11 to exit\nrobocopy exit code 1\nupdate failed: 3.2.0 ended before it was ready (exit code 1); putting the old app back\n**********\nWindows PowerShell transcript end\n' });
  let offered = '3.2.0';
  let quit = 0;
  /** @type {string[]} */ const told = [];
  /** @type {string[]} */ const lines = [];
  /** @type {string[]} */ const ready = [];
  const exe = 'app.exe';
  const make = () => createUpdater({
    isPackaged: true, version: '3.1.0', hubOrigin: 'http://hub.test', token: () => 't', dataDir, quit: () => { quit++; }, log: (l) => lines.push(l), onBlocked: (t) => told.push(t), onAvailable: (o) => ready.push(o.version),
    platform: 'win32', arch: 'x64', execPath: path.join(temp(), exe),
    fetch: async (url) => (url.endsWith('/api/updates')
      ? { ok: true, json: async () => ({ latest: { version: offered, assets: [{ platform: 'win32-x64', name: `RAG-${offered}-win32-x64.zip`, sha256: sha('x') }] } }) }
      : { ok: true, status: 200, body: new Response('x').body }),
    run: async (command, args) => { if (command === 'tar') lay(args[args.indexOf('-C') + 1], { [exe]: '' }); return { code: 0, stdout: '', stderr: '' }; },
  });
  for (let i = 0; i < 2; i++) {
    const updater = make();
    updater.start();
    try {
      assert.equal(await updater.check(), null);
      assert.equal(await updater.check(), null);
    } finally { updater.stop(); }
  }
  assert.equal(quit, 0);
  assert.equal(told.length, 1, 'once, not at every start or check');
  assert.match(told[0], /^Update 3\.2\.0 did not install here, so this machine stays on 3\.1\.0 until a different version is offered .*exit code 1\); putting the old app back$/);
  assert.equal(lines.filter((l) => /did not install here before/.test(l)).length, 2, 'the log says it once a start');
  assert.deepEqual([...new Set(ready)], ['3.2.0'], 'the tray offers it');
  assert.equal(await make().check({ install: true }), '3.2.0');
  offered = '3.2.1';
  assert.equal(await make().check(), '3.2.1');
  const script = fs.readFileSync(path.join(updates, 'swap.ps1'), 'utf8');
  assert.ok(script.startsWith('\uFEFF'), 'Windows PowerShell reads it as UTF-8');
  assert.match(script, /3\.2\.1 ended before it was ready/);
  // Back to an older version (the hub's own): it may not say it is ready, so its start is not judged.
  offered = '3.0.9';
  assert.equal(await make().check(), '3.0.9');
  assert.doesNotMatch(fs.readFileSync(path.join(updates, 'swap.ps1'), 'utf8'), /ended before it was ready/);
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
