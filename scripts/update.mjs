// npm run update - rebuild the packaged app and swap it in without agents
// noticing. The running app is asked to drain and stop (--stop), which leaves
// the doorway holding every request; the package is rebuilt; the new app is
// started; the doorway delivers what it held.
//
//   npm run update            the normal path
//   npm run update -- --force kill the old app if it will not stop by itself

import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const EXE_NAME = "Studio MCP Gateway.exe";
const EXE = path.join(ROOT, "dist", "win-unpacked", EXE_NAME);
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

function running() {
  try {
    const out = execFileSync("tasklist", ["/FI", `IMAGENAME eq ${EXE_NAME}`, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true });
    return out.split(/\r?\n/).filter((line) => line.includes(EXE_NAME)).length;
  } catch {
    return 0;
  }
}

function port() {
  const dataConfig = path.join(process.env.APPDATA || "", "studio-mcp-gateway", "config.json");
  for (const file of [dataConfig, path.join(ROOT, "config.json")]) {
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

if (running() && fs.existsSync(EXE)) {
  say("asking the app to finish calls in progress and stop...");
  spawn(EXE, ["--stop"], { detached: true, stdio: "ignore", windowsHide: true, env: cleanEnv() }).unref();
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

say("packing...");
const pack = spawnSync("npm run pack", { cwd: ROOT, stdio: "inherit", shell: true, env: cleanEnv() });
if (pack.status !== 0) {
  console.error(`[update] npm run pack failed (exit ${pack.status}).${fs.existsSync(EXE) ? " Starting whatever is in dist so agents are not left waiting." : ""}`);
}
if (!fs.existsSync(EXE)) process.exit(1);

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
