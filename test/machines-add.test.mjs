// Add a machine (src/machines/registry.js, pairing.js and their /api routes): pairing an app by code, as a new machine
// or for a listed one (Pair again), and unpairing, on one gateway; then a start that gives machines ids from their names
// (src/machines/rename.js). New machines never connect (addMachines.start is a no-op), so nothing reaches a real machine.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startGateway, mockMachine, tmpDir } from './helpers.mjs';
import { loadMachines } from '../src/core/gateway.js';
import { renameMachinesAtStart } from '../src/machines/rename.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import {
  DEVICES_PAIR_CODE_MAX_ATTEMPTS, DEVICES_PAIR_CODE_MAX_ATTEMPTS_TEXT, DEVICES_PAIR_CODE_SINGLE_USE_TEXT, DEVICES_PAIR_CODE_TTL_MS, DEVICES_PAIR_CODE_TTL_MS_TEXT,
  DEVICES_PAIR_FOR_MACHINE_OS_TEXT, DEVICES_PAIR_FOR_MACHINE_TEXT, DEVICES_TOKEN_SECRET_PREFIX,
} from '../src/constants/devices.js';
import { fill } from '../src/core/text.js';

const CODE = '123456';

/** A local hub and a Mac 'agent' reached through its app (off, so it never connects), and a clock a test moves on. @type {Awaited<ReturnType<typeof startGateway>>} */
let g;
const clock = { t: Date.now() };
const file = path.join(tmpDir(), 'machines.json');
before(async () => {
  const machines = [mockMachine('win'), { id: 'agent', label: "Alex's MacBook", enabled: false, os: 'mac', transport: { kind: 'device', command: '', args: [], env: {} } }];
  fs.writeFileSync(file, JSON.stringify({ machines }, null, 2));
  g = await startGateway(machines, { mode: 'full', machinesFile: file, deps: { addMachines: { start: () => {}, randomCode: () => CODE, now: () => clock.t } } });
});
after(async () => { await g?.close(); });

/** No code is waiting, whatever the test before did. */
async function noCode() {
  await g.api('POST', '/devices/pairing');
  assert.equal((await g.api('DELETE', '/devices/pairing')).body.state, 'none');
}
const pair = (/** @type {{code?: string, hostname?: string, os: string}} */ app) => g.api('POST', '/pair', { code: CODE, ...app }, { as: null });
const decisions = async (constant) => (await g.activity()).filter((e) => e.kind === 'decision' && e.constant === constant);

// ------------------------------------------------------------------ pairing by code

test('a code pairs a device once: the token works, the machine appears, a second use is refused', async () => {
  assert.equal((await g.api('GET', '/devices/pairing')).body.state, 'none');
  const issued = await g.api('POST', '/devices/pairing');
  assert.equal(issued.status, 201);
  assert.equal(issued.body.code, CODE);
  const status = await g.api('GET', '/devices/pairing');
  assert.equal(status.body.state, 'waiting');
  assert.ok(!JSON.stringify(status.body).includes(CODE), 'the code is shown once, never again');

  const paired = await pair({ code: '123 456', hostname: 'Kims-PC.local', os: 'win32' });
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

  const again = await pair({ hostname: 'Other', os: 'mac' });
  assert.equal(again.status, 403);
  assert.equal(again.body.error, DEVICES_PAIR_CODE_SINGLE_USE_TEXT);
  assert.equal(again.body.reason, 'devices.DEVICES_PAIR_CODE_SINGLE_USE');

  const approved = (await decisions('devices.DEVICES_PAIR_CODE_SINGLE_USE')).filter((d) => d.action === 'approve');
  assert.equal(approved.length, 1);
  assert.equal(approved[0].machine, 'kims_pc');
  const everything = JSON.stringify(await g.activity());
  assert.ok(!everything.includes(CODE) && !everything.includes(paired.body.token), 'neither the code nor the token is in Activity');

  // It is written to the machines file, and reads back as a device-linked Windows machine.
  const back = loadMachines(file).find((x) => x.id === 'kims_pc');
  assert.equal(back.transport.kind, 'device');
  assert.equal(back.os, 'windows');

  // A host name a machine here already has: a second machine, with a free name.
  await g.api('POST', '/devices/pairing');
  assert.equal((await pair({ hostname: 'agent', os: 'darwin' })).body.machine, 'agent_2');
});

// ------------------------------------------------------------------ a code for a listed machine (Pair again)

test('DEVICES_PAIR_FOR_MACHINE: a code made for a listed machine joins its app to it, under its name and settings, and adds nothing', async (t) => {
  await g.api('POST', '/settings', { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'agent', value: 2 });
  t.after(() => g.api('POST', '/settings', { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'agent', reset: true }));
  const before = fs.readFileSync(file, 'utf8');
  const issued = await g.api('POST', '/devices/pairing', { attach: 'agent' });
  assert.equal(issued.status, 201, JSON.stringify(issued.body));
  assert.equal(issued.body.attach, 'agent');
  assert.equal((await g.api('GET', '/devices/pairing')).body.attach, 'agent', 'the window can show who the code is for');

  const paired = await pair({ hostname: 'Studio-Mac.local', os: 'darwin' });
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
  const approved = (await decisions('devices.DEVICES_PAIR_FOR_MACHINE')).filter((d) => d.action === 'approve');
  assert.equal(approved.length, 1);
  assert.equal(approved[0].machine, 'agent');
  assert.match(approved[0].summary, /Its Studio, launches and tunnels go through the app/);
  assert.ok(!JSON.stringify(await g.activity()).includes(paired.body.token), 'the token is never in Activity');
});

test('DEVICES_PAIR_FOR_MACHINE: no code for the hub or an unknown machine; the wrong kind of PC is refused and the code is used up', async () => {
  await noCode();
  for (const id of ['win', 'nobody']) {
    const r = await g.api('POST', '/devices/pairing', { attach: id });
    assert.equal(r.status, 409, id);
    assert.equal(r.body.error, fill(DEVICES_PAIR_FOR_MACHINE_TEXT, { machine: id }));
    assert.equal(r.body.reason, 'devices.DEVICES_PAIR_FOR_MACHINE');
  }
  assert.equal((await g.api('GET', '/devices/pairing')).body.state, 'none', 'a refused ask leaves no code waiting');

  await g.api('POST', '/devices/pairing', { attach: 'agent' });
  const wrong = await pair({ hostname: 'Desk-PC', os: 'win32' });
  assert.equal(wrong.status, 409);
  assert.equal(wrong.body.error, fill(DEVICES_PAIR_FOR_MACHINE_OS_TEXT, { machine: 'agent', expected: 'Mac', actual: 'Windows PC' }));
  assert.equal((await pair({ hostname: 'Studio-Mac', os: 'darwin' })).status, 403, 'the code is used up');
  assert.ok(![...g.gw.backends.keys()].includes('desk_pc'), 'nothing added');

  // A plain code still adds a new machine, as before.
  await g.api('POST', '/devices/pairing', {});
  assert.equal((await pair({ hostname: 'Desk-PC', os: 'win32' })).body.machine, 'desk_pc');
});

test('one token per machine: pairing an app with a listed machine again stops the old app\'s token at once', async () => {
  await g.api('POST', '/devices/pairing', { attach: 'agent' });
  const first = (await pair({ hostname: 'Studio-Mac', os: 'darwin' })).body.token;
  assert.equal((await g.api('GET', '/devices-map', undefined, { as: first })).status, 200);
  await g.api('POST', '/devices/pairing', { attach: 'agent' });
  const second = (await pair({ hostname: 'Studio-Mac', os: 'darwin' })).body.token;
  assert.notEqual(second, first);
  assert.equal((await g.api('GET', '/devices-map', undefined, { as: first })).status, 401, 'the old token no longer works');
  assert.equal((await g.api('GET', '/devices-map', undefined, { as: second })).status, 200);
});

test('too many wrong codes void the code, even for the right one after; an expired code is refused', async () => {
  const voided = (await decisions('devices.DEVICES_PAIR_CODE_MAX_ATTEMPTS')).length;
  await g.api('POST', '/devices/pairing');
  for (let i = 1; i < DEVICES_PAIR_CODE_MAX_ATTEMPTS; i++) {
    const r = await pair({ code: '000000', hostname: 'Guess', os: 'mac' });
    assert.equal(r.status, 403, `wrong code ${i}`);
  }
  const last = await pair({ code: '999999', hostname: 'Guess', os: 'mac' });
  assert.equal(last.status, 429);
  assert.equal(last.body.error, DEVICES_PAIR_CODE_MAX_ATTEMPTS_TEXT);
  const right = await pair({ hostname: 'Guess', os: 'mac' });
  assert.equal(right.status, 429, 'the right code no longer works');
  assert.equal((await g.api('GET', '/devices/pairing')).body.state, 'locked');
  assert.equal((await decisions('devices.DEVICES_PAIR_CODE_MAX_ATTEMPTS')).length, voided + 2);
  // A new code works again, for as long as it says.
  await g.api('POST', '/devices/pairing');
  clock.t += DEVICES_PAIR_CODE_TTL_MS + 1;
  assert.equal((await g.api('GET', '/devices/pairing')).body.state, 'expired');
  const late = await pair({ hostname: 'Guess', os: 'mac' });
  assert.deepEqual([late.status, late.body.error, late.body.reason], [403, DEVICES_PAIR_CODE_TTL_MS_TEXT, 'devices.DEVICES_PAIR_CODE_TTL_MS']);
  assert.ok(!g.gw.backends.has('guess'), 'nothing added');
  await g.api('POST', '/devices/pairing');
  assert.equal((await pair({ hostname: 'Guess', os: 'mac' })).status, 201);
});

test('a bad report costs no attempt; only the hub makes codes', async () => {
  await g.api('POST', '/devices/pairing');
  const linux = await pair({ hostname: 'box', os: 'linux' });
  assert.equal(linux.status, 400);
  assert.equal(linux.body.reason, 'machines.MACHINES_ADD_OS');
  assert.equal((await pair({ os: 'mac' })).status, 400, 'no host name');
  assert.equal((await g.api('GET', '/devices/pairing')).body.state, 'waiting', 'the code is still there');

  assert.equal((await g.api('POST', '/devices/pairing', {}, { as: null })).status, 401);
  const device = (await g.api('POST', '/devices/agent/tokens')).body.token;
  assert.equal((await g.api('POST', '/devices/pairing', {}, { as: device })).status, 403, 'a paired device cannot make codes');
  assert.equal((await pair({ hostname: 'Mac-Mini', os: 'mac' })).status, 201);
});

test('unpairing revokes the token and the device starts view-only when paired again', async () => {
  await g.api('POST', '/devices/pairing');
  const { machine, token } = (await pair({ hostname: 'Studio-PC', os: 'windows' })).body;
  await g.api('POST', '/settings', { rule: 'devices.canApprove', scope: 'machine', target: machine, value: true });
  assert.equal((await g.api('GET', '/uploads', undefined, { as: token })).body.you.canApprove, true);

  const r = await g.api('DELETE', `/devices/${machine}/tokens`);
  assert.equal(r.body.revoked, 1);
  assert.equal((await g.api('GET', '/devices-map', undefined, { as: token })).status, 401, 'the token no longer works');
  const d = await decisions('devices.DEVICES_UNPAIR_REVOKES_ALL_TOKENS');
  assert.equal(d.length, 1);
  assert.equal(d[0].machine, machine);
  assert.equal(g.gw.rules.get('devices.canApprove', { machine }), false, 'approvals back off');
  assert.ok(g.gw.backends.has(machine), 'the machine stays listed');
});

test('G15: a secret store that fails while pairing leaves no machine behind that could never sign in', async (t) => {
  class LockedKeychain extends MemorySecretStore {
    /** @param {string} name @param {string} value */
    async set(name, value) {
      if (name.startsWith(DEVICES_TOKEN_SECRET_PREFIX)) throw new Error('the keychain is locked');
      return super.set(name, value);
    }
  }
  const saved = path.join(tmpDir(), 'machines.json');
  fs.writeFileSync(saved, JSON.stringify({ machines: [mockMachine('win')] }, null, 2));
  const locked = await startGateway([mockMachine('win')], { machinesFile: saved, deps: { secrets: new LockedKeychain(), addMachines: { start: () => {}, randomCode: () => CODE } } });
  t.after(() => locked.close());
  assert.equal((await locked.api('POST', '/devices/pairing')).status, 201);
  const r = await locked.api('POST', '/pair', { code: CODE, hostname: 'Studio-Mac', os: 'mac' }, { as: null });
  assert.ok(r.status >= 400, r.text);
  assert.equal(locked.gw.backends.get('studio_mac'), undefined, 'no machine was added');
  assert.ok(!(await locked.api('GET', '/settings')).body.machines.includes('studio_mac'));
  assert.deepEqual(JSON.parse(fs.readFileSync(saved, 'utf8')).machines.map((m) => m.id), ['win'], 'nor saved');
});

// ------------------------------------------------------------------ ids from names (MACHINES_ID_FROM_NAME, MACHINES_RENAME_AT_START)

const NOW = Date.parse('2026-12-07T12:00:00Z');
const write = (dir, rel, data) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), typeof data === 'string' ? data : `${JSON.stringify(data, null, 2)}\n`); };
const read = (dir, rel) => JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8'));
const lines = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

/** A data folder shaped like the hub's on 2026-12-07 (cut down). */
function liveLike(dir) {
  write(dir, 'machines.json', { machines: [
    { id: 'win', label: 'Windows PC (local)', enabled: true, transport: { kind: 'local', command: 'mcp.exe', args: [], env: {} } },
    { id: 'agent', label: "Alex's MacBook (SSH)", enabled: true, transport: { kind: 'ssh', command: 'ssh', args: [], env: {} } },
    { id: 'kim', label: "Kim's PC (SSH)", enabled: true, transport: { kind: 'ssh', command: 'ssh', args: [], env: {} } },
    { id: 'home', label: 'home', enabled: true, transport: { kind: 'ssh', command: 'ssh', args: [], env: {} } },
    { id: 'edu', label: 'edu', enabled: true, transport: { kind: 'ssh', command: 'ssh', args: [], env: {} } },
  ] });
  write(dir, 'rules.json', { schemaVersion: 8, values: {
    global: { 'machines.hub': 'win', 'playtests.order': ['agent', 'home', 'edu'], 'tools.disabled': ['x'] },
    machines: {
      win: { 'machines.label': 'MIA', 'machines.mode': 'developer' },
      agent: { 'machines.label': 'MacBook', 'testCopies.maxPerMachine': 4 },
      kim: { 'machines.label': 'Kim' },
      home: { 'machines.label': 'DE' }, edu: { 'machines.label': 'EDU' },
    },
  }, migrations: [] });
  write(dir, 'rules-history.jsonl', [
    { rule: 'machines.label', scope: 'machine', target: 'win', to: 'MIA', by: 'dashboard', at: 't' },
    { rule: 'machines.hub', scope: 'global', from: null, to: 'win', by: 'dashboard', at: 't' },
    { rule: 'playtests.order', scope: 'global', to: ['agent', 'home'], by: 'dashboard', at: 't' },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  write(dir, 'sign-in.json', { machines: { agent: { state: 'signed_in', label: "Alex's MacBook (SSH)" }, home: { state: 'signed_in', label: 'home' } } });
  write(dir, 'studio-mcp.json', { machines: { win: { userId: '1' }, agent: { userId: '2' } } });
  write(dir, 'rojo-plugin-updates.json', { schemaVersion: 1, machines: { win: { build: 'b' }, edu: { build: 'b' } } });
  write(dir, 'test-copies.json', { copies: [{ machine: 'agent', target: 'agent:52851592-9ec5', kind: 'test' }] });
  write(dir, 'launches.json', JSON.stringify({ records: [{ machine: 'home', targetStudioId: 'home:abc-1', message: 'opened on home' }] }));
  write(dir, 'playtest-runs.json', { runs: [{ id: 'r1', copies: ['agent:1', 'home:2'] }], answers: { run_1: { copies: [{ target_studio_id: 'agent:1' }], handed_on: ['home:2'], kept_warm: ['agent:1'] } } });
  write(dir, 'rojo-leases.json', { schemaVersion: 1, leases: [{ project: 'p', studioId: 'win:78ed', machine: 'win', by: 'agent', link: 'thisPC' }] });
  write(dir, 'uploads/requests.json', { items: [{ target: 'win:1', project: { machine: 'win', target: 'win:1' }, approvedBy: 'kim', decidedBy: 'agent', cancelledBy: { by: 'agent' } }] });
  write(dir, 'history.jsonl', `${JSON.stringify({ machine: 'agent', studio: 'agent:9', tool: 'x' })}\nnot json\n${JSON.stringify({ tool: 'y' })}\n`);
  write(dir, 'logs/rojo-sync.jsonl', `${JSON.stringify({ machine: 'win', detail: { holderMachine: 'agent', window: 'win:1', previousBy: 'agent' }, summary: 'win:1 kept' })}\n`);
  write(dir, 'history.jsonl.old', `${JSON.stringify({ machine: 'agent' })}\n`);
}

test('the start moves everything keyed by an old id, keeps a backup, and does nothing the second time', async () => {
  const dir = tmpDir();
  liveLike(dir);
  const secrets = new MemorySecretStore();
  for (const m of ['win', 'agent', 'kim', 'home', 'edu']) {
    await secrets.set(`devices.token.${m}.aa${m}`, m);
    await secrets.set(`rojo:plugin:${m}.bb${m}`, m);
  }
  await secrets.set('gateway.adminToken', 'keep');
  const log = [];
  const out = await renameMachinesAtStart({ dataDir: dir, secrets, now: () => NOW, log: (l) => log.push(l) });
  assert.deepEqual(out.moves, [{ from: 'win', to: 'mia' }, { from: 'agent', to: 'mac_book' }, { from: 'home', to: 'de' }]);
  assert.deepEqual(out.failed, []);
  // The machines file: new ids, the old one kept (with the rename time) only to name the new id in refusals.
  const ms = read(dir, 'machines.json').machines;
  assert.deepEqual(ms.map((m) => m.id), ['mia', 'mac_book', 'kim', 'de', 'edu']);
  assert.deepEqual(ms[0].formerIds, [{ id: 'win', at: new Date(NOW).toISOString() }]);
  assert.equal(ms[2].formerIds, undefined, 'Kim is named Kim: no rename, no alias');
  assert.equal(ms[0].label, 'Windows PC (local)', 'labels are left as typed');
  // rules.json: each machine's values, the hub and machine lists.
  const rv = read(dir, 'rules.json').values;
  assert.deepEqual(Object.keys(rv.machines), ['mia', 'mac_book', 'kim', 'de', 'edu']);
  assert.equal(rv.machines.mac_book['testCopies.maxPerMachine'], 4);
  assert.equal(rv.global['machines.hub'], 'mia');
  assert.deepEqual(rv.global['playtests.order'], ['mac_book', 'de', 'edu']);
  assert.deepEqual(rv.global['tools.disabled'], ['x']);
  const rh = lines(dir, 'rules-history.jsonl');
  assert.equal(rh[0].target, 'mia');
  assert.equal(rh[1].to, 'mia');
  assert.deepEqual(rh[2].to, ['mac_book', 'de']);
  // Every other data file: machine fields only.
  assert.deepEqual(Object.keys(read(dir, 'sign-in.json').machines), ['mac_book', 'de']);
  assert.equal(read(dir, 'sign-in.json').machines.de.label, 'home', 'a label stays as it was');
  assert.deepEqual(Object.keys(read(dir, 'studio-mcp.json').machines), ['mia', 'mac_book']);
  // A renamed machine's plugin install is forgotten, so its plugin is installed again with the new id (MACHINES_RENAME_REINSTALLS_PLUGIN).
  assert.deepEqual(Object.keys(read(dir, 'rojo-plugin-updates.json').machines), ['edu']);
  assert.deepEqual(read(dir, 'test-copies.json').copies[0], { machine: 'mac_book', target: 'mac_book:52851592-9ec5', kind: 'test' });
  assert.equal(fs.readFileSync(path.join(dir, 'launches.json'), 'utf8'), JSON.stringify({ records: [{ machine: 'de', targetStudioId: 'de:abc-1', message: 'opened on home' }] }), 'a compact file stays compact');
  const runs = read(dir, 'playtest-runs.json');
  assert.deepEqual(runs.runs[0].copies, ['mac_book:1', 'de:2']);
  assert.deepEqual(runs.answers.run_1, { copies: [{ target_studio_id: 'mac_book:1' }], handed_on: ['de:2'], kept_warm: ['mac_book:1'] });
  assert.deepEqual(read(dir, 'rojo-leases.json').leases[0], { project: 'p', studioId: 'mia:78ed', machine: 'mia', by: 'agent', link: 'thisPC' });
  assert.deepEqual(read(dir, 'uploads/requests.json').items[0], { target: 'mia:1', project: { machine: 'mia', target: 'mia:1' }, approvedBy: 'kim', decidedBy: 'agent', cancelledBy: { by: 'agent' } });
  assert.deepEqual(lines(dir, 'logs/rojo-sync.jsonl')[0], { machine: 'mia', detail: { holderMachine: 'mac_book', window: 'mia:1', previousBy: 'agent' }, summary: 'win:1 kept' });
  const hist = fs.readFileSync(path.join(dir, 'history.jsonl'), 'utf8').split('\n');
  assert.deepEqual(JSON.parse(hist[0]), { machine: 'mac_book', studio: 'mac_book:9', tool: 'x' });
  assert.equal(hist[1], 'not json', 'a line that is not JSON stays');
  assert.match(fs.readFileSync(path.join(dir, 'history.jsonl.old'), 'utf8'), /"agent"/, 'old history files are left alone');
  // Secrets: device tokens and plugin secrets under the new names, their values the new id.
  const names = (await secrets.names()).sort();
  assert.deepEqual(names, ['devices.token.de.aahome', 'devices.token.edu.aaedu', 'devices.token.kim.aakim', 'devices.token.mac_book.aaagent', 'devices.token.mia.aawin',
    'gateway.adminToken', 'rojo:plugin:de.bbhome', 'rojo:plugin:edu.bbedu', 'rojo:plugin:kim.bbkim', 'rojo:plugin:mac_book.bbagent', 'rojo:plugin:mia.bbwin']);
  assert.equal(await secrets.get('devices.token.mia.aawin'), 'mia');
  // The backup: every changed file as it was, and the record; no journal left.
  const root = path.join(dir, 'machine-renames');
  assert.ok(!fs.existsSync(path.join(root, 'pending.json')));
  const backup = out.backup;
  assert.equal(read(backup, 'files/machines.json').machines[0].id, 'win');
  assert.equal(read(backup, 'files/rules.json').values.global['machines.hub'], 'win');
  assert.deepEqual(read(backup, 'record.json').moves, out.moves);
  assert.match(log.join('\n'), /win → mia, agent → mac_book, home → de/);
  // A second start: nothing to do.
  const again = await renameMachinesAtStart({ dataDir: dir, secrets, now: () => NOW + 1 });
  assert.deepEqual(again.moves, []);
  assert.equal(fs.readdirSync(root).length, 1);
});
