// Add a machine (src/machines/registry.js, sshAdd.js, pairing.js and their
// /api routes): pairing a device by code, adding a machine over SSH, and
// unpairing. SSH runs only through a fake runner and new machines never
// connect (addMachines.start is a no-op), so nothing reaches a real machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startGateway, mockMachine, tmpDir } from './helpers.mjs';
import { createFakeRunner } from '../src/machines/hosts/fakeRun.js';
import { loadMachines } from '../src/core/gateway.js';
import { nameFrom, nameFromHost } from '../src/machines/registry.js';
import { sshFailureLine } from '../src/machines/sshAdd.js';
import { osFromReport } from '../src/machines/pairing.js';
import {
  DEVICES_PAIR_CODE_MAX_ATTEMPTS, DEVICES_PAIR_CODE_MAX_ATTEMPTS_TEXT, DEVICES_PAIR_CODE_SINGLE_USE_TEXT, DEVICES_PAIR_CODE_TTL_MS, DEVICES_PAIR_CODE_TTL_MS_TEXT,
} from '../src/constants/devices.js';
import { MACHINES_SSH_OPTIONS, MACHINES_SSH_REMOTE_MAC, MACHINES_SSH_REMOTE_WINDOWS } from '../src/constants/machines.js';

const CODE = '123456';
const MAC_ANSWER = 'Darwin\nGATEWAY_JSON:{"studio":true}\n';
const WINDOWS_ANSWERS = [{ code: 1, stderr: "'uname' is not recognized as an internal or external command" }, 'GATEWAY_JSON:{"os":"windows","studio":true}\r\n'];

/**
 * A gateway with a local hub, an SSH machine 'agent' (off, so it never
 * connects), a fake SSH runner and a clock the test moves.
 * @param {{answers?: *, mode?: 'observe'|'full', machinesFile?: string}} [o]
 */
async function gateway({ answers = [], mode = 'full', machinesFile } = {}) {
  const fake = createFakeRunner(answers);
  const clock = { t: Date.now() };
  const agent = { id: 'agent', label: "MacBook", enabled: false, transport: { kind: 'ssh', command: 'ssh-test', args: ['-T', '-i', 'C:/keys/id_test', '-o', 'IdentitiesOnly=yes', 'me@mac.example', MACHINES_SSH_REMOTE_MAC], env: {} } };
  const machines = [mockMachine('win'), agent];
  if (machinesFile) fs.writeFileSync(machinesFile, JSON.stringify({ machines }, null, 2));
  const g = await startGateway(machines, {
    mode,
    deps: { addMachines: { run: fake.run, start: () => {}, randomCode: () => CODE, now: () => clock.t } },
    ...(machinesFile ? { machinesFile } : {}),
  });
  return { ...g, fake, clock };
}

const decisions = async (g, constant) => (await g.activity()).filter((e) => e.kind === 'decision' && e.constant === constant);

// ------------------------------------------------------------------ helpers

test('machine names come from typed labels and host names', () => {
  assert.equal(nameFrom("MacBook Pro"), 'alexs-macbook-pro');
  assert.equal(nameFrom('  --Igloo_PC!! '), 'igloo-pc');
  assert.equal(nameFrom('!!!'), '');
  assert.equal(nameFromHost('macbook.tailnet.ts.net'), 'macbook');
  assert.equal(nameFromHost('100.101.7.9'), '100-101-7-9');
  assert.equal(nameFrom('x'.repeat(80)).length, 32);
  assert.equal(osFromReport('darwin'), 'mac');
  assert.equal(osFromReport('Win32'), 'windows');
  assert.equal(osFromReport('linux'), null);
});

test('ssh failures become one plain line that says what to fix', () => {
  const v = { user: 'alex', host: 'mac.example' };
  assert.match(sshFailureLine('ssh: connect to host mac.example port 22: Connection timed out', v).line, /^Can't reach mac\.example\./);
  assert.match(sshFailureLine('me@mac.example: Permission denied (publickey).', v).line, /refused this PC's key/);
  assert.match(sshFailureLine('Host key verification failed.', v).line, /^Run ssh me@mac\.example here once/);
  assert.match(sshFailureLine('ssh: Could not resolve hostname mac.example: No such host is known.', v).line, /^Can't find mac\.example/);
  assert.match(sshFailureLine('ssh: connect to host mac.example port 22: Connection refused', v).line, /^SSH is off on mac\.example/);
  assert.match(sshFailureLine('ENOENT spawn ssh ENOENT', v).line, /no ssh program/);
  assert.equal(sshFailureLine('something odd', v).pattern, null);
  for (const p of [sshFailureLine('Connection timed out', v), sshFailureLine('odd', v)]) assert.ok(!p.line.includes('\n') && p.line.length <= 64, 'one short line');
});

// ------------------------------------------------------------------ pairing by code

test('a code pairs a device once: the token works, the machine appears, a second use is refused', async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'machines.json');
  const g = await gateway({ machinesFile: file });
  try {
    assert.equal((await g.api('GET', '/devices/pairing')).body.state, 'none');
    const issued = await g.api('POST', '/devices/pairing');
    assert.equal(issued.status, 201);
    assert.equal(issued.body.code, CODE);
    const status = await g.api('GET', '/devices/pairing');
    assert.equal(status.body.state, 'waiting');
    assert.ok(!JSON.stringify(status.body).includes(CODE), 'the code is shown once, never again');

    const paired = await g.api('POST', '/pair', { code: '123 456', hostname: 'Igloos-PC.local', os: 'win32' }, { as: null });
    assert.equal(paired.status, 201);
    assert.equal(paired.body.machine, 'igloos-pc');
    assert.equal(paired.body.label, 'Igloos-PC.local');
    assert.equal(paired.body.os, 'windows');
    assert.ok(paired.body.token, 'a device token comes back');

    // The token signs the device in, as that machine.
    const map = await g.api('GET', '/devices-map', undefined, { as: paired.body.token });
    assert.equal(map.status, 200);
    const m = map.body.machines.find((x) => x.id === 'igloos-pc');
    assert.ok(m, 'the new machine is on the map');
    assert.equal(m.reach.kind, 'device');
    assert.equal(m.label, 'Igloos-PC.local');
    assert.ok((await g.api('GET', '/settings')).body.machines.includes('igloos-pc'), 'and in Settings');
    assert.equal(g.gw.backends.get('igloos-pc').remote, true);

    const after = await g.api('GET', '/devices/pairing');
    assert.equal(after.body.state, 'paired');
    assert.deepEqual(after.body.machine, { id: 'igloos-pc', label: 'Igloos-PC.local', os: 'windows' });

    const again = await g.api('POST', '/pair', { code: CODE, hostname: 'Other', os: 'mac' }, { as: null });
    assert.equal(again.status, 403);
    assert.equal(again.body.error, DEVICES_PAIR_CODE_SINGLE_USE_TEXT);
    assert.equal(again.body.reason, 'devices.DEVICES_PAIR_CODE_SINGLE_USE');

    const approved = (await decisions(g, 'devices.DEVICES_PAIR_CODE_SINGLE_USE')).filter((d) => d.action === 'approve');
    assert.equal(approved.length, 1);
    assert.equal(approved[0].machine, 'igloos-pc');
    const everything = JSON.stringify(await g.activity());
    assert.ok(!everything.includes(CODE) && !everything.includes(paired.body.token), 'neither the code nor the token is in Activity');

    // It is written to the machines file, and reads back as a device-linked Windows machine.
    const back = loadMachines(file).find((x) => x.id === 'igloos-pc');
    assert.equal(back.transport.kind, 'device');
    assert.equal(back.os, 'windows');
  } finally { await g.close(); }
});

test('the same host name pairs as a second machine with a free name', async () => {
  const g = await gateway();
  try {
    await g.api('POST', '/devices/pairing');
    assert.equal((await g.api('POST', '/pair', { code: CODE, hostname: 'agent', os: 'darwin' }, { as: null })).body.machine, 'agent-2');
  } finally { await g.close(); }
});

test('an expired code is refused', async () => {
  const g = await gateway();
  try {
    await g.api('POST', '/devices/pairing');
    g.clock.t += DEVICES_PAIR_CODE_TTL_MS + 1;
    assert.equal((await g.api('GET', '/devices/pairing')).body.state, 'expired');
    const r = await g.api('POST', '/pair', { code: CODE, hostname: 'Late', os: 'mac' }, { as: null });
    assert.equal(r.status, 403);
    assert.equal(r.body.error, DEVICES_PAIR_CODE_TTL_MS_TEXT);
    assert.equal(r.body.reason, 'devices.DEVICES_PAIR_CODE_TTL_MS');
    assert.ok(!g.gw.backends.has('late'));
  } finally { await g.close(); }
});

test('too many wrong codes void the code, even for the right one after', async () => {
  const g = await gateway();
  try {
    await g.api('POST', '/devices/pairing');
    for (let i = 1; i < DEVICES_PAIR_CODE_MAX_ATTEMPTS; i++) {
      const r = await g.api('POST', '/pair', { code: '000000', hostname: 'Guess', os: 'mac' }, { as: null });
      assert.equal(r.status, 403, `wrong code ${i}`);
    }
    const last = await g.api('POST', '/pair', { code: '999999', hostname: 'Guess', os: 'mac' }, { as: null });
    assert.equal(last.status, 429);
    assert.equal(last.body.error, DEVICES_PAIR_CODE_MAX_ATTEMPTS_TEXT);
    const right = await g.api('POST', '/pair', { code: CODE, hostname: 'Guess', os: 'mac' }, { as: null });
    assert.equal(right.status, 429, 'the right code no longer works');
    assert.equal((await g.api('GET', '/devices/pairing')).body.state, 'locked');
    assert.equal((await decisions(g, 'devices.DEVICES_PAIR_CODE_MAX_ATTEMPTS')).length, 2);
    // A new code works again.
    await g.api('POST', '/devices/pairing');
    assert.equal((await g.api('POST', '/pair', { code: CODE, hostname: 'Guess', os: 'mac' }, { as: null })).status, 201);
  } finally { await g.close(); }
});

test('a bad report costs no attempt; only the hub makes codes', async () => {
  const g = await gateway();
  try {
    await g.api('POST', '/devices/pairing');
    const linux = await g.api('POST', '/pair', { code: CODE, hostname: 'box', os: 'linux' }, { as: null });
    assert.equal(linux.status, 400);
    assert.equal(linux.body.reason, 'machines.MACHINES_ADD_OS');
    assert.equal((await g.api('POST', '/pair', { code: CODE, os: 'mac' }, { as: null })).status, 400, 'no host name');
    assert.equal((await g.api('GET', '/devices/pairing')).body.state, 'waiting', 'the code is still there');

    assert.equal((await g.api('POST', '/devices/pairing', {}, { as: null })).status, 401);
    const device = (await g.api('POST', '/devices/agent/tokens')).body.token;
    assert.equal((await g.api('POST', '/devices/pairing', {}, { as: device })).status, 403, 'a paired device cannot make codes');
    assert.equal((await g.api('POST', '/pair', { code: CODE, hostname: 'Mac-Mini', os: 'mac' }, { as: null })).status, 201);
  } finally { await g.close(); }
});

test('unpairing revokes the token and the device starts view-only when paired again', async () => {
  const g = await gateway();
  try {
    await g.api('POST', '/devices/pairing');
    const { machine, token } = (await g.api('POST', '/pair', { code: CODE, hostname: 'Studio-PC', os: 'windows' }, { as: null })).body;
    await g.api('POST', '/settings', { rule: 'devices.canApprove', scope: 'machine', target: machine, value: true });
    assert.equal((await g.api('GET', '/uploads', undefined, { as: token })).body.you.canApprove, true);

    const r = await g.api('DELETE', `/devices/${machine}/tokens`);
    assert.equal(r.body.revoked, 1);
    assert.equal((await g.api('GET', '/devices-map', undefined, { as: token })).status, 401, 'the token no longer works');
    const d = await decisions(g, 'devices.DEVICES_UNPAIR_REVOKES_ALL_TOKENS');
    assert.equal(d.length, 1);
    assert.equal(d[0].machine, machine);
    assert.equal(g.gw.rules.get('devices.canApprove', { machine }), false, 'approvals back off');
    assert.ok(g.gw.backends.has(machine), 'the machine stays listed');
  } finally { await g.close(); }
});

// ------------------------------------------------------------------ SSH

test('SSH: a Mac is tested with the hub\'s own key setup and added', async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'machines.json');
  const g = await gateway({ answers: [MAC_ANSWER], machinesFile: file });
  try {
    const r = await g.api('POST', '/machines/ssh', { address: 'igloo@macmini.tail1.ts.net', name: "a second user's Mac" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.machine, { id: 'igloos-mac', label: "a second user's Mac", os: 'mac', reach: 'ssh' });

    assert.equal(g.fake.calls.length, 1);
    const call = g.fake.calls[0];
    assert.equal(call.command, 'ssh-test', 'the newest SSH machine\'s ssh program');
    assert.deepEqual(call.args.slice(0, MACHINES_SSH_OPTIONS.length), [...MACHINES_SSH_OPTIONS]);
    assert.ok(call.args.includes('C:/keys/id_test') && call.args.includes('IdentitiesOnly=yes'), 'its key options');
    assert.equal(call.args.at(-2), 'igloo@macmini.tail1.ts.net');
    assert.match(call.args.at(-1), /uname -s/);

    const b = g.gw.backends.get('igloos-mac');
    assert.ok(b && b.remote);
    assert.equal(b.machine.transport.kind, 'ssh');
    assert.equal(b.machine.transport.args.at(-1), MACHINES_SSH_REMOTE_MAC);
    assert.ok((await g.api('GET', '/settings')).body.machines.includes('igloos-mac'));
    assert.equal((await g.api('GET', '/devices-map')).body.machines.find((m) => m.id === 'igloos-mac').reach.kind, 'ssh');
    assert.equal(loadMachines(file).find((m) => m.id === 'igloos-mac').transport.args.at(-1), MACHINES_SSH_REMOTE_MAC);
  } finally { await g.close(); }
});

test('SSH: a Windows PC is told apart through PowerShell and added', async () => {
  const g = await gateway({ answers: [...WINDOWS_ANSWERS] });
  try {
    const r = await g.api('POST', '/machines/ssh', { host: 'gaming-pc', user: 'igloo' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.machine, { id: 'gaming-pc', label: 'gaming-pc', os: 'windows', reach: 'ssh' });
    assert.equal(g.fake.calls.length, 2);
    assert.match(g.fake.calls[1].script, /Test-Path/, 'the PowerShell check looks for mcp.bat');
    assert.equal(g.gw.backends.get('gaming-pc').machine.transport.args.at(-1), MACHINES_SSH_REMOTE_WINDOWS);
  } finally { await g.close(); }
});

test('SSH: an unreachable host says what to fix in one line and adds nothing', async () => {
  const g = await gateway({ answers: [{ code: 255, stderr: 'ssh: connect to host far.example port 22: Connection timed out\r\n' }] });
  try {
    const r = await g.api('POST', '/machines/ssh', { address: 'me@far.example' });
    assert.equal(r.status, 400);
    assert.equal(r.body.step, 'reach');
    assert.match(r.body.error, /^Can't reach far\.example\./);
    assert.ok(!r.body.error.includes('\n'));
    assert.ok(!g.gw.backends.has('far'));
    const d = await decisions(g, 'machines.MACHINES_SSH_FAILURES');
    assert.equal(d.length, 1);
    assert.equal(d[0].action, 'refuse');
  } finally { await g.close(); }
});

test('SSH: a machine without Studio, or not a Mac or Windows PC, is not added', async () => {
  const g = await gateway({ answers: ['Darwin\nGATEWAY_JSON:{"studio":false}\n', 'Linux\n'] });
  try {
    const none = await g.api('POST', '/machines/ssh', { address: 'me@nostudio' });
    assert.equal(none.body.step, 'studio');
    assert.match(none.body.error, /^Studio isn't on nostudio/);
    const linux = await g.api('POST', '/machines/ssh', { address: 'me@linuxbox' });
    assert.equal(linux.body.step, 'os');
    assert.equal(linux.body.reason, 'machines.MACHINES_ADD_OS');
    assert.ok(!g.gw.backends.has('nostudio') && !g.gw.backends.has('linuxbox'));
  } finally { await g.close(); }
});

test('SSH: observe mode refuses the test with 409 and runs nothing; the dry check still answers', async () => {
  const g = await gateway({ mode: 'observe', answers: [MAC_ANSWER] });
  try {
    const r = await g.api('POST', '/machines/ssh', { address: 'me@mac.local' });
    assert.equal(r.status, 409);
    assert.equal(g.fake.calls.length, 0, 'nothing ran');
    const c = await g.api('POST', '/machines/ssh/check', { address: 'me@mac.local', name: 'Studio Mac' });
    assert.equal(c.status, 200);
    assert.equal(c.body.id, 'studio-mac');
    assert.equal(c.body.address, 'me@mac.local');
  } finally { await g.close(); }
});

test('SSH: a taken name, an address already added and unsafe input are refused before anything runs', async () => {
  const g = await gateway({ answers: [MAC_ANSWER] });
  try {
    const taken = await g.api('POST', '/machines/ssh', { address: 'me@other.example', name: 'Agent' });
    assert.equal(taken.status, 409);
    assert.equal(taken.body.field, 'name');
    assert.equal(taken.body.reason, 'machines.MACHINES_ADD_UNIQUE_NAMES');
    const same = await g.api('POST', '/machines/ssh/check', { address: 'ALEX@mac.example', name: 'Second' });
    assert.equal(same.status, 409);
    assert.equal(same.body.reason, 'machines.MACHINES_ADD_ONE_PER_ADDRESS');
    for (const address of ['me@-oProxyCommand=calc', '-x@host', 'me@host name', 'host-only']) {
      const bad = await g.api('POST', '/machines/ssh/check', { address });
      assert.equal(bad.status, 400, address);
      assert.equal(bad.body.field, 'address', address);
    }
    assert.equal(g.fake.calls.length, 0);
    assert.equal((await g.api('POST', '/machines/ssh', { address: 'me@x.example' }, { as: (await g.api('POST', '/devices/agent/tokens')).body.token })).status, 403, 'devices cannot add machines');
  } finally { await g.close(); }
});

// ------------------------------------------------------------------ the device link and the window

test('a machine paired by code never starts a process: it waits for its app on the device link', async () => {
  const { Backend } = await import('../src/machines/backend.js');
  const { Activity } = await import('../src/core/activity.js');
  const { createRegistry } = await import('../src/rules/catalog/index.js');
  const rules = createRegistry();
  const b = new Backend({ id: 'paired', os: 'mac', transport: { kind: 'device', command: '', args: [], env: {} } }, { rules, activity: new Activity(rules) });
  try {
    assert.equal(b.remote, true);
    assert.equal(await b.connect(), false);
    assert.match(b.lastError, /reached through its gateway app, which is not connected to the hub/);
    assert.equal(b.pid, null);
  } finally { await b.stop({ disabled: true }); }
});

test('the window\'s helpers: minutes left and the SSH check marks', async () => {
  globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '' });
  globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
  globalThis.history = /** @type {*} */ ({ replaceState: () => {} });
  const A = await import('../dashboard/views/addMachine.js');
  const now = Date.parse('2026-12-04T10:00:00Z');
  assert.equal(A.minutesLeft('2026-12-04T10:09:30Z', now), '10 min left');
  assert.equal(A.minutesLeft('2026-12-04T10:00:05Z', now), '1 min left');
  assert.deepEqual(A.sshMarks({}), { reach: 'wait', os: 'wait', studio: 'wait' });
  assert.deepEqual(A.sshMarks({ step: 'reach' }), { reach: 'bad', os: 'wait', studio: 'wait' });
  assert.deepEqual(A.sshMarks({ step: 'studio' }), { reach: 'ok', os: 'ok', studio: 'bad' });
  assert.deepEqual(A.sshMarks({ added: { id: 'x' } }), { reach: 'ok', os: 'ok', studio: 'ok' });
});
