// The scripts that release and update the app: latest.json (release-manifest.mjs), the new build's place while another
// program holds the old one (dist-swap.mjs), the start that lets the app outlive the shell that started it and says
// whether it really came up (start-app.mjs), and the Mac signature a release brings, which the app leaves alone
// (app/macSigning.js, app/mac/sign-app.sh). Nothing is built, signed or started: the runners are fakes.
import './temp.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureStableSignature, signatureStatus, isDeveloperId } from '../app/macSigning.js';
import { heldNote, installBuild } from '../scripts/dist-swap.mjs';
import { writeManifest } from '../scripts/release-manifest.mjs';
import { START_MARK, commandLine, psStartApp, startApp, startVerdict, startedText } from '../scripts/start-app.mjs';
import { decodePowerShell } from '../src/machines/hosts/common.js';

test('writeManifest: every app zip with its platform, size and SHA-256; other files ignored', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-manifest-'));
  try {
    fs.writeFileSync(path.join(dir, 'RAG-3.0.185-win32-x64.zip'), 'win bytes');
    fs.writeFileSync(path.join(dir, 'RAG-3.0.185-darwin-arm64.zip'), 'mac bytes!');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
    const m = await writeManifest(dir, '3.0.185', 'abc123', new Date('2026-12-07T12:00:00Z'));
    assert.equal(m.version, '3.0.185');
    assert.equal(m.commit, 'abc123');
    assert.equal(m.publishedAt, '2026-12-07T12:00:00.000Z');
    assert.deepEqual(m.assets.map((a) => [a.platform, a.size]), [['darwin-arm64', 10], ['win32-x64', 9]]);
    assert.equal(m.assets[1].sha256, crypto.createHash('sha256').update('win bytes').digest('hex'));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'latest.json'), 'utf8')), m);
    await assert.rejects(writeManifest(dir, '3.0', null), /x\.y\.z/);
    await assert.rejects(writeManifest(fs.mkdtempSync(path.join(os.tmpdir(), 'rag-empty-')), '3.0.1', null), /No app zips/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('while another program holds win-unpacked, the new build runs from a side folder and nothing is removed', async () => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-dist-swap-'));
  const live = path.join(dist, 'win-unpacked');
  fs.mkdirSync(path.join(live, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(live, 'resources', 'app.asar'), 'old build');
  const next = path.join(dist, 'next', 'win-unpacked');
  fs.mkdirSync(next, { recursive: true });
  fs.writeFileSync(path.join(next, 'app.exe'), 'new');
  let clock = 0;
  const rename = (from, to) => { if (from === live) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); fs.renameSync(from, to); };
  const placed = await installBuild(live, next, 'abc1234', { rename, now: () => clock, sleep: async (ms) => { clock += ms; }, waitMs: 1000 });
  assert.deepEqual(placed, { dir: `${live}-abc1234`, aside: null, held: 'EBUSY' });
  assert.equal(fs.readFileSync(path.join(live, 'resources', 'app.asar'), 'utf8'), 'old build');
  assert.equal(fs.readFileSync(path.join(`${live}-abc1234`, 'app.exe'), 'utf8'), 'new');
  assert.match(heldNote(live, 'EBUSY', placed.dir), /runs from win-unpacked-abc1234 instead; nothing was removed/);
});

// 2026-12-12: the hub an update started died with the agent's shell, whose job object it was in.
test('start-app: the app is started through WMI, in no job of this shell, with the command line and folder decoded inside the script, never parsed', () => {
  const calls = [];
  const exe = 'C:\\Apps\\Roblox Agent Gateway\\dist\\win-unpacked\\Roblox Agent Gateway.exe';
  const started = startApp({
    exe, cwd: 'C:\\Apps\\Roblox Agent Gateway', viaWmi: true,
    runSync: (cmd, args, o) => { calls.push({ cmd, args, o }); return { status: 0, stdout: `noise\r\n${START_MARK}{"code":0,"pid":777}\r\n` }; },
    spawnDetached: () => { throw new Error('no detached start when WMI works'); },
  });
  assert.deepEqual(started, { how: 'wmi', pid: 777 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'powershell.exe');
  assert.equal(calls[0].o.windowsHide, true, 'no console window on the desktop');
  const script = decodePowerShell(calls[0].args.at(-1));
  assert.match(script, /Invoke-CimMethod -ClassName Win32_Process -MethodName Create/);
  assert.ok(!script.includes('Roblox Agent Gateway.exe'), 'the path is base64 inside the script, not code');
  assert.equal(script, psStartApp(commandLine(exe, ['--hidden']), 'C:\\Apps\\Roblox Agent Gateway'));
  assert.equal(commandLine(exe, ['--hidden']), `"${exe}" --hidden`);
  assert.match(startedText(started), /through WMI \(pid 777\); it is in no job of this shell/);
});

test('startVerdict: up only when the app that was started says its start finished and still runs (2026-12-13 17:02Z)', () => {
  const since = '2026-12-13T17:02:24.000Z';
  const rec = { pid: 50456, version: '3.0.217', mode: 'hub', startedAt: '2026-12-13T17:02:25.782Z', aliveAt: '2026-12-13T17:02:25.782Z' };
  const v = (record, alive = true, pid = 50456) => startVerdict(record, { pid, since, alive });
  assert.equal(v(rec).state, 'starting', 'begun, not finished');
  assert.deepEqual(v({ ...rec, exited: { at: '2026-12-13T17:02:41.397Z', code: 0 } }, false), { state: 'failed', text: 'the new app (pid 50456) exited with code 0 at 2026-12-13T17:02:41.397Z, while starting' });
  assert.equal(v({ ...rec, readyAt: '2026-12-13T17:02:31.000Z' }).state, 'ready');
  assert.match(v({ ...rec, readyAt: '2026-12-13T17:02:31.000Z' }, false).text, /process is gone with no exit in its run record: it was killed or crashed/);
  assert.match(v({ ...rec, stopped: { at: 'x', how: 'stop', by: 'the tray menu' } }).text, /stopped at x \(stop, asked by the tray menu\)/);
  assert.equal(v({ ...rec, startedAt: '2026-12-13T16:06:00.000Z', readyAt: '2026-12-13T16:06:05.000Z' }).state, 'starting', 'the run before is not this start');
  assert.equal(v({ ...rec, readyAt: 'x' }, true, 777).state, 'starting', 'another pid is not this start');
  assert.match(v(null, false).text, /ended before it began its start/);
  assert.equal(v({ ...rec, readyAt: 'x' }, true, 0).state, 'ready', 'no pid known: the record alone');
});

// A release signed by its builder Mac's Developer ID (scripts/release-build-mac.sh) keeps its grants by the team, and
// re-signing it would drop Apple's notarization: stable on every Mac, with no identity of its own.
const DEV_ID_REQ = 'identifier "com.robloxagentgateway.app" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = TEAMID1234';
/** The identity an app made for itself on its Mac. */
const OWN_HASH = 'F89B4BC145612AA784040C9EE23961FEE5CA5AE0';

test('a Developer ID release is stable and left alone, with or without an identity on this Mac', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-sign-test-'));
  const dataDir = path.join(root, 'agent-gateway-v3');
  const v2Dir = path.join(root, 'roblox-agent-gateway');
  try {
    assert.equal(isDeveloperId(DEV_ID_REQ), true);
    assert.equal(isDeveloperId(`identifier "com.robloxagentgateway.app" and certificate leaf = H"${OWN_HASH.toLowerCase()}"`), false, 'this Mac\'s own identity is not a Developer ID');
    assert.equal(isDeveloperId('cdhash H"0123abcd"'), false, 'ad-hoc is not');
    assert.equal(isDeveloperId('identifier "x" and anchor apple generic and certificate leaf[subject.CN] = "Apple Development: A (B)"'), false, 'a development certificate is not');
    const calls = [];
    const run = async (cmd, args) => { calls.push([cmd, ...args]); return { code: 0, stdout: '', stderr: cmd === 'codesign' ? `Executable=/x\ndesignated => ${DEV_ID_REQ}\n` : '' }; };
    const status = await signatureStatus({ dataDir, run, bundle: '/Applications/Roblox Agent Gateway.app', v2Dir });
    assert.equal(status.stable, true, 'no identity made on this Mac yet, still stable');
    assert.match(status.detail, /notarized by Apple/);
    const own = path.join(dataDir, 'signing');
    fs.mkdirSync(own, { recursive: true });
    for (const [name, text] of [['identity.sha1', `${OWN_HASH}\n`], ['keychain-password', 'pw'], ['rag-signing.keychain-db', 'kc']]) fs.writeFileSync(path.join(own, name), text);
    const out = await ensureStableSignature({ app: { isPackaged: true, getVersion: () => '3.0.215' }, dataDir, run, platform: 'darwin', bundle: '/Applications/Roblox Agent Gateway.app', v2Dir });
    assert.equal(out.stable, true);
    assert.ok(!out.restarting);
    assert.ok(!calls.some((c) => c[0] === '/bin/sh'), 'no re-sign');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('sign-app.sh leaves a Developer ID bundle as it is, before making or using any identity', () => {
  const sh = fs.readFileSync(path.join(import.meta.dirname, '..', 'app', 'mac', 'sign-app.sh'), 'utf8');
  const guard = sh.indexOf('*"anchor apple generic"*"certificate leaf[subject.OU]"*)');
  assert.ok(guard > 0, 'the Developer ID case is there');
  assert.ok(guard < sh.indexOf('openssl rand'), 'before an identity is made');
  assert.ok(guard < sh.indexOf('codesign --force'), 'before anything is signed');
});
