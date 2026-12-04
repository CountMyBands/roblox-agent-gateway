// Rojo projects: one `rojo serve` per .project.json, each on a port it keeps,
// so every Studio window can sync a different project. This replaced the
// standalone Rojo Multiplex app (its projects were imported 2026-10-29); its
// Studio plugin still finds the project list on the manager port (34871) and
// connects to each project's port.
//
// The servers are started detached and their pids saved, so a gateway
// restart (npm run update) adopts them instead of stopping them, and Studios
// stay synced through it. Quitting the gateway stops them.
//
// Agents drive Studio's side through the plugin's automation folder
// (CoreGui.RojoMultiplex) with execute_luau: connect accepts the initial sync
// without the confirmation prompt.
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import express from "express";

export const DEFAULT_ROJO_CONFIG = {
  managerPort: 34871,
  portStart: 34900,
  pollMs: 2_000,
  startTimeoutMs: 60_000,
  maxLogLines: 500,
  maxLogBytes: 1_000_000,
};

const PROJECT_FILE = /\.project\.jsonc?$/i;

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function projectName(file) {
  try {
    const value = readJson(file);
    if (typeof value.name === "string" && value.name.trim()) return value.name.trim();
  } catch {
    // A malformed project still gets a name; Rojo reports the error when it starts.
  }
  return path.basename(file).replace(PROJECT_FILE, "");
}

// The place ids a project serves (its servePlaceIds), so the Studio plugin can
// list only the projects for the open place, even ones that are stopped.
// Cached by the file's mtime; null when the project names none.
const placeIdCache = new Map();
export function projectPlaceIds(file) {
  let mtime;
  try { mtime = fs.statSync(file).mtimeMs; } catch { return null; }
  const cached = placeIdCache.get(file);
  if (cached?.mtime === mtime) return cached.ids;
  let ids = null;
  try {
    const value = readJson(file);
    if (Array.isArray(value.servePlaceIds)) ids = value.servePlaceIds.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0);
  } catch { /* malformed: Rojo reports it when it starts */ }
  placeIdCache.set(file, { mtime, ids });
  return ids;
}

// Same ids as Rojo Multiplex, so imported projects keep theirs.
function stableId(file) {
  const label = projectName(file).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project";
  const hash = createHash("sha1").update(file.toLowerCase()).digest("hex").slice(0, 7);
  return `${label}-${hash}`;
}

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

function cleanLine(value) {
  return String(value).replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\r\n]+/g, " ").trim();
}

// Just enough MessagePack for Rojo's server info (protocol 5 answers in it):
// maps, arrays, strings, binaries, numbers, booleans and nil.
export function decodeMsgpack(buffer) {
  let at = 0;
  const take = (n) => { const slice = buffer.subarray(at, at + n); at += n; if (slice.length < n) throw new Error("truncated"); return slice; };
  const map = (n) => { const value = {}; for (let i = 0; i < n; i++) { const key = read(); value[String(key)] = read(); } return value; };
  const array = (n) => Array.from({ length: n }, () => read());
  function read() {
    const byte = take(1)[0];
    if (byte <= 0x7f) return byte;
    if (byte >= 0xe0) return byte - 0x100;
    if ((byte & 0xf0) === 0x80) return map(byte & 0x0f);
    if ((byte & 0xf0) === 0x90) return array(byte & 0x0f);
    if ((byte & 0xe0) === 0xa0) return take(byte & 0x1f).toString("utf8");
    switch (byte) {
      case 0xc0: return null;
      case 0xc2: return false;
      case 0xc3: return true;
      case 0xc4: return take(take(1)[0]).toString("hex");
      case 0xc5: return take(take(2).readUInt16BE(0)).toString("hex");
      case 0xc6: return take(take(4).readUInt32BE(0)).toString("hex");
      case 0xca: return take(4).readFloatBE(0);
      case 0xcb: return take(8).readDoubleBE(0);
      case 0xcc: return take(1)[0];
      case 0xcd: return take(2).readUInt16BE(0);
      case 0xce: return take(4).readUInt32BE(0);
      case 0xcf: return Number(take(8).readBigUInt64BE(0));
      case 0xd0: return take(1).readInt8(0);
      case 0xd1: return take(2).readInt16BE(0);
      case 0xd2: return take(4).readInt32BE(0);
      case 0xd3: return Number(take(8).readBigInt64BE(0));
      case 0xd9: return take(take(1)[0]).toString("utf8");
      case 0xda: return take(take(2).readUInt16BE(0)).toString("utf8");
      case 0xdb: return take(take(4).readUInt32BE(0)).toString("utf8");
      case 0xdc: return array(take(2).readUInt16BE(0));
      case 0xdd: return array(take(4).readUInt32BE(0));
      case 0xde: return map(take(2).readUInt16BE(0));
      case 0xdf: return map(take(4).readUInt32BE(0));
      default: throw new Error(`unsupported msgpack byte 0x${byte.toString(16)}`);
    }
  }
  return read();
}

// GET /api/rojo on a project's port: the server's own description, or null.
// Rojo 7.7 (protocol 5) answers in MessagePack; older servers in JSON. Any
// 200 means a Rojo server is serving there, even if its info can't be read.
function probe(port, timeoutMs = 1_000) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/api/rojo", headers: { host: `localhost:${port}` }, timeout: timeoutMs }, (res) => {
      const chunks = [];
      let size = 0;
      res.on("data", (chunk) => { if (size < 65_536) { chunks.push(chunk); size += chunk.length; } });
      res.on("end", () => {
        if (res.statusCode !== 200) return resolve(null);
        const body = Buffer.concat(chunks);
        const type = String(res.headers["content-type"] || "");
        try { resolve(/msgpack/i.test(type) ? decodeMsgpack(body) : JSON.parse(body.toString("utf8"))); }
        catch { resolve({}); }
      });
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
  });
}

// A saved pid can belong to something else after a reboot. Only a process
// whose image is Rojo (or a Rokit/Aftman/Foreman shim named rojo) is adopted
// or killed. The gateway runs a copy named rojo-<hash>.exe.
function isRojoProcess(pid) {
  return new Promise((resolve) => {
    if (!pidAlive(pid)) return resolve(false);
    if (process.platform === "win32") {
      execFile("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { windowsHide: true }, (error, stdout) => {
        resolve(!error && /^"rojo(-[0-9a-f]+)?(\.exe)?"/im.test(String(stdout).trim()));
      });
    } else {
      execFile("ps", ["-p", String(pid), "-o", "comm="], (error, stdout) => resolve(!error && /(^|\/)rojo(-[0-9a-f]+)?$/m.test(String(stdout).trim())));
    }
  });
}

function killTree(pid) {
  return new Promise((resolve) => {
    if (!pidAlive(pid)) return resolve();
    if (process.platform === "win32") {
      execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => resolve());
    } else {
      try { process.kill(-pid, "SIGTERM"); } catch { try { process.kill(pid, "SIGTERM"); } catch { /* already gone */ } }
      resolve();
    }
  });
}

export function createRojoProjects({
  dataRoot,
  rojoCommand,
  pluginFile = null,
  log = () => {},
  config = {},
  spawnRojo = spawn,
  isRojo = isRojoProcess,
}) {
  const settings = { ...DEFAULT_ROJO_CONFIG, ...config };
  const configPath = path.join(dataRoot, "rojo-projects.json");
  const logsDir = path.join(dataRoot, "logs", "rojo");
  fs.mkdirSync(logsDir, { recursive: true });

  // id -> runtime { id, name, projectPath, folderPath, port, desiredRunning,
  //   pid, state, detail, server, startedAt, failures, retryAt, logPath }
  const projects = new Map();
  let timer = null;
  let started = false; // the polling loop runs (start() was called)
  let stopped = false;

  function load() {
    let raw = null;
    if (fs.existsSync(configPath)) raw = readJson(configPath);
    const used = new Set();
    for (const entry of raw?.projects || []) {
      if (!entry?.projectPath) continue;
      const projectPath = path.resolve(entry.projectPath);
      const port = Number(entry.port) || nextPort(used);
      used.add(port);
      const project = {
        id: entry.id || stableId(projectPath),
        name: entry.name || projectName(projectPath),
        projectPath,
        folderPath: path.dirname(projectPath),
        port,
        desiredRunning: entry.desiredRunning === true,
        pid: Number(entry.pid) || null,
        state: "stopped",
        detail: null,
        server: null,
        startedAt: entry.startedAt || null,
        failures: 0,
        retryAt: 0,
        logPath: path.join(logsDir, `${entry.id || stableId(projectPath)}.log`),
      };
      projects.set(project.id, project);
    }
    if (!fs.existsSync(configPath)) save();
  }

  function save() {
    const value = {
      projects: [...projects.values()].map((p) => ({
        id: p.id, name: p.name, projectPath: p.projectPath, port: p.port, desiredRunning: p.desiredRunning,
        ...(p.pid ? { pid: p.pid, startedAt: p.startedAt } : {}),
      })),
    };
    const tmp = `${configPath}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
    fs.renameSync(tmp, configPath);
  }

  function nextPort(used = new Set([...projects.values()].map((p) => p.port))) {
    let port = settings.portStart;
    while (used.has(port) || port === settings.managerPort) port += 1;
    return port;
  }

  function note(project, source, message) {
    const text = cleanLine(message);
    if (!text) return;
    fs.appendFileSync(project.logPath, `[${new Date().toISOString()}] [${source}] ${text}\n`);
    try {
      if (fs.statSync(project.logPath).size > settings.maxLogBytes) fs.writeFileSync(project.logPath, `${logLines(project).join("\n")}\n`);
    } catch { /* trimmed next time */ }
  }

  function logLines(project, limit = settings.maxLogLines) {
    try {
      return fs.readFileSync(project.logPath, "utf8").split(/\r?\n/).filter(Boolean).slice(-limit);
    } catch { return []; }
  }

  function lastOutput(project) {
    const lines = logLines(project, 40).filter((line) => !/\] \[gateway\] /.test(line));
    return lines.at(-1)?.replace(/^\[[^\]]*\]\s*/, "") || null;
  }

  function launch(project) {
    if (project.pid && pidAlive(project.pid)) return;
    if (!fs.existsSync(project.projectPath)) {
      project.state = "error";
      project.detail = `The project file is gone: ${project.projectPath}`;
      return;
    }
    const args = ["serve", project.projectPath, "--address", "127.0.0.1", "--port", String(project.port)];
    note(project, "gateway", `Starting: ${rojoCommand} ${args.join(" ")}`);
    const out = fs.openSync(project.logPath, "a");
    try {
      // Run from the project's folder so Rokit/Aftman/Foreman shims pick the
      // Rojo version that project pins (when rojoCommand is such a shim).
      const child = spawnRojo(rojoCommand, args, { cwd: project.folderPath, detached: true, windowsHide: true, stdio: ["ignore", out, out] });
      child.on("error", (e) => {
        project.state = "error";
        project.detail = `Could not launch Rojo (${rojoCommand}): ${e.message}`;
        note(project, "gateway", project.detail);
      });
      child.unref();
      project.pid = child.pid || null;
      project.startedAt = Date.now();
      project.state = "starting";
      project.detail = "Starting Rojo...";
      save();
    } finally {
      fs.closeSync(out);
    }
  }

  // One pass over every project: what is actually answering, restart the
  // ones that should be running and died (backing off), forget dead pids.
  async function refresh() {
    await Promise.all([...projects.values()].map(async (project) => {
      const server = await probe(project.port);
      const alive = pidAlive(project.pid);
      if (server) {
        if (project.state !== "running") note(project, "gateway", `Serving ${server.projectName || project.name} on port ${project.port} (Rojo ${server.serverVersion || "?"})`);
        project.state = "running";
        project.detail = alive || !project.pid ? null : "Answering, but not started by the gateway";
        project.server = { projectName: server.projectName, serverVersion: server.serverVersion, protocolVersion: server.protocolVersion, expectedPlaceIds: server.expectedPlaceIds || null };
        project.failures = 0;
        if (!alive && !project.pid) project.external = true;
        return;
      }
      project.server = null;
      project.external = false;
      if (alive) {
        const waited = Date.now() - (project.startedAt || Date.now());
        if (waited < settings.startTimeoutMs) {
          project.state = "starting";
          project.detail = lastOutput(project) || "Starting Rojo...";
          return;
        }
        project.state = "error";
        project.detail = `Rojo is running (pid ${project.pid}) but not answering on port ${project.port}: ${lastOutput(project) || "no output"}`;
        return;
      }
      if (project.pid) {
        // It exited.
        const why = lastOutput(project);
        project.pid = null;
        project.startedAt = null;
        save();
        if (project.desiredRunning) {
          project.failures += 1;
          const delay = Math.min(1_000 * 2 ** (project.failures - 1), 30_000);
          project.retryAt = Date.now() + delay;
          project.state = "error";
          project.detail = `Rojo exited${why ? `: ${why}` : ""}. Retrying in ${Math.round(delay / 1000)}s.`;
          note(project, "gateway", project.detail);
        } else {
          project.state = "stopped";
          project.detail = null;
        }
        return;
      }
      if (project.desiredRunning && Date.now() >= project.retryAt && !stopped) launch(project);
      else if (!project.desiredRunning) { project.state = "stopped"; project.detail = null; }
    }));
  }

  // Every project where it should be: running, or stopped on purpose.
  function settled() {
    return [...projects.values()].every((p) => p.state === "running" || (p.state === "stopped" && !p.desiredRunning));
  }

  // Checks every pollMs while a server is starting, failing or being retried,
  // and every idlePollMs (default 5 x pollMs) once all are settled. Only one
  // check is ever pending: each schedule replaces the last.
  function schedule(delay) {
    if (stopped) return;
    clearTimeout(timer);
    const idleMs = Number(settings.idlePollMs) || settings.pollMs * 5;
    timer = setTimeout(async () => {
      try { await refresh(); } catch (e) { log({ type: "rojo", level: "error", message: `refresh failed: ${e.message}` }); }
      schedule();
    }, delay ?? (settled() ? idleMs : settings.pollMs));
    timer.unref?.();
  }

  function publicProject(p) {
    return {
      id: p.id,
      name: p.name,
      label: `${path.basename(p.folderPath)}/${p.name}`,
      folderPath: p.folderPath,
      projectPath: p.projectPath,
      host: "localhost",
      port: p.port,
      state: p.state,
      detail: p.detail,
      pid: p.pid,
      desiredRunning: p.desiredRunning,
      placeIds: projectPlaceIds(p.projectPath) ?? p.server?.expectedPlaceIds ?? null,
      ...(p.server ? { server: p.server } : {}),
    };
  }

  const normalize = (text) => String(text).toLowerCase().replace(/\s*[/\\]\s*/g, "/").trim();

  // An id, name, folder/name label or project file path that matches exactly
  // one project (the same rules the plugin uses).
  function find(query) {
    if (query == null || String(query).trim() === "") return { error: "Name the project: its id, name, folder/name label or project file path (see rojo_projects)." };
    const byId = projects.get(String(query));
    if (byId) return { project: byId };
    const wanted = normalize(query);
    let matches = [...projects.values()].filter((p) => normalize(p.name) === wanted || normalize(publicProject(p).label) === wanted || normalize(p.projectPath) === wanted);
    // Else the project file's own name: 'game' for game.project.json.
    if (!matches.length) {
      const stem = (p) => normalize(path.basename(p.projectPath).replace(/\.project\.jsonc?$/i, ""));
      matches = [...projects.values()].filter((p) => stem(p) === wanted || `${normalize(path.basename(path.dirname(p.projectPath)))}/${stem(p)}` === wanted);
      // Else a looser spelling (case, spaces, hyphens and punctuation ignored:
      // 'Hollow-Game' for 'Hollow Game'), then the project's folder alone. Agents
      // guess repo-folder spellings; 50 test copies failed on this in one day.
      const loose = (text) => String(text).toLowerCase().replace(/[^a-z0-9/]+/g, "");
      const want = loose(wanted);
      if (!matches.length && want) {
        matches = [...projects.values()].filter((p) => [p.name, publicProject(p).label, stem(p)].some((t) => loose(t) === want));
        if (!matches.length) matches = [...projects.values()].filter((p) => loose(path.basename(p.folderPath)) === want);
      }
    }
    if (matches.length === 1) return { project: matches[0] };
    const list = (matches.length ? matches : [...projects.values()]).map((p) => publicProject(p).label).join(", ") || "none";
    return matches.length
      ? { error: `'${query}' matches more than one project (${list}). Use the folder/name label or the id.` }
      : { error: `No Rojo project matches '${query}'. Projects: ${list}` };
  }

  function add(rawPath, { start = false } = {}) {
    const projectPath = path.resolve(String(rawPath || ""));
    if (!PROJECT_FILE.test(projectPath)) return { error: "Choose a .project.json or .project.jsonc file." };
    if (!fs.existsSync(projectPath)) return { error: `There is no project file at ${projectPath}.` };
    try { readJson(projectPath); } catch (e) { return { error: `The project file is not valid JSON: ${e.message}` }; }
    const existing = [...projects.values()].find((p) => p.projectPath.toLowerCase() === projectPath.toLowerCase());
    if (existing) {
      if (start) setRunning(existing, true);
      return { project: publicProject(existing), existing: true };
    }
    const id = stableId(projectPath);
    const project = {
      id, name: projectName(projectPath), projectPath, folderPath: path.dirname(projectPath), port: nextPort(),
      desiredRunning: false, pid: null, state: "stopped", detail: null, server: null, startedAt: null, failures: 0, retryAt: 0,
      logPath: path.join(logsDir, `${id}.log`),
    };
    projects.set(id, project);
    note(project, "gateway", `Added ${projectPath} on port ${project.port}`);
    if (start) setRunning(project, true);
    save();
    log({ type: "rojo", message: `added project ${project.name} (${projectPath}) on port ${project.port}` });
    return { project: publicProject(project) };
  }

  function setRunning(project, running) {
    project.desiredRunning = running;
    project.failures = 0;
    project.retryAt = 0;
    if (running) launch(project);
    save();
    if (running && started) schedule(settings.pollMs);
  }

  async function stop(project, { keepDesired = false } = {}) {
    if (!keepDesired) project.desiredRunning = false;
    const pid = project.pid;
    if (pid) note(project, "gateway", "Stopping Rojo");
    project.pid = null;
    project.startedAt = null;
    if (await isRojo(pid)) await killTree(pid);
    project.state = "stopped";
    project.detail = null;
    project.server = null;
    save();
  }

  async function restart(project) {
    await stop(project, { keepDesired: true });
    setRunning(project, true);
  }

  async function remove(project) {
    await stop(project);
    projects.delete(project.id);
    save();
    log({ type: "rojo", message: `removed project ${project.name} (${project.projectPath})` });
  }

  // Wait until a project answers (or fails), for tools that need it serving.
  async function waitRunning(project, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await refresh();
      if (project.state === "running") return true;
      if (project.state === "error" && !project.pid) return false;
      await new Promise((r) => setTimeout(r, 500));
    }
    return project.state === "running";
  }

  function installPlugin(pluginsDir) {
    if (!pluginFile || !fs.existsSync(pluginFile)) return { error: "The gateway has no bundled Rojo Multiplex plugin to install." };
    fs.mkdirSync(pluginsDir, { recursive: true });
    const destination = path.join(pluginsDir, "RojoMultiplex.rbxm");
    fs.copyFileSync(pluginFile, destination);
    return { installed: destination };
  }

  // The HTTP API. Mounted on the manager port for the Studio plugin and
  // under /api/rojo on the dashboard.
  const router = express.Router();
  router.use((req, res, next) => { res.set("Access-Control-Allow-Origin", "*").set("Cache-Control", "no-store"); next(); });
  router.options(/.*/, (req, res) => res.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS").set("Access-Control-Allow-Headers", "content-type").sendStatus(204));
  router.get("/projects", (req, res) => res.json({ version: 1, projects: list() }));
  router.get("/status", (req, res) => res.json({ ok: true, projects: list() }));
  router.post("/projects", express.json(), (req, res) => {
    const outcome = add(req.body?.projectPath, { start: req.body?.start === true });
    if (outcome.error) return res.status(400).json(outcome);
    res.status(outcome.existing ? 200 : 201).json(outcome);
  });
  router.post("/plugin/install", (req, res) => {
    const pluginsDir = path.join(process.env.LOCALAPPDATA || "", "Roblox", "Plugins");
    const outcome = installPlugin(pluginsDir);
    res.status(outcome.error ? 500 : 200).json(outcome);
  });
  router.all("/projects/:id/:action?", async (req, res) => {
    const project = projects.get(req.params.id);
    if (!project) return res.status(404).json({ error: "Unknown project." });
    const action = req.params.action;
    try {
      if (req.method === "GET" && action === "logs") return res.json({ project: publicProject(project), lines: logLines(project), logPath: project.logPath });
      if (req.method === "DELETE" && action === "logs") { fs.writeFileSync(project.logPath, ""); return res.json({ ok: true, lines: [] }); }
      if (req.method === "POST" && action === "start") { setRunning(project, true); return res.json({ project: publicProject(project) }); }
      if (req.method === "POST" && action === "stop") { await stop(project); return res.json({ project: publicProject(project) }); }
      if (req.method === "POST" && action === "restart") { await restart(project); return res.json({ project: publicProject(project) }); }
      if (req.method === "DELETE" && !action) { await remove(project); return res.json({ removed: project.id }); }
      res.status(404).json({ error: "Not found" });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  function list() {
    return [...projects.values()].map(publicProject).sort((a, b) => a.folderPath.localeCompare(b.folderPath) || a.name.localeCompare(b.name));
  }

  function summary() {
    const all = list();
    return { running: all.filter((p) => p.state === "running").length, configured: all.length, rojo: rojoCommand, managerPort: settings.managerPort };
  }

  async function start() {
    load();
    // Adopt only servers that are still Rojo; forget pids reused since.
    await Promise.all([...projects.values()].map(async (project) => {
      if (project.pid && !(await isRojo(project.pid))) { project.pid = null; project.startedAt = null; }
      else if (project.pid) note(project, "gateway", `Adopted the running server (pid ${project.pid})`);
    }));
    save();
    await refresh();
    started = true;
    schedule();
  }

  // quit: stop every server. A restart leaves them running for the next
  // process to adopt.
  async function shutdown({ quit = false } = {}) {
    stopped = true;
    clearTimeout(timer);
    if (quit) await Promise.all([...projects.values()].map((p) => stop(p, { keepDesired: true })));
  }

  return { router, start, shutdown, refresh, list, find, add, setRunning, stop, restart, remove, waitRunning, publicProject, logLines, installPlugin, summary, settings, configPath };
}
