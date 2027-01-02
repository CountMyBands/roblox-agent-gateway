// DEVICES_MAC_PAIRING_IN_FILE: on a Mac the device pairing lives in an
// owner-only file and everything else in the OS store; a pairing still sealed
// in the keychain is never read (that is a prompt): the hub re-pairs the Mac.
// A fake safeStorage counts how often the "keychain" is opened. And the
// secrets file itself: sealed, and one that can't be read is never taken for an
// empty one: a save meanwhile would write it back with only the new entry, and
// every key, cookie and device token would be gone.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createSecretStore, OsKeychainStore, PlaintextFileStore, SecretsUnavailable, SecretsUnreadable } from '../src/secrets/index.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME as PAIRING, DEVICES_MAC_PAIRING_FILE } from '../src/constants/devices.js';
import { tmpDir } from './helpers.mjs';

const temps = [];
const temp = () => { const d = tmpDir(); temps.push(d); return d; };
after(() => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });

/** A safeStorage that counts keychain opens (each decrypt is a prompt for a new build). */
function countingSeal() {
  const seal = {
    opens: 0,
    isEncryptionAvailable: () => true,
    encryptString: (t) => Buffer.from([...Buffer.from(t)].reverse()),
    decryptString: (b) => { seal.opens += 1; return Buffer.from([...b].reverse()).toString(); },
  };
  return seal;
}
const pairing = JSON.stringify({ hubUrl: 'ws://hub.lan:4760', machine: 'agent', token: 't'.repeat(40) });

test('on a Mac a pairing sealed in the keychain is never read (no prompt), yet still counts as held: the Mac never starts as a second hub', async () => {
  const dataDir = temp();
  const seal = countingSeal();
  await new OsKeychainStore(dataDir, { safeStorage: seal }).set(PAIRING, pairing); // as older versions kept it
  seal.opens = 0; // the seeding's own check-read
  const store = createSecretStore({ kind: 'osKeychain', dataDir, deps: { safeStorage: seal, platform: 'darwin' } });
  assert.equal(await store.has(PAIRING), true, 'still a device');
  assert.equal(await store.get(PAIRING), null, 'waits for the hub to pair it again');
  await store.set(PAIRING, pairing);
  assert.equal(await store.get(PAIRING), pairing);
  assert.equal(seal.opens, 0, 'the keychain was never opened');
});

test('on a Mac only the pairing goes to the file; other secrets stay sealed; set and delete keep one copy', async () => {
  const dataDir = temp();
  const seal = countingSeal();
  const store = createSecretStore({ kind: 'osKeychain', dataDir, deps: { safeStorage: seal, platform: 'darwin' } });
  await store.set('account:1:key', 'k'.repeat(20));
  await store.set(PAIRING, pairing);
  const file = JSON.parse(fs.readFileSync(path.join(dataDir, DEVICES_MAC_PAIRING_FILE), 'utf8'));
  assert.deepEqual(Object.keys(file), [PAIRING]);
  const sealed = JSON.parse(fs.readFileSync(path.join(dataDir, 'keychain.json'), 'utf8'));
  assert.deepEqual(Object.keys(sealed), ['account:1:key']);
  assert.equal(await store.get('account:1:key'), 'k'.repeat(20));
  assert.deepEqual((await store.names()).sort(), ['account:1:key', PAIRING].sort());
  assert.equal((await store.meta(PAIRING)).length, pairing.length);
  assert.equal(await store.delete(PAIRING), true);
  assert.equal(await store.has(PAIRING), false);
  assert.equal(await store.get(PAIRING), null);
});

test('the OS keychain store refuses without the desktop app, and seals values when given safeStorage', async () => {
  const dir = temp();
  const none = createSecretStore({ kind: 'osKeychain', dataDir: dir });
  await assert.rejects(none.set('x', 'y'), SecretsUnavailable);
  const fake = { isEncryptionAvailable: () => true, encryptString: (t) => Buffer.from([...Buffer.from(t)].reverse()), decryptString: (b) => Buffer.from([...b].reverse()).toString() };
  const store = new OsKeychainStore(dir, { safeStorage: fake });
  await store.set('k', 'TOP-SECRET');
  assert.equal(await store.get('k'), 'TOP-SECRET');
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'keychain.json'), 'utf8'), /TOP-SECRET/);
  assert.equal(createSecretStore({ kind: 'plaintextFile', dataDir: dir }).kind, 'plaintextFile');
});

const safeStorage = { isEncryptionAvailable: () => true, encryptString: (t) => Buffer.from(`x${t}`), decryptString: (b) => b.toString().slice(1) };
const KINDS = {
  osKeychain: (dir) => new OsKeychainStore(dir, { safeStorage }),
  plaintextFile: (dir) => new PlaintextFileStore(dir),
};

/** Runs work while reading `file` fails as it does when another program holds it. */
async function locked(file, work) {
  const real = fs.readFileSync;
  fs.readFileSync = (p, ...a) => { if (String(p) === file) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); return real(p, ...a); };
  try { await work(); } finally { fs.readFileSync = real; }
}

for (const [kind, open] of Object.entries(KINDS)) {
  test(`${kind}: a locked file refuses a save and a delete, and keeps every secret`, async () => {
    const dir = temp();
    const first = open(dir);
    await first.set('key.a', 'one');
    await first.set('cookie', 'two');
    const store = open(dir); // a new start: nothing cached
    await locked(store.file, async () => {
      for (const act of [() => store.set('new', 'three'), () => store.delete('key.a'), () => store.get('key.a'), () => store.names()]) {
        await assert.rejects(act, (e) => e instanceof SecretsUnreadable && !(e instanceof SecretsUnavailable) && /could not be read/.test(e.message));
      }
    });
    assert.deepEqual((await store.names()).sort(), ['cookie', 'key.a']);
    await store.set('new', 'three');
    assert.deepEqual([await store.get('key.a'), await store.get('cookie'), await store.get('new')], ['one', 'two', 'three']);
  });

  test(`${kind}: a damaged file is left as it is, and no file is an empty store`, async () => {
    const dir = temp();
    const store = open(dir);
    assert.deepEqual(await store.names(), []);
    fs.writeFileSync(store.file, '{"key.a": {');
    await assert.rejects(() => store.set('new', 'three'), SecretsUnreadable);
    assert.equal(fs.readFileSync(store.file, 'utf8'), '{"key.a": {');
  });
}
