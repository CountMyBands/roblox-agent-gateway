// A run plays with the settings row of one of its game's places (src/features/scripted/placeRows.js): the game's
// playtest.json names the keys, a suite's '-- place = N' line or run_playtest's place picks the place, and every side is
// read back before anything is tested. The fake Studio here holds a small settings module with one row per place.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeRepo, setup, text, tmp } from './scripted-fakes.mjs';
import { overridesLuau, readSettingsLuau, spread } from '../src/features/scripted/harness.js';
import { resolveModule } from '../src/features/scripted/overrides.js';
import { notRead, planPlaces, planSettings, readBack, readGameFile, suitePlace } from '../src/features/scripted/placeRows.js';
import { planOf } from '../src/features/scripted/sources.js';
import { diskLayer } from '../src/features/scripted/layers.js';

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

test('without a playtest file nothing changes but a note: no place is set, no line is used, nothing is read back', async () => {
  const w = world({ game: null, suites: { Round: `-- place = ${ORCHARD}`, Hop: '-- place = here' } });
  const { value } = await w.run({ project: 'Game' });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(value.place_row, 'not set');
  assert.match(value.notes.join(), /the '-- place' line of Hop, Round was not used: the game has no playtest\.json/);
  assert.deepEqual([w.settingsOf(), w.calls.filter((c) => c.tool === 'readSettings')], [[], []]);
  assert.equal(value.copies[0].place, undefined);
  const refused = await w.run({ project: 'Game', place: HARBOR });
  assert.equal(refused.value.verdict ?? refused.shown.verdict, 'refused');
  assert.match(refused.shown.error ?? refused.shown.reason, /place needs the game's playtest\.json/);
  assert.equal((await w.run({ project: 'Game', place: 'none' })).value.ok, true, 'left unset is what it is');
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

test('a run that leaves out or passes over many suites names the first few', async () => {
  const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`Far${i + 10}`, `-- place = ${ORCHARD}`]));
  const w = world({ suites: { Round: '', ...many } });
  const { value, shown } = await w.run({ project: 'Game', unit: false });
  assert.match(value.other_place, /^30 suites left out: Far10 belongs to place 222, .* and \d+ more \(named in suites/);
  assert.equal(value.other_place_suites.length, 30);
  assert.equal(shown.other_place_suites, undefined, 'the whole answer has them all');
  const bare = world({ game: null, suites: { Round: '', ...many } });
  assert.match((await bare.run({ project: 'Game', unit: false })).value.notes.join(), /line of Far10, .* and \d+ more was not used/);
});

test('named in a project of another place, a suite plays there with its own row, and the answer says so', async () => {
  const w = world({ suites: { Pick: `-- place = ${ORCHARD}` } });
  const { value } = await w.run({ project: 'Game', suites: ['Pick'] });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(value.place_row, `Orchard (place ${ORCHARD})`);
  assert.match(value.notes.join(), /Pick played with the settings of place 222, in the place file of Game, which is not that place's/);
});

const ORCHARD_PROJECT = { id: 'p2', name: 'Orchard', places: [ORCHARD] };
const IGLOO_PROJECT = { id: 'p3', name: 'Igloo', places: [IGLOO, NOWHERE] };
/** Nothing was saved, opened or asked of a Studio, and the run is out of the line. */
const nothingOpened = (w, saves) => {
  assert.deepEqual([w.opened(), w.calls.length, saves.length], [0, 0, 0]);
  assert.equal(w.feature.summary().inLine, 0);
};

test("a named suite of another project's place is refused before anything opens, naming the project to run it in", async () => {
  const saves = [];
  const w = world({ suites: { Round: '', Pick: `-- place = ${ORCHARD}`, Hop: `-- place = ${ORCHARD}` }, others: [ORCHARD_PROJECT, IGLOO_PROJECT], saveFirst: async (id) => { saves.push(id); return { status: 'saved', windows: [] }; } });
  const { value, shown, result } = await w.run({ project: 'Game', suites: ['Pick', 'Hop'] });
  assert.equal(value.verdict, 'untested');
  assert.equal(value.fault, 'yours');
  assert.equal(result.isError, true);
  assert.deepEqual(shown.run_in, [{ project: 'p2', name: 'Orchard', suites: ['Pick', 'Hop'] }]);
  assert.match(value.error, /^nothing was tested: Pick belongs to place 222, Hop belongs to place 222, which Game does not play .*: Pick, Hop in Orchard \(project 'p2'\)\. /);
  nothingOpened(w, saves);
  // In its own project the same suite plays, as that place.
  const own = (await w.run({ project: 'p2', suites: ['Pick'] })).value;
  assert.equal(own.ok, true, JSON.stringify(own));
  assert.equal(own.place_row, `Orchard (place ${ORCHARD})`);
  assert.equal(own.notes?.join().includes('which is not that place') ?? false, false);
});

test('a run that names suites of several projects is refused whole, with every suite and the units in their own', async () => {
  const saves = [];
  const w = world({
    suites: { Round: '', Pick: `-- place = ${ORCHARD}`, Snow: `-- place = ${IGLOO}`, Far: `-- place = ${NOWHERE}`, Lost: '-- place = 888' }, others: [ORCHARD_PROJECT, IGLOO_PROJECT],
    saveFirst: async (id) => { saves.push(id); return { status: 'saved', windows: [] }; },
  });
  const suites = ['Round', 'Pick', 'Snow', 'Far', 'Lost'];
  const { value } = await w.run({ project: 'Game', suites });
  // Snow's place is one Game also plays (alsoPlays), and nobody serves Lost's: both stay.
  assert.deepEqual(value.run_in, [{ project: 'p2', name: 'Orchard', suites: ['Pick'] }, { project: 'p3', name: 'Igloo', suites: ['Far'] }, { project: 'p1', name: 'Game', suites: ['Round', 'Snow', 'Lost'] }]);
  assert.match(value.error, /: Pick in Orchard \(project 'p2'\); Far in Igloo \(project 'p3'\); Round, Snow, Lost in Game \(project 'p1'\)\. /);
  nothingOpened(w, saves);
  const units = (await w.run({ project: 'Game', suites: ['Pick'], unit: true })).value;
  assert.deepEqual(units.run_in.at(-1), { project: 'p1', name: 'Game', suites: [], unit: true });
  assert.match(units.error, /; the units in Game \(project 'p1'\)/);
  nothingOpened(w, saves);
});

test("a project of several places is told where its foreign suites go before it is asked which place it plays as", async () => {
  const w = world({ places: [HARBOR, 777], suites: { Round: '', Pick: `-- place = ${ORCHARD}` }, others: [ORCHARD_PROJECT] });
  assert.deepEqual((await w.run({ project: 'Game', suites: ['Round', 'Pick'] })).value.run_in.map((r) => r.project), ['p2', 'p1']);
});

test('a suite plays where it is named, with the note, when no other project of the checkout serves its place, or several do', async () => {
  const elsewhere = tmp();
  for (const [why, others] of [
    ['none serves it', [IGLOO_PROJECT]],
    ['two serve it', [ORCHARD_PROJECT, { ...ORCHARD_PROJECT, id: 'p4', name: 'Orchard Night' }]],
    ['only another checkout does', [{ ...ORCHARD_PROJECT, folder: elsewhere }]],
  ]) {
    const w = world({ suites: { Pick: `-- place = ${ORCHARD}` }, others });
    const { value } = await w.run({ project: 'Game', suites: ['Pick'] });
    assert.equal(value.ok, true, `${why}: ${JSON.stringify(value)}`);
    assert.equal(value.run_in, undefined, why);
    assert.equal(value.place_row, `Orchard (place ${ORCHARD})`);
    assert.match(value.notes.join(), /in the place file of Game, which is not that place's/, why);
  }
});

test('the same project in another checkout or on another PC does not make one right answer several', async () => {
  const w = world({ suites: { Pick: `-- place = ${ORCHARD}` }, others: [{ ...ORCHARD_PROJECT, id: 'p5', folder: tmp() }, { ...ORCHARD_PROJECT, id: 'p6', host: 'laptop' }, ORCHARD_PROJECT] });
  const { value } = await w.run({ project: 'Game', suites: ['Pick'] });
  assert.deepEqual(value.run_in, [{ project: 'p2', name: 'Orchard', suites: ['Pick'] }]);
  assert.equal(w.opened(), 0);
});

test("place, suites 'all', an unmarked suite and a game without playtest.json go on as ever beside a project that serves the place", async () => {
  const suites = { Round: '', Pick: `-- place = ${ORCHARD}` };
  const w = world({ suites, others: [ORCHARD_PROJECT] });
  for (const [place, row] of [[HARBOR, `Harbor (place ${HARBOR})`], [ORCHARD, `Orchard (place ${ORCHARD})`], ['none', 'Default (no place)']]) {
    const { value } = await w.run({ project: 'Game', suites: ['Pick'], place });
    assert.equal(value.ok, true, JSON.stringify(value));
    assert.equal(value.place_row, row);
  }
  const all = (await w.run({ project: 'Game' })).value;
  assert.equal(all.ok, true, JSON.stringify(all));
  assert.deepEqual(all.other_place_suites, [{ suite: 'Pick', place: ORCHARD }]);
  assert.equal(all.run_in, undefined);
  assert.equal((await w.run({ project: 'Game', suites: ['Round'] })).value.place_row, `Harbor (place ${HARBOR})`);
  const bare = (await world({ suites, game: null, others: [ORCHARD_PROJECT] }).run({ project: 'Game', suites: ['Pick'] })).value;
  assert.equal(bare.ok, true, JSON.stringify(bare));
  assert.match(bare.notes.join(), /the '-- place' line of Pick was not used/);
});

test("the project's places are those of the run's frozen code, not the gateway's list of them", async () => {
  const w = world({ places: [HARBOR, ORCHARD], registered: [HARBOR], suites: { Pick: `-- place = ${ORCHARD}` }, others: [ORCHARD_PROJECT] });
  assert.equal((await w.run({ project: 'Game', suites: ['Pick'] })).value.place_row, `Orchard (place ${ORCHARD})`);
  const gone = world({ places: [HARBOR], registered: [HARBOR, ORCHARD], suites: { Pick: `-- place = ${ORCHARD}` }, others: [ORCHARD_PROJECT] });
  assert.equal((await gone.run({ project: 'Game', suites: ['Pick'] })).value.run_in[0].project, 'p2');
});

test("place: an id is every named suite's, whatever its line; 'none' leaves the place unset and still names the row", async () => {
  const w = world({ suites: { Round: '', Snow: `-- place = ${IGLOO}` } });
  let { value } = await w.run({ project: 'Game', suites: ['Round', 'Snow'], place: String(ORCHARD) });
  assert.equal(value.place_row, `Orchard (place ${ORCHARD})`);
  assert.deepEqual(w.settingsOf().map((c) => c['Places.StandIn']), [ORCHARD]);
  ({ value } = await w.run({ project: 'Game', suites: ['Round', 'Snow'], place: 'none' }));
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(value.place_row, 'Default (no place)');
  assert.equal(w.settingsOf().length, 1, 'nothing was set in its copy');
  for (const place of [0, -1, 'harbor', 1.5]) assert.match((await w.run({ project: 'Game', place })).shown.error, /place must be a place id, or 'none'/);
  assert.match((await w.run({ project: 'all', place: HARBOR })).shown.error, /run one project, not 'all'/);
});

test('a place with no row of its own is untested, also when the settings ship as that place', async () => {
  for (const shipped of [0, NOWHERE]) {
    const w = world({ fake: { shipped } });
    const { value } = await w.run({ project: 'Game', place: NOWHERE });
    assert.equal(value.verdict, 'untested');
    assert.match(value.error, /the settings have no row for place 999: with and without it they read the row Default/);
    assert.equal(value.fault, 'yours');
    for (const tool of ['units', 'start_stop_play']) assert.ok(!w.calls.some((c) => c.tool === tool), tool);
  }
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

test('the read-back is asked again when Studio could not answer just now', async () => {
  let tries = 0;
  const w = world({ fake: { onRead: (_c, _t, dm) => (dm === 'Edit' && ++tries === 1 ? text('Network action failed - Target is not reachable (ExecuteLuau.runCode, DMN_ID_EDIT).', true) : undefined) } });
  const { value } = await w.run({ project: 'Game', suites: [] });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(tries, 2);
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

test("a place line that cannot be read: named, it ends the run before anything opens; in suites 'all' that suite alone is untested", async () => {
  for (const [line, client] of [['-- place = here'], [`-- place = ${ORCHARD} (Orchard)`], ['-- place ='], [`-- place ${ORCHARD}`], [`-- place = ${ORCHARD}`, { Bad: `-- place = ${IGLOO}` }]]) {
    const w = world({ suites: { Round: '', Bad: line }, ...(client ? { client } : {}) });
    const named = (await w.run({ project: 'Game', suites: ['Round', 'Bad'] })).value;
    assert.equal(named.verdict, 'untested', line);
    assert.match(named.error, /Bad's place cannot be told from '-- place/);
    assert.equal(w.opened(), 0, line);
    const { value } = await w.run({ project: 'Game' });
    assert.equal(value.verdict, 'untested');
    assert.match(value.error, /^Bad gave no result: Bad's place cannot be told/);
    assert.equal(value.suites.passed, 1, 'Round has its result');
    assert.equal(value.suites.not_run.length, 1);
  }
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

test('overrides in a module of their own are set there, beside the place in the settings', async () => {
  const w = world();
  const { value } = await w.run({ project: 'Game', suites: [], overrides: { Recoil: 2 }, overrides_module: 'ReplicatedStorage.Guns.Tuning' });
  assert.equal(value.ok, true, JSON.stringify(value));
  const wraps = w.calls.filter((c) => c.tool === 'overrides').map((c) => /local path = (\{.*\})/.exec(c.args.code)[1]);
  assert.deepEqual(wraps, ['{"ReplicatedStorage", "Settings"}', '{"ReplicatedStorage", "Guns", "Tuning"}']);
  assert.equal(value.code.overridden, 'ReplicatedStorage.Settings, ReplicatedStorage.Guns.Tuning');
});

test('lines that look like suite lines but are not read are named; ordinary words are not', async () => {
  const w = world({ suites: { Bench: '-- manual (about two minutes)', Round: '-- manual work is done by hand\n-- place the crate\n-- clients see it too\n-- place: overrides, by hand\n-- clients = 1', Tools: '-- helper: shared' } });
  const { value } = await w.run({ project: 'Game' });
  assert.match(value.marks_not_read, /: Bench: '-- manual \(about two minutes\)'; Tools: '-- helper: shared'$/);
  assert.equal(value.suites.passed, 3, 'they run as ever');
});

test('playtest.json: a mistake in it is named', () => {
  assert.deepEqual(readGameFile(JSON.stringify(GAME)).set, { key: 'Places.StandIn', path: ['Places', 'StandIn'] });
  for (const [value, why] of [['{', /playtest\.json is not valid JSON/], [{}, /needs "settings"/], [{ settings: 'S' }, /needs "place"\."set"/], [{ settings: 'S', place: { set: 'A..B', name: 'A' } }, /needs "place"\."set"/],
    [{ settings: 'S', place: { set: 'A', name: 'B' }, refuse: { A: 1 } }, /"refuse"/], [{ settings: 'S', place: { set: 'A', name: 'B' }, alsoPlays: { p: ['1'] } }, /"alsoPlays"/]]) {
    assert.throws(() => readGameFile(typeof value === 'string' ? value : JSON.stringify(value)), (e) => e.fault === 'yours' && why.test(e.message));
  }
});

test("the frozen code brings the game's playtest file, and a settings path is found through a project file the project names", async () => {
  const w = world();
  assert.ok((await planOf(diskLayer(), w.repo.projectPath)).files.has(path.join(w.root, 'playtest.json')));
  const own = path.join(w.root, 'orchard.project.json');
  fs.writeFileSync(w.repo.projectPath, JSON.stringify({ name: 'G', tree: { $className: 'DataModel', ReplicatedStorage: { $path: 'src/Shared', Shared: { $path: 'src/Common/Shared' } } } }));
  fs.writeFileSync(own, JSON.stringify({ name: 'O', tree: { $path: 'default.project.json' } }));
  assert.deepEqual(resolveModule(own, 'src/Common/Shared/Settings'), { path: ['ReplicatedStorage', 'Shared', 'Settings'] });
  fs.writeFileSync(own, JSON.stringify({ name: 'O', tree: { $path: 'orchard.project.json' } }));
  assert.match(resolveModule(own, 'src/Common/Shared/Settings').error, /under no \$path/, 'one that names itself ends');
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

test('the Luau: the place key reads its row before and after; nothing is left unfilled', () => {
  const game = readGameFile(JSON.stringify(GAME));
  const code = overridesLuau(['ReplicatedStorage', 'Settings'], [{ ...game.set, value: 7 }], { set: game.set, name: game.name });
  assert.doesNotMatch(code, /__[A-Z_]+__/);
  assert.ok(code.includes('{"Set":"Places.StandIn","Name":["Places","Here","Name"]}'));
  assert.match(overridesLuau(['S'], [{ ...game.set, value: 7 }]), /local __RAG_place = nil/);
  const read = readSettingsLuau([{ path: ['ReplicatedStorage', 'Settings'], keys: [{ Key: 'A', Path: ['A'], Value: 1 }] }]);
  assert.doesNotMatch(read, /__[A-Z_]+__/);
  // Studio could not parse it with the keys filled into its opening comment too (a long string ends the comment's line).
  assert.ok(read.slice(0, read.indexOf('local HttpService')).split('\n').every((line) => line === '' || line.startsWith('--')));
  assert.equal(read.split('"Key":"A"').length, 2);
});
