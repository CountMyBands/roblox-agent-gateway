// The rules store: saved values survive a bad moment and every older file
// version; and the hub machine's own defaults (hubDefault), under every stored
// value.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineRule, t } from '../src/rules/define.js';
import { Registry } from '../src/rules/registry.js';
import { RuleStore, SCHEMA_VERSION } from '../src/rules/store.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { openPlaceHere } from '../src/core/machineMode.js';
import { startGateway, mockMachine } from './helpers.mjs';

const gap = defineRule({
  id: 'studio.launch.gapMs', title: 'Gap between Studio launches', group: 'launches',
  type: t.duration('ms', { min: 0 }), default: 15000, scopes: ['global', 'machine'], safetyRail: true,
  why: 'Two Studios starting together sign your Roblox account out.',
  agentText: 'Waiting {remaining} s before this launch.',
});

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rules-'));

test('a failed existence probe cannot hide saved rules', (t) => {
  const dir = tmp();
  const file = path.join(dir, 'rules.json');
  new RuleStore(dir, new Registry([gap])).set({ rule: gap.id, value: 9000, by: 'test' });
  const exists = fs.existsSync;
  t.mock.method(fs, 'existsSync', (name) => name === file ? false : exists(name));
  assert.equal(new RuleStore(dir, new Registry([gap])).registry.get(gap.id), 9000);
});

test("15 -> 16: agents open places where playtests go, not on the PCs people work on (the hub, Developer), and always have a machine left; a place closed to agents somewhere stays closed on the machines that newly take places (the user 2027-01-01)", () => {
  const load = (/** @type {*} */ values) => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify({ schemaVersion: 15, migrations: [], values }));
    return new RuleStore(dir, createRegistry()).registry;
  };
  const r = load({ global: { 'machines.hub': 'pc' }, machines: {
    pc: { 'machines.mode': 'developer', 'studio.launch.placesAgentsCantOpen': ['7'] }, mac: { 'machines.mode': 'playtest' }, lap: { 'machines.mode': 'developer' }, duo: { 'machines.mode': 'both' }, off: { 'machines.mode': 'off' },
  } });
  const takers = (/** @type {*} */ reg, /** @type {string[]} */ ids) => ids.filter((machine) => openPlaceHere(reg, machine));
  assert.deepEqual(takers(r, ['pc', 'mac', 'lap', 'duo', 'off']), ['mac', 'duo']);
  assert.deepEqual(['pc', 'mac', 'lap'].map((machine) => r.get('studio.launch.placesAgentsCantOpen', { machine })), [['7'], ['7'], []], 'only a machine that newly takes places gets the list');
  assert.equal(load({ global: { 'machines.hub': 'pc' }, machines: { pc: {} } }).get('studio.launch.agentsMayOpen', { machine: 'pc' }), true, 'one PC: agents still have a place to work');
  const hubIs = (/** @type {*} */ machines) => takers(load({ global: { 'machines.hub': 'pc' }, machines }), Object.keys(machines));
  assert.deepEqual(hubIs({ pc: { 'machines.mode': 'developer' }, lap: { 'machines.mode': 'developer' }, new: {} }), ['lap', 'new'], 'every machine in Developer: the others take them, the hub does not');
  assert.deepEqual(hubIs({ pc: { 'machines.mode': 'both' }, lap: { 'machines.mode': 'off' } }), ['pc'], 'every other machine Off: the hub');
});

test('a rules file of an old version takes every later step in one load, backed up first: dropped settings go, kept ones stay, Playtests here becomes Mode', () => {
  const dir = tmp();
  const old = { schemaVersion: 8, migrations: [], values: {
    global: { 'playtests.queue.idleTurnMinutes': 30, 'testCopies.idleCloseMinutes': 15 },
    machines: {
      mac: { 'playtests.queue.idleTurnMinutes': 5, 'testCopies.idleCloseMinutes': 20, 'playtests.allowed': true },
      pc: { 'playtests.allowed': false },
      lap: { 'machines.label': 'Lap' },
      both: { 'playtests.allowed': false, 'machines.mode': 'both' },
    },
  } };
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify(old));
  const { registry } = new RuleStore(dir, createRegistry());
  const file = JSON.parse(fs.readFileSync(path.join(dir, 'rules.json'), 'utf8'));
  assert.equal(file.schemaVersion, SCHEMA_VERSION);
  assert.deepEqual(file.values, {
    global: { 'testCopies.idleCloseMinutes': 15 },
    machines: {
      mac: { 'testCopies.idleCloseMinutes': 20, 'machines.mode': 'playtest' },
      pc: { 'machines.mode': 'developer' },
      lap: { 'machines.label': 'Lap' },
      both: { 'machines.mode': 'both' },
    },
  }, 'on is Playtest, off Developer; a saved Mode wins');
  assert.equal(registry.get('testCopies.idleCloseMinutes', { machine: 'mac' }), 20);
  assert.equal(registry.get('machines.mode', { machine: 'mac' }), 'playtest');
  assert.equal(registry.get('machines.mode', { machine: 'lap' }), 'developer', 'the default off the hub');
  for (const gone of ['playtests.queue.idleTurnMinutes', 'playtests.allowed']) assert.throws(() => registry.get(gone), /unknown rule/);
  const backup = path.join(dir, 'rules.json.v8.bak');
  assert.deepEqual(JSON.parse(fs.readFileSync(backup, 'utf8')), old);
  assert.deepEqual(file.migrations.map((m) => [m.from, m.to, m.backup]), Array.from({ length: SCHEMA_VERSION - 8 }, (_, i) => [8 + i, 9 + i, backup]), 'every step recorded, one backup');
});

test("the hub takes playtests by default, one copy at a time; another machine doesn't; a stored value wins", async () => {
  const reg = createRegistry();
  assert.equal(reg.def('machines.mode').hubDefault, 'both');
  assert.equal(reg.def('testCopies.maxPerMachine').hubDefault, 1);
  const g = await startGateway([mockMachine('win'), mockMachine('mac')], { mode: 'full' });
  try {
    const hub = g.gw.router.hub();
    const other = hub === 'win' ? 'mac' : 'win';
    assert.equal(g.gw.rules.get('machines.mode', { machine: hub }), 'both');
    assert.equal(g.gw.rules.get('testCopies.maxPerMachine', { machine: hub }), 1);
    assert.equal(g.gw.rules.get('machines.mode', { machine: other }), 'developer');
    assert.equal(g.gw.rules.get('testCopies.maxPerMachine', { machine: other }), 3);
    assert.deepEqual(g.gw.router.playtestMachines(), [hub]);
    const settings = (await g.api('GET', '/settings')).body;
    const allowed = settings.rules.find((/** @type {*} */ x) => x.id === 'machines.mode');
    assert.equal(allowed.hubDefault, 'both');
    assert.deepEqual(allowed.machines[hub], { value: 'both', from: 'hub default', changed: false });
    // Stored off (as an install that turned it off): stays off.
    const off = await g.api('POST', '/settings', { rule: 'machines.mode', scope: 'machine', target: hub, value: 'developer' });
    assert.equal(off.status, 200, JSON.stringify(off.body));
    assert.equal(g.gw.rules.get('machines.mode', { machine: hub }), 'developer');
    assert.deepEqual(g.gw.router.playtestMachines(), []);
    assert.deepEqual(g.gw.router.openPlaceMachines(), [hub, other], 'Developer on both');
    // Playtest: copies, and places as the switch says; Off: neither.
    await g.api('POST', '/settings', { rule: 'machines.mode', scope: 'machine', target: hub, value: 'playtest' });
    await g.api('POST', '/settings', { rule: 'machines.mode', scope: 'machine', target: other, value: 'off' });
    assert.deepEqual([g.gw.router.playtestMachines(), g.gw.router.openPlaceMachines()], [[hub], [hub]]);
  } finally { await g.close(); }
});
