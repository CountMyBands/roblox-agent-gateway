// @ts-check
// Some names in an owner-only file, the rest in the OS store
// (DEVICES_MAC_PAIRING_IN_FILE). A self-signed Mac app has no Apple Team ID,
// so the login keychain trusts each build, not the signer: every update would
// ask for keychain access again. The device pairing (hub address, machine
// name, token) only lets this Mac connect to the hub as itself, so on a Mac
// it lives in pairing.json (mode 0600) instead; everything else stays in the
// OS store.
//
// A pairing still sealed in the OS store (keychain.json) moves to the file the
// first time it is read: that read is the last keychain prompt. has() and
// names() never open the keychain (keychain.json lists names unsealed).
import { PlaintextFileStore } from './file.js';

/** @typedef {import('./index.js').SecretStore} SecretStore */

export class SplitSecretStore {
  /**
   * @param {{names: string[], file: PlaintextFileStore, rest: SecretStore}} o
   *   names: the secrets kept in file; rest: where every other name goes
   */
  constructor({ names, file, rest }) {
    this.kind = rest.kind;
    this.inFile = new Set(names);
    this.file = file;
    this.rest = rest;
  }

  /** @param {string} name */
  async get(name) {
    if (!this.inFile.has(name)) return this.rest.get(name);
    const kept = await this.file.get(name);
    if (kept !== null) return kept;
    if (!(await this.rest.has(name))) return null;
    const value = await this.rest.get(name); // the one keychain read: it moves to the file
    if (value === null) return null;
    await this.file.set(name, value);
    await this.rest.delete(name);
    return value;
  }

  /** @param {string} name @param {string} value */
  async set(name, value) {
    if (!this.inFile.has(name)) return this.rest.set(name, value);
    await this.file.set(name, value);
    if (await this.rest.has(name)) await this.rest.delete(name);
  }

  /** @param {string} name */
  async delete(name) {
    if (!this.inFile.has(name)) return this.rest.delete(name);
    const a = await this.file.delete(name);
    const b = await this.rest.delete(name);
    return a || b;
  }

  /** @param {string} name */
  async has(name) {
    if (!this.inFile.has(name)) return this.rest.has(name);
    return (await this.file.has(name)) || this.rest.has(name);
  }

  /** @param {string} name */
  async meta(name) {
    if (!this.inFile.has(name)) return this.rest.meta(name);
    return (await this.file.meta(name)) ?? this.rest.meta(name);
  }

  /** @param {string} [prefix] */
  async names(prefix = '') {
    return [...new Set([...(await this.rest.names(prefix)), ...(await this.file.names(prefix))])];
  }
}
