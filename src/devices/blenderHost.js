// @ts-check
// Blender jobs on this machine for the hub's agents (run_blender): the end that runs them. A paired machine's app offers
// these methods on its device link (docs/DEVICES.md, "Blender jobs"); the hub runs its own jobs through the same object, in
// its own process. The hub's side is features/blender/jobs.js. Data only, as release builds (releaseHost.js): the hub sends
// files and says which of them is the script; this machine finds Blender and decides how it is started.
//
//   blender.find                         {versions, mcp, canInstall, install}: every Blender here, newest first; the version of
//                                        the MCP add-on in the newest (null: none); whether Install works here, and how one goes
//   blender.put {job, file, index, data} one piece (base64) of one of the job's files, into the job's folder
//   blender.start {job, files, script, blend, args, version, timeoutSeconds}
//                                        the files checked against their sizes and sha256, then Blender started in the job's
//                                        folder: --background (no window), factory settings, below normal priority
//   blender.status {job, offset}         {state: running|done|failed|stopped|unknown, log (base64, from offset), next, more,
//                                        and once ended: exitCode, error, outputs: [{name, size, sha256}]}
//   blender.read {job, file, offset}     {data}: one of its outputs from offset
//   blender.stop {job}                   ends Blender and all it started
//   blender.drop {job}                   deletes the job's folder
//   blender.install / blender.installStatus   the Install button (blenderInstall.js)
// Blender writes its log straight to a file beside the job's folder, so a chatty script costs this app nothing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { killProcessTree } from '../core/processes.js';
import { fill } from '../core/text.js';
import { sha256OfFile } from './releaseHost.js';
import { createBlenderInstaller, mcpIn } from './blenderInstall.js';
import { DEVICES_LINK_CHUNK_BYTES } from '../constants/devices.js';
import {
  BLENDER_FILES_MAX_COUNT, BLENDER_FILES_MAX_COUNT_TEXT, BLENDER_FILES_MAX_MB, BLENDER_FILES_MAX_MB_TEXT, BLENDER_LOG_MAX_MB, BLENDER_LOG_MAX_MB_TEXT,
  BLENDER_OUT_ENV, BLENDER_OUT_FOLDER, BLENDER_START_ARGS, BLENDER_VERSION_TIMEOUT_MS, BLENDER_WORK_FOLDER,
} from '../constants/blender.js';

const MB = 1024 * 1024; // not-a-rule: bytes per MB
const QUOTE_CHARS = 64; // not-a-rule: how much of a bad value an error quotes
const SECOND = 1000;
/** What no file name holds on some OS a job may run on: Windows' own characters, and control characters. */
const BAD_IN_NAME = /[<>:"|?*\\\p{Cc}]/u;

/**
 * @typedef {{version: string, file: string}} FoundBlender
 * @typedef {{pid?: number, on: (event: 'error'|'close', fn: (...args: any[]) => void) => *}} Child
 * @typedef {(command: string, args: string[], o: {cwd: string, env: NodeJS.ProcessEnv, log: number}) => Child} Start  log: the open log file its output goes to
 * @typedef {{name: string, size: number, sha256: string}} JobFile
 */

/** A relative path that stays inside its folder on every OS: plain names, no drive, no climbing out. Throws otherwise. @param {*} v @returns {string} */
export function safeRelative(v) {
  const s = String(v ?? '');
  if (!s || s.split('/').some((p) => !p || BAD_IN_NAME.test(p) || /[. ]$/.test(p))) throw new Error(`not a file name a job may use: ${JSON.stringify(s.slice(0, QUOTE_CHARS))}`);
  return s;
}

/** Newest version first, number by number. @param {string} a @param {string} b */
export const newerFirst = (a, b) => b.localeCompare(a, 'en', { numeric: true });

/**
 * Where Blender may be on this machine: its installer's folders and Steam's on Windows, Applications on a Mac, and the PATH.
 * @param {{platform?: string, env?: NodeJS.ProcessEnv, home?: string}} [o] @returns {string[]}
 */
export function blenderPlaces({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const at = platform === 'win32' ? path.win32 : path.posix;
  /** The entries of `folder` whose name says Blender, each with `rest` under it. @param {string} folder @param {string[]} rest */
  const inside = (folder, ...rest) => {
    try { return fs.readdirSync(folder).filter((n) => /^blender/i.test(n)).map((n) => at.join(folder, n, ...rest)); } catch { return []; }
  };
  const exe = platform === 'win32' ? 'blender.exe' : 'blender';
  const onPath = String(env.PATH ?? env.Path ?? '').split(at.delimiter).filter(Boolean).map((d) => at.join(d, exe));
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA ? at.join(env.LOCALAPPDATA, 'Programs') : ''].filter(Boolean).map(String);
    return [...roots.flatMap((r) => [...inside(at.join(r, 'Blender Foundation'), exe), at.join(r, 'Steam', 'steamapps', 'common', 'Blender', exe)]), ...onPath];
  }
  if (platform === 'darwin') return [...['/Applications', at.join(home, 'Applications')].flatMap((d) => inside(d, 'Contents', 'MacOS', 'Blender')), ...onPath];
  return onPath;
}

/** What a Blender says its version is, or null when it does not start. @param {string} file @returns {Promise<string|null>} */
const askVersion = (file) => new Promise((resolve) => {
  execFile(file, ['--version'], { windowsHide: true, timeout: BLENDER_VERSION_TIMEOUT_MS }, (_e, out) => resolve(/^Blender\s+(\d[\w.]*)/m.exec(String(out ?? ''))?.[1] ?? null));
});

/** @type {Start} the real start: hidden, nothing to type into, its own process group off Windows so all of it can be ended */
const startReal = (command, args, { cwd, env, log }) => spawn(command, args, { cwd, env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', log, log] });

/** The environment a job gets: this app's, less what would change the Electron and Node programs a script starts. */
function cleanEnv() {
  const env = { ...process.env };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE', 'NODE_OPTIONS']) delete env[key];
  return env;
}

/**
 * @param {{
 *   dataDir: string, places?: () => string[], version?: (file: string) => Promise<string|null>, start?: Start,
 *   killTree?: (pid: number) => Promise<void>, chunkBytes?: number, log?: import('./blenderInstall.js').Log,
 *   mcp?: (version: string) => string|null, installer?: Pick<import('./blenderInstall.js').BlenderInstaller, 'can'|'status'|'start'|'close'>|null,
 * }} o
 *   dataDir: the app's data folder (jobs run in its BLENDER_WORK_FOLDER); places, version, start, killTree: tests pass fakes
 *   (no Blender ever starts there); chunkBytes: tests pass smaller pieces; mcp, installer: tests pass fakes (nothing is
 *   ever installed there)
 */
export function createBlenderHost({ dataDir, places = blenderPlaces, version = askVersion, start = startReal, killTree = killProcessTree, chunkBytes = DEVICES_LINK_CHUNK_BYTES, log = () => {}, mcp = mcpIn, installer: ownInstaller }) {
  const workDir = path.join(dataDir, BLENDER_WORK_FOLDER);
  // What an earlier run of the app left behind: a job cut off, whose results nobody can ask for any more.
  try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* a file still held; the next start tries again */ }

  /**
   * @typedef {object} Job
   * @property {string} id
   * @property {string} dir          where Blender runs, with the job's files
   * @property {string} logFile
   * @property {{file: string, next: number}|null} putting  the file arriving now
   * @property {'receiving'|'running'|'done'|'failed'|'stopped'} state
   * @property {number|null} pid
   * @property {number|null} exitCode
   * @property {string|null} error
   * @property {string|null} ending  why it is being ended ('stopped', it ran too long, it printed too much)
   * @property {JobFile[]} outputs
   * @property {NodeJS.Timeout|null} timer
   * @property {Promise<void>} ended
   */
  /** @type {Map<string, Job>} */
  const jobs = new Map();
  let closing = false; // the app quits: nothing starts from here on

  /** @type {Map<string, {key: string, version: string}>} each program's version, asked again when its file changes */
  const versions = new Map();
  /** Every Blender here that starts, newest first. @returns {Promise<FoundBlender[]>} */
  async function find() {
    /** @type {FoundBlender[]} */
    const found = [];
    for (const file of new Set(places())) {
      let key;
      try {
        const st = fs.statSync(file);
        if (!st.isFile()) continue;
        key = `${st.size}|${st.mtimeMs}`;
      } catch { continue; }
      let known = versions.get(file);
      if (known?.key !== key) {
        const said = await version(file);
        // One that did not answer is asked again next time.
        if (!said) { log(`${file} did not say its version, so it is not used`); continue; }
        known = { key, version: said };
        versions.set(file, known);
      }
      found.push({ version: known.version, file });
    }
    return found.sort((a, b) => newerFirst(a.version, b.version));
  }

  const installer = ownInstaller ?? createBlenderInstaller({ dataDir, find, log });

  /** @param {*} v @param {string} what */
  const int = (v, what) => { const n = Number(v); if (!Number.isSafeInteger(n) || n < 0) throw new Error(`not ${what}: ${String(v).slice(0, QUOTE_CHARS)}`); return n; };
  /** @param {*} v */
  const idOf = (v) => { const s = String(v ?? ''); if (!/^[\da-f]+$/.test(s) || s.length > QUOTE_CHARS) throw new Error(`not a job id: ${s.slice(0, QUOTE_CHARS)}`); return s; };
  /** @param {*} id */
  const jobOf = (id) => { const j = jobs.get(idOf(id)); if (!j) throw new Error('no such Blender job on this machine'); return j; };
  /** @param {Job} j @param {*} name */
  const pathIn = (j, name) => path.join(j.dir, ...safeRelative(name).split('/'));

  /** The files a job left in its out folder. A link is not followed: what it points to is no result. @param {Job} j @returns {Promise<JobFile[]>} */
  async function outputsOf(j) {
    /** @type {{name: string, file: string, size: number}[]} */
    const files = [];
    let bytes = 0;
    const walk = (/** @type {string} */ dir, /** @type {string} */ under) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, e.name);
        const name = `${under}${e.name}`;
        if (e.isDirectory()) { walk(file, `${name}/`); continue; }
        if (!e.isFile()) continue;
        const { size } = fs.statSync(file);
        bytes += size;
        if (files.length >= BLENDER_FILES_MAX_COUNT) throw new Error(fill(BLENDER_FILES_MAX_COUNT_TEXT, { what: 'results', max: BLENDER_FILES_MAX_COUNT }));
        if (bytes > BLENDER_FILES_MAX_MB * MB) throw new Error(fill(BLENDER_FILES_MAX_MB_TEXT, { what: 'results', max: BLENDER_FILES_MAX_MB }));
        files.push({ name, file, size });
      }
    };
    const root = path.join(j.dir, BLENDER_OUT_FOLDER);
    if (fs.existsSync(root)) walk(root, '');
    files.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
    /** @type {JobFile[]} */
    const out = [];
    for (const f of files) out.push({ name: f.name, size: f.size, sha256: await sha256OfFile(f.file) });
    return out;
  }

  /** Ends a running job, saying why. @param {Job} j @param {string} why */
  function end(j, why) {
    if (j.state !== 'running' || j.ending) return;
    j.ending = why;
    if (j.pid) void killTree(j.pid);
  }

  /** Runs a job to its end; never throws (the job says how it went). @param {Job} j @param {string} command @param {string[]} args */
  async function run(j, command, args) {
    const fd = fs.openSync(j.logFile, 'a');
    try {
      j.exitCode = await new Promise((resolve, reject) => {
        const child = start(command, args, { cwd: j.dir, env: { ...cleanEnv(), [BLENDER_OUT_ENV]: path.join(j.dir, BLENDER_OUT_FOLDER) }, log: fd });
        j.pid = child.pid ?? null;
        // The person at this machine comes first: Blender gets what they leave.
        try { if (j.pid) os.setPriority(j.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* it ended already, or the OS said no */ }
        child.on('error', reject);
        child.on('close', (code) => resolve(code));
      });
      const outputs = await outputsOf(j);
      if (j.ending) Object.assign(j, { state: j.ending === 'stopped' ? 'stopped' : 'failed', error: j.ending, outputs });
      else if (j.exitCode === 0) Object.assign(j, { state: 'done', outputs });
      else Object.assign(j, { state: 'failed', error: j.exitCode === null ? 'something else on that machine ended Blender' : `Blender ended with code ${j.exitCode}: its log says why`, outputs });
    } catch (e) {
      Object.assign(j, { state: 'failed', error: e instanceof Error ? e.message : String(e) });
    } finally {
      fs.closeSync(fd);
      if (j.timer) clearTimeout(j.timer);
      j.pid = null;
      log(`job ${j.id} ${j.state}${j.error && j.error !== j.state ? `: ${j.error}` : ''}`);
    }
  }

  /** A file's bytes from offset, at most one piece, never past size. @param {string} file @param {number} offset @param {number} size */
  function readPiece(file, offset, size) {
    const buf = Buffer.alloc(Math.max(0, Math.min(chunkBytes, size - offset)));
    if (!buf.length) return buf;
    const fd = fs.openSync(file, 'r');
    try { return buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, offset)); } finally { fs.closeSync(fd); }
  }

  /** @type {Record<string, (p: *) => Promise<*>|*>} */
  const methods = {
    'blender.find': async () => {
      const versions = (await find()).map((b) => b.version);
      return { versions, mcp: versions.length ? mcp(versions[0]) : null, canInstall: installer.can, install: installer.status() };
    },
    'blender.install': () => { if (closing) throw new Error('the app is quitting'); return installer.start(); },
    'blender.installStatus': () => installer.status(),
    'blender.put': (p) => {
      if (closing) throw new Error('the app is quitting');
      const id = idOf(p.job);
      const name = safeRelative(p.file);
      const index = int(p.index, 'a piece number');
      let j = jobs.get(id);
      if (!j) {
        const base = path.join(workDir, id);
        j = { id, dir: path.join(base, 'work'), logFile: path.join(base, 'log.txt'), putting: null, state: 'receiving', pid: null, exitCode: null, error: null, ending: null, outputs: [], timer: null, ended: Promise.resolve() };
        fs.mkdirSync(path.join(j.dir, BLENDER_OUT_FOLDER), { recursive: true });
        jobs.set(id, j);
      }
      if (j.state !== 'receiving') throw new Error(`the job is ${j.state}: it takes no more files`);
      const file = pathIn(j, name);
      if (index === 0) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, '');
        j.putting = { file: name, next: 0 };
      }
      if (j.putting?.file !== name || j.putting.next !== index) throw new Error(`piece ${index} of ${name} came out of order`);
      fs.appendFileSync(file, Buffer.from(String(p.data ?? ''), 'base64'));
      j.putting.next += 1;
      return {};
    },
    'blender.start': async (p) => {
      const j = jobOf(p.job);
      if (j.state !== 'receiving') throw new Error(`the job is ${j.state} already`);
      /** @type {JobFile[]} */
      const files = Array.isArray(p.files) ? p.files : [];
      for (const f of files) {
        const file = pathIn(j, f.name);
        const size = fs.existsSync(file) ? fs.statSync(file).size : null;
        if (size !== int(f.size, 'a size') || await sha256OfFile(file) !== f.sha256) throw new Error(`${f.name} did not arrive whole: not started`);
      }
      const sent = new Set(files.map((f) => f.name));
      const named = (/** @type {*} */ name) => { if (!sent.has(name)) throw new Error(`${String(name).slice(0, QUOTE_CHARS)} is not one of the job's files`); return pathIn(j, name); };
      const script = named(p.script);
      const blend = p.blend ? named(p.blend) : null;
      const args = (Array.isArray(p.args) ? p.args : []).map(String);
      const wanted = String(p.version ?? '').trim();
      const all = await find();
      const blender = all.find((b) => !wanted || b.version === wanted || b.version.startsWith(`${wanted}.`));
      if (!blender) throw new Error(all.length ? `Blender ${wanted} is not on this machine (it has ${all.map((b) => b.version).join(', ')})` : 'Blender is not on this machine');
      if (closing) throw new Error('the app is quitting');
      if (jobs.get(j.id) !== j || j.state !== 'receiving') throw new Error('the job was given up meanwhile');
      j.state = 'running';
      const seconds = Number(p.timeoutSeconds) || 0;
      if (seconds > 0) {
        j.timer = setTimeout(() => end(j, `stopped: it ran longer than the ${seconds} s its agent gave it`), seconds * SECOND);
        j.timer.unref?.();
      }
      log(`job ${j.id} started in Blender ${blender.version}`);
      j.ended = run(j, blender.file, [...BLENDER_START_ARGS, ...(blend ? [blend] : []), '--python', script, '--', ...args]);
      return { version: blender.version };
    },
    'blender.status': (p) => {
      const j = jobs.get(idOf(p.job));
      // The app restarted since: an answer, not an error, so the hub tells it from a dropped link.
      if (!j) return { state: 'unknown' };
      const { state } = j;
      const size = fs.existsSync(j.logFile) ? fs.statSync(j.logFile).size : 0;
      if (size > BLENDER_LOG_MAX_MB * MB) end(j, fill(BLENDER_LOG_MAX_MB_TEXT, { max: BLENDER_LOG_MAX_MB }));
      const offset = Math.min(int(p.offset ?? 0, 'an offset'), size);
      const data = readPiece(j.logFile, offset, size);
      const next = offset + data.length;
      return {
        state, log: data.toString('base64'), next, more: next < size,
        ...(state === 'running' || state === 'receiving' ? {} : { exitCode: j.exitCode, error: j.error, outputs: j.outputs }),
      };
    },
    'blender.read': (p) => {
      const j = jobOf(p.job);
      const out = j.outputs.find((f) => f.name === p.file);
      if (!out) throw new Error(`${String(p.file).slice(0, QUOTE_CHARS)} is not one of the job's results`);
      return { data: readPiece(path.join(j.dir, BLENDER_OUT_FOLDER, ...out.name.split('/')), int(p.offset, 'an offset'), out.size).toString('base64') };
    },
    'blender.stop': (p) => { const j = jobs.get(idOf(p.job)); if (j) end(j, 'stopped'); return {}; },
    'blender.drop': async (p) => {
      const j = jobs.get(idOf(p.job));
      if (!j) return {};
      end(j, 'stopped');
      await j.ended;
      jobs.delete(j.id);
      await fs.promises.rm(path.join(workDir, j.id), { recursive: true, force: true }).catch(() => {});
      return {};
    },
  };

  return {
    methods, workDir,
    /** The app quits: every Blender it started ends, and nothing starts any more. */
    async close() {
      closing = true;
      for (const j of jobs.values()) end(j, 'stopped');
      await Promise.all([installer.close(), ...[...jobs.values()].map((j) => j.ended)]);
    },
  };
}

/** @typedef {ReturnType<typeof createBlenderHost>} BlenderHost */
