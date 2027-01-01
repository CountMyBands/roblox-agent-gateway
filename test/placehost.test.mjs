// How the gateway works a machine's Studios: the Windows and the Mac place host (src/machines/hosts/) on a fake
// runner, and which of them a machine gets. Nothing here starts a process. The stop and list scripts end and read
// people's Studios, so they are compared whole: a change to one is made here too, on purpose.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMacHost } from '../src/machines/hosts/mac.js';
import { createWindowsHost, parseWindowsProcesses } from '../src/machines/hosts/windows.js';
import { placeFromCommandLine, protocolLaunch } from '../src/machines/hosts/common.js';
import { createFakeRunner } from '../src/machines/hosts/fakeRun.js';
import { placeHostResolver, realPlaceHosts } from '../src/machines/placeHost.js';
import { createFakeWorld } from '../src/machines/placeHostFake.js';

const WINDOWS_LIST = "$ErrorActionPreference='SilentlyContinue'\n$t=@{};$x=@{};foreach($p in (Get-Process RobloxStudioBeta)){$t[$p.Id]=$p.MainWindowTitle;if($p.HasExited){$x[$p.Id]=$true}}\n$n=Get-Date\n$r=@(Get-CimInstance Win32_Process -Filter \"Name='RobloxStudioBeta.exe'\"|?{-not $x[[int]$_.ProcessId]}|%{@{pid=[int]$_.ProcessId;session=[int]$_.SessionId;age=[int]($n-$_.CreationDate).TotalSeconds;commandLine=$_.CommandLine;title=$t[[int]$_.ProcessId]}})\n'GATEWAY_JSON:'+(ConvertTo-Json -Compress -InputObject $r)";
/** Ends process 321 and deletes its test copy (the path in base64). */
const WINDOWS_STOP = "$ErrorActionPreference='SilentlyContinue'\nStop-Process -Id 321 -Force\nfor($i=0;$i -lt 20 -and (Get-Process -Id 321);$i++){Start-Sleep -Milliseconds 250}\n$gone=-not (Get-Process -Id 321|?{-not $_.HasExited})\nif($gone){Start-Sleep -Milliseconds 500}\n$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('QzpcVXNlcnNcbWVcQXBwRGF0YVxMb2NhbFxSQUdccGxhY2VzXGhhcmJvci0yMDI2MTIwNC0xMjAwMDAucmJ4bA=='))\nRemove-Item -LiteralPath $p,($p+'.lock') -Force -ErrorAction SilentlyContinue\n'GATEWAY_JSON:'+(ConvertTo-Json -Compress -InputObject @{ok=$gone})";
/** The same on a Mac. */
const MAC_STOP = "ended() { kill -0 $1 2>/dev/null || return 0; case $(ps -o stat= -p $1 2>/dev/null) in Z*|*E*) return 0;; esac; return 1; }; kill 321 2>/dev/null; i=0; while kill -0 321 2>/dev/null && [ $i -lt 12 ]; do sleep 0.25; i=$((i+1)); done; if kill -0 321 2>/dev/null; then kill -9 321; sleep 0.5; fi; if ended 321; then echo GATEWAY_JSON:true; rm -f '/Users/me/.rag/places/harbor-20261204-120000.rbxl' '/Users/me/.rag/places/harbor-20261204-120000.rbxl.lock'; else echo STATE $(ps -o stat= -p 321); echo GATEWAY_JSON:false; fi";

const base64 = (/** @type {string} */ text) => Buffer.from(text, 'utf8').toString('base64');

/** A Windows host over a fake runner. @param {*} answers */
function windows(answers) {
  const fake = createFakeRunner(answers);
  return { fake, host: createWindowsHost({ run: fake.run, env: { LOCALAPPDATA: 'C:\\nowhere' } }) };
}

/** A Mac host over a fake runner. @param {*} answers */
function mac(answers) {
  const fake = createFakeRunner(answers);
  return { fake, host: createMacHost({ machine: { id: 'mac', transport: { kind: 'local', command: '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP', args: [] } }, run: fake.run }) };
}

const ROWS = [
  { pid: 17308, session: 1, age: 120, title: 'My Obby - Roblox Studio', commandLine: '"C:\\Users\\me\\AppData\\Local\\Roblox\\Versions\\version-76e1a02649ad4f35\\RobloxStudioBeta.exe" -task EditPlace -universeId 33333333333 -placeId 111111111111111 -userid 1000000001 -parentPid 11876 -channel production' },
  { pid: 52928, session: 1, age: 5, title: '', commandLine: '"C:\\...\\RobloxStudioBeta.exe" roblox-studio:1+launchmode:edit+launchtime:1791405577818+task:EditPlace+placeId:22222222222222+universeId:33333333333+avatar+channel:' },
  { pid: 58192, session: 1, age: 9, title: 'C:\\Users\\me\\Documents\\My Games\\Old Game.rbxl - Old Game - Roblox Studio', commandLine: '"C:\\...\\RobloxStudioBeta.exe" "C:\\Users\\me\\Documents\\My Games\\Old Game.rbxl"' },
  { pid: 60000, session: 1, age: 1, title: null, commandLine: null },
  // The gateway's own local launch: neither the exe nor the file is quoted.
  { pid: 39340, session: 1, age: 3, title: null, commandLine: 'C:\\Users\\me\\AppData\\Local\\Roblox\\Versions\\v\\RobloxStudioBeta.exe C:\\Users\\me\\AppData\\Local\\Temp\\close-test.rbxlx' },
];

test('Windows: the process list parses real Studio command lines', async () => {
  const a = windows([`noise\r\nGATEWAY_JSON:${JSON.stringify(ROWS)}\r\n`]);
  const procs = await a.host.listStudioProcesses();
  assert.equal(a.fake.calls[0].script, WINDOWS_LIST);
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

  const b = windows(['GATEWAY_JSON:[]']);
  assert.deepEqual(await b.host.listStudioProcesses(), []);
  // Windows PowerShell collapses a one-element array to an object.
  assert.equal(parseWindowsProcesses(`GATEWAY_JSON:${JSON.stringify(ROWS[0])}`).length, 1);
  assert.throws(() => parseWindowsProcesses('Access denied'), /no result/);
});

test('Windows: a Studio that relaunched itself after updating still names its place file, so its test copy is found and closed', () => {
  // The real command line of one (2026-12-18): close_studio found no process with the copy's file, answered "already
  // closed" and forgot the copy while it kept running.
  const copy = 'C:\\Users\\me\\AppData\\Local\\RAG\\places\\harbor-20261218-175647.v3.rbxl';
  const json = JSON.stringify({ task: 'EditFile', localplacefile: copy });
  const commandLine = `"C:\\Roblox\\RobloxStudioBeta.exe" -startEvent www.roblox.com/robloxQTStudioStartedEvent -launchIntentString "${json.replace(/"/g, '\\"')}"  -parentPid 3624`;
  const [proc] = parseWindowsProcesses(`GATEWAY_JSON:${JSON.stringify([{ pid: 11820, session: 1, age: 60, title: null, commandLine }])}`);
  assert.equal(proc.file, copy);
  // The Mac form.
  const file = '/Users/me/.rag/places/harbor-20261218-175647.v3.rbxl';
  assert.equal(placeFromCommandLine(`-launchIntentString ${JSON.stringify({ task: 'EditFile', localplacefile: file })}`).file, file);
});

test('Windows: nothing an agent typed reaches PowerShell as code', async () => {
  const a = windows([]);
  await assert.rejects(a.host.launch({ placeId: /** @type {*} */ ('5;Remove-Item C:\\') }, { background: true }), /not a place id/);
  await assert.rejects(a.host.launch({ file: 'C:\\Games\\a" & calc & ".rbxl' }, { background: true }), /not a place file path/);
  await assert.rejects(a.host.stopStudio(/** @type {*} */ ('1; Stop-Computer')), /not a process id/);
  await assert.rejects(a.host.writePlace('..\\evil.rbxl', Buffer.from('x')), /not a place file name/);
  await assert.rejects(a.host.readCapture('mcp/../../secrets.txt'), /not a capture file path/);
  assert.equal(a.fake.calls.length, 0, 'nothing ran');
  assert.equal(protocolLaunch({ placeId: 5, universeId: 6 }), 'roblox-studio:1+launchmode:edit+task:EditPlace+placeId:5+universeId:6');
  assert.equal(protocolLaunch({ placeId: 5, universeId: null }), 'roblox-studio:1+launchmode:edit+task:EditPlace+placeId:5');
  // A file path goes as base64.
  const b = windows(['GATEWAY_JSON:{"exists":true}']);
  assert.equal(await b.host.fileExists("C:\\Games\\It's.rbxl"), true);
  const script = String(b.fake.calls[0].script);
  assert.ok(script.includes(base64("C:\\Games\\It's.rbxl")));
  assert.doesNotMatch(script, /It's/);
});

/** No Studio below the one stopped: psProcessTree's answer when the copy ran no multi-client test. */
const NO_TREE = 'GATEWAY_JSON:[]';
/** The calls without the process-tree look stopStudio makes first (STUDIO_CLOSE_ENDS_PLAY_CHILDREN). @param {*} fake */
const withoutTree = (fake) => ({ calls: fake.calls.filter((/** @type {*} */ c) => !/ParentProcessId/.test(String(c.script))) });

test('Windows: stopStudio forces the stop, waits, and deletes only a test copy and its lock', async () => {
  // v2's command, for a v3 copy (TEST_COPIES_FILE_ENDING): v2's names end .rbxl, v3's .v3.rbxl.
  const v2Copy = 'C:\\Users\\me\\AppData\\Local\\RAG\\places\\harbor-20261204-120000.rbxl';
  const v3Copy = 'C:\\Users\\me\\AppData\\Local\\RAG\\places\\harbor-20261204-120000.v3.rbxl';
  const copy = windows([NO_TREE, 'GATEWAY_JSON:{"ok":true}']);
  await copy.host.stopStudio(321, { file: v3Copy });
  assert.equal(String(withoutTree(copy.fake).calls[0].script).replaceAll(base64(v3Copy), base64(v2Copy)), WINDOWS_STOP);
  const old = windows([NO_TREE, 'GATEWAY_JSON:{"ok":true}']);
  await old.host.stopStudio(321, { file: v2Copy });
  assert.doesNotMatch(String(withoutTree(old.fake).calls[0].script), /Remove-Item/, "v2's own copy is never deleted");
  const plain = windows([NO_TREE, 'GATEWAY_JSON:{"ok":true}', NO_TREE, 'GATEWAY_JSON:{"ok":true}']);
  await plain.host.stopStudio(321);
  await plain.host.stopStudio(321, { file: 'C:\\Users\\me\\Games\\Hollow.rbxl' });
  assert.doesNotMatch(String(withoutTree(plain.fake).calls[1].script), /Remove-Item/, "the user's own place is never deleted");
  const stuck = windows([NO_TREE, 'GATEWAY_JSON:{"ok":false}']);
  await assert.rejects(stuck.host.stopStudio(321), /process 321 is still running after Stop-Process/);
});

test('Mac: nothing an agent typed reaches sh as code', async () => {
  const a = mac([]);
  await assert.rejects(a.host.launch({ placeId: /** @type {*} */ ('5; rm -rf ~') }, { background: true }), /not a place id/);
  await assert.rejects(a.host.launch({ file: '/a\n.rbxl' }, { background: true }), /not a place file path/);
  await assert.rejects(a.host.stopStudio(/** @type {*} */ ('1; reboot')), /not a process id/);
  await assert.rejects(a.host.writePlace('../../.ssh/authorized_keys.rbxl', Buffer.from('x')), /not a place file name/);
  await assert.rejects(a.host.readCapture(['mcp', '..']), /not a capture file path/);
  assert.equal(a.fake.calls.length, 0);
  const b = mac(['GATEWAY_JSON:true']);
  await b.host.launch({ file: "/Users/me/$(touch x)'s.rbxl" }, { background: true });
  assert.match(String(b.fake.calls[0].args.at(-1)), /-localPlaceFile '\/Users\/me\/\$\(touch x\)'\\''s\.rbxl'/);
});

test('Mac: stopStudio is SIGTERM, 3 s of checks, then SIGKILL; only a test copy and its lock are deleted', async () => {
  // v2's command, for a v3 copy (TEST_COPIES_FILE_ENDING): v2's names end .rbxl, v3's .v3.rbxl.
  const v2Copy = '/Users/me/.rag/places/harbor-20261204-120000.rbxl';
  const v3Copy = '/Users/me/.rag/places/harbor-20261204-120000.v3.rbxl';
  // Each stop first reads the process tree for Studios it started (STUDIO_CLOSE_ENDS_PLAY_CHILDREN; none here), then is v2's.
  const a = mac(['', 'GATEWAY_JSON:true']);
  await a.host.stopStudio(321, { file: v3Copy });
  assert.equal(a.fake.calls[0].args.at(-1), 'ps -axww -o pid=,ppid=,command=');
  assert.equal(String(a.fake.calls[1].args.at(-1)).replaceAll(v3Copy, v2Copy), MAC_STOP);
  const old = mac(['', 'GATEWAY_JSON:true']);
  await old.host.stopStudio(321, { file: v2Copy });
  assert.doesNotMatch(String(old.fake.calls[1].args.at(-1)), /rm -f/, "v2's own copy is never deleted");
  const b = mac(['', 'GATEWAY_JSON:true']);
  await b.host.stopStudio(321, { file: '/Users/me/Games/Hollow.rbxl' });
  assert.doesNotMatch(String(b.fake.calls[1].args.at(-1)), /rm -f/);
  const stuck = mac(['', 'STATE U\nGATEWAY_JSON:false']);
  await assert.rejects(stuck.host.stopStudio(321), /process 321 got SIGKILL, but macOS had not ended it 0\.5 s later \(ps state: U\)\. It may still end by itself/);
  // A tree that can't be read still lets the Studio close.
  const blind = mac([new Error('ps failed'), 'GATEWAY_JSON:true']);
  await blind.host.stopStudio(321);
  assert.equal(blind.fake.calls.length, 2);
  // Several at once (a multi-client test's clients). 2026-12-06: with the pids in a variable, zsh, a Mac's login shell,
  // did not split them: nothing was killed, and the clients filled the Mac's room.
  const all = mac(['GATEWAY_JSON:true']);
  await all.host.stopProcesses([401, 402]);
  const script = String(all.fake.calls[0].args.at(-1));
  assert.match(script, /; kill 401 402 2>\/dev\/null;/);
  assert.match(script, /for p in 401 402; do kill -0 \$p 2>\/dev\/null && kill -9 \$p/);
  assert.doesNotMatch(script, /in \$/, 'no pid list in a variable');
});

test('realPlaceHosts picks each machine\'s adapter by its OS', async () => {
  const w = await createFakeWorld({ machines: [{ id: 'win' }, { id: 'agent', os: 'mac', remote: true }, { id: 'odd', remote: true }] });
  // The fake world's machines say no OS; agent says it is a Mac, as a machine paired by code does when it is added.
  w.router.backends.get('agent').machine.os = 'mac';
  w.rules.useValues({ machines: { win: { 'machines.os': 'windows' } } });
  const fake = createFakeRunner((call) => (call.command === '/bin/sh' ? '88520 12:34 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -placeId 9' : 'GATEWAY_JSON:[]'));
  const resolve = placeHostResolver({ router: w.router, rules: w.rules, make: realPlaceHosts({ rules: w.rules, run: fake.run }) });

  const win = resolve('win');
  assert.ok('host' in win);
  assert.equal(win.host.os, 'windows');
  assert.equal(win.host.remote, false);
  assert.deepEqual(await win.host.listStudioProcesses(), []);
  assert.equal(fake.calls[0].command, 'powershell.exe');

  const agent = resolve('agent');
  assert.ok('host' in agent);
  assert.equal(agent.host.os, 'mac');
  assert.deepEqual((await agent.host.listStudioProcesses()).map((p) => [p.pid, p.placeId]), [[88520, 9]]);
  assert.deepEqual([fake.calls[1].command, ...fake.calls[1].args], ['/bin/sh', '-c', 'ps -axww -o pid=,etime=,command=']);

  const odd = resolve('odd');
  assert.equal('problem' in odd && odd.problem.rule, 'machines.os', 'an OS it cannot tell is the machines.os problem, as before');

  // The resolver's own fallback takes the runner too.
  const direct = placeHostResolver({ router: w.router, rules: w.rules, run: fake.run });
  const again = direct('win');
  assert.ok('host' in again);
  await again.host.fileExists('C:\\a.rbxl').catch(() => {});
  assert.equal(fake.calls.at(-1)?.command, 'powershell.exe');
});
