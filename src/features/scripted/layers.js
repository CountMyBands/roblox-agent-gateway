// @ts-check
// Where a run's files are read from (sources.js), and the small helpers its parts share: this PC's disk (diskLayer), or
// a commit with some files from disk (gitSources.js). Links are followed; every node says where the file really is.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PLAYTESTS_SCRIPTED_EXPORT_PARALLEL_FILES } from '../../constants/playtests.js';

/**
 * @typedef {{kind: 'file', real: string, size?: number, stamp: string, blob?: string}} FileNode  real: where it really is; stamp: changes
 *   when the file may have; blob: its git object when it comes from a commit
 * @typedef {{kind: 'dir', real: string, tree?: string}} DirNode  tree: its path in the commit it comes from
 * @typedef {FileNode|DirNode} Node
 *
 * @typedef {object} Layer  where a run's files are read from
 * @property {(at: string, hops?: number) => Promise<Node|null>} look  what is at an absolute path, links followed (null: nothing); hops: links followed on the way here
 * @property {(dir: DirNode) => Promise<{name: string, node: Node|null, to?: string}[]>} list  a folder's entries (node null: a link to nothing; to: where it points)
 * @property {(files: FileNode[], take: (file: FileNode, bytes: Buffer) => Promise<void>) => Promise<void>} read  every file's bytes, in any order, only until take is done; one gone since the look is left out
 */

/** What a path that is not there (any more) fails with. */
const GONE = new Set(['ENOENT', 'ENOTDIR', 'ELOOP']);
export const sha256 = (/** @type {Buffer|string} */ bytes) => createHash('sha256').update(bytes).digest('hex');
/** A script's source hash as both ends compute it: with \n line endings (Studio may store either). @param {string} source */
export const sourceHash = (source) => sha256(source.includes('\r\n') ? source.replaceAll('\r\n', '\n') : source);
/** An error whose fault is known. @param {string} message @param {string} fault */
export const sourceError = (message, fault) => Object.assign(new Error(message), { fault });
/** Whether a path names another computer, or a device. Looking at one makes this PC sign in there. @param {string} at */
export const isNetwork = (at) => /^[\\/]{2}/.test(at);
/** Whether a path is a folder or below it. @param {string} dir @param {string} at */
export const isIn = (dir, at) => { const rel = path.relative(dir, at); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };

/**
 * Runs task over items, a few at once. The first failure ends it, once the tasks already running are done.
 * @template T, L @param {T[]} items @param {(item: T, own: L) => Promise<void>} task
 * @param {() => L} [ownOf]  what each of those few keeps for all its items
 */
export async function each(items, task, ownOf = () => /** @type {L} */ (undefined)) {
  let next = 0;
  /** @type {{error: unknown}|null} */
  let failed = null;
  await Promise.all(Array.from({ length: Math.min(PLAYTESTS_SCRIPTED_EXPORT_PARALLEL_FILES, items.length) }, async () => {
    const own = ownOf();
    while (!failed && next < items.length) { try { await task(items[next++], own); } catch (error) { failed ??= { error }; } }
  }));
  if (failed) throw /** @type {{error: unknown}} */ (failed).error;
}

/**
 * Reads files one after another into the same piece of memory: what it answers holds until the next read. A run reads its
 * thousands of files twice, and new memory for each of them stopped the app when the PC was short of it.
 * @returns {(file: string) => Promise<Buffer>}
 */
export function fileReader() {
  let held = Buffer.alloc(0);
  return async (file) => {
    const handle = await fs.promises.open(file);
    try {
      let length = 0;
      // One byte more than it has: only an empty read says it is the end.
      let room = (await handle.stat()).size + 1;
      for (;;) {
        if (room > held.length) { const more = Buffer.allocUnsafeSlow(room); held.copy(more, 0, 0, length); held = more; }
        const { bytesRead } = await handle.read(held, length, held.length - length, length);
        if (!bytesRead) return held.subarray(0, length);
        length += bytesRead;
        if (length === held.length) room = length * 2; // it grew meanwhile; not-a-rule: doubled
      }
    } finally { await handle.close(); }
  };
}

/**
 * This PC's disk. redirect: what a real path stands for instead of the disk's own file there (null: nothing); undefined: the disk's.
 * sizes: false for only where things are, which is quicker: a listed file's size and stamp say nothing then.
 * @param {{redirect?: (real: string) => Promise<Node|null>|undefined, sizes?: boolean}} [o] @returns {Layer}
 */
export function diskLayer({ redirect, sizes = true } = {}) {
  /** @param {string} real @returns {Promise<Node|null>} */
  const nodeOf = async (real) => {
    try {
      const st = await fs.promises.stat(real, { bigint: true });
      return st.isDirectory() ? { kind: 'dir', real } : { kind: 'file', real, size: Number(st.size), stamp: `${real}|${st.size}|${st.mtimeNs}|${st.ctimeNs}|${st.ino}` };
    } catch (e) {
      if (GONE.has(/** @type {*} */ (e)?.code)) return null;
      throw e;
    }
  };
  const look = async (/** @type {string} */ at) => {
    let real;
    try { real = await fs.promises.realpath(at); } catch (e) {
      if (GONE.has(/** @type {*} */ (e)?.code)) return null;
      throw e;
    }
    const elsewhere = redirect?.(real);
    return elsewhere === undefined ? nodeOf(real) : elsewhere;
  };
  return {
    look,
    async list(dir) {
      const entries = await fs.promises.readdir(dir.real, { withFileTypes: true });
      return Promise.all(entries.map(async (e) => {
        const at = path.join(dir.real, e.name);
        // Only links need their real path looked up.
        const node = e.isDirectory() ? { kind: /** @type {const} */ ('dir'), real: at } : e.isSymbolicLink() ? await look(at) : !sizes ? { kind: /** @type {const} */ ('file'), real: at, size: 0, stamp: '' } : await nodeOf(at);
        return { name: e.name, node, ...(!node && e.isSymbolicLink() ? { to: await fs.promises.readlink(at).catch(() => undefined) } : {}) };
      }));
    },
    read: (files, take) => each(files, async (file, readFile) => {
      let bytes;
      try { bytes = await readFile(file.real); } catch (e) { if (GONE.has(/** @type {*} */ (e)?.code)) return; throw e; }
      await take(file, bytes);
    }, fileReader),
  };
}
