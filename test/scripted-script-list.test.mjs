// The list of every script a run's copies must hold (src/features/scripted/scriptList.js), and what is made of a copy's
// answer about it (codeCheck.js wrongWith).
import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceHash } from '../src/features/scripted/layers.js';
import { createScriptList, emptyRoot, namesText } from '../src/features/scripted/scriptList.js';
import { wrongWith } from '../src/features/scripted/codeCheck.js';
import { checkSourcesLuau } from '../src/features/scripted/harness.js';
import { placeScriptsFileOf, readPlaceScripts } from '../src/features/scripted/placeScripts.js';

const module = (name, source, className = 'ModuleScript') => ({ name, className, keeps: false, hash: sourceHash(source), children: [] });
const folder = (name, children, keeps = false) => ({ name, className: 'Folder', keeps, hash: null, children });
const service = (name, children, className = name) => ({ name, className, keeps: true, hash: null, children });
const game = (...children) => ({ ...service('game', children, 'DataModel') });
const tests = {
  harness: { Service: 'service', Controller: 'controller', Runner: 'runner' },
  units: [{ name: 'Math', source: 'math' }], serverSuites: [{ name: 'Round', source: 'round' }], clientSuites: [{ name: 'Hud', source: 'hud' }], inner: [],
};
const mapped = () => game(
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

test('wroteTests: what was written in is listed, and nothing else may be in those test folders', () => {
  const list = createScriptList({ root: game(service('ServerScriptService', [folder('PlayTest', [folder('Units', [module('Old', 'old')])], true)])) });
  assert.equal(list.hasTests(tests), false);
  list.wroteTests(tests, ['ServerScriptService', 'PlayTest'], ['ReplicatedStorage', 'PlayTest']);
  assert.equal(list.summary().count, 6);
  const [, , , , [scripts]] = JSON.parse(list.encoded());
  assert.deepEqual(scripts[4][0].slice(0, 4), ['PlayTest', 'Folder', 1, '']);
  assert.deepEqual(scripts[4][0][4].map((n) => [n[0], n[2], n[4].map((c) => c[0])]), [['Service', 1, []], ['Units', 0, ['Math']], ['Suites', 0, ['Round']]]);
});

test('the summary is the same for the same scripts in any order, and changes with a path, a class or a source', () => {
  const hash = (...scripts) => createScriptList({ root: game(service('ServerStorage', scripts)) }).summary().hash;
  const [a, b] = [module('A', 'a'), module('B', 'b')];
  assert.equal(hash(a, b), hash(b, a));
  assert.equal(hash(module('A', 'x\r\ny')), hash(module('A', 'x\ny')), 'line endings are no difference');
  assert.equal(new Set([hash(a), hash(b), hash(module('A', 'a', 'Script')), hash(module('A', 'a2')), hash(a, a)]).size, 5);
});

test('a service goes by its class, whatever its name in the project', () => {
  const list = createScriptList({ root: game(service('Run', [module('A', 'a')], 'RunService')), fileOf: (hash, name) => (name === 'A' ? 'src/A.luau' : null) });
  assert.equal(list.named({ Count: 1, Names: ['RunService\u0001A'] }), 'RunService.A (src/A.luau)');
});

test('overrode: the wrapped module is what the list expects from then on, unless what was wrapped was not the project\'s', () => {
  const list = createScriptList({ root: game(service('ReplicatedStorage', [module('Settings', 'a')])) });
  const was = sourceHash('a').slice(0, 16);
  assert.equal(list.overrode({ Path: ['ReplicatedStorage', 'Settings'], Was: 'other', Now: 'n' }), 'ReplicatedStorage.Settings');
  assert.equal(list.overrode({ Path: ['ReplicatedStorage', 'Settings'], Was: was, Now: 'n' }), null);
  assert.match(list.encoded(), /"Settings","ModuleScript",0,"n"/);
  assert.equal(list.overrode({ Path: ['Workspace', 'Own'], Was: 'x', Now: 'y' }), null, "the place's own module");
});

test('wrongWith: in Edit every difference counts; in Play what is there must match and carry the mark', () => {
  const list = createScriptList({ root: game(service('ServerStorage', [module('A', 'a')])) });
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

test('check-sources.luau: every placeholder filled, the list inside a long string', () => {
  const code = checkSourcesLuau({ play: false, list: '[]]=]', harness: { Server: 'a', Client: 'b' }, stamp: 'run_1:x', placeScripts: createScriptList({ root: emptyRoot() }).placeScripts() });
  assert.doesNotMatch(code, /__[A-Z][A-Z_]+__|--@include/);
  assert.match(code, /\[==\[\n\[\]\]=\]\]==\]/);
});

test("a project's list of place-only scripts: beside its project file, by path and class, and a mistake in it is named", () => {
  assert.equal(placeScriptsFileOf('/game/default.project.json'), '/game/default.place-scripts.json');
  assert.equal(placeScriptsFileOf('/game/lobby.project.jsonc'), '/game/lobby.place-scripts.json');
  const read = (value) => readPlaceScripts(typeof value === 'string' ? value : JSON.stringify(value), 'default.place-scripts.json');
  assert.deepEqual(read({ scripts: [] }), { count: 0, scripts: {} }, 'an empty list allows none');
  assert.deepEqual(read(`{ // the map's own
    "scripts": [
      { "path": "Workspace.Map.Door.Open", "class": "Script", "why": "came with the door" },
      { "path": "Workspace.Map.Door.Open", "class": "Script", "count": 2 },
      { "path": "Workspace.Map.Door.Open", "class": "ModuleScript" },
    ] }`), { count: 4, scripts: { 'Workspace.Map.Door.Open\tScript': 3, 'Workspace.Map.Door.Open\tModuleScript': 1 } });
  for (const [value, said] of [
    ['{ "scripts": [', /default\.place-scripts\.json is not valid JSON/], [[], /"scripts"/], [{}, /"scripts"/],
    [{ scripts: [{ path: 'Workspace.A', class: 'Script' }, { path: 'Workspace.B' }] }, /entry 2 .*"class"/], [{ scripts: [{ class: 'Script' }] }, /entry 1 .*"path"/], [{ scripts: ['Workspace.A'] }, /entry 1/],
    [{ scripts: [{ path: 'Workspace.A', class: 'Script', count: 0 }] }, /entry 1 .*"count"/], [{ scripts: [{ path: 'Workspace.A', class: 'Script', count: 1.5 }] }, /entry 1 .*"count"/],
  ]) assert.throws(() => read(value), (e) => { assert.match(e.message, said); assert.equal(e.fault, 'yours'); return true; }, JSON.stringify(value));
});
