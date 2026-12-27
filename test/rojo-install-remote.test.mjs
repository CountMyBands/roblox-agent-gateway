// The Studio plugin install (features/rojo/install.js) on a machine paired by
// code: the bytes cross the device link in pieces and its app writes the file
// in its own plugins folder (devices/client.js), touching nothing else there
// (the user, 2026-12-08: installs no longer delete old-named plugins); the
// secret never reaches Activity or the app's log. Only a fake hub socket and
// temp folders: no process, no real machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { PLUGIN_FILE_NAMES, checkPluginName, writePluginFiles } from '../src/features/rojo/install.js';
import { createDeviceClient } from '../src/devices/client.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME } from '../src/constants/devices.js';
import { ROJO_GATEWAY_PLUGIN_FILE_NAME, ROJO_MANAGER_PORT } from '../src/constants/rojo.js';
import { tmpDir, waitFor } from './helpers.mjs';

/** The secret written into a plugin's config. @param {string} text */
const secretOf = (text) => /SECRET = "([0-9a-f]{64})"/.exec(text)?.[1] ?? null;

test("only the gateway's own plugin file name is ever written; other plugins, old-named ones too, are left alone (the user, 2026-12-08)", async () => {
  assert.deepEqual([...PLUGIN_FILE_NAMES], [ROJO_GATEWAY_PLUGIN_FILE_NAME]);
  for (const bad of ['..\\x.rbxm', 'Other.rbxm', '*', 'RojoMultiplex.rbxm', 'RojoMultiplex.rbxm\'; rm -rf ~', '']) {
    assert.throws(() => checkPluginName(bad), /not a plugin file the gateway installs/);
  }
  // writePluginFiles leaves every other plugin alone.
  // It is staged beside the plugins folder, never inside it, and a .part an older version left inside is removed.
  const parent = tmpDir();
  const dir = path.join(parent, 'Plugins');
  fs.mkdirSync(dir);
  for (const n of ['RojoMultiplex.rbxm', 'AgentGatewayRojo.rbxmx', 'Mine.rbxmx', `${ROJO_GATEWAY_PLUGIN_FILE_NAME}.part`]) fs.writeFileSync(path.join(dir, n), 'x');
  const out = await writePluginFiles({ dir, name: ROJO_GATEWAY_PLUGIN_FILE_NAME, bytes: Buffer.from('<roblox/>') });
  assert.deepEqual(out, { installed: path.join(dir, ROJO_GATEWAY_PLUGIN_FILE_NAME) });
  assert.deepEqual(fs.readdirSync(dir).sort(), ['AgentGatewayRojo.rbxmx', 'Mine.rbxmx', 'RojoMultiplex.rbxm', ROJO_GATEWAY_PLUGIN_FILE_NAME].sort());
  assert.deepEqual(fs.readdirSync(parent), ['Plugins'], 'nothing staged is left beside it');
  // A write that fails leaves nothing behind, inside the folder or beside it.
  fs.rmSync(path.join(dir, ROJO_GATEWAY_PLUGIN_FILE_NAME));
  fs.mkdirSync(path.join(dir, ROJO_GATEWAY_PLUGIN_FILE_NAME, 'blocker'), { recursive: true });
  await assert.rejects(writePluginFiles({ dir, name: ROJO_GATEWAY_PLUGIN_FILE_NAME, bytes: Buffer.from('<roblox/>') }));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['AgentGatewayRojo.rbxmx', 'Mine.rbxmx', 'RojoMultiplex.rbxm', ROJO_GATEWAY_PLUGIN_FILE_NAME].sort());
  assert.deepEqual(fs.readdirSync(parent), ['Plugins']);
});

test('a disk that holds the write (macOS asking about Documents) holds up only the install: the app goes on, and a second install waits its turn', async () => {
  const parent = tmpDir();
  const dir = path.join(parent, 'Plugins');
  /** @type {() => void} */
  let allow = () => {};
  const asked = new Promise((resolve) => { allow = () => resolve(undefined); });
  /** @type {string[]} */
  const steps = [];
  const files = /** @type {*} */ ({
    ...fs.promises,
    writeFile: async (/** @type {string} */ f, /** @type {Buffer} */ b) => { steps.push(`write ${b}`); await fs.promises.writeFile(f, b); },
    rename: async (/** @type {string} */ a, /** @type {string} */ b) => { await asked; await fs.promises.rename(a, b); },
  });
  const install = (/** @type {string} */ text) => writePluginFiles({ dir, name: ROJO_GATEWAY_PLUGIN_FILE_NAME, bytes: Buffer.from(text), files });
  const both = Promise.all([install('one'), install('two')]);
  await waitFor(() => steps.length, 5000, 'the first write');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(steps, ['write one'], 'the second waits');
  assert.ok(!fs.existsSync(path.join(dir, ROJO_GATEWAY_PLUGIN_FILE_NAME)));
  allow();
  await both;
  assert.equal(fs.readFileSync(path.join(dir, ROJO_GATEWAY_PLUGIN_FILE_NAME), 'utf8'), 'two');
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
  await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ hubUrl: 'http://127.0.0.1:1', machine: 'imac', token: 'x'.repeat(64) }));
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
  const out = await w.feature.api.installPlugin({ machine: 'imac' });
  assert.deepEqual(out, { installed: path.join(pluginsDir, ROJO_GATEWAY_PLUGIN_FILE_NAME), machine: 'imac' });
  assert.deepEqual(fs.readdirSync(pluginsDir).sort(), ['Mine.rbxmx', 'RojoMultiplex.rbxm', ROJO_GATEWAY_PLUGIN_FILE_NAME].sort(), 'every other plugin kept');
  const text = fs.readFileSync(out.installed, 'utf8');
  assert.match(text, new RegExp(`PORT = ${ROJO_MANAGER_PORT},\n\tMACHINE = "imac",\n\tSECRET = "[0-9a-f]{64}",`));
  assert.equal(await w.feature.api.pluginSecrets.machineOf(secretOf(text)), 'imac');
  assert.deepEqual(socket.sent.map((s) => s.method), ['plugin.installChunk', 'plugin.install'], 'one piece for a file under DEVICES_LINK_CHUNK_BYTES, then the install');
  assert.equal(socket.sent[1].params.remove, undefined, 'nothing to remove is sent');
  assert.ok(w.activity.list().some((e) => e.message === `installed the gateway's Studio plugin on 'imac' at ${out.installed}`), 'Activity says where');
  assert.ok(!JSON.stringify(w.activity.list()).includes(secretOf(text)), 'the secret is not in Activity');
  assert.ok(!lines.join('\n').includes(secretOf(text)), "nor in the app's log");

  // The app writes only the gateway's own plugin names, whatever it is asked.
  await socket.ask('plugin.installChunk', { upload: 'u', index: 0, data: Buffer.from('x').toString('base64') });
  await assert.rejects(socket.ask('plugin.install', { upload: 'u', name: '..\\..\\evil.rbxm', size: 1, pieces: 1 }), /not a plugin file the gateway installs/);
  // An older hub's remove list is ignored: no other file is ever deleted.
  await socket.ask('plugin.installChunk', { upload: 'v', index: 0, data: Buffer.from('x').toString('base64') });
  await socket.ask('plugin.install', { upload: 'v', name: ROJO_GATEWAY_PLUGIN_FILE_NAME, remove: ['Mine.rbxmx', 'RojoMultiplex.rbxm'], size: 1, pieces: 1 });
  assert.ok(fs.existsSync(path.join(pluginsDir, 'Mine.rbxmx')));
  assert.ok(fs.existsSync(path.join(pluginsDir, 'RojoMultiplex.rbxm')));

  // An app link that fails says why; no device link at all is refused.
  const failing = await createRojoWorld({ machines: [{ id: 'win' }, { id: 'imac', remote: true }], deps: { devices: { call: async () => { throw new Error("this app has no 'plugin.installChunk'; update it"); } } } });
  assert.match((await failing.feature.api.installPlugin({ machine: 'imac' })).error, /^Installing the Rojo plugin on 'imac' failed: this app has no 'plugin.installChunk'; update it$/);
  const nolink = await createRojoWorld({ machines: [{ id: 'win' }, { id: 'imac', remote: true }], deps: { devices: null } });
  assert.match((await nolink.feature.api.installPlugin({ machine: 'imac' })).error, /no device link/);
});
