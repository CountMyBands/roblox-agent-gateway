// The gateway's one Studio plugin (src/features/rojo/plugin/: Rojo's client
// from Alex's Rojo Multiplex fork with the gateway built in), its install and
// updates (install.js, pluginUpdates.js), and its side of the plugin API
// (pluginApi.js, manager.js, pluginSecrets.js):
//   - the checked-in build matches its sources and carries no secret, and the
//     plugin sends its own only in a header;
//   - the install writes one file per machine (its port, machine id and own
//     secret, kept only hashed) and never touches the user's other plugins; on
//     a machine paired by code the bytes cross the device link in pieces and
//     its app writes the file;
//   - a new build reaches every machine once, and a failed install is not
//     tried again in a loop;
//   - the plugin API lists every project on every machine with its host and
//     holder, and grants or refuses per the lease rules, including the user's
//     own window and its confirm (by: 'user'); every request needs a machine
//     secret and is pinned to that machine.
// Luau can't run here, so the contract around it is tested. Studios, Rojo and
// the device link are fakes (fakes.js; the Mac's app hosts its project with
// the real devices/rojoHost.js on fake processes); the build is read, never
// rebuilt.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRojoWorld, FakeAppTunnels, FakeRojoProcesses } from '../src/features/rojo/fakes.js';
import { createRojoHost } from '../src/devices/rojoHost.js';
import { PLUGIN_FILE_NAMES, checkPluginName, writePluginFiles } from '../src/features/rojo/install.js';
import { CONFIG_MODULE, PLUGIN_BUILD, PLUGIN_BUILD_INFO, PLUGIN_DIR, buildId, configSource, modelHash, readBuild, sourceHash } from '../src/features/rojo/plugin/model.js';
import { createPluginSecrets } from '../src/features/rojo/pluginSecrets.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME } from '../src/constants/devices.js';
import { createDeviceClient } from './closing.mjs';
import { tmpDir, waitFor } from './helpers.mjs';
import { ROJO_GATEWAY_PLUGIN_AUTOMATION_VERSION, ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS, ROJO_GATEWAY_PLUGIN_FILE_NAME, ROJO_GATEWAY_PLUGIN_UPDATES_FILE, ROJO_GATEWAY_PLUGIN_VERSION, ROJO_MANAGER_PORT, ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY_PANEL_TEXT, ROJO_GATEWAY_PLUGIN_UNLISTED_GRACE_MS, ROJO_GATEWAY_PLUGIN_UNLISTED_PANEL_TEXT, ROJO_PLUGIN_SECRET_HEADER, ROJO_PLUGIN_SECRET_PREFIX, ROJO_SYNC_REATTACH_EVERY_MS, ROJO_SYNC_REATTACH_TRIES, ROJO_PLUGIN_COPY_SYNC_AUTOMATION_VERSION } from '../src/constants/rojo.js';

// ------------------------------------------------------------ the model file

/**
 * A small XML reader for Roblox models: checks every tag closes in order
 * (CDATA sections read as text) and returns the Item tree.
 * @param {string} xml
 */
function readModel(xml) {
  const root = { cls: 'root', props: {}, children: [] };
  const stack = [{ tag: '#doc', node: root }];
  let prop = null;
  let i = 0;
  const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  while (i < xml.length) {
    if (xml.startsWith('<![CDATA[', i)) {
      const end = xml.indexOf(']]>', i);
      assert.ok(end > 0, 'CDATA closes');
      if (prop) prop.text += xml.slice(i + 9, end);
      i = end + 3;
      continue;
    }
    if (xml[i] !== '<') {
      const next = xml.indexOf('<', i);
      const text = xml.slice(i, next < 0 ? xml.length : next);
      if (prop) prop.text += unescape(text);
      else assert.match(text, /^\s*$/, 'no stray text between tags');
      i = next < 0 ? xml.length : next;
      continue;
    }
    const end = xml.indexOf('>', i);
    const tag = xml.slice(i + 1, end);
    i = end + 1;
    if (tag.startsWith('/')) {
      const name = tag.slice(1);
      const open = stack.pop();
      assert.equal(open.tag, name, `</${name}> closes <${open.tag}>`);
      if (open.prop) { stack.at(-1).node.props[open.prop.name] = open.prop.text; prop = null; }
      continue;
    }
    if (tag.endsWith('/')) continue; // <empty/>
    const name = /^([\w:]+)/.exec(tag)[1];
    const attrs = Object.fromEntries([...tag.matchAll(/([\w:]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    if (name === 'Item') {
      const node = { cls: attrs.class, props: {}, children: [] };
      stack.at(-1).node.children.push(node);
      stack.push({ tag: name, node });
    } else if (stack.at(-1).tag === 'Properties') {
      prop = { name: attrs.name, text: '' };
      stack.push({ tag: name, node: stack.at(-1).node, prop });
    } else {
      stack.push({ tag: name, node: stack.at(-1).node });
    }
  }
  assert.equal(stack.length, 1, 'every tag is closed');
  return root;
}

/** @param {*} node @param {...string} names */
const child = (node, ...names) => names.reduce((n, name) => {
  const found = n?.children.find((c) => c.props.Name === name);
  assert.ok(found, `${n?.props.Name ?? 'root'} has ${name}`);
  return found;
}, node);

const model = readModel(readBuild());
const configOf = (xml) => child(readModel(xml), 'Rojo', 'Plugin', CONFIG_MODULE).props.Source;
/** The secret in an installed plugin's config. @param {string} xml */
const secretOf = (xml) => /SECRET = "([0-9a-f]{64})"/.exec(configOf(xml))?.[1] ?? null;
/** The keys a Luau `return { KEY = value, ... }` module sets, in its order. @param {string} source */
const keysOf = (source) => [...source.matchAll(/^\t([A-Z_]+) = /gm)].map((m) => m[1]);
/** Lets what a report or a look started finish: with fakes only, a few turns of the event loop. */
const settle = async () => { for (let n = 0; n < 20; n += 1) await new Promise((r) => setImmediate(r)); };

test('the checked-in build is current (npm run build:plugin), whole, and carries no secret and no test code', () => {
  const info = JSON.parse(fs.readFileSync(PLUGIN_BUILD_INFO, 'utf8'));
  assert.equal(info.file, ROJO_GATEWAY_PLUGIN_FILE_NAME);
  assert.equal(info.sourceSha256, sourceHash(), 'the plugin sources changed since the last build: run npm run build:plugin');
  assert.equal(info.modelSha256, modelHash(fs.readFileSync(PLUGIN_BUILD, 'utf8')), 'the built file was changed by hand');
  assert.match(info.rojo, /^Rojo \d+\.\d+\.\d+/);
  // The vendored source says where it came from, under its licence.
  const source = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'SOURCE.json'), 'utf8'));
  assert.match(source.source.commit, /^[0-9a-f]{40}$/);
  assert.match(fs.readFileSync(path.join(PLUGIN_DIR, 'LICENSE.txt'), 'utf8'), /^Mozilla Public License Version 2\.0/);

  const rojo = child(model, 'Rojo');
  const plugin = child(rojo, 'Plugin');
  for (const name of ['Roact', 'Flipper', 'Promise', 't', 'Highlighter', 'msgpack', 'Log', 'Http', 'Fmt', 'RbxDom']) child(rojo, 'Packages', name);
  for (const name of ['Main', 'Loader', 'App', 'ServeSession', 'ApiContext', 'Gateway', 'GatewayAuth']) child(plugin, name);
  const names = [];
  const walk = (n) => { names.push(n.props.Name); n.children.forEach(walk); };
  walk(rojo);
  assert.deepEqual(names.filter((n) => /TestEZ|\.spec$|^runTests$/.test(n)), []);
  const config = child(plugin, CONFIG_MODULE).props.Source;
  assert.match(config, /SECRET = "",/);
  assert.deepEqual(keysOf(config), keysOf(configSource({ port: 1, machine: 'x', secret: 'ab' })), 'the keys each install writes');
  assert.match(child(plugin, 'Loader').props.Source, /local MACHINE_KEYS = \{ "SECRET", "PORT", "MACHINE" \}/, 'a build swapped in keeps the installed secret: it never travels');
});

test('the plugin sends its secret only as a header: in no URL (Studio logs them), and in no error text it reports', () => {
  const dir = path.join(PLUGIN_DIR, 'src');
  const auth = fs.readFileSync(path.join(dir, 'GatewayAuth.lua'), 'utf8');
  assert.match(auth, /function GatewayAuth\.safeText[\s\S]*string\.find\(text, GatewayConfig\.SECRET, 1, true\) then\s+return nil/);
  assert.match(fs.readFileSync(path.join(dir, 'Gateway.lua'), 'utf8'), /errorMessage = GatewayAuth\.safeText\(errorMessage\)/);
  const api = fs.readFileSync(path.join(dir, 'ApiContext.lua'), 'utf8');
  const ws = api.slice(api.indexOf('function ApiContext:connectWebSocket'));
  assert.match(ws, /local headers = GatewayAuth\.headers\(\)[\s\S]*CreateWebStreamClient[\s\S]*Headers = if next\(headers\) then headers else nil/, 'the header; no empty Headers table, which Studio refuses');
  assert.doesNotMatch(api, /GatewayAuth\.url/);
  assert.doesNotMatch(auth, /function GatewayAuth\.url|SECRET_QUERY/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'GatewayConfig.lua'), 'utf8'), /SECRET_QUERY/);
  assert.doesNotMatch(configSource({ port: 1, machine: 'm', secret: 'ab' }), /SECRET_QUERY|rag_plugin_secret/);
  // Every plugin source: the secret is read only in GatewayAuth, onto headers.
  for (const file of fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.lua'))) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    if (path.basename(file) !== 'GatewayAuth.lua' && path.basename(file) !== 'Loader.lua') assert.doesNotMatch(text, /GatewayConfig\.SECRET\b/, `${file} reads no secret`);
  }
});

test('the Studio panel marks Disconnect before stopping Rojo and keeps the intent until acknowledged', () => {
  const app = fs.readFileSync(path.join(PLUGIN_DIR, 'src', 'App', 'init.lua'), 'utf8');
  const gateway = fs.readFileSync(path.join(PLUGIN_DIR, 'src', 'Gateway.lua'), 'utf8');
  assert.match(app, /function App:stopSyncing\(\)\s+self\.pendingDisconnect = self\.managedProjectId\s+self\.automationApi:disconnect\(\)/);
  assert.match(app, /local disconnected = self\.pendingDisconnect\s+local answer, status = Gateway\.report\(external\.projectId, external\.status, external\.errorMessage, disconnected\)/);
  assert.match(gateway, /disconnected = disconnected,/);
  assert.match(app, /if disconnected and answer\.disconnected == disconnected then\s+self\.pendingDisconnect = nil/);
});

// ------------------------------------------------------------ the install

test('the install writes one file for this PC with its own secret (kept only hashed) and touches no other plugin, old-named ones too (the user, 2026-12-08)', async () => {
  const w = await createRojoWorld({ managerPort: 0 });
  await w.feature.start();
  try {
    const dir = path.join(w.dataDir, 'plugins');
    fs.mkdirSync(dir, { recursive: true });
    for (const old of ['RojoMultiplex.rbxm', 'AgentGatewayRojo.rbxmx']) fs.writeFileSync(path.join(dir, old), 'OLD');
    fs.writeFileSync(path.join(dir, 'Rojo.rbxm'), 'the user\'s own stock Rojo');
    fs.writeFileSync(path.join(dir, 'Other.rbxmx'), 'the user\'s own plugin');

    const out = await w.feature.api.installPlugin();
    assert.deepEqual(out, { installed: path.join(dir, ROJO_GATEWAY_PLUGIN_FILE_NAME), machine: 'win' });
    assert.deepEqual(fs.readdirSync(dir).sort(), ['AgentGatewayRojo.rbxmx', 'Other.rbxmx', 'Rojo.rbxm', 'RojoMultiplex.rbxm', ROJO_GATEWAY_PLUGIN_FILE_NAME].sort(), 'one file, and every other plugin untouched');
    const installed = fs.readFileSync(out.installed, 'utf8');
    assert.match(configOf(installed), new RegExp(`PORT = ${w.feature.manager.port()},\\n\\tMACHINE = "win",`), "this PC's copy asks this gateway's plugin API port");
    const secret = secretOf(installed);
    assert.equal(await w.feature.pluginSecrets.machineOf(secret), 'win');

    // Only the hash is kept, under the machine; the secret is in no log.
    const store = w.feature.pluginSecrets;
    const names = await w.secrets.names(ROJO_PLUGIN_SECRET_PREFIX);
    assert.deepEqual(names, [`${ROJO_PLUGIN_SECRET_PREFIX}win.${crypto.createHash('sha256').update(secret).digest('hex')}`]);
    assert.equal(await w.secrets.get(names[0]), 'win');
    assert.doesNotMatch(JSON.stringify(w.activity.list()), new RegExp(secret));

    // Reinstalling: beyond ROJO_PLUGIN_SECRETS_PER_MACHINE the oldest goes, but never while an open Studio may still
    // use it (no clock: a Studio that swaps builds in keeps the secret it started with for as long as it is open).
    w.studios.add('win:long', { name: 'Hollow Game', placeId: 555 });
    assert.equal(await store.machineOf(secret, 'win:long'), 'win', 'the long-open window proves the first secret');
    const reinstall = async () => secretOf(fs.readFileSync((await w.feature.api.installPlugin()).installed, 'utf8'));
    w.clock.advance(1000);
    const second = await reinstall();
    w.clock.advance(1000);
    const third = await reinstall();
    assert.equal((await w.secrets.names(ROJO_PLUGIN_SECRET_PREFIX)).length, 3, 'one beyond the count, kept for the open window');
    assert.equal(await store.machineOf(secret, 'win:long'), 'win', 'still in use: kept');
    assert.equal(await store.machineOf(second), 'win');
    // A new window has not said which secret it uses yet: nothing beyond the count goes while that is unknown.
    w.studios.add('win:fresh', { name: 'Prairie Fort', placeId: 777 });
    w.studios.windows.delete('win:long');
    w.clock.advance(1000);
    const fourth = await reinstall();
    assert.equal((await w.secrets.names(ROJO_PLUGIN_SECRET_PREFIX)).length, 4, 'a window not heard from yet may use any of them');
    // It proves the newest one: the others beyond the count go at once, with no wait.
    assert.equal(await store.machineOf(fourth, 'win:fresh'), 'win');
    await waitFor(async () => (await w.secrets.names(ROJO_PLUGIN_SECRET_PREFIX)).length === 2, 5000, 'the unused secrets to go');
    assert.equal(await store.machineOf(secret), null, 'its window closed: gone');
    assert.equal(await store.machineOf(second), null, 'beyond the count and nothing uses it: gone');
    assert.equal(await store.machineOf(third), 'win', 'the copy before stays (ROJO_PLUGIN_SECRETS_PER_MACHINE)');
    assert.equal(await store.machineOf(fourth), 'win');
    assert.equal(await store.machineOf('ab'.repeat(32)), null);
    assert.equal(await store.machineOf(undefined), null);

    // Not built: says how to build it.
    const none = await createRojoWorld({ dataDir: w.dataDir, deps: { pluginFile: null } });
    assert.match((await none.feature.api.installPlugin()).error, /not built \(npm run build:plugin\)/);
  } finally {
    await w.feature.stop();
  }
});

/** A store that reads its names when asked and answers a moment later, as the hub's keychain file store does (read at the call, answered after an await). */
class SlowStore extends MemorySecretStore {
  /** @param {string} [prefix] */
  async names(prefix = '') {
    const now = await super.names(prefix);
    await new Promise((r) => setImmediate(r));
    return now;
  }
}

// The hub, 2026-12-11: two installs right after a restart each read the store into a map of their own, the later map
// replaced the earlier, and the hub's new secret was refused for four hours, until the next restart.
test('two installs at once right after a restart: both secrets work at once', async () => {
  const store = createPluginSecrets({ secrets: new SlowStore(), activity: /** @type {*} */ ({ event: () => {}, decide: () => ({}) }), machines: () => ['win', 'agent'] });
  const [hub, other] = await Promise.all([store.issue('win'), store.issue('agent')]);
  assert.deepEqual([await store.machineOf(hub), await store.machineOf(other)], ['win', 'agent']);
});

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

test('a disk that holds the write (macOS asking about Documents, which froze a Mac\'s app 2026-12-27) holds up only the install, and a second one waits its turn', async () => {
  const dir = path.join(tmpDir(), 'Plugins');
  const asked = Promise.withResolvers();
  /** @type {string[]} */
  const steps = [];
  const files = /** @type {*} */ ({
    ...fs.promises,
    writeFile: async (/** @type {string} */ f, /** @type {Buffer} */ b) => { steps.push(`write ${b}`); await fs.promises.writeFile(f, b); },
    rename: async (/** @type {string} */ a, /** @type {string} */ b) => { await asked.promise; await fs.promises.rename(a, b); },
  });
  const both = Promise.all(['one', 'two'].map((text) => writePluginFiles({ dir, name: ROJO_GATEWAY_PLUGIN_FILE_NAME, bytes: Buffer.from(text), files })));
  await waitFor(() => steps.length);
  await settle();
  assert.deepEqual(steps, ['write one'], 'the second waits');
  asked.resolve(undefined);
  await both;
  assert.equal(fs.readFileSync(path.join(dir, ROJO_GATEWAY_PLUGIN_FILE_NAME), 'utf8'), 'two');
});

// ------------------------------------------------------------ the install on a machine paired by code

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

// ------------------------------------------------------------ its updates

const BUILD = buildId(readBuild());
/** Where each app says it wrote the plugin. */
const INSTALLED = { agent: `/Users/alex/Documents/Roblox/Plugins/${ROJO_GATEWAY_PLUGIN_FILE_NAME}`, igloo: `C:\\Users\\igloo\\AppData\\Local\\Roblox\\Plugins\\${ROJO_GATEWAY_PLUGIN_FILE_NAME}` };

/**
 * The device link to the Mac's and the Windows PC's apps: each plugin install through an app is recorded in attempts
 * (its machine, at its first piece) and answered with where that app wrote it, or fails with fail(machine) when that
 * gives a reason; the rest is a FakeAppTunnels.
 * @param {{fail?: (machine: string) => string|null}} [o]
 */
function appLink({ fail = () => null } = {}) {
  const tunnels = new FakeAppTunnels();
  /** @type {string[]} */
  const attempts = [];
  const devices = {
    canTunnel: tunnels.canTunnel, tunnel: tunnels.tunnel, describe: tunnels.describe,
    call: async (/** @type {string} */ machine, /** @type {string} */ method, /** @type {*} */ params) => {
      if (method === 'plugin.installChunk') {
        if (params.index === 0) attempts.push(machine);
        const why = fail(machine);
        if (why) throw new Error(why);
        return {};
      }
      if (method === 'plugin.install') return { installed: INSTALLED[machine] };
      return tunnels.call(machine, method, params);
    },
  };
  return { devices, attempts };
}

/** Three machines: the hub (this PC), a Mac and a Windows PC paired by code. @param {*} o */
async function threeMachines(o = {}) {
  const link = o.link ?? appLink();
  const w = await createRojoWorld({
    machines: [{ id: 'win' }, { id: 'agent', remote: true, os: 'mac' }, { id: 'igloo', remote: true, os: 'windows' }],
    dataDir: o.dataDir, deps: { devices: link.devices, installMissing: true },
  });
  return { ...w, link };
}

const decisionsOf = (w, constant) => w.decisions().filter((d) => d.constant === `rojo.${constant}`);

test("a new build after a restart updates each machine once, naming the build on record there, never 'it had none'", async () => {
  const w = await threeMachines();
  await w.feature.updates.tick();
  await w.feature.updates.settle();
  // The gateway restarts on a new plugin build (a deploy that changed the plugin): the record names the last one.
  const file = path.join(w.dataDir, ROJO_GATEWAY_PLUGIN_UPDATES_FILE);
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const m of Object.values(record.machines)) m.build = 'ce031b3aa3aaf0d5';
  fs.writeFileSync(file, JSON.stringify(record));
  const again = await threeMachines({ dataDir: w.dataDir });
  await again.feature.updates.tick();
  await again.feature.updates.settle();
  assert.deepEqual(again.link.attempts.sort(), ['agent', 'igloo'], 'the Mac and the Windows PC get the new build once');
  const updated = decisionsOf(again, 'ROJO_GATEWAY_PLUGIN_AUTO_UPDATE');
  assert.deepEqual(updated.map((d) => d.machine).sort(), ['agent', 'igloo', 'win']);
  for (const d of updated) {
    assert.doesNotMatch(d.summary, /had none/);
    assert.equal(d.summary, `Updated the Studio plugin on '${d.machine}' to this gateway's new build (its last install was version ${ROJO_GATEWAY_PLUGIN_VERSION}, build ce031b3aa3aaf0d5; now ${ROJO_GATEWAY_PLUGIN_VERSION}, build ${BUILD})`);
    assert.equal(d.detail.fromBuild, 'ce031b3aa3aaf0d5');
  }
  // And a restart on the same build installs nothing (the record survives).
  const third = await threeMachines({ dataDir: w.dataDir });
  await third.feature.updates.tick();
  await third.feature.updates.settle();
  assert.equal(third.link.attempts.length, 0);
});

test('a failed install is not tried again for that build (no loop)', async () => {
  const link = appLink({ fail: (machine) => (machine === 'agent' ? "the app on 'agent' could not write the plugin: permission denied" : null) });
  const w = await threeMachines({ link });
  await w.feature.updates.tick();
  await w.feature.updates.settle();
  const failed = decisionsOf(w, 'ROJO_GATEWAY_PLUGIN_AUTO_UPDATE').find((d) => d.machine === 'agent');
  assert.match(failed.summary, /Could not update the Studio plugin on 'agent'.*permission denied.*Install it from the Projects page/);
  const attempts = link.attempts.length;
  await w.feature.updates.tick();
  await w.feature.updates.settle();
  assert.equal(link.attempts.length, attempts);
});

// 2026-12-08: after a rename, the plugin was told to swap itself on every report, and each swap cut the window's sync.
test('a plugin still saying its machine\'s old id gets the new copy installed once, and is never told to swap or restart for it', async () => {
  const w = await createRojoWorld({});
  w.router.backends.get('win').machine.formerIds = [{ id: 'old_pc', at: new Date(0).toISOString() }];
  w.studios.add('win:mine', { name: 'A Game', placeId: 555 });
  for (let n = 0; n < 3; n += 1) {
    const r = w.feature.api.plugin.report({ pinned: true, placeId: 0, machine: 'win', claimed: 'old_pc', studioId: 'win:mine', session: 's1', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, pluginBuild: BUILD, swap: 1 });
    assert.deepEqual([r.update, r.swap, r.restart], [false, undefined, undefined]);
    await w.feature.updates.settle();
  }
  assert.equal(decisionsOf(w, 'ROJO_GATEWAY_PLUGIN_AUTO_UPDATE').length, 1);
});

// ------------------------------------------------------------ the plugin API

/**
 * Any plugin API request with a machine's secret (or none).
 * @param {number} port @param {string} method @param {string} route @param {object|undefined} body @param {string|null} secret @param {Record<string, string>} [extra] more headers
 */
function send(port, method, route, body, secret, extra = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = { ...(data ? { 'content-type': 'application/json' } : {}), ...(secret ? { [ROJO_PLUGIN_SECRET_HEADER]: secret } : {}), ...extra };
    const req = http.request({ host: '127.0.0.1', port, method, path: `/api${route}`, headers }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, headers: res.headers, text, body: json }); });
    });
    req.on('error', reject);
    req.end(data ?? undefined);
  });
}
/** What the plugin itself sends. @param {number} port @param {string} route @param {object} body @param {string|null} secret */
const post = (port, route, body, secret) => send(port, 'POST', `/plugin/${route}`, body, secret);

/**
 * The device link of a world whose machines' apps host Rojo projects: each call to a rojo.* method is answered here by
 * a real app Rojo host (devices/rojoHost.js, with fake processes and a temp home), the rest (rojo.forwards, the
 * tunnels) by the world's FakeAppTunnels; every app offers every method.
 * @param {FakeAppTunnels} tunnels @param {import('../src/devices/rojoHost.js').RojoHost} host
 */
const appsHostingRojo = (tunnels, host) => ({
  canTunnel: tunnels.canTunnel, tunnel: tunnels.tunnel, describe: tunnels.describe,
  offers: () => ({ ok: true, connected: true, problem: '' }),
  call: async (/** @type {string} */ machine, /** @type {string} */ method, /** @type {*} */ params) => (Object.hasOwn(host.methods, method) ? /** @type {*} */ (host.methods)[method](params) : tunnels.call(machine, method, params)),
});

/**
 * Hollow Game (place 555) on the hub, with the user's own Studios win:harbor and
 * win:harbor2, a test copy win:copy and win:other (place 777); Protect Your
 * Family hosted on the Mac ('agent', paired by code, place 999) by its app with
 * a Studio there; the plugin API on a free port. Every request carries its
 * machine's secret. The Mac's app runs here, so its OS is this PC's and its
 * project file is in a temp folder.
 */
async function world(t, o = {}) {
  const appHome = tmpDir();
  const protectFile = path.join(appHome, 'Games', 'Protect', 'default.project.json');
  fs.mkdirSync(path.dirname(protectFile), { recursive: true });
  fs.writeFileSync(protectFile, JSON.stringify({ name: 'Prairie Fort', servePlaceIds: [999], tree: { $className: 'DataModel' } }));
  const appProcs = new FakeRojoProcesses({ firstPid: 8100 }); // not-a-rule: fake pids
  const host = createRojoHost({ dataDir: tmpDir(), processes: appProcs.adapter(), rojoCommand: 'rojo-fake', home: appHome, reveal: async () => {} });
  const tunnels = new FakeAppTunnels();
  const w = await createRojoWorld({
    machines: [{ id: 'win' }, { id: 'agent', remote: true, os: process.platform === 'win32' ? 'windows' : 'mac' }],
    managerPort: 0, tunnels,
    values: { global: { 'rojo.links.allowed': ['thisPC', 'appTunnel'] }, machines: { agent: { 'rojo.mayHost': 'yes', 'rojo.maySync': 'yes' } } },
    ...o,
    deps: { devices: appsHostingRojo(tunnels, host), ...o.deps },
  });
  w.studios.add('win:harbor', { name: 'Hollow Game', placeId: 555 })
    .add('win:harbor2', { name: 'Hollow Game (2)', placeId: 556 })
    .add('win:copy', { name: 'Hollow Game copy', placeId: 555, testCopy: true })
    .add('win:other', { name: 'Other', placeId: 777 })
    .add('agent:mac', { name: 'Prairie Fort', placeId: 999 });
  const harbor = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [555] }) }).project;
  const protect = (await w.feature.api.add({ projectPath: protectFile, machine: 'agent' })).project;
  await w.feature.start();
  t.after(() => w.feature.stop());
  const port = w.feature.manager.port();
  const secrets = { win: await w.feature.pluginSecrets.issue('win'), agent: await w.feature.pluginSecrets.issue('agent') };
  /** What a plugin in a window sends. @param {string} session @param {object} extra */
  const plugin = (session, extra = {}) => ({ session, machine: 'win', placeId: 555, place: 'Hollow Game', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, ...extra });
  return {
    ...w, harbor, protect, port, plugin, secrets,
    /** @param {string} route @param {object} body @param {string|null} [as] the machine whose secret it carries */
    post: (route, body, as = 'win') => post(port, route, body, as ? secrets[as] : null),
  };
}

test('every plugin request needs a machine secret and is pinned to that machine, whatever machine, window or session it names', async (t) => {
  const w = await world(t);
  const none = await w.post('projects', w.plugin('s-harbor', { studioId: 'win:harbor' }), null);
  assert.equal(none.status, 401);
  assert.ok(w.decisions().some((d) => d.constant === 'rojo.ROJO_PLUGIN_API_REQUIRES_SECRET' && d.action === 'refuse'));
  const wrong = 'ab'.repeat(32);
  assert.equal((await post(w.port, 'report', w.plugin('s-harbor', { studioId: 'win:harbor' }), wrong)).status, 401);
  assert.doesNotMatch(JSON.stringify(w.activity.list()), new RegExp(wrong), 'a refused secret is never logged');
  // The Mac's secret naming a hub window (N1): the body's machine and stamp don't count.
  // With a placeId not open on the Mac (555), it refuses rather than binding to the Mac's different place (999) or the hub.
  const wrongPlace = await w.post('projects', w.plugin('s-spoof-wrong', { studioId: 'win:harbor', machine: 'win' }), 'agent');
  assert.equal(wrongPlace.body.studioId, null, 'never binds place 555 to the Mac window holding place 999 or the hub');
  const wrongConnect = await w.post('connect', w.plugin('s-spoof-wrong', { studioId: 'win:harbor', machine: 'win', project: w.harbor.id }), 'agent');
  assert.equal(wrongConnect.status, 403);
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null, 'never leases the hub window or a mismatched place');
  // With the Mac's own place (999) and a spoofed hub stamp/machine, it still pins to the Mac's window.
  const listed = await w.post('projects', w.plugin('s-spoof', { studioId: 'win:harbor', machine: 'win', placeId: 999, place: 'Prairie Fort' }), 'agent');
  assert.equal(listed.body.studioId, 'agent:mac', 'the Mac window with place 999');
  // Pinned to the Mac's window, which is another game than Hollow Game: refused (ROJO_CONNECT_SAME_GAME_ONLY), never the hub window it named.
  const spoof = await w.post('connect', w.plugin('s-spoof', { studioId: 'win:harbor', machine: 'win', placeId: 999, place: 'Prairie Fort', project: w.harbor.id }), 'agent');
  assert.equal(spoof.status, 403);
  assert.equal(spoof.body.reason, 'rojo.ROJO_CONNECT_SAME_GAME_ONLY');
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null, 'never the hub window it named');
  // Nor with the session id the hub's own window used: the hub's lease stays.
  assert.equal((await w.post('connect', w.plugin('s-harbor', { studioId: 'win:harbor', project: w.harbor.id }))).body.ok, true);
  const off = await w.post('disconnect', { session: 's-harbor', placeId: 555, pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION }, 'agent');
  assert.deepEqual(off.body, { ok: true, released: [] });
  assert.equal((await w.post('report', { session: 's-harbor', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION }, 'agent')).body.studioId, 'agent:mac');
  assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'win:harbor');
  // Its own game (Prairie Fort, hosted on the Mac) pins to the Mac's window.
  const own = await w.post('connect', w.plugin('s-spoof', { studioId: 'win:harbor', machine: 'win', placeId: 999, place: 'Prairie Fort', project: w.protect.id }), 'agent');
  assert.equal(own.body.studioId, 'agent:mac', JSON.stringify(own.body));
  assert.equal(w.feature.leases.holderOf(w.protect.id).studioId, 'agent:mac');
});

test('G2: another machine\'s plugin (through its tunnel) gets only the panel\'s routes; it starts only a project its own window holds', async (t) => {
  const w = await world(t);
  const mac = (method, route, body) => send(w.port, method, route, body, w.secrets.agent);
  const id = encodeURIComponent(w.harbor.id);
  // The panel's routes answer.
  assert.equal((await mac('GET', '/projects')).status, 200);
  assert.equal((await mac('GET', '/status')).status, 200);
  assert.equal((await mac('POST', '/plugin/projects', w.plugin('s-mac', { machine: 'agent', placeId: 999 }))).status, 200);
  // A new build to swap in, with no secret in it.
  const code = await mac('POST', '/plugin/code', w.plugin('s-mac', { machine: 'agent', placeId: 999 }));
  assert.match(configOf(code.text), /\tMACHINE = "agent",\n\tSECRET = "",/);
  assert.ok(!code.text.includes(w.secrets.agent));
  assert.equal((await send(w.port, 'POST', '/plugin/code', w.plugin('s-mac'), null)).status, 401);
  // Nothing that adds, stops, removes, reads logs or installs.
  const before = w.feature.api.list().length;
  for (const [method, route, body] of [
    ['POST', '/projects', { projectPath: w.project('evil', { name: 'Evil' }), start: true }],
    ['POST', `/projects/${id}/stop`, {}], ['POST', `/projects/${id}/restart`, {}], ['DELETE', `/projects/${id}`, undefined],
    ['GET', `/projects/${id}/logs`, undefined], ['DELETE', `/projects/${id}/logs`, undefined], ['POST', '/plugin/install', {}],
    ['POST', `/projects/${id}/start`, {}],
  ]) {
    const r = await mac(method, route, body);
    assert.equal(r.status, 403, `${method} ${route}`);
    assert.match(r.body.error, /This machine may not manage Rojo projects/);
  }
  assert.equal(w.feature.api.list().length, before, 'no project added');
  assert.equal(w.procs.spawned.length, 0, 'no server started');
  const refused = w.decisions().filter((d) => d.constant === 'rojo.ROJO_PLUGIN_API_OTHER_MACHINES_PANEL_ONLY');
  assert.ok(refused.length >= 1 && refused.every((d) => d.machine === 'agent' && d.action === 'refuse'));
  await mac('POST', `/projects/${id}/stop`, {});
  assert.equal(w.decisions().filter((d) => d.constant === 'rojo.ROJO_PLUGIN_API_OTHER_MACHINES_PANEL_ONLY').length, refused.length, 'one Decision per kind, not per request');
  // Once its own window holds Hollow Game (rojo_connect's start = true), it may start it. A Mac window of Hollow Game's place.
  w.studios.add('agent:harbor', { name: 'Hollow Game', placeId: 555 });
  assert.equal((await w.call('rojo_connect', { target_studio_id: 'agent:harbor', project: 'Hollow Game' })).isError, false);
  const started = await mac('POST', `/projects/${id}/start`, {});
  assert.equal(started.status, 200, JSON.stringify(started.body));
  // The hub's own plugin keeps every route (v2's manager port).
  assert.equal((await send(w.port, 'POST', `/projects/${id}/stop`, {}, w.secrets.win)).status, 200);
});

test('ROJO_PLUGIN_API_STUDIO_ONLY: a request with an Origin header (a web page) is refused, even with a secret; the plugin\'s own request works, with no CORS headers', async (t) => {
  const w = await world(t);
  // What Gateway.lua sends through HttpService: the secret and Content-Type, no Origin.
  const studio = await send(w.port, 'POST', '/plugin/projects', w.plugin('s-harbor', { studioId: 'win:harbor' }), w.secrets.win);
  assert.equal(studio.status, 200, JSON.stringify(studio.body));
  assert.ok(Array.isArray(studio.body.projects));
  assert.equal(studio.headers['access-control-allow-origin'], undefined);
  // A browser: every origin, a loopback one too, for reads, changes and the preflight.
  for (const [method, route, body, origin] of [
    ['GET', '/projects', undefined, 'https://evil.example'],
    ['POST', '/plugin/projects', w.plugin('s-harbor'), 'http://localhost:4747'],
    ['POST', `/projects/${encodeURIComponent(w.harbor.id)}/start`, {}, 'http://127.0.0.1:1'],
    ['OPTIONS', '/projects', undefined, 'https://evil.example'],
    ['GET', '/projects', undefined, 'null'],
  ]) {
    const r = await send(w.port, method, route, body, w.secrets.win, { origin });
    assert.equal(r.status, 403, `${method} ${route} from ${origin}`);
    assert.match(String(r.body?.error), /answers Studio's plugin only/);
    assert.equal(r.headers['access-control-allow-origin'], undefined);
  }
  assert.equal(w.procs.spawned.length, 0, 'nothing started');
  const refused = w.decisions().filter((d) => d.constant === 'rojo.ROJO_PLUGIN_API_STUDIO_ONLY');
  assert.deepEqual(refused.map((d) => d.action), ['refuse', 'refuse', 'refuse'], 'one Decision per method, not per request');
  // No preflight without an Origin either: OPTIONS is no route.
  assert.notEqual((await send(w.port, 'OPTIONS', '/projects', undefined, w.secrets.win)).status, 204);
});

test('a sync the gateway did not grant takes the lease by the agents\' rules or is told to disconnect; a granted one is kept while it connects', async (t) => {
  const w = await world(t);
  // An agent synced the test copy (rojo_connect stamps the window's id into the plugin's folder).
  assert.equal((await w.call('rojo_connect', { target_studio_id: 'win:copy', project: 'Hollow Game' })).isError, false);
  // The user's own Studio connects by hand (a stale session, say): one window at a time, told why.
  const second = await w.post('report', w.plugin('s-harbor', { studioId: 'win:harbor', connected: w.harbor.id }));
  assert.equal(second.body.action, 'disconnect');
  assert.equal(second.body.why, 'Synced to win label › Hollow Game copy now');
  assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'win:copy');
  // Nothing held, a hand sync of a free project takes it (by: 'plugin'); stopping it there frees it.
  assert.equal((await w.call('rojo_connect', { target_studio_id: 'win:copy', action: 'disconnect' })).isError, false);
  const hand = await w.post('report', w.plugin('s-harbor', { studioId: 'win:harbor', connected: w.harbor.id }));
  assert.equal(hand.body.action, 'keep');
  assert.deepEqual(hand.body.holds, { id: w.harbor.id, name: 'Hollow Game', by: 'plugin' });
  // Not syncing any more without a Disconnect: the sync dropped. The lease stays while the gateway reconnects it
  // (ROJO_SYNC_REATTACH); still down after the last try, the lease goes.
  const drop = async () => { await w.post('report', w.plugin('s-harbor', { connected: null })); await settle(); };
  await drop();
  assert.equal(w.feature.leases.holderOf(w.harbor.id)?.studioId, 'win:harbor', 'the session is remembered; a dropped sync keeps its lease while it is reconnected');
  for (let i = 0; i < ROJO_SYNC_REATTACH_TRIES; i += 1) { w.clock.advance(ROJO_SYNC_REATTACH_EVERY_MS); await drop(); }
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null, 'still down after the last try: the lease goes');

  // A Sync from the panel: until the plugin reports the sync, "not connected" keeps the lease.
  await w.post('connect', w.plugin('s-harbor', { studioId: 'win:harbor', project: w.harbor.id }));
  assert.equal((await w.post('report', w.plugin('s-harbor', { studioId: 'win:harbor' }))).body.action, 'keep');
  assert.equal(w.feature.leases.holderOf(w.harbor.id).studioId, 'win:harbor');
  w.clock.advance((ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS + 1) * 1000);
  const before = w.studios.scripts.filter((s) => s.fullId === 'win:harbor' && s.action === 'connect').length;
  await w.post('report', w.plugin('s-harbor', { studioId: 'win:harbor' }));
  await settle();
  // It never said it was connected, so its connect failed: nothing to reconnect (QA 2026-12-06: a failed Connect
  // was reattached to the project's real address).
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null, 'after the grace, a sync that never connected lets its lease go');
  assert.equal(w.studios.scripts.filter((s) => s.fullId === 'win:harbor' && s.action === 'connect').length, before, 'no reconnect try');
});

test('a window the gateway can\'t name can\'t sync by hand (ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY); one it can is found by place', async (t) => {
  const w = await world(t);
  // Two windows with place 555 on win and no stamp: the gateway can't tell which.
  const unknown = await w.post('report', w.plugin('s-x', { connected: w.harbor.id }));
  assert.equal(unknown.body.studioId, null);
  assert.equal(unknown.body.action, 'disconnect');
  // One short line for the panel (Alex 2026-12-07: never a paragraph); the reason is in the Decision.
  assert.equal(unknown.body.why, ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY_PANEL_TEXT);
  assert.match(w.decisions().find((d) => d.constant === 'rojo.ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY').summary, /can't name \(2 windows there have place 555 open\)/);
  assert.ok(unknown.body.projects.every((p) => p.action === 'none'), 'its panel offers nothing to sync');
  await w.post('report', w.plugin('s-x', { connected: w.harbor.id }));
  assert.equal(w.decisions().filter((d) => d.constant === 'rojo.ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY').length, 1, 'recorded once, not every report');
  const asked = await w.post('connect', w.plugin('s-x', { project: w.harbor.id }));
  assert.equal(asked.status, 403);
  assert.equal(asked.body.reason, 'rojo.ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY');
  // The only window with place 777 is found without a stamp.
  const other = await w.post('report', w.plugin('s-o', { placeId: 777, place: 'Other' }));
  assert.equal(other.body.studioId, 'win:other');
  // An older plugin is reinstalled on its machine, then told to restart Studio (pluginUpdates.js).
  const old = await w.post('report', w.plugin('s-o', { placeId: 777, pluginVersion: 1 }));
  assert.equal(old.body.update, true);
  await w.feature.updates.settle();
  const again = await w.post('report', w.plugin('s-o', { placeId: 777, pluginVersion: 1 }));
  assert.equal(again.body.restart, true);
  assert.match(again.body.message, /^Restart Studio to finish the update$/);
});

test('ROJO_GATEWAY_PLUGIN_UNLISTED_GRACE_MS: right after a restart (the machine\'s list not loaded yet) a working sync is never cut: its stamp and lease name it; an unstamped one waits, then gets one short line (Alex 2026-12-07 04:10Z: "what is this?")', async (t) => {
  const w = await world(t);
  const synced = await w.call('rojo_connect', { target_studio_id: 'win:harbor', project: w.harbor.id });
  assert.equal(synced.isError, false, synced.text);
  // The gateway restarted: win's Studio list has not loaded yet.
  for (const id of [...w.studios.windows.keys()]) if (id.startsWith('win:')) w.studios.windows.delete(id);
  const decisions = () => w.decisions().filter((d) => d.constant === 'rojo.ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY');
  // The stamp rojo_connect wrote names the window holding the lease: matched at once, the sync kept.
  const stamped = await w.post('report', w.plugin('s-jb', { studioId: 'win:harbor', connected: w.harbor.id, status: 'Connected' }));
  assert.equal(stamped.body.studioId, 'win:harbor');
  assert.equal(stamped.body.action, 'keep');
  assert.equal(stamped.body.window.studioId, 'win:harbor', 'the panel knows its window, so a note an earlier report left goes');
  // A sync with no stamp waits for the list: kept, no Decision, and no paragraph on its rows.
  const waiting = await w.post('report', w.plugin('s-hand', { connected: w.harbor.id, status: 'Connected' }));
  assert.equal(waiting.body.studioId, null);
  assert.equal(waiting.body.action, 'keep');
  assert.equal(decisions().length, 0);
  const whys = waiting.body.projects.map((p) => p.why).filter(Boolean);
  assert.ok(whys.includes(ROJO_GATEWAY_PLUGIN_UNLISTED_PANEL_TEXT), JSON.stringify(whys));
  assert.ok(!whys.some((y) => /can't tell/.test(y)), JSON.stringify(whys));
  w.clock.advance(ROJO_GATEWAY_PLUGIN_UNLISTED_GRACE_MS - 1000);
  assert.equal((await w.post('report', w.plugin('s-hand', { connected: w.harbor.id, status: 'Connected' }))).body.action, 'keep');
  // Still no window fits after the grace: refused, with one short line; the reason is logged.
  w.clock.advance(2000);
  const refused = await w.post('report', w.plugin('s-hand', { connected: w.harbor.id, status: 'Connected' }));
  assert.equal(refused.body.action, 'disconnect');
  assert.equal(refused.body.why, ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY_PANEL_TEXT);
  assert.equal(decisions().length, 1);
  assert.match(decisions()[0].summary, /can't name \(no Studio window is listed there\)$/);
});

// 3.0.197: src/GatewayConfig.lua said 4 but model.js wrote the constant (3) into every installed copy, so every test
// copy's one-time sync was refused as an old plugin; and a constant change alone never changed the build id.
test('ROJO_GATEWAY_PLUGIN_AUTOMATION_VERSION: the installed plugin reports what a copy sync needs, the source agrees, and the constants count in the build id', () => {
  assert.ok(ROJO_GATEWAY_PLUGIN_AUTOMATION_VERSION >= ROJO_PLUGIN_COPY_SYNC_AUTOMATION_VERSION);
  const source = fs.readFileSync(path.join(PLUGIN_DIR, 'src', 'GatewayConfig.lua'), 'utf8');
  assert.match(source, new RegExp(`AUTOMATION_VERSION = ${ROJO_GATEWAY_PLUGIN_AUTOMATION_VERSION},`));
  const config = configSource({ port: 5871, machine: 'win', secret: 'ab', build: '' });
  assert.match(config, new RegExp(`AUTOMATION_VERSION = ${ROJO_GATEWAY_PLUGIN_AUTOMATION_VERSION},`));
  assert.deepEqual(keysOf(config), keysOf(source), 'the same keys in the same order');
  const built = readBuild();
  assert.notEqual(buildId(built), modelHash(built).slice(0, buildId(built).length), 'the build id covers the constants, not the model alone');
});

test("a published place's plugin is never matched to a window whose place answered PlaceId 0 (a local file), first connect or a session matched before (orchestrator 2026-12-11: a second user's syncs were granted into their local file)", async (t) => {
  const w = await world(t);
  // Their local file is listed; the game's own window, just opened, is not yet.
  for (const id of ['win:harbor', 'win:harbor2', 'win:copy']) w.studios.windows.delete(id);
  w.studios.add('win:local', { name: 'Dune City.rbxlx', unpublished: true });
  const first = await w.post('connect', w.plugin('s-new', { project: w.harbor.id }));
  assert.equal(first.body.ok, false);
  assert.equal(first.body.reason, 'rojo.ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY', 'the window is not named at all: never the local file');
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null);
  // Its window is listed: the same session's Sync goes there.
  w.studios.add('win:harbor', { name: 'Hollow Game', placeId: 555 });
  const again = await w.post('connect', w.plugin('s-new', { project: w.harbor.id }));
  assert.equal(again.body.ok, true, JSON.stringify(again.body));
  assert.equal(again.body.studioId, 'win:harbor');
  // A session matched to the local file while it said PlaceId 0 is not kept once it says a published place.
  const local = await w.post('report', w.plugin('s-file', { placeId: 0, place: 'Dune City.rbxlx' }));
  assert.equal(local.body.studioId, 'win:local');
  const moved = await w.post('report', w.plugin('s-file', { placeId: 777, place: 'Other' }));
  assert.equal(moved.body.studioId, 'win:other');
  // A stamp naming a window with another place is not trusted either.
  const stamped = await w.post('report', w.plugin('s-stamp', { studioId: 'win:other', placeId: 555 }));
  assert.equal(stamped.body.studioId, 'win:harbor');
});

test('ROJO_CONNECT_SAME_GAME_ONLY: a known local file is refused for a project with servePlaceIds on every path (rojo_connect, Move here, a plugin report) and never offered to move into', async (t) => {
  const w = await world(t);
  w.studios.add('win:local', { name: 'Dune City.rbxlx', unpublished: true })
    .add('win:copy0', { name: 'Hollow Game (test copy)', testCopy: true, unpublished: true });
  const agent = await w.call('rojo_connect', { target_studio_id: 'win:local', project: w.harbor.id });
  assert.equal(agent.isError, true);
  assert.match(agent.text, /Dune City\.rbxlx is not a published place \(a local file\); Hollow Game only syncs into Hollow Game/);
  const picked = await w.feature.sync.pick(w.harbor.id, { action: 'move', target_studio_id: 'win:local', timeoutSeconds: 5 });
  assert.equal(picked.ok, false);
  assert.equal(picked.differentGame, true);
  const report = await w.post('report', w.plugin('s-file', { studioId: 'win:local', placeId: 0, place: 'Dune City.rbxlx', connected: w.harbor.id, status: 'Connected' }));
  assert.equal(report.body.studioId, 'win:local');
  assert.equal(report.body.action, 'disconnect');
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null, 'no path left a lease in the local file');
  assert.equal(w.studios.scripts.filter((s) => s.fullId === 'win:local').length, 0, 'nothing was sent to it');
  // The picker and the Devices map: not offered; a test copy is judged as before (it gets its code from its copy sync).
  const row = w.feature.sync.candidates(w.harbor.id).windows.find((x) => x.target_studio_id === 'win:local');
  assert.equal(row.compatible, false);
  assert.equal(row.allowed, false);
  const compat = Object.fromEntries(w.feature.sync.compatibility(w.harbor.id).map((x) => [x.target_studio_id, x.compatible]));
  assert.equal(compat['win:local'], false);
  assert.equal(compat['win:copy0'], true);
  // A project with no servePlaceIds may sync there.
  const loose = w.feature.api.add({ projectPath: w.project('loose', { name: 'Loose' }) }).project;
  assert.equal(w.feature.sync.compatibility(loose.id).find((x) => x.target_studio_id === 'win:local').compatible, true);
});

test('ROJO_SYNC_REATTACH_REFUSED: a reconnect the window refuses ends the lease at once with one Decision, and is not tried again', async (t) => {
  const w = await world(t);
  assert.equal((await w.call('rojo_connect', { target_studio_id: 'win:harbor', project: w.harbor.id })).isError, false);
  // The sync drops, and the plugin there now answers its place check's refusal.
  const win = /** @type {*} */ (w.studios.windows.get('win:harbor'));
  win.connected = null;
  win.connectError = 'ROJO_ERROR: Hollow Game only syncs into its own place';
  const connects = () => w.studios.scripts.filter((s) => s.fullId === 'win:harbor' && s.action === 'connect').length;
  const before = connects();
  const drop = async () => { await w.post('report', w.plugin('s-harbor', { studioId: 'win:harbor', connected: null })); await settle(); };
  await drop();
  assert.equal(connects(), before + 1, 'one reconnect try');
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null, 'the refusal ends the lease at once');
  const refused = w.decisions().filter((d) => d.constant === 'rojo.ROJO_SYNC_REATTACH_REFUSED');
  assert.equal(refused.length, 1);
  assert.match(refused[0].summary, /^Stopped reconnecting Hollow Game in Hollow Game: it was refused \(.*only syncs into its own place\); its lease goes/);
  for (let i = 0; i < 3; i += 1) { w.clock.advance(ROJO_SYNC_REATTACH_EVERY_MS); await drop(); }
  assert.equal(connects(), before + 1, 'never tried again');
  assert.equal(w.decisions().filter((d) => d.constant === 'rojo.ROJO_SYNC_REATTACH_REFUSED').length, 1);
  assert.equal(w.decisions().filter((d) => d.constant === 'rojo.ROJO_SYNC_REATTACH').length, 0, 'no "after N tries" either');
});

test("a published place's plugin is never matched to the one unread window there when that window's name names another place (orchestrator 2026-12-11: a second user's game sync bound to their window of another game, reconnected every 3 s for three hours)", async (t) => {
  const w = await world(t);
  // The game's own window is not listed yet; the only unread window there (its every execute_luau fails, so its place
  // is never read) is named for another game.
  for (const id of ['win:harbor', 'win:harbor2', 'win:copy', 'win:other']) w.studios.windows.delete(id);
  w.studios.add('win:jb', { name: 'Diamond Dig' });
  const harbor = await w.post('report', w.plugin('s-harbor', { connected: w.harbor.id, status: 'Connected' }));
  assert.equal(harbor.body.studioId, null, 'not the Diamond Dig window');
  assert.equal(harbor.body.action, 'keep', 'the list may lag: its sync is left alone meanwhile');
  assert.equal(w.feature.leases.holderOf(w.harbor.id), null, 'no lease in the Diamond Dig window');
  // The Diamond Dig window's own plugin is still named by its place's name.
  const jb = await w.post('report', w.plugin('s-jb', { placeId: 888, place: 'Diamond Dig' }));
  assert.equal(jb.body.studioId, 'win:jb');
  // A window with no name, or the plugin's own place's name, is still the one guess there.
  w.studios.windows.delete('win:jb');
  w.studios.add('win:unnamed', {});
  assert.equal((await w.post('report', w.plugin('s-harbor'))).body.studioId, 'win:unnamed');
  // Once its own window is listed with its place, the same plugin is there, and claims the lease there.
  w.studios.windows.delete('win:unnamed');
  w.studios.add('win:harbor', { name: 'Hollow Game', placeId: 555 });
  const listed = await w.post('report', w.plugin('s-harbor', { connected: w.harbor.id, status: 'Connected' }));
  assert.equal(listed.body.studioId, 'win:harbor');
  assert.equal(w.feature.leases.holderOf(w.harbor.id)?.studioId, 'win:harbor');
});
