// npm run release (scripts/release.mjs): the version, when a run builds nothing, what a Mac that was
// asleep still needs, what staging prunes, the SSH command it borrows from machines.json, and latest.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUILDERS_FILE, highestTagVersion, isThisPC, macBuilder, missingPlatforms, nextVersion, planRelease, pruneList, releaseBuilders, sshFor, summaryLine, tagVersion, winBuildCommand, winZipCommand, zipName } from '../scripts/release-lib.mjs';
import { writeManifest } from '../scripts/release-manifest.mjs';

test('nextVersion: one past the highest tag of this major.minor, local or on GitHub; numbers, not text', () => {
  assert.equal(nextVersion(['v3.0.9', 'v3.0.184', 'v3.0.99', 'v2.0.500', 'v3.1.7', 'nightly', ''], '3.0'), '3.0.185');
  assert.equal(nextVersion([], '3.0'), '3.0.1');
  assert.equal(nextVersion(['v3.1.2'], '3.0'), '3.0.1');
  assert.throws(() => nextVersion([], '3'), /major\.minor/);
});

test('tag helpers: only vX.Y.Z tags count, the highest on a commit wins', () => {
  assert.equal(tagVersion('v3.0.184'), '3.0.184');
  assert.equal(tagVersion('3.0.184'), null);
  assert.equal(tagVersion('v3.0.184-rc'), null);
  assert.equal(highestTagVersion(['v3.0.9', 'v3.0.10', 'keep']), '3.0.10');
  assert.equal(highestTagVersion([]), null);
  assert.equal(zipName('3.0.185', 'darwin-arm64'), 'RAG-3.0.185-darwin-arm64.zip');
});

test('planRelease: a released commit is reused, an unchanged app is skipped, anything else is a new version', () => {
  const next = () => '3.0.185';
  assert.deepEqual(planRelease({ headVersion: '3.0.184', lastVersion: '3.0.184', shippableChanged: true, next }), { action: 'reuse', version: '3.0.184' });
  assert.deepEqual(planRelease({ headVersion: null, lastVersion: '3.0.184', shippableChanged: false, next }), { action: 'skip', version: '3.0.184' });
  assert.deepEqual(planRelease({ headVersion: null, lastVersion: '3.0.184', shippableChanged: false, force: true, next }), { action: 'new', version: '3.0.185' });
  assert.deepEqual(planRelease({ headVersion: null, lastVersion: '3.0.184', shippableChanged: true, next }), { action: 'new', version: '3.0.185' });
  assert.deepEqual(planRelease({ headVersion: null, lastVersion: null, shippableChanged: false, next }), { action: 'new', version: '3.0.185' });
  let asked = 0;
  planRelease({ headVersion: '3.0.184', lastVersion: null, shippableChanged: true, next: () => { asked++; return 'x'; } });
  assert.equal(asked, 0, 'no GitHub tag listing when the commit already has its version');
});

test('missingPlatforms: a run after the Mac slept builds only the Mac', () => {
  const both = ['win32-x64', 'darwin-arm64'];
  assert.deepEqual(missingPlatforms(both, null), both);
  assert.deepEqual(missingPlatforms(both, { assets: [{ platform: 'win32-x64' }] }), ['darwin-arm64']);
  assert.deepEqual(missingPlatforms(both, { assets: [{ platform: 'win32-x64' }, { platform: 'darwin-arm64' }] }), []);
});

test('pruneList: keeps the newest UPDATES_KEEP_VERSIONS and the one just staged, ignores half-moved folders', () => {
  assert.deepEqual(pruneList(['3.0.174', '3.0.184', '3.0.185', '3.0.185.partial', '3.0.9'], 2, '3.0.185'), ['3.0.9', '3.0.174']);
  assert.deepEqual(pruneList(['3.0.184', '3.0.190'], 1, '3.0.185'), ['3.0.184']);
  assert.deepEqual(pruneList(['3.0.185'], 0, '3.0.185'), []);
  assert.deepEqual(pruneList(['3.0.170', '3.0.184', '3.0.185', '3.0.186'], 2, ['3.0.186', '3.0.170']), ['3.0.184'], 'a rolled-back hub keeps its own version');
  assert.deepEqual(pruneList(['3.0.184', '3.0.185', '3.0.186'], 2, ['3.0.186', null]), ['3.0.184']);
});

test("sshFor: machines.json's SSH command for the Mac without its remote StudioMCP command", () => {
  const mac = { id: 'agent', transport: { kind: 'ssh', command: 'ssh.exe', args: ['-T', '-i', 'key', '-o', 'BatchMode=yes', 'me@mac', '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP'] } };
  assert.deepEqual(sshFor(mac), { command: 'ssh.exe', args: ['-T', '-i', 'key', '-o', 'BatchMode=yes', 'me@mac'] });
  assert.throws(() => sshFor({ id: 'win', transport: { kind: 'local', command: 'StudioMCP.exe', args: [] } }), /not reached over SSH/);
  assert.throws(() => sshFor(undefined), /not reached over SSH/);
});

test('macBuilder: the named machine, else the first Mac reached over SSH (no machine name in code)', () => {
  const win = { id: 'pc', transport: { kind: 'local', command: 'StudioMCP.exe', args: [] } };
  const winSsh = { id: 'other-pc', transport: { kind: 'ssh', command: 'ssh.exe', args: ['me@pc', 'C:\\Roblox\\mcp.bat'] } };
  const mac = { id: 'laptop', transport: { kind: 'ssh', command: 'ssh.exe', args: ['me@mac', '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP'] } };
  const paired = { id: 'mini', os: 'mac', transport: { kind: 'ssh', command: 'ssh', args: ['me@mini', 'StudioMCP'] } };
  assert.equal(macBuilder([win, winSsh, mac])?.id, 'laptop');
  assert.equal(macBuilder([win, paired, mac])?.id, 'mini');
  assert.equal(macBuilder([win, mac], 'pc')?.id, 'pc', 'a named machine is taken as given; sshFor says if it cannot build');
  assert.equal(macBuilder([win, winSsh]), undefined);
});

test('releaseBuilders: the command line first, else release-builders.json, else none (this PC / the first Mac); ids only', () => {
  assert.deepEqual(releaseBuilders({}, null), { 'win32-x64': null, 'darwin-arm64': null });
  assert.deepEqual(releaseBuilders({}, { 'win32-x64': 'box', 'darwin-arm64': 'laptop' }), { 'win32-x64': 'box', 'darwin-arm64': 'laptop' });
  assert.deepEqual(releaseBuilders({ win: 'other', mac: null }, { 'win32-x64': 'box', 'darwin-arm64': 'laptop' }), { 'win32-x64': 'other', 'darwin-arm64': 'laptop' });
  assert.deepEqual(releaseBuilders({ win: '  ' }, { 'win32-x64': ' ', 'darwin-arm64': 7 }), { 'win32-x64': null, 'darwin-arm64': null }, 'blank or odd values name no builder');
  assert.equal(BUILDERS_FILE, 'release-builders.json');
});

test('isThisPC: a builder whose machines.json line is the local one (the hub) builds here, by its line, never its name', () => {
  assert.equal(isThisPC({ id: 'hubpc', transport: { kind: 'local' } }), true);
  assert.equal(isThisPC({ id: 'box', transport: { kind: 'ssh', command: 'ssh', args: ['box', 'x'] } }), false);
  assert.equal(isThisPC({ id: 'box', transport: { kind: 'device' } }), false);
  assert.equal(isThisPC({ id: 'box' }), false);
  assert.equal(isThisPC(undefined), false);
});

test('releaseBuilders: --win-here builds Windows on this PC for one run, whatever release-builders.json names; the Mac keeps its builder', () => {
  const file = { 'win32-x64': 'box', 'darwin-arm64': 'laptop' };
  assert.deepEqual(releaseBuilders({ winHere: true }, file), { 'win32-x64': null, 'darwin-arm64': 'laptop' });
  assert.deepEqual(file, { 'win32-x64': 'box', 'darwin-arm64': 'laptop' }, 'the file contents are not changed');
  assert.deepEqual(releaseBuilders({ winHere: false }, file), { 'win32-x64': 'box', 'darwin-arm64': 'laptop' });
  assert.throws(() => releaseBuilders({ winHere: true, win: 'other' }, file), /--win-here and --win/);
});

test('winBuildCommand / winZipCommand: one cmd line with no inner quotes (cmd or PowerShell SSH shells), version and commit checked', () => {
  const build = winBuildCommand('3.0.201', 'abcdef1234567');
  assert.match(build, /^cmd \/d \/c "[^"]*"$/, 'only the outer quotes');
  assert.match(build, /tar -xf - && node scripts\\release-build-win\.mjs 3\.0\.201 abcdef1234567"$/);
  assert.match(build, /rag-release\\incoming/);
  assert.match(winZipCommand('3.0.201'), /^cmd \/d \/c "cd \/d %LOCALAPPDATA%\\rag-release\\src && node scripts\\release-build-win\.mjs --cat 3\.0\.201"$/);
  assert.throws(() => winBuildCommand('3.0.201 & del x', 'abc1234'), /not a version/);
  assert.throws(() => winBuildCommand('3.0.201', 'zz'), /not a version/);
  assert.throws(() => winZipCommand('x'), /not a version/);
});

test('summaryLine says what happened in one line', () => {
  assert.match(summaryLine({ action: 'new', version: '3.0.185', staged: 'D:/u/3.0.185', uploaded: true, seconds: 95 }), /^released 3\.0\.185; staged for devices in D:\/u\/3\.0\.185; archived on GitHub; 95 s$/);
  assert.match(summaryLine({ action: 'skip', version: '3.0.184', staged: null, uploaded: null, seconds: 2 }), /^nothing new to release; the hub stays on 3\.0\.184; 2 s$/);
  assert.match(summaryLine({ action: 'new', version: '3.0.185', staged: 'x', uploaded: false, seconds: 1 }), /NOT archived on GitHub/);
});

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
