// The real Windows place host (src/machines/hosts/windows.js), on this PC,
// against a fake runner: every command and PowerShell script must be exactly
// what v2's lib/place-hosts.js ran locally. Nothing here starts a process.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWindowsHost, parseWindowsProcesses } from '../src/machines/hosts/windows.js';
import { protocolLaunch } from '../src/machines/hosts/common.js';
import { createFakeRunner } from '../src/machines/hosts/fakeRun.js';

// What v2 ran, captured from lib/place-hosts.js with child_process faked
// (2026-12-04), plus v3's exited processes (an exited one is gone). "<script>" stands for the -EncodedCommand base64 of `script`.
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
      "script": "$ErrorActionPreference='SilentlyContinue'\n$t=@{};$x=@{};foreach($p in (Get-Process RobloxStudioBeta)){$t[$p.Id]=$p.MainWindowTitle;if($p.HasExited){$x[$p.Id]=$true}}\n$n=Get-Date\n$r=@(Get-CimInstance Win32_Process -Filter \"Name='RobloxStudioBeta.exe'\"|?{-not $x[[int]$_.ProcessId]}|%{@{pid=[int]$_.ProcessId;session=[int]$_.SessionId;age=[int]($n-$_.CreationDate).TotalSeconds;commandLine=$_.CommandLine;title=$t[[int]$_.ProcessId]}})\n'GATEWAY_JSON:'+(ConvertTo-Json -Compress -InputObject $r)"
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
});

test('Windows: fileExists sends the path as base64, never as code', async () => {
  const a = host(['GATEWAY_JSON:{"exists":true}', 'GATEWAY_JSON:{"exists":false}']);
  assert.equal(await a.host.fileExists("C:\\Games\\It's.rbxl"), true);
  assertV2(a.fake, 'winLocal.fileExists');
  assert.equal(await a.host.fileExists('C:\\Games\\Missing.rbxl'), false);
  assert.doesNotMatch(String(a.fake.calls[1].script), /Missing/);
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
