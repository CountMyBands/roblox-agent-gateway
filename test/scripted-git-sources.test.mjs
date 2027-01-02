// Where run_playtest's code comes from when it is not the project folder as it stands (src/features/scripted: gitSources.js,
// gitRefs.js, staged.js), against real git repos in temp folders (git-fixture.mjs): freshly fetched main plus only the files
// named (change), another checkout merged with it (source_dir), a folder's work on top of it (staged_dir), or commits alone
// (ref), linked repos included. A conflict or a file that is not there names itself, git that gives no answer is the
// gateway's fault, and no checkout is written to: not its files, its index, its HEAD, its branches or its remote branches.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { runGit } from '../src/features/scripted/gitSources.js';
import { createSources } from '../src/features/scripted/sources.js';
import { PROJECT, addLink, clone, commit, git, hollowGame, put, read, repo, stateOf, template } from './git-fixture.mjs';

/** What a git call does, whatever its options: the first word that is not one. */
const verbOf = (args) => args.find((a, i) => !a.startsWith('-') && !['-C', '-c', '--git-dir'].includes(args[i - 1]));
/** The gateway's sources on a data folder. on(verb, args, go): sees each git call and answers it, go() being git's own answer. */
const sourcesOf = ({ dataDir }, on = (_verb, _args, go) => go()) => {
  const rules = createRegistry();
  return createSources({ rules, activity: new Activity(rules), dataDir, sleep: async () => {}, git: (args, o) => on(verbOf(args), args, () => runGit(args, o)) });
};
/** Another commit on the remote's main, from Kim's clone. */
const push = (r, files) => { commit(r.kim, 'newer', files); git(r.kim, 'push', '--quiet', 'origin', 'main'); };

test('change: freshly fetched main plus only the files named; a file deleted here counts; the checkout is not touched', async () => {
  const r = hollowGame();
  const sources = sourcesOf(r);
  const before = stateOf(r.home);
  const run = await sources.freeze({ id: 'r1', project: r.project, change: ['src/Round.lua', 'src/Old.lua'] });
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
  push(r, { 'src/Hud.lua': 'return "newer"\n' });
  const next = await sources.freeze({ id: 'r2', project: r.project, change: ['src/Round.lua'] });
  assert.equal(read(path.join(next.repoDir, 'src/Hud.lua')), 'return "newer"\n');
  assert.equal(read(path.join(next.repoDir, 'src/Old.lua')), 'return 1\n', 'a deletion that was not named is not in');
  assert.deepEqual(stateOf(r.home), before);
});

test('source_dir: commits, staged and unstaged edits, new files and a deletion are all in, merged with fetched main; neither checkout is touched', async () => {
  const r = hollowGame();
  const sources = sourcesOf(r);
  const { work } = r;
  const head = commit(work, 'feature', { 'src/Round.lua': 'return "feature"\n' });
  put(work, { 'src/Staged.lua': 'return "staged"\n' });
  git(work, 'add', 'src/Staged.lua');
  put(work, { 'src/New.lua': 'return "not committed"\n', 'src/Round.lua': 'return "feature, edited"\n', 'src/Old.lua': null });
  const before = [stateOf(r.home), stateOf(work)];
  const run = await sources.freeze({ id: 'r1', project: r.project, sourceDir: work });
  const of = (rel) => (fs.existsSync(path.join(run.repoDir, rel)) ? read(path.join(run.repoDir, rel)) : null);
  assert.deepEqual(
    ['src/Round.lua', 'src/Staged.lua', 'src/New.lua', 'src/Old.lua', 'src/Hud.lua'].map(of),
    ['return "feature, edited"\n', 'return "staged"\n', 'return "not committed"\n', null, 'return "main now"\n'],
  );
  assert.equal(of('src/Other.lua'), null, "the project folder's own work stays out");
  assert.equal(of('Packages/Signal.lua'), 'return "signal"\n', "packages it has none of come from the project folder");
  assert.deepEqual([run.code.source, run.code.source_commit, run.code.main.commit, run.code.from_project_folder], ['source_dir', head, r.tip, ['Packages']]);
  assert.deepEqual([stateOf(r.home), stateOf(work)], before);
  // Its own packages, once it has some, and nothing of the project folder's.
  put(work, { 'Packages/Timer.lua': 'return "timer"\n' });
  const own = await sources.freeze({ id: 'r2', project: r.project, sourceDir: work });
  assert.deepEqual(fs.readdirSync(path.join(own.repoDir, 'Packages')), ['Timer.lua']);
  assert.equal(own.code.from_project_folder, undefined);
});

test('runs at once share the fetch they wait for and one listing of the commit, which asks git for no sizes', async () => {
  const r = hollowGame();
  const calls = [];
  const sources = sourcesOf(r, (verb, args, go) => { calls.push([verb, ...args]); return go(); });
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
  const r = hollowGame();
  let second = null;
  let ready;
  const waits = new Promise((done) => { ready = done; });
  const sources = sourcesOf(r, async (verb, _args, go) => {
    const answer = await go();
    if (verb === 'remote' && second) ready(); // the second run knows its remote: next it asks for that fetch
    if (verb === 'fetch' && !second) {
      push(r, { 'src/Hud.lua': 'return "newer"\n' });
      second = sources.freeze({ id: 'b', project: r.project, change: [] });
      await waits;
      for (let i = 0; i < 20; i++) await new Promise((done) => { setImmediate(done); });
    }
    return answer;
  });
  const first = await sources.freeze({ id: 'a', project: r.project, change: [] });
  assert.equal(read(path.join(first.repoDir, 'src/Hud.lua')), 'return "main now"\n');
  assert.equal(read(path.join((await second).repoDir, 'src/Hud.lua')), 'return "newer"\n');
});

test('git that gave no answer ends the run as the gateway\'s fault, whichever call it was, and is not kept for the next run', async () => {
  const r = hollowGame();
  const stopped = { code: null, stdout: Buffer.alloc(0), stderr: '', problem: 'timed out after 60s' };
  let stop = null;
  const seen = new Set();
  // Every git command goes one of two ways (gitSources.js ask, git), so each is stopped once, in the first kind of run that has it.
  // The gateway's repo is there, and the commit's list and sizes are known by then: those two are asked for again below.
  const tried = new Set(['init', 'ls-tree']);
  const sources = sourcesOf(r, (verb, args, go) => { seen.add(verb); return verb === stop ? Promise.resolve(stopped) : go(); });
  for (const [kind, source] of Object.entries({ change: { change: ['src/Round.lua'] }, source_dir: { sourceDir: r.work }, ref: { ref: 'work' } })) {
    seen.clear();
    stop = null;
    await (await sources.freeze({ id: kind, project: r.project, ...source })).drop();
    for (const verb of [...seen].filter((v) => !tried.has(v))) {
      stop = verb;
      tried.add(verb);
      await assert.rejects(sources.freeze({ id: `${kind}-${verb}`, project: r.project, ...source }), (e) => e.fault === 'gateway' && /git gave no answer: timed out after 60s\. That is the gateway, not your code/.test(e.message), `${kind}: ${verb}`);
    }
  }
  stop = 'ls-tree';
  const fresh = sourcesOf(r, (verb, args, go) => (verb === stop ? Promise.resolve(stopped) : go()));
  await assert.rejects(fresh.freeze({ id: 'x', project: r.project, change: [] }), (e) => e.fault === 'gateway' && /^could not list the files: git gave no answer/.test(e.message));
  stop = null;
  assert.equal((await fresh.freeze({ id: 'y', project: r.project, change: [] })).code.main.commit, r.tip);
  // It could not start, or crashed as Windows ends a process without memory (STATUS_DLL_INIT_FAILED): not a no either.
  for (const broken of [() => Promise.reject(new Error('spawn ENOMEM')), () => Promise.resolve({ code: 0xC0000142, stdout: Buffer.alloc(0), stderr: '' })]) {
    await assert.rejects(sourcesOf(r, broken).freeze({ id: 'a', project: r.project, change: [] }), (e) => e.fault === 'gateway' && /git gave no answer: it (did not start \(spawn ENOMEM\)|crashed \(exit code 3221225794\))/.test(e.message));
  }
});

test('a file git stopped in the middle of is never taken as it is, and a project inside the project never left out', async () => {
  const r = hollowGame();
  push(r, { 'src/Inner/default.project.json': JSON.stringify({ name: 'Inner', tree: { $path: '../../lib' } }), 'lib/Deep.lua': 'return "deep"\n' });
  let reads = 0;
  let stopAt = 0;
  const sources = sourcesOf(r, async (verb, args, go) => {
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

test('staged_dir: a path that leaves the folder or the project, or that git ignores, ends the run; so does a link', async () => {
  const r = hollowGame();
  const sources = sourcesOf(r);
  const staged = path.join(r.root, 'staged');
  put(staged, { 'src/src/Round.lua': 'return "staged"\n' });
  put(r.root, { 'elsewhere/Secret.lua': 'return 0\n' });
  const refused = async (list, said) => {
    put(staged, { 'staged.json': JSON.stringify(list) });
    await assert.rejects(sources.freeze({ id: 'r1', project: r.project, stagedDir: staged }), (e) => { assert.equal(e.fault, 'yours', e.message); assert.match(e.message, said); return true; });
    const exports = path.join(r.dataDir, 'playtest-exports');
    assert.deepEqual(fs.existsSync(exports) ? fs.readdirSync(exports) : [], [], 'nothing of it stays');
  };
  for (const list of [{ code: '../elsewhere' }, { code: path.join(r.root, 'elsewhere') }, { code: 'src', gone: ['../x.lua'] }, { code: 'src', gone: ['.git/config'] }, { models: [{ file: '../a.rbxm', parent: 'Workspace', roots: ['A'], instances: 1 }] }]) {
    await refused(list, /leads out of staged_dir or the project/);
  }
  put(staged, { 'src/Packages/Signal.lua': 'return "mine"\n' });
  await refused({ code: 'src' }, /Packages\/Signal\.lua leads out of/);
  fs.rmSync(path.join(staged, 'src/Packages'), { recursive: true });
  fs.symlinkSync(path.join(r.root, 'elsewhere'), path.join(staged, 'src/src/More'), 'junction');
  await refused({ code: 'src' }, /src\/More leads out of/);
});

/**
 * The game with a shared framework beside it that it links to, as a checkout without real links has those: the framework's
 * remote lacks the hub's last commit, and both checkouts have unfinished work. Kim pushed feat/round, feat/hud (which
 * conflicts with main) and main.
 */
const linked = template((root) => {
  const shared = repo(root, 'framework.git', 'framework');
  commit(shared, 'framework', { 'src/Knit.lua': 'return "pushed"\n', 'src/Timer.lua': 'return 1\n', '.gitignore': 'src/Vendor/\n' });
  git(shared, 'push', '--quiet', 'origin', 'main');
  const local = commit(shared, 'only on the hub', { 'src/Knit.lua': 'return "hub commit"\n' });
  put(shared, { 'src/Knit.lua': 'return "unfinished"\n', 'src/New.lua': 'return 1\n', 'src/Timer.lua': null, 'src/Vendor/Lib.lua': 'return "ignored"\n' });

  const home = repo(root, 'origin.git', 'game');
  git(home, 'config', 'core.symlinks', 'false');
  put(home, { 'default.project.json': PROJECT, '.gitignore': 'Packages/\n', 'src/Round.lua': 'return 1\n', 'src/Hud.lua': 'return 1\n' });
  for (const [rel, to] of [['src/Framework', '../../framework/src'], ['src/Knit.lua', '../../framework/src/Knit.lua']]) { addLink(home, rel, to); put(home, { [rel]: to }); }
  commit(home, 'first');
  git(home, 'push', '--quiet', 'origin', 'main');
  const kim = clone(root, 'origin.git', 'kim', '-c', 'core.symlinks=false');
  git(kim, 'checkout', '--quiet', '-b', 'feat/round');
  const branch = commit(kim, 'round', { 'src/Round.lua': 'return "branch"\n' });
  git(kim, 'checkout', '--quiet', '-b', 'feat/hud', 'main');
  commit(kim, 'mine', { 'src/Hud.lua': 'return "theirs"\n' });
  git(kim, 'checkout', '--quiet', 'main');
  const main = commit(kim, 'hud', { 'src/Hud.lua': 'return "main now"\n' });
  git(kim, 'push', '--quiet', 'origin', 'main', 'feat/hud', 'feat/round', 'feat/round:refs/pull/12/head');
  put(home, { 'Packages/Signal.lua': 'return "signal"\n', 'src/Round.lua': 'return "unfinished"\n', 'src/Other.lua': 'return "unfinished"\n' });
  return { commits: { branch, main, local } };
});
/** A copy of it. freeze(ref): the code a run with that ref tests. */
function linkedGame() {
  const { root, commits } = linked();
  const [home, shared, dataDir] = ['game', 'framework', 'data'].map((n) => path.join(root, n));
  const sources = sourcesOf({ dataDir });
  let n = 0;
  return { root, home, shared, dataDir, commits, freeze: (ref) => sources.freeze({ id: `r${++n}`, project: { name: 'Hollow Game', projectPath: path.join(home, 'default.project.json') }, ref, linkedRefs: {} }) };
}

test('ref: a branch another PC pushed, merged with the newest main; the linked repo as committed on the hub; no unfinished work, no checkout touched', async () => {
  const r = linkedGame();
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

test('ref: a conflict with main names the files; a ref that is not there, or no ref at all, never reaches git as an option', async () => {
  const r = linkedGame();
  const fails = (ref, text) => assert.rejects(r.freeze(ref), (e) => { assert.match(e.message, text); assert.equal(e.fault, 'yours'); return true; });
  await fails('feat/hud', /^feat\/hud conflicts with main in src\/Hud\.lua: merge main into it/);
  await fails('feat/nope', /remote has no feat\/nope: push it first/);
  const made = path.join(r.root, 'made');
  for (const bad of [`--upload-pack=touch ${made}`, 'main:refs/heads/x', 'x\ny', '+main']) await fails(bad, bad === '+main' ? /remote has no/ : /is not a branch name/);
  assert.equal(fs.existsSync(made), false);
  assert.deepEqual(fs.readdirSync(path.join(r.dataDir, 'playtest-exports')), [], 'nothing of a failed one is left');
});
