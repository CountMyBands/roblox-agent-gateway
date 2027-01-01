// Looking inside a saved place and taking pieces out of it (src/places), on the small place of placeFixture.mjs.
import './temp.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { lz4, string, u32, writeChunk, writeEnd, writeHeader, writeReferents } from '../src/places/format.js';
import { PlaceFile, find, outline, pathOf } from '../src/places/pieces.js';
import { searchPlace, takeFromPlace } from '../src/places/index.js';
import { zstdProblem } from '../scripts/zstd-check.mjs';
import { tmpDir } from './helpers.mjs';
import { TYPED, column32, columns, strings, writePlace } from './placeFixture.mjs';

function placeFile(bytes = writePlace(), name = 'Town.rbxl') { const file = path.join(tmpDir(), name); fs.writeFileSync(file, bytes); return file; }

/** Each property of a file: 'Class.Name' -> its bytes after the type. */
async function propertiesOf(file) {
  const place = new PlaceFile(file);
  const names = new Map(); const out = {};
  for (const c of place.chunks) {
    const r = place.open(c);
    if (c.name === 'INST') names.set(await r.u32(), (await r.string()).toString());
    if (c.name === 'PROP') { const of = names.get(await r.u32()); const name = (await r.string()).toString(); await r.u8(); out[`${of}.${name}`] = Buffer.from(await r.read(r.left)); }
    if (c.name === 'SSTR') out.SSTR = Buffer.from(await r.read(r.left));
    r.close();
  }
  const o = await outline(place);
  place.close();
  return { out, o };
}

test('search: what a folder holds, and by name, class and tag, with paths that lead back to the same instance', async () => {
  const file = placeFile();
  const at = async (q) => (await searchPlace(file, { limit: 50, ...q })).found;
  assert.deepEqual(await at({}), [{ path: 'game.Workspace', class: 'Workspace', inside: 7 }, { path: 'game.ServerStorage', class: 'ServerStorage' }]);
  assert.deepEqual((await at({ under: 'game.Workspace' })).map((f) => f.path), ['game.Workspace.House', 'game.Workspace.Loose', 'game.Workspace.Mr. Smith']);
  assert.deepEqual((await at({ name: 'wall' })).map((f) => f.path), ['game.Workspace.House.Wall', 'game.Workspace.House.Wall[2]']);
  assert.deepEqual((await at({ name: '*o*se' })).map((f) => f.path), ['game.Workspace.House', 'game.Workspace.Loose']);
  assert.deepEqual(await at({ tag: 'Brick' }), [{ path: 'game.Workspace.House.Wall[2]', class: 'Part', tags: ['Solid', 'Brick'] }]);
  assert.deepEqual((await at({ className: 'Part', under: 'game.Workspace.House' })).length, 3);
  const page = await searchPlace(file, { className: 'Part', limit: 1, offset: 2 });
  assert.deepEqual([page.total, page.found.length], [4, 1]);
  assert.equal(page.saved.savedAt, fs.statSync(file).mtime.toISOString());
  await assert.rejects(at({ under: 'game.Workspace.Hut' }), /'game\.Workspace' has no child 'Hut'/);
  const place = new PlaceFile(file);
  const o = await outline(place);
  place.close();
  for (const ref of o.order) assert.equal(find(o, pathOf(o, ref)), ref, pathOf(o, ref));
});

test('take: an instance with all inside it, each value as it was, references and shared strings numbered anew', async () => {
  const before = fs.readFileSync(placeFile());
  const file = placeFile(before);
  const piece = await takeFromPlace(file, ['game.Workspace.House', 'game.Workspace.House.Roof']);
  assert.deepEqual(piece.roots, [{ path: 'game.Workspace.House', class: 'Model' }], 'one inside another is taken once');
  assert.equal(piece.count, 5);
  assert.deepEqual(piece.emptied, [{ property: 'Weld.Part1', instances: 1 }], 'the weld\'s other part is outside');
  assert.deepEqual(piece.leftOut, ['Part.Strange']);
  const { out, o } = await propertiesOf(placeFile(piece.bytes, 'House.rbxm'));
  assert.deepEqual(o.order.map((r) => pathOf(o, r)), ['game.House.Wall', 'game.House.Wall[2]', 'game.House.Roof.Weld', 'game.House.Roof', 'game.House']);
  for (const [type, make] of TYPED) assert.deepEqual(out[`Part.T${type}`], make(3, 1), `type ${type}`);
  assert.deepEqual(out['Part.CFrame'], Buffer.concat([Buffer.from([2, 0]), Buffer.alloc(36, 9), Buffer.from([3]), columns(3, 4, 1), columns(3, 4, 11), columns(3, 4, 21)]));
  assert.deepEqual(out['Part.Physical'], Buffer.concat([Buffer.from([0, 1]), Buffer.alloc(20, 5), Buffer.from([3]), Buffer.alloc(24, 6)]));
  assert.deepEqual(out['Part.Size'], Buffer.concat([u32(1), Buffer.alloc(12, 1), u32(2), Buffer.alloc(24, 2), u32(0)]));
  assert.deepEqual(out['Part.Mesh'], column32(0, 0, 1));
  assert.deepEqual(out.SSTR, Buffer.concat([u32(0), u32(2), Buffer.alloc(16, 3), string('wall mesh'), Buffer.alloc(16, 2), string('roof mesh')]), 'only the meshes it uses');
  assert.deepEqual(out['Part.Content'], Buffer.concat([column32(0, 2, 4), u32(1), strings('rbxassetid://1'), u32(1), writeReferents([0]), u32(0)]));
  assert.equal(out['Part.UniqueId'], undefined, 'no numbers that belong to the place, as in a model Studio saves');
  assert.deepEqual(out['Weld.Part0'], writeReferents([3]), 'the Roof, by its new number');
  assert.deepEqual(out['Weld.Part1'], writeReferents([-1]));
  assert.ok(fs.readFileSync(file).equals(before), 'the place file is only read');
});

test('take: not a service, not the whole place, and a path that is not there says where it stops', async () => {
  const file = placeFile();
  await assert.rejects(takeFromPlace(file, ['game.Workspace']), /is a service/);
  await assert.rejects(takeFromPlace(file, ['game']), /the whole place/);
  await assert.rejects(takeFromPlace(file, ['game.Workspace.House.Door']), /'game\.Workspace\.House' has no child 'Door'/);
});

test('a chunk reads the same plain, as LZ4 and as zstd; big ones are read in pieces', async () => {
  const head = (name, packed, size) => { const h = Buffer.alloc(16); h.write(name, 'latin1'); h.writeUInt32LE(packed, 4); h.writeUInt32LE(size, 8); return h; };
  const raw = (name, parts) => { const d = Buffer.concat(parts); return [head(name, 0, d.length), d]; };
  // LZ4 with no matches: one run of literals.
  const literals = (name, parts) => {
    const d = Buffer.concat(parts);
    const more = []; for (let n = d.length - 15; d.length >= 15; n -= 255) { more.push(Math.min(n, 255)); if (n < 255) break; }
    const body = Buffer.concat([Buffer.from([Math.min(d.length, 15) << 4, ...more]), d]);
    return [head(name, body.length, d.length), body];
  };
  const whole = await takeFromPlace(placeFile(), ['game.Workspace.House']);
  for (const pack of [raw, literals]) assert.ok((await takeFromPlace(placeFile(writePlace({ pack })), ['game.Workspace.House'])).bytes.equals(whole.bytes));
  assert.equal(lz4(Buffer.from([0x32, 97, 98, 99, 3, 0, 0x10, 33]), 10).toString(), 'abcabcabc!', 'a match that overlaps itself');
  // Three megabytes of text in one value, past what is unpacked at once.
  const big = 'x'.repeat(3 << 20);
  const script = (pack) => placeFile(Buffer.concat([writeHeader(1, 2), ...[
    pack('INST', [u32(0), string('Script'), Buffer.from([0]), u32(2), writeReferents([0, 1])]), pack('PROP', [u32(0), string('Name'), Buffer.from([1]), strings('A', 'B')]),
    pack('PROP', [u32(0), string('Source'), Buffer.from([1]), strings(big, 'print(1)')]), pack('PRNT', [Buffer.from([0]), u32(2), writeReferents([0, 1]), writeReferents([-1, -1])]),
  ].flat(), ...writeEnd()]));
  for (const pack of [raw, writeChunk]) {
    const { out } = await propertiesOf(placeFile((await takeFromPlace(script(pack), ['game.B'])).bytes, 'B.rbxm'));
    assert.deepEqual(out['Script.Source'], strings('print(1)'));
    assert.equal((await propertiesOf(placeFile((await takeFromPlace(script(pack), ['game.A'])).bytes, 'A.rbxm'))).out['Script.Source'].length, big.length + 4);
  }
});

test('jobs run one after another, in the order they came, and one that fails holds up none', async () => {
  const file = placeFile();
  let running = 0; let most = 0; let threads = 0;
  const count = (worker) => { threads++; most = Math.max(most, ++running); worker.once('exit', () => { running--; }); };
  process.on('worker', count);
  try {
    const order = [];
    const ask = (name, job) => job.then(() => order.push(name), () => order.push(`${name} failed`));
    await Promise.all([
      ask('first', searchPlace(file, { limit: 1 })), ask('gone', searchPlace(`${file}.gone`, { limit: 1 })), ask('not there', takeFromPlace(file, ['game.Workspace.Nope'])),
      ask('piece', takeFromPlace(file, ['game.Workspace.House'])), ask('last', searchPlace(file, { limit: 1 })),
    ]);
    assert.deepEqual(order, ['first', 'gone failed', 'not there failed', 'piece', 'last']);
    assert.deepEqual([threads, most], [4, 1]);
  } finally { process.off('worker', count); }
});

test('the start test of a packed build fails one whose zlib cannot unpack zstd', async () => {
  assert.equal(await zstdProblem(zlib), null);
  assert.match(await zstdProblem({ ...zlib, createZstdDecompress: undefined }), /has no createZstdDecompress/);
  assert.match(await zstdProblem({ ...zlib, zstdDecompressSync: () => Buffer.from('no') }), /something else/);
  assert.match(await zstdProblem({ ...zlib, createZstdDecompress: () => { throw new Error('broken'); } }), /broken/);
});

test('a file that is not a place, or is cut off, says so', async () => {
  const good = writePlace();
  await assert.rejects(searchPlace(placeFile(Buffer.from('<roblox version="4"></roblox>'.padEnd(64))), { limit: 1 }), /not a binary Roblox place/);
  await assert.rejects(searchPlace(placeFile(good.subarray(0, good.length - 60)), { limit: 1 }), /cut off/);
});
