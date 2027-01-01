// @ts-check
// run_playtest's and the test copies' ref: code from commits alone, so an agent on any PC can test what it pushed.
//
//   a branch or a pull request  as the remote has it now, merged with the newest base branch: what would land. A conflict
//               ends it before anything opens, naming the files.
//   a commit    exactly that commit, whether the hub has it already or the remote does.
//
// A repo beside the checkout that the project's links lead to (../framework) comes from a commit too: the one linked_refs
// names, else the one checked out on the hub. Uncommitted work there is never in, and the answer counts it.
//
// What no commit has still comes from disk, and the answer names it: what git ignores (a packages folder), and a folder
// beside the checkout that is in no repo.
//
// Every fetch goes into the gateway's own repos (gitSources.js): no checkout, branch or uncommitted work is touched. What a
// caller gives is checked first and only ever reaches git as one argument of its own.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  PLAYTESTS_SCRIPTED_FETCH_TIMEOUT_MS, PLAYTESTS_SCRIPTED_LINK_HOPS, PLAYTESTS_SCRIPTED_REF_CONFLICT_TEXT, PLAYTESTS_SCRIPTED_REF_FETCH_TEXT, PLAYTESTS_SCRIPTED_REF_LINKED_UNKNOWN_TEXT,
  PLAYTESTS_SCRIPTED_REF_NOT_THERE_TEXT, PLAYTESTS_SCRIPTED_REF_SHORT_COMMIT_TEXT, PLAYTESTS_SCRIPTED_REF_WHAT_TEXT, PLAYTESTS_SCRIPTED_REF_WRONG_TEXT,
} from '../../constants/playtests.js';
import { fill } from '../../core/text.js';
import { isIn, sourceError } from './layers.js';
import { namesText } from './scriptList.js';

/**
 * @typedef {import('./layers.js').Layer} Layer
 * @typedef {import('./layers.js').Node} Node
 * @typedef {import('./gitSources.js').Checkout} Checkout
 * @typedef {import('./gitSources.js').OwnRepo} OwnRepo
 * @typedef {import('./sources.js').Plan} Plan
 *
 * @typedef {{kind: 'branch'|'pull'|'commit', name: string, from: string}} Ref  name: as an answer says it; from: what the remote is asked for
 *
 * @typedef {object} Others  the other repos' code, for a layer whose links lead there (treeLayer)
 * @property {WeakMap<Node, Layer>} of  the layer a node came from
 * @property {(at: string, hops: number) => Promise<Node|null>|undefined} look  what is at a path in another repo; undefined when it is in none
 *
 * @typedef {object} Linked  a repo beside the checkout, at one commit
 * @property {string} top    its folder, as the links name it
 * @property {string} real
 * @property {string} commit
 * @property {string|null} ref      what linked_refs asked for; null: the commit checked out there
 * @property {number} notCommitted  files there that are not as that commit has them (only counted without a ref)
 * @property {Map<string, string>} ignored
 * @property {Layer} layer
 */

const SHORT = 7; // not-a-rule: git's short hash length
const WHOLE_COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i; // not-a-rule: how long git writes a whole id, by its two hash kinds
const yours = (/** @type {string} */ text) => sourceError(text, 'yours');
const slashed = (/** @type {string} */ p) => p.replaceAll('\\', '/');
const why = (/** @type {{problem?: string, stderr: string, code: number|null}} */ r) => (r.problem ?? r.stderr.trim()) || `git ended with ${r.code}`;

/** What a caller's ref is: a number after # is a pull request, hex digits a commit, anything else a branch. @param {string} given @returns {Ref} */
export function parseRef(given) {
  const name = given.trim();
  const pull = /^#(\d+)$/.exec(name);
  if (pull) return { kind: 'pull', name, from: `refs/pull/${pull[1]}/head` };
  if (/^[0-9a-f]+$/i.test(name) && name.length >= SHORT) return { kind: 'commit', name: name.toLowerCase(), from: name.toLowerCase() };
  const branch = name.replace(/^refs\/heads\//, '');
  return { kind: 'branch', name: branch, from: `refs/heads/${branch}` };
}

/**
 * A call's ref and linked_refs, looked over before anything starts; null without them.
 * @param {Record<string, *>} args @returns {{ref: string, linkedRefs: Record<string, string>}|{error: string}|null}
 */
export function refArgs({ ref, linked_refs: linked }) {
  if (ref == null) return linked == null ? null : { error: 'linked_refs goes with ref: it says at which commit a linked repo is taken.' };
  const text = String(ref).trim();
  if (!text) return { error: "ref is empty: give a branch, a pull request ('#12') or a commit." };
  const wrong = linked != null && (typeof linked !== 'object' || Array.isArray(linked) || Object.values(linked).some((v) => typeof v !== 'string' || !v.trim()));
  if (wrong) return { error: 'linked_refs is {"<the repo\'s path or folder name>": "<branch, pull request or commit>"}.' };
  return { ref: text, linkedRefs: linked ?? {} };
}

/** The two arguments as every tool that takes them describes them. @param {string} does what the tool does with the code */
export const refSchema = (does) => ({
  ref: { type: 'string', description: `${does} A branch or '#12' (a pull request) is fetched from the project's remote and merged with the newest main, a conflict naming the files; a commit is taken exactly as it is. Works from any PC: push first. Nobody's checkout is touched, and the answer names the exact commits.` },
  linked_refs: { type: 'object', additionalProperties: { type: 'string' }, description: 'With ref: the branch, pull request or commit of a repo the project links to, by its path from the project or its folder name, e.g. {"../framework": "feat/timer"}. Default: the commit checked out on the hub, without uncommitted files there (the answer counts them).' },
});

/**
 * @param {{
 *   run: import('./gitSources.js').RunGit,
 *   ask: (what: string, args: string[], o?: import('./gitSources.js').GitOptions) => ReturnType<import('./gitSources.js').RunGit>,
 *   git: (args: string[], o: import('./gitSources.js').GitOptions & {what: string, fault?: string}) => Promise<string>,
 *   withRepo: <T>(checkout: Checkout, work: (repo: OwnRepo) => Promise<T>) => Promise<T>,
 *   baseBranch: () => string,
 *   checkoutOf: (dir: string) => Promise<Checkout|null>, urlOf: (checkout: Checkout) => Promise<string>, ignoredIn: (top: string) => Promise<string[]>,
 *   treeLayer: (o: *) => Promise<Layer>, ignoredUsed: (plan: Plan, ignored: Map<string, string>, reals: string[]) => {from_project_folder?: string[]},
 * }} o  gitSources.js's own pieces
 */
export function createGitRefs({ run, ask, git, withRepo, baseBranch, checkoutOf, urlOf, ignoredIn, treeLayer, ignoredUsed }) {
  /** A ref git would take as a branch's name, or a mistake said in words. @param {Ref} ref */
  async function check(ref) {
    const ok = !/^-|[\0-\x20]/.test(ref.name) && (ref.kind !== 'branch' || (await ask(`could not check ${ref.name}`, ['check-ref-format', ref.from])).code === 0);
    if (!ok) throw yours(fill(PLAYTESTS_SCRIPTED_REF_WRONG_TEXT, { ref: ref.name }));
  }

  /**
   * The commit a ref stands for now, with its files in the gateway's own repo for that checkout.
   * @param {Checkout} checkout @param {Ref} ref @param {string|null} [branch]  a branch fetched in the same go: its commit is main
   * @returns {Promise<{gitDir: string, commit: string, main: string|null}>}
   */
  async function commitOf(checkout, ref, branch = null) {
    await check(ref);
    return withRepo(checkout, async ({ gitDir, fetch }) => {
      const has = async (/** @type {string} */ what) => { const r = await ask(`could not look up ${ref.name}`, ['--git-dir', gitDir, 'rev-parse', '--verify', '--quiet', `${what}^{commit}`]); return r.code === 0 ? r.stdout.toString('utf8').trim() : null; };
      if (ref.kind === 'commit') {
        const here = await has(ref.from);
        if (here) return { gitDir, commit: here, main: null };
        if (!WHOLE_COMMIT.test(ref.from)) throw yours(fill(PLAYTESTS_SCRIPTED_REF_SHORT_COMMIT_TEXT, { ref: ref.name }));
      }
      // Kept under a name of its own: two branches such as a and a/b cannot both be refs here.
      const ownOf = (/** @type {string} */ from) => `refs/playtest-refs/${createHash('sha256').update(from).digest('hex').slice(0, 16)}`; // not-a-rule: ref name width
      const from = [...new Set([ref.from, ...(branch ? [`refs/heads/${branch}`] : [])])];
      const got = await fetch(await urlOf(checkout), from.map((f) => [f, ownOf(f)]));
      if (got.code !== 0) {
        const gone = /couldn't find remote ref|not our ref|no such ref/i.test(got.stderr);
        // The remote names the one it lacks; without a base branch the ref is not to blame.
        const missing = branch && got.stderr.trimEnd().endsWith(`refs/heads/${branch}`) ? branch : ref.name;
        throw sourceError(fill(gone ? PLAYTESTS_SCRIPTED_REF_NOT_THERE_TEXT : PLAYTESTS_SCRIPTED_REF_FETCH_TEXT, { ref: missing, repo: path.basename(checkout.top), why: why(got) }), gone ? 'yours' : 'gateway');
      }
      const [commit, main] = [await has(ownOf(ref.from)), branch && await has(ownOf(`refs/heads/${branch}`))];
      if (!commit) throw yours(fill(PLAYTESTS_SCRIPTED_REF_NOT_THERE_TEXT, { ref: ref.name, repo: path.basename(checkout.top) }));
      return { gitDir, commit, main };
    });
  }

  /**
   * The repos the project's links lead to, each opened at its commit the first time something there is looked at.
   * @param {{root: string, linkedRefs: Record<string, string>, halt: () => void, say: (text: string) => void}} o  root: the project's checkout
   */
  function linkedRepos({ root, linkedRefs, halt, say }) {
    /** @type {Map<string, Promise<Linked>>} */
    const opened = new Map();
    /** @type {Map<string, string|null>} */
    const tops = new Map();
    /** @param {string} at @returns {string|null} the repo a path is in: the path itself may be in its commit only */
    const topOf = (at) => {
      const known = tops.get(at);
      if (known !== undefined) return known;
      const up = path.dirname(at);
      const top = fs.existsSync(path.join(at, '.git')) ? at : up === at ? null : topOf(up);
      tops.set(at, top);
      return top;
    };
    /** @type {Set<string>} */
    const taken = new Set();
    /** The ref linked_refs gives a repo: by its path from the project's checkout, or its folder's name. @param {string} top */
    const askedFor = (top) => {
      const names = [slashed(path.relative(root, top)), path.basename(top)].map((n) => n.toLowerCase());
      const key = Object.keys(linkedRefs).find((k) => names.includes(slashed(k.trim()).replace(/\/$/, '').toLowerCase()));
      if (key === undefined) return null;
      taken.add(key);
      return parseRef(linkedRefs[key]);
    };
    /** @param {string} top @returns {Promise<Linked>} */
    const openRepo = async (top) => {
      halt();
      const checkout = await checkoutOf(top);
      if (!checkout) throw sourceError(`${top} could not be read as a git checkout`, 'gateway');
      const ref = askedFor(top);
      say(`reading the linked repo ${path.basename(top)}`);
      const { gitDir, commit } = ref ? await commitOf(checkout, ref) : await withRepo(checkout, async (own) => ({ gitDir: own.gitDir, main: null, commit: (await git(['-C', top, 'rev-parse', '--verify', 'HEAD^{commit}'], { what: `${top} has no commit`, fault: 'yours' })).trim() }));
      const notCommitted = ref ? 0 : (await git(['-C', top, 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'], { what: `could not read ${top}'s state` })).split('\0').filter(Boolean).length;
      const real = await fs.promises.realpath(top);
      const ignored = new Map((await ignoredIn(top)).map((rel) => [rel, top]));
      const layer = await treeLayer({ root: top, gitDir, treeish: commit, env: {}, overlay: new Map(), ignored, reals: [real], others });
      return { top, real, commit, ref: ref?.name ?? null, notCommitted, ignored, layer };
    };
    /** @type {Layer|null} the project's own */
    let main = null;
    /** @type {Others} */
    const others = {
      of: new WeakMap(),
      look(at, hops) {
        if (hops > PLAYTESTS_SCRIPTED_LINK_HOPS) return Promise.resolve(null);
        if (isIn(root, at)) return main ? main.look(at, hops) : undefined;
        const top = topOf(at);
        if (!top) return undefined;
        const key = top.toLowerCase();
        const repo = opened.get(key) ?? openRepo(top);
        opened.set(key, repo);
        return repo.then(({ layer }) => layer.look(at, hops));
      },
    };
    return {
      others, all: () => Promise.all(opened.values()),
      /** @param {Layer} layer */ isMain: (layer) => { main = layer; },
      /** The names in linked_refs no repo took. */
      unknown: () => Object.keys(linkedRefs).filter((key) => !taken.has(key)),
    };
  }

  /**
   * The code at a ref, as a layer to freeze from.
   * @param {{checkout: Checkout, root: string, real: string, ref: string, linkedRefs: Record<string, string>, scratch: string, halt: () => void, say: (text: string) => void}} o
   *   root: the checkout's folder by the path the project is registered under; real: where it really is; scratch: for what a merge writes
   * @returns {Promise<import('./gitSources.js').Opened>}
   */
  async function open({ checkout, root, real, ref: given, linkedRefs, scratch, halt, say }) {
    const ref = parseRef(given);
    say(`fetching ${ref.name}`);
    const branch = baseBranch();
    const { gitDir, commit, main } = await commitOf(checkout, ref, ref.kind === 'commit' ? null : branch);
    halt();
    /** @type {{branch: string, commit: string}|null} */
    let merged = null;
    let treeish = commit;
    /** @type {Record<string, string>} */
    let env = {};
    if (main && main !== commit) {
      await fs.promises.mkdir(path.join(scratch, 'objects', 'info'), { recursive: true });
      env = { GIT_OBJECT_DIRECTORY: path.join(scratch, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: [path.join(gitDir, 'objects'), path.join(checkout.common, 'objects')].join(path.delimiter) };
      const r = await run(['--git-dir', gitDir, 'merge-tree', '--write-tree', '--name-only', '-z', main, commit], { env, timeoutMs: PLAYTESTS_SCRIPTED_FETCH_TIMEOUT_MS });
      const [tree, ...rest] = r.stdout.toString('utf8').split('\0');
      if (r.code === 1) throw yours(fill(PLAYTESTS_SCRIPTED_REF_CONFLICT_TEXT, { ref: ref.name, branch, names: namesText([...new Set(rest.slice(0, Math.max(0, rest.indexOf(''))))]) }));
      if (r.code !== 0) throw sourceError(`could not merge ${ref.name} with ${branch}: ${why(r)}`, 'gateway');
      merged = { branch, commit: main };
      treeish = tree;
    }
    const ignored = new Map((await ignoredIn(checkout.top)).map((rel) => [rel, checkout.top]));
    const linked = linkedRepos({ root, linkedRefs, halt, say });
    const layer = await treeLayer({ root, gitDir, treeish, env, overlay: new Map(), ignored, reals: [real], others: linked.others });
    linked.isMain(layer);
    const what = fill(merged ? PLAYTESTS_SCRIPTED_REF_WHAT_TEXT.merged : PLAYTESTS_SCRIPTED_REF_WHAT_TEXT.exact, { ref: ref.kind === 'commit' ? 'the commit' : ref.name, commit: commit.slice(0, SHORT), branch: merged?.branch ?? '', main: merged?.commit.slice(0, SHORT) ?? '' });
    return {
      layer, done: () => fs.promises.rm(scratch, { recursive: true, force: true }),
      async info(plan) {
        const repos = await linked.all();
        const unknown = linked.unknown();
        if (unknown.length) throw yours(fill(PLAYTESTS_SCRIPTED_REF_LINKED_UNKNOWN_TEXT, { names: namesText(unknown), repos: repos.map((r) => slashed(path.relative(root, r.top))).join(', ') || 'none' }));
        const fromDisk = new Set(ignoredUsed(plan, ignored, [real]).from_project_folder ?? []);
        for (const r of repos) for (const rel of ignoredUsed(plan, r.ignored, [r.real]).from_project_folder ?? []) fromDisk.add(`${slashed(path.relative(root, r.top))}/${rel}`);
        for (const f of plan.files.values()) {
          if (f.blob || [real, ...repos.map((r) => r.real)].some((top) => isIn(top, f.real))) continue;
          const parts = slashed(path.relative(real, f.real)).split('/');
          fromDisk.add(parts.slice(0, parts.findIndex((p) => p !== '..') + 1).join('/'));
        }
        return {
          what, ref: ref.name, ref_commit: commit, ...(merged ? { main: merged } : {}), ...(fromDisk.size ? { from_project_folder: [...fromDisk].sort() } : {}),
          ...(repos.length ? { linked_repos: repos.map((r) => ({ repo: path.basename(r.top), commit: r.commit, changed_files: 0, ...(r.ref ? { ref: r.ref } : {}), ...(r.notCommitted ? { uncommitted_left_out: r.notCommitted } : {}) })) } : {}),
        };
      },
    };
  }

  return { open };
}
