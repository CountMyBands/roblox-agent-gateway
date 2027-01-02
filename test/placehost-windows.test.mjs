// The real Windows place host (src/machines/hosts/windows.js), on this PC,
// against a fake runner: every command and PowerShell script must be exactly
// what v2's lib/place-hosts.js ran locally. Nothing here starts a process.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createWindowsHost, parseLogPlaces, parseWindowsProcesses, psStudioLogPlaces, eitherPattern,
  parseWindowsPlayChildren, psProcessTree, psStopAll,
} from '../src/machines/hosts/windows.js';
import { processesShown, withLogPlaces } from '../src/machines/placeHost.js';
import { STUDIO_HOST_LOG_OPEN_PLACE_PATTERN, STUDIO_HOST_LOG_PROCESS_SLACK_SECONDS } from '../src/constants/launches.js';
import { placeFromCommandLine, protocolLaunch } from '../src/machines/hosts/common.js';
import { parseProcessRole } from '../src/features/launch/processMatch.js';
import { createFakeRunner } from '../src/machines/hosts/fakeRun.js';
import { parseSignInScan } from '../src/features/signIn/scan.js';

// What v2 ran, captured from lib/place-hosts.js with child_process faked
// (2026-12-04), plus v3's exited processes (an exited one is gone) and the memory each holds. "<script>" stands for the -EncodedCommand base64 of `script`.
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
      "script": "$ErrorActionPreference='SilentlyContinue'\n$t=@{};$x=@{};foreach($p in (Get-Process RobloxStudioBeta)){$t[$p.Id]=$p.MainWindowTitle;if($p.HasExited){$x[$p.Id]=$true}}\n$n=Get-Date;$o=Get-CimInstance Win32_OperatingSystem;$f=$(if($o){[long]$o.FreeVirtualMemory*1024})\n$r=@(Get-CimInstance Win32_Process -Filter \"Name='RobloxStudioBeta.exe'\"|?{-not $x[[int]$_.ProcessId]}|%{@{pid=[int]$_.ProcessId;session=[int]$_.SessionId;age=[int]($n-$_.CreationDate).TotalSeconds;commandLine=$_.CommandLine;title=$t[[int]$_.ProcessId];mem=[long]$_.PageFileUsage*1024;memFree=$f}})\n'GATEWAY_JSON:'+(ConvertTo-Json -Compress -InputObject $r)"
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
      "script": "$ErrorActionPreference='SilentlyContinue'\nStop-Process -Id 321 -Force\nfor($i=0;$i -lt 20 -and (Get-Process -Id 321);$i++){Start-Sleep -Milliseconds 250}\n$gone=-not (Get-Process -Id 321|?{-not $_.HasExited})\nif($gone){Start-Sleep -Milliseconds 500}\n$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('QzpcVXNlcnNcbWVcQXBwRGF0YVxMb2NhbFxSQUdccGxhY2VzXGhhcmJvci0yMDI2MTIwNC0xMjAwMDAucmJ4bA=='))\nRemove-Item -LiteralPath $p,($p+'.lock') -Force -ErrorAction SilentlyContinue\n'GATEWAY_JSON:'+(ConvertTo-Json -Compress -InputObject @{ok=$gone})"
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
      "script": "$ErrorActionPreference='SilentlyContinue'\nStop-Process -Id 321 -Force\nfor($i=0;$i -lt 20 -and (Get-Process -Id 321);$i++){Start-Sleep -Milliseconds 250}\n$gone=-not (Get-Process -Id 321|?{-not $_.HasExited})\nif($gone){Start-Sleep -Milliseconds 500}\n'GATEWAY_JSON:'+(ConvertTo-Json -Compress -InputObject @{ok=$gone})"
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
};

/** A host over a fake runner. @param {*} answers @param {{env?: *, home?: string}} [o] */
function host(answers, { env = { LOCALAPPDATA: 'C:\\nowhere' }, home } = {}) {
  const fake = createFakeRunner(answers);
  return { fake, host: createWindowsHost({ run: fake.run, env, ...(home ? { home } : {}) }) };
}

/** The call, with its encoded script swapped for "<script>" as in V2. @param {import('../src/machines/hosts/fakeRun.js').FakeCall} call */
function shape(call) {
  const args = call.args.map((a, i, all) => (all[i - 1] === '-EncodedCommand' ? '<script>' : a));
  return { command: call.command, args, ...(call.args.includes('-EncodedCommand') ? { script: call.script } : {}) };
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

test('Windows: the process list runs v2\'s PowerShell and parses real Studio command lines', async () => {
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

  const b = host(['GATEWAY_JSON:[]']);
  assert.deepEqual(await b.host.listStudioProcesses(), []);
  // Windows PowerShell collapses a one-element array to an object.
  assert.equal(parseWindowsProcesses(`GATEWAY_JSON:${JSON.stringify(ROWS[0])}`).length, 1);
  assert.throws(() => parseWindowsProcesses('Access denied'), /no result/);
  const [sized] = parseWindowsProcesses(`GATEWAY_JSON:${JSON.stringify([{ ...ROWS[0], mem: 5000, memFree: 0 }])}`);
  assert.deepEqual([sized.mem, sized.memFree], [5000, 0], 'what it holds and what the PC has left');
});

test('Windows: a Studio that relaunched itself after updating names its place file in -launchIntentString', () => {
  // The real command line of a test copy whose Studio updated on start: close_studio found no process with the copy's
  // file, answered "already closed" and forgot the copy while it kept running.
  const copy = 'C:\\Users\\me\\AppData\\Local\\RAG\\places\\harbor-20261218-175647.v3.rbxl';
  const json = JSON.stringify({ task: 'EditFile', localplacefile: copy });
  const relaunched = `"C:\\Users\\me\\AppData\\Local\\Roblox\\Versions\\version-f4c79f07a7ec40d0\\RobloxStudioBeta.exe" -startEvent www.roblox.com/robloxQTStudioStartedEvent -launchIntentString "${json.replace(/"/g, '\\"')}"  -parentPid 3624 -parentSessionGuid 4D06469C-9705-4320-AB05-1738C37D708D`;
  const [proc] = parseWindowsProcesses(`GATEWAY_JSON:${JSON.stringify([{ pid: 11820, session: 1, age: 60, title: null, commandLine: relaunched }])}`);
  assert.equal(proc.file, copy);
  // An edit Studio with its place, never a Start Page.
  assert.deepEqual([parseProcessRole(proc).role, parseProcessRole(proc).startPage], ['edit', false]);
  assert.equal(parseProcessRole({ ...proc, file: null }).startPage, false, 'its task alone says it is no Start Page');
  // The same argument as Studio's own log prints it (unescaped for the command line), and the Mac form.
  assert.equal(placeFromCommandLine(`RobloxStudioBeta.exe -launchIntentString ${json} -parentPid 3624`).file, copy);
  const mac = '/Users/me/.rag/places/harbor-20261218-175647.v3.rbxl';
  assert.equal(placeFromCommandLine(`-launchIntentString ${JSON.stringify({ task: 'EditFile', localplacefile: mac })}`).file, mac);
  // A multi-client test's server and players name their file with / on Windows, bare.
  assert.equal(placeFromCommandLine('C:\\Roblox\\RobloxStudioBeta.exe -task StartClient -localProjectFile C:/Users/me/AppData/Local/RAG/places/harbor-20261218-175647.v3.rbxl -editpid 12 -instanceId StudioPlayer_0').file, 'C:/Users/me/AppData/Local/RAG/places/harbor-20261218-175647.v3.rbxl');
  // An intent that names no place file leaves the other forms to answer.
  assert.equal(placeFromCommandLine(`-launchIntentString {"task":"EditPlace"} -placeId 5`).file, null);
});

test("STUDIO_CLOSE_MATCH_BY_LOG: each Studio's own log names its place (a PC that shows no titles and empty command lines)", async () => {
  // What Kim's PC answered on 2026-12-06 (read-only): two Studios opened from the Start Page.
  const answer = [{ pid: 18420, log: '0.749.0.7491426_20261204T115110Z_Studio_3165C_last.log', place: '100000000000001' }, { pid: 40212, log: '0.749.0.7491426_20261204T234419Z_Studio_E613E_last.log', place: '100000000000002' }, { pid: 9, log: null, place: null }, { pid: 10, log: 'x', place: 'C:/Users/me/Documents/Games/Ragdoll Physics.rbxlx' }];
  const a = host([`GATEWAY_JSON:${JSON.stringify(answer)}`]);
  const logs = await a.host.studioLogPlaces();
  assert.deepEqual(logs, [
    { pid: 18420, log: '0.749.0.7491426_20261204T115110Z_Studio_3165C_last.log', placeId: 100000000000001, file: null },
    { pid: 40212, log: '0.749.0.7491426_20261204T234419Z_Studio_E613E_last.log', placeId: 100000000000002, file: null },
    { pid: 9, log: null, placeId: null, file: null },
    { pid: 10, log: 'x', placeId: null, file: 'C:/Users/me/Documents/Games/Ragdoll Physics.rbxlx' },
  ]);
  assert.equal(a.fake.calls[0].command, 'powershell.exe');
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
  const failing = await withLogPlaces(/** @type {*} */ ({ studioLogPlaces: async () => { throw new Error('timed out after 60s'); } }), procs);
  assert.equal(failing.logProblem, 'its Studio logs could not be read (timed out after 60s)');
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

// Alex 2026-12-07: home-pc and a Windows laptop take playtests too. A multi-client test's server and clients are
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
  const a = host([treeAnswer(TREE)]);
  assert.deepEqual(await a.host.playChildren(500), [620, 630, 610]);
  assert.match(String(a.fake.calls[0].script), /Get-CimInstance Win32_Process/);
  assert.equal(a.fake.calls[0].command, 'powershell.exe');
  assert.match(psProcessTree(), /ParentProcessId/);
  assert.match(psProcessTree(), /RobloxStudioBeta\.exe/);
});

test('Windows: stopProcesses forces every pid and waits until all are gone; stopStudio ends the test Studios before the copy', async () => {
  assert.match(psStopAll([620, 630, 610]), /\$gone=-not \(Get-Process -Id \$ids\|\?\{-not \$_\.HasExited\}\)/, 'one Windows still lists after it exited is gone');
  assert.match(psStopAll([620, 630, 610]), /\$ids=@\(620,630,610\)\r?\nStop-Process -Id \$ids -Force/);
  assert.throws(() => psStopAll([Number('1; Remove-Item C:\\')]), /not a process id/);
  const stuck = host(['GATEWAY_JSON:{"ok":false}']);
  await assert.rejects(stuck.host.stopProcesses([620]), /processes 620 are still running after Stop-Process/);
  const none = host([]);
  await none.host.stopProcesses([]);
  assert.equal(none.fake.calls.length, 0);
  const a = host([treeAnswer(TREE), 'GATEWAY_JSON:{"ok":true}', 'GATEWAY_JSON:{"ok":true}']);
  await a.host.stopStudio(500);
  const scripts = a.fake.calls.map((/** @type {*} */ c) => String(c.script));
  assert.match(scripts[0], /ParentProcessId/);
  assert.match(scripts[1], /\$ids=@\(620,630,610\)/, 'its server and players first');
  assert.match(scripts[2], /Stop-Process -Id 500 -Force/, 'then the copy');
});

test("Windows on this PC: the Studio account and its MCP settings are this PC's files (per-account MCP switch, 64a004e)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'placehost-win-account-'));
  try {
    const a = host([], { env: { LOCALAPPDATA: dir } });
    assert.deepEqual(await a.host.readStudioAccount(), { userId: null, log: null, settings: null }, 'no logs yet');
    const log = '0.749.0_20261207T100000Z_Studio_abc_last.log';
    fs.mkdirSync(path.join(dir, 'Roblox', 'logs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Roblox', 'logs', log), 'Info user profile ID: 1234567\n');
    const settings = '{"mcp-server":{"enabled":false},"naïve":"ü"}';
    const folder = path.join(dir, 'Roblox', 'AssistantSettings');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, '1234567.json'), settings, 'utf8');
    assert.deepEqual(await a.host.readStudioAccount(), { userId: '1234567', log, settings });

    const on = '{"mcp-server":{"enabled":true}}';
    await a.host.writeAssistantSettings('1234567', on);
    assert.equal(fs.readFileSync(path.join(folder, '1234567.json'), 'utf8'), on);
    assert.equal(fs.readFileSync(path.join(folder, '1234567.json.gateway-backup'), 'utf8'), settings, 'the old file kept beside it');
    await assert.rejects(a.host.writeAssistantSettings("1'; Remove-Item C:\\", on), /not a Roblox user id/);
    assert.equal(a.fake.calls.length, 0, 'no process for local files');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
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

test('Windows on this PC: test copies and captures are plain file reads and writes under %LOCALAPPDATA%', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'placehost-win-'));
  try {
    const a = host([], { env: { LOCALAPPDATA: dir } });
    const written = await a.host.writePlace('harbor-20261204-120000.rbxl', Buffer.from('place'));
    assert.equal(written.path, path.join(dir, 'RAG', 'places', 'harbor-20261204-120000.rbxl'));
    assert.equal(fs.readFileSync(written.path, 'utf8'), 'place');
    const copied = await a.host.writePlace('harbor-20261204-120001.rbxl', { file: written.path });
    assert.equal(fs.readFileSync(copied.path, 'utf8'), 'place', 'from a file');
    assert.equal(fs.existsSync(`${copied.path}.part`), false);
    const keepAs = createHash('sha256').update('place').digest('hex');
    assert.equal(await a.host.reusePlace('harbor-20261204-120002.rbxl', keepAs), null);
    await a.host.writePlace('harbor-20261204-120002.rbxl', { file: written.path }, { keepAs });
    const reused = await a.host.reusePlace('harbor-20261204-120003.rbxl', keepAs);
    assert.equal(path.dirname(reused.path), path.dirname(written.path));
    assert.equal(fs.readFileSync(reused.path, 'utf8'), 'place', 'made from the one it kept');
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

test('Windows: failures say what the command said', async () => {
  const a = host([{ code: 1, stderr: 'Get-CimInstance : Access denied\r\nline two\r\nline three\r\nline four' }]);
  await assert.rejects(a.host.listStudioProcesses(), /^Error: line two line three line four$/, 'its last few stderr lines');
  const b = host([{ code: null, problem: 'timed out after 60s' }]);
  await assert.rejects(b.host.fileExists('C:\\a.rbxl'), /^Error: timed out after 60s$/);
  const c = host([{ code: 1, stdout: 'GATEWAY_JSON:{"exists":true}', stderr: 'warning' }]);
  assert.equal(await c.host.fileExists('C:\\a.rbxl'), true, 'a script that answered and then exited non-zero still answered');
  const d = host([{ code: 1 }]);
  await assert.rejects(d.host.listStudioProcesses(), /exited with code 1/);
});

test('Windows: Studio on its Start Page (STUDIO_USER_RESTART_START_PAGE) is started with no argument, never an empty one', async () => {
  const a = host(['GATEWAY_JSON:{"exe":"C:\\\\R\\\\RobloxStudioBeta.exe","code":-1,"pid":0}', { pid: 4242 }]);
  assert.deepEqual(await a.host.launch({ startPage: true }, { background: true }), { pid: 4242 });
  assert.equal(a.fake.calls[1].command, 'C:\\R\\RobloxStudioBeta.exe');
  assert.deepEqual(a.fake.calls[1].args, [], 'no argument at all');
  assert.doesNotMatch(String(a.fake.calls[0].script), /roblox-studio:|\.rbxl/);
});
