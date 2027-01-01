// The real Mac place host (src/machines/hosts/mac.js), on this Mac, against a
// fake runner. Unchanged scripts match v2's lib/place-hosts.js. Nothing
// here starts a Studio (one test runs a stop script on sleeps).
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMacHost } from '../src/machines/hosts/mac.js';

import { createFakeRunner } from '../src/machines/hosts/fakeRun.js';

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
