// @ts-check
// A binary place file (.rbxl) read part by part, without Lune: its classes and instance counts, and per class and
// property the value type and (for strings, binary data included) each value. publish_place's carry check compares
// the downloaded place with the same place written back by Lune, unmerged, to find anything Lune would lose
// (TEST_COPIES_PUBLISH_MERGE_REFUSES_LOSS).
//
// Format: "<roblox!" + signature, version, class and instance counts, 8 reserved bytes; then chunks: a 4-byte name,
// compressed length, uncompressed length, 4 reserved bytes and the data (stored, LZ4 or zstd). INST names a class and
// its instance count; PROP holds one property's values for every instance of a class.
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { TEST_COPIES_PUBLISH_MERGE_SAVED_NAMES } from '../../constants/testCopies.js';

const MAGIC = '<roblox!'; // not-a-rule: file format
const HEADER_BYTES = 32; // not-a-rule: file format
const CHUNK_HEADER_BYTES = 16; // not-a-rule: file format
const NAME_BYTES = 4; // not-a-rule: file format
const ZSTD_MAGIC = 0x28b52ffd; // not-a-rule: file format
const LZ4_RUN = 15; // not-a-rule: LZ4 token nibble that continues a length
const LZ4_BYTE_RUN = 255; // not-a-rule: LZ4 length byte that continues
const LZ4_MIN_MATCH = 4; // not-a-rule: LZ4 format
const NIBBLE = 4; // not-a-rule: bits
const LOW_NIBBLE = 0x0f; // not-a-rule: bit mask
const BYTE = 8; // not-a-rule: bits
const U32 = 4; // not-a-rule: bytes
const TYPE_STRING = 1; // not-a-rule: file format (String and BinaryString)
const TYPE_PHYSICAL = 25; // not-a-rule: file format (PhysicalProperties)
const PHYSICAL_CUSTOM = 1; // not-a-rule: file format (5 floats follow)
const PHYSICAL_CUSTOM_ACOUSTIC = 3; // not-a-rule: file format (6 floats follow, the 6th AcousticAbsorption)
const PHYSICAL_FIELDS = 5; // not-a-rule: file format
const FLOAT = 4; // not-a-rule: bytes
const ACOUSTIC_DEFAULT = 1; // not-a-rule: Roblox's default AcousticAbsorption
const ATTRIBUTES = 'AttributesSerialize'; // not-a-rule: property name (attributes are compared by Lune's own reader)

/** LZ4 block decompression. @param {Buffer} src @param {number} size */
function lz4(src, size) {
  const out = Buffer.alloc(size);
  let i = 0, o = 0;
  const length = (/** @type {number} */ n) => { if (n !== LZ4_RUN) return n; let b; do { b = src[i++]; n += b; } while (b === LZ4_BYTE_RUN); return n; };
  while (i < src.length) {
    const token = src[i++];
    const literals = length(token >> NIBBLE);
    src.copy(out, o, i, i + literals); i += literals; o += literals;
    if (i >= src.length) break;
    const offset = src[i] | (src[i + 1] << BYTE); i += 2;
    const match = length(token & LOW_NIBBLE) + LZ4_MIN_MATCH;
    for (let k = 0, from = o - offset; k < match; k++) out[o++] = out[from + k];
  }
  return out;
}

/**
 * @typedef {{type: number, count: number, body: Buffer}} Property
 * @typedef {{classes: Map<string, number>, properties: Map<string, Property>}} PlaceParts
 */

/** Whether bytes are a binary place file. @param {Buffer} bytes */
export const isBinaryPlace = (bytes) => bytes.length >= HEADER_BYTES && bytes.toString('latin1', 0, MAGIC.length) === MAGIC;

/**
 * A binary place file's classes (instance count by class name) and properties ('Class.Property').
 * @param {Buffer} bytes @returns {PlaceParts}
 */
export function placeParts(bytes) {
  if (!isBinaryPlace(bytes)) throw new Error('not a binary place file');
  /** @type {Map<number, {name: string, count: number}>} */
  const byId = new Map();
  /** @type {Map<string, number>} */
  const classes = new Map();
  /** @type {Map<string, Property>} */
  const properties = new Map();
  let at = HEADER_BYTES;
  while (at + CHUNK_HEADER_BYTES <= bytes.length) {
    const name = bytes.toString('latin1', at, at + NAME_BYTES).replace(/\0/g, '');
    const packed = bytes.readUInt32LE(at + NAME_BYTES), size = bytes.readUInt32LE(at + NAME_BYTES + U32);
    at += CHUNK_HEADER_BYTES;
    /** @type {Buffer} */
    let data;
    if (packed === 0) { data = bytes.subarray(at, at + size); at += size; } else {
      const raw = bytes.subarray(at, at + packed); at += packed;
      data = raw.readUInt32BE(0) === ZSTD_MAGIC ? zlib.zstdDecompressSync(raw) : lz4(raw, size);
    }
    if (name === 'END') break;
    if (name === 'INST') {
      const id = data.readUInt32LE(0), len = data.readUInt32LE(U32);
      const className = data.toString('utf8', U32 + U32, U32 + U32 + len);
      const count = data.readUInt32LE(U32 + U32 + len + 1);
      byId.set(id, { name: className, count });
      classes.set(className, (classes.get(className) ?? 0) + count);
    } else if (name === 'PROP') {
      const id = data.readUInt32LE(0), len = data.readUInt32LE(U32);
      const owner = byId.get(id);
      if (!owner) continue;
      const property = data.toString('utf8', U32 + U32, U32 + U32 + len);
      properties.set(`${owner.name}.${property}`, { type: data[U32 + U32 + len], count: owner.count, body: data.subarray(U32 + U32 + len + 1) });
    }
  }
  return { classes, properties };
}

/** Each string value's digest, counted. @param {Property} p */
function strings(p) {
  /** @type {Map<string, number>} */
  const out = new Map();
  let at = 0;
  for (let k = 0; k < p.count && at + U32 <= p.body.length; k++) {
    const len = p.body.readUInt32LE(at);
    const digest = crypto.createHash('sha1').update(p.body.subarray(at + U32, at + U32 + len)).digest('hex');
    out.set(digest, (out.get(digest) ?? 0) + 1);
    at += U32 + len;
  }
  return out;
}

/** How many custom physical properties set an AcousticAbsorption other than the default. @param {Property} p */
function customAcoustic(p) {
  let n = 0, at = 0;
  for (let k = 0; k < p.count && at < p.body.length; k++) {
    const flag = p.body[at++];
    if (flag === PHYSICAL_CUSTOM) at += PHYSICAL_FIELDS * FLOAT;
    else if (flag === PHYSICAL_CUSTOM_ACOUSTIC) {
      if (p.body.readFloatLE(at + PHYSICAL_FIELDS * FLOAT) !== ACOUSTIC_DEFAULT) n++;
      at += (PHYSICAL_FIELDS + 1) * FLOAT;
    }
  }
  return n;
}

/** Whether a property's value is empty: every byte but a leading tag byte is zero. @param {Property} p */
const empty = (p) => p.body.subarray(1).every((b) => b === 0);

/**
 * What the second file (the first written back by Lune, unmerged) lost of the first: each lost thing in words.
 * Kept: a property under the saved name Lune writes (TEST_COPIES_PUBLISH_MERGE_SAVED_NAMES), a dropped property whose
 * value is empty, a value written with another type tag, attributes (Lune re-encodes them; its own reader compares).
 * @param {Buffer} original @param {Buffer} written @returns {string[]}
 */
export function placeLosses(original, written) {
  const a = placeParts(original), b = placeParts(written);
  /** @type {string[]} */
  const lost = [];
  for (const [name, count] of a.classes) {
    const left = b.classes.get(name) ?? 0;
    if (left !== count) lost.push(`${count - left} of ${count} ${name} instance(s)`);
  }
  const saved = /** @type {Record<string, string>} */ (TEST_COPIES_PUBLISH_MERGE_SAVED_NAMES);
  for (const [key, p] of a.properties) {
    const q = b.properties.get(key) ?? (saved[key] ? b.properties.get(saved[key]) : undefined);
    if (!q) {
      if (!empty(p)) lost.push(`${key} (dropped)`);
      continue;
    }
    if (p.type === TYPE_PHYSICAL) {
      const n = customAcoustic(p);
      if (n) lost.push(`${key}: ${n} custom AcousticAbsorption value(s)`);
    } else if (p.type === TYPE_STRING && q.type === TYPE_STRING && !key.endsWith(`.${ATTRIBUTES}`)) {
      const x = strings(p), y = strings(q);
      const same = x.size === y.size && [...x].every(([digest, n]) => y.get(digest) === n);
      if (!same) lost.push(`${key} (values changed)`);
    }
  }
  return lost;
}
