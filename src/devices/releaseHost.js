// @ts-check
// Release builds on this machine for the hub's `npm run release`, the app's end of the device link (docs/DEVICES.md,
// "Release builds through the app"): what the hub did over SSH (stream `git archive` in, run the build script, stream
// the zip back), done here as data-only methods. The hub's side is machines/releaseBuild.js. The hub never names a
// command: it sends the pinned source, a version and a commit; this app decides what runs.
//
//   release.put {upload, index, data}   one piece (base64) of the source tar (git archive of the commit, plus on Windows
//                                       bin/rojo/rojo.exe and .release/rules.json), written to <cache>/source.tar
//   release.build {upload, size, sha256, version, commit, platform}
//                                       the tar checked against its size and sha256, unpacked, and the build started:
//                                       {job}. On a Mac `sh scripts/release-build-mac.sh <version> <commit> <cache>` in
//                                       <cache>/src (its node_modules kept); on Windows `release-build-win.mjs <version>
//                                       <commit>` from <cache>/incoming, run by this app's own runtime
//                                       (ELECTRON_RUN_AS_NODE). One build at a time (DEVICES_RELEASE_BUSY_TEXT).
//   release.status {job, from}          {state: running|done|failed, lines (the log from line `from`), next, more, error,
//                                       size, sha256}; on done the zip's size and sha256, checked here against what the
//                                       script printed
//   release.read {job, offset}          {data}: the zip from offset, at most DEVICES_LINK_CHUNK_BYTES
// <cache> is ~/Library/Caches/rag-release on a Mac and %LOCALAPPDATA%\rag-release on Windows, as the SSH builds used
// (DEVICES_RELEASE_CACHE_FOLDER). The build's output is in <data>/logs/release/build.log (DEVICES_RELEASE_LOGS_FOLDER);
// desktop.log says each start, end and failure. Every process starts hidden (windowsHide), with nothing to type into.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { killProcessTree } from '../core/processes.js';
import { fill } from '../core/text.js';
import {
  DEVICES_LINK_CHUNK_BYTES, DEVICES_RELEASE_BUSY_TEXT, DEVICES_RELEASE_CACHE_FOLDER, DEVICES_RELEASE_COMMIT_PATTERN, DEVICES_RELEASE_LOGS_FOLDER,
  DEVICES_RELEASE_VERSION_PATTERN,
} from '../constants/devices.js';

const ID_BYTES = 8; // not-a-rule: width of a job id
const QUOTE_CHARS = 64; // not-a-rule: how much of a bad value an error quotes
const SHORT_SHA = 7; // not-a-rule: a commit's short form in a log line
/** The platform each release asset is built on (release-lib.mjs PLATFORMS). */
const BUILDS_ON = Object.freeze({ 'darwin-arm64': 'darwin', 'win32-x64': 'win32' });

/**
 * One build to run: a program, its arguments, folder and environment (never a shell).
 * @typedef {{command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv}} BuildPlan
 * @typedef {{kill: () => *}} BuildChild  kill: ends the build with everything it started; resolves once that is done
 * @typedef {(plan: BuildPlan, onLine: (line: string) => void, onChild: (child: BuildChild) => void) => Promise<void>} BuildRunner
 *   resolves when the build exits 0, rejects with why otherwise; each output line (stdout and stderr) to onLine
 * @typedef {(tarFile: string, intoDir: string) => Promise<void>} Unpack
 */

/**
 * This machine's release cache: ~/Library/Caches/rag-release on a Mac, %LOCALAPPDATA%\rag-release on Windows.
 * @param {{platform?: string, env?: NodeJS.ProcessEnv, home?: string}} [o]
 */
export function releaseCacheDir({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  if (platform === 'darwin') return path.join(home, 'Library', 'Caches', DEVICES_RELEASE_CACHE_FOLDER);
  return path.join(env.LOCALAPPDATA || os.tmpdir(), DEVICES_RELEASE_CACHE_FOLDER);
}

/** The environment a build gets: this app's, less what would turn Electron into Node for electron-builder. */
function cleanEnv() {
  const env = { ...process.env };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE', 'NODE_OPTIONS']) delete env[key];
  return env;
}

/**
 * The real runner (a BuildRunner): the program hidden, its output line by line.
 * @param {BuildPlan} plan @param {(line: string) => void} onLine @param {(child: BuildChild) => void} onChild
 * @param {{platform?: string, start?: typeof spawn, killTree?: (pid: number) => Promise<void>}} [o] tests pass fakes
 * @returns {Promise<void>}
 */
export function runBuild(plan, onLine, onChild, { platform = process.platform, start = spawn, killTree = killProcessTree } = {}) {
  return new Promise((resolve, reject) => {
    // Off Windows the build leads its own process group, so ending it ends npm and electron-builder under the script too.
    const child = start(plan.command, plan.args, { cwd: plan.cwd, env: plan.env, windowsHide: true, detached: platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    onChild({ kill: () => (child.pid ? killTree(child.pid) : undefined) });
    for (const stream of [child.stdout, child.stderr]) {
      let rest = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        const parts = (rest + chunk).split(/\r?\n/);
        rest = parts.pop() ?? '';
        for (const line of parts) if (line.trim()) onLine(line);
      });
      stream.on('end', () => { if (rest.trim()) onLine(rest); rest = ''; });
    }
    child.on('error', reject);
    child.on('close', (code, signal) => (code === 0 ? resolve() : reject(new Error(`the build exited ${code ?? signal}`))));
  });
}

/** @type {Unpack} the OS's own tar (bsdtar on both): it refuses entries that climb out of the folder */
export function unpackTar(tarFile, intoDir) {
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar';
  return new Promise((resolve, reject) => {
    execFile(tar, ['-xf', tarFile, '-C', intoDir], { windowsHide: true }, (e, _stdout, stderr) => (e ? reject(new Error(`could not unpack the source: ${String(stderr || e.message).trim()}`)) : resolve()));
  });
}

/** sha256 of a file, read in a stream. @param {string} file @returns {Promise<string>} */
export const sha256OfFile = (file) => new Promise((resolve, reject) => {
  const hash = crypto.createHash('sha256');
  fs.createReadStream(file).on('error', reject).on('data', (c) => hash.update(c)).on('end', () => resolve(hash.digest('hex')));
});

/** Whether `child` is inside `parent` (resolved; on Windows without regard to case). @param {string} child @param {string} parent */
const inside = (child, parent) => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/**
 * @param {{
 *   dataDir: string, cacheDir?: string, platform?: string, execPath?: string, run?: BuildRunner, unpack?: Unpack,
 *   chunkBytes?: number, log?: (line: string) => void,
 * }} o
 *   dataDir: the app's data folder (its logs/release); cacheDir: default releaseCacheDir(); execPath: this app's runtime, for
 *   the Windows script (default process.execPath with ELECTRON_RUN_AS_NODE); run, unpack: tests pass fakes (no npm,
 *   electron-builder or tar); chunkBytes: tests pass smaller pieces
 */
export function createReleaseHost({ dataDir, cacheDir = releaseCacheDir(), platform = process.platform, execPath = process.execPath, run = runBuild, unpack = unpackTar, chunkBytes = DEVICES_LINK_CHUNK_BYTES, log = () => {} }) {
  const logDir = path.join(dataDir, ...DEVICES_RELEASE_LOGS_FOLDER);
  const logFile = path.join(logDir, 'build.log');
  const sourceTar = path.join(cacheDir, 'source.tar');
  /** @type {{id: string, next: number}|null} the source tar arriving */
  let upload = null;
  /**
   * @type {{id: string, version: string, commit: string, state: 'running'|'done'|'failed', lines: string[], error: string|null,
   *   zip: string|null, size: number, sha256: string|null, child: BuildChild|null}|null} the latest build (one at a time)
   */
  let job = null;
  let closing = false; // the app quits: no build starts from here on
  const refuseWhileClosing = () => { if (closing) throw new Error('the app is quitting'); };

  /** @param {*} v @param {string} what */
  const int = (v, what) => { const n = Number(v); if (!Number.isSafeInteger(n) || n < 0) throw new Error(`not ${what}: ${String(v).slice(0, QUOTE_CHARS)}`); return n; };
  /** @param {*} v */
  const idOf = (v) => { const s = String(v ?? ''); if (!/^[\da-f]+$/.test(s) || s.length > QUOTE_CHARS) throw new Error(`not an upload id: ${s.slice(0, QUOTE_CHARS)}`); return s; };
  const refuseWhileBusy = () => { if (job?.state === 'running') throw new Error(fill(DEVICES_RELEASE_BUSY_TEXT, { version: job.version })); };
  /** The build the hub names (only the latest is kept). @param {*} id */
  const jobOf = (id) => {
    if (!job || String(id ?? '') !== job.id) throw new Error('no such release build on this machine (the app may have restarted since it started)');
    return job;
  };

  /** What runs for this platform, from the unpacked source. @param {string} version @param {string} commit @returns {Promise<BuildPlan>} */
  async function prepare(version, commit) {
    if (platform === 'darwin') {
      // As the SSH build did: src/ emptied but its node_modules, the commit unpacked into it, the script run from there.
      const src = path.join(cacheDir, 'src');
      fs.mkdirSync(src, { recursive: true });
      for (const name of fs.readdirSync(src)) if (name !== 'node_modules') fs.rmSync(path.join(src, name), { recursive: true, force: true });
      await unpack(sourceTar, src);
      return { command: '/bin/sh', args: ['scripts/release-build-mac.sh', version, commit, cacheDir], cwd: src, env: cleanEnv() };
    }
    // Windows: incoming/ afresh; the script moves it into src/ (keeping src/node_modules) and builds with its pinned Node.
    const incoming = path.join(cacheDir, 'incoming');
    fs.rmSync(incoming, { recursive: true, force: true });
    fs.mkdirSync(incoming, { recursive: true });
    await unpack(sourceTar, incoming);
    return { command: execPath, args: [path.join(incoming, 'scripts', 'release-build-win.mjs'), version, commit], cwd: incoming, env: { ...cleanEnv(), ELECTRON_RUN_AS_NODE: '1' } };
  }

  /** Runs one build to its end; never throws (the job says how it went). @param {NonNullable<typeof job>} j */
  async function runJob(j) {
    const line = (/** @type {string} */ l) => {
      j.lines.push(l);
      try { fs.appendFileSync(logFile, `${l}\n`); } catch { /* the hub has the line */ }
    };
    try {
      fs.mkdirSync(logDir, { recursive: true });
      try { fs.renameSync(logFile, `${logFile}.1`); } catch { /* the first build */ }
      log(`release build ${j.version} (${j.commit.slice(0, SHORT_SHA)}) started in ${cacheDir}; its output in ${logFile}`);
      const plan = await prepare(j.version, j.commit);
      refuseWhileClosing();
      await run(plan, line, (child) => { j.child = child; });
      const text = j.lines.join('\n');
      const zip = /RELEASE_ZIP:(.+)/.exec(text)?.[1]?.trim();
      const printed = /RELEASE_SHA256:([0-9a-f]+)/.exec(text)?.[1];
      if (!zip || !printed) throw new Error('the build printed no zip');
      if (!inside(zip, cacheDir)) throw new Error(`the build's zip ${zip} is not in ${cacheDir}`);
      const sha256 = await sha256OfFile(zip);
      if (sha256 !== printed) throw new Error(`the zip's SHA-256 is ${sha256}, not the ${printed} the build printed`);
      Object.assign(j, { state: 'done', zip, size: fs.statSync(zip).size, sha256 });
      log(`release build ${j.version} done: ${path.basename(zip)}, ${j.size} bytes, SHA-256 ${sha256}`);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      Object.assign(j, { state: 'failed', error: why });
      line(`release build failed: ${why}`);
      log(`release build ${j.version} failed: ${why} (its output in ${logFile})`);
    } finally {
      j.child = null;
      fs.rmSync(sourceTar, { force: true });
    }
  }

  /** @type {Record<string, (p: *) => Promise<*>|*>} */
  const methods = {
    'release.put': (p) => {
      refuseWhileBusy();
      const id = idOf(p.upload);
      const index = int(p.index, 'a piece number');
      if (index === 0) {
        fs.mkdirSync(cacheDir, { recursive: true });
        fs.writeFileSync(sourceTar, '');
        upload = { id, next: 0 };
      }
      // A piece out of order means the hub's upload went wrong: drop what came, it won't be finished.
      if (!upload || upload.id !== id || upload.next !== index) { upload = null; fs.rmSync(sourceTar, { force: true }); throw new Error(`source piece ${index} came out of order`); }
      fs.appendFileSync(sourceTar, Buffer.from(String(p.data ?? ''), 'base64'));
      upload.next += 1;
      return {};
    },
    'release.build': async (p) => {
      const version = String(p.version ?? '');
      const commit = String(p.commit ?? '');
      if (!new RegExp(DEVICES_RELEASE_VERSION_PATTERN).test(version)) throw new Error(`not a release version: ${JSON.stringify(version.slice(0, QUOTE_CHARS))}`);
      if (!new RegExp(DEVICES_RELEASE_COMMIT_PATTERN).test(commit)) throw new Error(`not a commit: ${JSON.stringify(commit.slice(0, QUOTE_CHARS))}`);
      const wanted = String(p.platform ?? '');
      const on = /** @type {Record<string, string>} */ (BUILDS_ON)[wanted];
      if (!on) throw new Error(`not a release platform: ${JSON.stringify(wanted.slice(0, QUOTE_CHARS))}`);
      if (on !== platform) throw new Error(`this machine (${platform}) does not build ${wanted}`);
      refuseWhileBusy();
      const id = idOf(p.upload);
      if (!upload || upload.id !== id || !fs.existsSync(sourceTar)) throw new Error('no such source upload on this machine; send the source again');
      upload = null;
      const size = fs.statSync(sourceTar).size;
      const sha256 = await sha256OfFile(sourceTar);
      if (size !== int(p.size, 'a size') || sha256 !== String(p.sha256 ?? '')) {
        fs.rmSync(sourceTar, { force: true });
        throw new Error(`the source arrived with ${size} bytes and SHA-256 ${sha256}, not ${p.size} and ${p.sha256}: not built`);
      }
      refuseWhileClosing();
      refuseWhileBusy(); // a build that started while this one hashed
      /** @type {NonNullable<typeof job>} */
      const j = { id: crypto.randomBytes(ID_BYTES).toString('hex'), version, commit, state: 'running', lines: [], error: null, zip: null, size: 0, sha256: null, child: null };
      job = j;
      void runJob(j);
      return { job: j.id };
    },
    'release.status': (p) => {
      const j = jobOf(p.job);
      const from = Math.min(int(p.from ?? 0, 'a line number'), j.lines.length);
      // A page of lines under one piece's size, so the answer always fits a message; `more` says to ask again.
      const lines = [];
      let bytes = 0;
      for (let i = from; i < j.lines.length; i++) {
        bytes += Buffer.byteLength(j.lines[i]);
        if (lines.length && bytes > chunkBytes) break;
        lines.push(j.lines[i]);
      }
      const next = from + lines.length;
      return {
        state: j.state, lines, next, more: next < j.lines.length,
        ...(j.state === 'failed' ? { error: j.error } : {}),
        ...(j.state === 'done' ? { size: j.size, sha256: j.sha256, name: path.basename(String(j.zip)) } : {}),
      };
    },
    'release.read': (p) => {
      const j = jobOf(p.job);
      if (j.state !== 'done' || !j.zip) throw new Error(`the release build is ${j.state}, with no zip to read`);
      const offset = int(p.offset, 'an offset');
      if (offset > j.size) throw new Error(`offset ${offset} is past the zip's ${j.size} bytes`);
      const length = Math.min(chunkBytes, j.size - offset);
      const buf = Buffer.alloc(length);
      const fd = fs.openSync(j.zip, 'r');
      try { fs.readSync(fd, buf, 0, length, offset); } finally { fs.closeSync(fd); }
      return { data: buf.toString('base64') };
    },
  };

  return {
    methods, logDir, cacheDir,
    /** The app quits: a build still running is stopped with everything it started, and one still unpacking its source never starts. */
    async close() {
      closing = true;
      if (job?.state !== 'running') return;
      log(`release build ${job.version} stopped: the app is quitting`);
      await job.child?.kill();
    },
  };
}

/** @typedef {ReturnType<typeof createReleaseHost>} ReleaseHost */
