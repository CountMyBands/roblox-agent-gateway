// Machine ids from names and renames (MACHINES_ID_FROM_NAME, MACHINES_RENAME_AT_START, MACHINES_OLD_ID_REFUSED,
// MACHINES_ID_UNIQUE): the id rule, the start's migration of every file keyed by id (old data → new data), a start
// that stopped part-way, old ids refused in agents' calls (naming the new one), and names whose id another machine has.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { renameMachinesAtStart } from '../src/machines/rename.js';
import { MemorySecretStore } from '../src/secrets/memory.js';
import { tmpDir } from './helpers.mjs';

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
