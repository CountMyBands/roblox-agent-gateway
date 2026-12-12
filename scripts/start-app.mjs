// Starts the packaged Windows app so it outlives whatever started it (APP_START_WINDOWS_VIA_WMI).
//
// Node's detached spawn keeps the child in the caller's job object, and an agent host runs each agent's shell in a
// job that kills everything in it when the session closes: the hub the 2026-12-12 16:06Z deploy started died at
// ~17:24:46Z, when its worker's idle session was released. Through WMI (Win32_Process Create, as Studio launches do)
// the app's parent is WmiPrvSE and it is in no job of ours. Without WMI it is started detached, and that is said.
//
//   node scripts/start-app.mjs              start dist/win-unpacked's app with --hidden, when none is running
//   node scripts/start-app.mjs --replace    ask the running app to stop (--stop: it finishes calls in progress, the
//                                           doorway holds new ones), then start it again this way
//   node scripts/start-app.mjs --exe <path> another build's exe
//
// npm run update starts the new build through startApp() below.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { APP_START_WINDOWS_VIA_WMI } from "../src/constants/app.js";
import { STUDIO_HOST_POWERSHELL_ARGS } from "../src/constants/launches.js";
import { encodePowerShell, psDecode } from "../src/machines/hosts/common.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const EXE_NAME = "Roblox Agent Gateway.exe";
/** The line the WMI script answers on. */
export const START_MARK = "START_APP_JSON:";

/** A Windows command line for an exe and its arguments. @param {string} exe @param {string[]} args */
export const commandLine = (exe, args) => [exe, ...args].map((a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)).join(" ");

/**
 * The PowerShell script that starts the app through WMI and answers {code, pid} after START_MARK (code 0: started).
 * The command line and folder are decoded inside the script, so neither is ever parsed as code.
 * @param {string} line the command line @param {string} cwd
 */
export const psStartApp = (line, cwd) => `$r=Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine=${psDecode(line)};CurrentDirectory=${psDecode(cwd)}} -ErrorAction SilentlyContinue
'${START_MARK}'+(ConvertTo-Json -Compress -InputObject @{code=$(if($r){[int]$r.ReturnValue}else{-1});pid=$(if($r){[int]$r.ProcessId}else{0})})`;

/** {code, pid} from the script's output, or null. @param {*} stdout */
export function startResult(stdout) {
  const line = String(stdout ?? "").split(/\r?\n/).reverse().find((l) => l.startsWith(START_MARK));
  if (!line) return null;
  try { return JSON.parse(line.slice(START_MARK.length)); } catch { return null; }
}

/** The environment for a detached start: an agent host's shell carries ELECTRON_RUN_AS_NODE=1, which turns the exe into a bare Node. */
export function cleanEnv(env = process.env) {
  const out = { ...env };
  for (const key of ["ELECTRON_RUN_AS_NODE", "ELECTRON_NO_ATTACH_CONSOLE", "NODE_OPTIONS"]) delete out[key];
  return out;
}

/**
 * Starts the app: through WMI (APP_START_WINDOWS_VIA_WMI), else, or when WMI fails, as a detached child.
 * No windowsHide on the app itself: it would set the new process's startup show state to "hidden", and Windows applies
 * that to the app's first window show, so a window reopened after an update stayed invisible (2026-12-07).
 * @param {{exe: string, args?: string[], cwd?: string, viaWmi?: boolean,
 *   runSync?: (cmd: string, args: string[], o: object) => {status: number|null, stdout?: *, error?: Error},
 *   spawnDetached?: (exe: string, args: string[], o: object) => {pid?: number, unref: () => void}, env?: NodeJS.ProcessEnv}} o
 * @returns {{how: 'wmi'|'child', pid: number, why?: string}}
 */
export function startApp({ exe, args = ["--hidden"], cwd = ROOT, viaWmi = APP_START_WINDOWS_VIA_WMI, runSync = spawnSync, spawnDetached = spawn, env = process.env }) {
  let why = "WMI starts are off (APP_START_WINDOWS_VIA_WMI)";
  if (viaWmi) {
    const out = runSync("powershell.exe", [...STUDIO_HOST_POWERSHELL_ARGS, encodePowerShell(psStartApp(commandLine(exe, args), cwd))], { encoding: "utf8", windowsHide: true, timeout: 60_000 });
    const r = startResult(out?.stdout);
    if (r && r.code === 0 && r.pid > 0) return { how: "wmi", pid: r.pid };
    why = r ? `WMI answered code ${r.code}` : `WMI gave no answer${out?.error ? ` (${out.error.message})` : ""}`;
  }
  const child = spawnDetached(exe, args, { cwd, detached: true, stdio: "ignore", windowsHide: false, env: cleanEnv(env) });
  child.unref();
  return { how: "child", pid: child.pid ?? 0, why };
}

/** The line a script prints after startApp. @param {{how: string, pid: number, why?: string}} started */
export const startedText = (started) => (started.how === "wmi"
  ? `started the app through WMI (pid ${started.pid}); it is in no job of this shell, so it keeps running when this shell closes`
  : `started the app as this shell's child (pid ${started.pid}; ${started.why}): it ends when the program that ran this closes, so start it again from the Start Menu or with node scripts/start-app.mjs --replace from a shell that stays`);

// ------------------------------------------------------------ the command

const running = () => {
  try {
    const out = spawnSync("tasklist", ["/FI", `IMAGENAME eq ${EXE_NAME}`, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true }).stdout ?? "";
    return out.split(/\r?\n/).some((line) => line.includes(EXE_NAME));
  } catch { return false; }
};

async function main() {
  if (process.platform !== "win32") { console.error("[start-app] starts the packaged Windows app; on this platform start it yourself."); process.exit(1); }
  const say = (/** @type {string} */ m) => console.log(`[start-app] ${m}`);
  const at = process.argv.indexOf("--exe");
  const exe = at >= 0 && process.argv[at + 1] ? path.resolve(process.argv[at + 1]) : path.join(ROOT, "dist", "win-unpacked", EXE_NAME);
  if (!fs.existsSync(exe)) { console.error(`[start-app] no app at ${exe}`); process.exit(1); }
  if (running()) {
    if (!process.argv.includes("--replace")) { say("the app is already running; --replace stops it (calls in progress finish) and starts it again"); return; }
    say("asking the running app to finish calls in progress and stop...");
    spawn(exe, ["--stop"], { detached: true, stdio: "ignore", windowsHide: true, env: cleanEnv() }).unref();
    const deadline = Date.now() + 150_000; // the gateway drains for up to 90s, as npm run update waits
    while (running() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 500));
    if (running()) { console.error("[start-app] the app did not stop within 150s; nothing was started"); process.exit(1); }
    say("stopped");
  }
  say(startedText(startApp({ exe })));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
