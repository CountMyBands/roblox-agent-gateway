// @ts-check
// The code a run_playtest run tests, frozen once. Before anything opens, everything the game's Rojo project can deliver
// (and the PlayTest harness and tests) is copied into a folder of the run's own under the data folder; every copy of
// the run, its test list, its tests and its harness come from there, whatever happens to the project folder meanwhile.
//
//   freeze()   plans what the project uses (its $paths, projects inside them, their .meta.json files, the PlayTest
//              folders), copies it, then looks again until one look finds nothing changed since the one before: only
//              then did every file hold what was copied at one moment. A folder that keeps changing past
//              playtests.scripted.settleSeconds ends the run untested, naming the files.
//   layers     where files are read from: this PC's disk (diskLayer), or a commit with some files from disk
//              (gitSources.js: change, source_dir, staged_dir and ref). Links are followed, so the copy holds real files only.
//   the copy   keeps every file's place relative to the others, so the project's own relative paths work in it.
//   there      code on a paired PC is frozen by its app (devices/codeHost.js) and comes here as it was frozen (codeThere.js);
//              from there on it is a run's export like any other.
//
// No source folder is ever written to. Files with the same content are stored once (hard links), all exports together
// stay under playtests.scripted.exportsMaxMb, and an export is deleted when its run ends or, after a crash, at start.
import { createHash, randomInt } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  PLAYTESTS_SCRIPTED_EXPORTS_FULL_TEXT, PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR, PLAYTESTS_SCRIPTED_EXPORT_MARKER_MIN,
  PLAYTESTS_SCRIPTED_KEPT_CODE_LOST_TEXT, PLAYTESTS_SCRIPTED_KEPT_FORMAT, PLAYTESTS_SCRIPTED_KEPT_FORMAT_PLAIN, PLAYTESTS_SCRIPTED_EXPORT_LATE_PAUSE_MS, PLAYTESTS_SCRIPTED_EXPORT_SETTLE_PAUSE_MS, PLAYTESTS_SCRIPTED_LAYOUT_FILES, PLAYTESTS_SCRIPTED_LAYOUT_HARNESS_FOLDER, PLAYTESTS_SCRIPTED_LAYOUT_SEARCH_DEPTH,
  PLAYTESTS_SCRIPTED_PLACE_FILE_SUBDIR, PLAYTESTS_SCRIPTED_PLACE_FILE_UNSETTLED_TEXT,
  PLAYTESTS_SCRIPTED_STAGED_CHANGED_TEXT, PLAYTESTS_SCRIPTED_STAGED_MODELS_SUBDIR,
  PLAYTESTS_SCRIPTED_LAYOUT_SEARCH_ROOT, PLAYTESTS_SCRIPTED_SOURCE_MISSING_TEXT, PLAYTESTS_SCRIPTED_SOURCE_UNSETTLED_TEXT,
} from '../../constants/playtests.js';
import { errorText, fill } from '../../core/text.js';
import { hashFile } from '../../machines/hosts/common.js';
import { sleep as realSleep } from '../../core/sleep.js';
import { parseJsonc } from '../../core/jsonc.js';
import { codeProblem } from './codeThere.js';
import { createGitSources } from './gitSources.js';
import { diskLayer, each, fileReader, isIn, sha256, sourceError, sourceHash } from './layers.js';
import { gameFileOf } from './placeRows.js';
import { createReach, withoutSignIns } from './reach.js';
import { placeScriptsFileOf, readPlaceScripts } from './placeScripts.js';
import { namesText } from './scriptList.js';
import { createCodeTurns } from './codeTurns.js';
import { readStaged } from './staged.js';

/**
 * @typedef {import('./layers.js').Layer} Layer
 * @typedef {import('./layers.js').Node} Node
 * @typedef {import('./layers.js').FileNode} FileNode
 * @typedef {import('./layers.js').DirNode} DirNode
 *
 * @typedef {{files: Map<string, FileNode>, dirs: Set<string>, projects: Map<string, *>, dead: Map<string, string>}} Plan  by absolute path as the project names it; dead: links to nothing, and where they point
 *
 * @typedef {object} CodeInfo  what a run says it tested (the answer's code)
 * @property {'folder'|'change'|'source_dir'|'staged_dir'|'ref'} source
 * @property {string} [machine]  the paired PC it was read on (none: the hub)
 * @property {string} what     in words
 * @property {string} hash     the export's hash: every file's place and content
 * @property {number} files
 * @property {number} mb
 * @property {string} taken_at  when its last look at the folder began: the code is the folder as it was then
 * @property {{count: number, names: string}|string} [changed_since_call]  files that changed, came or went between the call and taken_at
 * @property {{branch: string, commit: string}} [main]
 * @property {string[]} [change]
 * @property {string[]} [unused_change]
 * @property {string} [source_commit]
 * @property {string} [ref]         the branch, pull request or commit asked for
 * @property {string} [ref_commit]  the commit it was then
 * @property {{folder: string, hash: string, added: string[], replaced: string[], gone: string[], unused?: string[], models: import('./staged.js').StagedModel[]}} [staged]
 *   what came from staged_dir; hash: all of it; unused: code no project path uses
 * @property {{file: string, saved_at: string}} [local_place]  the place file its copies are made from, and when that was last saved
 * @property {string[]} [from_project_folder]
 * @property {{repo: string, commit: string, changed_files: number, ref?: string, uncommitted_left_out?: number}[]} [linked_repos]  with ref, only what its commit has; uncommitted_left_out: files there that were not in it
 *
 * @typedef {object} Frozen
 * @property {string} id
 * @property {string} repoDir      the project's folder in the export
 * @property {string} projectFile  its .project.json there
 * @property {number} marker       a place id no place has, in that file's servePlaceIds: the Rojo server answering with it serves this export
 * @property {number[]} placeIds   the places that file is for
 * @property {boolean} mapsFiles   whether the project maps any file
 * @property {CodeInfo} code
 * @property {(import('./staged.js').StagedModel & {read: () => Promise<Buffer>})[]} models  staged_dir's models, in the order they go into a copy
 * @property {string[]} changed  the files that changed, came or went between the call and code.taken_at, as paths from the project file's folder
 * @property {import('./placeScripts.js').PlaceScripts} placeScripts  the project's list of the scripts only its place has
 * @property {{file: string, from: string}|null} place  the run's own copy of the place file its copies are made from (placeFile.js), and that file; null: the published place
 * @property {(sourceHash: string, name: string) => string|null} fileOf  the project file a script's source came from
 * @property {number} ms
 * @property {Promise<unknown>} whole  settles once every file was read back from the export; rejects when one is not what was read
 * @property {() => Promise<void>} drop  deletes it
 * @property {string} dir         its folder, and what that folder says of it
 * @property {Manifest} manifest
 */

const PROJECT_FILE = /\.project\.jsonc?$/i;
const LUA_FILE = /\.luau?$/i;
const MB = 1024 * 1024; // not-a-rule: bytes in a megabyte
const SECOND = 1000;

/** A project file's $paths, each with whether it may be missing. @param {*} tree @returns {{at: string, optional: boolean}[]} */
function pathsIn(tree) {
  if (!tree || typeof tree !== 'object') return [];
  const own = tree.$path;
  const here = typeof own === 'string' ? [{ at: own, optional: false }] : typeof own?.optional === 'string' ? [{ at: own.optional, optional: true }] : [];
  return [...here, ...Object.entries(tree).filter(([key]) => !key.startsWith('$')).flatMap(([, child]) => pathsIn(child))];
}

/** The same tree with every absolute $path made relative to the project's folder. @param {*} tree @param {string} dir @returns {*} */
function relativePaths(tree, dir) {
  if (!tree || typeof tree !== 'object' || Array.isArray(tree)) return tree;
  const rel = (/** @type {string} */ p) => (path.isAbsolute(p) ? path.relative(dir, p).replaceAll('\\', '/') || '.' : p);
  return Object.fromEntries(Object.entries(tree).map(([key, value]) => [key,
    key !== '$path' ? relativePaths(value, dir) : typeof value === 'string' ? rel(value) : typeof value?.optional === 'string' ? { ...value, optional: rel(value.optional) } : value]));
}

/**
 * The PlayTest folders in a repo, as harness.js findHarnessDirs finds them, read through a layer.
 * @param {Layer} layer @param {string} repoDir @returns {Promise<{serverDir: string|null, clientDir: string|null}>}
 */
export async function harnessDirsIn(layer, repoDir) {
  const [serverFile, clientFile] = PLAYTESTS_SCRIPTED_LAYOUT_FILES;
  /** @type {string|null} */ let serverDir = null;
  /** @type {string|null} */ let clientDir = null;
  const top = path.join(repoDir, PLAYTESTS_SCRIPTED_LAYOUT_SEARCH_ROOT);
  const root = await layer.look(top);
  let level = root?.kind === 'dir' ? [{ at: top, node: root }] : [];
  for (let depth = 0; depth <= PLAYTESTS_SCRIPTED_LAYOUT_SEARCH_DEPTH && level.length && !(serverDir && clientDir); depth += 1) {
    const lists = await Promise.all(level.map(async (dir) => ({ dir, entries: (await layer.list(dir.node)).sort((a, b) => (a.name < b.name ? -1 : 1)) })));
    level = [];
    for (const { dir, entries } of lists) {
      if (path.basename(dir.at) === PLAYTESTS_SCRIPTED_LAYOUT_HARNESS_FOLDER) {
        const has = (/** @type {string} */ name) => entries.some((e) => e.name === name && e.node?.kind === 'file');
        if (!serverDir && has(serverFile)) serverDir = dir.at;
        if (!clientDir && has(clientFile)) clientDir = dir.at;
      }
      for (const e of entries) if (e.node?.kind === 'dir' && !e.name.startsWith('.')) level.push({ at: path.join(dir.at, e.name), node: e.node });
    }
  }
  return { serverDir, clientDir };
}

/** The files beside a run's frozen code that a restart needs (PLAYTESTS_SCRIPTED_KEPT_FORMAT). */
const FROZEN_FILE = 'frozen.json';
/** Whether this gateway can go on from what was kept in that form. @param {*} format */
export const isKeptFormat = (format) => format === PLAYTESTS_SCRIPTED_KEPT_FORMAT || format === PLAYTESTS_SCRIPTED_KEPT_FORMAT_PLAIN;
const AT_CALL_FILE = 'at-call.json';
/**
 * @typedef {object} Manifest  a run's frozen code as its folder says it; paths in the folder are relative to it
 * @property {number} format
 * @property {string} id
 * @property {string} repo        the project file's own folder, where the code came from
 * @property {string} repoDir
 * @property {string} projectFile
 * @property {number} marker
 * @property {number[]} placeIds
 * @property {(Omit<Frozen['models'][number], 'read'> & {kept: string})[]} models
 * @property {{kept: string, from: string}|null} [place]
 * @property {boolean} mapsFiles
 * @property {number} ms
 * @property {import('./placeScripts.js').PlaceScripts} placeScripts
 * @property {string[]} changed
 * @property {CodeInfo} code
 * @property {[string, string][]} files    every file and its content's hash
 * @property {[string, string[]][]} scripts  the scripts by their source's hash: where each came from
 */

/**
 * A run's place in line while its folder is not quiet yet (index.js).
 * @typedef {object} InLine
 * @property {(why: string, readyAt: number) => void} join  takes the place (once; later calls say what still changes); its turn comes at readyAt at the earliest
 * @property {() => boolean} up  its turn has come: a machine is free for its copy
 * @property {(ms: number) => Promise<void>} rest  waits this long, or until its turn comes
 */

/**
 * Everything the project uses. Throws (the caller's to fix) when it names something that is not there.
 * @param {Layer} layer @param {string} projectFile @returns {Promise<Plan>}
 */
export async function planOf(layer, projectFile) {
  /** @type {Plan} */
  const plan = { files: new Map(), dirs: new Set(), projects: new Map(), dead: new Map() };
  const read = async (/** @type {FileNode} */ node) => {
    let text = '';
    await layer.read([node], async (_f, bytes) => { text = bytes.toString('utf8'); });
    return text;
  };
  /** @param {string} at @param {DirNode} dir @param {string[]} above real paths of the folders it is in */
  async function addDir(at, dir, above) {
    if (above.includes(dir.real) || plan.dirs.has(at)) return;
    plan.dirs.add(at);
    await Promise.all((await layer.list(dir)).map(async ({ name, node, to }) => {
      const inner = path.join(at, name);
      if (name === '.git') return;
      // Whoever works there may be about to put it right: the folder is not quiet while it has one (freeze).
      if (!node) plan.dead.set(inner, to ?? '');
      else if (node.kind === 'dir') await addDir(inner, node, [...above, dir.real]);
      else {
        plan.files.set(inner, node);
        if (PROJECT_FILE.test(name)) await addProject(inner, node, false);
      }
    }));
  }
  /** @param {string} at @param {Node|null} node */
  async function add(at, node) {
    if (node?.kind === 'dir') return addDir(at, node, []);
    if (!node) return;
    plan.files.set(at, node);
    // Rojo reads a file's properties from <name>.meta.json beside it.
    const folder = await layer.look(path.dirname(at));
    const stem = path.basename(at).split('.')[0];
    if (folder?.kind === 'dir') for (const e of await layer.list(folder)) if (e.node?.kind === 'file' && e.name.split('.')[0] === stem && /\.meta\.jsonc?$/i.test(e.name)) plan.files.set(path.join(path.dirname(at), e.name), e.node);
    if (PROJECT_FILE.test(at)) await addProject(at, node, false);
  }
  /** @param {string} at @param {Node|null} node @param {boolean} root the run's own project (one inside it that names nothing is Rojo's to judge, as it is live) */
  async function addProject(at, node, root) {
    if (node?.kind !== 'file') throw sourceError(fill(PLAYTESTS_SCRIPTED_SOURCE_MISSING_TEXT, { names: at }), 'yours');
    if (plan.projects.has(at)) return;
    plan.projects.set(at, null);
    plan.files.set(at, node);
    let value;
    try { value = parseJsonc(await read(node)); } catch (e) {
      // It could not be read: that says nothing about what is in it.
      if (/** @type {*} */ (e)?.code || /** @type {*} */ (e)?.fault) throw e;
      if (!root) return;
      throw sourceError(`${path.basename(at)} is not valid JSON: ${errorText(e)}`, 'yours');
    }
    plan.projects.set(at, value);
    const wanted = await Promise.all(pathsIn(value?.tree).map(async (p) => ({ ...p, to: path.resolve(path.dirname(at), p.at), node: await layer.look(path.resolve(path.dirname(at), p.at)) })));
    const gone = root ? wanted.filter((p) => !p.node && !p.optional).map((p) => p.at) : [];
    if (gone.length) throw sourceError(fill(PLAYTESTS_SCRIPTED_SOURCE_MISSING_TEXT, { names: namesText(gone) }), 'yours');
    for (const p of wanted) await add(p.to, p.node);
  }
  await addProject(projectFile, await layer.look(projectFile), true);
  const placeList = await layer.look(placeScriptsFileOf(projectFile));
  if (placeList?.kind === 'file') plan.files.set(placeScriptsFileOf(projectFile), placeList);
  const gameFile = await layer.look(gameFileOf(path.dirname(projectFile)));
  if (gameFile?.kind === 'file') plan.files.set(gameFileOf(path.dirname(projectFile)), gameFile);
  // The harness and the tests, mapped by the project or not; a Controller linked to a shared framework's brings the
  // Runner beside it (harness.js discoverTests).
  const { serverDir, clientDir } = await harnessDirsIn(layer, path.dirname(projectFile));
  for (const dir of [serverDir, clientDir]) if (dir) await add(dir, await layer.look(dir));
  const [, clientFile, runnerFile] = PLAYTESTS_SCRIPTED_LAYOUT_FILES;
  if (clientDir && !plan.files.has(path.join(clientDir, runnerFile))) {
    const controller = await layer.look(path.join(clientDir, clientFile));
    const runner = controller && await layer.look(path.join(path.dirname(controller.real), runnerFile));
    if (runner?.kind === 'file') plan.files.set(path.join(clientDir, runnerFile), runner);
  }
  return plan;
}

/** The deepest folder holding all of these paths, or null when they are on different drives. @param {string[]} all */
function commonFolder(all) {
  let base = all[0];
  for (const at of all) while (!isIn(base, at)) { const up = path.dirname(base); if (up === base) return null; base = up; }
  return base;
}

/**
 * @param {{
 *   rules: import('../../rules/registry.js').Registry, activity: import('../../core/activity.js').Activity, dataDir: string,
 *   now?: () => number, sleep?: (ms: number) => Promise<void>, git?: import('./gitSources.js').RunGit, layer?: Layer,
 *   readModelFile?: (file: string, inside?: boolean) => {error: string}|{bytes?: Buffer}, closed?: string|null, there?: import('./codeThere.js').CodeThere|null,
 *   mayRead?: ((from: string, on: string|null, path: string) => void)|null,
 *   closedPlaces?: ((from: string) => ReturnType<typeof import('../../devices/closedPlaces.js').createClosedPlaces>)|null,
 * }} o  layer: tests' own disk; readModelFile: a staged model's file, read as insert_instance reads one; closed: a paired PC's app
 *   freezes here, for the hub: it opens only what reach.js allows, and nothing in this folder (its own data); there: code on paired PCs;
 *   mayRead: throws when the user turned reading off for the agent's PC and the one the code is on (null: here);
 *   closedPlaces: what is here that agents on other PCs may not have; throws as mayRead does
 */
export function createSources({ rules, activity, dataDir, now = Date.now, sleep = realSleep, git, layer = diskLayer(), readModelFile = (file) => ({ bytes: fs.readFileSync(file) }), closed = null, closedPlaces = null, mayRead = null, there = null }) {
  const root = path.join(dataDir, PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR);
  const dirOf = (/** @type {string} */ id) => path.join(root, id.replace(/[^A-Za-z0-9_-]+/g, '-')); // not-a-rule: file-name characters
  const gitSources = createGitSources({ rules, dataDir, sleep, now, ...(git ? { run: git } : {}) });
  /** Each stored content, by its hash: where it is in the exports now, and its size. @type {Map<string, {at: Set<string>, size: number}>} */
  const stored = new Map();
  let bytesStored = 0;
  /** @type {Set<string>} the folders of exports in use */
  const used = new Set();
  const turns = createCodeTurns();

  /** @param {string} file @param {string|undefined} hash */
  const forget = (file, hash) => {
    const kept = hash ? stored.get(hash) : undefined;
    if (!hash || !kept?.at.delete(file) || kept.at.size) return;
    stored.delete(hash);
    bytesStored -= kept.size;
  };

  /** The form of what is kept of a run (PLAYTESTS_SCRIPTED_KEPT_FORMAT). @param {boolean} later  whether it has what the later form added */
  const keptFormat = (later) => (later ? PLAYTESTS_SCRIPTED_KEPT_FORMAT : PLAYTESTS_SCRIPTED_KEPT_FORMAT_PLAIN);
  /** Written beside it, then renamed: whoever reads it finds the whole of it or none. @param {string} file @param {*} value */
  const writeJson = async (file, value) => {
    await fs.promises.writeFile(`${file}.part`, JSON.stringify(value));
    await fs.promises.rename(`${file}.part`, file);
  };
  /** Deletes an export. @param {Map<string, string>} written its files and the hash each is stored under @param {string} dir */
  const dropper = (written, dir) => async () => {
    for (const [file, hash] of written) forget(file, hash);
    written.clear();
    used.delete(dir);
    await sweep();
  };

  /**
   * A run's frozen code from what its folder's manifest says of it: as it was frozen, or read again after a restart.
   * @param {Manifest} m @param {string} dir @param {Promise<void>} whole @param {() => Promise<void>} drop
   * @returns {Frozen}
   */
  const frozenOf = (m, dir, whole, drop) => {
    const byScript = new Map(m.scripts);
    return {
      id: m.id, dir, manifest: m, repoDir: path.join(dir, m.repoDir), projectFile: path.join(dir, m.projectFile), marker: m.marker, placeIds: m.placeIds, mapsFiles: m.mapsFiles, ms: m.ms, whole, drop,
      placeScripts: m.placeScripts, changed: m.changed, code: m.code, place: m.place ? { file: path.join(dir, m.place.kept), from: m.place.from } : null,
      models: m.models.map(({ kept, ...model }) => ({ ...model, read: () => fs.promises.readFile(path.join(dir, kept)) })),
      fileOf: (hash, name) => {
        const all = byScript.get(hash) ?? [];
        const named = all.filter((at) => { const stem = path.basename(at).split('.')[0]; return stem === name || (stem === 'init' && path.basename(path.dirname(at)) === name); });
        const at = named[0] ?? (all.length === 1 ? all[0] : null);
        return at ? path.relative(m.repo, at).replaceAll('\\', '/') : null;
      },
    };
  };

  /** What the files of kept exports hold, by the file on the disk: runs share files with the same content. @type {Map<string, string>} */
  const readBack = new Map();
  /**
   * A run's kept code after the gateway restarted: its frozen code, once every file is found to be what was frozen; when
   * it was not all copied yet, what each file held at the call (freeze goes on from there); null when nothing was kept.
   * Throws, saying why, when what was kept cannot be used.
   * @param {string} id @returns {Promise<Frozen|{atCall: Map<string, string>}|null>}
   */
  async function revive(id) {
    const dir = dirOf(id);
    used.add(dir);
    /** @type {Map<string, string>} */
    const written = new Map();
    const read = async (/** @type {string} */ name) => {
      let text;
      try { text = await fs.promises.readFile(path.join(dir, name), 'utf8'); } catch (e) { if (/** @type {*} */ (e)?.code === 'ENOENT') return null; throw e; }
      const value = JSON.parse(text);
      if (!isKeptFormat(value?.format)) throw new Error('it was written by another version of the gateway');
      return value;
    };
    try {
      /** @type {Manifest|null} */
      const m = await read(FROZEN_FILE);
      if (!m) {
        const call = await read(AT_CALL_FILE);
        return call && { atCall: new Map(call.files) };
      }
      await each(m.files, async ([rel, hash], readFile) => {
        const file = path.join(dir, rel);
        const { dev, ino, size } = await fs.promises.stat(file, { bigint: true });
        const key = `${dev}:${ino}`;
        const found = readBack.get(key) ?? sha256(await readFile(file));
        readBack.set(key, found);
        if (found !== hash) throw new Error(`${rel.replaceAll('\\', '/')} is not what was frozen`);
        written.set(file, hash);
        const kept = stored.get(hash);
        if (kept) kept.at.add(file); else { stored.set(hash, { at: new Set([file]), size: Number(size) }); bytesStored += Number(size); }
      }, fileReader);
      return frozenOf(m, dir, Promise.resolve(), dropper(written, dir));
    } catch (e) {
      await dropper(written, dir)();
      throw sourceError(fill(PLAYTESTS_SCRIPTED_KEPT_CODE_LOST_TEXT, { why: errorText(e) }), 'gateway');
    }
  }

  /** Deletes the exports no run uses: those a crash left, or whose delete failed. */
  async function sweep() {
    await gitSources.sweep();
    for (const name of await fs.promises.readdir(root).catch(() => [])) {
      const dir = path.join(root, name);
      if (used.has(dir)) continue;
      await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch((e) => { // not-a-rule: Windows holds a just-closed file for a moment
        activity.event({ type: 'run-playtest', message: `could not delete the leftover test export ${name}: ${errorText(e)}` });
      });
    }
  }

  /**
   * Freezes a project's code for one run.
   * @param {{id: string, project: {name: string, projectPath: string}, change?: string[]|null, sourceDir?: string|null, stagedDir?: string|null, stagedAs?: string|null, stagedInside?: boolean, ref?: string|null, linkedRefs?: Record<string, string>|null, localPlace?: string|null, localPlaceAs?: string|null, placeThere?: boolean, halt?: () => void, say?: (text: string) => void, line?: InLine|null, earlier?: Map<string, string>|null, onKept?: () => void,
   *   on?: string|null, inRepo?: {file: string, origin: string}|null, origin?: string|null, began?: () => void, first?: boolean}} o
   *   first: before the runs that wait to read their code (a copy someone is at)
   *   halt: throws once the run is cancelled; line: the run's place in line, taken when the folder is not quiet at once: it is
   *   looked at until the first quiet moment, at the longest until the run's turn comes. Without one, until playtests.scripted.settleSeconds is over.
   *   earlier: what each file held when the run was asked for, from before a restart (revive); onKept: what a restart needs of it is on the disk
   *   on: the paired PC the project, sourceDir and stagedDir are on (none: here); inRepo: the project is the hub's, and this is its
   *   file in sourceDir's repo there; began: that PC has opened what the call named, so the call may end
   *   stagedAs: stagedDir as its caller wrote it, when it is a copy, and stagedInside whether models may come from there; origin: the remote sourceDir's repo must have
   *   localPlace: the place file here its copies are made from (placeFile.js), copied with the code; localPlaceAs: that file as its caller wrote it, when it is a copy
   *   placeThere: with the place file the project names on the PC it is on, if any (on)
   *   askedFrom: the PC of the agent, when that is not the one the code is on: files with sign-ins stay there (devices/closedPlaces.js)
   * @returns {Promise<Frozen>}
   */
  async function freeze({ id, project, change = null, sourceDir = null, stagedDir = null, stagedAs = null, stagedInside, ref = null, linkedRefs = null, localPlace = null, localPlaceAs = null, placeThere = false, halt = () => {}, say = () => {}, line = null, earlier = null, onKept = () => {}, on = null, inRepo = null, origin = null, askedFrom = null, began = () => {}, first = false }) {
    if (askedFrom) try { mayRead?.(askedFrom, on, sourceDir ?? project.projectPath); } catch (e) { throw sourceError(errorText(e), 'user'); }
    if (on) return receive({ id, on, ask: { name: project.name, project: project.projectPath, inRepo, change, sourceDir, stagedDir, ref, linkedRefs, place: placeThere || null, from: askedFrom }, localPlace, localPlaceAs, halt, say, line, onKept, began });
    let started = now();
    /** Ends its turn to read the folder. */
    let rested = () => {};
    const dir = dirOf(id);
    used.add(dir);
    /** @type {Map<string, string>} the export's files and the hash each is stored under */
    const written = new Map();
    const drop = dropper(written, dir);
    try {
      await sweep();
      if (earlier) for (const name of ['files', '.git-work', PLAYTESTS_SCRIPTED_STAGED_MODELS_SUBDIR]) await fs.promises.rm(path.join(dir, name), { recursive: true, force: true });
      halt();
      // A staged_dir that came from the agent's own PC (stagedAs) is its own.
      const brought = askedFrom && stagedAs ? stagedDir : null;
      const places = askedFrom ? closedPlaces?.(askedFrom) : null;
      const takeStaged = () => (stagedDir ? readStaged(stagedDir, (file) => { if (!brought) places?.check(file); return readModelFile(file, stagedInside); }) : Promise.resolve(null));
      if (stagedDir) say('reading staged_dir');
      const staged = await takeStaged();
      halt();
      const from = change || sourceDir || staged || ref ? await gitSources.open({ projectFile: project.projectPath, change, sourceDir, staged, ref, linkedRefs, origin, halt, say, scratch: path.join(dir, '.git-work') }) : { layer, info: () => ({}), done: async () => {} };
      if (closed || places) from.layer = (await createReach({ closed: closed ?? dataDir, projectFile: project.projectPath, sourceDir, stagedDir, copied: brought, asOnDisk: !(change || sourceDir || staged || ref), planOf }))(from.layer);
      if (places) from.layer = withoutSignIns(from.layer, places, { own: brought && await fs.promises.realpath(brought), dirs: [path.dirname(project.projectPath), ...(sourceDir ? [sourceDir] : [])], planOf });
      // The copy of a place file was checked on its way here.
      if (places && localPlace && !localPlaceAs) places.check(await fs.promises.realpath(localPlace));
      const maxBytes = Math.max(1, Number(rules.get('playtests.scripted.exportsMaxMb')) || 1) * MB;
      const settleMs = Math.max(0, Number(rules.get('playtests.scripted.settleSeconds')) || 0) * SECOND;
      const marker = randomInt(PLAYTESTS_SCRIPTED_EXPORT_MARKER_MIN, PLAYTESTS_SCRIPTED_EXPORT_MARKER_MIN * 2); // not-a-rule: any number in one range
      say(`freezing ${project.name}'s code for this run`);
      let settleBy = now() + settleMs;
      const nameOf = (/** @type {string} */ at) => path.relative(path.dirname(project.projectPath), at).replaceAll('\\', '/');
      const expired = () => now() >= settleBy && (!line || line.up());
      /** When the look that is being used began: the code is the folder as it was then. */
      let takenAt = now();
      /** @param {string} why what is not quiet, for whoever waits for the run */
      const pause = async (why) => {
        halt();
        // It may take long: whoever is next reads meanwhile.
        rested();
        line?.join(why, settleBy);
        await (line && now() >= settleBy && !line.up() ? line.rest(PLAYTESTS_SCRIPTED_EXPORT_LATE_PAUSE_MS) : sleep(PLAYTESTS_SCRIPTED_EXPORT_SETTLE_PAUSE_MS));
        halt();
      };
      /** One look at the whole of it. After the first, a project file caught half-written, or a folder being replaced, is looked at again. */
      const look = async () => {
        /** @type {number|null} */
        let since = null;
        for (;;) {
          takenAt = now();
          try { return await planOf(from.layer, project.projectPath); } catch (e) {
            since ??= takenAt;
            // Its turn has come: one more look, as the slot is held for it.
            if (now() >= since + settleMs || (since !== takenAt && expired())) throw e;
            await pause(errorText(e));
          }
        }
      };
      let plan = await planOf(from.layer, project.projectPath);
      /** What was saved while the run waited for its turn: its content at the call is not known. @type {Set<string>} */
      const since = new Set();
      let waited = false;
      rested = await turns.take({ first, check: halt, waits: (ahead) => { waited = true; say(`waiting to read ${project.name}'s code: other runs read theirs${ahead ? `, and ${ahead} ${ahead === 1 ? 'waits' : 'wait'} before it` : ''}`); } });
      if (waited) {
        say(`freezing ${project.name}'s code for this run`);
        started = now();
        settleBy = started + settleMs;
        const asked = plan;
        plan = await look();
        for (const at of new Set([...asked.files.keys(), ...plan.files.keys()])) if (asked.files.get(at)?.stamp !== plan.files.get(at)?.stamp) since.add(at);
      }
      /** @type {Map<string, {stamp: string, hash: string, script: string|null, size: number}>} what was copied, by the path the project names */
      const copied = new Map();
      /** @type {string|null} */
      let base = null;
      const out = (/** @type {string} */ at) => path.join(dir, 'files', path.relative(/** @type {string} */ (base), at));
      /** Each file's content when the run was asked for, by the same path. @type {Map<string, string>} */
      const atCall = new Map(earlier ?? [...since].map((at) => [at, '']));
      if (earlier) onKept();
      const differs = () => ({
        todo: [...plan.files].filter(([at, node]) => copied.get(at)?.stamp !== node.stamp), gone: [...copied.keys()].filter((at) => !plan.files.has(at)),
        dead: [...plan.dead].map(([at, to]) => `${nameOf(at)} (a link to nothing${to ? `: ${to}` : ''})`),
      });
      for (let looks = 0; ; looks++) {
        halt();
        let { todo, gone, dead } = differs();
        const moving = () => todo.length + gone.length > 0;
        if (looks > 0 && (dead.length || (looks > 1 && moving()))) {
          const names = namesText([...[...todo.map(([at]) => at), ...gone].map(nameOf), ...dead]);
          if (expired()) throw sourceError(moving() ? fill(PLAYTESTS_SCRIPTED_SOURCE_UNSETTLED_TEXT, { seconds: Math.round((now() - started) / SECOND), names }) : fill(PLAYTESTS_SCRIPTED_SOURCE_MISSING_TEXT, { names }), 'yours');
          await pause(`${project.name}'s folder is not quiet yet: ${names}`);
          // Long since the last look: another one now, so a quiet moment as short as a look is enough.
          if (dead.length || now() >= settleBy) { plan = await look(); ({ todo, gone, dead } = differs()); }
          if (dead.length && !moving()) continue;
        }
        if (looks > 0 && !dead.length && !moving()) break;
        const common = commonFolder([path.dirname(project.projectPath), ...plan.dirs, ...[...plan.files.keys()].map((f) => path.dirname(f))]);
        if (!common) throw sourceError(`${project.name}'s Rojo project uses files on more than one drive, which a test run cannot copy together`, 'yours');
        if (base !== common) {
          // The first copy, or files outside the folder that held them all: every place in the export moves.
          for (const [file, hash] of written) forget(file, hash);
          written.clear();
          copied.clear();
          await fs.promises.rm(path.join(dir, 'files'), { recursive: true, force: true });
          base = common;
        }
        if (!copied.size) ({ todo, gone, dead } = differs());
        await each([...new Set([...plan.dirs, ...[...plan.files.keys()].map((f) => path.dirname(f))])], async (at) => { await fs.promises.mkdir(out(at), { recursive: true }); });
        for (const at of gone) { forget(out(at), written.get(out(at))); written.delete(out(at)); copied.delete(at); await fs.promises.rm(out(at), { force: true }); }
        /** @type {Map<FileNode, string[]>} */
        const places = new Map();
        for (const [at, node] of todo) places.set(node, [...(places.get(node) ?? []), at]);
        await from.layer.read([...places.keys()], async (node, bytes) => {
          halt();
          const hash = sha256(bytes);
          for (const at of places.get(node) ?? []) {
            if (looks === 0 && !earlier && !since.has(at)) atCall.set(at, hash);
            // A project file with a path from the drive's root would read the live folder: made relative.
            const value = plan.projects.get(at);
            const own = value && (at === project.projectPath || JSON.stringify(relativePaths(value.tree, path.dirname(at))) !== JSON.stringify(value.tree))
              ? Buffer.from(JSON.stringify({ ...value, tree: relativePaths(value.tree, path.dirname(at)), ...(at === project.projectPath ? { servePlaceIds: [...(Array.isArray(value.servePlaceIds) ? value.servePlaceIds : []), marker] } : {}) }))
              : null;
            await store(out(at), own ?? bytes, own ? sha256(own) : hash, maxBytes, written);
            copied.set(at, { stamp: node.stamp, hash, size: bytes.length, script: LUA_FILE.test(at) ? (bytes.includes(13) ? sourceHash(bytes.toString('utf8')) : hash) : null }); // not-a-rule: 13 is a carriage return
          }
        });
        if (looks === 0 && !earlier) {
          await writeJson(path.join(dir, AT_CALL_FILE), { format: keptFormat(localPlace !== null), files: [...atCall] });
          onKept();
        }
        plan = await look();
      }
      // What was saved between the call and the moment the code was taken: the run tests that, not what its caller had then.
      const changed = [...[...copied].filter(([at, c]) => atCall.get(at) !== c.hash).map(([at]) => at), ...[...atCall.keys()].filter((at) => !copied.has(at))].map(nameOf).sort();
      const extra = await from.info(plan);
      // Its code was read between two looks that found the same: what is tested is what the hash says.
      if (staged && (await takeStaged())?.hash !== staged.hash) throw sourceError(PLAYTESTS_SCRIPTED_STAGED_CHANGED_TEXT, 'yours');
      const models = [];
      if (staged?.models.length) await fs.promises.mkdir(path.join(dir, PLAYTESTS_SCRIPTED_STAGED_MODELS_SUBDIR), { recursive: true });
      for (const [i, { bytes, ...model }] of (staged?.models ?? []).entries()) {
        const kept = path.join(PLAYTESTS_SCRIPTED_STAGED_MODELS_SUBDIR, `${i + 1}${path.extname(model.file)}`);
        await store(path.join(dir, kept), bytes, model.hash, maxBytes, written);
        models.push({ ...model, kept });
      }
      const place = localPlace ? await takePlace({ file: localPlace, as: localPlaceAs ?? localPlace, dir, settleMs, maxBytes, written, halt }) : null;
      const linked = ref ? [] : await gitSources.linkedRepos(plan, project.projectPath, sourceDir);
      await from.done();
      const rels = [...copied].map(([at, c]) => ({ rel: path.relative(/** @type {string} */ (base), at).replaceAll('\\', '/'), at, ...c })).sort((a, b) => (a.rel < b.rel ? -1 : 1));
      const size = rels.reduce((n, f) => n + f.size, 0);
      /** @type {Map<string, string[]>} */
      const byScript = new Map();
      for (const f of rels) if (f.script) byScript.set(f.script, [...(byScript.get(f.script) ?? []), f.at]);
      const whole = readAgain(written, dir);
      const placeFile = placeScriptsFileOf(project.projectPath);
      const placeScripts = { file: path.basename(placeFile), list: plan.files.has(placeFile) ? readPlaceScripts(await fs.promises.readFile(out(placeFile), 'utf8'), path.basename(placeFile)) : null };
      const repo = path.dirname(project.projectPath);
      const value = plan.projects.get(project.projectPath);
      const inDir = (/** @type {string} */ at) => path.relative(dir, at);
      /** @type {Manifest} */
      const manifest = {
        format: keptFormat(place !== null), id, repo, repoDir: inDir(out(repo)), projectFile: inDir(out(project.projectPath)), marker, placeIds: Array.isArray(value?.servePlaceIds) ? value.servePlaceIds.map(Number) : [], models, place: place && { kept: place.kept, from: place.from }, mapsFiles: pathsIn(value?.tree).length > 0, ms: now() - started, placeScripts, changed,
        code: {
          source: ref ? 'ref' : sourceDir ? 'source_dir' : staged ? 'staged_dir' : change ? 'change' : 'folder',
          what: gitSources.describe({ sourceDir, change, staged, main: extra.main }),
          hash: sha256(rels.map((f) => `${f.rel}\0${f.hash}\n`).join('')), files: rels.length, mb: Math.round(size / MB * 10) / 10, // not-a-rule: one decimal
          taken_at: new Date(takenAt).toISOString(), ...(changed.length ? { changed_since_call: { count: changed.length, names: namesText(changed) } } : {}), ...extra, ...(staged ? { staged: { folder: stagedAs ?? staged.folder, hash: staged.hash, ...extra.staged, models: models.map(({ kept: _k, ...m }) => m) } } : {}), ...(linked.length ? { linked_repos: linked } : {}), ...(place ? { local_place: { file: place.from, saved_at: place.savedAt } } : {}),
        },
        files: [...written].map(([file, hash]) => [inDir(file), hash]), scripts: [...byScript],
      };
      // The next gateway takes the run up from this, should this one stop while it waits in line.
      await writeJson(path.join(dir, FROZEN_FILE), manifest);
      return frozenOf(manifest, dir, whole, drop);
    } catch (e) {
      // The gateway stops while it waits: what is on the disk is the next one's.
      if (!/** @type {*} */ (e)?.keep) await drop();
      throw e;
    } finally { rested(); }
  }

  /**
   * The run's own copy of a place file, as it was at one moment: copied again when it was saved meanwhile, for at most
   * settleMs. The same content is stored once. @param {{file: string, as: string, dir: string, settleMs: number, maxBytes: number, written: Map<string, string>, halt: () => void}} o
   */
  async function takePlace({ file, as, dir, settleMs, maxBytes, written, halt }) {
    const kept = path.join(PLAYTESTS_SCRIPTED_PLACE_FILE_SUBDIR, path.basename(file));
    const out = path.join(dir, kept);
    await fs.promises.mkdir(path.dirname(out), { recursive: true });
    const started = now();
    for (;;) {
      halt();
      /** @type {unknown} */
      let problem = null;
      try {
        const before = await fs.promises.stat(file);
        await fs.promises.copyFile(file, out);
        const after = await fs.promises.stat(file);
        if (before.size && before.size === after.size && before.mtimeMs === after.mtimeMs) {
          const hash = await hashFile(out);
          if (!stored.has(hash) && bytesStored + after.size > maxBytes) throw Object.assign(sourceError(fill(PLAYTESTS_SCRIPTED_EXPORTS_FULL_TEXT, { max: Math.round(maxBytes / MB) }), 'gateway'), { full: true });
          for (const at of stored.get(hash)?.at ?? []) {
            // As store(): a drive without hard links keeps the copy.
            try { await fs.promises.link(at, `${out}.link`); await fs.promises.rename(`${out}.link`, out); } catch { /* the copy stays */ }
            break;
          }
          const same = stored.get(hash);
          if (same) same.at.add(out); else { stored.set(hash, { at: new Set([out]), size: after.size }); bytesStored += after.size; }
          written.set(out, hash);
          return { kept, from: as, savedAt: after.mtime.toISOString() };
        }
      } catch (e) {
        if (/** @type {*} */ (e)?.full) throw e;
        problem = e;
      }
      if (now() - started >= settleMs) throw sourceError(problem ? `nothing was tested: ${file} could not be copied: ${errorText(problem)}` : fill(PLAYTESTS_SCRIPTED_PLACE_FILE_UNSETTLED_TEXT, { file, seconds: Math.round((now() - started) / SECOND) }), 'yours');
      await sleep(PLAYTESTS_SCRIPTED_EXPORT_SETTLE_PAUSE_MS);
    }
  }

  /**
   * Every file of an export read back, while Rojo starts: it holds what was read, and a virus scanner has looked at its files by
   * the time Rojo opens them one after another (which once took it longer than the whole freeze).
   * @param {Map<string, string>} written @param {string} dir
   */
  function readAgain(written, dir) {
    const whole = each([...written], async ([file, hash], readFile) => {
      if (used.has(dir) && sha256(await readFile(file)) !== hash) throw sourceError(`${path.relative(dir, file).replaceAll('\\', '/')} in the run's frozen code is not what was read`, 'gateway');
    }, fileReader);
    whole.catch(() => {});
    return whole;
  }

  /**
   * A run's code from a paired PC: its app froze it there, and it comes here file by file, only what no export here has.
   * @param {{id: string, on: string, ask: Record<string, *>, localPlace: string|null, localPlaceAs: string|null, halt: () => void, say: (text: string) => void, line: InLine|null, onKept: () => void, began: () => void}} o @returns {Promise<Frozen>}
   */
  async function receive({ id, on, ask, localPlace, localPlaceAs, halt, say, line, onKept, began }) {
    if (!there) throw sourceError('this gateway has no link to other PCs', 'gateway');
    const dir = dirOf(id);
    used.add(dir);
    /** @type {Map<string, string>} */
    const written = new Map();
    const drop = dropper(written, dir);
    /** @type {Awaited<ReturnType<import('./codeThere.js').CodeThere['freeze']>>|null} */
    let code = null;
    try {
      await sweep();
      code = await there.freeze({ machine: on, id, ask, halt, say, line, began });
      const { about } = code;
      const maxBytes = Math.max(1, Number(rules.get('playtests.scripted.exportsMaxMb')) || 1) * MB;
      await fs.promises.rm(dir, { recursive: true, force: true });
      await fs.promises.mkdir(dir, { recursive: true });
      const at = (/** @type {string} */ rel) => path.join(dir, ...rel.split('/'));
      const folders = new Set(about.files.map(([rel]) => path.dirname(at(rel))));
      await each([...folders, at(about.repoDir)], async (folder) => { await fs.promises.mkdir(folder, { recursive: true }); });
      /** What no export here has, by its content. @type {Map<string, {n: number, size: number, files: string[]}>} */
      const need = new Map();
      await each([...about.files.entries()], async ([n, [rel, hash, size]]) => {
        if (rel === about.place?.kept) return;
        if (await linkSame(at(rel), hash, written)) return;
        const same = need.get(hash);
        if (same) same.files.push(at(rel)); else need.set(hash, { n: n + 1, size, files: [at(rel)] });
      });
      say(`copying the code from '${on}'`);
      await code.read([...need.values()], async (n, bytes) => {
        halt();
        const [rel, hash] = about.files[n - 1];
        if (sha256(bytes) !== hash) throw sourceError(codeProblem(on, `${rel} did not arrive as it was`), 'gateway');
        for (const file of need.get(hash)?.files ?? []) await store(file, bytes, hash, maxBytes, written);
      });
      const settleMs = Math.max(0, Number(rules.get('playtests.scripted.settleSeconds')) || 0) * SECOND;
      const place = localPlace ? await takePlace({ file: localPlace, as: localPlaceAs ?? localPlace, dir, settleMs, maxBytes, written, halt }) : null;
      if (about.place) {
        const n = about.files.findIndex(([rel]) => rel === about.place?.kept);
        const [rel, hash, size] = about.files[n];
        say(`copying the place file from '${on}'`);
        await bring({ file: at(rel), hash, size, pieces: code.pieces(n + 1, size), maxBytes, written, changed: () => sourceError(codeProblem(on, `${rel} did not arrive as it was`), 'gateway') });
      }
      const repo = at(about.repoDir);
      /** @type {Manifest} */
      const manifest = {
        ...about, format: keptFormat(true), id, repo, repoDir: path.relative(dir, repo), projectFile: path.relative(dir, at(about.projectFile)), place: place ?? (about.place && { ...about.place, kept: path.relative(dir, at(about.place.kept)) }), code: { ...about.code, machine: on, ...(place ? { local_place: { file: place.from, saved_at: place.savedAt } } : {}) },
        models: about.models.map((m) => ({ ...m, kept: path.relative(dir, at(m.kept)) })),
        scripts: about.scripts.map(([hash, all]) => [hash, all.map((rel) => path.resolve(repo, rel))]), files: [...about.files.map(([rel, hash]) => /** @type {[string, string]} */ ([path.relative(dir, at(rel)), hash])), ...(place ? [/** @type {[string, string]} */ ([place.kept, written.get(path.join(dir, place.kept)) ?? ''])] : [])],
      };
      await writeJson(path.join(dir, FROZEN_FILE), manifest);
      onKept();
      return frozenOf(manifest, dir, readAgain(written, dir), drop);
    } catch (e) {
      if (!/** @type {*} */ (e)?.keep) await drop();
      throw e;
    } finally { await code?.drop(); }
  }

  /**
   * A file of an export from another PC, written as its pieces come: a place file is too big to hold whole.
   * @param {{file: string, hash: string, size: number, pieces: AsyncIterable<Buffer>, maxBytes: number, written: Map<string, string>, changed: () => Error}} o
   */
  async function bring({ file, hash, size, pieces, maxBytes, written, changed }) {
    if (await linkSame(file, hash, written)) return;
    if (bytesStored + size > maxBytes) throw sourceError(fill(PLAYTESTS_SCRIPTED_EXPORTS_FULL_TEXT, { max: Math.round(maxBytes / MB) }), 'gateway');
    bytesStored += size;
    try {
      const sum = createHash('sha256');
      const handle = await fs.promises.open(file, 'w');
      try { for await (const piece of pieces) { sum.update(piece); await handle.writeFile(piece); } } finally { await handle.close(); }
      if (sum.digest('hex') !== hash) throw changed();
    } catch (e) { bytesStored -= size; throw e; }
    const same = stored.get(hash);
    if (same) { same.at.add(file); bytesStored -= size; } else stored.set(hash, { at: new Set([file]), size });
    written.set(file, hash);
  }

  /** Links one file of an export to the same content already in one, when there is some. @param {string} file @param {string} hash @param {Map<string, string>} written @returns {Promise<boolean>} */
  async function linkSame(file, hash, written) {
    if (written.has(file)) { forget(file, written.get(file)); written.delete(file); }
    await fs.promises.rm(file, { force: true });
    const same = stored.get(hash);
    for (const at of same?.at ?? []) {
      // A drive without hard links, or a file with as many as it can have, is written like any other.
      try { await fs.promises.link(at, file); same?.at.add(file); written.set(file, hash); return true; } catch { break; }
    }
    return false;
  }

  /** Writes one file of an export, or links it to the same content already in one. @param {string} file @param {Buffer} bytes @param {string} hash @param {number} maxBytes @param {Map<string, string>} written */
  async function store(file, bytes, hash, maxBytes, written) {
    if (await linkSame(file, hash, written)) return;
    if (bytesStored + bytes.length > maxBytes) throw sourceError(fill(PLAYTESTS_SCRIPTED_EXPORTS_FULL_TEXT, { max: Math.round(maxBytes / MB) }), 'gateway');
    bytesStored += bytes.length;
    try { await fs.promises.writeFile(file, bytes); } catch (e) { bytesStored -= bytes.length; throw e; }
    const kept = stored.get(hash);
    if (kept) { kept.at.add(file); bytesStored -= bytes.length; } else stored.set(hash, { at: new Set([file]), size: bytes.length });
    written.set(file, hash);
  }

  return {
    freeze, revive, sweep,
    /** A turn for more work on a run's code, before the runs that have none yet: what ends it. @param {() => void} check throws when it is not wanted any more */
    turn: (check) => turns.take({ first: true, check }),
    /** A kept run's folder is in use before anything is swept. @param {string} id */
    keep: (id) => { used.add(dirOf(id)); },
    /** Where a project of the hub's is in its repo, for finding it in another PC's checkout. */ whereIs: gitSources.whereIs,
    /** The project file a checkout of its repo goes by. */ projectIn: gitSources.projectIn,
    /** Bytes the exports hold now. */ bytes: () => bytesStored,
  };
}
