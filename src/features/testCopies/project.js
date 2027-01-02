// @ts-check
// Reading a Rojo project file for the one thing test copies need from it:
// the place it serves (servePlaceIds), when it names exactly one.
// v2: lib/test-copies.js:56-75 (parseProjectJson), 228-235 (projectPlaceId).
import fs from 'node:fs';
import path from 'node:path';
import { TEST_COPIES_PLACE_ID_FROM_PROJECT, TEST_COPIES_REFERENCE_PLAIN_WORDS } from '../../constants/testCopies.js';

/** .project.json(c) allows comments and trailing commas; strings keep theirs. @param {string} text */
export function parseProjectJson(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      const start = i;
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++;
      out += text.slice(start, i + 1);
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i < 0) break;
      i++;
    } else out += ch;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/**
 * A project as the Rojo feature gives it. host: the machine its files are on, null for the hub. projectPath is a path on
 * that machine: the hub reads it only when host is null (another file, or none, may be at the same path here).
 * @typedef {{projectPath?: string, host?: string|null, placeIds?: number[]|null}} ProjectFiles
 */

/** The project's one servePlaceIds entry, or null. @param {ProjectFiles} project @returns {number|null} */
export function projectPlaceId(project) {
  if (!TEST_COPIES_PLACE_ID_FROM_PROJECT) return null;
  const ids = servedPlaceIds(project);
  return ids.length === 1 ? ids[0] : null;
}

/** The folder of the project's files on the hub's disk, or null when they are on another machine. @param {ProjectFiles} project @returns {string|null} */
export const hubFolder = (project) => (project.projectPath && !project.host ? path.dirname(project.projectPath) : null);

/**
 * Whose disk the code came from, for an answer: said when that is not plainly the hub's, so for a project or an agent on another
 * PC. An agent there may have a checkout of its own, and a project's name can be the hub's.
 * @param {string|null|undefined} on     the paired PC the code is on, none: the hub
 * @param {string|null|undefined} caller the paired PC the agent runs on, none: the hub
 * @param {string|null|undefined} hub @param {string} [folder]  the project folder or worktree there
 * @returns {{code_on?: string, code_folder?: string}}
 */
export const codeOn = (on, caller, hub, folder) => (on || caller ? { code_on: on || hub || 'the hub', code_folder: folder } : {});

/** A project file's own folder, on whichever PC it is; none when the file is not known. @param {string|undefined} file */
export const folderOfProject = (file) => (file ? (/^(?:[a-z]:|[\\/]{2})/i.test(file) ? path.win32 : path.posix).dirname(file) : undefined);
/** A project file's own name, on whichever PC it is. @param {string} file */
export const fileNameOf = (file) => file.slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1);

/**
 * Every place the project serves (servePlaceIds): the Rojo feature's list when it gave one, else its project file's.
 * Empty when it names none or can't be read. @param {ProjectFiles} project @returns {number[]}
 */
export function servedPlaceIds(project) {
  const valid = (/** @type {*[]} */ ids) => ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0);
  if (Array.isArray(project.placeIds)) return valid(project.placeIds);
  if (!project.projectPath || project.host) return [];
  try {
    const ids = parseProjectJson(fs.readFileSync(project.projectPath, 'utf8')).servePlaceIds;
    return Array.isArray(ids) ? valid(ids) : [];
  } catch {
    return [];
  }
}

/** Letters and digits only, lowercased, for comparing names. @param {*} text */
const squash = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9]/g, ''); // not-a-rule: a regex digit class

/**
 * What a place file's name says it is, when that isn't this project: another place id ("{placeId}.rbxl",
 * "placeId 123", "place_123") or another project's name. Null when the name fits or says nothing.
 * @param {{id?: string, name: string}} project @param {string} file @param {number[]} served
 * @param {{id?: string, name: string}[]} others every known project
 * @returns {{placeId: number, other?: undefined}|{other: string, placeId?: undefined}|null}
 */
export function placeFileMismatch(project, file, served, others) {
  const placeId = placeIdOfFile(file);
  if (placeId && served.length) return served.includes(placeId) ? null : { placeId };
  const flat = squash(placeFileName(file));
  const own = squash(project.name);
  const minLength = 4; // not-a-rule: shorter names match by accident
  let best = '';
  for (const p of others) {
    const name = squash(p.name);
    if (name.length >= minLength && name.length > best.length && flat.includes(name)) best = name;
  }
  if (!best || best === own) return null;
  // Naming this project too is allowed, unless only as part of the other's name ("Hollow Game 2" for Hollow Game).
  if (own && flat.includes(own) && !best.includes(own)) return null;
  const other = others.find((p) => squash(p.name) === best);
  return other ? { other: other.name } : null;
}

/** The place id a file's name says it is of ("{placeId}.rbxl", "placeId 123", "place_123"), or null. @param {string} file @returns {number|null} */
export function placeIdOfFile(file) {
  const base = placeFileName(file);
  const named = /^\s*([0-9]+)\s*$/.exec(base) ?? /place[\s_-]*(?:id)?[\s_:=-]*([0-9]+)/i.exec(base); // not-a-rule: a regex digit class
  const id = named ? Number(named[1]) : 0;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * The place on the user's list (playtests.placesAgentsCantPlaytest) that a copy would be of, or null: the place asked
 * for, the one the place file names, or any place of a project that serves only listed ones, whatever file it is given.
 * @param {ProjectFiles} project @param {{place_id?: *, place_file?: *}} args @param {*} listed  the setting's value @returns {number|null}
 */
export function bannedPlace(project, args, listed) {
  const banned = new Set((Array.isArray(listed) ? listed : []).map(String));
  if (!banned.size) return null;
  const served = servedPlaceIds(project);
  const asked = args.place_file ? placeIdOfFile(String(args.place_file)) : args.place_id != null ? Number(args.place_id) : null;
  if (asked && banned.has(String(asked))) return asked;
  return served.length && served.every((id) => banned.has(String(id))) ? served[0] : null;
}

/** A place file's name without its folder or extension ("Pt 2 Build the Pyramid"). @param {string} file */
export const placeFileName = (file) => String(file).split(/[\\/]/).pop()?.replace(/\.rbxlx?$/i, '').trim() ?? '';

/**
 * Whether a place file is one of the project's own places (TEST_COPIES_REFERENCE_COPIES). It is when it lies in the
 * project's folder, when its name says the project (or a word of it: "Hollow.rbxl" for Hollow Game) or a place it serves,
 * and when its name says nothing (only TEST_COPIES_REFERENCE_PLAIN_WORDS and numbers: "Saved 20261205.rbxl", the
 * place an agent saved when a download failed). A name that says something else ("Pt 2 Build the Pyramid") is a reference place.
 * @param {{name: string, projectPath?: string, host?: string|null}} project @param {string} file (on the hub) @param {number[]} served
 */
export function isOwnPlaceFile(project, file, served) {
  const folder = hubFolder(project);
  if (folder) {
    const rel = path.relative(folder, file);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return true;
  }
  const base = placeFileName(file);
  const minLength = 4; // not-a-rule: shorter names match by accident
  const own = squash(project.name);
  const flat = squash(base);
  if (own.length >= minLength && flat.includes(own)) return true;
  const ids = base.match(/[0-9]+/g) ?? []; // not-a-rule: a regex digit class
  if (ids.some((id) => served.includes(Number(id)))) return true;
  const plain = (/** @type {string} */ w) => w.length < 3 || TEST_COPIES_REFERENCE_PLAIN_WORDS.includes(w); // not-a-rule: one- or two-letter words say nothing
  const ownWords = String(project.name).toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= minLength && !plain(w));
  const words = base.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  return words.some((w) => ownWords.includes(w)) || words.every(plain);
}
