// @ts-check
// The binary .rbxl/.rbxm format, read in pieces: the header, then chunks. A chunk is inflated only as far as it is
// read, so a place file's two big ones (terrain and shared meshes) are never whole in memory.
//
// Format: https://dom.rojo.space/binary. A chunk is zstd, LZ4 or plain. Numbers mostly come as columns ("interleaved"):
// every value's first byte, then every value's second byte, and so on.
import fs from 'node:fs';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';

// Sizes of the format itself.
const HEADER_BYTES = 32; // not-a-rule: file format
const CHUNK_HEAD_BYTES = 16; // not-a-rule: file format
const U32 = 4; // not-a-rule: file format
const MAGIC = Buffer.from('<roblox!\x89\xff\r\n\x1a\n', 'latin1');
const ZSTD_MAGIC = 0xFD2FB528; // not-a-rule: zstd's own first four bytes
/** A chunk up to this size is inflated in one go (quicker); a bigger one as it is read. */
const WHOLE_BYTES = 1 << 20; // not-a-rule: read buffer
const PIECE_BYTES = 1 << 18; // not-a-rule: read buffer

/** @typedef {{name: string, at: number, packed: number, size: number}} Chunk packed 0: not compressed */

/** What is wrong with a place file, in words for the agent. */
export class PlaceFileError extends Error {}

/**
 * LZ4's block format, up to `size` bytes of output.
 * @param {Buffer} src @param {number} size @returns {Buffer}
 */
export function lz4(src, size) {
  const out = Buffer.allocUnsafe(size);
  const LOW = 15; const LONG = 255; const MATCH_MIN = 4; // not-a-rule: LZ4 format
  let i = 0; let o = 0;
  while (i < src.length && o < size) {
    const token = src[i++];
    let run = token >> 4; // not-a-rule: LZ4 format
    if (run === LOW) { let b; do { b = src[i++]; run += b; } while (b === LONG); }
    src.copy(out, o, i, Math.min(i + run, i + size - o));
    i += run; o += run;
    if (i >= src.length || o >= size) break;
    const back = src[i] | (src[i + 1] << 8); i += 2; // not-a-rule: LZ4 format
    let len = (token & LOW) + MATCH_MIN;
    if (len === LOW + MATCH_MIN) { let b; do { b = src[i++]; len += b; } while (b === LONG); }
    if (!back || back > o) throw new PlaceFileError('The file is damaged: a part of it does not unpack.');
    for (const end = Math.min(o + len, size); o < end; o++) out[o] = out[o - back];
  }
  if (o < size) throw new PlaceFileError('The file is damaged: a part of it is shorter than it says.');
  return out;
}

/** An open place or model file. */
export class PlaceFile {
  /** @param {string|number} file its path, or the number of one that is open already and stays open */
  constructor(file) {
    this.fd = typeof file === 'number' ? file : fs.openSync(file, 'r');
    this.mine = typeof file !== 'number';
    try {
      const head = this.bytes(0, HEADER_BYTES);
      if (!head.subarray(0, MAGIC.length).equals(MAGIC)) throw new PlaceFileError('It is not a binary Roblox place or model file (.rbxl or .rbxm).');
      this.chunks = this.list();
    } catch (e) { this.close(); throw e; }
  }

  close() { if (this.mine) fs.closeSync(this.fd); }

  /** @param {number} at @param {number} length @returns {Buffer} */
  bytes(at, length) {
    const out = Buffer.allocUnsafe(length);
    if (fs.readSync(this.fd, out, 0, length, at) !== length) throw new PlaceFileError('The file is cut off: it ends in the middle of a part.');
    return out;
  }

  /** @returns {Chunk[]} */
  list() {
    /** @type {Chunk[]} */
    const chunks = [];
    for (let at = HEADER_BYTES; ;) {
      const head = this.bytes(at, CHUNK_HEAD_BYTES);
      const name = head.toString('latin1', 0, U32).replace(/\0+$/, '');
      if (name === 'END') return chunks;
      const packed = head.readUInt32LE(U32);
      const size = head.readUInt32LE(U32 + U32);
      chunks.push({ name, at: at + CHUNK_HEAD_BYTES, packed, size });
      at += CHUNK_HEAD_BYTES + (packed || size);
    }
  }

  /** A chunk as a reader. @param {Chunk} chunk */
  open(chunk) {
    if (!chunk.packed) {
      if (chunk.size <= WHOLE_BYTES) return new ChunkReader(chunk, this.bytes(chunk.at, chunk.size));
      return new ChunkReader(chunk, null, this.pieces(chunk.at, chunk.size));
    }
    const zstd = chunk.packed >= U32 && this.bytes(chunk.at, U32).readUInt32LE(0) === ZSTD_MAGIC;
    if (!zstd) return new ChunkReader(chunk, lz4(this.bytes(chunk.at, chunk.packed), chunk.size));
    if (chunk.size <= WHOLE_BYTES) return new ChunkReader(chunk, zlib.zstdDecompressSync(this.bytes(chunk.at, chunk.packed)));
    const from = Readable.from(this.pieces(chunk.at, chunk.packed), { objectMode: false });
    const inflated = from.pipe(zlib.createZstdDecompress({ chunkSize: PIECE_BYTES }));
    from.on('error', (e) => inflated.destroy(e));
    return new ChunkReader(chunk, null, inflated[Symbol.asyncIterator](), () => { from.unpipe(); from.destroy(); inflated.destroy(); });
  }

  /** @param {number} at @param {number} length */
  async* pieces(at, length) {
    for (let done = 0; done < length; done += PIECE_BYTES) yield this.bytes(at + done, Math.min(PIECE_BYTES, length - done));
  }
}

/**
 * Reads a chunk from front to back. have(n) makes the next n bytes ready: it answers true at once when they are, else a
 * promise, so a loop over many small values waits only when it must: `if (!r.ready(n)) await r.fill(n)`.
 */
export class ChunkReader {
  /** @param {Chunk} chunk @param {Buffer|null} whole @param {AsyncIterator<Buffer>} [source] @param {() => void} [stop] */
  constructor(chunk, whole, source, stop) {
    this.chunk = chunk;
    this.buffer = whole ?? Buffer.alloc(0);
    this.at = 0;
    this.source = source;
    this.stop = stop;
    /** Bytes of the chunk before this.buffer. */
    this.before = 0;
  }

  /** How many bytes of the chunk are not read yet. */
  get left() { return this.chunk.size - this.before - this.at; }

  /** @param {number} n */
  ready(n) { return this.buffer.length - this.at >= n; }

  /** @param {number} n */
  async fill(n) {
    if (n > this.left) throw new PlaceFileError('The file is damaged: a part of it is shorter than it says.');
    const parts = [this.buffer.subarray(this.at)];
    let have = parts[0].length;
    this.before += this.at;
    this.at = 0;
    while (have < n) {
      const { value, done } = (await this.source?.next()) ?? { value: undefined, done: true };
      if (done || !value) throw new PlaceFileError('The file is damaged: a part of it is shorter than it says.');
      parts.push(value);
      have += value.length;
    }
    this.buffer = parts.length === 1 ? parts[0] : Buffer.concat(parts, have);
  }

  /** The next n bytes; they must be ready. @param {number} n */
  take(n) { const from = this.at; this.at += n; return this.buffer.subarray(from, this.at); }

  /** @param {number} n */
  async read(n) { if (!this.ready(n)) await this.fill(n); return this.take(n); }

  /** Passes over n bytes without keeping them. @param {number} n */
  async skip(n) {
    if (n > this.left) throw new PlaceFileError('The file is damaged: a part of it is shorter than it says.');
    for (let more = n; more > 0;) {
      if (this.at === this.buffer.length) await this.fill(1);
      const step = Math.min(more, this.buffer.length - this.at);
      this.at += step;
      more -= step;
    }
  }

  async u8() { return (await this.read(1))[0]; }
  async u32() { return (await this.read(U32)).readUInt32LE(0); }
  /** A string's bytes. */
  async string() { return this.read(await this.u32()); }

  /** Ends the reading early or late; a chunk read in pieces holds a stream until then. */
  close() { this.stop?.(); this.buffer = Buffer.alloc(0); this.at = 0; }
}

/** n numbers as the file keeps referents: columns, zigzag, each the difference to the one before. @param {Buffer} bytes @param {number} n */
export function readReferents(bytes, n) {
  const out = new Int32Array(n);
  let last = 0;
  for (let i = 0; i < n; i++) {
    const v = ((bytes[i] << 24) | (bytes[n + i] << 16) | (bytes[2 * n + i] << 8) | bytes[3 * n + i]) >>> 0; // not-a-rule: file format
    last = (last + ((v >>> 1) ^ -(v & 1))) | 0;
    out[i] = last;
  }
  return out;
}

/** @param {ArrayLike<number>} values @returns {Buffer} */
export function writeReferents(values) {
  const n = values.length;
  const out = Buffer.allocUnsafe(n * U32);
  let last = 0;
  for (let i = 0; i < n; i++) {
    const d = (values[i] - last) | 0;
    last = values[i];
    const v = ((d << 1) ^ (d >> 31)) >>> 0; // not-a-rule: file format
    out[i] = v >>> 24; out[n + i] = v >>> 16; out[2 * n + i] = v >>> 8; out[3 * n + i] = v; // not-a-rule: file format
  }
  return out;
}

/** @param {number} n */
export function u32(n) { const b = Buffer.allocUnsafe(U32); b.writeUInt32LE(n >>> 0, 0); return b; }
/** A string with its length in front. @param {Buffer|string} s */
export function string(s) { const b = Buffer.isBuffer(s) ? s : Buffer.from(s, 'utf8'); return Buffer.concat([u32(b.length), b]); }

/** A chunk, compressed when that is smaller. @param {string} name @param {Buffer[]} parts @returns {Buffer[]} */
export function writeChunk(name, parts) {
  const data = Buffer.concat(parts);
  const packed = name === 'END' ? data : zlib.zstdCompressSync(data);
  const small = packed.length < data.length;
  const head = Buffer.alloc(CHUNK_HEAD_BYTES);
  head.write(name, 0, 'latin1');
  head.writeUInt32LE(small ? packed.length : 0, U32);
  head.writeUInt32LE(data.length, U32 + U32);
  return [head, small ? packed : data];
}

/** @param {number} classes @param {number} instances */
export function writeHeader(classes, instances) {
  const head = Buffer.alloc(HEADER_BYTES);
  MAGIC.copy(head);
  head.writeInt32LE(classes, MAGIC.length + 2);
  head.writeInt32LE(instances, MAGIC.length + 2 + U32);
  return head;
}

/** The end every file has. */
export const writeEnd = () => writeChunk('END', [Buffer.from('</roblox>', 'latin1')]);
