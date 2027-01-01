// settings_list / settings_get / settings_update / settings_revert: the gateway's
// settings over MCP, through the same service as the dashboard's /api/settings.
import './temp.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../src/rules/catalog/index.js';
import { RuleStore } from '../src/rules/store.js';
import { createSettings } from '../src/core/settings.js';
import { createFeature } from '../src/features/settings/index.js';

function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-tools-'));
  const rules = createRegistry();
  const store = new RuleStore(dir, rules);
  const events = [];
  const activity = { event: (e) => events.push(e), decide: (d) => events.push(d) };
  let applied = 0;
  const machines = () => ['pc-one', 'laptop'];
  const settings = createSettings({ rules, store, activity: /** @type {*} */ (activity), machines, onRulesChanged: () => { applied++; } });
  const feature = createFeature({ settings: () => settings, machines, exampleMachine: () => 'pc-one' });
  const call = async (name, args = {}, intent = 'set up the gateway') => {
    const r = await feature.tools.find((t) => t.name === name).handler(args, { intent, rawArgs: args });
    return { error: r.isError, text: r.content[0].text, data: r.isError ? null : JSON.parse(r.content[0].text) };
  };
  return { dir, rules, store, events, call, applied: () => applied, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('settings_list: every setting, its value, and whether agents may change it; list and get are read-only', async () => {
  const w = world();
  try {
    const { data } = await w.call('settings_list');
    assert.deepEqual(data.machines, ['pc-one', 'laptop']);
    assert.equal(data.settings.length, w.rules.list().length);
    const byId = Object.fromEntries(data.settings.map((s) => [s.id, s]));
    assert.equal(byId['data.images.keepDays'].agentsMayChange, true);
    assert.equal(byId['machines.mode'].agentsMayChange, false);
    assert.equal(byId['machines.mode'].why_not, 'safetyRail');
    assert.equal(byId['machines.hub'].why_not, 'locked');
    for (const id of ['tools.disabled', 'devices.allowLan', 'network.port', 'machines.enabled']) assert.equal(byId[id].why_not, 'safetyRail', id);
    const only = await w.call('settings_list', { group: 'playtests' });
    assert.ok(only.data.settings.length > 0 && only.data.settings.every((s) => s.group === 'playtests'));
    const tools = createFeature({ settings: () => null, machines: () => [], exampleMachine: () => 'x' }).tools;
    assert.deepEqual(tools.filter((t) => t.readOnly).map((t) => t.name), ['settings_list', 'settings_get']);
  } finally { w.done(); }
});

test('settings_update: an ordinary setting changes as on the dashboard, recorded as an agent and applied at once', async () => {
  const w = world();
  try {
    const out = await w.call('settings_update', { rule: 'data.images.keepDays', value: 3 });
    assert.equal(out.error, false, out.text);
    assert.equal(out.data.effective.value, 3);
    assert.equal(w.rules.get('data.images.keepDays'), 3);
    assert.equal(w.store.history().at(-1).by, 'agent');
    assert.equal(w.applied(), 1);
    assert.match(w.events.at(-1).message, /by an agent \(set up the gateway\)/);
    // A machine's own value.
    const label = await w.call('settings_update', { rule: 'machines.label', machine: 'laptop', value: 'Work laptop' });
    assert.equal(label.error, false, label.text);
    assert.equal(w.rules.get('machines.label', { machine: 'laptop' }), 'Work laptop');
    const got = await w.call('settings_get', { rule: 'machines.label' });
    assert.equal(got.data.machines.laptop, 'Work laptop');
    assert.equal(got.data.recentChanges[0].machine, 'laptop');
  } finally { w.done(); }
});

test('settings_update refuses safety rails, locked settings, bad values, unknown machines and the wrong scope', async () => {
  const w = world();
  try {
    const rail = await w.call('settings_update', { rule: 'machines.mode', machine: 'laptop', value: 'both' });
    assert.equal(rail.error, true);
    assert.match(rail.text, /safety rail: only the user changes it/);
    assert.match((await w.call('settings_update', { rule: 'machines.hub', value: 'laptop' })).text, /is locked/);
    assert.match((await w.call('settings_update', { rule: 'tools.disabled', value: [] })).text, /safety rail: only the user changes it/);
    // Only a person turns a machine off or on, as with its Mode.
    for (const change of [{ value: false }, { reset: true }]) assert.match((await w.call('settings_update', { rule: 'machines.enabled', machine: 'laptop', ...change })).text, /safety rail: only the user changes it/);
    // Places agents can't open: an agent can neither empty nor fill a machine's list.
    assert.match((await w.call('settings_update', { rule: 'studio.launch.placesAgentsCantOpen', machine: 'laptop', value: [] })).text, /safety rail: only the user changes it/);
    assert.deepEqual(w.rules.get('studio.launch.placesAgentsCantOpen', { machine: 'laptop' }), []);
    assert.match((await w.call('settings_update', { rule: 'playtests.placesAgentsCantPlaytest', value: [] })).text, /safety rail: only the user changes it/);
    assert.equal(w.rules.get('machines.mode', { machine: 'laptop' }), 'developer', 'nothing changed');
    assert.match((await w.call('settings_update', { rule: 'data.images.keepDays', value: 'soon' })).text, /keepDays/);
    assert.match((await w.call('settings_update', { rule: 'machines.label', machine: 'nope', value: 'x' })).text, /No machine 'nope'/);
    assert.match((await w.call('settings_update', { rule: 'machines.label', value: 'x' })).text, /set per machine: name one in machine \(pc-one, laptop\)/);
    assert.match((await w.call('settings_update', { rule: 'data.images.keepDays', machine: 'laptop', value: 2 })).text, /one value for every machine/);
    assert.match((await w.call('settings_update', { rule: 'no.such' , value: 1 })).text, /No setting 'no.such'/);
    assert.match((await w.call('settings_update', { rule: 'data.images.keepDays' })).text, /Give a value, or reset: true/);
    assert.equal(w.store.history().length, 0, 'no refused call reached the store');
  } finally { w.done(); }
});

test('settings_revert: undo a change by its id, or reset a setting to the value below; a safety rail the user set stays', async () => {
  const w = world();
  try {
    const set = await w.call('settings_update', { rule: 'data.recordings.keepDays', value: 2 });
    const undo = await w.call('settings_revert', { change_id: set.data.change.id });
    assert.equal(undo.error, false, undo.text);
    assert.equal(w.rules.get('data.recordings.keepDays'), w.rules.def('data.recordings.keepDays').default);
    await w.call('settings_update', { rule: 'machines.label', machine: 'pc-one', value: 'Desk' });
    await w.call('settings_revert', { rule: 'machines.label', machine: 'pc-one' });
    assert.equal(w.rules.get('machines.label', { machine: 'pc-one' }), '');
    w.store.set({ rule: 'machines.mode', scope: 'machine', target: 'laptop', value: 'both', by: 'dashboard' });
    const id = w.store.history().at(-1).id;
    assert.match((await w.call('settings_revert', { change_id: id })).text, /safety rail/);
    assert.equal(w.rules.get('machines.mode', { machine: 'laptop' }), 'both');
  } finally { w.done(); }
});

test('machine_rename: through the machines registry; a dry run changes nothing; a pending id says when it applies; no registry, a plain refusal', async () => {
  const calls = [];
  const renamer = {
    previewId: (machine, o) => { calls.push(['preview', machine, o]); return { nextId: 'studio_mac', taken: null }; },
    rename: (machine, o) => {
      calls.push(['rename', machine, o]);
      if (o.id === 'pc_one') throw Object.assign(new Error("Another machine has the id 'pc_one'."), { status: 409, reason: 'machines.MACHINES_ID_UNIQUE' });
      return { ok: true, id: machine, label: o.label, nextId: 'studio_mac', pending: true, restart: true };
    },
  };
  const machines = () => ['pc_one', 'laptop'];
  const feature = createFeature({ settings: () => null, machines, exampleMachine: () => 'pc_one', renamer: () => renamer });
  const call = async (args, f = feature) => {
    const r = await f.tools.find((t) => t.name === 'machine_rename').handler(args, { intent: 'name the Mac' });
    return { error: r.isError, text: r.content[0].text };
  };
  const dry = await call({ machine: 'laptop', name: 'Studio Mac', dry_run: true });
  assert.deepEqual(JSON.parse(dry.text), { ok: true, dryRun: true, machine: 'laptop', nextId: 'studio_mac', taken: null });
  const done = JSON.parse((await call({ machine: 'laptop', name: 'Studio Mac' })).text);
  assert.equal(done.label, 'Studio Mac');
  assert.match(done.note, /The new id applies at the next gateway start; the old id then stops working/);
  assert.deepEqual(calls.map((c) => c[0]), ['preview', 'rename']);
  assert.equal(calls[1][2].by, 'agent');
  const taken = await call({ machine: 'laptop', id: 'pc_one' });
  assert.equal(taken.error, true);
  assert.match(taken.text, /Another machine has the id/);
  assert.match((await call({ machine: 'laptop' })).text, /Give a new name, an id, or both/);
  const none = createFeature({ settings: () => null, machines, exampleMachine: () => 'pc_one' });
  assert.match((await call({ machine: 'laptop', name: 'X' }, none)).text, /cannot rename machines yet/);
});
