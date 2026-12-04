import test from 'node:test';
import assert from 'node:assert/strict';
import { GROUPS, createRegistry } from '../src/rules/catalog/index.js';

test('every rule is valid, unique and filed in its own group', () => {
  const r = createRegistry(); // throws on duplicates
  assert.ok(r.list().length > 100, `only ${r.list().length} rules declared`);
  for (const [group, rules] of Object.entries(GROUPS)) {
    for (const rule of rules) assert.equal(rule.group, group, `${rule.id} is in ${group}.js but says group ${rule.group}`);
  }
});

test('every rule says where it came from in v2', () => {
  const missing = createRegistry().list().filter((r) => !r.v2).map((r) => r.id);
  assert.deepEqual(missing, []);
});

test('key rules stay a short list', () => {
  const essential = createRegistry().list().filter((r) => r.level === 'essential');
  assert.ok(essential.length <= 120, `${essential.length} essential rules: the Key rules view should stay short`);
});

test('safety rails explain what they protect', () => {
  for (const r of createRegistry().list().filter((x) => x.safetyRail)) assert.ok(r.why.length >= 15, `${r.id}: why is too thin for a safety rail`);
});

test('every lock names a declared switch rule that is a safety rail', () => {
  const r = createRegistry();
  const locked = r.list().filter((x) => x.lockedBy);
  assert.deepEqual(locked.map((x) => x.id), ['machines.hub']);
  for (const x of locked) {
    const lock = r.def(x.lockedBy);
    assert.equal(lock.type.kind, 'switch', `${x.lockedBy} must be a switch`);
    assert.ok(lock.safetyRail, `${x.lockedBy} must be a safety rail`);
  }
});
