// Test helpers: a gateway on a free port with mock machines, an MCP client
// for it, and polling. Everything runs against test/mock-studio-backend.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createGateway } from '../src/core/gateway.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Registry } from '../src/rules/registry.js';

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
 * The full catalog with the named fixed rules made settable, for tests that
 * drive a fixed value to see the code read it. Throws if one is not fixed.
 * @param {string[]} ids
 */
export function unfixedRegistry(ids = []) {
  const base = createRegistry();
  const notFixed = ids.filter((id) => !base.def(id).fixed);
  if (notFixed.length) throw new Error(`not fixed, so nothing to unfix: ${notFixed.join(', ')}`);
  return new Registry(base.list().map((r) => (ids.includes(r.id) ? Object.freeze({ ...r, fixed: false }) : r)));
}

/**
 * Starts a gateway on a free port with the given machines and rule values
 * ({rule, value, scope?, target?}), waits for the enabled ones to connect,
 * and opens an MCP client to it. unfix names fixed rules the test sets.
 */
export async function startGateway(machines, { values = [], unfix = [], waitConnected = true, dataDir = tmpDir() } = {}) {
  const gw = await createGateway({ machines, dataDir, port: 0, ...(unfix.length ? { registry: unfixedRegistry(unfix) } : {}) });
  for (const v of values) gw.store.set({ by: 'test', ...v });
  if (waitConnected) {
    const expected = machines.filter((m) => m.enabled !== false && !String(m.transport.command).includes('missing'));
    await waitFor(() => expected.every((m) => gw.backends.get(m.id)?.state === 'connected'), 20000, 'machines to connect');
  }
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(gw.url)));
  return {
    gw, client, dataDir,
    /** @param {string} name @param {object} [args] */
    call: (name, args = {}) => client.callTool({ name, arguments: args }),
    activity: async () => (await (await fetch(gw.url.replace(/\/mcp$/, '/api/activity'))).json()).entries,
    async close() { await client.close().catch(() => {}); await gw.close(); },
  };
}

/** @param {*} result */
export const textOf = (result) => (result?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
