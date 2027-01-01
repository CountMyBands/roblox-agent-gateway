// @ts-check
// Taking some instances' values out of one property's chunk. Each type of the format has a way to pass over all n
// values and keep the picked ones, without understanding them: only references to other instances and to shared strings
// are translated, since both are numbered anew in the file that comes out.
import { readReferents, u32, writeReferents } from './format.js';

/** @typedef {import('./format.js').ChunkReader} ChunkReader */
/**
 * @typedef {object} Taken what the piece needs besides its values
 * @property {(referent: number) => number} referent an instance's new number; -1 when it is not in the piece
 * @property {(shared: number) => number} shared a shared string's new number
 */
/** @typedef {(r: ChunkReader, n: number, picks: number[], taken: Taken) => Promise<Buffer[]>} Take */

// Widths in this file are the format's own.
/** n values of `size` bytes, one after the other. @param {number} size @returns {Take} */
const plain = (size) => async (r, n, picks) => {
  const all = await r.read(n * size);
  return [Buffer.concat(picks.map((i) => all.subarray(i * size, (i + 1) * size)))];
};

/** n values of `size` bytes as columns. @param {number} size @returns {Take} */
const columns = (size) => async (r, n, picks) => {
  const all = await r.read(n * size);
  const out = Buffer.allocUnsafe(picks.length * size);
  for (let b = 0; b < size; b++) for (let j = 0; j < picks.length; j++) out[b * picks.length + j] = all[b * n + picks[j]];
  return [out];
};

/** Several parts after each other. @param {Take[]} parts @returns {Take} */
const both = (...parts) => async (r, n, picks, taken) => {
  const out = [];
  for (const part of parts) out.push(...await part(r, n, picks, taken));
  return out;
};
/** @param {number} times @param {Take} part */
const repeat = (times, part) => both(...Array.from({ length: times }, () => part));

/**
 * Values of different lengths: `one` reads one value and answers its bytes, or passes over it.
 * @param {(r: ChunkReader, keep: boolean) => Promise<Buffer[]>} one @returns {Take}
 */
const each = (one) => async (r, n, picks) => {
  const out = [];
  for (let i = 0, j = 0; i < n; i++) {
    const keep = picks[j] === i;
    if (keep) j++;
    const value = await one(r, keep);
    if (keep) out.push(...value.map((b) => Buffer.from(b)));
  }
  return out;
};

const U32_BYTES = 4; // not-a-rule: file format
/** @param {ChunkReader} r @param {boolean} keep @param {number} [each] bytes for each one counted */
async function counted(r, keep, each = 1) {
  if (!r.ready(U32_BYTES)) await r.fill(U32_BYTES);
  const length = r.take(U32_BYTES).readUInt32LE(0);
  if (!keep) { await r.skip(length * each); return []; }
  return [u32(length), await r.read(length * each)];
}

const strings = each((r, keep) => counted(r, keep));

/** @type {Take} */
const referents = async (r, n, picks, taken) => {
  const all = readReferents(await r.read(n * U32_BYTES), n);
  return [writeReferents(picks.map((i) => taken.referent(all[i])))];
};

/** @type {Take} */
const shared = async (r, n, picks, taken) => {
  const all = await r.read(n * U32_BYTES);
  const out = Buffer.allocUnsafe(picks.length * U32_BYTES);
  picks.forEach((i, j) => {
    const to = taken.shared(((all[i] << 24) | (all[n + i] << 16) | (all[2 * n + i] << 8) | all[3 * n + i]) >>> 0); // not-a-rule: file format
    for (let b = 0; b < U32_BYTES; b++) out[b * picks.length + j] = to >>> (24 - 8 * b); // not-a-rule: file format
  });
  return [out];
};

/** A rotation: one byte, and when that is 0 the rotation itself. @param {number} size */
const rotation = (size) => each(async (r) => {
  const id = Buffer.from(await r.read(1));
  return id[0] === 0 ? [id, Buffer.from(await r.read(size))] : [id];
});
const vector3 = repeat(3, columns(4)); // not-a-rule: file format
const cframe = both(rotation(36), vector3); // not-a-rule: file format

/** PhysicalProperties: a byte saying whether there are own values (bit 1), and whether a sixth one follows (bit 2). */
const physical = each(async (r) => {
  const kind = Buffer.from(await r.read(1));
  if (!(kind[0] & 1)) return [kind];
  return [kind, Buffer.from(await r.read(kind[0] & 2 ? 24 : 20))]; // not-a-rule: file format
});

const font = each(async (r, keep) => [
  ...await counted(r, keep),
  ...[Buffer.from(await r.read(3))], // not-a-rule: file format (weight, style)
  ...await counted(r, keep),
]);

/** A marker byte in front of a part that has its own type. @type {Take} */
const marker = async (r) => [Buffer.from(await r.read(1))];

/**
 * Content: what each value is (none, an address, an instance), then the addresses, then the instances, then
 * references to instances of other files. @type {Take}
 */
const content = async (r, n, picks, taken) => {
  const NONE = 0; const URI = 1; const OBJECT = 2; // not-a-rule: file format
  const kinds = readReferentsPlain(await r.read(n * U32_BYTES), n);
  const wanted = new Set(picks);
  const keep = { [URI]: /** @type {number[]} */ ([]), [OBJECT]: /** @type {number[]} */ ([]) };
  const seen = { [URI]: 0, [OBJECT]: 0 };
  for (let i = 0; i < n; i++) {
    const kind = kinds[i];
    if (kind === NONE) continue;
    if (kind !== URI && kind !== OBJECT) throw new Error('unknown kind of content');
    if (wanted.has(i)) keep[kind].push(seen[kind]);
    seen[kind]++;
  }
  const uris = await strings(r, await r.u32(), keep[URI], taken);
  const objects = await referents(r, await r.u32(), keep[OBJECT], taken);
  const outside = await r.u32();
  await r.skip(outside * U32_BYTES);
  if (outside) throw new Error('content of another file');
  return [writeZigzag(picks.map((i) => kinds[i])), u32(keep[URI].length), ...uris, u32(keep[OBJECT].length), ...objects, u32(0)];
};
/** Columns of zigzag numbers that stand on their own. @param {Buffer} bytes @param {number} n */
function readReferentsPlain(bytes, n) {
  const sums = readReferents(bytes, n);
  for (let i = n - 1; i > 0; i--) sums[i] -= sums[i - 1];
  return sums;
}
/** @param {number[]} values */
function writeZigzag(values) { let sum = 0; return writeReferents(values.map((v) => { sum += v; return sum; })); }

/**
 * How to take values of each type, by its number in the file. A type that is not here is left out of the piece and
 * named in the answer.
 * @type {Record<number, Take>}
 */
export const TYPES = {
  0x01: strings, // not-a-rule: file format
  0x02: plain(1), // not-a-rule: file format (Bool)
  0x03: columns(4), // not-a-rule: file format (Int32)
  0x04: columns(4), // not-a-rule: file format (Float32)
  0x05: plain(8), // not-a-rule: file format (Float64)
  0x06: repeat(2, columns(4)), // not-a-rule: file format (UDim)
  0x07: repeat(4, columns(4)), // not-a-rule: file format (UDim2)
  0x08: plain(24), // not-a-rule: file format (Ray)
  0x09: plain(1), // not-a-rule: file format (Faces)
  0x0a: plain(1), // not-a-rule: file format (Axes)
  0x0b: columns(4), // not-a-rule: file format (BrickColor)
  0x0c: vector3, // not-a-rule: file format (Color3)
  0x0d: repeat(2, columns(4)), // not-a-rule: file format (Vector2)
  0x0e: vector3, // not-a-rule: file format
  0x10: cframe, // not-a-rule: file format
  0x11: both(rotation(16), vector3), // not-a-rule: file format (CFrame, its rotation as a quaternion)
  0x12: columns(4), // not-a-rule: file format (Enum)
  0x13: referents, // not-a-rule: file format
  0x14: plain(6), // not-a-rule: file format (Vector3int16)
  0x15: each((r, keep) => counted(r, keep, 12)), // not-a-rule: file format (NumberSequence)
  0x16: each((r, keep) => counted(r, keep, 20)), // not-a-rule: file format (ColorSequence)
  0x17: plain(8), // not-a-rule: file format (NumberRange)
  0x18: repeat(4, columns(4)), // not-a-rule: file format (Rect)
  0x19: physical, // not-a-rule: file format
  0x1a: repeat(3, columns(1)), // not-a-rule: file format (Color3uint8)
  0x1b: columns(8), // not-a-rule: file format (Int64)
  0x1c: shared, // not-a-rule: file format
  0x1d: strings, // not-a-rule: file format (Bytecode)
  0x1e: both(marker, cframe, marker, plain(1)), // not-a-rule: file format (a CFrame that may be missing)
  0x1f: columns(16), // not-a-rule: file format (UniqueId)
  0x20: font, // not-a-rule: file format
  0x21: columns(8), // not-a-rule: file format (SecurityCapabilities)
  0x22: content, // not-a-rule: file format
};
