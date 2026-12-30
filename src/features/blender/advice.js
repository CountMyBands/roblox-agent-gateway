// @ts-check
// What an agent hears about how it sent its Blender job, with how to do better: a script that only runs on the hub because
// it opens the hub's own full paths, and a machine it named that is busy while another has room. Advice only: nothing is
// refused or moved for it, and the job runs as it was sent.
import fs from 'node:fs';
import path from 'node:path';
import { fill } from '../../core/text.js';
import { BLENDER_ADVICE_BUSY_TEXT, BLENDER_ADVICE_PATHS_MAX, BLENDER_ADVICE_PATHS_TEXT } from '../../constants/blender.js';

/** A quoted full path in Python: a drive and a slash, or a slash and at least three names. */
const PATHS = /(["'])((?:[a-z]:[\\/]|\/(?=[^/'"\n]+\/[^/'"\n]+\/))[^"'\n]*)\1/gi;

/**
 * The hub's own full paths a script has: each is there, or its folder is (a file it writes). Up to BLENDER_ADVICE_PATHS_MAX.
 * @param {string} script @param {{exists?: (p: string) => boolean, at?: typeof path.win32}} [o] tests pass both
 * @returns {string[]}
 */
export function hubPathsIn(script, { exists = fs.existsSync, at = path } = {}) {
  /** @type {Set<string>} */
  const found = new Set();
  for (const [, , given] of script.matchAll(PATHS)) {
    if (found.size >= BLENDER_ADVICE_PATHS_MAX) break;
    // Windows' own form is never one that starts with a plain slash, and an f-string is a path up to its first part.
    if (at.sep === '\\' ? given.startsWith('/') : !given.startsWith('/')) continue;
    const plain = given.split('{')[0].replace(/\\\\/g, '\\');
    const folder = at.dirname(plain);
    if (exists(plain) || (folder !== at.parse(plain).root && exists(folder))) found.add(plain);
  }
  return [...found];
}

/**
 * @param {{script: string, asked: {id: string, why: string}|null, others: string[]}} o
 *   asked: the machine the agent named, when it is busy, and why; others: those that would take the job now
 * @returns {string[]}
 */
export function adviceFor({ script, asked, others }) {
  const paths = hubPathsIn(script);
  return [
    ...(paths.length ? [fill(BLENDER_ADVICE_PATHS_TEXT, { paths: paths.join(', ') })] : []),
    ...(asked && others.length ? [fill(BLENDER_ADVICE_BUSY_TEXT, { machine: asked.id, why: asked.why, others: others.join(', ') })] : []),
  ];
}
