// @ts-check
// What of this PC no other PC may have: files that sign somebody in (docs/EVERY-PC.md "Files with sign-ins"). The PC that has
// the file decides, by where the file really is, before the first byte leaves it: an app for its own disk (shareHost.js), and
// the hub for its own. Four checks, and one is enough to refuse:
//
//   kind     a tool that takes pictures opens only pictures (filesWorker.js shareOpen)
//   place    where programs keep their own data: AppData, ProgramData and Windows; Library and the system's folders on a Mac; and
//            what a home folder has with a dot before its name. Let through there: the temp folder, checkouts of projects registered
//            in the gateway, and the folders of devices.files.readAnyway
//   name     .env, key files, .git and the like, wherever they are
//   content  a text that has a known form of a key or a token in it (signInIn)
//
// It stops mistakes and the usual places. What it can't catch is listed in docs/EVERY-PC.md.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fill } from '../core/text.js';
import { atHome, fold, real, realOf, within } from './realPath.js';
import {
  DEVICES_SHARE_CLOSED_FOLDER_NAMES, DEVICES_SHARE_CLOSED_NAMES, DEVICES_SHARE_HOME_DATA, DEVICES_SHARE_ORDINARY_EXTENSIONS, DEVICES_SHARE_REFUSED_TEXT,
  DEVICES_SHARE_SIGN_IN_FORMS, DEVICES_SHARE_SYSTEM_FOLDERS, DEVICES_SHARE_WHY_TEXT,
} from '../constants/devices.js';

/**
 * @typedef {object} SharedList  what the hub says about one PC's files, for every other PC
 * @property {string[]} off            PCs whose agents may not read here (devices.files.noReading)
 * @property {string[]} readAnyway     devices.files.readAnyway
 * @property {string[]} closedFolders  devices.files.closedFolders
 * @property {string[]} closedNames    devices.files.closedNames
 * @property {string[]} projects       the folders of the projects registered on it
 * @typedef {'data'|'folder'|'name'|'place'|'content'} Why
 * @typedef {{platform: string, home: string, temp: string[], systemFolders: string[]}} System
 */

/** A variable of the system. A thread has a copy of them, in which upper and lower case differ on Windows too. @param {string} name @returns {string} */
function variable(name) {
  const value = Object.entries(process.env).find(([n]) => n.toLowerCase() === name.toLowerCase())?.[1];
  if (!value) throw new Error(`This PC does not say where its folder ${name} is, so nothing can be read for another PC.`);
  return value;
}

/** @returns {System} */
export function thisSystem() {
  const { platform } = process;
  const named = (/** @type {readonly string[]} */ all) => all.map((f) => (f.startsWith('%') ? variable(f.slice(1)) : f));
  const folders = /** @type {Record<string, readonly string[]>} */ (DEVICES_SHARE_SYSTEM_FOLDERS);
  return { platform, home: os.homedir(), temp: [os.tmpdir(), ...(platform === 'win32' ? [] : ['/tmp'])], systemFolders: named(folders[platform] ?? folders.other) };
}

/** A path as the disk has it, or as it is written where the disk can't say. One on another computer stays as written: nothing there is opened, and asking takes long. @param {string} p */
function realOr(p) {
  const at = path.normalize(p);
  if (at.startsWith('\\\\')) return at;
  try { return real(at); } catch { return at; }
}
/** Folders that let something through, as they are here; one that is none here (another system's) is left out. @param {string[]} given */
const foldersOf = (given) => given.flatMap((f) => { try { return [realOf(f)]; } catch { return []; } });

/** A name or a pattern with * for anything. @param {string} pattern */
const matcher = (pattern) => new RegExp(`^${pattern.trim().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i');
const FOLDER_NAMES = DEVICES_SHARE_CLOSED_FOLDER_NAMES.map(matcher);
const FILE_NAMES = DEVICES_SHARE_CLOSED_NAMES.map(matcher);

/** What is at a path, null when this PC won't say. @param {string} at */
const statOf = (at) => { try { return fs.statSync(at, { throwIfNoEntry: false }) ?? null; } catch { return null; } };

/** The checkout a folder is in: its top folder, and the .git folder that all its worktrees share. @param {string} dir @returns {{top: string, common: string}|null} */
function checkoutOf(dir) {
  for (let top = dir; ; top = path.dirname(top)) {
    const git = path.join(top, '.git');
    const s = statOf(git);
    if (s?.isDirectory()) return { top, common: real(git) };
    if (s?.isFile()) {
      try {
        const own = path.resolve(top, /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(git, 'utf8'))?.[1] ?? '');
        // The repository has to know this worktree too: a .git file alone can say anything.
        if (fold(real(fs.readFileSync(path.join(own, 'gitdir'), 'utf8').trim())) !== fold(real(git))) return null;
        return { top, common: real(path.resolve(own, fs.readFileSync(path.join(own, 'commondir'), 'utf8').trim())) };
      } catch { return null; }
    }
    if (path.dirname(top) === top) return null;
  }
}

/**
 * @param {{list: SharedList, dataDir: string, results?: string[], writing?: boolean, system?: System}} o  dataDir: the gateway's own, closed but for
 *   results; writing: the folders that may be read anyway don't count
 */
export function createClosedPlaces({ list, dataDir, results = [], writing = false, system = thisSystem() }) {
  const windows = system.platform === 'win32';
  const own = realOr(dataDir);
  const open = results.map(realOr);
  const readAnyway = writing ? [] : foldersOf(list.readAnyway);
  // However it was written, and also while its disk is not there: a folder the user closed is never left out.
  const closed = list.closedFolders.map((f) => realOr(path.resolve(atHome(f.trim()))));
  const names = list.closedNames.filter((n) => n.trim()).map(matcher);
  const temp = system.temp.map(realOr);
  const users = path.dirname(realOr(system.home));
  const systemFolders = system.systemFolders.map(realOr);
  const homeData = /** @type {Record<string, readonly string[]>} */ (DEVICES_SHARE_HOME_DATA)[system.platform] ?? [];
  const isData = (/** @type {string} */ name) => homeData.some((n) => fold(n) === fold(name));
  /** @type {{folder: string, common: string|null}[]|null} */
  let registered = null;
  /** Checkouts by folder: a run asks for thousands of files in a few. @type {Map<string, ReturnType<typeof checkoutOf>>} */
  const checkouts = new Map();
  const checkoutAt = (/** @type {string} */ dir) => { if (!checkouts.has(dir)) checkouts.set(dir, checkoutOf(dir)); return checkouts.get(dir) ?? null; };
  const projects = () => (registered ??= foldersOf(list.projects).map((f) => ({ folder: f, common: checkoutAt(f)?.common ?? null })));

  /** The folder of programs' own data a path is in, null: none. @param {string} at */
  function dataFolderOf(at) {
    const inSystem = systemFolders.find((f) => within(f, at));
    if (inSystem) return inSystem;
    if (within(users, at)) {
      const [user, first] = path.relative(users, at).split(path.sep);
      if (first && (first.startsWith('.') || isData(first))) return path.join(users, user, first);
    }
    if (!windows) return null;
    // Another Windows' or a backup's, on any drive.
    const drive = within(path.dirname(users), at) ? path.dirname(users) : path.parse(at).root;
    const parts = path.relative(drive, at).split(path.sep);
    const i = parts.findIndex(isData);
    return i < 0 ? null : path.join(drive, ...parts.slice(0, i + 1));
  }

  /** Whether something in a folder of programs' data is let through. @param {string} at @param {string} folder */
  function letThrough(at, folder) {
    if (readAnyway.some((f) => within(f, at))) return true;
    // Only what lies deeper than that folder: a home folder, or .config itself, that somebody keeps in git opens nothing.
    const below = (/** @type {string} */ top) => within(folder, top) && fold(folder) !== fold(top) && within(top, at);
    if (temp.some(below)) return true;
    if (projects().some((r) => r.common === null && below(r.folder))) return true;
    const isFolder = statOf(at)?.isDirectory() === true;
    // Every checkout around it, not only the nearest: a package inside a project may have a .git of its own.
    for (let dir = isFolder ? at : path.dirname(at); within(folder, dir) && fold(dir) !== fold(folder); dir = path.dirname(dir)) {
      const around = checkoutAt(dir);
      if (around && below(around.top) && projects().some((r) => r.common !== null && fold(r.common) === fold(around.common))) return true;
    }
    return false;
  }

  return {
    /** Why a real path is closed to other PCs, null when it is not. @param {string} at @returns {Why|null} */
    why(at) {
      const result = open.some((f) => within(f, at));
      if (!result && within(own, at)) return 'data';
      if (closed.some((f) => within(f, at))) return 'folder';
      // Windows drops dots and spaces at the end of a name it creates.
      const parts = at.split(path.sep).map((p) => (windows ? p.replace(/[. ]+$/, '') : p)).filter(Boolean);
      const last = parts.at(-1) ?? '';
      const ordinary = DEVICES_SHARE_ORDINARY_EXTENSIONS.some((e) => last.toLowerCase().endsWith(e));
      if (parts.some((p) => FOLDER_NAMES.some((n) => n.test(p)) || names.some((n) => n.test(p))) || (!ordinary && FILE_NAMES.some((n) => n.test(last)))) return 'name';
      if (result) return null;
      const folder = dataFolderOf(at);
      return folder !== null && !letThrough(at, folder) ? 'place' : null;
    },
    /** The registered projects' folders that are checkouts of the same repository as a folder. @param {string} dir a real path @returns {string[]} */
    registeredWith(dir) { const c = checkoutAt(dir)?.common; return c ? projects().filter((r) => r.common !== null && fold(r.common) === fold(c)).map((r) => r.folder) : []; },
    /** A checkout that a registered project leads to: its repository's checkouts count as that project's. @param {string} dir a real path */
    alsoRegistered(dir) { const c = checkoutAt(dir)?.common; if (c) projects().push({ folder: dir, common: c }); },
    /** @param {string} at a real path @param {string} [given] as it was written */
    check(at, given = at) { const why = this.why(at); if (why) throw closedError(why, given); },
  };
}

/** What whoever asked is told: the file and the reason, never what was found. @param {Why} why @param {string} given */
export const closedError = (why, given) => Object.assign(new Error(fill(DEVICES_SHARE_REFUSED_TEXT, { path: given, why: DEVICES_SHARE_WHY_TEXT[why] })), { fault: 'yours' });

const FORMS = new RegExp(DEVICES_SHARE_SIGN_IN_FORMS.join('|'));
const SCAN_BYTES = 1 << 20; // not-a-rule: read buffer
const OVERLAP = 4096; // not-a-rule: a form that lies across two reads is whole in the second
const SAMPLE = 4096; // not-a-rule: enough to see that a text has a zero in every second byte
const WIDE = 4; // not-a-rule: one byte in four is zero: two bytes a letter

/** Whether an open file has a sign-in in it, all of it read. @param {number} fd @returns {boolean} */
export function signInIn(fd) {
  const buffer = Buffer.allocUnsafe(OVERLAP + SCAN_BYTES);
  let kept = 0;
  for (let at = 0; ;) {
    const n = fs.readSync(fd, buffer, kept, SCAN_BYTES, at);
    if (!n) return false;
    at += n;
    const part = buffer.subarray(0, kept + n);
    const text = part.toString('latin1');
    if (FORMS.test(text)) return true;
    // A text of Windows' own programs has two bytes a letter.
    const sample = text.slice(0, SAMPLE);
    if (sample.split('\0').length - 1 > sample.length / WIDE && FORMS.test(text.replaceAll('\0', ''))) return true;
    kept = Math.min(OVERLAP, part.length);
    buffer.copyWithin(0, part.length - kept, part.length);
  }
}
