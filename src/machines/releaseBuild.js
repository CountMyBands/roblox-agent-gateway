// @ts-check
// Release builds on a machine reached through its app (transport 'device'), the hub's end (docs/DEVICES.md, "Release
// builds through the app"); the app's end is devices/releaseHost.js. `npm run release` (scripts/release.mjs) is a
// separate process and the device link lives in the hub's own, so it hands the hub a request file and starts the hub's
// exe with `--release-build <file>` (app/shell.js), as npm run update does with its flags. The hub:
//   1. reads the request from <data>/release-builds/ only (DEVICES_RELEASE_REQUESTS_FOLDER), and deletes it;
//   2. checks it (readReleaseRequest): a version and a commit, a platform, the source tar and the zip to write inside the
//      release work folder (%LOCALAPPDATA%\rag-release, as npm run release's), the result inside the requests folder, the
//      machine reached through its app and that app offering every DEVICES_RELEASE_METHODS;
//   3. runs the build over the link (buildOverLink): the tar in pieces (release.put), release.build, release.status every
//      DEVICES_RELEASE_STATUS_POLL_MS with each new log line appended to <result>.log, the zip in pieces (release.read)
//      into the zip file, its sha256 checked against the app's;
//   4. writes <result> (.json): {ok, sha256, size, error, unreachable}. unreachable: the app was not connected, as an SSH
//      Mac that does not answer (npm run release ships Windows without it).
// Nothing here reads a token or opens a port: the request is a file only the hub's user can write.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEVICES_LINK_CHUNK_BYTES, DEVICES_RELEASE_CACHE_FOLDER, DEVICES_RELEASE_COMMIT_PATTERN, DEVICES_RELEASE_METHODS, DEVICES_RELEASE_REQUESTS_FOLDER,
  DEVICES_RELEASE_STATUS_POLL_MS, DEVICES_RELEASE_VERSION_PATTERN,
} from '../constants/devices.js';

const ID_BYTES = 8; // not-a-rule: width of an upload id
const MB = 1024 * 1024; // not-a-rule: bytes per MB
/** The platforms a release carries (scripts/release-lib.mjs PLATFORMS) and the OS each builds on. */
const PLATFORM_OS = Object.freeze({ 'win32-x64': 'windows', 'darwin-arm64': 'mac' });

/** npm run release's work folder on the hub (its tars and zips): %LOCALAPPDATA%\rag-release. @param {NodeJS.ProcessEnv} [env] */
export const releaseWorkFolder = (env = process.env) => path.join(env.LOCALAPPDATA || os.tmpdir(), DEVICES_RELEASE_CACHE_FOLDER);

/** The folder in the hub's data folder that holds build requests, logs and results. @param {string} dataDir */
export const releaseRequestsFolder = (dataDir) => path.join(dataDir, DEVICES_RELEASE_REQUESTS_FOLDER);

/** The build log next to a result file: <name>.log for <name>.json. @param {string} resultFile */
export const releaseLogFile = (resultFile) => resultFile.replace(/\.json$/i, '.log');

/** Whether `child` is inside `parent` (resolved; on Windows without regard to case). @param {string} child @param {string} parent */
const inside = (child, parent) => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/** A request that is refused; result: where to say so, when that path was itself fine. */
export class ReleaseRequestRefused extends Error {
  /** @param {string} message @param {string|null} [result] */
  constructor(message, result = null) { super(message); this.name = 'ReleaseRequestRefused'; this.result = result; }
}

/**
 * @typedef {{version: string, sha: string, platform: 'win32-x64'|'darwin-arm64', machine: string, tar: string, zip: string, result: string, log: string}} ReleaseRequest
 */

/**
 * Reads and checks a build request (it is deleted once read). Throws ReleaseRequestRefused with why; its result is set when the
 * result path was fine, so the refusal can be written there.
 * @param {{file: string, dataDir: string, workDir?: string}} o  workDir: default releaseWorkFolder()
 * @returns {ReleaseRequest}
 */
export function readReleaseRequest({ file, dataDir, workDir = releaseWorkFolder() }) {
  const folder = releaseRequestsFolder(dataDir);
  const at = path.resolve(String(file ?? ''));
  if (!inside(at, folder) || !/\.json$/i.test(at)) throw new ReleaseRequestRefused(`a release build request must be a .json file in ${folder}, not ${at}`);
  /** @type {*} */
  let r = null;
  try { r = JSON.parse(fs.readFileSync(at, 'utf8')); } catch (e) { throw new ReleaseRequestRefused(`could not read the release build request ${at}: ${/** @type {Error} */ (e).message}`); } finally {
    try { fs.rmSync(at, { force: true }); } catch { /* left; the next run's folder sweep removes it */ }
  }
  const result = typeof r?.result === 'string' && inside(r.result, folder) && /\.json$/i.test(r.result) ? path.resolve(r.result) : null;
  if (!result) throw new ReleaseRequestRefused(`the request's result file must be a .json file in ${folder}`);
  const refuse = (/** @type {string} */ why) => new ReleaseRequestRefused(why, result);
  const version = String(r.version ?? '');
  const sha = String(r.sha ?? '');
  if (!new RegExp(DEVICES_RELEASE_VERSION_PATTERN).test(version)) throw refuse(`not a release version: ${JSON.stringify(version)}`);
  if (!new RegExp(DEVICES_RELEASE_COMMIT_PATTERN).test(sha)) throw refuse(`not a commit: ${JSON.stringify(sha)}`);
  if (!Object.hasOwn(PLATFORM_OS, r.platform)) throw refuse(`not a release platform: ${JSON.stringify(r.platform)}`);
  if (typeof r.machine !== 'string' || !/^\w[\w-]*$/.test(r.machine)) throw refuse(`not a machine id: ${JSON.stringify(r.machine)}`);
  for (const key of ['tar', 'zip']) {
    if (typeof r[key] !== 'string' || !inside(r[key], workDir)) throw refuse(`the request's ${key} must be in the release work folder ${workDir}, not ${JSON.stringify(r[key])}`);
  }
  const tar = path.resolve(r.tar);
  const zip = path.resolve(r.zip);
  if (!fs.existsSync(tar) || !fs.statSync(tar).isFile()) throw refuse(`the source tar ${tar} is not there`);
  if (!fs.existsSync(path.dirname(zip))) throw refuse(`the zip's folder ${path.dirname(zip)} is not there`);
  return { version, sha, platform: r.platform, machine: r.machine, tar, zip, result, log: releaseLogFile(result) };
}

/**
 * @typedef {{
 *   call: (machine: string, method: string, params?: *) => Promise<*>,
 *   offers: (machine: string, method: string) => {ok: boolean, connected: boolean, problem: string},
 * }} Link  the hub's device link (deviceLink.js)
 */

/**
 * Whether a machine can build a release through its app: reached through it (transport 'device'), its OS the platform's,
 * connected, offering every DEVICES_RELEASE_METHODS. Throws with why; unreachable when its app is not connected.
 * @param {{machine: string, config: *, platform: string, devices: Link}} o  config: its machines.json line
 */
export function checkReleaseMachine({ machine, config, platform, devices }) {
  if (!config) throw new Error(`no machine '${machine}' on this hub`);
  if (config.transport?.kind !== 'device') throw new Error(`'${machine}' is not reached through its app (it is ${config.transport?.kind ?? 'unknown'}), so it does not build over the device link`);
  const os = /** @type {Record<string, string>} */ (PLATFORM_OS)[platform];
  if (config.os && config.os !== os) throw new Error(`'${machine}' is a ${config.os === 'mac' ? 'Mac' : 'Windows PC'}; it does not build ${platform}`);
  for (const method of DEVICES_RELEASE_METHODS) {
    const has = devices.offers(machine, method);
    if (!has.connected) throw Object.assign(new Error(`the app on '${machine}' is not connected to the hub`), { unreachable: true });
    if (!has.ok) throw new Error(has.problem);
  }
}

/**
 * A whole release build on a machine through its app: the source in, the build, the zip out into `zip`, its sha256 checked.
 * Each log line (the build's, and a few of the hub's) goes to onLine. Throws with why; unreachable when the app dropped.
 * @param {{devices: Link, machine: string, platform: string, version: string, sha: string, tar: string, zip: string,
 *   onLine?: (line: string) => void, chunkBytes?: number, pollMs?: number, sleep?: (ms: number) => Promise<void>}} o
 *   chunkBytes, pollMs, sleep: tests pass smaller pieces and a quick poll
 * @returns {Promise<{sha256: string, size: number}>}
 */
export async function buildOverLink({ devices, machine, platform, version, sha, tar, zip, onLine = () => {}, chunkBytes = DEVICES_LINK_CHUNK_BYTES, pollMs = DEVICES_RELEASE_STATUS_POLL_MS, sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }) }) {
  const call = (/** @type {string} */ method, /** @type {*} */ params) => devices.call(machine, method, params).catch((e) => {
    throw e?.name === 'NotConnected' ? Object.assign(new Error(`the app on '${machine}' is not connected to the hub (${e.message})`), { unreachable: true }) : e;
  });
  // The source: the tar in pieces, hashed on the way.
  const size = fs.statSync(tar).size;
  const upload = crypto.randomBytes(ID_BYTES).toString('hex');
  const hash = crypto.createHash('sha256');
  onLine(`[hub] sending the source (${(size / MB).toFixed(1)} MB) to '${machine}' over its app link`);
  const fd = fs.openSync(tar, 'r');
  try {
    const pieces = Math.max(1, Math.ceil(size / chunkBytes));
    for (let i = 0; i < pieces; i++) {
      const buf = Buffer.alloc(Math.min(chunkBytes, size - i * chunkBytes));
      fs.readSync(fd, buf, 0, buf.length, i * chunkBytes);
      hash.update(buf);
      await call('release.put', { upload, index: i, data: buf.toString('base64') });
    }
  } finally { fs.closeSync(fd); }
  const { job } = await call('release.build', { upload, size, sha256: hash.digest('hex'), version, commit: sha, platform });
  onLine(`[hub] '${machine}' is building ${version} (${platform})`);
  // The build: its new lines, until it ends.
  /** @type {*} */
  let status;
  let from = 0;
  for (;;) {
    status = await call('release.status', { job, from });
    for (const line of Array.isArray(status.lines) ? status.lines : []) onLine(String(line));
    from = Number(status.next) || from;
    if (status.more) continue;
    if (status.state === 'failed') throw new Error(`the build on '${machine}' failed: ${status.error ?? 'no reason given'}`);
    if (status.state === 'done') break;
    await sleep(pollMs);
  }
  // The zip: in pieces into the file, hashed on the way, then checked against the app's hash.
  const want = { size: Number(status.size), sha256: String(status.sha256 ?? '') };
  onLine(`[hub] copying ${status.name ?? 'the zip'} (${(want.size / MB).toFixed(1)} MB) from '${machine}'`);
  const got = crypto.createHash('sha256');
  const out = fs.openSync(zip, 'w');
  let offset = 0;
  try {
    while (offset < want.size) {
      const { data } = await call('release.read', { job, offset });
      const piece = Buffer.from(String(data ?? ''), 'base64');
      if (!piece.length) throw new Error(`the zip from '${machine}' ended at ${offset} of ${want.size} bytes`);
      fs.writeSync(out, piece);
      got.update(piece);
      offset += piece.length;
    }
  } finally { fs.closeSync(out); }
  const sha256 = got.digest('hex');
  if (offset !== want.size || sha256 !== want.sha256) throw new Error(`the zip from '${machine}' changed on the way here (SHA-256 differs)`);
  return { sha256, size: offset };
}

/**
 * The hub's whole answer to `--release-build <file>`: reads and checks the request, runs the build over the link, appends
 * its log next to the result and writes the result ({ok, sha256, size, error, unreachable}). Never throws.
 * @param {{file: string, dataDir: string, workDir?: string, devices: Link|null, unavailable?: string|null, machineConfig: (id: string) => *,
 *   log?: (line: string) => void, build?: typeof buildOverLink}} o
 *   devices: the hub's device link; null with `unavailable` saying why there is none (the app is not the hub, or was not
 *   running): the request is refused with that; machineConfig: a machine's machines.json line; log: the app's desktop.log;
 *   build: tests
 * @returns {Promise<{ok: boolean, sha256?: string, size?: number, error?: string, unreachable?: boolean}>}
 */
export async function serveReleaseRequest({ file, dataDir, workDir, devices, unavailable = null, machineConfig, log = () => {}, build = buildOverLink }) {
  /** @type {ReleaseRequest|null} */
  let r = null;
  /** @type {string|null} */
  let resultFile = null;
  /** @type {{ok: boolean, sha256?: string, size?: number, error?: string, unreachable?: boolean}} */
  let result;
  const append = (/** @type {string} */ line) => { if (r) { try { fs.appendFileSync(r.log, `${line}\n`); } catch { /* the result still says how it went */ } } };
  try {
    r = readReleaseRequest({ file, dataDir, ...(workDir ? { workDir } : {}) });
    resultFile = r.result;
    if (!devices) throw new Error(`the hub cannot build on '${r.machine}': ${unavailable ?? 'it has no device link'}`);
    log(`release build ${r.version} (${r.platform}) on '${r.machine}' over its app link: started (npm run release); its log in ${r.log}`);
    checkReleaseMachine({ machine: r.machine, config: machineConfig(r.machine), platform: r.platform, devices });
    const done = await build({ devices, machine: r.machine, platform: r.platform, version: r.version, sha: r.sha, tar: r.tar, zip: r.zip, onLine: append });
    result = { ok: true, sha256: done.sha256, size: done.size };
    log(`release build ${r.version} (${r.platform}) on '${r.machine}': done, ${done.size} bytes, SHA-256 ${done.sha256}`);
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    resultFile ??= e instanceof ReleaseRequestRefused ? e.result : null;
    result = { ok: false, error, ...(/** @type {*} */ (e)?.unreachable ? { unreachable: true } : {}) };
    append(`[hub] ${error}`);
    log(`release build${r ? ` ${r.version} (${r.platform}) on '${r.machine}'` : ''} failed: ${error}`);
  }
  if (resultFile) {
    // Written whole, then renamed, so npm run release never reads half a result.
    try {
      fs.writeFileSync(`${resultFile}.tmp`, JSON.stringify(result));
      fs.renameSync(`${resultFile}.tmp`, resultFile);
    } catch (e) { log(`could not write the release build's result ${resultFile}: ${/** @type {Error} */ (e).message}`); }
  }
  return result;
}
