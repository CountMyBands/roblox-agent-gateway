// @ts-check
// What the app of a paired PC may take for a run from its own disk (docs/EVERY-PC.md step 2; devices/codeHost.js): the project
// folder a call names and the repos linked to it, never anything else there. A project file says by itself what it maps, and a
// branch may come from any PC, so every folder it lists and file it reads is judged by where it really is:
//
//   its own    in the checkout of the project's folder, or of source_dir, or in staged_dir
//   a link     in another git checkout that the folders on this disk lead to already. What a branch or the base branch adds
//              to that is not enough: whoever pushed it need not be anyone on this PC
//
// The hub reads its own projects by the same rules for an agent on another PC, and without them for its own agents, as its live
// Rojo servers do.
import fs from 'node:fs';
import path from 'node:path';
import { DEVICES_CODE_OUTSIDE_TEXT, DEVICES_FILES_NETWORK_TEXT, DEVICES_FILES_OWN_DATA_TEXT } from '../../constants/devices.js';
import { fill } from '../../core/text.js';
import { closedError } from '../../devices/closedPlaces.js';
import { diskLayer, isIn, isNetwork, sourceError } from './layers.js';

/** @typedef {import('./layers.js').Layer} Layer */
/** @typedef {import('./layers.js').Node} Node */
/** @typedef {(layer: Layer, projectFile: string) => Promise<unknown>} PlanOf  sources.js's */

const PROJECT_FILE = /\.project\.jsonc?$/i;

/** A real path as the disk spells it; one that is only in a commit, by the nearest folder that is there. @param {string} at @returns {Promise<string>} */
async function realOf(at) {
  try { return await fs.promises.realpath(at); } catch (e) {
    const up = path.dirname(at);
    if (up === at || !['ENOENT', 'ENOTDIR'].includes(/** @type {*} */ (e)?.code)) throw e;
    return path.join(await realOf(up), path.basename(at));
  }
}

/** A project file may name any path: one on another computer is refused before this PC goes there. @param {string} at */
function onThisPc(at) { if (isNetwork(at)) throw sourceError(fill(DEVICES_FILES_NETWORK_TEXT, { path: at }), 'yours'); }

/** Finds the checkout a folder is in, null: none. @returns {(dir: string) => string|null} */
function topFinder() {
  /** @type {Map<string, string|null>} */
  const tops = new Map();
  /** @param {string} dir @returns {string|null} */
  const topOf = (dir) => {
    const known = tops.get(dir);
    if (known !== undefined) return known;
    const up = path.dirname(dir);
    const top = fs.existsSync(path.join(dir, '.git')) ? dir : up === dir ? null : topOf(up);
    tops.set(dir, top);
    return top;
  };
  return topOf;
}
const folderOf = (/** @type {Node} */ node) => (node.kind === 'dir' ? node.real : path.dirname(node.real));

/**
 * The checkouts that projects on this disk lead to, their own among them.
 * @param {Iterable<string>} projectFiles @param {PlanOf} planOf @param {(dir: string) => string|null} topOf @returns {Promise<string[]>}
 */
async function leadsTo(projectFiles, planOf, topOf) {
  /** @type {Set<string>} */
  const found = new Set();
  const note = (/** @type {Node|null} */ node) => { const top = node && topOf(folderOf(node)); if (top) found.add(top); };
  const disk = diskLayer({ sizes: false });
  /** @type {Layer} */
  const noted = {
    ...disk,
    async look(at, hops) { onThisPc(at); const node = await disk.look(at, hops); note(node); return node; },
    async list(dir) { const all = await disk.list(dir); for (const { node } of all) note(node); return all; },
  };
  // A folder that is not whole still leads where it does.
  for (const file of projectFiles) await planOf(noted, file).catch(() => {});
  return [...found];
}

/**
 * The code for an agent on another PC: a file that has sign-ins by its place or name stops the run, which names it.
 * @param {Layer} layer @param {ReturnType<typeof import('../../devices/closedPlaces.js').createClosedPlaces>} places
 * @param {{own: string|null, dirs: string[], planOf: PlanOf}} o  own: a folder that is the agent's own; dirs: the folders the code is taken from
 * @returns {Layer}
 */
export function withoutSignIns(layer, places, { own, dirs, planOf }) {
  /**
   * A project's worktree may stand in a closed place with one of a repo it links to beside it. Only what the registered
   * project's own folder leads to counts, never what this worktree or a branch links to. Looked up once something needs it.
   */
  async function withLinked() {
    const topOf = topFinder();
    const folders = new Set();
    for (const dir of dirs) for (const folder of places.registeredWith(await realOf(dir))) folders.add(folder);
    for (const folder of folders) {
      const files = (await fs.promises.readdir(folder).catch(() => [])).filter((name) => PROJECT_FILE.test(name)).map((name) => path.join(folder, name));
      for (const top of await leadsTo(files, planOf, topOf)) places.alsoRegistered(top);
    }
  }
  /** @type {Promise<void>|null} */
  let linked = null;
  /** @param {string} real */
  async function whyOf(real) {
    if (own && isIn(own, real)) return null;
    if (places.why(real) === 'place') await (linked ??= withLinked());
    return places.why(real);
  }
  return {
    ...layer,
    // A closed place is refused whether or not something is there: the answer must not tell.
    async look(at, hops) {
      onThisPc(at);
      /** @type {string|null} */
      let real = null;
      try { real = await realOf(at); } catch { /* this PC won't say where it is */ }
      const why = real === null ? 'place' : await whyOf(real);
      // A name counts once the file is read: a folder may be called Credentials.
      if (why && why !== 'name') throw closedError(why, at);
      return layer.look(at, hops);
    },
    async read(files, take) {
      for (const { real } of files) { const why = await whyOf(real); if (why) throw closedError(why, real); }
      return layer.read(files, take);
    },
  };
}

/**
 * @param {{closed: string, projectFile: string, sourceDir?: string|null, stagedDir?: string|null, copied?: string|null, asOnDisk: boolean, planOf: PlanOf}} o
 *   closed: a folder never read, whatever links to it (the app's own data), but for copied: a staged_dir the hub brought there from the agent's own PC; asOnDisk: the run takes the project folder as it is, so
 *   what it leads to is what this disk leads to
 * @returns {Promise<(layer: Layer) => Layer>} the layer, which refuses to open anything else
 */
export async function createReach({ closed, projectFile, sourceDir = null, stagedDir = null, copied = null, asOnDisk, planOf }) {
  // An app that has kept nothing yet has no data folder: nothing is in it then.
  const data = await realOf(closed);
  const brought = copied ? await realOf(copied) : null;
  const topOf = topFinder();
  const own = [];
  for (const dir of [path.dirname(projectFile), sourceDir]) if (dir) { const real = await realOf(dir); own.push(topOf(real) ?? real); }
  if (stagedDir) own.push(await realOf(stagedDir));

  /** The other checkouts the folders on this disk lead to. */
  const linkedHere = async () => leadsTo(new Set([projectFile, ...(sourceDir ? [path.join(own[1], path.relative(own[0], await realOf(projectFile)))] : [])]), planOf, topOf);
  /** @type {Promise<string[]>|null} */
  let linked = null;
  /** Folders judged already. @type {Map<string, Promise<boolean>>} */
  const judged = new Map();

  /** @param {string} dir */
  async function mayRead(dir) {
    const real = await realOf(dir);
    if (brought && isIn(brought, real)) return true;
    if (isIn(data, real)) return false;
    if (own.some((top) => isIn(top, real))) return true;
    const top = topOf(real);
    if (!top) return false;
    return asOnDisk || (await (linked ??= linkedHere())).some((t) => isIn(t, top));
  }

  /** @param {Node} node */
  async function check(node) {
    const dir = folderOf(node);
    const may = judged.get(dir) ?? mayRead(dir);
    judged.set(dir, may);
    if (!await may) throw sourceError(fill(isIn(data, await realOf(dir)) ? DEVICES_FILES_OWN_DATA_TEXT : DEVICES_CODE_OUTSIDE_TEXT, { path: node.real }), 'yours');
  }
  return (layer) => ({
    ...layer,
    async look(at, hops) { onThisPc(at); return layer.look(at, hops); },
    async list(dir) { await check(dir); return layer.list(dir); },
    async read(files, take) { for (const file of files) await check(file); return layer.read(files, take); },
  });
}
