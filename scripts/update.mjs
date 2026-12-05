// npm run update - rebuild the packaged app and swap it in without agents
// noticing. The new build is packed into dist/next while the running app keeps
// serving; then the app is asked to drain and stop (--stop), which leaves the
// doorway holding every request; dist/win-unpacked is swapped by renames only
// (scripts/dist-swap.mjs); the new app is started; the doorway delivers what it
// held. A build another program holds open is never half-emptied: the update
// refuses and the old app starts again from where it ran.
//
//   npm run update            the normal path
//   npm run update -- --force kill the old app if it will not stop by itself
//
// The running app may be a build from another checkout (the repo folder
// moved); it is asked to stop through its own exe.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { heldMessage, moveAside, removeOldBuilds } from "./dist-swap.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const EXE_NAME = "Roblox Agent Gateway.exe";
const LIVE = path.join(ROOT, "dist", "win-unpacked");
const EXE = path.join(LIVE, EXE_NAME);
const NEXT_OUT = path.join(ROOT, "dist", "next");
const NEXT = path.join(NEXT_OUT, "win-unpacked");
const FORCE = process.argv.includes("--force");

if (process.platform !== "win32") {
  console.error("npm run update drives the packaged Windows app; on this platform run `npm run pack` and restart the app yourself.");
  process.exit(1);
}

const say = (message) => console.log(`[update] ${message}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A shell spawned by an agent host carries ELECTRON_RUN_AS_NODE=1, which turns
// the app's exe into a bare Node that dies on --hidden.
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
const before = await json(`${origin}/__doorway`);
say(before ? `doorway ${before.version} is up (pid ${before.pid}); agents will wait through the update` : "no doorway is running; agents will be refused while the app is down");

// The commit the hub runs, for its Updates page (package.json's buildCommit
// and buildDirty in the packed app).
const git = (...args) => spawnSync("git", args, { cwd: ROOT, encoding: "utf8", windowsHide: true });
const commit = /^[0-9a-f]{40}$/.test(git("rev-parse", "HEAD").stdout.trim()) ? git("rev-parse", "HEAD").stdout.trim() : null;
const dirty = commit ? git("status", "--porcelain").stdout.trim() !== "" : false;
// The Electron npm installed (node_modules/electron/dist) when it is the
// version package.json names, so packing never waits on GitHub's release
// downloads (electron-builder fetches its checksums from there every time).
const electronDist = path.join(ROOT, "node_modules", "electron", "dist");
let localElectron = false;
try {
  const wanted = JSON.parse(fs.readFileSync(path.join(ROOT, "node_modules", "electron", "package.json"), "utf8")).version;
  localElectron = fs.readFileSync(path.join(electronDist, "version"), "utf8").trim() === wanted && fs.existsSync(path.join(electronDist, "electron.exe"));
} catch {}
const packFlags = [
  ...(commit ? [`-c.extraMetadata.buildCommit=${commit}`, `-c.extraMetadata.buildDirty=${dirty}`] : []),
  ...(localElectron ? [`-c.electronDist=${electronDist}`] : []),
  "-c.directories.output=dist/next",
];
const buildInfo = packFlags.length ? ` -- ${packFlags.map((flag) => `"${flag}"`).join(" ")}` : "";
say(`packing${commit ? ` ${commit.slice(0, 7)}${dirty ? " with uncommitted changes" : ""}` : ""}...`);
try { fs.rmSync(NEXT_OUT, { recursive: true, force: true }); }
catch (error) { console.error(`[update] ${heldMessage(NEXT_OUT, error.code)} The running app was not touched.`); process.exit(1); }
const pack = spawnSync(`npm run pack${buildInfo}`, { cwd: ROOT, stdio: "inherit", shell: true, env: cleanEnv() });
if (pack.status !== 0 || !fs.existsSync(path.join(NEXT, EXE_NAME))) {
  console.error(`[update] npm run pack failed (exit ${pack.status}). The running app was not touched.`);
  process.exit(1);
}
for (const folder of removeOldBuilds(LIVE)) say(`an earlier build is still held open, left at ${folder}`);

// A build the running app doesn't run from is checked before anything stops.
const insideLive = (exe) => path.dirname(exe).toLowerCase() === LIVE.toLowerCase();
let moved = null;
const stopperNow = running() ? runningExe() || (fs.existsSync(EXE) ? EXE : null) : null;
if (!stopperNow || !insideLive(stopperNow)) {
  moved = await moveAside(LIVE);
  if (!moved.ok) { console.error(`[update] ${heldMessage(LIVE, moved.code)} The running app was not touched.`); process.exit(1); }
}

const stopper = stopperNow;
if (stopper) {
  say(`asking the app to finish calls in progress and stop${path.dirname(stopper).toLowerCase() === path.dirname(EXE).toLowerCase() ? "" : ` (it runs from ${stopper})`}...`);
  spawn(stopper, ["--stop"], { detached: true, stdio: "ignore", windowsHide: true, env: cleanEnv() }).unref();
  const deadline = Date.now() + 150_000; // the gateway drains for up to 90s
  while (running() && Date.now() < deadline) await sleep(500);
  if (running()) {
    if (!FORCE) {
      console.error("[update] the app did not stop within 150s. Re-run with --force to kill it (calls in progress will be cut off).");
      if (moved?.aside) fs.renameSync(moved.aside, LIVE);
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

const startApp = (exe) => spawn(exe, ["--hidden"], { cwd: ROOT, detached: true, stdio: "ignore", windowsHide: true, env: cleanEnv() }).unref();
if (!moved) {
  moved = await moveAside(LIVE);
  if (!moved.ok) {
    console.error(`[update] ${heldMessage(LIVE, moved.code)}${stopper ? " Starting the old app again." : ""}`);
    if (stopper) startApp(stopper);
    process.exit(1);
  }
}
try { fs.renameSync(NEXT, LIVE); }
catch (error) {
  console.error(`[update] could not move the new build into place (${error.code}). Putting the old one back.`);
  if (moved.aside) fs.renameSync(moved.aside, LIVE);
  if (stopper) startApp(stopper);
  process.exit(1);
}
if (moved.aside) for (const folder of removeOldBuilds(LIVE)) say(`the old build is still held open, left at ${folder}`);

say("starting the new app...");
spawn(EXE, ["--hidden"], { cwd: ROOT, detached: true, stdio: "ignore", windowsHide: true, env: cleanEnv() }).unref();

// Through the doorway, /api/status answers once the new gateway is up.
const deadline = Date.now() + 90_000;
let status = null;
while (!status && Date.now() < deadline) { status = await json(`${origin}/api/status`); if (!status) await sleep(500); }
if (!status) { console.error("[update] the new app did not answer within 90s; see desktop.log and logs/doorway.log in the data folder."); process.exit(1); }
// Machines take a few seconds to reconnect; the doorway already holds tool
// calls until they do, so this wait is only for an accurate report.
const settled = (value) => !(value?.backends || []).some((backend) => backend.enabled !== false && backend.state === "connecting");
const settleBy = Date.now() + 30_000;
while (!settled(status) && Date.now() < settleBy) { await sleep(500); status = (await json(`${origin}/api/status`)) || status; }
const machines = (status.backends || []).filter((backend) => backend.enabled !== false).map((backend) => `${backend.name}: ${backend.state}`).join(", ");
const after = await json(`${origin}/__doorway`);
say(`up. ${machines || "no machines"}${after ? ` · doorway ${after.version}` : ""}`);
// Not process.exit(): with fetch sockets still closing, that trips a libuv
// assertion on Windows. The event loop ends on its own.
process.exitCode = pack.status === 0 ? 0 : 1;
