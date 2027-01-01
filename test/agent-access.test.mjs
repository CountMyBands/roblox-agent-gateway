// Agents a person gave more powers (src/core/agentAccess.js): asking, the key, allowing on the hub's dashboard only,
// what opens with each power and on which machine, protected settings, pause, removal, and what is written down.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createRepairHost, mayEnd } from '../src/machines/repairHost.js';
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

/** @type {Awaited<ReturnType<typeof startGateway>>} */
let g;
/** What the hub's own PC and the paired machine 'mac' are asked to do. */
const local = fakeLocal();
const there = fakeLocal();
/** What the gateway knows of the machines: nothing runs, nobody is there, no window open. A test changes it for itself. */
const QUIET = { running: [], inUse: null, windows: [] };
let now = { ...QUIET };
before(async () => {
  g = await startGateway([mockMachine('win'), mockMachine('agent'), appMachine('mac', {}, { repairHost: there }), appMachine('old')], {
    mode: 'full',
    deps: { features: { agentAccess: { local, runningOn: () => now.running, inUse: () => now.inUse, personAt: () => now.inUse !== null, windows: async () => now.windows } } },
  });
});
after(async () => { await g?.close(); });

/** The one gateway with no agent known yet, and an agent's own connection to it with a key. */
async function world(t) {
  now = { ...QUIET };
  local.asked.length = 0;
  there.asked.length = 0;
  for (const a of (await g.api('GET', '/agents')).body.agents) await g.api('DELETE', `/agents/${a.id}`);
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
  return { connect, agents, given };
}

/** A machine's setting, for this one test. */
async function setFor(t, rule, target, value) {
  assert.equal((await g.api('POST', '/settings', { rule, scope: 'machine', target, value })).status, 200);
  t.after(() => g.api('POST', '/settings', { rule, scope: 'machine', target, reset: true }));
}

test('an agent asks, gets its key, and the key opens nothing until the hub allows it', async (t) => {
  const { connect, agents } = await world(t);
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
  await setFor(t, 'devices.canChangeSettings', 'agent', true);
  const device = (await g.api('POST', '/devices/agent/tokens')).body.token;
  assert.equal((await g.api('POST', `/agents/${id}`, { powers: ['look'] }, { as: null })).status, 401);
  assert.equal((await g.api('POST', `/agents/${id}`, { powers: ['look'] }, { as: device })).status, 403);
  assert.equal((await g.api('DELETE', `/agents/${id}`, undefined, { as: device })).status, 403);
  assert.equal((await g.api('GET', '/agents', undefined, { as: device })).status, 200, 'it may look');

  // Allowed with less than it asked for: exactly that opens, at once.
  assert.equal((await g.api('POST', `/agents/${id}`, { powers: ['look'] })).status, 200);
  const opened = await mine.names();
  assert.deepEqual(POWERED.filter((n) => opened.includes(n)), ['machine_check']);
  assert.equal((await mine.call('machine_check', { machine: 'win' })).data.machine, 'win');
  assert.match((await mine.call('machine_command', { machine: 'win', command: 'ls' })).text, /does not have the power 'Commands'/);
  assert.doesNotMatch(JSON.stringify(await agents()), /hash|[0-9a-f]{64}/, 'neither the key nor its hash leaves');
});

test('a command runs on the machine named, is written down with who and why, and a failed one says so', async (t) => {
  const { agents, given } = await world(t);
  const fixer = await given(['commands']);
  const log = () => { try { return fs.readFileSync(path.join(g.dataDir, 'logs', 'agent-access.jsonl'), 'utf8').trim().split('\n').length; } catch { return 0; } };
  const earlier = { done: (await agents()).done.length, log: log() };
  const ran = await fixer.call('machine_command', { machine: 'win', command: 'Get-Date' });
  assert.equal(ran.data.exitCode, 0);
  assert.deepEqual(local.asked.at(-1), ['repair.command', { command: 'Get-Date', seconds: 60, by: 'Fixer', why: 'DE froze' }]);
  await fixer.call('machine_command', { machine: 'win', command: 'bad' });
  const { done } = await agents();
  assert.deepEqual(done.slice(0, done.length - earlier.done).map((d) => [d.agent, d.machine, d.what, d.why, d.ok]), [['Fixer', 'win', 'ran bad', 'DE froze', false], ['Fixer', 'win', 'ran Get-Date', 'DE froze', true]]);
  await waitFor(() => log() === earlier.log + 2, undefined, 'both on disk');
  const call = (await g.activity()).find((e) => e.type === 'call' && e.tool === 'machine_command');
  assert.equal(call.client, 'Fixer', 'History names the agent, not the program it runs in');
});

test('powers count only on the machines given, and never where a person switched it off', async (t) => {
  const { given } = await world(t);
  const fixer = await given(['look', 'settings'], ['win']);
  assert.match((await fixer.call('machine_check', { machine: 'agent' })).text, /only on: win/);
  assert.match((await fixer.call('settings_update', { rule: 'studio.launch.gapMs', value: 20000 })).text, /only on: win/, 'a setting for every machine needs every machine');
  await setFor(t, 'testCopies.maxPerMachine', 'win', 1); // put back after the test
  assert.equal((await fixer.call('settings_update', { rule: 'testCopies.maxPerMachine', machine: 'win', value: 2 })).error, false);
  await setFor(t, 'machines.agentsMayFix', 'win', false);
  const before = local.asked.length;
  assert.match((await fixer.call('machine_check', { machine: 'win' })).text, /"Agents may fix it" is off/);
  assert.equal(local.asked.length, before, 'the machine was not asked');
});

test('Settings changes safety rails, but never uploads, permissions, the hub or its own switch', async (t) => {
  const { agents, connect, given } = await world(t);
  assert.match((await (await connect()).call('settings_update', { rule: 'machines.mode', machine: 'agent', value: 'off' })).text, /is a safety rail/);
  const fixer = await given(['settings']);
  const changed = await fixer.call('settings_update', { rule: 'machines.mode', machine: 'agent', value: 'off' });
  assert.equal(changed.error, false, changed.text);
  assert.equal(g.gw.rules.get('machines.mode', { machine: 'agent' }), 'off');
  assert.equal((await fixer.call('settings_revert', { change_id: changed.data.change.id })).error, false);
  assert.deepEqual((await agents()).done.slice(0, 2).map((d) => d.what), ['Mode: back to the value every machine has', 'Mode: "off"']);
  for (const [rule, args] of [['devices.canChangeSettings', { machine: 'agent', value: true }], ['machines.agentsMayFix', { machine: 'agent', value: false }], ['uploads.autoUpload.images', { value: true }], ['screening.enabled', { value: false }], ['machines.hub', { value: 'agent' }], ['network.port', { value: 5999 }], ['devices.port', { value: 5999 }], ['devices.allowLan', { value: false }], ['tools.disabled', { value: ['settings_revert'] }], ['playtests.placesAgentsCantPlaytest', { value: [] }]]) {
    assert.match((await fixer.call('settings_update', { rule, ...args })).text, /only the user/, rule);
  }
  const listed = Object.fromEntries((await fixer.call('settings_list')).data.settings.map((s) => [s.id, s.agentsMayChange]));
  assert.deepEqual([listed['machines.mode'], listed['devices.canApprove'], listed['uploads.locked']], [true, false, false]);
});

test('a pause and a removal count at the next call', async (t) => {
  const { given } = await world(t);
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
  const { given } = await world(t);
  now.windows = [{ id: 'win:mine', pid: 10, byGateway: false }, { id: 'win:copy', pid: 11, byGateway: true }];
  const fixer = await given(['fix', 'restart']);
  const end = (pid, name = 'RobloxStudioBeta') => fixer.call('machine_fix', { machine: 'win', action: 'end_process', pid, name });
  assert.match((await end(10)).text, /win:mine, a window a person opened/);
  assert.equal((await end(11)).data.ended, true);
  assert.equal((await end(12)).data.ended, true, 'a Studio the gateway cannot place, with nobody there');
  now.inUse = 'someone is using it';
  assert.match((await end(12)).text, /someone may be at that PC/);
  assert.equal((await end(13, 'StudioMCP')).data.ended, true, 'the gateway’s own helper may always end');
  assert.match((await fixer.call('machine_restart', { machine: 'agent' })).text, /someone is using it/);
  now.inUse = null;
  now.running = ['run_playtest copies: 1'];
  assert.match((await fixer.call('machine_restart', { machine: 'agent' })).text, /run_playtest copies/);
  assert.match((await fixer.call('machine_fix', { machine: 'agent', action: 'restart_app' })).text, /Not now/);
  now.running = [];
  assert.match((await fixer.call('machine_restart', { machine: 'win' })).text, /This is the hub/);
  assert.match((await fixer.call('machine_fix', { machine: 'win', action: 'restart_app' })).text, /This is the hub/);
  assert.ok(!local.asked.some(([m]) => m.startsWith('repair.restart')));
});

test('a paired machine does it in its own app, and one whose app is too old says so', async (t) => {
  const { given } = await world(t);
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
  // A busy PC may not have started the shell within a short limit: then once more, with a longer one.
  for (const seconds of [2, 10, 60]) {
    const out = await host().methods['repair.command']({ command: WINDOWS ? 'Write-Output started; Start-Sleep 600' : 'echo started; sleep 600', seconds });
    assert.match(out.stopped, new RegExp(`past ${seconds} s`));
    if (/started/.test(out.output)) return;
  }
  assert.fail('what it printed before it was ended is in the answer');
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
