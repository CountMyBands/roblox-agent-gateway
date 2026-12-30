// Which machine a Blender job goes to first (src/features/blender/pick.js). Pure: no machines, no gateway.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { pickBlenderMachines } from '../src/features/blender/pick.js';

const IDS = ['agent', 'home', 'edu'];
/** @param {string[]} [order] */
const candidates = (order = []) => {
  const rules = createRegistry();
  rules.useValues({ global: { 'playtests.order': order }, machines: Object.fromEntries(IDS.map((id) => [id, { 'machines.mode': 'both', 'blender.allowed': true }])) });
  const free = { agent: 4, home: 1, edu: 2 };
  const machines = IDS.map((id) => ({ id, connected: true, versions: ['5.2.0'], free: free[id], overloaded: id === 'agent' }));
  return pickBlenderMachines({ rules, machines, asked: null, via: null, version: '' }).candidates;
};

test('a Blender job goes to an overloaded machine after the others in the same place, and the order the user set stands', () => {
  assert.deepEqual(candidates(), ['edu', 'home', 'agent']);
  assert.deepEqual(candidates(['agent']), ['agent', 'edu', 'home']);
  assert.deepEqual(candidates(['home']), ['home', 'edu', 'agent']);
});
