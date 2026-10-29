// Writes latest.json for a release (used by .github/workflows/release.yml):
// the version, the commit, and every app zip in the folder with its platform,
// size and SHA-256. The hub checks the hashes when it fetches the release and
// the apps on devices check them again before they update.
//
//   node scripts/release-manifest.mjs <folder> <version> [commit]
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const [folder, version, commit = null] = process.argv.slice(2);
if (!folder || !/^\d+\.\d+\.\d+$/.test(version || "")) {
  console.error("Usage: node scripts/release-manifest.mjs <folder> <x.y.z> [commit]");
  process.exit(1);
}

const assets = [];
for (const name of fs.readdirSync(folder).sort()) {
  const match = /^RAG-[\d.]+-(darwin-arm64|darwin-x64|win32-x64)\.zip$/.exec(name);
  if (!match) continue;
  const bytes = fs.readFileSync(path.join(folder, name));
  assets.push({ platform: match[1], name, size: bytes.length, sha256: crypto.createHash("sha256").update(bytes).digest("hex") });
}
if (!assets.length) {
  console.error(`No app zips in ${folder}.`);
  process.exit(1);
}

const manifest = { version, commit, publishedAt: new Date().toISOString(), assets };
fs.writeFileSync(path.join(folder, "latest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(JSON.stringify(manifest, null, 2));
