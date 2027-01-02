// This PC's files for agents on other PCs (src/devices/shareHost.js), as the hub asks for them: nothing before the hub said who
// may read, each request looked at anew, and the file that was looked through is the one that is sent.
import './temp.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { createShareHost } from '../src/devices/shareHost.js';
import { tmpDir } from './helpers.mjs';
import { writePlace } from './placeFixture.mjs';

const LIST = { off: [], readAnyway: [], closedFolders: [], closedNames: [], projects: [] };
const art = fs.realpathSync.native(tmpDir());
const CHUNK = 64;
const TOKEN = `ghp${'_'}${'aB3'.repeat(12)}`;
const put = (/** @type {string} */ name, /** @type {string|Buffer} */ text) => { const at = path.join(art, ...name.split('/')); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, text); return at; };
/** @type {ReturnType<typeof createShareHost>[]} */ const made = [];
const host = (o = {}) => { const h = createShareHost({ dataDir: tmpDir(), chunkBytes: CHUNK, ...o }); made.push(h); return h; };
after(() => { for (const h of made) h.close(); });
/** @param {ReturnType<typeof host>} h @param {string} method @param {*} p */
const ask = (h, method, p) => h.methods[`share.${method}`]({ from: 'den_pc', ...p });
/** A host that heard from the hub. @param {*} [list] */
async function ready(list = {}) { const h = host(); await ask(h, 'rules', { ...LIST, ...list }); return h; }
/** @param {ReturnType<typeof host>} h @param {*} f */
async function whole(h, f) { const all = []; for (let offset = 0; offset < f.size;) { const b = Buffer.from((await ask(h, 'read', { file: f.file, offset })).data, 'base64'); offset += b.length; all.push(b); } return Buffer.concat(all).toString(); }

test('nothing is opened before the hub said who may read, after the link went, or from half a list', async () => {
  const at = put('a.txt', 'hello');
  const h = host();
  await assert.rejects(ask(h, 'open', { path: at }), /has not heard from the hub yet/);
  await assert.rejects(ask(h, 'rules', { ...LIST, off: undefined }), /no list of off/);
  await assert.rejects(ask(h, 'stat', { path: at }), /has not heard/, 'a list that is missing is not an empty one');
  await ask(h, 'rules', LIST);
  const f = await ask(h, 'open', { path: at });
  assert.equal(await whole(h, f), 'hello');
  await assert.rejects(h.methods['share.open']({ path: at }), /whose agent/);
  h.forget();
  assert.equal(h.open, 0);
  await assert.rejects(ask(h, 'read', { file: f.file, offset: 0 }), /has not heard/);
});

test('a pair that is turned off stops in the middle of a file; the others go on', async () => {
  const h = await ready();
  const at = put('long.txt', 'x'.repeat(CHUNK * 3));
  const [mine, theirs] = [await ask(h, 'open', { path: at }), await ask(h, 'open', { path: at, from: 'studio_mac' })];
  await ask(h, 'read', { file: mine.file, offset: 0 });
  await assert.rejects(ask(h, 'read', { file: theirs.file, offset: 0 }), /no such file/, 'a file is open for the PC that asked');
  await ask(h, 'rules', { ...LIST, off: ['den_pc'] });
  await assert.rejects(ask(h, 'read', { file: mine.file, offset: CHUNK }), /'den_pc' may not read files on this PC/);
  assert.equal(Buffer.from((await ask(h, 'read', { file: theirs.file, offset: CHUNK, from: 'studio_mac' })).data, 'base64').length, CHUNK);
});

test('refused without a word of what was found: closed names and places, sign-ins in a text, another kind, and ways around a path', async () => {
  const h = await ready({ closedFolders: [path.join(art, 'private')], closedNames: ['*.secret'] });
  const notes = put('notes.txt', `${'-'.repeat(200)}\n${TOKEN}\n`);
  const refusal = await ask(h, 'open', { path: notes }).catch((e) => e.message);
  assert.match(refusal, /notes\.txt' can't be used from another PC: it has a sign-in in it/);
  assert.ok(!refusal.includes('ghp'));
  assert.equal(h.open, 0);
  for (const [at, want] of /** @type {[string, RegExp][]} */ ([[put('.env', 'A=1'), /files of that name/], [put('a.secret', ''), /files of that name/], [put('private/a.txt', ''), /the user closed that folder/], [path.join(art, '.env.gone'), /files of that name/]])) {
    for (const method of ['stat', 'open', 'list']) await assert.rejects(ask(h, method, { path: at }), want, `${method} ${at}`);
  }
  const sign = put('sign.png', 'p');
  await assert.rejects(ask(h, 'open', { path: sign, kinds: ['.rbxl', '.rbxlx'] }), /It takes: \.rbxl, \.rbxlx/);
  await assert.rejects(ask(h, 'open', { path: art }), /no file at/);
  for (const at of ['sign.png', `${art}${path.sep}..${path.sep}x`, '\\\\den\\c$\\a.txt', '\\\\?\\C:\\a.txt', '\\\\.\\C:', ...(process.platform === 'win32' ? [`${sign}:hidden`, `${sign}::$DATA`] : [])]) await assert.rejects(ask(h, 'open', { path: at }), /not a full path|on another computer/, at);
  const place = put('game.rbxlx', `<roblox>${TOKEN}</roblox>`);
  assert.ok((await ask(h, 'open', { path: place })).file, "a game's own code is not looked through");
});

test('a folder nobody may look into: the answer is the same whether or not something is there, without the words of the system', async (t) => {
  const worker = new Worker(`
    const fs = require('node:fs');
    const native = fs.realpathSync.native;
    fs.realpathSync.native = (at) => { if (String(at).includes('kept')) throw Object.assign(new Error('EPERM: operation not permitted, realpath ' + at), { code: 'EPERM' }); return native(at); };
    import(${JSON.stringify(new URL('../src/devices/filesWorker.js', import.meta.url).href)});
  `, { eval: true });
  t.after(() => worker.terminate());
  const list = { off: [], readAnyway: [], closedFolders: [], closedNames: [], projects: [] };
  for (const work of ['shareStat', 'shareList', 'shareOpen']) {
    const at = path.join(art, 'kept', 'a.txt');
    const answer = await new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); worker.postMessage({ work, params: { path: at, kinds: null, deep: false, most: null, within: null, places: { list, dataDir: path.join(art, 'data') } } }); });
    assert.match(answer.error, /can't be used from another PC/, work);
    assert.doesNotMatch(answer.error, /EPERM/);
    assert.equal(answer.code, null);
  }
});

test('a whole folder is listed until the first closed entry, or past as many files as its asker can take', async () => {
  const h = await ready();
  for (const n of ['a.txt', 'b/.env', 'b/c.txt', 'd.txt', 'e.txt']) put(`many/${n}`, 'x');
  const names = async (/** @type {*} */ p) => (await ask(h, 'list', { path: path.join(art, 'many'), ...p })).entries.map((/** @type {*} */ e) => `${e.name}${e.kind === 'closed' ? ' closed' : ''}`);
  assert.deepEqual(await names({ deep: true }), ['a.txt', 'b', 'b/.env closed']);
  assert.deepEqual(await names({}), ['a.txt', 'b', 'd.txt', 'e.txt']);
  fs.rmSync(path.join(art, 'many', 'b', '.env'));
  assert.deepEqual(await names({ deep: true, most: 2 }), ['a.txt', 'b', 'b/c.txt', 'd.txt']);
  assert.equal((await names({ deep: true, most: 4 })).length, 5);
});

test('a link leads to what it leads to', async (t) => {
  const h = await ready({ closedFolders: [path.join(art, 'links', 'inner')] });
  put('links/inner/a.txt', 'a');
  const link = path.join(art, 'links', 'way');
  try { fs.symlinkSync(path.join(art, 'links', 'inner'), link, 'junction'); } catch { t.skip('no links here'); return; }
  await assert.rejects(ask(h, 'open', { path: path.join(link, 'a.txt') }), /the user closed that folder/);
  const { entries } = await ask(h, 'list', { path: path.join(art, 'links'), deep: false });
  assert.ok(!entries.some((/** @type {*} */ e) => e.name.startsWith('way')));
  assert.deepEqual(entries.filter((/** @type {*} */ e) => e.name.startsWith('inner')), [{ name: 'inner', kind: 'closed', size: 0, modifiedAt: 0 }]);
});

test('what was looked through is what is sent: a file put in its place later is not read, one written into is an error', async () => {
  const h = await ready();
  const at = put('swap/a.txt', 'first');
  const f = await ask(h, 'open', { path: at });
  fs.renameSync(at, path.join(art, 'swap', 'old.txt'));
  put('swap/a.txt', TOKEN);
  assert.equal(await whole(h, f), 'first');
  const g = await ask(h, 'open', { path: put('swap/c.txt', 'first') });
  fs.writeFileSync(path.join(art, 'swap', 'c.txt'), `${TOKEN}${TOKEN}`);
  await assert.rejects(ask(h, 'read', { file: g.file, offset: 0 }), /was changed while it was read/);
  await ask(h, 'close', { file: f.file });
  await assert.rejects(ask(h, 'read', { file: f.file, offset: 0 }), /given up/);
});

test('an open file outlives the thread that opened it, and is given up when nobody asks', async () => {
  let time = 1_000_000;
  const { createFilesThreads } = await import('../src/devices/filesHost.js');
  const h = host({ threads: createFilesThreads({ idleMs: 1 }), now: () => time });
  await ask(h, 'rules', LIST);
  const f = await ask(h, 'open', { path: put('kept.txt', 'kept') });
  await new Promise((r) => { setTimeout(r, 200); });
  assert.equal(await whole(h, f), 'kept');
  time += 60 * 60 * 1000;
  await ask(h, 'stat', { path: path.join(art, 'kept.txt') });
  assert.equal(h.open, 0);
});

test('a saved place is searched and taken apart from the open file', async () => {
  const h = host({ chunkBytes: 1 << 16 });
  await ask(h, 'rules', LIST);
  const at = put('game.rbxl', writePlace());
  const f = await ask(h, 'open', { path: at, kinds: ['.rbxl'] });
  const out = await ask(h, 'search', { file: f.file, query: { className: 'Part', limit: 50 } });
  assert.ok(out.total > 0);
  const piece = await ask(h, 'take', { file: f.file, paths: [out.found[0].path] });
  let got = 0;
  while (got < piece.size) got += Buffer.from((await ask(h, 'piece', { piece: piece.piece, offset: got })).data, 'base64').length;
  await assert.rejects(ask(h, 'piece', { piece: piece.piece, offset: 0, from: 'studio_mac' }), /no such piece/);
  await ask(h, 'close', { piece: piece.piece });
  await assert.rejects(ask(h, 'piece', { piece: piece.piece, offset: 0 }), /given up/);
  assert.ok(await ask(h, 'read', { file: f.file, offset: 0 }), 'the file is still open after the reader is done');
});
