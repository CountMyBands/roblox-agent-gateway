// @ts-check
// insert_instance's file check: a plain absolute path to a .rbxm/.rbxmx file
// that really starts with <roblox, inside a folder the
// transfer.insert.allowedFolders rule lists (resolved through links), and no
// bigger than TRANSFER_INSERT_MAX_MB. A place file that is only looked into (place: true) is checked the same way but
// not read here: src/places streams it, whatever its size. Each refusal is a Decision naming its
// rule or constant; a file that is simply missing or unreadable is a plain error.
// A file on the PC of an agent on a paired machine (from) is checked the same way by what its app says of it; its bytes
// come after, and checkModelBytes looks at them.
// v2: server.js insertInstanceLimits(), readInsertFile().
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RuleRefusal } from '../../rules/decision.js';
import { errorText } from '../../machines/backend.js';
import {
  TRANSFER_INSERT_EXAMPLE_PATH, TRANSFER_INSERT_EXTENSIONS, TRANSFER_INSERT_HEAD_BYTES, TRANSFER_INSERT_MAGIC, TRANSFER_INSERT_MAX_MB,
  TRANSFER_INSERT_STRICT_PATHS, TRANSFER_PLACE_EXTENSIONS,
} from '../../constants/transfer.js';

const BYTES_PER_MB = 1024 * 1024; // not-a-rule: unit conversion

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 */

/** '~' or '~/x' to the home folder. @param {string} p @param {string} [home] */
export function expandHome(p, home = os.homedir()) {
  const s = String(p ?? '').trim();
  if (s === '~') return home;
  if (s.startsWith('~/') || s.startsWith('~\\')) return path.join(home, s.slice(2));
  return s;
}

/** Whether `child` is strictly inside `base` (both real paths). @param {string} base @param {string} child */
export function isInside(base, child) {
  const fold = (/** @type {string} */ v) => (process.platform === 'win32' ? v.toLowerCase() : v);
  const relative = path.relative(fold(base), fold(child));
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** The largest model file insert_instance loads, in bytes. */
export const insertMaxBytes = () => TRANSFER_INSERT_MAX_MB * BYTES_PER_MB;

/** The folders the rule allows, '~' expanded. @param {Registry} rules */
export const insertFolders = (rules) => /** @type {string[]} */ (rules.get('transfer.insert.allowedFolders')).map((f) => expandHome(f));

/**
 * Checks a model file path and reads it.
 * @param {*} rawPath
 * @param {{rules: Registry, activity: Activity, read?: boolean, studio?: string, place?: boolean, tool?: string, from?: import('../../core/callerFiles.js').Stat|null}} o
 *   from: what its app said of a file on the caller's PC (the hub reads nothing then)
 * @returns {{error: string} | {file: string, size: number, bytes?: Buffer}}
 */
export function readInsertFile(rawPath, { rules, activity, read = true, studio, place = false, tool = 'insert_instance', from = null }) {
  const given = String(rawPath ?? '').trim();
  if (!given) return { error: `${tool} requires file_path: the absolute path of a ${place ? '.rbxl or .rbxm' : '.rbxm or .rbxmx'} file.` };
  const machine = studio?.includes(':') ? studio.slice(0, studio.indexOf(':')) : undefined;
  /** @param {import('../../rules/decision.js').DecisionInit} init @returns {never} */
  const refuse = (init) => { throw new RuleRefusal(activity.decide({ ...init, studio, machine })); };

  if (TRANSFER_INSERT_STRICT_PATHS && !from && (!path.isAbsolute(given) || given.split(/[\\/]+/).includes('..'))) {
    refuse({ constant: 'transfer.TRANSFER_INSERT_STRICT_PATHS', action: 'refuse', summary: `Refused ${tool}: '${given}' is not a plain absolute path`, detail: { path: given, example: TRANSFER_INSERT_EXAMPLE_PATH } });
  }
  const ext = path.extname(given).toLowerCase();
  const problem = `has ${ext ? `the extension '${ext}'` : 'no extension'}`;
  if (place ? !TRANSFER_PLACE_EXTENSIONS.includes(ext) : !TRANSFER_INSERT_EXTENSIONS.includes(ext)) {
    refuse({ constant: place ? 'transfer.TRANSFER_PLACE_EXTENSIONS' : 'transfer.TRANSFER_INSERT_MODEL_FILES_ONLY', action: 'refuse', summary: `Refused ${tool}: '${given}' is not a ${place ? 'binary place or model' : 'model'} file`, detail: { path: given, problem } });
  }
  let real = from?.path ?? '';
  if (!from) try { real = fs.realpathSync.native(given); } catch { return { error: `No file at '${given}' on the hub.` }; }
  const folders = from ? /** @type {string[]} */ (rules.get('transfer.insert.allowedFolders')) : insertFolders(rules);
  const inside = from ? from.inside === true : folders.some((folder) => {
    let base;
    try { base = fs.realpathSync.native(folder); } catch { return false; }
    return isInside(base, real);
  });
  if (!inside) {
    refuse({ rule: 'transfer.insert.allowedFolders', action: 'refuse', summary: `Refused ${tool}: '${given}' is outside the allowed folders`, detail: { path: given, folders: folders.join(', ') || '(none)' } });
  }
  let stat;
  try { stat = from ? { size: from.size, isFile: () => from.kind === 'file' } : fs.statSync(real); } catch { return { error: `No file at '${given}' on the hub.` }; }
  if (!stat.isFile()) return { error: `'${given}' is not a file.` };
  if (stat.size === 0) return { error: `'${given}' is empty.` };
  if (place) return { file: real, size: stat.size };
  const maxBytes = insertMaxBytes();
  if (stat.size > maxBytes) {
    refuse({ constant: 'transfer.TRANSFER_INSERT_MAX_MB', action: 'refuse', summary: `Refused insert_instance: '${given}' is ${stat.size} bytes`, detail: { path: given, bytes: stat.size, maxBytes } });
  }
  if (!read || from) return { file: real, size: stat.size };
  let bytes;
  try { bytes = fs.readFileSync(real); } catch (e) { return { error: `Could not read '${given}': ${errorText(e)}` }; }
  checkModelBytes(bytes, given, refuse);
  return { file: real, size: stat.size, bytes };
}

/**
 * Refuses a file that does not start as a Roblox model file does.
 * @param {Buffer} bytes @param {string} given @param {(init: import('../../rules/decision.js').DecisionInit) => never} refuse
 */
export function checkModelBytes(bytes, given, refuse) {
  const head = bytes.subarray(0, TRANSFER_INSERT_HEAD_BYTES).toString('latin1').replace(/^﻿|^\xEF\xBB\xBF/, '').trimStart();
  if (!head.startsWith(TRANSFER_INSERT_MAGIC)) {
    refuse({ constant: 'transfer.TRANSFER_INSERT_MODEL_FILES_ONLY', action: 'refuse', summary: `Refused insert_instance: '${given}' is not a Roblox model file`, detail: { path: given, problem: `doesn't start with ${TRANSFER_INSERT_MAGIC}` } });
  }
}
