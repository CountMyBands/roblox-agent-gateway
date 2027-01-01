// @ts-check
// This machine's own files for its own agents (docs/EVERY-PC.md, docs/DEVICES.md "Files"): the app's end of the device link.
// A call of an agent here runs on the hub; when it names a path here, the hub asks this app for it.
//
//   files.stat {path, within}               {path, kind: file|folder|other|none, size, modifiedAt, inside}; within: a
//                                           folder setting's list, inside: whether the real path is under one of them here
//   files.list {path, deep}                 {path, entries: [{name, kind, size, modifiedAt}]}; links are left out
//   files.read {path, offset, size, modifiedAt}   {data}: one piece (base64) of the file as stat saw it
//   files.begin {path | result, size, overwrite, folders}   {upload}; result: a name in this app's results folder instead
//   files.put {upload, index, data}         one piece, into a file beside the one it will be
//   files.finish {upload, sha256}           {path, size}: checked, then put in its place
//   files.drop {upload | piece}             gives it up
//   files.search {path, query}              {found, total, saved}: what is in a saved place or model file (src/places)
//   files.take {path, paths}                {piece, size, roots, count, emptied, leftOut, saved}: instances of it as a model
//   files.piece {piece, offset}             {data}: one piece (base64) of that model, kept until files.drop
//   files.tidy {folder, days}               {deleted}: saved results older than that
//
// The app opens a path only when a call that one of its agents is making right now names it, or a folder above it
// (calling()); the results folder is open to every request. It goes by where a path really is, so a link leads nowhere
// else. The app's own data folder, where its pairing is, and other computers' disks stay closed.
//
// The work is done on threads of its own (filesWorker.js), one for each request at work. One that takes longer than
// DEVICES_FILES_ANSWER_HOLD_MS is answered {waiting: true, why}, and the hub sends the same request with the same `ask`
// again: a Mac that asks a person to click Allow stops neither the link nor another call.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { safeRelative } from './blenderHost.js';
import { errorText } from '../core/text.js';
import { searchPlace, takeFromPlace } from '../places/index.js';
import {
  DEVICES_FILES_ANSWER_HOLD_MS, DEVICES_FILES_MAC_WAITS_TEXT, DEVICES_FILES_RESULTS_FOLDER, DEVICES_FILES_WORKER_IDLE_MS, DEVICES_LINK_CHUNK_BYTES,
  DEVICES_LINK_PIECES_ABANDONED_MS,
} from '../constants/devices.js';

const ID_BYTES = 8; // not-a-rule: width of an upload id
const NOT_ALLOWED = new Set(['EPERM', 'EACCES']);

/**
 * @typedef {(work: string, params: *, allow: {named: string[], dataDir: string, results: string}) => Promise<*>} Work
 * @typedef {{path: string, at: string, partFile: string, size: number, got: number, next: number, overwrite: boolean, last: number, result: boolean}} Upload
 */

/** The threads that do the work: one at rest is used again, and ends after a while. @returns {{work: Work, close: () => void}} */
export function createFilesThreads({ idleMs = DEVICES_FILES_WORKER_IDLE_MS } = {}) {
  /** @type {Map<Worker, NodeJS.Timeout>} */
  const resting = new Map();
  /** @type {Set<Worker>} */
  const all = new Set();
  const end = (/** @type {Worker} */ w) => { clearTimeout(resting.get(w)); resting.delete(w); all.delete(w); void w.terminate(); };
  return {
    work: (work, params, allow) => new Promise((resolve, reject) => {
      const w = resting.keys().next().value ?? new Worker(new URL('./filesWorker.js', import.meta.url));
      clearTimeout(resting.get(w));
      resting.delete(w);
      all.add(w);
      const over = () => { w.off('message', answer); w.off('error', lost); w.off('exit', gone); };
      const answer = (/** @type {*} */ m) => {
        over();
        const timer = setTimeout(() => end(w), idleMs);
        timer.unref();
        resting.set(w, timer);
        w.unref();
        if (m.error !== undefined) reject(Object.assign(new Error(m.error), { code: m.code })); else resolve(m.result);
      };
      const lost = (/** @type {*} */ e) => { over(); end(w); reject(e); };
      const gone = () => { over(); all.delete(w); reject(new Error('the app stopped reading')); };
      w.on('message', answer);
      w.on('error', lost);
      w.on('exit', gone);
      w.ref();
      w.postMessage({ work, params, allow });
    }),
    close: () => { for (const w of [...all]) end(w); },
  };
}

/** A machine's id before a full path, as in a target_studio_id: studio_mac:/art, den_pc:C:/art (one letter is a drive). */
const MACHINE_BEFORE = /^[\w-]{2,}:(?=~|[\\/]|[a-z]:[\\/])/i;
/** The full paths among a call's arguments, without a machine's id before them. @param {*} value @param {string[]} [found] @returns {string[]} */
export function pathsIn(value, found = []) {
  if (typeof value === 'string') { const s = value.trim().replace(MACHINE_BEFORE, ''); if (/^(~([\\/]|$)|[a-z]:[\\/]|\/)/i.test(s) && !/[\r\n]/.test(s)) found.push(s); } else if (value && typeof value === 'object') for (const v of Object.values(value)) pathsIn(v, found);
  return found;
}

/**
 * @param {{dataDir: string, threads?: {work: Work, close: () => void}, platform?: string, holdMs?: number, chunkBytes?: number, now?: () => number}} o
 *   dataDir: the app's data folder; threads, platform, holdMs, chunkBytes, now: tests
 */
export function createFilesHost({ dataDir, threads = createFilesThreads(), platform = process.platform, holdMs = DEVICES_FILES_ANSWER_HOLD_MS, chunkBytes = DEVICES_LINK_CHUNK_BYTES, now = Date.now }) {
  // Made by the first result saved in it: a full disk or a folder that can't be written then fails that request alone,
  // never the app's link.
  const results = path.join(dataDir, DEVICES_FILES_RESULTS_FOLDER);
  /** @type {Set<string[]>} what each running call of an agent here names */
  const calls = new Set();
  /** @type {Map<string, Upload>} */
  const uploads = new Map();
  /** @type {Map<string, {answer: Promise<*>, at: number}>} requests that were answered "still waiting", by their ask */
  const asks = new Map();
  /** @type {Map<string, {bytes: Buffer, last: number}>} models taken out of a saved place, until the hub has them */
  const pieces = new Map();

  /** @param {string} work @param {*} params */
  const run = async (work, params) => {
    try { return await threads.work(work, params, { named: [...calls].flat(), dataDir, results }); } catch (e) {
      // macOS says no without asking again once a person clicked Don't Allow.
      if (platform === 'darwin' && NOT_ALLOWED.has(/** @type {*} */ (e).code)) throw new Error(`${errorText(e)}. macOS does not let Roblox Agent Gateway open it: System Settings > Privacy & Security > Files and Folders, on this Mac.`);
      throw e;
    }
  };

  /** An upload given up: its part-file goes. @param {string} id */
  const giveUp = async (id) => {
    const u = uploads.get(id);
    uploads.delete(id);
    if (u) await run('drop', { partFile: u.partFile }).catch(() => {});
  };
  function sweep() {
    const before = now() - DEVICES_LINK_PIECES_ABANDONED_MS;
    for (const [id, u] of uploads) if (u.last < before) void giveUp(id);
    for (const [ask, a] of asks) if (a.at < before) asks.delete(ask);
    for (const [id, p] of pieces) if (p.last < before) pieces.delete(id);
  }

  /**
   * A request answered within holdMs, or {waiting, why}: the same `ask` again then waits for the same work.
   * @param {(p: *) => Promise<*>} work
   */
  const held = (work) => async (/** @type {*} */ p) => {
    sweep();
    const ask = String(p.ask ?? '');
    if (!ask) return work(p);
    const known = asks.get(ask) ?? { answer: work(p), at: now() };
    known.at = now();
    asks.set(ask, known);
    known.answer.catch(() => {}); // told to whoever asks next, or to nobody when the hub gave up
    /** @type {NodeJS.Timeout|undefined} */
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), holdMs); });
    try {
      // Kept until the hub has it: asking again must not do a write twice.
      const first = await Promise.race([known.answer.then((answer) => ({ answer }), (error) => ({ error })), late]);
      if (!first) return { waiting: true, ...(platform === 'darwin' ? { why: DEVICES_FILES_MAC_WAITS_TEXT } : {}) };
      asks.delete(ask);
      if ('error' in first) throw first.error;
      return first.answer;
    } finally { clearTimeout(timer); }
  };

  /** @param {*} v @param {string} what */
  const int = (v, what) => { const n = Number(v); if (!Number.isSafeInteger(n) || n < 0) throw new Error(`not ${what}`); return n; };
  /** @param {*} v */
  const uploadOf = (v) => { const id = String(v ?? ''); const u = uploads.get(id); if (!u) throw new Error('no such upload: it was given up, or the call that made it ended'); return { id, u }; };

  /** @param {*} p */
  async function begin(p) {
    const result = p.result !== undefined;
    const to = result ? path.join(results, ...safeRelative(p.result).split('/')) : String(p.path ?? '');
    const size = int(p.size, 'a size');
    const overwrite = p.overwrite === true;
    const id = crypto.randomBytes(ID_BYTES).toString('hex');
    const { at, partFile } = await run('begin', { path: to, size, overwrite, folders: result || p.folders === true, part: id });
    uploads.set(id, { path: to, at, partFile, size, got: 0, next: 0, overwrite, last: now(), result });
    return { upload: id };
  }

  /** @param {*} p */
  async function put(p) {
    const { id, u } = uploadOf(p.upload);
    const data = String(p.data ?? '');
    const bytes = Buffer.byteLength(data, 'base64');
    if (int(p.index, 'a piece number') !== u.next || u.got + bytes > u.size) { await giveUp(id); throw new Error(`piece ${p.index} of '${u.path}' came out of order`); }
    u.next += 1;
    u.got += bytes;
    u.last = now();
    try { await run('put', { partFile: u.partFile, data }); } catch (e) { await giveUp(id); throw e; }
    return {};
  }

  /** @param {*} p */
  async function finish(p) {
    const { id, u } = uploadOf(p.upload);
    u.last = now();
    try {
      const out = await run('finish', { path: u.path, at: u.at, partFile: u.partFile, size: u.size, sha256: String(p.sha256 ?? ''), overwrite: u.overwrite });
      uploads.delete(id);
      return out;
    } catch (e) { await giveUp(id); throw e; }
  }

  /** The real path of a file a request names, when the app may open it. @param {*} given */
  async function placeAt(given) {
    const { path: at, kind } = await run('stat', { path: String(given ?? '') });
    if (kind !== 'file') throw new Error(kind === 'none' ? `No file at '${given}'.` : `'${given}' is not a file.`);
    return at;
  }

  /** @param {*} p */
  async function searchIn(p) {
    const q = p.query ?? {};
    const text = (/** @type {*} */ v) => (v === undefined || v === null ? undefined : String(v));
    const out = await searchPlace(await placeAt(p.path), { under: text(q.under), name: text(q.name), className: text(q.className), tag: text(q.tag), limit: int(q.limit, 'a number of rows'), offset: int(q.offset ?? 0, 'an offset') });
    if (JSON.stringify(out).length > chunkBytes) throw new Error('That is too much for one answer. Ask for fewer rows.');
    return out;
  }

  /** @param {*} p */
  async function take(p) {
    if (!Array.isArray(p.paths) || !p.paths.length) throw new Error('no instances named');
    const { bytes, ...about } = await takeFromPlace(await placeAt(p.path), p.paths.map(String));
    const id = crypto.randomBytes(ID_BYTES).toString('hex');
    pieces.set(id, { bytes, last: now() });
    return { piece: id, size: bytes.length, ...about };
  }

  return {
    /** What the hub may ask, by method (client.js METHODS). @type {Record<string, (p: *) => Promise<*>>} */
    methods: {
      'files.stat': held((p) => run('stat', { path: String(p.path ?? ''), within: Array.isArray(p.within) ? p.within.map(String) : null })),
      'files.list': held((p) => run('list', { path: String(p.path ?? ''), deep: p.deep === true })),
      'files.read': held((p) => run('read', { path: String(p.path ?? ''), offset: int(p.offset, 'an offset'), length: chunkBytes, size: int(p.size, 'a size'), modifiedAt: Number(p.modifiedAt) })),
      'files.begin': held(begin),
      'files.put': held(put),
      'files.finish': held(finish),
      'files.drop': async (p) => { if (p.piece !== undefined) pieces.delete(String(p.piece)); else await giveUp(String(p.upload ?? '')); return {}; },
      'files.search': held(searchIn),
      'files.take': held(take),
      'files.piece': async (p) => {
        const piece = pieces.get(String(p.piece ?? ''));
        if (!piece) throw new Error('no such piece: it was given up');
        piece.last = now();
        const at = int(p.offset, 'an offset');
        return { data: piece.bytes.subarray(at, at + chunkBytes).toString('base64') };
      },
      'files.tidy': held((p) => run('tidy', { folder: safeRelative(p.folder), days: int(p.days, 'a number of days') })),
    },
    /**
     * The first look into a folder for other work of this app (codeHost.js), on a thread of its own, as a Mac may hold it until a
     * person answers. named: only a folder that a running call of an agent here names. @param {string} dir @param {{named?: boolean}} [o]
     */
    async touch(dir, { named = false } = {}) { await run(named ? 'list' : 'touch', { path: dir, deep: false }); },
    /**
     * A call an agent here makes, as it goes to the hub: the paths it names are open until the function this answers is called.
     * @param {*} body the JSON-RPC request (or several)
     */
    calling(body) {
      const named = pathsIn((Array.isArray(body) ? body : [body]).filter((m) => m?.method === 'tools/call').map((m) => m.params?.arguments));
      if (!named.length) return () => {};
      calls.add(named);
      return () => {
        calls.delete(named);
        // What it was still saving at a path of its own goes with it.
        for (const [id, u] of uploads) if (!u.result && !pathOpen(u.path)) void giveUp(id);
      };
    },
    close() {
      for (const u of uploads.values()) { try { fs.rmSync(u.partFile, { force: true }); } catch { /* the disk is away */ } }
      uploads.clear();
      pieces.clear();
      threads.close();
    },
  };

  /** Whether a running call still names this very path, or a folder above it, as written. @param {string} p */
  function pathOpen(p) { return [...calls].flat().some((n) => { const rel = path.relative(n, p); return !rel.startsWith('..') && !path.isAbsolute(rel); }); }
}

/** @typedef {ReturnType<typeof createFilesHost>} FilesHost */
