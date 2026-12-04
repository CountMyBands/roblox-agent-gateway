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

test('counts by level and fixed; settings a person can change stay few', (t) => {
  const list = createRegistry().list();
  const n = (/** @type {(r: any) => boolean} */ f) => list.filter(f).length;
  const editable = n((r) => !r.fixed);
  t.diagnostic(`${list.length} rules: ${editable} editable, ${n((r) => r.fixed)} fixed`);
  for (const level of ['essential', 'advanced', 'platform']) {
    t.diagnostic(`  ${level}: ${n((r) => r.level === level && !r.fixed)} editable, ${n((r) => r.level === level && r.fixed)} fixed`);
  }
  for (const [group, rules] of Object.entries(GROUPS)) {
    t.diagnostic(`  ${group}: ${rules.filter((r) => !r.fixed).length} editable, ${rules.filter((r) => r.fixed).length} fixed`);
  }
  assert.equal(n((r) => ['essential', 'advanced', 'platform'].includes(r.level)), list.length, 'every rule has a known level');
  for (const r of list.filter((x) => x.fixed)) assert.deepEqual(r.scopes, ['global'], `${r.id}: a fixed value has no machine or place scope`);
  // Prefer fewer settings over hidden ones: an internal constant nobody would change is fixed: true.
  assert.ok(editable <= 160, `${editable} editable rules: make internal constants fixed instead of adding settings`);
});
