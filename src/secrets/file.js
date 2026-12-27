// @ts-check
// Secrets in a plaintext JSON file (secrets.json in the data folder, mode
// 0600, which Windows ignores): v2's way of keeping keys and cookies. Used
// when asked for as 'plaintextFile' (tests, migrations) and, on a Mac, for
// the device pairing alone (split.js, DEVICES_MAC_PAIRING_IN_FILE); the
// gateway's own secrets always use the OS keychain (os.js, SECRETS_STORE).
import fs from 'node:fs';
import path from 'node:path';
import { SecretsUnreadable } from './errors.js';
import { writeFileAtomic } from '../core/files.js';

/** @typedef {import('./index.js').SecretMeta} SecretMeta */
/** @typedef {Record<string, {value: string, setAt: string}>} Saved */

const OWNER_ONLY = 0o600; // not-a-rule: POSIX file mode (owner read/write)

export class PlaintextFileStore {
  /** @type {{mtimeMs: number, ctimeMs: number, size: number, ino: number, data: Saved}|null} */
  #cache = null;

  /** @param {string} dataDir @param {{now?: () => number, file?: string}} [o] */
  constructor(dataDir, { now = Date.now, file = 'secrets.json' } = {}) {
    this.kind = 'plaintextFile';
    this.now = now;
    this.file = path.join(dataDir, file);
  }

  /** What the file holds; {} only when there is none. One that can't be read is never taken for an empty one: the next set() would write it back without the rest. @returns {Saved} */
  #read() {
    try {
      const st = fs.statSync(this.file);
      const c = this.#cache;
      if (c && c.mtimeMs === st.mtimeMs && c.ctimeMs === st.ctimeMs && c.size === st.size && c.ino === st.ino) {
        return c.data;
      }
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const data = parsed && typeof parsed === 'object' ? parsed : {};
      this.#cache = { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size, ino: st.ino, data };
      return data;
    } catch (e) {
      this.#cache = null;
      if (/** @type {NodeJS.ErrnoException} */ (e)?.code === 'ENOENT') return {};
      throw new SecretsUnreadable(this.file, e);
    }
  }

  /** A whole file or none: a half-written file would lose every secret. @param {Saved} data */
  #write(data) {
    this.#cache = null;
    writeFileAtomic(this.file, `${JSON.stringify(data, null, 2)}\n`, { mode: OWNER_ONLY });
  }

  /** @param {string} name */
  async get(name) { return this.#read()[name]?.value ?? null; }

  /** @param {string} name @param {string} value */
  async set(name, value) {
    if (typeof value !== 'string' || !value) throw new Error(`secret ${name}: a value must be non-empty text; delete it instead`);
    const data = { ...this.#read() };
    data[name] = { value, setAt: new Date(this.now()).toISOString() };
    this.#write(data);
  }

  /** @param {string} name */
  async delete(name) {
    const existing = this.#read();
    if (!Object.hasOwn(existing, name)) return false;
    const data = { ...existing };
    delete data[name];
    this.#write(data);
    return true;
  }

  /** @param {string} name */
  async has(name) { return Object.hasOwn(this.#read(), name); }

  /** @param {string} name @returns {Promise<SecretMeta|null>} */
  async meta(name) {
    const e = this.#read()[name];
    return e ? { setAt: e.setAt, length: e.value.length } : null;
  }

  /** @param {string} [prefix] */
  async names(prefix = '') { return Object.keys(this.#read()).filter((n) => n.startsWith(prefix)); }
}
