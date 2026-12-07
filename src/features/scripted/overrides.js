// @ts-check
// run_playtest overrides (PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY): the run's {"Body.Machine": true, ...} checked,
// and overrides_module found in the copy's DataModel, from a repo path through the game's Rojo project tree or from a
// DataModel path as given. overridesLuau (harness.js) writes them into each copy of the run.
import path from 'node:path';
import { PLAYTESTS_SCRIPTED_OVERRIDES_MAX_KEYS } from '../../constants/playtests.js';
import { nodeFiles } from './harness.js';

/** @typedef {{key: string, path: string[], value: *}} Override */

/** Whether v is JSON a settings table can hold: scalars, arrays and objects, no null anywhere. @param {*} v @returns {boolean} */
function plainValue(v) {
  if (v === null || v === undefined) return false;
  if (typeof v === 'string' || typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.every(plainValue);
  if (typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) return Object.values(v).every(plainValue);
  return false;
}

/**
 * The run's overrides, checked: each key a dotted path of non-empty names, each value plain JSON without null.
 * @param {*} raw @param {*} module overrides_module @returns {{overrides: Override[]}|{error: string}|null} null: none asked
 */
export function parseOverrides(raw, module) {
  if (raw == null) return module == null ? null : { error: 'overrides_module was given without overrides.' };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { error: 'overrides must be an object of dotted keys to values, e.g. {"Body.Machine": true}.' };
  const keys = Object.keys(raw);
  if (!keys.length) return { error: 'overrides is empty: leave it out, or name at least one key.' };
  if (keys.length > PLAYTESTS_SCRIPTED_OVERRIDES_MAX_KEYS) return { error: `overrides sets ${keys.length} keys; at most ${PLAYTESTS_SCRIPTED_OVERRIDES_MAX_KEYS}.` };
  if (typeof module !== 'string' || !module.trim()) return { error: 'overrides needs overrides_module: the settings ModuleScript, as a repo path (src/Shared/Settings) or a DataModel path (ReplicatedStorage.Shared.Settings).' };
  /** @type {Override[]} */
  const overrides = [];
  for (const key of keys) {
    const parts = key.split('.');
    if (parts.some((p) => !p.trim())) return { error: `overrides key '${key}' is not a dotted path of names (e.g. Body.Machine).` };
    if (!plainValue(raw[key])) return { error: `overrides '${key}' must be a string, number, boolean, array or object (no null).` };
    overrides.push({ key, path: parts, value: raw[key] });
  }
  return { overrides };
}

const SCRIPT_FILE = /\.(server|client)?\.?(lua|luau)$/i;

/**
 * Where overrides_module is in the copy: names from game. A path with a slash or a .lua/.luau ending is a file or folder
 * in the game's repo, found through the project's Rojo tree ($path); anything else is a DataModel path
 * (ReplicatedStorage.Shared.Settings, game. optional).
 * @param {string} projectPath the game's .project.json @param {string} input @param {import('./harness.js').Files} [files]
 * @returns {{path: string[]}|{error: string}}
 */
export function resolveModule(projectPath, input, files = nodeFiles) {
  const given = input.trim();
  if (!/[\\/]/.test(given) && !SCRIPT_FILE.test(given)) {
    const names = given.replace(/^game\./, '').split('.');
    if (names.some((n) => !n.trim())) return { error: `overrides_module '${given}' is not a DataModel path (e.g. ReplicatedStorage.Shared.Settings).` };
    return { path: names };
  }
  const text = files.readFile(projectPath);
  /** @type {*} */
  let project = null;
  try { project = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!project?.tree) return { error: `overrides_module '${given}' is a repo path, but ${projectPath} has no Rojo tree to find it in.` };
  const root = path.dirname(projectPath);
  const want = path.resolve(root, given.replace(SCRIPT_FILE, ''));
  /** @type {{names: string[], dir: string}|null} */
  let best = null;
  /** @param {*} node @param {string[]} names */
  const walk = (node, names) => {
    if (!node || typeof node !== 'object') return;
    if (typeof node.$path === 'string') {
      const dir = path.resolve(root, node.$path.replace(SCRIPT_FILE, ''));
      const rel = path.relative(dir, want);
      const inside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
      if (inside && (!best || dir.length > best.dir.length)) best = { names, dir };
    }
    for (const [name, child] of Object.entries(node)) if (!name.startsWith('$')) walk(child, [...names, name]);
  };
  walk(project.tree, []);
  if (!best) return { error: `overrides_module '${given}' is under no $path in ${path.basename(projectPath)}'s Rojo tree.` };
  const { names, dir } = /** @type {{names: string[], dir: string}} */ (best);
  const rest = path.relative(dir, want).split(/[\\/]/).filter(Boolean);
  // A folder's init.lua is the folder itself.
  if (rest.length && /^init$/i.test(rest[rest.length - 1])) rest.pop();
  const full = [...names, ...rest];
  if (!full.length) return { error: `overrides_module '${given}' is the whole game, not a ModuleScript.` };
  return { path: full };
}
