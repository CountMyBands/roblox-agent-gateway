// The real Mac place host (src/machines/hosts/mac.js), on this Mac, against a
// fake runner. Unchanged scripts match v2's lib/place-hosts.js. Nothing
// here starts a Studio (one test runs a stop script on sleeps).
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createMacHost, macLaunchScript, macStop, macStopAll, macStudioBinary, parseMacLogPlaces, parseMacProcesses } from '../src/machines/hosts/mac.js';

/** A POSIX sh to run a stop script in (Git Bash on Windows). */
const shWorks = () => spawnSync('sh', ['-c', 'exit 0']).status === 0;
import { parseElapsed, placeFromCommandLine, shQuote } from '../src/machines/hosts/common.js';
import { createFakeRunner } from '../src/machines/hosts/fakeRun.js';
import { parseSignInScan } from '../src/features/signIn/scan.js';

// What v2 ran, captured from lib/place-hosts.js with child_process faked (2026-12-04).
const V2 = {
  "macLocal.list": [
    {
      "command": "/bin/sh",
      "args": [
        "-c",
        "ps -axww -o pid=,etime=,command="
      ]
    }
  ],
  "macLocal.fileExists": [
    {
      "command": "/bin/sh",
      "args": [
        "-c",
        "if test -f '/Users/me/It'\\''s.rbxl'; then echo GATEWAY_JSON:true; else echo GATEWAY_JSON:false; fi"
      ]
    }
  ],
  "macLocal.launchCopy": [
    {
      "command": "/bin/sh",
      "args": [
        "-c",
        "if test -x '/Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio'; then open -g -n -a '/Applications/RobloxStudio.app' --args -task EditFile -localPlaceFile '/Users/me/.rag/places/harbor-20261204-120000.rbxl' && echo GATEWAY_JSON:true; else echo GATEWAY_JSON:false; fi"
      ]
    }
  ],
  "macLocal.launchPlace": [
    {
      "command": "/bin/sh",
      "args": [
        "-c",
        "open -g 'roblox-studio:1+launchmode:edit+task:EditPlace+placeId:5+universeId:6'"
      ]
    }
  ],
  "macLocal.stop": [
    {
      "command": "/bin/sh",
      "args": [
        "-c",
        "ended() { kill -0 $1 2>/dev/null || return 0; case $(ps -o stat= -p $1 2>/dev/null) in Z*|*E*) return 0;; esac; return 1; }; kill 321 2>/dev/null; i=0; while kill -0 321 2>/dev/null && [ $i -lt 12 ]; do sleep 0.25; i=$((i+1)); done; if kill -0 321 2>/dev/null; then kill -9 321; sleep 0.5; fi; if ended 321; then echo GATEWAY_JSON:true; rm -f '/Users/me/.rag/places/harbor-20261204-120000.rbxl' '/Users/me/.rag/places/harbor-20261204-120000.rbxl.lock'; else echo STATE $(ps -o stat= -p 321); echo GATEWAY_JSON:false; fi"
      ]
    }
  ],
  "macLocal.scan": [
    {
      "command": "/bin/sh",
      "args": [
        "-c",
        "d=\"$HOME\"/Library/Logs/Roblox; cd \"$d\" 2>/dev/null && ls -t | grep -E '_Studio_[A-Za-z0-9]+_last\\.log$' | head -8 | while IFS= read -r f; do echo \"LOG $f\"; grep -m1 -o -E -- '-localPlaceFile .*\\.rbxlx?' \"$f\" | head -1 | sed 's/^/PLACE /'; grep -E 'StudioKeyEvents\\] (show login dialog \\[start\\]|login \\[end\\]\\[success\\])' \"$f\" | tail -6 | cut -c1-200; done; echo GATEWAY_JSON:true"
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
const mac = { id: 'mac', transport: { kind: /** @type {const} */ ('local'), command: MCP, args: [] } };

/** @param {*} answers @param {{home?: string}} [o] */
function host(answers, { home } = {}) {
  const fake = createFakeRunner(answers);
  return { fake, host: createMacHost({ machine: mac, run: fake.run, ...(home ? { home } : {}) }) };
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

test('Mac: the process list is v2\'s ps through /bin/sh, keeping only Studio windows', async () => {
  const a = host([PS]);
  const procs = await a.host.listStudioProcesses();
  assertV2(a.fake, 'macLocal.list');
  assert.deepEqual(procs.map((p) => [p.pid, p.age, p.placeId, p.universeId, p.file]), [
    [87086, 2 * 86400 + 3600, 22222222222222, 33333333333, null],
    [88520, 754, null, null, null],
    [99999, 5, null, null, '/Users/me/My Game.rbxl'],
  ]);
  const b = host(['']);
  assert.deepEqual(await b.host.listStudioProcesses(), []);
  assert.equal(b.fake.calls[0].args.at(-1), 'ps -axww -o pid=,etime=,command=');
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
  // The Studio next to the StudioMCP the machine runs, else the default install.
  assert.equal(macStudioBinary(mac), '/Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio');
  assert.equal(macStudioBinary({ id: 'x', transport: { kind: 'local', command: '/Users/me/Beta.app/Contents/MacOS/StudioMCP' } }), '/Users/me/Beta.app/Contents/MacOS/RobloxStudio');
  assert.equal(macStudioBinary({ id: 'x', transport: { kind: 'local', command: '~/bin/StudioMCP' } }), '/Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio');
  assert.equal(macStudioBinary({ id: 'x', transport: { kind: 'device', command: '' } }), '/Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio');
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
  assertV2(a.fake, 'macLocal.fileExists');
  assert.equal(await a.host.fileExists('/Users/me/Missing.rbxl'), false);
});

test('Mac launch: a link through open -g, a file through the app with -task EditFile, never in front', async () => {
  const file = host(['GATEWAY_JSON:true']);
  assert.deepEqual(await file.host.launch({ file: '/Users/me/.rag/places/harbor-20261204-120000.rbxl' }, { background: true }), { pid: null });
  assertV2(file.fake, 'macLocal.launchCopy');
  const place = host(['']);
  assert.deepEqual(await place.host.launch({ placeId: 5, universeId: 6 }, { background: true }), { pid: null });
  assertV2(place.fake, 'macLocal.launchPlace');
  const local = host(['GATEWAY_JSON:true']);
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

test('Mac: suppress Qt activation only for background launches of gateway test copies', () => {
  const studio = '/Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio';
  const file = '/Users/A B/.rag/places/harbor-20261204-120000.v3.rbxl';
  for (const copy of [file, file + 'x']) {
    const script = macLaunchScript(studio, { file: copy });
    assert.match(script, /then open -g --env QT_MAC_DISABLE_FOREGROUND_APPLICATION_TRANSFORM=1 --env QT_MAC_SET_RAISE_PROCESS=0 -n -a /);
    assert.ok(script.includes(`--args -task EditFile -localPlaceFile '${copy}' &&`));
    assert.match(macLaunchScript(studio, { file: copy }, false), /then open -n -a /);
  }
  assert.match(macLaunchScript(studio, { file: file.replace('.rag/places', 'Games') }), /then open -g -n -a /);
  assert.match(macLaunchScript(studio, { startPage: true }), /then open -g -n -a /);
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
  assertV2({ calls: a.fake.calls.slice(1).map((/** @type {*} */ c) => ({ ...c, args: c.args.map((/** @type {string} */ x) => x.replaceAll(v3Copy, v2Copy)) })) }, 'macLocal.stop');
  const old = host(['', 'GATEWAY_JSON:true']);
  await old.host.stopStudio(321, { file: v2Copy });
  assert.doesNotMatch(String(old.fake.calls[1].args.at(-1)), /rm -f/, "v2's own copy is never deleted");
  const b = host(['', 'GATEWAY_JSON:true']);
  await b.host.stopStudio(321, { file: '/Users/me/Games/Hollow.rbxl' });
  assert.doesNotMatch(String(b.fake.calls[1].args.at(-1)), /rm -f/);
  const stuck = host(['', 'STATE U\nGATEWAY_JSON:false']);
  await assert.rejects(stuck.host.stopStudio(321), /process 321 got SIGKILL, but macOS had not ended it 0\.5 s later \(ps state: U\)\. It may still end by itself/);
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
  assert.match(stopAll, /; kill 401 402 400 2>\/dev\/null;/);
  assert.match(stopAll, /for p in 401 402 400; do kill -0 \$p 2>\/dev\/null && kill -9 \$p/);
  assert.doesNotMatch(stopAll, /\$pp|in \$/, 'no pid list in a variable: zsh, a Mac\'s login shell, does not split it');
  assert.match(String(b.fake.calls[2].args.at(-1)), /; kill 321 /, 'the Studio itself after its test Studios');
  const stuck = host(['GATEWAY_JSON:false']);
  await assert.rejects(stuck.host.stopProcesses([400, 401]), /processes 400, 401 got SIGKILL, but macOS had not ended it 0\.5 s later \(ps state: unknown\)/);
  await assert.rejects(a.host.stopProcesses(/** @type {*} */ (['1; reboot'])), /not a process id/);
  await assert.rejects(a.host.playChildren(/** @type {*} */ ('1; reboot')), /not a process id/);
});

// 2026-12-06 12:57Z: a multi-client copy's two clients were "ended" but ran 5 more minutes and filled the Mac's room:
// the stop script ran in zsh, which leaves `$pp` whole, so `kill $pp` killed nothing and `for p in $pp` found
// nothing alive. A shell with IFS empty splits no expansion either, as zsh: the script must still end every process.
test('Mac: stopProcesses ends every pid in a shell that splits no $var, as zsh (a Mac\'s login shell)',{ skip: !shWorks() && 'no sh here' }, () => {
  const script = macStopAll([111111, 222222]);
  // The script sets a, i, k and p itself: the test's own pids are kept as first_pid and second_pid.
  const run = `IFS=; sleep 30 & first_pid=$!; sleep 30 & second_pid=$!; s=$(printf '%s' "$SCRIPT" | sed "s/111111/$first_pid/g; s/222222/$second_pid/g"); `
    + `eval "$s"; for q in $first_pid $second_pid; do [ "$q" -gt 1 ] && kill -0 $q 2>/dev/null && echo "ALIVE $q" && kill -9 $q; done; exit 0`;
  const out = spawnSync('sh', ['-c', run], { env: { ...process.env, SCRIPT: script }, encoding: 'utf8', timeout: 20_000 });
  assert.equal(out.status, 0, out.stderr);
  assert.doesNotMatch(out.stdout, /ALIVE/, `a process outlived the stop script:\n${out.stdout}`);
  assert.match(out.stdout, /GATEWAY_JSON:true/);
});

// A killed Studio stays in the process table while macOS clears it away, and `kill -0` finds it there.
test('Mac: a killed process macOS is still ending counts as ended; one still running does not, and its state is told', { skip: !shWorks() && 'no sh here' }, () => {
  /** The stop scripts against a process that `kill -0` always finds and ps gives this state for. @param {string} script @param {string} stat */
  const stop = (script, stat) => spawnSync('sh', ['-c', `kill() { return 0; }; sleep() { :; }; ps() { echo "$STAT"; }; ${script}`], { env: { ...process.env, STAT: stat }, encoding: 'utf8', timeout: 20_000, windowsHide: true }).stdout;
  for (const script of [macStop(111111), macStopAll([111111, 222222])]) {
    for (const stat of ['Z', 'UE', '?Es']) assert.match(stop(script, stat), /GATEWAY_JSON:true/, stat);
    const alive = stop(script, 'Ss');
    assert.match(alive, /GATEWAY_JSON:false/);
    assert.match(alive, /^STATE Ss/m);
  }
});

test('Mac: the sign-in scan reads ~/Library/Logs/Roblox and answers the raw lines', async () => {
  const lines = ['LOG 0.749.0_20261203T041306Z_Studio_7e943_last.log', 'PLACE -localPlaceFile /Users/me/.rag/places/jungle-base-20261203-041302.rbxl', '2026-12-03T04:13:07.867Z,1.0,ee7fe180,6,Info [FLog::StudioKeyEvents] show login dialog [start]', 'GATEWAY_JSON:true'].join('\n');
  const a = host([lines]);
  const out = await a.host.scanSignIn();
  assertV2(a.fake, 'macLocal.scan');
  const [log] = parseSignInScan(out);
  assert.equal(log.place, '/Users/me/.rag/places/jungle-base-20261203-041302.rbxl');
  assert.equal(log.events[0].kind, 'dialog');
});

test('Mac on this Mac: test copies, captures and the Studio account are plain files under the home folder', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'placehost-mac-'));
  try {
    const a = host([], { home });
    const written = await a.host.writePlace('harbor-20261204-120000.rbxl', Buffer.from('place'));
    assert.equal(written.path, path.join(home, '.rag', 'places', 'harbor-20261204-120000.rbxl'));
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
    fs.mkdirSync(path.join(home, 'Library', 'Roblox', 'tmp-capture-storage', 'mcp'), { recursive: true });
    fs.writeFileSync(path.join(home, 'Library', 'Roblox', 'tmp-capture-storage', 'mcp', 'v.mp4'), 'mp4');
    assert.equal(String(await a.host.readCapture(['mcp', 'v.mp4'])), 'mp4');
    await assert.rejects(a.host.readCapture('mcp/missing.mp4'), /ENOENT/);

    // The account the newest Studio log names, and its AssistantSettings file (per-account MCP switch, 64a004e).
    const log = '0.749.0_20261207T100000Z_Studio_abc_last.log';
    fs.mkdirSync(path.join(home, 'Library', 'Logs', 'Roblox'), { recursive: true });
    fs.writeFileSync(path.join(home, 'Library', 'Logs', 'Roblox', log), 'Info user profile ID: 1234567\n');
    assert.deepEqual(await a.host.readStudioAccount(), { userId: '1234567', log, settings: null }, 'no settings file yet');
    await a.host.writeAssistantSettings('1234567', '{"mcp-server":{"enabled":true}}');
    assert.equal(fs.readFileSync(path.join(home, 'Library', 'Roblox', 'AssistantSettings', '1234567.json'), 'utf8'), '{"mcp-server":{"enabled":true}}');
    assert.equal((await a.host.readStudioAccount())?.settings, '{"mcp-server":{"enabled":true}}');
    assert.equal(a.fake.calls.length, 0, 'no process for local files');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Mac: each Studio's own log says whether it ever opened a place", async () => {
  const said = [
    'PID 87086 0.751.0.7511605_20261230T021243Z_Studio_b7c61_last.log',
    'PID 88520 0.751.0.7511605_20261230T021620Z_Studio_1074d_last.log',
    'OPEN 2026-12-30T02:17:00Z,1.0,1,6 [FLog::StudioKeyEvents] open place (identifier = ) [start]',
    'PID 99999 0.751.0.7511605_20261230T021716Z_Studio_2c8e5_last.log',
    'OPEN 2026-12-30T02:17:20Z,1.0,1,6 [FLog::StudioKeyEvents] open place (identifier = /Users/me/My Game.rbxl) [start]',
    'GATEWAY_JSON:true',
  ].join('\n');
  const a = host([PS, said]);
  assert.deepEqual((await a.host.studioLogPlaces()).map((l) => [l.pid, l.noPlace, l.file]), [
    [87086, true, null],
    [88520, false, null], // a new place, which has no name yet
    [99999, false, '/Users/me/My Game.rbxl'],
  ]);
  const script = a.fake.calls[1].args.at(-1);
  assert.match(script, /^for p in 87086 88520 99999; do /);
  assert.doesNotMatch(script, /\bkill\b|\brm\b|>(?!\/dev\/null)/, 'it only reads');
  assert.deepEqual(parseMacLogPlaces(said.replace('GATEWAY_JSON:true', '')), [], 'cut short: nothing is known');
  const none = host(['']);
  assert.deepEqual(await none.host.studioLogPlaces(), []);
  assert.equal(none.fake.calls.length, 1);
});
