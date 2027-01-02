// A run's frozen code (src/features/scripted/sources.js): what the project uses is copied once into the run's own
// folder, links as real files, and nothing changes there afterwards. A folder that changes while it is copied is copied
// again until one look finds nothing new; one that never stands still, names a file that is not there or would take more
// disk than is set ends the run untested. Only temp folders are used.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { createSources } from '../src/features/scripted/sources.js';
import { diskLayer, fileReader, sourceHash } from '../src/features/scripted/layers.js';
import { discoverTests } from '../src/features/scripted/harness.js';
import { PLAYTESTS_SCRIPTED_CODE_AT_ONCE, PLAYTESTS_SCRIPTED_EXPORT_LATE_PAUSE_MS, PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR, PLAYTESTS_SCRIPTED_EXPORT_MARKER_MIN } from '../src/constants/playtests.js';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-sources-')));
const put = (root, files) => {
  for (const [at, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, at)), { recursive: true });
    fs.writeFileSync(path.join(root, at), text);
  }
};
/** A folder link (a junction on Windows, which needs no rights). */
const link = (to, at) => { fs.mkdirSync(path.dirname(at), { recursive: true }); fs.symlinkSync(to, at, process.platform === 'win32' ? 'junction' : 'dir'); };

const PLAYTEST = 'src/Server/PlayTest';
const CLIENT = 'src/Client/PlayTest';
/** Hollow Game: its code, its packages folder, its harness and tests. */
function game(root, { project = {}, files = {} } = {}) {
  put(root, {
    'default.project.json': JSON.stringify({
      name: 'Hollow Game', servePlaceIds: [555],
      tree: { $className: 'DataModel', ServerStorage: { Server: { $path: 'src/Server' } }, ReplicatedStorage: { Client: { $path: 'src/Client' }, Packages: { $path: 'Packages' } } }, ...project,
    }),
    'src/Server/Round.lua': 'return "round"', 'src/Client/Hud.lua': 'return "hud"', 'Packages/Signal.lua': 'return "signal"',
    [`${PLAYTEST}/Service.lua`]: 'return "service"', [`${PLAYTEST}/Units/Alpha.lua`]: 'return "alpha"', [`${PLAYTEST}/Suites/Round.lua`]: 'return "suite"',
    [`${CLIENT}/Controller.lua`]: 'return "controller"', [`${CLIENT}/Runner.lua`]: 'return "runner"',
    'notes.txt': 'not mapped', '.git/config': 'x',
    ...files,
  });
  return { name: 'Hollow Game', projectPath: path.join(root, 'default.project.json') };
}
function world({ values = {}, layer, dataDir = tmp() } = {}) {
  const rules = createRegistry();
  rules.useValues({ global: values });
  let t = 1_000_000;
  const sleeps = [];
  const sources = createSources({ rules, activity: new Activity(rules), dataDir, now: () => t, sleep: async (ms) => { t += ms; sleeps.push(ms); }, ...(layer ? { layer } : {}) });
  return { sources, dataDir, sleeps, exportsDir: path.join(dataDir, PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR), advance: (ms) => { t += ms; } };
}
const read = (at) => fs.readFileSync(at, 'utf8');
const left = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);

test('fileReader: each file whole, whatever the one before it was: longer, shorter, empty', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-'));
  const files = ['a longer first file', '', 'short', 'x'.repeat(200_000), 'last'].map((text, i) => { const at = path.join(dir, String(i)); fs.writeFileSync(at, text); return { at, text }; });
  const readFile = fileReader();
  for (const { at, text } of files) assert.equal((await readFile(at)).toString('utf8'), text);
  await assert.rejects(readFile(path.join(dir, 'gone')), { code: 'ENOENT' });
  fs.rmSync(dir, { recursive: true });
});

test('freeze: everything the project uses is copied, the source is left alone, and later edits do not reach the copy', async () => {
  const root = tmp();
  const project = game(root);
  const before = read(project.projectPath);
  const { sources, exportsDir } = world();
  const run = await sources.freeze({ id: 'r1', project });
  put(root, { 'src/Server/Round.lua': 'return "edited"', 'src/Server/New.lua': 'return 1' });
  fs.rmSync(path.join(root, 'src/Client/Hud.lua'));

  assert.equal(read(path.join(run.repoDir, 'src/Server/Round.lua')), 'return "round"');
  assert.equal(read(path.join(run.repoDir, 'src/Client/Hud.lua')), 'return "hud"');
  assert.equal(read(path.join(run.repoDir, 'Packages/Signal.lua')), 'return "signal"');
  for (const none of ['src/Server/New.lua', 'notes.txt', '.git']) assert.equal(fs.existsSync(path.join(run.repoDir, none)), false, none);
  assert.deepEqual(discoverTests(run.repoDir).units.map((u) => u.name), ['Alpha'], 'its tests and harness come from the copy');
  assert.equal(read(project.projectPath), before, 'the project folder is only read');

  const served = JSON.parse(read(run.projectFile));
  assert.deepEqual(served.servePlaceIds, [555, run.marker], 'the marker tells its Rojo server from any other');
  assert.ok(Number.isSafeInteger(run.marker) && run.marker >= PLAYTESTS_SCRIPTED_EXPORT_MARKER_MIN);
  assert.equal(run.mapsFiles, true);
  assert.equal(run.code.source, 'folder');
  assert.equal(run.code.files, 9);
  assert.match(run.code.hash, /^[0-9a-f]{64}$/);
  assert.equal(run.fileOf(sourceHash('return "round"'), 'Round'), 'src/Server/Round.lua');

  await run.drop();
  assert.deepEqual(left(exportsDir), [], 'deleted with its run');
  assert.equal(sources.bytes(), 0);
});

test('freeze: the hash is the code: the same for the same files, another for any change', async () => {
  const root = tmp();
  const project = game(root);
  const { sources } = world();
  const [a, b] = [await sources.freeze({ id: 'a', project }), await sources.freeze({ id: 'b', project })];
  assert.equal(a.code.hash, b.code.hash);
  assert.notEqual(a.marker, b.marker);
  assert.equal(fs.statSync(path.join(a.repoDir, 'src/Server/Round.lua')).ino, fs.statSync(path.join(b.repoDir, 'src/Server/Round.lua')).ino, 'the same content is stored once');
  put(root, { 'src/Server/Round.lua': 'return "round2"' });
  assert.notEqual((await sources.freeze({ id: 'c', project })).code.hash, a.code.hash);
  await a.drop();
  assert.equal(read(path.join(b.repoDir, 'src/Server/Round.lua')), 'return "round"', "another run's copy stays whole");
});

test('freeze: links become real files, folders outside the repo come along, and a link to nothing is named', async () => {
  const both = tmp();
  const root = path.join(both, 'game');
  put(both, { 'framework/src/Knit.lua': 'return "knit"', 'framework/src/Knit.meta.json': '{}' });
  const project = game(root);
  link(path.join(both, 'framework', 'src'), path.join(root, 'src/Server/Framework'));
  const { sources } = world();
  const run = await sources.freeze({ id: 'r1', project });
  const at = path.join(run.repoDir, 'src/Server/Framework');
  assert.equal(fs.lstatSync(at).isSymbolicLink(), false);
  put(both, { 'framework/src/Knit.lua': 'return "newer"' });
  assert.equal(read(path.join(at, 'Knit.lua')), 'return "knit"');

  fs.renameSync(path.join(both, 'framework'), path.join(both, 'gone'));
  await assert.rejects(sources.freeze({ id: 'r2', project }), (e) => e.fault === 'yours' && /nothing was tested: the project uses files that are not there: src\/Server\/Framework \(a link to nothing: .*framework.src.?\)$/.test(e.message), 'named, with where it points');
});

/** A run's place in line: its turn comes at the nth rest. */
const lineOf = (turnAt, onRest = () => {}) => {
  const l = { joined: [], rests: [], join(why, at) { l.joined.push({ why, at }); }, up: () => l.rests.length >= turnAt, async rest(ms) { l.rests.push(ms); onRest(l.rests.length); } };
  return l;
};
const changesUntil = (root, stop) => { let n = 0; return hooked({ onLook: (at) => { if (at.endsWith('default.project.json') && !stop()) put(root, { 'src/Server/Round.lua': `return ${++n}${'x'.repeat(n)}` }); } }); };

test('freeze: while the run waits in line it keeps looking, takes the first quiet moment, and names what changed since the call', async () => {
  const root = tmp();
  const project = game(root);
  put(root, { 'src/Server/Old.lua': 'return "old"' });
  const line = lineOf(99, (n) => { if (n === 1) fs.rmSync(path.join(root, 'src/Server/Old.lua')); if (n === 2) put(root, { 'src/Server/New.lua': 'return "new"' }); });
  const w = world({ values: { 'playtests.scripted.settleSeconds': 5 }, layer: changesUntil(root, () => line.rests.length >= 3) });
  const run = await w.sources.freeze({ id: 'r1', project, line });
  assert.equal(line.rests.length, 3, 'past the settle time it looks as long as it has no turn');
  assert.ok(line.rests.every((ms) => ms === PLAYTESTS_SCRIPTED_EXPORT_LATE_PAUSE_MS));
  assert.match(line.joined[0].why, /not quiet yet: src\/Server\/Round\.lua/);
  assert.equal(read(path.join(run.repoDir, 'src/Server/Round.lua')), read(path.join(root, 'src/Server/Round.lua')));
  assert.deepEqual(run.changed, ['src/Server/New.lua', 'src/Server/Old.lua', 'src/Server/Round.lua']);
  assert.deepEqual(run.code.changed_since_call, { count: 3, names: 'src/Server/New.lua, src/Server/Old.lua, src/Server/Round.lua' });
});

test('freeze: a quiet folder takes no place in line and names nothing changed', async () => {
  const project = game(tmp());
  const line = lineOf(0);
  const run = await world().sources.freeze({ id: 'r1', project, line });
  assert.deepEqual([line.joined, line.rests, run.changed, run.code.changed_since_call], [[], [], [], undefined]);
});

test('freeze: its turn comes while the folder still changes: one more look, then untested with the files', async () => {
  const root = tmp();
  const project = game(root);
  const line = lineOf(2);
  const w = world({ values: { 'playtests.scripted.settleSeconds': 5 }, layer: changesUntil(root, () => false) });
  await assert.rejects(w.sources.freeze({ id: 'r1', project, line }), (e) => e.fault === 'yours' && /kept changing.*src\/Server\/Round\.lua/.test(e.message));
  assert.equal(line.rests.length, 2);
  assert.deepEqual(left(w.exportsDir), []);
});

test('freeze: a project file caught half-written as its turn comes gets one more look, not a loop that holds the slot', async () => {
  const root = tmp();
  const project = game(root);
  const line = lineOf(1);
  let broken = 0;
  let n = 0;
  const w = world({ values: { 'playtests.scripted.settleSeconds': 5 }, layer: hooked({ onLook: (at) => {
    if (!at.endsWith('default.project.json')) return;
    if (line.up()) { broken++; fs.writeFileSync(project.projectPath, '{ "tree": '); } else put(root, { 'src/Server/Round.lua': `return ${++n}${'x'.repeat(n)}` });
  } }) });
  await assert.rejects(w.sources.freeze({ id: 'r1', project, line }), /default\.project\.json is not valid JSON/);
  assert.equal(broken, 2);
  assert.equal(line.rests.length, 1);
});

test('freeze: a link to nothing is waited for, never skipped; put right, its files count as changed since the call', async () => {
  const both = tmp();
  const root = path.join(both, 'game');
  const project = game(root);
  put(both, { 'framework/src/Knit.lua': 'return "knit"' });
  link(path.join(both, 'framework', 'src'), path.join(root, 'src/Server/Framework'));
  fs.renameSync(path.join(both, 'framework'), path.join(both, 'gone'));
  const line = lineOf(99, (n) => { if (n === 1) put(root, { 'src/Server/Round.lua': 'return "later"' }); if (n === 2) fs.renameSync(path.join(both, 'gone'), path.join(both, 'framework')); });
  const run = await world({ values: { 'playtests.scripted.settleSeconds': 1 } }).sources.freeze({ id: 'r1', project, line });
  assert.match(line.joined[0].why, /src\/Server\/Framework \(a link to nothing: /);
  assert.equal(read(path.join(run.repoDir, 'src/Server/Framework/Knit.lua')), 'return "knit"');
  assert.deepEqual(run.changed, ['src/Server/Framework/Knit.lua', 'src/Server/Round.lua'], 'also what changed while the link was dead');
});

test('freeze: a path the project names that is not there, and a project file that is not JSON, are the caller\'s', async () => {
  const root = tmp();
  const project = game(root);
  fs.rmSync(path.join(root, 'Packages'), { recursive: true });
  const { sources, exportsDir } = world();
  await assert.rejects(sources.freeze({ id: 'r1', project }), (e) => e.fault === 'yours' && /nothing was tested: the project uses files that are not there: Packages$/.test(e.message));
  fs.writeFileSync(project.projectPath, '{ "tree": ');
  await assert.rejects(sources.freeze({ id: 'r2', project }), (e) => e.fault === 'yours' && /default\.project\.json is not valid JSON/.test(e.message));
  assert.deepEqual(left(exportsDir), [], 'a run that could not start leaves nothing');
});

test('freeze: projects inside the project, a path from the drive\'s root and files beside a file come along', async () => {
  const both = tmp();
  const root = path.join(both, 'game');
  put(both, { 'shared/Lib/init.lua': 'return "lib"', 'shared/default.project.json': JSON.stringify({ name: 'Shared', tree: { $path: 'Lib' } }) });
  const project = game(root, { project: { tree: { $className: 'DataModel', ReplicatedStorage: { Shared: { $path: '../shared' }, One: { $path: path.join(both, 'game', 'one', 'One.lua') }, Maybe: { $path: { optional: 'not-there' } } } } }, files: { 'one/One.lua': 'return 1', 'one/One.meta.json': '{}', 'one/Other.lua': 'return 2' } });
  const { sources } = world();
  const run = await sources.freeze({ id: 'r1', project });
  assert.equal(read(path.join(run.repoDir, '../shared/Lib/init.lua')), 'return "lib"');
  assert.deepEqual(fs.readdirSync(path.join(run.repoDir, 'one')).sort(), ['One.lua', 'One.meta.json']);
  assert.equal(JSON.parse(read(run.projectFile)).tree.ReplicatedStorage.One.$path, 'one/One.lua', 'never a path back to the live folder');
});

/** A disk whose reads and looks run hooks first. */
function hooked({ onRead = () => {}, onLook = () => {} }) {
  const disk = diskLayer();
  return { ...disk, look: async (at) => { onLook(at); return disk.look(at); }, read: (files, take) => disk.read(files, async (file, bytes) => { await take(file, bytes); onRead(file.real); }) };
}

test('freeze: a file edited while it is copied is copied again, so the run has one moment of the folder', async () => {
  const root = tmp();
  const project = game(root);
  let edited = false;
  // Hud needs Round's new version: the pair must never be split.
  const layer = hooked({ onRead: (at) => { if (!edited && at.endsWith('Round.lua') && !at.includes('Suites')) { edited = true; put(root, { 'src/Server/Round.lua': 'return "round v2"', 'src/Client/Hud.lua': 'return "hud v2"', 'src/Server/Added.lua': 'return 3' }); fs.rmSync(path.join(root, 'Packages/Signal.lua')); put(root, { 'Packages/Signal2.lua': 'return 4' }); } } });
  const { sources } = world({ layer });
  const run = await sources.freeze({ id: 'r1', project });
  assert.equal(edited, true);
  assert.equal(read(path.join(run.repoDir, 'src/Server/Round.lua')), 'return "round v2"');
  assert.equal(read(path.join(run.repoDir, 'src/Client/Hud.lua')), 'return "hud v2"');
  assert.equal(read(path.join(run.repoDir, 'src/Server/Added.lua')), 'return 3');
  assert.deepEqual(fs.readdirSync(path.join(run.repoDir, 'Packages')), ['Signal2.lua']);
});

test('freeze: a folder that keeps changing past the limit ends untested, naming the files', async () => {
  const root = tmp();
  const project = game(root);
  let n = 0;
  const w = world({ values: { 'playtests.scripted.settleSeconds': 5 }, layer: hooked({ onLook: (at) => { if (at.endsWith('default.project.json')) put(root, { 'src/Server/Round.lua': `return ${++n}${'x'.repeat(n)}` }); } }) });
  await assert.rejects(w.sources.freeze({ id: 'r1', project }), (e) => e.fault === 'yours' && /kept changing for 5 s.*src\/Server\/Round\.lua/.test(e.message));
  assert.ok(w.sleeps.length > 1);
  assert.deepEqual(left(w.exportsDir), []);
});

test('freeze: a project file caught half-written is read again; a cancelled run stops and leaves nothing', async () => {
  const root = tmp();
  const project = game(root);
  const whole = read(project.projectPath);
  let looks = 0;
  const { sources } = world({ layer: hooked({ onLook: (at) => { if (at.endsWith('default.project.json')) { looks++; if (looks === 2) fs.writeFileSync(project.projectPath, whole.slice(0, 20)); if (looks === 3) fs.writeFileSync(project.projectPath, whole); } } }) });
  const run = await sources.freeze({ id: 'r1', project });
  assert.equal(JSON.parse(read(run.projectFile)).name, 'Hollow Game');

  const w = world();
  await assert.rejects(w.sources.freeze({ id: 'r2', project, halt: () => { throw new Error('the run was cancelled'); } }), /cancelled/);
  assert.deepEqual(left(w.exportsDir), []);
});

test('freeze: the disk cap counts what every run going now holds, and a run over it is the gateway\'s, not the caller\'s', async () => {
  const root = tmp();
  const MB = 1024 * 1024;
  const project = game(root, { files: { 'src/Server/Big.lua': 'a'.repeat(60 * MB) } });
  const { sources, exportsDir } = world({ values: { 'playtests.scripted.exportsMaxMb': 100 } });
  const a = await sources.freeze({ id: 'a', project });
  const b = await sources.freeze({ id: 'b', project });
  assert.ok(sources.bytes() < 61 * MB, 'two runs of one game take the room of one');
  fs.writeFileSync(path.join(root, 'src/Server/Big.lua'), 'b'.repeat(60 * MB));
  await assert.rejects(sources.freeze({ id: 'c', project }), (e) => e.fault === 'gateway' && /fills the 100 MB/.test(e.message));
  assert.deepEqual(left(exportsDir).sort(), ['a', 'b']);
  await a.drop();
  assert.ok(sources.bytes() > 59 * MB, 'the other run still holds it');
  await b.drop();
  const c = await sources.freeze({ id: 'c', project });
  assert.equal(c.code.mb, 60);
  await c.drop();
});

test('freeze: every file is read back from the export; one that is not what was read says so', async (t) => {
  const root = tmp();
  const project = game(root);
  const w = world();
  const good = await w.sources.freeze({ id: 'run_1', project });
  await good.whole;
  await good.drop();
  // A drive that keeps something else than it was given.
  const write = fs.promises.writeFile;
  fs.promises.writeFile = (at, bytes, ...rest) => write.call(fs.promises, at, String(at).endsWith('Hud.lua') ? 'other' : bytes, ...rest);
  t.after(() => { fs.promises.writeFile = write; });
  const bad = await w.sources.freeze({ id: 'run_2', project });
  await assert.rejects(bad.whole, (e) => e.fault === 'gateway' && /src\/Client\/Hud\.lua in the run's frozen code is not what was read/.test(e.message));
  await bad.drop();
});

test('freeze: many runs at once take their code a few at a time; one that waited tests the folder as it is then and names what changed since its call', async () => {
  const root = tmp();
  const project = game(root);
  const disk = diskLayer();
  let reading = 0;
  let most = 0;
  let open = () => {};
  const opened = new Promise((resolve) => { open = resolve; });
  const { sources } = world({ layer: { ...disk, read: async (nodes, take) => {
    // One file is the project file, read to know which files there are.
    if (nodes.length === 1) return disk.read(nodes, take);
    most = Math.max(most, ++reading);
    await opened;
    await disk.read(nodes, take);
    reading--;
  } } });
  const said = [];
  const early = Array.from({ length: PLAYTESTS_SCRIPTED_CODE_AT_ONCE }, (_, i) => sources.freeze({ id: `r${i}`, project }));
  while (reading < PLAYTESTS_SCRIPTED_CODE_AT_ONCE) await new Promise((r) => { setTimeout(r, 5); });
  let cancelled = false;
  const gone = sources.freeze({ id: 'gone', project, halt: () => { if (cancelled) throw new Error('cancelled'); } });
  const late = sources.freeze({ id: 'late', project, say: (text) => said.push(text) });
  while (!said.some((text) => /^waiting to read/.test(text))) await new Promise((r) => { setTimeout(r, 5); });
  cancelled = true;
  await assert.rejects(gone, /cancelled/);
  put(root, { 'src/Server/Round.lua': 'return "edited after the call"' });
  open();
  await Promise.all(early);
  const run = await late;
  assert.equal(most, PLAYTESTS_SCRIPTED_CODE_AT_ONCE);
  assert.equal(read(path.join(run.repoDir, 'src/Server/Round.lua')), 'return "edited after the call"');
  assert.deepEqual(run.changed, ['src/Server/Round.lua']);
});

test('sweep: what a crash left is deleted; a run going now keeps its copy', async () => {
  const w = world();
  put(w.exportsDir, { 'old-run/files/a.lua': 'x' });
  const run = await w.sources.freeze({ id: 'new-run', project: game(tmp()) });
  assert.deepEqual(left(w.exportsDir), ['new-run']);
  await w.sources.sweep();
  assert.deepEqual(left(w.exportsDir), ['new-run']);
  await run.drop();
});

test('freeze: a project that maps no files still brings its tests', async () => {
  const root = tmp();
  const project = game(root);
  fs.writeFileSync(project.projectPath, '{}');
  const run = await world().sources.freeze({ id: 'r1', project });
  assert.equal(run.mapsFiles, false);
  assert.equal(discoverTests(run.repoDir).units.length, 1);
});
