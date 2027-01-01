// @ts-check
// The place file on disk a run's copies are made from, instead of the project's published place: run_playtest's
// place_file, or the one the project itself names beside its project file (core.project.json: core.place-file.json):
//
//   { "file": "../places/core.rbxl" }
//
// The path is relative to the project's folder, or a full one. The run copies the file once as it freezes its code
// (sources.js), so every copy of the run is of the same bytes, whatever is saved over it meanwhile. Its copies get the
// run's code as those of a published place do. Nothing reads what is in the file: Studio opens it.
//
// placeFileFor is the one place that says which file it is and that it is there. A path an agent gives means its own PC
// (docs/EVERY-PC.md): one from another PC than the hub is refused until its app is asked for it here.
import fs from 'node:fs';
import path from 'node:path';
import {
  PLAYTESTS_SCRIPTED_PLACE_FILE_GONE_TEXT, PLAYTESTS_SCRIPTED_PLACE_FILE_INVALID_TEXT, PLAYTESTS_SCRIPTED_PLACE_FILE_KIND_TEXT,
  PLAYTESTS_SCRIPTED_PLACE_FILE_OTHER_PC_TEXT, PLAYTESTS_SCRIPTED_PLACE_FILE_SUFFIX,
} from '../../constants/playtests.js';
import { TEST_COPIES_PLACE_FILE_MATCHES_PROJECT, TEST_COPIES_PLACE_FILE_MATCHES_PROJECT_TEXT } from '../../constants/testCopies.js';
import { parseJsonc } from '../../core/jsonc.js';
import { errorText, fill } from '../../core/text.js';
import { isPlaceFile } from '../../machines/placeHost.js';
import { placeFileMismatch, servedPlaceIds } from '../testCopies/project.js';

/** Where a project names its place file. @param {string} projectFile */
export const placeFileNoteOf = (projectFile) => projectFile.replace(/(\.project)?\.jsonc?$/i, '') + PLAYTESTS_SCRIPTED_PLACE_FILE_SUFFIX;

/**
 * The place file a project names beside its project file, not looked for yet; null: it names none.
 * @param {{projectPath: string}} project @param {import('./harness.js').Files} files @returns {{file: string}|{error: string}|null}
 */
export function placeFileNamed(project, files) {
  const note = placeFileNoteOf(project.projectPath);
  const text = files.readFile(note);
  if (text === null) return null;
  const wrong = (/** @type {string} */ why) => ({ error: fill(PLAYTESTS_SCRIPTED_PLACE_FILE_INVALID_TEXT, { file: path.basename(note), why }) });
  let named;
  try { named = parseJsonc(text)?.file; } catch (e) { return wrong(`is not valid JSON: ${errorText(e)}`); }
  if (typeof named !== 'string' || !named.trim()) return wrong('needs "file", the path of a .rbxl or .rbxlx file');
  return { file: path.resolve(path.dirname(project.projectPath), named.trim()) };
}

/**
 * The place file a run of this project is made from, null when it is the published place.
 * @param {{project: {id?: string, name: string, projectPath: string, host?: string|null}, asked?: *, device?: string|null,
 *   files: import('./harness.js').Files, others?: {id?: string, name: string}[]}} o
 *   asked: run_playtest's place_file; device: the paired PC its agent is on, null on the hub; others: every known project
 * @returns {{file: string}|{error: string}|null}
 */
export function placeFileFor({ project, asked = null, device = null, files, others = [] }) {
  let file = asked == null ? '' : String(asked).trim();
  if (asked != null) {
    if (device) return { error: fill(PLAYTESTS_SCRIPTED_PLACE_FILE_OTHER_PC_TEXT, { machine: device, file }) };
    if (!path.isAbsolute(file)) return { error: 'place_file is the full path of a .rbxl or .rbxlx file on the hub.' };
    file = path.resolve(file);
  } else {
    const named = placeFileNamed(project, files);
    if (!named || 'error' in named) return named;
    file = named.file;
  }
  if (!isPlaceFile(file)) return { error: fill(PLAYTESTS_SCRIPTED_PLACE_FILE_KIND_TEXT, { file }) };
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return { error: fill(PLAYTESTS_SCRIPTED_PLACE_FILE_GONE_TEXT, { file }) };
  // A file named for another game is not this project's, unless the project says so itself.
  const wrong = asked != null && TEST_COPIES_PLACE_FILE_MATCHES_PROJECT ? placeFileMismatch(project, file, servedPlaceIds(project), others) : null;
  if (wrong) return { error: fill(TEST_COPIES_PLACE_FILE_MATCHES_PROJECT_TEXT, { file: path.basename(file), other: wrong.placeId ? `place ${wrong.placeId}` : String(wrong.other), project: project.name }) };
  return { file };
}
