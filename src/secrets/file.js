// @ts-check
// Secrets in a plaintext JSON file (secrets.json in the data folder, mode
// 0600, which Windows ignores): v2's way of keeping keys and cookies. Used
// when asked for as 'plaintextFile' (tests, migrations) and, on a Mac, for
// the device pairing alone (split.js, DEVICES_MAC_PAIRING_IN_FILE); the
// gateway's own secrets always use the OS keychain (os.js, SECRETS_STORE).
import fs from 'node:fs';
import path from 'node:path';

/** @typedef {import('./index.js').SecretMeta} SecretMeta */
/** @typedef {Record<string, {value: string, setAt: string}>} Saved */

const OWNER_ONLY = 0o600; // not-a-rule: POSIX file mode (owner read/write)

export class PlaintextFileStore {
  /** @param {string} dataDir @param {{now?: () => number, file?: string}} [o] */
  constructor(dataDir, { now = Date.now, file = 'secrets.json' } = {}) {
    this.kind = 'plaintextFile';
    this.now = now;
    this.file = path.join(dataDir, file);
  }

  /** @returns {Saved} */
  #read() {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return data && typeof data === 'object' ? data : {};
    } catch {
      return {};
    }
  }

  /** A whole file or none: a half-written file would lose every secret. @param {Saved} data */
  #write(data) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, { mode: OWNER_ONLY });
    fs.renameSync(temp, this.file);
  }

  /** @param {string} name */
  async get(name) { return this.#read()[name]?.value ?? null; }

  /** @param {string} name @param {string} value */
  async set(name, value) {
    if (typeof value !== 'string' || !value) throw new Error(`secret ${name}: a value must be non-empty text; delete it instead`);
    const data = this.#read();
    data[name] = { value, setAt: new Date(this.now()).toISOString() };
    this.#write(data);
  }

  /** @param {string} name */
  async delete(name) {
    const data = this.#read();
    if (!Object.hasOwn(data, name)) return false;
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
