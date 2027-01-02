// @ts-check
// Where a run's code comes from when it is not the project folder as it stands (sources.js):
//
//   change      the base branch as the remote has it now, plus only the files named, from the project folder (one that
//               was deleted there is left out).
//   source_dir  another checkout of the same repo, its uncommitted work included, merged with that branch. A conflict
//               ends the run before anything opens, naming the files.
//   staged_dir  the base branch as for change, plus the code in a folder outside the checkout (staged.js); with change too,
//               each file from one of them.
//   ref         a branch, pull request or commit, with the repos its links lead to at a commit too (gitRefs.js).
//
// No checkout is written to. A fetch in someone's checkout moves its remote branches and FETCH_HEAD, so none is run there:
// the gateway keeps a bare repo of its own per checkout (PLAYTESTS_SCRIPTED_BASES_SUBDIR) that borrows the checkout's
// objects (git alternates) and holds only what it fetched. A source_dir's uncommitted work is read through a copy of its
// index, with every object git writes for it in the run's own folder.
//
// What git ignores but the project uses (its packages folder), and a repo beside the checkout that its links lead to, are in
// no commit. They come from disk: source_dir's own when it has them, else the project folder's, and the answer names those.
// A path that is neither in the commit, nor ignored, nor named in change is missing, never filled in.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  PLAYTESTS_SCRIPTED_BASES_SUBDIR, PLAYTESTS_SCRIPTED_BLOB_BATCH_BYTES, PLAYTESTS_SCRIPTED_EXPORT_SETTLE_PAUSE_MS, PLAYTESTS_SCRIPTED_FETCH_TIMEOUT_MS, PLAYTESTS_SCRIPTED_GIT_MAX_BUFFER_BYTES,
  PLAYTESTS_SCRIPTED_GIT_STOPPED_TEXT, PLAYTESTS_SCRIPTED_GIT_TIMEOUT_MS, PLAYTESTS_SCRIPTED_LINK_HOPS, PLAYTESTS_SCRIPTED_SOURCE_CONFLICT_TEXT, PLAYTESTS_SCRIPTED_SOURCE_FETCH_TEXT,
  PLAYTESTS_SCRIPTED_SOURCE_MISSING_TEXT, PLAYTESTS_SCRIPTED_SOURCE_UNSETTLED_TEXT, PLAYTESTS_SCRIPTED_SOURCE_WHAT_TEXT,
  PLAYTESTS_SCRIPTED_STAGED_BOTH_TEXT, PLAYTESTS_SCRIPTED_STAGED_GONE_TEXT, PLAYTESTS_SCRIPTED_STAGED_LIST, PLAYTESTS_SCRIPTED_STAGED_LIST_WRONG_TEXT,
  PLAYTESTS_SCRIPTED_STAGED_OUTSIDE_TEXT, PLAYTESTS_SCRIPTED_STAGED_UNUSED_TEXT,
} from '../../constants/playtests.js';
import { STUDIO_HOST_INPUT_CHUNK_BYTES, STUDIO_HOST_STDERR_KEEP_CHARS } from '../../constants/launches.js';
import { runOffThread } from '../../core/offThreadExec.js';
import { errorText, fill } from '../../core/text.js';
import { createGitRefs } from './gitRefs.js';
import { diskLayer, each, isIn, isNetwork, sourceError } from './layers.js';
import { namesText } from './scriptList.js';

/**
 * @typedef {import('./layers.js').Layer} Layer
 * @typedef {import('./layers.js').Node} Node
 * @typedef {import('./layers.js').FileNode} FileNode
 * @typedef {import('./layers.js').DirNode} DirNode
 * @typedef {import('./sources.js').Plan} Plan
 * @typedef {{env?: Record<string, string>, input?: Buffer, timeoutMs?: number}} GitOptions
 * @typedef {(args: string[], o?: GitOptions) => Promise<{code: number|null, stdout: Buffer, stderr: string, problem?: string}>} RunGit
 * @typedef {{files: {mode: string, sha: string, rel: string}[], links: Map<string, string>, sized?: Promise<void>}} Listing  a commit's files; links: where each link leads, by its content's hash; sized: once their sizes are known (sizesOf)
 * @typedef {{top: string, common: string}} Checkout  its folder and its shared .git folder
 * @typedef {'disk'|'gone'|{staged: string}} Over  what lies over a commit's file: the project folder's own, none, or a staged one (where it is)
 * @typedef {{layer: Layer, info: (plan: Plan) => Record<string, *>|Promise<Record<string, *>>, done: () => Promise<void>}} Opened
 * @typedef {{gitDir: string, fetch: (url: string, refs: [from: string, to: string][]) => ReturnType<RunGit>}} OwnRepo  the gateway's own repo for a checkout; fetch: refs from a remote into some of its own, all or none
 */

const SECOND = 1000;
const LFS_POINTER = 'version https://git-lfs.github.com/spec/';
/** git's file modes in a tree listing. */
const LINK_MODE = '120000';
const SUBMODULE_MODE = '160000';
/** git's own exit codes end here; Windows' codes for a process that crashed or had no memory to start are far above. */
const GIT_LAST_EXIT_CODE = 255; // not-a-rule: how programs end

/** git, started off the main thread; never asks for a password, never takes a checkout's optional locks. Its time limit counts from its last output: one that is still printing is not hung. @type {RunGit} */
export const runGit = async (args, { env = {}, input, timeoutMs = PLAYTESTS_SCRIPTED_GIT_TIMEOUT_MS } = {}) => /** @type {*} */ (runOffThread(
  { timeoutMs, stallMs: timeoutMs, outputMaxBytes: PLAYTESTS_SCRIPTED_GIT_MAX_BUFFER_BYTES, stderrKeepChars: STUDIO_HOST_STDERR_KEEP_CHARS, inputChunkBytes: STUDIO_HOST_INPUT_CHUNK_BYTES },
  'git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.splitIndex=false', '-c', 'core.untrackedCache=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args],
  { binary: true, timeoutMs, whileSilent: true, ...(input ? { input } : {}), env: { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', ...env } },
));

/** @param {string} rel @returns {string} the folder a repo path is in ('' for the top) */
const parentOf = (rel) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
/** A path as this PC's disk tells files apart. @param {string} s */
const fold = (s) => (process.platform === 'win32' || process.platform === 'darwin' ? s.toLowerCase() : s);
const slashed = (/** @type {string} */ p) => p.replaceAll('\\', '/');

/**
 * A remote's address without how it is reached (https, ssh) or who signs in, so two PCs' clones of one repo compare equal.
 * A folder stays as it is. @param {string} url
 */
export function repoOf(url) {
  const m = /^(?:\w+:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/|(?:[^@/\\]+@)([^:/\\]+):)(.+)$/.exec(url.trim());
  return (m ? `${m[1] ?? m[2]}/${m[3]}` : slashed(url.trim())).replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
}

/**
 * @param {{rules: import('../../rules/registry.js').Registry, dataDir: string, sleep: (ms: number) => Promise<void>, now: () => number, run?: RunGit}} o
 */
export function createGitSources({ rules, dataDir, sleep, now, run: start = runGit }) {
  /**
   * One git command. When the PC was the trouble (no start, no answer in time, a crash) problem says so, in words for the answer.
   * @type {RunGit}
   */
  async function run(args, o) {
    /** @type {Awaited<ReturnType<RunGit>>} */
    const r = await start(args, o).catch((e) => ({ code: null, stdout: Buffer.alloc(0), stderr: '', problem: `it did not start (${errorText(e)})` }));
    const why = r.problem ?? (r.code === null || r.code > GIT_LAST_EXIT_CODE ? `it crashed (exit code ${r.code})` : null);
    return why ? { ...r, problem: fill(PLAYTESTS_SCRIPTED_GIT_STOPPED_TEXT, { why }) } : r;
  }

  /** One git command whose answer may be no, which is the caller's to read; one that gave no answer ends the run. @param {string} what @param {string[]} args @param {GitOptions} [o] */
  async function ask(what, args, o) {
    const r = await run(args, o);
    if (r.problem) throw sourceError(`${what}: ${r.problem}`, 'gateway');
    return r;
  }

  /** One git command whose failure ends the run. @param {string[]} args @param {GitOptions & {what: string, fault?: string}} o */
  async function git(args, { what, fault = 'gateway', ...o }) {
    const r = await run(args, o);
    if (r.code !== 0 || r.problem) throw sourceError(`${what}: ${(r.problem ?? r.stderr.trim()) || `git ended with ${r.code}`}`, r.problem ? 'gateway' : fault);
    return r.stdout.toString('utf8');
  }

  /** @param {string} dir @returns {Promise<Checkout|null>} */
  async function checkoutOf(dir) {
    const r = await ask(`could not look at ${dir}`, ['-C', dir, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir']);
    const [top, common] = r.code === 0 ? r.stdout.toString('utf8').split(/\r?\n/) : [];
    return top && common ? { top: path.resolve(top), common: path.resolve(common) } : null;
  }

  /** The fetches into each of the gateway's own repos, one at a time. @type {Map<string, Promise<unknown>>} */
  const turns = new Map();

  /**
   * Work in the gateway's own repo for a checkout, which is made when it is not there; one at a time in each.
   * @template T @param {Checkout} checkout @param {(repo: OwnRepo) => Promise<T>} work @returns {Promise<T>}
   */
  function withRepo(checkout, work) {
    const gitDir = path.join(dataDir, PLAYTESTS_SCRIPTED_BASES_SUBDIR, `${createHash('sha256').update(checkout.common.toLowerCase()).digest('hex').slice(0, 16)}.git`); // not-a-rule: folder name width
    const go = async () => {
      const create = async () => {
        await fs.promises.rm(gitDir, { recursive: true, force: true });
        await git(['init', '--bare', '--quiet', gitDir], { what: "could not make the gateway's own copy of the repo" });
        await fs.promises.writeFile(path.join(gitDir, 'objects', 'info', 'alternates'), `${slashed(path.join(checkout.common, 'objects'))}\n`);
      };
      const existed = fs.existsSync(path.join(gitDir, 'HEAD'));
      if (!existed) await create();
      return work({
        gitDir,
        async fetch(url, refs) {
          // Only the origin's branches are offered as what is here already: a checkout agents work in had 78,000 refs, and listing them took 8 s of every fetch.
          const once = () => run(['--git-dir', gitDir, '-c', 'core.alternateRefsPrefixes=refs/remotes/origin', 'fetch', '--quiet', '--no-tags', '--force', url, ...refs.map(([from, to]) => `${from}:${to}`)], { timeoutMs: PLAYTESTS_SCRIPTED_FETCH_TIMEOUT_MS });
          const got = await once();
          // Objects it borrowed are gone from the checkout (or a crash cut a write): made again, once.
          if (got.code !== 0 && existed && /object|corrupt|not a git repository|did not send all|unable to read/i.test(got.stderr)) { await create(); return once(); }
          return got;
        },
      });
    };
    const mine = (turns.get(gitDir) ?? Promise.resolve()).then(go, go);
    turns.set(gitDir, mine.catch(() => {}));
    return mine;
  }

  /** The branch a run's work is put on or merged with. */
  const baseBranch = () => String(rules.get('playtests.scripted.baseBranch') ?? '').trim() || 'main';

  /** Each repo's next fetch of its base branch, until it starts. @type {Map<string, Promise<{gitDir: string, branch: string, commit: string}>>} */
  const nextFetch = new Map();

  /**
   * The remote's base branch now, in the gateway's own repo for this checkout. Runs that wait for the same fetch to start share
   * it: it asks the remote after every one of them came. @param {Checkout} checkout @param {string} url
   */
  function fetchBase(checkout, url) {
    const branch = baseBranch();
    const key = [checkout.common.toLowerCase(), url, branch].join('\0');
    const waiting = nextFetch.get(key);
    if (waiting) return waiting;
    const begun = () => { if (nextFetch.get(key) === mine) nextFetch.delete(key); };
    const mine = withRepo(checkout, async ({ gitDir, fetch }) => {
      begun();
      const ref = `refs/playtest/${branch}`;
      const got = await fetch(url, [[`refs/heads/${branch}`, ref]]);
      if (got.code !== 0) throw sourceError(fill(PLAYTESTS_SCRIPTED_SOURCE_FETCH_TEXT, { branch, why: (got.problem ?? got.stderr.trim()) || `git ended with ${got.code}` }), 'gateway');
      const commit = (await git(['--git-dir', gitDir, 'rev-parse', '--verify', `${ref}^{commit}`], { what: `could not read ${branch}` })).trim();
      return { gitDir, branch, commit };
    });
    nextFetch.set(key, mine);
    mine.catch(begun); // its repo could not be made, so it never started
    return mine;
  }

  /** Deletes the gateway's own repos whose checkout is gone. */
  async function sweep() {
    const all = path.join(dataDir, PLAYTESTS_SCRIPTED_BASES_SUBDIR);
    for (const name of await fs.promises.readdir(all).catch(() => [])) {
      const gitDir = path.join(all, name);
      const objects = await fs.promises.readFile(path.join(gitDir, 'objects', 'info', 'alternates'), 'utf8').catch(() => null);
      if (objects === null || turns.has(gitDir) || fs.existsSync(objects.trim())) continue;
      await fs.promises.rm(gitDir, { recursive: true, force: true }).catch(() => { /* tried again at the next sweep */ });
    }
  }

  /** What git ignores in a checkout, folders whole. @param {string} top @returns {Promise<string[]>} */
  const ignoredIn = async (top) => (await git(['-C', top, 'ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'], { what: 'could not list what git ignores' })).split('\0').filter(Boolean).map((p) => p.replace(/\/$/, ''));

  /**
   * A checkout's work as a commit of its own, uncommitted and new files included, written only into scratch.
   * @param {Checkout} from @param {string} gitDir @param {string} scratch @param {() => void} halt
   * @returns {Promise<{commit: string, head: string, env: Record<string, string>}>}
   */
  async function workOf(from, gitDir, scratch, halt) {
    await fs.promises.mkdir(path.join(scratch, 'objects', 'info'), { recursive: true });
    const env = { GIT_INDEX_FILE: path.join(scratch, 'index'), GIT_OBJECT_DIRECTORY: path.join(scratch, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: [path.join(gitDir, 'objects'), path.join(from.common, 'objects')].join(path.delimiter) };
    const index = (await git(['-C', from.top, 'rev-parse', '--path-format=absolute', '--git-path', 'index'], { what: 'could not find its index' })).trim();
    await fs.promises.copyFile(index, env.GIT_INDEX_FILE).catch((e) => { if (e?.code !== 'ENOENT') throw e; });
    const unmerged = (await git(['-C', from.top, 'diff', '--name-only', '--diff-filter=U', '-z'], { env, what: 'could not read its state' })).split('\0').filter(Boolean);
    if (unmerged.length) throw sourceError(fill(PLAYTESTS_SCRIPTED_SOURCE_CONFLICT_TEXT, { names: namesText(unmerged) }), 'yours');
    const head = (await git(['-C', from.top, 'rev-parse', '--verify', 'HEAD^{commit}'], { what: 'it has no commit', fault: 'yours' })).trim();
    // Every file as it is now; again until two passes agree, so a save in between is never half in.
    const settleMs = Math.max(0, Number(rules.get('playtests.scripted.settleSeconds')) || 0) * SECOND;
    const by = now() + settleMs;
    const pass = async () => {
      halt();
      // An LFS filter would write into the checkout's own store.
      await git(['-C', from.top, '-c', 'core.safecrlf=false', '-c', 'filter.lfs.clean=', '-c', 'filter.lfs.process=', '-c', 'filter.lfs.required=false', 'add', '--all'], { env, what: 'could not read its files', timeoutMs: PLAYTESTS_SCRIPTED_FETCH_TIMEOUT_MS });
      return (await git(['-C', from.top, 'write-tree'], { env, what: 'could not read its files' })).trim();
    };
    let tree = await pass();
    for (;;) {
      const again = await pass();
      if (again === tree) break;
      if (now() >= by) {
        const names = (await git(['-C', from.top, 'diff', '--name-only', '-z', tree, again], { env, what: 'could not compare its files' })).split('\0').filter(Boolean);
        throw sourceError(fill(PLAYTESTS_SCRIPTED_SOURCE_UNSETTLED_TEXT, { seconds: Math.round(settleMs / SECOND), names: namesText(names) }), 'yours');
      }
      tree = again;
      await sleep(PLAYTESTS_SCRIPTED_EXPORT_SETTLE_PAUSE_MS);
    }
    const who = { GIT_AUTHOR_NAME: 'gateway', GIT_AUTHOR_EMAIL: 'gateway@localhost', GIT_COMMITTER_NAME: 'gateway', GIT_COMMITTER_EMAIL: 'gateway@localhost' };
    const commit = (await git(['-C', from.top, 'commit-tree', tree, '-p', head, '-m', 'work in progress'], { env: { ...env, ...who }, what: 'could not read its files' })).trim();
    return { commit, head, env };
  }

  /** @param {string} gitDir @param {Record<string, string>} env @param {string[]} shas @param {(sha: string, bytes: Buffer) => Promise<void>} take */
  async function blobs(gitDir, env, shas, take) {
    if (!shas.length) return;
    const r = await run(['--git-dir', gitDir, 'cat-file', '--batch'], { env, input: Buffer.from(`${shas.join('\n')}\n`), timeoutMs: PLAYTESTS_SCRIPTED_FETCH_TIMEOUT_MS });
    // What a stopped git had printed may end inside a file.
    if (r.problem) throw sourceError(`could not read the files from git: ${r.problem}`, 'gateway');
    let at = 0;
    for (const sha of shas) {
      const end = r.stdout.indexOf('\n', at);
      const m = end < 0 ? null : /^[0-9a-f]+ blob (\d+)$/.exec(r.stdout.toString('latin1', at, end));
      if (!m) throw sourceError(`could not read the files from git: ${r.stderr.trim() || `${sha} is not there`}`, 'gateway');
      const bytes = r.stdout.subarray(end + 1, end + 1 + Number(m[1]));
      at = end + 1 + Number(m[1]) + 1;
      await take(sha, bytes);
    }
  }

  /** How large each content is, by its hash, once git was asked: it never changes. @type {Map<string, number>} */
  const sizes = new Map();
  /** Learns the sizes of a commit's files that are not known yet, in one go for all its runs. @param {string} gitDir @param {Record<string, string>} env @param {Listing} listing @returns {Promise<void>} */
  function sizesOf(gitDir, env, listing) {
    listing.sized ??= learnSizes(gitDir, env, listing).catch((e) => { listing.sized = undefined; throw e; });
    return listing.sized;
  }
  /** @param {string} gitDir @param {Record<string, string>} env @param {Listing} listing */
  async function learnSizes(gitDir, env, { files }) {
    const unknown = [...new Set(files.filter((e) => e.mode !== SUBMODULE_MODE && !sizes.has(e.sha)).map((e) => e.sha))];
    if (!unknown.length) return;
    const rows = await git(['--git-dir', gitDir, 'cat-file', '--batch-check=%(objectname) %(objectsize)'], { env, input: Buffer.from(`${unknown.join('\n')}\n`), what: 'could not read how large the files are', timeoutMs: PLAYTESTS_SCRIPTED_FETCH_TIMEOUT_MS });
    for (const row of rows.split('\n')) { const m = /^([0-9a-f]+) (\d+)$/.exec(row); if (m) sizes.set(m[1], Number(m[2])); }
  }

  /**
   * The last commit listed in each of the gateway's own repos. A commit's files never change, so the runs that want the same
   * one share one listing. @type {Map<string, {treeish: string, files: Promise<Listing>}>}
   */
  const listed = new Map();
  /** Every file of a commit, and what its links say. Without sizes: for those git opens every object. @param {string} gitDir @param {string} treeish @param {Record<string, string>} env @returns {Promise<Listing>} */
  function listingOf(gitDir, treeish, env) {
    const known = listed.get(gitDir);
    if (known?.treeish === treeish) return known.files;
    const read = async () => {
      /** @type {Listing} */
      const all = { files: [], links: new Map() };
      for (const row of (await git(['--git-dir', gitDir, 'ls-tree', '-r', '-z', '--full-tree', treeish], { env, what: 'could not list the files' })).split('\0')) {
        const m = /^(\d+) \w+ ([0-9a-f]+)\t([\s\S]+)$/.exec(row);
        if (m) all.files.push({ mode: m[1], sha: m[2], rel: m[3] }); // not-a-rule: the row's parts
      }
      await blobs(gitDir, env, [...new Set(all.files.filter((e) => e.mode === LINK_MODE).map((e) => e.sha))], async (sha, bytes) => { all.links.set(sha, bytes.toString('utf8')); });
      return all;
    };
    const mine = { treeish, files: read() };
    // What a run merged for itself is in its own folder (env) and wanted by no other.
    if (!Object.keys(env).length) {
      listed.set(gitDir, mine);
      mine.files.catch(() => { if (listed.get(gitDir) === mine) listed.delete(gitDir); });
    }
    return mine.files;
  }

  /**
   * A commit's files (treeish in gitDir), with some of the checkout's own on top.
   * @param {{root: string, gitDir: string, treeish: string, env: Record<string, string>, overlay: Map<string, Over>, ignored: Map<string, string>, reals: string[], outside?: (at: string) => string, others?: import('./gitRefs.js').Others|null}} o
   *   root: the checkout's folder as the project names it; ignored: each ignored path and the checkout it is read from;
   *   reals: the checkouts' real folders, whose tracked files are only ever the commit's; outside: where a path that leads out of the checkout is;
   *   others: other repos read from a commit as well (gitRefs.js)
   * @returns {Promise<Layer>}
   */
  async function treeLayer({ root, gitDir, treeish, env, overlay, ignored, reals, outside = (at) => at, others = null }) {
    /** Over a path, whatever its case where the disk has none. @type {Map<string, Over>} */
    const over = new Map([...overlay].map(([rel, how]) => [fold(rel), how]));
    const staged = diskLayer();
    /** @type {Map<string, Listing['files'][number]>} */
    const entries = new Map();
    /** @type {Map<string, Map<string, string>>} each folder's names */
    const folders = new Map([['', new Map()]]);
    const name = (/** @type {string} */ rel) => {
      for (let at = rel; at; at = parentOf(at)) {
        const parent = fold(parentOf(at));
        const names = folders.get(parent) ?? new Map();
        folders.set(parent, names);
        const own = at.slice(at.lastIndexOf('/') + 1);
        if (names.has(fold(own))) return;
        names.set(fold(own), own);
      }
    };
    const listing = await listingOf(gitDir, treeish, env);
    const targets = listing.links;
    for (const entry of listing.files) {
      if (over.get(fold(entry.rel)) === 'gone') continue;
      entries.set(fold(entry.rel), entry);
      name(entry.rel);
    }
    for (const [rel, how] of overlay) if (how !== 'gone') name(rel);
    for (const rel of ignored.keys()) if (!folders.has(fold(rel)) && !entries.has(fold(rel))) name(rel);

    const ignoredAt = (/** @type {string} */ rel) => { for (let at = rel; at; at = parentOf(at)) if (ignored.has(at)) return ignored.get(at); return undefined; };
    // A link on disk back into a checkout leads to the commit's file there, never to the one on disk.
    const disk = diskLayer({ redirect: (real) => {
      for (const top of reals) {
        if (!isIn(top, real)) continue;
        const rel = slashed(path.relative(top, real));
        if (over.get(fold(rel)) === 'disk' || ignoredAt(rel)) return undefined;
        return look(path.join(root, rel));
      }
      return others?.look(real, 0);
    } });
    /** Another repo's layer, when a node is from there. @param {Node} node */
    const elsewhere = (node) => { const its = others?.of.get(node); return its && its !== layer ? its : null; };
    /** @template {Node|null} N @param {N} node @returns {N} the node, known as this layer's own unless it is another's */
    const own = (node) => { if (others && node && !others.of.has(node)) others.of.set(node, layer); return node; };

    /** @param {DirNode} dir @param {string} part @param {number} hops @returns {Promise<Node|null>} */
    async function child(dir, part, hops) {
      const its = elsewhere(dir);
      if (its) return its.look(path.join(dir.real, part), hops);
      if (dir.tree === undefined) return disk.look(path.join(dir.real, part));
      const rel = dir.tree ? `${dir.tree}/${part}` : part;
      const how = over.get(fold(rel));
      if (how === 'gone') return null;
      if (how === 'disk') return disk.look(path.join(root, rel));
      if (how) return staged.look(how.staged);
      const entry = entries.get(fold(rel));
      if (entry?.mode === LINK_MODE) {
        const to = targets.get(entry.sha) ?? '';
        const at = path.resolve(path.dirname(path.join(root, entry.rel)), to);
        if (hops > PLAYTESTS_SCRIPTED_LINK_HOPS) return null;
        // Whoever pushed it need not be anyone here: this PC goes to no other computer for it.
        if (isNetwork(to) && !isIn(root, at)) throw sourceError(`${entry.rel} is a link to another computer (${to}), and a run follows none`, 'yours');
        return path.isAbsolute(to) && !isIn(root, at) ? others?.look(at, hops + 1) ?? disk.look(at) : look(at, hops + 1);
      }
      if (entry?.mode === SUBMODULE_MODE) {
        const at = path.join(root, entry.rel);
        const there = await ask(`could not look at the submodule ${entry.rel}`, ['-C', at, 'rev-parse', 'HEAD']);
        const has = there.code === 0 && fs.existsSync(path.join(at, '.git')) ? there.stdout.toString('utf8').trim() : null;
        if (has !== entry.sha) throw sourceError(`the submodule ${entry.rel} is ${has ? `at ${has.slice(0, 7)}` : 'not checked out'} in the project folder, and this code needs ${entry.sha.slice(0, 7)}`, 'yours'); // not-a-rule: git's short hash length
        return { kind: 'dir', real: await fs.promises.realpath(at) };
      }
      if (entry) return { kind: 'file', real: path.join(root, entry.rel), stamp: entry.sha, blob: entry.sha };
      if (folders.has(fold(rel))) return { kind: 'dir', real: path.join(root, rel), tree: rel };
      const from = ignoredAt(rel);
      return from ? disk.look(path.join(from, rel)) : null;
    }
    /** @param {string} at @param {number} [hops] @returns {Promise<Node|null>} */
    async function look(at, hops = 0) {
      if (!isIn(root, at)) return others?.look(at, hops) ?? disk.look(outside(at));
      /** @type {Node|null} */
      let node = { kind: 'dir', real: root, tree: '' };
      for (const part of path.relative(root, at).split(/[\\/]/).filter(Boolean)) {
        if (node?.kind !== 'dir') return null;
        node = await child(node, part, hops);
      }
      return node;
    }
    /** @type {Layer} */
    const layer = {
      look: async (at, hops) => own(await look(at, hops)),
      async list(dir) {
        const its = elsewhere(dir);
        if (its) return its.list(dir);
        if (dir.tree === undefined) return disk.list(dir);
        return Promise.all([...(folders.get(fold(dir.tree)) ?? new Map()).values()].map(async (part) => ({ name: part, node: own(await child(dir, part, 0)) })));
      },
      async read(files, take) {
        /** @type {Map<Layer, FileNode[]>} */
        const away = new Map();
        for (const f of files) { const its = elsewhere(f); if (its) away.set(its, [...(away.get(its) ?? []), f]); }
        for (const [its, theirs] of away) await its.read(theirs, take);
        if (away.size) files = files.filter((f) => !elsewhere(f));
        await disk.read(files.filter((f) => !f.blob), take);
        /** @type {Map<string, FileNode[]>} */
        const bySha = new Map();
        for (const f of files) if (f.blob) bySha.set(f.blob, [...(bySha.get(f.blob) ?? []), f]);
        if (bySha.size) await sizesOf(gitDir, env, listing);
        /** @type {string[][]} */
        const batches = [];
        let size = Infinity;
        for (const sha of bySha.keys()) {
          const its = sizes.get(sha) ?? 0;
          if (size + its > PLAYTESTS_SCRIPTED_BLOB_BATCH_BYTES) { batches.push([]); size = 0; }
          batches[batches.length - 1].push(sha);
          size += its;
        }
        for (const batch of batches) {
          /** @type {{file: FileNode, bytes: Buffer}[]} */
          const ready = [];
          await blobs(gitDir, env, batch, async (sha, bytes) => {
            const of = bySha.get(sha) ?? [];
            if (bytes.subarray(0, LFS_POINTER.length).toString('latin1') === LFS_POINTER) throw sourceError(`${slashed(path.relative(root, of[0].real))} is a Git LFS file, which change and source_dir cannot read`, 'yours');
            for (const file of of) ready.push({ file, bytes });
          });
          await each(ready, ({ file, bytes }) => take(file, bytes));
        }
      },
    };
    return layer;
  }

  /** A checkout's origin. @param {Checkout} c */
  const urlOf = async (c) => { const url = (await git(['-C', c.top, 'remote', 'get-url', 'origin'], { what: `${c.top} has no origin remote`, fault: 'yours' })).trim(); return /^\.{1,2}[\\/]/.test(url) ? path.resolve(c.top, url) : url; };
  const refs = createGitRefs({ run, ask, git, withRepo, baseBranch, checkoutOf, urlOf, ignoredIn, treeLayer, ignoredUsed });

  /**
   * The code for change, source_dir, staged_dir or ref, as a layer to freeze from.
   * @param {{projectFile: string, change: string[]|null, sourceDir: string|null, staged?: import('./staged.js').Staged|null, ref?: string|null, linkedRefs?: Record<string, string>|null, origin?: string|null, scratch: string, halt: () => void, say: (text: string) => void}} o
   * @returns {Promise<Opened>}
   */
  async function open({ projectFile, change, sourceDir, staged = null, ref = null, linkedRefs = null, origin = null, scratch, halt, say }) {
    const folder = path.dirname(projectFile);
    const checkout = await checkoutOf(folder);
    if (!checkout) throw sourceError(`${folder} is not in a git checkout, so ${ref ? 'ref' : sourceDir ? 'source_dir' : change ? 'change' : 'staged_dir'} has no branch to start from`, 'yours');
    const real = await fs.promises.realpath(checkout.top);
    // The checkout's folder by the path the project is registered under.
    const root = path.resolve(folder, ...path.relative(real, await fs.promises.realpath(folder)).split(/[\\/]/).filter(Boolean).map(() => '..'));
    if (ref) return refs.open({ checkout, root, real, ref, linkedRefs: linkedRefs ?? {}, scratch, halt, say });
    const url = await urlOf(checkout);
    if (origin && repoOf(url) !== origin) throw sourceError(`source_dir ${sourceDir} is a checkout of another repo`, 'yours');
    say('fetching the base branch');
    const base = await fetchBase(checkout, url);
    halt();
    const main = { branch: base.branch, commit: base.commit };
    /** @type {Map<string, Over>} */
    const overlay = new Map();
    /** @type {Map<string, string>} */
    const ignored = new Map();
    if (sourceDir) {
      const from = await checkoutOf(path.resolve(folder, sourceDir));
      if (!from) throw sourceError(`source_dir ${sourceDir} is not a git checkout`, 'yours');
      if (from.common.toLowerCase() !== checkout.common.toLowerCase() && await urlOf(from) !== url) throw sourceError(`source_dir ${sourceDir} is a checkout of another repo`, 'yours');
      say('reading source_dir and merging it with the base branch');
      const work = await workOf(from, base.gitDir, scratch, halt);
      const merged = await run(['--git-dir', base.gitDir, 'merge-tree', '--write-tree', '--name-only', '-z', base.commit, work.commit], { env: work.env });
      const [tree, ...rest] = merged.stdout.toString('utf8').split('\0');
      if (merged.code === 1) throw sourceError(fill(PLAYTESTS_SCRIPTED_SOURCE_CONFLICT_TEXT, { names: namesText([...new Set(rest.slice(0, Math.max(0, rest.indexOf(''))))]) }), 'yours');
      if (merged.code !== 0) throw sourceError(`could not merge source_dir with ${base.branch}: ${(merged.problem ?? merged.stderr.trim()) || `git ended with ${merged.code}`}`, 'gateway');
      const fromReal = await fs.promises.realpath(from.top);
      for (const top of new Set([from.top, checkout.top])) for (const rel of await ignoredIn(top)) if (!ignored.has(rel)) ignored.set(rel, top);
      const { outside, borrowed } = besides(root, from.top);
      const layer = await treeLayer({ root, gitDir: base.gitDir, treeish: tree, env: work.env, overlay, ignored, reals: [fromReal, real], outside });
      // A source_dir that is the project's own checkout borrows nothing from a project folder.
      const lender = from.top.toLowerCase() === checkout.top.toLowerCase() ? [] : [real];
      return { layer, info: (plan) => ({ main, source_commit: work.head, ...ignoredUsed(plan, ignored, lender, borrowed) }), done: () => fs.promises.rm(scratch, { recursive: true, force: true }) };
    }
    for (const rel of await ignoredIn(checkout.top)) ignored.set(rel, checkout.top);
    const bare = await treeLayer({ root, gitDir: base.gitDir, treeish: base.commit, env: {}, overlay: new Map(), ignored: new Map(), reals: [real] });
    /** @type {string[]} */
    const missing = [];
    for (const given of change ?? []) {
      const at = path.resolve(folder, given);
      const st = await fs.promises.stat(at).catch(() => null);
      if (st?.isDirectory()) throw sourceError(`change names files, and ${given} is a folder`, 'yours');
      const where = st ? await fs.promises.realpath(at) : null;
      // A file outside the checkout (behind a link to another repo) always comes from disk.
      if (where) {
        if (isIn(real, where)) overlay.set(slashed(path.relative(real, where)), 'disk');
        // A link is a file of its own beside what it leads to: a new one is on no branch yet.
        const own = path.join(await fs.promises.realpath(path.dirname(at)), path.basename(at));
        if (own !== where && isIn(real, own) && (await fs.promises.lstat(at)).isSymbolicLink()) overlay.set(slashed(path.relative(real, own)), 'disk');
        continue;
      }
      // Deleted here: the file, or the link itself and never what it led to.
      const from = isIn(root, at) ? await bare.look(path.dirname(at)) : null;
      const was = from ? await bare.look(at) : null;
      if (from?.kind === 'dir' && from.tree !== undefined && was?.kind === 'file' && was.blob) overlay.set([from.tree, path.basename(at)].filter(Boolean).join('/'), 'gone');
      else missing.push(given);
    }
    if (missing.length) throw sourceError(fill(PLAYTESTS_SCRIPTED_SOURCE_MISSING_TEXT, { names: namesText(missing) }), 'yours');
    const put = staged ? await putOver(staged, { root, bare, overlay, ignored, branch: base.branch }) : null;
    const layer = await treeLayer({ root, gitDir: base.gitDir, treeish: base.commit, env: {}, overlay, ignored, reals: [real] });
    return {
      layer, done: async () => {},
      info: (plan) => {
        const reals = new Set([...plan.files.values()].map((f) => f.real));
        const unused = [...overlay].filter(([rel, how]) => how === 'disk' && !reals.has(path.join(real, rel))).map(([rel]) => rel);
        const idle = staged && put ? [...staged.files].filter(([, at]) => !reals.has(at)).map(([rel]) => rel) : [];
        if (staged?.files.size && idle.length === staged.files.size) throw sourceError(fill(PLAYTESTS_SCRIPTED_STAGED_UNUSED_TEXT, { names: namesText(idle) }), 'yours');
        const code = put ? { ...put, ...(idle.length ? { unused: idle } : {}) } : null;
        return { main, ...(change || !staged ? { change: change ?? [] } : {}), ...(code ? { staged: code } : {}), ...(unused.length ? { unused_change: unused } : {}), ...ignoredUsed(plan, ignored, [real]) };
      },
    };
  }

  /**
   * Lays a staged folder's code over the base branch, and says what it added, replaced and removed there.
   * @param {import('./staged.js').Staged} staged @param {{root: string, bare: Layer, overlay: Map<string, Over>, ignored: Map<string, string>, branch: string}} o  bare: the branch as it is
   * @returns {Promise<{added: string[], replaced: string[], gone: string[]}>}
   */
  async function putOver(staged, { root, bare, overlay, ignored, branch }) {
    const aside = new Set([...ignored.keys()].map(fold));
    const named = new Set([...overlay.keys()].map(fold));
    const both = [...staged.files.keys(), ...staged.gone].filter((rel) => named.has(fold(rel)));
    if (both.length) throw sourceError(fill(PLAYTESTS_SCRIPTED_STAGED_BOTH_TEXT, { names: namesText(both) }), 'yours');
    /** Whether the branch has a file there. A path through a link or a submodule is another repo's, and one git ignores is in no commit. @param {string} rel */
    const has = async (rel) => {
      for (let at = rel; at; at = parentOf(at)) if (aside.has(fold(at))) throw sourceError(fill(PLAYTESTS_SCRIPTED_STAGED_OUTSIDE_TEXT, { path: rel }), 'yours');
      for (let at = parentOf(rel); at; at = parentOf(at)) {
        const dir = await bare.look(path.join(root, at));
        if (!dir) continue;
        if (dir.kind !== 'dir' || dir.tree === undefined) throw sourceError(fill(PLAYTESTS_SCRIPTED_STAGED_OUTSIDE_TEXT, { path: rel }), 'yours');
        break;
      }
      const was = await bare.look(path.join(root, rel));
      if (was && (was.kind === 'dir' || !was.blob)) throw sourceError(fill(PLAYTESTS_SCRIPTED_STAGED_OUTSIDE_TEXT, { path: rel }), 'yours');
      return was !== null;
    };
    /** @type {string[]} */ const added = [];
    /** @type {string[]} */ const replaced = [];
    for (const [rel, at] of staged.files) {
      (await has(rel) ? replaced : added).push(rel);
      overlay.set(rel, { staged: at });
    }
    /** @type {string[]} */ const missing = [];
    for (const rel of staged.gone) { if (await has(rel)) overlay.set(rel, 'gone'); else missing.push(rel); }
    if (missing.length) throw sourceError(fill(PLAYTESTS_SCRIPTED_STAGED_LIST_WRONG_TEXT, { list: PLAYTESTS_SCRIPTED_STAGED_LIST, what: fill(PLAYTESTS_SCRIPTED_STAGED_GONE_TEXT, { names: namesText(missing), branch }) }), 'yours');
    return { added, replaced, gone: staged.gone };
  }

  /**
   * Where source_dir's paths out of its checkout lead (a linked repo beside it, ../framework): the folder beside source_dir;
   * only when there is none at all, the one beside the project folder, whole, which borrowed names.
   * @param {string} root the project folder's checkout @param {string} from source_dir's checkout
   */
  function besides(root, from) {
    /** @type {Map<string, boolean>} whether source_dir has it */
    const has = new Map();
    /** @type {Set<string>} */
    const borrowed = new Set();
    const outside = (/** @type {string} */ at) => {
      const rel = path.relative(root, at);
      const parts = rel.split(path.sep);
      const ups = parts.findIndex((p) => p !== '..');
      if (path.isAbsolute(rel) || ups < 0) return at;
      const beside = parts.slice(0, ups + 1).join('/');
      if (!has.has(beside)) has.set(beside, fs.existsSync(path.resolve(from, beside)));
      if (has.get(beside)) return path.resolve(from, rel);
      if (fs.existsSync(path.resolve(root, beside))) borrowed.add(beside);
      return at;
    };
    return { outside, borrowed };
  }

  /** What a plan took from the project folder that no commit has: ignored paths, and what was borrowed (besides). @param {Plan} plan @param {Map<string, string>} ignored @param {string[]} reals @param {Set<string>} [borrowed] */
  function ignoredUsed(plan, ignored, reals, borrowed = new Set()) {
    const used = new Set(borrowed);
    for (const f of plan.files.values()) {
      if (f.blob) continue;
      for (const top of reals) if (isIn(top, f.real)) for (let at = slashed(path.relative(top, f.real)); at; at = parentOf(at)) if (ignored.has(at)) used.add(at);
    }
    return used.size ? { from_project_folder: [...used].sort() } : {};
  }

  /**
   * The other repos a plan's files come from (through links): each one's commit, and how many of the files used differ from it.
   * @param {Plan} plan @param {string} projectFile @param {string|null} [sourceDir]
   */
  async function linkedRepos(plan, projectFile, sourceDir = null) {
    /** @type {Map<string, string|null>} */
    const tops = new Map();
    /** @param {string} dir @returns {string|null} */
    const topOf = (dir) => {
      const known = tops.get(dir);
      if (known !== undefined) return known;
      const up = path.dirname(dir);
      const top = fs.existsSync(path.join(dir, '.git')) ? dir : up === dir ? null : topOf(up);
      tops.set(dir, top);
      return top;
    };
    const own = new Set([topOf(await fs.promises.realpath(path.dirname(projectFile))), sourceDir ? topOf(await fs.promises.realpath(path.resolve(path.dirname(projectFile), sourceDir))) : null]);
    /** @type {Map<string, Set<string>>} */
    const used = new Map();
    for (const f of plan.files.values()) {
      const top = f.blob ? null : topOf(path.dirname(f.real));
      if (top && !own.has(top)) used.set(top, (used.get(top) ?? new Set()).add(slashed(path.relative(top, f.real))));
    }
    return Promise.all([...used].map(async ([top, files]) => {
      const head = await ask(`could not read which commit ${top} is at`, ['-C', top, 'rev-parse', '--verify', 'HEAD']);
      const status = await ask(`could not read ${top}'s state`, ['-C', top, 'status', '--porcelain=v1', '-z', '--untracked-files=all']);
      const changed = status.stdout.toString('utf8').split('\0').filter((row) => files.has(row.slice(3))).length; // not-a-rule: a status row's two letters and a space
      return { repo: path.basename(top), commit: head.code === 0 ? head.stdout.toString('utf8').trim() : 'unknown', changed_files: changed };
    }));
  }

  /** What was tested, in words. @param {{sourceDir: string|null, change: string[]|null, staged?: import('./staged.js').Staged|null, main?: {branch: string, commit: string}}} o */
  function describe({ sourceDir, change, staged = null, main }) {
    const kind = sourceDir ? 'source_dir' : staged ? (change ? 'staged_change' : 'staged') : change ? 'change' : 'folder';
    const some = (/** @type {number} */ n, /** @type {string} */ what) => (n ? [`${n} ${what}${n === 1 ? '' : 's'}`] : []);
    const taken = staged ? [...some(staged.files.size + staged.gone.length, 'file'), ...some(staged.models.length, 'model')].join(' and ') : '';
    return fill(PLAYTESTS_SCRIPTED_SOURCE_WHAT_TEXT[kind], { staged: taken, branch: main?.branch ?? '', commit: main?.commit.slice(0, 7) ?? '', files: change?.length === 1 ? '1 file' : `${change?.length ?? 0} files` }); // not-a-rule: git's short hash length
  }

  /** Where a project's file is in its repo, and that repo's remote (repoOf). @param {string} projectFile @returns {Promise<{file: string, origin: string}>} */
  async function whereIs(projectFile) {
    const folder = path.dirname(projectFile);
    const checkout = await checkoutOf(folder);
    if (!checkout) throw sourceError(`${folder} is not in a git checkout, so source_dir has no branch to start from`, 'yours');
    const file = slashed(path.relative(await fs.promises.realpath(checkout.top), await fs.promises.realpath(projectFile)));
    return { file, origin: repoOf(await urlOf(checkout)) };
  }

  /**
   * The project file at a path of a checkout's repo, for a project the hub knows and this PC does not: the main checkout's, as
   * the project folder is for a worktree, else the checkout's own.
   * @param {string} dir @param {string} file @returns {Promise<string>}
   */
  async function projectIn(dir, file) {
    const from = path.isAbsolute(dir) ? await checkoutOf(dir) : null;
    if (!from) throw sourceError(`source_dir ${dir} is not a git checkout`, 'yours');
    const main = path.basename(from.common) === '.git' ? path.dirname(from.common) : from.top;
    for (const top of [main, from.top]) if (fs.existsSync(path.join(top, file))) return path.join(top, ...file.split('/'));
    throw sourceError(`source_dir ${dir} has no ${file}`, 'yours');
  }

  return { open, linkedRepos, describe, sweep, whereIs, projectIn };
}
