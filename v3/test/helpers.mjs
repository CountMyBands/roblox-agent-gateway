// Test helpers: a gateway on a free port with mock machines, an MCP client
// for it, and polling. Everything runs against test/mock-studio-backend.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createGateway } from '../src/core/gateway.js';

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
 * Starts a gateway on a free port with the given machines and rule values
 * ({rule, value, scope?, target?}) and mode (GATEWAY_MODE unless given),
 * waits for the enabled ones to connect,
 * and opens an MCP client to it.
 */
export async function startGateway(machines, { values = [], waitConnected = true, dataDir = tmpDir(), mode } = {}) {
  const gw = await createGateway({ machines, dataDir, port: 0, ...(mode ? { mode } : {}) });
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
