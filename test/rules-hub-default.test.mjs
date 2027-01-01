// A rule's hubDefault (src/rules/define.js, registry.js): the hub machine's own
// default, under every stored value (the user 2026-12-07: "by default allow 1
// playtest slot on the hub machine").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defineRule, t } from '../src/rules/define.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { startGateway, mockMachine } from './helpers.mjs';

const rule = (/** @type {*} */ extra = {}) => defineRule({ id: 'x.slots', title: 'Slots', group: 'x', type: t.number({ min: 0, max: 9 }), default: 0, hubDefault: 1, scopes: ['machine'], why: 'a test rule for hubDefault', ...extra });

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
    // Playtest: copies, no open_place; Off: neither.
    await g.api('POST', '/settings', { rule: 'machines.mode', scope: 'machine', target: hub, value: 'playtest' });
    await g.api('POST', '/settings', { rule: 'machines.mode', scope: 'machine', target: other, value: 'off' });
    assert.deepEqual([g.gw.router.playtestMachines(), g.gw.router.openPlaceMachines()], [[hub], []]);
  } finally { await g.close(); }
});
