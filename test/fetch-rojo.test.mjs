// scripts/fetch-rojo.mjs: the pinned stock Rojo release builds bundle. No network:
// fetch is a fake, and the zips are made here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { ROJO_VERSION, ROJO_ZIPS, fetchRojo, rojoPlatform, unzipOne } from '../scripts/fetch-rojo.mjs';
import { tmpDir } from './helpers.mjs';

/** A zip with the given files, deflated (method 8) or stored (method 0). @param {Record<string, Buffer>} files @param {0|8} method */
function makeZip(files, method = 8) { // not-a-rule: zip methods
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const body = method === 8 ? zlib.deflateRawSync(data) : data; // not-a-rule: zip method
    const n = Buffer.from(name);
    const local = Buffer.alloc(30); // not-a-rule: zip header size
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(method, 8); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26); // not-a-rule: zip layout
    const central = Buffer.alloc(46); // not-a-rule: zip header size
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(method, 10); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(offset, 42); // not-a-rule: zip layout
    locals.push(local, n, body); centrals.push(central, n);
    offset += local.length + n.length + body.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22); // not-a-rule: zip header size
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16); // not-a-rule: zip layout
  return Buffer.concat([...locals, dir, end]);
}

test('fetch-rojo: one file out of a zip, deflated or stored', () => {
  const rojo = Buffer.from('#!/bin/sh\necho rojo\n'.repeat(50));
  for (const method of /** @type {const} */ ([8, 0])) { // not-a-rule: zip methods
    const zip = makeZip({ 'README.md': Buffer.from('hi'), rojo }, method);
    assert.deepEqual(unzipOne(zip, 'rojo'), rojo);
    assert.throws(() => unzipOne(zip, 'rojo.exe'), /no rojo\.exe in the zip/);
  }
  assert.throws(() => unzipOne(Buffer.from('not a zip at all, not even close to it'), 'rojo'), /not a zip/);
});

test('fetch-rojo: this machine maps to a pinned platform; the pin is the plugin\'s Rojo', () => {
  assert.equal(rojoPlatform('darwin', 'arm64'), 'macos-aarch64');
  assert.equal(rojoPlatform('win32', 'x64'), 'windows-x86_64');
  assert.equal(rojoPlatform('linux', 'x64'), null);
  for (const hash of Object.values(ROJO_ZIPS)) assert.match(hash, /^[0-9a-f]{64}$/);
  const plugin = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'features', 'rojo', 'plugin', 'Version.txt'), 'utf8').trim();
  assert.equal(ROJO_VERSION, plugin, 'the bundled server is the Rojo the gateway plugin was made from');
});

test('fetch-rojo: a download that does not match its sha256 is refused and nothing is written', async () => {
  const out = tmpDir();
  /** @type {string[]} */
  const urls = [];
  const fetch = /** @type {*} */ (async (/** @type {string} */ url) => { urls.push(url); return { ok: true, status: 200, arrayBuffer: async () => makeZip({ rojo: Buffer.from('evil') }) }; });
  await assert.rejects(fetchRojo({ platform: 'macos-aarch64', out, fetch, log: () => {} }), /does not match its pinned sha256/);
  assert.deepEqual(urls, [`https://github.com/rojo-rbx/rojo/releases/download/v${ROJO_VERSION}/rojo-${ROJO_VERSION}-macos-aarch64.zip`]);
  assert.deepEqual(fs.readdirSync(out), []);
  await assert.rejects(fetchRojo({ platform: 'linux-x86_64', out, fetch, log: () => {} }), /no pinned Rojo/);
  fs.rmSync(out, { recursive: true, force: true });
});

test('fetch-rojo: the Mac app carries Rojo where a remote host looks for it', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8'));
  const { ROJO_REMOTE_BUNDLED_ROJO } = await import('../src/constants/rojo.js');
  const mac = pkg.build.mac.extraResources.find((/** @type {*} */ r) => r.from === 'bin/rojo');
  assert.ok(mac?.filter.includes('rojo'));
  assert.equal(ROJO_REMOTE_BUNDLED_ROJO, `Contents/Resources/${mac.to}/rojo`);
  const sh = fs.readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'release-build-mac.sh'), 'utf8');
  assert.match(sh, /node scripts\/fetch-rojo\.mjs macos-aarch64 bin\/rojo/);
  assert.match(sh, /Contents\/Resources\/rojo\/rojo" \] \|\| \{ echo "\[mac\] the app has no bundled Rojo"/);
});

test('fetch-rojo: a download that stalls is stopped at the timeout, body included', async () => {
  const out = tmpDir();
  /** @type {AbortSignal|undefined} */
  let seen;
  // Answers at once, then the body never arrives: only the signal ends it.
  const fetch = /** @type {*} */ (async (/** @type {string} */ _url, /** @type {*} */ init) => {
    seen = init?.signal;
    return { ok: true, status: 200, arrayBuffer: () => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))) };
  });
  await assert.rejects(fetchRojo({ platform: 'macos-aarch64', out, fetch, log: () => {}, timeoutMs: 50 }), /no answer within 0 s/); // not-a-rule: a short test timeout
  assert.ok(seen instanceof AbortSignal);
  assert.deepEqual(fs.readdirSync(out), []);
  fs.rmSync(out, { recursive: true, force: true });
});
