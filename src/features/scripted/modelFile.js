// @ts-check
// What a Roblox model file holds, read on the hub without a Studio: its top instances, how many instances there are, and
// its scripts. run_playtest's staged folder (staged.js) compares that with what its list says before any copy opens.
// Studio counts again once the model is in a copy (luau/models-place.luau). A file this cannot read is refused, saying why.
//
//   .rbxm   a 32-byte header with the number of instances, then chunks: INST (a class and its instances), PROP (one
//           property of a class), PRNT (each instance's parent). A chunk is LZ4 or Zstandard, or not packed.
//   .rbxmx  the same as XML: an <Item class="..."> in another is its child.
import { zstdDecompressSync } from 'node:zlib';

/** @typedef {{roots: string[], instances: number, scripts: string[]}} Model  roots: the top instances' names, in order; scripts: each script's name and class */

/* The file format's own numbers. */
const WORD = 4; // not-a-rule: bytes in one of its numbers, and in a chunk's name
const HEADER_BYTES = 32; // not-a-rule: the format's header
const COUNT_AT = 20; // not-a-rule: where the header has the number of instances
const CHUNK_HEAD_BYTES = 16; // not-a-rule: name, packed size, size, reserved
const STRING_TYPE = 1; // not-a-rule: the format's type byte of a string property
const ZSTD = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]); // not-a-rule: Zstandard's own first bytes
const BINARY = Buffer.from('<roblox!', 'latin1');
/** The classes that hold code (Studio's LuaSourceContainer). */
const SCRIPT_CLASSES = new Set(['Script', 'LocalScript', 'ModuleScript', 'CoreScript', 'StarterPlayerScript', 'AuroraScript']);

/** One LZ4 block (the format has no frame around it). @param {Buffer} from @param {number} size @returns {Buffer} */
export function unpackLz4(from, size) {
  const out = Buffer.alloc(size);
  let at = 0;
  let to = 0;
  const more = (/** @type {number} */ n) => {
    if (n !== 15) return n; // not-a-rule: LZ4: 15 says the length goes on
    let add;
    do { add = from[at++]; if (add === undefined) throw new Error('a part of it is cut short'); n += add; } while (add === 255); // not-a-rule: LZ4: 255 goes on again
    return n;
  };
  while (at < from.length) {
    const token = from[at++];
    const literals = more(token >> 4); // not-a-rule: LZ4: the high half
    if (at + literals > from.length || to + literals > size) throw new Error('a part of it is cut short');
    from.copy(out, to, at, at + literals);
    at += literals;
    to += literals;
    if (at >= from.length) break;
    const back = from.readUInt16LE(at);
    at += 2;
    const length = more(token & 15) + 4; // not-a-rule: LZ4: the low half, at least 4
    if (back === 0 || back > to || to + length > size) throw new Error('a part of it is cut short');
    // It may copy what it has just written.
    for (let i = 0; i < length; i++, to++) out[to] = out[to - back];
  }
  if (to !== size) throw new Error('a part of it is cut short');
  return out;
}

/** The format's list of ids: each byte place of all of them together, high first, every number the step from the one before. @param {Buffer} data @param {number} at @param {number} count @returns {number[]} */
function idsAt(data, at, count) {
  if (at + count * WORD > data.length) throw new Error('a part of it is cut short');
  const out = [];
  let last = 0;
  for (let i = 0; i < count; i++) {
    const raw = ((data[at + i] << 24) | (data[at + count + i] << 16) | (data[at + count * 2 + i] << 8) | data[at + count * 3 + i]) >>> 0; // not-a-rule: four bytes
    last = (last + ((raw >>> 1) ^ -(raw & 1))) | 0;
    out.push(last);
  }
  return out;
}

/** @param {Buffer} data @param {number} at @returns {{text: string, next: number}} */
function stringAt(data, at) {
  const length = data.readUInt32LE(at);
  if (at + WORD + length > data.length) throw new Error('a part of it is cut short');
  return { text: data.toString('utf8', at + WORD, at + WORD + length), next: at + WORD + length };
}

/** @param {Buffer} bytes @returns {Model} */
function readBinary(bytes) {
  const said = bytes.readInt32LE(COUNT_AT);
  /** @type {Map<number, {className: string, ids: number[]}>} */
  const classes = new Map();
  /** @type {Map<number, string>} */
  const names = new Map();
  /** @type {number[]} */
  const roots = [];
  let whole = false;
  for (let at = HEADER_BYTES; at + CHUNK_HEAD_BYTES <= bytes.length;) {
    const kind = bytes.toString('latin1', at, at + WORD).replace(/\0+$/, '');
    const packed = bytes.readUInt32LE(at + WORD);
    const size = bytes.readUInt32LE(at + WORD * 2);
    at += CHUNK_HEAD_BYTES;
    const length = packed || size;
    if (at + length > bytes.length) throw new Error('it is cut short');
    const body = bytes.subarray(at, at + length);
    at += length;
    if (kind === 'END') { whole = true; break; }
    if (kind !== 'INST' && kind !== 'PROP' && kind !== 'PRNT') continue;
    const data = !packed ? body : body.subarray(0, WORD).equals(ZSTD) ? zstdDecompressSync(body) : unpackLz4(body, size);
    if (kind === 'INST') {
      const { text, next } = stringAt(data, WORD);
      const count = data.readUInt32LE(next + 1);
      classes.set(data.readUInt32LE(0), { className: text, ids: idsAt(data, next + 1 + WORD, count) });
    } else if (kind === 'PROP') {
      const { text, next } = stringAt(data, WORD);
      const own = classes.get(data.readUInt32LE(0));
      if (text !== 'Name' || !own || data[next] !== STRING_TYPE) continue;
      let from = next + 1;
      for (const id of own.ids) { const s = stringAt(data, from); names.set(id, s.text); from = s.next; }
    } else {
      const count = data.readUInt32LE(1);
      const children = idsAt(data, 1 + WORD, count);
      const parents = idsAt(data, 1 + WORD + count * WORD, count);
      children.forEach((id, i) => { if (parents[i] === -1) roots.push(id); });
    }
  }
  if (!whole) throw new Error('it is cut short');
  const instances = [...classes.values()].reduce((n, c) => n + c.ids.length, 0);
  if (instances !== said) throw new Error(`its header says ${said} instances and it has ${instances}`);
  return {
    roots: roots.map((id) => names.get(id) ?? ''), instances,
    scripts: [...classes.values()].filter((c) => SCRIPT_CLASSES.has(c.className)).flatMap((c) => c.ids.map((id) => `${names.get(id) ?? '?'} (${c.className})`)),
  };
}

const ENTITIES = /** @type {Record<string, string>} */ ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" });
const plain = (/** @type {string} */ s) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (whole, hex, dec, name) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : ENTITIES[name] ?? whole)); // not-a-rule: hexadecimal

/** @param {string} text @returns {Model} */
function readXml(text) {
  // Source and other free text: its own < must not read as tags.
  const clean = text.replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_all, inner) => inner.replace(/&/g, '&amp;').replace(/</g, '&lt;'));
  /** @type {{className: string, name: string|null}[]} */
  const open = [];
  /** @type {string[]} */
  const roots = [];
  /** @type {string[]} */
  const scripts = [];
  let instances = 0;
  for (const m of clean.matchAll(/<Item\b[^>]*?\bclass="(?<cls>[^"]*)"[^>]*?(?<alone>\/?)>|<\/Item>|<string name="Name">(?<name>[^<]*)<\/string>/g)) {
    const { cls, alone, name } = m.groups ?? {};
    if (name !== undefined) { const own = open.at(-1); if (own && own.name === null) own.name = plain(name); continue; }
    if (cls !== undefined) { instances++; open.push({ className: cls, name: null }); if (!alone) continue; }
    const done = open.pop();
    if (!done) throw new Error('its items do not match up');
    if (!open.length) roots.push(done.name ?? done.className);
    if (SCRIPT_CLASSES.has(done.className)) scripts.push(`${done.name ?? '?'} (${done.className})`);
  }
  if (open.length || !/<\/roblox>\s*$/.test(clean)) throw new Error('it is cut short');
  return { roots, instances, scripts };
}

/** What a .rbxm or .rbxmx file holds; throws, saying why, when it cannot be read. @param {Buffer} bytes @returns {Model} */
export const readModel = (bytes) => (bytes.subarray(0, BINARY.length).equals(BINARY) ? readBinary(bytes) : readXml(bytes.toString('utf8')));
