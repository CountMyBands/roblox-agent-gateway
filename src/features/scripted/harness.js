// @ts-check
// What run_playtest writes into a copy and how it reads the answers: the
// game repo's test harness and tests (found on disk through the files
// adapter), the Luau that injects them and talks to the harness (luau/*.luau),
// and the report: case lines, summaries and the release-check markdown.
// The harness contract (the PlayTest folder name, file names, the in-game
// folder and ready attribute) is kept as documented constants in
// src/constants/playtests.js; the harness folders themselves are found by
// name under the repo's src, so no one's own folder layout is built in.
// v2: lib/scripted-playtests.js (discoverTests, injectLuau, unitLuau,
// READY_LUAU, requestLuau, pollLuau, logLuau, caseLine, summarize,
// reportMarkdown).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PLAYTESTS_SCRIPTED_ERROR_MAX_CHARS, PLAYTESTS_SCRIPTED_LAYOUT_HARNESS_FOLDER,
  PLAYTESTS_SCRIPTED_LAYOUT_FILES, PLAYTESTS_SCRIPTED_LAYOUT_HOOK_MODULE, PLAYTESTS_SCRIPTED_LAYOUT_SEARCH_DEPTH, PLAYTESTS_SCRIPTED_LAYOUT_SEARCH_ROOT, PLAYTESTS_SCRIPTED_LAYOUT_TEST_FOLDERS, PLAYTESTS_SCRIPTED_MAX_ERRORS,
  PLAYTESTS_SCRIPTED_PROTOCOL_FOLDER, PLAYTESTS_SCRIPTED_PROTOCOL_READY_ATTRIBUTE, PLAYTESTS_SCRIPTED_READY_POLL_SECONDS, PLAYTESTS_SCRIPTED_READY_WAIT_SECONDS,
  PLAYTESTS_SCRIPTED_PLACE_SCRIPTS_SHOWN, PLAYTESTS_SCRIPTED_REPORT_PART_BYTES, PLAYTESTS_SCRIPTED_RESULT_POLL_SECONDS, PLAYTESTS_SCRIPTED_RESULT_WAIT_SECONDS, PLAYTESTS_SCRIPTED_SOURCES_NAMED, PLAYTESTS_SCRIPTED_SOURCES_SKIP_SERVICES,
  PLAYTESTS_SCRIPTED_SOURCES_STAMP_ATTRIBUTE, PLAYTESTS_SCRIPTED_SOURCES_STATE_ATTRIBUTE, PLAYTESTS_SCRIPTED_SOURCES_WAIT_SECONDS,
  PLAYTESTS_SCRIPTED_UNIT_REPORT_MAX_CHARS, PLAYTESTS_SCRIPTED_UNIT_REPORT_MESSAGE_CHARS, PLAYTESTS_SCRIPTED_UNITS_BOX_SERVICE, PLAYTESTS_SCRIPTED_UNITS_BOX_PREFIX,
  PLAYTESTS_SCRIPTED_OVERRIDES_MARK_ATTRIBUTE, PLAYTESTS_SCRIPTED_OVERRIDES_APPLIED_ATTRIBUTE, PLAYTESTS_SCRIPTED_OVERRIDES_ERROR_ATTRIBUTE,
  PLAYTESTS_SCRIPTED_CLIENTS_LINE, PLAYTESTS_SCRIPTED_MULTI_CLIENT_ARGS_KEY, PLAYTESTS_SCRIPTED_CLIENT_NUMBER_ATTRIBUTE, PLAYTESTS_SCRIPTED_MULTI_CLIENT_SCRIPT,
  PLAYTESTS_SCRIPTED_MULTI_CLIENT_LOG_WAIT_SECONDS, PLAYTESTS_SCRIPTED_PROTOCOL_CLIENT_API, PLAYTESTS_SCRIPTED_MANUAL_LINE, PLAYTESTS_SCRIPTED_WIRE_LINE,
  PLAYTESTS_SCRIPTED_WIRE_PHASE_ATTRIBUTE, PLAYTESTS_SCRIPTED_WIRE_MOVED_ATTRIBUTE, PLAYTESTS_SCRIPTED_WIRE_BURST_SECONDS, PLAYTESTS_SCRIPTED_WIRE_SAMPLE_SECONDS,
  PLAYTESTS_SCRIPTED_WIRE_STATE_ATTRIBUTE, PLAYTESTS_SCRIPTED_WIRE_WAIT_SECONDS, PLAYTESTS_SCRIPTED_LAYOUT_MODULE_DEPTH,
  PLAYTESTS_SCRIPTED_INJECT_STAGING_SERVICE, PLAYTESTS_SCRIPTED_INJECT_STAGING_NAME, PLAYTESTS_SCRIPTED_INJECT_MODULE_TOO_BIG_TEXT,
  PLAYTESTS_SCRIPTED_STAGED_MODELS_NAME, PLAYTESTS_SCRIPTED_STAGED_MODELS_SERVICE,
  PLAYTESTS_SCRIPTED_QUOTE_CHARS, PLAYTESTS_SCRIPTED_HELPER_LINE, PLAYTESTS_SCRIPTED_HELPER_NAMED_TEXT,
} from '../../constants/playtests.js';
import { DEVICES_LINK_CHUNK_BYTES } from '../../constants/devices.js';
import { fill } from '../../core/text.js';

/**
 * @typedef {object} Files  the hub's disk, as run_playtest reads it (tests pass a temp dir or a fake)
 * @property {(p: string) => boolean} exists
 * @property {(p: string) => string|null} readFile   text of a file, null when it is not a file
 * @property {(dir: string) => string[]} list        names in a folder, [] when it can't be read
 * @property {(p: string) => string} realpath        follows links (a game's harness files may link to a shared framework's)
 * @property {(dir: string) => void} mkdir           with parents
 * @property {(p: string, text: string) => void} writeFile
 *
 * @typedef {{name: string, source: string}} Module
 * @typedef {{side: 'Server'|'Client', folder: string, path: string[], name: string, source: string|null}} Inner
 *   what lies below the top of PlayTest/Units and PlayTest/Suites (and a top-level folder): written in as Rojo syncs it
 *   (source null: a Folder), never a unit or suite of its own (PLAYTESTS_SCRIPTED_LAYOUT_MODULE_DEPTH)
 * @typedef {{serverDir: string|null, clientDir: string|null, harness: Record<string, string|null>, units: Module[], serverSuites: Module[], clientSuites: Module[], inner?: Inner[]}} Tests
 */

const CLIENTS_LINE = new RegExp(PLAYTESTS_SCRIPTED_CLIENTS_LINE, 'm');

/**
 * How many clients a suite asks for: its `-- clients = N` line (PLAYTESTS_SCRIPTED_CLIENTS_LINE) in either half, the
 * larger if both; 1 without one.
 * @param {Tests} tests @param {string} name @returns {number}
 */
export function suiteClients(tests, name) {
  let clients = 1;
  for (const suite of [...tests.serverSuites, ...tests.clientSuites]) {
    if (suite.name !== name) continue;
    const asked = Number(CLIENTS_LINE.exec(suite.source)?.[1]);
    if (asked > clients) clients = asked;
  }
  return clients;
}

const MANUAL_LINE = new RegExp(PLAYTESTS_SCRIPTED_MANUAL_LINE, 'm');
const HELPER_LINE = new RegExp(PLAYTESTS_SCRIPTED_HELPER_LINE, 'm');
const WIRE_LINE = new RegExp(PLAYTESTS_SCRIPTED_WIRE_LINE, 'm');
/** @param {Tests} tests @param {string} name @param {RegExp} line */
const suiteSays = (tests, name, line) => [...tests.serverSuites, ...tests.clientSuites].some((suite) => suite.name === name && line.test(suite.source));

/** A suite that runs only when named (`-- manual` in either half; PLAYTESTS_SCRIPTED_MANUAL_LINE). @param {Tests} tests @param {string} name */
export const suiteManual = (tests, name) => suiteSays(tests, name, MANUAL_LINE);

/**
 * A module among the suites that is none: a `-- helper` line in either half (PLAYTESTS_SCRIPTED_HELPER_LINE), or the
 * harness's hook module (PLAYTESTS_SCRIPTED_LAYOUT_HOOK_MODULE). @param {Tests} tests @param {string} name
 */
export const suiteHelper = (tests, name) => name === PLAYTESTS_SCRIPTED_LAYOUT_HOOK_MODULE || suiteSays(tests, name, HELPER_LINE);
/** The unit modules, without the helpers among them. @param {Tests} tests */
export const unitModules = (tests) => tests.units.filter((u) => !HELPER_LINE.test(u.source));
/** The helpers among the unit modules, which the harness must not run (unitLuau). @param {Tests} tests */
export const unitHelpers = (tests) => tests.units.filter((u) => HELPER_LINE.test(u.source)).map((u) => u.name);
/** PLAYTESTS_SCRIPTED_HELPER_NAMED_TEXT for these names. @param {string[]} names */
export const helperNamedText = (names) => fill(PLAYTESTS_SCRIPTED_HELPER_NAMED_TEXT, names.length === 1 ? { names: names[0], are: 'is a helper', suites: 'a suite' } : { names: names.join(', '), are: 'are helpers', suites: 'suites' });

/** A suite asking for the wire meter (`-- wire = true` in either half; PLAYTESTS_SCRIPTED_WIRE_LINE). @param {Tests} tests @param {string} name */
export const suiteWire = (tests, name) => suiteSays(tests, name, WIRE_LINE);

/** @type {Files} */
export const nodeFiles = {
  exists: (p) => fs.existsSync(p),
  readFile: (p) => { try { return fs.statSync(p).isFile() ? fs.readFileSync(p, 'utf8') : null; } catch { return null; } },
  list: (dir) => { try { return fs.readdirSync(dir); } catch { return []; } },
  realpath: (p) => fs.realpathSync(p),
  mkdir: (dir) => { fs.mkdirSync(dir, { recursive: true }); },
  writeFile: (p, text) => { fs.writeFileSync(p, text, 'utf8'); },
};

// ------------------------------------------------------------ the layout

const LUA_FILE = /^([A-Za-z0-9_ .-]+)\.luau?$/; // not-a-rule: file-name pattern
const baseName = (/** @type {string} */ file) => file.replace(/\.luau?$/, '');
/** The harness module names: Service (server), Controller and Runner (client). */
export const [SERVER_MODULE, CLIENT_MODULE, RUNNER_MODULE] = PLAYTESTS_SCRIPTED_LAYOUT_FILES.map(baseName);
export const [UNITS_FOLDER, SUITES_FOLDER] = PLAYTESTS_SCRIPTED_LAYOUT_TEST_FOLDERS;
/** The suite name of a case about the unit run as a whole. */
export const UNITS_SUITE = `(${UNITS_FOLDER.toLowerCase()})`;
const PROTOCOL_DOT = PLAYTESTS_SCRIPTED_PROTOCOL_FOLDER.indexOf('.');
/** 'ReplicatedStorage.PlayTest': the service and the folder in it the harness talks through. */
export const PROTOCOL_SERVICE = PLAYTESTS_SCRIPTED_PROTOCOL_FOLDER.slice(0, PROTOCOL_DOT);
export const PROTOCOL_FOLDER = PLAYTESTS_SCRIPTED_PROTOCOL_FOLDER.slice(PROTOCOL_DOT + 1);

/** A folder's init module as Rojo reads it (init.lua or init.luau), or null. @param {Files} files @param {string} dir */
const initOf = (files, dir) => files.readFile(path.join(dir, 'init.lua')) ?? files.readFile(path.join(dir, 'init.luau'));

/**
 * A test folder's modules as Rojo syncs them: its top-level modules (files, and folders with an init module) are the
 * units or suites; everything below them, and top-level plain folders, goes to inner (PLAYTESTS_SCRIPTED_LAYOUT_MODULE_DEPTH).
 * @param {Files} files @param {string} dir @param {{side: 'Server'|'Client', folder: string, inner: Inner[]}} o
 * @returns {Module[]}
 */
function moduleFiles(files, dir, { side, folder, inner }) {
  /** @type {Module[]} */
  const top = [];
  /** @param {string} at @param {string[]} where */
  const walk = (at, where) => {
    for (const entry of [...files.list(at)].sort((a, b) => a.localeCompare(b))) {
      const full = path.join(at, entry);
      const match = LUA_FILE.exec(entry);
      if (match) {
        const name = match[1];
        if (/\.(server|client)$/.test(name) || name === 'init') continue;
        const source = files.readFile(full);
        if (source == null) continue;
        if (where.length) inner.push({ side, folder, path: where, name, source });
        else top.push({ name, source });
        continue;
      }
      if (where.length >= PLAYTESTS_SCRIPTED_LAYOUT_MODULE_DEPTH || files.readFile(full) != null || !files.list(full).length) continue;
      const init = initOf(files, full);
      if (init != null && !where.length) top.push({ name: entry, source: init });
      else inner.push({ side, folder, path: where, name: entry, source: init });
      walk(full, [...where, entry]);
    }
  };
  walk(dir, []);
  return top.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The harness's two folders in a repo: folders named
 * PLAYTESTS_SCRIPTED_LAYOUT_HARNESS_FOLDER under its src, at most
 * PLAYTESTS_SCRIPTED_LAYOUT_SEARCH_DEPTH deep; the server one holds the
 * server module, the client one the client module. Shallowest first, then by
 * name, so every run finds the same folders.
 * @param {string} repoDir @param {Files} [files] @returns {{serverDir: string|null, clientDir: string|null}}
 */
export function findHarnessDirs(repoDir, files = nodeFiles) {
  const [serverFile, clientFile] = PLAYTESTS_SCRIPTED_LAYOUT_FILES;
  /** @type {string|null} */ let serverDir = null;
  /** @type {string|null} */ let clientDir = null;
  let level = [path.join(repoDir, PLAYTESTS_SCRIPTED_LAYOUT_SEARCH_ROOT)];
  for (let depth = 0; depth <= PLAYTESTS_SCRIPTED_LAYOUT_SEARCH_DEPTH && level.length && !(serverDir && clientDir); depth += 1) {
    /** @type {string[]} */
    const next = [];
    for (const dir of level) {
      if (path.basename(dir) === PLAYTESTS_SCRIPTED_LAYOUT_HARNESS_FOLDER) {
        if (!serverDir && files.readFile(path.join(dir, serverFile)) !== null) serverDir = dir;
        if (!clientDir && files.readFile(path.join(dir, clientFile)) !== null) clientDir = dir;
      }
      // Source files and dot folders hold no harness; anything else may be a folder (listing a file gives nothing).
      for (const name of [...files.list(dir)].sort()) if (!name.startsWith('.') && !LUA_FILE.test(name)) next.push(path.join(dir, name));
    }
    level = next;
  }
  return { serverDir, clientDir };
}

/**
 * What a repo holds for scripted tests: the harness files and its own units
 * and suites. The Runner falls back to the file the game's Controller links
 * to (a shared framework's), so a game without its own Runner link still runs.
 * @param {string} repoDir @param {Files} [files] @returns {Tests}
 */
export function discoverTests(repoDir, files = nodeFiles) {
  const { serverDir, clientDir } = findHarnessDirs(repoDir, files);
  const [serverFile, clientFile, runnerFile] = PLAYTESTS_SCRIPTED_LAYOUT_FILES;
  /** @type {Record<string, string|null>} */
  const harness = {};
  if (serverDir) harness[SERVER_MODULE] = files.readFile(path.join(serverDir, serverFile));
  if (clientDir) {
    harness[CLIENT_MODULE] = files.readFile(path.join(clientDir, clientFile));
    harness[RUNNER_MODULE] = files.readFile(path.join(clientDir, runnerFile));
    if (!harness[RUNNER_MODULE] && harness[CLIENT_MODULE]) {
      try { harness[RUNNER_MODULE] = files.readFile(path.join(path.dirname(files.realpath(path.join(clientDir, clientFile))), runnerFile)); } catch { /* no linked Runner */ }
    }
  }
  /** @type {Inner[]} */
  const inner = [];
  return {
    serverDir, clientDir, harness,
    units: serverDir ? moduleFiles(files, path.join(serverDir, UNITS_FOLDER), { side: 'Server', folder: UNITS_FOLDER, inner }) : [],
    serverSuites: serverDir ? moduleFiles(files, path.join(serverDir, SUITES_FOLDER), { side: 'Server', folder: SUITES_FOLDER, inner }) : [],
    clientSuites: clientDir ? moduleFiles(files, path.join(clientDir, SUITES_FOLDER), { side: 'Client', folder: SUITES_FOLDER, inner }) : [],
    inner,
  };
}

/** Whether the repo has the whole harness (server, client and runner modules). @param {Tests} tests */
export const hasHarness = (tests) => Boolean(tests.harness[SERVER_MODULE] && tests.harness[CLIENT_MODULE] && tests.harness[RUNNER_MODULE]);

/** Every suite name, server and client together, without the helpers (suiteHelper). @param {Tests} tests */
export const suiteNames = (tests) => [...new Set([...tests.serverSuites, ...tests.clientSuites].map((s) => s.name))].filter((name) => !suiteHelper(tests, name)).sort();

/**
 * Spreads suites over n copies, each copy's share about even.
 * @param {string[]} names @param {number} n @returns {string[][]}
 */
export function partition(names, n) {
  /** @type {string[][]} */
  const groups = Array.from({ length: Math.max(1, Math.min(n, names.length || 1)) }, () => []);
  names.forEach((name, i) => groups[i % groups.length].push(name));
  return groups;
}

/**
 * Shares n copies out over groups of suites: one each to start with, then to whichever has the most suites a copy; never
 * more than a group has suites. @param {number} n @param {number[]} sizes @returns {number[]}
 */
export function spread(n, sizes) {
  const given = sizes.map((size) => Math.min(1, size));
  for (let left = n - given.reduce((a, b) => a + b, 0); left > 0; left--) {
    const at = sizes.reduce((best, size, i) => (given[i] < size && (best < 0 || size / given[i] > sizes[best] / given[best]) ? i : best), -1);
    if (at < 0) break;
    given[at] += 1;
  }
  return given;
}

// ------------------------------------------------------------ the Luau

const LUAU_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'luau');
const INCLUDE = /^--@include ([\w-]+)[ \t]*$/gm;
/** @param {string} name @returns {string} */
const load = (name) => fs.readFileSync(path.join(LUAU_DIR, `${name}.luau`), 'utf8').replace(/\r\n/g, '\n')
  .replace(INCLUDE, (_m, inner) => load(inner).replace(/\n$/, ''));
const SCRIPTS = Object.freeze({
  inject: load('inject'), overrides: load('overrides'), overridesTail: load('overrides-tail'), readSettings: load('read-settings'), modelsStage: load('models-stage'), modelsPlace: load('models-place'), units: load('units'), unitsPoll: load('units-poll'), unitsAck: load('units-ack'), ready: load('ready'), request: load('request'), poll: load('poll'), log: load('log'),
  multiServer: load('multi-server'), multiClient: load('multi-client'), multiTrial: load('multi-trial'), multiStart: load('multi-start'), multiPoll: load('multi-poll'), multiClean: load('multi-clean'),
  checkSources: load('check-sources'),
  wireSample: load('wire-sample'), wireRead: load('wire-read'), wireState: load('wire-state'), players: load('players'),
});

/** A JS value as a Luau string literal (JSON escapes are Luau escapes). @param {*} v */
const str = (v) => JSON.stringify(String(v ?? ''));
/** Fills __NAME__ placeholders with already-quoted literals or trusted numbers. @param {string} template @param {Record<string, string|number>} values */
const fillLuau = (template, values) => template.replace(/__([A-Z_]+)__/g, (m, name) => (Object.hasOwn(values, name) ? String(values[name]) : m));
const LAYOUT = { HARNESS_FOLDER: str(PROTOCOL_FOLDER), SERVER_MODULE: str(SERVER_MODULE), CLIENT_MODULE: str(CLIENT_MODULE), RUNNER_MODULE: str(RUNNER_MODULE) };
const PROTOCOL = { PROTOCOL_SERVICE: str(PROTOCOL_SERVICE), PROTOCOL_FOLDER: str(PROTOCOL_FOLDER) };
const STAGING = { STAGING_SERVICE: str(PLAYTESTS_SCRIPTED_INJECT_STAGING_SERVICE), STAGING_NAME: str(PLAYTESTS_SCRIPTED_INJECT_STAGING_NAME) };

/**
 * A Luau long string that the text inside cannot close early.
 * @param {string} text
 */
export function luauLongString(text) {
  // The first closing bracket in text + close must be the one we add (a
  // trailing "]" in text would otherwise close "]]" one character early).
  let level = 0;
  while (`${text}]${'='.repeat(level)}]`.indexOf(`]${'='.repeat(level)}]`) !== text.length) level++;
  const eq = '='.repeat(level);
  // A long string drops one newline right after its opening bracket.
  return `[${eq}[\n${text}]${eq}]`;
}

/** Bytes a piece of Luau takes in the execute_luau message (JSON-escaped, as it crosses the device link). @param {string} text */
const sentBytes = (text) => Buffer.byteLength(JSON.stringify(text));
const MB = 1024 * 1024; // not-a-rule: bytes in a megabyte

/**
 * Edit-mode Luau that writes the harness and test modules into the copy: one or more parts, sent in order, each at most
 * maxBytes as sent (default devices.DEVICES_LINK_CHUNK_BYTES, the link's piece size). Every part but the last answers
 * STAGED <n>; the last swaps everything in and answers OK <modules> <server folder> <client folder>
 * (PLAYTESTS_SCRIPTED_INJECT_STAGING_SERVICE). A module is never split: one bigger than a part throws
 * PLAYTESTS_SCRIPTED_INJECT_MODULE_TOO_BIG_TEXT.
 * @param {Tests} tests @param {number} [maxBytes] @returns {string[]}
 */
export function injectSteps(tests, maxBytes = DEVICES_LINK_CHUNK_BYTES) {
  /** @type {{text: string, label: string}[]} */
  const entries = [];
  // {side, folder, name, source (nil: a Folder), {path...}}: a module below the top goes inside what is above it.
  const add = (/** @type {string} */ side, /** @type {string} */ folder, /** @type {string} */ name, /** @type {string|null} */ source, /** @type {string[]} */ where = []) => entries.push({
    text: `{${str(side)},${str(folder)},${str(name)},${source == null ? 'nil' : luauLongString(source)},{${where.map(str).join(',')}}}`,
    label: [side, folder, ...where, name].filter(Boolean).join('/'),
  });
  const { harness } = tests;
  if (harness[SERVER_MODULE]) add('Server', '', SERVER_MODULE, /** @type {string} */ (harness[SERVER_MODULE]));
  if (harness[CLIENT_MODULE]) add('Client', '', CLIENT_MODULE, /** @type {string} */ (harness[CLIENT_MODULE]));
  if (harness[RUNNER_MODULE]) add('Client', '', RUNNER_MODULE, /** @type {string} */ (harness[RUNNER_MODULE]));
  for (const unit of tests.units) add('Server', UNITS_FOLDER, unit.name, unit.source);
  for (const suite of tests.serverSuites) add('Server', SUITES_FOLDER, suite.name, suite.source);
  for (const suite of tests.clientSuites) add('Client', SUITES_FOLDER, suite.name, suite.source);
  // Below the top, each after what holds it (shallowest first; walk order keeps a folder before its contents).
  for (const m of [...(tests.inner ?? [])].sort((a, b) => a.path.length - b.path.length)) add(m.side, m.folder, m.name, m.source, m.path);
  const part = (/** @type {string[]} */ texts, /** @type {boolean} */ first, /** @type {boolean} */ last) => fillLuau(SCRIPTS.inject, {
    ...LAYOUT, ...STAGING, FIRST: String(first), LAST: String(last), ENTRIES: `{${texts.join(',\n')}}`, TEST_FOLDERS: `{${PLAYTESTS_SCRIPTED_LAYOUT_TEST_FOLDERS.map(str).join(', ')}}`,
  });
  // What a part costs besides its entries (the script, as sent), and each entry with the separator before it.
  const room = maxBytes - sentBytes(part([], true, true));
  /** @type {string[][]} */
  const groups = [[]];
  let used = 0;
  for (const entry of entries) {
    const cost = sentBytes(`${entry.text},\n`);
    if (cost > room) throw new Error(fill(PLAYTESTS_SCRIPTED_INJECT_MODULE_TOO_BIG_TEXT, { module: entry.label, mb: (cost / MB).toFixed(1), max: (maxBytes / MB).toFixed(1) }));
    if (used + cost > room && groups[groups.length - 1].length) { groups.push([]); used = 0; }
    groups[groups.length - 1].push(entry.text);
    used += cost;
  }
  return groups.map((texts, i) => part(texts, i === 0, i === groups.length - 1));
}

/** The whole write as one part, whatever its size (injectSteps). @param {Tests} tests */
export const injectLuau = (tests) => injectSteps(tests, Number.POSITIVE_INFINITY)[0];

const UNITS_BOX = { BOX_SERVICE: str(PLAYTESTS_SCRIPTED_UNITS_BOX_SERVICE), BOX_PREFIX: str(PLAYTESTS_SCRIPTED_UNITS_BOX_PREFIX) };
/**
 * Edit-mode Luau that starts the unit modules (optionally only names containing filter) in a thread of their own under
 * this id and answers STARTED at once; the same id again starts nothing new (PLAYTESTS_SCRIPTED_UNITS_BOX_PREFIX).
 * @param {string} id @param {string|null|undefined} filter @param {string[]} [helpers] modules there that are no units (unitHelpers)
 */
export const unitLuau = (id, filter, helpers = []) => fillLuau(SCRIPTS.units, {
  HELPERS: `{${helpers.map((name) => `[${str(name)}] = true`).join(', ')}}`,
  ...LAYOUT, ...UNITS_BOX, ID: str(id), UNITS_FOLDER: str(UNITS_FOLDER), FILTER: filter ? str(filter) : 'nil',
  MAX_CHARS: PLAYTESTS_SCRIPTED_UNIT_REPORT_MAX_CHARS, MESSAGE_CHARS: PLAYTESTS_SCRIPTED_UNIT_REPORT_MESSAGE_CHARS,
});
/** Edit-mode Luau answering the unit run's report, UNITS_ERROR <message>, UNITS_NOT_STARTED or UNITS_PENDING. @param {string} id */
export const unitPollLuau = (id) => fillLuau(SCRIPTS.unitsPoll, { ...UNITS_BOX, ID: str(id), WAIT_SECONDS: PLAYTESTS_SCRIPTED_RESULT_WAIT_SECONDS, POLL_SECONDS: PLAYTESTS_SCRIPTED_RESULT_POLL_SECONDS });
/** Edit-mode Luau that drops the unit run's report once the gateway has read it: ACKED, or GONE. @param {string} id */
export const unitAckLuau = (id) => fillLuau(SCRIPTS.unitsAck, { ...UNITS_BOX, ID: str(id) });

const OVERRIDE_ATTRIBUTES = {
  MARK_ATTRIBUTE: str(PLAYTESTS_SCRIPTED_OVERRIDES_MARK_ATTRIBUTE), APPLIED_ATTRIBUTE: str(PLAYTESTS_SCRIPTED_OVERRIDES_APPLIED_ATTRIBUTE), ERROR_ATTRIBUTE: str(PLAYTESTS_SCRIPTED_OVERRIDES_ERROR_ATTRIBUTE),
};
/** The first line of a wrapped settings module; its own code follows inside a function. */
export const OVERRIDES_HEAD = "-- run_playtest overrides, in this test copy only: the module's own code runs unchanged inside, then the keys are set.\nlocal __RAG_value = (function(...)";
/**
 * Edit Luau that wraps the settings ModuleScript at modulePath (names from game) with these overrides and requires it
 * once: answers OVERRIDES <[{Key, Old}|{Key, OldText}]> and WRAPPED <[{Path, Was, Now}]>, or OVERRIDES_ERROR <why> (PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY).
 * With place (the game's keys, placeRows.js) the place key's row also has Names: {Shipped, Now}, its row's name before and after.
 * @param {string[]} modulePath @param {{key: string, path: string[], value: *}[]} overrides @param {{set: {key: string}, name: {path: string[]}}|null} [place]
 */
export function overridesLuau(modulePath, overrides, place = null) {
  const tail = fillLuau(SCRIPTS.overridesTail, { ...OVERRIDE_ATTRIBUTES, PLACE: place ? `__RAG_HttpService:JSONDecode(${luauLongString(JSON.stringify({ Set: place.set.key, Name: place.name.path }))})` : 'nil', OVERRIDES: luauLongString(JSON.stringify(overrides.map((o) => ({ Key: o.key, Path: o.path, Value: o.value })))) });
  return fillLuau(SCRIPTS.overrides, {
    ...OVERRIDE_ATTRIBUTES, PATH: `{${modulePath.map(str).join(', ')}}`, KEYS: `{${overrides.map((o) => str(o.key)).join(', ')}}`,
    HEAD: luauLongString(OVERRIDES_HEAD), TAIL: luauLongString(tail),
  });
}

const MODELS_AT = { SERVICE: str(PLAYTESTS_SCRIPTED_STAGED_MODELS_SERVICE), NAME: str(PLAYTESTS_SCRIPTED_STAGED_MODELS_NAME) };
/** Luau for any side that compares the run's settings there (read-settings.luau): SETTINGS <{Wrong: [{Key, Is}], Read}> or SETTINGS_ERROR <why>. @param {ReturnType<typeof import('./placeRows.js').readBack>} reads */
export const readSettingsLuau = (reads) => fillLuau(SCRIPTS.readSettings, { READS: luauLongString(JSON.stringify(reads.map((r) => ({ Path: r.path, Keys: r.keys })))) });

/** Edit Luau making an empty box for each of the run's staged models (models-stage.luau): MODELS_STAGED <boxes>. @param {number} count */
export const stageModelsLuau = (count) => fillLuau(SCRIPTS.modelsStage, { ...MODELS_AT, COUNT: count });
/** Edit Luau checking the staged models and moving them to their places (models-place.luau): MODELS_PLACED <json> or MODELS_ERROR <file>: <why>. @param {import('./staged.js').StagedModel[]} models */
export const placeModelsLuau = (models) => fillLuau(SCRIPTS.modelsPlace, { ...MODELS_AT, LIST: luauLongString(JSON.stringify(models.map((m) => ({ File: m.file, Parent: m.parent.split('.'), Roots: m.roots, Instances: m.instances, Replace: m.replace })))) });
/** The box a staged model's file is put in, as a path from game. @param {number} i its place in the list, from 0 */
export const modelBox = (i) => `game.${PLAYTESTS_SCRIPTED_STAGED_MODELS_SERVICE}.${PLAYTESTS_SCRIPTED_STAGED_MODELS_NAME}.${i + 1}`;

/** Server Luau answering READY once the harness and its test player are ready. */
export const readyLuau = () => fillLuau(SCRIPTS.ready, { ...PROTOCOL, READY_ATTRIBUTE: str(PLAYTESTS_SCRIPTED_PROTOCOL_READY_ATTRIBUTE), WAIT_SECONDS: PLAYTESTS_SCRIPTED_READY_WAIT_SECONDS, POLL_SECONDS: PLAYTESTS_SCRIPTED_READY_POLL_SECONDS });

/** Server Luau asking the harness to run these suites (all when names is null). @param {string} id @param {string[]|null} names */
export const requestLuau = (id, names) => fillLuau(SCRIPTS.request, { ...PROTOCOL, ID: str(id), NAMES: names ? `HttpService:JSONDecode(${luauLongString(JSON.stringify(names))})` : 'nil' });

/** The first line of one part of a long report (report-part.luau): the next part's first byte (0: none) and the whole report's bytes. */
export const REPORT_PART = /^PART (\d+) (\d+)\n/;
/** @param {number} from the first byte of the report to answer (1: its start) */
const partOf = (from) => ({ FROM: Math.trunc(from), PART_BYTES: PLAYTESTS_SCRIPTED_REPORT_PART_BYTES });

/** Server Luau answering the harness's Response for this id from that byte on (report-part.luau), or PENDING. @param {string} id @param {number} [from] */
export const pollLuau = (id, from = 1) => fillLuau(SCRIPTS.poll, { ...PROTOCOL, ...partOf(from), ID: str(id), WAIT_SECONDS: PLAYTESTS_SCRIPTED_RESULT_WAIT_SECONDS, POLL_SECONDS: PLAYTESTS_SCRIPTED_RESULT_POLL_SECONDS });

/** One datamodel's LogService errors since a Unix time (s). @param {number} since */
export const logLuau = (since) => fillLuau(SCRIPTS.log, { SINCE: Number(since) || 0, MAX_CHARS: PLAYTESTS_SCRIPTED_ERROR_MAX_CHARS, LIMIT: PLAYTESTS_SCRIPTED_MAX_ERRORS });

const MULTI = { SCRIPT: str(PLAYTESTS_SCRIPTED_MULTI_CLIENT_SCRIPT), MAX_CHARS: PLAYTESTS_SCRIPTED_ERROR_MAX_CHARS, LIMIT: PLAYTESTS_SCRIPTED_MAX_ERRORS };

/**
 * Edit Luau that writes the gateway's multi-client scripts into the copy and starts a Studio multiplayer test of
 * these suites with a server and `clients` clients; answers STARTED at once (multiPollLuau collects the report).
 *   wire: the test's server waits for the gateway's wire samplers before the suites and for their rows after (wire*Luau)
 *   check: the server waits before the suites until the gateway has checked every side's code (stateLuau), and ends the test when it says stop
 * @param {{id: string, names: string[], clients: number, bootSeconds: number, suiteSeconds: number, wire?: boolean, check?: boolean}} o
 */
export function multiStartLuau({ id, names, clients, bootSeconds, suiteSeconds, wire = false, check = false }) {
  const server = fillLuau(SCRIPTS.multiServer, {
    ...LAYOUT, ...PROTOCOL, ...MULTI, ARGS_KEY: str(PLAYTESTS_SCRIPTED_MULTI_CLIENT_ARGS_KEY), READY_ATTRIBUTE: str(PLAYTESTS_SCRIPTED_PROTOCOL_READY_ATTRIBUTE),
    CLIENT_NUMBER_ATTRIBUTE: str(PLAYTESTS_SCRIPTED_CLIENT_NUMBER_ATTRIBUTE), CLIENT_API: str(PLAYTESTS_SCRIPTED_PROTOCOL_CLIENT_API), SUITES_FOLDER: str(SUITES_FOLDER),
    POLL_SECONDS: PLAYTESTS_SCRIPTED_READY_POLL_SECONDS, LOG_WAIT_SECONDS: PLAYTESTS_SCRIPTED_MULTI_CLIENT_LOG_WAIT_SECONDS, WIRE_STATE_ATTRIBUTE: str(PLAYTESTS_SCRIPTED_WIRE_STATE_ATTRIBUTE),
    CODE_STATE_ATTRIBUTE: str(PLAYTESTS_SCRIPTED_SOURCES_STATE_ATTRIBUTE),
  });
  const client = fillLuau(SCRIPTS.multiClient, { ...MULTI, BOOT_SECONDS: Math.ceil(bootSeconds) });
  return startLuau(id, clients, server, client, { Id: id, Names: names, Clients: clients, BootSeconds: bootSeconds, SuiteSeconds: suiteSeconds, ...(wire ? { Wire: true, WireSeconds: PLAYTESTS_SCRIPTED_WIRE_WAIT_SECONDS } : {}), ...(check ? { Check: true, CheckSeconds: PLAYTESTS_SCRIPTED_SOURCES_WAIT_SECONDS } : {}) });
}

/** @param {string} id @param {number} clients @param {string} server @param {string} client @param {Record<string, *>} request what the test's arguments carry to the server script */
const startLuau = (id, clients, server, client, request) => fillLuau(SCRIPTS.multiStart, {
  ...MULTI, ID: str(id), CLIENTS: Math.trunc(clients), ARGS_KEY: str(PLAYTESTS_SCRIPTED_MULTI_CLIENT_ARGS_KEY),
  SERVER_SOURCE: luauLongString(server), CLIENT_SOURCE: luauLongString(client), REQUEST: luauLongString(JSON.stringify(request)),
});

/**
 * Edit Luau that starts a multiplayer test in a trial's empty place, which needs no harness: its server answers
 * {Joined, Clients} once every client has joined, or after joinSeconds (multiPollLuau collects it).
 * @param {{id: string, clients: number, joinSeconds: number}} o
 */
export const multiTrialLuau = ({ id, clients, joinSeconds }) => startLuau(id, clients,
  fillLuau(SCRIPTS.multiTrial, { ARGS_KEY: str(PLAYTESTS_SCRIPTED_MULTI_CLIENT_ARGS_KEY), POLL_SECONDS: PLAYTESTS_SCRIPTED_READY_POLL_SECONDS }),
  '-- A trial asks nothing of its players but to join.', { Id: id, Trial: true, Clients: clients, JoinSeconds: joinSeconds });

/** Edit Luau answering the multi-client test's JSON report for this id from that byte on (report-part.luau) once it ended, or WAITING. @param {string} id @param {number} [from] */
export const multiPollLuau = (id, from = 1) => fillLuau(SCRIPTS.multiPoll, { ...MULTI, ...partOf(from), ID: str(id), WAIT_SECONDS: PLAYTESTS_SCRIPTED_RESULT_WAIT_SECONDS, POLL_SECONDS: PLAYTESTS_SCRIPTED_RESULT_POLL_SECONDS });

/** Edit Luau removing the gateway's multi-client scripts, and the reports they left, from the copy. */
export const multiCleanLuau = () => fillLuau(SCRIPTS.multiClean, MULTI);

/** The _G key of one session's wire samplers. @param {string} id the multi-client session's id */
const wireKey = (id) => str(`${PLAYTESTS_SCRIPTED_MULTI_CLIENT_SCRIPT}Wire_${id}`);

/** Client Luau (in a test client's own Studio) starting the wire sampler; answers SAMPLING or ERROR <why>. @param {string} id */
export const wireSampleLuau = (id) => fillLuau(SCRIPTS.wireSample, {
  KEY: wireKey(id), CLIENT_NUMBER_ATTRIBUTE: str(PLAYTESTS_SCRIPTED_CLIENT_NUMBER_ATTRIBUTE), PHASE_ATTRIBUTE: str(PLAYTESTS_SCRIPTED_WIRE_PHASE_ATTRIBUTE),
  MOVED_ATTRIBUTE: str(PLAYTESTS_SCRIPTED_WIRE_MOVED_ATTRIBUTE), STATE_ATTRIBUTE: str(PLAYTESTS_SCRIPTED_WIRE_STATE_ATTRIBUTE),
  BURST_SECONDS: PLAYTESTS_SCRIPTED_WIRE_BURST_SECONDS, SAMPLE_SECONDS: PLAYTESTS_SCRIPTED_WIRE_SAMPLE_SECONDS,
});

/** Client Luau answering that client's wire rows as JSON ({Client, Closed, Rows}), or NONE. @param {string} id */
export const wireReadLuau = (id) => fillLuau(SCRIPTS.wireRead, { KEY: wireKey(id), WAIT_SECONDS: PLAYTESTS_SCRIPTED_MULTI_CLIENT_LOG_WAIT_SECONDS, POLL_SECONDS: PLAYTESTS_SCRIPTED_WIRE_SAMPLE_SECONDS });

/** Server Luau: how many players a multi-client test's server has connected (joinCheck). */
export const playersLuau = () => SCRIPTS.players;

/**
 * Server Luau (in the test server's own Studio) setting a state attribute the gateway and the test's server share,
 * and/or waiting for it to read `want` (up to the poll wait); answers its value.
 * @param {string} attribute @param {{set?: string, want?: string}} o
 */
const stateLuau = (attribute, { set, want }) => fillLuau(SCRIPTS.wireState, {
  STATE_ATTRIBUTE: str(attribute), SET: set ? str(set) : 'nil', WANT: want ? str(want) : 'nil',
  WAIT_SECONDS: PLAYTESTS_SCRIPTED_RESULT_WAIT_SECONDS, POLL_SECONDS: PLAYTESTS_SCRIPTED_RESULT_POLL_SECONDS,
});
/** The wire meter's state (wireMeter). @param {{set?: string, want?: string}} o */
export const wireStateLuau = (o) => stateLuau(PLAYTESTS_SCRIPTED_WIRE_STATE_ATTRIBUTE, o);
/** The code check's state in a multi-client test: ready, then go or stop. @param {{set?: string, want?: string}} o */
export const codeStateLuau = (o) => stateLuau(PLAYTESTS_SCRIPTED_SOURCES_STATE_ATTRIBUTE, o);

/**
 * Luau comparing every script here with the run's list (scriptList.js) and answering what it found as JSON (its Checked).
 * In Edit (play: false) a copy that is all right is stamped; in Play the server and a client read the stamp back.
 * @param {{play: boolean, list: string, harness: {Server?: string, Client?: string}, stamp: string, placeScripts: string, liveOnly?: string}} o  list: encoded(); harness: each side's folder as listPath; placeScripts: placeScripts(); liveOnly: liveOnly(), what an Edit check takes out of the copy first
 */
export const checkSourcesLuau = ({ play, list, harness, stamp, placeScripts, liveOnly = '[]' }) => fillLuau(SCRIPTS.checkSources, {
  ...LAYOUT, PLAY: String(play), SKIP_SERVICES: `{${PLAYTESTS_SCRIPTED_SOURCES_SKIP_SERVICES.map(str).join(', ')}}`, LIST: luauLongString(list), HARNESS: luauLongString(JSON.stringify(harness)),
  STAMP_ATTRIBUTE: str(PLAYTESTS_SCRIPTED_SOURCES_STAMP_ATTRIBUTE), STAMP: str(stamp), NAMED: PLAYTESTS_SCRIPTED_SOURCES_NAMED,
  LIVE_ONLY: luauLongString(liveOnly), PLACE_SCRIPTS: luauLongString(placeScripts), PLACE_SCRIPTS_SHOWN: PLAYTESTS_SCRIPTED_PLACE_SCRIPTS_SHOWN,
});

/** One decimal place as text. @param {*} n */
const one = (n) => (Math.round((Number(n) || 0) * 10) / 10).toFixed(1); // not-a-rule: one decimal place

/** " 29.0 pkt/s" from a packets-per-second field, or nothing when the row has none. @param {*} n */
const packets = (n) => (n === undefined || n === null ? '' : ` ${one(n)} pkt/s`);

/**
 * "[Client 1] NetTest Street 42.0s: steady rx 3.2 KB/s 29.0 pkt/s, tx 0.8 KB/s 24.0 pkt/s over 38.5s; burst rx 120.0 KB 41.0 pkt/s, tx 4.0 KB 30.0 pkt/s in 3.0s; peak 45.1 KB/s at +12.5s"
 * Packets per second come from the client's own packet counters (Stats.Network, plugin security: suites cannot read them).
 * @param {string} suite @param {number} client @param {Record<string, *>} row one wire-sample row
 */
export function wireLine(suite, client, row) {
  return `[Client ${client}] ${suite} ${row.Phase} ${one(row.Seconds)}s: `
    + `steady rx ${one(row.SteadyRx)} KB/s${packets(row.SteadyRxPackets)}, tx ${one(row.SteadyTx)} KB/s${packets(row.SteadyTxPackets)} over ${one(row.SteadySeconds)}s; `
    + `burst rx ${one(row.BurstRx)} KB${packets(row.BurstRxPackets)}, tx ${one(row.BurstTx)} KB${packets(row.BurstTxPackets)} in ${one(row.BurstSeconds)}s; `
    + `peak ${one(row.Peak)} KB/s at +${one(row.PeakAt)}s`;
}

// ------------------------------------------------------------ the report

/** Seconds to one decimal place. @param {number} seconds */
export const round = (seconds) => Math.round(seconds * 10) / 10; // not-a-rule: one decimal place

/**
 * A case for tests that gave no result because Studio, its machine or its link failed (never the tests' own answer):
 * counted apart from failures, so its run is untested unless another case failed.
 * @param {string} suite @param {string} name @param {string} message @param {string|null} fault whose fault (core/fault.js), when known
 * @param {Record<string, *>} [extra]
 */
export const notRunCase = (suite, name, message, fault, extra = {}) => ({ Suite: suite, Case: name, Status: 'not run', Message: message, ...(fault ? { Fault: fault } : {}), ...extra });
/** @param {Record<string, *>|null|undefined} c */
export const isNotRun = (c) => c?.Status === 'not run';

/**
 * What a case is evidence of, in either harness's shape: only 'pass' is a pass. A known red is a failure someone
 * already knows of (an older harness reports it as a pass with KnownRed set); a pass that completed no check is a case
 * its author marked as setup only, since the harness fails every other one (Checks absent: an older harness, not judged).
 * @param {Record<string, *>} c @returns {'pass'|'fail'|'skipped'|'known red'|'setup'|'not run'}
 */
export function caseKind(c) {
  if (isNotRun(c)) return 'not run';
  if (c.Status === 'skip') return 'skipped';
  if (c.Status === 'known red' || (c.Status === 'pass' && c.KnownRed)) return 'known red';
  if (c.Status === 'pass') return c.Checks === 0 ? 'setup' : 'pass';
  return 'fail';
}

/**
 * How many cases of these reports were of each kind (caseKind); setup cases are in none of the counts.
 * @param {Array<Record<string, *>|null|undefined>} reports
 */
export function countCases(reports) {
  const cases = reports.flatMap((r) => r?.Cases || []).map(caseKind);
  const of = (/** @type {string} */ kind) => cases.filter((k) => k === kind).length;
  // A unit report too long to send whole lists only the cases that are not plain passes and counts the rest (PLAYTESTS_SCRIPTED_UNIT_REPORT_MAX_CHARS).
  const omitted = reports.reduce((n, r) => n + (Number(r?.PassedOmitted) || 0), 0);
  return { passed: of('pass') + omitted, failed: of('fail'), skipped: of('skipped'), known_red: of('known red') };
}

/**
 * What a run was asked for and nothing passed in, one text per reason: a suite (or the unit pass) whose cases were all
 * skipped, known red or setup, or that had none, says nothing about the game, so its run is untested. One with a
 * failing case is left out (the run failed), and one with a case not run (notRunReasons says why).
 * @param {{name: string, cases: Record<string, *>[], none?: string}[]} asked  none: why it has no case at all, when known
 * @returns {string[]}
 */
export function noPassReasons(asked) {
  /** @type {Map<string, string[]>} */
  const reasons = new Map();
  for (const { name, cases, none = 'no case ran' } of asked) {
    const kinds = cases.map(caseKind);
    if (kinds.some((k) => k === 'pass' || k === 'fail' || k === 'not run')) continue;
    const why = /** @type {const} */ (['skipped', 'known red']).flatMap((kind) => {
      const those = cases.filter((_, i) => kinds[i] === kind);
      const said = [...new Set(those.map((c) => String(c.Message || c.KnownRed || '').split('\n')[0]).filter(Boolean))].join('; ');
      return those.length ? [`${those.length} ${kind}${said ? ` (${said.slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS)})` : ''}`] : [];
    }).join(', ') || (kinds.length ? 'only setup cases ran' : none);
    reasons.set(why, [...(reasons.get(why) ?? []), name]);
  }
  return [...reasons].map(([why, names]) => `${names.join(', ')} ${names.length === 1 ? 'has' : 'have'} no passing case: ${why}`);
}

/**
 * Why tests of these reports gave no result, one text per reason with the suites it kept from answering.
 * @param {Array<Record<string, *>|null|undefined>} reports @returns {{text: string, fault: string|null}[]}
 */
export function notRunReasons(reports) {
  /** @type {Map<string, {names: string[], fault: string|null}>} */
  const reasons = new Map();
  for (const c of reports.flatMap((r) => r?.Cases || []).filter(isNotRun)) {
    const reason = reasons.get(c.Message) ?? { names: [], fault: c.Fault ?? null };
    if (c.Suite === UNITS_SUITE) reason.names.push('the unit tests');
    else if (!String(c.Suite).startsWith('(')) reason.names.push(c.Suite);
    reasons.set(c.Message, reason);
  }
  return [...reasons].map(([message, r]) => ({ text: r.names.length ? `${r.names.join(', ')} gave no result: ${message}` : message, fault: r.fault }));
}

/**
 * "PASS Round > reports a known phase (0.01s) Phase=Intermission"
 * @param {Record<string, *>} result one case from the harness's report
 */
export function caseLine(result) {
  const kind = caseKind(result);
  const status = (kind === 'known red' || kind === 'setup' ? kind : String(result.Status || '?')).toUpperCase();
  const metrics = result.Metrics ? ` ${Object.entries(result.Metrics).map(([k, v]) => `${k}=${v}`).join(' ')}` : '';
  // A multi-client case (Clients) names its side even on the server: [Server], [Client 1], [Client 2].
  const side = result.Side && (result.Clients || (result.Side !== 'Server' && result.Side !== 'Edit')) ? ` [${result.Side}]` : '';
  const message = result.Message ? `: ${String(result.Message).split('\n')[0]}` : '';
  return `${status} ${result.Suite} > ${result.Case}${side} (${result.Seconds ?? '?'}s)${metrics}${message}`;
}

/**
 * Several suite reports as one, as if one run made them: every case, the seconds added up, Ok only when all were.
 * One report stands as it is. Used for a Play session's per-suite requests and a copy's sessions.
 * @param {Array<Record<string, *>>} reports
 * @returns {Record<string, *>}
 */
export function mergeReports(reports) {
  if (reports.length === 1) return reports[0];
  return {
    Ok: reports.length > 0 && reports.every((r) => r?.Ok === true),
    Seconds: reports.reduce((t, r) => t + (Number(r?.Seconds) || 0), 0),
    Cases: reports.flatMap((r) => r?.Cases ?? []),
  };
}

/**
 * The counts over several copies' reports (countCases), the failing cases, those not run (notRunCase), and those set
 * aside: known red or skipped, each with its reason.
 * @param {Array<Record<string, *>|null|undefined>} reports
 */
export function summarize(reports) {
  const cases = reports.flatMap((r) => r?.Cases || []);
  const of = (/** @type {string} */ kind) => cases.filter((c) => caseKind(c) === kind);
  const notRun = of('not run');
  const failed = of('fail');
  const aside = [...of('known red'), ...of('skipped')];
  const omitted = reports.reduce((n, r) => n + (Number(r?.PassedOmitted) || 0), 0);
  return {
    ...countCases(reports),
    seconds: round(Math.max(0, ...reports.map((r) => Number(r?.Seconds) || 0))),
    ...(failed.length ? { failures: failed.map((c) => ({ line: caseLine(c), ...(c.Message && String(c.Message).includes('\n') ? { trace: c.Message } : {}) })) } : {}),
    ...(notRun.length ? { not_run: notRun.map((c) => ({ line: caseLine(c) })) } : {}),
    ...(aside.length ? { set_aside: aside.map((c) => ({ line: caseLine(c) })) } : {}),
    /** @type {string[]|undefined} */
    lines: [...cases.map(caseLine), ...(omitted ? [omittedLine(omitted)] : [])],
  };
}

/** The line standing for the passing cases a long unit report left out. @param {number} n */
export const omittedLine = (n) => `${n} passing ${n === 1 ? 'case' : 'cases'} not listed: the unit report was too long to send whole`;

/**
 * A unit run's answer that is not a whole report (cut short, or not JSON): every case object in it that did not pass,
 * read one by one, so a cut answer still names its failures. @param {string} text @returns {Record<string, *>[]}
 */
export function salvageCases(text) {
  /** @type {Record<string, *>[]} */
  const out = [];
  for (const m of String(text).matchAll(/\{[^{}]*"Status":"(?!pass")[^"]*"[^{}]*\}/g)) {
    try { out.push(JSON.parse(m[0])); } catch { /* cut inside it */ }
  }
  return out;
}

/** "1 manual suite skipped: NetTest (it runs only when named in suites)" @param {string[]} names */
export const manualSkippedText = (names) => `${names.length} manual ${names.length === 1 ? 'suite' : 'suites'} skipped: ${names.join(', ')} (${names.length === 1 ? 'it runs' : 'they run'} only when named in suites)`;

/** "Code: the project folder as it was when the run started (export 1a2b3c4d5e6f, 5777 scripts)" @param {Record<string, *>} code */
const codeLine = (code) => `Code: ${code.what} (export ${String(code.hash).slice(0, 12)}${code.scripts ? `, ${code.scripts.count} scripts` : ''}).`; // not-a-rule: a short hash, for reading

/**
 * The release-check report as markdown: failing games first.
 * @param {Record<string, *>|Record<string, *>[]} results @param {{when?: Date, elsewhere?: string[]}} [o]  elsewhere: why each project hosted on another machine was left out
 */
export function reportMarkdown(results, { when = new Date(), elsewhere = [] } = {}) {
  const lines = [`# Release check, ${when.toISOString().slice(0, 16).replace('T', ' ')} UTC`, '']; // not-a-rule: ISO date and minutes
  const games = Array.isArray(results) ? results : [results];
  const failing = games.filter((g) => !g.ok);
  // No case failed: an error kept it from testing everything (the run's verdict untested).
  const untested = failing.filter((g) => !g.units?.failed && !g.suites?.failed);
  const counted = [[failing.length - untested.length, 'failing'], [untested.length, 'untested']].filter(([n]) => n).map(([n, what]) => `${n} of ${games.length} game(s) ${what}`);
  lines.push(counted.length ? `**${counted.join(', ')}.**` : `**All ${games.length} game(s) passed.**`, '');
  if (elsewhere.length) lines.push(...elsewhere.map((why) => `- ${why}`), '');
  for (const game of [...failing, ...games.filter((g) => g.ok)]) {
    lines.push(`## ${game.ok ? 'PASS' : untested.includes(game) ? 'UNTESTED' : 'FAIL'}: ${game.project?.name || game.project}`);
    if (game.error) lines.push('', `Error: ${game.error}`);
    if (game.untested) lines.push('', `No tests yet: ${game.untested}`);
    if (game.code) lines.push('', codeLine(game.code));
    if (game.place_row) lines.push('', `Place row: ${[game.place_row].flat().join('; ')}.`);
    for (const [label, part] of /** @type {const} */ ([['Unit tests', game.units], ['Suites', game.suites]])) {
      if (!part) continue;
      lines.push('', `${label}: ${part.passed} passed, ${part.failed} failed, ${part.skipped ?? 0} skipped, ${part.known_red ?? 0} known red, ${part.seconds}s`);
      for (const left of [...(part.failures || []), ...(part.not_run || []), ...(part.set_aside || [])]) lines.push(`- ${left.line}`);
    }
    if (game.manual_skipped?.length) lines.push('', manualSkippedText(game.manual_skipped));
    if (game.other_place) lines.push('', game.other_place);
    if (game.marks_not_read) lines.push('', game.marks_not_read);
    if (game.wire?.length) { lines.push('', 'Wire meter:'); for (const w of game.wire) lines.push(`- ${w}`); }
    if (game.notes?.length) { lines.push('', 'Notes:'); for (const n of game.notes) lines.push(`- ${n}`); }
    if (game.errors?.length) { lines.push('', 'Console errors during Play:'); for (const e of game.errors) lines.push(`- ${e}`); }
    if (game.clip) lines.push('', `Clip: ${game.clip}`);
    for (const c of game.copies || []) if (c.clip_warning || c.clip_error) lines.push(`- Clip problem: ${c.clip_warning || c.clip_error}`);
    if (game.seconds != null) lines.push('', `Total ${game.seconds}s${game.timing ? ` (${Object.entries(game.timing).map(([k, v]) => `${k} ${v}s`).join(', ')})` : ''}.`);
    lines.push('');
  }
  return lines.join('\n');
}
