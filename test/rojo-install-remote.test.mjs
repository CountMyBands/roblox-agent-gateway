// The Studio plugin install on a Windows machine reached over SSH, and on a
// machine paired by code through its app (features/rojo/install.js):
//   - Windows: one ssh command whose remote command is
//     `powershell <args> -EncodedCommand <script>` (cmd or PowerShell as the
//     default shell read it the same); the script writes into that user's
//     %LOCALAPPDATA%\Roblox\Plugins; the bytes go on stdin as base64 lines;
//     only the two old file names are removed; the secret never reaches the
//     command line or Activity;
//   - a paired machine: the bytes cross the device link in pieces and the app
//     writes the file in its own plugins folder (devices/client.js).
// Only the fake runner (machines/hosts/fakeRun.js) and a fake hub socket: no
// process, no ssh, no real machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { createFakeRunner } from '../src/machines/hosts/fakeRun.js';
import { decodePowerShell } from '../src/machines/hosts/common.js';
import { PLUGIN_FILE_NAMES, checkPluginName, windowsPluginInstallScript, writePluginFiles } from '../src/features/rojo/install.js';
import { createDeviceClient } from '../src/devices/client.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME } from '../src/constants/devices.js';
import { STUDIO_HOST_POWERSHELL_ARGS, STUDIO_HOST_RESULT_MARK } from '../src/constants/launches.js';
import { ROJO_GATEWAY_PLUGIN_FILE_NAME, ROJO_GATEWAY_PLUGIN_OLD_FILE_NAMES, ROJO_MANAGER_PORT, ROJO_PLUGIN_FILE_NAME } from '../src/constants/rojo.js';
import { tmpDir, waitFor } from './helpers.mjs';

const MARK = STUDIO_HOST_RESULT_MARK;
const FOLDER = 'C:\\Users\\igloo\\AppData\\Local\\Roblox\\Plugins';
/** The bytes a call carried on stdin, decoded from its base64 lines. @param {Buffer} input */
const fromLines = (input) => Buffer.concat(String(input).split('\n').filter(Boolean).map((l) => Buffer.from(l, 'base64')));
/** The secret written into a plugin's config. @param {string} text */
const secretOf = (text) => /SECRET = "([0-9a-f]{64})"/.exec(text)?.[1] ?? null;
/** What the install script answers there: the file's size, and the old files it found and removed. @param {*} call @param {string[]} [present] */
const answer = (call, present = ['RojoMultiplex.rbxm']) => `${MARK}${JSON.stringify({ path: `${FOLDER}\\${ROJO_GATEWAY_PLUGIN_FILE_NAME}`, size: fromLines(call.input).length, removed: present.map((n) => `${FOLDER}\\${n}`) })}\n`;

/** A world with 'igloo', a Windows machine over SSH. @param {*} run */
async function windowsWorld(run) {
  const w = await createRojoWorld({ machines: [{ id: 'win' }, { id: 'igloo', remote: true }], values: { machines: { igloo: { 'machines.os': 'windows' } } }, deps: { run } });
  return w;
}

test('Windows over SSH: one powershell command, the script writes into that user\'s plugins folder, the bytes on stdin as base64 lines', async () => {
  const fake = createFakeRunner((call) => answer(call));
  const w = await windowsWorld(fake.run);
  const out = await w.feature.api.installPlugin({ machine: 'igloo' });
  assert.deepEqual(out, { installed: `${FOLDER}\\${ROJO_GATEWAY_PLUGIN_FILE_NAME}`, removed: [`${FOLDER}\\RojoMultiplex.rbxm`], machine: 'igloo' });

  assert.equal(fake.calls.length, 1, 'one file, one command');
  const [call] = fake.calls;
  assert.equal(call.command, 'ssh');
  assert.deepEqual(call.args.slice(0, 2), ['-T', 'alex@igloo'], "the machine's own ssh arguments, its StudioMCP command swapped out");
  assert.equal(call.args.length, 3);
  // The remote command: plain words and one base64 script, nothing cmd or PowerShell would read differently.
  const remote = call.args[2];
  assert.match(remote, new RegExp(`^powershell ${STUDIO_HOST_POWERSHELL_ARGS.join(' ')} [A-Za-z0-9+/=]+$`));
  assert.equal(call.script, windowsPluginInstallScript(ROJO_GATEWAY_PLUGIN_FILE_NAME, ROJO_GATEWAY_PLUGIN_OLD_FILE_NAMES));
  assert.equal(decodePowerShell(remote.split(' ').at(-1)), call.script);
  assert.match(call.script, /\$d=Join-Path \$env:LOCALAPPDATA 'Roblox\\Plugins'\n\$p=Join-Path \$d 'RobloxAgentGateway\.rbxmx'\n/);
  assert.match(call.script, /\$f=\[IO\.File\]::Create\(\$p\+'\.part'\)\ntry\{foreach\(\$l in \$input\)\{if\(\$l\)\{\$b=\[Convert\]::FromBase64String\(\$l\)/, 'it reads stdin through $input, line by line');
  assert.match(call.script, /Move-Item -Force -LiteralPath \(\$p\+'\.part'\) -Destination \$p/, 'through a .part file and a rename');
  assert.match(call.script, /foreach\(\$n in @\('RojoMultiplex\.rbxm','AgentGatewayRojo\.rbxmx'\)\)\{\$o=Join-Path \$d \$n;if\(Test-Path -LiteralPath \$o -PathType Leaf\)\{Remove-Item -LiteralPath \$o -Force/, 'only the two old names, by exact name');
  assert.equal((call.script.match(/Remove-Item/g) ?? []).length, 2, "one Remove-Item for the old names, one for a failed write's .part");
  assert.doesNotMatch(call.script, /Remove-Item[^\n]*\*|Get-ChildItem/, 'no wildcard, no folder listing');
  assert.equal(call.options.timeoutMs, 60_000);

  // The bytes: base64 lines on stdin, decoding to this machine's own copy.
  assert.match(String(call.input), /^[A-Za-z0-9+/=\n]+$/);
  const sent = fromLines(call.input).toString('utf8');
  assert.match(sent, /^<roblox version="4">/);
  assert.match(sent, new RegExp(`PORT = ${ROJO_MANAGER_PORT},\n\tMACHINE = "igloo",\n\tSECRET = "[0-9a-f]{64}",`), 'the forwarded plugin port, its machine, its own secret');
  const secret = secretOf(sent);
  assert.ok(secret);
  assert.equal(await w.feature.api.pluginSecrets.machineOf(secret), 'igloo', 'the secret names that machine');

  // The secret is nowhere but stdin: not in the arguments, the script or Activity.
  for (const text of [call.args.join(' '), call.script, JSON.stringify(w.activity.list())]) {
    assert.ok(!text.includes(secret), 'the secret never reaches the command line or Activity');
  }
  const events = JSON.stringify(w.activity.list());
  assert.match(events, /installed the gateway's Studio plugin on 'igloo' at C:\\\\Users\\\\igloo\\\\AppData\\\\Local\\\\Roblox\\\\Plugins\\\\RobloxAgentGateway\.rbxmx \(removed RojoMultiplex\.rbxm\)/);

  // Nothing there to remove: removed is empty.
  const none = createFakeRunner((c) => answer(c, []));
  const w2 = await windowsWorld(none.run);
  assert.deepEqual((await w2.feature.api.installPlugin({ machine: 'igloo' })).removed, []);
});

test('Windows over SSH: a failed, partial or unreachable install says why', async () => {
  const cases = [
    [() => ({ code: 255, stdout: '', stderr: 'ssh: connect to host igloo port 22: Connection timed out' }), /failed: ssh: connect to host igloo port 22: Connection timed out/],
    [() => `${MARK}${JSON.stringify({ error: "Access to the path 'C:\\Users\\igloo\\AppData\\Local\\Roblox\\Plugins\\RobloxAgentGateway.rbxmx.part' is denied." })}\n`, /failed: Access to the path .* is denied\./],
    [(c) => `${MARK}${JSON.stringify({ path: `${FOLDER}\\x`, size: fromLines(c.input).length - 1, removed: [] })}\n`, /failed: the file at .* has \d+ bytes, not \d+/],
    [() => ({ code: 1, stdout: '', stderr: '', problem: 'timed out after 60 s' }), /failed: timed out after 60 s/],
    [() => new Error('spawn ssh ENOENT'), /failed: spawn ssh ENOENT/],
  ];
  for (const [reply, why] of cases) {
    const fake = createFakeRunner((call) => reply(call));
    const w = await windowsWorld(fake.run);
    const out = await w.feature.api.installPlugin({ machine: 'igloo' });
    assert.match(out.error, why);
    assert.match(out.error, /^Installing the Rojo plugin on 'igloo' failed: /);
  }
  // No runner: refused before anything is made.
  const norun = await createRojoWorld({ machines: [{ id: 'win' }, { id: 'igloo', remote: true }], values: { machines: { igloo: { 'machines.os': 'windows' } } } });
  assert.match((await norun.feature.api.installPlugin({ machine: 'igloo' })).error, /no process runner/);
});

test('only the gateway\'s own plugin file names are ever written or removed', () => {
  assert.deepEqual([...PLUGIN_FILE_NAMES].sort(), [ROJO_GATEWAY_PLUGIN_FILE_NAME, ROJO_PLUGIN_FILE_NAME, ...ROJO_GATEWAY_PLUGIN_OLD_FILE_NAMES].filter((n, i, a) => a.indexOf(n) === i).sort());
  for (const bad of ['..\\x.rbxm', 'Other.rbxm', '*', 'RojoMultiplex.rbxm\'; rm -rf ~', '']) {
    assert.throws(() => checkPluginName(bad), /not a plugin file the gateway installs/);
    assert.throws(() => windowsPluginInstallScript(ROJO_GATEWAY_PLUGIN_FILE_NAME, [bad]), /not a plugin file/);
  }
  // The fallback (Rojo Multiplex) removes the gateway's plugin, and never the file it writes.
  const fallback = windowsPluginInstallScript(ROJO_PLUGIN_FILE_NAME, [ROJO_GATEWAY_PLUGIN_FILE_NAME, ROJO_PLUGIN_FILE_NAME]);
  assert.match(fallback, /\$p=Join-Path \$d 'RojoMultiplex\.rbxm'/);
  assert.match(fallback, /foreach\(\$n in @\('RobloxAgentGateway\.rbxmx'\)\)/);
  // writePluginFiles leaves every other plugin alone.
  // It is staged beside the plugins folder, never inside it, and a .part an older version left inside is removed.
  const parent = tmpDir();
  const dir = path.join(parent, 'Plugins');
  fs.mkdirSync(dir);
  for (const n of ['RojoMultiplex.rbxm', 'AgentGatewayRojo.rbxmx', 'Mine.rbxmx', `${ROJO_GATEWAY_PLUGIN_FILE_NAME}.part`]) fs.writeFileSync(path.join(dir, n), 'x');
  const out = writePluginFiles({ dir, name: ROJO_GATEWAY_PLUGIN_FILE_NAME, bytes: Buffer.from('<roblox/>'), remove: ROJO_GATEWAY_PLUGIN_OLD_FILE_NAMES });
  assert.deepEqual(fs.readdirSync(dir).sort(), ['Mine.rbxmx', ROJO_GATEWAY_PLUGIN_FILE_NAME]);
  assert.deepEqual(fs.readdirSync(parent), ['Plugins'], 'nothing staged is left beside it');
  assert.equal(out.removed.length, 2);
  // A write that fails leaves nothing behind, inside the folder or beside it.
  fs.rmSync(path.join(dir, ROJO_GATEWAY_PLUGIN_FILE_NAME));
  fs.mkdirSync(path.join(dir, ROJO_GATEWAY_PLUGIN_FILE_NAME, 'blocker'), { recursive: true });
  assert.throws(() => writePluginFiles({ dir, name: ROJO_GATEWAY_PLUGIN_FILE_NAME, bytes: Buffer.from('<roblox/>') }));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['Mine.rbxmx', ROJO_GATEWAY_PLUGIN_FILE_NAME]);
  assert.deepEqual(fs.readdirSync(parent), ['Plugins']);
});

// ------------------------------------------------------------ a machine paired by code

/** A hub that welcomes the app and asks it things, over a fake socket (as devices-client-pieces.test.mjs). */
class FakeHubSocket extends EventEmitter {
  OPEN = 1;
  readyState = 1;
  nextId = 1;
  /** @type {Map<number, (m: *) => void>} */
  waiting = new Map();
  /** @type {*[]} what the hub sent */
  sent = [];
  constructor() { super(); setImmediate(() => this.emit('open')); }
  /** @param {string} text */
  send(text) {
    const m = JSON.parse(text);
    if (m.type === 'hello') setImmediate(() => this.emit('message', JSON.stringify({ type: 'welcome', machine: m.machine, heartbeatMs: 60_000 })));
    if (m.type === 'response') { this.waiting.get(m.id)?.(m); this.waiting.delete(m.id); }
  }
  /** @param {string} method @param {*} [params] */
  ask(method, params = {}) {
    const id = this.nextId++;
    this.sent.push({ method, params });
    return new Promise((resolve, reject) => {
      this.waiting.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
      this.emit('message', JSON.stringify({ type: 'request', id, method, params }));
    });
  }
  close() { this.terminate(); }
  terminate() { if (this.readyState === 3) return; this.readyState = 3; this.emit('close'); }
}

test('a machine paired by code: the plugin crosses the device link in pieces and its app writes it in its own plugins folder', async (t) => {
  const pluginsDir = tmpDir();
  fs.writeFileSync(path.join(pluginsDir, 'RojoMultiplex.rbxm'), 'old');
  fs.writeFileSync(path.join(pluginsDir, 'Mine.rbxmx'), 'mine');
  const secrets = new MemorySecretStore();
  await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ hubUrl: 'http://hub.invalid:1', machine: 'imac', token: 'x'.repeat(64) }));
  /** @type {FakeHubSocket|null} */
  let hub = null;
  const lines = [];
  const client = createDeviceClient({
    secrets, pluginsDir, version: '3.0.0-test', hostname: 'imac', platform: 'darwin', log: (l) => lines.push(l),
    studioMcp: { kind: 'local', command: process.execPath, args: [] },
    connect: () => { hub = new FakeHubSocket(); return /** @type {*} */ (hub); },
  });
  client.start();
  t.after(() => client.stop());
  await waitFor(() => client.state.state === 'connected', 5000, 'the app to connect');
  const socket = /** @type {FakeHubSocket} */ (/** @type {*} */ (hub));

  // The hub's side: its device link's call(), here straight to the app's socket.
  const devices = { call: (/** @type {string} */ machine, /** @type {string} */ method, /** @type {*} */ params) => { assert.equal(machine, 'imac'); return socket.ask(method, params); } };
  const w = await createRojoWorld({ machines: [{ id: 'win' }, { id: 'imac', remote: true }], deps: { devices } });
  w.router.backends.get('imac').machine.transport = { kind: 'device', command: '' };
  const out = await w.feature.api.installPlugin({ machine: 'imac' });
  assert.deepEqual(out, { installed: path.join(pluginsDir, ROJO_GATEWAY_PLUGIN_FILE_NAME), removed: [path.join(pluginsDir, 'RojoMultiplex.rbxm')], machine: 'imac' });
  assert.deepEqual(fs.readdirSync(pluginsDir).sort(), ['Mine.rbxmx', ROJO_GATEWAY_PLUGIN_FILE_NAME], 'the old plugin gone, the user\'s own kept');
  const text = fs.readFileSync(out.installed, 'utf8');
  assert.match(text, new RegExp(`PORT = ${ROJO_MANAGER_PORT},\n\tMACHINE = "imac",\n\tSECRET = "[0-9a-f]{64}",`));
  assert.equal(await w.feature.api.pluginSecrets.machineOf(secretOf(text)), 'imac');
  assert.deepEqual(socket.sent.map((s) => s.method), ['plugin.installChunk', 'plugin.install'], 'one piece for a file under DEVICES_LINK_CHUNK_BYTES, then the install');
  assert.deepEqual(socket.sent[1].params.remove, [...ROJO_GATEWAY_PLUGIN_OLD_FILE_NAMES]);
  assert.ok(!JSON.stringify(w.activity.list()).includes(secretOf(text)), 'the secret is not in Activity');
  assert.ok(!lines.join('\n').includes(secretOf(text)), "nor in the app's log");

  // The app writes only the gateway's own plugin names, whatever it is asked.
  await socket.ask('plugin.installChunk', { upload: 'u', index: 0, data: Buffer.from('x').toString('base64') });
  await assert.rejects(socket.ask('plugin.install', { upload: 'u', name: '..\\..\\evil.rbxm', remove: [], size: 1, pieces: 1 }), /not a plugin file the gateway installs/);
  await socket.ask('plugin.installChunk', { upload: 'v', index: 0, data: Buffer.from('x').toString('base64') });
  await assert.rejects(socket.ask('plugin.install', { upload: 'v', name: ROJO_GATEWAY_PLUGIN_FILE_NAME, remove: ['Mine.rbxmx'], size: 1, pieces: 1 }), /not a plugin file/);
  assert.ok(fs.existsSync(path.join(pluginsDir, 'Mine.rbxmx')));

  // An app link that fails says why; no device link at all is refused.
  const failing = await createRojoWorld({ machines: [{ id: 'win' }, { id: 'imac', remote: true }], deps: { devices: { call: async () => { throw new Error("this app has no 'plugin.installChunk'; update it"); } } } });
  failing.router.backends.get('imac').machine.transport = { kind: 'device', command: '' };
  assert.match((await failing.feature.api.installPlugin({ machine: 'imac' })).error, /^Installing the Rojo plugin on 'imac' failed: this app has no 'plugin.installChunk'; update it$/);
  const nolink = await createRojoWorld({ machines: [{ id: 'win' }, { id: 'imac', remote: true }] });
  nolink.router.backends.get('imac').machine.transport = { kind: 'device', command: '' };
  assert.match((await nolink.feature.api.installPlugin({ machine: 'imac' })).error, /no device link/);
});
