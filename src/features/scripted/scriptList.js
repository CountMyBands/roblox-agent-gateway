// @ts-check
// The list of every script a run's copies must hold: path, class and source hash, from what the run's own Rojo server
// serves of its frozen code (rojo/exports.js), plus the harness and tests written in and the settings a run overrides.
// luau/check-sources.luau compares a copy with it: in Edit before Play, and on the server and every client once Play has
// booted. This module builds the list, sends it and reads the answer.
//
// Scripts that live only in the place: the project says where it leaves room for them. A folder it maps from disk holds
// exactly what is on disk (Rojo removes the rest), so a script there that is not listed is an extra and stops the run.
// Where Rojo keeps what it does not know ($ignoreUnknownInstances, a service or folder the project only names, a service
// it never mentions), such a script is the place's own: counted and hashed in the answer. A project may list the ones it
// expects (placeScripts.js); then any other one stops the run too.
//
// A copy also starts with what the project's live sync had put in the place when it was saved: work in the live folder
// that is not in the run's code. Where Rojo keeps what it does not know, the copy's own sync leaves it there. It is no
// script of the place's own, so the check takes it out of the copy first (liveOnly).
import { createHash } from 'node:crypto';
import {
  PLAYTESTS_SCRIPTED_LAYOUT_TEST_FOLDERS, PLAYTESTS_SCRIPTED_LAYOUT_HARNESS_FOLDER, PLAYTESTS_SCRIPTED_SOURCES_HASH_CHARS, PLAYTESTS_SCRIPTED_SOURCES_NAMED,
} from '../../constants/playtests.js';
import { CLIENT_MODULE, RUNNER_MODULE, SERVER_MODULE } from './harness.js';
import { sourceHash } from './layers.js';

/**
 * @typedef {object} ScriptNode  one instance the project manages; those with no script at or below them are left out unless
 *   they change what is kept there
 * @property {string} name
 * @property {string} className
 * @property {boolean} keeps      Rojo leaves instances it does not know alone here
 * @property {string|null} hash   a script's source hash (layers.js sourceHash); null: no script
 * @property {ScriptNode[]} children
 *
 * @typedef {import('./harness.js').Tests} Tests
 * @typedef {{Count: number, Names: string[]}} Some
 * @typedef {{Ok: boolean, Total: number, Matched: number, Stamp?: string, Different: Some, Unreadable: Some, Extra: Some, Missing: Some, Away: Record<string, number>,
 *   PlaceOnly: {Count: number, Hash?: string, Names: string[], Scripts: string[]}, Removed?: {Count: number, Scripts: string[]}, Unlisted: Some, NotThere: Some, LoadQueue?: number, Seconds: number}} Checked  check-sources.luau's answer
 *   PlaceOnly: scripts only the place has; Scripts: "<path>\t<class>" of each; Unlisted: those not on the project's list; NotThere: those on it that the place does not have;
 *   Removed: the live folder's scripts taken out of the copy first, "<path>\t<class>" of each
 */

const SEP = '\u0001';

/** The first few names, and how many more there are. @param {string[]} names @param {number} [count] of all of them, when names holds only some */
export function namesText(names, count = names.length) {
  const shown = names.slice(0, PLAYTESTS_SCRIPTED_SOURCES_NAMED);
  return `${shown.join(', ')}${count > shown.length ? ` and ${count - shown.length} more` : ''}`;
}

/** What a script goes by in a check: its path and its class. @param {string[]} path @param {string} className */
const scriptKey = (path, className) => `${path.join(SEP)}\t${className}`;
/** Every script of a tree, as scriptKey. @param {ScriptNode} root @param {(key: string) => void} take */
export function eachScript(root, take) {
  const walk = (/** @type {ScriptNode} */ node, /** @type {string[]} */ path) => {
    if (node.hash !== null) take(scriptKey(path, node.className));
    for (const c of node.children) walk(c, [...path, partOf(node, c)]);
  };
  walk(root, []);
}

/** What a node goes by in a path from game: its name, a service its class (its name can be changed). @param {ScriptNode} parent @param {ScriptNode} node */
const partOf = (parent, node) => (parent.className === 'DataModel' ? node.className : node.name);
/** @param {ScriptNode} node @param {string[]} path @returns {ScriptNode|null} */
function at(node, path) {
  /** @type {ScriptNode|undefined} */
  let here = node;
  for (const name of path) { const parent = /** @type {ScriptNode|undefined} */ (here); here = parent?.children.find((c) => partOf(parent, c) === name); }
  return here ?? null;
}
/** The node at a path, made where the list has none (keeping what is kept above it). @param {ScriptNode} node @param {string[]} path */
function made(node, path) {
  let here = node;
  for (const [i, name] of path.entries()) {
    const parent = here;
    let next = parent.children.find((c) => partOf(parent, c) === name);
    if (!next) { next = { name, className: i === 0 && node.className === 'DataModel' ? name : 'Folder', keeps: here.keeps, hash: null, children: [] }; here.children.push(next); }
    here = next;
  }
  return here;
}

/** The harness and test modules as they lie in the two PlayTest folders. @param {Tests} tests @returns {{side: 'Server'|'Client', path: string[], hash: string|null}[]} */
function modulesOf(tests) {
  const [units, suites] = PLAYTESTS_SCRIPTED_LAYOUT_TEST_FOLDERS;
  /** @type {{side: 'Server'|'Client', path: string[], source: string|null}[]} */
  const out = [];
  for (const [name, side] of /** @type {[string, 'Server'|'Client'][]} */ ([[SERVER_MODULE, 'Server'], [CLIENT_MODULE, 'Client'], [RUNNER_MODULE, 'Client']])) if (tests.harness[name] != null) out.push({ side, path: [name], source: tests.harness[name] });
  for (const m of tests.units) out.push({ side: 'Server', path: [units, m.name], source: m.source });
  for (const m of tests.serverSuites) out.push({ side: 'Server', path: [suites, m.name], source: m.source });
  for (const m of tests.clientSuites) out.push({ side: 'Client', path: [suites, m.name], source: m.source });
  for (const m of tests.inner ?? []) out.push({ side: m.side, path: [m.folder, ...m.path, m.name], source: m.source });
  return out.map(({ side, path, source }) => ({ side, path, hash: source == null ? null : sourceHash(source) }));
}

/** @param {{root: ScriptNode, fileOf?: (hash: string, name: string) => string|null, placeList?: import('./placeScripts.js').PlaceList|null}} o  placeList: the project's list of place-only scripts */
export function createScriptList({ root, fileOf = () => null, placeList = null }) {
  /** @type {Partial<Record<'Server'|'Client', string[]>>} where the two PlayTest folders are, names from game */
  const harness = {};

  return {
    root,
    /**
     * Whether the project itself brings the harness and every test in, exactly as they are in the run's code: the sync has
     * delivered them, and nothing is written in. Notes where they are.
     * @param {Tests} tests
     */
    hasTests(tests) {
      const modules = modulesOf(tests);
      /** @param {'Server'|'Client'} side */
      const find = (side) => {
        const [first] = modules.filter((m) => m.side === side);
        /** @type {{node: ScriptNode, path: string[]}[]} */
        const queue = [{ node: root, path: [] }];
        for (const { node, path } of queue) {
          if (first && node.name === PLAYTESTS_SCRIPTED_LAYOUT_HARNESS_FOLDER && node.hash === null && at(node, first.path)?.hash) return { node, path };
          for (const child of node.children) queue.push({ node: child, path: [...path, partOf(node, child)] });
        }
        return null;
      };
      const sides = { Server: find('Server'), Client: find('Client') };
      for (const m of modules) {
        const folder = sides[m.side]?.node;
        const node = folder ? at(folder, m.path) : null;
        if (m.hash !== null && (node?.className !== 'ModuleScript' || node.hash !== m.hash)) return false;
        // A test folder the place may add to could hold tests that are not the run's.
        if (m.path.length > 1 && folder && at(folder, m.path.slice(0, 1))?.keeps) return false;
      }
      if (!sides.Server || !sides.Client) return false;
      harness.Server = sides.Server.path;
      harness.Client = sides.Client.path;
      return true;
    },
    /**
     * The harness and tests were written into these folders (inject.luau): there they are the whole of the test folders.
     * @param {Tests} tests @param {string[]} server names from game @param {string[]} client
     */
    wroteTests(tests, server, client) {
      harness.Server = server;
      harness.Client = client;
      const folders = { Server: made(root, server), Client: made(root, client) };
      for (const folder of new Set(Object.values(folders))) folder.children = folder.children.filter((c) => !PLAYTESTS_SCRIPTED_LAYOUT_TEST_FOLDERS.includes(c.name));
      for (const m of modulesOf(tests)) {
        const node = made(folders[m.side], m.path);
        node.hash = m.hash;
        node.className = m.hash === null ? 'Folder' : 'ModuleScript';
        const top = m.path.length > 1 ? at(folders[m.side], m.path.slice(0, 1)) : null;
        if (top) for (let i = 1; i <= m.path.length; i++) /** @type {ScriptNode} */ (at(folders[m.side], m.path.slice(0, i))).keeps = false;
      }
    },
    /**
     * A settings module the run overrides: its source is the wrapped one from now on. Answers why not when what was
     * wrapped was not the project's own. A module only in the place has no entry to change.
     * @param {{Path: string[], Was: string, Now: string}} wrapped @returns {string|null}
     */
    overrode({ Path, Was, Now }) {
      const node = at(root, Path);
      if (!node?.hash) return null;
      if (short(node.hash) !== Was) return Path.join('.');
      node.hash = Now;
      return null;
    },
    harness: () => harness,
    /** Every script's path, class and hash as one hash, and how many there are. */
    summary() {
      /** @type {string[]} */
      const lines = [];
      const walk = (/** @type {ScriptNode} */ node, /** @type {string} */ path) => {
        if (node.hash) lines.push(`${path}\t${node.className}\t${short(node.hash)}`);
        for (const c of node.children) walk(c, path ? `${path}.${c.name}` : partOf(node, c));
      };
      walk(root, '');
      return { count: lines.length, hash: createHash('sha256').update(lines.sort().join('\n')).digest('hex') };
    },
    /** The list as check-sources.luau reads it: [name, class, keeps, hash, children]. */
    encoded: () => JSON.stringify(encode(root)),
    /**
     * The scripts the live project folder has had since the run began (eachScript) that are not in this list, as
     * check-sources.luau reads them. One the project lists as the place's own stays out: it is not the folder's to take.
     * @param {Iterable<string>} live
     */
    liveOnly(live) {
      const own = new Set();
      eachScript(root, (key) => own.add(key));
      return JSON.stringify([...live].filter((key) => !own.has(key) && !placeList?.scripts[key.split(SEP).join('.')]).sort());
    },
    /** The project's list of place-only scripts as check-sources.luau reads it. */
    placeScripts: () => JSON.stringify({ Listed: placeList !== null, Scripts: placeList?.scripts ?? {} }),
    /** Paths check-sources answered, for people: with the project file where it is known. @param {Some} some */
    named(some) {
      return namesText(some.Names.map((raw) => {
        const node = at(root, raw.split(SEP));
        const file = node?.hash ? fileOf(node.hash, node.name) : null;
        return `${shownPath(raw)}${file ? ` (${file})` : ''}`;
      }), some.Count);
    },
  };
}

const short = (/** @type {string} */ hash) => hash.slice(0, PLAYTESTS_SCRIPTED_SOURCES_HASH_CHARS);
/** @param {ScriptNode} node @returns {*[]} */
const encode = (node) => [node.name, node.className, node.keeps ? 1 : 0, node.hash ? short(node.hash) : '', node.children.map(encode)];
/** A path from game as check-sources.luau writes it. @param {string[]} path */
export const listPath = (path) => path.join(SEP);
/** A path check-sources.luau answered, for people. @param {string} raw */
export const shownPath = (raw) => raw.split(SEP).join('.');
/** "<path>\t<class>" for people: "Workspace.Door.Open (Script)". @param {string} line */
export const shownScript = (line) => { const [at, cls] = line.split('\t'); return `${shownPath(at)} (${cls})`; };

/** @typedef {ReturnType<typeof createScriptList>} ScriptList */

/**
 * An empty list (a project that maps no files): everything in the place is its own.
 * @returns {ScriptNode}
 */
export const emptyRoot = () => ({ name: 'game', className: 'DataModel', keeps: true, hash: null, children: [] });
