// Files on a paired machine that its own agents name (src/devices/filesHost.js, filesWorker.js): what the app opens and
// what it never does, on real folders; and the whole way from an agent's call there to the hub asking for its file.
import './temp.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createGateway } from '../src/core/gateway.js';
import { startDevice } from '../src/devices/index.js';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';
import { createFilesHost, pathsIn } from '../src/devices/filesHost.js';
import { DEVICES_LINK_PIECES_ABANDONED_MS } from '../src/constants/devices.js';
import { MOCK, mockMachine, testDeps, textOf, tmpDir, waitFor } from './helpers.mjs';
import { writePlace } from './placeFixture.mjs';
import { searchPlace, takeFromPlace } from '../src/places/index.js';

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const call = (args) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'save_image', arguments: args } });

function fixture(o = {}) {
  const home = tmpDir();
  const dataDir = path.join(home, 'app');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'pairing.json'), 'secret');
  const art = path.join(home, 'art');
  fs.mkdirSync(path.join(art, 'shop'), { recursive: true });
  fs.writeFileSync(path.join(art, 'shop', 'sign.png'), 'a sign');
  fs.writeFileSync(path.join(art, 'note.txt'), 'hello');
  const host = createFilesHost({ dataDir, ...o });
  const m = (name, p) => host.methods[`files.${name}`](p);
  /** The whole file, piece by piece. */
  const read = async (file) => { const s = await m('stat', { path: file }); const parts = []; for (let at = 0; at < s.size;) { const b = Buffer.from((await m('read', { path: file, offset: at, size: s.size, modifiedAt: s.modifiedAt })).data, 'base64'); parts.push(b); at += b.length; } return Buffer.concat(parts).toString(); };
  const write = async (to, text, size = Buffer.byteLength(text)) => { const { upload } = await m('begin', { size, ...to }); for (let i = 0; i * 4 < text.length; i++) await m('put', { upload, index: i, data: Buffer.from(text.slice(i * 4, i * 4 + 4)).toString('base64') }); return m('finish', { upload, sha256: sha(text) }); };
  return { home, dataDir, art, host, m, read, write };
}

test('the paths a call names: full ones only, however deep in its arguments', () => {
  assert.deepEqual(pathsIn({ intent: 'read C:/no', file: 'C:/a/b.png', items: [{ file: '/Users/x/y' }, { file: '~/z' }], n: 3, name: 'shop/sign', code: '/* a\nb */' }), ['C:/a/b.png', '/Users/x/y', '~/z']);
  assert.deepEqual(pathsIn(['studio_mac:/art/x.png', 'den_pc:C:\\art', 'imac:~/z', 'win:alpha', 'note: a/b', 'c:relative']), ['/art/x.png', 'C:\\art', '~/z'], 'with the machine they are on before them');
});

test('reading: a file or folder a running call names, piece by piece, and nothing once the call is over', async () => {
  const f = fixture({ chunkBytes: 3 });
  try {
    const sign = path.join(f.art, 'shop', 'sign.png');
    await assert.rejects(f.m('stat', { path: sign }), /not in what a running call/);
    const over = f.host.calling(call({ folder: f.art }));
    assert.equal(await f.read(sign), 'a sign');
    assert.equal((await f.m('stat', { path: path.join(f.art, 'none.png') })).kind, 'none');
    assert.deepEqual((await f.m('list', { path: f.art })).entries.map((e) => [e.name, e.kind]).sort(), [['note.txt', 'file'], ['shop', 'folder']]);
    assert.deepEqual((await f.m('list', { path: f.art, deep: true })).entries.map((e) => e.name).sort(), ['note.txt', 'shop', 'shop/sign.png']);
    await assert.rejects(f.m('stat', { path: path.join(f.home, 'other') }), /not in what a running call/);
    const before = await f.m('stat', { path: sign });
    fs.writeFileSync(sign, 'another sign');
    await assert.rejects(f.m('read', { path: sign, offset: 0, size: before.size, modifiedAt: before.modifiedAt }), /changed while it was read/);
    over();
    await assert.rejects(f.m('stat', { path: sign }), /not in what a running call/);
  } finally { f.host.close(); }
});

test('the app\'s own data folder, other computers and odd paths stay closed, also through a link', async () => {
  const f = fixture();
  try {
    const link = path.join(f.art, 'way-in');
    fs.symlinkSync(f.dataDir, link, 'junction');
    const out = path.join(f.art, 'way-out');
    fs.mkdirSync(path.join(f.home, 'private'));
    fs.symlinkSync(path.join(f.home, 'private'), out, 'junction');
    const over = f.host.calling(call({ a: f.home, b: f.art, c: f.dataDir }));
    await assert.rejects(f.m('stat', { path: path.join(f.dataDir, 'pairing.json') }), /own data folder/);
    await assert.rejects(f.m('stat', { path: path.join(link, 'pairing.json') }), /own data folder/);
    await assert.rejects(f.m('begin', { path: path.join(link, 'x.txt'), size: 1 }), /own data folder/);
    assert.ok(!(await f.m('list', { path: f.home, deep: true })).entries.some((e) => /app|way-/.test(e.name)), 'neither listed from above nor through a link');
    over();
    const own = f.host.calling(call({ b: f.art }));
    await assert.rejects(f.m('stat', { path: path.join(out, 'x') }), /not in what a running call/, 'a link out of the folder that was named');
    for (const p of ['\\\\server\\share\\x', '//server/share/x']) await assert.rejects(f.m('stat', { path: p }), /on another computer/);
    for (const p of ['art/note.txt', `${f.art}/../app/pairing.json`, ...(process.platform === 'win32' ? [`${path.join(f.art, 'note.txt')}:hidden`] : [])]) await assert.rejects(f.m('stat', { path: p }), /not a full path/);
    own();
  } finally { f.host.close(); }
});

test('writing: whole or not at all, never over a file unless asked, and a call that ends takes its unfinished file along', async () => {
  const f = fixture();
  try {
    const over = f.host.calling(call({ destination: f.art }));
    const to = path.join(f.art, 'new', 'out.png');
    await assert.rejects(f.write({ path: to }, 'a picture'), /ENOENT/);
    assert.deepEqual(await f.write({ path: to, folders: true }, 'a picture'), { path: fs.realpathSync.native(to), size: 9 });
    assert.equal(fs.readFileSync(to, 'utf8'), 'a picture');
    await assert.rejects(f.write({ path: to }, 'again'), /already a file/);
    await f.write({ path: to, overwrite: true }, 'again');
    assert.equal(fs.readFileSync(to, 'utf8'), 'again');
    await assert.rejects(f.write({ path: to, overwrite: true }, 'short', 9), /did not arrive whole/);
    await assert.rejects(f.m('begin', { path: to, overwrite: true, size: Number.MAX_SAFE_INTEGER }), /not enough free space/);
    assert.equal(fs.readFileSync(to, 'utf8'), 'again', 'the file that was there is untouched');
    const { upload } = await f.m('begin', { path: path.join(f.art, 'half.bin'), size: 8 });
    await f.m('put', { upload, index: 0, data: Buffer.from('half').toString('base64') });
    assert.equal(fs.readdirSync(f.art).filter((n) => n.startsWith('half.bin')).length, 1);
    over();
    await waitFor(() => !fs.readdirSync(f.art).some((n) => n.startsWith('half.bin')), 5000, 'the part-file to go');
    await assert.rejects(f.m('put', { upload, index: 1, data: '' }), /no such upload/);
    assert.deepEqual(fs.readdirSync(path.dirname(to)), ['out.png']);
  } finally { f.host.close(); }
});

test('results: saved in the app\'s own results folder without a call, opened again by path, and tidied by age', async () => {
  let at = 1_000_000;
  const f = fixture({ now: () => at });
  try {
    const saved = await f.write({ result: 'images/shot.png' }, 'a shot');
    assert.equal(saved.path, fs.realpathSync.native(path.join(f.dataDir, 'results', 'images', 'shot.png')));
    assert.equal(await f.read(saved.path), 'a shot');
    for (const result of ['../pairing.json', 'C:/x', '']) await assert.rejects(f.m('begin', { result, size: 1 }), /not a file name/);
    const old = await f.write({ result: 'images/old/shot.png' }, 'old');
    fs.utimesSync(old.path, new Date(Date.now() - 3 * 86_400_000), new Date(Date.now() - 3 * 86_400_000));
    assert.deepEqual(await f.m('tidy', { folder: 'images', days: 2 }), { deleted: 1 });
    assert.deepEqual(fs.readdirSync(path.dirname(saved.path)), ['shot.png'], 'with the folder that leaves empty');
    await assert.rejects(f.m('tidy', { folder: '..', days: 0 }), /not a file name/);
    // One the hub gave up on goes when the next request comes.
    const { upload } = await f.m('begin', { result: 'images/half.png', size: 4 });
    at += DEVICES_LINK_PIECES_ABANDONED_MS + 1;
    await f.m('stat', { path: saved.path });
    await waitFor(() => fs.readdirSync(path.dirname(saved.path)).length === 1, 5000, 'the abandoned part-file to go');
    await assert.rejects(f.m('finish', { upload, sha256: '' }), /no such upload/);
  } finally { f.host.close(); }
});

test('a saved place is searched and taken from here: only a file a running call names, and the piece goes over in parts', async () => {
  let at = 1_000_000;
  const f = fixture({ chunkBytes: 400, now: () => at });
  try {
    const town = path.join(f.art, 'Town.rbxl');
    fs.writeFileSync(town, writePlace());
    const ask = (limit) => f.m('search', { path: town, query: { className: 'Part', limit } });
    await assert.rejects(ask(1), /not in what a running call/);
    await assert.rejects(f.m('take', { path: town, paths: ['game.Workspace.House'] }), /not in what a running call/);
    const over = f.host.calling(call({ file_path: town }));
    assert.deepEqual(await ask(2), await searchPlace(town, { className: 'Part', limit: 2 }));
    await assert.rejects(f.m('search', { path: town, query: { name: '*', limit: 50 } }), /fewer rows/);
    await assert.rejects(f.m('search', { path: path.join(f.art, 'Gone.rbxl'), query: { limit: 1 } }), /not in what a running call/);
    await assert.rejects(f.m('take', { path: town, paths: ['game.Workspace.Nope'] }), /Nope/);
    const own = await takeFromPlace(town, ['game.Workspace.House']);
    const { piece, size, ...about } = await f.m('take', { path: town, paths: ['game.Workspace.House'] });
    const { bytes, ...same } = own;
    assert.deepEqual(about, same);
    over();
    // The piece is in the app now: the call it was for may fetch the rest of it.
    const parts = [];
    for (let got = 0; got < size;) { const b = Buffer.from((await f.m('piece', { piece, offset: got })).data, 'base64'); parts.push(b); got += b.length; }
    assert.ok(parts.length > 1);
    assert.ok(Buffer.concat(parts).equals(bytes));
    await f.m('drop', { piece });
    await assert.rejects(f.m('piece', { piece, offset: 0 }), /given up/);
    // One the hub never fetched goes when the next request comes.
    const again = f.host.calling(call({ file_path: town }));
    const left = await f.m('take', { path: town, paths: ['game.Workspace.House'] });
    at += DEVICES_LINK_PIECES_ABANDONED_MS + 1;
    await f.m('stat', { path: town });
    await assert.rejects(f.m('piece', { piece: left.piece, offset: 0 }), /given up/);
    again();
  } finally { f.host.close(); }
});

test('a folder setting counts by where a path really is on this PC', async () => {
  const f = fixture();
  try {
    const inside = async (file, within) => (await f.m('stat', { path: file, within })).inside;
    fs.symlinkSync(f.art, path.join(f.home, 'pictures'), 'junction');
    fs.mkdirSync(path.join(f.home, 'art-old'));
    const sign = path.join(f.art, 'shop', 'sign.png');
    const over = f.host.calling(call({ a: f.home }));
    assert.equal(await inside(sign, [path.join(f.home, 'none'), path.join(f.home, 'pictures')]), true, 'through a link');
    assert.equal(await inside(path.join(f.art, 'new.png'), [f.art]), true, 'a file still to be made');
    assert.equal(await inside(path.join(f.home, 'art-old', 'x.png'), [f.art]), false);
    assert.equal(await inside(sign, []), false);
    assert.equal(await inside(sign, ['art', '//other/share', process.platform === 'win32' ? '/Users/x' : 'C:/x', '~/no-such-folder']), false, 'folders that are not paths here');
    assert.ok(!('inside' in await f.m('stat', { path: sign })));
    over();
  } finally { f.host.close(); }
});

test('a results folder that cannot be made fails only what is saved there: the rest works, and so does saving once it can', async () => {
  const f = fixture();
  try {
    const inTheWay = path.join(f.dataDir, 'results');
    assert.ok(!fs.existsSync(inTheWay), 'nothing is made while the app starts');
    fs.writeFileSync(inTheWay, 'a file where the folder goes');
    await assert.rejects(f.write({ result: 'images/a.png' }, 'a picture'), /results/);
    assert.deepEqual(await f.m('tidy', { folder: 'images', days: 1 }), { deleted: 0 });
    const over = f.host.calling(call({ file: path.join(f.art, 'note.txt') }));
    assert.equal(await f.read(path.join(f.art, 'note.txt')), 'hello');
    over();
    fs.rmSync(inTheWay);
    const saved = await f.write({ result: 'images/a.png' }, 'a picture');
    assert.equal(fs.readFileSync(saved.path, 'utf8'), 'a picture');
  } finally { f.host.close(); }
});

test('a request that waits for a person on a Mac is answered meanwhile, holds up no other, and is done once', async () => {
  let allow = () => {};
  const done = [];
  const threads = { close() {}, work: async (work, p) => { done.push(work); if (p.path.includes('Documents')) await new Promise((r) => { allow = r; }); return { kind: 'file', path: p.path }; } };
  const f = fixture({ threads, platform: 'darwin', holdMs: 30 });
  const waits = await f.m('stat', { path: '/Users/kim/Documents/a.png', ask: 'one' });
  assert.equal(waits.waiting, true);
  assert.match(waits.why, /click Allow/);
  assert.equal((await f.m('stat', { path: '/tmp/b', ask: 'two' })).kind, 'file');
  assert.equal((await f.m('stat', { path: '/Users/kim/Documents/a.png', ask: 'one' })).waiting, true);
  allow();
  await new Promise((r) => { setImmediate(r); });
  assert.equal((await f.m('stat', { path: '/Users/kim/Documents/a.png', ask: 'one' })).kind, 'file');
  assert.equal(done.length, 2, 'asked three times, done once');
  const denied = fixture({ platform: 'darwin', threads: { close() {}, work: async () => { throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }); } } });
  await assert.rejects(denied.m('stat', { path: '/Users/kim/Documents/a.png', ask: 'x' }), /Privacy & Security/);
});

test('over the link: while an agent on the paired machine waits for its call, the hub reads and writes the files it names there, and only those', async () => {
  const gw = await createGateway({ machines: [mockMachine('win')], dataDir: tmpDir(), port: 0, devicePort: 0, mode: 'full', deps: testDeps({ addMachines: { randomCode: () => '424242' } }) });
  const dataDir = tmpDir();
  const app = await startDevice({
    secrets: new MemorySecretStore(), version: '3.0.0-test', hostname: 'imac', platform: 'darwin', agentMcpPort: 0, dataDir,
    placeHost: new FakePlaceHost({ machine: 'imac', os: 'mac', remote: false, clock: new FakeClock() }),
    studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'imac-studio' } },
  });
  const agent = new Client({ name: 'claude-code', version: '1.0.0' });
  try {
    const issued = await fetch(`${gw.url.replace(/\/mcp$/, '')}/api/devices/pairing`, { method: 'POST', headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() } });
    assert.equal(issued.status, 201);
    await app.client.pair({ hubUrl: gw.devices.base, code: '424242' });
    await waitFor(() => gw.devices.offers('imac', 'files.stat').ok, 15000, 'the app with files');
    const folder = tmpDir();
    const file = path.join(folder, 'sign.png');
    fs.writeFileSync(file, 'a sign');
    const ask = (method, params) => gw.devices.call('imac', method, params);
    await assert.rejects(ask('files.stat', { path: file }), /not in what a running call/);
    // The tool, as step 1's second part will have it: it reads the caller's file while the call runs.
    const real = gw.router.call.bind(gw.router);
    const seen = {};
    gw.router.call = async (name, args, ctx) => {
      if (name !== 'save_image') return real(name, args, ctx);
      const s = await ask('files.stat', { path: args.image });
      seen.read = Buffer.from((await ask('files.read', { path: args.image, offset: 0, size: s.size, modifiedAt: s.modifiedAt })).data, 'base64').toString();
      const { upload } = await ask('files.begin', { path: args.destination, size: 6 });
      await ask('files.put', { upload, index: 0, data: Buffer.from('copied').toString('base64') });
      seen.wrote = (await ask('files.finish', { upload, sha256: sha('copied') })).path;
      seen.pairing = await ask('files.stat', { path: path.join(dataDir, 'results', '..', '..') }).catch((e) => e.message);
      return { content: [{ type: 'text', text: 'done' }] };
    };
    await agent.connect(new StreamableHTTPClientTransport(new URL(app.agentMcp.url)));
    const out = await agent.callTool({ name: 'save_image', arguments: { image: file, destination: path.join(folder, 'copy.png'), intent: 'copy' } });
    assert.equal(textOf(out), 'done');
    assert.equal(seen.read, 'a sign');
    assert.equal(fs.readFileSync(seen.wrote, 'utf8'), 'copied');
    assert.match(seen.pairing, /not in what a running call|not a full path/);
    await assert.rejects(ask('files.stat', { path: file }), /not in what a running call/, 'the call is over');
  } finally {
    await agent.close().catch(() => {});
    await app.stop();
    await gw.close();
  }
});
