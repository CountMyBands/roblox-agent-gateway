// @ts-check
// A Windows machine's OS side, on this PC (another Windows PC runs the same
// code in its own gateway app). Every read is a PowerShell script sent as
// -EncodedCommand, answering one JSON line after the result marker.
//
//   - Launches go through WMI (Win32_Process Create), so Studio is not the
//     gateway's child: a gateway restart does not take it down, and Task
//     Manager does not count it under the app. Without WMI it is started
//     detached instead.
//   - A multi-client test's server and clients are Studios the copy's Studio
//     started: found by ParentProcessId (each made after its parent, so a
//     reused pid is never taken for a child) and ended before the copy, as on
//     a Mac (STUDIO_CLOSE_ENDS_PLAY_CHILDREN). Stop-Process never ends a
//     process's children by itself.
//   - A process that has exited is gone, listed by Windows or not. One ended while the PC was out of memory can keep a
//     last thread stuck in the kernel: Windows lists it until the PC restarts and no Stop-Process removes it. Four
//     such copies held every test-copy slot on the hub for 9 hours, ended again on every sweep (2026-12-25).
//   - Studio's per-account settings (the MCP server switch) are read and
//     written from this PC's files, so a PC that signs into a new account gets it on.
// v2: lib/place-hosts.js:124-176, 279-284, 318-336, 375-443.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RECORDINGS_CAPTURE_FOLDER_WINDOWS } from '../../constants/capture.js';
import {
  STUDIO_CLOSE_ENDS_PLAY_CHILDREN, STUDIO_HOST_GLOBAL_SETTINGS_FILES, STUDIO_HOST_POWERSHELL_ARGS, STUDIO_HOST_POWERSHELL_LOCAL,
  STUDIO_HOST_LOG_OPEN_PLACE_PATTERN, STUDIO_HOST_LOG_PROCESS_SLACK_SECONDS, STUDIO_HOST_SIGN_IN_LINE_CHARS,
  STUDIO_HOST_SIGN_IN_LINES, STUDIO_HOST_SIGN_IN_LOG_NAME, STUDIO_HOST_STOP_POLL_MS, STUDIO_HOST_STOP_SETTLE_MS, STUDIO_HOST_WINDOWS_LOCAL_APP_DATA,
  STUDIO_HOST_WINDOWS_NOT_INSTALLED_MESSAGE, STUDIO_HOST_WINDOWS_STOP_WAIT_MS, STUDIO_LAUNCH_WINDOWS_VIA_WMI, STUDIO_PATHS_WINDOWS_STUDIO_REGISTRY_KEY,
  STUDIO_PROCESS_NAMES,
} from '../../constants/launches.js';
import { SIGN_IN_ASSISTANT_SETTINGS_FOLDERS, SIGN_IN_LOG_FOLDERS, SIGN_IN_LOGS_TO_SCAN, SIGN_IN_PATTERNS_DIALOG, SIGN_IN_PATTERNS_SUCCESS } from '../../constants/signIn.js';
import { TEST_COPIES_MACHINE_FOLDER_WINDOWS } from '../../constants/testCopies.js';
import {
  MARK, below, captureSegments, checkLaunchFile, checkPid, checkPlaceName, commands, encodePowerShell, extractResult,
  placeFromCommandLine, protocolLaunch, psDecode, readLocalAccount, readLocalTokenRenewal, swapLocalReplicationLag, writeLocalSettings,
} from './common.js';
import { isTestCopyFile } from '../placeHost.js';

/**
 * @typedef {import('./common.js').Run} Run
 * @typedef {import('../placeHost.js').PlaceHost} PlaceHost
 * @typedef {import('../placeHost.js').PlaceProcess} PlaceProcess
 * @typedef {import('../placeHost.js').PlaceSpec} PlaceSpec
 */

const [STUDIO_PROCESS] = STUDIO_PROCESS_NAMES;
const LOCAL_APP_DATA = '%LOCALAPPDATA%\\';
const [LOG_FOLDER_WINDOWS] = SIGN_IN_LOG_FOLDERS;
const PLACES_BELOW = below(TEST_COPIES_MACHINE_FOLDER_WINDOWS, LOCAL_APP_DATA);
const CAPTURE_BELOW = below(RECORDINGS_CAPTURE_FOLDER_WINDOWS, LOCAL_APP_DATA);
const LOGS_BELOW = below(LOG_FOLDER_WINDOWS, LOCAL_APP_DATA);
const [SETTINGS_FOLDER_WINDOWS] = SIGN_IN_ASSISTANT_SETTINGS_FOLDERS;
const SETTINGS_BELOW = below(SETTINGS_FOLDER_WINDOWS, LOCAL_APP_DATA);
const [GLOBAL_SETTINGS_WINDOWS] = STUDIO_HOST_GLOBAL_SETTINGS_FILES;
const GLOBAL_SETTINGS_BELOW = below(GLOBAL_SETTINGS_WINDOWS, LOCAL_APP_DATA);
const POLLS = Math.round(STUDIO_HOST_WINDOWS_STOP_WAIT_MS / STUDIO_HOST_STOP_POLL_MS);
const LOG_NAME_TIME = String.raw`\d{8}T\d{6}`; // not-a-rule: the time in Studio's log names, yyyyMMddTHHmmss
/** Text for a PowerShell single-quoted literal. @param {string} text */
const psLiteral = (text) => text.replace(/'/g, "''");

/**
 * The common start of two login-event patterns, then (a|b): one pattern for
 * Select-String and grep -E that finds either.
 * @param {string} a @param {string} b
 */
export function eitherPattern(a, b) {
  let n = 0;
  while (n < a.length && a[n] === b[n]) n++;
  return `${a.slice(0, n)}(${a.slice(n)}|${b.slice(n)})`;
}
export const SIGN_IN_EVENTS = eitherPattern(SIGN_IN_PATTERNS_DIALOG, SIGN_IN_PATTERNS_SUCCESS);

// ------------------------------------------------------------ scripts

const KB = 1024; // not-a-rule: Windows gives memory in KB

/**
 * Studio processes that have not exited, with their session, age, command line, window title and the memory each holds (mem),
 * and what Windows can still give out (memFree, the same in every row): memory and page file together, as Windows counts it.
 */
export const psList = () => `$ErrorActionPreference='SilentlyContinue'
$t=@{};$x=@{};foreach($p in (Get-Process ${STUDIO_PROCESS})){$t[$p.Id]=$p.MainWindowTitle;if($p.HasExited){$x[$p.Id]=$true}}
$n=Get-Date;$o=Get-CimInstance Win32_OperatingSystem;$f=$(if($o){[long]$o.FreeVirtualMemory*${KB}})
$r=@(Get-CimInstance Win32_Process -Filter "Name='${STUDIO_PROCESS}.exe'"|?{-not $x[[int]$_.ProcessId]}|%{@{pid=[int]$_.ProcessId;session=[int]$_.SessionId;age=[int]($n-$_.CreationDate).TotalSeconds;commandLine=$_.CommandLine;title=$t[[int]$_.ProcessId];mem=[long]$_.PageFileUsage*${KB};memFree=$f}})
'${MARK}'+(ConvertTo-Json -Compress -InputObject $r)`;

/** @param {string} file */
export const psFileExists = (file) => `$p=${psDecode(file)}
'${MARK}'+(ConvertTo-Json -Compress -InputObject @{exists=[bool](Test-Path -LiteralPath $p -PathType Leaf)})`;

/** The Studio executable the roblox-studio: protocol is registered to: the installed, current version. */
const PS_STUDIO_EXE = `$c=(Get-ItemProperty '${STUDIO_PATHS_WINDOWS_STUDIO_REGISTRY_KEY.replace(/^HKCU\\/, 'HKCU:\\')}' -ErrorAction SilentlyContinue).'(default)'
$e=if($c -match '^"([^"]+)"'){$Matches[1]}else{''}`;

/**
 * Local launch: Studio started by WMI, so its parent is WmiPrvSE and not the
 * gateway. It runs as this user, in this desktop session, with the user's environment.
 * @param {string} argument
 */
export const psWmiLaunch = (argument) => `${PS_STUDIO_EXE}
if(-not $e){'${MARK}'+(ConvertTo-Json -Compress -InputObject @{exe=''});exit}
$r=Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine=('"'+$e+'" '+${psDecode(argument)})} -ErrorAction SilentlyContinue
'${MARK}'+(ConvertTo-Json -Compress -InputObject @{exe=$e;code=$(if($r){[int]$r.ReturnValue}else{-1});pid=$(if($r){[int]$r.ProcessId}else{0})})`;

/** Local launch without WMI (STUDIO_LAUNCH_WINDOWS_VIA_WMI off): only find the executable. */
export const psStudioExe = () => `${PS_STUDIO_EXE}
'${MARK}'+(ConvertTo-Json -Compress -InputObject @{exe=$e})`;

/**
 * Stop-Process -Force, then wait until it is gone; with a test copy, delete
 * the file and Studio's lock beside it too. One still listed after the wait
 * but exited counts as gone (the wait is for its handles on the file).
 * @param {number} pid @param {string|null} [file]
 */
export function psStop(pid, file = null) {
  const p = checkPid(pid);
  const remove = file && isTestCopyFile(file)
    ? `\n$p=${psDecode(file)}\nRemove-Item -LiteralPath $p,($p+'.lock') -Force -ErrorAction SilentlyContinue`
    : '';
  return `$ErrorActionPreference='SilentlyContinue'
Stop-Process -Id ${p} -Force
for($i=0;$i -lt ${POLLS} -and (Get-Process -Id ${p});$i++){Start-Sleep -Milliseconds ${STUDIO_HOST_STOP_POLL_MS}}
$gone=-not (Get-Process -Id ${p}|?{-not $_.HasExited})
if($gone){Start-Sleep -Milliseconds ${STUDIO_HOST_STOP_SETTLE_MS}}${remove}
'${MARK}'+(ConvertTo-Json -Compress -InputObject @{ok=$gone})`;
}

/**
 * Stop-Process -Force on several processes, then wait until every one is gone (or has exited, as psStop).
 * @param {number[]} pids
 */
export function psStopAll(pids) {
  const list = pids.map(checkPid).join(',');
  return `$ErrorActionPreference='SilentlyContinue'
$ids=@(${list})
Stop-Process -Id $ids -Force
for($i=0;$i -lt ${POLLS} -and (Get-Process -Id $ids);$i++){Start-Sleep -Milliseconds ${STUDIO_HOST_STOP_POLL_MS}}
$gone=-not (Get-Process -Id $ids|?{-not $_.HasExited})
if($gone){Start-Sleep -Milliseconds ${STUDIO_HOST_STOP_SETTLE_MS}}
'${MARK}'+(ConvertTo-Json -Compress -InputObject @{ok=$gone})`;
}

/** Every process's pid, parent pid, whether it is a Studio, and when it started (ms since 1970, this PC's clock). */
export const psProcessTree = () => `$ErrorActionPreference='SilentlyContinue'
$r=@(Get-CimInstance Win32_Process|%{@{pid=[int]$_.ProcessId;ppid=[int]$_.ParentProcessId;studio=($_.Name -eq '${STUDIO_PROCESS}.exe');at=$(if($_.CreationDate){[long]([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()}else{0})}})
'${MARK}'+(ConvertTo-Json -Compress -InputObject $r)`;

/**
 * The Studios a Studio started, from psProcessTree's answer: every Studio below it (a multi-client test's server, and
 * the clients the server starts), deepest first. A process counts as a child only if it started after its parent:
 * Windows reuses pids, and a process whose parent died keeps the old ParentProcessId. Other children are left alone.
 * @param {string} stdout @param {number} pid @returns {number[]}
 */
export function parseWindowsPlayChildren(stdout, pid) {
  const raw = extractResult(stdout);
  const list = (Array.isArray(raw) ? raw : raw ? [raw] : []).map((/** @type {*} */ p) => ({ pid: Number(p.pid), ppid: Number(p.ppid), studio: p.studio === true, at: Number(p.at) || 0 }));
  const at = new Map(list.map((p) => [p.pid, p.at]));
  /** @type {Map<number, typeof list>} */
  const byParent = new Map();
  for (const p of list) byParent.set(p.ppid, [...(byParent.get(p.ppid) ?? []), p]);
  /** @type {number[]} */
  const out = [];
  const seen = new Set([pid]);
  const walk = (/** @type {number} */ parent) => {
    for (const child of byParent.get(parent) ?? []) {
      if (seen.has(child.pid) || !child.studio || child.at < (at.get(parent) ?? 0)) continue;
      seen.add(child.pid);
      walk(child.pid);
      out.push(child.pid);
    }
  };
  walk(pid);
  return out;
}

/**
 * Each Studio process's own log (the one named within STUDIO_HOST_LOG_PROCESS_SLACK_SECONDS of its start, closest
 * first) and the last place that log says opened (STUDIO_HOST_LOG_OPEN_PLACE_PATTERN): [{pid, log, place}].
 * Times are this machine's own, so its clock never skews the match.
 */
export const psStudioLogPlaces = () => `$ErrorActionPreference='SilentlyContinue'
$d=Join-Path $env:LOCALAPPDATA '${psLiteral(LOGS_BELOW)}'
$ci=[Globalization.CultureInfo]::InvariantCulture
$utc=[Globalization.DateTimeStyles]'AssumeUniversal,AdjustToUniversal'
$logs=@(Get-ChildItem -LiteralPath $d -File|?{$_.Name -match '${psLiteral(STUDIO_HOST_SIGN_IN_LOG_NAME)}' -and $_.Name -match '_(${LOG_NAME_TIME})Z_'}|%{[pscustomobject]@{f=$_;at=[DateTime]::ParseExact($Matches[1],'yyyyMMddTHHmmss',$ci,$utc)}})
$r=@(Get-CimInstance Win32_Process -Filter "Name='${STUDIO_PROCESS}.exe'"|%{
$s=$_.CreationDate.ToUniversalTime()
$b=$logs|?{[Math]::Abs(($_.at-$s).TotalSeconds) -le ${STUDIO_HOST_LOG_PROCESS_SLACK_SECONDS}}|Sort-Object {[Math]::Abs(($_.at-$s).TotalSeconds)}|Select-Object -First 1
$p=$null
if($b){$m=Select-String -LiteralPath $b.f.FullName -Pattern '${psLiteral(STUDIO_HOST_LOG_OPEN_PLACE_PATTERN)}'|Select-Object -Last 1;if($m){$p=$m.Matches[0].Groups[1].Value}}
@{pid=[int]$_.ProcessId;log=$(if($b){$b.f.Name}else{$null});place=$p}})
'${MARK}'+(ConvertTo-Json -Compress -InputObject $r)`;

/**
 * psStudioLogPlaces's answer: per pid, the log it wrote and the place id or file that log last opened.
 * @param {string} stdout @returns {import('../placeHost.js').LogPlace[]}
 */
export function parseLogPlaces(stdout) {
  const raw = extractResult(stdout);
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.map((/** @type {*} */ p) => {
    const place = typeof p.place === 'string' ? p.place.trim() : '';
    const id = /^[0-9]+$/.test(place) ? Number(place) : null; // not-a-rule: a regex digit class
    return { pid: Number(p.pid), log: p.log ? String(p.log) : null, placeId: id && Number.isSafeInteger(id) ? id : null, file: place && !id ? place : null };
  }).filter((p) => Number.isInteger(p.pid) && p.pid > 0);
}

/** Studio's newest logs' login lines, as `LOG <name>` then the matching lines, newest log first. */
export const psSignInScan = () => `$ErrorActionPreference='SilentlyContinue'
$d=Join-Path $env:LOCALAPPDATA '${psLiteral(LOGS_BELOW)}'
Get-ChildItem -LiteralPath $d -File|?{$_.Name -match '${psLiteral(STUDIO_HOST_SIGN_IN_LOG_NAME)}'}|Sort-Object LastWriteTime -Descending|Select-Object -First ${SIGN_IN_LOGS_TO_SCAN}|%{
'LOG '+$_.Name
Select-String -LiteralPath $_.FullName -Pattern '${psLiteral(SIGN_IN_EVENTS)}'|Select-Object -Last ${STUDIO_HOST_SIGN_IN_LINES}|%{$l=$_.Line;$l.Substring(0,[Math]::Min(${STUDIO_HOST_SIGN_IN_LINE_CHARS},$l.Length))}}
'${MARK}true'`;

// ------------------------------------------------------------ parsing

/**
 * A Windows command line without the executable in front: an unquoted exe
 * path followed by an unquoted place file otherwise reads as one long file name.
 * @param {*} commandLine
 */
export const windowsArguments = (commandLine) => String(commandLine ?? '').replace(/^\s*(?:"[^"]*"|.*?\.exe(?=\s|$))\s*/i, '');

/**
 * psList's answer. Windows PowerShell collapses a one-element array to an object.
 * @param {string} stdout @returns {PlaceProcess[]}
 */
export function parseWindowsProcesses(stdout) {
  const raw = extractResult(stdout);
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.map((/** @type {*} */ p) => ({
    pid: Number(p.pid),
    age: Number.isFinite(Number(p.age)) ? Number(p.age) : null,
    session: Number.isFinite(Number(p.session)) ? Number(p.session) : null,
    title: p.title || null,
    commandLine: p.commandLine || '',
    ...(Number(p.mem) > 0 && Number(p.memFree) >= 0 && p.memFree != null ? { mem: Number(p.mem), memFree: Number(p.memFree) } : {}),
    ...placeFromCommandLine(windowsArguments(p.commandLine)),
  })).filter((p) => Number.isInteger(p.pid) && p.pid > 0);
}

/** What Studio is started with: the quoted file, or the roblox-studio: link. @param {PlaceSpec} spec */
const windowsArgument = (spec) => (spec.startPage ? '' : spec.file ? `"${checkLaunchFile(spec.file)}"` : protocolLaunch(spec));

// ------------------------------------------------------------ the host

/**
 * @param {{machine: import('../backend.js').Machine, run: Run, env?: Record<string, string|undefined>, home?: string, files?: typeof fs.promises}} o
 *   env, home, files: this PC's environment, home folder and file system (tests pass temp ones)
 * @returns {PlaceHost & {readCapture: (relative: string|string[]) => Promise<Buffer>}}
 */
export function createWindowsHost({ run, env = process.env, home = os.homedir(), files = fs.promises }) {
  const cmd = commands(run);
  /** @param {string} script */
  const powershell = (script) => cmd.text(STUDIO_HOST_POWERSHELL_LOCAL, [...STUDIO_HOST_POWERSHELL_ARGS, encodePowerShell(script)]);
  const localAppData = () => env.LOCALAPPDATA || path.join(home, ...STUDIO_HOST_WINDOWS_LOCAL_APP_DATA);

  return {
    os: 'windows',
    remote: false,

    async listStudioProcesses() { return parseWindowsProcesses(await powershell(psList())); },

    async studioLogPlaces() { return parseLogPlaces(await powershell(psStudioLogPlaces())); },

    async fileExists(file) { return extractResult(await powershell(psFileExists(file))).exists === true; },

    async launch(spec) {
      const argument = windowsArgument(spec);
      if (STUDIO_LAUNCH_WINDOWS_VIA_WMI) {
        const started = extractResult(await powershell(psWmiLaunch(argument)));
        if (!started.exe) throw new Error(STUDIO_HOST_WINDOWS_NOT_INSTALLED_MESSAGE);
        if (started.code === 0 && started.pid > 0) return { pid: Number(started.pid) };
        // WMI unavailable: start it from here, detached.
        return { pid: await cmd.detached(String(started.exe), spec.startPage ? [] : [spec.file ? String(spec.file) : argument]) };
      }
      const exe = extractResult(await powershell(psStudioExe())).exe;
      if (!exe) throw new Error(STUDIO_HOST_WINDOWS_NOT_INSTALLED_MESSAGE);
      return { pid: await cmd.detached(String(exe), spec.startPage ? [] : [spec.file ? String(spec.file) : argument]) };
    },

    async stopStudio(pid, { file = null } = {}) {
      checkPid(pid);
      // STUDIO_CLOSE_ENDS_PLAY_CHILDREN: its test server and clients first; once it is gone they belong to no one.
      if (STUDIO_CLOSE_ENDS_PLAY_CHILDREN) {
        const children = await this.playChildren(pid).catch(() => []);
        if (children.length) await this.stopProcesses(children).catch(() => {});
      }
      const result = extractResult(await powershell(psStop(pid, file)));
      if (!result.ok) throw new Error(`process ${pid} is still running after Stop-Process`);
    },

    async playChildren(pid) {
      const p = checkPid(pid);
      return parseWindowsPlayChildren(await powershell(psProcessTree()), p);
    },

    async stopProcesses(pids) {
      if (!pids.length) return;
      if (!extractResult(await powershell(psStopAll(pids))).ok) throw new Error(`processes ${pids.join(', ')} are still running after Stop-Process`);
    },

    async writePlace(name, place) {
      checkPlaceName(name);
      const dir = path.join(localAppData(), PLACES_BELOW);
      await files.mkdir(dir, { recursive: true });
      const file = path.join(dir, name);
      if (Buffer.isBuffer(place)) await files.writeFile(`${file}.part`, place);
      else await files.copyFile(place.file, `${file}.part`);
      await files.rename(`${file}.part`, file);
      return { path: file };
    },

    async scanSignIn() { return powershell(psSignInScan()); },

    // From this PC's files (STUDIO_MCP_SETTING per account, 64a004e: a PC that signs into a new Roblox account gets
    // Studio's MCP server switched on there too; another machine's app does the same on its own).
    async readStudioAccount() {
      const under = (/** @type {string} */ below) => path.join(localAppData(), ...below.split('\\'));
      return readLocalAccount({ files, logs: under(LOGS_BELOW), settings: under(SETTINGS_BELOW), logName: new RegExp(STUDIO_HOST_SIGN_IN_LOG_NAME) });
    },

    // playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN: when Studio here last renewed its sign-in token.
    async tokenRenewedAt() {
      return readLocalTokenRenewal({ files, logs: path.join(localAppData(), ...LOGS_BELOW.split('\\')), logName: new RegExp(STUDIO_HOST_SIGN_IN_LOG_NAME) });
    },

    async writeAssistantSettings(userId, text) {
      await writeLocalSettings({ files, folder: path.join(localAppData(), ...SETTINGS_BELOW.split('\\')), userId, text });
    },

    // run_playtest's network option (PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE).
    async replicationLag(value = null) {
      return swapLocalReplicationLag({ files, file: path.join(localAppData(), ...GLOBAL_SETTINGS_BELOW.split('\\')), value });
    },

    async readCapture(relative) {
      return files.readFile(path.join(localAppData(), CAPTURE_BELOW, ...captureSegments(relative)));
    },
  };
}
