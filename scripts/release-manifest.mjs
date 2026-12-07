// Writes latest.json for a release (scripts/release.mjs, and the fallback workflow
// .github/workflows/release.yml): the version, the commit, and every app zip in the folder with
// its platform, size and SHA-256. The hub checks the hashes when it takes the release in and the
// apps on devices check them again before they update.
//
//   node scripts/release-manifest.mjs <folder> <version> [commit]
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ZIP_NAME = /^RAG-[\d.]+-(darwin-arm64|darwin-x64|win32-x64)\.zip$/;
export const VERSION = /^\d+\.\d+\.\d+$/;

/** SHA-256 of a file, streamed (the zips are 100+ MB). @param {string} file */
export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(file).on("error", reject).on("data", (chunk) => hash.update(chunk)).on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * Writes <folder>/latest.json for the app zips in it and returns the manifest.
 * @param {string} folder @param {string} version @param {string|null} [commit] @param {Date} [now]
 */
export async function writeManifest(folder, version, commit = null, now = new Date()) {
  if (!VERSION.test(version || "")) throw new Error(`not an x.y.z version: ${version}`);
  const assets = [];
  for (const name of fs.readdirSync(folder).sort()) {
    const match = ZIP_NAME.exec(name);
    if (!match) continue;
    const file = path.join(folder, name);
    assets.push({ platform: match[1], name, size: fs.statSync(file).size, sha256: await sha256File(file) });
  }
  if (!assets.length) throw new Error(`No app zips in ${folder}.`);
  const manifest = { version, commit, publishedAt: now.toISOString(), assets };
  fs.writeFileSync(path.join(folder, "latest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [folder, version, commit = null] = process.argv.slice(2);
  if (!folder || !VERSION.test(version || "")) {
    console.error("Usage: node scripts/release-manifest.mjs <folder> <x.y.z> [commit]");
    process.exit(1);
  }
  try {
    console.log(JSON.stringify(await writeManifest(folder, version, commit), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
