// @ts-check
// Blender jobs on this machine for the hub's agents (run_blender): the end that runs them. A paired machine's app offers
// these methods on its device link (docs/DEVICES.md, "Blender jobs"); the hub runs its own jobs through the same object, in
// its own process. The hub's side is features/blender/jobs.js. Data only, as release builds (releaseHost.js): the hub sends
// files and says which of them is the script; this machine finds Blender and decides how it is started.
//
//   blender.find                         {versions, mcp, canInstall, install}: every Blender here, newest first; the version of
//                                        the MCP add-on in the newest (null: none); whether Install works here, and how one goes
//   blender.put {job, file, index, data} one piece (base64) of one of the job's files, into the job's folder
//   blender.start {job, files, script, blend, args, version, timeoutSeconds, cpuPercent}
//                                        the files checked against their sizes and sha256, then Blender started in the job's
//                                        folder: --background (no window), factory settings, below normal priority, at
//                                        most cpuPercent of the cores, Cycles on the graphics card (blenderCard.js)
//   blender.status {job, offset}         {state: running|done|failed|stopped|unknown, log (base64, from offset), next, more,
//                                        renderedOn: [what Cycles rendered on], and once ended: exitCode, error, outputs:
//                                        [{name, size, sha256}], yours: whether that is its script's doing
//   blender.read {job, file, offset}     {data}: one of its outputs from offset
//   blender.stop {job}                   ends Blender and all it started
//   blender.drop {job}                   deletes the job's folder
//   blender.open {job, files, blend, version, onScreen, cpuPercent}
//                                        a Blender kept open for steps (blenderSession.js): its own in the background, or
//                                        the one a person has open here (onScreen: no files, one agent at a time)
//   blender.step {job, step, code, picture, files}   runs one step in it; asked twice, it runs once
//   blender.stepAnswer {job, step}       {state: starting|running|done|ended, answer, outputs, renderedOn}; waits a little
//   blender.end {job}                    closes it: the job is done
//   blender.others {}                    every Blender open here that this did not start (blenderOpen.js)
//   blender.install / blender.removeOld / blender.installStatus   the Install and Remove old versions buttons (blenderInstall.js)
// Blender writes its log straight to a file beside the job's folder, so a chatty script costs this app nothing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { killProcessTree } from '../core/processes.js';
import { fill } from '../core/text.js';
import { sha256OfFile } from './releaseHost.js';
import { createBlenderInstaller, mcpIn } from './blenderInstall.js';
import { createBlenderList } from './blenderOpen.js';
import { BLENDER_CARD_SCRIPT, RENDERED_ON_FILE } from './blenderCard.js';
import { askScreen, BLENDER_SESSION_SCRIPT, screenCode, screenEndCode } from './blenderSession.js';
import { errorText } from '../core/text.js';
import { sleep } from '../core/sleep.js';
import { DEVICES_LINK_CHUNK_BYTES } from '../constants/devices.js';
import {
  BLENDER_ANSWER_HOLD_MS, BLENDER_ANSWER_LOOK_MS, BLENDER_ANSWERS_FOLDER, BLENDER_CRASH_REPORT, BLENDER_CRASHED_REPORT_TEXT, BLENDER_CRASHED_TEXT, BLENDER_FILES_MAX_COUNT, BLENDER_FILES_MAX_COUNT_TEXT, BLENDER_FILES_MAX_MB, BLENDER_FILES_MAX_MB_TEXT, BLENDER_LOG_MAX_MB, BLENDER_LOG_MAX_MB_TEXT,
  BLENDER_OUT_ENV, BLENDER_OUT_FOLDER, BLENDER_READY_TIMEOUT_MS, BLENDER_START_ARGS, BLENDER_VERSION_TIMEOUT_MS, BLENDER_WORK_FOLDER,
} from '../constants/blender.js';

const MB = 1024 * 1024; // not-a-rule: bytes per MB
const QUOTE_CHARS = 64; // not-a-rule: how much of a bad value an error quotes
const SECOND = 1000;
/** How a program that crashed ends: these signals on a Mac, a code from here up on Windows (its own error codes). */
const CRASH_SIGNALS = new Set(['SIGSEGV', 'SIGABRT', 'SIGBUS', 'SIGILL', 'SIGFPE', 'SIGTRAP']);
const CRASH_CODES_FROM = 0xC0000000; // not-a-rule: Windows' own error codes
const SCRIPT_THREW = 1; // not-a-rule: what BLENDER_START_ARGS makes a script that threw end with
/** Where Blender's log says it left its crash report. */
const CRASH_REPORT = /^Writing: (.+\.crash\.txt)\s*$/gm;
const CLOSED = 'closed'; // its agent closed a Blender kept open: that is how it ends well
/** What no file name holds on some OS a job may run on: Windows' own characters, and control characters. */
const BAD_IN_NAME = /[<>:"|?*\\\p{Cc}]/u;

/**
 * @typedef {{version: string, file: string}} FoundBlender
 * @typedef {{pid?: number, stdin?: import('node:stream').Writable|null, on: (event: 'error'|'close', fn: (...args: any[]) => void) => *}} Child
 * @typedef {(command: string, args: string[], o: {cwd: string, env: NodeJS.ProcessEnv, log: number, steps: boolean}) => Child} Start  log: the open log file its output goes to; steps: its input stays open for steps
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

/** @type {Start} the real start: hidden, nothing to type into (a kept-open one reads its steps there), its own process group off Windows so all of it can be ended */
const startReal = (command, args, { cwd, env, log, steps }) => /** @type {Child} */ (spawn(command, args, { cwd, env, windowsHide: true, detached: process.platform !== 'win32', stdio: [steps ? 'pipe' : 'ignore', log, log] }));

const PERCENT = 100; // not-a-rule: a whole
/** The --threads a job gets for its share of the processor: none for all of it, or when the hub said none. @param {*} percent @param {number} [cores] @returns {string[]} */
export function threadArgs(percent, cores = os.availableParallelism()) {
  const share = Number(percent);
  return share > 0 && share < PERCENT ? ['--threads', String(Math.max(1, Math.round((cores * share) / PERCENT)))] : [];
}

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
 *   mcp?: (version: string) => string|null, installer?: Pick<import('./blenderInstall.js').BlenderInstaller, 'can'|'status'|'start'|'removeOld'|'close'>|null,
 *   list?: () => Promise<import('./blenderOpen.js').OpenBlender[]>, screen?: typeof askScreen,
 * }} o
 *   dataDir: the app's data folder (jobs run in its BLENDER_WORK_FOLDER); places, version, start, killTree: tests pass fakes
 *   (no Blender ever starts there); chunkBytes: tests pass smaller pieces; mcp, installer: tests pass fakes (nothing is
 *   ever installed there); list, screen: the Blenders open here and the way into the one on screen (tests pass fakes)
 */
export function createBlenderHost({ dataDir, places = blenderPlaces, version = askVersion, start = startReal, killTree = killProcessTree, chunkBytes = DEVICES_LINK_CHUNK_BYTES, log = () => {}, mcp = mcpIn, installer: ownInstaller, list = createBlenderList(), screen = askScreen }) {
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
   * @property {boolean} yours       ... and its script's doing: it crashed Blender, ran past its own limit, printed too much
   * @property {JobFile[]} outputs
   * @property {NodeJS.Timeout|null} timer
   * @property {Promise<void>} ended
   * @property {Kept|null} kept      a Blender kept open for steps; null: a job with its own script
   * @property {number} noted        how much of what it rendered on the steps before the newest wrote
   * @property {Map<string, {key: string, sha256: string}>} hashes  its outputs' sha256, asked again only when a file changed
   *
   * @typedef {{write: (line: string) => void, onScreen: boolean, steps: Map<string, *>, last: string|null, close: AbortController, over: () => void}} Kept
   *   steps: each step given, with its answer once there is one; last: the newest; close: ends a wait for the one on screen;
   *   over: the one on screen is let go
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

  const installer = ownInstaller ?? createBlenderInstaller({ dataDir, find, log, open: async () => (await list()).map((b) => b.file) });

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
    for (const f of files) {
      const st = fs.statSync(f.file);
      const key = `${st.size}|${st.mtimeMs}`;
      let known = j.hashes.get(f.name);
      if (known?.key !== key) { known = { key, sha256: await sha256OfFile(f.file) }; j.hashes.set(f.name, known); }
      out.push({ name: f.name, size: st.size, sha256: known.sha256 });
    }
    return out;
  }

  /** Ends a running job, saying why. @param {Job} j @param {string} why @param {boolean} [yours] its script's doing */
  function end(j, why, yours = false) {
    if (j.state !== 'running' || j.ending) return;
    j.ending = why;
    j.yours = yours;
    j.kept?.close.abort();
    j.kept?.over();
    if (j.pid) void killTree(j.pid);
  }

  /** Blender's own report of a crash, which names the line of Python it was in, among the results: whether it left one. @param {Job} j */
  function keepCrashReport(j) {
    try {
      const report = [...fs.readFileSync(j.logFile, 'utf8').matchAll(CRASH_REPORT)].at(-1)?.[1];
      if (report) fs.copyFileSync(report, path.join(j.dir, BLENDER_OUT_FOLDER, BLENDER_CRASH_REPORT));
      return Boolean(report);
    } catch { return false; }
  }

  /** Runs a job to its end; never throws (the job says how it went). @param {Job} j @param {string} command @param {string[]} args */
  async function run(j, command, args) {
    const fd = fs.openSync(j.logFile, 'a');
    try {
      /** @type {{code: number|null, signal: string|null}} */
      const { code, signal } = await new Promise((resolve, reject) => {
        const child = start(command, args, { cwd: j.dir, env: { ...cleanEnv(), [BLENDER_OUT_ENV]: path.join(j.dir, BLENDER_OUT_FOLDER) }, log: fd, steps: Boolean(j.kept) });
        j.pid = child.pid ?? null;
        if (j.kept) {
          const { stdin } = child;
          // One that is gone says so by ending; a step written to it then is no error of this app's.
          stdin?.on('error', () => {});
          j.kept.write = (line) => { stdin?.write(`${line}\n`); };
        }
        // The person at this machine comes first: Blender gets what they leave.
        try { if (j.pid) os.setPriority(j.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* it ended already, or the OS said no */ }
        child.on('error', reject);
        child.on('close', (c, s) => resolve({ code: c, signal: s ?? null }));
      });
      j.exitCode = code;
      const crashed = !j.ending && code !== 0 && (keepCrashReport(j) || CRASH_SIGNALS.has(signal ?? '') || (code ?? 0) >= CRASH_CODES_FROM);
      const outputs = await outputsOf(j);
      if (j.ending === CLOSED) Object.assign(j, { state: 'done', outputs });
      else if (j.ending) Object.assign(j, { state: j.ending === 'stopped' ? 'stopped' : 'failed', error: j.ending, outputs });
      else if (crashed) Object.assign(j, { state: 'failed', yours: true, error: fill(BLENDER_CRASHED_TEXT, { how: signal ?? `code ${code}`, report: outputs.some((f) => f.name === BLENDER_CRASH_REPORT) ? fill(BLENDER_CRASHED_REPORT_TEXT, { file: BLENDER_CRASH_REPORT }) : 'its log ends where it was' }), outputs });
      else if (j.exitCode === 0) Object.assign(j, { state: 'done', outputs });
      else Object.assign(j, { state: 'failed', error: j.exitCode === null ? 'something else on that machine ended Blender' : `Blender ended with code ${j.exitCode}: ${j.exitCode === SCRIPT_THREW ? 'its log says why' : 'its script ended it with that code, or it broke off where its log ends'}`, outputs });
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

  /** A job's folder, made at its first file. @param {string} id @returns {Job} */
  function make(id) {
    const base = path.join(workDir, id);
    /** @type {Job} */
    const j = { id, dir: path.join(base, 'work'), logFile: path.join(base, 'log.txt'), putting: null, state: 'receiving', pid: null, exitCode: null, error: null, ending: null, yours: false, outputs: [], timer: null, ended: Promise.resolve(), kept: null, noted: 0, hashes: new Map() };
    fs.mkdirSync(path.join(j.dir, BLENDER_OUT_FOLDER), { recursive: true });
    jobs.set(id, j);
    return j;
  }
  /** Throws unless every file named has arrived as it was sent. @param {Job} j @param {*} given @returns {Promise<Set<string>>} their names */
  async function arrived(j, given) {
    /** @type {JobFile[]} */
    const files = Array.isArray(given) ? given : [];
    for (const f of files) {
      const file = pathIn(j, f.name);
      const size = fs.existsSync(file) ? fs.statSync(file).size : null;
      if (size !== int(f.size, 'a size') || await sha256OfFile(file) !== f.sha256) throw new Error(`${f.name} did not arrive whole: not started`);
    }
    return new Set(files.map((f) => f.name));
  }
  /** The Blender here a job asks for. @param {*} version @returns {Promise<FoundBlender>} */
  async function blenderFor(version) {
    const wanted = String(version ?? '').trim();
    const all = await find();
    const blender = all.find((b) => !wanted || b.version === wanted || b.version.startsWith(`${wanted}.`));
    if (!blender) throw new Error(all.length ? `Blender ${wanted} is not on this machine (it has ${all.map((b) => b.version).join(', ')})` : 'Blender is not on this machine');
    return blender;
  }
  /** Nothing starts when the app quits or the job was dropped while its files were checked. @param {Job} j */
  function stillWanted(j) {
    if (closing) throw new Error('the app is quitting');
    if (jobs.get(j.id) !== j || j.state !== 'receiving') throw new Error('the job was given up meanwhile');
  }
  /** What Blender starts with before the job's script: its share of the cores, its .blend, and Cycles on the card. @param {Job} j @param {string|null} blend @param {*} cpuPercent */
  function startArgs(j, blend, cpuPercent) {
    const card = path.join(path.dirname(j.dir), 'card.py');
    fs.writeFileSync(card, BLENDER_CARD_SCRIPT);
    return [...BLENDER_START_ARGS, ...threadArgs(cpuPercent), ...(blend ? [blend] : []), '--python', card, '--python'];
  }
  /** Each line it noted of what Cycles rendered on. @param {Job} j @returns {string[]} */
  const notedBy = (j) => { try { return fs.readFileSync(path.join(path.dirname(j.dir), RENDERED_ON_FILE), 'utf8').split(/\r?\n/).filter(Boolean); } catch { return []; } };
  /** What Cycles rendered on, each once: in the whole job, or since the newest step. @param {Job} j @param {number} [from] */
  const renderedOn = (j, from = 0) => [...new Set(notedBy(j).slice(from))];
  const answersOf = (/** @type {Job} */ j) => path.join(path.dirname(j.dir), BLENDER_ANSWERS_FOLDER);
  const leftAnswer = (/** @type {Job} */ j, /** @type {string} */ name) => { try { return JSON.parse(fs.readFileSync(path.join(answersOf(j), `${name}.json`), 'utf8')); } catch { return null; } };
  /** @param {Job} j @returns {Kept} */
  const keptOf = (j) => { if (!j.kept) throw new Error('that job runs its own script: it takes no steps'); return j.kept; };

  /** The Blender a person has open here, for one agent at a time. @param {Job} j @returns {Promise<{version: string}>} */
  async function openOnScreen(j) {
    if ([...jobs.values()].some((o) => o !== j && o.state === 'running' && o.kept?.onScreen)) throw new Error('another agent works in the Blender open there now');
    let over = () => {};
    const close = new AbortController();
    j.kept = { write: () => {}, onScreen: true, steps: new Map(), last: null, close, over: () => over() };
    j.state = 'running';
    j.ended = new Promise((/** @type {(v: void) => void} */ resolve) => { over = resolve; }).then(async () => {
      j.outputs = await outputsOf(j).catch(() => []);
      Object.assign(j, j.ending === CLOSED ? { state: 'done' } : { state: j.ending === 'stopped' ? 'stopped' : 'failed', error: j.ending });
      void screen(screenEndCode(j.id)).catch(() => {});
      log(`job ${j.id} let go of the open Blender`);
    });
    try {
      const said = await screen('import bpy\nresult = {"version": bpy.app.version_string.split()[0]}', { signal: close.signal });
      if (said.status !== 'ok') throw new Error(said.message ?? 'the Blender open there did not answer');
      log(`job ${j.id} works in the Blender open here`);
      return { version: String(said.result?.version ?? '') };
    } catch (e) { end(j, errorText(e)); throw e; }
  }

  /** @type {Record<string, (p: *) => Promise<*>|*>} */
  const methods = {
    'blender.find': async () => {
      const versions = (await find()).map((b) => b.version);
      return { versions, mcp: versions.length ? mcp(versions[0]) : null, canInstall: installer.can, install: installer.status() };
    },
    'blender.install': () => { if (closing) throw new Error('the app is quitting'); return installer.start(); },
    'blender.removeOld': () => { if (closing) throw new Error('the app is quitting'); return installer.removeOld(); },
    'blender.installStatus': () => installer.status(),
    'blender.others': async () => {
      // Blender started for an install, or to say its version, is nobody's.
      if (installer.status().state === 'running') return { open: [] };
      const own = new Set([...jobs.values()].map((j) => j.pid));
      const open = (await list()).filter((b) => !own.has(b.pid));
      return { open: open.map((b) => ({ id: `${b.pid}`, version: versions.get(b.file)?.version ?? null, blend: b.blend, background: b.background, startedAt: b.startedAt })) };
    },
    'blender.put': (p) => {
      if (closing) throw new Error('the app is quitting');
      const id = idOf(p.job);
      const name = safeRelative(p.file);
      const index = int(p.index, 'a piece number');
      const j = jobs.get(id) ?? make(id);
      // One kept open takes the files of its next step too.
      if (j.state !== 'receiving' && !(j.state === 'running' && j.kept)) throw new Error(`the job is ${j.state}: it takes no more files`);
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
      const sent = await arrived(j, p.files);
      const named = (/** @type {*} */ name) => { if (!sent.has(name)) throw new Error(`${String(name).slice(0, QUOTE_CHARS)} is not one of the job's files`); return pathIn(j, name); };
      const script = named(p.script);
      const blend = p.blend ? named(p.blend) : null;
      const args = (Array.isArray(p.args) ? p.args : []).map(String);
      const blender = await blenderFor(p.version);
      stillWanted(j);
      j.state = 'running';
      const seconds = Number(p.timeoutSeconds) || 0;
      if (seconds > 0) {
        j.timer = setTimeout(() => end(j, `stopped: it ran longer than the ${seconds} s its agent gave it`, true), seconds * SECOND);
        j.timer.unref?.();
      }
      log(`job ${j.id} started in Blender ${blender.version}`);
      j.ended = run(j, blender.file, [...startArgs(j, blend, p.cpuPercent), script, '--', ...args]);
      return { version: blender.version };
    },
    'blender.open': async (p) => {
      if (closing) throw new Error('the app is quitting');
      const id = idOf(p.job);
      const j = jobs.get(id) ?? make(id);
      if (j.state !== 'receiving') throw new Error(`the job is ${j.state} already`);
      if (p.onScreen === true) return openOnScreen(j);
      const sent = await arrived(j, p.files);
      if (p.blend && !sent.has(p.blend)) throw new Error(`${String(p.blend).slice(0, QUOTE_CHARS)} is not one of the job's files`);
      const blend = p.blend ? pathIn(j, p.blend) : null;
      const blender = await blenderFor(p.version);
      stillWanted(j);
      const script = path.join(path.dirname(j.dir), 'steps.py');
      fs.mkdirSync(answersOf(j), { recursive: true });
      fs.writeFileSync(script, BLENDER_SESSION_SCRIPT);
      j.kept = { write: () => {}, onScreen: false, steps: new Map(), last: null, close: new AbortController(), over: () => {} };
      j.state = 'running';
      j.timer = setTimeout(() => { if (!leftAnswer(j, 'ready')) end(j, `stopped: Blender was not ready within ${Math.round(BLENDER_READY_TIMEOUT_MS / SECOND)} s`); }, BLENDER_READY_TIMEOUT_MS);
      j.timer.unref?.();
      log(`job ${j.id} keeps Blender ${blender.version} open`);
      j.ended = run(j, blender.file, [...startArgs(j, blend, p.cpuPercent), script, '--', path.join(j.dir, BLENDER_OUT_FOLDER), answersOf(j)]);
      return { version: blender.version };
    },
    'blender.step': async (p) => {
      const j = jobOf(p.job);
      const kept = keptOf(j);
      const step = String(int(p.step, 'a step number'));
      if (kept.steps.has(step)) return {};
      if (j.state !== 'running') throw new Error(`this Blender is ${j.state}`);
      await arrived(j, p.files);
      if (kept.steps.has(step)) return {};
      if (kept.last !== null && !kept.steps.get(kept.last) && !leftAnswer(j, kept.last)) throw new Error('the step before still runs');
      kept.steps.set(step, null);
      kept.last = step;
      j.noted = notedBy(j).length;
      const picture = p.picture ? path.join(j.dir, BLENDER_OUT_FOLDER, ...safeRelative(p.picture).split('/')) : null;
      const line = { step, code: String(p.code ?? ''), picture };
      if (!kept.onScreen) { kept.write(JSON.stringify(line)); return {}; }
      void screen(screenCode(j.id, line, path.join(j.dir, BLENDER_OUT_FOLDER)), { signal: kept.close.signal })
        .then((said) => (said.status === 'ok' ? said.result : { ok: false, result: null, printed: '', error: said.message ?? 'Blender did not say why' }), (e) => ({ ok: false, result: null, printed: '', error: errorText(e) }))
        .then((answer) => { kept.steps.set(step, answer); });
      return {};
    },
    'blender.stepAnswer': async (p) => {
      const j = jobOf(p.job);
      const kept = keptOf(j);
      const step = String(int(p.step, 'a step number'));
      if (!kept.steps.has(step)) return { state: 'unknown' };
      for (const until = Date.now() + BLENDER_ANSWER_HOLD_MS; ; await sleep(BLENDER_ANSWER_LOOK_MS)) {
        const answer = kept.steps.get(step) ?? leftAnswer(j, step);
        if (answer) { kept.steps.set(step, answer); return { state: 'done', answer, outputs: await outputsOf(j), renderedOn: renderedOn(j, j.noted) }; }
        if (j.state !== 'running') return { state: 'ended' };
        if (Date.now() >= until || closing) return { state: kept.onScreen || leftAnswer(j, 'ready') ? 'running' : 'starting' };
      }
    },
    'blender.end': (p) => { const j = jobs.get(idOf(p.job)); if (j) end(j, CLOSED); return {}; },
    'blender.status': (p) => {
      const j = jobs.get(idOf(p.job));
      // The app restarted since: an answer, not an error, so the hub tells it from a dropped link.
      if (!j) return { state: 'unknown' };
      const { state } = j;
      const size = fs.existsSync(j.logFile) ? fs.statSync(j.logFile).size : 0;
      if (size > BLENDER_LOG_MAX_MB * MB) end(j, fill(BLENDER_LOG_MAX_MB_TEXT, { max: BLENDER_LOG_MAX_MB }), true);
      const offset = Math.min(int(p.offset ?? 0, 'an offset'), size);
      const data = readPiece(j.logFile, offset, size);
      const next = offset + data.length;
      return {
        state, log: data.toString('base64'), next, more: next < size, renderedOn: renderedOn(j),
        ...(state === 'running' || state === 'receiving' ? {} : { exitCode: j.exitCode, error: j.error, yours: j.yours, outputs: j.outputs }),
      };
    },
    'blender.read': (p) => {
      const j = jobOf(p.job);
      // One kept open has results while it runs: what is in its folder, by its plain name.
      const known = j.kept ? j.hashes.has(p.file) : j.outputs.some((f) => f.name === p.file);
      if (!known) throw new Error(`${String(p.file).slice(0, QUOTE_CHARS)} is not one of the job's results`);
      const file = path.join(j.dir, BLENDER_OUT_FOLDER, ...safeRelative(p.file).split('/'));
      return { data: readPiece(file, int(p.offset, 'an offset'), fs.statSync(file).size).toString('base64') };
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
