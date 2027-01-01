// run_playtest in a place file on disk (src/features/scripted/placeFile.js): which file it is, the run's own copy of it, its
// copies made from that, and the file kept on a machine by its content so it is sent there once.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Activity } from '../src/core/activity.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { nodeFiles } from '../src/features/scripted/harness.js';
import { placeFileFor } from '../src/features/scripted/placeFile.js';
import { createSources } from '../src/features/scripted/sources.js';
import { reusePlaceFile, writePlaceFile } from '../src/machines/hosts/common.js';
import { PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR } from '../src/constants/playtests.js';
import { TEST_COPIES_KEPT_PLACES_SUBDIR, TEST_COPIES_MACHINE_FOLDER_PURGE_DAYS } from '../src/constants/testCopies.js';
import { oneProject, setup, tmp } from './scripted-fakes.mjs';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const DAY = 24 * 60 * 60 * 1000;

/** A project with no published place, and a place file outside its folder. */
function game() {
  const top = tmp();
  const root = path.join(top, 'repo');
  fs.mkdirSync(root);
  const { repo, projects } = oneProject(root);
  const place = path.join(top, 'hollow-core.rbxl');
  fs.writeFileSync(place, 'core place');
  const note = (value) => fs.writeFileSync(path.join(root, 'default.place-file.json'), typeof value === 'string' ? value : JSON.stringify(value));
  return { top, root, repo, projects, place, note, project: { id: 'harbor', name: 'Hollow Game', projectPath: repo.projectPath } };
}

test('placeFileFor: the file asked for, else the one the project names, else the published place', () => {
  const g = game();
  const of = (o = {}) => placeFileFor({ project: g.project, files: nodeFiles, ...o });
  assert.equal(of(), null, 'nothing named: the published place');
  assert.deepEqual(of({ asked: g.place }), { file: g.place });
  g.note({ file: '../hollow-core.rbxl' });
  assert.deepEqual(of(), { file: g.place }, "relative to the project's folder");
  assert.deepEqual(of({ device: 'imac' }), { file: g.place }, "the project's own file is the hub's, whoever asks");

  const other = path.join(g.top, 'Jungle Base.rbxl');
  fs.writeFileSync(other, 'x');
  const others = [{ id: 'jb', name: 'Jungle Base' }];
  assert.match(of({ asked: other, others }).error, /looks like Jungle Base, not Hollow Game/);
  g.note({ file: '../Jungle Base.rbxl' });
  assert.deepEqual(of({ others }), { file: other }, 'the project said so itself');

  assert.match(of({ asked: 'core.rbxl' }).error, /full path/);
  assert.match(of({ asked: '' }).error, /full path/);
  assert.match(of({ asked: path.join(g.top, 'gone.rbxl') }).error, /there is no place file at .*gone\.rbxl$/);
  assert.match(of({ asked: g.repo.projectPath }).error, /is not a \.rbxl or \.rbxlx/);
  fs.mkdirSync(path.join(g.top, 'folder.rbxl'));
  assert.match(of({ asked: path.join(g.top, 'folder.rbxl') }).error, /there is no place file/);
  for (const [bad, why] of [['{', /default\.place-file\.json is not valid JSON/], [{}, /needs "file"/], [{ file: 5 }, /needs "file"/]]) {
    g.note(bad);
    assert.match(of().error, why);
  }
});

test("an agent on another PC: its path is never looked for on the hub, though a file is there", async () => {
  const g = game();
  const s = setup({ projects: g.projects, clients: { deviceOf: (session) => (session === 'far' ? 'imac' : null) } });
  const far = await s.run({ project: 'Game', place_file: g.place }, { session: 'far', intent: 'x' });
  assert.equal(far.shown.verdict, 'refused');
  assert.match(far.shown.error, /is on 'imac', the PC you are on/);
  assert.equal(s.calls.length, 0, 'nothing opened');
  assert.equal((await s.run({ project: 'Game', place_file: g.place }, { session: 'near', intent: 'x' })).shown.verdict, 'passed');
});

test("a run's copies are made from its own copy of the file, no Studio is saved for it, and the answer names it", async () => {
  const g = game();
  /** @type {*[]} */ const opened = [];
  const s = setup({
    projects: g.projects, saveFirst: async () => ({ status: 'saved', windows: [] }),
    open: async (_args, _n, callCtx) => {
      const { file, from, syncAs } = callCtx.runPlace;
      // Saved over while the run goes: its copies do not see it.
      if (!opened.length) fs.writeFileSync(g.place, 'saved again');
      opened.push({ holds: fs.readFileSync(file, 'utf8'), from, syncAs, file });
    },
  });
  const { shown, value } = await s.run({ project: 'Game', place_file: g.place, suites: ['Round', 'Hud'], copies: 2 });
  assert.equal(shown.verdict, 'passed', JSON.stringify(shown));
  assert.equal(opened.length, 2);
  for (const o of opened) assert.deepEqual([o.holds, o.from, Number.isSafeInteger(o.syncAs)], ['core place', g.place, true]);
  assert.equal(value.code.local_place.file, g.place);
  assert.ok(Date.parse(value.code.local_place.saved_at) > 0);
  assert.ok(!s.calls.some((c) => c.tool === 'saveFirst'), 'the file is taken as it is on the disk');
  assert.equal(fs.existsSync(opened[0].file), false, "gone with the run's code");

  const all = await s.run({ project: 'all', place_file: g.place });
  assert.match(all.shown.error, /one game's place/);
  const gone = await s.run({ project: 'Game', place_file: path.join(g.top, 'gone.rbxl') });
  assert.equal(gone.shown.verdict, 'refused');
  // Without one, all is as it was.
  await setup({ projects: g.projects, open: async (_a, _n, callCtx) => { assert.equal(callCtx.runPlace, undefined); } }).run({ project: 'Game' });
});

/** createSources on a data folder of its own. maxMb: less disk for it than the setting allows, so a small file is too much. */
function frozen(values = {}, maxMb = 0) {
  const rules = createRegistry();
  const get = rules.get.bind(rules);
  if (maxMb) rules.get = (id, ...rest) => (id === 'playtests.scripted.exportsMaxMb' ? maxMb : get(id, ...rest));
  rules.useValues({ global: values });
  let t = 1_000_000;
  const dataDir = tmp();
  /** @type {() => void} */ let onSleep = () => {};
  const make = () => createSources({ rules, activity: new Activity(rules), dataDir, now: () => t, sleep: async (ms) => { t += ms; onSleep(); } });
  return { make, sources: make(), dir: path.join(dataDir, PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR), onSleep: (f) => { onSleep = f; } };
}

test('freeze: the place file is stored once for all runs, counts towards their disk, and a restarted gateway finds it again', async () => {
  const g = game();
  fs.writeFileSync(g.place, 'p'.repeat(100_000));
  const w = frozen();
  const a = await w.sources.freeze({ id: 'a', project: g.project, localPlace: g.place });
  const before = w.sources.bytes();
  const b = await w.sources.freeze({ id: 'b', project: g.project, localPlace: g.place });
  assert.ok(before > 100_000, 'it counts');
  assert.ok(w.sources.bytes() - before < 1000, "the same content takes no more: only each run's own project file does");
  await Promise.all([a.whole, b.whole]);
  await a.drop();
  assert.equal(fs.statSync(b.place.file).size, 100_000);
  const again = await w.make().revive('b');
  assert.deepEqual(again.place, b.place);
  assert.equal(again.code.local_place.file, g.place);
  fs.writeFileSync(b.place.file, 'damaged');
  await assert.rejects(w.make().revive('b'), /is not what was frozen/);

  fs.writeFileSync(g.place, Buffer.alloc(3 * 1024 * 1024));
  const small = frozen({}, 2);
  await assert.rejects(small.sources.freeze({ id: 'c', project: g.project, localPlace: g.place }), (e) => e.fault === 'gateway' && /\b2 MB/.test(e.message));
  assert.deepEqual(fs.readdirSync(small.dir), []);
});

test('freeze: a place file that is not whole yet is waited for, at most settleSeconds', async () => {
  const g = game();
  fs.writeFileSync(g.place, '');
  const w = frozen();
  w.onSleep(() => fs.writeFileSync(g.place, 'whole'));
  const run = await w.sources.freeze({ id: 'a', project: g.project, localPlace: g.place });
  assert.equal(fs.readFileSync(run.place.file, 'utf8'), 'whole');
  fs.writeFileSync(g.place, '');
  const never = frozen({ 'playtests.scripted.settleSeconds': 1 });
  await assert.rejects(never.sources.freeze({ id: 'b', project: g.project, localPlace: g.place }), (e) => e.fault === 'yours' && /kept changing/.test(e.message));
});

test('a machine keeps a place file by its content, checks what it hands out, and lets go of one not used for days', async () => {
  const dir = path.join(tmp(), 'places');
  const files = fs.promises;
  const bytes = Buffer.from('core place');
  const as = sha(bytes);
  const keptDir = path.join(dir, TEST_COPIES_KEPT_PLACES_SUBDIR);
  const name = (n) => `hollow-20270101-00000${n}.v3.rbxl`;

  await writePlaceFile({ files, dir, name: name(0), place: bytes });
  assert.equal(fs.existsSync(keptDir), false, 'only what is asked to be kept');
  assert.equal(await reusePlaceFile({ files, dir, name: name(1), sha256: as }), null);
  const first = await writePlaceFile({ files, dir, name: name(1), place: bytes, keepAs: as });
  assert.deepEqual(fs.readdirSync(keptDir), [as]);
  // What is done to a copy never reaches the kept one.
  fs.writeFileSync(first.path, 'saved over');
  const second = await reusePlaceFile({ files, dir, name: name(2), sha256: as });
  assert.equal(fs.readFileSync(second.path, 'utf8'), 'core place');

  await assert.rejects(writePlaceFile({ files, dir, name: name(3), place: Buffer.from('half'), keepAs: as }), /did not arrive as it was sent/);
  assert.equal(fs.existsSync(path.join(dir, name(3))), false);
  await assert.rejects(reusePlaceFile({ files, dir, name: name(3), sha256: '../x' }), /not a sha256/);

  // Half of it, as after a full disk: never handed out, and gone, so it is sent again.
  fs.writeFileSync(path.join(keptDir, as), 'core');
  assert.equal(await reusePlaceFile({ files, dir, name: name(4), sha256: as }), null);
  assert.deepEqual(fs.readdirSync(keptDir), []);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.part') || n === name(4)), []);

  await writePlaceFile({ files, dir, name: name(5), place: bytes, keepAs: as });
  const aged = (days) => { const at = new Date(Date.now() - days * DAY); fs.utimesSync(path.join(keptDir, as), at, at); };
  aged(TEST_COPIES_MACHINE_FOLDER_PURGE_DAYS - 1);
  assert.ok(await reusePlaceFile({ files, dir, name: name(6), sha256: as }), 'used: its days start again');
  assert.ok(Date.now() - fs.statSync(path.join(keptDir, as)).mtimeMs < DAY);
  aged(TEST_COPIES_MACHINE_FOLDER_PURGE_DAYS + 1);
  await writePlaceFile({ files, dir, name: name(7), place: Buffer.from('another') });
  assert.deepEqual(fs.readdirSync(keptDir), []);
});
