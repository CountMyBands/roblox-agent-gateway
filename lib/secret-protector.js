// Secrets at rest (Open Cloud keys, .ROBLOSECURITY cookies) are sealed with
// the operating system's own store through Electron's safeStorage: DPAPI for
// this Windows user, the Keychain on a Mac. The file keeps only ciphertext,
// which nothing but this user's session on this machine opens.
//
// Only the desktop app has safeStorage. A gateway on plain node (`npm run
// server`, tests) gets null, keeps any sealed values sealed and untouched,
// and stores new ones as before.

export const SEALED_WITH = "electron-safeStorage";

export async function osSecretProtector() {
  if (!process.versions.electron || process.type !== "browser") return null;
  let safeStorage;
  try {
    const electron = await import("electron");
    safeStorage = electron.safeStorage || electron.default?.safeStorage;
  } catch { return null; }
  if (!safeStorage?.isEncryptionAvailable?.()) return null;
  return {
    kind: SEALED_WITH,
    seal: (text) => safeStorage.encryptString(String(text)).toString("base64"),
    open: (sealed) => safeStorage.decryptString(Buffer.from(String(sealed), "base64")),
  };
}
