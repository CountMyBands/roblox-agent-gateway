import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineRule, t } from '../src/rules/define.js';
import { Registry } from '../src/rules/registry.js';
import { RuleLocked, RuleStore, SCHEMA_VERSION } from '../src/rules/store.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Decision, RuleRefusal } from '../src/rules/decision.js';
import { TOOLS_OFF_BY_DEFAULT } from '../src/constants/tools.js';

/** A saved global tools.disabled after schema 6 (TOOLS_OFF_BY_DEFAULT added). @param {string[]} list */
const withOff = (list) => [...new Set([...list, ...TOOLS_OFF_BY_DEFAULT])].sort();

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
  assert.equal(s.data.migrations.length, SCHEMA_VERSION, 'one record per step, 0 → 1 → ...');
  assert.ok(fs.existsSync(path.join(dir, 'rules.json.v0.bak')));
});

test('schema 2: "Agents may start Play" and "Agents may record video here" (retired) become their tool switches, so nothing behaves differently', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify({ schemaVersion: 1, migrations: [], values: {
    global: { 'playtests.agentPlay': false, 'tools.disabled': ['upload_videos'], 'studio.launch.gapMs': 20000 },
    machines: {
      win: { 'recordings.allowed': false, 'playtests.agentPlay': true },
      mac: { 'playtests.agentPlay': false, 'recordings.allowed': false, 'tools.disabled': ['upload_videos', 'execute_luau'] },
      pc: { 'recordings.allowed': true },
    },
  } }));
  const s = new RuleStore(dir, createRegistry());
  const v = s.data.values;
  assert.deepEqual(v.global, { 'tools.disabled': withOff(['start_stop_play', 'upload_videos']), 'studio.launch.gapMs': 20000 }, 'Play off everywhere: start_stop_play off everywhere');
  assert.deepEqual(v.machines.win, { 'tools.disabled': ['video_capture'] }, 'recording off on a machine: video_capture off there; an "on" is just dropped');
  assert.deepEqual(v.machines.mac, { 'tools.disabled': ['execute_luau', 'start_stop_play', 'upload_videos', 'video_capture'] });
  assert.deepEqual(v.machines.pc, {}, 'the default leaves nothing behind');
  assert.deepEqual(s.data.migrations.map((m) => [m.from, m.to]), [[1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8]]);
  assert.ok(fs.existsSync(path.join(dir, 'rules.json.v1.bak')), 'backed up first');
  const r = s.registry;
  assert.equal(r.list().some((x) => x.id === 'playtests.agentPlay'), false, 'the rule is gone from the catalog');
  assert.equal(r.list().some((x) => x.id === 'recordings.allowed'), false);
  // Reopening is a no-op.
  assert.deepEqual(new RuleStore(dir, createRegistry()).data.values, v);
});

test('schema 3: "Agents may open places" (retired) becomes open_place and open_test_copy turned off on that machine', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify({ schemaVersion: 2, migrations: [], values: {
    global: { 'tools.disabled': ['upload_videos'] },
    machines: { mac: { 'machines.allowOpenPlace': false, 'tools.disabled': ['execute_luau'] }, pc: { 'machines.allowOpenPlace': false }, win: { 'machines.allowOpenPlace': true } },
  } }));
  const s = new RuleStore(dir, createRegistry());
  const v = s.data.values;
  assert.deepEqual(v.global, { 'tools.disabled': withOff(['upload_videos']) }, 'nothing else changes everywhere');
  assert.deepEqual(v.machines.mac, { 'tools.disabled': ['execute_luau', 'open_place', 'open_test_copy'] });
  assert.deepEqual(v.machines.pc, { 'tools.disabled': ['open_place', 'open_test_copy'] });
  assert.deepEqual(v.machines.win, {}, 'an "on" is just dropped');
  assert.deepEqual(s.data.migrations.map((m) => [m.from, m.to]), [[2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8]]);
  assert.equal(s.registry.list().some((x) => x.id === 'machines.allowOpenPlace'), false, 'the rule is gone from the catalog');
});

test('schema 4: "Gateway may pick this machine" (autoPick) merges into "Playtests here": where it was off, playtests are off', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify({ schemaVersion: 3, migrations: [], values: {
    machines: {
      win: { 'playtests.autoPick': false },
      agent: { 'playtests.allowed': true, 'testCopies.maxPerMachine': 4 },
      lap: { 'playtests.allowed': true, 'playtests.autoPick': false },
      pc: { 'playtests.autoPick': true },
    },
  } }));
  const s = new RuleStore(dir, createRegistry());
  const v = s.data.values;
  assert.deepEqual(v.machines.win, {}, 'off and not allowed: nothing left');
  assert.deepEqual(v.machines.agent, { 'playtests.allowed': true, 'testCopies.maxPerMachine': 3 }, 'untouched by schema 4; schema 8 keeps the smaller of 4 and the scripted cap of 3');
  assert.deepEqual(v.machines.lap, { 'playtests.allowed': false }, 'allowed but kept out of picks: playtests off');
  assert.deepEqual(v.machines.pc, {});
  assert.deepEqual(s.data.migrations.map((m) => [m.from, m.to]), [[3, 4], [4, 5], [5, 6], [6, 7], [7, 8]]);
  assert.equal(s.registry.list().some((x) => x.id === 'playtests.autoPick'), false, 'the rule is gone from the catalog');
  assert.equal(s.registry.def('playtests.allowed').title, 'Playtests here');
});

test('schema 8: "Scripted test copies at once" merges into "Test copies at once", each machine keeping the smaller of the two as they applied (the user, 2026-12-07)', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify({ schemaVersion: 7, migrations: [], values: {
    global: { 'playtests.scriptedCopies': 5 },
    machines: {
      agent: { 'playtests.allowed': true, 'testCopies.maxPerMachine': 4 },
      home: { 'playtests.allowed': true, 'testCopies.maxPerMachine': 4, 'playtests.scriptedCopies': 4 },
      lap: { 'playtests.allowed': true, 'playtests.scriptedCopies': 1 },
      open: { 'testCopies.maxPerMachine': null, 'playtests.scriptedCopies': 6 },
      big: { 'testCopies.maxPerMachine': 30, 'playtests.scriptedCopies': 20 },
      win: { 'machines.label': 'Windows PC' },
    },
  } }));
  const s = new RuleStore(dir, createRegistry());
  const v = s.data.values;
  assert.deepEqual(v.machines.agent, { 'playtests.allowed': true, 'testCopies.maxPerMachine': 3 }, '4 copies, scripted unset (3): 3');
  assert.deepEqual(v.machines.home, { 'playtests.allowed': true, 'testCopies.maxPerMachine': 4 }, 'both 4: 4');
  assert.deepEqual(v.machines.lap, { 'playtests.allowed': true, 'testCopies.maxPerMachine': 1 }, 'no copy limit, scripted 1: 1');
  assert.deepEqual(v.machines.open, { 'testCopies.maxPerMachine': 6 }, 'empty was no limit: the scripted cap');
  assert.deepEqual(v.machines.big, { 'testCopies.maxPerMachine': 12 }, "within the rule's range");
  assert.deepEqual(v.machines.win, { 'machines.label': 'Windows PC' }, 'a machine with neither is untouched');
  assert.deepEqual(v.global, {}, 'neither ever applied globally');
  assert.deepEqual(s.data.migrations.map((m) => [m.from, m.to]), [[7, 8]]);
  assert.equal(s.registry.list().some((x) => x.id === 'playtests.scriptedCopies'), false, 'the rule is gone from the catalog');
  assert.equal(s.registry.get('testCopies.maxPerMachine', { machine: 'home' }), 4);
  assert.equal(s.registry.get('testCopies.maxPerMachine', { machine: 'win' }), 3, 'the default');
});

test('schema 5: the three approval switches split into one per asset type, so nothing behaves differently', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify({ schemaVersion: 4, migrations: [], values: {
    global: { 'uploads.autoDecide.approveClear': false, 'uploads.animations.requireApproval': true, 'uploads.locked': false },
  } }));
  const s = new RuleStore(dir, createRegistry());
  const v = s.data.values;
  assert.deepEqual(v.global, {
    'uploads.locked': false,
    'uploads.autoUpload.images': false, 'uploads.autoUpload.icons': false,
    'uploads.autoUpload.animations': false,
  }, 'clear-approval off: images and icons wait; animations needing approval: they wait');
  const dir3 = tmp();
  fs.writeFileSync(path.join(dir3, 'rules.json'), JSON.stringify({ schemaVersion: 4, migrations: [], values: { global: { 'uploads.autoDecide.approveWithoutImages': false } } }));
  assert.deepEqual(new RuleStore(dir3, createRegistry()).data.values.global, {
    'uploads.autoUpload.audio': false, 'uploads.autoUpload.meshes': false,
    'uploads.autoUpload.models': false, 'uploads.autoUpload.passEdits': false,
  }, 'every type the no-image switch covered');
  assert.deepEqual(s.data.migrations.map((m) => [m.from, m.to]), [[4, 5], [5, 6], [6, 7], [7, 8]]);
  const ids = s.registry.list().map((x) => x.id);
  for (const gone of ['uploads.autoDecide.approveClear', 'uploads.autoDecide.approveWithoutImages', 'uploads.animations.requireApproval']) assert.ok(!ids.includes(gone), `${gone} is gone from the catalog`);
  assert.equal(s.registry.get('uploads.autoUpload.animations'), false);
  assert.equal(s.registry.get('uploads.autoUpload.images'), false);

  // Untouched old values (all on, the defaults) leave the new switches at their default: everything goes up.
  const dir2 = tmp();
  fs.writeFileSync(path.join(dir2, 'rules.json'), JSON.stringify({ schemaVersion: 4, migrations: [], values: { global: { 'uploads.autoDecide.approveClear': true } } }));
  const s2 = new RuleStore(dir2, createRegistry());
  assert.equal(s2.registry.get('uploads.autoUpload.images'), true);
  assert.equal(s2.registry.get('uploads.autoUpload.animations'), true);
});

test('schema 6 (the user, 2026-12-06: "the relevant tools should just be off by default"): Studio\'s generate tools and subagent start off; a saved list gets them once; execute_luau stays on', () => {
  const fresh = new RuleStore(tmp(), createRegistry());
  assert.deepEqual([...fresh.registry.get('tools.disabled')].sort(), [...TOOLS_OFF_BY_DEFAULT].sort(), 'no saved list: the default');
  assert.ok(TOOLS_OFF_BY_DEFAULT.includes('subagent') && TOOLS_OFF_BY_DEFAULT.includes('generate_mesh') && !TOOLS_OFF_BY_DEFAULT.includes('execute_luau'));
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify({ schemaVersion: 5, migrations: [], values: { global: { 'tools.disabled': ['echo'] }, machines: { mac: { 'tools.disabled': ['video_capture'] } } } }));
  const s = new RuleStore(dir, createRegistry());
  assert.deepEqual(s.data.values.global['tools.disabled'], withOff(['echo']));
  assert.deepEqual(s.data.values.machines.mac, { 'tools.disabled': ['video_capture'] }, 'a machine list adds to the global one: untouched');
  // Once: turning one back on afterwards sticks across a restart.
  s.set({ by: 'test', rule: 'tools.disabled', value: ['echo'] });
  assert.deepEqual(new RuleStore(dir, createRegistry()).registry.get('tools.disabled'), ['echo']);
  // The short-lived switch (live at 84cd6ab) is dropped, so the store still loads; turned off there, the generate tools stay on.
  const on = tmp();
  fs.writeFileSync(path.join(on, 'rules.json'), JSON.stringify({ schemaVersion: 5, migrations: [], values: { global: { 'tools.studioGenerateBlocked': true } } }));
  assert.deepEqual([...new RuleStore(on, createRegistry()).registry.get('tools.disabled')].sort(), [...TOOLS_OFF_BY_DEFAULT].sort());
  const off = tmp();
  fs.writeFileSync(path.join(off, 'rules.json'), JSON.stringify({ schemaVersion: 5, migrations: [], values: { global: { 'tools.studioGenerateBlocked': false, 'tools.disabled': ['echo'] } } }));
  const kept = new RuleStore(off, createRegistry());
  assert.deepEqual(kept.data.values.global, { 'tools.disabled': ['echo', 'subagent'] });
});

test('schema 7: "Video uploads without asking" goes with upload_videos (videos are uploaded by hand, 2026-12-06)', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify({ schemaVersion: 6, migrations: [], values: { global: { 'uploads.autoUpload.video': false, 'uploads.autoUpload.audio': false } } }));
  const s = new RuleStore(dir, createRegistry());
  assert.deepEqual(s.data.values.global, { 'uploads.autoUpload.audio': false });
  assert.equal(s.registry.list().some((x) => x.id === 'uploads.autoUpload.video'), false);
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
