// Lune for the app to bundle (bin/lune/lune or lune.exe), from Lune's own GitHub release, pinned by version and
// checked by sha256: publish_place merges a build into the downloaded place with it on the hub
// (src/features/testCopies/placeMerge.js). Release builds fetch it (scripts/release-build-win.mjs,
// scripts/release-build-mac.sh) and npm run prepare:lune puts it in this checkout, so the hub needs no Lune installed;
// nothing is installed, the app carries the program as it carries Rojo.
//
//   node scripts/fetch-lune.mjs [<platform>] [<out folder>] [<cache folder>]
//
//   platform  macos-aarch64, macos-x86_64, windows-x86_64 or windows-aarch64 (default: this machine)
//   out       default bin/lune
//   cache     keeps the zip so the next build does not download it again (default: none)
//
// To move the pin: change LUNE_VERSION and every sha256 (GitHub shows each asset's digest:
// gh api repos/lune-org/lune/releases/tags/v<version>), then run publish_place's dry run on a real place.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { unzipOne } from './fetch-rojo.mjs';

export const LUNE_VERSION = '0.11.2';
/** How long the download may take, start to end. */
export const LUNE_FETCH_TIMEOUT_MS = 60_000;
/** sha256 of lune-<version>-<platform>.zip. */
export const LUNE_ZIPS = Object.freeze({
  'macos-aarch64': '36f4fddf552d1f18d33dfde431085a57a849f4f76b400dcaeca4d81a95557593',
  'macos-x86_64': '6cc504d9910ec77f0c5b06bfe3d0a3bbf0d68220115eb8a84418ec0d0f71988a',
  'windows-x86_64': '6d57c0becb358e5865abc60a5b8c442f4a48e3882439c6e7c39f24216b623790',
  'windows-aarch64': 'bf152ed4070405864abc5a92f36655ef6a2d4d92e36f32151869ec55fdb4553e',
});

/** This machine's platform name in Lune's release, or null. */
export function lunePlatform(platform = process.platform, arch = process.arch) {
  const os = platform === 'darwin' ? 'macos' : platform === 'win32' ? 'windows' : null;
  const cpu = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : null;
  return os && cpu && LUNE_ZIPS[`${os}-${cpu}`] ? `${os}-${cpu}` : null;
}

const sha256 = (/** @type {Buffer} */ bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * Puts Lune for `platform` in `out` and answers its path. A cached zip is used when its sha256 still matches; a
 * download that does not match is refused.
 * @param {{platform?: string|null, out: string, cache?: string|null, fetch?: typeof globalThis.fetch, log?: (line: string) => void, timeoutMs?: number}} o
 */
export async function fetchLune({ platform = lunePlatform(), out, cache = null, fetch = globalThis.fetch, log = console.log, timeoutMs = LUNE_FETCH_TIMEOUT_MS }) {
  if (!platform || !LUNE_ZIPS[/** @type {keyof typeof LUNE_ZIPS} */ (platform)]) throw new Error(`no pinned Lune for ${platform ?? `${process.platform}-${process.arch}`}`);
  const want = LUNE_ZIPS[/** @type {keyof typeof LUNE_ZIPS} */ (platform)];
  const zipName = `lune-${LUNE_VERSION}-${platform}.zip`;
  const cached = cache ? path.join(cache, zipName) : null;
  let zip = cached && fs.existsSync(cached) ? fs.readFileSync(cached) : null;
  if (!zip || sha256(zip) !== want) {
    const url = `https://github.com/lune-org/lune/releases/download/v${LUNE_VERSION}/${zipName}`;
    log(`[lune] downloading ${url}`);
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const res = await fetch(url, { signal });
      if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
      zip = Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (signal.aborted) throw new Error(`${url}: no answer within ${Math.round(timeoutMs / 1000)} s`);
      throw e;
    }
    if (sha256(zip) !== want) throw new Error(`${zipName} does not match its pinned sha256; not used`);
    if (cached) { fs.mkdirSync(cache, { recursive: true }); fs.writeFileSync(cached, zip); }
  }
  const exe = platform.startsWith('windows') ? 'lune.exe' : 'lune';
  const file = path.join(out, exe);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(`${file}.tmp`, unzipOne(zip, exe));
  fs.renameSync(`${file}.tmp`, file);
  if (!platform.startsWith('windows')) fs.chmodSync(file, 0o755); // rwxr-xr-x
  // Which pin this folder holds (npm run update fetches again when the pin moves).
  fs.writeFileSync(path.join(out, 'version.txt'), `${LUNE_VERSION}\n`);
  log(`[lune] ${LUNE_VERSION} (${platform}) -> ${file}`);
  return file;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [platform, out, cache] = process.argv.slice(2);
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  fetchLune({ platform: platform || lunePlatform(), out: path.resolve(out || path.join(root, 'bin', 'lune')), cache: cache ? path.resolve(cache) : null })
    .catch((e) => { console.error(`[lune] ${e.message}`); process.exit(1); });
}
