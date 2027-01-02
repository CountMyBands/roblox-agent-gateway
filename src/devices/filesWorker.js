// @ts-check
// The disk work of files.* (filesHost.js), on a thread of its own and one step at a time: a read that waits for a person
// to click Allow on a Mac holds this thread only. Plain calls on purpose: the ones that don't block share four threads
// with everything else the app does, and a few waiting reads would stop it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parentPort } from 'node:worker_threads';
import { fill } from '../core/text.js';
import { closedError, createClosedPlaces, signInIn } from './closedPlaces.js';
import { plain, real, realOf, within } from './realPath.js';
import { DEVICES_FILES_NOT_NAMED_TEXT, DEVICES_FILES_OWN_DATA_TEXT, DEVICES_SHARE_KIND_TEXT, DEVICES_SHARE_NOT_LOOKED_THROUGH } from '../constants/devices.js';

const HASH_BYTES = 1 << 20; // not-a-rule: read buffer
const DAY_MS = 24 * 60 * 60 * 1000;

/** @typedef {{named: string[], dataDir: string, results: string}} Allowed */

/** The real path of one a request names, when the app may open it for that. @param {string} given @param {Allowed} a */
function allowed(given, { named, dataDir, results }) {
  const at = realOf(given);
  if (within(real(results), at)) return at;
  if (within(real(dataDir), at)) throw new Error(fill(DEVICES_FILES_OWN_DATA_TEXT, { path: given }));
  const ok = named.some((n) => { try { return within(real(plain(n)), at); } catch { return false; } });
  if (!ok) throw new Error(fill(DEVICES_FILES_NOT_NAMED_TEXT, { path: given }));
  return at;
}

/** The real path of one that another PC's agent names. What the system says about a folder nobody may look into would tell what is there. @param {string} given */
function sharedPath(given) {
  try { return realOf(given); } catch (e) { throw /** @type {*} */ (e)?.code ? closedError('place', given) : e; }
}

/** @param {fs.Stats} s */
const facts = (s) => ({ kind: s.isFile() ? 'file' : s.isDirectory() ? 'folder' : 'other', size: s.size, modifiedAt: s.mtimeMs });

/** One piece of an open file as stat saw it. A file written meanwhile is an error, never half of two versions. @param {number} fd @param {string} given @param {{offset: number, length: number, size: number, modifiedAt: number}} o */
function pieceOf(fd, given, { offset, length, size, modifiedAt }) {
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
}

/** Whether a folder setting's list has a path in it. @param {string[]} folders @param {string} at */
const inOneOf = (folders, at) => folders.some((f) => { try { return within(real(plain(f)), at); } catch { return false; } });

/** @type {Record<string, (p: *, a: Allowed) => *>} */
const WORK = {
  // within: folders a setting allows, '~' this PC's own home. Answered here: only this PC knows where its links lead.
  stat({ path: given, within: folders }, a) {
    const at = allowed(given, a);
    const s = fs.statSync(at, { throwIfNoEntry: false });
    return { path: at, ...(s ? facts(s) : { kind: 'none' }), ...(folders ? { inside: inOneOf(folders, at) } : {}) };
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
  // size and modifiedAt: as stat answered them.
  read({ path: given, ...o }, a) {
    const fd = fs.openSync(allowed(given, a), 'r');
    try { return pieceOf(fd, given, o); } finally { fs.closeSync(fd); }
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

  // For agents on other PCs (shareHost.js). places: what createClosedPlaces takes. What is closed is refused before anything is said of it.
  shareStat({ path: given, within: folders, places }) {
    const at = sharedPath(given);
    createClosedPlaces(places).check(at, given);
    const s = fs.statSync(at, { throwIfNoEntry: false });
    return { path: at, ...(s ? facts(s) : { kind: 'none' }), ...(folders ? { inside: inOneOf(folders, at) } : {}) };
  },
  // A closed entry is listed as that, and a closed folder is not looked into. Whoever asks for a whole folder gets none with a
  // closed entry in it, so that list ends there.
  shareList({ path: given, deep, most, places }) {
    const top = sharedPath(given);
    const closed = createClosedPlaces(places);
    closed.check(top, given);
    /** @type {{name: string, kind: string, size: number, modifiedAt: number}[]} */
    const entries = [];
    let files = 0;
    let over = false;
    const walk = (/** @type {string} */ dir, /** @type {string} */ under) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (over) return;
        if (!(e.isFile() || e.isDirectory())) continue; // a link may lead out of the folder that was named
        const at = path.join(dir, e.name);
        if (closed.why(at)) { entries.push({ name: under + e.name, kind: 'closed', size: 0, modifiedAt: 0 }); over = deep; continue; }
        const s = fs.statSync(at, { throwIfNoEntry: false });
        if (!s) continue;
        entries.push({ name: under + e.name, ...facts(s) });
        if (e.isFile()) files += 1;
        over = most !== null && files > most;
        if (deep && e.isDirectory()) walk(at, `${under}${e.name}/`);
      }
    };
    walk(top, '');
    return { path: top, entries };
  },
  // The file stays open (fd) until shareHost.js closes it: what was looked through here is what is sent.
  shareOpen({ path: given, kinds, places }) {
    const at = sharedPath(given);
    createClosedPlaces(places).check(at, given);
    const ext = path.extname(at).toLowerCase();
    if (kinds && !kinds.includes(ext)) throw new Error(fill(DEVICES_SHARE_KIND_TEXT, { path: given, kinds: kinds.join(', ') }));
    if (!fs.statSync(at, { throwIfNoEntry: false })?.isFile()) throw new Error(`There is no file at '${given}'.`);
    const fd = fs.openSync(at, 'r');
    try {
      const [open, there] = [fs.fstatSync(fd, { bigint: true }), fs.lstatSync(at, { bigint: true })];
      if (!open.isFile() || open.ino !== there.ino || open.dev !== there.dev || real(at) !== at) throw new Error(`'${given}' was replaced while it was opened. Try again.`);
      const { size, mtimeMs } = fs.fstatSync(fd);
      if (!DEVICES_SHARE_NOT_LOOKED_THROUGH.includes(ext) && signInIn(fd)) throw closedError('content', given);
      const after = fs.fstatSync(fd);
      if (after.size !== size || after.mtimeMs !== mtimeMs) throw new Error(`'${given}' was changed while it was read. Try again.`);
      return { fd, path: at, size, modifiedAt: mtimeMs };
    } catch (e) { fs.closeSync(fd); throw e; }
  },
  shareRead({ fd, path: given, ...o }) { return pieceOf(fd, given, o); },
};

parentPort?.on('message', ({ work, params, allow }) => {
  try { parentPort?.postMessage({ result: WORK[work](params, allow) }); } catch (e) {
    const { message, code } = /** @type {*} */ (e);
    parentPort?.postMessage({ error: String(message ?? e), code: code ?? null });
  }
});
