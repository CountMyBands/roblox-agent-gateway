// Add a machine (src/machines/registry.js, pairing.js and their /api routes):
// pairing an app by code, as a new machine or for a listed one (Pair again),
// unpairing, and a machines file from before that still names SSH machines
// (MACHINES_APP_LINK_ONLY). New machines never connect (addMachines.start is a
// no-op), so nothing reaches a real machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startGateway, mockMachine, tmpDir } from './helpers.mjs';
import { loadMachines } from '../src/core/gateway.js';
import { migrateToAppLink, nameFrom, nameFromHost } from '../src/machines/registry.js';
import { osFromReport } from '../src/machines/pairing.js';
import {
  DEVICES_PAIR_CODE_MAX_ATTEMPTS, DEVICES_PAIR_CODE_MAX_ATTEMPTS_TEXT, DEVICES_PAIR_CODE_SINGLE_USE_TEXT, DEVICES_PAIR_CODE_TTL_MS, DEVICES_PAIR_CODE_TTL_MS_TEXT,
  DEVICES_PAIR_FOR_MACHINE_OS_TEXT, DEVICES_PAIR_FOR_MACHINE_TEXT,
} from '../src/constants/devices.js';
import { fill } from '../src/core/text.js';

const CODE = '123456';
/** A Mac's Studio MCP command over SSH, as a machines file from before wrote it. */
const OLD_MAC_COMMAND = '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP';

/**
 * A gateway with a local hub, a Mac 'agent' reached through its app (off, so
 * it never connects) and a clock the test moves. legacySsh: 'agent' is written
 * as reached over SSH, as a machines file from before has it.
 * @param {{mode?: 'observe'|'full', machinesFile?: string, legacySsh?: boolean}} [o]
 */
async function gateway({ mode = 'full', machinesFile, legacySsh = false } = {}) {
  const clock = { t: Date.now() };
  const transport = legacySsh
    ? { kind: 'ssh', command: 'ssh-test', args: ['-T', 'alex@mac.example', OLD_MAC_COMMAND], env: {} }
    : { kind: 'device', command: '', args: [], env: {} };
  const agent = { id: 'agent', label: "Alex's MacBook", enabled: false, ...(legacySsh ? {} : { os: 'mac' }), transport };
  const machines = [mockMachine('win'), agent];
  if (machinesFile) fs.writeFileSync(machinesFile, JSON.stringify({ machines }, null, 2));
  const g = await startGateway(machines, {
    mode,
    deps: { addMachines: { start: () => {}, randomCode: () => CODE, now: () => clock.t } },
    ...(machinesFile ? { machinesFile } : {}),
  });
  return { ...g, clock };
}

const decisions = async (g, constant) => (await g.activity()).filter((e) => e.kind === 'decision' && e.constant === constant);

// ------------------------------------------------------------------ helpers

test('machine names come from typed labels and host names', () => {
  assert.equal(nameFrom("Alex's MacBook Pro"), 'alexs_mac_book_pro');
  assert.equal(nameFrom('  --Kim_PC!! '), 'kim_pc');
  assert.equal(nameFrom('!!!'), '');
  assert.equal(nameFromHost('macbook.tailnet.ts.net'), 'macbook');
  assert.equal(nameFromHost('100.101.7.9'), '100_101_7_9');
  assert.equal(nameFrom('x'.repeat(80)).length, 32);
  assert.equal(osFromReport('darwin'), 'mac');
  assert.equal(osFromReport('Win32'), 'windows');
  assert.equal(osFromReport('linux'), null);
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

    const paired = await g.api('POST', '/pair', { code: '123 456', hostname: 'Kims-PC.local', os: 'win32' }, { as: null });
    assert.equal(paired.status, 201);
    assert.equal(paired.body.machine, 'kims_pc');
    assert.equal(paired.body.label, 'Kims-PC.local');
    assert.equal(paired.body.os, 'windows');
    assert.ok(paired.body.token, 'a device token comes back');

    // The token signs the device in, as that machine.
    const map = await g.api('GET', '/devices-map', undefined, { as: paired.body.token });
    assert.equal(map.status, 200);
    const m = map.body.machines.find((x) => x.id === 'kims_pc');
    assert.ok(m, 'the new machine is on the map');
    assert.equal(m.reach.kind, 'device');
    assert.equal(m.label, 'Kims-PC.local');
    assert.ok((await g.api('GET', '/settings')).body.machines.includes('kims_pc'), 'and in Settings');
    assert.equal(g.gw.backends.get('kims_pc').remote, true);

    const after = await g.api('GET', '/devices/pairing');
    assert.equal(after.body.state, 'paired');
    assert.deepEqual(after.body.machine, { id: 'kims_pc', label: 'Kims-PC.local', os: 'windows' });

    const again = await g.api('POST', '/pair', { code: CODE, hostname: 'Other', os: 'mac' }, { as: null });
    assert.equal(again.status, 403);
    assert.equal(again.body.error, DEVICES_PAIR_CODE_SINGLE_USE_TEXT);
    assert.equal(again.body.reason, 'devices.DEVICES_PAIR_CODE_SINGLE_USE');

    const approved = (await decisions(g, 'devices.DEVICES_PAIR_CODE_SINGLE_USE')).filter((d) => d.action === 'approve');
    assert.equal(approved.length, 1);
    assert.equal(approved[0].machine, 'kims_pc');
    const everything = JSON.stringify(await g.activity());
    assert.ok(!everything.includes(CODE) && !everything.includes(paired.body.token), 'neither the code nor the token is in Activity');

    // It is written to the machines file, and reads back as a device-linked Windows machine.
    const back = loadMachines(file).find((x) => x.id === 'kims_pc');
    assert.equal(back.transport.kind, 'device');
    assert.equal(back.os, 'windows');
  } finally { await g.close(); }
});

// ------------------------------------------------------------------ a code for a listed machine (Pair again)

test('DEVICES_PAIR_FOR_MACHINE: a code made for a listed machine joins its app to it, under its name and settings, and adds nothing', async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'machines.json');
  const g = await gateway({ machinesFile: file });
  try {
    await g.api('POST', '/settings', { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'agent', value: 2 });
    const before = fs.readFileSync(file, 'utf8');
    const issued = await g.api('POST', '/devices/pairing', { attach: 'agent' });
    assert.equal(issued.status, 201, JSON.stringify(issued.body));
    assert.equal(issued.body.attach, 'agent');
    assert.equal((await g.api('GET', '/devices/pairing')).body.attach, 'agent', 'the window can show who the code is for');

    const paired = await g.api('POST', '/pair', { code: CODE, hostname: 'Studio-Mac.local', os: 'darwin' }, { as: null });
    assert.equal(paired.status, 201, JSON.stringify(paired.body));
    assert.equal(paired.body.machine, 'agent', 'the listed machine, not a new one named after the host');
    assert.equal(paired.body.label, "Alex's MacBook", 'under its own name');
    assert.equal(paired.body.os, 'mac');
    assert.ok(paired.body.token);

    assert.equal(fs.readFileSync(file, 'utf8'), before, 'nothing added to the machines file');
    assert.equal([...g.gw.backends.keys()].filter((id) => /studio_mac/.test(id)).length, 0, 'and no second machine for the same PC');
    assert.equal(g.gw.backends.get('agent').machine.transport.kind, 'device', 'its Studio, launches and tunnels go through the app');
    assert.equal(g.gw.rules.get('testCopies.maxPerMachine', { machine: 'agent' }), 2, 'its settings stay');
    const map = await g.api('GET', '/devices-map', undefined, { as: paired.body.token });
    assert.equal(map.status, 200, 'the token signs the app in as that machine');

    const after = (await g.api('GET', '/devices/pairing')).body;
    assert.equal(after.state, 'paired');
    assert.equal(after.machine.id, 'agent');
    const approved = (await decisions(g, 'devices.DEVICES_PAIR_FOR_MACHINE')).filter((d) => d.action === 'approve');
    assert.equal(approved.length, 1);
    assert.equal(approved[0].machine, 'agent');
    assert.match(approved[0].summary, /Its Studio, launches and tunnels go through the app/);
    assert.ok(!JSON.stringify(await g.activity()).includes(paired.body.token), 'the token is never in Activity');
  } finally { await g.close(); }
});

test('DEVICES_PAIR_FOR_MACHINE: no code for the hub or an unknown machine; the wrong kind of PC is refused and the code is used up', async () => {
  const g = await gateway();
  try {
    for (const id of ['win', 'nobody']) {
      const r = await g.api('POST', '/devices/pairing', { attach: id });
      assert.equal(r.status, 409, id);
      assert.equal(r.body.error, fill(DEVICES_PAIR_FOR_MACHINE_TEXT, { machine: id }));
      assert.equal(r.body.reason, 'devices.DEVICES_PAIR_FOR_MACHINE');
    }
    assert.equal((await g.api('GET', '/devices/pairing')).body.state, 'none', 'a refused ask leaves no code waiting');

    await g.api('POST', '/devices/pairing', { attach: 'agent' });
    const wrong = await g.api('POST', '/pair', { code: CODE, hostname: 'Desk-PC', os: 'win32' }, { as: null });
    assert.equal(wrong.status, 409);
    assert.equal(wrong.body.error, fill(DEVICES_PAIR_FOR_MACHINE_OS_TEXT, { machine: 'agent', expected: 'Mac', actual: 'Windows PC' }));
    assert.equal((await g.api('POST', '/pair', { code: CODE, hostname: 'Studio-Mac', os: 'darwin' }, { as: null })).status, 403, 'the code is used up');
    assert.ok(![...g.gw.backends.keys()].includes('desk_pc'), 'nothing added');

    // A plain code still adds a new machine, as before.
    await g.api('POST', '/devices/pairing', {});
    assert.equal((await g.api('POST', '/pair', { code: CODE, hostname: 'Desk-PC', os: 'win32' }, { as: null })).body.machine, 'desk_pc');
  } finally { await g.close(); }
});

test('one token per machine: pairing an app with a listed machine again stops the old app\'s token at once', async () => {
  const g = await gateway();
  try {
    await g.api('POST', '/devices/pairing', { attach: 'agent' });
    const first = (await g.api('POST', '/pair', { code: CODE, hostname: 'Studio-Mac', os: 'darwin' }, { as: null })).body.token;
    assert.equal((await g.api('GET', '/devices-map', undefined, { as: first })).status, 200);
    await g.api('POST', '/devices/pairing', { attach: 'agent' });
    const second = (await g.api('POST', '/pair', { code: CODE, hostname: 'Studio-Mac', os: 'darwin' }, { as: null })).body.token;
    assert.notEqual(second, first);
    assert.equal((await g.api('GET', '/devices-map', undefined, { as: first })).status, 401, 'the old token no longer works');
    assert.equal((await g.api('GET', '/devices-map', undefined, { as: second })).status, 200);
  } finally { await g.close(); }
});

// ------------------------------------------------------------------ machines reached over SSH move to their app (MACHINES_APP_LINK_ONLY)

test('MACHINES_APP_LINK_ONLY: a machine still written as reached over SSH is read, and saved, as one reached through its app, with a backup and one Decision', async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'machines.json');
  const g = await gateway({ machinesFile: file, legacySsh: true });
  try {
    // In memory: the same id, name, OS and settings, reached through its app.
    const b = g.gw.backends.get('agent');
    assert.deepEqual(b.machine.transport, { kind: 'device', command: '', args: [], env: {} });
    assert.equal(b.label, "Alex's MacBook");
    assert.equal(b.machine.os, 'mac', 'the OS its old Studio command gave away');
    assert.equal(b.remote, true);
    // On disk: rewritten, the old file kept beside it.
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')).machines.find((m) => m.id === 'agent');
    assert.deepEqual(saved.transport, { kind: 'device', command: '', args: [], env: {} });
    assert.equal(saved.label, "Alex's MacBook");
    assert.equal(saved.os, 'mac');
    const backups = fs.readdirSync(dir).filter((n) => n.startsWith('machines.json.bak-'));
    assert.equal(backups.length, 1, 'one backup');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, backups[0]), 'utf8')).machines.find((m) => m.id === 'agent').transport.kind, 'ssh', 'the backup is the file as it was');
    // One Decision names the machines moved and the backup.
    const moved = await decisions(g, 'machines.MACHINES_APP_LINK_ONLY');
    assert.equal(moved.length, 1);
    assert.match(moved[0].summary, /^Moved 'agent' from SSH to their app's link/);
    assert.equal(moved[0].detail.machines, 'agent');
    assert.equal(moved[0].detail.backup, path.join(dir, backups[0]));
    // loadMachines reads an SSH entry as one reached through its app, too.
    fs.writeFileSync(path.join(dir, 'old.json'), JSON.stringify({ machines: [{ id: 'pc', label: 'PC', transport: { kind: 'ssh', command: 'ssh', args: ['-T', 'me@pc', 'cmd /d /c "cd /d %LOCALAPPDATA%\\Roblox && mcp.bat"'], env: {} } }] }));
    const [pc] = loadMachines(path.join(dir, 'old.json'));
    assert.deepEqual([pc.transport.kind, pc.os], ['device', 'windows']);
    // Nothing more moves on the next start.
    assert.equal(migrateToAppLink(file).moved.length, 0);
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

test('the window\'s helpers: minutes left', async () => {
  globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '' });
  globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
  globalThis.history = /** @type {*} */ ({ replaceState: () => {} });
  const A = await import('../dashboard/views/addMachine.js');
  const now = Date.parse('2026-12-04T10:00:00Z');
  assert.equal(A.minutesLeft('2026-12-04T10:09:30Z', now), '10 min left');
  assert.equal(A.minutesLeft('2026-12-04T10:00:05Z', now), '1 min left');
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
