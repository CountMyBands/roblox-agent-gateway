// @ts-check
// A Windows machine's OS side, on this PC or over ssh. Every read is a
// PowerShell script sent as -EncodedCommand, answering one JSON line after
// the result marker.
//
//   - Local launches go through WMI (Win32_Process Create), so Studio is not
//     the gateway's child: a gateway restart does not take it down, and Task
//     Manager does not count it under the app. Without WMI it is started
//     detached instead.
//   - Over ssh everything lands in session 0, which has no desktop, so a
//     launch registers a one-shot Interactive scheduled task that Windows
//     runs in the logged-on user's desktop session, then removes it.
//   - A test copy goes over ssh's stdin as base64 lines: PowerShell over SSH
//     reads stdin only through $input. Its console host keeps its own reader
//     on a redirected stdin, and [Console]::OpenStandardInput() or
//     [Console]::In compete with it and stall past the first few KB.
//   - A multi-client test's server and clients are Studios the copy's Studio
//     started: found by ParentProcessId (each made after its parent, so a
//     reused pid is never taken for a child) and ended before the copy, as on
//     a Mac (STUDIO_CLOSE_ENDS_PLAY_CHILDREN). Stop-Process never ends a
//     process's children by itself.
//   - Studio's per-account settings (the MCP server switch) are read and
//     written over ssh too, so a PC that signs into a new account gets it on.
// v2: lib/place-hosts.js:124-176, 279-284, 318-336, 375-443.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RECORDINGS_CAPTURE_FOLDER_WINDOWS } from '../../constants/capture.js';
import {
  STUDIO_CLOSE_ENDS_PLAY_CHILDREN, STUDIO_HOST_CAPTURE_READ_TIMEOUT_MS, STUDIO_HOST_POWERSHELL_ARGS, STUDIO_HOST_POWERSHELL_LOCAL, STUDIO_HOST_POWERSHELL_REMOTE,
  STUDIO_HOST_LOG_OPEN_PLACE_PATTERN, STUDIO_HOST_LOG_PROCESS_SLACK_SECONDS, STUDIO_HOST_NOBODY_LOGGED_IN_MESSAGE, STUDIO_HOST_REMOTE_TASK_HOLD_SECONDS, STUDIO_HOST_REMOTE_TASK_PREFIX, STUDIO_HOST_SIGN_IN_LINE_CHARS,
  STUDIO_HOST_SIGN_IN_LINES, STUDIO_HOST_SIGN_IN_LOG_NAME, STUDIO_HOST_STOP_POLL_MS, STUDIO_HOST_STOP_SETTLE_MS, STUDIO_HOST_WINDOWS_LOCAL_APP_DATA,
  STUDIO_HOST_WINDOWS_NOT_INSTALLED_MESSAGE, STUDIO_HOST_WINDOWS_STOP_WAIT_MS, STUDIO_LAUNCH_WINDOWS_VIA_WMI, STUDIO_PATHS_WINDOWS_STUDIO_REGISTRY_KEY,
  STUDIO_PROCESS_NAMES,
} from '../../constants/launches.js';
import {
  SIGN_IN_ACCOUNT_LOG_HEAD_BYTES, SIGN_IN_ACCOUNT_PATTERN, SIGN_IN_ASSISTANT_SETTINGS_BACKUP_SUFFIX, SIGN_IN_ASSISTANT_SETTINGS_FOLDERS, SIGN_IN_LOG_FOLDERS,
  SIGN_IN_LOGS_TO_SCAN, SIGN_IN_PATTERNS_DIALOG, SIGN_IN_PATTERNS_SUCCESS,
} from '../../constants/signIn.js';
import { TEST_COPIES_DELIVER_STALL_MS, TEST_COPIES_DELIVER_TIMEOUT_MS, TEST_COPIES_MACHINE_FOLDER_PURGE_DAYS, TEST_COPIES_MACHINE_FOLDER_WINDOWS } from '../../constants/testCopies.js';
import {
  MACHINES_DISPLAY_KEEP_AWAKE_BEAT_MS, MACHINES_DISPLAY_KEEP_AWAKE_EXPIRE_MS, MACHINES_DISPLAY_KEEP_AWAKE_FILE_WINDOWS, MACHINES_DISPLAY_KEEP_AWAKE_FLAGS, MACHINES_DISPLAY_KEEP_AWAKE_POLL_MS,
  MACHINES_DISPLAY_KEEP_AWAKE_START_WAIT_MS, MACHINES_DISPLAY_LOGS_TO_SCAN, MACHINES_DISPLAY_PATTERN_OFF, MACHINES_DISPLAY_PATTERN_ON,
} from '../../constants/machines.js';
import {
  MARK, base64Lines, below, captureSegments, checkLaunchFile, checkPid, checkPlaceName, checkUserId, commands, encodePowerShell, extractResult, heldResult,
  placeFromCommandLine, protocolLaunch, psDecode, readLocalAccount, saidTrue, sshVia, userIdIn, writeLocalSettings, writtenPlace,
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
const POLLS = Math.round(STUDIO_HOST_WINDOWS_STOP_WAIT_MS / STUDIO_HOST_STOP_POLL_MS);
const LOG_NAME_TIME = String.raw`\d{8}T\d{6}`; // not-a-rule: the time in Studio's log names, yyyyMMddTHHmmss
/** Text for a PowerShell single-quoted literal. @param {string} text */
const psLiteral = (text) => text.replace(/'/g, "''");
/** A JSON error line the scripts print. @param {string} message */
const psError = (message) => `'${MARK}${psLiteral(JSON.stringify({ error: message }))}'`;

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
/** Studio's display off/on lines (MACHINES_DISPLAY_ASLEEP_SKIPS), as one pattern. */
export const DISPLAY_EVENTS = eitherPattern(MACHINES_DISPLAY_PATTERN_OFF, MACHINES_DISPLAY_PATTERN_ON);

// ------------------------------------------------------------ scripts

/** Studio processes with their session, age, command line and window title. */
export const psList = () => `$ErrorActionPreference='SilentlyContinue'
$t=@{};foreach($p in (Get-Process ${STUDIO_PROCESS})){$t[$p.Id]=$p.MainWindowTitle}
$n=Get-Date
$r=@(Get-CimInstance Win32_Process -Filter "Name='${STUDIO_PROCESS}.exe'"|%{@{pid=[int]$_.ProcessId;session=[int]$_.SessionId;age=[int]($n-$_.CreationDate).TotalSeconds;commandLine=$_.CommandLine;title=$t[[int]$_.ProcessId]}})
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
 * Register, start and remove a scheduled task that runs $e with the argument
 * as the logged-on user in their desktop session. Removing a task does not
 * stop the process it started. The principal is the token's own account:
 * over SSH $env:USERDOMAIN can read WORKGROUP, which maps to no account.
 * @param {string} argument
 */
export const psInteractiveLaunch = (argument) => `$ErrorActionPreference='Stop'
${PS_STUDIO_EXE}
if(-not $e -or -not (Test-Path -LiteralPath $e)){${psError(STUDIO_HOST_WINDOWS_NOT_INSTALLED_MESSAGE)};exit}
if(-not (Get-Process explorer -ErrorAction SilentlyContinue|?{$_.SessionId -gt 0})){${psError(STUDIO_HOST_NOBODY_LOGGED_IN_MESSAGE)};exit}
$n='${STUDIO_HOST_REMOTE_TASK_PREFIX}'+[guid]::NewGuid().ToString('N')
$a=New-ScheduledTaskAction -Execute $e${argument ? ` -Argument (${psDecode(argument)})` : ''}
$u=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive
$s=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName $n -Action $a -Principal $u -Settings $s -Force|Out-Null
try{Start-ScheduledTask -TaskName $n;Start-Sleep -Seconds ${STUDIO_HOST_REMOTE_TASK_HOLD_SECONDS}}finally{Unregister-ScheduledTask -TaskName $n -Confirm:$false}
'${MARK}{"ok":true}'`;

/**
 * Stop-Process -Force, then wait until it is gone; with a test copy, delete
 * the file and Studio's lock beside it too.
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
$gone=-not (Get-Process -Id ${p})
if($gone){Start-Sleep -Milliseconds ${STUDIO_HOST_STOP_SETTLE_MS}}${remove}
'${MARK}'+(ConvertTo-Json -Compress -InputObject @{ok=$gone})`;
}

/**
 * Stop-Process -Force on several processes, then wait until every one is gone.
 * @param {number[]} pids
 */
export function psStopAll(pids) {
  const list = pids.map(checkPid).join(',');
  return `$ErrorActionPreference='SilentlyContinue'
$ids=@(${list})
Stop-Process -Id $ids -Force
for($i=0;$i -lt ${POLLS} -and (Get-Process -Id $ids);$i++){Start-Sleep -Milliseconds ${STUDIO_HOST_STOP_POLL_MS}}
$gone=-not (Get-Process -Id $ids)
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
 * The Roblox account the newest Studio logs name and its AssistantSettings file, as JSON: {userId, log, settings64}
 * (the file's bytes as base64, so no console encoding touches them). Logs are read shared: Studio holds them open.
 */
export const psStudioAccount = () => `$ErrorActionPreference='SilentlyContinue'
$d=Join-Path $env:LOCALAPPDATA '${psLiteral(LOGS_BELOW)}'
$s=Join-Path $env:LOCALAPPDATA '${psLiteral(SETTINGS_BELOW)}'
$r=@{userId=$null;log=$null;settings64=$null}
foreach($f in @(Get-ChildItem -LiteralPath $d -File|?{$_.Name -match '${psLiteral(STUDIO_HOST_SIGN_IN_LOG_NAME)}'}|Sort-Object LastWriteTime -Descending|Select-Object -First ${SIGN_IN_LOGS_TO_SCAN})){
$h=[IO.File]::Open($f.FullName,'Open','Read','ReadWrite,Delete')
if(-not $h){continue}
try{$b=New-Object byte[] ${SIGN_IN_ACCOUNT_LOG_HEAD_BYTES};$n=$h.Read($b,0,$b.Length)}finally{$h.Close()}
$m=[regex]::Matches([Text.Encoding]::UTF8.GetString($b,0,$n),'${psLiteral(SIGN_IN_ACCOUNT_PATTERN)}')
if($m.Count -eq 0){continue}
$r.userId=$m[$m.Count-1].Value;$r.log=$f.Name
break}
'${MARK}'+(ConvertTo-Json -Compress -InputObject $r)`;

/**
 * An account's AssistantSettings file, base64: what psStudioAccount found it to be.
 * @param {string} userId
 */
export const psAssistantSettingsRead = (userId) => `$ErrorActionPreference='SilentlyContinue'
$p=Join-Path (Join-Path $env:LOCALAPPDATA '${psLiteral(SETTINGS_BELOW)}') '${checkUserId(userId)}.json'
'${MARK}'+(ConvertTo-Json -Compress -InputObject @{settings64=$(if(Test-Path -LiteralPath $p -PathType Leaf){[Convert]::ToBase64String([IO.File]::ReadAllBytes($p))}else{$null})})`;

/**
 * An account's Assistant settings come in on stdin as base64 lines: the old file is copied beside it first, then the
 * new one replaces it in one move.
 * @param {string} userId
 */
export const psAssistantSettingsWrite = (userId) => `$ErrorActionPreference='Stop'
$d=Join-Path $env:LOCALAPPDATA '${psLiteral(SETTINGS_BELOW)}'
New-Item -ItemType Directory -Force -Path $d|Out-Null
$p=Join-Path $d '${checkUserId(userId)}.json'
if(Test-Path -LiteralPath $p){Copy-Item -LiteralPath $p -Destination ($p+'${psLiteral(SIGN_IN_ASSISTANT_SETTINGS_BACKUP_SUFFIX)}') -Force}
$f=[IO.File]::Create($p+'.part')
try{foreach($l in $input){if($l){$b=[Convert]::FromBase64String($l);$f.Write($b,0,$b.Length)}}}finally{$f.Close()}
Move-Item -Force -LiteralPath ($p+'.part') -Destination $p
'${MARK}true'`;

/**
 * psStudioAccount's answer, then the settings file's: the account, the log that named it, and its settings text.
 * @param {string} stdout @returns {{userId: string|null, log: string|null}}
 */
export function parseWindowsAccount(stdout) {
  const raw = extractResult(stdout);
  if (!raw || typeof raw !== 'object') throw new Error(`the account check did not finish: ${String(stdout ?? '').slice(0, 200)}`); // not-a-rule: characters quoted
  return { userId: userIdIn(raw.userId), log: raw.log ? String(raw.log) : null };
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

/**
 * MACHINES_DISPLAY_ASLEEP_SKIPS: how many Studios run (`STUDIOS <n>`), then each newest log's last display line, as
 * `LOG <name>` and the line (features read it with machines/display.js parseDisplayScan).
 */
export const psDisplayScan = () => `$ErrorActionPreference='SilentlyContinue'
'STUDIOS '+@(Get-Process ${STUDIO_PROCESS}).Count
$d=Join-Path $env:LOCALAPPDATA '${psLiteral(LOGS_BELOW)}'
Get-ChildItem -LiteralPath $d -File|?{$_.Name -match '${psLiteral(STUDIO_HOST_SIGN_IN_LOG_NAME)}'}|Sort-Object LastWriteTime -Descending|Select-Object -First ${MACHINES_DISPLAY_LOGS_TO_SCAN}|%{
'LOG '+$_.Name
Select-String -LiteralPath $_.FullName -Pattern '${psLiteral(DISPLAY_EVENTS)}'|Select-Object -Last 1|%{$l=$_.Line;$l.Substring(0,[Math]::Min(${STUDIO_HOST_SIGN_IN_LINE_CHARS},$l.Length))}}
'${MARK}true'`;

/** MACHINES_DISPLAY_KEEP_AWAKE: the display request itself; $r is not 0 when Windows took it. */
const PS_KEEP_DISPLAY_ON = `Add-Type -Namespace RagDisplay -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'
$r=[RagDisplay.Power]::SetThreadExecutionState([uint32]${MACHINES_DISPLAY_KEEP_AWAKE_FLAGS})`;

/**
 * MACHINES_DISPLAY_KEEP_AWAKE on this PC (the gateway runs in the user's session): the request, {ok}, then its input
 * read to the end; the request ends with it.
 */
export const psDisplayHold = () => `$ErrorActionPreference='Stop'
try{${PS_KEEP_DISPLAY_ON}}catch{'${MARK}'+(ConvertTo-Json -Compress -InputObject @{ok=$false;error=$_.Exception.Message});exit}
'${MARK}'+(ConvertTo-Json -Compress -InputObject @{ok=($r -ne 0)})
foreach($l in $input){}`;

const HOLD_BELOW = below(MACHINES_DISPLAY_KEEP_AWAKE_FILE_WINDOWS, LOCAL_APP_DATA);
const STATUS_POLL_MS = 250; // not-a-rule: how often the start script looks for the helper's status file

/**
 * MACHINES_DISPLAY_KEEP_AWAKE on a PC over ssh: the helper that runs in the logged-on user's session. It makes the
 * request, writes ok/refused/error to the status file, and keeps it while the heartbeat file is fresh. One per session.
 */
export const psDisplayHelper = () => `$ErrorActionPreference='Stop'
$f=Join-Path $env:LOCALAPPDATA '${psLiteral(HOLD_BELOW)}'
$s=$f+'.status'
$m=New-Object Threading.Mutex($false,'Local\\RagDisplayHold')
if(-not $m.WaitOne(0)){Set-Content -LiteralPath $s -Value 'ok';exit}
try{${PS_KEEP_DISPLAY_ON}
Set-Content -LiteralPath $s -Value $(if($r -ne 0){'ok'}else{'Windows refused the display request'})
while((Test-Path -LiteralPath $f) -and ((Get-Date)-(Get-Item -LiteralPath $f).LastWriteTime).TotalMilliseconds -lt ${MACHINES_DISPLAY_KEEP_AWAKE_EXPIRE_MS}){Start-Sleep -Milliseconds ${MACHINES_DISPLAY_KEEP_AWAKE_POLL_MS}}
}catch{Set-Content -LiteralPath $s -Value $_.Exception.Message}finally{$m.ReleaseMutex()}`;

/**
 * Starts psDisplayHelper in the logged-on user's session, windowless (conhost --headless), through a one-shot
 * Interactive scheduled task as psInteractiveLaunch does, with a fresh heartbeat; answers {ok, error} from its status.
 */
export const psDisplayHelperStart = () => `$ErrorActionPreference='Stop'
if(-not (Get-Process explorer -ErrorAction SilentlyContinue|?{$_.SessionId -gt 0})){${psError(STUDIO_HOST_NOBODY_LOGGED_IN_MESSAGE)};exit}
$f=Join-Path $env:LOCALAPPDATA '${psLiteral(HOLD_BELOW)}'
$s=$f+'.status'
$p=$f+'.ps1'
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $f)|Out-Null
Set-Content -LiteralPath $p -Value (${psDecode(psDisplayHelper())}) -Encoding UTF8
Set-Content -LiteralPath $f -Value ''
Remove-Item -LiteralPath $s -Force -ErrorAction SilentlyContinue
$n='${STUDIO_HOST_REMOTE_TASK_PREFIX}'+[guid]::NewGuid().ToString('N')
$a=New-ScheduledTaskAction -Execute 'conhost.exe' -Argument ('--headless powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "'+$p+'"')
$u=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive
$o=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName $n -Action $a -Principal $u -Settings $o -Force|Out-Null
try{Start-ScheduledTask -TaskName $n;Start-Sleep -Seconds ${STUDIO_HOST_REMOTE_TASK_HOLD_SECONDS}}finally{Unregister-ScheduledTask -TaskName $n -Confirm:$false}
$w=0;while(-not (Test-Path -LiteralPath $s) -and $w -lt ${MACHINES_DISPLAY_KEEP_AWAKE_START_WAIT_MS}){Start-Sleep -Milliseconds ${STATUS_POLL_MS};$w+=${STATUS_POLL_MS}}
$t=if(Test-Path -LiteralPath $s){(Get-Content -LiteralPath $s -Raw).Trim()}else{'the helper did not start'}
'${MARK}'+(ConvertTo-Json -Compress -InputObject @{ok=($t -eq 'ok');error=$(if($t -eq 'ok'){$null}else{$t})})`;

/**
 * Waits one MACHINES_DISPLAY_KEEP_AWAKE_BEAT_MS, or until signal aborts; true when it is time for the next heartbeat.
 * @param {AbortSignal} signal @returns {Promise<boolean>}
 */
const realBeat = (signal) => new Promise((resolve) => {
  if (signal.aborted) { resolve(false); return; }
  const stop = () => { clearTimeout(timer); resolve(false); };
  const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(true); }, MACHINES_DISPLAY_KEEP_AWAKE_BEAT_MS);
  signal.addEventListener('abort', stop, { once: true });
});

/**
 * The heartbeat for psDisplayHelper, as a cmd command (cheaper than PowerShell): freshened, or deleted to end it. No
 * redirection: the ssh user's shell may be PowerShell, which refuses cmd's `>nul` (seen on home).
 */
export const cmdDisplayBeat = () => `cmd /d /c copy /y nul "%LOCALAPPDATA%\\${HOLD_BELOW}"`;
/** @see cmdDisplayBeat */
export const cmdDisplayRelease = () => `cmd /d /c del /q "%LOCALAPPDATA%\\${HOLD_BELOW}"`;

/**
 * A test copy's bytes come in on stdin as base64 lines (base64Lines).
 * Copies older than a few days go first.
 * @param {string} name
 */
export const psPlaceWrite = (name) => `$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$d=Join-Path $env:LOCALAPPDATA '${psLiteral(PLACES_BELOW)}'
New-Item -ItemType Directory -Force -Path $d|Out-Null
Get-ChildItem -LiteralPath $d -File -ErrorAction SilentlyContinue|?{$_.LastWriteTime -lt (Get-Date).AddDays(-${TEST_COPIES_MACHINE_FOLDER_PURGE_DAYS})}|Remove-Item -Force -ErrorAction SilentlyContinue
$p=Join-Path $d (${psDecode(checkPlaceName(name))})
$f=[IO.File]::Create($p+'.part')
try{foreach($l in $input){if($l){$b=[Convert]::FromBase64String($l);$f.Write($b,0,$b.Length)}}}finally{$f.Close()}
Move-Item -Force -LiteralPath ($p+'.part') -Destination $p
'${MARK}'+(ConvertTo-Json -Compress -InputObject @{path=$p;size=(Get-Item -LiteralPath $p).Length})`;

/**
 * A capture file's bytes, straight to stdout, untouched by PowerShell's text encoding.
 * @param {string[]} segments
 */
export const psCaptureRead = (segments) => `$ErrorActionPreference='Stop'
$p=Join-Path (Join-Path $env:LOCALAPPDATA '${psLiteral(CAPTURE_BELOW)}') (${psDecode(segments.join('\\'))})
$b=[IO.File]::ReadAllBytes($p)
$s=[Console]::OpenStandardOutput()
$s.Write($b,0,$b.Length)
$s.Flush()`;

/**
 * How a PowerShell script runs on a Windows machine over its ssh link, the
 * way every script here does: `powershell <STUDIO_HOST_POWERSHELL_ARGS>
 * <encoded script>` as the remote command, which reads the same whether that
 * machine's OpenSSH default shell is cmd or PowerShell (no quotes, no
 * special characters). For other features' scripts (the Rojo plugin install).
 * @param {import('../backend.js').Machine} machine @returns {(script: string) => [string, string[]]}
 */
export function powershellVia(machine) {
  const ssh = sshVia(machine);
  return (script) => ssh(`${STUDIO_HOST_POWERSHELL_REMOTE} ${[...STUDIO_HOST_POWERSHELL_ARGS, encodePowerShell(script)].join(' ')}`);
}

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
    ...placeFromCommandLine(windowsArguments(p.commandLine)),
  })).filter((p) => Number.isInteger(p.pid) && p.pid > 0);
}

/** What Studio is started with: the quoted file, or the roblox-studio: link. @param {PlaceSpec} spec */
const windowsArgument = (spec) => (spec.startPage ? '' : spec.file ? `"${checkLaunchFile(spec.file)}"` : protocolLaunch(spec));

// ------------------------------------------------------------ the host

/**
 * @param {{machine: import('../backend.js').Machine, remote: boolean, run: Run, env?: Record<string, string|undefined>, home?: string, files?: typeof fs.promises}} o
 *   env, home, files: this PC's environment, home folder and file system (local machines; tests pass temp ones)
 * @returns {PlaceHost & {readCapture: (relative: string|string[]) => Promise<Buffer>}}
 */
export function createWindowsHost({ machine, remote, run, env = process.env, home = os.homedir(), files = fs.promises }) {
  const cmd = commands(run);
  const ssh = remote ? sshVia(machine) : null;
  /** @param {string} script */
  const encoded = (script) => [...STUDIO_HOST_POWERSHELL_ARGS, encodePowerShell(script)];
  /** @param {string} script @param {import('./common.js').RunOptions} [o] @returns {[string, string[], import('./common.js').RunOptions]} */
  const powershellCall = (script, o = {}) => {
    if (!ssh) return [STUDIO_HOST_POWERSHELL_LOCAL, encoded(script), o];
    const [command, args] = ssh(`${STUDIO_HOST_POWERSHELL_REMOTE} ${encoded(script).join(' ')}`);
    return [command, args, o];
  };
  /** @param {string} script */
  const powershell = (script) => cmd.text(...powershellCall(script));
  const localAppData = () => env.LOCALAPPDATA || path.join(home, ...STUDIO_HOST_WINDOWS_LOCAL_APP_DATA);

  return {
    os: 'windows',
    remote,

    async listStudioProcesses() { return parseWindowsProcesses(await powershell(psList())); },

    async studioLogPlaces() { return parseLogPlaces(await powershell(psStudioLogPlaces())); },

    async fileExists(file) { return extractResult(await powershell(psFileExists(file))).exists === true; },

    async launch(spec) {
      const argument = windowsArgument(spec);
      if (remote) {
        const result = extractResult(await powershell(psInteractiveLaunch(argument)));
        if (result.error) throw new Error(result.error);
        return { pid: null };
      }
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

    async writePlace(name, bytes) {
      checkPlaceName(name);
      if (!remote) {
        const dir = path.join(localAppData(), PLACES_BELOW);
        await files.mkdir(dir, { recursive: true });
        const file = path.join(dir, name);
        await files.writeFile(`${file}.part`, bytes);
        await files.rename(`${file}.part`, file);
        return { path: file };
      }
      const [command, args] = powershellCall(psPlaceWrite(name));
      const out = await cmd.text(command, args, { input: base64Lines(bytes), timeoutMs: TEST_COPIES_DELIVER_TIMEOUT_MS, stallMs: TEST_COPIES_DELIVER_STALL_MS });
      return writtenPlace(out, bytes);
    },

    async scanSignIn() { return powershell(psSignInScan()); },

    async scanDisplay() { return powershell(psDisplayScan()); },

    // MACHINES_DISPLAY_KEEP_AWAKE. Here the gateway is in the user's session, so a held PowerShell makes the request; over
    // ssh (session 0, whose request Windows ignores) a helper starts in the user's session and lives on a heartbeat.
    async holdDisplay(signal, { beat = realBeat } = {}) {
      if (!remote) {
        const [command, args] = powershellCall(psDisplayHold());
        return heldResult(await cmd.held(command, args, signal));
      }
      const via = /** @type {(c: string) => [string, string[]]} */ (ssh);
      /** @type {*} */
      let started = null;
      try { started = extractResult(await powershell(psDisplayHelperStart())); } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
      if (started?.error || started?.ok !== true) {
        await cmd.text(...via(cmdDisplayRelease())).catch(() => '');
        return { ok: false, error: String(started?.error || 'the helper did not start') };
      }
      try {
        while (!signal.aborted && await beat(signal)) await cmd.text(...via(cmdDisplayBeat())).catch(() => '');
      } finally {
        await cmd.text(...via(cmdDisplayRelease())).catch(() => '');
      }
      return { ok: true, error: null };
    },

    // On this PC from its files; on a remote PC over ssh (STUDIO_MCP_SETTING per account, 64a004e: a PC that signs
    // into a new Roblox account gets Studio's MCP server switched on there too).
    async readStudioAccount() {
      if (remote) {
        const { userId, log } = parseWindowsAccount(await powershell(psStudioAccount()));
        if (!userId) return { userId: null, log: null, settings: null };
        const file = extractResult(await powershell(psAssistantSettingsRead(userId)));
        return { userId, log, settings: file?.settings64 ? Buffer.from(String(file.settings64), 'base64').toString('utf8') : null };
      }
      const under = (/** @type {string} */ below) => path.join(localAppData(), ...below.split('\\'));
      return readLocalAccount({ files, logs: under(LOGS_BELOW), settings: under(SETTINGS_BELOW), logName: new RegExp(STUDIO_HOST_SIGN_IN_LOG_NAME) });
    },

    async writeAssistantSettings(userId, text) {
      if (remote) {
        const [command, args] = powershellCall(psAssistantSettingsWrite(userId));
        if (!saidTrue(await cmd.text(command, args, { input: base64Lines(Buffer.from(text, 'utf8')) }))) throw new Error(`could not write ${SETTINGS_FOLDER_WINDOWS}\\${userId}.json on '${machine.id}'`);
        return;
      }
      await writeLocalSettings({ files, folder: path.join(localAppData(), ...SETTINGS_BELOW.split('\\')), userId, text });
    },

    async readCapture(relative) {
      const segments = captureSegments(relative);
      if (!remote) return files.readFile(path.join(localAppData(), CAPTURE_BELOW, ...segments));
      return cmd.bytes(...powershellCall(psCaptureRead(segments), { timeoutMs: STUDIO_HOST_CAPTURE_READ_TIMEOUT_MS }));
    },
  };
}
