// @ts-check
// Parked copies: serialized .rbxm bytes one Studio left for another to fetch,
// kept on disk under <data>/transfers as <key>.rbxm with <key>.json beside it.
// They are opaque bytes to the gateway and never appear in a tool result.
// Copies older than TRANSFER_RELAY_TTL_HOURS are deleted every
// TRANSFER_RELAY_SWEEP_MS.
// v2: server.js TransferStore.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  TRANSFER_RELAY_FOLDER, TRANSFER_RELAY_KEY_BYTES, TRANSFER_RELAY_KEY_PATTERN, TRANSFER_RELAY_METADATA_MAX_CHARS, TRANSFER_RELAY_SWEEP_MS,
  TRANSFER_RELAY_TTL_HOURS,
} from '../../constants/transfer.js';

const KEY = new RegExp(TRANSFER_RELAY_KEY_PATTERN);
const HOUR_MS = 60 * 60 * 1000;

/**
 * @typedef {{key: string, bytes: number, name: string, source: string, createdAt: string, expiresAt: string}} TransferMeta
 */

/** Whether a string is a well-formed copy key. @param {*} key */
export const isKey = (key) => KEY.test(String(key ?? ''));

/** A fresh random copy key. */
export const newKey = () => crypto.randomBytes(TRANSFER_RELAY_KEY_BYTES).toString('hex');

export class TransferStore {
  /**
   * @param {string} dataDir
   * @param {{now?: () => number, onExpired?: (metas: TransferMeta[]) => void}} [o]
   */
  constructor(dataDir, { now = Date.now, onExpired = () => {} } = {}) {
    this.dir = path.join(dataDir, TRANSFER_RELAY_FOLDER);
    this.now = now;
    this.onExpired = onExpired;
    fs.mkdirSync(this.dir, { recursive: true });
    /** @type {NodeJS.Timeout|null} */
    this.timer = null;
  }

  /** Sweeps now and then every TRANSFER_RELAY_SWEEP_MS. */
  start() {
    this.sweep();
    if (this.timer) return;
    this.timer = setInterval(() => this.sweep(), TRANSFER_RELAY_SWEEP_MS);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** @param {string} key */
  metaPath(key) { return path.join(this.dir, `${key}.json`); }
  /** @param {string} key */
  dataPath(key) { return path.join(this.dir, `${key}.rbxm`); }

  /** @param {string} key @returns {TransferMeta|null} */
  readMeta(key) {
    try { return JSON.parse(fs.readFileSync(this.metaPath(key), 'utf8')); } catch { return null; }
  }

  /**
   * Parks bytes. A well-formed info.key is kept (the inline copy picks its key
   * before the bytes arrive); otherwise a new one is made.
   * @param {Buffer} bytes @param {{key?: string, name?: *, source?: *}} [info] @returns {TransferMeta}
   */
  put(bytes, info = {}) {
    const key = isKey(info.key) ? String(info.key) : newKey();
    const at = this.now();
    /** @type {TransferMeta} */
    const meta = {
      key,
      bytes: bytes.length,
      name: String(info.name ?? '').slice(0, TRANSFER_RELAY_METADATA_MAX_CHARS),
      source: String(info.source ?? '').slice(0, TRANSFER_RELAY_METADATA_MAX_CHARS),
      createdAt: new Date(at).toISOString(),
      expiresAt: new Date(at + TRANSFER_RELAY_TTL_HOURS * HOUR_MS).toISOString(),
    };
    fs.writeFileSync(this.dataPath(key), bytes);
    fs.writeFileSync(this.metaPath(key), `${JSON.stringify(meta, null, 2)}\n`);
    return meta;
  }

  /** @param {string} key @returns {{meta: TransferMeta, bytes: Buffer}|null} */
  get(key) {
    if (!isKey(key)) return null;
    const meta = this.readMeta(key);
    if (!meta) return null;
    try { return { meta, bytes: fs.readFileSync(this.dataPath(key)) }; } catch { return null; }
  }

  /** @param {string} key @returns {boolean} whether anything was there */
  delete(key) {
    if (!isKey(key)) return false;
    let existed = false;
    for (const file of [this.dataPath(key), this.metaPath(key)]) {
      try { fs.unlinkSync(file); existed = true; } catch { /* already gone */ }
    }
    return existed;
  }

  /** Every parked copy, oldest first. @returns {TransferMeta[]} */
  list() {
    /** @type {{meta: TransferMeta, written: number}[]} */
    const out = [];
    /** @type {string[]} */
    let files = [];
    try { files = fs.readdirSync(this.dir); } catch { return []; }
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const key = file.slice(0, -'.json'.length);
      if (!isKey(key)) continue;
      const meta = this.readMeta(key);
      if (!meta) continue;
      let written = 0;
      try { written = fs.statSync(this.metaPath(key)).mtimeMs; } catch { /* just deleted */ }
      out.push({ meta, written });
    }
    // Two copies parked in the same millisecond are told apart by file time.
    return out.sort((a, b) => a.meta.createdAt.localeCompare(b.meta.createdAt) || a.written - b.written).map((x) => x.meta);
  }

  /** Deletes expired copies. @returns {TransferMeta[]} what was deleted */
  sweep() {
    /** @type {TransferMeta[]} */
    const gone = [];
    try {
      for (const meta of this.list()) if (Date.parse(meta.expiresAt) < this.now() && this.delete(meta.key)) gone.push(meta);
    } catch { /* the folder vanished; nothing to sweep */ }
    if (gone.length) this.onExpired(gone);
    return gone;
  }
}
