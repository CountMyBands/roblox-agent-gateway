// publish_place (the user 2026-12-14: "publish builds ... to this place"): the build export from a pushed commit
// (buildSource.js, real git repos in a temp folder) and the publish flow (publishBuild.js, with fakes): only a place on
// Places agents can publish, the commit and not the working folder, linked repos and git-ignored paths filled and
// listed, a missing path failing loudly, the merge's refusals (drift, removals, loss), the record of the last publish,
// one publish per place at a time, and a dry run that stops before the post. The Lune merge itself: publish-merge.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { exportBuild } from '../src/features/testCopies/buildSource.js';
import { createPublishBuild } from '../src/features/testCopies/publishBuild.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';

/** git in a folder, no window, answers stdout. @param {string} cwd @param {string[]} args @param {string} [input] */
const git = (cwd, args, input) => execFileSync('git', ['-c', 'user.name=Tester', '-c', 'user.email=tester@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd, windowsHide: true, encoding: 'utf8', ...(input !== undefined ? { input } : {}) }).trim();

/** @param {string} file @param {string} text */
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

/** A git symlink in the index (mode 120000) without one on disk, as a Windows checkout without symlinks has it. @param {string} repo @param {string} at @param {string} target */
const addSymlink = (repo, at, target) => {
  const blob = git(repo, ['hash-object', '-w', '--stdin'], target);
  git(repo, ['update-index', '--add', '--cacheinfo', `120000,${blob},${at}`]);
};

/** A clone of a new bare repo (its origin), on branch main, with origin/HEAD set after the first push. @param {string} root @param {string} name */
function repoWithOrigin(root, name) {
  const bare = path.join(root, 'remotes', `${name}.git`);
  fs.mkdirSync(bare, { recursive: true });
  git(bare, ['init', '--bare', '--quiet', '-b', 'main']);
  const work = path.join(root, name);
  git(root, ['clone', '--quiet', bare, work]);
  return {
    work,
    /** commit what is staged (all when stageAll), push, answer the sha @param {string} message */
    push(message, stageAll = true) {
      if (stageAll) git(work, ['add', '-A']);
      git(work, ['commit', '--quiet', '-m', message]);
      git(work, ['push', '--quiet', 'origin', 'HEAD:main']);
      git(work, ['remote', 'set-head', 'origin', 'main']);
      return git(work, ['rev-parse', 'HEAD']);
    },
  };
}

/**
 * A game repo whose project maps its own code, a folder symlinked into a sibling library repo, and a git-ignored
 * Packages folder; both repos pushed. @param {import('node:test').TestContext} t
 */
function world(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-publish-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const lib = repoWithOrigin(root, 'SharedLib');
  write(path.join(lib.work, 'lib', 'Util.lua'), 'return "util v1"\n');
  const libFirst = lib.push('lib v1');
  write(path.join(lib.work, 'lib', 'Util.lua'), 'return "util v2"\n');
  const libSecond = lib.push('lib v2');

  const game = repoWithOrigin(root, 'Hollow-Game');
  write(path.join(game.work, 'default.project.json'), JSON.stringify({
    name: 'Hollow Game',
    tree: { $className: 'DataModel', ReplicatedStorage: { Shared: { $path: 'src/shared' }, Lib: { $path: 'src/lib' }, Packages: { $path: 'Packages' } } },
  }));
  write(path.join(game.work, 'src', 'shared', 'Main.lua'), 'return "main at the commit"\n');
  write(path.join(game.work, '.gitignore'), 'Packages/\n');
  git(game.work, ['add', '-A']);
  addSymlink(game.work, 'src/lib', '../../SharedLib/lib');
  // An agent's skill folder linked to nowhere on this PC: outside the Rojo tree, so not part of the build.
  addSymlink(game.work, '.agents/skills/tidy', '../../../Elsewhere/skills/tidy');
  const pushed = game.push('build 1', false);
  // Packages/ is installed on this PC only (git-ignored).
  write(path.join(game.work, 'Packages', 'Promise.lua'), 'return "promise"\n');
  return { root, lib, game, pushed, libFirst, libSecond, projectPath: path.join(game.work, 'default.project.json'), dest: path.join(root, 'out', 'build') };
}

// Line endings as this PC's git config writes them (core.autocrlf), the same as the checkout Rojo serves.
const read = (/** @type {string} */ file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

test('the export is the commit: its own files, a linked repo at its default branch (sha recorded), and git-ignored named paths from the folder, listed', async (t) => {
  const w = world(t);
  // The shared checkout's folder and index say other things: neither is read.
  write(path.join(w.game.work, 'src', 'shared', 'Main.lua'), 'return "edited, not committed"\n');
  write(path.join(w.game.work, 'src', 'shared', 'Staged.lua'), 'return "staged, not committed"\n');
  git(w.game.work, ['add', 'src/shared/Staged.lua']);

  const out = /** @type {*} */ (await exportBuild({ projectPath: w.projectPath, commit: w.pushed.slice(0, 12), dest: w.dest }));
  assert.equal(out.error, undefined, out.error);
  assert.equal(out.commit, w.pushed, 'the full sha of the short one asked');
  assert.equal(out.branch, 'origin/main');
  assert.equal(read(path.join(w.dest, 'src', 'shared', 'Main.lua')), 'return "main at the commit"\n');
  assert.equal(fs.existsSync(path.join(w.dest, 'src', 'shared', 'Staged.lua')), false, 'the index of the checkout is not the commit');
  assert.equal(read(path.join(w.dest, 'src', 'lib', 'Util.lua')), 'return "util v2"\n', "the linked repo's default branch");
  assert.deepEqual(out.linked, [{ repo: 'SharedLib', commit: w.libSecond, ref: 'origin/main', pinned: false, links: 1 }]);
  assert.deepEqual(out.fromFolder, ['Packages']);
  assert.equal(read(path.join(w.dest, 'Packages', 'Promise.lua')), 'return "promise"\n');
  assert.equal(out.projectFile, path.join(w.dest, 'default.project.json'));
  assert.deepEqual(fs.readdirSync(path.dirname(w.dest)).sort(), ['build'], 'no linked checkout or index file is left beside it');
  assert.equal(fs.existsSync(path.join(w.dest, '.agents', 'skills', 'tidy')), false, 'a link outside the Rojo tree is left out, not reported missing');
});

test('linked_commits pins a linked repo by its folder name', async (t) => {
  const w = world(t);
  const out = /** @type {*} */ (await exportBuild({ projectPath: w.projectPath, commit: w.pushed, dest: w.dest, linkedCommits: { SharedLib: w.libFirst } }));
  assert.equal(out.error, undefined, out.error);
  assert.equal(read(path.join(w.dest, 'src', 'lib', 'Util.lua')), 'return "util v1"\n');
  assert.deepEqual(out.linked, [{ repo: 'SharedLib', commit: w.libFirst, ref: `${w.libFirst} (origin/main)`, pinned: true, links: 1 }]);
});

test("a linked repo gives the pushed tip of the branch it has checked out, not its remote's default branch nor its folder", async (t) => {
  const w = world(t);
  git(w.lib.work, ['checkout', '--quiet', '-b', 'style']);
  write(path.join(w.lib.work, 'lib', 'Util.lua'), 'return "util style"\n');
  git(w.lib.work, ['commit', '--quiet', '-am', 'style pass']);
  git(w.lib.work, ['push', '--quiet', '-u', 'origin', 'style']);
  const style = git(w.lib.work, ['rev-parse', 'HEAD']);
  write(path.join(w.lib.work, 'lib', 'Util.lua'), 'return "util being edited"\n');
  const out = /** @type {*} */ (await exportBuild({ projectPath: w.projectPath, commit: w.pushed, dest: w.dest }));
  assert.equal(out.error, undefined, out.error);
  assert.equal(read(path.join(w.dest, 'src', 'lib', 'Util.lua')), 'return "util style"\n');
  assert.deepEqual(out.linked, [{ repo: 'SharedLib', commit: style, ref: 'origin/style', pinned: false, links: 1 }]);
  // A pin may be on either: the default branch's commit is still taken.
  const pinned = /** @type {*} */ (await exportBuild({ projectPath: w.projectPath, commit: w.pushed, dest: path.join(w.root, 'out', 'p'), linkedCommits: { SharedLib: w.libFirst } }));
  assert.equal(pinned.linked[0].commit, w.libFirst);
});

test('a linked repo with no remote at all gives its checked-out branch\'s last commit, never its working folder', async (t) => {
  const w = world(t);
  git(w.lib.work, ['remote', 'remove', 'origin']);
  write(path.join(w.lib.work, 'lib', 'Util.lua'), 'return "util local"\n');
  git(w.lib.work, ['commit', '--quiet', '-am', 'local only']);
  const local = git(w.lib.work, ['rev-parse', 'HEAD']);
  write(path.join(w.lib.work, 'lib', 'Util.lua'), 'return "util being edited"\n');
  const out = /** @type {*} */ (await exportBuild({ projectPath: w.projectPath, commit: w.pushed, dest: w.dest }));
  assert.equal(out.error, undefined, out.error);
  assert.equal(read(path.join(w.dest, 'src', 'lib', 'Util.lua')), 'return "util local"\n');
  assert.deepEqual(out.linked, [{ repo: 'SharedLib', commit: local, ref: 'main (this PC only: SharedLib has no origin)', pinned: false, links: 1 }]);
});

test('a commit that is not pushed to the default branch is refused, and so is a pin that is not', async (t) => {
  const w = world(t);
  write(path.join(w.game.work, 'src', 'shared', 'Local.lua'), 'return 1\n');
  git(w.game.work, ['add', 'src/shared/Local.lua']);
  git(w.game.work, ['commit', '--quiet', '-m', 'not pushed']);
  const local = git(w.game.work, ['rev-parse', 'HEAD']);
  const out = /** @type {*} */ (await exportBuild({ projectPath: w.projectPath, commit: local, dest: w.dest }));
  assert.match(out.error, /is not on origin\/main in Hollow-Game: publish_place publishes only a commit that is pushed/);
  const unknown = /** @type {*} */ (await exportBuild({ projectPath: w.projectPath, commit: 'abcdef1234', dest: path.join(w.root, 'out', 'b2') }));
  assert.match(unknown.error, /Commit abcdef1234 is not on origin\/main/);

  write(path.join(w.lib.work, 'lib', 'Util.lua'), 'return "util local"\n');
  git(w.lib.work, ['commit', '--quiet', '-am', 'lib not pushed']);
  const libLocal = git(w.lib.work, ['rev-parse', 'HEAD']);
  const pin = /** @type {*} */ (await exportBuild({ projectPath: w.projectPath, commit: w.pushed, dest: path.join(w.root, 'out', 'b3'), linkedCommits: { SharedLib: libLocal } }));
  assert.match(pin.error, /is not on origin\/main in SharedLib/);
  assert.deepEqual(fs.readdirSync(path.join(w.root, 'out')).filter((f) => f.includes('linked')), [], 'no linked checkout is left');
});

test('a named path or a symlink target that is nowhere fails the export with the whole list: never a partial tree', async (t) => {
  const w = world(t);
  fs.rmSync(path.join(w.game.work, 'Packages'), { recursive: true });
  fs.rmSync(path.join(w.lib.work, '..', 'SharedLib'), { recursive: true });
  const out = /** @type {*} */ (await exportBuild({ projectPath: w.projectPath, commit: w.pushed, dest: w.dest }));
  assert.match(out.error, /The build would be missing 2 path\(s\), so nothing was published/);
  assert.deepEqual(out.missing, ['src/lib -> ../../SharedLib/lib (in no git repo on this PC)', 'Packages']);
});

// ------------------------------------------------------------ the publish flow (fakes)

/**
 * A publish_place with fakes around it: the download, the Rojo build servers and builds, the Lune merge, the key.
 * @param {{listed?: string[], key?: string|null, exportBuild?: *, post?: (o: *) => Promise<*>, report?: (o: *) => *, losses?: {lost: string, instances: string[]}[], download?: () => Promise<*>}} [o]
 */
function flow({ listed = ['7001'], key = null, exportBuild: exp, post, report, losses = [], download } = {}) {
  const rules = createRegistry();
  rules.useValues({ global: { 'uploads.publish.placesAgentsCanPublish': listed } });
  const activity = new Activity(rules);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-publish-flow-'));
  const log = /** @type {string[]} */ ([]);
  const project = { id: 'p1', name: 'Hollow Game', projectPath: path.join(dataDir, 'game', 'default.project.json'), placeIds: [7001] };
  fs.mkdirSync(path.dirname(project.projectPath), { recursive: true });
  fs.writeFileSync(project.projectPath, JSON.stringify({ name: 'Hollow Game', servePlaceIds: [7001], tree: { $className: 'DataModel' } }));
  const servers = {
    find: (/** @type {*} */ q) => (q === 'Hollow Game' || q === 'p1' ? { project } : { error: `No Rojo project matches '${q}'.` }),
    addBuild: (/** @type {string} */ file) => { log.push(`serve ${path.basename(path.dirname(file))}`); return { project: { id: 'build-1', name: 'Hollow Game', projectPath: file, port: 34999 } }; },
    removeBuild: async (/** @type {string} */ id) => { log.push(`unserve ${id}`); },
    waitRunning: async () => true,
  };
  const copies = { downloadPlace: download ?? (async (/** @type {number} */ placeId) => { log.push(`download ${placeId}`); return { bytes: Buffer.from('<roblox!live'), via: 'key' }; }) };
  /** @type {*[]} */
  const merges = [];
  const merger = {
    build: async (/** @type {string} */ file, /** @type {string} */ out) => { log.push(`build ${path.basename(path.dirname(file))} -> ${path.basename(out)}`); return out; },
    merge: async (/** @type {*} */ o) => {
      merges.push(o);
      log.push(`merge ${o.download.toString()} + ${path.basename(o.build)}${o.prevBuild ? ` (previous ${path.basename(o.prevBuild)})` : ''}`);
      const r = {
        scripts: { added: ['ReplicatedStorage/Shared/New'], changed: ['ReplicatedStorage/Shared/Main'], removed: {} },
        instances: { added: 1, removed: 0, updated: 1 }, removed: {}, notSet: {}, skipped: { 'Part.Capabilities': 2 }, properties: { 'ModuleScript.Source': 1 },
        drift: o.prevBuild ? { changed: {}, missing: {}, checked: 3 } : null, problems: {},
      };
      return { bytes: Buffer.from('<roblox!merged'), report: report ? report(r) : r, losses };
    },
  };
  const posts = /** @type {*[]} */ ([]);
  const publisher = {
    whyNot: async () => (key === null ? null : key),
    publishBytes: async (/** @type {*} */ o) => { posts.push(o); log.push(`post ${o.placeId}`); return post ? post(o) : { ok: true, version: 12, bytes: o.bytes.length }; },
  };
  const fakeExport = exp ?? (async (/** @type {*} */ o) => {
    fs.mkdirSync(o.dest, { recursive: true });
    fs.writeFileSync(path.join(o.dest, 'default.project.json'), '{}');
    log.push(`export ${o.commit.slice(0, 7)}${Object.keys(o.linkedCommits ?? {}).length ? ` pins ${JSON.stringify(o.linkedCommits)}` : ''}`);
    return { dir: o.dest, projectFile: path.join(o.dest, 'default.project.json'), commit: o.commit.padEnd(40, '0'), branch: 'origin/main', linked: [{ repo: 'SharedLib', commit: 'f'.repeat(40), ref: 'origin/main', pinned: false, links: 3 }], fromFolder: ['Packages'] };
  });
  const p = createPublishBuild({
    rules, activity, dataDir, copies: /** @type {*} */ (copies), servers: () => /** @type {*} */ (servers), merger: /** @type {*} */ (merger),
    readTree: async (port) => { log.push(`tree ${port}`); return { root: 'r', instances: { r: { n: 'Game', c: 'DataModel', p: [], u: true, k: [] } } }; },
    publisher: () => /** @type {*} */ (publisher), universeOf: async () => 9001, exportBuild: fakeExport,
  });
  return { p, rules, activity, log, posts, merges, dataDir, project: /** @type {*} */ (project), done: () => fs.rmSync(dataDir, { recursive: true, force: true }) };
}

test('publish_place refuses a place not on Places agents can publish, before any build, with the rule named', async () => {
  const f = flow({ listed: [] });
  try {
    const out = /** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'abc1234' }));
    assert.equal(out.ok, false);
    assert.match(out.error, /Place 7001 is not on Places agents can publish in Settings › Uploads & screening, so publish_place does not publish it\. \(rule: Places agents can publish\)/);
    assert.deepEqual(f.log, [], 'nothing was downloaded, built or posted');
    assert.equal(f.activity.list().at(-1).rule, 'uploads.publish.placesAgentsCanPublish');
  } finally { f.done(); }
});

test('publish_place on a listed place: download, export, build, the build server read for its tree, the Lune merge, then the post; the change list, timings and History; the commit is recorded', async () => {
  const f = flow();
  try {
    const out = /** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'abc1234', build_label: 'Build 7' }, { session: 's-1' }));
    assert.equal(out.ok, true, out.error);
    assert.equal(out.version, 12);
    assert.equal(out.version_before, null);
    assert.equal(out.place_id, 7001);
    assert.equal(out.commit, 'abc1234'.padEnd(40, '0'));
    assert.equal(out.build, 'Build 7 abc1234000');
    assert.equal(out.bytes, '<roblox!merged'.length);
    assert.deepEqual(out.changes.scripts, { added: ['ReplicatedStorage/Shared/New'], changed: ['ReplicatedStorage/Shared/Main'], removed: [] });
    assert.deepEqual(out.changes.properties_not_read, { 'Part.Capabilities': 2 });
    assert.match(out.drift, /not checked: publish_place has no earlier publish of this place on record/);
    assert.match(out.live_check, /no API that says which version live servers run/);
    for (const step of ['download_s', 'export_s', 'build_s', 'tree_s', 'merge_s', 'post_s', 'total_s']) assert.equal(typeof out.timings[step], 'number', step);
    assert.deepEqual(f.log, ['download 7001', 'export abc1234', 'build build -> build.rbxl', 'serve build', 'tree 34999', 'unserve build-1', 'merge <roblox!live + build.rbxl', 'post 7001']);
    assert.equal(f.posts[0].universeId, 9001);
    assert.equal(f.posts[0].bytes.toString(), '<roblox!merged', 'the merged file is what goes up');
    const entry = /** @type {*} */ (f.activity.list().find((e) => e.kind === 'event' && e.type === 'place-published'));
    assert.match(entry.message, /Published Hollow Game Build 7 abc1234000 to place 7001 as version 12/);
    assert.equal(entry.session, 's-1');
    assert.deepEqual(f.p.lastPublished(7001), { commit: 'abc1234'.padEnd(40, '0'), linked: [{ repo: 'SharedLib', commit: 'f'.repeat(40) }], version: 12, at: f.p.lastPublished(7001)?.at });
    assert.deepEqual(fs.readdirSync(path.join(f.dataDir, 'publish-builds')), [], 'the build folder is gone');
  } finally { f.done(); }
});

test('publish_place after a publish: the last published commit is built with its linked commits pinned, for the drift check; version before is the one recorded', async () => {
  const f = flow();
  try {
    assert.equal(/** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'abc1234' })).ok, true);
    f.log.length = 0;
    const out = /** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'def5678', dry_run: true }));
    assert.equal(out.ok, true, out.error);
    assert.deepEqual(out.drift, { against: 'abc1234'.padEnd(40, '0'), scripts_checked: 3, changed: [], missing: [] });
    assert.equal(out.version_before, 12);
    assert.ok(f.log.includes(`export abc1234 pins {"SharedLib":"${'f'.repeat(40)}"}`), f.log.join('\n'));
    assert.ok(f.log.includes('build previous -> previous.rbxl'));
    assert.ok(f.log.some((l) => l.startsWith('merge') && l.endsWith('(previous previous.rbxl)')));
  } finally { f.done(); }
});

test('publish_place takes the last publish in History when it has no record of its own (a publish from before the record)', async () => {
  const f = flow();
  try {
    f.activity.event({ type: 'place-published', message: 'Published Hollow Game x to place 7001 as version 40', place_id: 7001, commit: '1234567'.padEnd(40, '0'), linked: [{ repo: 'SharedLib', commit: 'e'.repeat(40) }], version: 40 });
    const out = /** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'def5678', dry_run: true }));
    assert.equal(out.drift.against, '1234567'.padEnd(40, '0'));
    assert.equal(out.version_before, 40);
  } finally { f.done(); }
});

test('publish_place refuses on drift, naming each script, with no override; nothing is posted', async () => {
  const f = flow({ report: (r) => ({ ...r, drift: { changed: ['ServerScriptService/Main'], missing: ['ReplicatedStorage/Shared/Gone'], checked: 9 } }) });
  try {
    assert.equal(/** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'abc1234' })).ok, true);
    const out = /** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'def5678' }));
    assert.equal(out.ok, false);
    assert.match(out.error, /^Did not publish: the place's code is not what abc1234000 \(the last commit publish_place published there\) had, so someone published it outside git: ServerScriptService\/Main \(changed\), ReplicatedStorage\/Shared\/Gone \(missing\)\./);
    assert.ok(out.changes, 'the change list comes with the refusal');
    assert.equal(f.posts.length, 1, 'only the first publish posted');
  } finally { f.done(); }
});

test('publish_place refuses removals the commit does not make, and a property Lune could not set; a dry run refuses the same', async () => {
  const removes = flow({ report: (r) => ({ ...r, removed: [{ path: 'Workspace/Map/Tree', class: 'Model', explained: false }, { path: 'ReplicatedStorage/Shared/Old', class: 'ModuleScript', explained: true }] }) });
  try {
    const out = /** @type {*} */ (await removes.p.publish({ project: 'Hollow Game', commit: 'abc1234', dry_run: true }));
    assert.equal(out.ok, false);
    assert.match(out.error, /the merge would remove instances the commit does not remove: Workspace\/Map\/Tree \(Model\)\./);
    assert.deepEqual(out.changes.removed, ['Workspace/Map/Tree (Model)', 'ReplicatedStorage/Shared/Old (ModuleScript)']);
    assert.equal(removes.posts.length, 0);
  } finally { removes.done(); }
  const unset = flow({ report: (r) => ({ ...r, notSet: [{ path: 'Lighting/Sky', property: 'SkyboxBk', error: 'bad value' }] }) });
  try {
    assert.match(/** @type {*} */ (await unset.p.publish({ project: 'Hollow Game', commit: 'abc1234' })).error, /Lune could not set part of the build: Lighting\/Sky\.SkyboxBk \(bad value\)/);
  } finally { unset.done(); }
});

test('publish_place dry_run does everything but the post (an unlisted place too, said so)', async () => {
  const f = flow({ listed: [] });
  try {
    const out = /** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'abc1234', dry_run: true }));
    assert.equal(out.ok, true, out.error);
    assert.equal(out.dry_run, true);
    assert.equal(out.bytes, '<roblox!merged'.length);
    assert.equal(out.would_publish, false);
    assert.match(out.not_listed, /not on Places agents can publish/);
    assert.equal(f.posts.length, 0, 'nothing was posted');
    assert.equal(f.p.lastPublished(7001), null, 'a dry run records nothing');
  } finally { f.done(); }
});

test('publish_place: a failed download, a missing path and a failed post are each one failure, never retried', async () => {
  const offline = flow({ download: async () => { throw new Error('HTTP 403'); } });
  try {
    const out = /** @type {*} */ (await offline.p.publish({ project: 'Hollow Game', commit: 'abc1234' }));
    assert.match(out.error, /^Did not publish: place 7001's current version could not be downloaded: HTTP 403/);
  } finally { offline.done(); }
  const missing = flow({ exportBuild: async () => ({ error: 'The build would be missing 1 path(s), so nothing was published: Packages.', missing: ['Packages'] }) });
  try {
    const out = /** @type {*} */ (await missing.p.publish({ project: 'Hollow Game', commit: 'abc1234' }));
    assert.equal(out.ok, false);
    assert.match(out.error, /^Did not publish: The build would be missing 1 path/);
    assert.deepEqual(out.missing, ['Packages']);
    assert.equal(missing.posts.length, 0);
  } finally { missing.done(); }
  const refused = flow({ post: async () => ({ ok: false, error: 'HTTP 409: conflict' }) });
  try {
    const out = /** @type {*} */ (await refused.p.publish({ project: 'Hollow Game', commit: 'abc1234' }));
    assert.equal(out.ok, false);
    assert.match(out.error, /Roblox refused it: HTTP 409/);
    assert.equal(refused.posts.length, 1, 'one post, no retry');
    assert.equal(refused.p.lastPublished(7001), null, 'a refused post records nothing');
    assert.ok(refused.activity.list().some((e) => e.kind === 'event' && e.type === 'place-publish-failed'));
  } finally { refused.done(); }
});

test('publish_place: a key that cannot publish says what to add, before any work', async () => {
  const keyless = flow({ key: 'There is no Publish key.' });
  try {
    const out = /** @type {*} */ (await keyless.p.publish({ project: 'Hollow Game', commit: 'abc1234' }));
    assert.match(out.error, /There is no Publish key\. publish_place signs with the Publish key: in Keys, add an Open Cloud API key with universe-places:write/);
    assert.deepEqual(keyless.log, []);
  } finally { keyless.done(); }
});

test('publish_place: a branch name, an unknown project and a place the project does not serve are refused', async () => {
  const f = flow();
  try {
    assert.match(/** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'main' })).error, /commit must be a pushed commit's sha/);
    assert.match(/** @type {*} */ (await f.p.publish({ project: 'Nope', commit: 'abc1234' })).error, /No Rojo project matches 'Nope'/);
    assert.match(/** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'abc1234', place_id: 5 })).error, /does not serve place 5/);
    f.project.host = 'laptop';
    assert.match(/** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'abc1234' })).error, /is served from 'laptop', so its repo is not on the hub/);
    assert.deepEqual(f.log, []);
  } finally { f.done(); }
});

test('publish_place: two publishes to one place run one after the other', async () => {
  /** @type {(() => void)[]} */
  const gates = [];
  /** @type {() => void} */
  let posting = () => {};
  /** Resolves when the next post begins. */
  const nextPost = () => new Promise((/** @type {(v?: *) => void} */ r) => { posting = r; });
  const f = flow({ post: (o) => new Promise((resolve) => { gates.push(() => resolve({ ok: true, version: 20 + gates.length, bytes: o.bytes.length })); posting(); }) });
  try {
    let posted = nextPost();
    const first = f.p.publish({ project: 'Hollow Game', commit: 'abc1234' });
    const second = f.p.publish({ project: 'Hollow Game', commit: 'def5678' });
    await posted;
    assert.equal(f.log.filter((l) => l.startsWith('download')).length, 1, 'the second waits while the first posts');
    posted = nextPost();
    gates[0]();
    assert.equal(/** @type {*} */ (await first).ok, true);
    await posted;
    assert.equal(f.log.filter((l) => l.startsWith('download')).length, 2);
    gates[1]();
    assert.equal(/** @type {*} */ (await second).ok, true);
  } finally { f.done(); }
});

/** A report whose merge removes A once and B twice (no record explains them) and C (the last publish's, explained). */
const withRemovals = (/** @type {*} */ r) => ({
  ...r,
  removed: [
    { path: 'ServerStorage/Old/A', class: 'Folder', explained: false },
    { path: 'Workspace/Rig/Handle/B', class: 'RigidConstraint', explained: false },
    { path: 'Workspace/Rig/Handle/B', class: 'RigidConstraint', explained: false },
    { path: 'ReplicatedStorage/Shared/C', class: 'ModuleScript', explained: true },
  ],
});
const A = 'ServerStorage/Old/A (Folder)';
const B = 'Workspace/Rig/Handle/B (RigidConstraint)';

test('publish_place accept_removals: exactly the unexplained removals (any order, each as often) publishes, says so, records the publish', async () => {
  const f = flow({ report: withRemovals });
  try {
    const refused = /** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'abc1234', dry_run: true }));
    assert.equal(refused.ok, false);
    assert.deepEqual(refused.unexplained_removals, [A, B, B], 'the list to show the user and copy');
    assert.match(refused.error, /publish again with accept_removals set to exactly unexplained_removals/);
    const dry = /** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'abc1234', dry_run: true, accept_removals: refused.unexplained_removals }));
    assert.equal(dry.ok, true, dry.error);
    assert.equal(dry.would_publish, true);
    assert.equal(f.p.lastPublished(7001), null);
    const out = /** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'abc1234', accept_removals: [B, A, B] }, { session: 's-9' }));
    assert.equal(out.ok, true, out.error);
    assert.deepEqual(out.accepted_removals, [B, A, B]);
    assert.equal(f.posts.length, 1);
    const entry = /** @type {*} */ (f.activity.list().find((e) => e.kind === 'event' && e.type === 'place-published'));
    assert.deepEqual(entry.accepted_removals, [B, A, B]);
    assert.match(entry.message, /as version 12, deleting 3 instance\(s\) the user accepted: /);
    assert.equal(f.p.lastPublished(7001)?.commit, 'abc1234'.padEnd(40, '0'), 'the next publish checks drift against this one');
  } finally { f.done(); }
});

test('publish_place accept_removals: a missing or an extra entry refuses and names the difference; nothing is posted', async () => {
  const f = flow({ report: withRemovals });
  try {
    const short = /** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'abc1234', accept_removals: [A, B] }));
    assert.equal(short.ok, false);
    assert.match(short.error, new RegExp(`^Did not publish: accept_removals is not exactly the removals .* Not in accept_removals: ${B.replace(/[()]/g, '\\$&')}\\. In accept_removals but not removed by this build: none\\.`));
    assert.deepEqual(short.accept_removals, { missing: [B], extra: [] });
    const more = /** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'abc1234', accept_removals: [A, B, B, 'Workspace/Map (Model)'] }));
    assert.deepEqual(more.accept_removals, { missing: [], extra: ['Workspace/Map (Model)'] });
    const explainedToo = /** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'abc1234', accept_removals: [A, B, B, 'ReplicatedStorage/Shared/C (ModuleScript)'] }));
    assert.deepEqual(explainedToo.accept_removals.extra, ['ReplicatedStorage/Shared/C (ModuleScript)'], 'only the unexplained ones, not a superset');
    const wild = /** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'abc1234', accept_removals: ['*'] }));
    assert.deepEqual(wild.accept_removals, { missing: [A, B, B], extra: ['*'] }, 'no wildcard');
    assert.match(/** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'abc1234', accept_removals: 'all' })).error, /accept_removals must be a list/);
    assert.equal(f.posts.length, 0);
    assert.equal(f.p.lastPublished(7001), null);
  } finally { f.done(); }
});

test('publish_place accept_removals: an empty list is no list; a list when nothing unexplained is removed refuses', async () => {
  const removes = flow({ report: withRemovals });
  try {
    const out = /** @type {*} */ (await removes.p.publish({ project: 'Hollow Game', commit: 'abc1234', accept_removals: [] }));
    assert.match(out.error, /^Did not publish: the merge would remove instances the commit does not remove: /);
  } finally { removes.done(); }
  const clean = flow();
  try {
    const out = /** @type {*} */ (await clean.p.publish({ project: 'Hollow Game', commit: 'abc1234', accept_removals: [A] }));
    assert.equal(out.ok, false);
    assert.deepEqual(out.accept_removals, { missing: [], extra: [A] });
    assert.equal(clean.posts.length, 0);
  } finally { clean.done(); }
});

test('publish_place publishes what Lune cannot write anyway, naming exactly what and on which instances: the dry run ahead of time, the answer and History', async () => {
  const LOST = [
    { lost: 'Terrain.VoxelGridAssetContentMap (not written)', instances: ['Workspace/Terrain'] },
    { lost: 'Part.CustomPhysicalProperties: custom AcousticAbsorption (reset to the default)', instances: ['Workspace/Map/Wall', 'Workspace/Map/Door'] },
  ];
  const f = flow({ losses: LOST });
  try {
    const dry = /** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'abc1234', dry_run: true }));
    assert.equal(dry.ok, true, dry.error);
    assert.equal(dry.would_publish, true, 'no refusal');
    assert.deepEqual(dry.lost, LOST);
    assert.equal(dry.lost_note, 'Lune cannot write part of this place, so the merged file lacks it: Terrain.VoxelGridAssetContentMap (not written) on Workspace/Terrain; Part.CustomPhysicalProperties: custom AcousticAbsorption (reset to the default) on Workspace/Map/Wall, Workspace/Map/Door.');
    const out = /** @type {*} */ (await f.p.publish({ project: 'Hollow Game', commit: 'abc1234' }));
    assert.equal(out.ok, true, out.error);
    assert.deepEqual(out.lost, LOST);
    assert.equal(out.lost_note, dry.lost_note);
    assert.equal(f.posts.length, 1);
    const entry = /** @type {*} */ (f.activity.list().find((e) => e.kind === 'event' && e.type === 'place-published'));
    assert.deepEqual(entry.lost, LOST);
    assert.ok(entry.message.endsWith(`as version 12. ${dry.lost_note}`), entry.message);
  } finally { f.done(); }
  const whole = flow();
  try {
    const out = /** @type {*} */ (await whole.p.publish({ project: 'Hollow Game', commit: 'abc1234' }));
    assert.deepEqual(out.lost, []);
    assert.equal(out.lost_note, undefined);
    const entry = /** @type {*} */ (whole.activity.list().find((e) => e.kind === 'event' && e.type === 'place-published'));
    assert.equal(entry.lost, undefined);
    assert.match(entry.message, /as version 12$/);
  } finally { whole.done(); }
});
