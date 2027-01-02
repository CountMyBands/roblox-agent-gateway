// run_playtest's change and source_dir (src/features/scripted/gitSources.js), against real git repos in temp folders: a
// remote, a checkout of it with work of its own, and a worktree. The code is freshly fetched main plus only the files
// named, or another checkout merged with it; a conflict or a file that is not there names itself; and no checkout is
// written to: not its files, its index, its HEAD, its branches or its remote branches.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { runGit } from '../src/features/scripted/gitSources.js';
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
const read = (at) => fs.readFileSync(at, 'utf8').replaceAll('\r\n', '\n');

/**
 * A remote; Alex's checkout of it, one commit behind, with edits of its own and an ignored Packages folder; Kim's clone,
 * which pushed that commit.
 */
function repos() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-git-')));
  const [origin, home, kim] = ['origin.git', 'game', 'kim'].map((n) => path.join(root, n));
  git(root, 'init', '--quiet', '--bare', '-b', 'main', origin);
  git(root, 'clone', '--quiet', origin, home);
  git(home, 'checkout', '--quiet', '-B', 'main');
  put(home, {
    'default.project.json': JSON.stringify({ name: 'Hollow Game', servePlaceIds: [555], tree: { $className: 'DataModel', ServerStorage: { Server: { $path: 'src' } }, ReplicatedStorage: { Packages: { $path: 'Packages' } } } }),
    '.gitignore': 'Packages/\n', 'src/Round.lua': 'return 1\n', 'src/Hud.lua': 'return 1\n', 'src/Old.lua': 'return 1\n',
  });
  git(home, 'add', '-A');
  git(home, 'commit', '--quiet', '-m', 'first');
  git(home, 'push', '--quiet', '-u', 'origin', 'main');
  git(root, 'clone', '--quiet', origin, kim);
  put(kim, { 'src/Hud.lua': 'return "main now"\n' });
  git(kim, 'commit', '--quiet', '-am', "Kim's");
  git(kim, 'push', '--quiet');
  put(home, { 'Packages/Signal.lua': 'return "signal"\n', 'src/Round.lua': 'return "mine"\n', 'src/Other.lua': 'return "unfinished"\n', 'src/Old.lua': null });
  const dataDir = path.join(root, 'data');
  const rules = createRegistry();
  const sources = createSources({ rules, activity: new Activity(rules), dataDir, sleep: async () => {} });
  const project = { name: 'Hollow Game', projectPath: path.join(home, 'default.project.json') };
  const tip = git(kim, 'rev-parse', 'HEAD');
  return { root, origin, home, kim, dataDir, sources, project, tip };
}
/** Everything a run must leave as it was in a checkout. */
const stateOf = (dir) => {
  const inside = path.resolve(dir, git(dir, 'rev-parse', '--git-dir'));
  const index = fs.statSync(path.join(inside, 'index'));
  return {
    refs: git(dir, 'for-each-ref'), head: git(dir, '--no-optional-locks', 'rev-parse', 'HEAD', '--abbrev-ref', 'HEAD'), index: `${index.size} ${index.mtimeMs}`, fetchHead: fs.existsSync(path.join(inside, 'FETCH_HEAD')),
    status: git(dir, '--no-optional-locks', 'status', '--porcelain'), objects: git(dir, 'count-objects', '-v'),
  };
};

test('change: freshly fetched main plus only the files named; a file deleted here counts; the checkout is not touched', async () => {
  const r = repos();
  const before = stateOf(r.home);
  const run = await r.sources.freeze({ id: 'r1', project: r.project, change: ['src/Round.lua', 'src/Old.lua'] });
  assert.equal(read(path.join(run.repoDir, 'src/Round.lua')), 'return "mine"\n', 'the change');
  assert.equal(read(path.join(run.repoDir, 'src/Hud.lua')), 'return "main now"\n', 'main as the remote has it, not as this checkout last saw it');
  assert.equal(fs.existsSync(path.join(run.repoDir, 'src/Old.lua')), false, 'the deleted file');
  assert.equal(fs.existsSync(path.join(run.repoDir, 'src/Other.lua')), false, "someone else's unfinished file stays out");
  assert.equal(read(path.join(run.repoDir, 'Packages/Signal.lua')), 'return "signal"\n', 'ignored packages the project needs come from the folder');
  assert.equal(run.code.source, 'change');
  assert.deepEqual(run.code.main, { branch: 'main', commit: r.tip });
  assert.deepEqual(run.code.change, ['src/Round.lua', 'src/Old.lua']);
  assert.deepEqual(run.code.from_project_folder, ['Packages']);
  assert.equal(run.code.what, `main at ${r.tip.slice(0, 7)}, plus 2 files from the project folder`);
  assert.deepEqual(stateOf(r.home), before);

  // The next run fetches again.
  put(r.kim, { 'src/Hud.lua': 'return "newer"\n' });
  git(r.kim, 'commit', '--quiet', '-am', 'newer');
  git(r.kim, 'push', '--quiet');
  const next = await r.sources.freeze({ id: 'r2', project: r.project, change: ['src/Round.lua'] });
  assert.equal(read(path.join(next.repoDir, 'src/Hud.lua')), 'return "newer"\n');
  assert.equal(read(path.join(next.repoDir, 'src/Old.lua')), 'return 1\n', 'a deletion that was not named is not in');
  assert.deepEqual(stateOf(r.home), before);
});

test("change: a file that is nowhere, a folder, and a base branch that can't be fetched open nothing", async () => {
  const r = repos();
  await assert.rejects(r.sources.freeze({ id: 'a', project: r.project, change: ['src/Typo.lua', 'src/Round.lua'] }), (e) => e.fault === 'yours' && /not there: src\/Typo\.lua$/.test(e.message));
  await assert.rejects(r.sources.freeze({ id: 'b', project: r.project, change: ['src'] }), (e) => e.fault === 'yours' && /src is a folder/.test(e.message));
  fs.renameSync(r.origin, `${r.origin}.away`);
  await assert.rejects(r.sources.freeze({ id: 'c', project: r.project, change: ['src/Round.lua'] }), (e) => e.fault === 'gateway' && /could not fetch main/.test(e.message));
});

test('change: a named file no project path uses is said', async () => {
  const r = repos();
  put(r.home, { 'docs.md': 'words' });
  const run = await r.sources.freeze({ id: 'r1', project: r.project, change: ['docs.md', 'src/Round.lua'] });
  assert.deepEqual(run.code.unused_change, ['docs.md']);
});

/** Every file in a folder, its content and its time, .git left out. */
const filesOf = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .map((e) => ({ e, rel: path.relative(dir, path.join(e.parentPath, e.name)).replaceAll('\\', '/') })).filter(({ e, rel }) => e.isFile() && !/^\.git(\/|$)/.test(rel))
  .map(({ rel }) => [rel, `${fs.statSync(path.join(dir, rel)).mtimeMs} ${fs.readFileSync(path.join(dir, rel), 'utf8')}`]));
const all = (dir) => ({ ...stateOf(dir), files: filesOf(dir) });
/** A worktree of Alex's checkout on a branch of its own, one commit behind main, in a folder of worktrees. */
function worktree(r, name = 'work') {
  const work = path.join(r.root, 'trees', name);
  git(r.home, 'worktree', 'add', '--quiet', '-b', name, work, 'HEAD');
  return work;
}

test('source_dir: a worktree behind main, nothing of its own yet, tests main as it is now and says which commit', async () => {
  const r = repos();
  const work = worktree(r);
  const before = [all(r.home), all(work)];
  const run = await r.sources.freeze({ id: 'r1', project: r.project, sourceDir: work });
  assert.equal(read(path.join(run.repoDir, 'src/Hud.lua')), 'return "main now"\n', 'the commit it is behind by');
  assert.equal(read(path.join(run.repoDir, 'src/Round.lua')), 'return 1\n', "not the project folder's edit");
  assert.deepEqual(run.code.main, { branch: 'main', commit: r.tip });
  assert.equal(run.code.what, `source_dir merged with main at ${r.tip.slice(0, 7)}`);
  assert.equal(run.code.source_commit, git(work, 'rev-parse', 'HEAD'));
  assert.deepEqual([all(r.home), all(work)], before);
});

test('source_dir: commits, staged and unstaged edits, new files and a deletion are all in, merged with fetched main; neither checkout is touched', async () => {
  const r = repos();
  const work = worktree(r);
  put(work, { 'src/Round.lua': 'return "feature"\n' });
  git(work, 'commit', '--quiet', '-am', 'feature');
  put(work, { 'src/Staged.lua': 'return "staged"\n' });
  git(work, 'add', 'src/Staged.lua');
  put(work, { 'src/New.lua': 'return "not committed"\n', 'src/Round.lua': 'return "feature, edited"\n', 'src/Old.lua': null });
  const before = [all(r.home), all(work)];
  const run = await r.sources.freeze({ id: 'r1', project: r.project, sourceDir: work });
  const of = (rel) => (fs.existsSync(path.join(run.repoDir, rel)) ? read(path.join(run.repoDir, rel)) : null);
  assert.deepEqual(
    ['src/Round.lua', 'src/Staged.lua', 'src/New.lua', 'src/Old.lua', 'src/Hud.lua'].map(of),
    ['return "feature, edited"\n', 'return "staged"\n', 'return "not committed"\n', null, 'return "main now"\n'],
  );
  assert.equal(of('src/Other.lua'), null, "the project folder's own work stays out");
  assert.equal(of('Packages/Signal.lua'), 'return "signal"\n', "packages it has none of come from the project folder");
  assert.deepEqual([run.code.source, run.code.source_commit, run.code.main.commit, run.code.from_project_folder], ['source_dir', git(work, 'rev-parse', 'HEAD'), r.tip, ['Packages']]);
  assert.deepEqual([all(r.home), all(work)], before);
  // Its own packages, once it has some, and nothing of the project folder's.
  put(work, { 'Packages/Timer.lua': 'return "timer"\n' });
  const own = await r.sources.freeze({ id: 'r2', project: r.project, sourceDir: work });
  assert.deepEqual(fs.readdirSync(path.join(own.repoDir, 'Packages')), ['Timer.lua']);
  assert.equal(own.code.from_project_folder, undefined);
});

test("source_dir: a packages folder that is a link to the project folder's is read through it, and the link stays a link", async () => {
  const r = repos();
  const work = worktree(r);
  const at = path.join(work, 'Packages');
  fs.symlinkSync(path.join(r.home, 'Packages'), at, process.platform === 'win32' ? 'junction' : 'dir');
  const before = [stateOf(r.home), stateOf(work)];
  const run = await r.sources.freeze({ id: 'r1', project: r.project, sourceDir: work });
  assert.equal(read(path.join(run.repoDir, 'Packages/Signal.lua')), 'return "signal"\n');
  assert.equal(fs.lstatSync(path.join(run.repoDir, 'Packages')).isSymbolicLink(), false, 'real files in the frozen code');
  assert.deepEqual([stateOf(r.home), stateOf(work), fs.lstatSync(at).isSymbolicLink()], [...before, true]);
  await run.drop();
  assert.ok(fs.existsSync(path.join(r.home, 'Packages/Signal.lua')), "the project folder's packages are still there");
});

test('source_dir: a conflict with main, committed or not, ends the run, naming the files; so do an unfinished merge there and a folder of another repo', async () => {
  const r = repos();
  const work = worktree(r);
  put(work, { 'src/Hud.lua': 'return "clash"\n', 'src/Round.lua': 'return "fine"\n' });
  const clash = (e) => e.fault === 'yours' && /conflicts to resolve first: src\/Hud\.lua$/.test(e.message);
  const before = [all(r.home), all(work)];
  await assert.rejects(r.sources.freeze({ id: 'r1', project: r.project, sourceDir: work }), clash);
  assert.deepEqual([all(r.home), all(work)], before);
  assert.deepEqual(fs.readdirSync(path.join(r.dataDir, 'playtest-exports')), [], 'nothing is kept of it');
  git(work, 'commit', '--quiet', '-am', 'clash');
  await assert.rejects(r.sources.freeze({ id: 'r2', project: r.project, sourceDir: work }), clash);
  git(work, 'fetch', '--quiet', 'origin');
  assert.throws(() => git(work, 'merge', 'origin/main'));
  const merging = [all(r.home), all(work)];
  await assert.rejects(r.sources.freeze({ id: 'r3', project: r.project, sourceDir: work }), clash);
  assert.deepEqual([all(r.home), all(work)], merging);

  const other = path.join(r.root, 'other');
  git(r.root, 'init', '--quiet', '-b', 'main', other);
  git(other, 'remote', 'add', 'origin', 'https://example.com/other.git');
  await assert.rejects(r.sources.freeze({ id: 'r4', project: r.project, sourceDir: other }), (e) => e.fault === 'yours' && /another repo/.test(e.message));
  await assert.rejects(r.sources.freeze({ id: 'r5', project: r.project, sourceDir: r.dataDir }), (e) => e.fault === 'yours' && /not a git checkout/.test(e.message));
});

test('change: a new link reaches the copy, and a deleted link leaves the file it led to', async () => {
  const r = repos();
  git(r.kim, 'config', 'core.symlinks', 'false');
  put(r.root, { target: 'Hud.lua' });
  git(r.kim, 'update-index', '--add', '--cacheinfo', `120000,${git(r.kim, 'hash-object', '-w', path.join(r.root, 'target'))},src/Gone.lua`);
  git(r.kim, 'commit', '--quiet', '-m', 'link');
  git(r.kim, 'push', '--quiet');
  fs.symlinkSync('Hud.lua', path.join(r.home, 'src', 'New.lua'), 'file');
  const run = await r.sources.freeze({ id: 'r1', project: r.project, change: ['src/New.lua', 'src/Gone.lua'] });
  const there = (name) => fs.existsSync(path.join(run.repoDir, 'src', name));
  assert.deepEqual(['New.lua', 'Hud.lua', 'Gone.lua'].map(there), [true, true, false]);
});

test("source_dir: a linked repo beside the worktree is the one tested, its unfinished work included; with none there, the project folder's, and the answer says so", async () => {
  const r = repos();
  // The game reaches a shared framework through committed links out of its folder.
  const shared = path.join(r.root, 'framework');
  put(shared, { 'src/Knit.lua': 'return "shared"\n', 'src/Timer.lua': 'return "shared"\n' });
  git(shared, 'init', '--quiet', '-b', 'main');
  git(shared, 'add', '-A');
  git(shared, 'commit', '--quiet', '-m', 'framework');
  git(r.kim, 'config', 'core.symlinks', 'false');
  for (const [rel, to] of [['src/Framework', '../../framework/src'], ['src/Knit.lua', '../../framework/src/Knit.lua']]) {
    put(r.root, { target: to });
    git(r.kim, 'update-index', '--add', '--cacheinfo', `120000,${git(r.kim, 'hash-object', '-w', path.join(r.root, 'target'))},${rel}`);
  }
  git(r.kim, 'commit', '--quiet', '-m', 'links');
  git(r.kim, 'push', '--quiet');
  const work = worktree(r);

  const lone = await r.sources.freeze({ id: 'r1', project: r.project, sourceDir: work });
  assert.equal(read(path.join(lone.repoDir, 'src/Framework/Knit.lua')), 'return "shared"\n');
  assert.deepEqual(lone.code.from_project_folder, ['../framework', 'Packages']);

  const beside = path.join(r.root, 'trees', 'framework');
  git(shared, 'worktree', 'add', '--quiet', '-b', 'mine', beside);
  put(beside, { 'src/Knit.lua': 'return "beside"\n', 'src/Timer.lua': null });
  const before = [r.home, work, shared, beside].map(all);
  const run = await r.sources.freeze({ id: 'r2', project: r.project, sourceDir: work });
  assert.equal(read(path.join(run.repoDir, 'src/Framework/Knit.lua')), 'return "beside"\n');
  assert.equal(read(path.join(run.repoDir, 'src/Knit.lua')), 'return "beside"\n');
  assert.equal(fs.existsSync(path.join(run.repoDir, 'src/Framework/Timer.lua')), false, 'never filled in from the other one');
  assert.deepEqual(run.code.linked_repos, [{ repo: 'framework', commit: git(beside, 'rev-parse', 'HEAD'), changed_files: 1 }]);
  assert.deepEqual(run.code.from_project_folder, ['Packages']);
  assert.deepEqual([r.home, work, shared, beside].map(all), before);
});

test('linked repos: a shared framework reached through a link is named with its commit and how much differs from it', async () => {
  const r = repos();
  const shared = path.join(r.root, 'framework');
  put(shared, { 'src/Knit.lua': 'return 1\n', 'src/Timer.lua': 'return 1\n', 'README.md': 'x' });
  git(shared, 'init', '--quiet', '-b', 'main');
  git(shared, 'add', '-A');
  git(shared, 'commit', '--quiet', '-m', 'framework');
  put(shared, { 'src/Knit.lua': 'return 2\n', 'README.md': 'y' });
  fs.symlinkSync(path.join(shared, 'src'), path.join(r.home, 'src', 'Framework'), process.platform === 'win32' ? 'junction' : 'dir');
  const run = await r.sources.freeze({ id: 'r1', project: r.project });
  assert.deepEqual(run.code.linked_repos, [{ repo: 'framework', commit: git(shared, 'rev-parse', 'HEAD'), changed_files: 1 }]);
  assert.equal(run.code.main, undefined, 'the project folder is not tied to a commit');
});

test("sweep: the gateway's own copy of a repo goes once its checkout is gone", async () => {
  const r = repos();
  await (await r.sources.freeze({ id: 'r1', project: r.project, change: ['src/Round.lua'] })).drop();
  const bases = path.join(r.dataDir, 'playtest-bases');
  assert.equal(fs.readdirSync(bases).length, 1);
  const rules = createRegistry();
  const later = createSources({ rules, activity: new Activity(rules), dataDir: r.dataDir });
  await later.sweep();
  assert.equal(fs.readdirSync(bases).length, 1);
  fs.rmSync(r.home, { recursive: true, force: true });
  await later.sweep();
  assert.deepEqual(fs.readdirSync(bases), []);
});

test("change: the project's list of place-only scripts is main's, unless it is named like any other file", async () => {
  const r = repos();
  const list = (at) => ({ 'default.place-scripts.json': JSON.stringify({ scripts: [{ path: at, class: 'Script' }] }) });
  put(r.kim, list('Workspace.Main'));
  git(r.kim, 'add', '-A');
  git(r.kim, 'commit', '--quiet', '-m', 'list');
  git(r.kim, 'push', '--quiet');
  put(r.home, list('Workspace.Mine'));
  const listed = async (id, o) => { const f = await r.sources.freeze({ id, project: r.project, ...o }); return [Object.keys(f.placeScripts.list?.scripts ?? {}), f.code.unused_change]; };
  assert.deepEqual(await listed('a', { change: ['src/Round.lua'] }), [['Workspace.Main\tScript'], undefined]);
  assert.deepEqual(await listed('b', { change: ['default.place-scripts.json'] }), [['Workspace.Mine\tScript'], undefined]);
  assert.deepEqual(await listed('c', {}), [['Workspace.Mine\tScript'], undefined], 'the folder as it is');
});

/** What a git call does, whatever its options: the first word that is not one. */
const verbOf = (args) => args.find((a, i) => !a.startsWith('-') && !['-C', '-c', '--git-dir'].includes(args[i - 1]));
/** The same gateway with its git calls seen: each goes through on(verb, args, go), which answers it. */
const watched = (r, on) => {
  const rules = createRegistry();
  return createSources({ rules, activity: new Activity(rules), dataDir: r.dataDir, sleep: async () => {}, git: (args, o) => on(verbOf(args), args, () => runGit(args, o)) });
};

test('runs at once share the fetch they wait for and one listing of the commit, which asks git for no sizes', async () => {
  const r = repos();
  const calls = [];
  const sources = watched(r, (verb, args, go) => { calls.push([verb, ...args]); return go(); });
  const runs = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((id) => sources.freeze({ id, project: r.project, change: ['src/Round.lua'] })));
  assert.deepEqual([...new Set(runs.map((f) => f.code.hash))].length, 1);
  for (const f of runs) assert.equal(read(path.join(f.repoDir, 'src/Hud.lua')), 'return "main now"\n');
  const of = (verb) => calls.filter(([v]) => v === verb);
  assert.ok(of('fetch').length <= 2, `${of('fetch').length} fetches: the one under way, and one for everyone who came since`);
  assert.equal(of('ls-tree').length, 1);
  assert.equal(of('ls-tree')[0].includes('-l'), false, 'with sizes git opens every object of the commit');
  assert.equal(calls.filter((c) => c.some((a) => a.startsWith('--batch-check'))).length, 1, 'their sizes are asked once');

  const staged = await sources.freeze({ id: 'f', project: r.project, change: ['src/Round.lua', 'src/Old.lua'] });
  assert.equal(of('ls-tree').length, 1, 'the same commit is not listed again');
  assert.equal(fs.existsSync(path.join(staged.repoDir, 'src/Old.lua')), false, "a run's own deletion");
  const plain = await sources.freeze({ id: 'g', project: r.project, change: [] });
  assert.equal(read(path.join(plain.repoDir, 'src/Old.lua')), 'return 1\n', 'and only its own');
});

test('a run that comes while a fetch is under way fetches for itself: it never gets a main from before it was asked for', async () => {
  const r = repos();
  let second = null;
  const sources = watched(r, async (verb, args, go) => {
    const answer = await go();
    if (verb === 'fetch' && !second) {
      put(r.kim, { 'src/Hud.lua': 'return "newer"\n' });
      git(r.kim, 'commit', '--quiet', '-am', 'newer');
      git(r.kim, 'push', '--quiet');
      second = sources.freeze({ id: 'b', project: r.project, change: [] });
      await new Promise((done) => { setTimeout(done, 300); });
    }
    return answer;
  });
  const first = await sources.freeze({ id: 'a', project: r.project, change: [] });
  assert.equal(read(path.join(first.repoDir, 'src/Hud.lua')), 'return "main now"\n');
  assert.equal(read(path.join((await second).repoDir, 'src/Hud.lua')), 'return "newer"\n');
});

test('git that gave no answer ends the run as the gateway\'s fault, whichever call it was, and is not kept for the next run', async () => {
  const r = repos();
  const work = worktree(r);
  git(work, 'push', '--quiet', 'origin', 'work');
  const stopped = { code: null, stdout: Buffer.alloc(0), stderr: '', problem: 'timed out after 60s' };
  let stop = null;
  const seen = new Set();
  const sources = watched(r, (verb, args, go) => { seen.add(verb); return verb === stop ? Promise.resolve(stopped) : go(); });
  for (const [kind, source] of Object.entries({ change: { change: ['src/Round.lua'] }, source_dir: { sourceDir: work }, ref: { ref: 'work' } })) {
    seen.clear();
    stop = null;
    await (await sources.freeze({ id: kind, project: r.project, ...source })).drop();
    // The gateway's repo is there, and the commit's list and sizes are known by now: those two are asked for again below.
    for (const verb of [...seen].filter((v) => v !== 'init' && v !== 'ls-tree')) {
      stop = verb;
      await assert.rejects(sources.freeze({ id: `${kind}-${verb}`, project: r.project, ...source }), (e) => e.fault === 'gateway' && /git gave no answer: timed out after 60s\. That is the gateway, not your code/.test(e.message), `${kind}: ${verb}`);
    }
  }
  stop = 'ls-tree';
  const fresh = watched(r, (verb, args, go) => (verb === stop ? Promise.resolve(stopped) : go()));
  await assert.rejects(fresh.freeze({ id: 'x', project: r.project, change: [] }), (e) => e.fault === 'gateway' && /^could not list the files: git gave no answer/.test(e.message));
  stop = null;
  assert.equal((await fresh.freeze({ id: 'y', project: r.project, change: [] })).code.main.commit, r.tip);
});

test('a file git stopped in the middle of is never taken as it is, and a project inside the project never left out', async () => {
  const r = repos();
  put(r.kim, { 'src/Inner/default.project.json': JSON.stringify({ name: 'Inner', tree: { $path: '../../lib' } }), 'lib/Deep.lua': 'return "deep"\n' });
  git(r.kim, 'add', '-A');
  git(r.kim, 'commit', '--quiet', '-m', 'inner');
  git(r.kim, 'push', '--quiet');
  let reads = 0;
  let stopAt = 0;
  const sources = watched(r, async (verb, args, go) => {
    const stopped = args.at(-1) === '--batch' && ++reads === stopAt;
    const r = await go();
    return stopped ? { ...r, code: null, stdout: r.stdout.subarray(0, -3), problem: 'timed out after 120s' } : r; // the last file without its end
  });
  const whole = await sources.freeze({ id: 'a', project: r.project, change: [] });
  assert.equal(read(path.join(whole.repoDir, 'lib/Deep.lua')), 'return "deep"\n');
  const all = reads;
  assert.ok(all >= 3, 'the project, the one inside it, and the rest');
  for (stopAt = 1; stopAt <= all; stopAt++) {
    reads = 0;
    // The second look at the files goes again when it fails (sources.js look): then it is the whole code, or the run ends.
    const end = await sources.freeze({ id: `b${stopAt}`, project: r.project, change: [] }).then((f) => f.code.hash, (e) => `${e.fault}: ${e.message}`);
    if (end !== whole.code.hash) assert.match(end, /^gateway: could not read the files from git: git gave no answer/, `read ${stopAt} of ${all}`);
    if (stopAt <= 3) assert.notEqual(end, whole.code.hash, `read ${stopAt}: the first look and the files themselves are read once`);
  }
});

test('git that could not start, or crashed as Windows ends a process without memory, is not taken for a no', async () => {
  const r = repos();
  for (const broken of [() => Promise.reject(new Error('spawn ENOMEM')), () => Promise.resolve({ code: 0xC0000142, stdout: Buffer.alloc(0), stderr: '' })]) { // STATUS_DLL_INIT_FAILED
    const sources = watched(r, broken);
    await assert.rejects(sources.freeze({ id: 'a', project: r.project, change: [] }), (e) => e.fault === 'gateway' && /git gave no answer: it (did not start \(spawn ENOMEM\)|crashed \(exit code 3221225794\))/.test(e.message));
  }
});
