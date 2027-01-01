// @ts-check
// The disk work of files.* (filesHost.js), on a thread of its own and one step at a time: a read that waits for a person
// to click Allow on a Mac holds this thread only. Plain calls on purpose: the ones that don't block share four threads
// with everything else the app does, and a few waiting reads would stop it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parentPort } from 'node:worker_threads';
import { fill } from '../core/text.js';
import { DEVICES_FILES_NETWORK_TEXT, DEVICES_FILES_NOT_NAMED_TEXT, DEVICES_FILES_OWN_DATA_TEXT } from '../constants/devices.js';

const WINDOWS = process.platform === 'win32';
const HASH_BYTES = 1 << 20; // not-a-rule: read buffer
const DAY_MS = 24 * 60 * 60 * 1000;
const CONTROL = /\p{Cc}/u;

/** @param {string} p */
const fold = (p) => (WINDOWS || process.platform === 'darwin' ? p.toLowerCase() : p);
/** Whether `child` is `base` or under it (both real paths). @param {string} base @param {string} child */
function within(base, child) {
  const rel = path.relative(fold(base), fold(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** A path as an agent writes it, '~' expanded; throws when it is not a plain full path here. @param {string} given */
function plain(given) {
  const s = given === '~' || /^~[\\/]/.test(given) ? path.join(os.homedir(), given.slice(1)) : given;
  if (/^[\\/]{2}/.test(s)) throw new Error(fill(DEVICES_FILES_NETWORK_TEXT, { path: given }));
  const full = WINDOWS ? /^[a-z]:[\\/]/i.test(s) : s.startsWith('/');
  // A colon past the drive names a hidden part of a file on Windows.
  if (!full || CONTROL.test(s) || s.split(/[\\/]+/).includes('..') || (WINDOWS && s.indexOf(':', 2) >= 0)) throw new Error(`'${given}' is not a full path on this PC without .. in it.`);
  return path.normalize(s);
}

/** Where a path really is, links followed; what does not exist yet is added to the folder that does. @param {string} p */
function real(p) {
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

/** @typedef {{named: string[], dataDir: string, results: string}} Allowed */

/** The real path of one a request names, when the app may open it for that. @param {string} given @param {Allowed} a */
function allowed(given, { named, dataDir, results }) {
  const at = real(plain(given));
  if (/^\\\\/.test(at)) throw new Error(fill(DEVICES_FILES_NETWORK_TEXT, { path: given }));
  if (within(real(results), at)) return at;
  if (within(real(dataDir), at)) throw new Error(fill(DEVICES_FILES_OWN_DATA_TEXT, { path: given }));
  const ok = named.some((n) => { try { return within(real(plain(n)), at); } catch { return false; } });
  if (!ok) throw new Error(fill(DEVICES_FILES_NOT_NAMED_TEXT, { path: given }));
  return at;
}

/** @param {fs.Stats} s */
const facts = (s) => ({ kind: s.isFile() ? 'file' : s.isDirectory() ? 'folder' : 'other', size: s.size, modifiedAt: s.mtimeMs });

/** @type {Record<string, (p: *, a: Allowed) => *>} */
const WORK = {
  // within: folders a setting allows, '~' this PC's own home. Answered here: only this PC knows where its links lead.
  stat({ path: given, within: folders }, a) {
    const at = allowed(given, a);
    const s = fs.statSync(at, { throwIfNoEntry: false });
    const inside = folders?.some((/** @type {string} */ f) => { try { return within(real(plain(f)), at); } catch { return false; } });
    return { path: at, ...(s ? facts(s) : { kind: 'none' }), ...(folders ? { inside } : {}) };
  },
  // A first look into a folder, which on a Mac may wait for a person. Nothing of it is answered.
  touch({ path: given }) { fs.readdirSync(plain(given)); return {}; },
  list({ path: given, deep }, a) {
    const top = allowed(given, a);
    const own = real(a.dataDir);
    /** @type {{name: string, kind: string, size: number, modifiedAt: number}[]} */
    const entries = [];
    const walk = (/** @type {string} */ dir, /** @type {string} */ under) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const at = path.join(dir, e.name);
        // A link is not followed: it may lead out of the folder that was named.
        if (!(e.isFile() || e.isDirectory()) || (within(own, at) && !within(real(a.results), at))) continue;
        const s = fs.statSync(at, { throwIfNoEntry: false });
        if (!s) continue;
        entries.push({ name: under + e.name, ...facts(s) });
        if (deep && e.isDirectory()) walk(at, `${under}${e.name}/`);
      }
    };
    walk(top, '');
    return { path: top, entries };
  },
  // size and modifiedAt: as stat answered them. A file written meanwhile is an error, never half of two versions.
  read({ path: given, offset, length, size, modifiedAt }, a) {
    const at = allowed(given, a);
    const fd = fs.openSync(at, 'r');
    try {
      const s = fs.fstatSync(fd);
      if (!s.isFile()) throw new Error(`'${given}' is not a file.`);
      if (s.size !== size || s.mtimeMs !== modifiedAt) throw new Error(`'${given}' was changed while it was read. Try again.`);
      const buffer = Buffer.allocUnsafe(Math.max(0, Math.min(length, size - offset)));
      for (let done = 0; done < buffer.length;) {
        const n = fs.readSync(fd, buffer, done, buffer.length - done, offset + done);
        if (!n) throw new Error(`'${given}' was changed while it was read. Try again.`);
        done += n;
      }
      return { data: buffer.toString('base64') };
    } finally { fs.closeSync(fd); }
  },
  begin({ path: given, size, overwrite, folders, part }, a) {
    const at = allowed(given, a);
    const there = fs.statSync(at, { throwIfNoEntry: false });
    if (there && !there.isFile()) throw new Error(`'${given}' is not a file, so nothing can be saved there.`);
    if (there && !overwrite) throw new Error(`There is already a file at '${given}'.`);
    const dir = path.dirname(at);
    if (folders) fs.mkdirSync(dir, { recursive: true });
    const room = fs.statfsSync(dir);
    if (room.bavail * room.bsize < size) throw new Error(`There is not enough free space for '${given}' on that disk.`);
    const partFile = path.join(dir, `${path.basename(at)}.${part}.part`);
    fs.closeSync(fs.openSync(partFile, 'wx'));
    return { at, partFile };
  },
  put({ partFile, data }) { fs.appendFileSync(partFile, Buffer.from(data, 'base64')); return {}; },
  finish({ path: given, at, partFile, size, sha256, overwrite }, a) {
    if (allowed(given, a) !== at) throw new Error(`'${given}' leads somewhere else now, so nothing was saved.`);
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(partFile, 'r');
    let total = 0;
    try {
      const buffer = Buffer.allocUnsafe(HASH_BYTES);
      for (let n; (n = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0; total += n) hash.update(buffer.subarray(0, n));
    } finally { fs.closeSync(fd); }
    if (total !== size || hash.digest('hex') !== sha256) throw new Error(`'${given}' did not arrive whole, so nothing was saved.`);
    if (!overwrite && fs.existsSync(at)) throw new Error(`There is already a file at '${given}'.`);
    fs.renameSync(partFile, at);
    return { path: at, size };
  },
  drop({ partFile }) { fs.rmSync(partFile, { force: true }); return {}; },
  // Saved results older than the hub keeps its own (the same settings), and folders that leaves empty.
  tidy({ folder, days }, a) {
    let deleted = 0;
    const before = Date.now() - days * DAY_MS;
    const walk = (/** @type {string} */ dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const at = path.join(dir, e.name);
        if (e.isDirectory()) { walk(at); if (!fs.readdirSync(at).length) fs.rmdirSync(at); } else if (fs.lstatSync(at).mtimeMs < before) { fs.rmSync(at, { force: true }); deleted++; }
      }
    };
    const top = path.join(a.results, folder);
    if (fs.existsSync(top)) walk(top);
    return { deleted };
  },
};

parentPort?.on('message', ({ work, params, allow }) => {
  try { parentPort?.postMessage({ result: WORK[work](params, allow) }); } catch (e) {
    const { message, code } = /** @type {*} */ (e);
    parentPort?.postMessage({ error: String(message ?? e), code: code ?? null });
  }
});
