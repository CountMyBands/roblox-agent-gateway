// The real Windows place host (src/machines/hosts/windows.js), local and over
// ssh, against a fake runner: every command and PowerShell script must be
// exactly what v2's lib/place-hosts.js ran. Nothing here starts a process.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createWindowsHost, psInteractiveLaunch, parseLogPlaces, parseWindowsProcesses, psPlaceWrite, psStudioLogPlaces, eitherPattern,
  parseWindowsPlayChildren, psAssistantSettingsWrite, psProcessTree, psStopAll, psStudioAccount,
} from '../src/machines/hosts/windows.js';
import { processesShown, withLogPlaces } from '../src/machines/placeHost.js';
import { STUDIO_HOST_LOG_OPEN_PLACE_PATTERN, STUDIO_HOST_LOG_PROCESS_SLACK_SECONDS } from '../src/constants/launches.js';
import { base64Lines, protocolLaunch } from '../src/machines/hosts/common.js';
import { createFakeRunner } from '../src/machines/hosts/fakeRun.js';
import { parseSignInScan } from '../src/features/signIn/scan.js';

// What v2 ran, captured from lib/place-hosts.js with child_process faked
// (2026-12-04). "<script>" stands for the -EncodedCommand base64 of `script`.
const V2 = {
  "winLocal.list": [
    {
      "command": "powershell.exe",
      "args": [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        "<script>"
      ],
      "script": "$ErrorActionPreference='SilentlyContinue'\n$t=@{};foreach($p in (Get-Process RobloxStudioBeta)){$t[$p.Id]=$p.MainWindowTitle}\n$n=Get-Date\n$r=@(Get-CimInstance Win32_Process -Filter \"Name='RobloxStudioBeta.exe'\"|%{@{pid=[int]$_.ProcessId;session=[int]$_.SessionId;age=[int]($n-$_.CreationDate).TotalSeconds;commandLine=$_.CommandLine;title=$t[[int]$_.ProcessId]}})\n'GATEWAY_JSON:'+(ConvertTo-Json -Compress -InputObject $r)"
    }
  ],
  "winLocal.fileExists": [
    {
      "command": "powershell.exe",
      "args": [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        "<script>"
      ],
      "script": "$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('QzpcR2FtZXNcSXQncy5yYnhs'))\n'GATEWAY_JSON:'+(ConvertTo-Json -Compress -InputObject @{exists=[bool](Test-Path -LiteralPath $p -PathType Leaf)})"
    }
  ],
  "winLocal.launchPlace": [
    {
      "command": "powershell.exe",
      "args": [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        "<script>"
      ],
      "script": "$c=(Get-ItemProperty 'HKCU:\\Software\\Classes\\roblox-studio\\shell\\open\\command' -ErrorAction SilentlyContinue).'(default)'\n$e=if($c -match '^\"([^\"]+)\"'){$Matches[1]}else{''}\nif(-not $e){'GATEWAY_JSON:'+(ConvertTo-Json -Compress -InputObject @{exe=''});exit}\n$r=Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine=('\"'+$e+'\" '+[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('cm9ibG94LXN0dWRpbzoxK2xhdW5jaG1vZGU6ZWRpdCt0YXNrOkVkaXRQbGFjZStwbGFjZUlkOjUrdW5pdmVyc2VJZDo2')))} -ErrorAction SilentlyContinue\n'GATEWAY_JSON:'+(ConvertTo-Json -Compress -InputObject @{exe=$e;code=$(if($r){[int]$r.ReturnValue}else{-1});pid=$(if($r){[int]$r.ProcessId}else{0})})"
    }
  ],
  "winLocal.launchFile": [
    {
      "command": "powershell.exe",
      "args": [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        "<script>"
      ],
      "script": "$c=(Get-ItemProperty 'HKCU:\\Software\\Classes\\roblox-studio\\shell\\open\\command' -ErrorAction SilentlyContinue).'(default)'\n$e=if($c -match '^\"([^\"]+)\"'){$Matches[1]}else{''}\nif(-not $e){'GATEWAY_JSON:'+(ConvertTo-Json -Compress -InputObject @{exe=''});exit}\n$r=Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine=('\"'+$e+'\" '+[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('IkM6XEdhbWVzXEEgYi5yYnhsIg==')))} -ErrorAction SilentlyContinue\n'GATEWAY_JSON:'+(ConvertTo-Json -Compress -InputObject @{exe=$e;code=$(if($r){[int]$r.ReturnValue}else{-1});pid=$(if($r){[int]$r.ProcessId}else{0})})"
    }
  ],
  "winLocal.launchFallback": [
    {
      "command": "powershell.exe",
      "args": [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        "<script>"
      ],
      "script": "$c=(Get-ItemProperty 'HKCU:\\Software\\Classes\\roblox-studio\\shell\\open\\command' -ErrorAction SilentlyContinue).'(default)'\n$e=if($c -match '^\"([^\"]+)\"'){$Matches[1]}else{''}\nif(-not $e){'GATEWAY_JSON:'+(ConvertTo-Json -Compress -InputObject @{exe=''});exit}\n$r=Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine=('\"'+$e+'\" '+[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('IkM6XEdhbWVzXEEgYi5yYnhsIg==')))} -ErrorAction SilentlyContinue\n'GATEWAY_JSON:'+(ConvertTo-Json -Compress -InputObject @{exe=$e;code=$(if($r){[int]$r.ReturnValue}else{-1});pid=$(if($r){[int]$r.ProcessId}else{0})})"
    },
    {
      "command": "C:\\R\\RobloxStudioBeta.exe",
      "args": [
        "C:\\Games\\A b.rbxl"
      ]
    }
  ],
  "winLocal.stop": [
    {
      "command": "powershell.exe",
      "args": [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        "<script>"
      ],
      "script": "$ErrorActionPreference='SilentlyContinue'\nStop-Process -Id 321 -Force\nfor($i=0;$i -lt 20 -and (Get-Process -Id 321);$i++){Start-Sleep -Milliseconds 250}\n$gone=-not (Get-Process -Id 321)\nif($gone){Start-Sleep -Milliseconds 500}\n$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('QzpcVXNlcnNcbWVcQXBwRGF0YVxMb2NhbFxSQUdccGxhY2VzXGhhcmJvci0yMDI2MTIwNC0xMjAwMDAucmJ4bA=='))\nRemove-Item -LiteralPath $p,($p+'.lock') -Force -ErrorAction SilentlyContinue\n'GATEWAY_JSON:'+(ConvertTo-Json -Compress -InputObject @{ok=$gone})"
    }
  ],
  "winLocal.stopPlain": [
    {
      "command": "powershell.exe",
      "args": [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        "<script>"
      ],
      "script": "$ErrorActionPreference='SilentlyContinue'\nStop-Process -Id 321 -Force\nfor($i=0;$i -lt 20 -and (Get-Process -Id 321);$i++){Start-Sleep -Milliseconds 250}\n$gone=-not (Get-Process -Id 321)\nif($gone){Start-Sleep -Milliseconds 500}\n'GATEWAY_JSON:'+(ConvertTo-Json -Compress -InputObject @{ok=$gone})"
    }
  ],
  "winLocal.scan": [
    {
      "command": "powershell.exe",
      "args": [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        "<script>"
      ],
      "script": "$ErrorActionPreference='SilentlyContinue'\n$d=Join-Path $env:LOCALAPPDATA 'Roblox\\logs'\nGet-ChildItem -LiteralPath $d -File|?{$_.Name -match '_Studio_[A-Za-z0-9]+_last\\.log$'}|Sort-Object LastWriteTime -Descending|Select-Object -First 8|%{\n'LOG '+$_.Name\nSelect-String -LiteralPath $_.FullName -Pattern 'StudioKeyEvents\\] (show login dialog \\[start\\]|login \\[end\\]\\[success\\])'|Select-Object -Last 6|%{$l=$_.Line;$l.Substring(0,[Math]::Min(200,$l.Length))}}\n'GATEWAY_JSON:true'"
    }
  ],
  "winSsh.list": [
    {
      "command": "C:\\Windows\\System32\\OpenSSH\\ssh.exe",
      "args": [
        "-T",
        "igloo",
        "powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand <script>"
      ],
      "script": "$ErrorActionPreference='SilentlyContinue'\n$t=@{};foreach($p in (Get-Process RobloxStudioBeta)){$t[$p.Id]=$p.MainWindowTitle}\n$n=Get-Date\n$r=@(Get-CimInstance Win32_Process -Filter \"Name='RobloxStudioBeta.exe'\"|%{@{pid=[int]$_.ProcessId;session=[int]$_.SessionId;age=[int]($n-$_.CreationDate).TotalSeconds;commandLine=$_.CommandLine;title=$t[[int]$_.ProcessId]}})\n'GATEWAY_JSON:'+(ConvertTo-Json -Compress -InputObject $r)"
    }
  ],
  "winSsh.launch": [
    {
      "command": "C:\\Windows\\System32\\OpenSSH\\ssh.exe",
      "args": [
        "-T",
        "igloo",
        "powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand <script>"
      ],
      "script": "$ErrorActionPreference='Stop'\n$c=(Get-ItemProperty 'HKCU:\\Software\\Classes\\roblox-studio\\shell\\open\\command' -ErrorAction SilentlyContinue).'(default)'\n$e=if($c -match '^\"([^\"]+)\"'){$Matches[1]}else{''}\nif(-not $e -or -not (Test-Path -LiteralPath $e)){'GATEWAY_JSON:{\"error\":\"Roblox Studio is not installed for this user (no roblox-studio: protocol handler).\"}';exit}\nif(-not (Get-Process explorer -ErrorAction SilentlyContinue|?{$_.SessionId -gt 0})){'GATEWAY_JSON:{\"error\":\"Nobody is logged in to this PC''s desktop, so a Studio window would have nowhere to appear.\"}';exit}\n$n='StudioMCPGateway-Open-'+[guid]::NewGuid().ToString('N')\n$a=New-ScheduledTaskAction -Execute $e -Argument ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('cm9ibG94LXN0dWRpbzoxK2xhdW5jaG1vZGU6ZWRpdCt0YXNrOkVkaXRQbGFjZStwbGFjZUlkOjU=')))\n$u=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive\n$s=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)\nRegister-ScheduledTask -TaskName $n -Action $a -Principal $u -Settings $s -Force|Out-Null\ntry{Start-ScheduledTask -TaskName $n;Start-Sleep -Seconds 5}finally{Unregister-ScheduledTask -TaskName $n -Confirm:$false}\n'GATEWAY_JSON:{\"ok\":true}'"
    }
  ],
  "winSsh.write": [
    {
      "command": "C:\\Windows\\System32\\OpenSSH\\ssh.exe",
      "args": [
        "-T",
        "igloo",
        "powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand <script>"
      ],
      "script": "$ErrorActionPreference='Stop'\n$ProgressPreference='SilentlyContinue'\n$d=Join-Path $env:LOCALAPPDATA 'RAG\\places'\nNew-Item -ItemType Directory -Force -Path $d|Out-Null\nGet-ChildItem -LiteralPath $d -File -ErrorAction SilentlyContinue|?{$_.LastWriteTime -lt (Get-Date).AddDays(-3)}|Remove-Item -Force -ErrorAction SilentlyContinue\n$p=Join-Path $d ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('aGFyYm9yLTIwMjYxMjA0LTEyMDAwMC5yYnhs')))\n$f=[IO.File]::Create($p+'.part')\ntry{foreach($l in $input){if($l){$b=[Convert]::FromBase64String($l);$f.Write($b,0,$b.Length)}}}finally{$f.Close()}\nMove-Item -Force -LiteralPath ($p+'.part') -Destination $p\n'GATEWAY_JSON:'+(ConvertTo-Json -Compress -InputObject @{path=$p;size=(Get-Item -LiteralPath $p).Length})",
      "input": "YWJjZGVm\n"
    }
  ],
  "winSsh.capture": [
    {
      "command": "C:\\Windows\\System32\\OpenSSH\\ssh.exe",
      "args": [
        "-T",
        "igloo",
        "powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand <script>"
      ],
      "script": "$ErrorActionPreference='Stop'\n$p=Join-Path (Join-Path $env:LOCALAPPDATA 'Roblox\\tmp-capture-storage') ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('bWNwXHUtMVx3b2ItMS5tcDQ=')))\n$b=[IO.File]::ReadAllBytes($p)\n$s=[Console]::OpenStandardOutput()\n$s.Write($b,0,$b.Length)\n$s.Flush()"
    }
  ]
};

const SSH = 'C:\\Windows\\System32\\OpenSSH\\ssh.exe';
const local = { id: 'win', transport: { kind: /** @type {const} */ ('local'), command: 'C:\\x\\StudioMCP.exe', args: [] } };
const igloo = { id: 'igloo', transport: { kind: /** @type {const} */ ('ssh'), command: SSH, args: ['-T', 'igloo', '%LOCALAPPDATA%\\Roblox\\mcp.bat'] } };

/** A host over a fake runner. @param {*} answers @param {{remote?: boolean, env?: *, home?: string}} [o] */
function host(answers, { remote = false, env = { LOCALAPPDATA: 'C:\\nowhere' }, home } = {}) {
  const fake = createFakeRunner(answers);
  return { fake, host: createWindowsHost({ machine: remote ? igloo : local, remote, run: fake.run, env, ...(home ? { home } : {}) }) };
}

/** The call, with its encoded script swapped for "<script>" as in V2. @param {import('../src/machines/hosts/fakeRun.js').FakeCall} call */
function shape(call) {
  const args = call.args.map((a, i, all) => (all[i - 1] === '-EncodedCommand' ? '<script>' : a.replace(/-EncodedCommand \S+$/, '-EncodedCommand <script>')));
  return { command: call.command, args, ...(call.script !== null && /-EncodedCommand/.test(call.args.join(' ')) ? { script: call.script } : {}) };
}

/** @param {*} fake @param {string} key */
function assertV2(fake, key) {
  assert.deepEqual(fake.calls.map(shape), V2[key].map((/** @type {*} */ c) => ({ command: c.command, args: c.args, ...(c.script ? { script: c.script } : {}) })), key);
}

const ROWS = [
  { pid: 17308, session: 1, age: 120, title: 'My Obby - Roblox Studio', commandLine: '"C:\\Users\\me\\AppData\\Local\\Roblox\\Versions\\version-76e1a02649ad4f35\\RobloxStudioBeta.exe" -task EditPlace -universeId 33333333333 -placeId 111111111111111 -userid 1000000001 -parentPid 11876 -channel production' },
  { pid: 52928, session: 1, age: 5, title: '', commandLine: '"C:\\...\\RobloxStudioBeta.exe" roblox-studio:1+launchmode:edit+launchtime:1791405577818+task:EditPlace+placeId:22222222222222+universeId:33333333333+avatar+channel:' },
  { pid: 58192, session: 1, age: 9, title: 'C:\\Users\\me\\Documents\\My Games\\Old Game.rbxl - Old Game - Roblox Studio', commandLine: '"C:\\...\\RobloxStudioBeta.exe" "C:\\Users\\me\\Documents\\My Games\\Old Game.rbxl"' },
  { pid: 60000, session: 1, age: 1, title: null, commandLine: null },
  // The gateway's own local launch: neither the exe nor the file is quoted.
  { pid: 39340, session: 1, age: 3, title: null, commandLine: 'C:\\Users\\me\\AppData\\Local\\Roblox\\Versions\\v\\RobloxStudioBeta.exe C:\\Users\\me\\AppData\\Local\\Temp\\close-test.rbxlx' },
];

test('Windows: the process list runs v2\'s PowerShell, locally and over ssh, and parses real Studio command lines', async () => {
  const a = host([`noise\r\nGATEWAY_JSON:${JSON.stringify(ROWS)}\r\n`]);
  const procs = await a.host.listStudioProcesses();
  assertV2(a.fake, 'winLocal.list');
  assert.deepEqual(procs.map((p) => [p.pid, p.placeId, p.universeId, p.file, p.session, p.age]), [
    [17308, 111111111111111, 33333333333, null, 1, 120],
    [52928, 22222222222222, 33333333333, null, 1, 5],
    [58192, null, null, 'C:\\Users\\me\\Documents\\My Games\\Old Game.rbxl', 1, 9],
    [60000, null, null, null, 1, 1],
    [39340, null, null, 'C:\\Users\\me\\AppData\\Local\\Temp\\close-test.rbxlx', 1, 3],
  ]);
  assert.equal(procs[0].title, 'My Obby - Roblox Studio');
  assert.equal(procs[1].title, null);
  assert.equal(a.fake.calls[0].options.timeoutMs, undefined, 'the runner\'s own time limit (STUDIO_HOST_RUN_TIMEOUT_MS) applies');

  const b = host(['GATEWAY_JSON:[]'], { remote: true });
  assert.deepEqual(await b.host.listStudioProcesses(), []);
  assertV2(b.fake, 'winSsh.list');
  // Windows PowerShell collapses a one-element array to an object.
  assert.equal(parseWindowsProcesses(`GATEWAY_JSON:${JSON.stringify(ROWS[0])}`).length, 1);
  assert.throws(() => parseWindowsProcesses('Access denied'), /no result/);
});

test("STUDIO_CLOSE_MATCH_BY_LOG: each Studio's own log names its place (Second PC over SSH shows no titles and empty command lines)", async () => {
  // What Second PC answered on 2026-12-06 (read-only): two Studios opened from the Start Page.
  const answer = [{ pid: 18420, log: '0.749.0.7491426_20261204T115110Z_Studio_3165C_last.log', place: '100000000000001' }, { pid: 40212, log: '0.749.0.7491426_20261204T234419Z_Studio_E613E_last.log', place: '100000000000002' }, { pid: 9, log: null, place: null }, { pid: 10, log: 'x', place: 'C:/Users/me/Documents/Games/Ragdoll Physics.rbxlx' }];
  const a = host([`GATEWAY_JSON:${JSON.stringify(answer)}`], { remote: true });
  const logs = await a.host.studioLogPlaces();
  assert.deepEqual(logs, [
    { pid: 18420, log: '0.749.0.7491426_20261204T115110Z_Studio_3165C_last.log', placeId: 100000000000001, file: null },
    { pid: 40212, log: '0.749.0.7491426_20261204T234419Z_Studio_E613E_last.log', placeId: 100000000000002, file: null },
    { pid: 9, log: null, placeId: null, file: null },
    { pid: 10, log: 'x', placeId: null, file: 'C:/Users/me/Documents/Games/Ragdoll Physics.rbxlx' },
  ]);
  assert.match(a.fake.calls[0].args.join(' '), /ssh|-T/, 'over ssh');
  const script = psStudioLogPlaces();
  assert.equal(a.fake.calls[0].script, script);
  assert.ok(script.includes(STUDIO_HOST_LOG_OPEN_PLACE_PATTERN), "Studio's own open-place line");
  assert.match(script, new RegExp(`-le ${STUDIO_HOST_LOG_PROCESS_SLACK_SECONDS}\\}`), 'only a log named within the slack of its process start');
  assert.match(script, /\$_\.CreationDate\.ToUniversalTime\(\)/, "the machine's own clock on both sides");
  assert.doesNotMatch(script, /Stop-Process|Remove-Item|Set-Content|Out-File/, 'it only reads');
  assert.match(String.raw`[FLog::StudioKeyEvents] open place (identifier = 100000000000002) [start]`.match(new RegExp(STUDIO_HOST_LOG_OPEN_PLACE_PATTERN))?.[1] ?? '', /^100000000000002$/);
  assert.deepEqual(parseLogPlaces(`GATEWAY_JSON:${JSON.stringify(answer[0])}`).length, 1, 'one process: PowerShell answers an object');

  // Only processes that show nothing get a place from their log; the rest stay as their command line says.
  const procs = [
    { pid: 18420, age: 1, title: null, placeId: null, file: null },
    { pid: 40212, age: 1, title: null, placeId: null, file: null },
    { pid: 17308, age: 1, title: 'My Obby - Roblox Studio', placeId: 111, file: null },
  ];
  let asked = 0;
  const fakeHost = /** @type {*} */ ({ studioLogPlaces: async () => { asked++; return logs; } });
  const read = await withLogPlaces(fakeHost, procs);
  assert.deepEqual(read.procs.map((p) => [p.pid, p.placeId, /** @type {*} */ (p).placeFrom ?? null]), [[18420, 100000000000001, 'log'], [40212, 100000000000002, 'log'], [17308, 111, null]]);
  assert.equal(processesShown(read.procs), 'pid 18420: place 100000000000001 (from its log); pid 40212: place 100000000000002 (from its log); pid 17308: place 111');
  assert.equal((await withLogPlaces(fakeHost, [procs[2]])).procs[0], procs[2]);
  assert.equal(asked, 1, 'no log read when every process already shows its place');
  assert.deepEqual(await withLogPlaces(/** @type {*} */ ({}), procs), { procs, logProblem: null }, 'a host that cannot read logs (the Mac) is left as it was');
  const failing = await withLogPlaces(/** @type {*} */ ({ studioLogPlaces: async () => { throw new Error('ssh: timed out'); } }), procs);
  assert.equal(failing.logProblem, 'its Studio logs could not be read (ssh: timed out)');
});

test('Windows: fileExists sends the path as base64, never as code', async () => {
  const a = host(['GATEWAY_JSON:{"exists":true}', 'GATEWAY_JSON:{"exists":false}']);
  assert.equal(await a.host.fileExists("C:\\Games\\It's.rbxl"), true);
  assertV2(a.fake, 'winLocal.fileExists');
  assert.equal(await a.host.fileExists('C:\\Games\\Missing.rbxl'), false);
  assert.doesNotMatch(String(a.fake.calls[1].script), /Missing/);
});

test('Windows local launch: WMI Win32_Process Create, then a detached start when WMI fails', async () => {
  const ok = 'GATEWAY_JSON:{"exe":"C:\\\\R\\\\RobloxStudioBeta.exe","code":0,"pid":77}';
  const place = host([ok]);
  assert.deepEqual(await place.host.launch({ placeId: 5, universeId: 6 }, { background: true }), { pid: 77 });
  assertV2(place.fake, 'winLocal.launchPlace');

  const file = host([ok]);
  assert.deepEqual(await file.host.launch({ file: 'C:\\Games\\A b.rbxl' }, { background: true }), { pid: 77 });
  assertV2(file.fake, 'winLocal.launchFile');

  const fallback = host(['GATEWAY_JSON:{"exe":"C:\\\\R\\\\RobloxStudioBeta.exe","code":-1,"pid":0}', { pid: 4242 }]);
  assert.deepEqual(await fallback.host.launch({ file: 'C:\\Games\\A b.rbxl' }, { background: true }), { pid: 4242 });
  assertV2(fallback.fake, 'winLocal.launchFallback');
  assert.deepEqual(fallback.fake.calls[1].options, { detached: true }, 'its own process group, not waited for');

  const missing = host(['GATEWAY_JSON:{"exe":""}']);
  await assert.rejects(missing.host.launch({ placeId: 5 }, { background: true }), /Roblox Studio is not installed for this user \(no roblox-studio: protocol handler\)\./);
});

test('Windows over ssh: a launch is a one-shot Interactive scheduled task in the desktop session', async () => {
  const a = host(['GATEWAY_JSON:{"ok":true}'], { remote: true });
  assert.deepEqual(await a.host.launch({ placeId: 5 }, { background: true }), { pid: null });
  assertV2(a.fake, 'winSsh.launch');
  const nobody = host([`GATEWAY_JSON:${JSON.stringify({ error: "Nobody is logged in to this PC's desktop, so a Studio window would have nowhere to appear." })}`], { remote: true });
  await assert.rejects(nobody.host.launch({ file: 'C:\\Games\\A.rbxl' }, { background: true }), /Nobody is logged in/);
  assert.match(String(nobody.fake.calls[0].script), /New-ScheduledTaskAction -Execute \$e -Argument \(\[Text\.Encoding\]::UTF8\.GetString\(\[Convert\]::FromBase64String\('IkM6XEdhbWVzXEEucmJ4bCI='\)\)\)/, 'the quoted file, as base64');
});

test('Windows: nothing an agent typed reaches PowerShell as code', async () => {
  const a = host([]);
  await assert.rejects(a.host.launch({ placeId: /** @type {*} */ ('5;Remove-Item C:\\') }, { background: true }), /not a place id/);
  await assert.rejects(a.host.launch({ file: 'C:\\Games\\a" & calc & ".rbxl' }, { background: true }), /not a place file path/);
  await assert.rejects(a.host.stopStudio(/** @type {*} */ ('1; Stop-Computer')), /not a process id/);
  await assert.rejects(a.host.writePlace('..\\evil.rbxl', Buffer.from('x')), /not a place file name/);
  await assert.rejects(a.host.readCapture('mcp/../../secrets.txt'), /not a capture file path/);
  assert.equal(a.fake.calls.length, 0, 'nothing ran');
  assert.equal(protocolLaunch({ placeId: 5, universeId: 6 }), 'roblox-studio:1+launchmode:edit+task:EditPlace+placeId:5+universeId:6');
  assert.equal(protocolLaunch({ placeId: 5, universeId: null }), 'roblox-studio:1+launchmode:edit+task:EditPlace+placeId:5');
});

/** No Studio below the one stopped: psProcessTree's answer when the copy ran no multi-client test. */
const NO_TREE = 'GATEWAY_JSON:[]';
/** The calls without the process-tree look stopStudio makes first (STUDIO_CLOSE_ENDS_PLAY_CHILDREN). @param {*} fake */
const withoutTree = (fake) => ({ calls: fake.calls.filter((/** @type {*} */ c) => !/ParentProcessId/.test(String(c.script))) });

test('Windows: stopStudio forces the stop, waits, and deletes only a test copy and its lock', async () => {
  // v2's command, for a v3 copy (TEST_COPIES_FILE_ENDING): v2's names end .rbxl, v3's .v3.rbxl.
  const v2Copy = 'C:\\Users\\me\\AppData\\Local\\RAG\\places\\harbor-20261204-120000.rbxl';
  const v3Copy = 'C:\\Users\\me\\AppData\\Local\\RAG\\places\\harbor-20261204-120000.v3.rbxl';
  const b64 = (/** @type {string} */ t) => Buffer.from(t, 'utf8').toString('base64');
  const copy = host([NO_TREE, 'GATEWAY_JSON:{"ok":true}']);
  await copy.host.stopStudio(321, { file: v3Copy });
  assertV2({ calls: withoutTree(copy.fake).calls.map((/** @type {*} */ c) => ({ ...c, script: c.script == null ? c.script : String(c.script).replaceAll(b64(v3Copy), b64(v2Copy)) })) }, 'winLocal.stop');
  const old = host([NO_TREE, 'GATEWAY_JSON:{"ok":true}']);
  await old.host.stopStudio(321, { file: v2Copy });
  assert.doesNotMatch(String(withoutTree(old.fake).calls[0].script), /Remove-Item/, "v2's own copy is never deleted");
  const plain = host([NO_TREE, 'GATEWAY_JSON:{"ok":true}', NO_TREE, 'GATEWAY_JSON:{"ok":true}']);
  await plain.host.stopStudio(321);
  assertV2(withoutTree(plain.fake), 'winLocal.stopPlain');
  await plain.host.stopStudio(321, { file: 'C:\\Users\\me\\Games\\Hollow.rbxl' });
  assert.doesNotMatch(String(withoutTree(plain.fake).calls[1].script), /Remove-Item/, "the user's own place is never deleted");
  const stuck = host([NO_TREE, 'GATEWAY_JSON:{"ok":false}']);
  await assert.rejects(stuck.host.stopStudio(321), /process 321 is still running after Stop-Process/);
});

// the user 2026-12-07: home-pc and a Windows laptop take playtests too. A multi-client test's server and clients are
// Studios the copy started; the join check and close_studio need them on Windows as on the Mac.
const TREE = [
  { pid: 4, ppid: 0, studio: false, at: 1 },
  { pid: 500, ppid: 4, studio: true, at: 1000 }, // the copy
  { pid: 610, ppid: 500, studio: true, at: 2000 }, // its test server
  { pid: 620, ppid: 610, studio: true, at: 3000 }, // a player the server started
  { pid: 630, ppid: 610, studio: true, at: 3001 }, // another
  { pid: 640, ppid: 500, studio: false, at: 2100 }, // a crash handler: left alone
  { pid: 650, ppid: 640, studio: true, at: 2200 }, // below it: left alone
  { pid: 660, ppid: 500, studio: true, at: 900 }, // older than the copy: a reused pid whose parent died, never a child
  { pid: 700, ppid: 4, studio: true, at: 1500 }, // someone else's Studio
];
const treeAnswer = (rows) => `GATEWAY_JSON:${JSON.stringify(rows)}`;

test('Windows: playChildren walks ParentProcessId to every Studio the copy started, deepest first, and skips reused pids', async () => {
  assert.deepEqual(parseWindowsPlayChildren(treeAnswer(TREE), 500), [620, 630, 610]);
  assert.deepEqual(parseWindowsPlayChildren(treeAnswer(TREE), 700), []);
  // Windows PowerShell collapses a one-element array to an object.
  assert.deepEqual(parseWindowsPlayChildren(treeAnswer(TREE[0]), 4), []);
  const a = host([treeAnswer(TREE)], { remote: true });
  assert.deepEqual(await a.host.playChildren(500), [620, 630, 610]);
  assert.match(String(a.fake.calls[0].script), /Get-CimInstance Win32_Process/);
  assert.equal(a.fake.calls[0].command, SSH, 'over ssh on a remote PC');
  assert.match(psProcessTree(), /ParentProcessId/);
  assert.match(psProcessTree(), /RobloxStudioBeta\.exe/);
});

test('Windows: stopProcesses forces every pid and waits until all are gone; stopStudio ends the test Studios before the copy', async () => {
  assert.match(psStopAll([620, 630, 610]), /\$ids=@\(620,630,610\)\r?\nStop-Process -Id \$ids -Force/);
  assert.throws(() => psStopAll([Number('1; Remove-Item C:\\')]), /not a process id/);
  const stuck = host(['GATEWAY_JSON:{"ok":false}']);
  await assert.rejects(stuck.host.stopProcesses([620]), /processes 620 are still running after Stop-Process/);
  const none = host([]);
  await none.host.stopProcesses([]);
  assert.equal(none.fake.calls.length, 0);
  const a = host([treeAnswer(TREE), 'GATEWAY_JSON:{"ok":true}', 'GATEWAY_JSON:{"ok":true}'], { remote: true });
  await a.host.stopStudio(500);
  const scripts = a.fake.calls.map((/** @type {*} */ c) => String(c.script));
  assert.match(scripts[0], /ParentProcessId/);
  assert.match(scripts[1], /\$ids=@\(620,630,610\)/, 'its server and players first');
  assert.match(scripts[2], /Stop-Process -Id 500 -Force/, 'then the copy');
});

test('Windows over ssh: the Studio account and its MCP settings are read and written there (per-account MCP switch, 64a004e)', async () => {
  const settings = '{"mcp-server":{"enabled":false},"naïve":"ü"}';
  const read = host([
    'GATEWAY_JSON:{"userId":"user profile ID: 1234567","log":"0.749.0_20261207T100000Z_Studio_abc_last.log","settings64":null}',
    `GATEWAY_JSON:{"settings64":"${Buffer.from(settings, 'utf8').toString('base64')}"}`,
  ], { remote: true });
  assert.deepEqual(await read.host.readStudioAccount(), { userId: '1234567', log: '0.749.0_20261207T100000Z_Studio_abc_last.log', settings });
  assert.match(String(read.fake.calls[0].script), /\[IO\.File\]::Open\(\$f\.FullName,'Open','Read','ReadWrite,Delete'\)/, 'the log is read shared: Studio holds it open');
  assert.match(String(read.fake.calls[1].script), /1234567\.json/);
  const nobody = host(['GATEWAY_JSON:{"userId":null,"log":null,"settings64":null}'], { remote: true });
  assert.deepEqual(await nobody.host.readStudioAccount(), { userId: null, log: null, settings: null });
  assert.equal(nobody.fake.calls.length, 1);
  await assert.rejects(host(['oops'], { remote: true }).host.readStudioAccount(), /no result in output: oops/);
  await assert.rejects(host(['GATEWAY_JSON:true'], { remote: true }).host.readStudioAccount(), /the account check did not finish/);

  const write = host(['GATEWAY_JSON:true'], { remote: true });
  await write.host.writeAssistantSettings('1234567', settings);
  const call = write.fake.calls[0];
  assert.equal(Buffer.from(String(call.input).trim(), 'base64').toString('utf8'), settings, 'the file goes as base64 lines on stdin, never on the command line');
  assert.doesNotMatch(call.args.join(' '), /mcp-server/);
  const script = psAssistantSettingsWrite('1234567');
  assert.match(script, /foreach\(\$l in \$input\)/);
  assert.match(script, /Copy-Item -LiteralPath \$p -Destination \(\$p\+'\.gateway-backup'\)/, 'the old file kept beside it');
  assert.throws(() => psAssistantSettingsWrite("1'; Remove-Item C:\\"), /not a Roblox user id/);
  await assert.rejects(host(['GATEWAY_JSON:false'], { remote: true }).host.writeAssistantSettings('1234567', settings), /could not write .*1234567\.json on 'igloo'/);
  assert.match(psStudioAccount(), /Select-Object -First \d+/);
});

test('Windows: the sign-in scan reads the newest Studio logs and answers the raw lines', async () => {
  const lines = ['LOG 0.749.0_20261203T041306Z_Studio_7e943_last.log', '2026-12-03T04:13:07.867Z,1.0,ee7fe180,6,Info [FLog::StudioKeyEvents] show login dialog [start]', 'GATEWAY_JSON:true'].join('\r\n');
  const a = host([lines]);
  const out = await a.host.scanSignIn();
  assertV2(a.fake, 'winLocal.scan');
  assert.equal(out, lines);
  assert.deepEqual(parseSignInScan(out)[0].events, [{ at: Date.parse('2026-12-03T04:13:07.867Z'), kind: 'dialog' }]);
  assert.equal(eitherPattern('ab x', 'ab y'), 'ab (x|y)');
});

test('Windows over ssh: a test copy goes as base64 lines read through $input, size-checked', async () => {
  const answer = 'GATEWAY_JSON:{"path":"C:\\\\Users\\\\i\\\\AppData\\\\Local\\\\RAG\\\\places\\\\harbor-20261204-120000.rbxl","size":6}';
  const a = host([answer], { remote: true });
  assert.deepEqual(await a.host.writePlace('harbor-20261204-120000.rbxl', Buffer.from('abcdef')), { path: 'C:\\Users\\i\\AppData\\Local\\RAG\\places\\harbor-20261204-120000.rbxl' });
  assertV2(a.fake, 'winSsh.write');
  const call = a.fake.calls[0];
  assert.equal(String(call.input), 'YWJjZGVm\n');
  assert.equal(call.options.timeoutMs, 150_000, 'TEST_COPIES_DELIVER_TIMEOUT_MS');
  assert.equal(call.options.stallMs, 30_000, 'TEST_COPIES_DELIVER_STALL_MS');
  const script = psPlaceWrite('g.rbxl');
  assert.match(script, /foreach\(\$l in \$input\)/);
  assert.doesNotMatch(script, /OpenStandardInput|\[Console\]::In\b/);

  const short = host([answer.replace('"size":6', '"size":5')], { remote: true });
  await assert.rejects(short.host.writePlace('harbor-20261204-120000.rbxl', Buffer.from('abcdef')), /has 5 bytes, not 6/);
  const stalled = host([{ code: null, problem: 'the transfer stalled: 262144 of 9000000 bytes sent, nothing more taken for 30s', stderr: '#< CLIXML\r\n<Objs Version="1.1.0.1">' }], { remote: true });
  await assert.rejects(stalled.host.writePlace('harbor-20261204-120000.rbxl', Buffer.alloc(6)), (e) => e instanceof Error && e.message === 'the transfer stalled: 262144 of 9000000 bytes sent, nothing more taken for 30s');
});

test('Windows bytes travel as base64 lines that each decode on their own', () => {
  for (const size of [0, 1, 3, 48 * 1024 - 1, 48 * 1024, 48 * 1024 + 1, 1_000_003]) {
    const bytes = crypto.randomBytes(size);
    const lines = base64Lines(bytes).toString('ascii').split('\n').filter(Boolean);
    const back = Buffer.concat(lines.map((line) => Buffer.from(line, 'base64')));
    assert.ok(back.equals(bytes), `round trip of ${size} bytes`);
    for (const line of lines.slice(0, -1)) assert.ok(!line.includes('='), 'no padding before the last line');
  }
});

test('Windows over ssh: a capture file comes back as raw bytes', async () => {
  const a = host([{ stdout: Buffer.from([0, 1, 2, 255]) }], { remote: true });
  const bytes = await a.host.readCapture('mcp/u-1/wob-1.mp4');
  assertV2(a.fake, 'winSsh.capture');
  assert.deepEqual([...bytes], [0, 1, 2, 255]);
  assert.equal(a.fake.calls[0].options.binary, true);
  assert.equal(a.fake.calls[0].options.timeoutMs, 300_000, 'STUDIO_HOST_CAPTURE_READ_TIMEOUT_MS');
  const failed = host([{ code: 1, stdout: Buffer.alloc(0), stderr: 'Exception calling "ReadAllBytes": Could not find file\r\nline two\r\nline three\r\nline four' }], { remote: true });
  await assert.rejects(failed.host.readCapture(['mcp', 'x.mp4']), /^Error: line two line three line four$/);
});

test('Windows on this PC: test copies and captures are plain file reads and writes under %LOCALAPPDATA%', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'placehost-win-'));
  try {
    const a = host([], { env: { LOCALAPPDATA: dir } });
    const written = await a.host.writePlace('harbor-20261204-120000.rbxl', Buffer.from('place'));
    assert.equal(written.path, path.join(dir, 'RAG', 'places', 'harbor-20261204-120000.rbxl'));
    assert.equal(fs.readFileSync(written.path, 'utf8'), 'place');
    assert.equal(fs.existsSync(`${written.path}.part`), false);
    fs.mkdirSync(path.join(dir, 'Roblox', 'tmp-capture-storage', 'mcp'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Roblox', 'tmp-capture-storage', 'mcp', 'a.png'), 'png');
    assert.equal(String(await a.host.readCapture('mcp/a.png')), 'png');
    assert.equal(a.fake.calls.length, 0, 'no process for local files');
    // No LOCALAPPDATA: the home folder's AppData\Local.
    const b = host([], { env: {}, home: dir });
    assert.equal((await b.host.writePlace('x-20261204-120000.rbxl', Buffer.from('y'))).path, path.join(dir, 'AppData', 'Local', 'RAG', 'places', 'x-20261204-120000.rbxl'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Windows: failures say what the command said, a remote machine needs ssh arguments to reuse', async () => {
  const a = host([{ code: 255, stderr: 'ssh: connect to host igloo port 22: Connection timed out' }], { remote: true });
  await assert.rejects(a.host.listStudioProcesses(), /ssh: connect to host igloo port 22: Connection timed out/);
  const b = host([{ code: null, problem: 'timed out after 60s' }]);
  await assert.rejects(b.host.fileExists('C:\\a.rbxl'), /^Error: timed out after 60s$/);
  const c = host([{ code: 1, stdout: 'GATEWAY_JSON:{"exists":true}', stderr: 'warning' }]);
  assert.equal(await c.host.fileExists('C:\\a.rbxl'), true, 'a script that answered and then exited non-zero still answered');
  const d = host([{ code: 1 }]);
  await assert.rejects(d.host.listStudioProcesses(), /exited with code 1/);
  const fake = createFakeRunner([]);
  const noArgs = createWindowsHost({ machine: { id: 'igloo', transport: { kind: 'ssh', command: SSH, args: ['igloo'] } }, remote: true, run: fake.run });
  await assert.rejects(noArgs.listStudioProcesses(), /machine 'igloo' has no ssh arguments to reuse\./);
  assert.equal(fake.calls.length, 0);
});

test('Windows: Studio on its Start Page (STUDIO_USER_RESTART_START_PAGE) is started with no argument, never an empty one', () => {
  assert.doesNotMatch(psInteractiveLaunch(''), /-Argument/);
  assert.match(psInteractiveLaunch('"C:/a.rbxl"'), /New-ScheduledTaskAction -Execute \$e -Argument \(/);
});
