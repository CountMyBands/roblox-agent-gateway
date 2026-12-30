// @ts-check
// run_playtest's staged_dir: a folder with work that is not in the project folder yet, code and models, which the run
// tests on top of the newest base branch in its own copies. Nothing in it is written to, and nothing of it reaches the
// project folder or a Studio someone works in.
//
// The folder holds a list (PLAYTESTS_SCRIPTED_STAGED_LIST) and whatever else its owner keeps there:
//
//   {
//     "code": "src",                      the folder in it whose files lie by their path in the repo
//     "gone": ["src/Client/Old.luau"],    repo files the work removes
//     "models": [{ "file": "models/Shop.rbxm", "parent": "ReplicatedStorage.Assets", "roots": ["Shop"], "instances": 81, "replace": true }]
//   }
//
//   readStaged  reads the list, the code's paths and the models, and holds each model against its line (modelFile.js), so
//               a mistake answers before any copy opens. Its hash covers all of it; sources.js reads it again once the
//               code is frozen, and a folder that changed meanwhile ends the run.
//   the code    goes on top of the base branch (gitSources.js) and is frozen and checked like the rest.
//   the models  are kept with the frozen code, and put into each copy in the list's order (index.js, luau/models-*.luau),
//               where their parent, names and count are checked again before they go in.
import fs from 'node:fs';
import path from 'node:path';
import {
  PLAYTESTS_SCRIPTED_STAGED_LIST, PLAYTESTS_SCRIPTED_STAGED_NO_LIST_TEXT, PLAYTESTS_SCRIPTED_STAGED_LIST_WRONG_TEXT, PLAYTESTS_SCRIPTED_STAGED_MODEL_WRONG_TEXT,
  PLAYTESTS_SCRIPTED_STAGED_OUTSIDE_TEXT,
} from '../../constants/playtests.js';
import { parseJsonc } from '../../core/jsonc.js';
import { errorText, fill } from '../../core/text.js';
import { each, isIn, sha256, sourceError } from './layers.js';
import { readModel } from './modelFile.js';
import { namesText } from './scriptList.js';

/**
 * @typedef {object} StagedModel
 * @property {string} file       its path in the staged folder
 * @property {string} parent     where it goes, names from game
 * @property {string[]} roots    its top instances' names
 * @property {number} instances  all of its instances, the top ones included
 * @property {boolean} replace   a child of the same name there is taken out first
 * @property {string} hash
 *
 * @typedef {object} Staged
 * @property {string} folder
 * @property {string} hash       everything the run takes from it: the code's paths and content, what goes, each model and its line
 * @property {Map<string, string>} files  the code: its path in the repo, and where it really is
 * @property {string[]} gone     repo files the work removes
 * @property {(StagedModel & {bytes: Buffer})[]} models
 */

const FIELDS = ['code', 'gone', 'models', 'about'];
const MODEL_FIELDS = ['file', 'parent', 'roots', 'instances', 'replace', 'about'];
const slashed = (/** @type {string} */ p) => p.replaceAll('\\', '/');
const yours = (/** @type {string} */ text) => sourceError(text, 'yours');
const wrong = (/** @type {string} */ what) => yours(fill(PLAYTESTS_SCRIPTED_STAGED_LIST_WRONG_TEXT, { list: PLAYTESTS_SCRIPTED_STAGED_LIST, what }));

/** A path that stays below where it starts, with forward slashes; null when it does not. @param {string} given */
function below(given) {
  const p = path.posix.normalize(slashed(given.trim())).replace(/\/$/, '');
  return !p || p === '.' || path.isAbsolute(p) || path.win32.isAbsolute(p) || p.split('/').some((part) => part === '..' || part.toLowerCase() === '.git') ? null : p;
}

/**
 * The list, checked for what it says. "about" is for people.
 * @param {string} text
 * @returns {{code: string|null, gone: string[], models: Omit<StagedModel, 'hash'>[]}}
 */
export function parseStagedList(text) {
  let list;
  try { list = parseJsonc(text); } catch (e) { throw wrong(`it is not valid JSON (${errorText(e)})`); }
  if (!list || typeof list !== 'object' || Array.isArray(list)) throw wrong('it holds no {"code", "gone", "models"}');
  const unknown = Object.keys(list).filter((k) => !FIELDS.includes(k));
  if (unknown.length) throw wrong(`it has ${namesText(unknown)}, which means nothing here`);
  /** @param {unknown} given @param {string} what @returns {string} */
  const inside = (given, what) => {
    if (typeof given !== 'string' || !given.trim()) throw wrong(`${what} is not a path`);
    const p = below(given);
    if (!p) throw yours(fill(PLAYTESTS_SCRIPTED_STAGED_OUTSIDE_TEXT, { path: given }));
    return p;
  };
  const code = list.code == null ? null : inside(list.code, '"code"');
  if (list.gone != null && !Array.isArray(list.gone)) throw wrong('"gone" is not a list of repo paths');
  const gone = (list.gone ?? []).map((/** @type {unknown} */ g) => inside(g, 'an entry of "gone"'));
  if (list.models != null && !Array.isArray(list.models)) throw wrong('"models" is not a list');
  const models = (list.models ?? []).map((/** @type {*} */ m, /** @type {number} */ i) => {
    if (!m || typeof m !== 'object' || Array.isArray(m)) throw wrong(`model ${i + 1} is not {"file", "parent", "roots", "instances"}`);
    const file = inside(m.file, `model ${i + 1}'s "file"`);
    const odd = Object.keys(m).filter((k) => !MODEL_FIELDS.includes(k));
    if (odd.length) throw wrong(`${file} has ${namesText(odd)}, which means nothing here`);
    const parent = typeof m.parent === 'string' ? m.parent.trim().replace(/^game\./, '') : '';
    if (!parent || parent === 'game' || parent.split('.').some((/** @type {string} */ part) => !part)) throw wrong(`${file} has no "parent", such as "ReplicatedStorage.Assets"`);
    const roots = [m.roots].flat();
    if (!roots.length || roots.some((r) => typeof r !== 'string' || !r)) throw wrong(`${file} has no "roots", the names of its top instances`);
    if (new Set(roots).size !== roots.length) throw wrong(`${file} names the same root twice`);
    if (!Number.isInteger(m.instances) || m.instances < roots.length) throw wrong(`${file} has no "instances", how many it holds with its roots`);
    if (m.replace != null && typeof m.replace !== 'boolean') throw wrong(`${file}'s "replace" is not true or false`);
    return { file, parent, roots, instances: m.instances, replace: m.replace === true };
  });
  if (code === null && !gone.length && !models.length) throw wrong('it names no code and no models');
  return { code, gone, models };
}

/** Every file below a folder, by its path in it; one that really is elsewhere (a link) ends the run. @param {string} dir @param {string} top the staged folder's real path @returns {Promise<Map<string, string>>} */
async function filesIn(dir, top) {
  /** @type {Map<string, string>} */
  const out = new Map();
  /** @param {string} at @param {string} rel */
  const walk = async (at, rel) => {
    for (const e of await fs.promises.readdir(at, { withFileTypes: true })) {
      const own = rel ? `${rel}/${e.name}` : e.name;
      const real = await fs.promises.realpath(path.join(at, e.name));
      if (e.name.toLowerCase() === '.git' || !isIn(top, real)) throw yours(fill(PLAYTESTS_SCRIPTED_STAGED_OUTSIDE_TEXT, { path: own }));
      // A link inside the folder could lead round in a circle.
      if (e.isSymbolicLink()) throw yours(fill(PLAYTESTS_SCRIPTED_STAGED_OUTSIDE_TEXT, { path: `${own} (a link)` }));
      if (e.isDirectory()) await walk(real, own);
      else out.set(own, real);
    }
  };
  await walk(dir, '');
  return new Map([...out].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** What a model file holds, against its line. @param {Omit<StagedModel, 'hash'>} line @param {Buffer} bytes */
function against(line, bytes) {
  let model;
  try { model = readModel(bytes); } catch (e) { throw yours(fill(PLAYTESTS_SCRIPTED_STAGED_MODEL_WRONG_TEXT, { file: line.file, what: `it could not be read: ${errorText(e)}` })); }
  const said = [...line.roots].sort();
  const has = [...model.roots].sort();
  const what = [
    ...(said.join('\n') === has.join('\n') ? [] : [`its top instances are ${namesText(model.roots) || 'none'}, not ${namesText(line.roots)} as the list says`]),
    ...(model.instances === line.instances ? [] : [`it holds ${model.instances} instances, not ${line.instances} as the list says`]),
    ...(model.scripts.length ? [`it holds ${model.scripts.length === 1 ? 'a script' : `${model.scripts.length} scripts`} (${namesText(model.scripts)}); code comes as files only`] : []),
  ];
  if (what.length) throw yours(fill(PLAYTESTS_SCRIPTED_STAGED_MODEL_WRONG_TEXT, { file: line.file, what: what.join('; ') }));
}

/**
 * Reads a staged folder. Throws (the caller's to fix) when its list, a path or a model is not right.
 * @param {string} dir @param {(file: string) => {error: string}|{bytes?: Buffer}} readFile  reads a model file as insert_instance would (its folders, its size)
 * @returns {Promise<Staged>}
 */
export async function readStaged(dir, readFile) {
  const text = await fs.promises.readFile(path.join(dir, PLAYTESTS_SCRIPTED_STAGED_LIST), 'utf8').catch(() => null);
  if (text === null) throw yours(fill(PLAYTESTS_SCRIPTED_STAGED_NO_LIST_TEXT, { folder: dir, list: PLAYTESTS_SCRIPTED_STAGED_LIST }));
  const { code, gone, models: lines } = parseStagedList(text);
  const top = await fs.promises.realpath(dir);
  /** A path of the list, where it really is. @param {string} rel */
  const real = async (rel) => {
    const at = await fs.promises.realpath(path.join(dir, rel)).catch(() => null);
    if (at === null) throw wrong(`${rel} is not there`);
    if (!isIn(top, at)) throw yours(fill(PLAYTESTS_SCRIPTED_STAGED_OUTSIDE_TEXT, { path: rel }));
    return at;
  };
  let files = new Map();
  if (code !== null) {
    const at = await real(code);
    if (!(await fs.promises.stat(at)).isDirectory()) throw wrong(`"code" names ${code}, which is a file`);
    files = await filesIn(at, top);
  }
  const both = gone.filter((g) => files.has(g));
  if (both.length) throw wrong(`${namesText(both)} is in the code and in "gone"`);
  /** @type {Staged['models']} */
  const models = [];
  for (const line of lines) {
    const read = readFile(await real(line.file));
    if ('error' in read) throw yours(fill(PLAYTESTS_SCRIPTED_STAGED_MODEL_WRONG_TEXT, { file: line.file, what: read.error }));
    const bytes = /** @type {Buffer} */ (read.bytes);
    against(line, bytes);
    models.push({ ...line, hash: sha256(bytes), bytes });
  }
  /** @type {Map<string, string>} */
  const hashes = new Map();
  await each([...files], async ([rel, at]) => { hashes.set(rel, sha256(await fs.promises.readFile(at))); });
  const hash = sha256(JSON.stringify([[...files.keys()].map((rel) => [rel, hashes.get(rel)]), [...gone].sort(), models.map(({ bytes: _b, ...m }) => m)]));
  return { folder: dir, hash, files, gone, models };
}
