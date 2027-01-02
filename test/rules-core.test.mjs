import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineRule, t } from '../src/rules/define.js';
import { Registry } from '../src/rules/registry.js';
import { OLDEST_MIGRATED_SCHEMA, RuleLocked, RuleStore, SCHEMA_VERSION } from '../src/rules/store.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { openPlaceHere } from '../src/core/machineMode.js';
import { Decision, RuleRefusal } from '../src/rules/decision.js';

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
  assert.equal(JSON.parse(fs.readFileSync(s.file, 'utf8')).values.machines.mac, undefined);
  assert.equal(s.registry.effective('studio.launch.gapMs', { machine: 'mac' }).from, 'default');
  assert.equal(s.history().length, 2);
  // a reopened store sees the same values
  assert.equal(new RuleStore(dir, new Registry([gap])).registry.get('studio.launch.gapMs', { machine: 'mac' }), 15000);
});

test('a failed save never changes live settings, notifies listeners or leaks into a later save', (t) => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const s = new RuleStore(dir, new Registry([gap]));
  const seen = [];
  s.registry.onValues(() => seen.push(JSON.parse(fs.readFileSync(s.file, 'utf8')).values));
  fs.mkdirSync(s.file);
  assert.throws(() => s.set({ rule: gap.id, value: 5000, by: 'test' }));
  assert.equal(s.registry.get(gap.id), gap.default);
  assert.deepEqual(s.data.values, {});
  assert.deepEqual(s.history(), []);
  assert.deepEqual(seen, []);
  fs.rmdirSync(s.file);
  s.set({ rule: gap.id, value: 9000, by: 'test' });
  assert.deepEqual(seen, [{ global: { [gap.id]: 9000 } }]);
});

test('a failed existence probe cannot hide saved rules', (t) => {
  const dir = tmp();
  const file = path.join(dir, 'rules.json');
  new RuleStore(dir, new Registry([gap])).set({ rule: gap.id, value: 9000, by: 'test' });
  const exists = fs.existsSync;
  t.mock.method(fs, 'existsSync', (name) => name === file ? false : exists(name));
  assert.equal(new RuleStore(dir, new Registry([gap])).registry.get(gap.id), 9000);
});

test('a bad value never reaches disk', () => {
  const dir = tmp();
  const s = new RuleStore(dir, new Registry([gap]));
  assert.throws(() => s.set({ rule: 'studio.launch.gapMs', value: -1, by: 'test' }), /at least/);
  assert.equal(fs.existsSync(path.join(dir, 'rules.json')), false);
});

test('a rules.json older than the oldest migrated schema starts fresh: backed up, recorded and logged, nothing carried (the user, 2026-12-08)', () => {
  for (const old of [{ values: { global: { 'studio.launch.gapMs': 1000 } } }, { schemaVersion: OLDEST_MIGRATED_SCHEMA - 1, migrations: [], values: { global: { 'studio.launch.gapMs': 1000 } } }]) {
    const dir = tmp();
    const raw = JSON.stringify(old);
    fs.writeFileSync(path.join(dir, 'rules.json'), raw);
    const lines = [];
    const s = new RuleStore(dir, new Registry([gap]), { log: (l) => lines.push(l) });
    const start = old.schemaVersion ?? 0;
    assert.equal(s.registry.get('studio.launch.gapMs'), gap.default, 'every setting at its default');
    const backup = path.join(dir, `rules.json.v${start}.bak`);
    assert.equal(fs.readFileSync(backup, 'utf8'), raw, 'the old file kept beside it');
    const file = JSON.parse(fs.readFileSync(path.join(dir, 'rules.json'), 'utf8'));
    assert.equal(file.schemaVersion, SCHEMA_VERSION);
    assert.deepEqual(file.values, {});
    assert.deepEqual(file.migrations.map((m) => [m.from, m.to, m.backup, m.fresh]), [[start, SCHEMA_VERSION, backup, true]]);
    assert.equal(lines.length, 1);
    assert.match(lines[0], new RegExp(`schema ${start}.*started fresh.*${path.basename(backup).replace(/\./g, '\\.')}`));
    // The next load reads the fresh file as it is: no second start-over.
    new RuleStore(dir, new Registry([gap]), { log: (l) => lines.push(l) });
    assert.equal(lines.length, 1);
  }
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
  assert.deepEqual(file.migrations.map((m) => [m.from, m.to, m.backup]), [[8, 9, backup], [9, 10, backup], [10, 11, backup], [11, 12, backup], [12, 13, backup], [13, 14, backup], [14, 15, backup], [15, 16, backup], [16, 17, backup]], 'a schema 8 file takes every later step in one load, one backup');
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
  assert.deepEqual(file.migrations.map((m) => [m.from, m.to]), [[12, 13], [13, 14], [14, 15], [15, 16], [16, 17]]);
});

test('schema 13 -> 14: notifications are each app\'s own: a value for every machine goes to each machine without its own, then is gone (the user 2026-12-30)', () => {
  const dir = tmp();
  const old = { schemaVersion: 13, migrations: [], values: {
    global: { 'app.notify.overload': false, 'studio.launch.gapMs': 1000 },
    machines: { mac: { 'app.notify.overload': true }, pc: { 'machines.label': 'PC' }, lap: { 'app.notify.signIn': false } },
  } };
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify(old));
  const s = new RuleStore(dir, createRegistry());
  assert.deepEqual(['mac', 'pc', 'lap'].map((m) => s.registry.get('app.notify.overload', { machine: m })), [true, false, false]);
  assert.equal(s.registry.get('app.notify.signIn', { machine: 'lap' }), false, 'its own stays');
  assert.throws(() => s.set({ rule: 'app.notify.overload', value: false, by: 'test' }), /can't be set per global/);
  const file = JSON.parse(fs.readFileSync(path.join(dir, 'rules.json'), 'utf8'));
  assert.deepEqual(file.values.global, { 'studio.launch.gapMs': 1000 });
  assert.deepEqual(file.migrations.map((m) => [m.from, m.to]), [[13, 14], [14, 15], [15, 16], [16, 17]]);
});

test('14 -> 15: testCopies.keepStudioOpen values are dropped at every scope (prewarming removed: the user 2026-12-30), backed up as rules.json.v14.bak', () => {
  const dir = tmp();
  const old = { schemaVersion: 14, migrations: [], values: {
    global: { 'testCopies.keepStudioOpen': true, 'testCopies.idleCloseMinutes': 15 },
    machines: { mac: { 'testCopies.keepStudioOpen': false } },
  } };
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify(old));
  const s = new RuleStore(dir, createRegistry());
  assert.throws(() => s.registry.get('testCopies.keepStudioOpen'), /unknown rule/);
  assert.equal(s.registry.get('testCopies.idleCloseMinutes'), 15);
  const file = JSON.parse(fs.readFileSync(path.join(dir, 'rules.json'), 'utf8'));
  assert.equal(file.schemaVersion, SCHEMA_VERSION);
  assert.ok(!JSON.stringify(file.values).includes('keepStudioOpen'));
  const backup = path.join(dir, 'rules.json.v14.bak');
  assert.deepEqual(JSON.parse(fs.readFileSync(backup, 'utf8')), old);
  assert.deepEqual(file.migrations.map((m) => [m.from, m.to, m.backup])[0], [14, 15, backup]);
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

test('16 -> 17: devices.canReadOtherFiles is dropped: reading needs no permission, and turning one off is another setting (the user 2027-01-01)', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify({ schemaVersion: 16, migrations: [], values: { machines: { mac: { 'devices.canReadOtherFiles': true, 'devices.canWriteOtherFiles': true } } } }));
  const s = new RuleStore(dir, createRegistry());
  assert.throws(() => s.registry.get('devices.canReadOtherFiles', { machine: 'mac' }), /unknown rule/);
  assert.deepEqual([s.registry.get('devices.canWriteOtherFiles', { machine: 'mac' }), s.registry.get('devices.files.noReading', { machine: 'mac' })], [true, []]);
  assert.ok(fs.existsSync(path.join(dir, 'rules.json.v16.bak')));
});

test('a rules.json at the current schema loads as it is: no backup, no record', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify({ schemaVersion: SCHEMA_VERSION, migrations: [], values: { global: { 'studio.launch.gapMs': 1000 } } }));
  const s = new RuleStore(dir, new Registry([gap]), { log: () => assert.fail('nothing to say') });
  assert.equal(s.registry.get('studio.launch.gapMs'), 1000);
  assert.deepEqual(s.data.migrations, []);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.bak')), []);
});

test("9 → 10: rojo.links.allowed's 'sshTunnel' is saved as 'appTunnel', each link once, backed up first as its own rules.json.v9.bak; the 8 → 9 backup is left alone (MACHINES_APP_LINK_ONLY)", async () => {
  const { createRegistry } = await import('../src/rules/catalog/index.js');
  const dir = tmp();
  const earlier = path.join(dir, 'rules.json.v8.bak');
  fs.writeFileSync(earlier, '{"schemaVersion":8}');
  const done89 = { from: 8, to: 9, at: '2026-12-10T06:00:00.000Z', backup: earlier };
  const raw = JSON.stringify({ schemaVersion: 9, migrations: [done89], values: {
    global: { 'rojo.links.allowed': ['thisPC', 'sshTunnel', 'appTunnel', 'tailscale'], 'studio.launch.gapMs': 1000 },
    machines: { pc: { 'studio.launch.gapMs': 2000 } },
  } });
  fs.writeFileSync(path.join(dir, 'rules.json'), raw);
  const s = new RuleStore(dir, createRegistry(), { log: () => assert.fail('a migration is no fresh start') });
  assert.deepEqual(s.registry.get('rojo.links.allowed'), ['thisPC', 'appTunnel', 'tailscale'], 'each link once');
  assert.equal(s.registry.get('studio.launch.gapMs', { machine: 'pc' }), 2000, 'everything else carried as it was');
  const backup = path.join(dir, 'rules.json.v9.bak');
  assert.equal(fs.readFileSync(backup, 'utf8'), raw);
  assert.equal(fs.readFileSync(earlier, 'utf8'), '{"schemaVersion":8}', 'the 8 → 9 backup is not overwritten');
  const file = JSON.parse(fs.readFileSync(path.join(dir, 'rules.json'), 'utf8'));
  assert.equal(file.schemaVersion, SCHEMA_VERSION);
  assert.deepEqual(file.migrations.map((m) => [m.from, m.to, m.backup]), [[8, 9, earlier], [9, 10, backup], [10, 11, backup], [11, 12, backup], [12, 13, backup], [13, 14, backup], [14, 15, backup], [15, 16, backup], [16, 17, backup]]);
  assert.ok(!JSON.stringify(file.values).includes('sshTunnel'));
});

test('10 -> 11: playtests.scripted.keepWarmMinutes values are dropped at every scope (no copy is kept or handed on: 10x plan B1), backed up as rules.json.v10.bak', () => {
  const dir = tmp();
  const old = { schemaVersion: 10, migrations: [], values: {
    global: { 'playtests.scripted.keepWarmMinutes': 5, 'testCopies.idleCloseMinutes': 15 },
    machines: { mac: { 'playtests.scripted.keepWarmMinutes': 0 } },
  } };
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify(old));
  const s = new RuleStore(dir, createRegistry());
  assert.throws(() => s.registry.get('playtests.scripted.keepWarmMinutes'), /unknown rule/);
  assert.equal(s.registry.get('testCopies.idleCloseMinutes'), 15);
  const file = JSON.parse(fs.readFileSync(path.join(dir, 'rules.json'), 'utf8'));
  assert.equal(file.schemaVersion, SCHEMA_VERSION);
  assert.ok(!JSON.stringify(file.values).includes('keepWarmMinutes'));
  const backup = path.join(dir, 'rules.json.v10.bak');
  assert.deepEqual(JSON.parse(fs.readFileSync(backup, 'utf8')), old);
  assert.deepEqual(file.migrations.map((m) => [m.from, m.to, m.backup]), [[10, 11, backup], [11, 12, backup], [12, 13, backup], [13, 14, backup], [14, 15, backup], [15, 16, backup], [16, 17, backup]]);
});

test('11 -> 12: uploads.publish.placesAgentsCanPublish values are dropped (publish_place is gone: the user 2026-12-14), backed up as rules.json.v11.bak', () => {
  const dir = tmp();
  const old = { schemaVersion: 11, migrations: [], values: {
    global: { 'uploads.publish.placesAgentsCanPublish': ['1234'], 'testCopies.idleCloseMinutes': 15 },
  } };
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify(old));
  const s = new RuleStore(dir, createRegistry());
  assert.throws(() => s.registry.get('uploads.publish.placesAgentsCanPublish'), /unknown rule/);
  assert.equal(s.registry.get('testCopies.idleCloseMinutes'), 15);
  const file = JSON.parse(fs.readFileSync(path.join(dir, 'rules.json'), 'utf8'));
  assert.equal(file.schemaVersion, SCHEMA_VERSION);
  assert.ok(!JSON.stringify(file.values).includes('placesAgentsCanPublish'));
  const backup = path.join(dir, 'rules.json.v11.bak');
  assert.deepEqual(JSON.parse(fs.readFileSync(backup, 'utf8')), old);
  assert.deepEqual(file.migrations.map((m) => [m.from, m.to, m.backup]), [[11, 12, backup], [12, 13, backup], [13, 14, backup], [14, 15, backup], [15, 16, backup], [16, 17, backup]]);
});

test('decisions name their rule and fill the agent text', () => {
  const r = new Registry([gap]);
  const d = new Decision(r, { rule: 'studio.launch.gapMs', action: 'hold', summary: 'Held launch 12 s', machine: 'mac', detail: { remaining: 12 } });
  assert.equal(d.forAgent(), 'Waiting 12 s before this launch. (rule: Gap between Studio launches)');
  assert.throws(() => new Decision(r, { rule: 'made.up', action: 'refuse', summary: 'no' }), /unknown rule/);
  assert.ok(new RuleRefusal(d) instanceof Error);
});

test('the hub is always locked: a change needs unlock (Change hub…), names the lock constant, and is recorded as unlocked', () => {
  const dir = tmp();
  const s = new RuleStore(dir, createRegistry());
  assert.equal(s.registry.rules.has('machines.hub.locked'), false, 'the lock is fixed in code, not a setting');
  assert.throws(() => s.set({ rule: 'machines.hub', value: 'mac', by: 'dashboard' }), (e) => e instanceof RuleLocked && e.lock === 'machines.MACHINES_HUB_LOCKED' && /MACHINES_HUB_LOCKED/.test(e.message) && /Change hub…/.test(e.message) && /unlock: true/.test(e.message));
  assert.throws(() => s.set({ rule: 'machines.hub', value: undefined, by: 'dashboard' }), RuleLocked, 'clearing it is a change too');
  assert.equal(fs.existsSync(path.join(dir, 'rules.json')), false, 'a refused change never reaches disk');
  assert.equal(s.history().length, 0);

  const c = s.set({ rule: 'machines.hub', value: 'mac', by: 'dashboard', unlock: true });
  assert.equal(s.registry.get('machines.hub'), 'mac');
  assert.equal(c.unlocked, 'machines.MACHINES_HUB_LOCKED');
  assert.equal(s.history().at(-1).unlocked, 'machines.MACHINES_HUB_LOCKED');
  assert.throws(() => s.revert(c, 'dashboard'), RuleLocked, 'undoing it needs unlock too');
  s.revert(c, 'dashboard', { unlock: true });
  assert.equal(s.registry.get('machines.hub'), null);

  // Other rules need no unlock, and their history has no unlocked mark.
  assert.equal(s.set({ rule: 'studio.launch.gapMs', value: 20000, by: 'dashboard' }).unlocked, undefined);
  // There is no switch to turn the lock off.
  assert.throws(() => s.set({ rule: 'machines.hub.locked', value: false, by: 'dashboard' }), /unknown rule/);
});

test('lockedBy must name a constant, never a rule', () => {
  const base = { id: 'a.b', title: 'x', group: 'g', type: t.switch(), default: true, why: 'because reasons' };
  assert.throws(() => defineRule({ ...base, lockedBy: 'a.b' }), /lockedBy must name a constant/);
  assert.throws(() => defineRule({ ...base, lockedBy: 'machines.hub.locked' }), /lockedBy must name a constant/);
  assert.throws(() => defineRule({ ...base, lockedBy: 'Bad' }), /lockedBy/);
  assert.equal(defineRule({ ...base, lockedBy: 'machines.MACHINES_HUB_LOCKED' }).lockedBy, 'machines.MACHINES_HUB_LOCKED');
});

test('scopes are as declared: a machine-only setting has no global value', () => {
  const only = defineRule({ id: 'a.b', title: 'x', group: 'g', type: t.text(), default: '', scopes: ['machine'], why: 'because reasons' });
  assert.deepEqual(only.scopes, ['machine']);
  assert.deepEqual(defineRule({ id: 'a.c', title: 'x', group: 'g', type: t.text(), default: '', why: 'because reasons' }).scopes, ['global']);
  const r = new Registry([only]);
  r.useValues({ machines: { pc: { 'a.b': 'PC' } } });
  assert.equal(r.get('a.b', { machine: 'pc' }), 'PC');
  assert.throws(() => r.useValues({ global: { 'a.b': 'all' } }), /per global/);
});

test('a value nobody can change is not a rule: defineRule refuses a fixed field, and nothing in the registry is fixed', () => {
  const base = { id: 'a.b', title: 'x', group: 'g', type: t.switch(), default: true, why: 'because reasons' };
  for (const fixed of [true, false, 'yes']) assert.throws(() => defineRule({ ...base, fixed }), /not a rule; make it a documented constant in src\/constants/);
  assert.equal('fixed' in defineRule(base), false);
  assert.equal('fixed' in gap, false);
});

test('a stored value for an id that is not a rule (e.g. one turned into a constant) is refused on load', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify({ schemaVersion: SCHEMA_VERSION, values: { global: { 'studio.launch.pollMs': 1 } }, migrations: [] }));
  assert.throws(() => new RuleStore(dir, new Registry([gap])), /unknown rule studio\.launch\.pollMs/);
  assert.throws(() => new RuleStore(tmp(), new Registry([gap])).set({ rule: 'studio.launch.pollMs', value: 5000, by: 'dashboard' }), /unknown rule/);
});

test('a decision with no editable rule behind it names its constant, and is never anonymous', () => {
  const r = new Registry([gap]);
  const d = new Decision(r, { constant: 'health.HEALTH_NEVER_RETRY_TIMED_OUT_CALLS', action: 'skip', summary: 'Not resent', detail: { tool: 'echo', target: 'pc:a', seconds: 5 } });
  assert.deepEqual([d.rule, d.ruleTitle, d.constant, d.value, d.valueFrom], [undefined, undefined, 'health.HEALTH_NEVER_RETRY_TIMED_OUT_CALLS', true, 'constant']);
  assert.equal(d.forAgent(), "Tool 'echo' got no answer from pc:a within 5s; the request was cancelled and not repeated (it may still have run in Studio). (fixed in code: health.HEALTH_NEVER_RETRY_TIMED_OUT_CALLS)", 'the constant\'s NAME_TEXT is the default agent text');
  const plain = new Decision(r, { constant: 'machines.MACHINES_NAME_PATTERN', action: 'skip', summary: "Left out machine 'a b'" });
  assert.equal(plain.forAgent(), "Left out machine 'a b' (fixed in code: machines.MACHINES_NAME_PATTERN)", 'no NAME_TEXT: the summary');
  assert.throws(() => new Decision(r, { constant: 'health.NOT_A_CONSTANT', action: 'skip', summary: 'x' }), /unknown constant health\.NOT_A_CONSTANT/);
  assert.throws(() => new Decision(r, { constant: 'health.healthListTimeoutMs', action: 'skip', summary: 'x' }), /unknown constant/);
  assert.throws(() => new Decision(r, { action: 'skip', summary: 'x' }), /names no rule or constant/);
  assert.throws(() => new Decision(r, { rule: 'studio.launch.gapMs', constant: 'health.HEALTH_LIST_TIMEOUT_MS', action: 'skip', summary: 'x' }), /one reason/);
});
