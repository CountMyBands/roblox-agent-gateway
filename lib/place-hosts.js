// How open_place reaches a machine: list its Studio processes, check a place
// file exists, and launch Studio on a place. One adapter per kind of machine:
//
//   - local Windows: PowerShell for reads; Studio is spawned detached straight
//     from the gateway so a gateway restart does not take it down.
//   - Windows over SSH: everything SSH starts lands in session 0, which has no
//     desktop, so launches go through a one-shot Interactive scheduled task
//     that Windows runs in the logged-on user's desktop session.
//   - Mac (over SSH or local): `ps` for reads. A published place opens with
//     `open roblox-studio:...`. A file cannot go through `open`: that hands it
//     to Studio's protocol-handler stub, which relaunches Studio with
//     `-protocolString file://...` - launch intent None, a start page, and an
//     exit after 120 s (seen on Studio 0.741). So the Studio binary is started
//     directly with `-task EditFile -localPlaceFile`, which shows its window
//     in the logged-in session even when started over SSH.
//
// Video recordings use the same hosts to fetch what CaptureService wrote into
// Studio's tmp-capture-storage folder on that machine (see
// lib/video-recorder.js): a listing, then one file's raw bytes.
//
// Test copies (lib/test-copies.js) go the other way: writePlace pipes
// a place file built on the hub into the machine's places folder over ssh's
// stdin and answers its path there.
//
// Remote machines reuse the backend's own ssh.exe arguments with the remote
// command swapped, so no extra credentials exist. Nothing an agent typed
// reaches a shell as code: ids are integers, and file paths travel as base64
// (PowerShell) or single-quoted literals (sh).

import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const RUN_TIMEOUT = 60_000;
const READ_TIMEOUT = 5 * 60_000;
const MARK = "GATEWAY_JSON:";
// Studio's scratch folder for screenshots and video captures, per OS.
const CAPTURE_DIR_WINDOWS = "Roblox\\tmp-capture-storage"; // under %LOCALAPPDATA%
const CAPTURE_DIR_MAC = "Library/Roblox/tmp-capture-storage"; // under $HOME
const CAPTURE_LIST_LIMIT = 50;
// Studio names its captures wob-<counter>; anything else is not ours to read.
export const CAPTURE_NAME = /^[A-Za-z0-9._-]+$/;
// Where test copies land on a machine, per OS, and how long they stay.
const PLACES_DIR_WINDOWS = "RAG\\places"; // under %LOCALAPPDATA%
const PLACES_DIR_MAC = ".rag/places"; // under $HOME
const PLACES_KEEP_DAYS = 3;
export const PLACE_FILE_NAME = /^[A-Za-z0-9._-]+\.rbxlx?$/;
// A test copy wherever it lives: a machine's places folder or the hub's
// <data>\places\copies, named <project>-<yyyymmdd>-<hhmmss>.rbxl.
export const isTestCopyFile = (file) => /[\\/](?:RAG[\\/]places|\.rag[\\/]places|places[\\/]copies)[\\/][a-z0-9-]+-\d{8}-\d{6}\.rbxl$/i.test(String(file || ""));
const WRITE_TIMEOUT = 10 * 60_000;

// A place spec is { placeId, universeId } or { file }.
export const protocolLaunch = ({ placeId, universeId }) =>
  `roblox-studio:1+launchmode:edit+task:EditPlace+placeId:${placeId}${universeId ? `+universeId:${universeId}` : ""}`;

const b64 = (text) => Buffer.from(String(text), "utf8").toString("base64");
const psDecode = (text) => `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(text)}'))`;
const encodePowerShell = (script) => Buffer.from(script, "utf16le").toString("base64");
export const shQuote = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`;

// [[dd-]hh:]mm:ss, as printed by `ps -o etime`.
export function parseElapsed(text) {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(String(text || "").trim());
  if (!match) return null;
  const [, days = 0, hours = 0, minutes, secs] = match;
  return ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(secs);
}

// The place a Studio command line names, if any: `-placeId N` (opened from
// the start page or by the gateway), `placeId:N` (a roblox-studio: protocol
// launch) or a .rbxl/.rbxlx path - quoted, bare (`-localPlaceFile /a b.rbxl`)
// or a file:// URL (the Mac protocol handler's form).
export function placeFromCommandLine(commandLine) {
  const line = String(commandLine || "");
  const id = /(?:-placeId\s+|[+:]placeId:)(\d+)/i.exec(line);
  const universe = /(?:-universeId\s+|[+:]universeId:)(\d+)/i.exec(line);
  const quoted = /"([^"]+\.rbxlx?)"/i.exec(line);
  const url = /file:\/\/(\/\S+?\.rbxlx?)(?=\s|$)/i.exec(line);
  const bare = /(?:^|\s)((?:[A-Za-z]:\\|\/)\S[^"]*?\.rbxlx?)(?=\s+-|\s*$)/i.exec(line);
  let file = quoted ? quoted[1] : null;
  if (!file && url) { try { file = decodeURIComponent(url[1]); } catch { file = url[1]; } }
  if (!file && bare) file = bare[1];
  return {
    placeId: id ? Number(id[1]) : null,
    universeId: universe ? Number(universe[1]) : null,
    file,
  };
}

// The Studio binary next to the StudioMCP a Mac backend runs, or the default install.
export function macStudioBinary(config, remote) {
  const command = remote ? String((config.args || []).at(-1) || "") : String(config.command || "");
  const dir = /^(\/\S*\/Contents\/MacOS)\/StudioMCP$/.exec(command.trim())?.[1];
  return `${dir || "/Applications/RobloxStudio.app/Contents/MacOS"}/RobloxStudio`;
}

function extractJson(stdout) {
  const line = String(stdout || "").split(/\r?\n/).reverse().find((l) => l.startsWith(MARK));
  if (!line) throw new Error(`no result in output: ${String(stdout || "").trim().slice(0, 300) || "(empty)"}`);
  return JSON.parse(line.slice(MARK.length));
}

// ------------------------------------------------------------------ Windows

const PS_LIST = `$ErrorActionPreference='SilentlyContinue'
$t=@{};foreach($p in (Get-Process RobloxStudioBeta)){$t[$p.Id]=$p.MainWindowTitle}
$n=Get-Date
$r=@(Get-CimInstance Win32_Process -Filter "Name='RobloxStudioBeta.exe'"|%{@{pid=[int]$_.ProcessId;session=[int]$_.SessionId;age=[int]($n-$_.CreationDate).TotalSeconds;commandLine=$_.CommandLine;title=$t[[int]$_.ProcessId]}})
'${MARK}'+(ConvertTo-Json -Compress -InputObject $r)`;

// A Windows command line without the executable in front: an unquoted exe
// path followed by an unquoted place file otherwise reads as one long file name.
export const windowsArguments = (commandLine) => String(commandLine || "").replace(/^\s*(?:"[^"]*"|.*?\.exe(?=\s|$))\s*/i, "");

export function parseWindowsProcesses(stdout) {
  const raw = extractJson(stdout);
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.map((p) => ({
    pid: Number(p.pid),
    age: Number.isFinite(Number(p.age)) ? Number(p.age) : null,
    session: Number.isFinite(Number(p.session)) ? Number(p.session) : null,
    title: p.title || null,
    commandLine: p.commandLine || "",
    ...placeFromCommandLine(windowsArguments(p.commandLine)),
  })).filter((p) => Number.isInteger(p.pid) && p.pid > 0);
}

const psFileExists = (file) => `$p=${psDecode(file)}
'${MARK}'+(ConvertTo-Json -Compress -InputObject @{exists=[bool](Test-Path -LiteralPath $p -PathType Leaf)})`;

// The Studio executable the roblox-studio: protocol is registered to - the
// installed, current version.
const PS_STUDIO_EXE = `$c=(Get-ItemProperty 'HKCU:\\Software\\Classes\\roblox-studio\\shell\\open\\command' -ErrorAction SilentlyContinue).'(default)'
$e=if($c -match '^"([^"]+)"'){$Matches[1]}else{''}`;

// Register, start and remove a scheduled task that runs $e with the argument
// expression `argument` as the logged-on user in their desktop session.
// Removing a task does not stop the process it started. The principal is the
// token's own account: over SSH $env:USERDOMAIN can read WORKGROUP, which maps
// to no account.
const psDesktopTask = (kind, argument) => `$n='StudioMCPGateway-${kind}-'+[guid]::NewGuid().ToString('N')
$a=New-ScheduledTaskAction -Execute $e -Argument (${argument})
$u=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive
$s=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName $n -Action $a -Principal $u -Settings $s -Force|Out-Null
try{Start-ScheduledTask -TaskName $n;Start-Sleep -Seconds 5}finally{Unregister-ScheduledTask -TaskName $n -Confirm:$false}`;

const PS_NOBODY = `'${MARK}{"error":"Nobody is logged in to this PC''s desktop, so a Studio window would have nowhere to appear."}'`;

const psInteractiveLaunch = (argument) => `$ErrorActionPreference='Stop'
${PS_STUDIO_EXE}
if(-not $e -or -not (Test-Path -LiteralPath $e)){'${MARK}{"error":"Roblox Studio is not installed for this user (no roblox-studio: protocol handler)."}';exit}
if(-not (Get-Process explorer -ErrorAction SilentlyContinue|?{$_.SessionId -gt 0})){${PS_NOBODY};exit}
${psDesktopTask("Open", psDecode(argument))}
'${MARK}{"ok":true}'`;


const windowsArgument = (spec) => spec.file ? `"${spec.file}"` : protocolLaunch(spec);

function execCapture(command, args) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true, timeout: RUN_TIMEOUT, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && !String(stdout || "").includes(MARK)) {
        const detail = String(stderr || "").trim().split(/\r?\n/).slice(-3).join(" ") || error.message;
        reject(new Error(detail));
      } else resolve(String(stdout || ""));
    });
  });
}

// A command whose stdout is a file's raw bytes.
function execBinary(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const chunks = [];
    let stderr = "";
    const timer = setTimeout(() => child.kill(), READ_TIMEOUT);
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-4000); });
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(stderr.trim().split(/\r?\n/).filter((l) => !/CLIXML|<Objs /.test(l)).slice(-3).join(" ") || `exited with code ${code}`));
    });
  });
}

// A command fed a file's bytes on stdin, answering on stdout like execCapture.
function execWithInput(command, args, bytes) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), WRITE_TIMEOUT);
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-4000); });
    child.stdin.on("error", () => {}); // the close handler reports why
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (stdout.includes(MARK)) resolve(stdout);
      else reject(new Error(stderr.trim().split(/\r?\n/).filter((l) => !/CLIXML|<Objs /.test(l)).slice(-3).join(" ") || `exited with code ${code}`));
    });
    child.stdin.end(bytes);
  });
}

const checkPlaceName = (name) => {
  if (!PLACE_FILE_NAME.test(String(name))) throw new Error(`not a place file name: ${name}`);
  return String(name);
};

// What writePlace answers: the file's path there, checked against its size.
function writtenPlace(stdout, bytes) {
  const result = extractJson(stdout);
  if (result.error) throw new Error(result.error);
  if (Number(result.size) !== bytes.length) throw new Error(`the copy at ${result.path} has ${result.size} bytes, not ${bytes.length}.`);
  return { path: String(result.path) };
}

// { name, size, mtimeMs } per capture file, newest first.
export function parseWindowsCaptures(stdout) {
  const raw = extractJson(stdout);
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.map((f) => ({ name: String(f.name), size: Number(f.size), mtimeMs: Number(f.mtimeMs) }))
    .filter((f) => CAPTURE_NAME.test(f.name) && Number.isFinite(f.size) && Number.isFinite(f.mtimeMs));
}

// `stat -f '%N %z %Fm'` lines: name, bytes, mtime in fractional seconds.
export function parseMacCaptures(stdout) {
  const out = [];
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const match = /^(\S+) (\d+) (\d+(?:\.\d+)?)$/.exec(line.trim());
    if (match && CAPTURE_NAME.test(match[1])) out.push({ name: match[1], size: Number(match[2]), mtimeMs: Math.round(Number(match[3]) * 1000) });
  }
  return out;
}

function localCaptures(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch (error) { if (error.code === "ENOENT") return []; throw error; }
  const files = [];
  for (const name of names) {
    if (!CAPTURE_NAME.test(name)) continue;
    try {
      const stat = fs.statSync(path.join(dir, name));
      if (stat.isFile()) files.push({ name, size: stat.size, mtimeMs: Math.round(stat.mtimeMs) });
    } catch {} // Studio deletes its scratch files whenever it likes.
  }
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, CAPTURE_LIST_LIMIT);
}

async function writeLocalPlace(dir, name, bytes) {
  await fs.promises.mkdir(dir, { recursive: true });
  const file = path.join(dir, name);
  await fs.promises.writeFile(`${file}.part`, bytes);
  await fs.promises.rename(`${file}.part`, file);
  return { path: file };
}

const checkCaptureName = (name) => {
  if (!CAPTURE_NAME.test(String(name))) throw new Error(`not a capture file name: ${name}`);
  return String(name);
};

const psCaptureList = `$ErrorActionPreference='SilentlyContinue'
$d=Join-Path $env:LOCALAPPDATA '${CAPTURE_DIR_WINDOWS}'
$e=[datetime]'1970-01-01'
$r=@(Get-ChildItem -LiteralPath $d -File|Sort-Object LastWriteTimeUtc -Descending|Select-Object -First ${CAPTURE_LIST_LIMIT}|%{@{name=$_.Name;size=[long]$_.Length;mtimeMs=[long]($_.LastWriteTimeUtc-$e).TotalMilliseconds}})
'${MARK}'+(ConvertTo-Json -Compress -InputObject $r)`;

// The bytes go straight to stdout, untouched by PowerShell's text encoding.
const psCaptureRead = (name) => `$ErrorActionPreference='Stop'
$p=Join-Path (Join-Path $env:LOCALAPPDATA '${CAPTURE_DIR_WINDOWS}') (${psDecode(name)})
$b=[IO.File]::ReadAllBytes($p)
$s=[Console]::OpenStandardOutput()
$s.Write($b,0,$b.Length)
$s.Flush()`;

// The bytes come in on stdin, untouched by PowerShell's text encoding.
// Copies older than a few days go first.
const psPlaceWrite = (name) => `$ErrorActionPreference='Stop'
$d=Join-Path $env:LOCALAPPDATA '${PLACES_DIR_WINDOWS}'
New-Item -ItemType Directory -Force -Path $d|Out-Null
Get-ChildItem -LiteralPath $d -File -ErrorAction SilentlyContinue|?{$_.LastWriteTime -lt (Get-Date).AddDays(-${PLACES_KEEP_DAYS})}|Remove-Item -Force -ErrorAction SilentlyContinue
$p=Join-Path $d (${psDecode(name)})
$f=[IO.File]::Create($p+'.part')
try{[Console]::OpenStandardInput().CopyTo($f)}finally{$f.Close()}
Move-Item -Force -LiteralPath ($p+'.part') -Destination $p
'${MARK}'+(ConvertTo-Json -Compress -InputObject @{path=$p;size=(Get-Item -LiteralPath $p).Length})`;

// ------------------------------------------------------------------ Mac

const MAC_STUDIO = /\/RobloxStudio\.app\/Contents\/MacOS\/RobloxStudio(?=\s|$)/;

export function parseMacProcesses(stdout) {
  const out = [];
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!match || !MAC_STUDIO.test(match[3])) continue;
    // Only the arguments: the binary's own path is not a place file.
    const args = match[3].replace(/^.*?\/RobloxStudio\.app\/Contents\/MacOS\/RobloxStudio/, "");
    out.push({ pid: Number(match[1]), age: parseElapsed(match[2]), session: null, title: null, commandLine: match[3], ...placeFromCommandLine(args) });
  }
  return out;
}

// ------------------------------------------------------------------ hosts

// Which OS a backend's machine runs. An explicit "os" wins; otherwise the
// StudioMCP command it runs gives it away.
export function backendOs(config, remote) {
  if (config.os === "windows" || config.os === "mac") return config.os;
  if (!remote) return process.platform === "win32" ? "windows" : process.platform === "darwin" ? "mac" : null;
  const remoteCommand = String((config.args || []).at(-1) || "");
  if (/\.app\/|\/Applications\//.test(remoteCommand)) return "mac";
  if (/mcp\.bat|%LOCALAPPDATA%|\\Roblox/i.test(remoteCommand)) return "windows";
  return null;
}

// config: the backend's config entry. remote: whether it is reached over ssh.
export function createPlaceHost(config, { remote }) {
  const os = backendOs(config, remote);
  if (!os) return { problem: `the gateway cannot tell which OS machine '${config.name}' runs; set "os": "windows" or "mac" on its backend in config.json.` };
  if (remote && (!Array.isArray(config.args) || config.args.length < 2)) return { problem: `machine '${config.name}' has no ssh arguments to reuse.` };
  const viaSsh = (remoteCommand) => execCapture(config.command, [...config.args.slice(0, -1), remoteCommand]);
  const bytesViaSsh = (remoteCommand) => execBinary(config.command, [...config.args.slice(0, -1), remoteCommand]);

  if (os === "windows") {
    const powershellArgs = (script) => ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encodePowerShell(script)];
    const powershell = (script) => {
      const args = powershellArgs(script);
      return remote ? viaSsh(`powershell ${args.join(" ")}`) : execCapture("powershell.exe", args);
    };
    const localDir = () => path.join(process.env.LOCALAPPDATA || path.join(homedir(), "AppData", "Local"), CAPTURE_DIR_WINDOWS);
    return {
      os,
      remote,
      async listCaptures() { return remote ? parseWindowsCaptures(await powershell(psCaptureList)) : localCaptures(localDir()); },
      async readCapture(name) {
        checkCaptureName(name);
        return remote ? bytesViaSsh(`powershell ${powershellArgs(psCaptureRead(name)).join(" ")}`) : fs.promises.readFile(path.join(localDir(), name));
      },
      async writePlace(name, bytes) {
        checkPlaceName(name);
        if (!remote) return writeLocalPlace(path.join(process.env.LOCALAPPDATA || path.join(homedir(), "AppData", "Local"), PLACES_DIR_WINDOWS), name, bytes);
        return writtenPlace(await execWithInput(config.command, [...config.args.slice(0, -1), `powershell ${powershellArgs(psPlaceWrite(name)).join(" ")}`], bytes), bytes);
      },
      // Ends the process and waits until it is gone; with file (a test
      // copy), deletes the file and Studio's lock beside it too.
      async stopStudio(pid, { file = null } = {}) {
        const remove = file && isTestCopyFile(file)
          ? `\n$p=${psDecode(file)}\nRemove-Item -LiteralPath $p,($p+'.lock') -Force -ErrorAction SilentlyContinue`
          : "";
        const result = extractJson(await powershell(`$ErrorActionPreference='SilentlyContinue'
Stop-Process -Id ${Number(pid)} -Force
for($i=0;$i -lt 20 -and (Get-Process -Id ${Number(pid)});$i++){Start-Sleep -Milliseconds 250}
$gone=-not (Get-Process -Id ${Number(pid)})
if($gone){Start-Sleep -Milliseconds 500}${remove}
'${MARK}'+(ConvertTo-Json -Compress -InputObject @{ok=$gone})`));
        if (!result.ok) throw new Error(`process ${pid} is still running after Stop-Process`);
      },
      async listStudioProcesses() { return parseWindowsProcesses(await powershell(PS_LIST)); },
      async fileExists(file) { return extractJson(await powershell(psFileExists(file))).exists === true; },
      async launch(spec) {
        const argument = windowsArgument(spec);
        if (remote) {
          const result = extractJson(await powershell(psInteractiveLaunch(argument)));
          if (result.error) throw new Error(result.error);
          return { pid: null };
        }
        const exe = extractJson(await powershell(`${PS_STUDIO_EXE}\n'${MARK}'+(ConvertTo-Json -Compress -InputObject @{exe=$e})`)).exe;
        if (!exe) throw new Error("Roblox Studio is not installed for this user (no roblox-studio: protocol handler).");
        // Detached: its own process group, outside the gateway's job object,
        // so restarting or updating the gateway leaves the window open.
        const child = spawn(exe, [spec.file ? spec.file : argument], { detached: true, stdio: "ignore", windowsHide: false });
        const pid = await new Promise((resolve, reject) => {
          child.once("error", reject);
          child.once("spawn", () => resolve(child.pid));
        });
        child.unref();
        return { pid };
      },
    };
  }

  const sh = (script) => remote ? viaSsh(script) : execCapture("/bin/sh", ["-c", script]);
  const remoteDir = `"$HOME"/${shQuote(CAPTURE_DIR_MAC)}`;
  return {
    os,
    remote,
    async listCaptures() {
      if (!remote) return localCaptures(path.join(homedir(), CAPTURE_DIR_MAC));
      return parseMacCaptures(await sh(`cd ${remoteDir} 2>/dev/null || exit 0; ls -t | head -${CAPTURE_LIST_LIMIT} | while IFS= read -r f; do stat -f '%N %z %Fm' "$f"; done`));
    },
    async readCapture(name) {
      checkCaptureName(name);
      return remote ? bytesViaSsh(`cat ${remoteDir}/${shQuote(name)}`) : fs.promises.readFile(path.join(homedir(), CAPTURE_DIR_MAC, name));
    },
    async writePlace(name, bytes) {
      checkPlaceName(name);
      if (!remote) return writeLocalPlace(path.join(homedir(), PLACES_DIR_MAC), name, bytes);
      const script = `d="$HOME"/${shQuote(PLACES_DIR_MAC)} && mkdir -p "$d" && find "$d" -type f -mtime +${PLACES_KEEP_DAYS} -delete 2>/dev/null; `
        + `p="$d"/${shQuote(name)} && cat > "$p.part" && mv -f "$p.part" "$p" && printf '%s{"path":"%s","size":%s}\\n' ${shQuote(MARK)} "$p" "$(wc -c < "$p" | tr -d ' ')"`;
      return writtenPlace(await execWithInput(config.command, [...config.args.slice(0, -1), script], bytes), bytes);
    },
    // Studio on a Mac ignores SIGTERM, so after a few seconds it gets
    // SIGKILL; answers once the process is gone. With file (a test copy),
    // deletes the file and Studio's lock beside it too.
    async stopStudio(pid, { file = null } = {}) {
      const p = Number(pid);
      const remove = file && isTestCopyFile(file) ? `; rm -f ${shQuote(file)} ${shQuote(`${file}.lock`)}` : "";
      const out = await sh(`kill ${p} 2>/dev/null; i=0; while kill -0 ${p} 2>/dev/null && [ $i -lt 12 ]; do sleep 0.25; i=$((i+1)); done; `
        + `if kill -0 ${p} 2>/dev/null; then kill -9 ${p}; sleep 0.5; fi; if kill -0 ${p} 2>/dev/null; then echo ${MARK}false; else echo ${MARK}true${remove}; fi`);
      if (!out.includes(`${MARK}true`)) throw new Error(`process ${pid} is still running after SIGKILL`);
    },
    async listStudioProcesses() { return parseMacProcesses(await sh("ps -axww -o pid=,etime=,command=")); },
    async fileExists(file) { return (await sh(`if test -f ${shQuote(file)}; then echo ${MARK}true; else echo ${MARK}false; fi`)).includes(`${MARK}true`); },
    async launch(spec) {
      if (!spec.file) {
        await sh(`open ${shQuote(protocolLaunch(spec))}`);
        return { pid: null };
      }
      const studio = macStudioBinary(config, remote);
      // Detached from this shell and the SSH session, so it outlives both.
      const out = await sh(`if test -x ${shQuote(studio)}; then nohup ${shQuote(studio)} -task EditFile -localPlaceFile ${shQuote(spec.file)} >/dev/null 2>&1 </dev/null & echo ${MARK}true; else echo ${MARK}false; fi`);
      if (!out.includes(`${MARK}true`)) throw new Error(`Roblox Studio is not installed at ${studio}.`);
      return { pid: null };
    },
  };
}
