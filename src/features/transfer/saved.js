// @ts-check
// save_instances' files: a folder per call under <data>/transfers/saved, one .rbxm per instance, deleted with the parked
// copies' clock (TRANSFER_RELAY_TTL_HOURS). An agent on the hub is given the folder. An agent on another PC fetches the
// folder as one tar from the relay, which its own 127.0.0.1 already reaches, with a key made for that call alone: it
// opens that folder's files and nothing else, and only its hash is kept.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import {
  TRANSFER_RELAY_TTL_HOURS, TRANSFER_RELAY_TOKEN_BYTES, TRANSFER_SAVED_FOLDER, TRANSFER_SAVED_NAME_MAX_CHARS,
} from '../../constants/transfer.js';
import { newKey } from './store.js';

const HOUR_MS = 60 * 60 * 1000;
const FILE_ENDING = '.rbxm';
/** What Windows takes in no file name, and the names it keeps for devices. */
const NOT_IN_NAMES = /[<>:"/\\|?*\u0000-\u001f]/g;
const DEVICE_NAME = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/** @param {string} key */
const hashOf = (key) => crypto.createHash('sha256').update(key).digest('hex');

/**
 * An instance's name as a file name every system takes, and no other in `taken` has (case does not tell files apart).
 * @param {string} name @param {Set<string>} taken lower-case names already used; the new one is added
 * @returns {string} without the ending
 */
export function fileNameFor(name, taken) {
  let base = [...name.replace(NOT_IN_NAMES, '_')].slice(0, TRANSFER_SAVED_NAME_MAX_CHARS).join('').replace(/[. ]+$/, '').trimStart();
  if (!base || DEVICE_NAME.test(base)) base = `_${base}`;
  let own = base;
  for (let n = 2; taken.has(own.toLowerCase()); n++) own = `${base} (${n})`;
  taken.add(own.toLowerCase());
  return own;
}

// ---------------------------------------------------------------- tar

const BLOCK = 512; // not-a-rule: tar's block size
const NAME_BYTES = 100;
const MODE = '0000644'; // not-a-rule: tar file mode, octal text
const MODE_AT = 100;
const SIZE_AT = 124; // not-a-rule: tar header layout
const TIME_AT = 136; // not-a-rule: tar header layout
const SUM_AT = 148; // not-a-rule: tar header layout
const TYPE_AT = 156; // not-a-rule: tar header layout
const MAGIC_AT = 257; // not-a-rule: tar header layout
const OCTAL = 8; // not-a-rule: tar numbers are octal text
const NUMBER_CHARS = 11; // not-a-rule: tar header layout
const SUM_CHARS = 6; // not-a-rule: tar header layout
const SUM_FIELD = 8; // not-a-rule: tar header layout

/** @param {string} name @param {number} size @param {number} seconds @param {string} type */
function tarHeader(name, size, seconds, type) {
  const h = Buffer.alloc(BLOCK);
  h.write(name, 0, NAME_BYTES, 'utf8');
  h.write(MODE, MODE_AT, 'latin1');
  h.write(size.toString(OCTAL).padStart(NUMBER_CHARS, '0'), SIZE_AT, 'latin1');
  h.write(seconds.toString(OCTAL).padStart(NUMBER_CHARS, '0'), TIME_AT, 'latin1');
  h.fill(' ', SUM_AT, SUM_AT + SUM_FIELD);
  h.write(type, TYPE_AT, 'latin1');
  h.write('ustar\u000000', MAGIC_AT, 'latin1');
  h.write(`${h.reduce((a, b) => a + b, 0).toString(OCTAL).padStart(SUM_CHARS, '0')}\u0000 `, SUM_AT, 'latin1');
  return h;
}
/** @param {number} size */
const padding = (size) => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);

/** A file's blocks before its content; a name beyond plain ASCII, or a long one, goes in a pax record of its own. @param {string} name @param {number} size @param {number} seconds */
function tarEntry(name, size, seconds) {
  if (/^[\x20-\x7e]*$/.test(name) && name.length < NAME_BYTES) return tarHeader(name, size, seconds, '0');
  const body = ` path=${name}\n`;
  let length = Buffer.byteLength(body) + 1;
  while (String(length).length + Buffer.byteLength(body) !== length) length = String(length).length + Buffer.byteLength(body);
  const record = Buffer.from(`${length}${body}`, 'utf8');
  const plain = name.replace(/[^\x20-\x7e]/g, '_').slice(0, NAME_BYTES - 1);
  return Buffer.concat([tarHeader('name', record.length, seconds, 'x'), record, padding(record.length), tarHeader(plain, size, seconds, '0')]);
}

/**
 * @typedef {{file: string, bytes: number}} SavedFile
 * @typedef {{id: string, keyHash: string, createdAt: string, expiresAt: string, files: SavedFile[]}} SavedSet
 */

export class SavedSets {
  /** @param {string} dir @param {{now?: () => number}} [o] */
  constructor(dir, { now = Date.now } = {}) {
    this.dir = path.join(dir, TRANSFER_SAVED_FOLDER);
    this.now = now;
  }

  /** @param {string} id */
  folder(id) { return path.join(this.dir, id); }

  /** A new, empty set to write files into. */
  begin() {
    const id = newKey();
    const folder = this.folder(id);
    fs.mkdirSync(folder, { recursive: true });
    /** @type {Set<string>} */
    const taken = new Set();
    /** @type {SavedFile[]} */
    const files = [];
    return {
      folder,
      /** @param {string} name the instance's name @param {Buffer} bytes @returns {string} the file's name */
      add: (name, bytes) => {
        const file = `${fileNameFor(name, taken)}${FILE_ENDING}`;
        fs.writeFileSync(path.join(folder, file), bytes);
        files.push({ file, bytes: bytes.length });
        return file;
      },
      /** Writes the set down: from now on its key opens it. */
      finish: () => {
        const key = crypto.randomBytes(TRANSFER_RELAY_TOKEN_BYTES).toString('hex');
        const at = this.now();
        /** @type {SavedSet} */
        const set = { id, keyHash: hashOf(key), createdAt: new Date(at).toISOString(), expiresAt: new Date(at + TRANSFER_RELAY_TTL_HOURS * HOUR_MS).toISOString(), files };
        fs.writeFileSync(`${folder}.json`, `${JSON.stringify(set, null, 2)}\n`);
        return { key, expiresAt: set.expiresAt };
      },
      drop: () => this.delete(id),
    };
  }

  /** @returns {SavedSet[]} */
  list() {
    let names;
    try { names = fs.readdirSync(this.dir); } catch { return []; }
    return names.filter((n) => n.endsWith('.json')).flatMap((n) => { try { return [JSON.parse(fs.readFileSync(path.join(this.dir, n), 'utf8'))]; } catch { return []; } });
  }

  /** The set a key opens, or null. @param {*} key @returns {SavedSet|null} */
  open(key) {
    if (typeof key !== 'string' || !key) return null;
    const hash = Buffer.from(hashOf(key));
    return this.list().find((s) => s.keyHash?.length === hash.length && crypto.timingSafeEqual(Buffer.from(s.keyHash), hash) && Date.parse(s.expiresAt) > this.now()) ?? null;
  }

  /** @param {string} id */
  delete(id) {
    fs.rmSync(this.folder(id), { recursive: true, force: true });
    fs.rmSync(`${this.folder(id)}.json`, { force: true });
  }

  /** Deletes what expired, and folders a crash left without their note. */
  sweep() {
    const sets = this.list();
    for (const s of sets) if (Date.parse(s.expiresAt) <= this.now()) this.delete(s.id);
    const known = new Set(sets.map((s) => s.id));
    let names;
    try { names = fs.readdirSync(this.dir, { withFileTypes: true }); } catch { return; }
    for (const e of names) {
      if (!e.isDirectory() || known.has(e.name)) continue;
      const at = fs.statSync(path.join(this.dir, e.name), { throwIfNoEntry: false })?.mtimeMs ?? this.now();
      if (at + TRANSFER_RELAY_TTL_HOURS * HOUR_MS <= this.now()) this.delete(e.name);
    }
  }

  /** How long a set's tar is. @param {SavedSet} set */
  tarBytes(set) {
    const seconds = this.#seconds(set);
    return set.files.reduce((n, f) => n + tarEntry(f.file, f.bytes, seconds).length + f.bytes + padding(f.bytes).length, BLOCK * 2);
  }

  /** @param {SavedSet} set */
  #seconds(set) { return Math.floor(Date.parse(set.createdAt) / 1000); }

  /** Sends a set as one tar, a file at a time. @param {SavedSet} set @param {NodeJS.WritableStream} out */
  async sendTar(set, out) {
    const seconds = this.#seconds(set);
    const folder = this.folder(set.id);
    await pipeline(Readable.from((async function* tar() {
      for (const f of set.files) {
        yield tarEntry(f.file, f.bytes, seconds);
        yield* fs.createReadStream(path.join(folder, f.file));
        yield padding(f.bytes);
      }
      yield Buffer.alloc(BLOCK * 2);
    })()), out);
  }
}
