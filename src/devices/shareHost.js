// @ts-check
// This PC's files for agents on other PCs (docs/EVERY-PC.md step 4): what the hub may ask an app, and what the hub does with its
// own disk, so both go by the same rules (closedPlaces.js). Nothing here writes.
//
//   share.rules {off, readAnyway, closedFolders, closedNames, projects}   {}: what the hub says about this PC's files, on connecting
//                                      and on every change, and before a run's code that another PC's agent asks for. Kept in
//                                      memory only, and nothing is opened before it came
//   share.stat {from, path, within}    {path, kind: file|folder|other|none, size, modifiedAt, inside}; from: the PC of the agent
//   share.list {from, path, deep, most}   {path, entries: [{name, kind, size, modifiedAt}]}; kind closed: not for other PCs. A deep
//                                      list ends at the first closed one, and past `most` files
//   share.open {from, path, kinds}     {file, path, size, modifiedAt}: checked, looked through and kept open; kinds: endings it may have
//   share.read {from, file, offset}    {data}: one piece (base64) of that same open file
//   share.search {from, file, query}   {found, total, saved}: what is in that place or model file (src/places)
//   share.take {from, file, paths}     {piece, size, roots, count, emptied, leftOut, saved}: instances of it as a model
//   share.piece {from, piece, offset}  {data}: one piece (base64) of that model
//   share.close {file | piece}         gives it up; what the hub stops asking about is given up by itself
//
// Whether the PC may read here is looked at on every request, so a pair that is turned off stops in the middle of a file.
// An app that offers these has the checks: the hub asks no other app for a file (callerFiles.js).
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fill } from '../core/text.js';
import { searchPlace, takeFromPlace } from '../places/index.js';
import { createClosedPlaces } from './closedPlaces.js';
import { createFilesThreads } from './filesHost.js';
import { createHeld } from './held.js';
import { DEVICES_LINK_CHUNK_BYTES, DEVICES_LINK_PIECES_ABANDONED_MS, DEVICES_SHARE_NO_LIST_TEXT, DEVICES_SHARE_OFF_TEXT } from '../constants/devices.js';

/** @typedef {import('./closedPlaces.js').SharedList} SharedList */
/** @typedef {{fd: number, path: string, from: string, size: number, modifiedAt: number, last: number, busy: number, over: boolean}} Open */

const ID_BYTES = 8; // not-a-rule: width of an id
const LISTS = /** @type {const} */ (['off', 'readAnyway', 'closedFolders', 'closedNames', 'projects']);

/** What the hub said, whole or not at all: a list that is missing is never taken for an empty one. @param {*} p @returns {SharedList} */
export function sharedList(p) {
  for (const name of LISTS) if (!Array.isArray(p?.[name]) || !p[name].every((/** @type {*} */ v) => typeof v === 'string')) throw new Error(`no list of ${name}`);
  return /** @type {SharedList} */ (Object.fromEntries(LISTS.map((name) => [name, [...p[name]]])));
}

/**
 * @param {{dataDir: string, results?: string[], list?: (() => SharedList)|null, threads?: import('./filesHost.js').FilesThreads, platform?: string, holdMs?: number, chunkBytes?: number, now?: () => number}} o
 *   dataDir: the gateway's own, closed but for results; list: the hub's own answer (an app: what share.rules said)
 */
export function createShareHost({ dataDir, results = [], list = null, threads = createFilesThreads(), platform = process.platform, holdMs, chunkBytes = DEVICES_LINK_CHUNK_BYTES, now = Date.now }) {
  /** @type {SharedList|null} */
  let told = null;
  /** @type {Map<string, Open>} */
  const files = new Map();
  /** @type {Map<string, {bytes: Buffer, from: string, last: number}>} */
  const pieces = new Map();
  const asks = createHeld({ platform, holdMs, now });
  const newId = () => crypto.randomBytes(ID_BYTES).toString('hex');

  /** Closed once nothing reads it: its number may be another file's right after. @param {Open} f */
  const shut = (f) => { if (f.over && !f.busy) { f.busy = -1; fs.close(f.fd, () => {}); } };
  const giveUp = (/** @type {string} */ id) => { const f = files.get(id); files.delete(id); if (f) { f.over = true; shut(f); } };
  const sweep = () => {
    const before = now() - DEVICES_LINK_PIECES_ABANDONED_MS;
    for (const [id, f] of files) if (!f.busy && f.last < before) giveUp(id);
    for (const [id, p] of pieces) if (p.last < before) pieces.delete(id);
    asks.sweep();
  };
  /** @type {NodeJS.Timeout|null} a file the hub forgot about doesn't stay open until the next request */
  let timer = null;

  /** What is open to an agent's PC now; throws when nothing is. @param {*} p @returns {{from: string, places: {list: SharedList, dataDir: string, results: string[]}}} */
  function may(p) {
    const now = list ? list() : told;
    if (!now) throw new Error(DEVICES_SHARE_NO_LIST_TEXT);
    const from = String(p.from ?? '');
    if (!from) throw new Error('whose agent asks was not said');
    if (now.off.includes(from)) throw Object.assign(new Error(fill(DEVICES_SHARE_OFF_TEXT, { from })), { fault: 'user' });
    return { from, places: { list: now, dataDir, results } };
  }
  const allow = { named: [], dataDir, results: '' };
  const int = (/** @type {*} */ v, /** @type {string} */ what) => { const n = Number(v); if (!Number.isSafeInteger(n) || n < 0) throw new Error(`not ${what}`); return n; };
  const texts = (/** @type {*} */ v) => (Array.isArray(v) ? v.map(String) : null);

  /** Work on an open file that the same PC opened. @template T @param {*} p @param {(f: Open) => Promise<T>} work @returns {Promise<T>} */
  async function using(p, work) {
    const { from } = may(p);
    const f = files.get(String(p.file ?? ''));
    if (!f || f.from !== from) throw new Error('no such file: it was given up');
    f.busy += 1;
    try { return await work(f); } finally { f.busy -= 1; f.last = now(); shut(f); }
  }

  /** @param {(p: *) => Promise<*>} work */
  const held = (work) => { const ask = asks.held(work); return async (/** @type {*} */ p) => { sweep(); return ask(p); }; };

  return {
    /** What the hub may ask, by method (client.js METHODS). @type {Record<string, (p: *) => Promise<*>>} */
    methods: {
      ...(list ? {} : { async 'share.rules'(p) { told = sharedList(p); return {}; } }),
      'share.stat': held(async (p) => threads.work('shareStat', { path: String(p.path ?? ''), within: texts(p.within), places: may(p).places }, allow)),
      'share.list': held(async (p) => threads.work('shareList', { path: String(p.path ?? ''), deep: p.deep === true, most: p.most === undefined ? null : int(p.most, 'a number of files'), places: may(p).places }, allow)),
      'share.open': held(async (p) => {
        const { from, places } = may(p);
        const { fd, ...about } = await threads.work('shareOpen', { path: String(p.path ?? ''), kinds: texts(p.kinds), places }, allow);
        const id = newId();
        files.set(id, { fd, from, ...about, last: now(), busy: 0, over: false });
        timer ??= setInterval(() => { sweep(); if (!files.size && !pieces.size && timer) { clearInterval(timer); timer = null; } }, DEVICES_LINK_PIECES_ABANDONED_MS);
        timer.unref?.();
        return { file: id, ...about };
      }),
      'share.read': held((p) => using(p, (f) => threads.work('shareRead', { fd: f.fd, path: f.path, offset: int(p.offset, 'an offset'), length: chunkBytes, size: f.size, modifiedAt: f.modifiedAt }, allow))),
      'share.search': held((p) => using(p, async (f) => {
        const q = p.query ?? {};
        const text = (/** @type {*} */ v) => (v === undefined || v === null ? undefined : String(v));
        const out = await searchPlace(f.fd, { under: text(q.under), name: text(q.name), className: text(q.className), tag: text(q.tag), limit: int(q.limit, 'a number of rows'), offset: int(q.offset ?? 0, 'an offset') });
        if (JSON.stringify(out).length > chunkBytes) throw new Error('That is too much for one answer. Ask for fewer rows.');
        return out;
      })),
      'share.take': held((p) => using(p, async (f) => {
        if (!Array.isArray(p.paths) || !p.paths.length) throw new Error('no instances named');
        const { bytes, ...about } = await takeFromPlace(f.fd, p.paths.map(String));
        const piece = newId();
        pieces.set(piece, { bytes, from: f.from, last: now() });
        return { piece, size: bytes.length, ...about };
      })),
      async 'share.piece'(p) {
        const { from } = may(p);
        const piece = pieces.get(String(p.piece ?? ''));
        if (!piece || piece.from !== from) throw new Error('no such piece: it was given up');
        piece.last = now();
        const at = int(p.offset, 'an offset');
        return { data: piece.bytes.subarray(at, at + chunkBytes).toString('base64') };
      },
      async 'share.close'(p) { if (p.piece !== undefined) pieces.delete(String(p.piece)); else giveUp(String(p.file ?? '')); return {}; },
    },
    /** What is closed to agents on other PCs, for the code of a run (codeHost.js) and for writing (callerFiles.js). from: the PC of the agent that reads; throws when it may not. @param {{writing?: boolean, from?: string|null}} [o] */
    closed({ writing = false, from = null } = {}) { const now = from ? may({ from }).places.list : list ? list() : told; if (!now) throw new Error(DEVICES_SHARE_NO_LIST_TEXT); return createClosedPlaces({ list: now, dataDir, results: writing ? [] : results, writing }); },
    /** The link to the hub is gone: the hub says everything again when it is back. */
    forget() { told = null; for (const id of [...files.keys()]) giveUp(id); pieces.clear(); },
    /** How many files are open now (tests). */
    get open() { return files.size; },
    close() { this.forget(); if (timer) clearInterval(timer); timer = null; threads.close(); },
  };
}

/** @typedef {ReturnType<typeof createShareHost>} ShareHost */
