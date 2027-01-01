// @ts-check
// Whose disk a path is on (docs/EVERY-PC.md "A path is the caller's"). An agent's path is on the PC it runs on, and
// '<machine>:<path>' is on that machine. This is the one place that decides it, for every gateway tool:
//
//   before a call   paths of an agent on a paired PC (DEVICES_FILES_ARGUMENTS) are fetched from its app (files.*, over the
//                   device link) into <data>/from-machines, and the tool works on that copy, as on any file of the hub
//   during a call   insert_instance, search_place_file and save_image read and write on the caller's PC through callCtx.files
//   after a call    what the gateway saved for it (callAtWork.js made()) is sent to the results folder of the caller's app, and the
//                   answer names it there; a copy goes once nothing needs it
//
// Which PC the caller is on comes from its MCP session, never from an argument. An agent on the hub notices none of this:
// its paths are the hub's, and '<hub>:' before one changes nothing.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { RuleRefusal } from '../rules/decision.js';
import { errorText } from '../machines/backend.js';
import { safeRelative } from '../devices/blenderHost.js';
import { expandHome, isInside } from '../features/transfer/insert.js';
import { realTarget } from '../features/images/saved.js';
import { atWork, copies } from './callAtWork.js';
import { fill } from './text.js';
import { IMAGES_FOLDER, RECORDINGS_FOLDER } from '../constants/capture.js';
import { BLENDER_FILES_MAX_COUNT, BLENDER_FILES_MAX_COUNT_TEXT, BLENDER_FILES_MAX_MB, BLENDER_FILES_MAX_MB_TEXT, BLENDER_RESULTS_FOLDER } from '../constants/blender.js';
import {
  DEVICES_FILES_APP_TOO_OLD_TEXT, DEVICES_FILES_ARGUMENTS, DEVICES_FILES_COPIES_FOLDER, DEVICES_FILES_HUB_DATA_TEXT, DEVICES_FILES_LEFT_ON_HUB_TEXT,
  DEVICES_FILES_NETWORK_TEXT, DEVICES_FILES_OTHER_PC_TEXT, DEVICES_FILES_PROJECTS_ON_HUB_TEXT, DEVICES_FILES_SWEEP_MS,
  DEVICES_FILES_WHOSE_TEXT, DEVICES_LINK_CHUNK_BYTES,
} from '../constants/devices.js';
import { PLAYTESTS_SCRIPTED_ANSWERS_SUBDIR } from '../constants/playtests.js';
import { TRANSFER_RELAY_FOLDER, TRANSFER_RELAY_TTL_HOURS, TRANSFER_SAVED_FOLDER } from '../constants/transfer.js';

/**
 * @typedef {import('./text.js').ToolResult} ToolResult
 * @typedef {{path: string, kind: 'file'|'folder'|'other'|'none', size: number, modifiedAt: number, inside?: boolean}} Stat  path: where it really is
 * @typedef {{machine: string|null, path: string}} Where  machine: the caller's PC; null: the hub's own disk
 */

const MB = 1024 * 1024; // not-a-rule: bytes per MB
const HOURS_IN_DAY = 24; // not-a-rule: unit conversion
const ID_BYTES = 8; // not-a-rule: width of a request or folder id
/** A machine's id before a full path: studio_mac:/art, den_pc:C:/art (one letter is a drive). */
const MACHINE_BEFORE = /^([\w-]{2,}):(?=~|[\\/]|[a-z]:[\\/])/i;

/** A path that can't be used: the call ends with this text. fault: whose it is (TOOLS_FAULTS). */
export class FileProblem extends Error {
  /** @param {string} message @param {string} [fault] */
  constructor(message, fault = 'yours') { super(message); this.fault = fault; }
}

/** Every text in a value, changed by fn. @param {*} value @param {(s: string) => string|null} fn @returns {*} */
function mapTexts(value, fn) {
  if (typeof value === 'string') return fn(value);
  if (Array.isArray(value)) return value.map((v) => mapTexts(v, fn));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapTexts(v, fn)]));
  return value;
}

/** Changes the paths a spec names ('a', 'a[]', 'a[].b') in a call's arguments. @param {*} args @param {string} spec @param {(given: string) => Promise<string>} fn */
async function eachPath(args, spec, fn) {
  const [, key, list, , under] = /** @type {RegExpExecArray} */ (/^(\w+)(\[\])?(\.(\w+))?$/.exec(spec));
  const change = async (/** @type {*} */ at, /** @type {string|number} */ k) => { if (typeof at?.[k] === 'string' && at[k].trim()) at[k] = await fn(at[k]); };
  if (!list) return change(args, key);
  if (!Array.isArray(args[key])) return;
  for (let i = 0; i < args[key].length; i++) await (under ? change(args[key][i], under) : change(args[key], i));
}

/**
 * @param {{
 *   rules: import('../rules/registry.js').Registry, activity: import('./activity.js').Activity, router: *,
 *   devices: Pick<import('../machines/deviceLink.js').DeviceLink, 'call'|'offers'>, dataDir: string, inUse: (folder: string) => boolean,
 *   uploads?: {extensionsOf: (tool: string) => string[]|null, maxFiles: number}, chunkBytes?: number,
 * }} o  inUse: whether something a call started still reads files in a folder; uploads: what a folder of an upload tool is read for
 */
export function createCallerFiles({ rules, activity, router, devices, dataDir, inUse, uploads = { extensionsOf: () => null, maxFiles: Infinity }, chunkBytes = DEVICES_LINK_CHUNK_BYTES }) {
  const copiesDir = path.join(dataDir, DEVICES_FILES_COPIES_FOLDER);
  /** Where the gateway's own results are: what another PC may read of the data folder, and what its copies there are kept as long as. */
  const results = [
    { folder: IMAGES_FOLDER, days: () => Number(rules.get('data.images.keepDays')) },
    { folder: PLAYTESTS_SCRIPTED_ANSWERS_SUBDIR, days: () => Number(rules.get('data.images.keepDays')) },
    { folder: RECORDINGS_FOLDER, days: () => Number(rules.get('data.recordings.keepDays')) },
    { folder: BLENDER_RESULTS_FOLDER, days: () => Number(rules.get('data.blender.keepDays')) },
    { folder: `${TRANSFER_RELAY_FOLDER}/${TRANSFER_SAVED_FOLDER}`, days: () => Math.ceil(TRANSFER_RELAY_TTL_HOURS / HOURS_IN_DAY) },
  ];
  /** Copies of calls at work, by folder. @type {Set<string>} */
  const working = new Set();
  /** What is already on a paired PC, so the same file is not sent twice. @type {Map<string, {path: string, size: number, mtimeMs: number}>} */
  const sent = new Map();
  /** @type {NodeJS.Timeout|null} */
  let timer = null;

  const drop = (/** @type {string} */ folder) => {
    for (const file of copies.keys()) if (isInside(folder, file)) copies.delete(file);
    fs.rmSync(folder, { recursive: true, force: true });
  };

  /** Copies nothing needs any more, those of a gateway before this one included. */
  function sweepCopies() {
    for (const machine of fs.existsSync(copiesDir) ? fs.readdirSync(copiesDir) : []) {
      for (const call of fs.readdirSync(path.join(copiesDir, machine))) {
        const folder = path.join(copiesDir, machine, call);
        if (!working.has(folder) && !inUse(folder)) drop(folder);
      }
    }
    for (const key of sent.keys()) if (!fs.existsSync(key.slice(key.indexOf('|') + 1))) sent.delete(key);
  }

  /** Every paired PC deletes its copies of results when the hub deletes its own (0 days: kept). */
  async function tidyResults() {
    for (const b of router.enabled()) {
      if (!b.remote || !devices.offers(b.id, 'files.tidy').ok) continue;
      for (const { folder, days } of results) {
        if (days() > 0) await devices.call(b.id, 'files.tidy', { folder, days: days() }, { quiet: true }).catch((e) => activity.event({ type: 'files', machine: b.id, message: `old results in ${folder} on '${b.id}' were not deleted: ${errorText(e)}` }));
      }
    }
  }

  function sweep() {
    try { sweepCopies(); } catch (e) { activity.event({ type: 'files', message: `copies of files from other PCs were not deleted: ${errorText(e)}` }); }
    void tidyResults();
  }

  /**
   * One agent's call.
   * @param {{tool: string, session?: string, progress?: (text: string) => void, signal?: AbortSignal}} call
   */
  function forCall({ tool, session, progress, signal }) {
    const device = /** @type {string|null} */ (router.clients.deviceOf(session));
    const hub = /** @type {string|null} */ (router.hub());
    const store = device ? { device, made: /** @type {Set<string>} */ (new Set()) } : null;
    const folder = path.join(copiesDir, device ?? '', crypto.randomBytes(ID_BYTES).toString('hex'));
    /** The caller's path to the copy of it. @type {Map<string, string>} */
    const fetched = new Map();
    /** Paths on the hub this call named, as its answer should say them. @type {Map<string, string>} */
    const onHub = new Map();
    /** Whether the answer speaks of files on the caller's PC. */
    let there = false;

    const can = (method = 'files.stat') => device !== null && devices.offers(device, method).ok;

    /** One request to the caller's app; a request it still works on (a Mac waits for a click on Allow) is asked for again. @param {string} method @param {*} params @returns {Promise<*>} */
    async function ask(method, params) {
      const id = crypto.randomBytes(ID_BYTES).toString('hex');
      for (let first = true; ; first = false) {
        if (signal?.aborted) throw new FileProblem('The call was cancelled.');
        /** @type {*} */
        let got;
        try { got = await devices.call(/** @type {string} */ (device), method, first ? { ...params, ask: id } : { ask: id }); } catch (e) {
          // What the app answered is about the path; no answer at all is not the agent's fault.
          throw new FileProblem(`${errorText(e)}${errorText(e).includes(`'${device}'`) ? '' : ` (on '${device}', the PC this agent runs on)`}`, /** @type {*} */ (e)?.name === 'NotConnected' || /did not answer/.test(errorText(e)) ? 'gateway' : 'yours');
        }
        if (!got?.waiting) return got;
        progress?.(got.why ?? `Waiting for the disk of '${device}'.`);
      }
    }

    /** A path on the hub for an agent on another PC: behind a switch, and in the Activity. @param {string} given @param {string} at @param {boolean} write */
    function otherDisk(given, at, write) {
      const rule = write ? 'devices.canWriteOtherFiles' : 'devices.canReadOtherFiles';
      const detail = { device, machine: hub, path: at, tool };
      if (rules.get(rule, { machine: /** @type {string} */ (device) }) !== true) throw new RuleRefusal(activity.decide({ rule, action: 'refuse', machine: /** @type {string} */ (device), summary: `Refused ${tool} from '${device}': ${at} is on '${hub}'`, detail }));
      const full = expandHome(at);
      if (/^[\\/]{2}/.test(full)) throw new FileProblem(fill(DEVICES_FILES_NETWORK_TEXT, { path: given }));
      const real = realTarget(path.resolve(full));
      const own = realTarget(dataDir) ?? dataDir;
      if (real === null || ((real === own || isInside(own, real)) && !results.some((r) => isInside(path.join(own, ...r.folder.split('/')), real)))) throw new FileProblem(fill(DEVICES_FILES_HUB_DATA_TEXT, { path: given, machine: hub }));
      for (const p of [full, path.resolve(full), real]) onHub.set(path.normalize(p), `${hub}:${path.normalize(p)}`);
      const who = router.clients.nameOf(session);
      activity.event({ type: 'files', machine: /** @type {string} */ (hub), message: `${tool}: an agent on '${device}'${who ? ` (${who})` : ''} ${write ? 'writes' : 'reads'} ${real} on '${hub}'` });
      return full;
    }

    /**
     * Whose disk a path is on. The hub's own comes back as the tools take it.
     * @param {*} given @param {{write?: boolean}} [o] @returns {Where}
     */
    function where(given, { write = false } = {}) {
      const text = String(given ?? '').trim();
      const m = MACHINE_BEFORE.exec(text);
      const rest = m ? text.slice(m[0].length) : text;
      const machine = m?.[1] ?? device ?? hub;
      if (machine === device && device) {
        if (!can()) throw new FileProblem(fill(DEVICES_FILES_APP_TOO_OLD_TEXT, { path: rest, machine: device }), 'user');
        return { machine: device, path: rest };
      }
      if (machine === hub) return { machine: null, path: !device ? rest : otherDisk(text, rest, write) };
      if (!router.backends.has(machine)) throw new FileProblem(`There is no machine '${machine}'. The machines are ${[...router.backends.keys()].join(', ')}.`);
      throw new FileProblem(fill(DEVICES_FILES_OTHER_PC_TEXT, { path: rest, machine, here: device ?? hub }));
    }

    /**
     * What is at a path on the caller's PC. within: a folder setting's list; missing: it may be a path for a new file.
     * @param {string} at @param {{within?: string[]|null, missing?: boolean}} [o] @returns {Promise<Stat>}
     */
    async function stat(at, { within = null, missing = false } = {}) {
      there = true;
      const whose = fill(DEVICES_FILES_WHOSE_TEXT, { machine: device, hub });
      const s = await ask('files.stat', { path: at, ...(within ? { within } : {}) }).catch((e) => { throw /is not a full path/.test(errorText(e)) ? new FileProblem(`'${at}' is not a full path on '${device}'. ${whose}`) : e; });
      if (s.kind === 'none' && !missing) throw new FileProblem(`There is no '${at}' on '${device}'. ${whose}`);
      return s;
    }

    /** A file's bytes as stat saw it, piece by piece. @param {string} at @param {{size: number, modifiedAt: number}} s */
    async function* pieces(at, { size, modifiedAt }) {
      for (let offset = 0; offset < size;) {
        const bytes = Buffer.from(String((await ask('files.read', { path: at, offset, size, modifiedAt })).data ?? ''), 'base64');
        if (!bytes.length) throw new FileProblem(`'${at}' on '${device}' ended early.`, 'gateway');
        offset += bytes.length;
        yield bytes;
      }
    }

    /** @param {string} at @param {{size: number, modifiedAt: number}} s @param {string} to a file on the hub */
    async function copyTo(at, s, to) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      const out = await fs.promises.open(to, 'wx');
      try { for await (const bytes of pieces(at, s)) await out.write(bytes); } finally { await out.close(); }
    }

    /** What one call may bring over, as the tool's own limits are. */
    function room() {
      const blender = tool.endsWith('_blender');
      const maxFiles = blender ? BLENDER_FILES_MAX_COUNT : uploads.maxFiles;
      let files = 0;
      let bytes = 0;
      return (/** @type {number} */ size) => {
        files += 1;
        bytes += size;
        if (files > maxFiles) throw new FileProblem(blender ? fill(BLENDER_FILES_MAX_COUNT_TEXT, { what: 'files', max: maxFiles }) : `More than ${maxFiles} files is too many for one approval; split them into batches.`);
        if (blender && bytes > BLENDER_FILES_MAX_MB * MB) throw new FileProblem(fill(BLENDER_FILES_MAX_MB_TEXT, { what: 'files', max: BLENDER_FILES_MAX_MB }));
        const disk = fs.statfsSync(dataDir);
        if (size > disk.bavail * disk.bsize) throw new FileProblem(`There is not enough free space on '${hub}' for what ${tool} needs from '${device}'.`, 'user');
      };
    }

    /** A copy on the hub of the caller's file, or of a folder with what the tool takes from it. @param {string} at @param {(size: number) => void} take @returns {Promise<string>} */
    async function fetch(at, take) {
      const known = fetched.get(at);
      if (known) return known;
      const s = await stat(at);
      const name = at.split(/[\\/]+/).filter(Boolean).at(-1) ?? '';
      /** @type {{name: string, size: number, modifiedAt: number}[]} */
      let files = [{ name: '', size: s.size, modifiedAt: s.modifiedAt }];
      if (s.kind === 'folder') {
        const only = uploads.extensionsOf(tool);
        const { entries } = await ask('files.list', { path: at, deep: !only });
        files = entries.filter((/** @type {*} */ e) => e.kind === 'file' && (!only || only.includes(path.extname(e.name).toLowerCase())));
      } else if (s.kind !== 'file') throw new FileProblem(`'${at}' on '${device}' is neither a file nor a folder.`);
      for (const f of files) {
        take(f.size);
        try { safeRelative(`${name}${f.name ? `/${f.name}` : ''}`); } catch { throw new FileProblem(`'${name}${f.name ? `/${f.name}` : ''}' on '${device}' has a name that not every PC can keep. Rename it first.`); }
      }
      working.add(folder);
      const to = path.join(folder, String(fetched.size), name);
      const sep = s.path.includes('\\') ? '\\' : '/';
      if (s.kind === 'folder') fs.mkdirSync(to, { recursive: true });
      copies.set(to, at);
      fetched.set(at, to);
      for (const f of files) {
        progress?.(`Copying ${f.name || name} from '${device}'.`);
        const from = f.name ? [s.path, ...f.name.split('/')].join(sep) : s.path;
        const file = f.name ? path.join(to, ...f.name.split('/')) : to;
        if (f.name) copies.set(file, [at.replace(/[\\/]+$/, ''), ...f.name.split('/')].join(sep));
        await copyTo(from, f, file);
      }
      return to;
    }

    /**
     * A call's arguments as the tools on the hub take them (DEVICES_FILES_ARGUMENTS).
     * @param {Record<string, *>} given @returns {Promise<Record<string, *>>}
     */
    async function prepare(given) {
      const spec = /** @type {Record<string, {copied?: string[], projects?: string[]}>} */ (DEVICES_FILES_ARGUMENTS)[tool];
      if (!spec) return given;
      const args = structuredClone(given);
      const take = room();
      for (const p of spec.projects ?? []) {
        await eachPath(args, p, async (v) => {
          const at = device && !MACHINE_BEFORE.test(v.trim()) ? { machine: device, path: v } : where(v);
          if (at.machine) throw new FileProblem(fill(DEVICES_FILES_PROJECTS_ON_HUB_TEXT, { argument: p, path: at.path, machine: at.machine }));
          return at.path;
        });
      }
      for (const p of spec.copied ?? []) await eachPath(args, p, async (v) => { const at = where(v); return at.machine ? fetch(at.path, take) : at.path; });
      return args;
    }

    /**
     * Writes to the caller's PC: bytes, or a file of the hub, at a path its call names or in its app's results folder.
     * @param {string|Buffer} from @param {{path?: string, result?: string, overwrite?: boolean, folders?: boolean}} to @returns {Promise<string>} where it is there
     */
    async function write(from, to) {
      const bytes = typeof from === 'string' ? null : from;
      const file = typeof from === 'string' ? await fs.promises.open(from, 'r') : null;
      try {
        const size = bytes ? bytes.length : (await /** @type {fs.promises.FileHandle} */ (file).stat()).size;
        const { upload } = await ask('files.begin', { ...to, size });
        try {
          const hash = crypto.createHash('sha256');
          const buffer = bytes ? null : Buffer.allocUnsafe(Math.min(chunkBytes, size));
          for (let index = 0, at = 0; at < size; index++) {
            const piece = bytes ? bytes.subarray(at, at + chunkBytes) : /** @type {Buffer} */ (buffer).subarray(0, (await /** @type {fs.promises.FileHandle} */ (file).read(buffer, 0, Math.min(chunkBytes, size - at), at)).bytesRead);
            if (!piece.length) throw new FileProblem(`${from} got shorter while it was sent.`, 'gateway');
            hash.update(piece);
            await ask('files.put', { upload, index, data: piece.toString('base64') });
            at += piece.length;
          }
          there = true;
          return (await ask('files.finish', { upload, sha256: hash.digest('hex') })).path;
        } catch (e) {
          await devices.call(/** @type {string} */ (device), 'files.drop', { upload }, { quiet: true }).catch(() => {}); // the app gives it up by itself
          throw e;
        }
      } finally { await file?.close(); }
    }

    /** One file of the hub's results, in the caller's results folder. @param {string} file @returns {Promise<string>} */
    async function giveFile(file) {
      const key = `${device}|${file}`;
      const s = fs.statSync(file);
      const before = sent.get(key);
      if (before && before.size === s.size && before.mtimeMs === s.mtimeMs && (await ask('files.stat', { path: before.path })).size === s.size) return before.path;
      const to = await write(file, { result: path.relative(dataDir, file).split(path.sep).join('/'), overwrite: true });
      sent.set(key, { path: to, size: s.size, mtimeMs: s.mtimeMs });
      return to;
    }

    /**
     * A file or folder the gateway saved, on the caller's PC. An empty folder is not there: ''.
     * @param {string} from @returns {Promise<string>} its path there
     */
    async function give(from) {
      if (fs.statSync(from).isFile()) return giveFile(from);
      let at = '';
      for (const e of fs.readdirSync(from, { recursive: true, withFileTypes: true })) {
        if (!e.isFile()) continue;
        const file = path.join(e.parentPath, e.name);
        const to = await giveFile(file);
        at ||= to.slice(0, to.length - path.relative(from, file).length - 1);
      }
      return at;
    }

    /**
     * An answer as its caller needs it: what the gateway saved is on the caller's PC, its own paths are as it gave them, and it
     * says which PC they are on.
     * @param {ToolResult} result @returns {Promise<ToolResult>}
     */
    async function deliver(result) {
      if (!store || !result) return result;
      const all = `${(result.content ?? []).map((c) => c.text ?? '').join('\n')}\n${JSON.stringify(result.structuredContent ?? null)}`;
      const names = (/** @type {string} */ p) => all.includes(p) || all.includes(JSON.stringify(p).slice(1, -1));
      /** @type {[string, string|null][]} */
      const swap = [...[...onHub], ...[...copies].filter(([file]) => isInside(path.join(copiesDir, store.device), file))].filter(([p]) => names(p));
      let problem = '';
      let gave = false;
      for (const p of store.made) {
        if (!names(p) || !fs.existsSync(p)) continue;
        try {
          if (!can('files.begin')) throw new Error(`the Roblox Agent Gateway app on '${device}' is too old to take them. Update the app on that PC.`);
          const to = await give(p);
          gave ||= Boolean(to);
          swap.push([p, to || null]);
        } catch (e) { problem = fill(DEVICES_FILES_LEFT_ON_HUB_TEXT, { hub, machine: device, why: errorText(e) }); }
      }
      swap.sort((a, b) => b[0].length - a[0].length);
      const change = (/** @type {string} */ s) => {
        for (const [p, to] of swap) {
          if (s === p) return to;
          if (to && s.startsWith(p + path.sep)) return to + s.slice(p.length).split(path.sep).join(to.includes('\\') ? '\\' : '/');
        }
        // In the middle of a text: what follows the folder's path, up to a space or quote, is part of it.
        for (const [p, to] of swap) if (to) s = s.split(p).map((part, i) => (i ? to + part.replace(/^[\\/][^\s'"]*/, (rest) => rest.split(path.sep).join(to.includes('\\') ? '\\' : '/')) : part)).join('');
        return s;
      };
      const facts = { ...((there || gave) && !(problem && !gave && !there) ? { files_on: device } : {}), ...(problem ? { files_problem: problem } : {}) };
      const isObject = (/** @type {*} */ v) => v && typeof v === 'object' && !Array.isArray(v);
      let said = !Object.keys(facts).length;
      const content = (result.content ?? []).map((c) => {
        if (c.type !== 'text' || typeof c.text !== 'string') return c;
        /** @type {*} */
        let value;
        try { value = /^\s*[{[]/.test(c.text) ? JSON.parse(c.text) : undefined; } catch { /* plain text */ }
        if (value === undefined) return { ...c, text: change(c.text) ?? '' };
        if (said && !swap.length) return c;
        const changed = mapTexts(value, change);
        if (!said && isObject(changed)) { Object.assign(changed, facts); said = true; }
        return { ...c, text: JSON.stringify(changed) };
      });
      if (!said) content.push({ type: 'text', text: problem || `The files are on '${device}', the PC this agent runs on.` });
      const structured = isObject(result.structuredContent) ? { structuredContent: { ...mapTexts(result.structuredContent, change), ...facts } } : {};
      return { ...result, content, ...structured };
    }

    return {
      /** The paired PC the agent runs on, or null on the hub. */
      device, can, where, stat, ask, prepare, write, give, deliver,
      /** A whole file, for one the tool has a size limit for. @param {string} at @param {{size: number, modifiedAt: number}} s */
      async bytes(at, s) { const all = []; for await (const b of pieces(at, s)) all.push(b); return Buffer.concat(all); },
      /** Runs the call's work, so made() knows whom it is for. @template T @param {() => Promise<T>} work @returns {Promise<T>} */
      run: (work) => (store ? atWork.run(store, work) : work()),
      /** The call is over: its copies go, unless something it started still reads them. */
      end() {
        if (!working.delete(folder)) return;
        try { if (!inUse(folder)) drop(folder); } catch { /* still open: the next sweep */ }
      },
    };
  }

  return {
    name: 'files', forCall, sweep,
    start() {
      if (timer) return;
      sweep();
      timer = setInterval(sweep, DEVICES_FILES_SWEEP_MS);
      timer.unref?.();
    },
    stop() { if (timer) clearInterval(timer); timer = null; },
  };
}

/** @typedef {ReturnType<typeof createCallerFiles>} CallerFiles */
/** @typedef {ReturnType<CallerFiles['forCall']>} CallFiles */
