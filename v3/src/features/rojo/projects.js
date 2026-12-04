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
// v3: each project has a host machine. Projects are served from this PC's
// disk, so the host is the hub, and only while rojo.mayHost lets it host.
// Every process call goes through `processes` (adapters.js; tests: fakes.js).
// v2: lib/rojo-projects.js (createRojoProjects without the HTTP router).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { mayHost } from '../../core/rojoAccess.js';
import { quoted } from '../../core/text.js';
import {
  ROJO_ADOPT_ACROSS_RESTARTS, ROJO_ERROR_LOG_LINES, ROJO_IDLE_POLL_MS, ROJO_KILL_ONLY_REAL_ROJO, ROJO_LAST_OUTPUT_LINES, ROJO_LOGS_FOLDER, ROJO_MANAGER_PORT,
  ROJO_MAX_LOG_BYTES, ROJO_MAX_LOG_LINES, ROJO_POLL_MS, ROJO_PORTS_FIRST, ROJO_PROJECTS_FILE, ROJO_RESTART_CRASHED, ROJO_RESTART_MAX_MS, ROJO_RESTART_MIN_MS,
  ROJO_SERVE_ADDRESS, ROJO_START_TIMEOUT_MS, ROJO_STOP_ON_QUIT, ROJO_WAIT_RUNNING_POLL_MS,
} from '../../constants/rojo.js';

/**
 * @typedef {import('./adapters.js').RojoProcesses} RojoProcesses
 * @typedef {import('./adapters.js').ServerInfo} ServerInfo
 * @typedef {import('../../rules/decision.js').DecisionInit} DecisionInit
 *
 * @typedef {object} Project  the runtime record
 * @property {string} id
 * @property {string} name
 * @property {string} projectPath
 * @property {string} folderPath
 * @property {number} port
 * @property {string|null} host       machine that serves it; null = the hub
 * @property {string|null} address    what its server listens on when not loopback: a Tailscale or LAN address while
 *                                    a sync over that link holds it (links.js); null = ROJO_SERVE_ADDRESS
 * @property {boolean} desiredRunning
 * @property {number|null} pid
 * @property {'stopped'|'starting'|'running'|'error'} state
 * @property {string|null} detail
 * @property {ServerInfo|null} server
 * @property {number|null} startedAt
 * @property {number} failures
 * @property {number} retryAt
 * @property {boolean} [external]     answering, but not started by the gateway
 * @property {boolean} [timedOutNoted]
 * @property {string|null} [hostRefused]  the last host refusal's summary (decided once)
 * @property {Promise<void>} [moving]       a restart on another serve address in progress (serveAt)
 * @property {string} logPath
 *
 * @typedef {ReturnType<typeof createProjects>} Projects
 */

const PROJECT_FILE = /\.project\.jsonc?$/i;

/** JSON with comments and trailing commas (.project.jsonc), as Rojo reads it. @param {string} text */
function parseJsonc(text) {
  const stripped = text.replace(/^\uFEFF/, '').replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => str ?? '').replace(/,(\s*[}\]])/g, '$1');
  return JSON.parse(stripped);
}

/** @param {string} file */
const readJson = (file) => parseJsonc(fs.readFileSync(file, 'utf8'));

/** The project's own name, else its file's. @param {string} file */
export function projectName(file) {
  try {
    const value = readJson(file);
    if (typeof value.name === 'string' && value.name.trim()) return value.name.trim();
  } catch {
    // A malformed project still gets a name; Rojo reports the error when it starts.
  }
  return path.basename(file).replace(PROJECT_FILE, '');
}

/** @type {Map<string, {mtime: number, ids: number[]|null}>} */
const placeIdCache = new Map();
/**
 * The place ids a project serves (its servePlaceIds), so the plugin can list
 * only the projects for the open place, even stopped ones. Cached by mtime.
 * @param {string} file @returns {number[]|null}
 */
export function projectPlaceIds(file) {
  let mtime;
  try { mtime = fs.statSync(file).mtimeMs; } catch { return null; }
  const cached = placeIdCache.get(file);
  if (cached?.mtime === mtime) return cached.ids;
  /** @type {number[]|null} */
  let ids = null;
  try {
    const value = readJson(file);
    if (Array.isArray(value.servePlaceIds)) ids = value.servePlaceIds.map(Number).filter((/** @type {number} */ id) => Number.isSafeInteger(id) && id > 0);
  } catch { /* malformed: Rojo reports it when it starts */ }
  placeIdCache.set(file, { mtime, ids });
  return ids;
}

/** Same ids as Rojo Multiplex and v2, so imported projects keep theirs. @param {string} file */
export function stableId(file) {
  const label = projectName(file).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project'; // not-a-rule: id characters, as v2
  const hash = createHash('sha1').update(file.toLowerCase()).digest('hex').slice(0, 7); // not-a-rule: id hash width, as v2 and Rojo Multiplex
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
 * }} o  onTick: called after every polling pass (the feature sweeps its leases there)
 */
export function createProjects({ rules, activity, router, dataDir, processes, rojoCommand, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), managerPort = ROJO_MANAGER_PORT, onTick = () => {} }) {
  const configPath = path.join(dataDir, ROJO_PROJECTS_FILE);
  const logsDir = path.join(dataDir, ...ROJO_LOGS_FOLDER);
  fs.mkdirSync(logsDir, { recursive: true });

  /** @type {Map<string, Project>} */
  const projects = new Map();
  /** @type {NodeJS.Timeout|null} */
  let timer = null;
  let started = false; // the polling loop runs
  let stopped = false;
  let loaded = false;

  const hostOf = (/** @type {Project} */ p) => p.host ?? router.hub();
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

  function load() {
    projects.clear();
    /** @type {*} */
    let raw = null;
    if (fs.existsSync(configPath)) {
      try { raw = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch (e) {
        activity.event({ type: 'rojo', message: `could not read ${configPath}: ${e instanceof Error ? e.message : e}` });
      }
    }
    /** @type {Set<number>} */
    const used = new Set();
    for (const entry of raw?.projects || []) {
      if (!entry?.projectPath) continue;
      const projectPath = path.resolve(entry.projectPath);
      const port = Number(entry.port) || nextPort(used);
      used.add(port);
      const id = entry.id || stableId(projectPath);
      projects.set(id, {
        id, name: entry.name || projectName(projectPath), projectPath, folderPath: path.dirname(projectPath), port,
        host: typeof entry.host === 'string' ? entry.host : null,
        address: typeof entry.address === 'string' && entry.address ? entry.address : null,
        desiredRunning: entry.desiredRunning === true, pid: Number(entry.pid) || null,
        state: 'stopped', detail: null, server: null, startedAt: entry.startedAt || null, failures: 0, retryAt: 0,
        logPath: path.join(logsDir, `${id}.log`),
      });
    }
    loaded = true;
    if (!fs.existsSync(configPath)) save();
  }

  function save() {
    const value = {
      projects: [...projects.values()].map((p) => ({
        id: p.id, name: p.name, projectPath: p.projectPath, port: p.port, desiredRunning: p.desiredRunning,
        ...(p.host ? { host: p.host } : {}),
        ...(p.address ? { address: p.address } : {}),
        ...(p.pid ? { pid: p.pid, startedAt: p.startedAt } : {}),
      })),
    };
    const tmp = `${configPath}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
    fs.renameSync(tmp, configPath);
  }

  /** @param {Set<number>} [used] */
  function nextPort(used = new Set([...projects.values()].map((p) => p.port))) {
    let port = ROJO_PORTS_FIRST;
    while (used.has(port) || port === managerPort || port === ROJO_MANAGER_PORT) port += 1;
    return port;
  }

  // ------------------------------------------------------------ logs

  /** @param {Project} project @param {string} source @param {*} message */
  function note(project, source, message) {
    const text = cleanLine(message);
    if (!text) return;
    fs.appendFileSync(project.logPath, `[${new Date(now()).toISOString()}] [${source}] ${text}\n`);
    try {
      if (fs.statSync(project.logPath).size > ROJO_MAX_LOG_BYTES) fs.writeFileSync(project.logPath, `${logLines(project).join('\n')}\n`);
    } catch { /* trimmed next time */ }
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
    if (project.pid && processes.alive(project.pid)) return;
    const refusal = hostRefusal(project);
    if (refusal) {
      project.state = 'error';
      const d = project.hostRefused === refusal.summary ? null : activity.decide(refusal);
      if (d) project.detail = d.forAgent();
      project.hostRefused = refusal.summary;
      return;
    }
    project.hostRefused = null;
    if (!fs.existsSync(project.projectPath)) {
      project.state = 'error';
      project.detail = `The project file is gone: ${project.projectPath}`;
      return;
    }
    const args = ['serve', project.projectPath, '--address', project.address ?? ROJO_SERVE_ADDRESS, '--port', String(project.port)];
    const program = command();
    note(project, 'gateway', `Starting: ${program} ${args.join(' ')}`);
    const child = processes.spawn({ command: program, args, cwd: project.folderPath, logPath: project.logPath });
    child.onError((e) => {
      project.state = 'error';
      project.detail = `Could not launch Rojo (${program}): ${e.message}`;
      note(project, 'gateway', project.detail);
    });
    project.pid = child.pid || null;
    project.startedAt = now();
    project.timedOutNoted = false;
    project.state = 'starting';
    project.detail = 'Starting Rojo...';
    save();
  }

  /** One project: what answers, restart if it should run and died, forget dead pids. @param {Project} project */
  async function refreshOne(project) {
    const server = await processes.probe(project.port, project.address ?? ROJO_SERVE_ADDRESS);
    const alive = processes.alive(project.pid);
    if (server) {
      if (project.state !== 'running') note(project, 'gateway', `Serving ${server.projectName || project.name} on port ${project.port} (Rojo ${server.serverVersion || '?'})`);
      project.state = 'running';
      project.detail = alive || !project.pid ? null : 'Answering, but not started by the gateway';
      project.server = { projectName: server.projectName, serverVersion: server.serverVersion, protocolVersion: server.protocolVersion, expectedPlaceIds: server.expectedPlaceIds || null };
      project.failures = 0;
      project.external = !alive && !project.pid;
      return;
    }
    project.server = null;
    project.external = false;
    if (alive) {
      const waited = now() - (project.startedAt || now());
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
        const delay = Math.min(ROJO_RESTART_MIN_MS * 2 ** (project.failures - 1), ROJO_RESTART_MAX_MS);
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
    return {
      id: p.id,
      name: p.name,
      label: `${path.basename(p.folderPath)}/${p.name}`,
      folderPath: p.folderPath,
      projectPath: p.projectPath,
      host: p.address ?? 'localhost', // what the plugin connects to: loopback, or the Tailscale/LAN address a sync over that link uses
      machine: hostOf(p),
      port: p.port,
      state: p.state,
      detail: p.detail,
      pid: p.pid,
      desiredRunning: p.desiredRunning,
      placeIds: projectPlaceIds(p.projectPath) ?? p.server?.expectedPlaceIds ?? null,
      ...(p.server ? { server: p.server } : {}),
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
   * @param {*} query @returns {{project: Project, error?: undefined}|{error: string, project?: undefined}}
   */
  function find(query) {
    if (query == null || String(query).trim() === '') return { error: 'Name the project: its id, name, folder/name label or project file path (see rojo_projects).' };
    const byId = projects.get(String(query));
    if (byId) return { project: byId };
    const wanted = normalize(query);
    let matches = [...projects.values()].filter((p) => normalize(p.name) === wanted || normalize(publicProject(p).label) === wanted || normalize(p.projectPath) === wanted);
    // Else the project file's own name: 'game' for game.project.json.
    if (!matches.length) {
      const stem = (/** @type {Project} */ p) => normalize(path.basename(p.projectPath).replace(PROJECT_FILE, ''));
      matches = [...projects.values()].filter((p) => stem(p) === wanted || `${normalize(path.basename(path.dirname(p.projectPath)))}/${stem(p)}` === wanted);
      // Else a looser spelling (case, spaces, hyphens and punctuation ignored:
      // 'Hollow-Game' for 'Hollow Game'), then the project's folder alone. Agents
      // guess repo-folder spellings; 50 test copies failed on this in one day (v2, 2026-12-04).
      const loose = (/** @type {*} */ text) => String(text).toLowerCase().replace(/[^a-z0-9/]+/g, ''); // not-a-rule: name characters compared, as v2
      const want = loose(wanted);
      if (!matches.length && want) {
        matches = [...projects.values()].filter((p) => [p.name, publicProject(p).label, stem(p)].some((t) => loose(t) === want));
        if (!matches.length) matches = [...projects.values()].filter((p) => loose(path.basename(p.folderPath)) === want);
      }
    }
    if (matches.length === 1) return { project: matches[0] };
    const names = (matches.length ? matches : [...projects.values()]).map((p) => publicProject(p).label).join(', ') || 'none';
    return matches.length
      ? { error: `'${query}' matches more than one project (${names}). Use the folder/name label or the id.` }
      : { error: `No Rojo project matches '${query}'. Projects: ${names}` };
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
    const existing = [...projects.values()].find((p) => p.projectPath.toLowerCase() === projectPath.toLowerCase());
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
      desiredRunning: false, pid: null, state: 'stopped', detail: null, server: null, startedAt: null, failures: 0, retryAt: 0,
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
  async function stop(project, { keepDesired = false } = {}) {
    if (!keepDesired) project.desiredRunning = false;
    const pid = project.pid;
    if (pid) note(project, 'gateway', 'Stopping Rojo');
    project.pid = null;
    project.startedAt = null;
    if (pid) {
      if (!ROJO_KILL_ONLY_REAL_ROJO || await processes.isRojo(pid)) await processes.kill(pid);
      else if (processes.alive(pid)) {
        activity.decide({ constant: 'rojo.ROJO_KILL_ONLY_REAL_ROJO', action: 'skip', machine: hostOf(project) ?? undefined, summary: `Left pid ${pid} running while stopping Rojo project '${project.name}': it is no longer Rojo`, detail: { project: project.id, pid } });
      }
    }
    project.state = 'stopped';
    project.detail = null;
    project.server = null;
    save();
  }

  /** @param {Project} project @returns {Promise<import('../../rules/decision.js').Decision|null>} */
  async function restart(project) {
    const refusal = hostRefusal(project);
    if (refusal) return activity.decide(refusal);
    await stop(project, { keepDesired: true });
    return setRunning(project, true);
  }

  /**
   * Serves the project on `address` (a Tailscale or LAN address) or, with
   * null, on loopback (ROJO_SERVE_ADDRESS). A running server is restarted on
   * the new address; one that is not running starts there next time.
   * @param {Project} project @param {string|null} address @returns {Promise<boolean>} whether it changed
   */
  async function serveAt(project, address) {
    if ((project.address ?? null) === (address ?? null)) {
      await project.moving; // a caller asking for the same address waits for the restart already under way
      return false;
    }
    const from = project.address ?? ROJO_SERVE_ADDRESS;
    project.address = address ?? null;
    note(project, 'gateway', `Serving on ${project.address ?? ROJO_SERVE_ADDRESS} instead of ${from}`);
    save();
    if (!project.pid) return true;
    const moving = (async () => {
      await stop(project, { keepDesired: true });
      if (project.desiredRunning) {
        launch(project);
        if (started) schedule(ROJO_POLL_MS);
      }
    })();
    project.moving = moving;
    try { await moving; } finally { if (project.moving === moving) delete project.moving; }
    return true;
  }

  /** @param {Project} project */
  async function remove(project) {
    await stop(project);
    projects.delete(project.id);
    save();
    activity.event({ type: 'rojo', message: `removed project ${project.name} (${project.projectPath})` });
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
      if (!(await processes.isRojo(project.pid))) {
        if (processes.alive(project.pid)) activity.decide({ constant: 'rojo.ROJO_KILL_ONLY_REAL_ROJO', action: 'skip', ...where, summary: `Forgot pid ${project.pid} of Rojo project '${project.name}': that process is no longer Rojo`, detail: { project: project.id, pid: project.pid } });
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
    const running = [...projects.values()].filter((p) => p.pid);
    if (running.length) {
      activity.decide({ constant: 'rojo.ROJO_STOP_ON_QUIT', action: 'close', summary: `Stopping ${running.length} Rojo server(s): the app is quitting`, detail: { projects: running.map((p) => p.id) } });
    }
    await Promise.all(running.map((p) => stop(p, { keepDesired: true })));
  }

  return {
    load, start, shutdown, refresh, list, find, add, setRunning, stop, restart, remove, waitRunning, serveAt, publicProject, logLines, clearLog, errorLog, summary,
    hostOf, hostRefusal, configPath,
    /** Every project's id (the leases list idle projects too). */
    ids: () => [...projects.keys()],
    get loaded() { return loaded; },
  };
}
