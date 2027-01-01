// @ts-check
// Looking inside a saved place and taking pieces out of it, without opening it in Studio. The file is only read.
//
//   outline(file)          every instance: class, name, parent and tags (nothing else is kept)
//   search(outline, ...)   what is in a folder, or what matches a name, class or tag below it
//   take(file, outline, paths)  the instances at those paths with all that is inside them, as a model file (.rbxm)
import { PlaceFile, PlaceFileError, readReferents, string, u32, writeChunk, writeEnd, writeHeader, writeReferents } from './format.js';
import { TYPES } from './values.js';

const U32 = 4; // not-a-rule: file format
const STRING = 0x01; // not-a-rule: file format
const HASH_BYTES = 16; // not-a-rule: file format
const TERRAIN = 'Terrain';
/** An instance's own numbers in its place. Studio writes them into no model file, so a piece has none either. */
const PLACE_ONLY = new Set(['UniqueId', 'HistoryId']);

/**
 * @typedef {{id: number, name: string, service: boolean, referents: Int32Array}} ClassOf
 * @typedef {object} Outline
 * @property {Map<number, ClassOf>} classes by the class's number in the file
 * @property {number[]} order every instance, parents and children as the file lists them
 * @property {Map<number, number>} parent an instance's parent; -1 at the top
 * @property {Map<number, number[]>} children
 * @property {Map<number, string>} names
 * @property {Map<number, ClassOf>} classOf
 * @property {Map<number, string[]>} tags
 */

/** @param {PlaceFile} place @param {import('./format.js').Chunk} chunk */
async function propertyHead(place, chunk) {
  const r = place.open(chunk);
  return { r, id: await r.u32(), name: (await r.string()).toString('utf8'), type: await r.u8() };
}

/** @param {PlaceFile} place @returns {Promise<Outline>} */
export async function outline(place) {
  /** @type {Outline} */
  const out = { classes: new Map(), order: [], parent: new Map(), children: new Map(), names: new Map(), classOf: new Map(), tags: new Map() };
  /** One string for each name, however many instances have it. @type {Map<string, string>} */
  const same = new Map();
  for (const chunk of place.chunks) {
    if (chunk.name === 'INST') {
      const r = place.open(chunk);
      const id = await r.u32();
      const name = (await r.string()).toString('utf8');
      const service = (await r.u8()) === 1;
      const n = await r.u32();
      const of = { id, name, service, referents: readReferents(await r.read(n * U32), n) };
      r.close();
      out.classes.set(id, of);
      for (const ref of of.referents) out.classOf.set(ref, of);
    } else if (chunk.name === 'PROP') {
      const { r, id, name, type } = await propertyHead(place, chunk);
      const of = out.classes.get(id);
      if (of && type === STRING && (name === 'Name' || name === 'Tags')) {
        for (const ref of of.referents) {
          const text = (await r.string()).toString('utf8');
          if (name === 'Tags') { if (text) out.tags.set(ref, text.split('\0').filter(Boolean)); continue; }
          if (!same.has(text)) same.set(text, text);
          out.names.set(ref, /** @type {string} */ (same.get(text)));
        }
      }
      r.close();
    } else if (chunk.name === 'PRNT') {
      const r = place.open(chunk);
      await r.u8();
      const n = await r.u32();
      const child = readReferents(await r.read(n * U32), n);
      const parent = readReferents(await r.read(n * U32), n);
      r.close();
      for (let i = 0; i < n; i++) {
        out.order.push(child[i]);
        out.parent.set(child[i], parent[i]);
        const list = out.children.get(parent[i]);
        if (list) list.push(child[i]); else out.children.set(parent[i], [child[i]]);
      }
    }
  }
  return out;
}

const TOP = -1; // not-a-rule: file format (no parent)
/** @param {Outline} o @param {number} ref */
const kids = (o, ref) => o.children.get(ref) ?? [];
/** @param {Outline} o @param {number} ref */
const nameOf = (o, ref) => o.names.get(ref) ?? o.classOf.get(ref)?.name ?? '';

/** An instance's path, as save_instances and copy_instance read it: Name[2] is the second child of that name. @param {Outline} o @param {number} ref */
export function pathOf(o, ref) {
  const parts = [];
  for (let at = ref; at !== TOP && at !== undefined; at = /** @type {number} */ (o.parent.get(at))) {
    const name = nameOf(o, at);
    const twins = kids(o, /** @type {number} */ (o.parent.get(at))).filter((k) => nameOf(o, k) === name);
    const nth = twins.indexOf(at);
    parts.unshift(nth > 0 ? `${name}[${nth + 1}]` : name);
  }
  return ['game', ...parts].join('.');
}

/**
 * The instance at a path, with the rules of luau/resolve-path.luau: a name may hold dots, Name[2] is the second child of
 * that name, and of several with one name the first that has the rest of the path is taken.
 * @param {Outline} o @param {string} raw @returns {number} TOP for game itself
 */
export function find(o, raw) {
  const text = String(raw ?? '').trim();
  if (!text || text === 'game') return TOP;
  const parts = (text.startsWith('game.') ? text.slice('game.'.length) : text).split('.');
  let deepest = TOP; let missing = parts[0]; let depth = -1;
  /** @param {number} at @param {string} name */
  const named = (at, name) => {
    const all = kids(o, at);
    const found = all.filter((k) => nameOf(o, k) === name);
    if (found.length) return found;
    const service = at === TOP ? all.filter((k) => o.classOf.get(k)?.service && o.classOf.get(k)?.name === name) : [];
    if (service.length) return service;
    const nth = /^(.*)\[(\d+)\]$/.exec(name);
    const one = nth ? all.filter((k) => nameOf(o, k) === nth[1])[Number(nth[2]) - 1] : undefined;
    return one === undefined ? [] : [one];
  };
  /** @param {number} at @param {number} index @returns {number|null} */
  const walk = (at, index) => {
    if (index >= parts.length) return at;
    for (let last = index; last < parts.length; last++) {
      for (const child of named(at, parts.slice(index, last + 1).join('.'))) {
        const found = walk(child, last + 1);
        if (found !== null) return found;
      }
    }
    if (index > depth) { deepest = at; missing = parts[index]; depth = index; }
    return null;
  };
  const found = walk(TOP, 0);
  if (found === null) throw new PlaceFileError(`'${deepest === TOP ? 'game' : pathOf(o, deepest)}' has no child '${missing}' in this file (while looking for ${text}).`);
  return found;
}

/** Everything inside an instance, and itself. @param {Outline} o @param {number} ref */
function inside(o, ref) {
  const all = [ref];
  for (let i = 0; i < all.length; i++) for (const k of kids(o, all[i])) all.push(k);
  return all;
}

/**
 * @typedef {{under?: string, name?: string, className?: string, tag?: string, limit: number, offset?: number}} Query
 *   name: part of a name, or a whole one with * for anything. Without name, className and tag: what is directly in `under`.
 * @typedef {{path: string, class: string, inside?: number, tags?: string[]}} Found inside: how many instances it holds
 */

/** @param {Outline} o @param {Query} q @returns {{found: Found[], total: number}} */
export function search(o, { under, name, className, tag, limit, offset = 0 }) {
  const from = find(o, under ?? 'game');
  const all = name || className || tag;
  const low = name?.toLowerCase();
  const whole = low?.includes('*') ? new RegExp(`^${low.split('*').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 's') : null;
  const hits = (all ? inside(o, from).slice(1) : kids(o, from)).filter((ref) => {
    if (className && o.classOf.get(ref)?.name !== className) return false;
    if (tag && !o.tags.get(ref)?.includes(tag)) return false;
    if (low === undefined || low === '') return true;
    const own = nameOf(o, ref).toLowerCase();
    return whole ? whole.test(own) : own.includes(low);
  });
  return {
    total: hits.length,
    found: hits.slice(offset, offset + limit).map((ref) => {
      const count = inside(o, ref).length - 1;
      const tags = o.tags.get(ref);
      return { path: pathOf(o, ref), class: o.classOf.get(ref)?.name ?? '', ...(count ? { inside: count } : {}), ...(tags ? { tags } : {}) };
    }),
  };
}

/**
 * @typedef {object} Piece
 * @property {Buffer} bytes a .rbxm file
 * @property {{path: string, class: string}[]} roots
 * @property {number} count instances in it
 * @property {{property: string, instances: number}[]} emptied references to something outside the piece (a weld's other part), now empty
 * @property {string[]} leftOut properties of a type this reader does not know
 */

/** @param {PlaceFile} place @param {Outline} o @param {string[]} paths @returns {Promise<Piece>} */
export async function take(place, o, paths) {
  const found = [...new Set(paths.map((p) => {
    const ref = find(o, p);
    const of = o.classOf.get(ref);
    if (ref === TOP || !of) throw new PlaceFileError('That is the whole place; name what you need from it.');
    if (of.service) throw new PlaceFileError(`'${pathOf(o, ref)}' is a service, which can't be put in another place; name what is inside it.`);
    return ref;
  }))];
  const wanted = new Set(found.flatMap((ref) => inside(o, ref)));
  const roots = found.filter((ref) => {
    for (let at = o.parent.get(ref); at !== undefined && at !== TOP; at = o.parent.get(at)) if (found.includes(at)) return false;
    return true;
  });
  for (const ref of wanted) {
    if (o.classOf.get(ref)?.name === TERRAIN) throw new PlaceFileError("Terrain can't be taken out of a place file as an object.");
  }

  // Numbered anew, class by class, as the file lists them.
  /** @type {Map<number, number>} */
  const renumbered = new Map();
  /** @type {Map<number, {id: number, picks: number[], of: ClassOf}>} */
  const classes = new Map();
  for (const of of o.classes.values()) {
    const picks = [];
    for (let i = 0; i < of.referents.length; i++) if (wanted.has(of.referents[i])) picks.push(i);
    if (!picks.length) continue;
    classes.set(of.id, { id: classes.size, picks, of });
    for (const i of picks) renumbered.set(of.referents[i], renumbered.size);
  }

  /** @type {Map<number, number>} a shared string's old number -> its new one */
  const shared = new Map();
  /** @type {Buffer[]} */
  const meta = [];
  /** @type {Buffer[]} */
  const properties = [];
  /** @type {Map<string, number>} */
  const emptied = new Map();
  /** @type {string[]} */
  const leftOut = [];
  for (const chunk of place.chunks) {
    if (chunk.name === 'META') {
      const r = place.open(chunk);
      meta.push(...writeChunk('META', [Buffer.from(await r.read(chunk.size))]));
      r.close();
    }
    if (chunk.name !== 'PROP') continue;
    const { r, id, name, type } = await propertyHead(place, chunk);
    const mine = classes.get(id);
    if (!mine || PLACE_ONLY.has(name)) { r.close(); continue; }
    const label = `${mine.of.name}.${name}`;
    let empty = 0;
    const read = TYPES[type];
    if (!read) { leftOut.push(label); r.close(); continue; }
    // Shared strings count only once the property is kept.
    const before = new Map(shared);
    try {
      const values = await read(r, mine.of.referents.length, mine.picks, {
        referent: (ref) => { const to = renumbered.get(ref); if (to === undefined && ref !== TOP) empty++; return to ?? TOP; },
        shared: (i) => { if (!shared.has(i)) shared.set(i, shared.size); return /** @type {number} */ (shared.get(i)); },
      });
      if (r.left) throw new Error('more in it than its type says');
      properties.push(...writeChunk('PROP', [u32(mine.id), string(name), Buffer.from([type]), ...values]));
      if (empty) emptied.set(label, empty);
    } catch (e) {
      if (e instanceof PlaceFileError) throw e;
      shared.clear();
      for (const [k, v] of before) shared.set(k, v);
      leftOut.push(label);
    } finally { r.close(); }
  }

  const head = [writeHeader(classes.size, wanted.size), ...meta, ...(shared.size ? await sharedStrings(place, shared) : [])];
  for (const { id, picks, of } of classes.values()) {
    const refs = picks.map((i) => /** @type {number} */ (renumbered.get(of.referents[i])));
    head.push(...writeChunk('INST', [u32(id), string(of.name), Buffer.from([0]), u32(refs.length), writeReferents(refs)]));
  }
  const order = o.order.filter((ref) => wanted.has(ref));
  const parents = writeChunk('PRNT', [
    Buffer.from([0]), u32(order.length), writeReferents(order.map((ref) => /** @type {number} */ (renumbered.get(ref)))),
    writeReferents(order.map((ref) => renumbered.get(/** @type {number} */ (o.parent.get(ref))) ?? TOP)),
  ]);
  return {
    bytes: Buffer.concat([...head, ...properties, ...parents, ...writeEnd()]),
    roots: roots.map((ref) => ({ path: pathOf(o, ref), class: o.classOf.get(ref)?.name ?? '' })),
    count: wanted.size,
    emptied: [...emptied].map(([property, instances]) => ({ property, instances })),
    leftOut,
  };
}

/** The shared strings a piece uses (meshes and the like), in their new order. @param {PlaceFile} place @param {Map<number, number>} used */
async function sharedStrings(place, used) {
  const chunk = place.chunks.find((c) => c.name === 'SSTR');
  if (!chunk) throw new PlaceFileError('The file is damaged: its shared strings are missing.');
  const r = place.open(chunk);
  try {
    const version = await r.u32();
    const n = await r.u32();
    /** @type {Buffer[]} */
    const kept = [];
    for (let i = 0, left = used.size; i < n && left; i++) {
      const hash = Buffer.from(await r.read(HASH_BYTES));
      const length = await r.u32();
      const to = used.get(i);
      if (to === undefined) { await r.skip(length); continue; }
      kept[to] = Buffer.concat([hash, u32(length), await r.read(length)]);
      left--;
    }
    if (kept.filter(Boolean).length !== used.size) throw new PlaceFileError('The file is damaged: a shared string is missing.');
    return writeChunk('SSTR', [u32(version), u32(kept.length), ...kept]);
  } finally { r.close(); }
}

export { PlaceFile, PlaceFileError };
