import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineRule, t } from '../src/rules/define.js';
import { Registry, RuleFixed } from '../src/rules/registry.js';
import { RuleLocked, RuleStore, SCHEMA_VERSION } from '../src/rules/store.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Decision, RuleRefusal } from '../src/rules/decision.js';

const gap = defineRule({
  id: 'studio.launch.gapMs', title: 'Gap between Studio launches', group: 'launches',
  type: t.duration('ms', { min: 0 }), default: 15000, scopes: ['machine'], safetyRail: true,
  why: 'Two Studios starting together sign your Roblox account out.',
  agentText: 'Waiting {remaining} s before this launch.',
});
const copies = defineRule({
  id: 'testCopies.max', title: 'Test copies at once', group: 'playtests',
  type: t.number({ min: 1, nullable: true }), default: null, scopes: ['machine'],
  why: 'Caps how many throwaway copies a machine runs.',
});

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rules-'));

test('defineRule refuses a rule without a reason or with a bad default', () => {
  assert.throws(() => defineRule({ id: 'a.b', title: 'x', group: 'g', type: t.switch(), default: true, scopes: [], why: '' }), /why/);
  assert.throws(() => defineRule({ id: 'a.b', title: 'x', group: 'g', type: t.switch(), default: 3, scopes: [], why: 'because reasons' }), /default/);
  assert.throws(() => defineRule({ id: 'Bad', title: 'x', group: 'g', type: t.switch(), default: true, scopes: [], why: 'because reasons' }), /dotted/);
});

test('layers resolve default → user → machine, with provenance', () => {
  const r = new Registry([gap, copies]);
  assert.deepEqual(r.effective('studio.launch.gapMs'), { value: 15000, from: 'default', default: 15000, changed: false });
  r.useValues({ global: { 'studio.launch.gapMs': 20000 }, machines: { mac: { 'studio.launch.gapMs': 30000, 'testCopies.max': 3 } } });
  assert.equal(r.get('studio.launch.gapMs'), 20000);
  assert.deepEqual(r.effective('studio.launch.gapMs', { machine: 'mac' }), { value: 30000, from: 'machine', default: 15000, changed: true });
  assert.equal(r.get('studio.launch.gapMs', { machine: 'win' }), 20000);
  assert.equal(r.get('testCopies.max', { machine: 'win' }), null);
});

test('unknown rules, bad values and disallowed scopes are refused', () => {
  const r = new Registry([gap]);
  assert.throws(() => r.get('nope.never'), /unknown rule/);
  assert.throws(() => r.useValues({ global: { 'studio.launch.gapMs': 'soon' } }), /number/);
  assert.throws(() => r.useValues({ places: { 1: { 'studio.launch.gapMs': 1 } } }), /per place/);
});

test('store writes versioned values, keeps history and reverts', () => {
  const dir = tmp();
  const s = new RuleStore(dir, new Registry([gap]));
  const c = s.set({ rule: 'studio.launch.gapMs', scope: 'machine', target: 'mac', value: 5000, by: 'test' });
  assert.equal(s.registry.get('studio.launch.gapMs', { machine: 'mac' }), 5000);
  const file = JSON.parse(fs.readFileSync(path.join(dir, 'rules.json'), 'utf8'));
  assert.equal(file.schemaVersion, SCHEMA_VERSION);
  s.revert(c, 'test');
  assert.equal(s.registry.effective('studio.launch.gapMs', { machine: 'mac' }).from, 'default');
  assert.equal(s.history().length, 2);
  // a reopened store sees the same values
  assert.equal(new RuleStore(dir, new Registry([gap])).registry.get('studio.launch.gapMs', { machine: 'mac' }), 15000);
});

test('a bad value never reaches disk', () => {
  const dir = tmp();
  const s = new RuleStore(dir, new Registry([gap]));
  assert.throws(() => s.set({ rule: 'studio.launch.gapMs', value: -1, by: 'test' }), /at least/);
  assert.equal(fs.existsSync(path.join(dir, 'rules.json')), false);
});

test('old files are migrated with a backup and a record', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify({ values: { global: { 'studio.launch.gapMs': 1000 } } }));
  const s = new RuleStore(dir, new Registry([gap]));
  assert.equal(s.registry.get('studio.launch.gapMs'), 1000);
  assert.equal(s.data.migrations.length, 1);
  assert.ok(fs.existsSync(path.join(dir, 'rules.json.v0.bak')));
});

test('decisions name their rule and fill the agent text', () => {
  const r = new Registry([gap]);
  const d = new Decision(r, { rule: 'studio.launch.gapMs', action: 'hold', summary: 'Held launch 12 s', machine: 'mac', detail: { remaining: 12 } });
  assert.equal(d.forAgent(), 'Waiting 12 s before this launch. (rule: Gap between Studio launches)');
  assert.throws(() => new Decision(r, { rule: 'made.up', action: 'refuse', summary: 'no' }), /unknown rule/);
  assert.ok(new RuleRefusal(d) instanceof Error);
});

test('the hub is locked: a change needs unlock, names the lock, and is recorded as unlocked', () => {
  const dir = tmp();
  const s = new RuleStore(dir, createRegistry());
  assert.equal(s.registry.get('machines.hub.locked'), true);
  assert.throws(() => s.set({ rule: 'machines.hub', value: 'mac', by: 'dashboard' }), (e) => e instanceof RuleLocked && e.lock === 'machines.hub.locked' && /machines\.hub\.locked/.test(e.message) && /unlock/.test(e.message));
  assert.throws(() => s.set({ rule: 'machines.hub', value: undefined, by: 'dashboard' }), RuleLocked, 'clearing it is a change too');
  assert.equal(fs.existsSync(path.join(dir, 'rules.json')), false, 'a refused change never reaches disk');
  assert.equal(s.history().length, 0);

  const c = s.set({ rule: 'machines.hub', value: 'mac', by: 'dashboard', unlock: true });
  assert.equal(s.registry.get('machines.hub'), 'mac');
  assert.equal(c.unlocked, 'machines.hub.locked');
  assert.equal(s.history().at(-1).unlocked, 'machines.hub.locked');
  assert.throws(() => s.revert(c, 'dashboard'), RuleLocked, 'undoing it needs unlock too');
  s.revert(c, 'dashboard', { unlock: true });
  assert.equal(s.registry.get('machines.hub'), null);

  // Other rules need no unlock, and their history has no unlocked mark.
  assert.equal(s.set({ rule: 'studio.launch.gapMs', value: 20000, by: 'dashboard' }).unlocked, undefined);
  // Turning the lock off is the other explicit unlock.
  s.set({ rule: 'machines.hub.locked', value: false, by: 'dashboard' });
  assert.equal(s.set({ rule: 'machines.hub', value: 'win', by: 'dashboard' }).unlocked, undefined);
});

test('lockedBy must name another rule', () => {
  assert.throws(() => defineRule({ id: 'a.b', title: 'x', group: 'g', type: t.switch(), default: true, why: 'because reasons', lockedBy: 'a.b' }), /lockedBy/);
  assert.throws(() => defineRule({ id: 'a.b', title: 'x', group: 'g', type: t.switch(), default: true, why: 'because reasons', lockedBy: 'Bad' }), /lockedBy/);
});

const poll = defineRule({
  id: 'studio.launch.pollMs', title: 'Check a starting window every', group: 'launches',
  type: t.duration('ms', { min: 1 }), default: 3000, fixed: true,
  why: 'How often a launching Studio is looked for.',
});

test('a fixed rule keeps its default: the registry and the store refuse any value, with a clear error', () => {
  const r = new Registry([gap, poll]);
  assert.equal(poll.fixed, true);
  assert.equal(gap.fixed, false, 'rules are not fixed unless they say so');
  assert.deepEqual(r.effective('studio.launch.pollMs'), { value: 3000, from: 'default', default: 3000, changed: false });
  assert.equal(r.get('studio.launch.pollMs', { machine: 'mac' }), 3000);
  const fixedError = (e) => e instanceof RuleFixed && e.rule === 'studio.launch.pollMs' && /Check a starting window every \(studio\.launch\.pollMs\) is a fixed value \(3000\)/.test(e.message);
  assert.throws(() => r.useValues({ global: { 'studio.launch.pollMs': 5000 } }), fixedError);
  assert.throws(() => r.useValues({ global: { 'studio.launch.pollMs': 3000 } }), fixedError, 'even its own default: there is nothing to set');
  assert.throws(() => r.usePreset({ 'studio.launch.pollMs': 5000 }), fixedError);

  const dir = tmp();
  const s = new RuleStore(dir, new Registry([gap, poll]));
  assert.throws(() => s.set({ rule: 'studio.launch.pollMs', value: 5000, by: 'dashboard' }), fixedError);
  assert.throws(() => s.set({ rule: 'studio.launch.pollMs', value: undefined, by: 'dashboard' }), fixedError, 'clearing is refused too');
  assert.equal(fs.existsSync(path.join(dir, 'rules.json')), false, 'a refused change never reaches disk');
  assert.equal(s.history().length, 0);
  // a rules.json that holds a fixed rule's value is refused on load
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify({ schemaVersion: SCHEMA_VERSION, values: { global: { 'studio.launch.pollMs': 1 } }, migrations: [] }));
  assert.throws(() => new RuleStore(dir, new Registry([gap, poll])), RuleFixed);
});

test('a fixed rule takes no machine or place scope and no lock', () => {
  const base = { id: 'a.b', title: 'x', group: 'g', type: t.switch(), default: true, why: 'because reasons' };
  assert.throws(() => defineRule({ ...base, fixed: true, scopes: ['machine'] }), /fixed value is the same everywhere/);
  assert.throws(() => defineRule({ ...base, fixed: true, lockedBy: 'c.d' }), /fixed value can't also be locked/);
  assert.throws(() => defineRule({ ...base, fixed: 'yes' }), /fixed must be true or false/);
  assert.deepEqual(defineRule({ ...base, fixed: true }).scopes, ['global']);
});
