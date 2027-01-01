// A small place file for tests, written with the format's own pieces: every type of value, two parts with one name, a
// weld to something outside the piece, shared strings.
import { string, u32, writeChunk, writeEnd, writeHeader, writeReferents } from '../src/places/format.js';

/** n values of `size` bytes as columns; value i's bytes are all `first + i`. */
export const columns = (n, size, first) => { const b = Buffer.alloc(n * size); for (let c = 0; c < size; c++) for (let i = 0; i < n; i++) b[c * n + i] = first + i; return b; };
export const plain = (n, size, first) => Buffer.concat(Array.from({ length: n }, (_, i) => Buffer.alloc(size, first + i)));
export const strings = (...all) => Buffer.concat(all.map((s) => string(s)));
export const column32 = (...all) => { const b = Buffer.alloc(all.length * 4); all.forEach((v, i) => b.writeUInt32BE(v, 0)); const out = Buffer.alloc(all.length * 4); all.forEach((v, i) => { for (let c = 0; c < 4; c++) out[c * all.length + i] = (v >>> (24 - 8 * c)) & 255; }); return out; };

const PARTS = [3, 4, 5, 6]; // Wall, Wall, Roof (in House), Loose (in Workspace)
/** The value of part i for each type, as the file has them for all four: [type, all, how part i's own bytes look]. */
export const TYPED = [
  [0x02, (n, f) => plain(n, 1, f)], [0x03, (n, f) => columns(n, 4, f)], [0x04, (n, f) => columns(n, 4, f)], [0x05, (n, f) => plain(n, 8, f)],
  [0x06, (n, f) => Buffer.concat([columns(n, 4, f), columns(n, 4, f + 50)])], [0x08, (n, f) => plain(n, 24, f)], [0x0e, (n, f) => Buffer.concat([0, 20, 40].map((a) => columns(n, 4, f + a)))],
  [0x14, (n, f) => plain(n, 6, f)], [0x17, (n, f) => plain(n, 8, f)], [0x1a, (n, f) => Buffer.concat([0, 20, 40].map((a) => columns(n, 1, f + a)))],
  [0x1b, (n, f) => columns(n, 8, f)], [0x1f, (n, f) => columns(n, 16, f)], [0x21, (n, f) => columns(n, 8, f)],
];

/**
 * game: Workspace (1) { House (2, Model) { Wall 3, Wall 4, Roof 5 }, Loose 6, Weld 7 in Roof to Loose, 'Mr. Smith' 8 }, ServerStorage (9).
 * @param {{pack?: (name: string, parts: Buffer[]) => Buffer[]}} [o]
 */
export function writePlace({ pack = writeChunk } = {}) {
  const inst = (id, name, service, refs) => pack('INST', [u32(id), string(name), Buffer.from([service ? 1 : 0]), u32(refs.length), writeReferents(refs), ...(service ? [Buffer.alloc(refs.length, 1)] : [])]);
  const prop = (id, name, type, ...values) => pack('PROP', [u32(id), string(name), Buffer.from([type]), ...values]);
  const own = Buffer.from([0]);
  const rotation = (v) => Buffer.concat([own, Buffer.alloc(36, v)]);
  const chunks = [
    pack('SSTR', [u32(0), u32(3), ...['unused mesh', 'roof mesh', 'wall mesh'].flatMap((s, i) => [Buffer.alloc(16, i + 1), string(s)])]),
    inst(0, 'Workspace', true, [1]), inst(1, 'Model', false, [2, 8]), inst(2, 'Part', false, PARTS), inst(3, 'Weld', false, [7]), inst(4, 'ServerStorage', true, [9]),
    prop(0, 'Name', 1, strings('Workspace')), prop(1, 'Name', 1, strings('House', 'Mr. Smith')), prop(2, 'Name', 1, strings('Wall', 'Wall', 'Roof', 'Loose')), prop(3, 'Name', 1, strings('Weld')), prop(4, 'Name', 1, strings('ServerStorage')),
    prop(2, 'Tags', 1, strings('', 'Solid\0Brick', 'Solid', '')),
    ...TYPED.map(([type, make]) => prop(2, `T${type}`, type, make(4, 1))),
    prop(2, 'CFrame', 0x10, Buffer.from([2]), rotation(9), Buffer.from([3]), rotation(8), columns(4, 4, 1), columns(4, 4, 11), columns(4, 4, 21)),
    prop(2, 'Physical', 0x19, Buffer.from([0]), Buffer.from([1]), Buffer.alloc(20, 5), Buffer.from([3]), Buffer.alloc(24, 6), Buffer.from([2])),
    prop(2, 'Size', 0x15, u32(1), Buffer.alloc(12, 1), u32(2), Buffer.alloc(24, 2), u32(0), u32(1), Buffer.alloc(12, 4)),
    prop(2, 'Font', 0x20, ...['a', 'bb', 'ccc', 'd'].flatMap((f, i) => [string(f), Buffer.alloc(3, i), string('')])),
    prop(2, 'Mesh', 0x1c, column32(2, 2, 1, 0)),
    // none, an address, an instance (House), an address
    prop(2, 'Content', 0x22, column32(0, 2, 4, 2), u32(2), strings('rbxassetid://1', 'rbxassetid://2'), u32(1), writeReferents([2]), u32(0)),
    prop(2, 'UniqueId', 0x1f, columns(4, 16, 9)),
    prop(2, 'Strange', 0x7e, Buffer.from('a type of tomorrow')),
    prop(3, 'Part0', 0x13, writeReferents([5])), prop(3, 'Part1', 0x13, writeReferents([6])),
    pack('PRNT', [Buffer.from([0]), u32(9), writeReferents([3, 4, 7, 5, 2, 6, 8, 1, 9]), writeReferents([2, 2, 5, 2, 1, 1, 1, -1, -1])]),
  ];
  return Buffer.concat([writeHeader(5, 9), ...chunks.flat(), ...writeEnd()]);
}
