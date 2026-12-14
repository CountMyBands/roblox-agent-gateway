// @ts-check
// publish_place's merge on the hub: the export's build merged into the downloaded place with Lune, as the Rojo plugin
// would sync it into a Studio window, so everything Rojo doesn't manage stays as it was (placeMerge.luau).
//
//   1. `rojo build` of the export (the property values) and, for the drift and removal checks, of the commit
//      publish_place last published to the place;
//   2. the build server's tree (GET /api/read on the export's own `rojo serve`): each instance's name, class, the
//      properties Rojo's snapshot sets and ignoreUnknownInstances, the same input the plugin's sync gets;
//   3. Lune runs placeMerge.luau: the merged file, the download written back unmerged, and a report (scripts added,
//      changed and removed by path, every removal, drift);
//   4. the carry check compares the download with Lune's unmerged copy (placeFile.js placeLosses).
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { errorText } from '../../core/text.js';
import { bundledFile, decodeMsgpack } from '../rojo/adapters.js';
import { placeLosses } from './placeFile.js';
import {
  TEST_COPIES_PUBLISH_LUNE_COMMAND, TEST_COPIES_PUBLISH_TOOL_TIMEOUT_MS, TEST_COPIES_PUBLISH_GIT_MAX_BUFFER_BYTES,
} from '../../constants/testCopies.js';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'placeMerge.luau');

/**
 * The Lune program (TEST_COPIES_PUBLISH_LUNE_COMMAND): RAG_LUNE, then the app's bundled Lune, then lune on PATH.
 * @param {NodeJS.ProcessEnv} [env] @returns {string}
 */
export function resolveLuneCommand(env = process.env) {
  return TEST_COPIES_PUBLISH_LUNE_COMMAND ?? env.RAG_LUNE ?? bundledFile('lune', process.platform === 'win32' ? 'lune.exe' : 'lune') ?? 'lune';
}

/**
 * @typedef {(file: string, args: string[], o: {cwd?: string}) => Promise<string>} Run
 * @typedef {{n: string, c: string, p: string[], u: boolean, k: string[]}} TreeInstance
 * @typedef {{root: string, instances: Record<string, TreeInstance>}} Tree
 * @typedef {{path: string, class: string, explained: boolean}} Removal
 * @typedef {object} MergeReport
 * @property {{added: string[], changed: string[], removed: string[]}} scripts
 * @property {{added: number, removed: number, updated: number}} instances
 * @property {Removal[]} removed            each instance the merge removes (its descendants go with it)
 * @property {{path: string, property: string, error: string}[]} notSet   snapshot properties Lune could not set
 * @property {Record<string, number>} skipped     snapshot properties Lune can't read, by Class.Property (the place keeps its value)
 * @property {Record<string, number>} properties  properties the merge set, by Class.Property
 * @property {{changed: string[], missing: string[], checked: number}|null} drift  scripts of the previous publish's build that differ in the place
 * @property {string[]} problems
 */

/** A program run with no window, its output or its error. @type {Run} */
const runFile = (file, args, { cwd } = {}) => new Promise((resolve, reject) => {
  execFile(file, args, { cwd, windowsHide: true, timeout: TEST_COPIES_PUBLISH_TOOL_TIMEOUT_MS, maxBuffer: TEST_COPIES_PUBLISH_GIT_MAX_BUFFER_BYTES }, (error, stdout, stderr) => {
    if (error) reject(new Error(String(stderr || stdout || '').trim().split('\n').slice(-1)[0] || errorText(error)));
    else resolve(String(stdout));
  });
});

/** GET a Rojo server's MessagePack answer. @param {number} port @param {string} at */
const rojoGet = (port, at) => new Promise((resolve, reject) => {
  const req = http.get({ host: '127.0.0.1', port, path: at, headers: { host: `localhost:${port}` }, timeout: TEST_COPIES_PUBLISH_TOOL_TIMEOUT_MS }, (res) => {
    /** @type {Buffer[]} */
    const parts = [];
    res.on('data', (c) => parts.push(c));
    res.on('end', () => {
      const body = Buffer.concat(parts);
      try { resolve(/msgpack/i.test(String(res.headers['content-type'] ?? '')) ? decodeMsgpack(body) : JSON.parse(body.toString('utf8'))); } catch (e) { reject(e); }
    });
  });
  req.on('timeout', () => req.destroy(new Error(`Rojo on port ${port} did not answer ${at}`)));
  req.on('error', reject);
});

/**
 * The tree a running build server would sync: GET /api/rojo for its root, then /api/read of the root.
 * @param {number} port @returns {Promise<Tree>}
 */
export async function readTree(port) {
  const info = /** @type {*} */ (await rojoGet(port, '/api/rojo'));
  const root = String(info?.rootInstanceId ?? '');
  if (!root) throw new Error(`Rojo on port ${port} named no root instance`);
  const read = /** @type {*} */ (await rojoGet(port, `/api/read/${root}`));
  /** @type {Record<string, TreeInstance>} */
  const instances = {};
  for (const [id, v] of Object.entries(read?.instances ?? {})) {
    const x = /** @type {*} */ (v);
    instances[id] = { n: String(x.Name), c: String(x.ClassName), p: Object.keys(x.Properties ?? {}), u: x.Metadata?.ignoreUnknownInstances === true, k: Array.isArray(x.Children) ? x.Children.map(String) : [] };
  }
  if (!instances[root]) throw new Error(`Rojo on port ${port} did not send its root instance`);
  return { root, instances };
}

/**
 * @param {{rojo: () => string, lune?: () => string, run?: Run}} deps
 */
export function createPlaceMerge({ rojo, lune = () => resolveLuneCommand(), run = runFile }) {
  /** `rojo build` of a project file into a place file. @param {string} projectFile @param {string} out */
  async function build(projectFile, out) {
    await run(rojo(), ['build', projectFile, '-o', out], { cwd: path.dirname(projectFile) });
    return out;
  }

  /**
   * The merge, in dir: the downloaded place (bytes), the build of this commit (file) and its tree, and the previous
   * publish's build (file) or null.
   * @param {{dir: string, download: Buffer, build: string, tree: Tree, prevBuild: string|null}} o
   * @returns {Promise<{bytes: Buffer|null, report: MergeReport, losses: import('./placeFile.js').Loss[]}>}
   */
  async function merge({ dir, download, build: built, tree, prevBuild }) {
    const job = {
      live: path.join(dir, 'download.rbxl'), build: built, prevBuild, tree,
      out: path.join(dir, 'merged.rbxl'), roundTrip: path.join(dir, 'download-written.rbxl'), report: path.join(dir, 'report.json'),
    };
    await fs.promises.writeFile(job.live, download);
    // Lune reads the script from disk: a copy next to the build (the app's own copy may be inside its archive).
    const script = path.join(dir, 'placeMerge.luau');
    await fs.promises.writeFile(script, await fs.promises.readFile(SCRIPT));
    const jobFile = path.join(dir, 'job.json');
    await fs.promises.writeFile(jobFile, JSON.stringify(job));
    await run(lune(), ['run', script, jobFile], { cwd: dir });
    const report = /** @type {MergeReport} */ (JSON.parse(await fs.promises.readFile(job.report, 'utf8')));
    report.drift ??= null;
    const losses = placeLosses(download, await fs.promises.readFile(job.roundTrip));
    const bytes = report.problems.length ? null : await fs.promises.readFile(job.out);
    return { bytes, report, losses };
  }

  return { build, merge };
}

/** @typedef {ReturnType<typeof createPlaceMerge>} PlaceMerge */
