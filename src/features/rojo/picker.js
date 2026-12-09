// @ts-check
// The "Host a Rojo project here" picker (dashboard/views/hostRojo.js, the
// Devices side panel): what it offers on one machine, read-only, and the one
// real action it has, cloning a pasted git link there.
//
//   detect  the machine's recent projects (the gateway's own list for that
//           machine, then ROJO_PICKER_RECENT_FILE) and the project files found
//           under its folders (rojo.picker.folders, else ROJO_PICKER_PROJECT_FOLDERS; bounded by
//           ROJO_PICKER_SCAN_DEPTH, _SCAN_MAX and _SCAN_MAX_FOLDERS)
//   list    one folder's sub-folders and project files, for autocomplete
//           (ROJO_PICKER_LIST_MAX), inside the machine's home only unless it is
//           a known project's folder (ROJO_PICKER_HOME_ONLY)
//   clone   `git clone` of a link (ROJO_PICKER_GIT_URL_PATTERN) into
//           the machine's first project folder/<repo> (rojo.picker.folders),
//           then the project files in it
//
// The hub reads its own disk (fs); a machine paired by code has its app do the
// same on its own disk (Host kind 'device': rojo.picker.detect/list/clone,
// devices/rojoHost.js, with findHere/listHere/cloneHere below, a Windows PC or
// a Mac); another machine (a Mac over its SSH link, as remote.js) answers short
// sh commands through the injected process runner. A clone always goes through
// a process runner (git), the hub's or the app's. Every sh command starts with
// `: rojo-<what>` like remote.js's; only sh-quoted paths and a link that
// matched the pattern reach a command.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MARK, extractResult, shQuote, sshVia } from '../../machines/hosts/common.js';
import { checkHostPath, checkRemotePath } from './remote.js';
import { projectNameFromFile } from './projects.js';
import {
  ROJO_PICKER_CLONE_TIMEOUT_MS, ROJO_PICKER_GIT_URL_PATTERN, ROJO_PICKER_HOME_ONLY, ROJO_PICKER_LIST_MAX,
  ROJO_PICKER_PROJECT_FOLDERS, ROJO_PICKER_RECENT_FILE, ROJO_PICKER_RECENT_MAX, ROJO_PICKER_SCAN_DEPTH, ROJO_PICKER_SCAN_MAX,
  ROJO_PICKER_SCAN_MAX_FOLDERS, ROJO_PICKER_SKIP_FOLDERS, ROJO_REMOTE_CALL_TIMEOUT_MS, ROJO_REMOTE_PATH,
} from '../../constants/rojo.js';
import { writeFileAtomic } from '../../core/files.js';

/** A Rojo project file's name. */
export const PROJECT_FILE_NAME = /\.project\.jsonc?$/i;
const GIT_URL = new RegExp(ROJO_PICKER_GIT_URL_PATTERN);
/** A repo folder name a clone may make: no separators, no leading dot or dash. */
const REPO_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/; // not-a-rule: character classes

/**
 * @typedef {{kind: 'local', os: 'windows'|'mac', home: string}|{kind: 'ssh', os: 'mac', via: (script: string) => [string, string[]]}
 *   |{kind: 'device', os: 'windows'|'mac', call: import('./deviceHost.js').AppCall}} Host
 *   device: a machine paired by code, whose app answers rojo.picker.* on its own disk
 * @typedef {{name: string, projectPath: string, folder: string, id?: string, state?: string, known?: boolean}} Offered
 * @typedef {{name: string, kind: 'dir'|'project'}} Entry
 */

/** A link the picker clones: the pattern, no credentials. @param {*} text */
export function isGitUrl(text) {
  const t = String(text ?? '').trim();
  return GIT_URL.test(t) && !/^https:\/\/[^/]*@/.test(t);
}

/** The repo's folder name a link clones into ('Hollow-Game' for …/Hollow-Game.git), or null. @param {string} url */
export function repoName(url) {
  const last = String(url).trim().replace(/\/+$/, '').split(/[/:]/).pop() ?? '';
  const name = last.replace(/\.git$/i, '');
  return REPO_NAME.test(name) && name !== '.' && name !== '..' ? name : null;
}

/** '~/x' below home, in that machine's path style. @param {string} folder @param {string} home @param {'windows'|'mac'} osName */
export function expand(folder, home, osName) {
  const p = osName === 'windows' ? path.win32 : path.posix;
  return folder === '~' ? home : folder.startsWith('~/') ? p.join(home, ...folder.slice(2).split('/')) : folder;
}

/** Whether `child` is `parent` or inside it (case-insensitive on Windows). @param {string} child @param {string} parent @param {'windows'|'mac'} osName */
export function inside(child, parent, osName) {
  const p = osName === 'windows' ? path.win32 : path.posix;
  const fold = (/** @type {string} */ s) => (osName === 'windows' ? s.toLowerCase() : s);
  const rel = p.relative(fold(parent), fold(child));
  return rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel));
}

/** The folder's parent, or null at a root. @param {string} dir @param {'windows'|'mac'} osName */
function parentOf(dir, osName) {
  const p = osName === 'windows' ? path.win32 : path.posix;
  const up = p.dirname(dir);
  return up === dir ? null : up;
}

/** A sh line that prints `<MARK>{...}`; values are sh expressions inside double quotes. @param {Record<string, string>} fields */
const answer = (fields) => `printf '%s\\n' "${MARK}{${Object.entries(fields).map(([k, v]) => `\\"${k}\\":${v}`).join(',')}}"`;
/** A sh expression's output as a base64 JSON string. @param {string} expr */
const b64Of = (expr) => `\\"$(${expr} | base64 | tr -d '\\n')\\"`;

/** The find expression for project files below "$r", bounded (sh). @param {string} root @param {number} levels */
function findProjects(root, levels) {
  const skip = ['.*', ...ROJO_PICKER_SKIP_FOLDERS].map((n) => `-name ${shQuote(n)}`).join(' -o ');
  // -mindepth 1 so the starting folder itself is never pruned by a name rule.
  return `find ${root} -mindepth 1 -maxdepth ${levels + 1} \\( -type d \\( ${skip} \\) -prune \\) -o -type f \\( -name '*.project.json' -o -name '*.project.jsonc' \\) -print 2>/dev/null`;
}

/** A folder for a sh line: '~' and '~/x' below "$HOME", anything else quoted. @param {string} f */
const shFolder = (f) => (f === '~' ? '"$HOME"' : f.startsWith('~/') ? `"$HOME"/${shQuote(f.slice(2))}` : shQuote(f));

/** The scripts, exported for tests and for people reading Activity. */
export const scripts = {
  /** The project files under the machine's folders (with each file's "name" field), and the home folder. @param {string[]} [folders] */
  find: (folders = ROJO_PICKER_PROJECT_FOLDERS.mac) => [
    ': rojo-find',
    `r=$(for f in ${folders.map(shFolder).join(' ')}; do [ -d "$f" ] && ${findProjects('"$f"', ROJO_PICKER_SCAN_DEPTH)}; done | head -n ${ROJO_PICKER_SCAN_MAX})`,
    `m=$(printf '%s\\n' "$r" | while IFS= read -r f; do [ -n "$f" ] || continue; n=$(sed -n 's/^[[:space:]]*"name"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' "$f" 2>/dev/null | head -n 1); printf '%s\\t%s\\n' "$f" "$n"; done)`,
    answer({ home: b64Of('printf %s "$HOME"'), b64: b64Of('printf %s "$m"') }),
  ].join('; '),
  /** One folder's entries: d/<name> for a folder, f/<name> for a project file. @param {string} dir @param {boolean} anywhere */
  list: (dir, anywhere) => [
    `: rojo-ls any=${anywhere ? 1 : 0}`,
    `d=${shQuote(checkRemotePath(dir))}`,
    `case "$d" in "$HOME"|"$HOME"/*) ;; *) if [ ${anywhere ? 1 : 0} = 0 ]; then ${answer({ outside: 'true', home: b64Of('printf %s "$HOME"') })}; exit 0; fi ;; esac`,
    `if [ ! -d "$d" ]; then ${answer({ missing: 'true', home: b64Of('printf %s "$HOME"') })}; exit 0; fi`,
    `cd "$d" 2>/dev/null || { ${answer({ denied: 'true', home: b64Of('printf %s "$HOME"') })}; exit 0; }`,
    `e=$(for x in .[!.]* * ; do [ -e "$x" ] || continue; if [ -d "$x" ]; then printf 'd/%s\\n' "$x"; else case "$x" in *.project.json|*.project.jsonc) printf 'f/%s\\n' "$x" ;; esac; fi; done | head -n ${ROJO_PICKER_LIST_MAX + 1})`,
    answer({ home: b64Of('printf %s "$HOME"'), b64: b64Of('printf %s "$e"') }),
  ].join('; '),
  /** git clone into the clone folder (the machine's first), then its project files. @param {string} url @param {string} name @param {string} [folder] */
  clone: (url, name, folder = ROJO_PICKER_PROJECT_FOLDERS.mac[0]) => {
    const base = shFolder(folder);
    return [
      `: rojo-clone name=${shQuote(name)}`,
      `d=${base}/${shQuote(name)}`,
      `if [ -e "$d" ]; then ${answer({ exists: 'true', dir: b64Of('printf %s "$d"') })}; exit 0; fi`,
      `mkdir -p ${base}`,
      `PATH="${ROJO_REMOTE_PATH}:$PATH"; export PATH`,
      // No terminal and no prompts: a private repo the machine can't read fails with git's own words.
      `if ! o=$(GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND='ssh -o BatchMode=yes' git clone --quiet -- ${shQuote(url)} "$d" 2>&1 < /dev/null); then ${answer({ error: b64Of('printf %s "$o" | tail -n 3') })}; exit 0; fi`,
      `r=$(${findProjects('"$d"', ROJO_PICKER_SCAN_DEPTH - 1)} | head -n ${ROJO_PICKER_SCAN_MAX})`,
      answer({ dir: b64Of('printf %s "$d"'), b64: b64Of('printf %s "$r"') }),
    ].join('; ');
  },
};

/** base64 text from a script's answer. @param {*} value */
const unb64 = (value) => Buffer.from(String(value ?? ''), 'base64').toString('utf8');
/** Non-empty lines. @param {string} text */
const lines = (text) => text.split(/\r?\n/).filter(Boolean);

/**
 * Walks the hub's folders for project files, bounded: files in the folders up
 * to `levels` below each root (and in the roots themselves with `top`).
 * @param {string[]} roots @param {number} levels @param {{max: number, maxFolders: number, top?: boolean}} limits
 * @returns {Promise<string[]>}
 */
async function walk(roots, levels, { max, maxFolders, top = false }) {
  /** @type {string[]} */
  const found = [];
  let opened = 0;
  /** @type {[string, number][]} */
  const queue = roots.map((r) => [r, 0]);
  while (queue.length && found.length < max && opened < maxFolders) {
    const [dir, depth] = /** @type {[string, number]} */ (queue.shift());
    opened += 1;
    /** @type {fs.Dirent[]} */
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (e.isFile() && PROJECT_FILE_NAME.test(e.name) && (depth > 0 || top)) found.push(path.join(dir, e.name));
      else if (e.isDirectory() && depth < levels &&!e.name.startsWith('.') && !ROJO_PICKER_SKIP_FOLDERS.includes(e.name)) queue.push([path.join(dir, e.name), depth + 1]);
      if (found.length >= max) break;
    }
  }
  return found;
}

// ------------------------------------------------------------ on this machine's own disk (the hub, or a paired app)

/**
 * The project files under a machine's folders on this machine's disk (each with its file's "name"), bounded as walk.
 * @param {readonly string[]} folders '~', '~/x' or absolute @param {string} home @param {'windows'|'mac'} osName
 * @returns {Promise<{file: string, name: string|null}[]>}
 */
export async function findHere(folders, home, osName) {
  const found = await walk(folders.map((f) => expand(f, home, osName)), ROJO_PICKER_SCAN_DEPTH, { max: ROJO_PICKER_SCAN_MAX, maxFolders: ROJO_PICKER_SCAN_MAX_FOLDERS, top: true });
  return found.map((file) => ({ file, name: projectNameFromFile(file) }));
}

/**
 * One folder's entries on this machine's disk: d/<name> for a folder, f/<name> for a project file. Outside the home
 * folder only with anywhere (a known project's folder), while ROJO_PICKER_HOME_ONLY holds.
 * @param {string} dir absolute, resolved @param {{home: string, osName: 'windows'|'mac', anywhere: boolean}} o
 * @returns {Promise<{outside: true}|{unreadable: true, missing: boolean}|{entries: string[]}>}
 */
export async function listHere(dir, { home, osName, anywhere }) {
  if (ROJO_PICKER_HOME_ONLY && !anywhere && !inside(dir, home, osName)) return { outside: true };
  /** @type {fs.Dirent[]} */
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) {
    const code = /** @type {*} */ (e)?.code;
    return { unreadable: true, missing: code === 'ENOENT' || code === 'ENOTDIR' };
  }
  return { entries: entries.flatMap((e) => (e.isDirectory() ? [`d/${e.name}`] : e.isFile() && PROJECT_FILE_NAME.test(e.name) ? [`f/${e.name}`] : [])) };
}

/**
 * git clone of a checked link into folder/<repo> on this machine's disk, through the process runner, then the project
 * files in it. Never over an existing folder. Never throws.
 * @param {{url: string, name: string, folder: string, run: import('../../machines/hosts/common.js').Run, on?: string, git?: string[]}} o
 *   url: isGitUrl already; name: repoName(url); on: the machine, for the words; git: options before `clone` (the app's
 *   no-prompt settings)
 * @returns {Promise<{dir: string, files: string[]}|{error: string, exists?: boolean, dir?: string}>}
 */
export async function cloneHere({ url, name, folder, run, on = '', git = [] }) {
  const dir = path.join(folder, name);
  if (fs.existsSync(dir)) return { error: `${name} is already in ${folder}.`, exists: true, dir };
  try { fs.mkdirSync(folder, { recursive: true }); } catch (e) { return { error: `Could not make ${folder}: ${e instanceof Error ? e.message : e}` }; }
  /** @type {import('../../machines/hosts/common.js').RunResult} */
  let r;
  try { r = await run('git', [...git, 'clone', '--quiet', '--', url, dir], { timeoutMs: ROJO_PICKER_CLONE_TIMEOUT_MS }); } catch (e) {
    return { error: `Could not run git${on ? ` on '${on}'` : ''}: ${e instanceof Error ? e.message : e}` };
  }
  if (r.code !== 0 || r.problem) {
    const why = [r.problem, String(r.stderr ?? '').trim().split(/\r?\n/).slice(-3).join(' ')].filter(Boolean).join('; '); // not-a-rule: git's last lines
    return { error: `The clone failed: ${why || `git exited with code ${r.code}`}` };
  }
  return { dir, files: await walk([dir], ROJO_PICKER_SCAN_DEPTH - 1, { max: ROJO_PICKER_SCAN_MAX, maxFolders: ROJO_PICKER_SCAN_MAX_FOLDERS, top: true }) };
}

/**
 * @param {object} o
 * @param {() => string|null} o.hub                          the hub's machine id
 * @param {(machine: string) => Host|{error: string, notFound?: boolean}} o.host  how to reach a machine (index.js)
 * @param {() => *[]} o.projects                             the gateway's projects (projects.list())
 * @param {import('../../core/activity.js').Activity} o.activity
 * @param {import('../../machines/hosts/common.js').Run} [o.run]  the process runner (clones; another machine's commands)
 * @param {string} o.dataDir
 * @param {(machine: string) => string[]} [o.folders]  the machine's rojo.picker.folders; empty: ROJO_PICKER_PROJECT_FOLDERS for its OS
 * @param {() => number} [o.now]
 */
export function createPicker({ hub, host, projects, activity, run, dataDir, folders: ownFolders = () => [], now = Date.now }) {
  /** Where to look on a machine, the first also where to clone. @param {string} machine @param {'windows'|'mac'} osName @returns {readonly string[]} */
  const foldersOf = (machine, osName) => {
    const own = (ownFolders(machine) ?? []).map((f) => String(f ?? '').trim()).filter(Boolean);
    return own.length ? own : ROJO_PICKER_PROJECT_FOLDERS[osName];
  };
  const recentFile = path.join(dataDir, ROJO_PICKER_RECENT_FILE);
  /** Machine + folder pairs already refused once this run (one Decision each). @type {Set<string>} */
  const refusedOnce = new Set();

  /** @returns {Record<string, {projectPath: string, name: string, at: number}[]>} */
  function readRecent() {
    try {
      const raw = JSON.parse(fs.readFileSync(recentFile, 'utf8'));
      return raw && typeof raw.machines === 'object' && raw.machines ? raw.machines : {};
    } catch { return {}; }
  }

  /** Remembers a project added on a machine (newest first, ROJO_PICKER_RECENT_MAX each). @param {string} machine @param {{projectPath: string, name: string}} project */
  function remember(machine, project) {
    if (!project?.projectPath) return;
    const all = readRecent();
    const list = (all[machine] ?? []).filter((r) => r.projectPath !== project.projectPath);
    all[machine] = [{ projectPath: project.projectPath, name: project.name, at: now() }, ...list].slice(0, ROJO_PICKER_RECENT_MAX);
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      writeFileAtomic(recentFile, `${JSON.stringify({ schemaVersion: 1, machines: all }, null, 2)}\n`);
    } catch (e) {
      activity.event({ type: 'rojo', machine, message: `could not remember the project in ${recentFile}: ${e instanceof Error ? e.message : e}` });
    }
  }

  /** The gateway's projects on a machine. @param {string} machine */
  const knownOn = (machine) => projects().filter((p) => (p.machine ?? hub()) === machine);

  /** Runs one script on a machine over SSH and reads its answer; throws with ssh's own words when it can't. @param {Host & {kind: 'ssh'}} h @param {string} script @param {number} [timeoutMs] */
  async function call(h, script, timeoutMs = ROJO_REMOTE_CALL_TIMEOUT_MS) {
    if (!run) throw new Error('the gateway has no process runner');
    const [command, args] = h.via(script);
    const r = await run(command, args, { timeoutMs });
    const stdout = String(r.stdout ?? '');
    if (!stdout.includes(MARK)) throw new Error(r.problem ?? (String(r.stderr || '').trim().split(/\r?\n/).pop() || `exit code ${r.code}`));
    return extractResult(stdout);
  }

  /** An offered project from a path, using its project file's "name" when available. @param {string} file @param {'windows'|'mac'} osName @param {string|null} [ownName] */
  const offered = (file, osName, ownName = null) => {
    const p = osName === 'windows' ? path.win32 : path.posix;
    const folder = p.dirname(file);
    const trimmed = typeof ownName === 'string' && ownName.trim() ? ownName.trim() : null;
    return { name: trimmed || p.basename(folder), file: p.basename(file), projectPath: file, folder };
  };

  /**
   * What the picker opens with on a machine.
   * @param {string} machine
   */
  async function detect(machine) {
    const h = host(machine);
    if ('error' in h) return h;
    /** @type {{file: string, name: string|null}[]} */
    let files;
    /** @type {string} */
    let home;
    try {
      if (h.kind === 'local') {
        home = h.home;
        files = await findHere(foldersOf(machine, h.os), home, h.os);
      } else if (h.kind === 'device') {
        // Its app walks its own disk (devices/rojoHost.js), with this machine's folders.
        const out = await h.call('rojo.picker.detect', { folders: [...foldersOf(machine, h.os)] }, { timeoutMs: ROJO_REMOTE_CALL_TIMEOUT_MS });
        home = String(out?.home ?? '');
        files = (Array.isArray(out?.files) ? out.files : []).filter((/** @type {*} */ f) => typeof f?.file === 'string')
          .map((/** @type {*} */ f) => ({ file: f.file, name: typeof f.name === 'string' && f.name.trim() ? f.name.trim() : null }));
      } else {
        const out = await call(h, scripts.find([...foldersOf(machine, h.os)]));
        home = unb64(out.home);
        files = lines(unb64(out.b64)).map((entry) => {
          const tab = entry.indexOf('\t');
          return tab >= 0 ? { file: entry.slice(0, tab), name: entry.slice(tab + 1).trim() || null } : { file: entry, name: null };
        });
      }
    } catch (e) {
      return { error: `Could not look for projects on '${machine}': ${e instanceof Error ? e.message : e}` };
    }
    const fold = (/** @type {string} */ s) => (h.os === 'windows' ? s.toLowerCase() : s);
    const known = knownOn(machine);
    /** @type {Offered[]} */
    const recent = known.map((p) => ({ ...offered(p.projectPath, h.os, p.name), id: p.id, state: p.state, known: true }));
    const seen = new Set(recent.map((r) => fold(r.projectPath)));
    for (const r of readRecent()[machine] ?? []) {
      if (seen.has(fold(r.projectPath))) continue;
      seen.add(fold(r.projectPath));
      const freshName = h.kind === 'local' ? projectNameFromFile(r.projectPath) : null;
      recent.push(offered(r.projectPath, h.os, freshName || r.name));
    }
    const found = files.filter((f) => !seen.has(fold(f.file))).map((f) => offered(f.file, h.os, f.name));
    const sep = h.os === 'windows' ? '\\' : '/';
    return {
      machine, os: h.os, home, sep,
      cloneFolder: expand(foldersOf(machine, h.os)[0], home, h.os),
      recent, found, truncated: files.length >= ROJO_PICKER_SCAN_MAX,
    };
  }

  /**
   * One folder's sub-folders and project files on a machine.
   * @param {string} machine @param {*} rawDir
   */
  async function list(machine, rawDir) {
    const h = host(machine);
    if ('error' in h) return h;
    const p = h.os === 'windows' ? path.win32 : path.posix;
    let dir = String(rawDir ?? '').trim();
    if (!dir) return { error: 'Name a folder.' };
    /** The home folder: the hub's own, or asked of the machine with the listing. */
    const homeLocal = h.kind === 'local' ? h.home : null;
    if (homeLocal && (dir === '~' || dir.startsWith('~/') || dir.startsWith('~\\'))) dir = p.join(homeLocal, dir.slice(1));
    if (h.kind === 'local') {
      if (!p.isAbsolute(dir)) return { error: `Not a full path on '${machine}'.` };
      dir = p.resolve(dir);
    } else if (h.kind === 'device') {
      // Its own style there (a drive-letter path on Windows); a typed trailing separator lists the same folder.
      try { dir = checkHostPath(dir, h.os).replace(h.os === 'windows' ? /([^:\\/])[\\/]+$/ : /(.)\/+$/, '$1'); } catch { return { error: `Not a full path on '${machine}'.` }; }
    } else {
      // The window expands ~ with the home detect() answered.
      try { dir = checkRemotePath(dir).replace(/(.)\/+$/, '$1'); } catch { return { error: `Not a full path on '${machine}'.` }; }
    }
    const atKnown = knownOn(machine).some((k) => inside(dir, k.folderPath ?? p.dirname(k.projectPath), h.os));
    /** @param {string} home */
    const refuse = (home) => {
      const key = `${machine}\n${dir}`;
      const detail = { machine, dir, home };
      if (refusedOnce.has(key)) return { error: `Outside the home folder on '${machine}'.`, refused: true, reason: 'rojo.ROJO_PICKER_HOME_ONLY', outside: true };
      refusedOnce.add(key);
      const d = activity.decide({ constant: 'rojo.ROJO_PICKER_HOME_ONLY', action: 'refuse', machine, summary: `Did not list ${dir} on '${machine}' for the Rojo picker: it is outside the home folder`, detail });
      return { error: d.forAgent(), refused: true, reason: 'rojo.ROJO_PICKER_HOME_ONLY', outside: true };
    };
    /** @type {string[]} */
    let raw;
    let home = homeLocal ?? '';
    if (h.kind === 'local') {
      const out = await listHere(dir, { home: h.home, osName: h.os, anywhere: atKnown });
      if ('outside' in out) return refuse(h.home);
      if ('unreadable' in out) return { dir, parent: parentOf(dir, h.os), entries: [], missing: out.missing, home };
      raw = out.entries;
    } else if (h.kind === 'device') {
      /** @type {*} */
      let out;
      try {
        out = await h.call('rojo.picker.list', { dir, anywhere: !ROJO_PICKER_HOME_ONLY || atKnown }, { timeoutMs: ROJO_REMOTE_CALL_TIMEOUT_MS });
      } catch (e) {
        return { error: `Could not list ${dir} on '${machine}': ${e instanceof Error ? e.message : e}` };
      }
      home = typeof out?.home === 'string' && out.home ? out.home : home;
      if (out?.outside) return refuse(home);
      if (out?.unreadable) return { dir, parent: parentOf(dir, h.os), entries: [], missing: Boolean(out.missing), home };
      raw = (Array.isArray(out?.entries) ? out.entries : []).map(String).filter((/** @type {string} */ l) => /^[df]\//.test(l));
    } else {
      /** @type {*} */
      let out;
      try {
        out = await call(h, scripts.list(dir, !ROJO_PICKER_HOME_ONLY || atKnown));
      } catch (e) {
        return { error: `Could not list ${dir} on '${machine}': ${e instanceof Error ? e.message : e}` };
      }
      home = unb64(out.home) || home;
      if (out.outside) return refuse(home);
      if (out.missing || out.denied) return { dir, parent: parentOf(dir, h.os), entries: [], missing: Boolean(out.missing), home };
      raw = lines(unb64(out.b64));
    }
    /** @type {Entry[]} */
    const entries = raw.map((l) => ({ kind: /** @type {'dir'|'project'} */ (l.startsWith('d/') ? 'dir' : 'project'), name: l.slice(2) }))
      .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) : a.kind === 'dir' ? -1 : 1));
    return { dir, parent: parentOf(dir, h.os), entries: entries.slice(0, ROJO_PICKER_LIST_MAX), truncated: entries.length > ROJO_PICKER_LIST_MAX, home };
  }

  /**
   * Clones a git link on a machine into its first project folder/<repo>; the
   * caller hosts the project file in it. Never throws.
   * @param {string} machine @param {*} rawUrl
   * @returns {Promise<{dir: string, projects: string[]}|{error: string, exists?: boolean, dir?: string, notFound?: boolean}>}
   */
  async function clone(machine, rawUrl) {
    const url = String(rawUrl ?? '').trim();
    if (!isGitUrl(url)) return { error: 'Paste a git link: https://…, ssh://… or git@host:owner/repo (no password or token in it).' };
    const name = repoName(url);
    if (!name) return { error: `Can't tell the repo's name from ${url}.` };
    const h = host(machine);
    if ('error' in h) return h;
    // A machine paired by code clones with its app's own git; the hub and an SSH machine through this runner.
    if (!run && h.kind !== 'device') return { error: `The gateway has no process runner, so it cannot clone on '${machine}'.` };
    /** @type {string} */
    let dir;
    /** @type {string[]} */
    let files;
    if (h.kind === 'local') {
      const out = await cloneHere({ url, name, folder: expand(foldersOf(machine, h.os)[0], h.home, h.os), run: /** @type {*} */ (run), on: machine });
      if ('error' in out) return out;
      ({ dir, files } = out);
    } else if (h.kind === 'device') {
      /** @type {*} */
      let out;
      try { out = await h.call('rojo.picker.clone', { url, folder: foldersOf(machine, h.os)[0] }, { timeoutMs: ROJO_PICKER_CLONE_TIMEOUT_MS }); } catch (e) {
        return { error: `Could not clone on '${machine}': ${e instanceof Error ? e.message : e}` };
      }
      if (out?.exists) return { error: `${name} is already there.`, exists: true, dir: String(out.dir ?? '') };
      if (out?.error) return { error: String(out.error) };
      dir = String(out?.dir ?? '');
      files = (Array.isArray(out?.files) ? out.files : []).map(String);
    } else {
      /** @type {*} */
      let out;
      try { out = await call(h, scripts.clone(url, name, foldersOf(machine, h.os)[0]), ROJO_PICKER_CLONE_TIMEOUT_MS); } catch (e) {
        return { error: `Could not reach '${machine}' to clone: ${e instanceof Error ? e.message : e}` };
      }
      if (out.exists) return { error: `${name} is already there.`, exists: true, dir: unb64(out.dir) };
      if (out.error !== undefined) return { error: `The clone failed: ${unb64(out.error).trim() || 'git gave no reason'}` };
      dir = unb64(out.dir);
      files = lines(unb64(out.b64));
    }
    const shallowFirst = [...new Set(files)].sort((a, b) => a.split(/[\\/]/).length - b.split(/[\\/]/).length || a.localeCompare(b));
    activity.event({ type: 'rojo', machine, message: `cloned ${url} into ${dir} on '${machine}' (${shallowFirst.length} project file${shallowFirst.length === 1 ? '' : 's'})` });
    return { dir, projects: shallowFirst };
  }

  return { detect, list, clone, remember };
}

/** The hub's OS for the picker's folders. @param {NodeJS.Platform} [platform] @returns {'windows'|'mac'} */
export const hubOs = (platform = process.platform) => (platform === 'win32' ? 'windows' : 'mac');
/** The hub's home folder. */
export const hubHome = () => os.homedir();
