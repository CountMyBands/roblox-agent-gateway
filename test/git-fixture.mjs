// Real git repos for tests, built once per test file. A folder of repos takes up to twenty git starts, and each start
// takes long on a busy PC: template() builds the folder once and gives every test a plain copy of it, made without git.
//
// A copy works because nothing in it names where it was built: the remotes are relative (../origin.git, so a push is run
// from a checkout at the top of the folder), and a worktree's two notes of where it is are written anew (WORKTREES).
import './temp.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Alex', GIT_AUTHOR_EMAIL: 'alex@example.com', GIT_COMMITTER_NAME: 'Alex', GIT_COMMITTER_EMAIL: 'alex@example.com' };
const run = (/** @type {string} */ cwd, /** @type {string[]} */ args, /** @type {string} */ input = '') => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', windowsHide: true, input, stdio: ['pipe', 'pipe', 'pipe'] }).trim();

/** One git command, as a made-up person and without this PC's own git settings. @param {string} cwd @param {string[]} args */
export const git = (cwd, ...args) => run(cwd, args);

/** Writes files into a folder; null deletes one. @param {string} root @param {Record<string, string|null>} files */
export function put(root, files) {
  for (const [at, text] of Object.entries(files)) {
    if (text === null) { fs.rmSync(path.join(root, at)); continue; }
    fs.mkdirSync(path.dirname(path.join(root, at)), { recursive: true });
    fs.writeFileSync(path.join(root, at), text);
  }
}
/** A file's text with plain line ends, whatever git made of them. @param {string[]} at */
export const read = (...at) => fs.readFileSync(path.join(...at), 'utf8').replaceAll('\r\n', '\n');
/** Everything in a checkout as a commit, after these files; answers its id. @param {string} dir @param {string} message @param {Record<string, string|null>} [files] */
export const commit = (dir, message, files = {}) => { put(dir, files); git(dir, 'add', '-A'); git(dir, 'commit', '--quiet', '-m', message); return git(dir, 'rev-parse', 'HEAD'); };
/** Puts a link in a checkout's next commit, as one made on a Mac has it. @param {string} dir @param {string} rel @param {string} to */
export const addLink = (dir, rel, to) => git(dir, 'update-index', '--add', '--cacheinfo', `120000,${run(dir, ['hash-object', '-w', '--stdin'], to)},${rel}`);

/** An empty remote beside a checkout of it on main. @param {string} root @param {string} remote @param {string} checkout @returns {string} the checkout */
export function repo(root, remote, checkout) {
  git(root, 'init', '--quiet', '--bare', '--template=', '-b', 'main', remote);
  git(root, 'init', '--quiet', '--template=', '-b', 'main', checkout);
  git(path.join(root, checkout), 'remote', 'add', 'origin', `../${remote}`);
  return path.join(root, checkout);
}
/** Another checkout of a remote beside it. @param {string} root @param {string} remote @param {string} checkout @param {string[]} options */
export function clone(root, remote, checkout, ...options) {
  git(root, 'clone', '--quiet', '--template=', ...options, `./${remote}`, checkout);
  git(path.join(root, checkout), 'remote', 'set-url', 'origin', `../${remote}`);
  return path.join(root, checkout);
}

const slashed = (/** @type {string} */ p) => p.replaceAll('\\', '/');
const names = (/** @type {string} */ dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);
const fresh = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-git-')));

/**
 * A folder of repos, built at its first use and copied for every test.
 * @template T @param {(root: string) => T} build  fills the folder; what it answers (commit ids, no paths) comes with each copy
 * @returns {() => T & {root: string}}
 */
export function template(build) {
  /** @type {{root: string, made: T}|null} */
  let built = null;
  return () => {
    if (!built) { const root = fresh(); built = { root, made: build(root) }; }
    const from = built.root;
    const root = fresh();
    fs.cpSync(from, root, { recursive: true, preserveTimestamps: true });
    // WORKTREES: the repo says where the worktree's .git file is, and that file says where the repo keeps it.
    for (const at of names(root)) {
      const all = path.join(root, at, '.git', 'worktrees');
      for (const name of names(all)) {
        const note = path.join(all, name, 'gitdir');
        const file = path.join(root, path.relative(from, fs.readFileSync(note, 'utf8').trim()));
        fs.writeFileSync(note, `${slashed(file)}\n`);
        fs.rmSync(file); // git hides it on Windows, and a hidden file cannot be written over
        fs.writeFileSync(file, `gitdir: ${slashed(path.join(all, name))}\n`);
      }
    }
    return { ...built.made, root };
  };
}

/** Every file in a folder, with its time and content (an object by its content alone: git renews the time of one it would write again). @param {string} dir @param {(rel: string) => boolean} [wanted] */
const filesOf = (dir, wanted = () => true) => Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .map((e) => ({ e, at: path.join(e.parentPath, e.name) })).map(({ e, at }) => ({ e, at, rel: slashed(path.relative(dir, at)) }))
  .filter(({ e, rel }) => e.isFile() && wanted(rel)).map(({ at, rel }) => [rel, `${rel.startsWith('objects/') ? '' : fs.statSync(at).mtimeMs} ${fs.readFileSync(at, 'latin1')}`]));

/** Everything a run must leave as it was in a checkout: its files, its index, its HEAD, its branches, its objects. Read without git. @param {string} dir */
export function stateOf(dir) {
  const own = path.join(dir, '.git');
  const inside = fs.statSync(own).isDirectory() ? own : /^gitdir: (.+)$/m.exec(fs.readFileSync(own, 'utf8'))?.[1].trim() ?? own;
  return { files: filesOf(dir, (rel) => !/^\.git(\/|$)/.test(rel)), git: filesOf(inside) };
}

/** The project file of the made-up game: its code in src, and a packages folder that git ignores. */
export const PROJECT = JSON.stringify({ name: 'Hollow Game', servePlaceIds: [555], tree: { $className: 'DataModel', ServerStorage: { Server: { $path: 'src' } }, ReplicatedStorage: { Packages: { $path: 'Packages' } } } });

/**
 * The made-up game on a PC whose checkout (home) is one commit behind its remote, has edits of its own and an ignored
 * packages folder; Kim's clone (kim), which pushed that commit (tip); and trees/work, a worktree of home on the branch
 * work, which the remote has too.
 */
const hollow = template((root) => {
  const home = repo(root, 'origin.git', 'game');
  commit(home, 'first', { 'default.project.json': PROJECT, '.gitignore': 'Packages/\n', 'src/Round.lua': 'return 1\n', 'src/Hud.lua': 'return 1\n', 'src/Old.lua': 'return 1\n' });
  git(home, 'push', '--quiet', 'origin', 'main', 'main:work');
  const tip = commit(clone(root, 'origin.git', 'kim'), "Kim's", { 'src/Hud.lua': 'return "main now"\n' });
  git(path.join(root, 'kim'), 'push', '--quiet', 'origin', 'main');
  git(home, 'worktree', 'add', '--quiet', '-b', 'work', path.join(root, 'trees', 'work'), 'HEAD');
  put(home, { 'Packages/Signal.lua': 'return "signal"\n', 'src/Round.lua': 'return "mine"\n', 'src/Other.lua': 'return "unfinished"\n', 'src/Old.lua': null });
  return { tip };
});
/** A copy of it: its folders, and home's project. */
export function hollowGame() {
  const { root, tip } = hollow();
  const [home, kim, work, dataDir] = ['game', 'kim', 'trees/work', 'data'].map((n) => path.join(root, n));
  return { root, tip, home, kim, work, dataDir, project: { name: 'Hollow Game', projectPath: path.join(home, 'default.project.json') } };
}
