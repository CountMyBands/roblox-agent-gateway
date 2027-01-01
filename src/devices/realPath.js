// @ts-check
// Where a path an agent writes really is on this PC's disk, for everything here that opens one (filesWorker.js, closedPlaces.js).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fill } from '../core/text.js';
import { DEVICES_FILES_NETWORK_TEXT } from '../constants/devices.js';

const WINDOWS = process.platform === 'win32';
const CONTROL = /\p{Cc}/u;

/** Upper and lower case are one on Windows and a Mac. @param {string} p */
export const fold = (p) => (WINDOWS || process.platform === 'darwin' ? p.toLowerCase() : p);
/** Whether `child` is `base` or under it (both real paths). @param {string} base @param {string} child */
export function within(base, child) {
  const rel = path.relative(fold(base), fold(child));
  return rel === '' || (!/^\.\.([\\/]|$)/.test(rel) && !path.isAbsolute(rel));
}

/** @param {string} given */
export const atHome = (given) => (given === '~' || /^~[\\/]/.test(given) ? path.join(os.homedir(), given.slice(1)) : given);

/** A path as an agent writes it, '~' expanded; throws when it is not a plain full path here. @param {string} given */
export function plain(given) {
  const s = atHome(given);
  if (/^[\\/]{2}/.test(s)) throw new Error(fill(DEVICES_FILES_NETWORK_TEXT, { path: given }));
  const full = WINDOWS ? /^[a-z]:[\\/]/i.test(s) : s.startsWith('/');
  // A colon past the drive names a hidden part of a file on Windows.
  if (!full || CONTROL.test(s) || s.split(/[\\/]+/).includes('..') || (WINDOWS && s.indexOf(':', 2) >= 0)) throw new Error(`'${given}' is not a full path on this PC without .. in it.`);
  return path.normalize(s);
}

/** Where a path really is, links followed; what does not exist yet is added to the folder that does. @param {string} p */
export function real(p) {
  const rest = [];
  for (let at = p; ;) {
    try { return path.join(fs.realpathSync.native(at), ...rest); } catch (e) {
      if (/** @type {*} */ (e).code !== 'ENOENT') throw e;
      // A link to something that is gone: where it leads can't be known.
      if (fs.lstatSync(at, { throwIfNoEntry: false })) throw new Error(`'${p}' goes through a link that leads nowhere.`);
      const up = path.dirname(at);
      if (up === at) throw e;
      rest.unshift(path.basename(at));
      at = up;
    }
  }
}

/** The real path of one that was written, never on another computer. @param {string} given */
export function realOf(given) {
  const at = real(plain(given));
  if (/^\\\\/.test(at)) throw new Error(fill(DEVICES_FILES_NETWORK_TEXT, { path: given }));
  return at;
}
