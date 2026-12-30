// @ts-check
// The files a Blender job (or one step in an open Blender) sends in: the agent's hub paths, checked and given their names
// in the job's one folder.
import fs from 'node:fs';
import path from 'node:path';
import { expandHome } from '../transfer/insert.js';
import { safeRelative } from '../../devices/blenderHost.js';
import { fill } from '../../core/text.js';
import {
  BLENDER_FILES_MAX_COUNT, BLENDER_FILES_MAX_COUNT_TEXT, BLENDER_FILES_MAX_MB, BLENDER_FILES_MAX_MB_TEXT, BLENDER_OUT_FOLDER, BLENDER_SCRIPT_NAME,
} from '../../constants/blender.js';

const MB = 1024 * 1024; // not-a-rule: bytes per MB

/** @typedef {{name: string, file?: string, bytes?: Buffer}} SentFile  name: its path in the job's folder; its hub file, or its bytes */

/**
 * What a job sends, from its tool's arguments. Throws with what is wrong (the agent's to fix).
 * @param {Record<string, *>} args @param {{script?: boolean}} [o] script: it must bring its own (run_blender), or has none
 * @returns {{files: SentFile[], script: string, blend: string|null}}
 */
export function filesOf(args, { script: needed = true } = {}) {
  /** @type {Map<string, SentFile>} by name without case, as Windows and macOS keep them */
  const files = new Map();
  let bytes = 0;
  /** @param {SentFile} f @param {number} size */
  const add = (f, size) => {
    const key = safeRelative(f.name).toLowerCase();
    if (files.has(key)) throw new Error(`two of the job's files are called ${f.name}: every file lands in one folder, so give one another name`);
    if (key === BLENDER_OUT_FOLDER || key.startsWith(`${BLENDER_OUT_FOLDER}/`)) throw new Error(`${f.name}: ${BLENDER_OUT_FOLDER} is the folder results come back from, so nothing is sent into it`);
    bytes += size;
    if (files.size >= BLENDER_FILES_MAX_COUNT) throw new Error(fill(BLENDER_FILES_MAX_COUNT_TEXT, { what: 'files', max: BLENDER_FILES_MAX_COUNT }));
    if (bytes > BLENDER_FILES_MAX_MB * MB) throw new Error(fill(BLENDER_FILES_MAX_MB_TEXT, { what: 'files', max: BLENDER_FILES_MAX_MB }));
    files.set(key, f);
    return f.name;
  };
  /** One hub path: a file, or a folder with everything in it. @param {*} given @param {boolean} [folders] @param {string} [under] @returns {string} */
  const addPath = (given, folders = false, under = '') => {
    const file = expandHome(String(given ?? ''));
    if (!path.isAbsolute(file)) throw new Error(`'${given}' is not a full path on the hub`);
    /** @type {fs.Stats} */
    let st;
    try { st = fs.statSync(file); } catch { throw new Error(`there is no '${file}' on the hub`); }
    const name = `${under}${path.basename(file)}`;
    if (st.isFile()) return add({ name, file }, st.size);
    if (!st.isDirectory() || !folders) throw new Error(`'${file}' is not a file`);
    for (const e of fs.readdirSync(file, { withFileTypes: true })) if (e.isFile() || e.isDirectory()) addPath(path.join(file, e.name), true, `${name}/`);
    return name;
  };
  const text = typeof args.script === 'string' && args.script.trim() ? args.script : null;
  if (needed && Boolean(text) === Boolean(args.script_file)) throw new Error('give the job one script: its text in script, or its path on the hub in script_file');
  const script = !needed ? '' : text ? add({ name: BLENDER_SCRIPT_NAME, bytes: Buffer.from(text, 'utf8') }, Buffer.byteLength(text)) : addPath(args.script_file);
  const blend = args.blend_file ? addPath(args.blend_file) : null;
  for (const f of Array.isArray(args.files) ? args.files : []) addPath(f, true);
  return { files: [...files.values()], script, blend };
}
