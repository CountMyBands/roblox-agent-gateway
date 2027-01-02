// Agents on a paired PC follow that PC's switches (src/core/deviceSwitches.js): the same call as the hub's agent and as the
// paired PC's, with each switch off and on. In-process, on loopback ports the OS picks; the Studios are mocks.
import './temp.mjs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createGateway } from '../src/core/gateway.js';
import { createDeviceSwitches, settingPermission } from '../src/core/deviceSwitches.js';
import { startDevice } from '../src/devices/index.js';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { DEVICES_PERMISSIONS, DEVICES_TOOL_PERMISSIONS } from '../src/constants/devices.js';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';
import { TOOLS_ACCESS_KEY_HEADER } from '../src/constants/tools.js';
import { MOCK, mockMachine, testDeps, textOf, tmpDir, waitFor } from './helpers.mjs';

const CODE = '424242';
/** Calls that need each switch. None changes anything here: past the switch each one is refused, or fails, for its own reason. @type {Record<string, [string, Record<string, *>][]>} */
const CALLS = {
  'devices.canChangeSettings': [['settings_update', { rule: 'no.such.setting', value: 1 }], ['settings_update', { rule: 'testCopies.maxPerMachine', machine: 'win', value: 'many' }], ['settings_revert', { change_id: 'none' }]],
  'devices.canManageMachines': [['machine_rename', { machine: 'nope', name: 'Igloo' }], ['gateway_setup', { action: 'turn_on_studio_mcp', machine: 'nope' }], ['gateway_restart', { backend: 'nope' }]],
  'devices.canManageKeys': [['set_key', { key: ' ' }]],
  'devices.canManageRojo': [['rojo_project', { action: 'start', project: 'nope' }], ['rojo_connect', { project: 'nope' }]],
  'devices.canControlStudios': [['close_studio', { target_studio_id: 'win:alpha' }]],
};
/** Calls a paired PC's agents always have. @type {[string, Record<string, *>][]} */
const FREE = [
  ['machine_rename', { machine: 'imac', name: 'Igloo', dry_run: true }], ['gateway_setup', {}], ['rojo_projects', {}], ['settings_get', { rule: 'playtests.order' }],
  ['settings_update', { rule: 'app.notify.updating', machine: 'imac', value: false }], ['gateway_restart', { backend: 'imac' }],
];

/** @type {*} */ let gw;
/** @type {*} */ let app;
/** @type {Record<string, Client>} */ const agents = {};

/** @param {string} url @param {Record<string, string>} [headers] */
async function agentAt(url, headers = {}) {
  const client = new Client({ name: 'claude-code', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  return client;
}
/** @param {string} method @param {string} route @param {*} [body] */
async function api(method, route, body) {
  const res = await fetch(`${gw.url.replace(/\/mcp$/, '')}/api${route}`, { method, headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken(), 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const out = await res.json();
  assert.ok(res.ok, JSON.stringify(out));
  return out;
}
const give = (/** @type {string} */ rule, /** @type {boolean} */ value) => api('POST', '/settings', { rule, scope: 'machine', target: 'imac', value });
const ask = async (/** @type {Client} */ agent, /** @type {string} */ name, /** @type {Record<string, *>} */ args) => { const r = await agent.callTool({ name, arguments: { ...args, intent: 'Check the switches' } }); return { text: textOf(r), isError: Boolean(r.isError) }; };
const switchTitle = (/** @type {string} */ id) => createRegistry().def(id).title;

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
  await api('POST', '/devices/pairing');
  await app.client.pair({ hubUrl: gw.devices.base, code: CODE });
  await waitFor(() => gw.backends.get('imac')?.state === 'connected', 20000, 'the paired PC');
  Object.assign(agents, { hub: await agentAt(gw.url), paired: await agentAt(app.agentMcp.url) });
});

after(async () => {
  for (const a of Object.values(agents)) await a.close().catch(() => {});
  await app?.stop();
  await gw?.close();
});

for (const [permission, calls] of Object.entries(CALLS)) {
  for (const [name, args] of calls) {
    test(`${name} ${JSON.stringify(args)} follows '${permission}', and the hub's agent never asks for it`, async () => {
      const refused = new RegExp(`'imac' may not .*turn on "${switchTitle(permission)}" for it on the hub`);
      const no = await ask(agents.paired, name, args);
      assert.ok(no.isError);
      assert.match(no.text, refused);
      const hub = await ask(agents.hub, name, args);
      assert.doesNotMatch(hub.text, refused);
      await give(permission, true);
      try { assert.equal((await ask(agents.paired, name, args)).text, hub.text, 'the same answer as the hub\'s agent'); } finally { await give(permission, false); }
      assert.match((await ask(agents.paired, name, args)).text, refused, 'off counts at the next call');
    });
  }
}

test('reading, a dry run and the PC\'s own machine need no switch', async () => {
  for (const [name, args] of FREE) { const r = await ask(agents.paired, name, args); assert.ok(!r.isError, `${name}: ${r.text}`); }
  await waitFor(() => gw.backends.get('imac')?.state === 'connected', 20000, 'its link again');
});

test('settings_list says which settings this PC\'s agents may change', async () => {
  const of = async (/** @type {Client} */ agent) => { const { settings } = JSON.parse((await ask(agent, 'settings_list', {})).text); return Object.fromEntries(settings.map((/** @type {*} */ s) => [s.id, [s.agentsMayChange, s.why_not]])); };
  const [hub, paired] = [await of(agents.hub), await of(agents.paired)];
  assert.deepEqual([hub['testCopies.idleCloseMinutes'], paired['testCopies.idleCloseMinutes']], [[true, undefined], [false, 'devices.canChangeSettings']]);
  assert.deepEqual(paired['app.notify.updating'], [true, undefined], 'its own machine\'s');
  assert.deepEqual(paired['testCopies.maxPerMachine'], [false, 'safetyRail'], 'its own, and closed to every agent');
});

test('no agent turns on a switch of its own PC, whatever its PC and a person gave it', async () => {
  const asked = JSON.parse((await ask(agents.paired, 'agent_access', { name: 'Fixer', powers: ['settings'], why: 'settings' })).text.match(/\{[\s\S]*\}/)?.[0] ?? '{}');
  const { agents: list } = await api('GET', '/agents');
  await api('POST', `/agents/${list[0].id}`, { powers: ['settings'] });
  agents.keyed = await agentAt(app.agentMcp.url, { [TOOLS_ACCESS_KEY_HEADER]: asked.key });
  // The power a person gave this agent counts by itself, without the switch of its PC.
  const own = await ask(agents.keyed, 'settings_update', { rule: 'testCopies.idleCloseMinutes', value: 7 });
  assert.ok(!own.isError, own.text);
  assert.ok((await ask(agents.paired, 'settings_update', { rule: 'testCopies.idleCloseMinutes', value: 8 })).isError, 'an agent there without the key');
  await give('devices.canChangeSettings', true);
  try {
    for (const permission of DEVICES_PERMISSIONS) {
      for (const agent of [agents.paired, agents.keyed, agents.hub]) assert.ok((await ask(agent, 'settings_update', { rule: permission, machine: 'imac', value: true })).isError, permission);
    }
  } finally { await give('devices.canChangeSettings', false); }
});

test('windows: the PC\'s own and those the gateway opened are its agents\' to save and close', () => {
  const rules = createRegistry();
  const s = createDeviceSwitches({
    rules, router: { backends: new Map([['win', {}], ['imac', {}]]), hub: () => 'win', clients: { deviceOf: (/** @type {string} */ id) => (id === 'there' ? 'imac' : null) } },
    activity: /** @type {*} */ ({ decide: (/** @type {*} */ d) => ({ ...d, forAgent: () => d.summary }) }), access: /** @type {*} */ ({ refusal: () => 'no' }), change: () => undefined, gatewayOpened: (id) => id === 'win:copy',
  });
  for (const name of ['close_studio', 'close_place', 'save_place']) {
    for (const id of ['imac:harbor', 'win:copy']) s.check(name, { target_studio_id: id }, { session: 'there' });
    for (const id of ['win:alpha', 'imac', undefined, 'imacs:x']) assert.throws(() => s.check(name, { target_studio_id: id }, { session: 'there' }), /Can control Studio windows/);
    s.check(name, { target_studio_id: 'win:alpha' }, { session: 'here' });
  }
});

test('a setting: none for the device\'s own, one switch for another\'s Mode, else all settings', () => {
  const other = (/** @type {string} */ m) => m === 'edge';
  const of = (/** @type {*} */ ref) => settingPermission(ref, 'imac', other);
  assert.equal(of({ rule: 'machines.mode', scope: 'machine', target: 'imac' }), null);
  assert.equal(of({ rule: 'machines.mode', scope: 'machine', target: 'edge' }), 'devices.canChangeOtherModes');
  for (const ref of [null, { rule: 'machines.mode', scope: 'machine', target: 'win' }, { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'edge' }, { rule: 'machines.mode', scope: 'global' }, { rule: 'devices.canApprove', scope: 'machine', target: 'imac' }]) {
    assert.equal(of(ref), 'devices.canChangeSettings', JSON.stringify(ref));
  }
});

test('each tool names a real switch', () => {
  for (const p of Object.values(DEVICES_TOOL_PERMISSIONS)) assert.ok(DEVICES_PERMISSIONS.includes(p), p);
});
