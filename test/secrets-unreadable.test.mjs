// A secrets file that can't be read is never taken for an empty one: a save meanwhile would write it back with only the
// new entry, and every key, cookie and device token would be gone.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { OsKeychainStore, PlaintextFileStore, SecretsUnavailable, SecretsUnreadable } from '../src/secrets/index.js';
import { tmpDir } from './helpers.mjs';

const temps = [];
const temp = () => { const d = tmpDir(); temps.push(d); return d; };
after(() => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });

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
