// The desktop app's update path: the hub's release relay (app/releases.js) with a fake release source; the device
// updater (app/updater.js) with a fake hub and a fake runner; the swap scripts it writes, run for real on temp folders
// with a stand-in app (swap-stand-in.mjs; two longer ones are in slow/updates.test.mjs); the routes the app mounts on
// the gateway (/api/updates, /api/tray, the status "desktop" field); and the gateway's drain on close
// (src/core/server.js). Nothing reaches GitHub, nothing is installed, no window opens.
import './temp.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import express from 'express';
import { spawnSync } from 'node:child_process';
import { failedSwap, failedVersion, filesBelow, swapScript, createUpdater, platformKey } from '../app/updater.js';
import { createReleases } from '../app/releases.js';
import { startServer } from '../src/core/server.js';
import { NETWORK_ADMIN_TOKEN_HEADER, NETWORK_DRAINING_HEADER } from '../src/constants/network.js';
import { closing, createGateway } from './closing.mjs';
import { sleep, testDeps, waitFor } from './helpers.mjs';
import { NEW_FILES, OLD_FILES, lay, standIn, temp, windowsOnly } from './swap-stand-in.mjs';

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

test('the Windows swap, run for real: a new app that ends before it is ready goes out again whole, the old one opens; a slow start and an app its person quit while it started are not failures, and one previous version is kept', windowsOnly, async () => {
  const app = standIn();
  const oldExe = fs.statSync(app.exe).mtimeMs;
  lay(app.unpacked, { 'resources/app.asar': app.version('new', 'crash') });
  await app.swap();
  await app.started(['new', 'old']);
  assert.deepEqual(filesBelow(app.target), OLD_FILES, 'what the new version added is gone, what it removed is back, the rest was never touched');
  assert.equal(app.asar(), 'old');
  assert.equal(fs.statSync(app.exe).mtimeMs, oldExe);
  assert.equal(failedVersion(app.log), '3.2.0');
  const told = String(failedSwap(app.log));
  assert.match(told, /update failed: 3\.2\.0 ended before it was ready \(exit code 3\); putting the old app back$/);
  assert.equal(failedSwap(app.log), null, 'told once');
  assert.equal(failedVersion(app.log), '3.2.0', 'and still known');

  lay(app.unpacked, { 'resources/app.asar': app.version('slow', 'slow') });
  await app.swap();
  await app.started(['new', 'old', 'slow']);
  assert.deepEqual(filesBelow(app.target), NEW_FILES);
  assert.deepEqual(filesBelow(app.previous), ['app.exe', 'gone.dll', 'resources/app.asar'], "only the app's own old files, never the uninstaller or the person's");
  assert.equal(failedVersion(app.log), null);

  lay(app.unpacked, { 'resources/app.asar': app.version('stopped', 'stopped') });
  await app.swap();
  await app.started(['new', 'old', 'slow', 'stopped']);
  assert.equal(app.asar(), 'stopped');
  assert.equal(failedSwap(app.log), null);
  assert.equal(JSON.parse(fs.readFileSync(path.join(app.previous, 'resources', 'app.asar'), 'utf8')).name, 'slow', 'one previous version, the last one');
  assert.ok(!fs.existsSync(path.join(app.previous, 'gone.dll')));
});

// The step everything above rests on: the app quits right after it, and only the script is left to put the new one in.
test('startSwap really starts a script that runs on after the app that started it has ended', windowsOnly, async () => {
  const dir = path.join(temp(), "It's a PC");
  lay(dir, { 'starter.mjs': `
    import fs from 'node:fs';
    import { startSwap } from ${JSON.stringify(new URL('../app/updater.js', import.meta.url).href)};
    import { createProcessRunner } from ${JSON.stringify(new URL('../src/machines/hosts/run.js', import.meta.url).href)};
    const script = process.argv[2];
    fs.writeFileSync(script, '$app = Get-Process -Id ' + process.pid + ' -ErrorAction SilentlyContinue; if ($app) { $app.WaitForExit() }; Set-Content -LiteralPath (Join-Path $PSScriptRoot done.txt) -Value done');
    await startSwap(createProcessRunner(), script, 'win32');
    process.exit(0);` });
  const r = spawnSync(process.execPath, [path.join(dir, 'starter.mjs'), path.join(dir, 'swap.ps1')], { windowsHide: true, encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 0, r.stderr);
  const done = path.join(dir, 'done.txt');
  await waitFor(() => fs.existsSync(done) && fs.readFileSync(done, 'utf8').trim() === 'done', undefined, 'the script to run after its starter ended');
});

const shell = spawnSync('sh', ['-c', 'exit 0'], { windowsHide: true }).status === 0;
test("the Mac's swap, run with stand-ins for open, ditto and ps: a new app that ends before it is ready goes out, one that is slow or stopped stays", { skip: !shell && 'needs sh' }, () => {
  const root = temp();
  const posix = (/** @type {string} */ file) => file.replaceAll('\\', '/');
  const target = path.join(root, "It's A.app");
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
  slow) sleep 0.5; printf '{"pid":1,"startedAt":"%s","readyAt":"x"}' "$does" > "$record"; sleep 3;;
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
    fs.writeFileSync(script, swapScript({ platform: 'darwin', pid: 99999999, unpacked: posix(unpacked), target: posix(target), exe: posix(path.join(target, 'Contents', 'MacOS', 'A')), log: posix(log), version: '3.2.0', runRecord: posix(path.join(data, 'app-run.json')) }).replaceAll('sleep 0.5', 'sleep 0.1'));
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

test('updater: with auto install off a newer version is only announced; on, it waits for the playtests here, not busy meanwhile: another version replaces it, the switch turned off drops it, the tray installs it at once', async () => {
  const dataDir = temp();
  const updates = path.join(dataDir, 'updates');
  let offered = /** @type {string|null} */ ('3.2.0');
  let auto = false;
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

  assert.equal(await updater.check(), null, 'devices.updates.autoInstall is off: not installed');
  assert.deepEqual(ready.splice(0), [{ version: '3.2.0' }], 'the tray offers it');
  assert.ok(!fs.existsSync(updates), 'nothing downloaded');

  auto = true;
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

test('updater: an app macOS runs from a read-only copy (App Translocation) is never swapped; the hub is told once (2026-12-12)', async () => {
  // A Mac ran the app where its zip was unzipped: each start the update quit the app, the swap failed and the old app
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
  let finish = () => {};
  api.get('/slow', (_req, res) => { finish = () => res.json({ done: true }); });
  api.get('/fast', (_req, res) => { res.json({ fast: true }); });
  const server = closing(await startServer({ rules: /** @type {*} */ ({ get: () => 0 }), router: /** @type {*} */ ({ clients: { close: () => false } }), activity, version: 'test', port: 0, api }));
  assert.ok(![4747, 4748, 4750, 4760, 34871].includes(server.port));
  // One connection, two pipelined requests: the second is read only after the drain began.
  const socket = net.connect(server.port, '127.0.0.1');
  await new Promise((resolve) => socket.once('connect', resolve));
  let received = '';
  socket.on('data', (d) => { received += d; });
  const ended = new Promise((resolve) => socket.on('close', resolve));
  socket.write('GET /api/slow HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
  await waitFor(() => server.inflight === 1, undefined, 'the request to be inside');
  const closed = server.close({ drainMs: 60_000 });
  socket.write('GET /api/fast HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
  // Read by the server in this same process, so it is in long before this is over.
  await sleep(100);
  finish();
  await closed;
  await ended;
  assert.match(received, /HTTP\/1\.1 200[\s\S]*"done":true/);
  assert.match(received, new RegExp(`HTTP/1\\.1 503[\\s\\S]*${NETWORK_DRAINING_HEADER}: 1`, 'i'));
  assert.doesNotMatch(received, /"fast":true/, 'the late request was not run');
  assert.ok(events.some((e) => /draining/.test(e.message)));
});
