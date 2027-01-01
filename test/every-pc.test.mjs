// Every PC is a full gateway (docs/EVERY-PC.md): every tool is on that list,
// and the same call gives the same result to an agent on the hub and to one on
// a paired PC. A step that makes a tool work from every PC adds it to SAME.
// In-process, on loopback ports the OS picks; the Studios are mocks.
import './temp.mjs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createGateway } from '../src/core/gateway.js';
import { startDevice } from '../src/devices/index.js';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';
import { TOOLS_PLAIN_NAMES } from '../src/constants/tools.js';
import { MOCK, mockMachine, testDeps, textOf, tmpDir, waitFor } from './helpers.mjs';

const CODE = '424242';
const HUB_STUDIO = 'win:alpha';
const OTHER_STUDIO = 'imac:harbor';

/** Tools called with the same arguments from both PCs: the answers must match. @type {[string, Record<string, *>][]} */
const SAME = [
  ['list_roblox_studios', {}],
  ['get_studio_state', { target_studio_id: HUB_STUDIO }],
  ['get_studio_state', { target_studio_id: OTHER_STUDIO }],
  ['execute_luau', { target_studio_id: HUB_STUDIO, code: 'return 1' }],
  ['execute_luau', { target_studio_id: OTHER_STUDIO, code: 'return 1' }],
  ['list_roblox_skills', { target_studio_id: OTHER_STUDIO }],
  ['rojo_projects', {}],
  ['settings_list', { group: 'playtests' }],
  ['settings_get', { rule: 'playtests.order' }],
];

/** @type {*} */ let gw;
/** @type {*} */ let app;
/** @type {{hub: Client, paired: Client}} */ let agents;

/** @param {string} url */
async function agentAt(url) {
  const client = new Client({ name: 'claude-code', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  return client;
}

before(async () => {
  const clock = new FakeClock();
  gw = await createGateway({
    machines: [mockMachine('win')], dataDir: tmpDir(), port: 0, devicePort: 0, mode: 'full',
    deps: testDeps({ addMachines: { randomCode: () => CODE }, devices: { now: clock.now } }),
  });
  await waitFor(() => gw.backends.get('win')?.state === 'connected', 20000, 'the hub machine');
  app = await startDevice({
    secrets: new MemorySecretStore(), version: '3.0.0-test', hostname: 'imac', platform: 'darwin', agentMcpPort: 0, now: clock.now,
    placeHost: new FakePlaceHost({ machine: 'imac', os: 'mac', remote: false, clock: new FakeClock() }),
    studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'imac-studio', MOCK_STUDIOS: JSON.stringify([{ id: 'harbor', name: 'Hollow Game' }]) } },
    log: () => {},
  });
  const issued = await fetch(`${gw.url.replace(/\/mcp$/, '')}/api/devices/pairing`, { method: 'POST', headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() } });
  assert.equal(issued.status, 201);
  await app.client.pair({ hubUrl: gw.devices.base, code: CODE });
  await waitFor(() => gw.backends.get('imac')?.state === 'connected', 20000, 'the paired PC');
  // With its switches on: what an agent on a PC without them is refused is test/device-switches.test.mjs's.
  const on = await fetch(`${gw.url.replace(/\/mcp$/, '')}/api/settings`, { method: 'POST', headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken(), 'content-type': 'application/json' }, body: JSON.stringify({ rule: 'devices.canChangeSettings', scope: 'machine', target: 'imac', value: true }) });
  assert.equal(on.status, 200);
  agents = { hub: await agentAt(gw.url), paired: await agentAt(app.agentMcp.url) };
});

after(async () => {
  await agents?.hub.close().catch(() => {});
  await agents?.paired.close().catch(() => {});
  await app?.stop();
  await gw?.close();
});

/** The tools on the list: the names in its first column. */
function listed() {
  const doc = fs.readFileSync(new URL('../docs/EVERY-PC.md', import.meta.url), 'utf8');
  return doc.split(/\r?\n/).filter((l) => l.startsWith('| `')).flatMap((l) => [...l.split('|')[1].matchAll(/`([a-z_]+)`/g)].map((m) => m[1]));
}

test('every tool is on the list in docs/EVERY-PC.md, once', async () => {
  const names = listed();
  const mocks = new Set(['echo', 'mock_call_counts']); // the mock Studio's own
  const live = (await agents.hub.listTools()).tools.map((t) => t.name).filter((n) => !mocks.has(n));
  const missing = [...new Set([...live, ...Object.keys(TOOLS_PLAIN_NAMES)])].filter((n) => !names.includes(n));
  assert.deepEqual(missing, [], 'say on the list what these do for an agent on another PC');
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), []);
});

test('an agent on a paired PC is offered the same tools, word for word', async () => {
  assert.deepEqual((await agents.paired.listTools()).tools, (await agents.hub.listTools()).tools);
});

for (const [name, args] of SAME) {
  test(`${name} ${JSON.stringify(args)}: the same answer on the hub and on a paired PC`, async () => {
    const call = { name, arguments: { ...args, intent: 'Compare the two PCs' } };
    const hub = await agents.hub.callTool(call);
    const paired = await agents.paired.callTool(call);
    assert.ok(!hub.isError, textOf(hub));
    assert.ok(!paired.isError, textOf(paired));
    assert.equal(textOf(paired), textOf(hub));
  });
}
