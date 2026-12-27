// @ts-check
// Where keys and cookies live. Every secret (an Open Cloud key, a
// .ROBLOSECURITY cookie, later the admin token) is stored only through a
// SecretStore, named by a plain string such as 'account:<id>:cookie'. Nothing
// else in v3 writes a secret to disk, and a secret is never sent to the
// dashboard: views get describeSecret(), which says "set 2 days ago".
//
// Implementations:
//   memory.js  in-memory, for tests (the fake keychain)
//   os.js      the OS credential store (Electron safeStorage / macOS
//              Keychain / Windows DPAPI); what the gateway
//              uses (SECRETS_STORE = 'osKeychain')
//   file.js    a plaintext JSON file (mode 0600), v2's way, kind
//              'plaintextFile'
//   split.js   on a Mac, the device pairing in pairing.json (0600) and the
//              rest in the OS store (DEVICES_MAC_PAIRING_IN_FILE)
//
// v2: lib/assets/accounts.js (secrets inside accounts.json, sealed by
// lib/secret-protector.js when the desktop app ran it).
import { MemorySecretStore } from './memory.js';
import { OsKeychainStore } from './os.js';
import { PlaintextFileStore } from './file.js';
import { SecretsUnavailable, SecretsUnreadable } from './errors.js';
import { SplitSecretStore } from './split.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME, DEVICES_MAC_PAIRING_FILE, DEVICES_MAC_PAIRING_IN_FILE } from '../constants/devices.js';

/**
 * @typedef {object} SecretMeta
 * @property {string} setAt      ISO time the value was last set
 * @property {number} length     characters in the value (shown as "40 characters", never the value)
 *
 * @typedef {object} SecretStore
 * @property {string} kind                                   'memory' | 'osKeychain' | 'plaintextFile'
 * @property {(name: string) => Promise<string|null>} get     the value, or null when unset; for code that signs a request, never for a view
 * @property {(name: string, value: string) => Promise<void>} set
 * @property {(name: string) => Promise<boolean>} delete      true when something was removed
 * @property {(name: string) => Promise<boolean>} has
 * @property {(name: string) => Promise<SecretMeta|null>} meta
 * @property {(prefix?: string) => Promise<string[]>} names    names set, optionally under a prefix
 */

/**
 * The store of the kind asked for (the gateway passes SECRETS_STORE). The OS store needs the desktop
 * app's adapter (deps.safeStorage); without one it throws SecretsUnavailable
 * on first use rather than falling back to plaintext.
 * @param {{kind: string, dataDir: string, deps?: {safeStorage?: import('./os.js').SafeStorageLike, now?: () => number, platform?: string}}} o
 * @returns {SecretStore}
 */
export function createSecretStore({ kind, dataDir, deps = {} }) {
  switch (kind) {
    case 'plaintextFile':
      return new PlaintextFileStore(dataDir, { now: deps.now });
    case 'memory':
      return new MemorySecretStore({ now: deps.now });
    case 'osKeychain':
    default: {
      const os = new OsKeychainStore(dataDir, { safeStorage: deps.safeStorage, now: deps.now });
      // DEVICES_MAC_PAIRING_IN_FILE: a self-signed Mac app is asked for the keychain again on every update.
      if (!DEVICES_MAC_PAIRING_IN_FILE || (deps.platform ?? process.platform) !== 'darwin') return os;
      const file = new PlaintextFileStore(dataDir, { now: deps.now, file: DEVICES_MAC_PAIRING_FILE });
      return new SplitSecretStore({ names: [DEVICES_CLIENT_PAIRING_SECRET_NAME], file, rest: os });
    }
  }
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** @param {number} n @param {string} unit */
const ago = (n, unit) => `set ${n} ${unit}${n === 1 ? '' : 's'} ago`;

/**
 * What a view may say about a secret: whether it is set and since when, never
 * the value. {set: false} when there is none.
 * @param {SecretMeta|null} meta @param {number} [now]
 * @returns {{set: boolean, setAt?: string, setAgo?: string, length?: number}}
 */
export function describeSecret(meta, now = Date.now()) {
  if (!meta) return { set: false };
  const age = Math.max(0, now - Date.parse(meta.setAt));
  const setAgo = age < MINUTE ? 'set just now'
    : age < HOUR ? ago(Math.floor(age / MINUTE), 'minute')
      : age < DAY ? ago(Math.floor(age / HOUR), 'hour')
        : ago(Math.floor(age / DAY), 'day');
  return { set: true, setAt: meta.setAt, setAgo, length: meta.length };
}

export { MemorySecretStore, OsKeychainStore, PlaintextFileStore, SplitSecretStore, SecretsUnavailable, SecretsUnreadable };
