// @ts-check
// A project's own list of the scripts that live only in its place: the ones saved in the place file, which no file on
// disk has. It lies beside the project file (default.project.json: default.place-scripts.json) and is part of the run's
// frozen code, so change and source_dir pick it like any other file:
//
//   { "scripts": [ { "path": "Workspace.Map.Door.Open", "class": "Script", "count": 2 } ] }
//
// path: names from game, a service by its class; count: how many are at that path (1 when left out). Anything else in an
// entry, such as a note, is the project's own. With a list, any other script only the place has stops the run: it may be
// old code. A project without one has them counted and named, and the answer says the list is missing.
import path from 'node:path';
import { PLAYTESTS_SCRIPTED_PLACE_SCRIPTS_INVALID_TEXT, PLAYTESTS_SCRIPTED_PLACE_SCRIPTS_SUFFIX } from '../../constants/playtests.js';
import { parseJsonc } from '../../core/jsonc.js';
import { errorText, fill } from '../../core/text.js';
import { sourceError } from './layers.js';

/**
 * @typedef {{count: number, scripts: Record<string, number>}} PlaceList  scripts: how many the project expects, by "<path>\t<class>"
 * @typedef {{file: string, list: PlaceList|null}} PlaceScripts  file: the list's name; list: null when the project has none
 */

/** Where a project's list is. @param {string} projectFile */
export const placeScriptsFileOf = (projectFile) => projectFile.replace(/(\.project)?\.jsonc?$/i, '') + PLAYTESTS_SCRIPTED_PLACE_SCRIPTS_SUFFIX;

/** Reads a list; a mistake in it is the caller's to fix. @param {string} text @param {string} file its name @returns {PlaceList} */
export function readPlaceScripts(text, file) {
  const wrong = (/** @type {string} */ why) => sourceError(fill(PLAYTESTS_SCRIPTED_PLACE_SCRIPTS_INVALID_TEXT, { file, why }), 'yours');
  let value;
  try { value = parseJsonc(text); } catch (e) { throw wrong(`is not valid JSON: ${errorText(e)}`); }
  if (!Array.isArray(value?.scripts)) throw wrong('needs "scripts", a list of { "path", "class" }');
  /** @type {Map<string, number>} */
  const scripts = new Map();
  let total = 0;
  for (const [i, entry] of value.scripts.entries()) {
    for (const key of ['path', 'class']) if (typeof entry?.[key] !== 'string' || !entry[key].trim()) throw wrong(`has an entry ${i + 1} without a "${key}"`);
    const { count = 1 } = entry;
    if (!Number.isInteger(count) || count < 1) throw wrong(`has an entry ${i + 1} whose "count" is not a whole number from 1 up`);
    const key = `${entry.path}\t${entry.class}`;
    scripts.set(key, (scripts.get(key) ?? 0) + count);
    total += count;
  }
  return { count: total, scripts: Object.fromEntries(scripts) };
}

/** Scripts as the list takes them, those at one path together. @param {string[]} lines "<path>\t<class>", the path as people read it */
export function placeScriptEntries(lines) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
  return [...counts].map(([line, count]) => { const [at, cls] = line.split('\t'); return { path: at, class: cls, ...(count > 1 ? { count } : {}) }; });
}
