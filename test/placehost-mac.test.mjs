// The real Mac place host (src/machines/hosts/mac.js), local and over ssh,
// against a fake runner: every command must be exactly what v2's
// lib/place-hosts.js ran. Nothing here starts a process.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createMacHost, macLaunchScript, macStopAll, macStudioBinary, parseMacProcesses } from '../src/machines/hosts/mac.js';

/** A POSIX sh to run a stop script in (Git Bash on Windows). */
const shWorks = () => spawnSync('sh', ['-c', 'exit 0']).status === 0;
import { parseElapsed, placeFromCommandLine, shQuote } from '../src/machines/hosts/common.js';
import { createFakeRunner } from '../src/machines/hosts/fakeRun.js';
import { parseSignInScan } from '../src/features/signIn/scan.js';

// What v2 ran, captured from lib/place-hosts.js with child_process faked (2026-12-04).
const V2 = {
  "macSsh.list": [
    {
      "command": "ssh.exe",
      "args": [
        "-T",
        "agent",
        "ps -axww -o pid=,etime=,command="
      ]
    }
  ],
  "macSsh.fileExists": [
    {
      "command": "ssh.exe",
      "args": [
        "-T",
        "agent",
        "if test -f '/Users/me/It'\\''s.rbxl'; then echo GATEWAY_JSON:true; else echo GATEWAY_JSON:false; fi"
      ]
    }
  ],
  "macSsh.launchFile": [
    {
      "command": "ssh.exe",
      "args": [
        "-T",
        "agent",
        "if test -x '/Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio'; then open -g -n -a '/Applications/RobloxStudio.app' --args -task EditFile -localPlaceFile '/Users/me/.rag/places/harbor-20261204-120000.rbxl' && echo GATEWAY_JSON:true; else echo GATEWAY_JSON:false; fi"
      ]
    }
  ],
  "macSsh.launchPlace": [
    {
      "command": "ssh.exe",
      "args": [
        "-T",
        "agent",
        "open -g 'roblox-studio:1+launchmode:edit+task:EditPlace+placeId:5+universeId:6'"
      ]
    }
  ],
  "macSsh.stop": [
    {
      "command": "ssh.exe",
      "args": [
        "-T",
        "agent",
        "kill 321 2>/dev/null; i=0; while kill -0 321 2>/dev/null && [ $i -lt 12 ]; do sleep 0.25; i=$((i+1)); done; if kill -0 321 2>/dev/null; then kill -9 321; sleep 0.5; fi; if kill -0 321 2>/dev/null; then echo GATEWAY_JSON:false; else echo GATEWAY_JSON:true; rm -f '/Users/me/.rag/places/harbor-20261204-120000.rbxl' '/Users/me/.rag/places/harbor-20261204-120000.rbxl.lock'; fi"
      ]
    }
  ],
  "macSsh.scan": [
    {
      "command": "ssh.exe",
      "args": [
        "-T",
        "agent",
        "d=\"$HOME\"/Library/Logs/Roblox; cd \"$d\" 2>/dev/null && ls -t | grep -E '_Studio_[A-Za-z0-9]+_last\\.log$' | head -8 | while IFS= read -r f; do echo \"LOG $f\"; grep -m1 -o -E -- '-localPlaceFile .*\\.rbxlx?' \"$f\" | head -1 | sed 's/^/PLACE /'; grep -E 'StudioKeyEvents\\] (show login dialog \\[start\\]|login \\[end\\]\\[success\\])' \"$f\" | tail -6 | cut -c1-200; done; echo GATEWAY_JSON:true"
      ]
    }
  ],
  "macSsh.write": [
    {
      "command": "ssh.exe",
      "args": [
        "-T",
        "agent",
        "d=\"$HOME\"/'.rag/places' && mkdir -p \"$d\" && find \"$d\" -type f -mtime +3 -delete 2>/dev/null; p=\"$d\"/'harbor-20261204-120000.rbxl' && cat > \"$p.part\" && mv -f \"$p.part\" \"$p\" && printf '%s{\"path\":\"%s\",\"size\":%s}\\n' 'GATEWAY_JSON:' \"$p\" \"$(wc -c < \"$p\" | tr -d ' ')\""
      ],
      "input": "abcdef"
    }
  ],
  "macSsh.capture": [
    {
      "command": "ssh.exe",
      "args": [
        "-T",
        "agent",
        "cat \"$HOME\"/'Library/Roblox/tmp-capture-storage'/'mcp/u-1/wob-1.mp4'"
      ]
    }
  ],
  "macLocal.list": [
    {
      "command": "/bin/sh",
      "args": [
        "-c",
        "ps -axww -o pid=,etime=,command="
      ]
    }
  ],
  "macLocal.launchFile": [
    {
      "command": "/bin/sh",
      "args": [
        "-c",
        "if test -x '/Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio'; then open -g -n -a '/Applications/RobloxStudio.app' --args -task EditFile -localPlaceFile '/Users/me/A.rbxl' && echo GATEWAY_JSON:true; else echo GATEWAY_JSON:false; fi"
      ]
    }
  ]
};

const MCP = '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP';
const agent = { id: 'agent', transport: { kind: /** @type {const} */ ('ssh'), command: 'ssh.exe', args: ['-T', 'agent', MCP] } };
const mac = { id: 'mac', transport: { kind: /** @type {const} */ ('local'), command: MCP, args: [] } };

/** @param {*} answers @param {{remote?: boolean, home?: string}} [o] */
function host(answers, { remote = true, home } = {}) {
  const fake = createFakeRunner(answers);
  return { fake, host: createMacHost({ machine: remote ? agent : mac, remote, run: fake.run, ...(home ? { home } : {}) }) };
}

/** @param {*} fake @param {string} key */
function assertV2(fake, key) {
  assert.deepEqual(fake.calls.map((/** @type {*} */ c) => ({ command: c.command, args: c.args })), V2[key].map((/** @type {*} */ c) => ({ command: c.command, args: c.args })), key);
}

const PS = [
  '32599       01:02:03 /Applications/RobloxStudio.app/Contents/MacOS/StudioMCP',
  '57614  3-04:12:01 /Applications/RobloxStudio.app/Contents/MacOS/RobloxCrashHandler --no-rate-limit --studioPid 57610',
  '87086  2-01:00:00 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -protocolString roblox-studio:1+launchmode:edit+task:EditPlace+placeId:22222222222222+universeId:33333333333+avatar -protocolHandlerLaunch',
  '88520       12:34 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -userid 1000000002 -parentPid 57610 -channel production',
  '99999       00:05 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -task EditFile -localPlaceFile /Users/me/My Game.rbxl',
].join('\n');

test('Mac: the process list is v2\'s ps, over ssh and through /bin/sh, keeping only Studio windows', async () => {
  const a = host([PS]);
  const procs = await a.host.listStudioProcesses();
  assertV2(a.fake, 'macSsh.list');
  assert.deepEqual(procs.map((p) => [p.pid, p.age, p.placeId, p.universeId, p.file]), [
    [87086, 2 * 86400 + 3600, 22222222222222, 33333333333, null],
    [88520, 754, null, null, null],
    [99999, 5, null, null, '/Users/me/My Game.rbxl'],
  ]);
  const b = host(['']);
  assert.deepEqual(await b.host.listStudioProcesses(), []);
  assert.equal(b.fake.calls[0].args.at(-1), 'ps -axww -o pid=,etime=,command=');
  const c = host([PS], { remote: false });
  await c.host.listStudioProcesses();
  assertV2(c.fake, 'macLocal.list');
  assert.equal(parseMacProcesses('garbage\n').length, 0);
});

test('Mac helpers: elapsed times, command lines, the Studio binary, quoting', () => {
  assert.equal(parseElapsed('05'), null);
  assert.equal(parseElapsed('00:05'), 5);
  assert.equal(parseElapsed('1:00:05'), 3605);
  assert.equal(parseElapsed('2-00:00:00'), 172800);
  assert.deepEqual(placeFromCommandLine('x -placeId 5'), { placeId: 5, universeId: null, file: null });
  assert.equal(placeFromCommandLine('-protocolString file:///Users/me/My%20Game.rbxlx -protocolHandlerLaunch').file, '/Users/me/My Game.rbxlx');
  assert.equal(placeFromCommandLine('-task EditFile -localPlaceFile /Users/me/My Game.rbxlx').file, '/Users/me/My Game.rbxlx');
  assert.equal(macStudioBinary(agent, true), '/Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio');
  assert.equal(macStudioBinary({ id: 'x', transport: { kind: 'ssh', command: 'ssh', args: ['host', '~/bin/StudioMCP'] } }, true), '/Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio');
  assert.equal(macStudioBinary({ id: 'x', transport: { kind: 'ssh', command: 'ssh', args: ['host', '/Users/me/Beta.app/Contents/MacOS/StudioMCP'] } }, true), '/Users/me/Beta.app/Contents/MacOS/RobloxStudio');
  assert.equal(macStudioBinary(mac, false), '/Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio');
  assert.equal(shQuote("/Users/me/it's.rbxl"), "'/Users/me/it'\\''s.rbxl'");
  assert.equal(macLaunchScript('/x/RobloxStudio', { placeId: 5 }), "open -g 'roblox-studio:1+launchmode:edit+task:EditPlace+placeId:5'");
  assert.doesNotMatch(macLaunchScript('/Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio', { file: '/a.rbxl' }), /nohup/);
  // STUDIO_USER_RESTART_START_PAGE: a new Studio with no place (-n), after checking it is installed.
  const start = macLaunchScript('/Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio', { startPage: true });
  assert.match(start, /^if test -x '\/Applications\/RobloxStudio\.app\/Contents\/MacOS\/RobloxStudio'; then open -g -n -a '\/Applications\/RobloxStudio\.app' && echo GATEWAY_JSON:true; else echo GATEWAY_JSON:false; fi$/);
  assert.doesNotMatch(start, /roblox-studio:|\.rbxl/);
});

test('Mac: fileExists quotes the path for sh', async () => {
  const a = host(['GATEWAY_JSON:true', 'GATEWAY_JSON:false']);
  assert.equal(await a.host.fileExists("/Users/me/It's.rbxl"), true);
  assertV2(a.fake, 'macSsh.fileExists');
  assert.equal(await a.host.fileExists('/Users/me/Missing.rbxl'), false);
});

test('Mac launch: a link through open -g, a file through the app with -task EditFile, never in front', async () => {
  const file = host(['GATEWAY_JSON:true']);
  assert.deepEqual(await file.host.launch({ file: '/Users/me/.rag/places/harbor-20261204-120000.rbxl' }, { background: true }), { pid: null });
  assertV2(file.fake, 'macSsh.launchFile');
  const place = host(['']);
  assert.deepEqual(await place.host.launch({ placeId: 5, universeId: 6 }, { background: true }), { pid: null });
  assertV2(place.fake, 'macSsh.launchPlace');
  const local = host(['GATEWAY_JSON:true'], { remote: false });
  await local.host.launch({ file: '/Users/me/A.rbxl' }, { background: true });
  assertV2(local.fake, 'macLocal.launchFile');

  const front = host(['GATEWAY_JSON:true', '']);
  await front.host.launch({ file: '/Users/me/A.rbxl' }, { background: false });
  await front.host.launch({ placeId: 5 }, { background: false });
  assert.match(String(front.fake.calls[0].args.at(-1)), /then open -n -a '\/Applications\/RobloxStudio\.app' --args/);
  assert.equal(front.fake.calls[1].args.at(-1), "open 'roblox-studio:1+launchmode:edit+task:EditPlace+placeId:5'");

  const missing = host(['GATEWAY_JSON:false']);
  await assert.rejects(missing.host.launch({ file: '/Users/me/A.rbxl' }, { background: true }), /^Error: Roblox Studio is not installed at \/Applications\/RobloxStudio\.app\/Contents\/MacOS\/RobloxStudio\.$/);
});

test('Mac: nothing an agent typed reaches sh as code', async () => {
  const a = host([]);
  await assert.rejects(a.host.launch({ placeId: /** @type {*} */ ('5; rm -rf ~') }, { background: true }), /not a place id/);
  await assert.rejects(a.host.launch({ file: '/a\n.rbxl' }, { background: true }), /not a place file path/);
  await assert.rejects(a.host.stopStudio(/** @type {*} */ ('1; reboot')), /not a process id/);
  await assert.rejects(a.host.writePlace('../../.ssh/authorized_keys.rbxl', Buffer.from('x')), /not a place file name/);
  await assert.rejects(a.host.readCapture(['mcp', '..']), /not a capture file path/);
  assert.equal(a.fake.calls.length, 0);
  const b = host(['GATEWAY_JSON:true']);
  await b.host.launch({ file: "/Users/me/$(touch x)'s.rbxl" }, { background: true });
  assert.match(String(b.fake.calls[0].args.at(-1)), /-localPlaceFile '\/Users\/me\/\$\(touch x\)'\\''s\.rbxl'/);
});

test('Mac: stopStudio is SIGTERM, 3 s of checks, then SIGKILL; only a test copy and its lock are deleted', async () => {
  // v2's command, for a v3 copy (TEST_COPIES_FILE_ENDING): v2's names end .rbxl, v3's .v3.rbxl.
  const v2Copy = '/Users/me/.rag/places/harbor-20261204-120000.rbxl';
  const v3Copy = '/Users/me/.rag/places/harbor-20261204-120000.v3.rbxl';
  // Each stop first reads the process tree for Studios it started (STUDIO_CLOSE_ENDS_PLAY_CHILDREN; none here), then is v2's.
  const a = host(['', 'GATEWAY_JSON:true']);
  await a.host.stopStudio(321, { file: v3Copy });
  assert.equal(a.fake.calls[0].args.at(-1), 'ps -axww -o pid=,ppid=,command=');
  assertV2({ calls: a.fake.calls.slice(1).map((/** @type {*} */ c) => ({ ...c, args: c.args.map((/** @type {string} */ x) => x.replaceAll(v3Copy, v2Copy)) })) }, 'macSsh.stop');
  const old = host(['', 'GATEWAY_JSON:true']);
  await old.host.stopStudio(321, { file: v2Copy });
  assert.doesNotMatch(String(old.fake.calls[1].args.at(-1)), /rm -f/, "v2's own copy is never deleted");
  const b = host(['', 'GATEWAY_JSON:true']);
  await b.host.stopStudio(321, { file: '/Users/me/Games/Hollow.rbxl' });
  assert.doesNotMatch(String(b.fake.calls[1].args.at(-1)), /rm -f/);
  const stuck = host(['', 'GATEWAY_JSON:false']);
  await assert.rejects(stuck.host.stopStudio(321), /process 321 is still running after SIGKILL/);
  // A tree that can't be read still lets the Studio close.
  const blind = host([new Error('ps failed'), 'GATEWAY_JSON:true']);
  await blind.host.stopStudio(321);
  assert.equal(blind.fake.calls.length, 2);
});

test('Mac: a Studio\'s multi-client test server and clients are found by parent pid and end before it (STUDIO_CLOSE_ENDS_PLAY_CHILDREN)', async () => {
  const STUDIO = '/Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio';
  const tree = [
    '    1     0 /sbin/launchd',
    `  321     1 ${STUDIO} -task EditFile -localPlaceFile /Users/me/.rag/places/harbor-20261206-090000.v3.rbxl`,
    `  400   321 ${STUDIO} -task StartServer -edittargetid x -editpid 321 -numTestServerPlayersUponStartup 2`,
    `  401   400 ${STUDIO} -rbxTransportToken bG9j -playerEmulatorSerializedValues {}`,
    `  402   400 ${STUDIO} -rbxTransportToken bG9j -playerEmulatorSerializedValues {}`,
    '  403   321 /Applications/RobloxStudio.app/Contents/MacOS/RobloxCrashHandler --studioPid 321',
    `  500     1 ${STUDIO} -task EditFile -localPlaceFile /Users/me/Games/Mine.rbxl`,
    `  501   500 ${STUDIO} -task StartServer -editpid 500`,
  ].join('\n');
  // Deepest first, only Studios, only below this one.
  const a = host([tree]);
  assert.deepEqual(await a.host.playChildren(321), [401, 402, 400]);
  const b = host([tree, 'GATEWAY_JSON:true', 'GATEWAY_JSON:true']);
  await b.host.stopStudio(321);
  const stopAll = String(b.fake.calls[1].args.at(-1));
  assert.match(stopAll, /^kill 401 402 400 2>\/dev\/null;/);
  assert.match(stopAll, /for p in 401 402 400; do kill -0 \$p 2>\/dev\/null && kill -9 \$p/);
  assert.doesNotMatch(stopAll, /\$pp|in \$/, 'no pid list in a variable: zsh, the Mac\'s ssh shell, does not split it');
  assert.match(String(b.fake.calls[2].args.at(-1)), /^kill 321 /, 'the Studio itself after its test Studios');
  const stuck = host(['GATEWAY_JSON:false']);
  await assert.rejects(stuck.host.stopProcesses([400, 401]), /processes 400, 401 are still running after SIGKILL/);
  await assert.rejects(a.host.stopProcesses(/** @type {*} */ (['1; reboot'])), /not a process id/);
  await assert.rejects(a.host.playChildren(/** @type {*} */ ('1; reboot')), /not a process id/);
});

// 2026-12-06 12:57Z: a multi-client copy's two clients were "ended" but ran 5 more minutes and filled the Mac's room:
// ssh runs the stop script in zsh, which leaves `$pp` whole, so `kill $pp` killed nothing and `for p in $pp` found
// nothing alive. A shell with IFS empty splits no expansion either, as zsh: the script must still end every process.
test('Mac: stopProcesses ends every pid in a shell that splits no $var, as zsh (the Mac\'s ssh shell)', { skip: !shWorks() && 'no sh here' }, () => {
  const script = macStopAll([111111, 222222]);
  // The script sets a, i, k and p itself: the test's own pids are kept as first_pid and second_pid.
  const run = `IFS=; sleep 30 & first_pid=$!; sleep 30 & second_pid=$!; s=$(printf '%s' "$SCRIPT" | sed "s/111111/$first_pid/g; s/222222/$second_pid/g"); `
    + `eval "$s"; for q in $first_pid $second_pid; do [ "$q" -gt 1 ] && kill -0 $q 2>/dev/null && echo "ALIVE $q" && kill -9 $q; done; exit 0`;
  const out = spawnSync('sh', ['-c', run], { env: { ...process.env, SCRIPT: script }, encoding: 'utf8', timeout: 20_000 });
  assert.equal(out.status, 0, out.stderr);
  assert.doesNotMatch(out.stdout, /ALIVE/, `a process outlived the stop script:\n${out.stdout}`);
  assert.match(out.stdout, /GATEWAY_JSON:true/);
});

test('Mac: the sign-in scan reads ~/Library/Logs/Roblox and answers the raw lines', async () => {
  const lines = ['LOG 0.749.0_20261203T041306Z_Studio_7e943_last.log', 'PLACE -localPlaceFile /Users/me/.rag/places/jungle-base-20261203-041302.rbxl', '2026-12-03T04:13:07.867Z,1.0,ee7fe180,6,Info [FLog::StudioKeyEvents] show login dialog [start]', 'GATEWAY_JSON:true'].join('\n');
  const a = host([lines]);
  const out = await a.host.scanSignIn();
  assertV2(a.fake, 'macSsh.scan');
  const [log] = parseSignInScan(out);
  assert.equal(log.place, '/Users/me/.rag/places/jungle-base-20261203-041302.rbxl');
  assert.equal(log.events[0].kind, 'dialog');
});

test('Mac over ssh: a test copy is piped raw into ~/.rag/places, purging old copies, size-checked', async () => {
  const answer = 'GATEWAY_JSON:{"path":"/Users/me/.rag/places/harbor-20261204-120000.rbxl","size":6}';
  const a = host([answer]);
  assert.deepEqual(await a.host.writePlace('harbor-20261204-120000.rbxl', Buffer.from('abcdef')), { path: '/Users/me/.rag/places/harbor-20261204-120000.rbxl' });
  assertV2(a.fake, 'macSsh.write');
  assert.equal(String(a.fake.calls[0].input), 'abcdef');
  assert.equal(a.fake.calls[0].options.timeoutMs, 150_000);
  assert.equal(a.fake.calls[0].options.stallMs, 30_000);
  const short = host([answer]);
  await assert.rejects(short.host.writePlace('harbor-20261204-120000.rbxl', Buffer.from('abc')), /has 6 bytes, not 3/);
});

test('Mac over ssh: a capture file is cat as raw bytes', async () => {
  const a = host([{ stdout: Buffer.from([1, 2, 3]) }]);
  assert.deepEqual([...await a.host.readCapture('mcp/u-1/wob-1.mp4')], [1, 2, 3]);
  assertV2(a.fake, 'macSsh.capture');
  assert.equal(a.fake.calls[0].options.binary, true);
  const missing = host([{ code: 1, stderr: 'cat: /Users/me/Library/Roblox/tmp-capture-storage/mcp/x: No such file or directory' }]);
  await assert.rejects(missing.host.readCapture('mcp/x'), /No such file or directory/);
});

test('Mac on this Mac: test copies and captures are plain files under the home folder', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'placehost-mac-'));
  try {
    const a = host([], { remote: false, home });
    const written = await a.host.writePlace('harbor-20261204-120000.rbxl', Buffer.from('place'));
    assert.equal(written.path, path.join(home, '.rag', 'places', 'harbor-20261204-120000.rbxl'));
    assert.equal(fs.readFileSync(written.path, 'utf8'), 'place');
    fs.mkdirSync(path.join(home, 'Library', 'Roblox', 'tmp-capture-storage', 'mcp'), { recursive: true });
    fs.writeFileSync(path.join(home, 'Library', 'Roblox', 'tmp-capture-storage', 'mcp', 'v.mp4'), 'mp4');
    assert.equal(String(await a.host.readCapture(['mcp', 'v.mp4'])), 'mp4');
    assert.equal(a.fake.calls.length, 0);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('Mac: a machine with no ssh arguments to reuse is refused before anything runs', async () => {
  const fake = createFakeRunner([]);
  const h = createMacHost({ machine: { id: 'agent', transport: { kind: 'ssh', command: 'ssh', args: [] } }, remote: true, run: fake.run });
  await assert.rejects(h.listStudioProcesses(), /machine 'agent' has no ssh arguments to reuse\./);
  await assert.rejects(h.writePlace('a-20261204-120000.rbxl', Buffer.from('x')), /no ssh arguments/);
  assert.equal(fake.calls.length, 0);
});
