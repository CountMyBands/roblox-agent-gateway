// The Mac app signs with v2's identity when v2 left one (app/macSigning.js signingDir): macOS keeps each privacy grant
// with the certificate, so a new v3 identity turned every grant Off (2026-12-05).
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { signingDir, hasIdentity, ensureStableSignature, signatureStatus, isDeveloperId } from '../app/macSigning.js';

const V2_HASH = '43A3D6D4871E068A2F18A68FF675D7723EDFDA88';
const V3_HASH = 'F89B4BC145612AA784040C9EE23961FEE5CA5AE0';
const req = (hash) => `identifier "com.robloxagentgateway.app" and certificate leaf = H"${hash.toLowerCase()}"`;

function folders() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-sign-test-'));
  const dataDir = path.join(root, 'agent-gateway-v3');
  const v2Dir = path.join(root, 'roblox-agent-gateway');
  return { root, dataDir, v2Dir };
}
/** @param {string} dir @param {string} hash */
function identity(dir, hash) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'identity.sha1'), `${hash}\n`);
  fs.writeFileSync(path.join(dir, 'keychain-password'), 'pw');
  fs.writeFileSync(path.join(dir, 'rag-signing.keychain-db'), 'kc');
}
/** A runner whose codesign answers the given requirement and that records everything else. */
function runner(requirement) {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'codesign') return { code: 0, stdout: '', stderr: `Executable=/x\ndesignated => ${requirement}\n` };
    return { code: 0, stdout: '', stderr: '' };
  };
  return { run, calls };
}

test('signingDir: v2\'s identity wins over v3\'s own', () => {
  const { root, dataDir, v2Dir } = folders();
  try {
    assert.equal(signingDir(dataDir, { v2Dir }), path.join(dataDir, 'signing'), 'no identity anywhere: v3\'s folder');
    identity(path.join(dataDir, 'signing'), V3_HASH);
    assert.equal(signingDir(dataDir, { v2Dir }), path.join(dataDir, 'signing'));
    identity(path.join(v2Dir, 'signing'), V2_HASH);
    assert.equal(signingDir(dataDir, { v2Dir }), path.join(v2Dir, 'signing'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('hasIdentity: all three files, none empty', () => {
  const { root, v2Dir } = folders();
  try {
    const dir = path.join(v2Dir, 'signing');
    identity(dir, V2_HASH);
    assert.equal(hasIdentity(dir), true);
    fs.writeFileSync(path.join(dir, 'keychain-password'), '');
    assert.equal(hasIdentity(dir), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('an app signed with v3\'s own identity is re-signed with v2\'s, the one the grants trust', async () => {
  const { root, dataDir, v2Dir } = folders();
  try {
    identity(path.join(dataDir, 'signing'), V3_HASH);
    identity(path.join(v2Dir, 'signing'), V2_HASH);
    const { run, calls } = runner(req(V3_HASH));
    const app = { isPackaged: true, getVersion: () => '3.0.46' };
    const out = await ensureStableSignature({ app, dataDir, run, platform: 'darwin', pid: 4242, bundle: '/Applications/Roblox Agent Gateway.app', v2Dir, now: () => 1 });
    assert.equal(out.restarting, true);
    assert.equal(out.identity, V2_HASH);
    const script = fs.readFileSync(path.join(v2Dir, 'signing', 'resign.sh'), 'utf8');
    assert.match(script, new RegExp(`sh '${path.join(v2Dir, 'signing', 'sign-app.sh').replace(/[\\.]/g, '\\$&')}' '/Applications/Roblox Agent Gateway.app' '${path.join(v2Dir, 'signing').replace(/[\\.]/g, '\\$&')}'`));
    assert.ok(calls.some((c) => c[0] === '/bin/sh'), 'the detached re-sign script ran');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('an app already signed with v2\'s identity is stable and left alone', async () => {
  const { root, dataDir, v2Dir } = folders();
  try {
    identity(path.join(dataDir, 'signing'), V3_HASH);
    identity(path.join(v2Dir, 'signing'), V2_HASH);
    const { run, calls } = runner(req(V2_HASH));
    const status = await signatureStatus({ dataDir, run, bundle: '/Applications/Roblox Agent Gateway.app', v2Dir });
    assert.equal(status.stable, true);
    const out = await ensureStableSignature({ app: { isPackaged: true, getVersion: () => '3.0.46' }, dataDir, run, platform: 'darwin', bundle: '/Applications/Roblox Agent Gateway.app', v2Dir });
    assert.equal(out.stable, true);
    assert.ok(!out.restarting);
    assert.ok(!calls.some((c) => c[0] === '/bin/sh'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// A release signed by its builder Mac's Developer ID (scripts/release-build-mac.sh) keeps its grants by the team, and
// re-signing it would drop Apple's notarization: stable on every Mac, with no identity of its own.
const DEV_ID_REQ = 'identifier "com.robloxagentgateway.app" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = TEAMID1234';

test('a Developer ID release is stable and left alone, with or without an identity on this Mac', async () => {
  const { root, dataDir, v2Dir } = folders();
  try {
    assert.equal(isDeveloperId(DEV_ID_REQ), true);
    assert.equal(isDeveloperId(req(V2_HASH)), false, 'this Mac\'s own identity is not a Developer ID');
    assert.equal(isDeveloperId('cdhash H"0123abcd"'), false, 'ad-hoc is not');
    assert.equal(isDeveloperId('identifier "x" and anchor apple generic and certificate leaf[subject.CN] = "Apple Development: A (B)"'), false, 'a development certificate is not');
    const { run, calls } = runner(DEV_ID_REQ);
    const status = await signatureStatus({ dataDir, run, bundle: '/Applications/Roblox Agent Gateway.app', v2Dir });
    assert.equal(status.stable, true, 'no identity made on this Mac yet, still stable');
    assert.match(status.detail, /notarized by Apple/);
    identity(path.join(dataDir, 'signing'), V3_HASH);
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

test('release-build-mac.sh signs with a Developer ID when the Mac has one, notarizes with a key in <cache>/signing, else ad-hoc', () => {
  const sh = fs.readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'release-build-mac.sh'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(sh, /security find-identity -v -p codesigning/);
  assert.match(sh, /SIGNING="\$CACHE\/signing"/);
  assert.match(sh, /"-c\.mac\.identity=\$DEVID" -c\.mac\.hardenedRuntime=true "-c\.mac\.notarize=\$NOTARIZE"/);
  assert.match(sh, /-c\.mac\.entitlements=app\/mac\/entitlements\.plist/);
  assert.match(sh, /xcrun stapler validate "\$APP"/);
  assert.match(sh, /else\n  # Ad-hoc[^\n]*\n  codesign --force --deep --sign - "\$APP"/, 'ad-hoc only without a Developer ID');
  const plist = fs.readFileSync(path.join(import.meta.dirname, '..', 'app', 'mac', 'entitlements.plist'), 'utf8');
  for (const key of ['com.apple.security.cs.allow-jit', 'com.apple.security.cs.allow-unsigned-executable-memory', 'com.apple.security.cs.disable-library-validation']) assert.ok(plist.includes(`<key>${key}</key>`), key);
});

test('entitlements.plist has no XML comments (codesign\'s parser refuses them: "AMFIUnserializeXML: syntax error near line 1")', () => {
  const plist = fs.readFileSync(path.join(import.meta.dirname, '..', 'app', 'mac', 'entitlements.plist'), 'utf8');
  assert.ok(!plist.includes('<!--'));
});

test('.gitattributes keeps .plist files LF, so a Windows checkout sends codesign LF entitlements', () => {
  const attrs = fs.readFileSync(path.join(import.meta.dirname, '..', '.gitattributes'), 'utf8');
  assert.match(attrs, /^\*\.plist text eol=lf$/m);
});
