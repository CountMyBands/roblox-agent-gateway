import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GROUPS, createRegistry } from '../src/rules/catalog/index.js';
import { AREAS, constant, isConstantRef } from '../src/constants/index.js';
import { check, undocumentedExports } from '../scripts/check-hidden-rules.mjs';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const CATALOG = path.join(SRC, 'rules', 'catalog');
const CONSTANTS = path.join(SRC, 'constants');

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

test('counts by level and group; settings a person can change stay few', (t) => {
  const list = createRegistry().list();
  const n = (/** @type {(r: any) => boolean} */ f) => list.filter(f).length;
  const constants = Object.values(AREAS).reduce((sum, mod) => sum + Object.keys(mod).length, 0);
  t.diagnostic(`${list.length} rules (all editable), ${constants} constants in src/constants/`);
  for (const level of ['essential', 'advanced', 'platform']) t.diagnostic(`  ${level}: ${n((r) => r.level === level)}`);
  for (const [group, rules] of Object.entries(GROUPS)) t.diagnostic(`  ${group}: ${rules.length} rules, ${Object.keys(AREAS[group]).length} constants`);
  assert.equal(n((r) => ['essential', 'advanced', 'platform'].includes(r.level)), list.length, 'every rule has a known level');
  // Prefer fewer settings: a value nobody would change is a documented constant, not a rule.
  assert.ok(list.length <= 120, `${list.length} rules: make values nobody changes constants in src/constants/ instead of adding settings`);
});

test('no catalog rule is fixed: values nobody can change live in src/constants/, not in the app', () => {
  const fixed = createRegistry().list().filter((r) => 'fixed' in r).map((r) => r.id);
  assert.deepEqual(fixed, []);
  for (const file of fs.readdirSync(CATALOG).filter((f) => f.endsWith('.js'))) {
    assert.doesNotMatch(fs.readFileSync(path.join(CATALOG, file), 'utf8'), /\bfixed:\s*(true|false)/, `${file} declares a fixed rule`);
  }
});

test('one constants file per rule group, every export UPPER_SNAKE, defined and not also a rule', () => {
  assert.deepEqual(Object.keys(AREAS), Object.keys(GROUPS), 'constants areas follow the catalog groups, in order');
  const ids = new Set(createRegistry().list().map((r) => r.id));
  const seen = new Map();
  for (const [area, mod] of Object.entries(AREAS)) {
    for (const [name, value] of Object.entries(mod)) {
      assert.match(name, /^[A-Z][A-Z0-9_]*$/, `${area}.${name}: constants are UPPER_SNAKE`);
      assert.notEqual(value, undefined, `${area}.${name} is undefined`);
      assert.ok(!seen.has(name), `${name} is exported by both ${seen.get(name)} and ${area}`);
      seen.set(name, area);
      assert.equal(constant(`${area}.${name}`).value, value);
      if (Array.isArray(value) || (value && typeof value === 'object')) assert.ok(Object.isFrozen(value), `${area}.${name}: a list or object constant is frozen`);
    }
  }
  for (const id of ids) assert.equal(isConstantRef(id), false, `${id} looks like a constant reference`);
});

test('every constants export is documented: a /** */ comment right above it', () => {
  for (const file of fs.readdirSync(CONSTANTS).filter((f) => f.endsWith('.js'))) {
    const missing = undocumentedExports(fs.readFileSync(path.join(CONSTANTS, file), 'utf8'));
    assert.deepEqual(missing, [], `${file}: undocumented exports`);
  }
  // The check itself catches a bare export, and one with only a line comment.
  assert.deepEqual(undocumentedExports('// @ts-check\n\nexport const A = 1;\n\n// why\nexport const B = 2;\n\n/** doc */\nexport const C = 3;\n/**\n * doc\n */\n\nexport const D = 4;\n').map((u) => u.name), ['A', 'B']);
  assert.deepEqual(check().undocumented, []);
});

test('the constants that carried a rule\'s history still say why and where they came from in v2', () => {
  for (const file of fs.readdirSync(CONSTANTS).filter((f) => f.endsWith('.js') && f !== 'index.js')) {
    const text = fs.readFileSync(path.join(CONSTANTS, file), 'utf8');
    const blocks = [...text.matchAll(/\/\*\*([\s\S]*?)\*\/\nexport const (\w+)/g)];
    assert.ok(blocks.length, `${file} has no documented constants`);
    for (const [, body, name] of blocks) {
      if (/^\s*\* Was the fixed rule /m.test(body)) {
        assert.match(body, /\* Why: \S/, `${file} ${name}: no Why`);
        assert.match(body, /\* v2: \S/, `${file} ${name}: no v2 origin`);
      }
    }
  }
});
