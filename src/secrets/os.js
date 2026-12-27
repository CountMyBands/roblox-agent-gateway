// @ts-check
// The OS credential store, the one the gateway uses (SECRETS_STORE)
// ('osKeychain'). It seals with an injected sealer shaped like Electron's
// safeStorage (SafeStorageLike below): the app shell passes Electron's own
// (app/shell.js), tests pass a fake, so no native module is needed.
//
// What the sealer is on each OS (rebuild plan §3.3):
//   - Windows: Electron safeStorage, which encrypts with DPAPI under the
//     signed-in Windows user.
//   - macOS: Electron safeStorage, whose key lives in the login Keychain
//     ("<app> Safe Storage"); a standalone build may use the Keychain directly
//     (security add-generic-password -s 'Roblox Agent Gateway' -a <name>).
//   - Linux: safeStorage over libsecret / kwallet; refuse 'basic_text'.
//
// How it works (deps.safeStorage): each value is encrypted with encryptString() and kept,
// base64, in keychain.json in the data folder together with its "set at"
// time; the file never holds a readable secret. Without safeStorage (plain
// node, or encryption unavailable) every call throws SecretsUnavailable, so
// a missing keychain is never silently replaced by plaintext.
//
// v2 did the same with lib/secret-protector.js (safeStorage when the
// desktop app ran the gateway, plaintext otherwise).
import fs from 'node:fs';
import path from 'node:path';
import { SecretsUnavailable, SecretsUnreadable } from './errors.js';
import { writeFileAtomic } from '../core/files.js';

/**
 * Electron's safeStorage, or anything shaped like it.
 * @typedef {object} SafeStorageLike
 * @property {() => boolean} isEncryptionAvailable
 * @property {(text: string) => Buffer} encryptString
 * @property {(data: Buffer) => string} decryptString
 */
/** @typedef {import('./index.js').SecretMeta} SecretMeta */
/** @typedef {Record<string, {sealed: string, setAt: string, length: number}>} Saved */

const OWNER_ONLY = 0o600; // not-a-rule: POSIX file mode (owner read/write)

export class OsKeychainStore {
  /** @type {{mtimeMs: number, ctimeMs: number, size: number, ino: number, data: Saved}|null} */
  #cache = null;

  /** @param {string} dataDir @param {{safeStorage?: SafeStorageLike, now?: () => number}} [o] */
  constructor(dataDir, { safeStorage, now = Date.now } = {}) {
    this.kind = 'osKeychain';
    this.safeStorage = safeStorage ?? null;
    this.now = now;
    this.file = path.join(dataDir, 'keychain.json');
  }

  /** Throws unless the OS can encrypt for us. @returns {SafeStorageLike} */
  #os() {
    const s = this.safeStorage;
    if (!s || !s.isEncryptionAvailable()) {
      throw new SecretsUnavailable('The OS keychain is not available to this process (run the gateway from the desktop app), so no key or cookie can be stored or read.');
    }
    return s;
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

  /** @param {Saved} data */
  #write(data) {
    this.#cache = null;
    writeFileAtomic(this.file, `${JSON.stringify(data, null, 2)}\n`, { mode: OWNER_ONLY });
  }

  /** @param {string} name */
  async get(name) {
    const os = this.#os();
    const e = this.#read()[name];
    return e ? os.decryptString(Buffer.from(e.sealed, 'base64')) : null;
  }

  /** Each seal is opened again before it is trusted, so a broken keychain never eats a key. @param {string} name @param {string} value */
  async set(name, value) {
    if (typeof value !== 'string' || !value) throw new Error(`secret ${name}: a value must be non-empty text; delete it instead`);
    const os = this.#os();
    const sealed = os.encryptString(value);
    if (os.decryptString(sealed) !== value) throw new SecretsUnavailable('the OS keychain did not give the secret back');
    const data = { ...this.#read() };
    data[name] = { sealed: sealed.toString('base64'), setAt: new Date(this.now()).toISOString(), length: value.length };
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
    return e ? { setAt: e.setAt, length: e.length } : null;
  }

  /** @param {string} [prefix] */
  async names(prefix = '') { return Object.keys(this.#read()).filter((n) => n.startsWith(prefix)); }
}
