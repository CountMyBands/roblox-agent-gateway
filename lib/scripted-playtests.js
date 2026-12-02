// run_playtest: a whole scripted check in one tool call, with no agent turns
// in between. For one game (or "all" of them) it
//   1. opens a test copy (open_test_copy), or reuses a warm one of the same
//      game when the repo's code has not changed since it opened;
//   2. writes the Framework PlayTest harness (Service, Controller, Runner) and
//      the game's own unit modules (PlayTest/Units) and suites
//      (PlayTest/Suites, server and client) from the repo on disk into it, so
//      the tests are always the files on disk, synced or not;
//   3. runs the unit modules in Edit mode (one execute_luau call);
//   4. starts Play, waits for the harness, runs the suites through the
//      harness's "Suites" request (each suite's cases start together inside
//      the game and are awaited once), reads errors from LogService, records
//      one clip if asked, and stops Play;
//   5. keeps the copy warm for the next run, or closes it, and answers JSON.
// Suites can be spread over up to maxCopies copies that run at once; one
// agent's own calls in one message run one after another, so this is how a
// batch runs in parallel. Results can be written as a report (release-check).
//
// The game code under test is the copy's: the saved place (see
// lib/test-copies.js). Only the harness and the tests come from disk.
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_SCRIPTED_CONFIG = {
  maxCopies: 3, // copies run_playtest keeps open at once, across all callers
  warmSeconds: 600, // an idle warm copy is closed after this (0: never keep one)
  openGapMs: 12_000, // between two copy launches on one machine (concurrent launches race)
  bootTimeoutMs: 120_000, // Play start to the harness being ready
  suiteTimeoutMs: 600_000, // one copy's whole suite run
  unitTimeoutMs: 120_000,
  reportDir: path.join(os.homedir(), ".t3", "userdata", "attachments", "release-checks"),
};

const SERVER_DIRS = ["src/Common/Server/Services/Core/PlayTest", "src/Server/Services/Core/PlayTest"];
const CLIENT_DIRS = ["src/Common/Client/Controllers/Core/PlayTest", "src/Client/Controllers/Core/PlayTest"];
const LUA_FILE = /^([A-Za-z0-9_ .-]+)\.luau?$/;
const MAX_ERRORS = 15;

const textOf = (result) => (result?.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const round = (seconds) => Math.round(seconds * 10) / 10;

// A Luau long string that cannot be closed early by the text inside it.
export function luauLongString(text) {
  // The first closing bracket in text + close must be the one we add (a
  // trailing "]" in text would otherwise close "]]" one character early).
  let level = 0;
  while (`${text}]${"=".repeat(level)}]`.indexOf(`]${"=".repeat(level)}]`) !== text.length) level++;
  const eq = "=".repeat(level);
  // A long string drops one newline right after its opening bracket.
  return `[${eq}[\n${text}]${eq}]`;
}

const readIfFile = (file) => { try { return fs.statSync(file).isFile() ? fs.readFileSync(file, "utf8") : null; } catch { return null; } };

function moduleFiles(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.map((file) => ({ file, match: LUA_FILE.exec(file) }))
    .filter(({ match }) => match && !/\.(server|client)$/.test(match[1]))
    .map(({ file, match }) => ({ name: match[1], source: readIfFile(path.join(dir, file)) }))
    .filter((entry) => entry.source != null)
    .sort((a, b) => a.name.localeCompare(b.name));
}

// What a repo holds for scripted tests: the harness files and its own units
// and suites. Runner.lua falls back to the Framework file the game's
// Controller.lua links to, so a game without its own Runner link still runs.
export function discoverTests(repoDir) {
  const serverDir = SERVER_DIRS.map((rel) => path.join(repoDir, rel)).find((dir) => fs.existsSync(dir)) || null;
  const clientDir = CLIENT_DIRS.map((rel) => path.join(repoDir, rel)).find((dir) => fs.existsSync(dir)) || null;
  const harness = {};
  if (serverDir) harness.Service = readIfFile(path.join(serverDir, "Service.lua"));
  if (clientDir) {
    harness.Controller = readIfFile(path.join(clientDir, "Controller.lua"));
    harness.Runner = readIfFile(path.join(clientDir, "Runner.lua"));
    if (!harness.Runner && harness.Controller) {
      try { harness.Runner = readIfFile(path.join(path.dirname(fs.realpathSync(path.join(clientDir, "Controller.lua"))), "Runner.lua")); } catch {}
    }
  }
  return {
    serverDir, clientDir, harness,
    units: serverDir ? moduleFiles(path.join(serverDir, "Units")) : [],
    serverSuites: serverDir ? moduleFiles(path.join(serverDir, "Suites")) : [],
    clientSuites: clientDir ? moduleFiles(path.join(clientDir, "Suites")) : [],
  };
}

export const suiteNames = (tests) => [...new Set([...tests.serverSuites, ...tests.clientSuites].map((s) => s.name))].sort();

// Spread suites over n copies, keeping each copy's share about even.
export function partition(names, n) {
  const groups = Array.from({ length: Math.max(1, Math.min(n, names.length || 1)) }, () => []);
  names.forEach((name, i) => groups[i % groups.length].push(name));
  return groups;
}

// Edit-mode Luau that writes the harness and test modules into the copy.
// Each module is a fresh ModuleScript, so nothing reads a cached require;
// Units/Suites modules not on disk are removed, so the run is the disk's.
export function injectLuau(tests) {
  const entries = [];
  const add = (side, folder, name, source) => entries.push(`{${JSON.stringify(side)},${JSON.stringify(folder)},${JSON.stringify(name)},${luauLongString(source)}}`);
  const { harness } = tests;
  if (harness.Service) add("Server", "", "Service", harness.Service);
  if (harness.Controller) add("Client", "", "Controller", harness.Controller);
  if (harness.Runner) add("Client", "", "Runner", harness.Runner);
  for (const unit of tests.units) add("Server", "Units", unit.name, unit.source);
  for (const suite of tests.serverSuites) add("Server", "Suites", suite.name, suite.source);
  for (const suite of tests.clientSuites) add("Client", "Suites", suite.name, suite.source);
  return `${FIND_FOLDERS}
local entries = {${entries.join(",\n")}}
local roots = findFolders()
if not roots.Server then return "ERROR no PlayTest folder with a Service module (the Framework PlayTest harness) in this place" end
if not roots.Client then return "ERROR no PlayTest folder with a Controller module (the Framework PlayTest harness) in this place" end
for _, side in { "Server", "Client" } do
	for _, folderName in { "Units", "Suites" } do
		local folder = roots[side]:FindFirstChild(folderName)
		if folder then folder:Destroy() end
	end
end
local count = 0
for _, entry in entries do
	local parent = roots[entry[1]]
	if entry[2] ~= "" then
		local folder = parent:FindFirstChild(entry[2])
		if not folder then folder = Instance.new("Folder"); folder.Name = entry[2]; folder.Parent = parent end
		parent = folder
	end
	local old = parent:FindFirstChild(entry[3])
	if old then old:Destroy() end
	local module = Instance.new("ModuleScript")
	module.Name = entry[3]
	module.Source = entry[4]
	module.Parent = parent
	count += 1
end
return "OK " .. count .. " " .. roots.Server:GetFullName() .. " " .. roots.Client:GetFullName()`;
}

const FIND_FOLDERS = `local function findFolders()
	local roots = {}
	for _, item in game:GetDescendants() do
		if item.Name == "PlayTest" and item:IsA("Folder") then
			if (not roots.Server) and item:FindFirstChild("Service") then roots.Server = item end
			if (not roots.Client) and item:FindFirstChild("Controller") then roots.Client = item end
		end
	end
	return roots
end`;

export const unitLuau = (filter) => `${FIND_FOLDERS}
local roots = findFolders()
local Runner = require(roots.Client.Runner)
return Runner:Encode(Runner:RunUnits(roots.Server:FindFirstChild("Units"), ${filter ? JSON.stringify(String(filter)) : "nil"}))`;

const READY_LUAU = `local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Players = game:GetService("Players")
local deadline = os.clock() + 20
while os.clock() < deadline do
	local folder = ReplicatedStorage:FindFirstChild("PlayTest")
	local player = Players:GetPlayers()[1]
	local character = player and player.Character
	if folder and player and player:GetAttribute("PlayTestReady") and character and character.PrimaryPart then return "READY" end
	task.wait(0.25)
end
local player = Players:GetPlayers()[1]
return "WAITING folder=" .. tostring(ReplicatedStorage:FindFirstChild("PlayTest") ~= nil) .. " player=" .. tostring(player ~= nil) .. " ready=" .. tostring(player and player:GetAttribute("PlayTestReady")) .. " character=" .. tostring(player and player.Character ~= nil)`;

export const requestLuau = (id, names) => `local HttpService = game:GetService("HttpService")
local folder = game:GetService("ReplicatedStorage"):FindFirstChild("PlayTest")
if not folder then return "ERROR no ReplicatedStorage.PlayTest" end
folder:SetAttribute("Response", nil)
folder:SetAttribute("Request", HttpService:JSONEncode({ Id = ${JSON.stringify(id)}, Target = "Suites", Names = ${names ? `HttpService:JSONDecode(${luauLongString(JSON.stringify(names))})` : "nil"} }))
return "SENT"`;

export const pollLuau = (id) => `local HttpService = game:GetService("HttpService")
local folder = game:GetService("ReplicatedStorage"):FindFirstChild("PlayTest")
local deadline = os.clock() + 20
while os.clock() < deadline do
	local raw = folder and folder:GetAttribute("Response")
	if raw then
		local ok, response = pcall(HttpService.JSONDecode, HttpService, raw)
		if ok and response.Id == ${JSON.stringify(id)} then return raw end
	end
	task.wait(0.2)
end
return "PENDING"`;

// One datamodel's LogService lines since a Unix time: types "errors",
// "warnings" (errors and warnings) or "all". k is E, W, I (info) or O.
export const logLuau = ({ types = "errors", since = 0, limit = MAX_ERRORS } = {}) => `local HttpService = game:GetService("HttpService")
local KINDS = { [Enum.MessageType.MessageError] = "E", [Enum.MessageType.MessageWarning] = "W", [Enum.MessageType.MessageInfo] = "I", [Enum.MessageType.MessageOutput] = "O" }
local WANTED = ${types === "all" ? `{ E = true, W = true, I = true, O = true }` : types === "warnings" ? `{ E = true, W = true }` : `{ E = true }`}
local out = {}
for _, entry in game:GetService("LogService"):GetLogHistory() do
	local kind = KINDS[entry.messageType] or "O"
	if entry.timestamp >= ${Number(since) || 0} and WANTED[kind] then
		table.insert(out, { t = entry.timestamp, k = kind, m = string.sub(entry.message, 1, 400) })
	end
end
while #out > ${Number(limit) || MAX_ERRORS} do table.remove(out, 1) end
return HttpService:JSONEncode(out)`;

// "PASS Round > reports a known phase (0.01s) Phase=Intermission"
export function caseLine(result) {
  const status = String(result.Status || "?").toUpperCase();
  const metrics = result.Metrics ? " " + Object.entries(result.Metrics).map(([k, v]) => `${k}=${v}`).join(" ") : "";
  const side = result.Side && result.Side !== "Server" && result.Side !== "Edit" ? ` [${result.Side}]` : "";
  const message = result.Message ? `: ${String(result.Message).split("\n")[0]}` : "";
  return `${status} ${result.Suite} > ${result.Case}${side} (${result.Seconds ?? "?"}s)${metrics}${message}`;
}

export function summarize(kind, reports) {
  const cases = reports.flatMap((r) => r?.Cases || []);
  const failed = cases.filter((c) => c.Status !== "pass");
  return {
    passed: cases.length - failed.length,
    failed: failed.length,
    seconds: round(Math.max(0, ...reports.map((r) => Number(r?.Seconds) || 0))),
    ...(failed.length ? { failures: failed.map((c) => ({ line: caseLine(c), ...(c.Message && c.Message.includes("\n") ? { trace: c.Message } : {}) })) } : {}),
    lines: cases.map(caseLine),
  };
}

export function reportMarkdown(results, { when = new Date() } = {}) {
  const lines = [`# Release check, ${when.toISOString().slice(0, 16).replace("T", " ")} UTC`, ""];
  const games = Array.isArray(results) ? results : [results];
  const failing = games.filter((g) => !g.ok);
  lines.push(failing.length ? `**${failing.length} of ${games.length} game(s) failing.**` : `**All ${games.length} game(s) passed.**`, "");
  const order = [...failing, ...games.filter((g) => g.ok)];
  for (const game of order) {
    lines.push(`## ${game.ok ? "PASS" : "FAIL"}: ${game.project?.name || game.project}`);
    if (game.error) lines.push("", `Error: ${game.error}`);
    if (game.untested) lines.push("", `No tests yet: ${game.untested}`);
    for (const [label, part] of [["Unit tests", game.units], ["Suites", game.suites]]) {
      if (!part) continue;
      lines.push("", `${label}: ${part.passed} passed, ${part.failed} failed, ${part.seconds}s`);
      for (const failure of part.failures || []) lines.push(`- ${failure.line}`);
    }
    if (game.errors?.length) { lines.push("", "Console errors during Play:"); for (const e of game.errors) lines.push(`- ${e}`); }
    if (game.seconds != null) lines.push("", `Total ${game.seconds}s${game.timing ? ` (${Object.entries(game.timing).map(([k, v]) => `${k} ${v}s`).join(", ")})` : ""}.`);
    lines.push("");
  }
  return lines.join("\n");
}

function git(cwd, args) {
  return new Promise((resolve) => execFile("git", ["-C", cwd, ...args], { timeout: 15_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => resolve(error ? null : String(stdout))));
}

// The code a copy holds, as the repo shows it: HEAD plus uncommitted changes
// outside the PlayTest test folders (those are written in fresh every run).
export async function codeFingerprint(repoDir) {
  const head = (await git(repoDir, ["rev-parse", "HEAD"]))?.trim() || "no-git";
  const status = (await git(repoDir, ["status", "--porcelain=v1", "-uall"])) || "";
  const changed = status.split(/\r?\n/).filter((line) => line && !/PlayTest[\\/](Units|Suites)[\\/]/.test(line));
  const hash = crypto.createHash("sha1").update(head);
  for (const line of changed) {
    hash.update(line);
    const file = line.slice(3).replace(/^"|"$/g, "").split(" -> ").pop();
    try { hash.update(String(fs.statSync(path.join(repoDir, file)).mtimeMs)); } catch {}
  }
  return { fingerprint: hash.digest("hex").slice(0, 16), commit: head.slice(0, 7), uncommitted: changed.length };
}

export function createScriptedPlaytests({ studio, testCopies, rojo, log = () => {}, config = {} }) {
  const settings = { ...DEFAULT_SCRIPTED_CONFIG, ...config };
  const warm = new Map(); // project id -> [{ target, fingerprint, busy, timer, openedAt }]
  let running = 0; // copies in use or opening
  const slotWaiters = [];
  let lastOpenAt = 0;
  let openChain = Promise.resolve();

  async function takeSlot() {
    while (running >= settings.maxCopies) await new Promise((resolve) => slotWaiters.push(resolve));
    running++;
  }
  function giveSlot() {
    running--;
    slotWaiters.shift()?.();
  }

  const call = async (name, args, options) => {
    const result = await studio.callUnified(name, args, options);
    return { result, text: textOf(result), isError: Boolean(result?.isError) };
  };
  const luau = async (target, code, datamodel, timeoutMs) => {
    const result = await studio.callDirect("execute_luau", { target_studio_id: target, code, datamodel_type: datamodel }, timeoutMs ? { timeoutMs } : {});
    return { text: textOf(result), isError: Boolean(result?.isError) };
  };

  // Copy launches on one machine are spaced out: several within a few
  // seconds can leave one without its MCP connection.
  function openCopy(project) {
    const run = openChain.then(async () => {
      const wait = lastOpenAt + settings.openGapMs - Date.now();
      if (wait > 0) await sleep(wait);
      lastOpenAt = Date.now();
      const reply = await testCopies.handleTool("open_test_copy", { project: project.id, wait_seconds: 150 });
      const value = reply.structuredContent || (() => { try { return JSON.parse(textOf(reply)); } catch { return null; } })();
      const target = value?.opened?.target_studio_id;
      if (!value?.ok || !target || value.opened?.status !== "connected") {
        throw new Error(`could not open a test copy: ${value?.error || value?.opened?.error || value?.opened?.message || textOf(reply).slice(0, 300)}`);
      }
      return { target, copy: value };
    });
    openChain = run.catch(() => {});
    return run;
  }

  async function closeCopy(target) {
    const { text, isError } = await call("close_studio", { target_studio_id: target });
    if (isError) log({ type: "run-playtest", targetStudioId: target, message: `closing the copy failed: ${text.slice(0, 200)}` });
  }

  // A warm copy of this project with the same code, idle and still in Edit mode.
  async function takeWarm(project, fingerprint) {
    const pool = warm.get(project.id) || [];
    for (const entry of pool) {
      if (entry.busy || entry.fingerprint !== fingerprint) continue;
      entry.busy = true;
      clearTimeout(entry.timer);
      const state = await studio.studioState(entry.target).catch(() => null);
      if (state?.mode === "Edit") return entry;
      pool.splice(pool.indexOf(entry), 1);
      closeCopy(entry.target).catch(() => {});
    }
    return null;
  }

  function release(project, entry, keep) {
    const pool = warm.get(project.id) || [];
    if (!keep || !(settings.warmSeconds > 0)) {
      const at = pool.indexOf(entry);
      if (at >= 0) pool.splice(at, 1);
      return closeCopy(entry.target);
    }
    entry.busy = false;
    if (!pool.includes(entry)) pool.push(entry);
    warm.set(project.id, pool);
    // Stale copies of other code go now; this one when it has idled long enough.
    for (const other of [...pool]) {
      if (other !== entry && !other.busy && other.fingerprint !== entry.fingerprint) {
        pool.splice(pool.indexOf(other), 1);
        clearTimeout(other.timer);
        closeCopy(other.target).catch(() => {});
      }
    }
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      if (entry.busy) return;
      const at = pool.indexOf(entry);
      if (at >= 0) pool.splice(at, 1);
      closeCopy(entry.target).catch(() => {});
    }, settings.warmSeconds * 1000);
    entry.timer.unref?.();
    return Promise.resolve();
  }

  // One copy's share: inject, units (when asked), suites (when any), clip.
  async function runInCopy(project, code, tests, { unit, filter, suites, device, orientation, clip, keep }) {
    const timing = {};
    const out = {};
    let mark = Date.now();
    const lap = (key) => { timing[key] = round((Date.now() - mark) / 1000); mark = Date.now(); };
    await takeSlot();
    let entry = null;
    try {
      entry = await takeWarm(project, code.fingerprint);
      if (entry) out.copy = "warm";
      else {
        const opened = await openCopy(project);
        entry = { target: opened.target, fingerprint: code.fingerprint, busy: true, openedAt: Date.now() };
        out.copy = "new";
        if (opened.copy.warning) out.warning = opened.copy.warning;
      }
      out.target_studio_id = entry.target;
      lap("open");

      const injected = await luau(entry.target, injectLuau(tests), "Edit", 60_000);
      if (injected.isError || !/^OK /.test(injected.text)) throw new Error(`writing the tests into the copy failed: ${injected.text.slice(0, 400)}`);
      lap("inject");

      if (unit) {
        const ran = await luau(entry.target, unitLuau(filter), "Edit", settings.unitTimeoutMs);
        let report = null;
        try { report = JSON.parse(ran.text); } catch {}
        out.unitReport = report || { Ok: false, Cases: [{ Suite: "(units)", Case: "(run)", Status: "fail", Message: ran.text.slice(0, 600) }] };
        lap("units");
      }

      if (suites?.length) {
        const ticket = await call("wait_for_playtest", { target_studio_id: entry.target, label: `run_playtest ${project.name}`, wait_seconds: 100 });
        let granted = /"status":"granted"/.test(ticket.text);
        for (let i = 0; !granted && i < 3 && !ticket.isError; i++) {
          const again = await call("wait_for_playtest", { target_studio_id: entry.target, ticket: JSON.parse(ticket.text).ticket, wait_seconds: 100 });
          granted = /"status":"granted"/.test(again.text);
        }
        if (!granted) throw new Error(`the copy's playtest turn was not granted: ${ticket.text.slice(0, 300)}`);
        if (device) {
          const set = await call("set_emulated_device", { target_studio_id: entry.target, device, ...(orientation ? { orientation } : {}) });
          if (set.isError) out.deviceError = set.text.slice(0, 300);
        }
        const playStart = Date.now() / 1000;
        const started = await call("start_stop_play", { target_studio_id: entry.target, is_start: true });
        if (started.isError && !/READY/.test(started.text)) throw new Error(`Play did not start: ${started.text.slice(0, 300)}`);
        try {
          let ready = "";
          const bootDeadline = Date.now() + settings.bootTimeoutMs;
          while (Date.now() < bootDeadline) {
            ready = (await luau(entry.target, READY_LUAU, "Server", 40_000)).text;
            if (ready === "READY") break;
          }
          lap("boot");
          if (ready !== "READY") {
            out.suiteReport = { Ok: false, Cases: [{ Suite: "(harness)", Case: "(boot)", Side: "Server", Status: "fail", Message: `the PlayTest harness was not ready ${round(settings.bootTimeoutMs / 1000)}s after Play started: ${ready}` }] };
          } else {
            if (clip) {
              const recording = await call("video_capture", { target_studio_id: entry.target, is_start: true, datamodel_type: "Client" });
              if (recording.isError) out.clipError = recording.text.slice(0, 300);
            }
            const id = `rp_${crypto.randomBytes(4).toString("hex")}`;
            const sent = await luau(entry.target, requestLuau(id, suites), "Server", 30_000);
            if (sent.text !== "SENT") throw new Error(`sending the suite request failed: ${sent.text.slice(0, 300)}`);
            let raw = "PENDING";
            const deadline = Date.now() + settings.suiteTimeoutMs;
            while (raw === "PENDING" && Date.now() < deadline) raw = (await luau(entry.target, pollLuau(id), "Server", 40_000)).text;
            let response = null;
            try { response = JSON.parse(raw); } catch {}
            out.suiteReport = response?.Ok ? response.Result
              : { Ok: false, Cases: [{ Suite: "(harness)", Case: "(run)", Side: "Server", Status: "fail", Message: response?.Error || (raw === "PENDING" ? `no answer within ${round(settings.suiteTimeoutMs / 1000)}s` : raw.slice(0, 600)) }] };
            if (clip && !out.clipError) {
              const stopped = await call("video_capture", { target_studio_id: entry.target, is_start: false, datamodel_type: "Client" });
              let video = null;
              try { video = JSON.parse(stopped.text.slice(stopped.text.indexOf("{"))).artifacts?.video || null; } catch {}
              out.clip = video || stopped.text.slice(0, 600);
            }
            lap("suites");
          }
          // Errors either side logged since Play started.
          const errors = [];
          for (const side of ["Server", "Client"]) {
            const read = await luau(entry.target, logLuau({ since: playStart - 5 }), side, 20_000);
            try { for (const e of JSON.parse(read.text)) errors.push(`${side}: ${e.m}`); } catch {}
          }
          if (errors.length) out.errors = errors.slice(-MAX_ERRORS);
        } finally {
          await call("start_stop_play", { target_studio_id: entry.target, is_start: false });
          lap("stop");
        }
      }
      out.timing = timing;
      return out;
    } catch (e) {
      out.error = e.message;
      out.timing = timing;
      keep = false;
      return out;
    } finally {
      if (entry) await release(project, entry, keep).catch(() => {});
      giveSlot();
    }
  }

  async function runProject(project, args) {
    const started = Date.now();
    const repoDir = path.dirname(project.projectPath);
    const tests = discoverTests(repoDir);
    const available = suiteNames(tests);
    const base = { project: { id: project.id, name: project.name } };
    const wantUnits = args.unit !== false && (args.unit === true || args.suites == null || args.suites === "all") && tests.units.length > 0;
    let suites = args.suites == null || args.suites === "all" ? available : (Array.isArray(args.suites) ? args.suites : [args.suites]).map(String);
    if (args.unit === true && args.suites == null) suites = [];
    if (!tests.harness.Service || !tests.harness.Controller || !tests.harness.Runner) {
      return { ...base, ok: false, error: `${project.name} has no Framework PlayTest harness with a Runner (looked for PlayTest/Service.lua, Controller.lua and Runner.lua under ${repoDir}/src).` };
    }
    if (!wantUnits && !suites.length) {
      return { ...base, ok: true, untested: `no PlayTest/Units or PlayTest/Suites modules${args.unit === true ? " (unit: true, but PlayTest/Units is empty)" : ""}`, available: { units: tests.units.map((u) => u.name), suites: available } };
    }
    const code = await codeFingerprint(repoDir);
    const copies = Math.max(1, Math.min(Number(args.copies) || 1, settings.maxCopies, Math.max(1, suites.length)));
    const groups = suites.length ? partition(suites, copies) : [[]];
    const keep = args.keep_warm !== false;
    const runs = await Promise.all(groups.map((group, i) => runInCopy(project, code, tests, {
      unit: wantUnits && i === 0, filter: args.filter, suites: group,
      device: args.device, orientation: args.orientation, clip: args.clip === true && i === 0, keep,
    })));
    const unitReports = runs.map((r) => r.unitReport).filter(Boolean);
    const suiteReports = runs.map((r) => r.suiteReport).filter(Boolean);
    const out = {
      ...base,
      code: { commit: code.commit, uncommitted_files: code.uncommitted, note: "Game code is the copy's (the saved place); the harness and tests were written in from disk." },
      ...(unitReports.length ? { units: summarize("Units", unitReports) } : {}),
      ...(unitReports[0]?.BootProblems ? { boot_problems: unitReports[0].BootProblems.slice(0, 10) } : {}),
      ...(suiteReports.length ? { suites: summarize("Suites", suiteReports) } : {}),
      ...(runs.some((r) => r.errors) ? { errors: runs.flatMap((r) => r.errors || []).slice(0, MAX_ERRORS) } : {}),
      ...(runs.some((r) => r.error) ? { error: runs.filter((r) => r.error).map((r) => r.error).join("; ") } : {}),
      copies: runs.map((r) => ({ target_studio_id: r.target_studio_id, copy: r.copy, timing: r.timing, ...(r.warning ? { warning: r.warning } : {}), ...(r.deviceError ? { device_error: r.deviceError } : {}), ...(r.clipError ? { clip_error: r.clipError } : {}) })),
      ...(runs.find((r) => r.clip) ? { clip: runs.find((r) => r.clip).clip } : {}),
      seconds: round((Date.now() - started) / 1000),
      kept_warm: keep && settings.warmSeconds > 0 && !runs.some((r) => r.error),
    };
    out.ok = !out.error && !(out.units?.failed) && !(out.suites?.failed);
    if (!args.verbose) {
      if (out.units) delete out.units.lines;
      if (out.suites && out.suites.failed === 0) delete out.suites.lines;
    }
    return out;
  }

  function writeReport(results) {
    const when = new Date();
    const stamp = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, "0")}-${String(when.getDate()).padStart(2, "0")}-${String(when.getHours()).padStart(2, "0")}${String(when.getMinutes()).padStart(2, "0")}`;
    const name = results.length === 1 ? String(results[0].project?.name || "game").replace(/[^A-Za-z0-9-]+/g, "-") : "all";
    fs.mkdirSync(settings.reportDir, { recursive: true });
    const base = path.join(settings.reportDir, `${name}-${stamp}`);
    fs.writeFileSync(`${base}.md`, reportMarkdown(results, { when }));
    fs.writeFileSync(`${base}.json`, JSON.stringify(results, null, 2) + "\n");
    return { markdown: `${base}.md`, json: `${base}.json` };
  }

  // Every Rojo project whose repo has a PlayTest harness, one per repo.
  function allProjects() {
    const seen = new Set();
    const out = [];
    for (const listed of rojo.list()) {
      const found = rojo.find(listed.id);
      const project = found.project;
      if (!project?.projectPath) continue;
      const repo = path.dirname(project.projectPath).toLowerCase();
      if (seen.has(repo)) continue;
      seen.add(repo);
      out.push(project);
    }
    return out;
  }

  async function toolRun(args = {}) {
    const json = (value, isError = false) => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError });
    const query = String(args.project ?? "").trim();
    if (!query) return json({ ok: false, error: "Name the project (see rojo_projects), or 'all'." }, true);
    let projects;
    if (query.toLowerCase() === "all") projects = allProjects();
    else {
      const found = rojo.find(query);
      if (found.error) return json({ ok: false, error: found.error }, true);
      projects = [found.project];
    }
    if (projects.length === 1) {
      const result = await runProject(projects[0], args);
      if (args.report === true) result.report = writeReport([result]);
      return json(result, !result.ok);
    }
    const started = Date.now();
    const results = await Promise.all(projects.map((project) => runProject(project, { ...args, copies: args.copies || settings.maxCopies }).catch((e) => ({ project: { id: project.id, name: project.name }, ok: false, error: e.message }))));
    const tested = results.filter((r) => !r.untested);
    const summary = {
      ok: tested.every((r) => r.ok),
      seconds: round((Date.now() - started) / 1000),
      failing: tested.filter((r) => !r.ok),
      passing: tested.filter((r) => r.ok).map((r) => ({ project: r.project.name, units: r.units ? `${r.units.passed}/${r.units.passed + r.units.failed}` : null, suites: r.suites ? `${r.suites.passed}/${r.suites.passed + r.suites.failed}` : null, seconds: r.seconds })),
      no_tests: results.filter((r) => r.untested).map((r) => r.project.name),
    };
    if (args.report === true) summary.report = writeReport(results);
    return json(summary, !summary.ok);
  }

  const TOOLS = [{
    name: "run_playtest",
    description: "Run a game's scripted tests in your own test copy in one call: PlayTest/Units in Edit mode, then PlayTest/Suites in Play, then stop and answer pass/fail JSON. Copies are reused while the code is unchanged. Layout and format: the playtesting skill.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Rojo project (rojo_projects), or 'all'." },
        suites: { description: "Suite names, or 'all' (default). [] runs units only.", anyOf: [{ type: "array", items: { type: "string" } }, { type: "string" }] },
        unit: { type: "boolean", description: "Run PlayTest/Units first. Default: when suites is 'all'." },
        filter: { type: "string", description: "Only unit modules whose name contains this." },
        copies: { type: "integer", minimum: 1, maximum: 3, description: "Copies to spread suites over at once. Default 1." },
        device: { type: "string", description: "Emulated device during Play, as set_emulated_device." },
        orientation: { type: "string", enum: ["portrait", "landscape"] },
        clip: { type: "boolean", description: "Record one clip of the suite run." },
        keep_warm: { type: "boolean", description: "Keep the copy open for the next run. Default true." },
        report: { type: "boolean", description: "Also write a release-check report (.md and .json)." },
        verbose: { type: "boolean", description: "Every case line, not only failures." },
      },
      required: ["project"],
      additionalProperties: false,
    },
  }];
  const toolNames = new Set(TOOLS.map((tool) => tool.name));

  async function handleTool(name, args) {
    if (name === "run_playtest") {
      const normalized = { ...args };
      if (Array.isArray(normalized.suites) && normalized.suites.length === 0) { normalized.suites = []; normalized.unit = normalized.unit !== false; }
      return toolRun(normalized);
    }
    throw new Error(`Unknown scripted playtest tool '${name}'.`);
  }

  function summary() {
    return {
      running,
      maxCopies: settings.maxCopies,
      warm: Object.fromEntries([...warm].map(([id, pool]) => [id, pool.map((e) => ({ target_studio_id: e.target, busy: e.busy, since: new Date(e.openedAt).toISOString() }))])),
    };
  }

  async function shutdown() {
    for (const pool of warm.values()) for (const entry of pool) { clearTimeout(entry.timer); if (!entry.busy) await closeCopy(entry.target).catch(() => {}); }
    warm.clear();
  }

  return { TOOLS, toolNames, handleTool, summary, shutdown, settings, runProject };
}
