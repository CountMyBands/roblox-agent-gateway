// @ts-check
// A binary place file (.rbxl) read part by part, without Lune: its classes and instance counts, per class and property
// the value type and (for strings, binary data included) each value, and each instance's path (its Name and parent).
// publish_place's carry check compares the downloaded place with the same place written back by Lune, unmerged, to
// name anything Lune would lose and on which instances (TEST_COPIES_PUBLISH_LOST_TEXT).
//
// Format: "<roblox!" + signature, version, class and instance counts, 8 reserved bytes; then chunks: a 4-byte name,
// compressed length, uncompressed length, 4 reserved bytes and the data (stored, LZ4 or zstd). INST names a class, its
// instance count and their referents; PROP holds one property's values for every instance of a class, in that order;
// PRNT pairs each instance with its parent. Referents are int32s stored byte-interleaved, zigzag and delta encoded.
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
 * @typedef {{type: number, count: number, body: Buffer, refs: number[]}} Property  refs: the class's instances, in value order
 * @typedef {{classes: Map<string, number>, properties: Map<string, Property>, refsByClass: Map<string, number[]>, pathOf: (ref: number) => string}} PlaceParts
 * @typedef {{lost: string, instances: string[]}} Loss  what was lost, and on which instances (paths below the DataModel)
 */

const ROOT_REF = -1; // not-a-rule: file format (a parent referent of -1 is the DataModel)
const BYTE_MASK = 0xff; // not-a-rule: bit mask
const PRNT_HEADER_BYTES = 5; // not-a-rule: file format (version byte, then the count)

/** Byte-interleaved, zigzag, delta-encoded int32s. @param {Buffer} data @param {number} at @param {number} count */
function referents(data, at, count) {
  const out = new Array(count);
  let last = 0;
  for (let i = 0; i < count; i++) {
    const raw = ((data[at + i] << (3 * BYTE)) | (data[at + count + i] << (2 * BYTE)) | (data[at + 2 * count + i] << BYTE) | (data[at + 3 * count + i] & BYTE_MASK)) >>> 0; // not-a-rule: file format (an int32's 4 bytes, one per plane)
    last += (raw >>> 1) ^ -(raw & 1);
    out[i] = last;
  }
  return out;
}

/** Whether bytes are a binary place file. @param {Buffer} bytes */
export const isBinaryPlace = (bytes) => bytes.length >= HEADER_BYTES && bytes.toString('latin1', 0, MAGIC.length) === MAGIC;

/** Each string value, in instance order. @param {{count: number, body: Buffer}} p @returns {Buffer[]} */
function stringValues(p) {
  /** @type {Buffer[]} */
  const out = [];
  let at = 0;
  for (let k = 0; k < p.count && at + U32 <= p.body.length; k++) {
    const len = p.body.readUInt32LE(at);
    out.push(p.body.subarray(at + U32, at + U32 + len));
    at += U32 + len;
  }
  return out;
}

/**
 * A binary place file's classes (instance count by class name), properties ('Class.Property') and instance paths.
 * @param {Buffer} bytes @returns {PlaceParts}
 */
export function placeParts(bytes) {
  if (!isBinaryPlace(bytes)) throw new Error('not a binary place file');
  /** @type {Map<number, {name: string, count: number, refs: number[]}>} */
  const byId = new Map();
  /** @type {Map<string, number>} */
  const classes = new Map();
  /** @type {Map<string, number[]>} */
  const refsByClass = new Map();
  /** @type {Map<string, Property>} */
  const properties = new Map();
  /** @type {Map<number, string>} */
  const names = new Map();
  /** @type {Map<number, number>} */
  const parents = new Map();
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
      const refs = referents(data, U32 + U32 + len + 1 + U32, count);
      byId.set(id, { name: className, count, refs });
      classes.set(className, (classes.get(className) ?? 0) + count);
      refsByClass.set(className, [...(refsByClass.get(className) ?? []), ...refs]);
    } else if (name === 'PROP') {
      const id = data.readUInt32LE(0), len = data.readUInt32LE(U32);
      const owner = byId.get(id);
      if (!owner) continue;
      const property = data.toString('utf8', U32 + U32, U32 + U32 + len);
      const p = { type: data[U32 + U32 + len], count: owner.count, body: data.subarray(U32 + U32 + len + 1), refs: owner.refs };
      properties.set(`${owner.name}.${property}`, p);
      if (property === 'Name' && p.type === TYPE_STRING) stringValues(p).forEach((v, k) => names.set(owner.refs[k], v.toString('utf8')));
    } else if (name === 'PRNT') {
      const count = data.readUInt32LE(1);
      const children = referents(data, PRNT_HEADER_BYTES, count), of = referents(data, PRNT_HEADER_BYTES + count * U32, count);
      children.forEach((child, k) => parents.set(child, of[k]));
    }
  }
  /** @type {Map<number, string>} */
  const paths = new Map();
  /** An instance's path below the DataModel, names joined by "/" (as publish_place's change list names them). @param {number} ref @returns {string} */
  const pathOf = (ref) => {
    const known = paths.get(ref);
    if (known !== undefined) return known;
    /** @type {string[]} */
    const parts = [];
    const seen = new Set();
    for (let r = /** @type {number|undefined} */ (ref); r !== undefined && r !== ROOT_REF && !seen.has(r); r = parents.get(r)) {
      seen.add(r);
      parts.unshift(names.get(r) ?? '?');
    }
    const out = parts.join('/');
    paths.set(ref, out);
    return out;
  };
  return { classes, properties, refsByClass, pathOf };
}

const digest = (/** @type {Buffer} */ b) => crypto.createHash('sha1').update(b).digest('hex');

/**
 * The instances of the first whose value the second does not have (as many times), leaving out the instances lost
 * altogether (named once, as lost). @param {Property} p @param {Property} q @param {Set<number>} gone
 */
function changedStrings(p, q, gone) {
  /** @type {Map<string, number>} */
  const left = new Map();
  for (const v of stringValues(q)) left.set(digest(v), (left.get(digest(v)) ?? 0) + 1);
  /** @type {number[]} */
  const refs = [];
  stringValues(p).forEach((v, k) => {
    if (gone.has(p.refs[k])) return;
    const n = left.get(digest(v)) ?? 0;
    if (n > 0) left.set(digest(v), n - 1); else refs.push(p.refs[k]);
  });
  return refs;
}

/** The instances whose custom physical properties set an AcousticAbsorption other than the default. @param {Property} p */
function customAcoustic(p) {
  /** @type {number[]} */
  const refs = [];
  let at = 0;
  for (let k = 0; k < p.count && at < p.body.length; k++) {
    const flag = p.body[at++];
    if (flag === PHYSICAL_CUSTOM) at += PHYSICAL_FIELDS * FLOAT;
    else if (flag === PHYSICAL_CUSTOM_ACOUSTIC) {
      if (p.body.readFloatLE(at + PHYSICAL_FIELDS * FLOAT) !== ACOUSTIC_DEFAULT) refs.push(p.refs[k]);
      at += (PHYSICAL_FIELDS + 1) * FLOAT;
    }
  }
  return refs;
}

/** Whether a property's value is empty: every byte but a leading tag byte is zero. @param {Property} p */
const empty = (p) => p.body.subarray(1).every((b) => b === 0);

/**
 * What the second file (the first written back by Lune, unmerged) lost of the first, each with the instances it was
 * lost on. Kept: a property under the saved name Lune writes (TEST_COPIES_PUBLISH_MERGE_SAVED_NAMES), a dropped
 * property whose value is empty, a value written with another type tag, attributes (Lune re-encodes them).
 * @param {Buffer} original @param {Buffer} written @returns {Loss[]}
 */
export function placeLosses(original, written) {
  const a = placeParts(original), b = placeParts(written);
  /** @type {Loss[]} */
  const lost = [];
  const paths = (/** @type {number[]} */ refs) => refs.map(a.pathOf);
  /** @type {Set<number>} the original's instances the written file does not have */
  const goneRefs = new Set();
  for (const [name, count] of a.classes) {
    const left = b.classes.get(name) ?? 0;
    if (left === count) continue;
    /** @type {Map<string, number>} */
    const kept = new Map();
    for (const r of b.refsByClass.get(name) ?? []) kept.set(b.pathOf(r), (kept.get(b.pathOf(r)) ?? 0) + 1);
    const gone = (a.refsByClass.get(name) ?? []).filter((r) => {
      const n = kept.get(a.pathOf(r)) ?? 0;
      if (n > 0) { kept.set(a.pathOf(r), n - 1); return false; }
      return true;
    });
    gone.forEach((r) => goneRefs.add(r));
    lost.push({ lost: `${count - left} of ${count} ${name} instance(s)`, instances: paths(gone) });
  }
  const saved = /** @type {Record<string, string>} */ (TEST_COPIES_PUBLISH_MERGE_SAVED_NAMES);
  for (const [key, p] of a.properties) {
    const q = b.properties.get(key) ?? (saved[key] ? b.properties.get(saved[key]) : undefined);
    if (!q) {
      if (empty(p)) continue;
      const values = p.type === TYPE_STRING ? stringValues(p) : null;
      lost.push({ lost: `${key} (not written)`, instances: paths(values ? p.refs.filter((_, k) => values[k]?.length) : p.refs) });
      continue;
    }
    if (p.type === TYPE_PHYSICAL) {
      const refs = customAcoustic(p);
      if (refs.length) lost.push({ lost: `${key}: custom AcousticAbsorption (reset to the default)`, instances: paths(refs) });
    } else if (p.type === TYPE_STRING && q.type === TYPE_STRING && !key.endsWith(`.${ATTRIBUTES}`)) {
      const refs = changedStrings(p, q, goneRefs);
      if (refs.length) lost.push({ lost: `${key} (value changed)`, instances: paths(refs) });
    }
  }
  return lost;
}

/** A loss in words: what, then on which instances. @param {Loss} l */
export const lossText = (l) => `${l.lost} on ${l.instances.join(', ') || '(no instance named)'}`;
