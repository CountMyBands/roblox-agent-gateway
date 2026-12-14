// publish_place's merge (placeMerge.js running placeMerge.luau under Lune) on fixture places Lune itself writes
// (test/luau/publish-merge-places.luau): the commit's scripts changed, added and removed by path; Studio-made content
// outside Rojo's trees, and unknown children where Rojo ignores them, kept; children Rojo fully manages removed (not
// one that is not Archivable); duplicates paired by their properties as the plugin does; references pointed at the
// merged instances; attributes and tags set as Rojo sets them; the drift check against the last published commit.
// Skipped when Lune is not installed (bundled, RAG_LUNE or on PATH): the test says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createPlaceMerge, resolveLuneCommand } from '../src/features/testCopies/placeMerge.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLACES = path.join(HERE, 'luau', 'publish-merge-places.luau');
const LUNE = resolveLuneCommand();
const HAS_LUNE = spawnSync(LUNE, ['--version'], { windowsHide: true, encoding: 'utf8' }).status === 0;
const skip = HAS_LUNE ? false : `Lune is not installed (${LUNE}): npm run prepare:lune`;

/** The build server's tree for build.rbxl, as readTree answers it. */
const TREE = {
  root: 'r',
  instances: {
    r: { n: 'Game', c: 'DataModel', p: [], u: true, k: ['rs', 'sss'] },
    rs: { n: 'ReplicatedStorage', c: 'ReplicatedStorage', p: [], u: true, k: ['shared'] },
    shared: { n: 'Shared', c: 'Folder', p: [], u: false, k: ['main', 'dup', 'added'] },
    main: { n: 'Main', c: 'ModuleScript', p: ['Source'], u: false, k: [] },
    dup: { n: 'Dup', c: 'ModuleScript', p: ['Source'], u: false, k: [] },
    added: { n: 'Added', c: 'Folder', p: [], u: false, k: ['new', 'link'] },
    new: { n: 'New', c: 'ModuleScript', p: ['Source'], u: false, k: [] },
    link: { n: 'Link', c: 'ObjectValue', p: ['Value'], u: false, k: [] },
    sss: { n: 'ServerScriptService', c: 'ServerScriptService', p: [], u: true, k: ['server'] },
    server: { n: 'Server', c: 'Script', p: ['Source', 'Attributes', 'Tags'], u: false, k: [] },
  },
};

/** A folder with the fixture places. */
function fixtures() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-publish-merge-'));
  const run = spawnSync(LUNE, ['run', PLACES, 'make', dir], { windowsHide: true, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return dir;
}

/** A place file as {path: [{class, source?, value?, position?, attributes?, tags?}]}. @param {string} file */
function dump(file) {
  const run = spawnSync(LUNE, ['run', PLACES, 'dump', file], { windowsHide: true, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

/** Lune's JSON writes an empty list as {}. @param {*} v */
const list = (v) => (Array.isArray(v) ? v : []);

test('the merge applies the commit like a Rojo sync and keeps everything Rojo does not manage', { skip }, async () => {
  const dir = fixtures();
  try {
    const merger = createPlaceMerge({ rojo: () => 'rojo' });
    const out = await merger.merge({ dir, download: fs.readFileSync(path.join(dir, 'live.rbxl')), build: path.join(dir, 'build.rbxl'), tree: TREE, prevBuild: path.join(dir, 'previous.rbxl') });
    const r = out.report;
    assert.deepEqual(list(r.problems), []);
    assert.deepEqual(out.losses, [], 'Lune writes the fixture place back whole');
    assert.ok(out.bytes && out.bytes.length > 0);
    assert.deepEqual(list(r.scripts.added), ['ReplicatedStorage/Shared/Added/New']);
    assert.deepEqual(list(r.scripts.changed).sort(), ['ReplicatedStorage/Shared/Main', 'ServerScriptService/Server']);
    assert.deepEqual(list(r.scripts.removed).sort(), ['ReplicatedStorage/Shared/Dup', 'ReplicatedStorage/Shared/Old']);
    assert.deepEqual(list(r.removed).map((x) => `${x.path} ${x.class} ${x.explained}`).sort(), [
      'ReplicatedStorage/Shared/Dup ModuleScript false',
      'ReplicatedStorage/Shared/Junk Model false',
      'ReplicatedStorage/Shared/Old ModuleScript true',
    ], 'Old was the last commit\'s and this one dropped it; Junk and the extra Dup were not');
    assert.deepEqual(list(r.notSet), []);
    assert.equal(r.instances.added, 3);
    assert.deepEqual(r.drift && { changed: list(r.drift.changed), missing: list(r.drift.missing), checked: r.drift.checked }, {
      changed: ['ServerScriptService/Server'], missing: ['ReplicatedStorage/Shared/Gone'], checked: 5,
    }, 'the place has the last commit\'s Dup (its extra one is a removal the commit does not make)');

    fs.writeFileSync(path.join(dir, 'merged-copy.rbxl'), /** @type {Buffer} */ (out.bytes));
    const merged = dump(path.join(dir, 'merged-copy.rbxl'));
    assert.deepEqual(merged['Workspace/Map'][0].position, [10, 20, 30], 'Studio-made content is untouched');
    assert.ok(merged['ReplicatedStorage/StudioOnly'], 'an unknown child where Rojo ignores unknowns stays');
    assert.ok(merged['ReplicatedStorage/Shared/Hidden'], 'a child that is not Archivable is never removed');
    assert.equal(merged['ReplicatedStorage/Shared/Old'], undefined);
    assert.equal(merged['ReplicatedStorage/Shared/Junk'], undefined);
    assert.deepEqual(merged['ReplicatedStorage/Shared/Dup'].map((/** @type {*} */ d) => d.source), ["return 'b'"], 'the Dup that already matched was kept');
    assert.equal(merged['ReplicatedStorage/Shared/Main'][0].source, "return 'new main'");
    assert.equal(merged['ReplicatedStorage/Shared/Added/New'][0].source, "return 'new'");
    assert.equal(merged['ReplicatedStorage/Shared/Added/Link'][0].value, 'ReplicatedStorage/Shared/Main', 'the reference points at the merged Main');
    const server = merged['ServerScriptService/Server'][0];
    assert.equal(server.source, "print('server v2')");
    assert.deepEqual(server.attributes, { Speed: 16 }, 'attributes are the build\'s: Stale is gone');
    assert.deepEqual(server.tags, ['Fresh']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('with no earlier publish there is no drift check, and no removal is explained', { skip }, async () => {
  const dir = fixtures();
  try {
    const out = await createPlaceMerge({ rojo: () => 'rojo' }).merge({ dir, download: fs.readFileSync(path.join(dir, 'live.rbxl')), build: path.join(dir, 'build.rbxl'), tree: TREE, prevBuild: null });
    assert.equal(out.report.drift, null);
    assert.ok(list(out.report.removed).length > 0);
    assert.ok(list(out.report.removed).every((x) => x.explained === false));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a tree that does not match the build is a problem, and no merged file comes out', { skip }, async () => {
  const dir = fixtures();
  try {
    const tree = structuredClone(TREE);
    tree.instances.shared.k = ['main', 'added'];
    const out = await createPlaceMerge({ rojo: () => 'rojo' }).merge({ dir, download: fs.readFileSync(path.join(dir, 'live.rbxl')), build: path.join(dir, 'build.rbxl'), tree, prevBuild: null });
    assert.match(list(out.report.problems).join('\n'), /the build and the build server disagree under ReplicatedStorage\/Shared: 3 children, 2 in the tree/);
    assert.equal(out.bytes, null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the build is `rojo build <project> -o <file>` in the project\'s folder; Lune is RAG_LUNE before the bundled one', async () => {
  /** @type {*[]} */
  const runs = [];
  const merger = createPlaceMerge({ rojo: () => 'rojo-x', run: async (file, args, o) => { runs.push({ file, args, cwd: o.cwd }); return ''; } });
  const project = path.join(os.tmpdir(), 'game', 'default.project.json');
  assert.equal(await merger.build(project, path.join(os.tmpdir(), 'b.rbxl')), path.join(os.tmpdir(), 'b.rbxl'));
  assert.deepEqual(runs, [{ file: 'rojo-x', args: ['build', project, '-o', path.join(os.tmpdir(), 'b.rbxl')], cwd: path.dirname(project) }]);
  assert.equal(resolveLuneCommand({ RAG_LUNE: 'X:/tools/lune.exe' }), 'X:/tools/lune.exe');
});
