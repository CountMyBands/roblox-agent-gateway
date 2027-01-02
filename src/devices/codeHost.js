// @ts-check
// The code of this machine's projects and checkouts for a test run (docs/EVERY-PC.md step 2, docs/DEVICES.md "Code"): the
// app's end of the device link. The app freezes the code here with the hub's own code (features/scripted/sources.js): what
// the project uses, git's part of it included, copied at one moment. The hub then reads that copy, and the run goes on there
// as with a project of its own. The hub's side is features/scripted/codeThere.js.
//
//   code.start {format, code, name, project, inRepo?, change?, sourceDir?, stagedDir?, ref?, linkedRefs?, place?, from?, rules}
//                                   {format}: begins; project: a .project.json here; inRepo {file, origin}: instead, that file in
//                                   sourceDir's repo; place: true: with the place file the project names (placeFile.js), if any;
//                                   from: the PC of the agent, when it runs on another one: then files with sign-ins stay here (closedPlaces.js)
//   code.state {code, turn}         {doing, began, late?: {why, inMs}, done?: {size}, error?, fault?}: as soon as it changes, else
//                                   after DEVICES_FILES_ANSWER_HOLD_MS; turn: whether the run's turn in line has come
//   code.read {code, parts: [{file, offset, length}]}   {data}: those bytes one after another, gzip and base64. File 0 is
//                                   what the copy is (About), the others are its files in About's order
//   code.drop {code}                gives it up, or the hub has it all: the copy goes
//   code.game {project}             {text, place}: the game's own file for run_playtest beside a project file (null: it has none), and
//                                   the place file the project names: {file}, {error}, or null: none
//   code.git {project}              {commit, uncommitted}: the state of the checkout a project file is in; null: it is in none
//
// A source_dir or staged_dir is opened only when a call that one of this machine's own agents is making right now names it, as
// every file here (filesHost.js). A project is opened by its project file alone: this app already serves it with Rojo to
// whoever the hub lets sync it. The place file it names is taken wherever it is on this PC, and only a place file. Nothing here is written to but the app's own data folder, and files in that folder are never code.
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { Activity } from '../core/activity.js';
import { errorText, fill } from '../core/text.js';
import { PROJECT_FILE_NAME } from '../features/rojo/picker.js';
import { checkHostPath } from '../features/rojo/remote.js';
import { nodeFiles } from '../features/scripted/harness.js';
import { isIn } from '../features/scripted/layers.js';
import { placeFileFor, placeFileNamed } from '../features/scripted/placeFile.js';
import { gameFileOf } from '../features/scripted/placeRows.js';
import { createSources } from '../features/scripted/sources.js';
import { runGit } from '../features/scripted/gitSources.js';
import { readInsertFile } from '../features/transfer/insert.js';
import { createRegistry } from '../rules/catalog/index.js';
import { isPlaceFile } from '../machines/placeHost.js';
import { RuleRefusal } from '../rules/decision.js';
import { safeRelative } from './blenderHost.js';
import { DEVICES_CODE_FORMAT, DEVICES_CODE_RULES, DEVICES_FILES_ANSWER_HOLD_MS, DEVICES_FILES_NETWORK_TEXT, DEVICES_FILES_OWN_DATA_TEXT, DEVICES_LINK_CHUNK_BYTES, DEVICES_LINK_PIECES_ABANDONED_MS, DEVICES_SHARE_NO_LIST_TEXT } from '../constants/devices.js';
import { PLAYTESTS_SCRIPTED_PLACE_FILE_KIND_TEXT } from '../constants/playtests.js';

const pack = promisify(gzip);
/** The names the hub gives: a run's or a copy's id. */
const CODE_ID = /^[A-Za-z0-9_-]{1,128}$/; // not-a-rule: the shape of the ids the hub gives
/** What code.start takes. */
const ASKS = new Set(['format', 'code', 'name', 'project', 'inRepo', 'change', 'sourceDir', 'stagedDir', 'ref', 'linkedRefs', 'place', 'from', 'rules']);

/**
 * @typedef {Omit<import('../features/scripted/sources.js').Manifest, 'repo'|'files'|'format'> & {files: [string, string, number][]}} About
 *   a run's frozen code as it crosses: every path relative to the copy's folder, scripts' to the project file's, with '/'; files:
 *   each one's place, its content's hash and its bytes
 * @typedef {object} Code
 * @property {string} doing
 * @property {boolean} began     what it may open is settled, so the agent's call may end
 * @property {boolean} turn
 * @property {{why: string, readyAt: number}|null} late
 * @property {Buffer|null} about
 * @property {string[]} files    where each is here
 * @property {{error: string, fault: string}|null} failed
 * @property {(() => Promise<void>)|null} drop
 * @property {boolean} dropped
 * @property {number} last       when the hub last asked about it
 * @property {number} version    counted up with every change
 * @property {Set<() => void>} waiting
 */

/**
 * @param {{dataDir: string, files: Pick<import('./filesHost.js').FilesHost, 'touch'>, share?: Pick<import('./shareHost.js').ShareHost, 'closed'>|null, log?: (line: string) => void, git?: import('../features/scripted/gitSources.js').RunGit,
 *   holdMs?: number, chunkBytes?: number, now?: () => number}} o  files: what may be opened, and the first look at a folder; share: what is closed to agents on other PCs
 */
export function createCodeHost({ dataDir, files, share = null, log = () => {}, git = runGit, holdMs = DEVICES_FILES_ANSWER_HOLD_MS, chunkBytes = DEVICES_LINK_CHUNK_BYTES, now = Date.now }) {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const closedPlaces = (/** @type {string} */ from) => { if (!share) throw new Error(DEVICES_SHARE_NO_LIST_TEXT); return share.closed({ from }); };
  const sources = createSources({
    rules, activity, dataDir, git, closed: dataDir, closedPlaces,
    readModelFile: (file) => { try { return readInsertFile(file, { rules, activity, tool: 'run_playtest' }); } catch (e) { if (e instanceof RuleRefusal) return { error: e.message }; throw e; } },
  });
  /** @type {Map<string, Code>} */
  const codes = new Map();
  /** @type {NodeJS.Timeout|null} */
  let timer = null;
  // What an app that crashed left.
  void sources.sweep();

  /** @param {Code} c @param {Partial<Code>} [what] */
  const tell = (c, what = {}) => { Object.assign(c, what); c.version += 1; for (const wake of [...c.waiting]) wake(); };
  /** @param {string} id */
  const giveUp = (id) => {
    const c = codes.get(id);
    if (!c) return;
    codes.delete(id);
    c.dropped = true;
    tell(c);
    void c.drop?.().catch((e) => log(`could not delete the code of ${id}: ${errorText(e)}`));
    if (!codes.size && timer) { clearInterval(timer); timer = null; }
  };
  /** What the hub stopped asking about: it is gone, or the link is. */
  const sweep = () => { for (const [id, c] of codes) if (c.last < now() - DEVICES_LINK_PIECES_ABANDONED_MS) giveUp(id); };

  /** @param {*} v @returns {string} */
  const projectAt = (v) => {
    const at = checkHostPath(v, process.platform === 'win32' ? 'windows' : 'mac');
    if (!PROJECT_FILE_NAME.test(path.basename(at))) throw new Error(`not a .project.json or .project.jsonc file: ${at}`);
    return at;
  };
  /** @param {*} v */
  const codeOf = (v) => { const c = codes.get(String(v ?? '')); if (!c) throw new Error('no such code: it was given up'); c.last = now(); return c; };
  const text = (/** @type {*} */ v) => (v === undefined || v === null ? null : String(v));

  /**
   * The place file a project here names, when it is there and may be opened. What the name leads to has to be a place file too:
   * the note comes with the repo, and so may a link. @param {string} projectPath @returns {Promise<{file: string}|{error: string}|null>}
   */
  async function placeOf(projectPath) {
    const project = { name: '', projectPath };
    const named = placeFileNamed(project, nodeFiles);
    if (!named || 'error' in named) return named;
    if (/^[\\/]{2}/.test(named.file)) return { error: fill(DEVICES_FILES_NETWORK_TEXT, { path: named.file }) };
    // A folder that is not there has no place file, which is said below.
    try { await files.touch(path.dirname(named.file)); } catch (e) { if (fs.existsSync(path.dirname(named.file))) return { error: errorText(e) }; }
    const found = placeFileFor({ project, files: nodeFiles });
    if (!found || 'error' in found) return found;
    const real = await fs.promises.realpath(found.file);
    if (!isPlaceFile(real)) return { error: fill(PLAYTESTS_SCRIPTED_PLACE_FILE_KIND_TEXT, { file: real }) };
    if (isIn(await fs.promises.realpath(dataDir).catch(() => path.resolve(dataDir)), real)) return { error: fill(DEVICES_FILES_OWN_DATA_TEXT, { path: real }) };
    return found;
  }

  /** @param {string} id @param {Code} c @param {*} p */
  async function freeze(id, c, p) {
    const halt = () => { if (c.dropped) throw new Error('given up'); };
    const [sourceDir, stagedDir] = [text(p.sourceDir), text(p.stagedDir)];
    // The first look into each folder, on a thread of its own: a Mac may ask a person to click Allow, and holds whoever looks.
    for (const dir of [sourceDir, stagedDir]) if (dir) await files.touch(dir, { named: true });
    const project = p.inRepo ? await sources.projectIn(String(sourceDir), safeRelative(p.inRepo.file)) : projectAt(p.project);
    await files.touch(path.dirname(project));
    const place = p.place === true ? await placeOf(project) : null;
    if (place && 'error' in place) throw Object.assign(new Error(place.error), { fault: 'yours' });
    if (place && p.from) closedPlaces(String(p.from)).check(await fs.promises.realpath(place.file));
    halt();
    tell(c, { began: true });
    /** @type {() => void} */
    let wake = () => {};
    const frozen = await sources.freeze({
      id, project: { name: String(p.name ?? path.basename(project)), projectPath: project }, origin: text(p.inRepo?.origin),
      change: Array.isArray(p.change) ? p.change.map(String) : null, sourceDir, stagedDir, ref: text(p.ref), linkedRefs: p.linkedRefs ?? null, localPlace: place?.file ?? null, askedFrom: text(p.from),
      halt, say: (doing) => tell(c, { doing }),
      line: {
        join: (why, readyAt) => { if (c.late?.why !== why || c.late.readyAt !== readyAt) tell(c, { late: { why, readyAt } }); },
        up: () => c.turn,
        rest: async (ms) => {
          const t = setTimeout(() => wake(), ms);
          await new Promise((resolve) => { wake = () => resolve(undefined); c.waiting.add(wake); });
          c.waiting.delete(wake);
          clearTimeout(t);
        },
      },
    });
    c.drop = frozen.drop;
    if (c.dropped) return void await frozen.drop();
    await frozen.whole;
    const { manifest: m, dir } = frozen;
    const slashed = (/** @type {string} */ at) => at.split(path.sep).join('/');
    c.files = m.files.map(([rel]) => path.join(dir, rel));
    const { repo, format: _, ...rest } = m;
    /** @type {About} */
    const about = {
      ...rest, repoDir: slashed(m.repoDir), projectFile: slashed(m.projectFile), models: m.models.map((x) => ({ ...x, kept: slashed(x.kept) })), place: m.place && { ...m.place, kept: slashed(m.place.kept) },
      scripts: m.scripts.map(([hash, at]) => [hash, at.map((a) => slashed(path.relative(repo, a)))]),
      files: await Promise.all(m.files.map(async ([rel, hash], i) => /** @type {[string, string, number]} */ ([slashed(rel), hash, (await fs.promises.stat(c.files[i])).size]))),
    };
    tell(c, { about: Buffer.from(JSON.stringify(about)) });
  }

  return {
    /** What the hub may ask, by method (client.js METHODS). @type {Record<string, (p: *) => Promise<*>>} */
    methods: {
      async 'code.start'(p) {
        const id = String(p.code ?? '');
        if (!CODE_ID.test(id)) throw new Error('not a name the hub gives');
        if (codes.has(id)) throw new Error('that code is being read already');
        // The hub sees which of the two is older, and stops.
        if (p.format !== DEVICES_CODE_FORMAT) return { format: DEVICES_CODE_FORMAT };
        const unknown = Object.keys(p).find((name) => !ASKS.has(name));
        if (unknown) throw new Error(`the app there does not know '${unknown}'`);
        // The hub's settings count for its runs, wherever their code is.
        rules.useValues({ global: Object.fromEntries(DEVICES_CODE_RULES.filter((r) => p.rules?.[r] !== undefined).map((r) => [r, p.rules[r]])) });
        /** @type {Code} */
        const c = { doing: '', began: false, turn: false, late: null, about: null, files: [], failed: null, drop: null, dropped: false, last: now(), version: 0, waiting: new Set() };
        codes.set(id, c);
        timer ??= setInterval(sweep, DEVICES_LINK_PIECES_ABANDONED_MS);
        timer.unref?.();
        freeze(id, c, p).catch((e) => tell(c, { failed: { error: errorText(e), fault: /** @type {*} */ (e)?.fault ?? 'yours' } }));
        return { format: DEVICES_CODE_FORMAT };
      },
      async 'code.state'(p) {
        const c = codeOf(p.code);
        const told = Number(p.version) || 0;
        if (c.turn !== (p.turn === true)) { c.turn = p.turn === true; for (const wake of [...c.waiting]) wake(); }
        if (c.version <= told && !c.about && !c.failed) {
          /** @type {() => void} */
          let wake = () => {};
          const t = setTimeout(() => wake(), holdMs);
          await new Promise((resolve) => { wake = () => resolve(undefined); c.waiting.add(wake); });
          c.waiting.delete(wake);
          clearTimeout(t);
        }
        return { version: c.version, doing: c.doing, began: c.began, ...(c.late ? { late: { why: c.late.why, inMs: c.late.readyAt - Date.now() } } : {}), ...(c.about ? { done: { size: c.about.length } } : {}), ...(c.failed ?? {}) };
      },
      async 'code.read'(p) {
        const c = codeOf(p.code);
        if (!c.about) throw new Error('the code is not all there yet');
        /** @type {Buffer[]} */
        const out = [];
        let room = chunkBytes;
        for (const part of Array.isArray(p.parts) ? p.parts : []) {
          const [file, offset, length] = [Number(part.file), Number(part.offset), Number(part.length)];
          if (![file, offset, length].every((n) => Number.isSafeInteger(n) && n >= 0) || file > c.files.length || length > room) throw new Error('not a part of the code');
          room -= length;
          if (file === 0) { out.push(c.about.subarray(offset, offset + length)); continue; }
          const handle = await fs.promises.open(c.files[file - 1]);
          try { const bytes = Buffer.allocUnsafe(length); out.push(bytes.subarray(0, (await handle.read(bytes, 0, length, offset)).bytesRead)); } finally { await handle.close(); }
        }
        return { data: (await pack(Buffer.concat(out))).toString('base64') };
      },
      async 'code.drop'(p) { giveUp(String(p.code ?? '')); return {}; },
      async 'code.game'(p) {
        const project = projectAt(p.project);
        await files.touch(path.dirname(project));
        return { place: await placeOf(project), text: await fs.promises.readFile(gameFileOf(path.dirname(project)), 'utf8').catch((e) => { if (e?.code === 'ENOENT') return null; throw e; }) };
      },
      async 'code.git'(p) {
        const dir = path.dirname(projectAt(p.project));
        await files.touch(dir);
        const [head, status] = await Promise.all([git(['-C', dir, 'rev-parse', '--short', 'HEAD']), git(['-C', dir, 'status', '--porcelain'])]);
        if (head.code !== 0 || status.code !== 0) return { commit: null, uncommitted: null };
        return { commit: head.stdout.toString('utf8').trim(), uncommitted: status.stdout.toString('utf8').split(/\r?\n/).filter(Boolean).length };
      },
    },
    /** Gives up what the hub stopped asking about (it runs by itself while there is any). */ sweep,
    close() { for (const id of [...codes.keys()]) giveUp(id); },
  };
}

/** @typedef {ReturnType<typeof createCodeHost>} CodeHost */
