// DEVICES_MAC_PAIRING_IN_FILE: on a Mac the device pairing lives in an
// owner-only file and everything else in the OS store; a pairing still sealed
// in the keychain is never read (that is a prompt): the hub re-pairs the Mac.
// A fake safeStorage counts how often the "keychain" is opened.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createSecretStore, OsKeychainStore, SplitSecretStore } from '../src/secrets/index.js';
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

test('on a Mac a pairing sealed in the keychain is never read (no prompt), yet still counts as held', async () => {
  const dataDir = temp();
  const seal = countingSeal();
  await new OsKeychainStore(dataDir, { safeStorage: seal }).set(PAIRING, pairing); // as 3.0.66 kept it
  seal.opens = 0; // the seeding's own check-read
  const store = createSecretStore({ kind: 'osKeychain', dataDir, deps: { safeStorage: seal, platform: 'darwin' } });
  assert.ok(store instanceof SplitSecretStore);
  assert.equal(await store.has(PAIRING), true, 'still a device: never starts as a hub');
  assert.equal(await store.get(PAIRING), null, 'waits for the hub to re-pair it');
  assert.equal(seal.opens, 0, 'the keychain was never opened');
  // The hub re-pairs it over SSH: the file appears; the app reads it, still without the keychain.
  const file = path.join(dataDir, DEVICES_MAC_PAIRING_FILE);
  fs.writeFileSync(file, JSON.stringify({ [PAIRING]: { value: pairing, setAt: new Date().toISOString() } }), { mode: 0o600 });
  assert.equal(await store.get(PAIRING), pairing);
  // Keeping the pin or routes writes the file and drops the sealed copy, never opening the keychain.
  await store.set(PAIRING, pairing.replace('agent', 'agent'));
  const sealed = JSON.parse(fs.readFileSync(path.join(dataDir, 'keychain.json'), 'utf8'));
  assert.equal(Object.hasOwn(sealed, PAIRING), false);
  assert.equal(seal.opens, 0);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'owner-only');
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

test('Windows and Linux keep everything in the OS store', () => {
  for (const platform of ['win32', 'linux']) {
    const store = createSecretStore({ kind: 'osKeychain', dataDir: temp(), deps: { safeStorage: countingSeal(), platform } });
    assert.ok(store instanceof OsKeychainStore, platform);
  }
});
