// @ts-check
// Which of the game's places a run plays as. A test copy has no place id, so a game that keys its settings by place reads
// its default row there. The game's own file (PLAYTESTS_SCRIPTED_GAME_FILE) names the setting that takes the place id and
// the one that reads the row's name; without it nothing here changes a run.
//
//   readGameFile   that file, checked
//   planPlaces     which place each suite plays as (the run's place, the suite's own `-- place = N` line, or the project's
//                  own place), which suites are left out, which belong in another project, and what is wrong with a line
//   planSettings   what is set in a copy that plays as one of those places: the place first, then the run's overrides
//   notRead        lines that look like a suite's own but that nothing reads
import path from 'node:path';
import {
  PLAYTESTS_SCRIPTED_CLIENTS_LINE, PLAYTESTS_SCRIPTED_GAME_FILE, PLAYTESTS_SCRIPTED_GAME_FILE_INVALID_TEXT, PLAYTESTS_SCRIPTED_HELPER_LINE, PLAYTESTS_SCRIPTED_MANUAL_LINE,
  PLAYTESTS_SCRIPTED_MARK_LIKE, PLAYTESTS_SCRIPTED_OVERRIDE_REFUSED_TEXT, PLAYTESTS_SCRIPTED_PLACE_BY_HAND_TEXT, PLAYTESTS_SCRIPTED_PLACE_LINE, PLAYTESTS_SCRIPTED_PLACE_LINE_BAD_TEXT,
  PLAYTESTS_SCRIPTED_PLACE_LINE_MEANT, PLAYTESTS_SCRIPTED_PLACE_UNSET, PLAYTESTS_SCRIPTED_PLACE_WHICH_TEXT, PLAYTESTS_SCRIPTED_WIRE_LINE,
} from '../../constants/playtests.js';
import { parseJsonc } from '../../core/jsonc.js';
import { errorText, fill } from '../../core/text.js';
import { sourceError } from './layers.js';

/**
 * @typedef {import('./overrides.js').Override} Override
 * @typedef {import('./harness.js').Tests} Tests
 * @typedef {{key: string, path: string[]}} Key  a dotted key into the settings
 * @typedef {{settings: string, set: Key, name: Key, refuse: [string, string][], alsoPlays: Record<string, number[]>}} GameFile
 * @typedef {number|null} Place  a place id; null: the place is left unset
 * @typedef {{place: Place, suites: string[], units: boolean}} PlaceGroup  what plays as one place
 * @typedef {{id: string, name: string, placeIds: number[]}} OtherProject  another project of the same checkout, and the places it serves
 * @typedef {{project: string, name: string, suites: string[], unit?: true}} RunIn  a call to make instead: project is its id
 * @typedef {{module: string, path: string[], overrides: Override[]}} ModulePlan  what is set in one settings module
 * @typedef {{module: string, path: string[], set: Key, name: Key, place: Place}} PlacePlan  the place a copy plays as
 * @typedef {{modules: ModulePlan[], place: PlacePlan|null}} SettingsPlan  everything set in one copy
 */

/** Where a game's playtest file is. @param {string} repoDir */
export const gameFileOf = (repoDir) => path.join(repoDir, PLAYTESTS_SCRIPTED_GAME_FILE);

const isPlace = (/** @type {*} */ v) => Number.isSafeInteger(v) && v > 0;

/** Reads the game's playtest file; a mistake in it is the caller's to fix. @param {string} text @returns {GameFile} */
export function readGameFile(text) {
  const wrong = (/** @type {string} */ why) => sourceError(fill(PLAYTESTS_SCRIPTED_GAME_FILE_INVALID_TEXT, { file: PLAYTESTS_SCRIPTED_GAME_FILE, why }), 'yours');
  let value;
  try { value = parseJsonc(text); } catch (e) { throw wrong(`is not valid JSON: ${errorText(e)}`); }
  if (typeof value?.settings !== 'string' || !value.settings.trim()) throw wrong('needs "settings", the settings module or folder');
  /** @param {string} name @returns {Key} */
  const keyOf = (name) => {
    const key = value.place?.[name];
    const parts = typeof key === 'string' ? key.split('.') : [''];
    if (parts.some((p) => !p.trim())) throw wrong(`needs "place"."${name}", a dotted key in the settings`);
    return { key, path: parts };
  };
  const [set, name] = [keyOf('set'), keyOf('name')];
  const refuse = Object.entries(value.refuse ?? {});
  if (Array.isArray(value.refuse) || refuse.some(([start, why]) => !start || typeof why !== 'string' || !why.trim())) throw wrong('has a "refuse" that is not a list of how a key starts and why it is refused');
  const alsoPlays = value.alsoPlays ?? {};
  if (typeof alsoPlays !== 'object' || Array.isArray(alsoPlays) || Object.values(alsoPlays).some((ids) => !Array.isArray(ids) || !ids.every(isPlace))) throw wrong('has an "alsoPlays" that is not a list of place ids by project file');
  return { settings: value.settings.trim(), set, name, refuse: /** @type {[string, string][]} */ (refuse), alsoPlays };
}

/** run_playtest's place: an id, or PLAYTESTS_SCRIPTED_PLACE_UNSET. @param {*} raw @returns {{place: Place|undefined}|{error: string}} undefined: not given */
export function parsePlace(raw) {
  if (raw == null) return { place: undefined };
  if (raw === PLAYTESTS_SCRIPTED_PLACE_UNSET) return { place: null };
  const id = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw) : raw;
  return isPlace(id) ? { place: id } : { error: `place must be a place id, or '${PLAYTESTS_SCRIPTED_PLACE_UNSET}' to leave the place unset.` };
}

/** What a run plays as, in words. @param {Place} place */
export const placeText = (place) => (place === null ? 'no place' : `place ${place}`);

/** The run's overrides the game refuses, or null. @param {GameFile} game @param {Override[]} overrides @returns {string|null} */
export function refusedOverride(game, overrides) {
  for (const o of overrides) {
    const hit = game.refuse.find(([start]) => `${o.key}.`.startsWith(start));
    if (hit) return fill(PLAYTESTS_SCRIPTED_OVERRIDE_REFUSED_TEXT, { key: o.key, why: hit[1] });
  }
  return null;
}

const matcher = (/** @type {string} */ line) => new RegExp(line, 'm');
const all = (/** @type {string} */ line, /** @type {string} */ source) => [...source.matchAll(new RegExp(line, 'gm'))];
const halves = (/** @type {Tests} */ tests, /** @type {string} */ name) => [...tests.serverSuites, ...tests.clientSuites].filter((s) => s.name === name);

/**
 * The place a suite's `-- place = N` lines name, in both halves together; null without one.
 * @param {Tests} tests @param {string} name @returns {{place: number|null}|{error: string}}
 */
export function suitePlace(tests, name) {
  const lines = halves(tests, name).flatMap((s) => all(PLAYTESTS_SCRIPTED_PLACE_LINE_MEANT, s.source).map((m) => m[0].trim()));
  const ids = lines.map((line) => Number(matcher(PLAYTESTS_SCRIPTED_PLACE_LINE).exec(line)?.[1]));
  if (!ids.every(isPlace) || new Set(ids).size > 1) return { error: fill(PLAYTESTS_SCRIPTED_PLACE_LINE_BAD_TEXT, { suite: name, lines: [...new Set(lines)].map((l) => `'${l}'`).join(' and ') }) };
  return { place: ids[0] ?? null };
}

const READ_LINES = [PLAYTESTS_SCRIPTED_MANUAL_LINE, PLAYTESTS_SCRIPTED_HELPER_LINE, PLAYTESTS_SCRIPTED_CLIENTS_LINE, PLAYTESTS_SCRIPTED_WIRE_LINE, PLAYTESTS_SCRIPTED_PLACE_LINE].map(matcher);
/** Lines of these suites (and the units) that look like one they can carry but that nothing reads (PLAYTESTS_SCRIPTED_MARK_LIKE). @param {Tests} tests @param {string[]} names @param {boolean} [units] @returns {string[]} */
export function notRead(tests, names, units = false) {
  const modules = [...tests.serverSuites, ...tests.clientSuites].filter((s) => names.includes(s.name)).concat(units ? tests.units : []);
  const lines = modules.flatMap((m) => all(PLAYTESTS_SCRIPTED_MARK_LIKE, m.source).map((found) => found[0].trim()).filter((line) => !READ_LINES.some((read) => read.test(line))).map((line) => `${m.name}: '${line}'`));
  return [...new Set(lines)];
}

/**
 * Which place each suite plays as, by place, the run's own first. The run's place, when given, is every suite's; else a
 * suite's own line, else the project's own place. A suites 'all' pass leaves out a suite of a place the project does not
 * play, and one whose line cannot be read is not run (named, it ends the run). A named suite of a place the project does not
 * play, which exactly one of the others serves, ends the run too: runIn then has every suite asked by the project to run it in.
 * @param {{game: GameFile, tests: Tests, suites: string[], units: boolean, everySuite: boolean, asked: Place|undefined, project: {id: string, name: string, file: string, placeIds: number[]}, others: () => OtherProject[]}} o
 *   everySuite: suites 'all'; asked: run_playtest's place; project.file: its .project.json's name; others: looked up only for a suite of another place
 * @returns {{groups: PlaceGroup[], leftOut: {suite: string, place: number}[], bad: {suite: string, why: string}[]}|{error: string}|{runIn: RunIn[], foreign: {suite: string, place: number}[]}}
 */
export function planPlaces({ game, tests, suites, units, everySuite, asked, project, others }) {
  const own = asked !== undefined ? asked : project.placeIds.length === 1 ? project.placeIds[0] : undefined;
  const plays = new Set(asked != null ? [asked] : [...project.placeIds, ...(game.alsoPlays[project.file] ?? [])]);
  /** @type {Map<Place, string[]>} */
  const by = new Map(units && own !== undefined ? [[own, []]] : []);
  /** @type {{suite: string, place: number}[]} */
  const leftOut = [];
  /** @type {{suite: string, why: string}[]} */
  const bad = [];
  /** @type {{suite: string, place: number, to: OtherProject}[]} */
  const foreign = [];
  let needsOwn = units;
  for (const suite of suites) {
    const line = suitePlace(tests, suite);
    if ('error' in line) {
      if (!everySuite) return line;
      bad.push({ suite, why: line.error });
      continue;
    }
    if (everySuite && line.place !== null && !plays.has(line.place)) { leftOut.push({ suite, place: line.place }); continue; }
    if (!everySuite && asked === undefined && line.place !== null && !plays.has(line.place)) {
      const { place } = line;
      const serving = others().filter((p) => p.placeIds.includes(place));
      if (serving.length === 1) { foreign.push({ suite, place, to: serving[0] }); continue; }
    }
    const place = asked !== undefined ? asked : line.place ?? own;
    if (place === undefined) { needsOwn = true; continue; }
    by.set(place, [...(by.get(place) ?? []), suite]);
  }
  if (foreign.length) {
    const here = suites.filter((name) => !foreign.some((f) => f.suite === name));
    /** @type {Map<string, RunIn>} */
    const runIn = new Map();
    for (const { suite, to } of foreign) runIn.set(to.id, { project: to.id, name: to.name, suites: [...(runIn.get(to.id)?.suites ?? []), suite] });
    return {
      runIn: [...runIn.values(), ...(here.length || units ? [{ project: project.id, name: project.name, suites: here, ...(units ? { unit: /** @type {const} */ (true) } : {}) }] : [])],
      foreign: foreign.map(({ suite, place }) => ({ suite, place })),
    };
  }
  if (needsOwn && own === undefined) return { error: fill(PLAYTESTS_SCRIPTED_PLACE_WHICH_TEXT, { project: project.name, places: project.placeIds.join(', ') || 'no place' }) };
  const groups = [...by].map(([place, names]) => ({ place, suites: names, units: units && place === own }));
  return { groups: groups.sort((a, b) => Number(b.place === own) - Number(a.place === own)), leftOut, bad };
}

const under = (/** @type {string[]} */ at, /** @type {string[]} */ top) => top.every((name, i) => at[i] === name);

/**
 * What a copy that plays as `place` has set: the place first, since the row in play follows it, then the run's overrides.
 * Overrides in a module below the game's settings are set through those settings, by the same names.
 * @param {{game: GameFile, settingsPath: string[], place: Place, overrides: ModulePlan|null}} o  settingsPath: the game's settings, names from game
 * @returns {SettingsPlan|{error: string}}
 */
export function planSettings({ game, settingsPath, place, overrides }) {
  const inside = overrides !== null && under(overrides.path, settingsPath);
  const below = inside ? /** @type {ModulePlan} */ (overrides).path.slice(settingsPath.length) : [];
  const mine = inside ? /** @type {ModulePlan} */ (overrides).overrides.map((o) => ({ key: [...below, o.key].join('.'), path: [...below, ...o.path], value: o.value })) : [];
  const refused = refusedOverride(game, mine);
  if (refused) return { error: refused };
  const byHand = mine.find((o) => o.key === game.set.key);
  if (byHand && byHand.value !== place) return { error: fill(PLAYTESTS_SCRIPTED_PLACE_BY_HAND_TEXT, { key: byHand.key, value: JSON.stringify(byHand.value), place: placeText(place) }) };
  const set = [...(place === null ? [] : [{ ...game.set, value: place }]), ...mine.filter((o) => o !== byHand)];
  return {
    modules: [...(set.length ? [{ module: game.settings, path: settingsPath, overrides: set }] : []), ...(overrides && !inside ? [overrides] : [])],
    place: { module: game.settings, path: settingsPath, set: game.set, name: game.name, place },
  };
}

/**
 * What to read back on one side of a copy, by module: every key that was set, and the row's name. A key another one set
 * after it reaches into is not compared (it holds that one's value too).
 * @param {SettingsPlan} plan @param {'Edit'|'Server'|'Client'} side @param {string|null} row the row's name, once known
 * @returns {{path: string[], keys: {Key: string, Path: string[], Value?: *}[]}[]}
 */
export function readBack(plan, side, row) {
  // A client never gets what is in the server's own services.
  const sees = (/** @type {string[]} */ at) => side !== 'Client' || !['ServerScriptService', 'ServerStorage'].includes(at[0]);
  const reads = plan.modules.map((m) => ({
    path: m.path,
    keys: m.overrides.filter((o, i) => !m.overrides.slice(i + 1).some((later) => later.path.length > o.path.length && under(later.path, o.path))).map((o) => ({ Key: o.key, Path: o.path, Value: o.value })),
  }));
  const { place } = plan;
  if (place) {
    const at = reads.find((r) => r.path === place.path) ?? { path: place.path, keys: [] };
    if (!reads.includes(at)) reads.push(at);
    // Overrides may rename the row: then their own value is what is compared.
    const renamed = plan.modules.some((m) => m.path === place.path && m.overrides.some((o) => under(place.name.path, o.path)));
    at.keys.push({ Key: place.name.key, Path: place.name.path, ...(row !== null && !renamed ? { Value: row } : {}) });
  }
  return reads.filter((r) => sees(r.path));
}
