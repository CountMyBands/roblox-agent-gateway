// Test helpers: a gateway on a free port with mock machines, an MCP client
// for it, and polling. Everything runs against test/mock-studio-backend.mjs.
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

/** @param {() => any} check @param {number} [ms] @param {string} [what] */
export async function waitFor(check, ms = 15000, what = 'condition') {
  const end = Date.now() + ms;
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
 * relay on a free port with no Tailscale or ssh, no screening program, no
 * capture folders, and Rojo with fake processes, no plugin API (it would bind
 * ROJO_MANAGER_PORT, 34871) and no plugin file. No process runner (deps.run)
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
        spawn: () => { throw new Error('tests start no ssh'); }, addresses: () => ({ tailscale: null, lan: null }),
      },
      transfer: {
        relayPort: 0,
        tailscale: async () => ({ stdout: '', stderr: 'no tailscale in tests', error: new Error('no tailscale in tests') }),
        spawn: () => { throw new Error('tests start no ssh'); },
      },
      uploads: {
        screeningProvider: { name: 'none', async judge() { throw new Error('no screening in tests'); } },
        standards: () => 'THE STANDARDS', argv: [], env: {}, approvalWaitMs: 200,
      },
      images: { captureHost: () => ({ problem: 'tests read no capture folders' }) },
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
 */
export async function startGateway(machines, { values = [], waitConnected = true, dataDir = tmpDir(), mode, deps, machinesFile } = {}) {
  const gw = await createGateway({ machines, dataDir, port: 0, ...(mode ? { mode } : {}), ...(machinesFile ? { machinesFile } : {}), deps: testDeps(deps) });
  try {
    for (const v of values) gw.store.set({ by: 'test', ...v });
    if (waitConnected) {
      const expected = machines.filter((m) => m.enabled !== false && !String(m.transport.command).includes('missing'));
      await waitFor(() => expected.every((m) => gw.backends.get(m.id)?.state === 'connected'), 20000, 'machines to connect');
    }
  } catch (e) {
    // A bad rule value or a machine that never connects must not leave the gateway (and its timers) running.
    await gw.close().catch(() => {});
    throw e;
  }
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(gw.url)));
  const base = gw.url.replace(/\/mcp$/, '');
  return {
    gw, client, dataDir, base,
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
    async close() { await client.close().catch(() => {}); await gw.close(); },
  };
}

/** @param {*} result */
export const textOf = (result) => (result?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
