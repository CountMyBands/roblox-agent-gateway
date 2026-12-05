// @ts-check
// Opening the values v2 sealed (accounts.json sealedValue / sealedCookie), for
// the v2 import. v2 sealed them with Electron's safeStorage in its own app
// (lib/secret-protector.js): on Windows that is Chromium's OSCrypt, an
// AES-256-GCM key kept in v2's "Local State" file, itself sealed with DPAPI
// for this Windows user. v3's app has its own Local State, so its own
// safeStorage cannot open them; this does, given a way to call DPAPI:
//
//   - "v10"/"v11" + 12-byte nonce + ciphertext + 16-byte tag: AES-256-GCM with
//     the key from v2's Local State (os_crypt.encrypted_key, "DPAPI" + blob)
//   - anything else: a bare DPAPI blob
//
// dpapi is injected (tests pass a fake; the app shell passes dpapiWithRunner
// over its process runner). Nothing here logs or returns a key or a value
// except the opened value itself, to applyImport, which stores it.
// On a Mac, v2's safeStorage key is in the login Keychain ("roblox-agent-gateway
// Safe Storage"); the shell passes its own unseal there (not built: the hub is Windows).
import crypto from 'node:crypto';
import fs from 'node:fs';

const OSCRYPT_PREFIXES = ['v10', 'v11'];
const PREFIX_BYTES = 3; // not-a-rule: Chromium OSCrypt format ("v10")
const NONCE_BYTES = 12; // not-a-rule: AES-GCM nonce size in OSCrypt
const TAG_BYTES = 16; // not-a-rule: AES-GCM tag size
const DPAPI_KEY_PREFIX = 'DPAPI';

/**
 * An unseal function for applyImport.
 * @param {{localStateFile: string, dpapi: (blob: Buffer) => Promise<Buffer>|Buffer}} o
 *   localStateFile: v2's "Local State" (in v2's data folder); dpapi: CryptUnprotectData for this user
 * @returns {(sealed: string) => Promise<string>}
 */
export function chromiumUnsealer({ localStateFile, dpapi }) {
  /** @type {Promise<Buffer>|null} */
  let key = null;
  const loadKey = async () => {
    const state = JSON.parse(fs.readFileSync(localStateFile, 'utf8'));
    const wrapped = Buffer.from(String(state?.os_crypt?.encrypted_key ?? ''), 'base64');
    if (wrapped.subarray(0, DPAPI_KEY_PREFIX.length).toString('latin1') !== DPAPI_KEY_PREFIX) throw new Error("v2's Local State holds no sealed key");
    return Buffer.from(await dpapi(wrapped.subarray(DPAPI_KEY_PREFIX.length)));
  };
  return async (sealed) => {
    const data = Buffer.from(String(sealed), 'base64');
    const prefix = data.subarray(0, PREFIX_BYTES).toString('latin1');
    if (!OSCRYPT_PREFIXES.includes(prefix)) return Buffer.from(await dpapi(data)).toString('utf8');
    key ??= loadKey();
    const nonce = data.subarray(PREFIX_BYTES, PREFIX_BYTES + NONCE_BYTES);
    const body = data.subarray(PREFIX_BYTES + NONCE_BYTES);
    const decipher = crypto.createDecipheriv('aes-256-gcm', await key, nonce);
    decipher.setAuthTag(body.subarray(body.length - TAG_BYTES));
    return Buffer.concat([decipher.update(body.subarray(0, body.length - TAG_BYTES)), decipher.final()]).toString('utf8');
  };
}

// Reads base64 on stdin (PowerShell sees piped stdin only through $input),
// writes the opened bytes as base64. Fixed text: no data on the command line.
const DPAPI_SCRIPT = [
  'Add-Type -AssemblyName System.Security',
  "$b = [Convert]::FromBase64String((@($input) -join ''))",
  '$o = [System.Security.Cryptography.ProtectedData]::Unprotect($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '[Console]::Out.Write([Convert]::ToBase64String($o))',
].join('; ');

/**
 * DPAPI for this Windows user through the process runner (Windows PowerShell's
 * ProtectedData). The blob goes in on stdin and the result comes back on
 * stdout; neither is ever on a command line or in an error.
 * @param {import('../machines/hosts/common.js').Run} run
 * @returns {(blob: Buffer) => Promise<Buffer>}
 */
export function dpapiWithRunner(run) {
  return async (blob) => {
    const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', DPAPI_SCRIPT], { input: Buffer.from(blob.toString('base64'), 'latin1') });
    if (r.code !== 0) throw new Error('DPAPI could not open the value for this Windows user');
    return Buffer.from(String(r.stdout).trim(), 'base64');
  };
}
