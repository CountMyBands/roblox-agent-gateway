// @ts-check
// Rojo projects hosted on this machine, the app's end of the device link (docs/DEVICES.md, "Rojo hosting"): what the
// hub once did over SSH with sh scripts on a Mac, done here in node with the hub's own
// local code, on a Windows PC or a Mac. The hub's side is features/rojo/deviceHost.js. Structured methods only: the
// hub names a file, a port, a pid or a link, never a command, and each is checked here first.
//
//   rojo.read {file}              a .project.json(c)'s text, or a git HEAD / .git pointer (the drawer's branch):
//                                 {text} | {missing: true}. No other file.
//   rojo.start {file, address, port, log}
//                                 `rojo serve` of a .project.json(c) that exists here, from its folder, on
//                                 ROJO_SERVE_ADDRESS only (any other address is refused), at the hub's port, with
//                                 the Rojo findRojo picks (ROJO_REMOTE_COMMAND on PATH and ROJO_REMOTE_PATH's folders
//                                 first, so a project's Rokit pin wins; else the app's bundled one), its output in this app's own
//                                 logs folder (<data>/logs/rojo, ROJO_LOGS_FOLDER): {pid, logDir} | {error}
//   rojo.check {pid, port, log, file?}   {alive, server, last, logDir, placeIds?}: the pid alive, the port's
//                                 /api/rojo (probe), the log's last line and the project's current servePlaceIds
//   rojo.isRojo {pid}             {rojo, alive}
//   rojo.kill {pid}               only a process that is Rojo (ROJO_KILL_ONLY_REAL_ROJO); else refused
//   rojo.reveal {folder}          shows a folder here in Explorer or Finder: {ok}
//   rojo.picker.detect {folders}  the project files under the machine's picker folders: {os, home, files}
//   rojo.picker.list {dir, anywhere}  one folder's entries, inside the home folder unless anywhere (a project the hub
//                                 knows there) while ROJO_PICKER_HOME_ONLY holds: {home, entries} | {home, outside} |
//                                 {home, unreadable, missing}
//   rojo.picker.clone {url, folder}  git clone of a link that passes isGitUrl into folder/<repoName>, never over an
//                                 existing folder, never prompting: {dir, files} | {error, exists?, dir?}
// Paths are absolute in this machine's own style, with no control characters (checkHostPath).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { realProcesses, resolveRojoCommand } from '../features/rojo/adapters.js';
import { revealOnThisPc } from '../features/rojo/details.js';
import { PROJECT_FILE_NAME, cloneHere, expand, findHere, isGitUrl, listHere, repoName } from '../features/rojo/picker.js';
import { checkHostPath } from '../features/rojo/remote.js';
import { projectPlaceIds } from '../features/rojo/projects.js';
import { validPort } from './routes.js';
import { ROJO_KILL_ONLY_REAL_ROJO, ROJO_LOGS_FOLDER, ROJO_REMOTE_COMMAND, ROJO_REMOTE_PATH, ROJO_SERVE_ADDRESS } from '../constants/rojo.js';

/** A server log's file name the hub names: its project's id and .log, no folder. */
const LOG_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}\.log$/; // not-a-rule: the shape of the names the hub gives (<project id>.log)
/** How much of a log's end is read for its last line, and how much of that line is kept (as remote.js's cut). */
const TAIL_BYTES = 4096; // not-a-rule: enough of a log's end for one line
const LINE_CHARS = 300; // not-a-rule: a log line's width, as remote.js
/** git's options for a clone here: never a prompt or a credential window on this machine (nobody may be at it). */
const NO_PROMPTS = Object.freeze(['-c', 'credential.interactive=never', '-c', 'core.sshCommand=ssh -o BatchMode=yes']);

/**
 * The folders this machine looks in for ROJO_REMOTE_COMMAND, in order: ROJO_REMOTE_PATH's (Rokit, Aftman, Foreman,
 * Cargo, then Homebrew's on a Mac), then the app's own PATH. An app started at login has no shell's PATH, which is why
 * those folders are named. On Windows only ROJO_REMOTE_PATH's home folders apply (Homebrew's are a Mac's).
 * @param {{platform?: string, home?: string, env?: NodeJS.ProcessEnv}} [o]
 * @returns {string[]}
 */
export function rojoSearchFolders({ platform = process.platform, home = os.homedir(), env = process.env } = {}) {
  const windows = platform === 'win32';
  const p = windows ? path.win32 : path.posix;
  const named = ROJO_REMOTE_PATH.split(':').flatMap((entry) => {
    if (entry.startsWith('$HOME/')) return [p.join(home, ...entry.slice('$HOME/'.length).split('/'))];
    return windows ? [] : [entry];
  });
  const own = String((windows ? env.Path ?? env.PATH : env.PATH) ?? '').split(windows ? ';' : ':').filter(Boolean);
  return [...new Set([...named, ...own])];
}

/**
 * The Rojo this machine runs for a project, as the hub's old SSH script chose it: ROJO_REMOTE_COMMAND in
 * rojoSearchFolders (a project's Rokit, Aftman or Foreman shim wins, run from the project's folder), else the app's own
 * (resolveRojoCommand: the bundled Rojo, else ROJO_REMOTE_COMMAND by name, so the log says it was not found).
 * @param {{dataDir: string, platform?: string, home?: string, env?: NodeJS.ProcessEnv, isFile?: (file: string) => boolean, bundled?: () => string}} o
 */
export function findRojo({ dataDir, platform = process.platform, home = os.homedir(), env = process.env, isFile = isRunnable, bundled }) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const name = platform === 'win32' ? `${ROJO_REMOTE_COMMAND}.exe` : ROJO_REMOTE_COMMAND;
  for (const folder of rojoSearchFolders({ platform, home, env })) {
    const file = p.join(folder, name);
    if (isFile(file)) return file;
  }
  return bundled ? bundled() : resolveRojoCommand({ dataDir, env });
}

/** A file that exists and is not a folder. @param {string} file */
function isRunnable(file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

/**
 * @param {{
 *   dataDir: string, processes?: import('../features/rojo/adapters.js').RojoProcesses, rojoCommand?: string|(() => string),
 *   run?: import('../machines/hosts/common.js').Run|null, platform?: string, home?: string,
 *   reveal?: (osName: 'windows'|'mac', folder: string) => Promise<void>, log?: (line: string) => void,
 * }} o
 *   dataDir: the app's data folder (its logs/rojo, and the copy of its Rojo); processes: tests pass fakes (fakes.js);
 *   rojoCommand: default findRojo (a Rojo on PATH or in ROJO_REMOTE_PATH's folders, else the app's bundled one); run: the app's process runner, for git clones
 *   (none: clones are refused); reveal: default Explorer or Finder (details.js)
 */
export function createRojoHost({ dataDir, processes = realProcesses, rojoCommand, run = null, platform = process.platform, home = os.homedir(), reveal = revealOnThisPc, log = () => {} }) {
  /** @type {'windows'|'mac'} */
  const osName = platform === 'win32' ? 'windows' : 'mac';
  const paths = osName === 'windows' ? path.win32 : path.posix;
  const logDir = path.join(dataDir, ...ROJO_LOGS_FOLDER);
  /** @type {string|null} */
  let resolved = null;
  const command = () => (resolved ??= typeof rojoCommand === 'function' ? rojoCommand() : rojoCommand ?? findRojo({ dataDir, platform, home }));
  /** The servers this app started (this run): a kill names them in the app's log. @type {Set<number>} */
  const started = new Set();

  /** A path here, checked. @param {*} p @param {string} what */
  const here = (p, what) => {
    try { return checkHostPath(p, osName); } catch { throw new Error(`not a full path of ${what} on this machine: ${JSON.stringify(String(p ?? '').slice(0, 200))}`); } // not-a-rule: how much of a bad value an error quotes
  };
  /** A pid the hub names. @param {*} v */
  const pidOf = (v) => {
    const n = Number(v);
    if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`not a process id: ${String(v).slice(0, 16)}`); // not-a-rule: how much of a bad value an error quotes
    return n;
  };
  /** @param {*} v */
  const portOf = (v) => {
    if (!validPort(v)) throw new Error(`not a port: ${String(v).slice(0, 16)}`); // not-a-rule: how much of a bad value an error quotes
    return /** @type {number} */ (v);
  };
  /** A server log here, from the name the hub gives. @param {*} name */
  const logFile = (name) => {
    const n = String(name ?? '');
    if (!LOG_NAME.test(n)) throw new Error(`not a server log name: ${JSON.stringify(n.slice(0, 64))}`); // not-a-rule: how much of a bad value an error quotes
    return path.join(logDir, n);
  };
  /** A folder the hub names for the picker: '~', '~/x' (this machine's home) or absolute here. @param {*} f */
  const folderOf = (f) => {
    const s = String(f ?? '').trim();
    if (s === '~' || s.startsWith('~/')) {
      // eslint-disable-next-line no-control-regex
      if (/[\u0000-\u001f]/.test(s) || s.split('/').includes('..')) throw new Error(`not a folder on this machine: ${JSON.stringify(s.slice(0, 200))}`); // not-a-rule: how much of a bad value an error quotes
      return expand(s, home, osName);
    }
    return here(s, 'a folder');
  };

  /** The last line of a server log here, or null. @param {string} file */
  function lastLine(file) {
    /** @type {number|null} */
    let fd = null;
    try {
      fd = fs.openSync(file, 'r');
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, TAIL_BYTES);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      const line = buf.toString('utf8').split(/\r?\n/).filter((l) => l.trim()).pop();
      return line ? line.slice(0, LINE_CHARS) : null;
    } catch { return null; } finally { if (fd !== null) fs.closeSync(fd); }
  }

  /** Whether a file is one rojo.read may answer: a project file, or git's HEAD / a worktree's .git pointer. @param {string} file */
  const readable = (file) => {
    const base = paths.basename(file);
    return PROJECT_FILE_NAME.test(base) || base === '.git' || (base === 'HEAD' && paths.dirname(file).split(/[\\/]/).includes('.git'));
  };

  /**
   * Starts `rojo serve` detached; resolves with its pid, or rejects when it could not start (the error a spawn gives
   * comes on the next tick, before setImmediate).
   * @param {string} file @param {number} port @param {string} logPath
   */
  async function serve(file, port, logPath) {
    const program = command();
    const child = processes.spawn({ command: program, args: ['serve', file, '--address', ROJO_SERVE_ADDRESS, '--port', String(port)], cwd: paths.dirname(file), logPath });
    /** @type {Error|null} */
    const failed = await new Promise((resolve) => { child.onError((e) => resolve(e)); setImmediate(() => resolve(null)); });
    if (failed || !child.pid) throw new Error(`could not start Rojo (${program}): ${failed?.message ?? 'it gave no process id'}`);
    child.onError((e) => log(`Rojo (pid ${child.pid}): ${e.message}`));
    return child.pid;
  }

  // Project files and folders are read off the app's own thread: in a Mac's Documents, Desktop or Downloads macOS holds the
  // first touch until someone answers its question about that folder, and the app must go on meanwhile.
  /** @type {Record<string, (p: *) => Promise<*>|*>} */
  const methods = {
    'rojo.read': async (p) => {
      const file = here(p.file, 'a file');
      if (!readable(file)) throw new Error(`rojo.read answers only a Rojo project file or git's HEAD, not ${paths.basename(file)}`);
      try {
        if (!(await fs.promises.stat(file)).isFile()) return { missing: true };
        return { text: await fs.promises.readFile(file, 'utf8') };
      } catch { return { missing: true }; }
    },
    'rojo.start': async (p) => {
      const file = here(p.file, 'a project file');
      if (!PROJECT_FILE_NAME.test(paths.basename(file))) throw new Error(`Rojo serves only a .project.json or .project.jsonc file, not ${paths.basename(file)}`);
      const address = p.address ?? ROJO_SERVE_ADDRESS;
      if (address !== ROJO_SERVE_ADDRESS) throw new Error(`Rojo on this machine listens on ${ROJO_SERVE_ADDRESS} only, never '${String(address).slice(0, 64)}'`); // not-a-rule: how much of a bad value an error quotes
      const port = portOf(p.port);
      const logPath = logFile(p.log);
      let isFile = false;
      try { isFile = (await fs.promises.stat(file)).isFile(); } catch { /* gone */ }
      if (!isFile) return { error: 'the project file is gone', logDir };
      fs.mkdirSync(logDir, { recursive: true });
      const pid = await serve(file, port, logPath);
      started.add(pid);
      log(`started Rojo for ${file} on ${ROJO_SERVE_ADDRESS}:${port} (pid ${pid}), its output in ${logPath}`);
      return { pid, logDir };
    },
    'rojo.check': async (p) => {
      const pid = p.pid == null || p.pid === 0 ? null : pidOf(p.pid);
      const port = portOf(p.port);
      const logPath = p.log == null || p.log === '' ? null : logFile(p.log);
      const file = p.file == null ? null : here(p.file, 'a project file');
      if (file && !PROJECT_FILE_NAME.test(paths.basename(file))) throw new Error('rojo.check needs a .project.json or .project.jsonc file.');
      const server = await processes.probe(port, ROJO_SERVE_ADDRESS);
      if (file) await fs.promises.readFile(file).catch(() => {}); // the first touch; projectPlaceIds then never waits for macOS
      return { alive: pid ? processes.alive(pid) : false, server: server ?? null, last: logPath ? lastLine(logPath) : null, logDir,
        ...(file ? { placeIds: projectPlaceIds(file) } : {}) };
    },
    'rojo.isRojo': async (p) => {
      const pid = pidOf(p.pid);
      return { rojo: await processes.isRojo(pid), alive: processes.alive(pid) };
    },
    'rojo.kill': async (p) => {
      const pid = pidOf(p.pid);
      const ours = started.has(pid);
      // Never a process that is not Rojo (a pid reused after a reboot); without the rule, still only one this app started.
      if (!(await processes.isRojo(pid)) && (ROJO_KILL_ONLY_REAL_ROJO || !ours)) {
        throw new Error(`pid ${pid} is not a Rojo process on this machine: not stopped (ROJO_KILL_ONLY_REAL_ROJO)`);
      }
      await processes.kill(pid);
      started.delete(pid);
      log(`stopped Rojo (pid ${pid}${ours ? '' : ', started before this app ran'})`);
      return { ok: true };
    },
    'rojo.reveal': async (p) => {
      const folder = here(p.folder, 'a folder');
      let dir = false;
      try { dir = (await fs.promises.stat(folder)).isDirectory(); } catch { /* not there */ }
      if (!dir) return { ok: false };
      await reveal(osName, folder);
      return { ok: true };
    },
    'rojo.picker.detect': async (p) => {
      const folders = (Array.isArray(p.folders) ? p.folders : []).map(folderOf);
      return { os: osName, home, files: await findHere(folders, home, osName) };
    },
    'rojo.picker.list': async (p) => {
      const dir = paths.resolve(here(p.dir, 'a folder'));
      return { home, ...(await listHere(dir, { home, osName, anywhere: p.anywhere === true })) };
    },
    'rojo.picker.clone': async (p) => {
      const url = String(p.url ?? '').trim();
      if (!isGitUrl(url)) throw new Error('not a git link this app clones: https://…, ssh://… or git@host:owner/repo, with no password or token in it');
      const name = repoName(url);
      if (!name) throw new Error(`can't tell the repo's name from ${url}`);
      if (!run) throw new Error("this app can't run git on this machine");
      const out = await cloneHere({ url, name, folder: folderOf(p.folder), run, git: [...NO_PROMPTS] });
      if (!('error' in out)) log(`cloned ${url} into ${out.dir}`);
      return out;
    },
  };

  return { methods, logDir, os: osName };
}

/** @typedef {ReturnType<typeof createRojoHost>} RojoHost */
