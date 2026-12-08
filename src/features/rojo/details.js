// @ts-check
// A project's details for the Projects drawer (the user 2026-12-07: Open folder, the git branch and last sync in one grey
// line, and its log in the app): which branch its folder is on, its lines in the Rojo sync log, and opening its
// folder in the file browser of the machine that hosts it (Explorer on Windows, Finder on a Mac).
import fs from 'node:fs';
import { spawn } from 'node:child_process';

/**
 * The branch a .git/HEAD names, or a short commit id when it is detached; null when there is none.
 * @param {string|null|undefined} head
 */
export function branchOf(head) {
  const text = String(head ?? '').trim();
  if (!text) return null;
  const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(text);
  if (ref) return ref[1];
  return /^[0-9a-f]{7,}$/i.test(text) ? text.slice(0, 7) : null; // not-a-rule: a short commit id's usual width
}

/**
 * The git branch a folder is on: its .git/HEAD, or, in a git worktree (a .git file "gitdir: <path>"), that path's
 * HEAD. read(file) answers a file's text or null (a folder, a missing file); join is the host's path module.
 * @param {string} folder
 * @param {(file: string) => Promise<string|null>} read
 * @param {{join: (...p: string[]) => string, resolve: (...p: string[]) => string}} paths
 * @returns {Promise<string|null>}
 */
export async function gitBranch(folder, read, paths) {
  if (!folder) return null;
  const dotGit = paths.join(folder, '.git');
  let head = await read(paths.join(dotGit, 'HEAD'));
  if (head == null) {
    const pointer = /^gitdir:\s*(.+)$/m.exec(String((await read(dotGit)) ?? ''));
    if (pointer) head = await read(paths.join(paths.resolve(folder, pointer[1].trim()), 'HEAD'));
  }
  return branchOf(head);
}

/** A file's text on this PC, or null. @param {string} file */
export async function readLocal(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

/**
 * A project's lines in the Rojo sync log (DATA_LOGS_ROJO_SYNC_FILE): the newest `limit` entries that name it (its
 * id in detail.project, or its name in the words), read from the last `bytes` of the file.
 * @param {string|null} file @param {{id: string, name: string}} project @param {{limit: number, bytes: number}} o
 * @returns {{at: string|null, text: string, machine: string|null}[]}
 */
export function syncLogLines(file, project, { limit, bytes }) {
  if (!file) return [];
  let text = '';
  try {
    const size = fs.statSync(file).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
    text = buf.toString('utf8');
  } catch { return []; }
  /** @type {{at: string|null, text: string, machine: string|null}[]} */
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    /** @type {*} */ let e;
    try { e = JSON.parse(line); } catch { continue; } // the tail's first line may be cut
    const words = String(e.message ?? e.summary ?? '');
    const mine = e.detail?.project === project.id || e.project === project.id || (project.name && words.includes(project.name));
    if (mine) out.push({ at: e.at ?? e.ts ?? null, text: words, machine: e.machine ?? null });
  }
  return out.slice(-limit);
}

/**
 * The command that shows a folder in this PC's file browser.
 * @param {'windows'|'mac'} os @param {string} folder @returns {[string, string[]]}
 */
export function revealCommand(os, folder) {
  return os === 'windows' ? ['explorer.exe', [folder]] : ['open', [folder]];
}

/**
 * Shows a folder on this PC (detached: Explorer's own exit code means nothing).
 * @param {'windows'|'mac'} os @param {string} folder
 */
export async function revealOnThisPc(os, folder) {
  if (!fs.existsSync(folder)) throw new Error(`the folder ${folder} is not there`);
  const [command, args] = revealCommand(os, folder);
  // Explorer / Finder is the window the user asked for: windowsHide false on purpose (true would start it hidden).
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: false });
  child.on('error', () => { /* nothing to report: the dashboard already said it asked */ });
  child.unref();
}
