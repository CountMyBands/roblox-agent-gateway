// save_instances' files: their names, the tar an agent on another PC fetches, the key that opens it, and the clock.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { SavedSets, fileNameFor } from '../src/features/transfer/saved.js';
import { startRelay } from '../src/features/transfer/relay.js';
import { TransferStore } from '../src/features/transfer/store.js';
import { TRANSFER_RELAY_TTL_HOURS, TRANSFER_SAVED_KEY_HEADER } from '../src/constants/transfer.js';
import { tmpDir } from './helpers.mjs';

const HOUR = 3_600_000;

test('instance names become file names every system takes, never two alike', () => {
  const taken = new Set();
  const name = (n) => fileNameFor(n, taken);
  assert.equal(name('Door'), 'Door');
  assert.equal(name('door'), 'door (2)', 'Windows and macOS do not tell case apart');
  assert.equal(name('A/B:C*?'), 'A_B_C__');
  assert.equal(name('Mr. Smith.'), 'Mr. Smith');
  assert.equal(name('CON'), '_CON');
  assert.equal(name('..'), '_');
  assert.equal(name('../../evil'), '.._.._evil');
  assert.equal(name('x'.repeat(300)).length, 120);
  assert.equal(name('Tür 🚪'), 'Tür 🚪');
});

test('a set is fetched as one tar with its own key only, holds every file byte for byte, and expires', async () => {
  const dir = tmpDir();
  let at = 1_700_000_000_000;
  const saved = new SavedSets(dir, { now: () => at });
  const files = { Door: Buffer.from('<roblox!door'), 'Tür 🚪': Buffer.alloc(512, 7), ['L'.repeat(119)]: Buffer.alloc(5000, 9), Empty: Buffer.alloc(0) };
  const set = saved.begin();
  for (const [name, bytes] of Object.entries(files)) set.add(name, bytes);
  const { key, expiresAt } = set.finish();
  const other = saved.begin();
  other.add('Other', Buffer.from('other'));
  other.finish();
  assert.equal(Date.parse(expiresAt), at + TRANSFER_RELAY_TTL_HOURS * HOUR);
  assert.ok(!fs.readFileSync(`${set.folder}.json`, 'utf8').includes(key), 'the key itself is not kept');
  const relay = await startRelay({ store: new TransferStore(dir), saved, activity: { decide: () => ({}), event: () => {} }, getToken: () => 'tok', port: 0 });
  try {
    const get = (k) => fetch(`${relay.url}/saved`, { headers: k ? { [TRANSFER_SAVED_KEY_HEADER]: k } : {} });
    for (const k of [undefined, 'nope', 'tok']) { const r = await get(k); assert.equal(r.status, 404); await r.arrayBuffer(); }
    const r = await get(key);
    const tar = Buffer.from(await r.arrayBuffer());
    assert.equal(r.status, 200);
    assert.equal(Number(r.headers.get('content-length')), tar.length);
    const out = tmpDir();
    fs.writeFileSync(path.join(out, 'saved.tar'), tar);
    execFileSync('tar', ['-xf', 'saved.tar'], { cwd: out, windowsHide: true });
    assert.deepEqual(fs.readdirSync(out).sort(), [...Object.keys(files).map((n) => `${n}.rbxm`), 'saved.tar'].sort());
    for (const [name, bytes] of Object.entries(files)) assert.deepEqual(fs.readFileSync(path.join(out, `${name}.rbxm`)), bytes, name);

    at += TRANSFER_RELAY_TTL_HOURS * HOUR;
    assert.equal((await get(key)).status, 404, 'expired');
    saved.sweep();
    assert.deepEqual(fs.readdirSync(saved.dir), [], 'nothing left behind');
  } finally { await relay.close(); }
});
