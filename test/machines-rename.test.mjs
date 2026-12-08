// Machine ids from names and renames (MACHINES_ID_FROM_NAME, MACHINES_RENAME_AT_START, MACHINES_FORMER_ID_DAYS,
// MACHINES_ID_UNIQUE): the id rule, the start's migration of every file keyed by id (old data → new data), a start
// that stopped part-way, old ids as aliases in agents' calls, and names whose id another machine has.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { idFromName, formerId } from '../src/machines/machineId.js';
import { plannedRenames, renameMachinesAtStart, moveIds } from '../src/machines/rename.js';
import { nameFrom, nameFromHost } from '../src/machines/registry.js';
import { MemorySecretStore } from '../src/secrets/memory.js';
import { MACHINES_FORMER_ID_DAYS } from '../src/constants/machines.js';
import { thisPc } from '../app/shell.js';
import { mockMachine, startGateway, textOf, tmpDir } from './helpers.mjs';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-07T12:00:00Z');
const write = (dir, rel, data) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), typeof data === 'string' ? data : `${JSON.stringify(data, null, 2)}\n`); };
const read = (dir, rel) => JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8'));
const lines = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

test('an id is the name in lower snake_case: capitals split words, brackets are left out', () => {
  const cases = {
    MIA: 'mia', MacBook: 'mac_book', DE: 'de', EDU: 'edu', a second user: 'igloo',
    "Second PC (SSH)": 'igloos_pc', 'Windows PC (local)': 'windows_pc', "MacBook Pro": 'alexs_mac_book_pro',
    USBDrive: 'usb_drive', PC2: 'pc2', '10.0.0.7': '10_0_0_7', 'Zoë’s Mac': 'zoes_mac', 'home-pc': 'home_pc',
    '(SSH)': 'ssh', '!!!': '', '  --Igloo_PC!! ': 'igloo_pc', 'mac_book': 'mac_book',
  };
  for (const [name, id] of Object.entries(cases)) assert.equal(idFromName(name), id, name);
  assert.equal(idFromName('x'.repeat(80)).length, 32);
  // New machines are named the same way.
  assert.equal(nameFrom("MacBook Pro"), 'alexs_mac_book_pro');
  assert.equal(nameFromHost('macbook.tailnet.ts.net'), 'macbook');
  assert.equal(nameFromHost('100.101.7.9'), '100_101_7_9');
  // The first machine is named after the computer, nothing hard-coded.
  assert.deepEqual([thisPc('win32', 'DESKTOP-7Q2.lan').id, thisPc('win32', 'DESKTOP-7Q2.lan').label], ['desktop_7_q2', 'DESKTOP-7Q2']);
  assert.equal(thisPc('darwin', 'Alexs-MacBook-Pro.local').id, 'alexs_mac_book_pro');
  assert.equal(thisPc('win32', '').id, 'pc');
});

test('the plan: each machine to its wanted id; a taken id, a shared wish or a live old id keeps it where it is', () => {
  const machines = [
    { id: 'win', label: 'Windows PC (local)' }, { id: 'agent', label: 'x' }, { id: 'home', label: '' }, { id: 'edu', label: 'edu' },
    { id: 'pc', label: '' }, { id: 'lap', label: '', formerIds: [{ id: 'old_lap', until: new Date(NOW + DAY).toISOString() }, { id: 'gone', until: new Date(NOW - DAY).toISOString() }] },
  ];
  const values = { machines: {
    win: { 'machines.label': 'MIA' }, agent: { 'machines.label': 'MacBook' }, home: { 'machines.label': 'DE', 'machines.id': 'Den Box' },
    edu: { 'machines.label': 'EDU' }, pc: { 'machines.label': 'Old Lap' }, lap: { 'machines.label': 'Gone' },
  } };
  const plan = plannedRenames(machines, { values }, NOW);
  assert.deepEqual(plan.moves, [{ from: 'win', to: 'mia' }, { from: 'agent', to: 'mac_book' }, { from: 'home', to: 'den_box' }, { from: 'lap', to: 'gone' }]);
  // 'old_lap' is lap's old id, still in use; lap's 'gone' is past its time, so lap may take it back.
  assert.equal(plan.skipped.length, 1);
  assert.equal(plan.skipped[0].from, 'pc');
  assert.match(plan.skipped[0].why, /would be id old_lap, which lap uses/);
  // Two machines wanting one id: neither moves.
  const both = plannedRenames([{ id: 'a', label: 'Box' }, { id: 'b', label: 'box' }], {}, NOW);
  assert.deepEqual(both.moves, []);
  assert.equal(both.skipped.length, 2);
  // A machine named the same as another's id: refused.
  assert.deepEqual(plannedRenames([{ id: 'mia', label: '' }, { id: 'x', label: 'MIA' }], {}, NOW).moves, []);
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
    { id: 'agent', label: "MacBook (SSH)", enabled: true, transport: { kind: 'ssh', command: 'ssh', args: [], env: {} } },
    { id: 'igloo', label: "Second PC (SSH)", enabled: true, transport: { kind: 'ssh', command: 'ssh', args: [], env: {} } },
    { id: 'home', label: 'home', enabled: true, transport: { kind: 'ssh', command: 'ssh', args: [], env: {} } },
    { id: 'edu', label: 'edu', enabled: true, transport: { kind: 'ssh', command: 'ssh', args: [], env: {} } },
  ] });
  write(dir, 'rules.json', { schemaVersion: 8, values: {
    global: { 'machines.hub': 'win', 'playtests.order': ['agent', 'home', 'edu'], 'tools.disabled': ['x'] },
    machines: {
      win: { 'machines.label': 'MIA', 'playtests.allowed': false },
      agent: { 'machines.label': 'MacBook', 'testCopies.maxPerMachine': 4 },
      igloo: { 'machines.label': 'a second user' },
      home: { 'machines.label': 'DE' }, edu: { 'machines.label': 'EDU' },
    },
  }, migrations: [] });
  write(dir, 'rules-history.jsonl', [
    { rule: 'machines.label', scope: 'machine', target: 'win', to: 'MIA', by: 'dashboard', at: 't' },
    { rule: 'machines.hub', scope: 'global', from: null, to: 'win', by: 'dashboard', at: 't' },
    { rule: 'playtests.order', scope: 'global', to: ['agent', 'home'], by: 'dashboard', at: 't' },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  write(dir, 'sign-in.json', { machines: { agent: { state: 'signed_in', label: "MacBook (SSH)" }, home: { state: 'signed_in', label: 'home' } } });
  write(dir, 'studio-mcp.json', { machines: { win: { userId: '1' }, agent: { userId: '2' } } });
  write(dir, 'rojo-plugin-updates.json', { schemaVersion: 1, machines: { win: { build: 'b' }, edu: { build: 'b' } } });
  write(dir, 'test-copies.json', { copies: [{ machine: 'agent', target: 'agent:52851592-9ec5', kind: 'test' }] });
  write(dir, 'launches.json', JSON.stringify({ records: [{ machine: 'home', targetStudioId: 'home:abc-1', message: 'opened on home' }] }));
  write(dir, 'playtest-runs.json', { runs: [{ id: 'r1', copies: ['agent:1', 'home:2'] }], answers: { run_1: { copies: [{ target_studio_id: 'agent:1' }], handed_on: ['home:2'], kept_warm: ['agent:1'] } } });
  write(dir, 'rojo-leases.json', { schemaVersion: 1, leases: [{ project: 'p', studioId: 'win:78ed', machine: 'win', by: 'agent', link: 'thisPC' }] });
  write(dir, 'uploads/requests.json', { items: [{ target: 'win:1', project: { machine: 'win', target: 'win:1' }, approvedBy: 'igloo', decidedBy: 'agent', cancelledBy: { by: 'agent' } }] });
  write(dir, 'history.jsonl', `${JSON.stringify({ machine: 'agent', studio: 'agent:9', tool: 'x' })}\nnot json\n${JSON.stringify({ tool: 'y' })}\n`);
  write(dir, 'logs/rojo-sync.jsonl', `${JSON.stringify({ machine: 'win', detail: { holderMachine: 'agent', window: 'win:1', previousBy: 'agent' }, summary: 'win:1 kept' })}\n`);
  write(dir, 'history.jsonl.old', `${JSON.stringify({ machine: 'agent' })}\n`);
  write(dir, 'home/.rag/client.json', { token: 't', device: 'win', routes: [] });
}

test('the start moves everything keyed by an old id, keeps a backup, and does nothing the second time', async () => {
  const dir = tmpDir();
  liveLike(dir);
  const secrets = new MemorySecretStore();
  for (const m of ['win', 'agent', 'igloo', 'home', 'edu']) {
    await secrets.set(`devices.token.${m}.aa${m}`, m);
    await secrets.set(`rojo:plugin:${m}.bb${m}`, m);
  }
  await secrets.set('gateway.adminToken', 'keep');
  const log = [];
  const out = await renameMachinesAtStart({ dataDir: dir, secrets, now: () => NOW, home: path.join(dir, 'home'), log: (l) => log.push(l) });
  assert.deepEqual(out.moves, [{ from: 'win', to: 'mia' }, { from: 'agent', to: 'mac_book' }, { from: 'home', to: 'de' }]);
  assert.deepEqual(out.failed, []);
  // The machines file: new ids, the old one kept for agents for MACHINES_FORMER_ID_DAYS.
  const ms = read(dir, 'machines.json').machines;
  assert.deepEqual(ms.map((m) => m.id), ['mia', 'mac_book', 'igloo', 'de', 'edu']);
  assert.deepEqual(ms[0].formerIds, [{ id: 'win', until: new Date(NOW + MACHINES_FORMER_ID_DAYS * DAY).toISOString() }]);
  assert.equal(ms[2].formerIds, undefined, 'a second user is named a second user: no rename, no alias');
  assert.equal(ms[0].label, 'Windows PC (local)', 'labels are left as typed');
  // rules.json: each machine's values, the hub and machine lists.
  const rv = read(dir, 'rules.json').values;
  assert.deepEqual(Object.keys(rv.machines), ['mia', 'mac_book', 'igloo', 'de', 'edu']);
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
  assert.deepEqual(Object.keys(read(dir, 'rojo-plugin-updates.json').machines), ['mia', 'edu']);
  assert.deepEqual(read(dir, 'test-copies.json').copies[0], { machine: 'mac_book', target: 'mac_book:52851592-9ec5', kind: 'test' });
  assert.equal(fs.readFileSync(path.join(dir, 'launches.json'), 'utf8'), JSON.stringify({ records: [{ machine: 'de', targetStudioId: 'de:abc-1', message: 'opened on home' }] }), 'a compact file stays compact');
  const runs = read(dir, 'playtest-runs.json');
  assert.deepEqual(runs.runs[0].copies, ['mac_book:1', 'de:2']);
  assert.deepEqual(runs.answers.run_1, { copies: [{ target_studio_id: 'mac_book:1' }], handed_on: ['de:2'], kept_warm: ['mac_book:1'] });
  assert.deepEqual(read(dir, 'rojo-leases.json').leases[0], { project: 'p', studioId: 'mia:78ed', machine: 'mia', by: 'agent', link: 'thisPC' });
  assert.deepEqual(read(dir, 'uploads/requests.json').items[0], { target: 'mia:1', project: { machine: 'mia', target: 'mia:1' }, approvedBy: 'igloo', decidedBy: 'agent', cancelledBy: { by: 'agent' } });
  assert.deepEqual(lines(dir, 'logs/rojo-sync.jsonl')[0], { machine: 'mia', detail: { holderMachine: 'mac_book', window: 'mia:1', previousBy: 'agent' }, summary: 'win:1 kept' });
  const hist = fs.readFileSync(path.join(dir, 'history.jsonl'), 'utf8').split('\n');
  assert.deepEqual(JSON.parse(hist[0]), { machine: 'mac_book', studio: 'mac_book:9', tool: 'x' });
  assert.equal(hist[1], 'not json', 'a line that is not JSON stays');
  assert.match(fs.readFileSync(path.join(dir, 'history.jsonl.old'), 'utf8'), /"agent"/, 'old history files are left alone');
  assert.equal(read(dir, 'home/.rag/client.json').device, 'mia');
  // Secrets: device tokens and plugin secrets under the new names, their values the new id.
  const names = (await secrets.names()).sort();
  assert.deepEqual(names, ['devices.token.de.aahome', 'devices.token.edu.aaedu', 'devices.token.igloo.aaigloo', 'devices.token.mac_book.aaagent', 'devices.token.mia.aawin',
    'gateway.adminToken', 'rojo:plugin:de.bbhome', 'rojo:plugin:edu.bbedu', 'rojo:plugin:igloo.bbigloo', 'rojo:plugin:mac_book.bbagent', 'rojo:plugin:mia.bbwin']);
  assert.equal(await secrets.get('devices.token.mia.aawin'), 'mia');
  // The backup: every changed file as it was, and the record; no journal left.
  const root = path.join(dir, 'machine-renames');
  assert.ok(!fs.existsSync(path.join(root, 'pending.json')));
  const backup = out.backup;
  assert.equal(read(backup, 'files/machines.json').machines[0].id, 'win');
  assert.equal(read(backup, 'files/rules.json').values.global['machines.hub'], 'win');
  assert.equal(read(backup, 'files/~/.rag/client.json').device, 'win');
  assert.deepEqual(read(backup, 'record.json').moves, out.moves);
  assert.match(log.join('\n'), /win → mia, agent → mac_book, home → de/);
  // A second start: nothing to do.
  const again = await renameMachinesAtStart({ dataDir: dir, secrets, now: () => NOW + 1, home: path.join(dir, 'home') });
  assert.deepEqual(again.moves, []);
  assert.equal(fs.readdirSync(root).length, 1);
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
  const out = await renameMachinesAtStart({ dataDir: dir, secrets, now: () => NOW + DAY, home: path.join(dir, 'home') });
  assert.deepEqual(out.moves, [{ from: 'win', to: 'mia' }]);
  assert.deepEqual(read(dir, 'machines.json').machines.map((m) => m.id), ['mia', 'agent', 'igloo', 'home', 'edu']);
  assert.equal(read(dir, 'machines.json').machines[0].formerIds[0].until, new Date(NOW + MACHINES_FORMER_ID_DAYS * DAY).toISOString(), 'the alias counts from the first try');
  assert.deepEqual(read(dir, 'sign-in.json'), { machines: { mia: { state: 'signed_in' } } });
  assert.equal(read(dir, 'rules.json').values.global['machines.hub'], 'mia');
  assert.deepEqual(await secrets.names('devices.token.'), ['devices.token.mia.aa']);
  assert.ok(!fs.existsSync(path.join(dir, 'machine-renames', 'pending.json')));
  // The next start plans the rest.
  const next = await renameMachinesAtStart({ dataDir: dir, secrets, now: () => NOW + DAY, home: path.join(dir, 'home') });
  assert.deepEqual(next.moves, [{ from: 'agent', to: 'mac_book' }, { from: 'home', to: 'de' }]);
});

test('renaming back to an old id drops that alias; formerId finds who an old id belongs to', () => {
  const until = new Date(NOW + DAY).toISOString();
  const backends = [{ id: 'mia', machine: { formerIds: [{ id: 'win', until }] } }, { id: 'pc', machine: {} }];
  assert.deepEqual(formerId(backends, 'win', NOW), { id: 'mia', live: true, until });
  assert.deepEqual(formerId(backends, 'win', NOW + 2 * DAY), { id: 'mia', live: false, until });
  assert.equal(formerId(backends, 'mia', NOW), null);
  assert.equal(formerId(backends, 'nope', NOW), null);
});

test('agents: an old id reaches the renamed machine and the answer says the new id; past its time it is refused, naming it', async (t) => {
  const until = new Date(Date.now() + DAY).toISOString();
  const g = await startGateway([
    mockMachine('mia', {}, { formerIds: [{ id: 'win', until }, { id: 'pc', until: new Date(Date.now() - DAY).toISOString() }] }),
    mockMachine('mac_book', { MOCK_STUDIOS: '[{"id":"gamma","name":"Gamma"}]' }, { formerIds: [{ id: 'agent', until }] }),
  ]);
  t.after(() => g.close());
  const a = await g.call('get_studio_state', { target_studio_id: 'win:alpha', intent: 'Check the mode' });
  assert.equal(a.isError, false, textOf(a));
  assert.match(textOf(a), /Machine: mia\n- Studio: alpha/);
  assert.match(textOf(a), new RegExp(`Machine 'win' is now 'mia'\\. Use 'mia': the old id stops working on ${until.slice(0, 10)}\\.`));
  const b = await g.call('get_studio_state', { target_studio_id: 'mia:alpha', intent: 'Check the mode' });
  assert.doesNotMatch(textOf(b), /is now/, 'the new id: no note');
  const c = await g.call('get_studio_state', { target_studio_id: 'pc:alpha', intent: 'Check the mode' });
  assert.equal(c.isError, true);
  const refused = (await g.activity()).filter((e) => e.kind === 'decision' && /no machine is named 'pc'/.test(e.summary ?? ''));
  assert.match(refused.at(-1).summary, /renamed to 'mia'/);
  // The instructions say which machines were renamed.
  assert.match(g.client.getInstructions(), /Renamed machines: 'win' is now 'mia', 'agent' is now 'mac_book'\. The old ids still work until/);
  assert.equal(g.gw.router.resolveMachine('agent')?.id, 'mac_book');
  assert.equal(g.gw.router.resolveMachine('pc'), null, 'past its time, for agents');
  assert.equal(g.gw.router.resolveMachine('pc', { any: true })?.id, 'mia', 'a token-proven plugin or app: always');
});

test('renaming a machine: the id follows the name at the next start; a taken id or a live old id is refused', async (t) => {
  const until = new Date(Date.now() + DAY).toISOString();
  const g = await startGateway([mockMachine('mia', {}, { formerIds: [{ id: 'win', until }] }), mockMachine('agent')], { waitConnected: false });
  t.after(() => g.close());
  const reg = g.gw.adding.registry;
  assert.deepEqual(reg.previewId('agent', { label: 'MacBook' }), { id: 'agent', nextId: 'mac_book', taken: null });
  const r = reg.rename('agent', { label: 'MacBook', by: 'test' });
  assert.deepEqual({ ...r, aliases: undefined }, { ok: true, id: 'agent', label: 'MacBook', nextId: 'mac_book', pending: true, restart: true, aliases: undefined });
  assert.equal(g.gw.backends.has('agent'), true, 'nothing changes until the next start');
  // Its own old id, another machine's id or old id in use: refused, with what to do.
  assert.throws(() => reg.rename('agent', { label: 'MIA', by: 'test' }), (e) => e.status === 409 && e.reason === 'machines.MACHINES_ID_UNIQUE' && /'MIA' would be id mia, which mia uses/.test(e.message));
  assert.throws(() => reg.rename('agent', { id: 'win', by: 'test' }), (e) => e.status === 409);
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
  assert.deepEqual(s.body.ids.agent, { next: 'big_box', formerIds: [] });
  assert.deepEqual(s.body.ids.mia.formerIds, [{ id: 'win', until }]);
  const pv = await g.api('GET', '/machines/agent/id?label=Mac%20Book');
  assert.equal(pv.body.nextId, 'big_box', 'a set id wins over the name');
  // A new machine never takes a live old id.
  assert.equal(reg.freeName('win'), 'win_2');
});
