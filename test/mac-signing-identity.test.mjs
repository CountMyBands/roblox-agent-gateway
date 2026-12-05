// The Mac app signs with v2's identity when v2 left one (app/macSigning.js signingDir): macOS keeps each privacy grant
// with the certificate, so a new v3 identity turned every grant Off (2026-12-05).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { signingDir, hasIdentity, ensureStableSignature, signatureStatus } from '../app/macSigning.js';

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
