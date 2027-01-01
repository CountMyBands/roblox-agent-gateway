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
