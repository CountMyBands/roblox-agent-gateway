// @ts-check
// Serving a test run's frozen code (scripted/sources.js): each run's export gets a Rojo server of its own, never the
// project's live one. It runs only while someone uses it (use(): the run reading its script list, a copy syncing from
// it), and ends with its run, however the run ends. Its pid is kept on disk, so a gateway that starts after a crash ends
// the ones left (never a process that is no longer Rojo, never a project's own server).
//
// live() reads what the project's live servers serve instead, for telling a copy's leftovers of them from the place's own.
//
// To the rest of the feature it is a project with an id of its own (projects.exported): a copy's one-time sync, its
// tunnel and its secret check work as for any project. It is in no list but the one the copy syncing it is given.
import fs from 'node:fs';
import path from 'node:path';
import { ROJO_EXPORTS_FILE, ROJO_EXPORT_POLL_MS, ROJO_EXPORT_START_TIMEOUT_MS, ROJO_SERVE_ADDRESS } from '../../constants/rojo.js';
import { readStore, writeFileAtomic } from '../../core/files.js';
import { errorText } from '../../core/text.js';

/**
 * @typedef {import('../scripted/scriptList.js').ScriptNode} ScriptNode
 * @typedef {{id: string, from: {id: string, name: string, folderPath: string}, projectFile: string, placeIds: number[], marker: number}} ExportInit
 *   from: the project it was taken from; marker: a place id only this export's project file names, so the server answering with it is this one
 * @typedef {object} Served
 * @property {string} id
 * @property {() => Promise<() => Promise<void>>} use  starts the server if nobody else uses it; answers when it serves, with what ends the use
 * @property {(hashOf: (source: string) => string) => Promise<ScriptNode>} scripts  every script it serves, and what is kept beside them
 * @property {() => Promise<void>} close
 */

const RUN_ENDED = "the run's code is no longer served: the run has ended";
const SCRIPTS = new Set(['ModuleScript', 'Script', 'LocalScript']);

/**
 * @param {{projects: import('./projects.js').Projects, processes: import('./adapters.js').RojoProcesses, dataDir: string,
 *   activity: import('../../core/activity.js').Activity, now: () => number, sleep: (ms: number) => Promise<void>}} o
 */
export function createExports({ projects, processes, dataDir, activity, now, sleep }) {
  const file = path.join(dataDir, ROJO_EXPORTS_FILE);
  /** @type {Map<number, string>} the servers running now, by pid */
  const running = new Map();
  let stopped = false;
  /** Why the file could not be read: it is left as it is then. @type {Error|null} */
  let loadError = null;
  const save = () => {
    if (loadError) return;
    try { writeFileAtomic(file, `${JSON.stringify({ servers: [...running].map(([pid, id]) => ({ pid, id })) })}\n`); } catch (e) {
      activity.event({ type: 'rojo', message: `could not save ${ROJO_EXPORTS_FILE}: ${errorText(e)}` });
    }
  };
  /** @param {number} pid */
  async function end(pid) {
    if (await processes.isRojo(pid)) await processes.kill(pid);
    running.delete(pid);
    save();
  }

  /** @param {import('./projects.js').Project} p @param {ExportInit} o @param {() => boolean} closed the run has ended: nobody waits for it any more */
  async function start(p, { from, marker }, closed) {
    /** @type {Set<number>} */
    const busy = new Set();
    for (;;) {
      p.port = 0;
      p.port = projects.nextPort(undefined, busy);
      if (await processes.portFree?.(p.port) !== false) break;
      busy.add(p.port);
    }
    if (stopped) throw new Error('the gateway is stopping');
    fs.writeFileSync(p.logPath, '');
    const child = processes.spawn({ command: projects.command(), args: ['serve', p.projectPath, '--address', ROJO_SERVE_ADDRESS, '--port', String(p.port)], cwd: from.folderPath, logPath: p.logPath });
    /** @type {Error|null} */
    let failed = null;
    child.onError((e) => { failed = e; });
    p.pid = child.pid;
    if (child.pid) { running.set(child.pid, p.id); save(); }
    const by = now() + ROJO_EXPORT_START_TIMEOUT_MS;
    for (;;) {
      const server = await processes.probe(p.port, ROJO_SERVE_ADDRESS);
      if (server?.expectedPlaceIds?.includes(marker)) { p.state = 'running'; return; }
      if (closed()) { await halt(p); throw new Error(RUN_ENDED); }
      const ended = !failed && !processes.alive(p.pid);
      if (failed || ended || now() >= by) {
        const last = fs.existsSync(p.logPath) ? fs.readFileSync(p.logPath, 'utf8').replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').trim() : '';
        await halt(p);
        // Rojo that ended with something to say found it in the project: its author's to fix.
        throw Object.assign(new Error(`Rojo could not serve the run's code: ${failed ? errorText(failed) : last || 'it did not answer in time'}`), { fault: ended && last ? 'yours' : 'gateway' });
      }
      await sleep(ROJO_EXPORT_POLL_MS);
    }
  }
  /** @param {import('./projects.js').Project} p */
  async function halt(p) {
    const { pid } = p;
    p.state = 'stopped';
    p.pid = null;
    if (pid) await end(pid);
  }

  /** Every script the Rojo server on a port serves, and what is kept beside them. @param {number} port @param {(source: string) => string} hashOf @returns {Promise<ScriptNode>} */
  async function scriptsOn(port, hashOf) {
    if (!processes.instances) throw new Error('this gateway cannot read what Rojo serves');
    /** @type {Map<string, ScriptNode & {ids: string[]}>} */
    const all = new Map();
    const root = await processes.instances(port, (id, i) => {
      const script = SCRIPTS.has(i.ClassName);
      all.set(id, { name: i.Name, className: i.ClassName, keeps: i.Metadata?.ignoreUnknownInstances === true, hash: script ? hashOf(String(i.Properties?.Source?.String ?? '')) : null, children: [], ids: i.Children ?? [] });
    });
    /** What is worth keeping of an instance: its scripts, and where what is kept changes. @param {string} id @param {boolean|null} above @returns {ScriptNode|null} */
    const pruned = (id, above) => {
      const n = all.get(id);
      if (!n) return null;
      const children = n.ids.map((c) => pruned(c, n.keeps)).filter((c) => c !== null);
      return n.hash !== null || children.length || n.keeps !== above ? { name: n.name, className: n.className, keeps: n.keeps, hash: n.hash, children } : null;
    };
    const tree = pruned(root, null);
    if (!tree) throw new Error('Rojo served nothing');
    return tree;
  }

  /**
   * The scripts the live syncs into a project's place serve now: the project's own, and those of any other project here
   * for one of the same places (two people's folders of one game). Their sources are not hashed: hash is ''.
   * @param {string} projectId @returns {Promise<ScriptNode[]>}
   */
  async function live(projectId) {
    const all = projects.list();
    const own = all.find((p) => p.id === projectId);
    if (!own) throw new Error(`no Rojo project '${projectId}'`);
    if (own.state !== 'running') throw new Error(`${own.name}'s live Rojo server is ${own.state ?? 'not running'}`);
    const places = new Set(own.placeIds ?? []);
    const here = (/** @type {{id: string}} */ p) => { const { project } = projects.find(p.id); return Boolean(project && !projects.isRemote(project)); };
    const beside = all.filter((p) => p === own || (p.state === 'running' && here(p) && (p.placeIds ?? []).some((/** @type {number} */ id) => places.has(id))));
    return Promise.all(beside.map((p) => scriptsOn(p.port, () => '')));
  }

  /** @param {ExportInit} o @returns {Served} */
  function open(o) {
    const logPath = path.join(projects.logsDir, `${o.id}.log`);
    /** @type {import('./projects.js').Project} */
    const p = {
      id: o.id, name: o.from.name, projectPath: o.projectFile, folderPath: path.dirname(o.projectFile), port: 0, host: null, address: null, placeIds: o.placeIds, exported: true,
      desiredRunning: false, pid: null, state: 'stopped', detail: null, server: null, startedAt: null, lastSyncedAt: null, failures: 0, retryAt: 0, logPath,
    };
    projects.exported.set(p.id, p);
    let uses = 0;
    let closed = false;
    /** Starts and stops, one after another. @type {Promise<unknown>} */
    let turn = Promise.resolve();
    /** @template T @param {() => Promise<T>} work @returns {Promise<T>} */
    const next = (work) => { const mine = turn.then(work, work); turn = mine.catch(() => {}); return mine; };
    const use = async () => {
      uses++;
      let mine = true;
      const release = async () => {
        if (!mine) return;
        mine = false;
        uses--;
        await next(async () => { if (!uses) await halt(p); });
      };
      try {
        await next(async () => {
          if (closed) throw new Error(RUN_ENDED);
          if (p.state === 'running' && processes.alive(p.pid)) return;
          await halt(p);
          await start(p, o, () => closed);
        });
      } catch (e) { await release(); throw e; }
      return release;
    };
    return {
      id: p.id, use,
      async scripts(hashOf) {
        const release = await use();
        try { return await scriptsOn(p.port, hashOf); } finally { void release(); }
      },
      async close() {
        closed = true;
        await next(() => halt(p));
        projects.exported.delete(p.id);
        fs.rmSync(p.logPath, { force: true });
      },
    };
  }

  return {
    open, live,
    /** Ends the servers a gateway before this one left. */
    async start() {
      stopped = false;
      const { data, error } = readStore(file, (s) => Array.isArray(s.servers));
      loadError = error;
      if (error) activity.event({ type: 'rojo', message: error.message, serious: error.serious });
      const own = new Set(projects.list().map((p) => p.pid));
      for (const { pid, id } of data?.servers ?? []) {
        if (!Number.isSafeInteger(pid) || own.has(pid) || !await processes.isRojo(pid)) continue;
        await processes.kill(pid);
        activity.event({ type: 'rojo', message: `ended the Rojo server a test run left (${id}, pid ${pid})` });
      }
      save();
    },
    /** The gateway stops, for a restart too: no run outlives it. */
    async stop() {
      stopped = true;
      await Promise.all([...running.keys()].map(end));
    },
  };
}
