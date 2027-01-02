// A rule's hubDefault (src/rules/define.js, registry.js): the hub machine's own
// default, under every stored value (the user 2026-12-07: "by default allow 1
// playtest slot on the hub machine").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defineRule, t } from '../src/rules/define.js';
import { Registry } from '../src/rules/registry.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { startGateway, mockMachine } from './helpers.mjs';

const rule = (/** @type {*} */ extra = {}) => defineRule({ id: 'x.slots', title: 'Slots', group: 'x', type: t.number({ min: 0, max: 9 }), default: 0, hubDefault: 1, scopes: ['machine'], why: 'a test rule for hubDefault', ...extra });

test('hubDefault: the hub gets it, other machines the default; every stored layer wins over it', () => {
  const r = new Registry([rule()]);
  assert.deepEqual(r.effective('x.slots', { machine: 'hub1' }), { value: 0, from: 'default', default: 0, changed: false }, 'no hub known yet: the plain default');
  r.setHub(() => 'hub1');
  assert.deepEqual(r.effective('x.slots', { machine: 'hub1' }), { value: 1, from: 'hub default', default: 1, changed: false });
  assert.deepEqual(r.effective('x.slots', { machine: 'other' }), { value: 0, from: 'default', default: 0, changed: false });
  r.useValues({ machines: { hub1: { 'x.slots': 0 } } });
  assert.deepEqual(r.effective('x.slots', { machine: 'hub1' }), { value: 0, from: 'machine', default: 1, changed: true }, 'a stored off stays off on the hub');
  r.useValues({});
  r.setHub(() => 'other');
  assert.equal(r.get('x.slots', { machine: 'other' }), 1, 'it follows the hub when the hub changes');
  assert.equal(r.get('x.slots', { machine: 'hub1' }), 0);
  r.setHub(() => { throw new Error('router not ready'); });
  assert.equal(r.get('x.slots', { machine: 'other' }), 0, 'a hub lookup that fails falls back to the default');
});

test('hubDefault: only on a machine-scoped rule, and it must fit the type', () => {
  assert.throws(() => rule({ scopes: ['global'] }), /hubDefault needs the machine scope/);
  assert.throws(() => rule({ hubDefault: 'many' }), /hubDefault "many"/);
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
