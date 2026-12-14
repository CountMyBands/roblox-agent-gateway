// A binary place file (.rbxl) made by hand for tests: the header, INST, PROP and PRNT chunks stored uncompressed, END.
// Only what placeFile.js reads: classes with their instances' referents, each property's type and value bytes, each
// instance's Name and parent.

const MAGIC = Buffer.from([0x3c, 0x72, 0x6f, 0x62, 0x6c, 0x6f, 0x78, 0x21, 0x89, 0xff, 0x0d, 0x0a, 0x1a, 0x0a]);
export const STRING = 1;
export const PHYSICAL = 25;

const u32 = (/** @type {number} */ n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const named = (/** @type {string} */ s) => Buffer.concat([u32(Buffer.byteLength(s)), Buffer.from(s, 'utf8')]);
const chunk = (/** @type {string} */ name, /** @type {Buffer} */ data) => Buffer.concat([Buffer.from(name.padEnd(4, '\0'), 'latin1'), u32(0), u32(data.length), u32(0), data]);

/** Referents as the format stores them: delta, zigzag, big-endian bytes interleaved. @param {number[]} refs */
function referents(refs) {
  const n = refs.length;
  const out = Buffer.alloc(n * 4);
  let last = 0;
  refs.forEach((r, i) => {
    const d = r - last;
    last = r;
    const z = ((d << 1) ^ (d >> 31)) >>> 0;
    for (let b = 0; b < 4; b++) out[b * n + i] = (z >>> (8 * (3 - b))) & 0xff;
  });
  return out;
}

/** String values, as a PROP body holds them. @param {string[]} values */
export const strings = (values) => Buffer.concat(values.map((v) => named(v)));

/** PhysicalProperties values: null (default), or 5 floats, or 6 (the 6th AcousticAbsorption). @param {(number[]|null)[]} values */
export const physical = (values) => Buffer.concat(values.map((v) => {
  if (!v) return Buffer.from([0]);
  const b = Buffer.alloc(1 + v.length * 4);
  b[0] = v.length === 6 ? 3 : 1;
  v.forEach((x, i) => b.writeFloatLE(x, 1 + i * 4));
  return b;
}));

/**
 * Instances are numbered in class order (the first class's first instance is 0). names: each instance's Name;
 * parents: each one's parent by that number, -1 (or none) under the DataModel.
 * @param {{classes: {name: string, count: number, names?: string[], parents?: number[]}[], props?: {cls: number, name: string, type: number, body: Buffer}[]}} o
 * @returns {Buffer}
 */
export function placeBytes({ classes, props = [] }) {
  const header = Buffer.concat([MAGIC, Buffer.from([0, 0]), u32(classes.length), u32(classes.reduce((n, c) => n + c.count, 0)), Buffer.alloc(8)]);
  /** @type {number[][]} */
  const refs = [];
  let next = 0;
  for (const c of classes) refs.push(Array.from({ length: c.count }, () => next++));
  const inst = classes.map((c, id) => chunk('INST', Buffer.concat([u32(id), named(c.name), Buffer.from([0]), u32(c.count), referents(refs[id])])));
  const nameProps = classes.flatMap((c, id) => (c.names ? [chunk('PROP', Buffer.concat([u32(id), named('Name'), Buffer.from([STRING]), strings(c.names)]))] : []));
  const prop = props.map((p) => chunk('PROP', Buffer.concat([u32(p.cls), named(p.name), Buffer.from([p.type]), p.body])));
  const all = refs.flat();
  const parentOf = classes.flatMap((c) => Array.from({ length: c.count }, (_, k) => c.parents?.[k] ?? -1));
  const prnt = chunk('PRNT', Buffer.concat([Buffer.from([0]), u32(all.length), referents(all), referents(parentOf)]));
  return Buffer.concat([header, ...inst, ...nameProps, ...prop, prnt, chunk('END', Buffer.from('</roblox>'))]);
}
