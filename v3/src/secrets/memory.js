// @ts-check
// The fake keychain: secrets in memory only, gone when the process ends.
// Tests use it so nothing touches the OS credential store or the disk.

/** @typedef {import('./index.js').SecretMeta} SecretMeta */

export class MemorySecretStore {
  /** @param {{now?: () => number}} [o] */
  constructor({ now = Date.now } = {}) {
    this.kind = 'memory';
    this.now = now;
    /** @type {Map<string, {value: string, setAt: string}>} */
    this.map = new Map();
  }

  /** @param {string} name */
  async get(name) { return this.map.get(name)?.value ?? null; }

  /** @param {string} name @param {string} value */
  async set(name, value) {
    if (typeof value !== 'string' || !value) throw new Error(`secret ${name}: a value must be non-empty text; delete it instead`);
    this.map.set(name, { value, setAt: new Date(this.now()).toISOString() });
  }

  /** @param {string} name */
  async delete(name) { return this.map.delete(name); }

  /** @param {string} name */
  async has(name) { return this.map.has(name); }

  /** @param {string} name @returns {Promise<SecretMeta|null>} */
  async meta(name) {
    const e = this.map.get(name);
    return e ? { setAt: e.setAt, length: e.value.length } : null;
  }

  /** @param {string} [prefix] */
  async names(prefix = '') { return [...this.map.keys()].filter((n) => n.startsWith(prefix)); }
}
