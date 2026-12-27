// Machine ids from names and renames (MACHINES_ID_FROM_NAME, MACHINES_RENAME_AT_START, MACHINES_OLD_ID_REFUSED,
// MACHINES_ID_UNIQUE): the id rule, the start's migration of every file keyed by id (old data → new data), a start
// that stopped part-way, old ids refused in agents' calls (naming the new one), and names whose id another machine has.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { idFromName, formerId } from '../src/machines/machineId.js';
import { plannedRenames, renameMachinesAtStart, moveIds, moveRuleIds } from '../src/machines/rename.js';
import { nameFrom, nameFromHost } from '../src/machines/registry.js';
import { MemorySecretStore } from '../src/secrets/memory.js';
import { thisPc } from '../app/shell.js';
import { mockMachine, startGateway, textOf, tmpDir } from './helpers.mjs';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-07T12:00:00Z');
const write = (dir, rel, data) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), typeof data === 'string' ? data : `${JSON.stringify(data, null, 2)}\n`); };
const read = (dir, rel) => JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8'));
const lines = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

test('an id is the name in lower snake_case: capitals split words, brackets are left out', () => {
  const cases = {
    MIA: 'mia', MacBook: 'mac_book', DE: 'de', EDU: 'edu', Kim: 'kim',
    "Kim's PC (SSH)": 'kims_pc', 'Windows PC (local)': 'windows_pc', "Alex's MacBook Pro": 'alexs_mac_book_pro',
    USBDrive: 'usb_drive', PC2: 'pc2', '10.0.0.7': '10_0_0_7', 'Zoë’s Mac': 'zoes_mac', 'home-pc': 'home_pc',
    '(SSH)': 'ssh', '!!!': '', '  --Kim_PC!! ': 'kim_pc', 'mac_book': 'mac_book',
  };
  for (const [name, id] of Object.entries(cases)) assert.equal(idFromName(name), id, name);
  assert.equal(idFromName('x'.repeat(80)).length, 32);
  // New machines are named the same way.
  assert.equal(nameFrom("Alex's MacBook Pro"), 'alexs_mac_book_pro');
  assert.equal(nameFromHost('macbook.tailnet.ts.net'), 'macbook');
  assert.equal(nameFromHost('100.101.7.9'), '100_101_7_9');
  // The first machine is named after the computer, nothing hard-coded.
  assert.deepEqual([thisPc('win32', 'DESKTOP-7Q2.lan').id, thisPc('win32', 'DESKTOP-7Q2.lan').label], ['desktop_7_q2', 'DESKTOP-7Q2']);
  assert.equal(thisPc('darwin', 'Alexs-MacBook-Pro.local').id, 'alexs_mac_book_pro');
  assert.equal(thisPc('win32', '').id, 'pc');
});

test('the plan: each machine to its wanted id; a taken id or a shared wish keeps it where it is; an old id is free', () => {
  const machines = [
    { id: 'win', label: 'Windows PC (local)' }, { id: 'agent', label: 'x' }, { id: 'home', label: '' }, { id: 'edu', label: 'edu' },
    { id: 'pc', label: '' }, { id: 'lap', label: '', formerIds: [{ id: 'old_lap', at: new Date(NOW - DAY).toISOString() }, { id: 'gone', at: new Date(NOW - DAY).toISOString() }] },
  ];
  const values = { machines: {
    win: { 'machines.label': 'MIA' }, agent: { 'machines.label': 'MacBook' }, home: { 'machines.label': 'DE', 'machines.id': 'Den Box' },
    edu: { 'machines.label': 'EDU' }, pc: { 'machines.label': 'Old Lap' }, lap: { 'machines.label': 'Gone' },
  } };
  const plan = plannedRenames(machines, { values }, NOW);
  // 'old_lap' is lap's old id: it stopped working at lap's rename, so pc may take it; lap may take 'gone' back.
  assert.deepEqual(plan.moves, [{ from: 'win', to: 'mia' }, { from: 'agent', to: 'mac_book' }, { from: 'home', to: 'den_box' }, { from: 'pc', to: 'old_lap' }, { from: 'lap', to: 'gone' }]);
  assert.deepEqual(plan.skipped, []);
  const taken = plannedRenames([{ id: 'a', label: 'b' }, { id: 'b', label: 'b' }], {}, NOW);
  assert.match(taken.skipped[0].why, /would be id b, which b uses/);
  // Two machines wanting one id: neither moves.
  const both = plannedRenames([{ id: 'a', label: 'Box' }, { id: 'b', label: 'box' }], {}, NOW);
  assert.deepEqual(both.moves, []);
  assert.equal(both.skipped.length, 2);
  // A machine named the same as another's id: refused.
  assert.deepEqual(plannedRenames([{ id: 'mia', label: '' }, { id: 'x', label: 'MIA' }], {}, NOW).moves, []);
});

test('renaming to a removed id keeps the moving machine’s settings in either file order', () => {
  const own = { 'machines.id': 'agent', 'machines.mode': 'developer' };
  const map = new Map([['win', 'agent']]);
  for (const machines of [{ agent: {}, win: own }, { win: own, agent: {} }]) {
    assert.deepEqual(moveRuleIds({ values: { machines } }, map).values.machines, { agent: own });
  }
  const moved = { 'machines.mode': 'playtest' };
  assert.deepEqual(moveRuleIds({ values: { machines: { win: own, agent: moved } } }, map).values.machines, { agent: moved });
});

test('only machine fields move: a role named like a machine stays', () => {
  const map = new Map([['agent', 'mac_book'], ['win', 'mia']]);
  const v = {
    leases: [{ machine: 'agent', studioId: 'agent:1-2', by: 'agent', label: 'agent' }],
    machines: { agent: { label: 'agent' }, win: 1 }, playtestMachines: ['agent', 'other'], text: 'win: hello', cancelledBy: { by: 'agent' },
    detail: { holderMachine: 'win', window: 'win:abc', previousBy: 'agent' }, approvedBy: 'agent', hub: 'win', url: 'win://x',
  };
  assert.deepEqual(moveIds(v, map), {
    leases: [{ machine: 'mac_book', studioId: 'mac_book:1-2', by: 'agent', label: 'agent' }],
    machines: { mac_book: { label: 'agent' }, mia: 1 }, playtestMachines: ['mac_book', 'other'], text: 'win: hello', cancelledBy: { by: 'agent' },
    detail: { holderMachine: 'mia', window: 'mia:abc', previousBy: 'agent' }, approvedBy: 'mac_book', hub: 'mia', url: 'win://x',
  });
  const same = { a: ['x'], b: { c: 'agentx' } };
  assert.equal(moveIds(same, map), same, 'nothing moved: the same object');
});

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

test('an unreadable journal or rules file never starts a different rename', async () => {
  for (const file of ['machine-renames/pending.json', 'rules.json']) {
    const dir = tmpDir();
    write(dir, 'machines.json', [{ id: 'win', label: 'Agent' }]);
    write(dir, file, '{broken');
    const log = [];
    const out = await renameMachinesAtStart({ dataDir: dir, log: (line) => log.push(line) });
    assert.deepEqual(out.moves, []);
    assert.match(log[0], /will not overwrite/);
    assert.equal(fs.readFileSync(path.join(dir, file), 'utf8'), '{broken');
    assert.equal(read(dir, 'machines.json')[0].id, 'win');
  }
});

test('a start that stopped part-way finishes the same renames from its journal', async () => {
  const dir = tmpDir();
  liveLike(dir);
  // The journal is written, and sign-in.json and the secrets already moved; nothing else.
  write(dir, 'machine-renames/pending.json', { stamp: 's1', at: NOW, moves: [{ from: 'win', to: 'mia' }] });
  write(dir, 'sign-in.json', { machines: { mia: { state: 'signed_in' } } });
  const secrets = new MemorySecretStore();
  await secrets.set('devices.token.mia.aa', 'mia');
  // Labels changed since: the journal's renames are finished, not new ones planned.
  const out = await renameMachinesAtStart({ dataDir: dir, secrets, now: () => NOW + DAY });
  assert.deepEqual(out.moves, [{ from: 'win', to: 'mia' }]);
  assert.deepEqual(read(dir, 'machines.json').machines.map((m) => m.id), ['mia', 'agent', 'kim', 'home', 'edu']);
  assert.equal(read(dir, 'machines.json').machines[0].formerIds[0].id, 'win');
  assert.deepEqual(read(dir, 'sign-in.json'), { machines: { mia: { state: 'signed_in' } } });
  assert.equal(read(dir, 'rules.json').values.global['machines.hub'], 'mia');
  assert.deepEqual(await secrets.names('devices.token.'), ['devices.token.mia.aa']);
  assert.ok(!fs.existsSync(path.join(dir, 'machine-renames', 'pending.json')));
  // The next start plans the rest.
  const next = await renameMachinesAtStart({ dataDir: dir, secrets, now: () => NOW + DAY });
  assert.deepEqual(next.moves, [{ from: 'agent', to: 'mac_book' }, { from: 'home', to: 'de' }]);
});

test('formerId finds who an old id belongs to; a current id is never a former one', () => {
  const at = new Date(NOW).toISOString();
  const backends = [{ id: 'mia', machine: { formerIds: [{ id: 'win', at }] } }, { id: 'pc', machine: {} }];
  assert.deepEqual(formerId(backends, 'win'), { id: 'mia', at });
  assert.equal(formerId(backends, 'mia'), null);
  assert.equal(formerId(backends, 'nope'), null);
});

test("agents: an old id is refused at once with the new id, never routed (the user, 2026-12-08: 'if i change something i expect it to not work')", async (t) => {
  const at = new Date(Date.now() - 1000).toISOString();
  const g = await startGateway([
    mockMachine('mia', {}, { formerIds: [{ id: 'win', at }] }),
    mockMachine('mac_book', { MOCK_STUDIOS: '[{"id":"gamma","name":"Gamma"}]' }, { formerIds: [{ id: 'agent', at }] }),
  ]);
  t.after(() => g.close());
  const a = await g.call('get_studio_state', { target_studio_id: 'win:alpha', intent: 'Check the mode' });
  assert.equal(a.isError, true, textOf(a));
  assert.match(textOf(a), /Machine 'win' is now 'mia'\. The old id no longer works: use 'mia'/);
  assert.doesNotMatch(textOf(a), /Studio: alpha/, 'never routed to the machine');
  const m = await g.call('open_test_copy', { machine: 'agent', place: 'x', intent: 'Test' });
  assert.equal(m.isError, true);
  assert.match(textOf(m), /Machine 'agent' is now 'mac_book'/);
  const b = await g.call('get_studio_state', { target_studio_id: 'mia:alpha', intent: 'Check the mode' });
  assert.equal(b.isError, false, textOf(b));
  assert.doesNotMatch(textOf(b), /is now/, 'the new id: no note');
  assert.doesNotMatch(g.client.getInstructions(), /Renamed|still work/, 'the instructions say nothing about old ids');
  assert.equal(g.gw.router.resolveMachine('agent'), null, 'not for agents');
  assert.equal(g.gw.router.resolveMachine('agent', { any: true })?.id, 'mac_book', 'a token-proven plugin or app still connects and learns the new id');
});

test('renaming a machine: the id follows the name at the next start; a taken id is refused, an old id is free', async (t) => {
  const at = new Date(Date.now() - 1000).toISOString();
  const g = await startGateway([mockMachine('mia', {}, { formerIds: [{ id: 'win', at }] }), mockMachine('agent')], { waitConnected: false });
  t.after(() => g.close());
  const reg = g.gw.adding.registry;
  assert.deepEqual(reg.previewId('agent', { label: 'MacBook' }), { id: 'agent', nextId: 'mac_book', taken: null });
  const r = reg.rename('agent', { label: 'MacBook', by: 'test' });
  assert.deepEqual(r, { ok: true, id: 'agent', label: 'MacBook', nextId: 'mac_book', pending: true, restart: true });
  assert.equal(g.gw.backends.has('agent'), true, 'nothing changes until the next start');
  // Another machine's id: refused, with what to do. Another machine's old id is free (it no longer works).
  assert.throws(() => reg.rename('agent', { label: 'MIA', by: 'test' }), (e) => e.status === 409 && e.reason === 'machines.MACHINES_ID_UNIQUE' && /'MIA' would be id mia, which mia uses/.test(e.message));
  assert.equal(reg.previewId('agent', { id: 'win' }).taken, null);
  assert.throws(() => reg.rename('agent', { id: '!!', by: 'test' }), (e) => e.status === 400);
  // mia may take its own old id back.
  assert.equal(reg.rename('mia', { id: 'win', by: 'test' }).nextId, 'win');
  // An id typed by hand is made into an id; '' follows the name again.
  assert.equal(reg.rename('agent', { id: 'Mac Mini', by: 'test' }).nextId, 'mac_mini');
  assert.equal(reg.rename('agent', { id: '', by: 'test' }).nextId, 'mac_book');
  // The dashboard's settings: the same refusal, and each machine's next id for the live id beside the name field.
  const bad = await g.api('POST', '/settings', { rule: 'machines.label', scope: 'machine', target: 'agent', value: 'win' });
  assert.equal(bad.status, 409);
  assert.match(bad.body.error, /which mia uses/);
  const ok = await g.api('POST', '/settings', { rule: 'machines.id', scope: 'machine', target: 'agent', value: 'Big Box' });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.effective.value, 'big_box');
  const s = await g.api('GET', '/settings');
  assert.deepEqual(s.body.ids.agent, { next: 'big_box' });
  const pv = await g.api('GET', '/machines/agent/id?label=Mac%20Book');
  assert.equal(pv.body.nextId, 'big_box', 'a set id wins over the name');
  // A new machine never takes an id another machine is getting at the next start (mia takes 'win' back above).
  assert.equal(reg.freeName('win'), 'win_2');
});
