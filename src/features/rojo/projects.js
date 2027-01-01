// @ts-check
// Rojo projects: one `rojo serve` per .project.json, each on a port it keeps,
// so every Studio window can sync a different project. The Rojo Multiplex
// plugin finds the list on the manager port (manager.js) and connects to each
// project's port.
//
// Servers start detached and their pids are saved, so a gateway restart adopts
// them (ROJO_ADOPT_ACROSS_RESTARTS) and Studios stay synced through it;
// quitting the app stops them (ROJO_STOP_ON_QUIT). A server that should be
// running and died is started again with a doubling gap (ROJO_RESTART_*).
// Only a process that is still Rojo is ever adopted or stopped
// (ROJO_KILL_ONLY_REAL_ROJO).
//
// v3: each project has a host machine (RojoProject.hostMachineId, §5.5), and
// is served only while rojo.mayHost lets that machine host. A project added
// from this PC's disk is hosted on the hub (host null); one added on another
// machine (addRemote) is served there, through its app on a machine paired
// by code (deviceHost.js): started,
// checked (every ROJO_REMOTE_CHECK_MS once running), adopted and stopped the
// same way. Every process call goes through `processes` (this PC; adapters.js)
// or the host's remote processes (tests: fakes.js).
// v2: lib/rojo-projects.js (createRojoProjects without the HTTP router).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { mayHost } from '../../core/rojoAccess.js';
import { quoted } from '../../core/text.js';
import { checkRemotePath, hostPaths } from './remote.js';
import {
  ROJO_ADOPT_ACROSS_RESTARTS, ROJO_ERROR_LOG_LINES, ROJO_IDLE_POLL_MS, ROJO_KILL_ONLY_REAL_ROJO, ROJO_LAST_OUTPUT_LINES, ROJO_LOGS_FOLDER, ROJO_MANAGER_PORT,
  ROJO_MAX_LOG_BYTES, ROJO_MAX_LOG_LINES, ROJO_POLL_MS, ROJO_PORTS_FIRST, ROJO_PROJECTS_FILE, ROJO_REMOTE_CHECK_MS, ROJO_REMOTE_COMMAND, ROJO_RESTART_CRASHED,
  ROJO_RESTART_MAX_MS, ROJO_RESTART_MIN_MS, ROJO_SERVE_ADDRESS, ROJO_START_TIMEOUT_MS, ROJO_STOP_ON_QUIT, ROJO_WAIT_RUNNING_POLL_MS,
} from '../../constants/rojo.js';
import { readStore, writeFileAtomic } from '../../core/files.js';
import { parseJsonc } from '../../core/jsonc.js';
import { createLineLog } from '../../core/lineLog.js';
import { sleep as realSleep } from '../../core/sleep.js';
import { backoffFor } from '../../core/backoff.js';

/**
 * @typedef {import('./adapters.js').RojoProcesses} RojoProcesses
 * @typedef {import('./remote.js').RemoteProcesses} RemoteProcesses
 * @typedef {import('./adapters.js').ServerInfo} ServerInfo
 * @typedef {import('../../rules/decision.js').DecisionInit} DecisionInit
 *
 * @typedef {object} Project  the runtime record
 * @property {string} id
 * @property {string} name
 * @property {string} projectPath
 * @property {string} folderPath
 * @property {number} port
 * @property {string|null} host       machine that serves it; null = the hub (a project added from this PC's disk)
 * @property {number[]|null} [placeIds]  a remote project's servePlaceIds, refreshed by its host
 * @property {Promise<void>|null} [launching]  a remote start under way (its pid comes back through its app)
 * @property {Promise<{error: string}|null>} [stopping]  pending pid check and stop, shared by concurrent callers
 * @property {boolean} [restarting]  a subsequent Stop or Remove cancels the start half of Restart
 * @property {number} [checkedAt]     when a remote server was last checked
 * @property {boolean} [unreachable]  the last remote check could not reach its host
 * @property {string|null} [remoteLast]  the last log line read from a remote server's log
 * @property {string|null} address    where the plugin connects when not localhost: a Tailscale or LAN address while
 *                                    a sync over that link holds it, where the gateway's relay listens (links.js,
 *                                    relay.js); Rojo itself always listens on ROJO_SERVE_ADDRESS
 * @property {boolean} desiredRunning
 * @property {number|null} pid
 * @property {'stopped'|'starting'|'running'|'error'} state
 * @property {string|null} detail
 * @property {ServerInfo|null} server
 * @property {number|null} startedAt
 * @property {number} [answeredAt]  most recent successful probe of this server
 * @property {number|null} lastSyncedAt  the last time a window held its sync (set when a sync starts or stops; kept in the file); null = never
 * @property {number} failures
 * @property {number} retryAt
 * @property {boolean} [external]     answering, but not started by the gateway
 * @property {boolean} [timedOutNoted]
 * @property {string|null} [hostRefused]  the last host refusal's summary (decided once)
 * @property {string} logPath
 * @property {boolean} [exported]    a test run's frozen code (exports.js): its name and places are the project's it was taken from
 *
 * @typedef {ReturnType<typeof createProjects>} Projects
 */

const PROJECT_FILE = /\.project\.jsonc?$/i;

/** @param {string} file */
const readJson = (file) => parseJsonc(fs.readFileSync(file, 'utf8'));

/** @type {Map<string, {mtimeMs: number, ctimeMs: number, size: number, ino: number, name: string|null, ids: number[]|null, maps: boolean}>} */
const fileMetaCache = new Map();
/** Whether a project tree takes anything from disk (a $path at any depth). @param {*} node @returns {boolean} */
const takesFiles = (node) => Boolean(node && typeof node === 'object' && (node.$path != null || Object.values(node).some(takesFiles)));

/**
 * Reads a local .project.json's "name", "servePlaceIds" and whether its tree maps any files in one stat + parse (cached
 * by file stat identity). Malformed/unreadable files are not cached so transient mid-write reads recover on the next
 * poll; until then the tree counts as mapping files.
 * @param {string} file @returns {{exists: boolean, name: string|null, ids: number[]|null, maps: boolean}}
 */
function projectFileMeta(file) {
  let st;
  try { st = fs.statSync(file); } catch {
    fileMetaCache.delete(file);
    return { exists: false, name: null, ids: null, maps: true };
  }
  const cached = fileMetaCache.get(file);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.ctimeMs === st.ctimeMs && cached.size === st.size && cached.ino === st.ino) {
    return { exists: true, name: cached.name, ids: cached.ids, maps: cached.maps };
  }
  /** @type {string|null} */
  let name = null;
  /** @type {number[]|null} */
  let ids = null;
  let maps = true;
  try {
    const value = readJson(file);
    maps = takesFiles(value?.tree);
    if (typeof value?.name === 'string' && value.name.trim()) name = value.name.trim();
    if (Array.isArray(value?.servePlaceIds)) ids = value.servePlaceIds.map(Number).filter((/** @type {number} */ id) => Number.isSafeInteger(id) && id > 0);
    fileMetaCache.set(file, { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size, ino: st.ino, name, ids, maps });
  } catch {
    fileMetaCache.delete(file);
    /* malformed or mid-write: Rojo reports it when it starts; retry next read */
  }
  return { exists: true, name, ids, maps };
}

/**
 * The "name" field in a local .project.json file (cached by mtime), or null
 * when the file is missing, malformed, or omits "name".
 * @param {string} file @returns {string|null}
 */
export function projectNameFromFile(file) {
  return projectFileMeta(file).name;
}

/** The project's own name, else its file's. @param {string} file */
export function projectName(file) {
  return projectNameFromFile(file) ?? path.basename(file).replace(PROJECT_FILE, '');
}

/**
 * The place ids a project serves (its servePlaceIds), so the plugin can list
 * only the projects for the open place, even stopped ones. Cached by mtime.
 * @param {string} file @returns {number[]|null}
 */
export function projectPlaceIds(file) {
  return projectFileMeta(file).ids;
}

/**
 * Same ids as Rojo Multiplex and v2, so imported projects keep theirs. A
 * remote project's id hashes its machine and path, with the name read there.
 * @param {string} file @param {{name?: string, machine?: string}} [o]
 */
export function stableId(file, { name, machine } = {}) {
  const label = (name ?? projectName(file)).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project'; // not-a-rule: id characters, as v2
  const hash = createHash('sha1').update(machine ? `${machine}:${file}` : file.toLowerCase()).digest('hex').slice(0, 7); // not-a-rule: id hash width, as v2 and Rojo Multiplex
  return `${label}-${hash}`;
}

/** @param {*} value */
const cleanLine = (value) => String(value).replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\r\n]+/g, ' ').trim();

/**
 * @param {{
 *   rules: import('../../rules/registry.js').Registry, activity: import('../../core/activity.js').Activity,
 *   router: {hub: () => string|null, enabled: () => {id: string}[]},
 *   dataDir: string, processes: RojoProcesses, rojoCommand: string|(() => string), now?: () => number,
 *   sleep?: (ms: number) => Promise<void>, managerPort?: number, onTick?: () => void,
 *   remote?: (machine: string) => RemoteProcesses|{error: string},
 * }} o  onTick: called after every polling pass (the feature sweeps its leases there);
 *   remote: a machine's processes through its app (deviceHost.js), or why it has none
 */
export function createProjects({ rules, activity, router, dataDir, processes, rojoCommand, now = Date.now, sleep = realSleep, managerPort = ROJO_MANAGER_PORT, onTick = () => {}, remote = () => ({ error: 'this gateway serves Rojo projects on this PC only' }) }) {
  const configPath = path.join(dataDir, ROJO_PROJECTS_FILE);
  const logsDir = path.join(dataDir, ...ROJO_LOGS_FOLDER);
  fs.mkdirSync(logsDir, { recursive: true });

  /** @type {Map<string, Project>} */
  const projects = new Map();
  /** The frozen code of test runs being served (exports.js): found by its exact id only, never listed, saved or checked. @type {Map<string, Project>} */
  const exported = new Map();
  /** @type {NodeJS.Timeout|null} */
  let timer = null;
  let started = false; // the polling loop runs
  let stopped = false;
  let loaded = false;

  const hostOf = (/** @type {Project} */ p) => p.host ?? router.hub();
  /** Whether a project is served on another machine (through its app). @param {Project} p */
  const isRemote = (p) => Boolean(p.host) && p.host !== router.hub();
  /** The path functions of a project's paths: this PC's, or its host's (a Mac's POSIX, a Windows PC's drive letters). @param {Project} p */
  const pathsOf = (p) => (p.host ? hostPaths(p.projectPath) : path);

  /**
   * The processes a project's server runs among: this PC's, or its host's
   * through its app. A host the gateway can't reach that way answers an adapter
   * whose every call fails with why, so the project shows the error.
   * @param {Project} p @returns {RojoProcesses & Partial<import('./remote.js').RemoteExtras>}
   */
  function procsFor(p) {
    if (!isRemote(p)) return processes;
    const r = remote(/** @type {string} */ (p.host));
    if (!('error' in r)) return r;
    const fail = async () => { throw new Error(r.error); };
    return { remote: true, machine: /** @type {string} */ (p.host), spawn: () => { const started = fail(); started.catch(() => {}); return { pid: null, started, onError: (fn) => { started.catch(fn); } }; }, alive: () => false, isRojo: fail, kill: fail, probe: fail, check: fail, read: fail, logOf: () => '' };
  }
  /** @type {string|null} */
  let resolved = null;
  /** The Rojo program, found on first use (finding the bundled one copies it into the data folder). */
  const command = () => (resolved ??= typeof rojoCommand === 'function' ? rojoCommand() : rojoCommand);

  /**
   * Why this project may not be served now, or null: its host must exist and
   * may host (rojo.mayHost).
   * @param {Project} p @returns {DecisionInit|null}
   */
  function hostRefusal(p) {
    const hub = router.hub();
    const host = hostOf(p);
    if (host && mayHost(rules, host, hub)) return null;
    const machines = router.enabled().map((b) => b.id);
    return {
      rule: 'rojo.mayHost', action: 'refuse', machine: host ?? undefined,
      summary: `Refused serving Rojo project '${p.name}': ${host ? `its host '${host}' may not host projects` : 'there is no hub to host it'}`,
      detail: { machine: host ?? 'none', project: p.name, hostMachines: machines.filter((m) => mayHost(rules, m, hub)).map(quoted).join(' or ') || 'none' },
    };
  }

  // ------------------------------------------------------------ the file

  /** @type {Error|null} */
  let loadError = null;

  function load() {
    projects.clear();
    const { data: raw, error } = readStore(configPath, (s) => Array.isArray(s.projects)
      && s.projects.every((/** @type {*} */ p) => typeof p?.projectPath === 'string' && p.projectPath));
    loadError = error;
    if (error) activity.event({ type: 'rojo', message: error.message, serious: error.serious });
    /** @type {Set<number>} */
    const used = new Set();
    let renamed = false;
    for (const entry of raw?.projects || []) {
      if (!entry?.projectPath) continue;
      const host = typeof entry.host === 'string' && entry.host ? entry.host : null;
      // A remote project's path is the host's (POSIX); this PC's is resolved here.
      const projectPath = host ? String(entry.projectPath) : path.resolve(entry.projectPath);
      const port = Number(entry.port) || nextPort(used);
      used.add(port);
      const id = entry.id || stableId(projectPath);
      const fileOwnedName = host ? null : projectNameFromFile(projectPath);
      const name = fileOwnedName || entry.name || (host ? hostPaths(projectPath).basename(projectPath).replace(PROJECT_FILE, '') : projectName(projectPath));
      if (fileOwnedName && entry.name && fileOwnedName !== entry.name) renamed = true;
      projects.set(id, {
        id, name, projectPath,
        folderPath: host ? hostPaths(projectPath).dirname(projectPath) : path.dirname(projectPath), port, host,
        placeIds: Array.isArray(entry.placeIds) ? entry.placeIds.map(Number).filter((/** @type {number} */ n) => Number.isSafeInteger(n) && n > 0) : null,
        address: typeof entry.address === 'string' && entry.address ? entry.address : null,
        desiredRunning: entry.desiredRunning === true, pid: Number(entry.pid) || null,
        state: 'stopped', detail: null, server: null, startedAt: entry.startedAt || null, failures: 0, retryAt: 0,
        lastSyncedAt: Number.isFinite(Date.parse(entry.lastSyncedAt)) ? Date.parse(entry.lastSyncedAt) : null,
        logPath: path.join(logsDir, `${id}.log`),
      });
    }
    loaded = true;
    if (!error && (!raw || renamed)) save();
  }

  function save() {
    if (loadError) {
      // Startup also calls save after checking the projects. Discard additions that could not be kept.
      if (!projects.size) return;
      projects.clear();
      throw loadError;
    }
    const value = {
      projects: [...projects.values()].map((p) => ({
        id: p.id, name: p.name, projectPath: p.projectPath, port: p.port, desiredRunning: p.desiredRunning,
        ...(p.host ? { host: p.host } : {}),
        ...(p.host && p.placeIds ? { placeIds: p.placeIds } : {}),
        ...(p.address ? { address: p.address } : {}),
        ...(p.pid ? { pid: p.pid, startedAt: p.startedAt } : {}),
        ...(p.lastSyncedAt ? { lastSyncedAt: new Date(p.lastSyncedAt).toISOString() } : {}),
      })),
    };
    writeFileAtomic(configPath, `${JSON.stringify(value, null, 2)}\n`);
  }

  /** @param {Set<number>} [used] @param {Set<number>} [busy] ports something else listens on */
  function nextPort(used = new Set([...projects.values(), ...exported.values()].map((p) => p.port)), busy = new Set()) {
    let port = ROJO_PORTS_FIRST;
    while (used.has(port) || busy.has(port) || port === managerPort || port === ROJO_MANAGER_PORT) port += 1;
    return port;
  }

  // ------------------------------------------------------------ logs

  /**
   * Each server's text log writer, by its file. Sync, so logLines() reads a line the moment it is noted; past
   * ROJO_MAX_LOG_BYTES it keeps its newest ROJO_MAX_LOG_LINES lines in place (the server's own output shares the file).
   * @type {Map<string, ReturnType<typeof createLineLog>>}
   */
  const logs = new Map();
  /** @param {Project} project */
  function logOf(project) {
    let log = logs.get(project.logPath);
    if (!log) logs.set(project.logPath, log = createLineLog(project.logPath, { maxBytes: ROJO_MAX_LOG_BYTES, keepLines: ROJO_MAX_LOG_LINES, sync: true }));
    return log;
  }

  /** @param {Project} project @param {string} source @param {*} message */
  function note(project, source, message) {
    const text = cleanLine(message);
    if (!text) return;
    logOf(project).appendText(`[${new Date(now()).toISOString()}] [${source}] ${text}`);
  }

  /** @param {Project} project @param {number} [limit] */
  function logLines(project, limit = ROJO_MAX_LOG_LINES) {
    try {
      return fs.readFileSync(project.logPath, 'utf8').split(/\r?\n/).filter(Boolean).slice(-limit);
    } catch { return []; }
  }

  /** @param {Project} project */
  function clearLog(project) {
    fs.writeFileSync(project.logPath, '');
  }

  /** @param {Project} project */
  function lastOutput(project) {
    const lines = logLines(project, ROJO_LAST_OUTPUT_LINES).filter((line) => !/\] \[gateway\] /.test(line));
    return lines.at(-1)?.replace(/^\[[^\]]*\]\s*/, '') || null;
  }

  // ------------------------------------------------------------ servers

  /** @param {Project} project */
  function launch(project) {
    const procs = procsFor(project);
    if (project.launching || project.stopping) return;
    if (project.pid && procs.alive(project.pid)) return;
    const refusal = hostRefusal(project);
    if (refusal) {
      project.state = 'error';
      const d = project.hostRefused === refusal.summary ? null : activity.decide(refusal);
      if (d) project.detail = d.forAgent();
      project.hostRefused = refusal.summary;
      return;
    }
    project.hostRefused = null;
    // A remote host checks the file itself when it starts the server.
    if (!procs.remote && !fs.existsSync(project.projectPath)) {
      project.state = 'error';
      project.detail = `The project file is gone: ${project.projectPath}`;
      return;
    }
    // Always loopback: a Tailscale or LAN sync reaches it through the gateway's relay (relay.js), never Rojo directly.
    const args = ['serve', project.projectPath, '--address', ROJO_SERVE_ADDRESS, '--port', String(project.port)];
    const program = procs.remote ? ROJO_REMOTE_COMMAND : command();
    note(project, 'gateway', `Starting${procs.remote ? ` on '${project.host}'` : ''}: ${program} ${args.join(' ')}`);
    const child = procs.spawn({ command: program, args, cwd: project.folderPath, logPath: project.logPath });
    child.onError((e) => {
      project.state = 'error';
      project.detail = procs.remote ? `Could not start Rojo on '${project.host}': ${e.message}` : `Could not launch Rojo (${program}): ${e.message}`;
      note(project, 'gateway', project.detail);
      if (procs.remote) {
        // Each try is a call to the host's app: the next waits with the crash backoff instead of every polling pass.
        project.failures += 1;
        project.retryAt = now() + backoffFor(project.failures, ROJO_RESTART_MIN_MS, ROJO_RESTART_MAX_MS);
      }
    });
    project.pid = child.pid || null;
    project.startedAt = now();
    delete project.answeredAt;
    project.timedOutNoted = false;
    project.state = 'starting';
    project.detail = 'Starting Rojo...';
    // A remote start answers its pid through its app.
    const started = /** @type {{started?: Promise<number>}} */ (child).started;
    if (started) {
      /** @type {Promise<void>} */
      const launching = started.then((pid) => {
        if (project.launching !== launching) return;
        project.pid = pid;
        project.startedAt = now();
        project.checkedAt = 0;
        save();
      }, () => {}).finally(() => { if (project.launching === launching) project.launching = null; });
      project.launching = launching;
    }
    save();
  }

  /**
   * A server's state in one go: this PC's probe and pid, or a remote host's
   * check through its app (every ROJO_REMOTE_CHECK_MS once running). null: nothing
   * to read now (a remote start under way, a running remote server checked
   * recently, or its host can't be reached: the detail says so).
   * @param {Project} project @returns {Promise<{server: ServerInfo|null, alive: boolean, placeIds?: number[]|null}|null>}
   */
  async function readServer(project) {
    const procs = procsFor(project);
    if (!procs.remote || !procs.check) {
      return { server: await procs.probe(project.port, ROJO_SERVE_ADDRESS), alive: procs.alive(project.pid) };
    }
    if (project.launching) return null;
    const recent = Boolean(project.checkedAt) && now() - /** @type {number} */ (project.checkedAt) < ROJO_REMOTE_CHECK_MS;
    if (recent && (project.state === 'running' || project.unreachable)) return null;
    project.checkedAt = now();
    try {
      const st = await procs.check(project.pid, project.port, path.basename(project.logPath), project.projectPath);
      project.unreachable = false;
      // Older apps only send the running server's expectedPlaceIds. An explicit null clears the old list.
      const ids = st.placeIds === undefined ? st.server?.expectedPlaceIds : st.placeIds;
      if (st.last && st.last !== project.remoteLast) {
        project.remoteLast = st.last;
        note(project, 'rojo', st.last);
      }
      return { server: st.server, alive: st.alive, placeIds: ids };
    } catch (e) {
      project.unreachable = true;
      if (project.pid || project.desiredRunning) project.detail = `Can't reach '${project.host}' to check its Rojo server: ${e instanceof Error ? e.message : e}`;
      return null;
    }
  }

  /** One project: what answers, restart if it should run and died, forget dead pids. @param {Project} project */
  async function refreshOne(project) {
    if (project.stopping) return;
    const pid = project.pid;
    const read = await readServer(project);
    if (!read || project.stopping || project.pid !== pid || project.launching || projects.get(project.id) !== project) return;
    if (read.placeIds === null || Array.isArray(read.placeIds)) updatePlaceIds(project, read.placeIds);
    const { server, alive } = read;
    if (server) {
      if (project.state !== 'running') note(project, 'gateway', `Serving ${server.projectName || project.name} on port ${project.port} (Rojo ${server.serverVersion || '?'})`);
      project.state = 'running';
      project.answeredAt = now();
      project.timedOutNoted = false;
      project.detail = alive || !project.pid ? null : 'Answering, but not started by the gateway';
      project.server = { projectName: server.projectName, serverVersion: server.serverVersion, protocolVersion: server.protocolVersion, expectedPlaceIds: server.expectedPlaceIds || null };
      project.failures = 0;
      project.external = !alive && !project.pid;
      return;
    }
    // A missed probe of a live process is measured from its last answer, not its launch.
    const waited = now() - (project.answeredAt ?? project.startedAt ?? now());
    if (alive && project.answeredAt !== undefined && waited < ROJO_START_TIMEOUT_MS) return;
    project.server = null;
    project.external = false;
    if (alive) {
      if (waited < ROJO_START_TIMEOUT_MS) {
        project.state = 'starting';
        project.detail = lastOutput(project) || 'Starting Rojo...';
        return;
      }
      project.state = 'error';
      project.detail = `Rojo is running (pid ${project.pid}) but not answering on port ${project.port}: ${lastOutput(project) || 'no output'}`;
      if (!project.timedOutNoted) {
        project.timedOutNoted = true;
        activity.decide({ constant: 'rojo.ROJO_START_TIMEOUT_MS', action: 'other', machine: hostOf(project) ?? undefined, summary: `Rojo project '${project.name}' is running but has not answered on port ${project.port} after ${Math.round(ROJO_START_TIMEOUT_MS / 1000)} s`, detail: { project: project.id, port: project.port, pid: project.pid } });
      }
      return;
    }
    if (project.pid) {
      // It exited.
      const why = lastOutput(project);
      project.pid = null;
      project.startedAt = null;
      save();
      if (project.desiredRunning && ROJO_RESTART_CRASHED) {
        project.failures += 1;
        const delay = backoffFor(project.failures, ROJO_RESTART_MIN_MS, ROJO_RESTART_MAX_MS);
        project.retryAt = now() + delay;
        project.state = 'error';
        project.detail = `Rojo exited${why ? `: ${why}` : ''}. Retrying in ${Math.round(delay / 1000)}s.`;
        note(project, 'gateway', project.detail);
        activity.decide({ constant: 'rojo.ROJO_RESTART_CRASHED', action: 'restart', machine: hostOf(project) ?? undefined, summary: `Rojo project '${project.name}' exited; restarting it in ${Math.round(delay / 1000)} s (attempt ${project.failures})`, detail: { project: project.id, port: project.port, delayMs: delay, failures: project.failures, why } });
      } else {
        project.state = project.desiredRunning ? 'error' : 'stopped';
        project.detail = project.desiredRunning ? `Rojo exited${why ? `: ${why}` : ''}.` : null;
      }
      return;
    }
    if (project.desiredRunning && now() >= project.retryAt && !stopped) launch(project);
    else if (!project.desiredRunning) { project.state = 'stopped'; project.detail = null; }
  }

  /** One pass over every project. */
  async function refresh() {
    await Promise.all([...projects.values()].map(refreshOne));
  }

  /** Every project where it should be: running, or stopped on purpose. */
  function settled() {
    return [...projects.values()].every((p) => p.state === 'running' || (p.state === 'stopped' && !p.desiredRunning));
  }

  /**
   * Checks every ROJO_POLL_MS while a server is starting, failing or being
   * retried, and every ROJO_IDLE_POLL_MS once all are settled. Only one check
   * is ever pending: each schedule replaces the last.
   * @param {number} [delay]
   */
  function schedule(delay) {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      try { await refresh(); } catch (e) { activity.event({ type: 'rojo', message: `refresh failed: ${e instanceof Error ? e.message : e}` }); }
      try { onTick(); } catch (e) { activity.event({ type: 'rojo', message: `lease sweep failed: ${e instanceof Error ? e.message : e}` }); }
      schedule();
    }, delay ?? (settled() ? ROJO_IDLE_POLL_MS : ROJO_POLL_MS));
    timer.unref?.();
  }

  // ------------------------------------------------------------ what callers see

  /** @param {Project} p */
  function publicProject(p) {
    // Always reflect the "name" in a local project file (never a stale folder name), in one stat/parse.
    const remoteHost = isRemote(p);
    const meta = remoteHost || p.exported ? null : projectFileMeta(p.projectPath);
    if (meta?.name && meta.name !== p.name) p.name = meta.name;
    return {
      id: p.id,
      name: p.name,
      label: `${pathsOf(p).basename(p.folderPath)}/${p.name}`,
      folderPath: p.folderPath,
      projectPath: p.projectPath,
      host: p.address ?? 'localhost', // what the plugin connects to: loopback, or the Tailscale/LAN address a sync over that link uses
      machine: hostOf(p),
      port: p.port,
      state: p.state,
      detail: p.detail,
      pid: p.pid,
      desiredRunning: p.desiredRunning,
      lastSyncedAt: p.lastSyncedAt ? new Date(p.lastSyncedAt).toISOString() : null,
      placeIds: remoteHost || p.exported ? p.placeIds ?? null : meta?.ids ?? p.server?.expectedPlaceIds ?? null,
      ...(remoteHost ? { hostLog: procsFor(p).logOf?.(p) || null } : {}),
      ...(p.server ? { server: p.server } : {}),
      // Its project file on this PC is gone (the folder was deleted or moved): nothing offers Sync or Start for it,
      // only Remove (QA 2026-12-06: ui-lab-sync kept a Sync button). A remote host checks its own file when it starts.
      ...(meta && !meta.exists ? { missing: true } : {}),
    };
  }

  function list() {
    return [...projects.values()].map(publicProject).sort((a, b) => a.folderPath.localeCompare(b.folderPath) || a.name.localeCompare(b.name));
  }

  /** @param {*} text */
  const normalize = (text) => String(text).toLowerCase().replace(/\s*[/\\]\s*/g, '/').trim();

  /**
   * An id, name, folder/name label or project file path that matches exactly
   * one project (the same rules the plugin uses).
   * @param {*} query @param {string|null} [near] the PC its caller runs on (null: the hub). However a name is spelled, it is that PC's
   *   project when one there answers to it, and a path is on that PC (docs/EVERY-PC.md); only then another PC's. An id is always the one
   * @returns {{project: Project, error?: undefined}|{error: string, project?: undefined}}
   */
  function find(query, near) {
    if (query == null || String(query).trim() === '') return { error: 'Name the project: its id, name, folder/name label or project file path (see rojo_projects).' };
    const byId = projects.get(String(query)) ?? exported.get(String(query));
    if (byId) return { project: byId };
    const all = [...projects.values()];
    const there = near === undefined ? [] : all.filter((p) => (isRemote(p) ? p.host : null) === near);
    const matches = [there, all].map((some) => named(query, some)).find((m) => m.length) ?? [];
    if (matches.length === 1 && (near == null || there.includes(matches[0]) || normalize(matches[0].projectPath) !== normalize(query))) return { project: matches[0] };
    const names = (matches.length > 1 ? matches : all).map((p) => publicProject(p).label).join(', ') || 'none';
    return matches.length > 1
      ? { error: `'${query}' matches more than one project (${names}). Use the folder/name label or the id.` }
      : { error: `No Rojo project matches '${query}'${near && matches.length ? ` on '${near}', the PC this agent runs on` : ''}. Projects: ${names}` };
  }

  /** The projects among some that a query names, by the first way of reading it that finds any. @param {*} query @param {Project[]} some @returns {Project[]} */
  function named(query, some) {
    const wanted = normalize(query);
    let matches = some.filter((p) => normalize(p.name) === wanted || normalize(publicProject(p).label) === wanted || normalize(p.projectPath) === wanted);
    // Else the project file's own name: 'game' for game.project.json.
    if (!matches.length) {
      const stem = (/** @type {Project} */ p) => normalize(pathsOf(p).basename(p.projectPath).replace(PROJECT_FILE, ''));
      matches = some.filter((p) => stem(p) === wanted || `${normalize(pathsOf(p).basename(pathsOf(p).dirname(p.projectPath)))}/${stem(p)}` === wanted);
      // Else a looser spelling (case, spaces, hyphens and punctuation ignored:
      // 'Hollow-Game' for 'Hollow Game'), then the project's folder alone. Agents
      // guess repo-folder spellings; 50 test copies failed on this in one day (v2, 2026-12-04).
      const loose = (/** @type {*} */ text) => String(text).toLowerCase().replace(/[^a-z0-9/]+/g, ''); // not-a-rule: name characters compared, as v2
      const want = loose(wanted);
      if (!matches.length && want) {
        matches = some.filter((p) => [p.name, publicProject(p).label, stem(p)].some((t) => loose(t) === want));
        if (!matches.length) matches = some.filter((p) => loose(pathsOf(p).basename(p.folderPath)) === want);
      }
    }
    return matches;
  }

  /**
   * @param {*} rawPath @param {{start?: boolean}} [o]
   * @returns {{project: ReturnType<typeof publicProject>, existing?: boolean, error?: undefined, refusal?: undefined}|{error: string, refusal?: import('../../rules/decision.js').Decision}}
   */
  function add(rawPath, { start = false } = {}) {
    const projectPath = path.resolve(String(rawPath || ''));
    if (!PROJECT_FILE.test(projectPath)) return { error: 'Choose a .project.json or .project.jsonc file.' };
    if (!fs.existsSync(projectPath)) return { error: `There is no project file at ${projectPath}.` };
    try { readJson(projectPath); } catch (e) { return { error: `The project file is not valid JSON: ${e instanceof Error ? e.message : e}` }; }
    const existing = [...projects.values()].find((p) => !isRemote(p) && p.projectPath.toLowerCase() === projectPath.toLowerCase());
    if (existing) {
      if (start) {
        const refused = setRunning(existing, true);
        if (refused) return { error: refused.forAgent(), refusal: refused };
      }
      return { project: publicProject(existing), existing: true };
    }
    const id = stableId(projectPath);
    /** @type {Project} */
    const project = {
      id, name: projectName(projectPath), projectPath, folderPath: path.dirname(projectPath), port: nextPort(), host: null, address: null,
      desiredRunning: false, pid: null, state: 'stopped', detail: null, server: null, startedAt: null, lastSyncedAt: null, failures: 0, retryAt: 0,
      logPath: path.join(logsDir, `${id}.log`),
    };
    projects.set(id, project);
    note(project, 'gateway', `Added ${projectPath} on port ${project.port}`);
    save();
    activity.event({ type: 'rojo', message: `added project ${project.name} (${projectPath}) on port ${project.port}` });
    if (start) {
      const refused = setRunning(project, true);
      if (refused) return { error: refused.forAgent(), refusal: refused };
    }
    return { project: publicProject(project) };
  }

  /** @param {Project} project @param {number[]|null} ids */
  function updatePlaceIds(project, ids) {
    const next = ids?.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0) ?? null;
    if (JSON.stringify(next) === JSON.stringify(project.placeIds)) return;
    project.placeIds = next;
    save();
  }

  /**
   * Adds a project whose folder is on another machine (one paired by code
   * that may host, rojo.mayHost): its file is read there to name
   * it, and its server runs there. The caller has checked the machine (index.js).
   * Its path is in that machine's own style (a Windows PC's drive letters).
   * @param {string} machine @param {*} rawPath @param {{start?: boolean}} [o]
   * @returns {Promise<{project: ReturnType<typeof publicProject>, existing?: boolean, error?: undefined, refusal?: undefined}|{error: string, refusal?: import('../../rules/decision.js').Decision}>}
   */
  async function addRemote(machine, rawPath, { start = false } = {}) {
    const procs = remote(machine);
    if ('error' in procs) return { error: procs.error };
    /** @type {string} */
    let projectPath;
    try { projectPath = (procs.checkPath ?? checkRemotePath)(rawPath); } catch (e) { return { error: `${e instanceof Error ? e.message : e}. Give the absolute path of a .project.json on '${machine}'.` }; }
    if (!PROJECT_FILE.test(projectPath)) return { error: 'Choose a .project.json or .project.jsonc file.' };
    const hp = hostPaths(projectPath);
    const fold = (/** @type {string} */ s) => (hp === path.win32 ? s.toLowerCase() : s);
    const fileName = hp.basename(projectPath).replace(PROJECT_FILE, '');
    const refusal = hostRefusal(/** @type {Project} */ ({ name: fileName, host: machine }));
    if (refusal) { const d = activity.decide(refusal); return { error: d.forAgent(), refusal: d }; }
    /** @type {string|null} */
    let text;
    try { text = await procs.read(projectPath); } catch (e) { return { error: `Could not read ${projectPath} on '${machine}': ${e instanceof Error ? e.message : e}` }; }
    if (text === null) return { error: `There is no project file at ${projectPath} on '${machine}'.` };
    /** @type {*} */
    let value;
    try { value = parseJsonc(text); } catch (e) { return { error: `The project file is not valid JSON: ${e instanceof Error ? e.message : e}` }; }
    const name = typeof value?.name === 'string' && value.name.trim() ? value.name.trim() : fileName;
    const placeIds = Array.isArray(value?.servePlaceIds) ? value.servePlaceIds.map(Number).filter((/** @type {number} */ id) => Number.isSafeInteger(id) && id > 0) : null;
    const existing = [...projects.values()].find((p) => p.host === machine && fold(p.projectPath) === fold(projectPath));
    if (existing) {
      updatePlaceIds(existing, placeIds);
      if (start) {
        const refused = setRunning(existing, true);
        if (refused) return { error: refused.forAgent(), refusal: refused };
      }
      return { project: publicProject(existing), existing: true };
    }
    const id = stableId(projectPath, { name, machine });
    /** @type {Project} */
    const project = {
      id, name, projectPath, folderPath: hp.dirname(projectPath), port: nextPort(), host: machine, placeIds, address: null,
      desiredRunning: false, pid: null, state: 'stopped', detail: null, server: null, startedAt: null, lastSyncedAt: null, failures: 0, retryAt: 0,
      logPath: path.join(logsDir, `${id}.log`),
    };
    projects.set(id, project);
    note(project, 'gateway', `Added ${projectPath} on '${machine}', port ${project.port}`);
    save();
    activity.event({ type: 'rojo', machine, message: `added project ${name} (${projectPath}) on '${machine}', port ${project.port}` });
    if (start) {
      const refused = setRunning(project, true);
      if (refused) return { error: refused.forAgent(), refusal: refused };
    }
    return { project: publicProject(project) };
  }

  /**
   * Wants it running (starts it now) or not. Starting is refused while its
   * host may not host: the refusal is returned (and in Activity).
   * @param {Project} project @param {boolean} running
   * @returns {import('../../rules/decision.js').Decision|null}
   */
  function setRunning(project, running) {
    if (running) {
      const refusal = hostRefusal(project);
      if (refusal) return activity.decide(refusal);
    }
    project.desiredRunning = running;
    project.failures = 0;
    project.retryAt = 0;
    if (running) launch(project);
    save();
    if (running && started) schedule(ROJO_POLL_MS);
    return null;
  }

  /**
   * Stops its server; only a process that is still Rojo is killed (ROJO_KILL_ONLY_REAL_ROJO).
   * @param {Project} project @param {{keepDesired?: boolean}} [o]
   */
  function stop(project, { keepDesired = false } = {}) {
    if (!keepDesired) project.desiredRunning = false;
    delete project.restarting;
    return project.stopping ??= stopServer(project).finally(() => { delete project.stopping; });
  }

  /** @param {Project} project */
  async function stopServer(project) {
    // A remote start has no pid until the app answers. Keep the project and its port until then.
    if (project.launching) await project.launching;
    const pid = project.pid;
    if (pid) note(project, 'gateway', 'Stopping Rojo');
    if (pid) {
      const procs = procsFor(project);
      try {
        if (!ROJO_KILL_ONLY_REAL_ROJO || await procs.isRojo(pid)) await procs.kill(pid);
        else if (procs.alive(pid)) {
          activity.decide({ constant: 'rojo.ROJO_KILL_ONLY_REAL_ROJO', action: 'skip', machine: hostOf(project) ?? undefined, summary: `Left pid ${pid} running while stopping Rojo project '${project.name}': it is no longer Rojo`, detail: { project: project.id, pid } });
        }
      } catch (e) {
        // A remote host that can't be reached: its server may still run there, so its pid is kept for the next stop.
        const why = `Could not stop Rojo (pid ${pid}) on '${hostOf(project)}': ${e instanceof Error ? e.message : e}. Check the server there and try Stop again.`;
        note(project, 'gateway', why);
        activity.event({ type: 'rojo', machine: hostOf(project) ?? undefined, message: why });
        project.state = 'error';
        project.detail = why;
        save();
        return { error: why };
      }
    }
    project.pid = null;
    project.startedAt = null;
    delete project.answeredAt;
    project.state = 'stopped';
    project.detail = null;
    project.server = null;
    save();
    return null;
  }

  /** @param {Project} project @returns {Promise<import('../../rules/decision.js').Decision|{error: string}|null>} */
  async function restart(project) {
    const refusal = hostRefusal(project);
    if (refusal) return activity.decide(refusal);
    if (project.stopping) return { error: 'Rojo is stopping. Wait for it to stop before restarting it.' };
    const stopping = stop(project, { keepDesired: true });
    project.restarting = true;
    try {
      const failed = await stopping;
      if (failed) return failed;
      if (!project.restarting) return { error: 'Rojo was stopped while restarting. Start the project again if needed.' };
    } finally {
      delete project.restarting;
    }
    return setRunning(project, true);
  }

  /**
   * Offers the project on `address` (a Tailscale or LAN address: the
   * project list's `host`, where the gateway's relay listens, links.js) or,
   * with null, on localhost again. Rojo itself stays on loopback
   * (ROJO_SERVE_ADDRESS) either way, so nothing restarts.
   * @param {Project} project @param {string|null} address @returns {Promise<boolean>} whether it changed
   */
  async function serveAt(project, address) {
    if ((project.address ?? null) === (address ?? null)) return false;
    project.address = address ?? null;
    note(project, 'gateway', project.address ? `Offered on ${project.address}:${project.port} through the gateway's relay (Rojo stays on ${ROJO_SERVE_ADDRESS})` : 'Offered on localhost only again');
    save();
    return true;
  }

  /**
   * Stops its server and forgets it. A remote server that could not be
   * stopped (its host unreachable) keeps the project, so it is not lost.
   * @param {Project} project @returns {Promise<boolean>} whether it was removed
   */
  async function remove(project) {
    if (await stop(project)) return false;
    projects.delete(project.id);
    logs.delete(project.logPath);
    save();
    activity.event({ type: 'rojo', message: `removed project ${project.name} (${project.projectPath})` });
    return true;
  }

  /**
   * Waits until a project answers (or fails), for tools that need it serving.
   * @param {Project} project @param {number} timeoutMs
   */
  async function waitRunning(project, timeoutMs) {
    const deadline = now() + timeoutMs;
    while (now() < deadline) {
      await refreshOne(project);
      if (project.state === 'running') return true;
      if (project.state === 'error' && !project.pid) return false;
      await sleep(ROJO_WAIT_RUNNING_POLL_MS);
    }
    return /** @type {string} */ (project.state) === 'running';
  }

  /** @param {Project} project */
  const errorLog = (project) => logLines(project, ROJO_ERROR_LOG_LINES);

  function summary() {
    const all = list();
    return { running: all.filter((p) => p.state === 'running').length, configured: all.length, rojo: command(), managerPort };
  }

  /**
   * Loads the file, adopts servers still running from the last gateway, checks
   * every port once and (unless schedule: false) starts polling.
   * @param {{schedule?: boolean}} [o]
   */
  async function start({ schedule: poll = true } = {}) {
    stopped = false;
    load();
    await Promise.all([...projects.values()].map(async (project) => {
      if (!project.pid) return;
      const where = { machine: hostOf(project) ?? undefined };
      const procs = procsFor(project);
      let rojo;
      try { rojo = await procs.isRojo(project.pid); } catch (e) {
        // Its host can't be reached now: the pid is kept and checked on the next pass.
        note(project, 'gateway', `Could not check pid ${project.pid} on '${hostOf(project)}' yet: ${e instanceof Error ? e.message : e}`);
        return;
      }
      if (!rojo) {
        if (procs.alive(project.pid)) activity.decide({ constant: 'rojo.ROJO_KILL_ONLY_REAL_ROJO', action: 'skip', ...where, summary: `Forgot pid ${project.pid} of Rojo project '${project.name}': that process is no longer Rojo`, detail: { project: project.id, pid: project.pid } });
        project.pid = null;
        project.startedAt = null;
      } else if (ROJO_ADOPT_ACROSS_RESTARTS) {
        note(project, 'gateway', `Adopted the running server (pid ${project.pid})`);
        activity.decide({ constant: 'rojo.ROJO_ADOPT_ACROSS_RESTARTS', action: 'other', ...where, summary: `Adopted the running server of Rojo project '${project.name}' (pid ${project.pid}, port ${project.port})`, detail: { project: project.id, pid: project.pid, port: project.port } });
      } else {
        await stop(project, { keepDesired: true });
      }
    }));
    save();
    await refresh();
    started = poll;
    if (poll) schedule();
  }

  /**
   * Stops polling. quit (the app quitting) also stops every server
   * (ROJO_STOP_ON_QUIT); a restart leaves them for the next gateway to adopt.
   * @param {{quit?: boolean}} [o]
   */
  async function shutdown({ quit = false } = {}) {
    stopped = true;
    started = false;
    if (timer) clearTimeout(timer);
    timer = null;
    if (!quit || !ROJO_STOP_ON_QUIT) return;
    const running = [...projects.values()].filter((p) => p.pid || p.launching);
    if (running.length) {
      activity.decide({ constant: 'rojo.ROJO_STOP_ON_QUIT', action: 'close', summary: `Stopping ${running.length} Rojo server(s): the app is quitting`, detail: { projects: running.map((p) => p.id) } });
    }
    await Promise.all(running.map((p) => stop(p, { keepDesired: true })));
  }

  /**
   * A sync of these projects started or stopped at `at`: their lastSyncedAt
   * moves there and the file is saved once (nothing is written while a sync
   * just goes on). @param {string[]} ids @param {number} at
   */
  function markSynced(ids, at) {
    let moved = false;
    for (const id of ids) {
      const p = projects.get(id);
      if (p && p.lastSyncedAt !== at) { p.lastSyncedAt = at; moved = true; }
    }
    if (moved) save();
  }

  return {
    markSynced,
    /** Whether the project's file maps any files (one on another machine: taken as yes). @param {Project} p */
    mapsFiles: (p) => isRemote(p) || projectFileMeta(p.projectPath).maps,
    load, start, shutdown, refresh, list, find, add, addRemote, setRunning, stop, restart, remove, waitRunning, serveAt, publicProject, logLines, clearLog, errorLog, summary,
    hostOf, hostRefusal, isRemote, configPath, exported, nextPort, command, logsDir,
    /** Every project's id (the leases list idle projects too). */
    ids: () => [...projects.keys()],
    get loaded() { return loaded; },
  };
}
