// run_playtest's and the test copies' ref (src/features/scripted/gitRefs.js), against real git repos in temp folders: a
// remote, the hub's checkout of it with unfinished work, and a shared framework beside it that the game links to. The code
// is what commits hold and nothing else, every commit is named, and no checkout is written to.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { parseRef, refArgs } from '../src/features/scripted/gitRefs.js';
import { createSources } from '../src/features/scripted/sources.js';

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Alex', GIT_AUTHOR_EMAIL: 'alex@example.com', GIT_COMMITTER_NAME: 'Alex', GIT_COMMITTER_EMAIL: 'alex@example.com' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (root, files) => {
  for (const [at, text] of Object.entries(files)) {
    if (text === null) { fs.rmSync(path.join(root, at)); continue; }
    fs.mkdirSync(path.dirname(path.join(root, at)), { recursive: true });
    fs.writeFileSync(path.join(root, at), text);
  }
};
const read = (...at) => fs.readFileSync(path.join(...at), 'utf8').replaceAll('\r\n', '\n');
const commit = (dir, message, files) => { put(dir, files); git(dir, 'add', '-A'); git(dir, 'commit', '--quiet', '-m', message); return git(dir, 'rev-parse', 'HEAD'); };
/** Everything a run must leave as it was in a checkout. */
const stateOf = (dir) => {
  const inside = path.resolve(dir, git(dir, 'rev-parse', '--git-dir'));
  const index = fs.statSync(path.join(inside, 'index'));
  return {
    refs: git(dir, 'for-each-ref'), head: git(dir, '--no-optional-locks', 'rev-parse', 'HEAD', '--abbrev-ref', 'HEAD'), index: `${index.size} ${index.mtimeMs}`, fetchHead: fs.existsSync(path.join(inside, 'FETCH_HEAD')),
    status: git(dir, '--no-optional-locks', 'status', '--porcelain'), objects: git(dir, 'count-objects', '-v'),
  };
};

/**
 * The game's remote, the hub's checkout of it (home) and another PC's clone (kim); the framework's remote, the hub's
 * checkout of it beside home, with a commit its remote lacks and unfinished work.
 */
function repos() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-refs-')));
  const at = (name) => path.join(root, name);
  git(root, 'init', '--quiet', '--bare', '-b', 'main', at('framework.git'));
  git(root, 'clone', '--quiet', at('framework.git'), at('framework'));
  const shared = at('framework');
  git(shared, 'checkout', '--quiet', '-B', 'main');
  commit(shared, 'framework', { 'src/Knit.lua': 'return "pushed"\n', 'src/Timer.lua': 'return 1\n', '.gitignore': 'src/Vendor/\n' });
  git(shared, 'push', '--quiet', '-u', 'origin', 'main');
  const pushed = git(shared, 'rev-parse', 'HEAD');
  git(shared, 'checkout', '--quiet', '-b', 'feat/timer');
  const timer = commit(shared, 'timer', { 'src/Timer.lua': 'return "timer"\n' });
  git(shared, 'push', '--quiet', 'origin', 'feat/timer');
  git(shared, 'checkout', '--quiet', 'main');
  git(shared, 'branch', '--quiet', '-D', 'feat/timer');
  const local = commit(shared, 'only on the hub', { 'src/Knit.lua': 'return "hub commit"\n' });
  put(shared, { 'src/Knit.lua': 'return "unfinished"\n', 'src/New.lua': 'return 1\n', 'src/Timer.lua': null, 'src/Vendor/Lib.lua': 'return "ignored"\n' });

  git(root, 'init', '--quiet', '--bare', '-b', 'main', at('origin.git'));
  git(root, 'clone', '--quiet', at('origin.git'), at('game'));
  const home = at('game');
  git(home, 'checkout', '--quiet', '-B', 'main');
  git(home, 'config', 'core.symlinks', 'false');
  put(home, {
    'default.project.json': JSON.stringify({ name: 'Hollow Game', servePlaceIds: [555], tree: { $className: 'DataModel', ServerStorage: { Server: { $path: 'src' } }, ReplicatedStorage: { Packages: { $path: 'Packages' } } } }),
    '.gitignore': 'Packages/\n', 'src/Round.lua': 'return 1\n', 'src/Hud.lua': 'return 1\n',
  });
  for (const [rel, to] of [['src/Framework', '../../framework/src'], ['src/Knit.lua', '../../framework/src/Knit.lua']]) {
    put(root, { target: to });
    git(home, 'update-index', '--add', '--cacheinfo', `120000,${git(home, 'hash-object', '-w', at('target'))},${rel}`);
    put(home, { [rel]: to });
  }
  const first = commit(home, 'first', {});
  git(home, 'push', '--quiet', '-u', 'origin', 'main');
  git(root, 'clone', '--quiet', '-c', 'core.symlinks=false', at('origin.git'), at('kim'));
  const kim = at('kim');
  git(kim, 'checkout', '--quiet', '-b', 'feat/round');
  const branch = commit(kim, 'round', { 'src/Round.lua': 'return "branch"\n' });
  git(kim, 'push', '--quiet', 'origin', 'feat/round', 'feat/round:refs/pull/12/head');
  git(kim, 'checkout', '--quiet', 'main');
  const main = commit(kim, 'hud', { 'src/Hud.lua': 'return "main now"\n' });
  git(kim, 'push', '--quiet', 'origin', 'main');
  put(home, { 'Packages/Signal.lua': 'return "signal"\n', 'src/Round.lua': 'return "unfinished"\n', 'src/Other.lua': 'return "unfinished"\n' });
  const rules = createRegistry();
  const dataDir = at('data');
  const sources = createSources({ rules, activity: new Activity(rules), dataDir, sleep: async () => {} });
  let n = 0;
  const freeze = (ref, linkedRefs = {}) => sources.freeze({ id: `r${++n}`, project: { name: 'Hollow Game', projectPath: path.join(home, 'default.project.json') }, ref, linkedRefs });
  return { root, home, kim, shared, dataDir, freeze, commits: { first, branch, main, pushed, timer, local } };
}
const fails = (promise, fault, text) => assert.rejects(promise, (e) => { assert.match(e.message, text); assert.equal(e.fault, fault); return true; });

test('ref: a branch another PC pushed, merged with the newest main; the linked repo as committed on the hub; no unfinished work, no checkout touched', async () => {
  const r = repos();
  const before = [r.home, r.shared].map(stateOf);
  const run = await r.freeze('feat/round');
  assert.equal(read(run.repoDir, 'src/Round.lua'), 'return "branch"\n');
  assert.equal(read(run.repoDir, 'src/Hud.lua'), 'return "main now"\n', 'merged with main as the remote has it');
  assert.equal(fs.existsSync(path.join(run.repoDir, 'src/Other.lua')), false, "the hub's unfinished file");
  for (const at of ['src/Framework/Knit.lua', 'src/Knit.lua']) assert.equal(read(run.repoDir, at), 'return "hub commit"\n', at);
  assert.equal(read(run.repoDir, 'src/Framework/Timer.lua'), 'return 1\n', 'deleted on disk only');
  assert.equal(fs.existsSync(path.join(run.repoDir, 'src/Framework/New.lua')), false);
  const { code } = run;
  assert.equal(code.source, 'ref');
  assert.equal(code.what, `feat/round at ${r.commits.branch.slice(0, 7)}, merged with main at ${r.commits.main.slice(0, 7)}`);
  assert.deepEqual([code.ref, code.ref_commit, code.main], ['feat/round', r.commits.branch, { branch: 'main', commit: r.commits.main }]);
  assert.deepEqual(code.linked_repos, [{ repo: 'framework', commit: r.commits.local, changed_files: 0, uncommitted_left_out: 3 }]);
  assert.deepEqual(code.from_project_folder, ['../framework/src/Vendor', 'Packages'], 'what git ignores is in no commit: named');
  await run.whole;
  assert.deepEqual([r.home, r.shared].map(stateOf), before);
  const pull = await r.freeze('#12');
  assert.equal(pull.code.ref_commit, r.commits.branch);
  assert.equal(pull.code.hash, code.hash, 'the same commits are the same code');
  assert.equal((await r.freeze('main')).code.what, `main at ${r.commits.main.slice(0, 7)}`, 'nothing to merge');
});

test('ref: a commit is taken exactly, without main; one only the remote has is fetched by its whole id', async () => {
  const r = repos();
  const old = await r.freeze(r.commits.first.slice(0, 9));
  assert.equal(read(old.repoDir, 'src/Hud.lua'), 'return 1\n', 'main has moved on, this commit has not');
  assert.equal(old.code.ref_commit, r.commits.first);
  assert.equal(old.code.main, undefined);
  await fails(r.freeze(r.commits.branch.slice(0, 9)), 'yours', /give the whole commit id/);
  const far = await r.freeze(r.commits.branch.toUpperCase());
  assert.equal(read(far.repoDir, 'src/Round.lua'), 'return "branch"\n');
  assert.equal(read(far.repoDir, 'src/Hud.lua'), 'return 1\n');
  await fails(r.freeze('a'.repeat(40)), 'yours', /remote has no a{40}/);
});

test('linked_refs: the linked repo at a branch or commit of its own, by path or name; one the project does not use is said', async () => {
  const r = repos();
  const branch = await r.freeze('feat/round', { '../framework': 'feat/timer' });
  assert.equal(read(branch.repoDir, 'src/Framework/Timer.lua'), 'return "timer"\n');
  assert.equal(read(branch.repoDir, 'src/Framework/Knit.lua'), 'return "pushed"\n', "not the hub's commit");
  assert.deepEqual(branch.code.linked_repos, [{ repo: 'framework', commit: r.commits.timer, changed_files: 0, ref: 'feat/timer' }]);
  const exact = await r.freeze('feat/round', { Framework: r.commits.pushed });
  assert.equal(read(exact.repoDir, 'src/Framework/Timer.lua'), 'return 1\n');
  assert.equal(exact.code.linked_repos[0].commit, r.commits.pushed);
  await fails(r.freeze('feat/round', { '../other': 'main' }), 'yours', /names \.\.\/other, which the project does not use\. The repos it uses: \.\.\/framework/);
  await fails(r.freeze('feat/round', { framework: 'feat/gone' }), 'yours', /framework's remote has no feat\/gone/);
});

test('ref: a conflict with main names the files; a ref that is not there, or no ref at all, never reaches git as an option', async () => {
  const r = repos();
  git(r.kim, 'checkout', '--quiet', '-b', 'feat/hud', r.commits.first);
  commit(r.kim, 'mine', { 'src/Hud.lua': 'return "theirs"\n' });
  git(r.kim, 'push', '--quiet', 'origin', 'feat/hud');
  await fails(r.freeze('feat/hud'), 'yours', /^feat\/hud conflicts with main in src\/Hud\.lua: merge main into it/);
  await fails(r.freeze('feat/nope'), 'yours', /remote has no feat\/nope: push it first/);
  const made = path.join(r.root, 'made');
  for (const bad of [`--upload-pack=touch ${made}`, '--all', 'a..b', 'main:refs/heads/x', '+main', 'x\ny', 'main\0', '$(touch made)', '../x']) await fails(r.freeze(bad), 'yours', bad === '+main' ? /remote has no/ : /is not a branch name/);
  assert.equal(fs.existsSync(made), false);
  assert.deepEqual(fs.readdirSync(path.join(r.dataDir, 'playtest-exports')), [], 'nothing of a failed one is left');
});

test('parseRef and refArgs', () => {
  assert.deepEqual(['#7', 'abcdef1', 'abcdef', 'refs/heads/abcdef1', ' feat/x '].map((t) => parseRef(t)), [
    { kind: 'pull', name: '#7', from: 'refs/pull/7/head' }, { kind: 'commit', name: 'abcdef1', from: 'abcdef1' }, { kind: 'branch', name: 'abcdef', from: 'refs/heads/abcdef' },
    { kind: 'branch', name: 'abcdef1', from: 'refs/heads/abcdef1' }, { kind: 'branch', name: 'feat/x', from: 'refs/heads/feat/x' },
  ]);
  assert.equal(refArgs({}), null);
  assert.deepEqual(refArgs({ ref: ' a ' }), { ref: 'a', linkedRefs: {} });
  for (const bad of [{ linked_refs: {} }, { ref: ' ' }, { ref: 'a', linked_refs: ['x'] }, { ref: 'a', linked_refs: { x: 1 } }, { ref: 'a', linked_refs: { x: ' ' } }]) assert.ok(refArgs(bad)?.error, JSON.stringify(bad));
});
