// @ts-check
// Opening the values v2 sealed (accounts.json sealedValue) for the v2 import.
// It all happens in the app's own process, with Electron's safeStorage: no
// PowerShell and no other process. Piping base64 through PowerShell to DPAPI
// is the browser-infostealer pattern that antivirus blocks (parity N1).
//
// v2 sealed its values with safeStorage in its own app. On Windows that is
// Chromium's OSCrypt: an AES-256-GCM key kept in the "Local State" file
// (os_crypt.encrypted_key), wrapped by DPAPI for this Windows user. v3's app
// has its own data folder, so its own Local State.
//
// seedV2SafeStorageKey runs on v3's first start, before Electron reads Local
// State (app/shell.js prepare()). It copies v2's wrapped key into v3's fresh
// Local State, so v3's safeStorage holds the same key, opens v2's values
// directly, and keeps sealing with it. A v3 folder that already has a key of
// its own is never touched: its sealed secrets need that key, and v2's values
// then wait (the import report says what to re-enter).
//
// On a Mac, safeStorage's key is in the login Keychain under the product name
// ("Roblox Agent Gateway Safe Storage"). v2 and v3 share that name (P16), so
// nothing needs seeding there.
import fs from 'node:fs';
import path from 'node:path';

/** Chromium's per-profile state file, in v2's and v3's data folders (a Chromium fact). */
export const LOCAL_STATE_FILE = 'Local State';
const OWNER_ONLY = 0o600; // not-a-rule: POSIX file mode (owner read/write)

/** @param {string} file @returns {*} the parsed file, or null when missing or unreadable */
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/**
 * Gives v3's fresh Local State v2's safeStorage key, before Electron reads it.
 * Never replaces a key v3 already has.
 * @param {{dataDir: string, v2Dir: string, platform?: string}} o
 * @returns {{seeded: boolean, why: string}}
 */
export function seedV2SafeStorageKey({ dataDir, v2Dir, platform = process.platform }) {
  if (platform !== 'win32') return { seeded: false, why: 'only Windows keeps the key in Local State' };
  const key = readJson(path.join(v2Dir, LOCAL_STATE_FILE))?.os_crypt?.encrypted_key;
  if (typeof key !== 'string' || !key) return { seeded: false, why: "v2's folder has no safeStorage key" };
  const file = path.join(dataDir, LOCAL_STATE_FILE);
  const state = fs.existsSync(file) ? readJson(file) : {};
  if (state === null) return { seeded: false, why: "v3's Local State can't be read; left alone" };
  const own = state?.os_crypt?.encrypted_key;
  if (own === key) return { seeded: false, why: "v3 already uses v2's key" };
  if (own) return { seeded: false, why: 'v3 already has a key of its own; left alone' };
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...state, os_crypt: { ...state?.os_crypt, encrypted_key: key } }), { mode: OWNER_ONLY });
  return { seeded: true, why: "v2's safeStorage key carried to v3" };
}

/**
 * An unseal function for applyImport over Electron's safeStorage, in this process.
 * @param {{isEncryptionAvailable: () => boolean, decryptString: (data: Buffer) => string}|null|undefined} safeStorage
 * @returns {(sealed: string) => Promise<string>}
 */
export function safeStorageUnsealer(safeStorage) {
  return async (sealed) => {
    if (!safeStorage?.isEncryptionAvailable()) throw new Error("this app's safeStorage is not available");
    return safeStorage.decryptString(Buffer.from(String(sealed), 'base64'));
  };
}
