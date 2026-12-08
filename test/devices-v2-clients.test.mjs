// v2's device app on v3's device link (DEVICES_V2_CLIENTS_ACCEPTED), and the
// tools that use the apps: list_devices and machine_screenshot
// (src/features/devices/index.js). The hub is the full gateway with its device
// port on a free loopback port; 'agent' and 'igloo' stand for the machines
// paired with v2 (reached over "SSH": the mock Studio MCP run as an ssh-kind
// machine) and keep their v2 token hashes, carried exactly as the v2 import
// does (devices.token.<machine>.<sha256>). The v2 app is a fake that speaks
// client/rag-client.mjs's exact frames; one test also runs v2's real client
// when the v2 tree is there. Nothing reaches a real machine, and no screenshot
// or osascript runs: the Mac access is a fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import WebSocket from 'ws';
import { createGateway } from '../src/core/gateway.js';
import { createDeviceClient } from '../src/devices/client.js';
import { adoptV2Pairing } from '../src/devices/v2Pairing.js';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';
import {
  DEVICES_APP_LACKS_METHOD_TEXT, DEVICES_LINK_NEEDS_TOKEN_TEXT, DEVICES_LIST_STATE_NOTES, DEVICES_NO_APP_CONNECTED_TEXT, DEVICES_NO_SUCH_DEVICE_TEXT, DEVICES_PROTOCOL_VERSION_TEXT,
  DEVICES_LINK_APP_MACHINES_ONLY_TEXT, DEVICES_LINK_SSH_PRESENCE_ONLY_TEXT, DEVICES_TOKEN_SECRET_PREFIX, DEVICES_V2_CLIENTS_ACCEPTED_TEXT,
} from '../src/constants/devices.js';
import { SCREENSHOTS_APP_NEEDED_TEXT, SCREENSHOTS_NEED_TARGET_TEXT, SCREENSHOTS_VIA_APP_ONLY_TEXT } from '../src/constants/capture.js';
import { fill } from '../src/core/text.js';
import { MOCK, mockMachine, testDeps, tmpDir, waitFor } from './helpers.mjs';

const CODE = '515151';
// No infoTimeoutMs: the hub's system-info request keeps its default (DEVICES_INFO_TIMEOUT_MS); the tests wait for its
// answer, and a 1 s limit in real time gave up on a busy machine before the in-process app could answer.
const HEARTBEAT = { heartbeatMs: 100, missedHeartbeats: 3, helloTimeoutMs: 500, requestTimeoutMs: 3000 };
// The link's clock on both sides: heartbeats are judged on it, and it moves only when a test moves it, so a busy
// machine (a pause longer than the 300 ms the beats allow) never drops a link the test did not cut.
const LINK_CLOCK = new FakeClock();
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c636060606000000005000162d9a0e60000000049454e44ae426082', 'hex');
const V2_CLIENT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'client', 'rag-client.mjs');

/** A v2 device token and its hash, as v2 made them (lib/devices.js:39, 167). */
function v2Token() {
  const token = crypto.randomBytes(24).toString('base64url');
  return { token, hash: crypto.createHash('sha256').update(token).digest('hex') };
}

/** A machine paired with v2: its Studio reached over "SSH" (the mock run as an ssh-kind machine). @param {string} id @param {*} [env] */
const sshMachine = (id, env = {}) => mockMachine(id, {}, { os: 'mac', transport: { kind: 'ssh', command: process.execPath, args: [MOCK], env: { MOCK_NAME: id, ...env } } });

/**
 * The hub: this PC 'win', and 'agent' and 'igloo' paired with v2 (their token hashes in the secret store as the import
 * writes them). agent's Studio processes come from a fake place host.
 */
async function hub() {
  const secrets = new MemorySecretStore();
  const tokens = { agent: v2Token(), igloo: v2Token(), win: v2Token() };
  for (const [machine, t] of Object.entries(tokens)) await secrets.set(`${DEVICES_TOKEN_SECRET_PREFIX}${machine}.${t.hash}`, machine);
  const host = new FakePlaceHost({ machine: 'agent', os: 'mac', remote: true, clock: new FakeClock() });
  const harborPid = host.addProcess({ placeId: 77, commandLine: 'RobloxStudio -placeId 77' }, 30);
  host.addProcess({ placeId: 88, commandLine: 'RobloxStudio -placeId 88' }, 30);
  const dataDir = tmpDir();
  const gw = await createGateway({
    machines: [mockMachine('win'), sshMachine('agent', { MOCK_STUDIOS: JSON.stringify([{ id: 'harbor', name: 'Hollow Game (placeId: 77)' }, { id: 'obby', name: 'Obby (placeId: 88)' }]) }), sshMachine('igloo')],
    dataDir, port: 0, devicePort: 0, mode: 'full',
    deps: testDeps({ secrets, addMachines: { randomCode: () => CODE }, devices: { timing: HEARTBEAT, now: LINK_CLOCK.now }, placeHost: (/** @type {string} */ m) => (m === 'agent' ? /** @type {*} */ (host) : null) }),
  });
  await waitFor(() => ['win', 'agent', 'igloo'].every((m) => gw.backends.get(m)?.state === 'connected'), 20000, 'the machines');
  return { gw, tokens, harborPid, dataDir };
}

/**
 * v2's app, as client/rag-client.mjs speaks: no header; on open the hello (hello() :69-80); then session() :84-135
 * (welcome, reject, ping → pong, request → response from METHODS, "has no method" otherwise).
 * @param {string} url @param {{device: string, token: string|null, route?: string, protocol?: number, app?: string|null, methods?: Record<string, (p: *) => *>}} o
 */
function v2App(url, { device, token, route = 'tailscale', protocol = 1, app = '2.40.0', methods = {} }) {
  const METHODS = {
    ping: async () => ({ pong: true, at: Date.now() }),
    info: async () => ({ clientVersion: '0.2.0', app, runtime: 'electron 33.0.0 (node 20.18.0)', platform: 'darwin', arch: 'arm64', os: 'Darwin 24.1.0', hostname: `${device}-host`, user: 'tester', uptimeSeconds: 100, cpu: { model: 'Apple M3', count: 8 }, memory: { totalBytes: 1, freeBytes: 1 }, pid: 1 }),
    ...methods,
  };
  const ws = new WebSocket(url);
  /** @type {*[]} */
  const got = [];
  /** @type {*[]} */
  const asked = [];
  const out = { code: /** @type {number|null} */ (null), welcomed: false, rejected: /** @type {string|null} */ (null) };
  const send = (/** @type {*} */ m) => { try { ws.send(JSON.stringify(m)); } catch { /* closed */ } };
  ws.on('error', () => {});
  ws.on('open', () => send({
    type: 'hello', protocol, device, route, ...(token ? { token } : {}), url,
    client: { version: '0.2.0', platform: 'darwin', arch: 'arm64', hostname: `${device}-host`, runtime: 'electron 33.0.0 (node 20.18.0)', ...(app ? { app } : {}) },
    capabilities: Object.keys(METHODS),
  }));
  ws.on('message', async (data) => {
    const message = JSON.parse(String(data));
    got.push(message);
    switch (message.type) {
      case 'welcome': out.welcomed = true; return;
      case 'reject': out.rejected = message.reason || 'rejected'; return;
      case 'ping': send({ type: 'pong', t: message.t }); return;
      case 'request': {
        if (!out.welcomed) return;
        asked.push(message);
        const handler = Object.hasOwn(METHODS, message.method) ? /** @type {*} */ (METHODS)[message.method] : null;
        if (!handler) { send({ type: 'response', id: message.id, error: { message: `this client (0.2.0) has no method '${message.method}'` } }); return; }
        try { send({ type: 'response', id: message.id, result: await handler(message.params || {}) }); } catch (e) { send({ type: 'response', id: message.id, error: { message: /** @type {Error} */ (e).message } }); }
        return;
      }
      default:
    }
  });
  const closed = new Promise((resolve) => ws.on('close', (code) => { out.code = code; resolve(code); }));
  return { ws, got, asked, out, closed, close: () => { ws.close(); return closed; } };
}

const decisions = (/** @type {*} */ gw, /** @type {string} */ constant) => gw.activity.list().filter((/** @type {*} */ e) => e.kind === 'decision' && e.constant === constant);
const parsed = (/** @type {*} */ r) => JSON.parse(r.content.find((/** @type {*} */ c) => c.type === 'text').text);
const call = (/** @type {*} */ gw, /** @type {string} */ name, /** @type {*} */ args = {}) => gw.router.call(name, { intent: 'test', ...args });

// ------------------------------------------------------------------ v2's app connects

test("v2's app connects with its v2 token: welcomed, pinged, asked for info, listed; its SSH machine is left alone", async () => {
  const { gw, tokens } = await hub();
  const app = v2App(gw.devices.url, { device: 'agent', token: tokens.agent.token });
  try {
    await waitFor(() => app.out.welcomed, 5000, 'the welcome');
    const welcome = app.got.find((m) => m.type === 'welcome');
    // What v2's client reads from it (rag-client.mjs:89-110): hub, routes, heartbeatMs; never a pairing token.
    assert.equal(welcome.protocol, 1);
    assert.equal(welcome.hub.name, 'agent-gateway');
    assert.ok(Array.isArray(welcome.routes));
    assert.equal(welcome.heartbeatMs, HEARTBEAT.heartbeatMs);
    assert.equal(welcome.pairing, undefined);
    assert.equal(welcome.agents, false, "v2's app runs no agent endpoint");

    // The hub asks for its system info (v2: on every connection), and pings it; it answers pongs and stays.
    await waitFor(() => app.asked.some((m) => m.method === 'info'), 5000, 'the info request');
    // Its pongs keep it: three times the whole missed limit passes on the link's clock, each with a pong between.
    const limit = HEARTBEAT.heartbeatMs * HEARTBEAT.missedHeartbeats;
    for (let i = 0; i < 3; i++) {
      LINK_CLOCK.advance(limit);
      const at = new Date(LINK_CLOCK.now()).toISOString();
      await waitFor(() => gw.devices.describe('agent').lastHeardAt === at, 5000, 'a pong');
    }
    assert.ok(gw.devices.connected('agent'), 'still connected after more beats than the missed limit');
    assert.equal(app.out.code, null);

    // list_devices: v2's shape.
    const listed = await call(gw, 'list_devices');
    assert.equal(listed.isError, false);
    const body = parsed(listed);
    assert.deepEqual(Object.keys(body).sort(), ['allowLan', 'appsConnected', 'clientVersion', 'connected', 'devices', 'hubUrl', 'lanAddress', 'listening', 'port', 'tailscale', 'total'].sort());
    assert.equal(body.total, 3);
    const agent = body.devices.find((/** @type {*} */ d) => d.name === 'agent');
    assert.deepEqual(Object.keys(agent).sort(), ['app', 'capabilities', 'client', 'info', 'label', 'lastError', 'lastSeen', 'name', 'route', 'state', 'studio', 'tls', 'updateAvailable'].sort());
    assert.equal(agent.studio, 'connected');
    assert.equal(agent.state, 'connected');
    assert.equal(agent.route, 'tailscale');
    assert.equal(agent.tls, false, 'its link came in as plain HTTP');
    assert.equal(agent.client.version, '0.2.0');
    assert.equal(agent.client.hostname, 'agent-host');
    assert.equal(agent.app, '2.40.0');
    assert.deepEqual(agent.capabilities, ['ping', 'info']);
    assert.equal(agent.info.hostname, 'agent-host');
    assert.equal(agent.updateAvailable, true, 'v2 runs an older app than the hub');
    assert.equal(JSON.stringify(body).includes(tokens.agent.token), false, 'never a token');
    // igloo was paired with v2 but its app is not connected; this PC is the hub itself.
    // DEVICES_LIST_STATE_NOTES: its app is down, but its Studio (SSH) works: it never reads as the machine being down.
    const igloo = body.devices.find((/** @type {*} */ d) => d.name === 'igloo');
    assert.deepEqual([igloo.state, igloo.studio, igloo.note], ['disconnected', 'connected', DEVICES_LIST_STATE_NOTES.appDisconnected]);
    assert.deepEqual([body.connected, body.appsConnected], [3, 2], 'connected counts machines whose Studio works');
    assert.deepEqual(['state', 'route'].map((k) => body.devices.find((/** @type {*} */ d) => d.name === 'win')[k]), ['connected', 'local']);

    // The machine is still reached over SSH: the link carries no Studio for v2's app.
    assert.equal(gw.devices.transport('agent'), null);
    assert.equal(gw.backends.get('agent').state, 'connected');
    assert.ok(!app.asked.some((m) => String(m.method).startsWith('mcp.') || String(m.method).startsWith('host.')));
    // Anything it did not advertise fails at once with a line that says to update.
    await assert.rejects(gw.devices.call('agent', 'update'), { message: fill(DEVICES_APP_LACKS_METHOD_TEXT, { machine: 'agent', version: '2.40.0', method: 'update' }) });
    assert.ok(gw.activity.list().some((/** @type {*} */ e) => e.type === 'device' && /v2's app connected/.test(e.message)));

    // The dashboard API on the device port answers v2's app's hub check (GET /api/devices with its token as Bearer).
    const res = await fetch(`${gw.devices.base}/api/devices`, { headers: { authorization: `Bearer ${tokens.agent.token}` } });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).devices.length, 3);

    // A newer connection replaces it (the newest wins); closing it leaves the machine listed as disconnected.
    const again = v2App(gw.devices.url, { device: 'agent', token: tokens.agent.token });
    await waitFor(() => again.out.welcomed && app.out.code !== null, 5000, 'the newer connection to win');
    await again.close();
    await waitFor(() => !gw.devices.connected('agent'), 5000, 'the link to close');
    const after = parsed(await call(gw, 'list_devices')).devices.find((/** @type {*} */ d) => d.name === 'agent');
    assert.equal(after.state, 'disconnected');
    assert.equal(after.lastError, 'connection closed');
    assert.equal(gw.backends.get('agent').state, 'connected', 'its Studio link (SSH) never noticed');
  } finally {
    await app.close();
    await gw.close();
  }
});

test("v2's app is refused for a wrong token, another machine's token, a machine paired by code, another protocol or no hello", async () => {
  const { gw, tokens } = await hub();
  try {
    const wrong = v2App(gw.devices.url, { device: 'agent', token: v2Token().token });
    await wrong.closed;
    assert.equal(wrong.out.code, 1008);
    assert.equal(wrong.out.rejected, DEVICES_LINK_NEEDS_TOKEN_TEXT);

    const swapped = v2App(gw.devices.url, { device: 'igloo', token: tokens.agent.token });
    await swapped.closed;
    assert.equal(swapped.out.rejected, DEVICES_LINK_NEEDS_TOKEN_TEXT);

    const none = v2App(gw.devices.url, { device: 'agent', token: null });
    await none.closed;
    assert.equal(none.out.rejected, DEVICES_LINK_NEEDS_TOKEN_TEXT);

    // v2's local client token of this PC (the import carries it too) opens no link: this PC is the hub.
    const here = v2App(gw.devices.url, { device: 'win', token: tokens.win.token });
    await here.closed;
    assert.equal(here.out.rejected, fill(DEVICES_LINK_APP_MACHINES_ONLY_TEXT, { machine: 'win' }));

    const old = v2App(gw.devices.url, { device: 'agent', token: tokens.agent.token, protocol: 2 });
    await old.closed;
    assert.equal(old.out.rejected, fill(DEVICES_PROTOCOL_VERSION_TEXT, { theirs: 2, ours: 1 }));

    // A machine paired by code runs v3's app; a v2 hello with its token is refused.
    const admin = { 'content-type': 'application/json', [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() };
    assert.equal((await fetch(`${gw.url.replace(/\/mcp$/, '')}/api/devices/pairing`, { method: 'POST', headers: admin })).status, 201);
    const paired = await (await fetch(`${gw.devices.base}/api/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: CODE, hostname: 'newmac', os: 'mac' }) })).json();
    const coded = v2App(gw.devices.url, { device: paired.machine, token: paired.token });
    await coded.closed;
    assert.equal(coded.out.rejected, fill(DEVICES_V2_CLIENTS_ACCEPTED_TEXT, { machine: paired.machine }));
    assert.equal(decisions(gw, 'devices.DEVICES_V2_CLIENTS_ACCEPTED').length, 1);

    // A socket with no header that never says hello is closed.
    const silent = new WebSocket(gw.devices.url);
    silent.on('error', () => {});
    const code = await new Promise((resolve) => silent.on('close', resolve));
    assert.equal(code, 1008);
    assert.equal(decisions(gw, 'devices.DEVICES_HELLO_TIMEOUT_MS').length, 1);

    assert.equal(gw.devices.connected('agent'), false);
    assert.equal(gw.devices.connected('igloo'), false);
    // No token in Activity.
    assert.equal(JSON.stringify(gw.activity.list()).includes(tokens.agent.token), false);
  } finally { await gw.close(); }
});

// ------------------------------------------------------------------ machine_screenshot

test("machine_screenshot through v2's Mac app: the screen, a Studio's window by its process, and every refusal", async () => {
  const { gw, tokens, harborPid, dataDir } = await hub();
  /** @type {*[]} */
  const shots = [];
  let permission = true;
  const mac = v2App(gw.devices.url, {
    device: 'agent', token: tokens.agent.token,
    methods: {
      'permissions.status': async () => ({ screenRecording: permission, accessibility: true }),
      'permissions.show': async () => ({ screenRecording: permission, accessibility: true }),
      'screen.capture': async (/** @type {*} */ p) => {
        shots.push(p);
        if (!permission) return { ok: false, code: 'screen_recording_permission', error: 'macOS has not allowed Roblox Agent Gateway to record the screen' };
        return { ok: true, mimeType: 'image/png', data: PNG.toString('base64'), width: 2, height: 2, window: p.pid ? { id: 9, width: 1, height: 1 } : null, ...(p.pid ? { scale: 2 } : {}) };
      },
      update: async () => ({ version: '2.40.0', checking: true }),
    },
  });
  // igloo's app (a Windows PC in v2) has no screen.capture.
  const pc = v2App(gw.devices.url, { device: 'igloo', token: tokens.igloo.token });
  try {
    await waitFor(() => mac.out.welcomed && pc.out.welcomed, 5000, 'both apps');

    // The schemas and descriptions are v2's; list_devices needs no intent, machine_screenshot does.
    const listed = new Map(gw.router.tools().map((/** @type {*} */ t) => [t.name, t]));
    const shotTool = listed.get('machine_screenshot');
    assert.match(shotTool.description, /^OS-level screenshot on a gateway machine \(a Mac running the Roblox Agent Gateway app\)/);
    assert.deepEqual(Object.keys(shotTool.inputSchema.properties).sort(), ['intent', 'machine', 'target_studio_id']);
    assert.match(shotTool.inputSchema.properties.machine.description, /e\.g\. 'agent'\.$/);
    assert.deepEqual(shotTool.inputSchema.required, ['intent']);
    assert.equal(shotTool.inputSchema.additionalProperties, false);
    const devicesTool = listed.get('list_devices');
    assert.match(devicesTool.description, /^List the gateway's machines \(the target Studio ID prefixes\)/);
    assert.deepEqual(Object.keys(devicesTool.inputSchema.properties), ['intent']);
    assert.deepEqual(devicesTool.inputSchema.required, []);

    // The main display.
    const screen = await call(gw, 'machine_screenshot', { machine: 'agent' });
    assert.equal(screen.isError, false, JSON.stringify(screen));
    assert.deepEqual(shots.at(-1), { display: true });
    assert.equal(screen.content[0].type, 'image');
    assert.equal(screen.content[0].mimeType, 'image/png');
    const info = screen.structuredContent;
    assert.equal(info.machine, 'agent');
    assert.equal(path.dirname(info.path), path.join(dataDir, 'screenshots'));
    assert.match(path.basename(info.path), /^agent-\d{4}-\d\d-\d\dT[\d-]+Z\.png$/);
    assert.deepEqual(fs.readFileSync(info.path), PNG);
    assert.equal(info.bytes, PNG.length);
    assert.equal(screen.content.length, 2, 'the image names its own path, so it is not saved twice');

    // A Studio's whole window: its process is the one its place points to.
    await call(gw, 'list_roblox_studios');
    const win = await call(gw, 'machine_screenshot', { target_studio_id: 'agent:harbor' });
    assert.equal(win.isError, false, JSON.stringify(win));
    assert.deepEqual(shots.at(-1), { pid: harborPid });
    assert.equal(win.structuredContent.target_studio_id, 'agent:harbor');
    assert.equal(win.structuredContent.scale, 2);
    assert.deepEqual(win.structuredContent.window, { id: 9, width: 1, height: 1 });

    // Refusals, each one line: no permission (the user must switch it on), an app without screen.capture, no app, no such machine, nothing named.
    permission = false;
    const denied = await call(gw, 'machine_screenshot', { machine: 'agent' });
    assert.equal(denied.isError, true);
    assert.equal(parsed(denied).error, fill(SCREENSHOTS_VIA_APP_ONLY_TEXT, { machine: 'agent' }));
    assert.equal(parsed(denied).code, 'screen_recording_permission');

    const before = pc.asked.length;
    const noCapture = await call(gw, 'machine_screenshot', { machine: 'igloo' });
    assert.equal(parsed(noCapture).error, `${fill(DEVICES_APP_LACKS_METHOD_TEXT, { machine: 'igloo', version: '2.40.0', method: 'screen.capture' }).replace(/\.$/, '')}. ${SCREENSHOTS_APP_NEEDED_TEXT}`);
    assert.equal(pc.asked.length, before, 'never asked');

    const noApp = await call(gw, 'machine_screenshot', { machine: 'win' });
    assert.equal(parsed(noApp).error, `${fill(DEVICES_NO_APP_CONNECTED_TEXT, { machine: 'win' }).replace(/\.$/, '')}. ${SCREENSHOTS_APP_NEEDED_TEXT}`);
    const unknown = await call(gw, 'machine_screenshot', { machine: '__parity_missing_machine__' });
    assert.equal(parsed(unknown).error, `${fill(DEVICES_NO_SUCH_DEVICE_TEXT, { machine: '__parity_missing_machine__' }).replace(/\.$/, '')}. ${SCREENSHOTS_APP_NEEDED_TEXT}`);
    const nothing = await call(gw, 'machine_screenshot', {});
    assert.equal(parsed(nothing).error, SCREENSHOTS_NEED_TARGET_TEXT);
    const badTarget = await call(gw, 'machine_screenshot', { target_studio_id: 'nowhere:x' });
    assert.equal(badTarget.isError, true);
    assert.match(badTarget.content[0].text, /nowhere/);
  } finally {
    await mac.close();
    await pc.close();
    await gw.close();
  }
});

test("v3's app on a Mac answers screen.capture and permissions through its Mac access (devices-link.test.mjs: without one it offers neither)", async () => {
  const gw = await createGateway({
    machines: [mockMachine('win')], dataDir: tmpDir(), port: 0, devicePort: 0, mode: 'full',
    deps: testDeps({ addMachines: { randomCode: () => CODE }, devices: { timing: HEARTBEAT, now: LINK_CLOCK.now } }),
  });
  /** @type {*[]} */
  const captured = [];
  /** @type {(string|null|undefined)[]} */
  const shown = [];
  const mac = {
    capture: async (/** @type {*} */ p) => { captured.push(p); return { ok: true, mimeType: 'image/png', data: PNG.toString('base64'), width: 2, height: 2, window: null }; },
    status: async () => ({ screenRecording: true, accessibility: true, allGranted: true }),
    showPermissions: (/** @type {string|null|undefined} */ why) => { shown.push(why); },
  };
  const secrets = new MemorySecretStore();
  const client = createDeviceClient({
    secrets, mac, version: '3.0.0-test', hostname: 'imac', platform: 'darwin',
    timing: { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 400, missedHeartbeats: 8 }, now: LINK_CLOCK.now,
    placeHost: /** @type {*} */ (new FakePlaceHost({ machine: 'imac', os: 'mac', remote: false, clock: new FakeClock() })),
    studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'imac-studio' } },
  });
  try {
    const base = gw.url.replace(/\/mcp$/, '');
    assert.equal((await fetch(`${base}/api/devices/pairing`, { method: 'POST', headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() } })).status, 201);
    await client.pair({ hubUrl: gw.devices.base, code: CODE });
    client.start();
    await waitFor(() => gw.backends.get('imac')?.state === 'connected', 15000, 'the Mac');
    const row = parsed(await call(gw, 'list_devices')).devices.find((/** @type {*} */ d) => d.name === 'imac');
    assert.equal(row.route, 'manual', 'the route its hello names');
    assert.equal(typeof row.tls, 'boolean', 'whether its link is TLS (DEVICES_LINK_TLS)');
    assert.ok(['screen.capture', 'permissions.status', 'permissions.show'].every((m) => row.capabilities.includes(m)));
    assert.equal(row.updateAvailable, true, "a test app's version differs from the hub's");

    const shot = await call(gw, 'machine_screenshot', { machine: 'imac' });
    assert.equal(shot.isError, false, JSON.stringify(shot));
    assert.deepEqual(captured, [{ display: true }]);
    assert.deepEqual(await gw.devices.call('imac', 'permissions.status'), { screenRecording: true, accessibility: true, allGranted: true });
    await gw.devices.call('imac', 'permissions.show');
    assert.deepEqual(shown, ['hub']);
  } finally {
    await client.stop();
    await gw.close();
  }

});

// ------------------------------------------------------------------ v3's app on a machine reached over SSH

test("v3's app on an SSH machine adopts v2's pairing and connects for presence only: listed, screenshots, no Studio, no agents", async () => {
  const { gw, tokens } = await hub();
  // v2's data folder on that Mac: device.json from the install, client.json with the routes the hub sent since.
  const v2Dir = tmpDir();
  fs.writeFileSync(path.join(v2Dir, 'device.json'), JSON.stringify({ hubUrl: `${gw.devices.base}/`, device: 'agent', token: tokens.agent.token, routes: [{ kind: 'tailscale', url: 'ws://hub.example.ts.net:4760/devices' }] }));
  const secrets = new MemorySecretStore();
  const lines = [];
  assert.deepEqual(await adoptV2Pairing({ secrets, v2Dir, log: (l) => lines.push(l) }), { adopted: true, machine: 'agent', why: 'v2 pairing adopted' });
  assert.ok(!lines.join(' ').includes(tokens.agent.token), 'never logs the token');
  /** @type {*[]} */
  const captured = [];
  const client = createDeviceClient({
    secrets, version: '3.0.0-test', hostname: 'agent-host', platform: 'darwin', log: (l) => lines.push(l),
    timing: { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 400, missedHeartbeats: 8 }, now: LINK_CLOCK.now,
    mac: { capture: async (/** @type {*} */ p) => { captured.push(p); return { ok: true, mimeType: 'image/png', data: PNG.toString('base64'), width: 2, height: 2, window: null }; }, status: async () => ({ screenRecording: true }), showPermissions: () => {} },
    // Never started: the hub keeps this machine's Studio on SSH.
    studioMcp: { kind: 'local', command: path.join(tmpDir(), 'no-studio-mcp-here'), args: [], env: {} },
  });
  client.start();
  try {
    // The tailnet route of the test's device.json answers nothing; the paired address does.
    await waitFor(() => client.state.state === 'connected', 15000, "v3's app to connect");
    const app = gw.devices.describe('agent');
    assert.equal(app.presence, true);
    assert.equal(app.v2, false);
    assert.equal(gw.devices.transport('agent'), null, 'no Studio link through the app');
    assert.equal(gw.backends.get('agent').machine.transport.kind, 'ssh');
    assert.equal(gw.backends.get('agent').state, 'connected');
    assert.ok(gw.activity.list().some((/** @type {*} */ e) => e.type === 'device' && /listed only/.test(e.message)));

    const row = parsed(await call(gw, 'list_devices')).devices.find((/** @type {*} */ d) => d.name === 'agent');
    assert.equal(row.state, 'connected');
    assert.equal(row.app, '3.0.0-test');
    const shot = await call(gw, 'machine_screenshot', { machine: 'agent' });
    assert.equal(shot.isError, false, JSON.stringify(shot));
    assert.deepEqual(captured, [{ display: true }]);
    // Only what it advertised; never the place host.
    await assert.rejects(gw.devices.call('agent', 'host.listStudioProcesses'), /no 'host\.listStudioProcesses'|has no/);

    // Agents on that Mac use the hub's own address: the app's endpoint refuses at once, naming why.
    await assert.rejects(client.agent({ method: 'POST', headers: {}, body: '{}' }), { message: fill(DEVICES_LINK_SSH_PRESENCE_ONLY_TEXT, { machine: 'agent' }) });
    assert.ok(!lines.some((l) => l.startsWith('Studio MCP')), 'its StudioMCP never started');
    // Adopted once: a second start keeps the pairing it has.
    assert.equal((await adoptV2Pairing({ secrets, v2Dir })).why, 'already paired');
  } finally {
    await client.stop();
    await gw.close();
  }
});

// ------------------------------------------------------------------ v2's real client, when the v2 tree is there

test("v2's real client (client/rag-client.mjs) connects to v3 unchanged and answers machine_screenshot", { skip: !fs.existsSync(V2_CLIENT) && 'the v2 tree is not beside v3' }, async () => {
  const { gw, tokens } = await hub();
  const configDir = tmpDir();
  // What v2's app writes from device.json before it starts the client (electron/main.cjs:727-736): the routes pinned.
  fs.writeFileSync(path.join(configDir, 'client.json'), JSON.stringify({ device: 'agent', token: tokens.agent.token, routes: [{ kind: 'tailscale', url: gw.devices.url, pinned: true }] }));
  const v2 = await import(pathToFileURL(V2_CLIENT).href);
  /** @type {*[]} */
  const states = [];
  /** @type {*[]} */
  const shots = [];
  const lines = [];
  const running = v2.startDevice({
    configDir, app: '2.40.0', logger: (/** @type {string} */ l) => lines.push(l), onState: (/** @type {*} */ s) => states.push(s),
    methods: { 'screen.capture': async (/** @type {*} */ p) => { shots.push(p); return { ok: true, mimeType: 'image/png', data: PNG.toString('base64'), width: 2, height: 2, window: null }; } },
  });
  try {
    await waitFor(() => states.some((s) => s.state === 'connected'), 10000, "v2's client to connect");
    await waitFor(() => gw.devices.describe('agent').info, 5000, 'its system info');
    const row = parsed(await call(gw, 'list_devices')).devices.find((/** @type {*} */ d) => d.name === 'agent');
    assert.equal(row.state, 'connected');
    assert.equal(row.app, '2.40.0');
    assert.equal(row.client.version, v2.CLIENT_VERSION);
    assert.ok(row.capabilities.includes('screen.capture'));
    assert.equal(row.info.clientVersion, v2.CLIENT_VERSION);
    const shot = await call(gw, 'machine_screenshot', { machine: 'agent' });
    assert.equal(shot.isError, false, JSON.stringify(shot));
    assert.deepEqual(shots, [{ display: true }]);
    // It kept the hub's welcome: its pinned route stays.
    const saved = JSON.parse(fs.readFileSync(path.join(configDir, 'client.json'), 'utf8'));
    assert.equal(saved.hub.name, 'agent-gateway');
    assert.ok(saved.routes.some((/** @type {*} */ r) => r.url === gw.devices.url && r.pinned));
  } finally {
    running.stop();
    await gw.close();
  }
});
