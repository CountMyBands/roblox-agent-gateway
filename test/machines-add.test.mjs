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
import { firstContactOptions, hostKeyOf, sshFailureLine } from '../src/machines/sshAdd.js';
import { osFromReport } from '../src/machines/pairing.js';
import {
  DEVICES_PAIR_CODE_MAX_ATTEMPTS, DEVICES_PAIR_CODE_MAX_ATTEMPTS_TEXT, DEVICES_PAIR_CODE_SINGLE_USE_TEXT, DEVICES_PAIR_CODE_TTL_MS, DEVICES_PAIR_CODE_TTL_MS_TEXT,
  DEVICES_PAIR_ATTACH_OS_TEXT, DEVICES_PAIR_ATTACH_TO_SSH_TEXT,
} from '../src/constants/devices.js';
import {
  MACHINES_ADD_WITHOUT_STUDIO_TEXT, MACHINES_SSH_HOST_KEY_CHANGED_TEXT, MACHINES_SSH_OPTIONS, MACHINES_SSH_REMOTE_MAC, MACHINES_SSH_REMOTE_WINDOWS, MACHINES_SSH_TRUST_ON_FIRST_USE,
} from '../src/constants/machines.js';
import { fill } from '../src/core/text.js';

const CODE = '123456';
const MAC_ANSWER = 'Darwin\nGATEWAY_JSON:{"studio":true}\n';
const FINGERPRINT = 'SHA256:Zx3f9Qm2aB7cD1eF4gH5iJ6kL8mN0pQrStUvWxYz12A';
/** What ssh -v prints on a first contact with accept-new (Windows OpenSSH and macOS print the same lines). */
const FIRST_CONTACT = [
  'OpenSSH_for_Windows_9.5p1, LibreSSL 3.8.2',
  'debug1: Connecting to macmini.tail1.ts.net [100.64.0.7] port 22.',
  'debug1: Connection established.',
  `debug1: Server host key: ssh-ed25519 ${FINGERPRINT}`,
  "Warning: Permanently added 'macmini.tail1.ts.net' (ED25519) to the list of known hosts.",
  'debug1: Authentication succeeded (publickey).',
  'debug1: channel 0: free: client-session, nchannels 1',
].join('\r\n');
/** A known host whose key is no longer the one in known_hosts. */
const CHANGED_KEY = [
  'debug1: Server host key: ssh-ed25519 SHA256:NewNewNewNewNewNewNewNewNewNewNewNewNewNewNew',
  '@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@',
  '@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @',
  '@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@',
  'IT IS POSSIBLE THAT SOMEONE IS DOING SOMETHING NASTY!',
  'Host key verification failed.',
].join('\r\n');
/** The strict host-key option, and the first-contact one. @param {string[]} args */
const hostKeyMode = (args) => args.filter((a) => /^StrictHostKeyChecking=/.test(a));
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
  assert.equal(nameFrom("MacBook Pro"), 'alexs_mac_book_pro');
  assert.equal(nameFrom('  --Igloo_PC!! '), 'igloo_pc');
  assert.equal(nameFrom('!!!'), '');
  assert.equal(nameFromHost('macbook.tailnet.ts.net'), 'macbook');
  assert.equal(nameFromHost('100.101.7.9'), '100_101_7_9');
  assert.equal(nameFrom('x'.repeat(80)).length, 32);
  assert.equal(osFromReport('darwin'), 'mac');
  assert.equal(osFromReport('Win32'), 'windows');
  assert.equal(osFromReport('linux'), null);
});

test('ssh failures become one plain line that says what to fix', () => {
  const v = { user: 'alex', host: 'mac.example' };
  assert.match(sshFailureLine('ssh: connect to host mac.example port 22: Connection timed out', v).line, /^Can't reach mac\.example\./);
  assert.match(sshFailureLine('me@mac.example: Permission denied (publickey).', v).line, /refused this PC's key/);
  assert.equal(sshFailureLine('Host key verification failed.', v).line, fill(MACHINES_SSH_HOST_KEY_CHANGED_TEXT, v));
  assert.equal(sshFailureLine(CHANGED_KEY, v).constant, 'machines.MACHINES_SSH_HOST_KEY_CHANGED');
  assert.equal(sshFailureLine('debug1: Connection closed by peer\nssh: connect to host x port 22: Connection refused', v).line, 'SSH is off on mac.example. Turn on Remote Login or OpenSSH Server.', '-v debug lines never match');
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
    assert.equal(paired.body.machine, 'igloos_pc');
    assert.equal(paired.body.label, 'Igloos-PC.local');
    assert.equal(paired.body.os, 'windows');
    assert.ok(paired.body.token, 'a device token comes back');

    // The token signs the device in, as that machine.
    const map = await g.api('GET', '/devices-map', undefined, { as: paired.body.token });
    assert.equal(map.status, 200);
    const m = map.body.machines.find((x) => x.id === 'igloos_pc');
    assert.ok(m, 'the new machine is on the map');
    assert.equal(m.reach.kind, 'device');
    assert.equal(m.label, 'Igloos-PC.local');
    assert.ok((await g.api('GET', '/settings')).body.machines.includes('igloos_pc'), 'and in Settings');
    assert.equal(g.gw.backends.get('igloos_pc').remote, true);

    const after = await g.api('GET', '/devices/pairing');
    assert.equal(after.body.state, 'paired');
    assert.deepEqual(after.body.machine, { id: 'igloos_pc', label: 'Igloos-PC.local', os: 'windows' });

    const again = await g.api('POST', '/pair', { code: CODE, hostname: 'Other', os: 'mac' }, { as: null });
    assert.equal(again.status, 403);
    assert.equal(again.body.error, DEVICES_PAIR_CODE_SINGLE_USE_TEXT);
    assert.equal(again.body.reason, 'devices.DEVICES_PAIR_CODE_SINGLE_USE');

    const approved = (await decisions(g, 'devices.DEVICES_PAIR_CODE_SINGLE_USE')).filter((d) => d.action === 'approve');
    assert.equal(approved.length, 1);
    assert.equal(approved[0].machine, 'igloos_pc');
    const everything = JSON.stringify(await g.activity());
    assert.ok(!everything.includes(CODE) && !everything.includes(paired.body.token), 'neither the code nor the token is in Activity');

    // It is written to the machines file, and reads back as a device-linked Windows machine.
    const back = loadMachines(file).find((x) => x.id === 'igloos_pc');
    assert.equal(back.transport.kind, 'device');
    assert.equal(back.os, 'windows');
  } finally { await g.close(); }
});

test('DEVICES_PAIR_ATTACH_TO_SSH: a code made for an SSH machine joins its app to that machine, under its name and settings, and adds nothing', async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'machines.json');
  const g = await gateway({ machinesFile: file });
  try {
    const before = fs.readFileSync(file, 'utf8');
    const issued = await g.api('POST', '/devices/pairing', { attach: 'agent' });
    assert.equal(issued.status, 201, JSON.stringify(issued.body));
    assert.equal(issued.body.attach, 'agent');
    assert.equal((await g.api('GET', '/devices/pairing')).body.attach, 'agent', 'the window can show who the code is for');

    const paired = await g.api('POST', '/pair', { code: CODE, hostname: 'Studio-Mac.local', os: 'darwin' }, { as: null });
    assert.equal(paired.status, 201, JSON.stringify(paired.body));
    assert.equal(paired.body.machine, 'agent', 'the SSH machine, not a new one named after the host');
    assert.equal(paired.body.os, 'mac');
    assert.ok(paired.body.token);

    assert.equal(fs.readFileSync(file, 'utf8'), before, 'nothing added to the machines file');
    assert.equal([...g.gw.backends.keys()].filter((id) => /studio_mac/.test(id)).length, 0, 'and no second machine for the same PC');
    assert.equal(g.gw.backends.get('agent').machine.transport.kind, 'ssh', 'Studio stays on SSH');
    const map = await g.api('GET', '/devices-map', undefined, { as: paired.body.token });
    assert.equal(map.status, 200, 'the token signs the app in as that machine');

    const after = (await g.api('GET', '/devices/pairing')).body;
    assert.equal(after.state, 'paired');
    assert.equal(after.machine.id, 'agent');
    const approved = (await decisions(g, 'devices.DEVICES_PAIR_ATTACH_TO_SSH')).filter((d) => d.action === 'approve');
    assert.equal(approved.length, 1);
    assert.equal(approved[0].machine, 'agent');
    assert.ok(!JSON.stringify(await g.activity()).includes(paired.body.token), 'the token is never in Activity');
  } finally { await g.close(); }
});

test('DEVICES_PAIR_ATTACH_TO_SSH: no code for a machine not reached over SSH; the wrong kind of PC is refused and the code is used up', async () => {
  const g = await gateway();
  try {
    for (const id of ['win', 'nobody']) {
      const r = await g.api('POST', '/devices/pairing', { attach: id });
      assert.equal(r.status, 409, id);
      assert.equal(r.body.error, fill(DEVICES_PAIR_ATTACH_TO_SSH_TEXT, { machine: id }));
      assert.equal(r.body.reason, 'devices.DEVICES_PAIR_ATTACH_TO_SSH');
    }
    assert.equal((await g.api('GET', '/devices/pairing')).body.state, 'none', 'a refused ask leaves no code waiting');

    await g.api('POST', '/devices/pairing', { attach: 'agent' });
    const wrong = await g.api('POST', '/pair', { code: CODE, hostname: 'Desk-PC', os: 'win32' }, { as: null });
    assert.equal(wrong.status, 409);
    assert.equal(wrong.body.error, fill(DEVICES_PAIR_ATTACH_OS_TEXT, { machine: 'agent', expected: 'Mac', actual: 'Windows PC' }));
    assert.equal((await g.api('POST', '/pair', { code: CODE, hostname: 'Studio-Mac', os: 'darwin' }, { as: null })).status, 403, 'the code is used up');
    assert.ok(![...g.gw.backends.keys()].includes('desk_pc'), 'nothing added');

    // A plain code still adds a new machine, as before.
    await g.api('POST', '/devices/pairing', {});
    assert.equal((await g.api('POST', '/pair', { code: CODE, hostname: 'Desk-PC', os: 'win32' }, { as: null })).body.machine, 'desk_pc');
  } finally { await g.close(); }
});

test('the same host name pairs as a second machine with a free name', async () => {
  const g = await gateway();
  try {
    await g.api('POST', '/devices/pairing');
    assert.equal((await g.api('POST', '/pair', { code: CODE, hostname: 'agent', os: 'darwin' }, { as: null })).body.machine, 'agent_2');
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
    assert.deepEqual(r.body.machine, { id: 'igloos_mac', label: "a second user's Mac", os: 'mac', reach: 'ssh' });

    assert.equal(g.fake.calls.length, 1);
    const call = g.fake.calls[0];
    assert.equal(call.command, 'ssh-test', 'the newest SSH machine\'s ssh program');
    assert.deepEqual(call.args.slice(0, firstContactOptions().length), firstContactOptions());
    assert.ok(call.args.includes('C:/keys/id_test') && call.args.includes('IdentitiesOnly=yes'), 'its key options');
    assert.equal(call.args.at(-2), 'igloo@macmini.tail1.ts.net');
    assert.match(call.args.at(-1), /uname -s/);

    const b = g.gw.backends.get('igloos_mac');
    assert.ok(b && b.remote);
    assert.equal(b.machine.transport.kind, 'ssh');
    assert.equal(b.machine.transport.args.at(-1), MACHINES_SSH_REMOTE_MAC);
    assert.ok((await g.api('GET', '/settings')).body.machines.includes('igloos_mac'));
    const reach = (await g.api('GET', '/devices-map')).body.machines.find((m) => m.id === 'igloos_mac').reach;
    assert.equal(reach.kind, 'ssh');
    assert.equal(reach.port, 22, "the map's line label: ssh's default port");
    assert.equal(loadMachines(file).find((m) => m.id === 'igloos_mac').transport.args.at(-1), MACHINES_SSH_REMOTE_MAC);
  } finally { await g.close(); }
});

test('SSH: a Windows PC is told apart through PowerShell and added', async () => {
  const g = await gateway({ answers: [...WINDOWS_ANSWERS] });
  try {
    const r = await g.api('POST', '/machines/ssh', { host: 'gaming-pc', user: 'igloo' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.machine, { id: 'gaming_pc', label: 'gaming-pc', os: 'windows', reach: 'ssh' });
    assert.equal(g.fake.calls.length, 2);
    assert.match(g.fake.calls[1].script, /Test-Path/, 'the PowerShell check looks for mcp.bat');
    assert.equal(g.gw.backends.get('gaming_pc').machine.transport.args.at(-1), MACHINES_SSH_REMOTE_WINDOWS);
  } finally { await g.close(); }
});

test("SSH: a Windows PC whose OpenSSH default shell is PowerShell is added with a Studio command that runs under either shell (2026-12-07)", async () => {
  // Windows PowerShell 5.1 answers the sh check with a parse error, not cmd's "not recognized".
  const g = await gateway({ answers: [{ code: 1, stderr: "At line:1 char:11\r\n+ uname -s; if test -x '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP'; then\r\nMissing '(' after 'if' in if statement.\r\n" }, 'GATEWAY_JSON:{"os":"windows","studio":true}\r\n'] });
  try {
    const r = await g.api('POST', '/machines/ssh', { address: 'me@desk-pc.example', name: 'desk' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.machine, { id: 'desk', label: 'desk', os: 'windows', reach: 'ssh' });
    const command = g.gw.backends.get('desk').machine.transport.args.at(-1);
    assert.equal(command, MACHINES_SSH_REMOTE_WINDOWS);
    // One cmd /c with the whole line quoted: PowerShell then has no cd /d or && of its own to refuse, and cmd still gets mcp.bat.
    assert.match(command, /^cmd \/d \/c "[^"]+"$/);
    assert.match(command, /%LOCALAPPDATA%\\Roblox && mcp\.bat"$/);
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

test('SSH: a machine without Studio is added with a warning; one that is not a Mac or Windows PC is not', async () => {
  const g = await gateway({ answers: ['Darwin\nGATEWAY_JSON:{"studio":false}\n', 'Linux\n', ...WINDOWS_ANSWERS.slice(0, 1), 'GATEWAY_JSON:{"os":"windows","studio":false}\r\n'] });
  try {
    const none = await g.api('POST', '/machines/ssh', { address: 'me@nostudio' });
    assert.equal(none.status, 201, JSON.stringify(none.body));
    assert.equal(none.body.steps.studio, false);
    assert.deepEqual(none.body.warnings, [{ step: 'studio', text: fill(MACHINES_ADD_WITHOUT_STUDIO_TEXT, { host: 'nostudio' }), reason: 'machines.MACHINES_ADD_WITHOUT_STUDIO' }]);
    assert.ok(!none.body.warnings[0].text.includes('\n'), 'one line');
    const b = g.gw.backends.get('nostudio');
    assert.ok(b, 'added');
    assert.equal(b.machine.transport.args.at(-1), MACHINES_SSH_REMOTE_MAC, 'it runs Studio\'s MCP once Studio is there');
    const warned = await decisions(g, 'machines.MACHINES_ADD_WITHOUT_STUDIO');
    assert.equal(warned.length, 1);
    assert.equal(warned[0].machine, 'nostudio');
    assert.match(warned[0].summary, /without Roblox Studio/);
    assert.ok((await g.activity()).some((e) => e.type === 'machine' && e.machine === 'nostudio' && /Roblox Studio not found/.test(e.message)), 'the added line says so');

    const linux = await g.api('POST', '/machines/ssh', { address: 'me@linuxbox' });
    assert.equal(linux.body.step, 'os');
    assert.equal(linux.body.reason, 'machines.MACHINES_ADD_OS');
    assert.ok(!g.gw.backends.has('linuxbox'));

    const pc = await g.api('POST', '/machines/ssh', { address: 'me@bare-pc' });
    assert.equal(pc.status, 201);
    assert.equal(pc.body.machine.os, 'windows');
    assert.equal(pc.body.warnings[0].step, 'studio', 'a Windows PC without mcp.bat too');
  } finally { await g.close(); }
});

// ------------------------------------------------------------------ host keys: trust on first use, strict afterwards

test('host keys: the -v line gives the fingerprint and whether this contact recorded it', () => {
  assert.deepEqual(hostKeyOf(FIRST_CONTACT), { type: 'ssh-ed25519', fingerprint: FINGERPRINT, recorded: true });
  assert.deepEqual(hostKeyOf(`debug1: Server host key: ecdsa-sha2-nistp256 ${FINGERPRINT}\n`), { type: 'ecdsa-sha2-nistp256', fingerprint: FINGERPRINT, recorded: false });
  assert.equal(hostKeyOf(''), null);
  // The first contact swaps the strict check for accept-new; nothing else changes.
  assert.deepEqual(hostKeyMode(MACHINES_SSH_OPTIONS), ['StrictHostKeyChecking=yes']);
  assert.deepEqual(hostKeyMode(firstContactOptions()), ['StrictHostKeyChecking=accept-new']);
  assert.ok(MACHINES_SSH_TRUST_ON_FIRST_USE.every((o) => firstContactOptions().includes(o)));
  assert.equal(firstContactOptions().filter((o) => o === '-o').length, MACHINES_SSH_OPTIONS.filter((o) => o === '-o').length + 1, 'plus FingerprintHash');
});

test('SSH: the first contact trusts a new host key, records it, and answers its fingerprint; the machine stays strict', async () => {
  const g = await gateway({ answers: [{ code: 1, stdout: '', stderr: `${FIRST_CONTACT}\r\n'uname' is not recognized as an internal or external command` }, 'GATEWAY_JSON:{"os":"windows","studio":true}\r\n'] });
  try {
    const r = await g.api('POST', '/machines/ssh', { address: 'igloo@macmini.tail1.ts.net', name: 'Studio PC' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.hostKey, { type: 'ssh-ed25519', fingerprint: FINGERPRINT, recorded: true });
    assert.deepEqual(r.body.warnings, []);
    // First contact: accept-new (and -v to read the key); the Windows check after it is already strict.
    assert.deepEqual(hostKeyMode(g.fake.calls[0].args), ['StrictHostKeyChecking=accept-new']);
    assert.ok(g.fake.calls[0].args.includes('-v'));
    assert.deepEqual(hostKeyMode(g.fake.calls[1].args), ['StrictHostKeyChecking=yes']);
    assert.ok(!g.fake.calls[1].args.includes('-v'));
    // The machine's own connections (Studio link, place host, tunnels) are strict: never accept-new.
    const args = g.gw.backends.get('studio_pc').machine.transport.args;
    assert.deepEqual(hostKeyMode(args), ['StrictHostKeyChecking=yes']);
    assert.ok(!args.includes('-v'));
    // Activity: the trust, with the fingerprint, and the add line.
    const trusted = await decisions(g, 'machines.MACHINES_SSH_TRUST_ON_FIRST_USE');
    assert.equal(trusted.length, 1);
    assert.equal(trusted[0].action, 'approve');
    assert.equal(trusted[0].detail.hostKey, FINGERPRINT);
    assert.ok(trusted[0].summary.includes(FINGERPRINT));
    assert.ok((await g.activity()).some((e) => e.type === 'machine' && e.machine === 'studio_pc' && e.message.includes(FINGERPRINT)));
  } finally { await g.close(); }
});

test('SSH: a host already known answers its fingerprint without a new trust', async () => {
  const g = await gateway({ answers: [{ code: 0, stdout: MAC_ANSWER, stderr: `debug1: Server host key: ssh-ed25519 ${FINGERPRINT}\r\n` }] });
  try {
    const r = await g.api('POST', '/machines/ssh', { address: 'me@known-mac' });
    assert.equal(r.status, 201);
    assert.deepEqual(r.body.hostKey, { type: 'ssh-ed25519', fingerprint: FINGERPRINT, recorded: false });
    assert.equal((await decisions(g, 'machines.MACHINES_SSH_TRUST_ON_FIRST_USE')).length, 0);
  } finally { await g.close(); }
});

test('SSH: a changed host key is refused with one line and never replaced', async () => {
  const g = await gateway({ answers: [{ code: 255, stdout: '', stderr: CHANGED_KEY }] });
  try {
    const r = await g.api('POST', '/machines/ssh', { address: 'me@moved.example' });
    assert.equal(r.status, 400);
    assert.equal(r.body.step, 'reach');
    assert.equal(r.body.error, fill(MACHINES_SSH_HOST_KEY_CHANGED_TEXT, { user: 'me', host: 'moved.example' }));
    assert.equal(r.body.reason, 'machines.MACHINES_SSH_HOST_KEY_CHANGED');
    assert.ok(!r.body.error.includes('\n'));
    assert.ok(!g.gw.backends.has('moved'));
    assert.equal(g.fake.calls.length, 1, 'no second try, no other way round the check');
    assert.ok(!g.fake.calls[0].args.some((a) => /StrictHostKeyChecking=no|UserKnownHostsFile/i.test(a)), 'the key is never replaced or bypassed');
    const d = await decisions(g, 'machines.MACHINES_SSH_HOST_KEY_CHANGED');
    assert.equal(d.length, 1);
    assert.equal(d[0].action, 'refuse');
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
    assert.equal(c.body.id, 'studio_mac');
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
  assert.deepEqual(A.sshMarks({ added: { id: 'x' }, warnings: [{ step: 'studio' }] }), { reach: 'ok', os: 'ok', studio: 'warn' });
  assert.equal(A.shortKey(FINGERPRINT), 'SHA256:Zx3f9Qm2…');
  assert.equal(A.shortKey(null), '');
});

test('Add a machine › Cancel drops a code still waiting, so it pairs nothing (QA 2026-12-06: it stayed valid 10 min)', async () => {
  globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '' });
  globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
  globalThis.history = /** @type {*} */ ({ replaceState: () => {} });
  const A = await import('../dashboard/views/addMachine.js');
  const g = await gateway();
  try {
    const made = await g.api('POST', '/devices/pairing');
    assert.equal(made.status, 201, made.text);
    const code = { state: 'waiting', value: made.body.code };
    assert.equal(await A.dropWaitingCode(code, () => g.api('DELETE', '/devices/pairing')), true);
    assert.deepEqual([code.state, code.value], ['none', null]);
    assert.equal((await g.api('GET', '/devices/pairing')).body.state, 'none');
    const late = await g.api('POST', '/pair', { code: CODE, hostname: 'Late-PC', os: 'win32' }, { as: null });
    assert.notEqual(late.status, 201, 'the cancelled code pairs nothing');
    assert.equal(await A.dropWaitingCode({ state: 'paired', value: null }, async () => { throw new Error('never called'); }), false, 'after pairing, Close only closes');
  } finally { await g.close(); }
});

test('G15: a secret store that fails while pairing leaves no machine behind that could never sign in', async () => {
  const { MemorySecretStore } = await import('../src/secrets/index.js');
  const { DEVICES_TOKEN_SECRET_PREFIX } = await import('../src/constants/devices.js');
  class LockedKeychain extends MemorySecretStore {
    /** @param {string} name @param {string} value */
    async set(name, value) {
      if (name.startsWith(DEVICES_TOKEN_SECRET_PREFIX)) throw new Error('the keychain is locked');
      return super.set(name, value);
    }
  }
  const dir = tmpDir();
  const file = path.join(dir, 'machines.json');
  fs.writeFileSync(file, JSON.stringify({ machines: [mockMachine('win')] }, null, 2));
  const g = await startGateway([mockMachine('win')], { machinesFile: file, deps: { secrets: new LockedKeychain(), addMachines: { start: () => {}, randomCode: () => CODE } } });
  try {
    assert.equal((await g.api('POST', '/devices/pairing')).status, 201);
    const r = await g.api('POST', '/pair', { code: CODE, hostname: 'Studio-Mac', os: 'mac' }, { as: null });
    assert.ok(r.status >= 400, r.text);
    assert.equal(g.gw.backends.get('studio_mac'), undefined, 'no machine was added');
    assert.ok(!(await g.api('GET', '/settings')).body.machines.includes('studio_mac'));
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).machines.map((m) => m.id), ['win'], 'nor saved');
  } finally {
    await g.close();
  }
});
