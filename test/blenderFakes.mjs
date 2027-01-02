// Fakes the Blender tests share: a machine's Blender whose process is a fake (no Blender ever starts), and a gateway with a
// paired laptop that has it.
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { createBlenderHost } from '../src/devices/blenderHost.js';
import { RENDERED_ON_FILE } from '../src/devices/blenderCard.js';
import WebSocket from 'ws';
import { createGateway } from '../src/core/gateway.js';
import { createDeviceClient } from '../src/devices/client.js';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';
import { BLENDER_OUT_ENV } from '../src/constants/blender.js';
import { mockMachine, testDeps, tmpDir, waitFor, MOCK } from './helpers.mjs';

export const CHUNK = 1024; // small pieces, so every file takes several
export const sha256 = (/** @type {Buffer} */ b) => crypto.createHash('sha256').update(b).digest('hex');

/**
 * A machine's Blender host with fake Blenders. do: what a started Blender does (its process: {args, cwd, out, say, end(code)}).
 * @param {{versions?: string[], do?: (p: *) => void, dataDir?: string, installer?: *, mcp?: (version: string) => string|null, list?: () => Promise<*[]>, screen?: *}} [o]
 */
export function fakeBlender({ versions = ['5.2.0', '5.0.0'], do: work = (p) => p.end(0), dataDir = tmpDir(), installer = null, mcp = () => null, list = async () => [], screen = undefined } = /** @type {*} */ ({})) {
  let looks = 0;
  const dir = tmpDir();
  const files = versions.map((v) => { const f = path.join(dir, `blender-${v}`); fs.writeFileSync(f, v); return f; });
  /** @type {*[]} */
  const started = [];
  const host = createBlenderHost({
    dataDir, chunkBytes: CHUNK, places: () => [...files, path.join(dir, 'gone')], version: async (f) => fs.readFileSync(f, 'utf8'), mcp, installer, list, ...(screen ? { screen } : {}),
    start: (command, args, o) => {
      const child = new EventEmitter();
      const p = { command, args, cwd: o.cwd, out: o.env[BLENDER_OUT_ENV], say: (/** @type {string} */ t) => fs.writeSync(o.log, t), end: (/** @type {number|null} */ code, /** @type {string|null} */ signal = null) => { if (!p.ended) { p.ended = true; setImmediate(() => child.emit('close', code, signal)); } }, ended: false, steps: new EventEmitter() };
      /** @type {*} */ (child).stdin = o.steps ? { on: () => {}, write: (/** @type {string} */ line) => { setImmediate(() => p.steps.emit('step', JSON.parse(line))); } } : null;
      started.push(p);
      /** @type {*} */ (child).pid = 900_000_000 + started.length;
      setImmediate(() => work(p));
      return /** @type {*} */ (child);
    },
    killTree: async (pid) => { started[pid - 900_000_000 - 1].end(null); },
  });
  const status = host.methods['blender.status'];
  /** @type {*} */ (host.methods)['blender.status'] = (/** @type {*[]} */ ...a) => { looks++; return /** @type {*} */ (status)(...a); };
  return {
    host, started, dataDir, files,
    /** What the Blenders started from now on do, for a test on a shared machine; the ones before are forgotten. @param {(p: *) => void} next */
    does: (next) => { work = next; started.length = 0; },
    /** How often the hub asked how a job goes: a wait for it to have looked again needs no guessed time. */
    looks: () => looks,
    add: (/** @type {string} */ v) => { const f = path.join(dir, `blender-${v}`); fs.writeFileSync(f, v); files.unshift(f); },
  };
}

/** The job's own script in what its Blender was started with: the last --python. @param {*} p @returns {string} */
export const scriptOf = (p) => p.args[p.args.lastIndexOf('--python') + 1];
/** Notes what Cycles rendered on, as blenderCard.js does. @param {*} p @param {string} on */
export const renders = (p, on) => fs.appendFileSync(path.join(path.dirname(p.args[p.args.indexOf('--python') + 1]), RENDERED_ON_FILE), `${on}\n`);

/** A script's work: a log line and a result of several pieces, then the end. @param {*} p */
export const exports = (p) => {
  p.say(`args ${p.args.slice(p.args.indexOf('--') + 1).join('|')}\n`);
  fs.mkdirSync(path.join(p.out, 'sub'));
  fs.writeFileSync(path.join(p.out, 'cube.fbx'), Buffer.alloc(3 * CHUNK + 5, 7));
  fs.writeFileSync(path.join(p.out, 'sub', 'notes.txt'), fs.readFileSync(path.join(p.cwd, 'script.py')));
  p.end(0);
};

/** A machine with nothing to do. Never this PC's own load: a full processor or memory here would change which machine a job goes to. */
const QUIET = { read: async () => ({ cpuPercent: 5, memoryPercent: 10, memoryCritical: false, memoryBytes: 32 * 1024 ** 3, gpuPercent: null, idleSeconds: null }) };

/** A gateway with a paired laptop whose app has the given Blender (blender: null: an app from before Blender jobs); load: how busy the hub is. */
export async function withLaptop({ hub = null, blender = fakeBlender({ do: exports }), values = [], fetch: get = undefined, load = QUIET, filesHost = null } = /** @type {*} */ ({})) {
  const dataDir = tmpDir();
  const hubHost = new FakePlaceHost({ machine: 'win', os: 'windows', remote: false, clock: new FakeClock() });
  const gw = await createGateway({
    machines: [mockMachine('win')], dataDir, port: 0, devicePort: 0, mode: 'full',
    deps: testDeps({ placeHost: (/** @type {string} */ m) => (m === 'win' ? hubHost : null), features: { deviceLoad: { meter: load }, blender: { pollMs: 10, chunkBytes: CHUNK, ...(get ? { fetch: get } : {}), ...(hub ? { local: hub.host } : {}) } } }),
  });
  const base = gw.url.replace(/\/mcp$/, '');
  /** @type {WebSocket[]} */
  const sockets = [];
  const app = createDeviceClient({
    connect: (url, o) => { const ws = new WebSocket(url, o); sockets.push(ws); return ws; },
    secrets: new MemorySecretStore(), version: '3.0.0-test', hostname: 'laptop', platform: 'win32', placeHost: /** @type {*} */ (new FakePlaceHost({ machine: 'laptop', os: 'windows', remote: false, clock: new FakeClock() })),
    studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'laptop' } },
    ...(blender ? { blenderHost: blender.host } : {}), ...(filesHost ? { filesHost } : {}), loadMeter: QUIET, timing: { reconnectMinMs: 50, reconnectMaxMs: 200 },
  });
  const api = async (/** @type {string} */ method, /** @type {string} */ route, /** @type {*} */ body) => {
    const res = await fetch(`${base}/api${route}`, { method, headers: { 'content-type': 'application/json', [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json() };
  };
  const close = async () => { await app.stop(); await gw.close(); };
  // Closed when it can't start too: a machine left running keeps its test file from ever ending.
  try {
    const made = await api('POST', '/devices/pairing', {});
    await app.pair({ hubUrl: /** @type {string} */ (gw.devices.base), code: made.body.code });
    app.start();
    await waitFor(() => gw.devices.describe('laptop').connected && gw.backends.get('laptop')?.state === 'connected' && gw.backends.get('win')?.state === 'connected', 15000, 'the machines to connect');
  } catch (e) { await close(); throw e; }
  for (const v of values) gw.store.set({ by: 'test', ...v });
  return {
    gw, app, api, dataDir, blender, dropLink: () => sockets.at(-1)?.terminate(),
    /** A tool call as an agent on the hub (via: as one on that device). */
    call: async (/** @type {string} */ name, /** @type {*} */ args, /** @type {string|null} */ via = null) => {
      const session = `s-${via ?? 'hub'}`;
      gw.router.clients.open(session, { name: 'test-agent', version: '1' }, ...(via ? [`device:${via}`] : []));
      const over = via ? filesHost?.calling({ method: 'tools/call', params: { arguments: args } }) : null; // as its agent endpoint does (client.js)
      const r = await gw.router.call(name, { intent: 'test', ...args }, { session }).finally(() => over?.());
      return { ...(r.structuredContent ?? {}), text: r.content?.[0]?.text ?? '', isError: r.isError === true };
    },
    close,
  };
}
export const allow = (/** @type {string} */ target, value = true) => ({ rule: 'blender.allowed', scope: 'machine', target, value });
export const slots = (/** @type {string} */ target, /** @type {number} */ value) => ({ rule: 'testCopies.maxPerMachine', scope: 'machine', target, value });
export const mode = (/** @type {string} */ target, /** @type {string} */ value) => ({ rule: 'machines.mode', scope: 'machine', target, value });
