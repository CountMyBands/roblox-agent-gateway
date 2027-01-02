// A run's frozen code (src/features/scripted/sources.js): what the project uses is copied once into the run's own
// folder, links as real files, and nothing changes there afterwards. A folder that changes while it is copied is copied
// again until one look finds nothing new; one that never stands still, names a file that is not there or would take more
// disk than is set ends the run untested. Also the list of every script a run's copies must hold (scriptList.js), what is
// made of a copy's answer about it (codeCheck.js wrongWith), and the project's list of place-only scripts. Only temp
// folders are used.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { createSources } from '../src/features/scripted/sources.js';
import { diskLayer, sourceHash } from '../src/features/scripted/layers.js';
import { discoverTests } from '../src/features/scripted/harness.js';
import { createScriptList, emptyRoot, namesText } from '../src/features/scripted/scriptList.js';
import { wrongWith } from '../src/features/scripted/codeCheck.js';
import { placeScriptsFileOf, readPlaceScripts } from '../src/features/scripted/placeScripts.js';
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

const module = (name, source, className = 'ModuleScript') => ({ name, className, keeps: false, hash: sourceHash(source), children: [] });
const folder = (name, children, keeps = false) => ({ name, className: 'Folder', keeps, hash: null, children });
const service = (name, children, className = name) => ({ name, className, keeps: true, hash: null, children });
const gameTree = (...children) => ({ ...service('game', children, 'DataModel') });
const tests = {
  harness: { Service: 'service', Controller: 'controller', Runner: 'runner' },
  units: [{ name: 'Math', source: 'math' }], serverSuites: [{ name: 'Round', source: 'round' }], clientSuites: [{ name: 'Hud', source: 'hud' }], inner: [],
};
const mapped = () => gameTree(
  service('ServerStorage', [folder('PlayTest', [module('Service', 'service'), folder('Units', [module('Math', 'math')]), folder('Suites', [module('Round', 'round')])])]),
  service('ReplicatedStorage', [folder('PlayTest', [module('Controller', 'controller'), module('Runner', 'runner'), folder('Suites', [module('Hud', 'hud')])])]),
);
const none = { Count: 0, Names: [] };
const checked = (more) => ({ Ok: true, Total: 1, Matched: 1, Stamp: 's', Different: none, Unreadable: none, Extra: none, Missing: none, Away: {}, PlaceOnly: none, Unlisted: none, NotThere: none, Seconds: 0.1, ...more });

test('hasTests: only when the project maps the harness and every test, exactly as they are in the run\'s code', () => {
  const list = createScriptList({ root: mapped() });
  assert.equal(list.hasTests(tests), true);
  assert.deepEqual(list.harness(), { Server: ['ServerStorage', 'PlayTest'], Client: ['ReplicatedStorage', 'PlayTest'] });
  const differs = (change) => { const root = mapped(); change(root); return createScriptList({ root }).hasTests(tests); };
  assert.equal(differs((r) => { r.children[0].children[0].children[1].children[0].hash = sourceHash('other'); }), false, 'a unit with other code');
  assert.equal(differs((r) => { r.children[1].children[0].children.pop(); }), false, 'a suite not mapped');
  assert.equal(differs((r) => { r.children[0].children[0].children[2].keeps = true; }), false, 'a test folder the place may add to');
  assert.equal(createScriptList({ root: emptyRoot() }).hasTests(tests), false);
});

test('wrongWith: in Edit every difference counts; in Play what is there must match and carry the mark', () => {
  const list = createScriptList({ root: gameTree(service('ServerStorage', [module('A', 'a')])) });
  const [gone, more] = [{ Count: 1, Names: ['ServerStorage\u0001A'] }, { Count: 12, Names: Array.from({ length: 10 }, (_, i) => `ServerStorage\u0001X${i}`) }];
  assert.equal(wrongWith(list, checked({}), null), null);
  assert.equal(wrongWith(list, checked({ Ok: false, Missing: gone }), null), '1 missing: ServerStorage.A');
  assert.match(wrongWith(list, checked({ Ok: false, Extra: more }), null) ?? '', /^12 extra: ServerStorage\.X0, .*X9 and 2 more$/);
  assert.equal(wrongWith(list, checked({ Missing: gone, Extra: more }), 's'), null, 'server-only code on a client, or a script the game made');
  assert.equal(wrongWith(list, checked({ Ok: false, Different: gone }), 's'), '1 different: ServerStorage.A');
  assert.equal(wrongWith(list, checked({ Ok: false, Unreadable: gone }), 's'), '1 unreadable: ServerStorage.A');
  assert.equal(wrongWith(list, checked({ Stamp: 't' }), 's'), 'it does not come from the copy that was checked');
  assert.equal(namesText(['a', 'b']), 'a, b');
});

test("a project's list of place-only scripts: beside its project file, by path and class, and a mistake in it is named", () => {
  assert.equal(placeScriptsFileOf('/game/default.project.json'), '/game/default.place-scripts.json');
  assert.equal(placeScriptsFileOf('/game/lobby.project.jsonc'), '/game/lobby.place-scripts.json');
  const list = (value) => readPlaceScripts(typeof value === 'string' ? value : JSON.stringify(value), 'default.place-scripts.json');
  assert.deepEqual(list({ scripts: [] }), { count: 0, scripts: {} }, 'an empty list allows none');
  assert.deepEqual(list(`{ // the map's own
    "scripts": [
      { "path": "Workspace.Map.Door.Open", "class": "Script", "why": "came with the door" },
      { "path": "Workspace.Map.Door.Open", "class": "Script", "count": 2 },
      { "path": "Workspace.Map.Door.Open", "class": "ModuleScript" },
    ] }`), { count: 4, scripts: { 'Workspace.Map.Door.Open\tScript': 3, 'Workspace.Map.Door.Open\tModuleScript': 1 } });
  for (const [value, said] of [
    ['{ "scripts": [', /default\.place-scripts\.json is not valid JSON/], [[], /"scripts"/], [{}, /"scripts"/],
    [{ scripts: [{ path: 'Workspace.A', class: 'Script' }, { path: 'Workspace.B' }] }, /entry 2 .*"class"/], [{ scripts: [{ class: 'Script' }] }, /entry 1 .*"path"/], [{ scripts: ['Workspace.A'] }, /entry 1/],
    [{ scripts: [{ path: 'Workspace.A', class: 'Script', count: 0 }] }, /entry 1 .*"count"/], [{ scripts: [{ path: 'Workspace.A', class: 'Script', count: 1.5 }] }, /entry 1 .*"count"/],
  ]) assert.throws(() => list(value), (e) => { assert.match(e.message, said); assert.equal(e.fault, 'yours'); return true; }, JSON.stringify(value));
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
