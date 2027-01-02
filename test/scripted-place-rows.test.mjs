// A run plays with the settings row of one of its game's places (src/features/scripted/placeRows.js): the game's
// playtest.json names the keys, a suite's '-- place = N' line or run_playtest's place picks the place, and every side is
// read back before anything is tested. The fake Studio here holds a small settings module with one row per place.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeRepo, setup, tmp } from './scripted-fakes.mjs';
import { spread } from '../src/features/scripted/harness.js';
import { notRead, planPlaces, planSettings, readBack, readGameFile, suitePlace } from '../src/features/scripted/placeRows.js';

const [HARBOR, ORCHARD, IGLOO, NOWHERE] = [111, 222, 333, 999];
const ROWS = { [HARBOR]: 'Harbor', [ORCHARD]: 'Orchard', [IGLOO]: 'Igloo' };
const GAME = {
  settings: 'ReplicatedStorage.Settings',
  place: { set: 'Places.StandIn', row: 'Places.Here', name: 'Places.Here.Name' },
  refuse: { 'Places.Default.': 'use Places.Here.' },
  alsoPlays: { 'default.project.json': [IGLOO] },
};

/**
 * A game with these suites ({name: its server half's first lines}), a playtest file (null: none) and one project of `places`.
 * others: more registered projects ({id, name, places, folder: null for the game's own, host}); registered: the places the
 * gateway's list has for the game's own project, when not those of its file.
 */
function world({ suites = { Round: '' }, client = {}, game = GAME, places = [HARBOR], units = ['Alpha'], fake = {}, others = [], registered = null, ...more } = {}) {
  const root = tmp();
  const repo = makeRepo(root, { units, serverSuites: Object.keys(suites), clientSuites: Object.keys(client) });
  for (const [name, lines] of Object.entries(suites)) fs.writeFileSync(path.join(repo.server, 'Suites', `${name}.lua`), `${lines}\nreturn function(t) end`);
  for (const [name, lines] of Object.entries(client)) fs.writeFileSync(path.join(repo.client, 'Suites', `${name}.luau`), `${lines}\nreturn function(t) end`);
  if (game) fs.writeFileSync(path.join(root, 'playtest.json'), JSON.stringify(game));
  fs.writeFileSync(repo.projectPath, JSON.stringify({ name: 'Game', servePlaceIds: places }));
  const project = { id: 'p1', name: 'Game', projectPath: repo.projectPath, ...(registered ? { placeIds: registered } : {}) };
  const beside = others.map(({ id, name, places: serves, folder = null, host = null }) => {
    const projectPath = path.join(folder ?? path.dirname(repo.projectPath), `${id}.project.json`);
    if (!host) { fs.mkdirSync(path.dirname(projectPath), { recursive: true }); fs.writeFileSync(projectPath, JSON.stringify({ name, servePlaceIds: serves })); }
    return { id, name, projectPath, host, ...(host ? { placeIds: serves } : {}) };
  });
  const projects = { find: (q) => ({ project: beside.find((p) => p.id === q) ?? project }), list: () => [project, ...beside].map(({ id }) => ({ id })) };
  const set = new Map(); // copy -> what is set in its settings
  const { shipped = 0, onRead = () => undefined } = fake;
  const rowOf = (id) => ROWS[id] ?? 'Default';
  const copyOf = (target) => target.replace(/-(server|client\d+)$/, '');
  const s = setup({
    projects, ...more,
    studio: (kind, target, code, dm) => {
      if (kind === 'overrides') {
        const asked = [...code.matchAll(/"Key":"([^"]+)","Path":\[[^\]]*\],"Value":("[^"]*"|[^}]+)\}/g)].map((m) => [m[1], JSON.parse(m[2])]);
        set.set(target, new Map([...(set.get(target) ?? []), ...asked]));
        const row = (id) => ({ Shipped: rowOf(shipped === id ? 0 : shipped), Now: rowOf(id) });
        return `OVERRIDES ${JSON.stringify(asked.map(([Key, v]) => ({ Key, Old: Key === 'Places.StandIn' ? shipped : false, ...(Key === 'Places.StandIn' ? { Names: row(v) } : {}) })))}\nWRAPPED []`;
      }
      if (kind === 'readSettings') {
        const own = onRead(copyOf(target), target, dm);
        if (own !== undefined) return own;
        const has = set.get(copyOf(target)) ?? new Map();
        const now = (k) => (k === 'Places.Here.Name' ? rowOf(has.get('Places.StandIn') ?? shipped) : has.get(k));
        const keys = JSON.parse(/JSONDecode\(\[(=*)\[\n([\s\S]*?)\]\1\]\)/.exec(code)[2]).flatMap((r) => r.Keys);
        return `SETTINGS ${JSON.stringify({ Wrong: keys.filter((k) => 'Value' in k && now(k.Key) !== k.Value).map((k) => ({ Key: k.Key, Is: JSON.stringify(now(k.Key)) })), Read: Object.fromEntries(keys.filter((k) => !('Value' in k)).map((k) => [k.Key, now(k.Key)])) })}`;
      }
      return undefined;
    },
  });
  /** What each copy had set, in the order they opened. */
  const settingsOf = () => [...set].map(([copy, keys]) => ({ copy, ...Object.fromEntries(keys) }));
  const suitesOf = (copy) => s.calls.filter((c) => c.tool === 'request' && c.target === copy).flatMap((c) => JSON.parse(/\[(=*)\[\n([\s\S]*?)\]\1\]/.exec(c.args.code)[2]));
  const opened = () => s.calls.filter((c) => c.tool === 'open_test_copy').length;
  return { ...s, root, repo, set, settingsOf, suitesOf, opened };
}

test("a run plays as its project's own place: set first, then the overrides, read back in Edit, on the server and on the client", async () => {
  const w = world();
  const { value } = await w.run({ project: 'Game', report: true, overrides: { 'Places.Here.Enabled.Ammo': true, Speed: 12 } });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.deepEqual(w.settingsOf(), [{ copy: 'agent:copy1', 'Places.StandIn': HARBOR, 'Places.Here.Enabled.Ammo': true, Speed: 12 }]);
  assert.deepEqual(Object.keys(w.settingsOf()[0]).slice(1), ['Places.StandIn', 'Places.Here.Enabled.Ammo', 'Speed'], 'the row in play follows the place, so it is set first');
  assert.equal(value.place_row, `Harbor (place ${HARBOR})`);
  assert.deepEqual(value.copies[0].place, { id: HARBOR, row: 'Harbor' });
  assert.deepEqual(value.overrides.map((o) => o.key), ['Places.Here.Enabled.Ammo', 'Speed'], "the place is not one of the caller's overrides");
  assert.match(fs.readFileSync(value.report.markdown, 'utf8'), /\nPlace row: Harbor \(place 111\)\.\n/);
  const order = w.calls.filter((c) => ['overrides', 'readSettings', 'units', 'start_stop_play', 'request'].includes(c.tool)).map((c) => (c.tool === 'readSettings' ? `read ${c.datamodel}` : c.tool));
  assert.deepEqual(order.slice(0, 4), ['overrides', 'read Edit', 'units', 'start_stop_play']);
  assert.deepEqual(order.slice(4, 6).sort(), ['read Client', 'read Server']);
  assert.equal(order[6], 'request', 'both sides before the first suite');
});

test("suites 'all': a line's suites play in copies of their own, one of a place not played here is left out and named", async () => {
  const w = world({ suites: { Round: '', Hop: `-- place = ${HARBOR}`, Snow: `-- place = ${IGLOO}`, Pick: `-- place = ${ORCHARD}` } });
  const { value } = await w.run({ project: 'Game', report: true });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.deepEqual(w.settingsOf().map((c) => [c['Places.StandIn'], w.suitesOf(c.copy).sort()]).sort(), [[HARBOR, ['Hop', 'Round']], [IGLOO, ['Snow']]]);
  const units = w.calls.filter((c) => c.tool === 'units');
  assert.deepEqual(units.map((c) => w.set.get(c.target).get('Places.StandIn')), [HARBOR], "the units play as the run's place");
  assert.equal(value.other_place, `1 suite left out: Pick belongs to place ${ORCHARD} (named in suites, they run here unless another project of this repo serves their place)`);
  assert.deepEqual(value.other_place_suites, [{ suite: 'Pick', place: ORCHARD }]);
  assert.deepEqual(value.place_row, [`Harbor (place ${HARBOR}): the units, Hop, Round`, `Igloo (place ${IGLOO}): Snow`]);
  assert.match(fs.readFileSync(value.report.markdown, 'utf8'), /1 suite left out: Pick belongs to place 222/);
});

// Each place of a game can have a project of its own, which serves only that place.
const ORCHARD_PROJECT = { id: 'p2', name: 'Orchard', places: [ORCHARD] };
const IGLOO_PROJECT = { id: 'p3', name: 'Igloo', places: [IGLOO, NOWHERE] };
const PICK = `-- place = ${ORCHARD}`;

test("named suites of other projects' places are refused before anything is saved or opened, each with the project to run it in", async () => {
  const saves = [];
  const w = world({
    // Snow's place is one Game also plays (alsoPlays), and nobody serves Lost's: both stay. The same project in another
    // checkout or on another PC does not make one right answer several.
    suites: { Round: '', Pick: PICK, Snow: `-- place = ${IGLOO}`, Far: `-- place = ${NOWHERE}`, Lost: '-- place = 888' },
    others: [{ ...ORCHARD_PROJECT, id: 'p5', folder: tmp() }, { ...ORCHARD_PROJECT, id: 'p6', host: 'laptop' }, ORCHARD_PROJECT, IGLOO_PROJECT],
    saveFirst: async (id) => { saves.push(id); return { status: 'saved', windows: [] }; },
  });
  const { value, shown, result } = await w.run({ project: 'Game', suites: ['Round', 'Pick', 'Snow', 'Far', 'Lost'], unit: true });
  assert.deepEqual([value.verdict, value.fault, result.isError], ['untested', 'yours', true]);
  assert.deepEqual(shown.run_in, [{ project: 'p2', name: 'Orchard', suites: ['Pick'] }, { project: 'p3', name: 'Igloo', suites: ['Far'] }, { project: 'p1', name: 'Game', suites: ['Round', 'Snow', 'Lost'], unit: true }]);
  assert.match(value.error, /^nothing was tested: Pick belongs to place 222, .*: Pick in Orchard \(project 'p2'\); Far in Igloo \(project 'p3'\); the units, Round, Snow, Lost in Game \(project 'p1'\)\. /);
  assert.deepEqual([w.opened(), w.calls.length, saves.length, w.feature.summary().inLine], [0, 0, 0, 0]);
  // In its own project the same suite plays, as that place.
  const own = (await w.run({ project: 'p2', suites: ['Pick'] })).value;
  assert.equal(own.ok, true, JSON.stringify(own));
  assert.equal(own.place_row, `Orchard (place ${ORCHARD})`);
});

test("a suite plays where it is named when no one project of the checkout serves its place, or the run says which place; the places are the frozen code's", async () => {
  const pick = { Pick: PICK };
  const own = `Orchard (place ${ORCHARD})`;
  for (const [why, more, args, row, note] of [
    ['none serves it', { others: [IGLOO_PROJECT] }, {}, own, /in the place file of Game, which is not that place's/],
    ['two serve it', { others: [ORCHARD_PROJECT, { ...ORCHARD_PROJECT, id: 'p4', name: 'Orchard Night' }] }, {}, own, /which is not that place's/],
    ['only another checkout does', { others: [{ ...ORCHARD_PROJECT, folder: tmp() }] }, {}, own, /which is not that place's/],
    ['the run says which', { others: [ORCHARD_PROJECT] }, { place: HARBOR }, `Harbor (place ${HARBOR})`, null],
    ['the run says none', { others: [ORCHARD_PROJECT] }, { place: 'none' }, 'Default (no place)', null],
    ['no playtest.json', { others: [ORCHARD_PROJECT], game: null }, {}, 'not set', /the '-- place' line of Pick was not used/],
    ["the gateway's list of its places is old", { others: [ORCHARD_PROJECT], places: [HARBOR, ORCHARD], registered: [HARBOR] }, {}, own, null],
  ]) {
    const { value } = await world({ suites: pick, ...more }).run({ project: 'Game', suites: ['Pick'], ...args });
    assert.equal(value.ok, true, `${why}: ${JSON.stringify(value)}`);
    assert.deepEqual([value.run_in, value.place_row], [undefined, row], why);
    if (note) assert.match(value.notes.join(), note, why);
  }
  // A place the gateway's old list still has, but the code no longer: the suite belongs to the other project.
  const gone = world({ suites: pick, places: [HARBOR], registered: [HARBOR, ORCHARD], others: [ORCHARD_PROJECT] });
  assert.equal((await gone.run({ project: 'Game', suites: ['Pick'] })).value.run_in[0].project, 'p2');
});

test('a setting that did not take is untested, on whichever side: nothing is tested there', async () => {
  for (const [side, dm, ran] of [['the copy', 'Edit', []], ['the server', 'Server', ['units']], ['the client', 'Client', ['units']]]) {
    const w = world({ fake: { onRead: (_copy, _t, at) => (at === dm ? `SETTINGS ${JSON.stringify({ Wrong: [{ Key: 'Speed', Is: '16' }], Read: { 'Places.Here.Name': 'Harbor' } })}` : undefined) } });
    const { value } = await w.run({ project: 'Game', overrides: { Speed: 12 } });
    assert.equal(value.verdict, 'untested', side);
    assert.match(value.error, new RegExp(`the settings of this run did not take on ${side}: Speed is 16, not 12`));
    assert.deepEqual(w.calls.filter((c) => ['units', 'request'].includes(c.tool)).map((c) => c.tool), ran);
    assert.equal(w.opened(), 1, 'a fresh copy would read the same: it is not tried again');
  }
});

test("a multi-client suite's server and every client are read back before it, in a copy that plays as its place", async () => {
  const w = world({ suites: { Round: '', Duel: `-- clients = 2\n-- place = ${IGLOO}` } });
  const { value } = await w.run({ project: 'Game' });
  assert.equal(value.ok, true, JSON.stringify(value));
  const duel = [...w.multi.keys()][0];
  assert.equal(w.set.get(duel).get('Places.StandIn'), IGLOO);
  assert.deepEqual(w.calls.filter((c) => c.tool === 'readSettings' && c.target.startsWith(`${duel}-`)).map((c) => c.target).sort(), [`${duel}-client1`, `${duel}-client2`, `${duel}-server`]);
  // One client that reads something else ends the test: no suite starts.
  const t = world({ suites: { Duel: '-- clients = 2' }, fake: { onRead: (_c, target) => (target.endsWith('client2') ? 'SETTINGS {"Wrong":[{"Key":"Places.Here.Name","Is":"Default"}],"Read":[]}' : undefined) } });
  const bad = (await t.run({ project: 'Game', unit: false })).value;
  assert.equal(bad.verdict, 'untested');
  assert.match(bad.error, /did not take on client 2: Places\.Here\.Name is Default, not "Harbor"/);
  assert.match(t.checks.filter((c) => c.tool === 'codeState').at(-1).code, /local SET = "stop"/);
});

test('refused before any copy opens: a key the game refuses, the place by hand with another value, a project of several places', async () => {
  const w = world();
  for (const key of ['Places.Default.Enabled.Ammo', 'Places.Default']) {
    const { shown } = await w.run({ project: 'Game', overrides: { [key]: true } });
    assert.equal(shown.verdict, 'refused');
    assert.match(shown.error, /was refused by the game: use Places\.Here\./);
  }
  // Named through the module below the settings, the same key is refused all the same.
  assert.match((await w.run({ project: 'Game', overrides: { 'Default.Speed': 1 }, overrides_module: 'ReplicatedStorage.Settings.Places' })).value.error, /'Places\.Default\.Speed' was refused by the game/);
  assert.match((await w.run({ project: 'Game', overrides: { 'Places.StandIn': ORCHARD } })).value.error, /'Places\.StandIn': 222 does not agree with the run, which plays as place 111/);
  assert.equal(w.opened(), 0);
  assert.equal((await w.run({ project: 'Game', overrides: { 'Places.StandIn': HARBOR } })).value.ok, true, 'the same place by hand is fine');

  const two = world({ places: [HARBOR, ORCHARD] });
  const which = (await two.run({ project: 'Game' })).value;
  assert.match(which.error, /Game lists 111, 222 in servePlaceIds, so say which place the run plays as/);
  assert.equal(two.opened(), 0);
  assert.equal((await two.run({ project: 'Game', place: ORCHARD })).value.place_row, `Orchard (place ${ORCHARD})`);
});

test('the planner: groups by place, reads back what is comparable, and shares copies out', () => {
  const tests = { serverSuites: [{ name: 'A', source: '-- place = 5\r\nreturn 1' }, { name: 'B', source: '' }], clientSuites: [{ name: 'A', source: 'return 1\n  --place=5' }], units: [] };
  assert.deepEqual(suitePlace(tests, 'A'), { place: 5 });
  assert.deepEqual(notRead(tests, ['A', 'B']), []);
  const game = readGameFile(JSON.stringify(GAME));
  const split = planPlaces({ game, tests, suites: ['A', 'B'], units: true, everySuite: false, asked: undefined, others: () => [], project: { id: 'g', name: 'G', file: 'g.project.json', placeIds: [7] } });
  assert.deepEqual(split.groups, [{ place: 7, suites: ['B'], units: true }, { place: 5, suites: ['A'], units: false }]);
  // Nothing in the run needs the project's own place: it need not be told.
  assert.deepEqual(planPlaces({ game, tests, suites: ['A'], units: false, everySuite: false, asked: undefined, others: () => [], project: { id: 'g', name: 'G', file: 'g.project.json', placeIds: [] } }).groups, [{ place: 5, suites: ['A'], units: false }]);
  const o = (key, value) => ({ key, path: key.split('.'), value });
  const plan = planSettings({ game, settingsPath: ['ServerStorage', 'S'], place: 7, overrides: { module: 'S', path: ['ServerStorage', 'S'], overrides: [o('Look', { Hair: 1 }), o('Look.Hair', 2)] } });
  const [read] = readBack(plan, 'Server', 'Harbor');
  assert.deepEqual(read.keys.map((k) => [k.Key, k.Value]), [['Places.StandIn', 7], ['Look.Hair', 2], ['Places.Here.Name', 'Harbor']]);
  assert.deepEqual(readBack(plan, 'Client', 'Harbor'), [], "a client never has the server's own modules");
  assert.deepEqual([spread(4, [8, 2]), spread(1, [3, 1]), spread(9, [2, 0, 1]), spread(3, [5])], [[3, 1], [1, 1], [2, 0, 1], [3]]);
});
