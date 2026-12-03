// Test copies: one private copy of the game per agent, so several agents can
// playtest the same game at once. Studio cannot edit a place while it
// playtests it, and the user's own Studio (like any shared one) runs one
// playtest at a time; a test copy is a Studio window of its own.
//
// The user works in the main place (Team Create on the hub) and the repo; a
// test copy is those two at one moment:
//   1. snapshot  the place's latest saved version, downloaded from Roblox
//                (Open Cloud asset delivery, or the account's cookie), or a
//                .rbxl on the hub;
//   2. build     `rojo build` of the Rojo project as it is on disk;
//   3. merge     the build laid over the snapshot the way a live sync would
//                (lib/place-merge.luau, run with Lune);
//   4. deliver   the .rbxl copied to the machine that tests it (place hosts'
//                writePlace) and opened there with open_place.
// The result is a local file, so its Studio is a sandbox: nothing it does
// reaches the real place. The agent closes it with close_studio
// (lib/studio-closer.js) when it is done, which ends its Studio through
// closeCopy here and deletes the file. A machine's "maxTestCopies" caps how
// many are open there at once.
import { execFile } from "node:child_process";
import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { fetchFailure } from "./fetch-failure.js";
import { isTestCopyFile } from "./place-hosts.js";

export const DEFAULT_TEST_COPY_CONFIG = {
  // Built copies kept on the hub.
  keep: 10,
  reuseSnapshotSeconds: 60,
  // A copy no tool has touched for this long is closed for its agent (0: never).
  idleCloseMinutes: 10,
  // A copy's Studio that is not listed in MCP (it never connected, or lost
  // its connection) is closed once it has been seen unlisted for this long
  // and has been running for orphanMinAgeMinutes, so a window still starting
  // up is never taken. Only on machines whose Studio list just came back.
  strayCloseMinutes: 2,
  orphanMinAgeMinutes: 4,
  // A listed copy quarantined as unresponsive this long, with no playtest
  // held and no call running in it, is closed (0: never).
  unresponsiveCloseMinutes: 5,
  buildTimeoutMs: 5 * 60_000,
  downloadTimeoutMs: 5 * 60_000,
};

const OPEN_CLOUD_DELIVERY = (placeId) => `https://apis.roblox.com/asset-delivery-api/v1/assetId/${placeId}`;
const COOKIE_DELIVERY = (placeId) => `https://assetdelivery.roblox.com/v2/assetId/${placeId}`;
const MERGE_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "place-merge.luau");
const PLACE_FILE = /\.rbxlx?$/i;

// Lune runs the merge. RAG_LUNE overrides; otherwise a Rokit or Aftman shim,
// then whatever is on PATH.
export function findLune(env = process.env) {
  if (env.RAG_LUNE) return env.RAG_LUNE;
  const exe = process.platform === "win32" ? "lune.exe" : "lune";
  const candidates = [path.join(homedir(), ".rokit", "bin", exe), path.join(homedir(), ".aftman", "bin", exe)];
  return candidates.find((file) => fs.existsSync(file)) || "lune";
}

// .project.jsonc allows comments; strings keep theirs.
export function parseProjectJson(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\"") {
      const start = i;
      for (i++; i < text.length && text[i] !== "\""; i++) if (text[i] === "\\") i++;
      out += text.slice(start, i + 1);
    } else if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (ch === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2);
      if (i < 0) break;
      i++;
    } else out += ch;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

// The project tree reduced to what the merge reads (see place-merge.luau).
export function mergeTree(node) {
  const out = { path: node.$path != null, properties: Object.keys(node.$properties || {}), children: {} };
  if (node.$attributes && !out.properties.includes("Attributes")) out.properties.push("Attributes");
  if (typeof node.$ignoreUnknownInstances === "boolean") out.ignoreUnknown = node.$ignoreUnknownInstances;
  for (const [name, child] of Object.entries(node)) {
    if (!name.startsWith("$") && child && typeof child === "object" && !Array.isArray(child)) out.children[name] = mergeTree(child);
  }
  return out;
}

// Asset delivery answers where the file is: { location } from Open Cloud,
// { locations: [{ location }] } from the cookie endpoint.
export const deliveryLocation = (json) => json?.location || json?.locations?.find((entry) => entry?.location)?.location || null;

// A machine's "maxTestCopies": a positive whole number, or null for no limit.
export function testCopyLimit(value) {
  const n = Number(value);
  return value != null && value !== "" && Number.isInteger(n) && n > 0 ? n : null;
}

const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "place";
const stamp = (date = new Date()) => date.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);

function run(command, args, { cwd, timeoutMs }) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, windowsHide: true, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (!error) return resolve(String(stdout));
      const detail = `${stderr || ""}\n${stdout || ""}`.trim().split(/\r?\n/).slice(-6).join(" | ");
      reject(new Error(error.code === "ENOENT" ? `'${command}' was not found` : detail || error.message));
    });
  });
}

export function createTestCopies({
  dataRoot,
  rojo,
  rojoCommand,
  luneCommand = findLune(),
  credentials, // () => { apiKey, cookie }
  hubMachine, // () => the hub's machine name
  playtestMachine = hubMachine, // () => where a copy opens when no machine is asked for
  isConnected = () => true, // (machine) => whether its Studio MCP is up
  hostFor, // (machine) => { host, label } | { problem }
  limitFor = () => null, // (machine) => how many may be open there, or null
  launcher, // open_place
  // (machine) => why a copy cannot open there now (Studio signed out), or null.
  signInProblem = async () => null,
  log = () => {},
  config = {},
  fetchImpl = fetch,
}) {
  const settings = { ...DEFAULT_TEST_COPY_CONFIG, ...config };
  const root = path.join(dataRoot, "places");
  const snapshotDir = path.join(root, "snapshots");
  const copyDir = path.join(root, "copies");
  const workDir = path.join(root, "work");
  // One download per place at a time; copies started together share it.
  const downloads = new Map();
  const naming = new Set(); // copy file names handed out in the last minute

  const reply = (value, isError = !value.ok) => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError });

  async function fetchBytes(url, headers) {
    let response;
    try { response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(settings.downloadTimeoutMs) }); }
    catch (error) { throw fetchFailure(error, url, "GET"); }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      let detail = text.slice(0, 200);
      try { const json = JSON.parse(text); detail = json.errors?.[0]?.message || json.message || detail; } catch {}
      throw new Error(`HTTP ${response.status}: ${detail}`);
    }
    return Buffer.from(await response.arrayBuffer());
  }

  // The place's latest saved version. A Team Create place saves itself every
  // few minutes, so this is close to what its editors see.
  async function download(placeId) {
    const { apiKey, cookie } = credentials();
    const routes = [];
    if (apiKey) routes.push({ via: "Open Cloud key", url: OPEN_CLOUD_DELIVERY(placeId), headers: { "x-api-key": apiKey } });
    if (cookie) routes.push({ via: "cookie", url: COOKIE_DELIVERY(placeId), headers: { Cookie: `.ROBLOSECURITY=${cookie}`, "User-Agent": "Mozilla/5.0" } });
    const failures = [];
    for (const route of routes) {
      try {
        const location = deliveryLocation(JSON.parse((await fetchBytes(route.url, { ...route.headers, Accept: "application/json" })).toString("utf8")));
        if (!location) throw new Error("Roblox gave no download location");
        const bytes = await fetchBytes(location, {});
        if (bytes.length < 16) throw new Error(`the download has only ${bytes.length} bytes`);
        return { bytes, via: route.via };
      } catch (e) {
        failures.push(`${route.via}: ${e.message}`);
      }
    }
    const tried = failures.length ? ` (${failures.join("; ")})` : " (the active account has neither an Open Cloud key nor a cookie)";
    throw new Error(`Could not download place ${placeId}${tried}. Downloading a place needs an Open Cloud key with the Legacy Assets 'manage' permission (legacy-asset:manage), marked for 'Place downloads' on the gateway's Settings > Accounts tab, or a .ROBLOSECURITY cookie on the active account. Or pass place_file: a .rbxl saved on the hub PC.`);
  }

  async function snapshot(placeId, reuseSeconds) {
    const file = path.join(snapshotDir, `${placeId}.rbxl`);
    const fresh = () => {
      try { return (Date.now() - fs.statSync(file).mtimeMs) / 1000 <= reuseSeconds; } catch { return false; }
    };
    if (fresh()) return { file, reused: true };
    let pending = downloads.get(placeId);
    if (!pending) {
      pending = (async () => {
        const { bytes, via } = await download(placeId);
        fs.mkdirSync(snapshotDir, { recursive: true });
        fs.writeFileSync(`${file}.tmp`, bytes);
        fs.renameSync(`${file}.tmp`, file);
        log({ type: "test-copy", message: `downloaded place ${placeId} (${bytes.length} bytes, ${via})` });
        return { file, reused: false, via };
      })().finally(() => downloads.delete(placeId));
      downloads.set(placeId, pending);
    }
    return pending;
  }

  async function gitState(folder) {
    const git = (...args) => run("git", ["-C", folder, ...args], { timeoutMs: 15_000 }).then((out) => out.trim());
    try {
      const [commit, branch, status] = await Promise.all([git("rev-parse", "--short", "HEAD"), git("rev-parse", "--abbrev-ref", "HEAD"), git("status", "--porcelain")]);
      return { commit, branch, uncommittedFiles: status ? status.split(/\r?\n/).length : 0 };
    } catch {
      return null;
    }
  }

  function prune() {
    let files;
    try { files = fs.readdirSync(copyDir).filter((name) => PLACE_FILE.test(name)); } catch { return; }
    const mtime = (name) => { try { return fs.statSync(path.join(copyDir, name)).mtimeMs; } catch { return 0; } };
    const stale = files.map((name) => ({ name, mtime: mtime(name) }))
      .sort((a, b) => b.mtime - a.mtime).slice(settings.keep);
    for (const { name } of stale) fs.rm(path.join(copyDir, name), { force: true }, () => {});
  }

  // Snapshot + build + merge into one .rbxl on the hub.
  async function build(project, { placeId, placeFile, reuseSeconds }) {
    const source = placeFile
      ? { file: placeFile, reused: true, via: "file" }
      : await snapshot(placeId, reuseSeconds);
    // Agents opening copies in the same second must not share a file: the
    // second build would overwrite the first and both would connect to one
    // window. A number before the stamp keeps isTestCopyFile matching.
    const base = slug(project.name);
    const when = stamp();
    let name = `${base}-${when}.rbxl`;
    for (let n = 2; naming.has(name) || fs.existsSync(path.join(copyDir, name)); n++) name = `${base}-${n}-${when}.rbxl`;
    naming.add(name);
    setTimeout(() => naming.delete(name), 60_000).unref?.();
    fs.mkdirSync(workDir, { recursive: true });
    const work = fs.mkdtempSync(path.join(workDir, "b-"));
    try {
      const built = path.join(work, "build.rbxl");
      const tree = path.join(work, "tree.json");
      const script = path.join(work, "place-merge.luau");
      // Lune cannot read inside the app's asar archive; a copy can be.
      fs.writeFileSync(script, fs.readFileSync(MERGE_SCRIPT));
      fs.writeFileSync(tree, JSON.stringify(mergeTree(parseProjectJson(fs.readFileSync(project.projectPath, "utf8")).tree || {})));
      try { await run(rojoCommand, ["build", project.projectPath, "--output", built], { cwd: path.dirname(project.projectPath), timeoutMs: settings.buildTimeoutMs }); }
      catch (e) { throw new Error(`rojo build failed: ${e.message}`); }
      fs.mkdirSync(copyDir, { recursive: true });
      const out = path.join(copyDir, name);
      let stdout;
      try { stdout = await run(luneCommand, ["run", script, source.file, built, tree, out], { cwd: work, timeoutMs: settings.buildTimeoutMs }); }
      catch (e) { throw new Error(`merging with Lune (${luneCommand}) failed: ${e.message}${/not found/.test(e.message) ? ". Install Lune on the hub PC (rokit add lune-org/lune) or set RAG_LUNE." : ""}`); }
      let merge = null;
      try { merge = JSON.parse(stdout.trim().split(/\r?\n/).at(-1)); } catch {}
      prune();
      return { file: out, name, source, merge };
    } finally {
      try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 }); } catch {}
    }
  }

  function projectPlaceId(project) {
    try {
      const ids = parseProjectJson(fs.readFileSync(project.projectPath, "utf8")).servePlaceIds;
      return Array.isArray(ids) && ids.length === 1 && Number.isSafeInteger(Number(ids[0])) ? Number(ids[0]) : null;
    } catch {
      return null;
    }
  }

  async function toolOpen(args) {
    const hub = hubMachine();
    if (!hub) return reply({ ok: false, error: "There is no hub machine: the gateway has no local backend to build on." });
    const found = rojo.find(args.project);
    if (found.error) return reply({ ok: false, error: found.error });
    const project = found.project;
    // Why machine can't take a copy now, or null.
    const unavailable = async (name, reach) => {
      if (reach.problem) return reach.problem;
      const limit = limitFor(name);
      if (args.open === false || !limit) return null;
      let open;
      try { open = (await reach.host.listStudioProcesses()).filter((proc) => isTestCopyFile(proc.file)); }
      catch (e) { return `Could not check the Studios open on '${name}': ${e.message}`; }
      return open.length >= limit ? `'${name}' already has ${open.length} test copies open, its limit. Close yours if you are done with it (close_studio), wait for another agent to close theirs, or use another machine.` : null;
    };
    // No machine asked for: the playtest machine. The hub is for edits, so
    // with a playtest machine set it never takes a copy, even while that
    // machine is down; the agent waits or reports the test as untested.
    const asked = String(args.machine ?? "").trim();
    const tester = playtestMachine() || hub;
    const machine = asked || tester;
    if (tester !== hub && args.open !== false) {
      if (machine === hub) return reply({ ok: false, error: `Playtests go to '${tester}', never the hub ('${hub}'). Leave out machine (or pass '${tester}'). If something can only be tested on the hub, list it as untested and tell the user.` });
      // Only the playtest machine takes copies: the other machines are people's own PCs.
      if (machine !== tester) return reply({ ok: false, error: `Playtests go to '${tester}' only, never '${machine}'. Leave out machine (or pass '${tester}').` });
      if (machine === tester && !isConnected(tester)) return reply({ ok: false, error: `The playtest machine '${tester}' is not connected right now. Wait a minute and try again; if it stays down, tell the user. Do not playtest on the hub ('${hub}').` });
    }
    const reach = hostFor(machine);
    const problem = await unavailable(machine, reach);
    if (problem) return reply({ ok: false, error: problem });
    // A signed-out Studio opens on its login dialog and never connects: no
    // copy is built or sent until the user signs in.
    if (args.open !== false) {
      const signedOut = await signInProblem(machine).catch(() => null);
      if (signedOut) return reply({ ok: false, signed_out: true, error: `${signedOut}. No copy was opened: Studio there would open on its login dialog and never connect. Tell the user to open Roblox Studio on ${reach.label || machine} and sign in; do not retry until they have.` });
    }

    let placeFile = null;
    let placeId = null;
    if (args.place_file != null && String(args.place_file).trim()) {
      placeFile = path.resolve(String(args.place_file).trim());
      if (!PLACE_FILE.test(placeFile)) return reply({ ok: false, error: "place_file must be a .rbxl or .rbxlx file on the hub PC." });
      if (!fs.existsSync(placeFile)) return reply({ ok: false, error: `There is no file at '${placeFile}' on the hub PC.` });
    } else {
      placeId = args.place_id != null ? Number(args.place_id) : projectPlaceId(project);
      if (!Number.isSafeInteger(placeId) || placeId <= 0) {
        return reply({ ok: false, error: `Which place? ${project.name} has no single servePlaceIds entry to take it from; pass place_id (the published place) or place_file (a .rbxl on the hub PC).` });
      }
    }
    const reuseSeconds = Number.isFinite(Number(args.reuse_snapshot_seconds)) ? Math.max(0, Number(args.reuse_snapshot_seconds)) : settings.reuseSnapshotSeconds;

    const started = Date.now();
    let copy;
    try { copy = await build(project, { placeId, placeFile, reuseSeconds }); }
    catch (e) { return reply({ ok: false, stage: "build", error: e.message, project: project.name }); }
    const git = await gitState(path.dirname(project.projectPath));

    let file = copy.file;
    if (machine !== hub) {
      try { file = (await reach.host.writePlace(copy.name, fs.readFileSync(copy.file))).path; }
      catch (e) { return reply({ ok: false, stage: "deliver", error: `Built ${copy.name} but could not copy it to '${machine}': ${e.message}`, hub_file: copy.file }); }
    }
    const bytes = fs.statSync(copy.file).size;
    log({ type: "test-copy", backend: machine, message: `${project.name}${git ? ` at ${git.commit}` : ""} on ${placeFile ? path.basename(placeFile) : `place ${placeId}`} -> ${machine}:${file}` });

    const value = {
      ok: true,
      machine,
      file,
      bytes,
      project: { id: project.id, name: project.name },
      snapshot: placeFile ? { file: placeFile } : { place_id: placeId, downloaded: !copy.source.reused, ...(copy.source.via ? { via: copy.source.via } : {}) },
      ...(git ? { repo: git } : {}),
      ...(copy.merge ? { merge: copy.merge } : {}),
      seconds: Math.round((Date.now() - started) / 100) / 10,
    };
    if (args.open !== false) {
      const opened = await launcher.handleTool("open_place", { machine, file, ...(args.wait_seconds != null ? { wait_seconds: args.wait_seconds } : {}) });
      value.opened = opened.structuredContent;
      if (opened.isError) value.ok = false;
      if (value.opened?.target_studio_id) lastUsed.set(value.opened.target_studio_id, Date.now());
    }
    value.next = value.opened?.target_studio_id
      ? `This Studio is yours: playtest in ${value.opened.target_studio_id} (wait_for_playtest with that target_studio_id, then start_stop_play), and call close_studio with it as soon as you are done. It is a local file (PlaceId 0), so DataStores, teleports and uploads do not work there.`
      : args.open === false
        ? `Open it with open_place { machine: '${machine}', file } when you want it.`
        : "The window is not connected yet; follow opened.status (call open_place with the same machine and file to keep waiting).";
    return reply(value);
  }

  const TOOLS = [{
    name: "open_test_copy",
    description: "Open your own Studio copy of the game to playtest in: the place's latest saved version with the Rojo project's files on disk merged over it, opened on machine via open_place. Playtest it as usual with opened.target_studio_id. To test changed code, close the copy and open a new one. It is a local file (PlaceId 0): edits reach neither the place nor the repo, and DataStores, teleports and asset uploads fail. Close it with close_studio as soon as you are done; machines may cap open copies.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Rojo project id, name or folder/name label, from rojo_projects." },
        machine: { type: "string", description: "Machine to playtest on. Default: the playtest machine (the user's choice, see the server instructions). The hub is refused while a playtest machine is set. Leave it out." },
        place_id: { type: "integer", minimum: 1, description: "Published place to snapshot. Default: the project's servePlaceIds, if it names one." },
        place_file: { type: "string", description: "Instead of downloading: absolute .rbxl/.rbxlx path on the hub PC." },
        reuse_snapshot_seconds: { type: "number", description: `Reuse a download of the same place this recent. Default ${settings.reuseSnapshotSeconds}; 0 always downloads.` },
        open: { type: "boolean", description: "Open it in Studio. Default true." },
        wait_seconds: { type: "number", description: "Seconds to wait for the window to connect, as open_place." },
      },
      required: ["project"],
      additionalProperties: false,
    },
  }];
  const toolNames = new Set(TOOLS.map((tool) => tool.name));

  // The test copy a listed Studio has open: { machine, file, pid } or null.
  function testCopyOf(targetStudioId) {
    const opened = launcher.openedAs(String(targetStudioId || ""));
    return opened?.place?.file && (opened.testCopy || isTestCopyFile(opened.place.file)) ? { machine: opened.machine, file: opened.place.file, pid: opened.pid } : null;
  }

  const sameFile = (a, b) => Boolean(a) && String(a).replace(/\\/g, "/").toLowerCase() === String(b).replace(/\\/g, "/").toLowerCase();

  // Ends a test copy's Studio and deletes its file. close_studio calls this
  // for test copies; so does the sweep for copies left unused.
  async function closeCopy(targetStudioId, why = "") {
    const id = String(targetStudioId || "").trim();
    const copy = testCopyOf(id);
    if (!copy) return reply({ ok: false, error: `'${id}' is not a test copy the gateway opened.` });
    const reach = hostFor(copy.machine);
    if (reach.problem) return reply({ ok: false, error: reach.problem });
    let procs;
    try { procs = await reach.host.listStudioProcesses(); }
    catch (e) { return reply({ ok: false, error: `Could not list the Studios on '${copy.machine}': ${e.message}` }); }
    // Only a process that has this copy open: a recorded pid can have been reused.
    const proc = procs.find((p) => p.pid === copy.pid && sameFile(p.file, copy.file)) || procs.find((p) => sameFile(p.file, copy.file));
    if (!proc) {
      launcher.markClosed?.(id, "test copy found already closed");
      return reply({ ok: true, target_studio_id: id, closed: false, message: "That test copy's window is already closed." });
    }
    try { await reach.host.stopStudio(proc.pid, { file: copy.file }); }
    catch (e) { return reply({ ok: false, error: `Could not close the test copy's Studio (pid ${proc.pid}) on '${copy.machine}': ${e.message}` }); }
    lastUsed.delete(id);
    launcher.markClosed?.(id, `test copy closed${why ? `: ${why}` : ""}`);
    log({ type: "test-copy", backend: copy.machine, targetStudioId: id, message: `closed ${copy.file.split(/[\\/]/).pop()} (pid ${proc.pid})${why ? `: ${why}` : ""}` });
    return reply({ ok: true, target_studio_id: id, closed: true, pid: proc.pid });
  }

  // When a tool last ran on each open copy; a copy is first seen as just used.
  const lastUsed = new Map();
  // Test copy processes no listed Studio accounts for, by machine:pid: when first seen.
  const strays = new Map();
  function touch(targetStudioId, now = Date.now()) {
    if (testCopyOf(targetStudioId)) lastUsed.set(targetStudioId, now);
  }

  // Closes copies left behind: listed copies no tool has touched for
  // idleCloseMinutes (an agent that stopped or forgot close_studio), listed
  // copies unresponsive for unresponsiveCloseMinutes, and, with machines,
  // copy processes no listed Studio accounts for (strayCloseMinutes).
  // Only ever test copies (a file in a machine's places folder), never the
  // user's own windows, and never one with a playtest held or a call running.
  // studios: listStudioIds(). listedMachines: the machines whose list came
  // back (strays are judged only there; omitted: every machine in machines).
  // unresponsive: health summary entries. isActive(target_studio_id): a
  // playtest is held or a call is running there.
  async function closeIdle(studios, { machines = [], now = Date.now(), listedMachines = null, unresponsive = [], isActive = () => false } = {}) {
    const idleMs = Number(settings.idleCloseMinutes) * 60_000;
    const strayMs = Number(settings.strayCloseMinutes) * 60_000;
    const orphanAgeMs = Number(settings.orphanMinAgeMinutes) * 60_000;
    const stuckMs = Number(settings.unresponsiveCloseMinutes) * 60_000;
    const closed = [];
    const listed = new Set();
    const listedFiles = [];
    for (const studio of studios || []) {
      const id = studio.target_studio_id;
      const copy = testCopyOf(id);
      if (!copy) continue;
      listed.add(id);
      listedFiles.push(copy.file);
    }

    // Unresponsive: its agent cannot use it, and it holds memory.
    if (stuckMs > 0) {
      for (const entry of unresponsive || []) {
        const id = entry.targetStudioId;
        const since = Date.parse(entry.since || "");
        if (!entry.quarantined || !Number.isFinite(since) || now - since < stuckMs || !testCopyOf(id) || isActive(id)) continue;
        const result = (await closeCopy(id, `unresponsive for ${Math.round((now - since) / 60_000)} min`)).structuredContent;
        lastUsed.delete(id);
        closed.push(result);
      }
    }

    for (const id of listed) {
      if (!(idleMs > 0) || closed.some((c) => c.target_studio_id === id)) continue;
      if (!lastUsed.has(id)) { lastUsed.set(id, now); continue; }
      const idle = now - lastUsed.get(id);
      if (idle < idleMs || isActive(id)) continue;
      const result = (await closeCopy(id, `unused for ${Math.round(idle / 60_000)} min`)).structuredContent;
      lastUsed.delete(id);
      closed.push(result);
    }
    for (const id of lastUsed.keys()) if (!listed.has(id)) lastUsed.delete(id);

    for (const machine of machines) {
      if (!(strayMs > 0)) break;
      // A list that failed would make every copy there look orphaned.
      if (listedMachines && !listedMachines.has(machine)) continue;
      const reach = hostFor(machine);
      if (reach.problem) continue;
      let procs;
      try { procs = await reach.host.listStudioProcesses(); } catch { continue; }
      const seen = new Set();
      for (const proc of procs) {
        if (!isTestCopyFile(proc.file) || listedFiles.some((file) => sameFile(file, proc.file))) continue;
        if (launcher.isStarting?.(machine, proc.file)) continue;
        const key = `${machine}:${proc.pid}`;
        seen.add(key);
        if (!strays.has(key)) { strays.set(key, now); continue; }
        if (now - strays.get(key) < strayMs) continue;
        if (proc.age != null && proc.age * 1000 < orphanAgeMs) continue;
        try {
          await reach.host.stopStudio(proc.pid, { file: proc.file });
          log({ type: "test-copy", backend: machine, message: `closed ${String(proc.file).split(/[\\/]/).pop()} (pid ${proc.pid}): open with no Studio connected for ${Math.round((now - strays.get(key)) / 60_000)} min (running ${proc.age != null ? `${Math.round(proc.age / 60)} min` : "an unknown time"})` });
          closed.push({ ok: true, machine, pid: proc.pid, closed: true });
          strays.delete(key);
        } catch (e) {
          log({ type: "test-copy", backend: machine, message: `could not close stray test copy pid ${proc.pid}: ${e.message}` });
        }
      }
      for (const key of strays.keys()) if (key.startsWith(`${machine}:`) && !seen.has(key)) strays.delete(key);
    }
    return closed;
  }

  async function handleTool(name, args = {}) {
    if (name === "open_test_copy") return toolOpen(args);
    throw new Error(`Unknown test copy tool '${name}'.`);
  }

  return { TOOLS, toolNames, handleTool, build, testCopyOf, closeCopy, touch, closeIdle, settings };
}
