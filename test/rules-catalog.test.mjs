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
  assert.ok(r.list().length > 0, 'no rules declared');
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
  assert.ok(essential.length <= 30, `${essential.length} essential rules: the Key rules view should stay short`);
});

test('safety rails explain what they protect', () => {
  for (const r of createRegistry().list().filter((x) => x.safetyRail)) assert.ok(r.why.length >= 15, `${r.id}: why is too thin for a safety rail`);
});

test('every lock names a true constant, never a setting: the hub is always behind Change hub…', () => {
  const r = createRegistry();
  const locked = r.list().filter((x) => x.lockedBy);
  assert.deepEqual(locked.map((x) => [x.id, x.lockedBy]), [['machines.hub', 'machines.MACHINES_HUB_LOCKED']]);
  for (const x of locked) {
    assert.equal(constant(/** @type {string} */ (x.lockedBy)).value, true, `${x.lockedBy} must be true`);
    assert.equal(r.rules.has(/** @type {string} */ (x.lockedBy)), false, 'a lock is not a setting');
  }
  assert.equal(constant('machines.MACHINES_HUB_CHANGE_LABEL').value, 'Change hub…');
  for (const rule of r.list().filter((x) => x.id !== 'uploads.locked')) { // "Unlock" there is the uploads kill switch, not the hub
    assert.doesNotMatch(`${rule.title} ${rule.why} ${rule.agentText ?? ''}`, /unlock/i, `${rule.id}: the hub row says Change hub…, never Unlock`);
  }
});

test('settings that only exist on a machine have no global value', () => {
  const r = createRegistry();
  const machineOnly = r.list().filter((x) => !x.scopes.includes('global')).map((x) => x.id).sort();
  assert.deepEqual(machineOnly, [
    'app.launchAtLogin', 'capture.focusGuard', 'devices.canApprove', 'machines.enabled', 'machines.id', 'machines.label', 'machines.os',
    'playtests.allowed', 'rojo.mayHost', 'rojo.maySync', 'rojo.picker.folders', 'testCopies.maxPerMachine',
  ]);
  assert.throws(() => r.useValues({ global: { 'machines.label': 'PC' } }), /per global/);
});

test('counts by level and group; settings a person can change stay few', (t) => {
  const list = createRegistry().list();
  const n = (/** @type {(r: any) => boolean} */ f) => list.filter(f).length;
  const constants = Object.values(AREAS).reduce((sum, mod) => sum + Object.keys(mod).length, 0);
  t.diagnostic(`${list.length} rules (all editable), ${constants} constants in src/constants/`);
  for (const level of ['essential', 'advanced', 'platform']) t.diagnostic(`  ${level}: ${n((r) => r.level === level)}`);
  for (const [group, rules] of Object.entries(GROUPS)) t.diagnostic(`  ${group}: ${rules.length} rules, ${Object.keys(AREAS[group]).length} constants`);
  assert.equal(n((r) => ['essential', 'advanced', 'platform'].includes(r.level)), list.length, 'every rule has a known level');
  // Alex (2026-12-04): "If everyone would have it on, or everyone would have
  // it off, it isn't a setting." A value everyone shares is a documented
  // constant, not a rule; 32 settings after the cut. 36 since the screening
  // engine and fallback engine (Claude Code or Codex) became choices: people
  // have one program or the other (Alex, 2026-12-04), both under Advanced. 34 since
  // "Agents may start Play" and "Agents may record video here" became their tool switches (Alex, Q1). 33 since
  // "Agents may open places" became open_place and open_test_copy's switches per machine. 32 since
  // "Gateway may pick this machine" (autoPick) merged into "Playtests here" (Alex, Q2 B). 37 since
  // the three approval switches became one per asset type (Alex, 2026-12-05: the two lists). 36 since
  // "Scripted test copies at once" merged into "Test copies at once" (Alex, 2026-12-07). 37 since
  // "Playtest order" (Alex, 2026-12-07: "like i can pick where playtests go?"). 40 since publishing on the
  // tailnet and the release repository became settings again (2026-12-07: no special rules for one person's
  // setup; everything a person would set differently is a setting). 41 since where a machine's game repos
  // live (the Rojo picker's folders) became a setting per machine. 42 since each machine's "Machine id"
  // (Alex, 2026-12-07: "Machine ids must be changeable … The id field: it can be edited"). 44 since
  // "Sync order" and "Save the synced Studio first" (what was a hub-only rule in code is a setting). 50 since the
  // stuck-Studio and stale-link restarts, the three notifications and the Mac focus guard became settings again
  // (2026-12-07: a person may want any of them off; nothing fixed for one setup).
  assert.ok(list.length <= 50, `${list.length} rules: make values everyone shares constants in src/constants/ instead of adding settings`);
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
    // \r?: a checkout with core.autocrlf (the hub's Git default) has CRLF files.
    const blocks = [...text.matchAll(/\/\*\*([\s\S]*?)\*\/\r?\nexport const (\w+)/g)];
    assert.ok(blocks.length, `${file} has no documented constants`);
    for (const [, body, name] of blocks) {
      if (/^\s*\* Was the fixed rule /m.test(body)) {
        assert.match(body, /\* Why: \S/, `${file} ${name}: no Why`);
        assert.match(body, /\* v2: \S/, `${file} ${name}: no v2 origin`);
      }
    }
  }
});
