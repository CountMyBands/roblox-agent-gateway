// Settings undo (POST /api/settings/revert, store.revert, the Settings
// window's Reset and Recent changes): undo one recorded change, reset a value
// to its default, a locked rule refused without unlock, an unknown id 404,
// hub only; each undo is a gateway decision in Activity naming the rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mockMachine, startGateway } from './helpers.mjs';

globalThis.location ??= /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:4747', port: '4747' });
globalThis.sessionStorage ??= /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history ??= /** @type {*} */ ({ replaceState: () => {} });
const S = await import('../dashboard/views/settings.js');

const rule = (settings, id) => settings.rules.find((r) => r.id === id);

test('undo one change, reset to default, locked needs unlock, unknown id 404, hub only', async (t) => {
  const g = await startGateway([mockMachine('win'), mockMachine('agent')]);
  t.after(() => g.close());

  // Two changes to one setting, then undo the second: the first value comes back.
  assert.equal((await g.api('POST', '/settings', { rule: 'studio.launch.gapMs', value: 20000 })).status, 200);
  assert.equal((await g.api('POST', '/settings', { rule: 'studio.launch.gapMs', value: 30000 })).status, 200);
  let history = (await g.api('GET', '/settings/history')).body.changes;
  const second = history.at(-1);
  assert.deepEqual([second.id, second.from, second.to], [String(history.length), 20000, 30000], 'every change has an id: its line in the history');
  const undo = await g.api('POST', '/settings/revert', { id: second.id });
  assert.equal(undo.status, 200);
  assert.deepEqual(undo.body.effective, { value: 20000, from: 'user', changed: true });
  assert.equal(undo.body.change.reverts, second.id, 'the undo records what it undid');
  assert.equal(rule(undo.body.settings, 'studio.launch.gapMs').global.value, 20000, 'answers the new resolved settings');
  const decision = (await g.activity()).filter((e) => e.kind === 'decision' && e.rule === 'studio.launch.gapMs').at(-1);
  assert.equal(decision.action, 'other');
  assert.match(decision.summary, /Undid a change to .*back to 20000/);

  // Reset to default by rule: the global value goes, the default is in force.
  const reset = await g.api('POST', '/settings/revert', { rule: 'studio.launch.gapMs' });
  assert.equal(reset.status, 200);
  assert.equal(reset.body.effective.from, 'default');
  assert.equal(reset.body.effective.changed, false);
  assert.match((await g.activity()).filter((e) => e.kind === 'decision').at(-1).summary, /Reset .* to its default/);
  // A machine's own value resets to the value every machine has.
  await g.api('POST', '/settings', { rule: 'studio.launch.gapMs', scope: 'machine', target: 'agent', value: 5000 });
  const m = await g.api('POST', '/settings/revert', { rule: 'studio.launch.gapMs', scope: 'machine', target: 'agent' });
  assert.equal(m.body.effective.from, 'default');
  assert.equal((await g.activity()).filter((e) => e.kind === 'decision').at(-1).machine, 'agent');

  // A locked rule (the hub): undoing its change needs the same unlock as changing it.
  assert.equal((await g.api('POST', '/settings', { rule: 'machines.hub', value: 'win', unlock: true })).status, 200);
  history = (await g.api('GET', '/settings/history')).body.changes;
  const hubChange = history.at(-1);
  const refused = await g.api('POST', '/settings/revert', { id: hubChange.id });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.lock, 'machines.MACHINES_HUB_LOCKED');
  assert.equal((await g.api('POST', '/settings/revert', { rule: 'machines.hub' })).status, 409, 'a reset of a locked rule too');
  const unlocked = await g.api('POST', '/settings/revert', { id: hubChange.id, unlock: true });
  assert.equal(unlocked.status, 200);
  assert.equal(unlocked.body.change.unlocked, 'machines.MACHINES_HUB_LOCKED');

  // Unknown id, nothing named, a device.
  assert.equal((await g.api('POST', '/settings/revert', { id: '9999' })).status, 404);
  assert.equal((await g.api('POST', '/settings/revert', {})).status, 400);
  const device = (await g.api('POST', '/devices/agent/tokens')).body.token;
  assert.equal((await g.api('POST', '/settings/revert', { id: second.id }, { as: device })).status, 403, 'only the hub changes settings');
  assert.equal((await g.api('POST', '/settings/revert', { id: second.id }, { as: null })).status, 401);
});

test("an undo is refused once someone changed the setting again, and a reset can be undone", async (t) => {
  const g = await startGateway([mockMachine('win'), mockMachine('agent')]);
  t.after(() => g.close());
  const gap = 'studio.launch.gapMs';
  const value = async () => rule((await g.api('GET', '/settings')).body, gap).global.value;
  const mine = (await g.api('POST', '/settings', { rule: gap, value: 20000 })).body.change;
  await g.api('POST', '/settings', { rule: gap, value: 30000 });
  const late = await g.api('POST', '/settings/revert', { id: mine.id });
  assert.equal(late.status, 409);
  assert.match(late.body.error, /was changed again since, so this was not undone/);
  assert.equal(await value(), 30000, 'the later change stays');

  // Reset, then undo the reset: the value from before is back.
  const reset = (await g.api('POST', '/settings/revert', { rule: gap })).body.change;
  assert.deepEqual([reset.from, reset.to], [30000, undefined]);
  assert.equal((await g.api('POST', '/settings/revert', { id: reset.id })).status, 200);
  assert.equal(await value(), 30000);
  assert.equal((await g.api('POST', '/settings/revert', { id: reset.id })).status, 409, 'only once');

  // A machine's own value, the same.
  const own = (await g.api('POST', '/settings', { rule: gap, scope: 'machine', target: 'agent', value: 5000 })).body.change;
  await g.api('POST', '/settings/revert', { rule: gap, scope: 'machine', target: 'agent' });
  assert.equal((await g.api('POST', '/settings/revert', { id: own.id })).status, 409);
});

test('Recent changes: newest first, Undo only while the change is still in force; values in words', () => {
  const settings = {
    rules: [
      { id: 'studio.launch.gapMs', title: 'Gap', type: { kind: 'duration', unit: 'ms' }, scopes: ['global', 'machine'], global: { value: 20000, from: 'user' }, machines: { agent: { value: 20000, from: 'user' } } },
      { id: 'machines.hub', title: 'Hub machine', type: { kind: 'text' }, scopes: ['global'], lockedBy: 'machines.MACHINES_HUB_LOCKED', global: { value: 'win', from: 'user' } },
      { id: 'screening.fallbackModel', title: 'Fallback', type: { kind: 'text' }, scopes: ['global'], global: { value: '', from: 'default' } },
    ],
  };
  const history = [
    { id: '1', rule: 'studio.launch.gapMs', scope: 'global', to: 30000, at: '2026-12-04T10:00:00Z' },
    { id: '2', rule: 'studio.launch.gapMs', scope: 'global', from: 30000, to: 20000, at: '2026-12-04T10:01:00Z' },
    { id: '3', rule: 'machines.hub', scope: 'global', to: 'win', unlocked: 'machines.MACHINES_HUB_LOCKED', at: '2026-12-04T10:02:00Z' },
    { id: '4', rule: 'studio.launch.gapMs', scope: 'machine', target: 'agent', from: 5000, at: '2026-12-04T10:03:00Z' },
    { id: '5', rule: 'gone.rule', scope: 'global', to: 1, at: '2026-12-04T10:04:00Z' },
  ];
  const rows = S.recentChanges(history, settings);
  assert.deepEqual(rows.map((r) => r.change.id), ['5', '4', '3', '2', '1'], 'newest first');
  assert.deepEqual(rows.map((r) => r.undoable), [false, true, true, true, false], 'a rule that is gone, or a value changed since, has no Undo');
  assert.equal(rows.find((r) => r.change.id === '3').locked, true);
  assert.equal(S.recentChanges(history, settings, 2).length, 2);
  const gap = rule(settings, 'studio.launch.gapMs');
  assert.equal(S.changeWords(gap, 30000, 'global'), '30 s');
  assert.equal(S.changeWords(gap, undefined, 'global'), 'default');
  assert.equal(S.changeWords(gap, undefined, 'machine'), 'same as every machine');
  assert.equal(S.changeWords(rule(settings, 'screening.fallbackModel'), '', 'global'), 'default model', "an empty model is its engine's default (no fallback is the engine 'None')");
  assert.deepEqual(S.parseRoute(['changes']), { page: 'changes', machine: null });
});
