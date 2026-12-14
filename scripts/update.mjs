// npm run update - rebuild the packaged app and swap it in without agents
// noticing. The new build is packed into dist/next while the running app keeps
// serving; then the app is asked to drain and stop (--stop), which leaves the
// doorway holding every request; dist/win-unpacked is swapped by renames only
// (scripts/dist-swap.mjs); the new app is started; the doorway delivers what it
// held. A build another program holds open is never half-emptied: the new one
// runs from dist/win-unpacked-<commit> instead, until a later update can move it in.
// Before the stop it waits for the playtests going to end, while the gateway turns
// new ones away (APP_UPDATE_WAITS_FOR_PLAYTESTS), so a deploy never cuts a run off.
//
//   npm run update                         the normal path: ships HEAD, as committed
//   npm run update -- --force              kill the old app if it will not stop by itself, and stop it even when
//                                          playtests are still going after APP_UPDATE_WAIT_MAX_MS
//   npm run update -- --with-uncommitted   ship the working tree, uncommitted edits included
//   npm run update -- --drain              while it waits, runs already queued for a copy still run (only new ones are
//                                          held for the new gateway); after APP_UPDATE_DRAIN_WAIT_MAX_MS, or --drain-minutes <n>, the
//                                          runs still queued end and it waits for the running ones as usual
//   npm run update -- --set <rule>=<json>[@machine]   change a setting while the app is stopped
//       (repeatable), through the app's own rules store, recorded in its history as "npm run update";
//       e.g. --set app.launchAtLogin=true@win. A running app would overwrite an edit made under it.
//   npm run update -- --set ... --by "<who and why>"   names the change in the settings history
//       (e.g. --by "The user is back from the gym"); recorded as "<who and why> (npm run update)"
//
// With uncommitted edits in the checkout (another session's work in progress),
// the build is packed from a clean copy of HEAD (git archive, plus the ignored
// bin/rojo and bin/lune and a junction to node_modules), so half-done work never ships.
//
// The running app may be a build from another checkout (the repo folder
// moved); it is asked to stop through its own exe.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { heldMessage, heldNote, installBuild, removeOldBuilds, removeSideBuilds } from "./dist-swap.mjs";
import { exeRuns, lastLogLines, readRunRecord, startApp as startOutsideJob, startedText, startVerdict, waitForStart } from "./start-app.mjs";
import { DATA_FOLDER_NAME } from "../src/constants/data.js";
import { APP_UPDATE_DRAIN, APP_UPDATE_DRAIN_WAIT_MAX_MS, APP_UPDATE_PENDING_TTL_MS, APP_UPDATE_WAIT_MAX_MS, APP_UPDATE_WAIT_POLL_MS, APP_UPDATE_WAITS_FOR_PLAYTESTS } from "../src/constants/app.js";
import { createRegistry } from "../src/rules/catalog/index.js";
import { RuleStore } from "../src/rules/store.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const EXE_NAME = "Roblox Agent Gateway.exe";
/** How long the new build gets to start beside the live one and answer /api/status (it takes about a second). */
const SMOKE_TIMEOUT_MS = 90_000;
const LIVE = path.join(ROOT, "dist", "win-unpacked");
const EXE = path.join(LIVE, EXE_NAME);
const NEXT_OUT = path.join(ROOT, "dist", "next");
const NEXT = path.join(NEXT_OUT, "win-unpacked");
const FORCE = process.argv.includes("--force");
const WITH_UNCOMMITTED = process.argv.includes("--with-uncommitted");
// --drain (APP_UPDATE_DRAIN): queued runs still run while the update waits, for up to --drain-minutes (default APP_UPDATE_DRAIN_WAIT_MAX_MS).
const DRAIN = APP_UPDATE_DRAIN && process.argv.includes("--drain");
const DRAIN_AT = process.argv.indexOf("--drain-minutes");
const DRAIN_MS = DRAIN_AT >= 0 && Number(process.argv[DRAIN_AT + 1]) > 0 ? Number(process.argv[DRAIN_AT + 1]) * 60_000 : APP_UPDATE_DRAIN_WAIT_MAX_MS; // not-a-rule: minutes to ms
// --set rule=value[@machine]: checked against the rules catalogue before anything is packed or stopped.
const SETS = process.argv.flatMap((arg, i) => (arg === "--set" ? [process.argv[i + 1]] : [])).map((spec) => {
  const m = /^([\w.]+)=(.+?)(?:@([\w-]+))?$/.exec(spec || "");
  if (!m) { console.error(`[update] --set wants <rule>=<json value>[@machine], got ${spec}`); process.exit(1); }
  let value;
  try { value = JSON.parse(m[2]); } catch { value = m[2]; }
  return { rule: m[1], value, ...(m[3] ? { scope: "machine", target: m[3] } : {}) };
});
const BY_AT = process.argv.indexOf("--by");
const BY = BY_AT >= 0 && process.argv[BY_AT + 1] ? `${process.argv[BY_AT + 1]} (npm run update)` : "npm run update";
const DATA_DIR = path.join(process.env.APPDATA || "", DATA_FOLDER_NAME);
if (SETS.length) {
  const registry = createRegistry();
  for (const set of SETS) {
    try { registry.def(set.rule); } catch (error) { console.error(`[update] --set: ${error.message}`); process.exit(1); }
  }
}

if (process.platform !== "win32") {
  console.error("npm run update drives the packaged Windows app; on this platform run `npm run pack` and restart the app yourself.");
  process.exit(1);
}

const say = (message) => console.log(`[update] ${message}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Lune comes with the app (publish_place merges with it on the hub): the pinned one (scripts/fetch-lune.mjs), fetched
// into bin/lune before anything is held, and again when the pin moves.
const { fetchLune, LUNE_VERSION } = await import("./fetch-lune.mjs");
const LUNE_DIR = path.join(ROOT, "bin", "lune");
const luneVersion = (() => { try { return fs.readFileSync(path.join(LUNE_DIR, "version.txt"), "utf8").trim(); } catch { return null; } })();
if (luneVersion !== LUNE_VERSION) await fetchLune({ out: LUNE_DIR, log: (line) => say(line) });

// A shell spawned by an agent host carries ELECTRON_RUN_AS_NODE=1, which turns
// the app's exe into a bare Node that dies on --hidden.
/**
 * The production modules (package.json's dependencies and theirs, as npm hoisted them into the checkout's
 * node_modules) that the packed app.asar lacks. A module nested under another one is not checked.
 * @param {string} asarFile @returns {Promise<string[]>}
 */
async function missingPackedModules(asarFile) {
  let listed;
  try {
    const asar = await import("@electron/asar");
    listed = new Set((asar.listPackage ?? asar.default.listPackage)(asarFile, { isPack: false }).map((p) => p.replace(/\\/g, "/")));
  } catch (error) {
    say(`could not read the packed app to check its modules (${error.message}); going on`);
    return [];
  }
  const top = path.join(ROOT, "node_modules");
  const read = (name) => { try { return JSON.parse(fs.readFileSync(path.join(top, name, "package.json"), "utf8")); } catch { return null; } };
  const seen = new Set();
  const queue = Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).dependencies ?? {});
  const missing = [];
  while (queue.length) {
    const name = /** @type {string} */ (queue.shift());
    if (seen.has(name)) continue;
    seen.add(name);
    const pkg = read(name);
    if (!pkg) continue; // not hoisted here (nested, or an optional one not installed)
    if (!listed.has(`/node_modules/${name}/package.json`)) missing.push(name);
    queue.push(...Object.keys(pkg.dependencies ?? {}));
  }
  return missing;
}

function cleanEnv() {
  const env = { ...process.env };
  for (const key of ["ELECTRON_RUN_AS_NODE", "ELECTRON_NO_ATTACH_CONSOLE", "NODE_OPTIONS"]) delete env[key];
  return env;
}

function runningAs(name) {
  try {
    const out = execFileSync("tasklist", ["/FI", `IMAGENAME eq ${name}`, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true });
    return out.split(/\r?\n/).filter((line) => line.includes(name)).length;
  } catch {
    return 0;
  }
}
const running = () => runningAs(EXE_NAME) > 0;

// The exe of the running app, wherever it was built.
function runningExe() {
  const out = spawnSync("powershell.exe", ["-NoProfile", "-Command", `(Get-Process -Name '${path.parse(EXE_NAME).name}' -ErrorAction SilentlyContinue | Where-Object Path | Select-Object -First 1).Path`], { encoding: "utf8", windowsHide: true }).stdout.trim();
  return out && fs.existsSync(out) ? out : null;
}

function port() {
  const appData = process.env.APPDATA || "";
  for (const file of [path.join(appData, "roblox-agent-gateway", "config.json"), path.join(appData, "studio-mcp-gateway", "config.json"), path.join(ROOT, "config.json")]) {
    try { return Number(JSON.parse(fs.readFileSync(file, "utf8")).port) || 4747; } catch {}
  }
  return 4747;
}

async function json(url) {
  try { const response = await fetch(url, { signal: AbortSignal.timeout(2000) }); return response.ok ? await response.json() : null; }
  catch { return null; }
}

const origin = `http://127.0.0.1:${port()}`;

/**
 * APP_UPDATE_WAITS_FOR_PLAYTESTS: the new build is packed; the app is stopped only once no playtest is going.
 * The running app is told through its exe (--hold-for-update, like --stop) to turn new playtests away meanwhile;
 * its /api/status says what it still waits for. An app too old to know the hold is stopped as before.
 * @param {string} exe the running app's exe
 */
async function waitForPlaytests(exe) {
  const first = await json(`${origin}/api/status`);
  if (!first || !("updatePending" in first)) { say("the running app does not know the update hold; stopping it as before"); return; }
  const tell = (flag) => spawn(exe, [flag], { detached: true, stdio: "ignore", windowsHide: true, env: cleanEnv() }).unref();
  // --drain: queued runs still run until drainUntil; then the normal hold ends the ones still queued.
  let draining = DRAIN;
  const drainUntil = Date.now() + DRAIN_MS;
  const holdFlag = () => (draining ? "--hold-for-update-drain" : "--hold-for-update");
  tell(holdFlag());
  if (draining) say(`--drain: new playtests are held for the new gateway; runs already queued still run, for up to ${Math.round(DRAIN_MS / 60_000)} min`); // not-a-rule: ms to minutes
  const giveUp = () => tell("--release-update-hold");
  process.once("SIGINT", () => { giveUp(); process.exit(1); });
  let until = Date.now() + (draining ? DRAIN_MS : APP_UPDATE_WAIT_MAX_MS);
  let quiet = 0;
  let said = "";
  let noted = "";
  // APP_UPDATE_NAMES_SYNCS_IN_PLAY: syncs the restart pauses until their window leaves Play; said, never waited for.
  const note = (hold) => {
    const now = (hold?.notes ?? []).join("; ");
    if (now && now !== noted) say(`note: ${now}`);
    noted = now;
  };
  while (Date.now() < until || draining) {
    await sleep(APP_UPDATE_WAIT_POLL_MS);
    if (draining && Date.now() >= drainUntil) {
      // The drain ran out: the normal hold ends the runs still queued, and the running ones get the usual wait.
      draining = false;
      until = Date.now() + APP_UPDATE_WAIT_MAX_MS;
      say("the drain ran out: the runs still queued end now; waiting for the running ones as usual");
      tell(holdFlag());
      continue;
    }
    const hold = (await json(`${origin}/api/status`))?.updatePending;
    if (hold === undefined) continue; // no answer this time
    if (hold === null) { tell(holdFlag()); continue; } // the app forgot it (APP_UPDATE_PENDING_TTL_MS, or it restarted)
    // Told again well before the app would forget it: a hold that lapsed let new runs in until the next poll re-told it
    // (2026-12-11 05:25Z, a drain past APP_UPDATE_PENDING_TTL_MS: run_7a957165 started in the gap and the drain waited on it).
    if (Date.now() - Date.parse(hold.since) > APP_UPDATE_PENDING_TTL_MS / 2) tell(holdFlag()); // not-a-rule: half the time the app keeps it
    note(hold);
    if (!hold.waitingFor.length) { quiet += 1; if (quiet >= 2) return; continue; } // twice in a row, so a run starting between two checks is seen
    quiet = 0;
    const now = hold.waitingFor.join(", ");
    if (now !== said) { say(`waiting for ${hold.waitingFor.length} playtest(s) to end; new ones are held for the new gateway meanwhile: ${now}`); said = now; }
  }
  if (FORCE) { say("playtests are still going; --force: stopping the app anyway (its drain lets other calls finish)"); return; }
  giveUp();
  console.error("[update] playtests were still going when the wait ran out. The app keeps running and playtests can start again; re-run later, or with --force.");
  process.exit(1);
}
const before = await json(`${origin}/__doorway`);
say(before ? `doorway ${before.version} is up (pid ${before.pid}); agents will wait through the update` : "no doorway is running; agents will be refused while the app is down");

// The commit the hub runs, for its Updates page (package.json's buildCommit
// and buildDirty in the packed app).
const git = (...args) => spawnSync("git", args, { cwd: ROOT, encoding: "utf8", windowsHide: true });
const commit = /^[0-9a-f]{40}$/.test(git("rev-parse", "HEAD").stdout.trim()) ? git("rev-parse", "HEAD").stdout.trim() : null;
const treeDirty = commit ? git("status", "--porcelain", "--untracked-files=no").stdout.trim() !== "" : false;
// Where the pack runs: the checkout, or a clean copy of HEAD when it has uncommitted edits.
let packRoot = ROOT;
if (treeDirty && !WITH_UNCOMMITTED) {
  packRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rag-update-"));
  const tar = path.join(packRoot, "head.tar");
  execFileSync("git", ["-C", ROOT, "archive", "--format=tar", "-o", tar, "HEAD"], { windowsHide: true });
  execFileSync(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe"), ["-xf", tar, "-C", packRoot], { windowsHide: true }); // Windows' bsdtar: Git Bash's GNU tar reads "C:" as a remote host
  fs.rmSync(tar);
  fs.cpSync(path.join(ROOT, "bin", "rojo"), path.join(packRoot, "bin", "rojo"), { recursive: true });
  fs.cpSync(LUNE_DIR, path.join(packRoot, "bin", "lune"), { recursive: true });
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(packRoot, "node_modules"), "junction");
  say(`the checkout has uncommitted edits; packing HEAD as committed (--with-uncommitted ships them)`);
}
const dirty = treeDirty && WITH_UNCOMMITTED;
// The Electron npm installed (node_modules/electron/dist) when it is the
// version package.json names, so packing never waits on GitHub's release
// downloads (electron-builder fetches its checksums from there every time).
const electronDist = path.join(ROOT, "node_modules", "electron", "dist");
let localElectron = false;
try {
  const wanted = JSON.parse(fs.readFileSync(path.join(ROOT, "node_modules", "electron", "package.json"), "utf8")).version;
  localElectron = fs.readFileSync(path.join(electronDist, "version"), "utf8").trim() === wanted && fs.existsSync(path.join(electronDist, "electron.exe"));
} catch {}
// The version: the newest release tag at or before HEAD (`npm run release`, run just before this, tags v3.0.<n>), so
// the hub says the same number as the Mac and paired devices, and offers them that release. package.json's own
// version (3.0.0) is only the base the release counts from. Ahead of the tag, buildCommit still says exactly what runs. Only shown on the hub: its app never
// self-updates (app/updater.js runs on paired devices).
spawnSync("git", ["fetch", "--quiet", "--tags"], { cwd: ROOT, windowsHide: true, timeout: 20_000 });
const releaseTag = git("describe", "--tags", "--abbrev=0", "--match", "v[0-9]*.[0-9]*.[0-9]*", "HEAD").stdout.trim();
const releaseVersion = /^v\d+\.\d+\.\d+$/.test(releaseTag) ? releaseTag.slice(1) : null;
const packFlags = [
  ...(commit ? [`-c.extraMetadata.buildCommit=${commit}`, `-c.extraMetadata.buildDirty=${dirty}`] : []),
  ...(releaseVersion ? [`-c.extraMetadata.version=${releaseVersion}`] : []),
  ...(localElectron ? [`-c.electronDist=${electronDist}`] : []),
  `-c.directories.output=${NEXT_OUT}`,
];
const buildInfo = packFlags.length ? ` -- ${packFlags.map((flag) => `"${flag}"`).join(" ")}` : "";
say(`packing${commit ? ` ${commit.slice(0, 7)}${dirty ? " with uncommitted changes" : ""}` : ""}${releaseVersion ? ` as ${releaseVersion}` : ""}...`);
try { fs.rmSync(NEXT_OUT, { recursive: true, force: true }); }
catch (error) { console.error(`[update] ${heldMessage(NEXT_OUT, error.code)} The running app was not touched.`); process.exit(1); }
const pack = spawnSync(`npm run pack${buildInfo}`, { cwd: packRoot, stdio: "inherit", shell: true, windowsHide: true, env: cleanEnv() });
// The clean copy's junction goes first, so removing the copy can never reach the checkout's node_modules.
if (packRoot !== ROOT) { fs.rmSync(path.join(packRoot, "node_modules")); fs.rmSync(packRoot, { recursive: true, force: true }); }
if (pack.status !== 0 || !fs.existsSync(path.join(NEXT, EXE_NAME))) {
  console.error(`[update] npm run pack failed (exit ${pack.status}). The running app was not touched.`);
  process.exit(1);
}
// A pack can succeed with modules left out (2026-12-06: from the clean copy, electron-builder could not resolve
// node_modules and packed 22 of 98; the new app stopped on an error box and the gateway was down 3 minutes).
// Checked before the hold, so a bad pack never turns playtests away or stops the app.
const missing = await missingPackedModules(path.join(NEXT, "resources", "app.asar"));
if (missing.length) {
  console.error(`[update] the packed app is missing ${missing.length} module(s) it needs: ${missing.slice(0, 12).join(", ")}${missing.length > 12 ? ", …" : ""}. The running app was not touched.${packRoot !== ROOT ? " It was packed from a clean copy because the checkout has uncommitted edits: commit them (or move them aside) and run the update again." : ""}`);
  process.exit(1);
}
// The new build must start and answer /api/status beside the live one before anything is held or stopped
// (scripts/smoke-start.mjs: its own Electron as Node, the gateway from its app.asar, observe mode, spare ports,
// a temp data folder with a copy of the live rules.json, so a settings migration that throws is caught too).
say("starting the new build beside the live one to check it answers...");
const smoke = spawnSync(path.join(NEXT, EXE_NAME), [path.join(ROOT, "scripts", "smoke-start.mjs"), path.join(NEXT, "resources", "app.asar"), path.join(DATA_DIR, "rules.json")], {
  cwd: ROOT, encoding: "utf8", windowsHide: true, timeout: SMOKE_TIMEOUT_MS, env: { ...cleanEnv(), ELECTRON_RUN_AS_NODE: "1" },
});
const smokeLine = `${smoke.stdout ?? ""}`.split(/\r?\n/).find((line) => line.startsWith("SMOKE ")) ?? "";
if (!smokeLine.startsWith("SMOKE OK")) {
  const why = smokeLine.replace(/^SMOKE FAILED /, "") || (smoke.error ? smoke.error.message : `no answer (exit ${smoke.status}${smoke.signal ? `, ${smoke.signal}` : ""})`);
  console.error(`[update] the new build did not start beside the live one: ${why}. The running app was not touched.`);
  process.exit(1);
}
say(`the new build answers (${smokeLine.slice("SMOKE OK ".length)})`);
for (const folder of removeOldBuilds(LIVE)) say(`an earlier build is still held open, left at ${folder}`);

const stopper = running() ? runningExe() || (fs.existsSync(EXE) ? EXE : null) : null;
if (stopper && APP_UPDATE_WAITS_FOR_PLAYTESTS) await waitForPlaytests(stopper);
if (stopper) {
  say(`asking the app to finish calls in progress and stop${path.dirname(stopper).toLowerCase() === path.dirname(EXE).toLowerCase() ? "" : ` (it runs from ${stopper})`}...`);
  spawn(stopper, ["--stop"], { detached: true, stdio: "ignore", windowsHide: true, env: cleanEnv() }).unref();
  const deadline = Date.now() + 150_000; // the gateway drains for up to 90s
  while (running() && Date.now() < deadline) await sleep(500);
  if (running()) {
    if (!FORCE) {
      console.error("[update] the app did not stop within 150s. Re-run with --force to kill it (calls in progress will be cut off).");
      process.exit(1);
    }
    say("killing it (--force)");
    spawnSync("taskkill", ["/F", "/IM", EXE_NAME], { stdio: "ignore", windowsHide: true });
    await sleep(1000);
  }
  say("stopped");
}

// Rojo servers outlive the app (the next one adopts them), but one running
// the exe inside dist would keep the build from replacing it. Those are
// stopped here; the new app starts them again from its own copy.
const DIST = path.join(ROOT, "dist").toLowerCase();
const fromDist = spawnSync("powershell.exe", ["-NoProfile", "-Command",
  "Get-CimInstance Win32_Process -Filter \"Name like 'rojo%.exe'\" | ForEach-Object { \"$($_.ProcessId)`t$($_.ExecutablePath)\" }"],
{ encoding: "utf8", windowsHide: true }).stdout.split(/\r?\n/).map((line) => line.split("\t")).filter(([pid, exe]) => pid && exe && exe.toLowerCase().startsWith(DIST));
if (fromDist.length) {
  say(`stopping ${fromDist.length} Rojo server(s) running from dist; the new app restarts them`);
  for (const [pid] of fromDist) spawnSync("taskkill", ["/PID", pid, "/T", "/F"], { stdio: "ignore", windowsHide: true });
}

// Settings asked for with --set, while no app holds the rules in memory.
for (const set of SETS) {
  const change = new RuleStore(DATA_DIR, createRegistry()).set({ ...set, by: BY });
  say(`set ${change.rule}${change.target ? ` for ${change.target}` : ""}: ${JSON.stringify(change.from)} -> ${JSON.stringify(change.to)}`);
}

// Through WMI (APP_START_WINDOWS_VIA_WMI, scripts/start-app.mjs): a detached child would stay in this shell's job
// object and die when the agent session that ran the update closes (2026-12-12 17:24Z).
const startApp = (exe) => { const started = startOutsideJob({ exe, args: ["--hidden"], cwd: ROOT }); say(startedText(started)); return started; };
/** The new app did not come up: said plainly, with desktop.log's last lines; nothing restarts it. @param {string} text */
const notUp = (text) => {
  console.error(`[update] NOT up: ${text}. The doorway holds agents' calls until an app answers; start it with node scripts/start-app.mjs once you know why. desktop.log ends:\n${lastLogLines(DATA_DIR)}`);
  process.exit(1);
};
let placed;
try { placed = await installBuild(LIVE, NEXT, commit ? commit.slice(0, 7) : "uncommitted"); }
catch (error) {
  console.error(`[update] could not put the new build in place (${error.code}).${stopper ? " Starting the old app again." : ""}`);
  if (stopper) startApp(stopper);
  process.exit(1);
}
if (placed.held) say(heldNote(LIVE, placed.held, placed.dir));
if (placed.aside) for (const folder of removeOldBuilds(LIVE)) say(`the old build is still held open, left at ${folder}`);
for (const folder of removeSideBuilds(LIVE, [placed.dir, ...(stopper ? [path.dirname(stopper)] : [])])) say(`an earlier build is still held open, left at ${folder}`);

say(`starting the new app${placed.dir === LIVE ? "" : ` from ${path.relative(ROOT, placed.dir)}`}...`);
const since = new Date(Date.now() - 1000).toISOString();
const started = startApp(path.join(placed.dir, EXE_NAME));

// APP_START_READY_WAIT_MS: up means the app said its start finished and its process still runs, never only an answer
// on /api/status: a gateway still starting answers it, and its app may yet give up (2026-12-13 17:02Z).
const start = await waitForStart({ pid: started.pid, since, dir: DATA_DIR });
if (start.state !== "ready") notUp(start.text);
let status = await json(`${origin}/api/status`);
if (!status) notUp(`${start.text}, but /api/status did not answer through the doorway`);
// Machines take a few seconds to reconnect; the doorway already holds tool
// calls until they do, so this wait is only for an accurate report.
const settled = (value) => !(value?.machines || value?.backends || []).some((backend) => backend.enabled !== false && backend.state === "connecting");
const settleBy = Date.now() + 30_000;
while (!settled(status) && Date.now() < settleBy) { await sleep(500); status = (await json(`${origin}/api/status`)) || status; }
// Still the app that came up, still running, after the machines settled.
const still = startVerdict(readRunRecord(DATA_DIR), { pid: started.pid, since, alive: exeRuns(started.pid) });
if (still.state !== "ready") notUp(still.text);
const machines = (status.machines || status.backends || []).filter((backend) => backend.enabled !== false).map((backend) => `${backend.name}: ${backend.state}`).join(", ");
const after = await json(`${origin}/__doorway`);
say(`up. ${machines || "no machines"}${after ? ` · doorway ${after.version}` : ""}`);
// Not process.exit(): with fetch sockets still closing, that trips a libuv
// assertion on Windows. The event loop ends on its own.
process.exitCode = pack.status === 0 ? 0 : 1;
