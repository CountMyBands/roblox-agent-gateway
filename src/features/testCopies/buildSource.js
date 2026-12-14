// @ts-check
// publish_place's build source: the files of one pushed commit, laid out so Rojo
// can serve them, never the hub's working folder as it is
// (TEST_COPIES_PUBLISH_REMOTE). A commit does not always hold the whole Rojo
// tree, so the export says exactly what else went in:
//
//   1. the commit's own tree (git read-tree + checkout-index into the export,
//      symlinks written as their target text), after a fetch, and only when the
//      commit is on the remote's default branch;
//   2. each symlink: one into the repo is filled from the export itself; one out
//      of it is filled from the repo it resolves into on this PC, at the pushed
//      tip of the branch checked out there (else its remote's default branch;
//      a repo with no remote: its branch's last commit), or at the commit the
//      caller pinned for it (linked_commits, by its path beside the game's
//      repo or its folder name), and its sha is recorded;
//   3. each $path the project file names (nested project files followed) that
//      the commit lacks, a git-ignored folder such as Packages/, is copied from
//      the project's folder on this PC and listed by name.
//
// Symlinks outside the Rojo tree (no $path names them, an agent's skill folder)
// are left out. A symlink target or a named path that is in none of these fails the build
// with the whole list (TEST_COPIES_PUBLISH_MISSING_TEXT): never a partial tree.
// Nothing in the repos is changed: the commit is read through a separate index
// file, never the checkout's own, and only `git fetch` touches the repos (their
// remote-tracking refs).
import fs from 'node:fs';
import path from 'node:path';
import { execFileOffThread } from '../../core/offThreadExec.js';
import { errorText, fill } from '../../core/text.js';
import {
  TEST_COPIES_PUBLISH_GIT_TIMEOUT_MS, TEST_COPIES_PUBLISH_GIT_MAX_BUFFER_BYTES, TEST_COPIES_PUBLISH_REMOTE,
  TEST_COPIES_PUBLISH_NOT_PUSHED_TEXT, TEST_COPIES_PUBLISH_MISSING_TEXT,
} from '../../constants/testCopies.js';

const SYMLINK_MODE = '120000'; // not-a-rule: git's file mode for a symbolic link
const PROJECT_FILE = /\.project\.jsonc?$/i; // not-a-rule: Rojo's project file name

/**
 * @typedef {(args: string[], o?: {cwd?: string, env?: NodeJS.ProcessEnv}) => Promise<string>} Git
 * @typedef {{repo: string, commit: string, ref: string, pinned: boolean, links: number}} LinkedRepo  repo: its folder beside the game's repo
 * @typedef {object} BuildSource
 * @property {string} dir           the export's folder
 * @property {string} projectFile   the project file inside it
 * @property {string} commit        the full sha exported
 * @property {string} branch        the remote branch it is on (origin/main)
 * @property {LinkedRepo[]} linked  each repo a symlink led out to, with the commit its files came from
 * @property {string[]} fromFolder  named paths the commit lacks, copied from the project's folder on this PC
 */

/** git, off the main thread (APP_EXEC_OFF_MAIN_THREAD), with no window. @type {Git} */
export const runGit = (args, { cwd, env } = {}) => new Promise((resolve, reject) => {
  execFileOffThread('git', args, { cwd, windowsHide: true, timeout: TEST_COPIES_PUBLISH_GIT_TIMEOUT_MS, maxBuffer: TEST_COPIES_PUBLISH_GIT_MAX_BUFFER_BYTES, ...(env ? { env: { ...process.env, ...env } } : {}) },
    (error, stdout, stderr) => (error ? reject(new Error(String(stderr || '').trim() || errorText(error))) : resolve(String(stdout))));
});

/** Whether `inner` is `outer` or below it. @param {string} outer @param {string} inner */
const within = (outer, inner) => {
  const rel = path.relative(outer, inner);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** A path for messages: forward slashes. @param {string} p */
const slashed = (p) => p.split(path.sep).join('/');

/**
 * A repo's toplevel, fetched, and the full sha of a pushed commit (or an error). The game's repo: a commit on its
 * remote's default branch. linked (a repo the game's symlinks lead into): the pushed tip of the branch checked out on
 * this PC (its upstream on the remote), else the remote's default branch, and a wanted commit must be on one of them; a
 * linked repo with no such remote at all gives its checked-out branch's last commit. Never a working folder.
 * @param {Git} git @param {string} top @param {string} wanted a sha or ref; '' means the branch's tip
 * @param {{linked?: boolean}} [o]
 * @returns {Promise<{commit: string, branch: string}|{error: string}>}
 */
async function pushedCommit(git, top, wanted, { linked = false } = {}) {
  const name = path.basename(top);
  const remotes = (await git(['-C', top, 'remote']).catch(() => '')).split(/\s+/).filter(Boolean);
  if (linked && !remotes.includes(TEST_COPIES_PUBLISH_REMOTE)) {
    /** @type {string} */
    let local;
    try { local = (await git(['-C', top, 'symbolic-ref', '--quiet', '--short', 'HEAD'])).trim(); } catch {
      return { error: `${name} has no ${TEST_COPIES_PUBLISH_REMOTE} and no branch checked out, so there is no commit to take its files from` };
    }
    const at = await onBranch(git, top, wanted, [local]);
    if ('error' in at) return { error: fill(TEST_COPIES_PUBLISH_NOT_PUSHED_TEXT, { commit: wanted, repo: name, branch: local }) };
    return { commit: at.commit, branch: `${local} (this PC only: ${name} has no ${TEST_COPIES_PUBLISH_REMOTE})` };
  }
  try { await git(['-C', top, 'fetch', '--quiet', TEST_COPIES_PUBLISH_REMOTE]); } catch (e) {
    return { error: `could not fetch ${TEST_COPIES_PUBLISH_REMOTE} in ${top}: ${errorText(e)}` };
  }
  /** @type {string} */
  let main;
  try {
    main = (await git(['-C', top, 'symbolic-ref', '--quiet', '--short', `refs/remotes/${TEST_COPIES_PUBLISH_REMOTE}/HEAD`])).trim();
  } catch {
    return { error: `${top} does not know ${TEST_COPIES_PUBLISH_REMOTE}'s default branch (run git remote set-head ${TEST_COPIES_PUBLISH_REMOTE} --auto there)` };
  }
  /** @type {string[]} */
  const branches = [main];
  if (linked) {
    const upstream = (await git(['-C', top, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']).catch(() => '')).trim();
    if (upstream.startsWith(`${TEST_COPIES_PUBLISH_REMOTE}/`) && upstream !== main) branches.unshift(upstream);
  }
  const at = await onBranch(git, top, wanted, branches);
  if ('error' in at) return { error: fill(TEST_COPIES_PUBLISH_NOT_PUSHED_TEXT, { commit: wanted, repo: name, branch: branches.join(' or ') }) };
  return at;
}

/**
 * The full sha of wanted (else the first branch's tip), when one of the branches has it.
 * @param {Git} git @param {string} top @param {string} wanted @param {string[]} branches
 * @returns {Promise<{commit: string, branch: string}|{error: true}>}
 */
async function onBranch(git, top, wanted, branches) {
  /** @type {string} */
  let commit;
  try { commit = (await git(['-C', top, 'rev-parse', '--verify', '--quiet', `${wanted || branches[0]}^{commit}`])).trim(); } catch { return { error: true }; }
  for (const branch of branches) {
    try { await git(['-C', top, 'merge-base', '--is-ancestor', commit, branch]); return { commit, branch }; } catch { /* not on this one */ }
  }
  return { error: true };
}

/**
 * Writes a commit's tree into a folder through an index file of its own (the checkout's index is never read or
 * written); symlinks come out as files holding their target. Answers the symlinks' paths (repo-relative, slashes).
 * @param {Git} git @param {string} top @param {string} commit @param {string} dest @returns {Promise<string[]>}
 */
async function checkoutTree(git, top, commit, dest) {
  await fs.promises.mkdir(dest, { recursive: true });
  const index = `${dest}.index`;
  const env = { GIT_INDEX_FILE: index };
  try {
    await git(['-C', top, 'read-tree', commit], { env });
    await git(['-C', top, '-c', 'core.symlinks=false', 'checkout-index', '-a', '-f', `--prefix=${dest}${path.sep}`], { env });
  } finally {
    await fs.promises.rm(index, { force: true }).catch(() => {});
  }
  const listing = await git(['-C', top, 'ls-tree', '-r', '-z', commit]);
  return listing.split('\0').filter(Boolean).map((line) => {
    const [meta, file] = line.split('\t');
    return meta.split(' ')[0] === SYMLINK_MODE ? file : null;
  }).filter((/** @type {string|null} */ f) => f !== null).map(String);
}

/** The repo a path on this PC is in: its toplevel, from the nearest folder that exists. @param {Git} git @param {string} target */
async function repoOf(git, target) {
  let dir = target;
  while (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  try { return path.resolve((await git(['-C', dir, 'rev-parse', '--show-toplevel'])).trim()); } catch { return null; }
}

/**
 * Every $path a project file names, as absolute paths next to that file, following nested project files.
 * @param {string} file @param {Set<string>} [seen] @returns {string[]}
 */
export function namedPaths(file, seen = new Set()) {
  if (seen.has(file)) return [];
  seen.add(file);
  /** @type {*} */
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  /** @type {string[]} */
  const out = [];
  /** @param {*} node */
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (key === '$path') {
        // An optional path ({optional: '...'}) may be absent by design, so only a plain one is required.
        if (typeof value === 'string') out.push(path.resolve(path.dirname(file), value));
      } else if (!key.startsWith('$')) walk(value);
    }
  };
  walk(json.tree);
  const nested = out.filter((p) => PROJECT_FILE.test(p) && fs.existsSync(p));
  return [...out, ...nested.flatMap((p) => namedPaths(p, seen))];
}

/**
 * Exports a pushed commit of the repo holding projectPath, with its linked repos and named paths filled in.
 * @param {{projectPath: string, commit: string, dest: string, linkedCommits?: Record<string, string>, git?: Git}} o
 *   projectPath: the project file in the repo on this PC; dest: an empty folder to write (made); linkedCommits: a
 *   linked repo's path beside the game's repo, or its folder name -> the commit to take its files from (default: the
 *   pushed tip of the branch checked out there, else its remote's default branch)
 * @returns {Promise<BuildSource|{error: string, missing?: string[]}>}
 */
export async function exportBuild({ projectPath, commit, dest, linkedCommits = {}, git = runGit }) {
  const top = await repoOf(git, path.dirname(projectPath));
  if (!top) return { error: `${path.dirname(projectPath)} is not in a git repo, so there is no commit to publish` };
  const pushed = await pushedCommit(git, top, String(commit ?? '').trim());
  if ('error' in pushed) return pushed;
  const symlinks = await checkoutTree(git, top, pushed.commit, dest);
  /** @type {string[]} */
  const missing = [];
  /** @type {Set<string>} symlinks already listed as missing: a named path they are is not listed twice */
  const missingLinks = new Set();
  /** @type {Map<string, LinkedRepo & {top: string, dir: string}>} */
  const linked = new Map();

  const relProject = path.relative(top, projectPath);
  const projectFile = path.join(dest, relProject);
  /** @type {string[]} */
  const fromFolder = [];
  // Each linked repo's checkout sits beside the export until its files are copied in, and goes however the export ends.
  // Only links in the Rojo tree go into the place: one at or below a $path the project names, or above one.
  const tree = fs.existsSync(projectFile) ? namedPaths(projectFile) : [];
  const inTree = (/** @type {string} */ p) => tree.some((named) => within(named, p) || within(p, named));
  try {
    for (const link of symlinks) {
      const placeholder = path.join(dest, ...link.split('/'));
      const target = (await fs.promises.readFile(placeholder, 'utf8')).trim();
      const inRepo = path.resolve(path.dirname(path.join(top, ...link.split('/'))), target);
      await fs.promises.rm(placeholder, { force: true, recursive: true });
      if (!inTree(placeholder)) continue;
      /** @type {string|null} */
      let source = null;
      if (within(top, inRepo)) {
        // A link inside the repo: the export's own copy of its target.
        source = path.join(dest, path.relative(top, inRepo));
      } else {
        const other = await repoOf(git, inRepo);
        if (!other) { missing.push(`${link} -> ${slashed(target)} (in no git repo on this PC)`); missingLinks.add(link); continue; }
        const name = path.basename(other);
        // Named by its path beside the game's repo (Shared/Versions/v2), or by its own folder's name.
        const folder = slashed(path.relative(path.dirname(top), other));
        let repo = linked.get(other);
        if (!repo) {
          const pin = linkedCommits[folder] ?? linkedCommits[name] ?? '';
          const at = await pushedCommit(git, other, pin, { linked: true });
          if ('error' in at) return { error: at.error };
          const dir = `${dest}.linked-${linked.size}`;
          await fs.promises.rm(dir, { recursive: true, force: true });
          repo = { repo: folder, commit: at.commit, ref: pin ? `${pin} (${at.branch})` : at.branch, pinned: Boolean(pin), links: 0, top: other, dir };
          linked.set(other, repo);
          const inner = await checkoutTree(git, other, at.commit, dir);
          if (inner.length) return { error: `${folder} has symlinks of its own (${inner.slice(0, 3).join(', ')}${inner.length > 3 ? ', ...' : ''}); a build follows links one repo deep` };
        }
        repo.links += 1;
        source = path.join(repo.dir, path.relative(other, inRepo));
      }
      if (!fs.existsSync(source)) { missing.push(`${link} -> ${slashed(target)}`); missingLinks.add(link); continue; }
      await fs.promises.cp(source, placeholder, { recursive: true, dereference: true });
    }

    // Named paths the commit and its links lack: from the project's folder on this PC (a git-ignored Packages/).
    if (!fs.existsSync(projectFile)) {
      missing.push(`${slashed(relProject)} (the project file is not in commit ${pushed.commit.slice(0, 10)})`);
    } else {
      for (const named of namedPaths(projectFile)) {
        if (fs.existsSync(named)) continue;
        const rel = path.relative(dest, named);
        if (missingLinks.has(slashed(rel))) continue;
        const onDisk = path.join(top, rel);
        if (!within(dest, named) || !fs.existsSync(onDisk)) { missing.push(slashed(rel)); continue; }
        await fs.promises.mkdir(path.dirname(named), { recursive: true });
        await fs.promises.cp(onDisk, named, { recursive: true, dereference: true });
        fromFolder.push(slashed(rel));
      }
    }
  } finally {
    for (const repo of linked.values()) await fs.promises.rm(repo.dir, { recursive: true, force: true }).catch(() => {});
  }
  if (missing.length) return { error: fill(TEST_COPIES_PUBLISH_MISSING_TEXT, { count: missing.length, list: missing.join('; ') }), missing };
  return {
    dir: dest, projectFile, commit: pushed.commit, branch: pushed.branch,
    linked: [...linked.values()].map(({ repo, commit: c, ref, pinned, links }) => ({ repo, commit: c, ref, pinned, links })),
    fromFolder,
  };
}
