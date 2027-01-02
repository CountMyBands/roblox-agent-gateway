// Test helpers: a gateway on a free port with mock machines (the hub's own, and
// machines reached through their app, whose app runs here in-process), an MCP
// client for it, and polling. Everything runs against
// test/mock-studio-backend.mjs.
import './temp.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createGateway } from '../src/core/gateway.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';
import { FakeRojoProcesses } from '../src/features/rojo/fakes.js';
import { createDeviceClient } from '../src/devices/client.js';
import { createBlenderHost } from '../src/devices/blenderHost.js';

export const MOCK = path.join(path.dirname(fileURLToPath(import.meta.url)), 'mock-studio-backend.mjs');

export const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-'));
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A machine whose Studio MCP server is the mock, with MOCK_* settings.
 * @param {string} id @param {Record<string, string>} [env] @param {object} [extra]
 */
export const mockMachine = (id, env = {}, extra = {}) => ({
  id, label: `${id} label`, enabled: true,
  transport: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: id, ...env } },
  ...extra,
});

/** The app each appMachine() runs (its Studio, place host and Rojo host), by the machine entry. @type {WeakMap<object, {studioMcp: *, placeHost: *, rojoHost: *, repairHost: *}>} */
const APPS = new WeakMap();

/**
 * A machine reached through its gateway app ({kind: 'device'}), as every machine but the hub is. startGateway starts
 * its app here (the real device client, with the mock as its Studio and placeHost as its place host) and pairs it with
 * a code made for that machine (Pair again), so it connects as a paired machine does.
 * @param {string} id @param {Record<string, string>} [env] MOCK_* settings of its Studio
 * @param {{os?: 'windows'|'mac', placeHost?: *, rojoHost?: *, repairHost?: *} & Record<string, *>} [o]  rojoHost: the app's Rojo host (devices/rojoHost.js), for projects hosted there
 */
export const appMachine = (id, env = {}, { os: osName = 'mac', placeHost = null, rojoHost = null, repairHost = null, ...extra } = {}) => {
  const m = { id, label: `${id} label`, enabled: true, os: osName, transport: { kind: 'device', command: '', args: [], env: {} }, ...extra };
  APPS.set(m, { studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: id, ...env } }, placeHost, rojoHost, repairHost });
  return m;
};

/**
 * Ends every child process this test file still holds, and says which: for an after() hook, so a mock Studio MCP that
 * outlived its gateway or app (an mcp.open the app had queued ran after its stop) never keeps the file, and the whole
 * check, from ending. A child left here is a leak to look at; the hook only stops it holding the run.
 * @param {string} file the test file, for the line it prints
 * @returns {string[]} the command lines of the children it ended
 */
export function endLeftoverChildren(file) {
  const left = /** @type {*[]} */ (/** @type {*} */ (process)._getActiveHandles())
    .filter((h) => h?.constructor?.name === 'ChildProcess' && h.exitCode === null && h.signalCode === null && !h.killed);
  for (const child of left) { try { child.kill(); } catch { /* gone */ } }
  const said = left.map((child) => (child.spawnargs ?? []).join(' '));
  if (said.length) console.warn(`${file}: ended ${said.length} child process(es) still running after its tests: ${said.join('; ')}`);
  return said;
}

/**
 * How long a wait for something that should happen soon may take on a busy PC (2027-01-01: a check beside a build and
 * other agents' work had 0.3 GB free and no processor to spare, and waits of 5 to 20 s ran out). The wait ends as soon
 * as the thing happens, so a quiet PC loses nothing.
 */
export const BUSY_PC_MS = 60_000;

/** fetch for a device client: pairing gets BUSY_PC_MS, not the link's own short dial limit. @type {typeof fetch} */
export const patientFetch = (url, init) => fetch(url, String(url).endsWith('/api/pair') ? { ...init, signal: AbortSignal.timeout(BUSY_PC_MS) } : init);

/**
 * An MCP client whose calls may take 4 x BUSY_PC_MS each, in place of the SDK's 60 s (a call's own limit still wins): a
 * call held through a gateway restart takes as long as the whole restart (2027-01-01: the client gave up at 60 s, and the
 * gateway ran the call just after). @param {{name: string, version: string}} info
 */
export function mcpClient(info) {
  const client = new Client(info);
  const request = client.request.bind(client);
  client.request = /** @type {*} */ ((/** @type {*} */ message, /** @type {*} */ schema, /** @type {*} */ options) => request(message, schema, { timeout: 4 * BUSY_PC_MS, ...options }));
  return client;
}

/** Waits until check() is true, at least BUSY_PC_MS. @param {() => any} check @param {number} [ms] @param {string} [what] */
export async function waitFor(check, ms = BUSY_PC_MS, what = 'condition') {
  const end = Date.now() + Math.max(ms, BUSY_PC_MS);
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

/**
 * Gateway deps that keep a test off the network, the OS keychain, real
 * machines and real programs: a fake keychain, a fetch that refuses, the
 * relay on a free port with no Tailscale, no screening program, no
 * capture folders, and Rojo with fake processes, no plugin API (it would bind
 * ROJO_MANAGER_PORT, 34871) and no plugin file, a hub with no Blender and a steady load. No process runner (deps.run)
 * is ever given, so the real place hosts never start anything. A test's own
 * deps win (features are merged one level deep); a test may not pass run.
 * @param {object} [own]
 */
export function testDeps(own = {}) {
  if ('run' in own) throw new Error('tests never get a process runner (deps.run): pass placeHost fakes instead');
  const base = {
    secrets: new MemorySecretStore(),
    fetch: async (url) => { throw new Error(`tests never reach the network (${url})`); },
    features: {
      rojo: {
        managerPort: null, processes: new FakeRojoProcesses().adapter(), rojoCommand: 'rojo-fake', pluginFile: null,
        addresses: () => ({ tailscale: null, lan: null }),
      },
      transfer: {
        relayPort: 0,
        tailscale: async () => ({ stdout: '', stderr: 'no tailscale in tests', error: new Error('no tailscale in tests') }),
      },
      uploads: {
        screeningProvider: { name: 'none', async judge() { throw new Error('no screening in tests'); } },
        standards: () => 'THE STANDARDS', argv: [], env: {}, approvalWaitMs: 200,
      },
      images: { captureHost: () => ({ problem: 'tests read no capture folders' }) },
      // Its look for the newest Blender never lands in a test's own fetch.
      blender: { fetch: async (url) => { throw new Error(`tests never reach the network (${url})`); }, local: createBlenderHost({ dataDir: tmpDir(), places: () => [], start: () => { throw new Error('tests start no Blender'); } }) },
      deviceLoad: { meter: { read: async () => ({ cpuPercent: 1, memoryPercent: 1, memoryCritical: false, memoryBytes: 1 }) } },
    },
  };
  const features = { ...base.features };
  for (const [name, d] of Object.entries(own.features ?? {})) features[name] = { ...(features[name] ?? {}), ...d };
  return { ...base, ...own, features };
}

/**
 * Starts a gateway on a free port with the given machines and rule values
 * ({rule, value, scope?, target?}) and mode (GATEWAY_MODE unless given),
 * waits for the enabled ones to connect,
 * and opens an MCP client to it. deps: see testDeps. machinesFile: where Add a machine writes.
 * Machines made by appMachine() get the device port (a free one) and their apps, paired and started here.
 */
export async function startGateway(machines, { values = [], waitConnected = true, dataDir = tmpDir(), mode, deps, machinesFile } = {}) {
  const withApps = machines.filter((m) => APPS.has(m) && m.enabled !== false);
  const gw = await createGateway({ machines, dataDir, port: 0, ...(withApps.length ? { devicePort: 0 } : {}), ...(mode ? { mode } : {}), ...(machinesFile ? { machinesFile } : {}), deps: testDeps(deps) });
  /** @type {ReturnType<typeof createDeviceClient>[]} */
  const apps = [];
  const client = mcpClient({ name: 'test-agent', version: '1.0.0' });
  try {
    for (const m of withApps) {
      const { studioMcp, placeHost, rojoHost, repairHost } = /** @type {{studioMcp: *, placeHost: *, rojoHost: *, repairHost: *}} */ (APPS.get(m));
      const app = createDeviceClient({ secrets: new MemorySecretStore(), version: '3.0.0-test', hostname: m.label, platform: m.os === 'windows' ? 'win32' : 'darwin', fetch: patientFetch, studioMcp, placeHost, rojoHost, repairHost, formFactor: async () => null /* the real laptop-or-desktop probe starts PowerShell, and the first connection waits for it */ });
      apps.push(app);
      const res = await fetch(`${gw.url.replace(/\/mcp$/, '')}/api/devices/pairing`, { method: 'POST', headers: { 'content-type': 'application/json', [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() }, body: JSON.stringify({ attach: m.id }) });
      const made = await res.json();
      if (!made?.code) throw new Error(`no pairing code for '${m.id}': ${JSON.stringify(made)}`);
      await app.pair({ hubUrl: /** @type {string} */ (gw.devices.base), code: made.code });
      app.start();
    }
    for (const v of values) gw.store.set({ by: 'test', ...v });
    if (waitConnected) {
      const expected = machines.filter((m) => m.enabled !== false && !String(m.transport.command).includes('missing'));
      await waitFor(() => expected.every((m) => gw.backends.get(m.id)?.state === 'connected'), 20000, 'machines to connect');
    }
    await client.connect(new StreamableHTTPClientTransport(new URL(gw.url)));
  } catch (e) {
    // A bad rule value or a machine that never connects must not leave the gateway (and its timers) running.
    await Promise.all(apps.map((a) => a.stop().catch(() => {})));
    await gw.close().catch(() => {});
    throw e;
  }
  const base = gw.url.replace(/\/mcp$/, '');
  return {
    gw, client, dataDir, base, apps,
    /**
     * A dashboard API call. as: 'hub' (the admin token, default), a device token string, or null (no token).
     * @param {string} method @param {string} route @param {object} [body] @param {{as?: string|null}} [o]
     */
    async api(method, route, body, { as = 'hub' } = {}) {
      const headers = { 'content-type': 'application/json' };
      if (as === 'hub') headers[NETWORK_ADMIN_TOKEN_HEADER] = gw.adminToken();
      else if (as) headers.authorization = `Bearer ${as}`;
      const res = await fetch(`${base}/api${route}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* not JSON */ }
      return { status: res.status, body: json, text };
    },
    /** @param {string} name @param {object} [args] */
    call: (name, args = {}) => client.callTool({ name, arguments: args }),
    activity: async () => (await (await fetch(gw.url.replace(/\/mcp$/, '/api/activity'))).json()).entries,
    async close() { await client.close().catch(() => {}); await Promise.all(apps.map((a) => a.stop().catch(() => {}))); await gw.close(); },
  };
}

/** @param {*} result */
export const textOf = (result) => (result?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
