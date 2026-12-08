// Stock Rojo for the app to bundle (bin/rojo/rojo or rojo.exe), from Rojo's own
// GitHub release, pinned by version and checked by sha256. Release builds use
// it (scripts/release-build-mac.sh on the Mac; scripts/release.mjs for Windows
// when the hub has no rojo-multiplex build of its own in bin/rojo),
// and npm run prepare:rojo falls back to it with no rojo-multiplex checkout,
// so a hub or a Mac that hosts projects needs no Rojo installed.
//
//   node scripts/fetch-rojo.mjs [<platform>] [<out folder>] [<cache folder>]
//
//   platform  macos-aarch64, macos-x86_64, windows-x86_64 or windows-aarch64 (default: this machine)
//   out       default bin/rojo
//   cache     keeps the zip so the next build does not download it again (default: none)
//
// The pin matches the gateway's Studio plugin (src/features/rojo/plugin/Version.txt,
// protocol 5). To move it: change ROJO_VERSION and every sha256 (GitHub shows
// each asset's digest: gh api repos/rojo-rbx/rojo/releases/tags/v<version>).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROJO_VERSION = '7.7.1';
/** How long the download may take, start to end: a stalled one must not hold a release (and the hub's update hold) for ever. */
export const ROJO_FETCH_TIMEOUT_MS = 60_000;
/** sha256 of rojo-<version>-<platform>.zip. */
export const ROJO_ZIPS = Object.freeze({
  'macos-aarch64': 'a702659940f6ca061a62df34aa0002ff024aa264efb859007ba890e9524753a4',
  'macos-x86_64': 'e69796edea5a0f28d5092e78b901024762b495238fce93c7015289926a9762a2',
  'windows-x86_64': 'd4dfa3493a1613a43fc87312d6dac660d7c8bf38e6a99aa5dcd0d26154ba0b82',
  'windows-aarch64': '9bbbcd7b6df4f8b91cc1b5fc3d8da4d6041f562fe654347998e33ca398430e81',
});

/** This machine's platform name in Rojo's release, or null. */
export function rojoPlatform(platform = process.platform, arch = process.arch) {
  const os = platform === 'darwin' ? 'macos' : platform === 'win32' ? 'windows' : null;
  const cpu = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : null;
  return os && cpu && ROJO_ZIPS[`${os}-${cpu}`] ? `${os}-${cpu}` : null;
}

/**
 * One file out of a zip, read with node alone (no unzip or tar on the build
 * machine): the central directory names it, its local header says where the
 * data starts, and it is stored or deflated.
 * @param {Buffer} zip @param {string} name
 */
export function unzipOne(zip, name) {
  const EOCD = 0x06054b50, CENTRAL = 0x02014b50, LOCAL = 0x04034b50; // zip format signatures
  let end = zip.length - 22; // the end record is 22 bytes plus a comment
  while (end >= 0 && zip.readUInt32LE(end) !== EOCD) end--;
  if (end < 0) throw new Error('not a zip file');
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(at) !== CENTRAL) throw new Error('broken zip directory');
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLen = zip.readUInt16LE(at + 28), extraLen = zip.readUInt16LE(at + 30), commentLen = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const entry = zip.toString('utf8', at + 46, at + 46 + nameLen);
    if (entry === name) {
      if (zip.readUInt32LE(local) !== LOCAL) throw new Error('broken zip entry');
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + size);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return zlib.inflateRawSync(data); // deflate
      throw new Error(`zip method ${method} is not supported`);
    }
    at += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`no ${name} in the zip`);
}

const sha256 = (/** @type {Buffer} */ bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * Puts Rojo for `platform` in `out` and answers its path. A cached zip is used
 * when its sha256 still matches; a download that does not match is refused.
 * @param {{platform?: string|null, out: string, cache?: string|null, fetch?: typeof globalThis.fetch, log?: (line: string) => void, timeoutMs?: number}} o
 */
export async function fetchRojo({ platform = rojoPlatform(), out, cache = null, fetch = globalThis.fetch, log = console.log, timeoutMs = ROJO_FETCH_TIMEOUT_MS }) {
  if (!platform || !ROJO_ZIPS[/** @type {keyof typeof ROJO_ZIPS} */ (platform)]) throw new Error(`no pinned Rojo for ${platform ?? `${process.platform}-${process.arch}`}`);
  const want = ROJO_ZIPS[/** @type {keyof typeof ROJO_ZIPS} */ (platform)];
  const zipName = `rojo-${ROJO_VERSION}-${platform}.zip`;
  const cached = cache ? path.join(cache, zipName) : null;
  let zip = cached && fs.existsSync(cached) ? fs.readFileSync(cached) : null;
  if (!zip || sha256(zip) !== want) {
    const url = `https://github.com/rojo-rbx/rojo/releases/download/v${ROJO_VERSION}/${zipName}`;
    log(`[rojo] downloading ${url}`);
    // One signal for the request and the body, so a download that stalls part way also stops.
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
  const exe = platform.startsWith('windows') ? 'rojo.exe' : 'rojo';
  const file = path.join(out, exe);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(`${file}.tmp`, unzipOne(zip, exe));
  fs.renameSync(`${file}.tmp`, file);
  if (!platform.startsWith('windows')) fs.chmodSync(file, 0o755); // rwxr-xr-x
  log(`[rojo] stock ${ROJO_VERSION} (${platform}) -> ${file}`);
  return file;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [platform, out, cache] = process.argv.slice(2);
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  fetchRojo({ platform: platform || rojoPlatform(), out: path.resolve(out || path.join(root, 'bin', 'rojo')), cache: cache ? path.resolve(cache) : null })
    .catch((e) => { console.error(`[rojo] ${e.message}`); process.exit(1); });
}
