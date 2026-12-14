// Builds the Windows app zip for a release (scripts/release.mjs), on the machine release-builders.json names for
// Windows (through its app, like the Mac) or on the hub itself when none is named. The hub streams `git archive <commit>`
// (plus the hub's own rojo.exe and rules.json, see release.mjs winArchive) into <cache>/incoming/ and runs this from
// there:
//
//   node scripts/release-build-win.mjs <version> <commit>        build; <cache> is the folder above incoming/
//   node scripts/release-build-win.mjs --cat <version>           write that version's zip to stdout (the hub copies it)
//
// Background only: no window (every child has windowsHide), below-normal CPU
// priority for this process and all it starts, so whoever works on the builder keeps a responsive machine. It needs
// only Node (any version that runs this file), git's tar.exe or Windows' own, and the network: it fetches the pinned
// Node the app is built with into <cache>/node once, and keeps node_modules in <cache>/src between builds (npm ci only
// when package-lock.json changed). Nothing is installed system-wide.
//
// Prints RELEASE_SHA256:<hex> and RELEASE_ZIP:<path> on success.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The Node every Windows release is built with: the one the hub runs (package.json engines: >=24). */
export const BUILD_NODE_VERSION = '24.22.1';
/** sha256 of node-v<BUILD_NODE_VERSION>-win-x64.zip (nodejs.org/dist/v<version>/SHASUMS256.txt). */
export const BUILD_NODE_SHA256 = 'd2046d28c2c3dcd211ac5145c0bf30e2047ef9dfb306693c8c6e2eccd8b95fa5';
/** How long the Node download may take before the build gives up. */
const NODE_FETCH_TIMEOUT_MS = 300_000;
/** How long the packed app has to answer the smoke start. */
const SMOKE_TIMEOUT_MS = 90_000;
const EXE_NAME = 'Roblox Agent Gateway.exe';
const PLATFORM = 'win32-x64';
const p = '[win]';

const TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'); // bsdtar: reads and writes zips too
const zipName = (/** @type {string} */ v) => `RAG-${v}-${PLATFORM}.zip`;
const sha256File = (/** @type {string} */ file) => new Promise((resolve, reject) => {
  const hash = createHash('sha256');
  fs.createReadStream(file).on('error', reject).on('data', (c) => hash.update(c)).on('end', () => resolve(hash.digest('hex')));
});

/** A shell spawned by an agent host carries ELECTRON_RUN_AS_NODE=1, which breaks electron-builder's Electron. */
function cleanEnv(/** @type {Record<string, string>} */ extra = {}) {
  /** @type {Record<string, string|undefined>} */
  const env = { ...process.env, ...extra };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE', 'NODE_OPTIONS']) if (!(key in extra)) delete env[key];
  return env;
}

/** Runs a command line to completion with its output shown, prefixed. @returns {Promise<string>} its stdout */
function run(/** @type {string} */ command, { cwd = process.cwd(), env = cleanEnv() } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [], { cwd, env, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const show = (/** @type {Buffer} */ chunk) => { for (const line of String(chunk).split(/\r?\n/)) if (line.trim()) console.log(`${p} ${line}`); };
    child.stdout.on('data', (c) => { out += c; show(c); });
    child.stderr.on('data', show);
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`${command.split(' ').slice(0, 2).join(' ')} exited ${code}`))));
  });
}

/**
 * The production modules (package.json's dependencies and theirs) that the packed app.asar lacks
 * (npm run update checks the same; 2026-12-06 a pack held 22 of 98).
 * @param {string} asarFile @param {string} src
 */
export async function missingPackedModules(asarFile, src) {
  const asar = createRequire(path.join(src, 'package.json'))('@electron/asar');
  const listed = new Set(asar.listPackage(asarFile, { isPack: false }).map((/** @type {string} */ f) => f.replace(/\\/g, '/')));
  const read = (/** @type {string} */ name) => { try { return JSON.parse(fs.readFileSync(path.join(src, 'node_modules', name, 'package.json'), 'utf8')); } catch { return null; } };
  const seen = new Set();
  const queue = Object.keys(JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8')).dependencies ?? {});
  const missing = [];
  while (queue.length) {
    const name = /** @type {string} */ (queue.shift());
    if (seen.has(name)) continue;
    seen.add(name);
    const pkg = read(name);
    if (!pkg) continue;
    if (!listed.has(`/node_modules/${name}/package.json`)) missing.push(name);
    queue.push(...Object.keys(pkg.dependencies ?? {}));
  }
  return missing;
}

/** The pinned Node's folder in the cache, fetched and checked once. @param {string} cache @returns {Promise<string>} */
async function buildNode(cache) {
  const name = `node-v${BUILD_NODE_VERSION}-win-x64`;
  // Already running it (the hub building for itself): nothing to fetch.
  if (process.versions.node === BUILD_NODE_VERSION) return path.dirname(process.execPath);
  const dir = path.join(cache, 'node', name);
  if (fs.existsSync(path.join(dir, 'node.exe'))) return dir;
  console.log(`${p} fetching Node ${BUILD_NODE_VERSION} (once, into ${path.dirname(dir)})`);
  const res = await fetch(`https://nodejs.org/dist/v${BUILD_NODE_VERSION}/${name}.zip`, { signal: AbortSignal.timeout(NODE_FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Node ${BUILD_NODE_VERSION}: HTTP ${res.status}`);
  const zip = Buffer.from(await res.arrayBuffer());
  const got = createHash('sha256').update(zip).digest('hex');
  if (got !== BUILD_NODE_SHA256) throw new Error(`Node ${BUILD_NODE_VERSION}'s zip does not match its pinned sha256; not used`);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const file = path.join(path.dirname(dir), `${name}.zip`);
  fs.writeFileSync(file, zip);
  execFileSync(TAR, ['-xf', file, '-C', path.dirname(dir)], { windowsHide: true });
  fs.rmSync(file, { force: true });
  if (!fs.existsSync(path.join(dir, 'node.exe'))) throw new Error(`the Node zip held no ${name}\\node.exe`);
  return dir;
}

/** Moves incoming/ (this commit) into src/, keeping src/node_modules; .release/ (the hub's extras) goes beside src/. */
function takeIncoming(/** @type {string} */ cache) {
  const incoming = path.join(cache, 'incoming');
  const src = path.join(cache, 'src');
  const extras = path.join(cache, '.release');
  fs.mkdirSync(src, { recursive: true });
  for (const name of fs.readdirSync(src)) if (name !== 'node_modules') fs.rmSync(path.join(src, name), { recursive: true, force: true });
  fs.rmSync(extras, { recursive: true, force: true });
  for (const name of fs.readdirSync(incoming)) {
    if (name === 'node_modules') continue;
    fs.renameSync(path.join(incoming, name), name === '.release' ? extras : path.join(src, name));
  }
  // incoming/ itself stays (empty): the shell that started this build stands in it; the next build's command replaces it.
  return { src, extras };
}

async function build(/** @type {string} */ V, /** @type {string} */ sha, /** @type {string} */ cache) {
  const t0 = Date.now();
  process.chdir(cache);
  const { src, extras } = takeIncoming(cache);
  const nodeDir = await buildNode(cache);
  // The pinned Node and its npm first on PATH for everything below (npm ci, npx, electron-builder).
  const env = cleanEnv({ PATH: `${nodeDir}${path.delimiter}${process.env.PATH ?? process.env.Path ?? ''}` });
  delete env.Path;
  const lockHash = String(await sha256File(path.join(src, 'package-lock.json')));
  const lockFile = path.join(cache, 'lock.sha256');
  if (!fs.existsSync(path.join(src, 'node_modules')) || (fs.existsSync(lockFile) ? fs.readFileSync(lockFile, 'utf8') : '') !== lockHash) {
    console.log(`${p} npm ci (package-lock.json changed)`);
    fs.rmSync(lockFile, { force: true });
    await run('npm ci --no-audit --no-fund --loglevel=error', { cwd: src, env });
    fs.writeFileSync(lockFile, lockHash);
  }
  const electron = path.join(src, 'node_modules', 'electron');
  const want = JSON.parse(fs.readFileSync(path.join(electron, 'package.json'), 'utf8')).version;
  const have = (() => { try { return fs.readFileSync(path.join(electron, 'dist', 'version'), 'utf8').trim(); } catch { return null; } })();
  if (have !== want || !fs.existsSync(path.join(electron, 'dist', 'electron.exe'))) {
    console.log(`${p} fetching Electron ${want}`);
    await run('npx install-electron', { cwd: src, env })
      .catch(() => run('npx install-electron', { cwd: src, env: { ...env, ELECTRON_MIRROR: 'https://npmmirror.com/mirrors/electron/' } }));
  }
  // Rojo comes with the app, so a hub installed from a release needs none of its own: the hub's own rojo.exe when it
  // sent one (bin/rojo/rojo.exe in the stream), else stock Rojo, pinned (scripts/fetch-rojo.mjs).
  const ownRojo = path.join(src, 'bin', 'rojo', 'rojo.exe');
  if (fs.existsSync(ownRojo)) {
    const said = spawnSync(ownRojo, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: SMOKE_TIMEOUT_MS });
    const version = `${said.stdout ?? ''}`.trim().replace(/^rojo\s+/i, '') || 'version unknown';
    console.log(`${p} [rojo] hub's rojo.exe ${version} sha256 ${String(await sha256File(ownRojo)).slice(0, 12)}`);
  } else {
    const { fetchRojo } = await import(pathToFileURL(path.join(src, 'scripts', 'fetch-rojo.mjs')).href);
    await fetchRojo({ platform: 'windows-x86_64', out: path.join(src, 'bin', 'rojo'), cache: path.join(cache, 'rojo'), log: (/** @type {string} */ l) => console.log(`${p} ${l}`) });
  }
  // Lune comes with the app too (publish_place merges with it on the hub), pinned (scripts/fetch-lune.mjs).
  const { fetchLune } = await import(pathToFileURL(path.join(src, 'scripts', 'fetch-lune.mjs')).href);
  await fetchLune({ platform: 'windows-x86_64', out: path.join(src, 'bin', 'lune'), cache: path.join(cache, 'lune'), log: (/** @type {string} */ l) => console.log(`${p} ${l}`) });
  const flags = [`-c.extraMetadata.version=${V}`, `-c.extraMetadata.buildCommit=${sha}`, '-c.extraMetadata.buildDirty=false', '-c.electronDist=node_modules/electron/dist'];
  await run(`npx electron-builder --win dir --x64 --publish never ${flags.map((f) => `"${f}"`).join(' ')}`, { cwd: src, env });
  const unpacked = path.join(src, 'dist', 'win-unpacked');
  const asarFile = path.join(unpacked, 'resources', 'app.asar');
  const missing = await missingPackedModules(asarFile, src);
  if (missing.length) throw new Error(`the packed app lacks ${missing.length} module(s): ${missing.slice(0, 12).join(', ')}`);
  // The same check npm run update makes: its gateway must start from the packed app.asar (observe mode, spare ports),
  // with the hub's rules.json when it sent one (a settings migration that throws on the live values is caught here).
  const rules = path.join(extras, 'rules.json');
  const smoke = spawnSync(path.join(unpacked, EXE_NAME), [path.join(src, 'scripts', 'smoke-start.mjs'), asarFile, ...(fs.existsSync(rules) ? [rules] : [])], {
    cwd: src, encoding: 'utf8', windowsHide: true, timeout: SMOKE_TIMEOUT_MS, env: cleanEnv({ ELECTRON_RUN_AS_NODE: '1' }),
  });
  const line = `${smoke.stdout ?? ''}`.split(/\r?\n/).find((l) => l.startsWith('SMOKE ')) ?? `no answer (exit ${smoke.status})`;
  if (!line.startsWith(`SMOKE OK ${V}`)) throw new Error(`the packed app did not start: ${line}`);
  console.log(`${p} ${line}`);
  const out = path.join(cache, 'out');
  fs.mkdirSync(out, { recursive: true });
  for (const old of fs.readdirSync(out)) if (old.endsWith(`-${PLATFORM}.zip`)) fs.rmSync(path.join(out, old), { force: true });
  const zip = path.join(out, zipName(V));
  execFileSync(TAR, ['-a', '-c', '-f', zip, '-C', unpacked, ...fs.readdirSync(unpacked)], { windowsHide: true });
  console.log(`${p} ${path.basename(zip)} ${Math.round(fs.statSync(zip).size / 1e6)} MB in ${Math.round((Date.now() - t0) / 1000)} s on ${os.hostname()}`);
  console.log(`RELEASE_SHA256:${await sha256File(zip)}`);
  console.log(`RELEASE_ZIP:${zip}`);
}

/** Build (or --cat a built zip), from the copy of this file in <cache>/incoming or <cache>/src. */
async function main() {
  const argv = process.argv.slice(2);
  const here = path.dirname(fileURLToPath(import.meta.url));
  if (argv[0] === '--cat') {
    // The cache is two folders above src/scripts/ (the copy that built it).
    const zip = path.join(here, '..', '..', 'out', zipName(argv[1]));
    fs.createReadStream(zip).on('error', (e) => { console.error(`${p} ${e.message}`); process.exit(1); }).pipe(process.stdout);
    return;
  }
  const [V, sha] = argv;
  if (!V || !sha) throw new Error('usage: node scripts/release-build-win.mjs <version> <commit>');
  // Started from <cache>/incoming/scripts/: the cache is two folders up.
  const cache = path.resolve(here, '..', '..');
  try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) { console.log(`${p} could not lower the build's CPU priority (${/** @type {Error} */ (e).message})`); }
  await build(V, sha, cache);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`${p} ${e instanceof Error ? e.message : e}`); process.exit(1); });
}
