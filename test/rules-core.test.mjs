import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineRule, t } from '../src/rules/define.js';
import { Registry } from '../src/rules/registry.js';
import { RuleStore, SCHEMA_VERSION } from '../src/rules/store.js';
import { createRegistry } from '../src/rules/catalog/index.js';

const gap = defineRule({
  id: 'studio.launch.gapMs', title: 'Gap between Studio launches', group: 'launches',
  type: t.duration('ms', { min: 0 }), default: 15000, scopes: ['global', 'machine'], safetyRail: true,
  why: 'Two Studios starting together sign your Roblox account out.',
  agentText: 'Waiting {remaining} s before this launch.',
});
const copies = defineRule({
  id: 'testCopies.max', title: 'Test copies at once', group: 'playtests',
  type: t.number({ min: 1, nullable: true }), default: null, scopes: ['machine'],
  why: 'Caps how many throwaway copies a machine runs.',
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

test('schema 8 -> 9: playtests.queue.idleTurnMinutes values are dropped at every scope (no alias: testCopies.idleCloseMinutes keeps its own), backed up and recorded (the user, 2026-12-10)', () => {
  const dir = tmp();
  const old = { schemaVersion: 8, migrations: [], values: {
    global: { 'playtests.queue.idleTurnMinutes': 30, 'testCopies.idleCloseMinutes': 15 },
    machines: { mac: { 'playtests.queue.idleTurnMinutes': 5, 'testCopies.idleCloseMinutes': 20 } },
  } };
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify(old));
  const s = new RuleStore(dir, createRegistry());
  assert.equal(s.registry.get('testCopies.idleCloseMinutes'), 15);
  assert.equal(s.registry.get('testCopies.idleCloseMinutes', { machine: 'mac' }), 20);
  assert.throws(() => s.registry.get('playtests.queue.idleTurnMinutes'), /unknown rule/);
  const file = JSON.parse(fs.readFileSync(path.join(dir, 'rules.json'), 'utf8'));
  assert.equal(file.schemaVersion, SCHEMA_VERSION);
  assert.deepEqual(file.values, { global: { 'testCopies.idleCloseMinutes': 15 }, machines: { mac: { 'testCopies.idleCloseMinutes': 20 } } });
  const backup = path.join(dir, 'rules.json.v8.bak');
  assert.deepEqual(JSON.parse(fs.readFileSync(backup, 'utf8')), old);
  assert.deepEqual(file.migrations.map((m) => [m.from, m.to, m.backup]), [[8, 9, backup], [9, 10, backup], [10, 11, backup], [11, 12, backup], [12, 13, backup], [13, 14, backup], [14, 15, backup]], 'a schema 8 file takes every later step in one load, one backup');
});

test("schema 12 -> 13: each machine's Playtests here became its Mode: on Playtest, off Developer; nothing saved keeps the default; a saved Mode wins (the user 2026-12-19)", () => {
  const dir = tmp();
  const old = { schemaVersion: 12, migrations: [], values: {
    machines: {
      mac: { 'playtests.allowed': true, 'testCopies.maxPerMachine': 4 },
      pc: { 'playtests.allowed': false },
      lap: { 'machines.label': 'Lap' },
      both: { 'playtests.allowed': false, 'machines.mode': 'both' },
    },
  } };
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify(old));
  const s = new RuleStore(dir, createRegistry());
  assert.equal(s.registry.get('machines.mode', { machine: 'mac' }), 'playtest');
  assert.equal(s.registry.get('machines.mode', { machine: 'pc' }), 'developer');
  assert.equal(s.registry.get('machines.mode', { machine: 'lap' }), 'developer', 'the default off the hub');
  assert.equal(s.registry.get('machines.mode', { machine: 'both' }), 'both');
  assert.throws(() => s.registry.get('playtests.allowed', { machine: 'mac' }), /unknown rule/);
  const file = JSON.parse(fs.readFileSync(path.join(dir, 'rules.json'), 'utf8'));
  assert.deepEqual(file.values.machines, {
    mac: { 'testCopies.maxPerMachine': 4, 'machines.mode': 'playtest' },
    pc: { 'machines.mode': 'developer' },
    lap: { 'machines.label': 'Lap' },
    both: { 'machines.mode': 'both' },
  });
  assert.deepEqual(file.migrations.map((m) => [m.from, m.to]), [[12, 13], [13, 14], [14, 15]]);
});
