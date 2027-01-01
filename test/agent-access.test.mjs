// Agents a person gave more powers (src/core/agentAccess.js): asking, the key, allowing on the hub's dashboard only,
// what opens with each power and on which machine, protected settings, pause, removal, and what is written down.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createRepairHost, biggest, mayEnd } from '../src/machines/repairHost.js';
import { createAgentAccess } from '../src/core/agentAccess.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { TOOLS_ACCESS_KEY_HEADER, TOOLS_ACCESS_SECRET_NAME } from '../src/constants/tools.js';
import { appMachine, mockMachine, startGateway, textOf, tmpDir, waitFor } from './helpers.mjs';

const POWERED = ['machine_check', 'machine_fix', 'machine_command', 'machine_restart'];

/** What the hub's own PC is asked to do, and the answers it gives. */
function fakeLocal() {
  const asked = [];
  const answer = (method, out) => async (p) => { asked.push([method, p]); return typeof out === 'function' ? out(p) : out; };
  return { asked, close: async () => {}, methods: {
    'repair.look': answer('repair.look', { programs: [], disks: [], log: [] }),
    'repair.end': answer('repair.end', (p) => ({ ended: true, text: `${p.name} ${p.pid} ended` })),
    'repair.command': answer('repair.command', (p) => ({ exitCode: p.command === 'bad' ? 1 : 0, output: 'hi', cut: false })),
    'repair.restartApp': answer('repair.restartApp', { text: 'restarts' }),
    'repair.restartPc': answer('repair.restartPc', { text: 'restarts' }),
  } };
}

/** A gateway, and an agent's own connection to it with a key. */
async function world(t, { machines = [mockMachine('win'), mockMachine('agent')], deps = {} } = {}) {
  const local = fakeLocal();
  const g = await startGateway(machines, { mode: 'full', deps: { features: { agentAccess: { local, inUse: () => null, personAt: () => false, ...deps } } } });
  t.after(() => g.close());
  const connect = async (key) => {
    const client = new Client({ name: 'claude-code', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(g.gw.url), { requestInit: { headers: key ? { [TOOLS_ACCESS_KEY_HEADER]: key } : {} } }));
    t.after(() => client.close().catch(() => {}));
    return {
      names: async () => (await client.listTools()).tools.map((x) => x.name),
      call: async (name, args = {}) => { const r = await client.callTool({ name, arguments: { intent: 'DE froze', ...args } }); const text = textOf(r); return { error: Boolean(r.isError), text, data: r.isError ? null : JSON.parse(text) }; },
    };
  };
  const agents = async () => (await g.api('GET', '/agents')).body;
  /** An agent named Fixer that was given powers. */
  const given = async (powers, on = undefined) => {
    const key = (await (await connect()).call('agent_access', { name: 'Fixer', powers, why: 'keeps the machines running', ...(on ? { machines: on } : {}) })).data.key;
    const { id } = (await agents()).agents.find((a) => a.name === 'Fixer');
    assert.equal((await g.api('POST', `/agents/${id}`, { powers, ...(on ? { machines: on } : {}) })).status, 200);
    return { id, key, ...(await connect(key)) };
  };
  return { g, local, connect, agents, given };
}

test('an agent asks, gets its key, and the key opens nothing until the hub allows it', async (t) => {
  const { g, connect, agents } = await world(t);
  const plain = await connect();
  const names = await plain.names();
  assert.ok(names.includes('agent_access'));
  for (const n of POWERED) assert.ok(!names.includes(n), `${n} is not listed for an agent without its power`);
  assert.match((await plain.call('machine_check', { machine: 'agent' })).text, /needs the power 'Look'/);

  assert.match((await plain.call('agent_access', { name: 'Fixer', powers: ['fly'], why: 'x' })).text, /No power 'fly'/);
  assert.match((await plain.call('agent_access', { name: 'Fixer', powers: ['look'] })).text, /Say why/);
  const asked = await plain.call('agent_access', { name: 'Fixer', powers: ['look', 'commands'], why: 'keeps the machines running' });
  assert.match(asked.data.key, /^[0-9a-f]{64}$/);
  const mine = await connect(asked.data.key);
  assert.match((await mine.call('machine_check', { machine: 'agent' })).text, /does not have the power/);
  assert.deepEqual((await mine.call('agent_access')).data.powers, []);
  assert.match((await plain.call('agent_access', { name: 'fixer', powers: ['look'], why: 'me too' })).text, /already an agent named/);

  // Only the hub answers: no token, and a device that may change every setting, cannot.
  const { id } = (await agents()).agents[0];
  await g.api('POST', '/settings', { rule: 'devices.canChangeSettings', scope: 'machine', target: 'agent', value: true });
  const device = (await g.api('POST', '/devices/agent/tokens')).body.token;
  assert.equal((await g.api('POST', `/agents/${id}`, { powers: ['look'] }, { as: null })).status, 401);
  assert.equal((await g.api('POST', `/agents/${id}`, { powers: ['look'] }, { as: device })).status, 403);
  assert.equal((await g.api('DELETE', `/agents/${id}`, undefined, { as: device })).status, 403);
  assert.equal((await g.api('GET', '/agents', undefined, { as: device })).status, 200, 'it may look');

  // Allowed with less than it asked for: exactly that opens, at once.
  assert.equal((await g.api('POST', `/agents/${id}`, { powers: ['look'] })).status, 200);
  const now = await mine.names();
  assert.deepEqual(POWERED.filter((n) => now.includes(n)), ['machine_check']);
  assert.equal((await mine.call('machine_check', { machine: 'win' })).data.machine, 'win');
  assert.match((await mine.call('machine_command', { machine: 'win', command: 'ls' })).text, /does not have the power 'Commands'/);
  assert.doesNotMatch(JSON.stringify(await agents()), /hash|[0-9a-f]{64}/, 'neither the key nor its hash leaves');
});

test('declining a new agent removes it; declining more leaves what it had', async (t) => {
  const { g, connect, agents, given } = await world(t);
  const key = (await (await connect()).call('agent_access', { name: 'Stranger', powers: ['restart'], why: 'because' })).data.key;
  await g.api('POST', `/agents/${(await agents()).agents[0].id}/decline`, {});
  assert.deepEqual((await agents()).agents, []);
  assert.match((await (await connect(key)).call('agent_access')).data.note, /not known/);

  const fixer = await given(['look']);
  await fixer.call('agent_access', { powers: ['look', 'commands'], why: 'DE needs more than a look' });
  assert.deepEqual((await agents()).agents[0].ask.powers, ['look', 'commands']);
  await g.api('POST', `/agents/${fixer.id}/decline`, {});
  const [a] = (await agents()).agents;
  assert.deepEqual([a.powers, a.ask], [['look'], null]);
});

test('a command runs on the machine named, is written down with who and why, and a failed one says so', async (t) => {
  const { g, local, agents, given } = await world(t);
  const fixer = await given(['commands']);
  const ran = await fixer.call('machine_command', { machine: 'win', command: 'Get-Date' });
  assert.equal(ran.data.exitCode, 0);
  assert.deepEqual(local.asked.at(-1), ['repair.command', { command: 'Get-Date', seconds: 60, by: 'Fixer', why: 'DE froze' }]);
  await fixer.call('machine_command', { machine: 'win', command: 'bad' });
  const { done } = await agents();
  assert.deepEqual(done.map((d) => [d.agent, d.machine, d.what, d.why, d.ok]), [['Fixer', 'win', 'ran bad', 'DE froze', false], ['Fixer', 'win', 'ran Get-Date', 'DE froze', true]]);
  const log = () => { try { return fs.readFileSync(path.join(g.dataDir, 'logs', 'agent-access.jsonl'), 'utf8').trim().split('\n'); } catch { return []; } };
  await waitFor(() => log().length === 2, 5000, 'both on disk');
  const call = (await g.activity()).find((e) => e.type === 'call' && e.tool === 'machine_command');
  assert.equal(call.client, 'Fixer', 'History names the agent, not the program it runs in');
});

test('powers count only on the machines given, and never where a person switched it off', async (t) => {
  const { g, local, given } = await world(t);
  const fixer = await given(['look', 'settings'], ['win']);
  assert.match((await fixer.call('machine_check', { machine: 'agent' })).text, /only on: win/);
  assert.match((await fixer.call('settings_update', { rule: 'studio.launch.gapMs', value: 20000 })).text, /only on: win/, 'a setting for every machine needs every machine');
  assert.equal((await fixer.call('settings_update', { rule: 'testCopies.maxPerMachine', machine: 'win', value: 2 })).error, false);
  await g.api('POST', '/settings', { rule: 'machines.agentsMayFix', scope: 'machine', target: 'win', value: false });
  const before = local.asked.length;
  assert.match((await fixer.call('machine_check', { machine: 'win' })).text, /"Agents may fix it" is off/);
  assert.equal(local.asked.length, before, 'the machine was not asked');
});

test('Settings changes safety rails, but never uploads, permissions, the hub or its own switch', async (t) => {
  const { g, agents, connect, given } = await world(t);
  assert.match((await (await connect()).call('settings_update', { rule: 'machines.mode', machine: 'agent', value: 'off' })).text, /is a safety rail/);
  const fixer = await given(['settings']);
  const changed = await fixer.call('settings_update', { rule: 'machines.mode', machine: 'agent', value: 'off' });
  assert.equal(changed.error, false, changed.text);
  assert.equal(g.gw.rules.get('machines.mode', { machine: 'agent' }), 'off');
  assert.equal((await fixer.call('settings_revert', { change_id: changed.data.change.id })).error, false);
  assert.deepEqual((await agents()).done.map((d) => d.what), ['Mode: back to the value every machine has', 'Mode: "off"']);
  for (const [rule, args] of [['devices.canChangeSettings', { machine: 'agent', value: true }], ['machines.agentsMayFix', { machine: 'agent', value: false }], ['uploads.autoUpload.images', { value: true }], ['screening.enabled', { value: false }], ['machines.hub', { value: 'agent' }], ['network.port', { value: 5999 }], ['devices.port', { value: 5999 }], ['devices.allowLan', { value: false }], ['tools.disabled', { value: ['settings_revert'] }], ['playtests.placesAgentsCantPlaytest', { value: [] }]]) {
    assert.match((await fixer.call('settings_update', { rule, ...args })).text, /only the user/, rule);
  }
  const listed = Object.fromEntries((await fixer.call('settings_list')).data.settings.map((s) => [s.id, s.agentsMayChange]));
  assert.deepEqual([listed['machines.mode'], listed['devices.canApprove'], listed['uploads.locked']], [true, false, false]);
});

test('a pause and a removal count at the next call', async (t) => {
  const { g, given } = await world(t);
  const fixer = await given(['look']);
  await g.api('POST', `/agents/${fixer.id}`, { paused: true });
  assert.match((await fixer.call('machine_check', { machine: 'win' })).text, /is paused/);
  assert.ok(!(await fixer.names()).includes('machine_check'));
  await g.api('POST', `/agents/${fixer.id}`, { paused: false });
  assert.equal((await fixer.call('machine_check', { machine: 'win' })).error, false);
  await g.api('DELETE', `/agents/${fixer.id}`);
  assert.match((await fixer.call('machine_check', { machine: 'win' })).text, /not known/);
});

test('fixing leaves alone what is a person’s or in use, and the hub never restarts', async (t) => {
  let running = [];
  let inUse = null;
  const { local, given } = await world(t, { deps: {
    runningOn: () => running, inUse: () => inUse, personAt: () => inUse !== null,
    windows: async () => [{ id: 'win:mine', pid: 10, byGateway: false }, { id: 'win:copy', pid: 11, byGateway: true }],
  } });
  const fixer = await given(['fix', 'restart']);
  const end = (pid, name = 'RobloxStudioBeta') => fixer.call('machine_fix', { machine: 'win', action: 'end_process', pid, name });
  assert.match((await end(10)).text, /win:mine, a window a person opened/);
  assert.equal((await end(11)).data.ended, true);
  assert.equal((await end(12)).data.ended, true, 'a Studio the gateway cannot place, with nobody there');
  inUse = 'someone is using it';
  assert.match((await end(12)).text, /someone may be at that PC/);
  assert.equal((await end(13, 'StudioMCP')).data.ended, true, 'the gateway’s own helper may always end');
  assert.match((await fixer.call('machine_restart', { machine: 'agent' })).text, /someone is using it/);
  inUse = null;
  running = ['run_playtest copies: 1'];
  assert.match((await fixer.call('machine_restart', { machine: 'agent' })).text, /run_playtest copies/);
  assert.match((await fixer.call('machine_fix', { machine: 'agent', action: 'restart_app' })).text, /Not now/);
  running = [];
  assert.match((await fixer.call('machine_restart', { machine: 'win' })).text, /This is the hub/);
  assert.match((await fixer.call('machine_fix', { machine: 'win', action: 'restart_app' })).text, /This is the hub/);
  assert.ok(!local.asked.some(([m]) => m.startsWith('repair.restart')));
});

test('a paired machine does it in its own app, and one whose app is too old says so', async (t) => {
  const there = fakeLocal();
  const { local, given } = await world(t, { machines: [mockMachine('win'), appMachine('mac', {}, { repairHost: there }), appMachine('old')] });
  const fixer = await given(['commands', 'look']);
  assert.equal((await fixer.call('machine_command', { machine: 'mac', command: 'ls', timeout_seconds: 5 })).data.output, 'hi');
  assert.deepEqual(there.asked, [['repair.command', { command: 'ls', seconds: 5, by: 'Fixer', why: 'DE froze' }]]);
  assert.equal(local.asked.length, 0, 'never on the hub instead');
  assert.match((await fixer.call('machine_check', { machine: 'old' })).text, /too old for this/);
});

test('an unreadable list gives nobody a power and is never written over', async () => {
  const secrets = new MemorySecretStore();
  await secrets.set(TOOLS_ACCESS_SECRET_NAME, 'not json');
  const access = createAgentAccess({ secrets, activity: /** @type {*} */ ({ event() {} }), machines: () => ['a'], dataDir: null });
  assert.deepEqual(await access.callerOf({ [TOOLS_ACCESS_KEY_HEADER]: 'x' }), { unknown: true });
  await assert.rejects(access.ask(undefined, { name: 'A', powers: ['look'], why: 'x' }), /could not be read/);
  assert.equal(await secrets.get(TOOLS_ACCESS_SECRET_NAME), 'not json');
});

test('the list and the keys live through a restart', async () => {
  const secrets = new MemorySecretStore();
  const make = () => createAgentAccess({ secrets, activity: /** @type {*} */ ({ event() {} }), machines: () => ['a'], dataDir: null });
  const one = make();
  const { agent, key } = await one.ask(undefined, { name: 'A', powers: ['look'], why: 'x' });
  await one.update(agent.id, { powers: ['look'] });
  const two = make();
  const back = await two.callerOf({ [TOOLS_ACCESS_KEY_HEADER]: String(key) });
  assert.equal(two.refusal(back, 'look', 'a'), null);
});

// ------------------------------------------------------------ on the machine itself (really run here, harmless)

const WINDOWS = process.platform === 'win32';
/** The real thing, with nothing of this PC asked but what the test's own commands do. */
const host = (o = {}) => createRepairHost({ dataDir: tmpDir(), run: async () => { throw new Error('tests start nothing else'); }, ...o });

test('a command really runs: its output, its exit code, text that is not English, and no files left', async () => {
  const dataDir = tmpDir();
  const h = host({ dataDir });
  const out = await h.methods['repair.command']({ command: WINDOWS ? 'Write-Output "héllo ✓"\nexit 3' : 'echo "héllo ✓"\nexit 3', by: 'Fixer', why: 'test' });
  assert.equal(out.exitCode, 3);
  assert.equal(out.output.trim(), 'héllo ✓');
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'repair')), []);
  await assert.rejects(h.methods['repair.command']({ command: '  ' }), /no command/);
});

test('a command past its time is ended and says so', async () => {
  const out = await host().methods['repair.command']({ command: WINDOWS ? 'Write-Output started; Start-Sleep 120' : 'echo started; sleep 120', seconds: 10 });
  assert.match(out.stopped, /past 10 s/);
  assert.match(out.output, /started/);
  assert.ok(out.ms < 60_000);
});

test('only the gateway’s own kind of program is ended, and only while the number is still its', async () => {
  const ended = [];
  const ps = ['  10 2048 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio', '  11 1024 /usr/bin/Mail'];
  const h = host({ platform: 'darwin', end: async (pid) => { ended.push(pid); ps.splice(ps.findIndex((l) => l.includes(` ${pid} `)), 1); }, run: async () => ({ code: 0, stdout: ps.join('\n'), stderr: '' }) });
  await assert.rejects(h.methods['repair.end']({ pid: 11, name: 'Mail' }), /not one that may be ended/);
  await assert.rejects(h.methods['repair.end']({ pid: 10, name: 'StudioMCP' }), /is RobloxStudio now/);
  assert.deepEqual(await h.methods['repair.end']({ pid: 99, name: 'RobloxStudio' }), { ended: false, text: 'no process 99 runs here any more' });
  assert.equal((await h.methods['repair.end']({ pid: 10, name: 'RobloxStudio' })).ended, true);
  assert.deepEqual(ended, [10]);
  assert.equal(mayEnd('StudioMCP.exe'), true);
  assert.equal(mayEnd('explorer'), false);
});

test('the biggest programs are added up by name, the rest counted together', () => {
  const list = biggest([...Array.from({ length: 20 }, (_, i) => ({ pid: i, name: `p${i}`, mb: i })), { pid: 99, name: 'p19', mb: 100 }]);
  assert.deepEqual(list[0], { name: 'p19', count: 2, mb: 119 });
  assert.equal(list.at(-1).name, '5 others');
});
