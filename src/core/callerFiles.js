// @ts-check
// Whose disk a path is on (docs/EVERY-PC.md "A path is the caller's"). An agent's path is on the PC it runs on, and
// '<machine>:<path>' is on that machine. This is the one place that decides it, for every gateway tool:
//
//   before a call   paths of an agent on a paired PC (DEVICES_FILES_ARGUMENTS) are fetched from its app (files.*, over the
//                   device link) into <data>/from-machines, and the tool works on that copy, as on any file of the hub
//   during a call   insert_instance, search_place_file and save_image read and write on the caller's PC through callCtx.files;
//                   run_playtest and rojo_project ask it whose folder one is (where), and use it there
//   after a call    what the gateway saved for it (callAtWork.js made()) is sent to the results folder of the caller's app, and the
//                   answer names it there; a copy goes once nothing needs it
//
// Another PC's disk is read only through devices/shareHost.js, the hub's own included: there the checks for files with sign-ins
// are (devices/closedPlaces.js), on the PC that has the file. The hub tells each app what of its files other PCs may have (tell).
//
// Which PC the caller is on comes from its MCP session, never from an argument. An agent on the hub notices none of this:
// its paths are the hub's, and '<hub>:' before one changes nothing.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { RuleRefusal } from '../rules/decision.js';
import { errorText } from '../machines/backend.js';
import { safeRelative } from '../devices/blenderHost.js';
import { plain, realOf } from '../devices/realPath.js';
import { createShareHost } from '../devices/shareHost.js';
import { isInside } from '../features/transfer/insert.js';
import { atWork, copies } from './callAtWork.js';
import { fill } from './text.js';
import { IMAGES_FOLDER, RECORDINGS_FOLDER } from '../constants/capture.js';
import { BLENDER_FILES_MAX_COUNT, BLENDER_FILES_MAX_COUNT_TEXT, BLENDER_FILES_MAX_MB, BLENDER_FILES_MAX_MB_TEXT, BLENDER_RESULTS_FOLDER } from '../constants/blender.js';
import {
  DEVICES_FILES_APP_TOO_OLD_TEXT, DEVICES_FILES_ARGUMENTS, DEVICES_FILES_COPIES_FOLDER, DEVICES_FILES_LEFT_ON_HUB_TEXT,
  DEVICES_FILES_OTHER_PC_TEXT, DEVICES_FILES_SWEEP_MS,
  DEVICES_FILES_WHOSE_TEXT, DEVICES_LINK_CHUNK_BYTES, DEVICES_SHARE_IN_FOLDER_TEXT, DEVICES_SHARE_KINDS,
} from '../constants/devices.js';
import { PLAYTESTS_SCRIPTED_ANSWERS_SUBDIR } from '../constants/playtests.js';
import { UPLOADS_LIMITS_IMAGE_EXTENSIONS } from '../constants/uploads.js';
import { TRANSFER_RELAY_FOLDER, TRANSFER_RELAY_TTL_HOURS, TRANSFER_SAVED_FOLDER } from '../constants/transfer.js';

/**
 * @typedef {import('./text.js').ToolResult} ToolResult
 * @typedef {{path: string, kind: 'file'|'folder'|'other'|'none', size: number, modifiedAt: number, inside?: boolean}} Stat  path: where it really is
 * @typedef {{machine: string|null, path: string}} Where  machine: the PC it is read on, through its app or shareHost.js; null: the hub's own disk, as the tools open it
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
 *   projects?: () => {folderPath: string, host?: string|null}[], uploads?: {extensionsOf: (tool: string) => string[]|null, maxFiles: number}, chunkBytes?: number,
 * }} o  inUse: whether something a call started still reads files in a folder; projects: the registered Rojo projects; uploads: what a folder of an upload tool is read for
 */
export function createCallerFiles({ rules, activity, router, devices, dataDir, inUse, projects = () => [], uploads = { extensionsOf: () => null, maxFiles: Infinity }, chunkBytes = DEVICES_LINK_CHUNK_BYTES }) {
  const copiesDir = path.join(dataDir, DEVICES_FILES_COPIES_FOLDER);
  /** Where the gateway's own results are: what another PC may read of the data folder, and what its copies there are kept as long as. */
  const results = [
    { folder: IMAGES_FOLDER, days: () => Number(rules.get('data.images.keepDays')) },
    { folder: PLAYTESTS_SCRIPTED_ANSWERS_SUBDIR, days: () => Number(rules.get('data.images.keepDays')) },
    { folder: RECORDINGS_FOLDER, days: () => Number(rules.get('data.recordings.keepDays')) },
    { folder: BLENDER_RESULTS_FOLDER, days: () => Number(rules.get('data.blender.keepDays')) },
    { folder: `${TRANSFER_RELAY_FOLDER}/${TRANSFER_SAVED_FOLDER}`, days: () => Math.ceil(TRANSFER_RELAY_TTL_HOURS / HOURS_IN_DAY) },
  ];
  /** What other PCs may have of a machine's files: the hub's settings about it. @param {string} machine @returns {import('../devices/closedPlaces.js').SharedList} */
  const listFor = (machine) => ({
    off: [...router.backends.keys()].filter((m) => /** @type {string[]} */ (rules.get('devices.files.noReading', { machine: m })).includes(machine)),
    readAnyway: /** @type {string[]} */ (rules.get('devices.files.readAnyway', { machine })),
    closedFolders: /** @type {string[]} */ (rules.get('devices.files.closedFolders', { machine })),
    closedNames: /** @type {string[]} */ (rules.get('devices.files.closedNames', { machine })),
    projects: projects().filter((p) => (p.host ?? router.hub()) === machine).map((p) => p.folderPath),
  });
  /** The hub's own disk for agents on other PCs. */
  const hubDisk = createShareHost({ dataDir, results: results.map((r) => path.join(dataDir, ...r.folder.split('/'))), list: () => listFor(router.hub()), chunkBytes });
  /** What each app has heard, and the telling at work; problem: why it didn't hear the newest. @type {Map<string, {said: string, work: Promise<void>, problem: string}>} */
  const heard = new Map();

  /** Tells an app what of its files other PCs may have, when that is not what it heard last. One after another, so the newest is the last. @param {string} machine */
  function tell(machine) {
    if (!devices.offers(machine, 'share.rules').ok) return;
    const h = heard.get(machine) ?? { said: '', work: Promise.resolve(), problem: '' };
    heard.set(machine, h);
    h.work = h.work.then(async () => {
      const list = listFor(machine);
      const text = JSON.stringify(list);
      if (heard.get(machine) !== h || h.said === text) return;
      h.said = '';
      await devices.call(machine, 'share.rules', list, { quiet: true });
      h.said = text;
      h.problem = '';
    }).catch((e) => { h.problem = errorText(e); activity.event({ type: 'files', machine, message: `'${machine}' did not hear which PCs may read its files: ${errorText(e)}` }); });
  }
  /** The same, for a request that counts on it: a project that was added or taken away since, and a telling that failed. @param {string} machine */
  async function told(machine) {
    tell(machine);
    const h = heard.get(machine);
    await h?.work;
    if (h?.problem) throw new Error(h.problem);
  }
  const tellAll = () => { for (const b of router.enabled()) if (b.remote) tell(b.id); };
  /** Stops here when the user turned reading off for the agent's PC and the one that has the file. @param {string} from @param {string} machine @param {string} at @param {string} what */
  function mayRead(from, machine, at, what) {
    const rule = 'devices.files.noReading';
    if (/** @type {string[]} */ (rules.get(rule, { machine: from })).includes(machine)) throw new RuleRefusal(activity.decide({ rule, action: 'refuse', machine: from, summary: `Refused ${what} from '${from}': ${at} is on '${machine}'`, detail: { device: from, machine, path: at, tool: what } }));
  }
  /** @type {() => void} */
  let unsubscribe = () => {};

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
    tellAll();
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
    /** Paths on other PCs this call named, as its answer should say them. @type {Map<string, string>} */
    const onHub = new Map();
    /** Whether the answer speaks of files on the caller's PC. */
    let there = false;

    const can = (method = 'files.stat') => device !== null && devices.offers(device, method).ok;

    /** The PC the agent runs on. */
    const here = /** @type {string} */ (device ?? hub);
    /** @param {string} machine @param {string} method @param {*} params */
    const send = (machine, method, params) => (machine === hub ? hubDisk.methods[method](params) : devices.call(machine, method, params));

    /** One request to a PC's app; a request it still works on (a Mac waits for a click on Allow) is asked for again. @param {string} method @param {*} params @param {string} [machine] @returns {Promise<*>} */
    async function ask(method, params, machine = here) {
      const id = crypto.randomBytes(ID_BYTES).toString('hex');
      for (let first = true; ; first = false) {
        if (signal?.aborted) throw new FileProblem('The call was cancelled.');
        /** @type {*} */
        let got;
        try { got = await send(machine, method, first ? { ...params, ask: id } : { ask: id }); } catch (e) {
          // What the app answered is about the path; no answer at all is not the agent's fault.
          throw new FileProblem(`${errorText(e)}${errorText(e).includes(`'${machine}'`) ? '' : ` (on '${machine}'${machine === device ? ', the PC this agent runs on' : ''})`}`, /** @type {*} */ (e)?.name === 'NotConnected' || /did not answer/.test(errorText(e)) ? 'gateway' : 'yours');
        }
        if (!got?.waiting) return got;
        progress?.(got.why ?? `Waiting for the disk of '${machine}'.`);
      }
    }

    /** Every request about another PC's file: looked at anew each time, so turning a pair off stops a file on its way. @param {Where} at @param {string} method @param {*} params */
    const askOther = (at, method, params) => { mayRead(here, /** @type {string} */ (at.machine), at.path, tool); return ask(method, { ...params, from: here }, /** @type {string} */ (at.machine)); };

    /** Uses of other PCs' files that are in the Activity already. @type {Set<string>} */
    const noted = new Set();
    /** @param {string} machine @param {string} at @param {boolean} [write] */
    function note(machine, at, write = false) {
      const message = `${tool}: an agent on '${here}'${router.clients.nameOf(session) ? ` (${router.clients.nameOf(session)})` : ''} ${write ? 'writes' : 'reads'} ${at} on '${machine}'`;
      if (!noted.has(message)) activity.event({ type: 'files', machine, message });
      noted.add(message);
    }

    /** A path on the hub that a tool opens there itself, for an agent on another PC: a folder of code, or a file it writes. @param {string} at @param {boolean} write */
    function onHubDisk(at, write) {
      if (!write) mayRead(here, /** @type {string} */ (hub), at, tool);
      else if (rules.get('devices.canWriteOtherFiles', { machine: here }) !== true) throw new RuleRefusal(activity.decide({ rule: 'devices.canWriteOtherFiles', action: 'refuse', machine: here, summary: `Refused ${tool} from '${here}': ${at} is on '${hub}'`, detail: { device: here, machine: hub, path: at, tool } }));
      try {
        const [full, real] = [plain(at), realOf(at)];
        hubDisk.closed({ writing: write }).check(real, at);
        for (const p of [full, real]) onHub.set(p, `${hub}:${p}`);
        note(/** @type {string} */ (hub), real, write);
        return full;
      } catch (e) { throw new FileProblem(`${errorText(e)} (on '${hub}')`); }
    }

    /**
     * Whose disk a path is on. The hub's own comes back as the tools take it. inPlace: a folder whose code is used where it is, or one of
     * the gateway's own pictures; any other file of another PC is read through stat, bytes, copy, search and take.
     * @param {*} given @param {{write?: boolean, inPlace?: boolean}} [o] @returns {Where}
     */
    function where(given, { write = false, inPlace = false } = {}) {
      const text = String(given ?? '').trim();
      const m = MACHINE_BEFORE.exec(text);
      const rest = m ? text.slice(m[0].length) : text;
      const machine = m?.[1] ?? device ?? hub;
      if (machine === device && device) {
        if (!can()) throw new FileProblem(fill(DEVICES_FILES_APP_TOO_OLD_TEXT, { path: rest, machine: device }), 'user');
        return { machine: device, path: rest };
      }
      if (machine === hub && (!device || write || inPlace)) return { machine: null, path: !device ? rest : onHubDisk(rest, write) };
      if (machine === hub) { mayRead(here, machine, rest, tool); return { machine, path: rest }; }
      if (!router.backends.has(machine)) throw new FileProblem(`There is no machine '${machine}'. The machines are ${[...router.backends.keys()].join(', ')}.`);
      throw new FileProblem(fill(DEVICES_FILES_OTHER_PC_TEXT, { path: rest, machine, here: device ?? hub }));
    }

    /**
     * What is at a path on the caller's PC or another. within: a folder setting's list; missing: it may be a path for a new file.
     * @param {Where} at @param {{within?: string[]|null, missing?: boolean}} [o] @returns {Promise<Stat>}
     */
    async function stat(at, { within = null, missing = false } = {}) {
      const own = at.machine === device;
      there ||= own;
      const whose = own ? ` ${fill(DEVICES_FILES_WHOSE_TEXT, { machine: device, hub })}` : '';
      const asked = { path: at.path, ...(within ? { within } : {}) };
      const s = await (own ? ask('files.stat', asked) : askOther(at, 'share.stat', asked)).catch((e) => { throw /is not a full path/.test(errorText(e)) ? new FileProblem(`'${at.path}' is not a full path on '${at.machine}'.${whose}`) : e; });
      if (!own) note(/** @type {string} */ (at.machine), s.path);
      if (s.kind === 'none' && !missing) throw new FileProblem(`There is no '${at.path}' on '${at.machine}'.${whose}`);
      return s;
    }

    /**
     * Another PC's file, checked and opened there, for as long as the work with it takes.
     * @template T @param {Where} at @param {readonly string[]|null} kinds @param {(f: {file: string, size: number, modifiedAt: number}) => Promise<T>} work @returns {Promise<T>}
     */
    async function opened(at, kinds, work) {
      const f = await askOther(at, 'share.open', { path: at.path, ...(kinds ? { kinds } : {}) });
      try { return await work(f); } finally { await send(/** @type {string} */ (at.machine), 'share.close', { file: f.file }).catch(() => {}); } // it is given up there by itself
    }

    /** What a PC hands over in pieces, until it is all there. @param {number} size @param {(offset: number) => Promise<*>} next @param {(bytes: Buffer) => unknown} take @param {string} what */
    async function inPieces(size, next, take, what) {
      for (let offset = 0; offset < size;) {
        const bytes = Buffer.from(String((await next(offset)).data ?? ''), 'base64');
        if (!bytes.length) throw new FileProblem(`${what} ended early.`, 'gateway');
        offset += bytes.length;
        await take(bytes);
      }
    }

    /** A file's bytes as stat saw it, piece by piece. @param {Where} at @param {{size: number, modifiedAt: number}} s @param {(bytes: Buffer) => unknown} take @param {readonly string[]|null} [kinds] */
    async function read(at, { size, modifiedAt }, take, kinds = null) {
      const what = `'${at.path}' on '${at.machine}'`;
      if (at.machine === device) return inPieces(size, (offset) => ask('files.read', { path: at.path, offset, size, modifiedAt }), take, what);
      return opened(at, kinds, (f) => {
        if (f.size !== size || f.modifiedAt !== modifiedAt) throw new FileProblem(`${what} was changed while it was read. Try again.`);
        return inPieces(size, (offset) => askOther(at, 'share.read', { file: f.file, offset }), take, what);
      });
    }

    /** What is in a saved place or model file (src/places). @param {Where} at @param {*} query @param {{kinds: readonly string[]}} o */
    const search = (at, query, { kinds }) => (at.machine === device ? ask('files.search', { path: at.path, query }) : opened(at, kinds, (f) => askOther(at, 'share.search', { file: f.file, query })));

    /** Instances of a saved place or model file, as a model. @param {Where} at @param {string[]} paths @param {{kinds: readonly string[], check: (size: number) => void}} o @returns {Promise<*>} */
    async function takeOut(at, paths, { kinds, check }) {
      const own = at.machine === device;
      /** @param {*} taken */
      const bring = async ({ piece, size, ...about }) => {
        try {
          check(size);
          /** @type {Buffer[]} */
          const all = [];
          await inPieces(size, (offset) => (own ? ask('files.piece', { piece, offset }) : askOther(at, 'share.piece', { piece, offset })), (b) => all.push(b), 'the piece');
          return { bytes: Buffer.concat(all), ...about };
        } finally { await send(/** @type {string} */ (at.machine), own ? 'files.drop' : 'share.close', { piece }).catch(() => {}); } // its app gives it up by itself
      };
      return own ? bring(await ask('files.take', { path: at.path, paths })) : opened(at, kinds, async (f) => bring(await askOther(at, 'share.take', { file: f.file, paths })));
    }

    /** @param {Where} at @param {{size: number, modifiedAt: number}} s @param {string} to a file on the hub @param {readonly string[]|null} kinds */
    async function copyTo(at, s, to, kinds) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      const out = await fs.promises.open(to, 'wx');
      try { await read(at, s, (bytes) => out.write(bytes), kinds); } finally { await out.close(); }
    }

    /** What one call may bring over, as the tool's own limits are. */
    function room() {
      const blender = tool.endsWith('_blender');
      const maxFiles = blender ? BLENDER_FILES_MAX_COUNT : uploads.extensionsOf(tool) ? uploads.maxFiles : Infinity;
      let files = 0;
      let bytes = 0;
      return (/** @type {number} */ size, /** @type {string|null} */ machine = device) => {
        files += 1;
        bytes += size;
        if (files > maxFiles) throw new FileProblem(blender ? fill(BLENDER_FILES_MAX_COUNT_TEXT, { what: 'files', max: maxFiles }) : `More than ${maxFiles} files is too many for one approval; split them into batches.`);
        if (blender && bytes > BLENDER_FILES_MAX_MB * MB) throw new FileProblem(fill(BLENDER_FILES_MAX_MB_TEXT, { what: 'files', max: BLENDER_FILES_MAX_MB }));
        const disk = fs.statfsSync(dataDir);
        if (size > disk.bavail * disk.bsize) throw new FileProblem(`There is not enough free space on '${hub}' for what ${tool} needs from '${machine}'.`, 'user');
      };
    }

    /**
     * A copy on the hub of a file on the caller's PC or another, or of a folder with what the tool takes from it.
     * @param {Where} at @param {(size: number, machine: string|null) => void} take @param {readonly string[]|null} [kinds] the only kinds of file it may be @param {number} [most] more files than that are too many @param {string|null} [one] the argument, when it takes one file and no folder @returns {Promise<string>}
     */
    async function fetch(at, take, kinds = null, most = Infinity, one = null) {
      /** The path as the caller writes it. */
      const shown = at.machine === device ? at.path : `${at.machine}:${at.path}`;
      const known = fetched.get(shown);
      if (known) return known;
      const s = await stat(at);
      const name = at.path.split(/[\\/]+/).filter(Boolean).at(-1) ?? '';
      /** @type {{name: string, size: number, modifiedAt: number}[]} */
      let files = [{ name: '', size: s.size, modifiedAt: s.modifiedAt }];
      if (one && s.kind === 'folder') throw new FileProblem(`'${at.path}' on '${at.machine}' is a folder, and ${one} takes one file.`);
      if (s.kind === 'folder') {
        const only = uploads.extensionsOf(tool);
        const list = { path: at.path, deep: !only };
        const { entries } = await (at.machine === device ? ask('files.list', list) : askOther(at, 'share.list', { ...list, ...(!only && most < Infinity ? { most } : {}) }));
        files = entries.filter((/** @type {*} */ e) => (e.kind === 'file' || e.kind === 'closed') && (!only || only.includes(path.extname(e.name).toLowerCase())));
        const closed = files.find((/** @type {*} */ e) => e.kind === 'closed');
        if (closed) throw new FileProblem(fill(DEVICES_SHARE_IN_FOLDER_TEXT, { name: closed.name, path: at.path, machine: at.machine }));
      } else if (s.kind !== 'file') throw new FileProblem(`'${at.path}' on '${at.machine}' is neither a file nor a folder.`);
      for (const f of files) {
        take(f.size, at.machine);
        try { safeRelative(`${name}${f.name ? `/${f.name}` : ''}`); } catch { throw new FileProblem(`'${name}${f.name ? `/${f.name}` : ''}' on '${at.machine}' has a name that not every PC can keep. Rename it first.`); }
      }
      working.add(folder);
      const to = path.join(folder, String(fetched.size), name);
      const sep = s.path.includes('\\') ? '\\' : '/';
      if (s.kind === 'folder') fs.mkdirSync(to, { recursive: true });
      copies.set(to, shown);
      fetched.set(shown, to);
      for (const f of files) {
        progress?.(`Copying ${f.name || name} from '${at.machine}'.`);
        const from = f.name ? [s.path, ...f.name.split('/')].join(sep) : s.path;
        const file = f.name ? path.join(to, ...f.name.split('/')) : to;
        if (f.name) copies.set(file, [shown.replace(/[\\/]+$/, ''), ...f.name.split('/')].join(sep));
        await copyTo({ machine: at.machine, path: from }, f, file, kinds);
      }
      return to;
    }
    /** A copy on the hub of a folder on the caller's PC that a tool's own work asks for. @param {Where} at @returns {Promise<string>} */
    const copy = (at) => fetch(at, room());

    /**
     * A call's arguments as the tools on the hub take them (DEVICES_FILES_ARGUMENTS).
     * @param {Record<string, *>} given @returns {Promise<Record<string, *>>}
     */
    async function prepare(given) {
      const spec = /** @type {Record<string, {copied: string[]}>} */ (DEVICES_FILES_ARGUMENTS)[tool];
      if (!spec) return given;
      const args = structuredClone(given);
      const take = room();
      for (const p of spec.copied) {
        const kinds = p.endsWith('.icon') ? UPLOADS_LIMITS_IMAGE_EXTENSIONS : /** @type {Record<string, readonly string[]>} */ (DEVICES_SHARE_KINDS)[p] ?? uploads.extensionsOf(tool);
        await eachPath(args, p, async (v) => { const at = where(v); return at.machine ? fetch(at, take, kinds, tool.endsWith('_blender') ? BLENDER_FILES_MAX_COUNT : Infinity, /(_file|\.icon)$/.test(p) ? p.split('.').at(-1) : null) : at.path; });
      }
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
      device, can, where, search,
      /** @type {typeof stat} */
      async stat(at, o) {
        const s = await stat(at, o);
        if (at.machine !== device) for (const p of [at.path, s.path]) onHub.set(path.normalize(p), `${at.machine}:${path.normalize(p)}`);
        return s;
      }, take: takeOut, copy, prepare, write, give, deliver,
      /** A whole file, for one the tool has a size limit for. @param {Where} at @param {{size: number, modifiedAt: number}} s @param {{kinds?: readonly string[]}} [o] */
      async bytes(at, s, { kinds } = {}) {
        /** @type {Buffer[]} */
        const all = [];
        await read(at, s, (b) => all.push(b), kinds);
        return Buffer.concat(all);
      },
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
    /** An app connected: it hears everything again, as it kept nothing. @param {string} machine */
    connected(machine) { heard.delete(machine); tell(machine); },
    /** What of the hub's disk is closed to an agent on another PC, for the code of a run. @param {string} from */
    closedPlaces: (from) => hubDisk.closed({ from }),
    /** For the code of a run; on: null is the hub. @param {string} from @param {string|null} on @param {string} at */
    mayRead: (from, on, at) => mayRead(from, on ?? router.hub(), at, 'a test run'),
    told,
    start() {
      if (timer) return;
      unsubscribe = rules.onValues?.(tellAll) ?? (() => {});
      sweep();
      timer = setInterval(sweep, DEVICES_FILES_SWEEP_MS);
      timer.unref?.();
    },
    stop() { if (timer) clearInterval(timer); timer = null; unsubscribe(); hubDisk.close(); },
  };
}

/** @typedef {ReturnType<typeof createCallerFiles>} CallerFiles */
/** @typedef {ReturnType<CallerFiles['forCall']>} CallFiles */
