// Where test copies go (src/core/playtestPick.js) and what a copy is named
// (src/core/testCopy.js). Pure functions: no machines, no gateway.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Decision } from '../src/rules/decision.js';
import { pickPlaytestMachines } from '../src/core/playtestPick.js';
import { purposeFrom } from '../src/core/testCopy.js';
import { unfixedRegistry } from './helpers.mjs';

const up = (id, extra = {}) => ({ id, label: `${id} label`, enabled: true, state: 'connected', ...extra });
const MACHINES = [up('win'), up('agent'), up('igloo'), up('mac2')];

/** A registry with rule values: {global: {...}, machines: {m: {...}}}. */
function rules(values = {}) {
  const r = createRegistry();
  r.useValues(values);
  return r;
}
const allow = (...ids) => Object.fromEntries(ids.map((id) => [id, { 'playtests.allowed': true }]));
const pick = (r, o = {}) => pickPlaytestMachines({ rules: r, machines: MACHINES, hub: 'win', ...o });
const said = (r, init) => new Decision(r, init).forAgent();

test('with no machine allowed, the hub plays and a named machine is not refused (v2 with no playtest machine)', () => {
  const r = rules();
  assert.deepEqual(pick(r), { mode: 'hub', candidates: ['win'], skipped: [] });
  assert.deepEqual(pick(r, { asked: 'igloo' }).candidates, ['igloo']);
  // v2 checks room and sign-in there, not the connection or autoPick
  const busy = rules({ machines: { win: { 'testCopies.maxPerMachine': 1, 'playtests.autoPick': false } } });
  assert.deepEqual(pick(busy, { machines: [up('win', { state: 'down' }), up('agent')] }).candidates, ['win']);
  const full = pick(busy, { machines: [up('win', { copies: 1 }), up('agent')] });
  assert.deepEqual(full.candidates, []);
  assert.equal(full.refusal.rule, 'testCopies.maxPerMachine');
  assert.equal(full.refusal.action, 'refuse');
  assert.match(said(busy, full.refusal), /'win' already has 1 test copies open, its limit/);
});

test('with the hub fallback off and nothing allowed, every copy is refused naming the rule', () => {
  const r = rules({ global: { 'playtests.hubWhenNoneAllowed': false } });
  const p = pick(r);
  assert.equal(p.refusal.rule, 'playtests.hubWhenNoneAllowed');
  assert.match(said(r, p.refusal), /No machine allows playtests/);
});

test("the user's import (agent allowed) sends every copy to agent and refuses the hub and other PCs", () => {
  const r = rules({ machines: allow('agent') });
  assert.deepEqual(pick(r), { mode: 'allowed', candidates: ['agent'], skipped: [] });
  for (const other of ['win', 'igloo']) {
    const p = pick(r, { asked: other });
    assert.equal(p.refusal.rule, 'playtests.allowed');
    assert.equal(said(r, p.refusal), `Playtests are not allowed on '${other}'. They go to 'agent': leave out machine and open_test_copy picks one. (rule: Agents may open test copies here)`);
  }
  // agent down: no fallback to the hub, and v2's wording
  const down = pick(r, { machines: [up('win'), up('agent', { state: 'down' })] });
  assert.deepEqual(down.candidates, []);
  assert.equal(down.refusal.rule, 'playtests.hubWhenAllowedDown');
  assert.match(said(r, down.refusal), /^'agent' allows playtests but is not connected right now\. .*Do not playtest on 'win' or any other machine\./);
  // allowed but turned off: none allowed, so the hub plays, as v2 does with a disabled playtest machine
  assert.deepEqual(pick(r, { machines: [up('win'), up('agent', { enabled: false, state: 'disabled' })] }).candidates, ['win']);
});

test('several allowed machines: only usable ones are candidates, fewest copies then shortest queue first', () => {
  const r = rules({ machines: { ...allow('agent', 'igloo', 'mac2'), igloo: { 'playtests.allowed': true, 'playtests.autoPick': false }, mac2: { 'playtests.allowed': true, 'testCopies.maxPerMachine': 2 } } });
  const machines = [up('win'), up('agent', { copies: 2, queue: 0 }), up('igloo'), up('mac2', { copies: 1, queue: 3 }), up('spare', { copies: 0 })];
  const p = pick(r, { machines: [...machines, up('mac3', { copies: 1, queue: 1 })] });
  assert.deepEqual(p.candidates, ['mac2', 'agent'], 'igloo has autoPick off; mac3 does not allow playtests');
  assert.deepEqual(p.skipped.map((s) => [s.machine, s.decision.rule, s.decision.action]), [['igloo', 'playtests.autoPick', 'skip']]);

  const r2 = rules({ machines: allow('agent', 'mac2') });
  const tied = pick(r2, { machines: [up('win'), up('agent', { copies: 1, queue: 2 }), up('mac2', { copies: 1, queue: 0 })] });
  assert.deepEqual(tied.candidates, ['mac2', 'agent']);
  // autoPick off keeps a machine out of automatic picks only; naming it still works
  assert.deepEqual(pick(r, { machines, asked: 'igloo' }).candidates, ['igloo']);
});

test('each machine passed over gets a Decision naming its rule; none left refuses with every reason', () => {
  const r = rules({ machines: { ...allow('agent', 'mac2'), mac2: { 'playtests.allowed': true, 'testCopies.maxPerMachine': 1 } } });
  const machines = [up('win'), up('agent', { signIn: 'signed_out' }), up('mac2', { copies: 1 })];
  const p = pick(r, { machines });
  assert.deepEqual(p.candidates, []);
  assert.deepEqual(p.skipped.map((s) => [s.machine, s.decision.rule]), [['agent', 'signIn.refuseLaunches'], ['mac2', 'testCopies.maxPerMachine']]);
  for (const s of p.skipped) assert.doesNotThrow(() => new Decision(r, s.decision));
  assert.equal(p.refusal.rule, 'playtests.allowed');
  assert.equal(said(r, p.refusal), "No machine that allows playtests can take a test copy right now: 'agent' is signed out of Studio; 'mac2' has 1 of 1 test copies open. Wait a minute and try again; if it stays this way, tell the user. Do not playtest on 'win' or any other machine. (rule: Agents may open test copies here)");
  assert.match(said(r, p.skipped[0].decision), /Studio on 'agent' is signed out\. Nothing was launched/);
});

test('the hub steps in for unavailable allowed machines only when playtests.hubWhenAllowedDown is on', () => {
  const machines = [up('win'), up('agent', { state: 'down' }), up('mac2', { state: 'connecting' })];
  const r = rules({ global: { 'playtests.hubWhenAllowedDown': true }, machines: allow('agent', 'mac2') });
  const p = pick(r, { machines });
  assert.equal(p.mode, 'hubFallback');
  assert.deepEqual(p.candidates, ['win']);
  assert.equal(p.fallback.rule, 'playtests.hubWhenAllowedDown');
  assert.equal(p.skipped.length, 2);
  // a named machine that is not allowed is still refused
  assert.equal(pick(r, { machines, asked: 'win' }).refusal.rule, 'playtests.allowed');
  // a full hub can't step in either
  const full = rules({ global: { 'playtests.hubWhenAllowedDown': true }, machines: { ...allow('agent'), win: { 'testCopies.maxPerMachine': 1 } } });
  const q = pick(full, { machines: [up('win', { copies: 1 }), up('agent', { state: 'down' })] });
  assert.deepEqual(q.candidates, []);
  assert.equal(q.refusal.rule, 'playtests.hubWhenAllowedDown', "the allowed machine's own reason");
});

test('a named machine that does not exist or is off is refused naming machines.enabled', () => {
  const r = rules({ machines: allow('agent') });
  assert.equal(pick(r, { asked: 'ghost' }).refusal.rule, 'machines.enabled');
  assert.equal(pick(rules(), { asked: 'off', machines: [up('win'), up('off', { enabled: false })] }).refusal.rule, 'machines.enabled');
  assert.match(said(r, pick(r, { asked: 'ghost' }).refusal), /Machine 'ghost' is not enabled/);
});

test("a test copy's purpose: explicit purpose or label, else the intent, one line, cut to the rule's length", () => {
  const r = rules();
  assert.equal(purposeFrom({ purpose: '  Edge cleanup verify ', intent: 'Check edges' }, r), 'Edge cleanup verify');
  assert.equal(purposeFrom({ label: 'Lobby suite', intent: 'Run the lobby suite' }, r), 'Lobby suite');
  assert.equal(purposeFrom({ purpose: '   ', intent: 'Verify the\n  door opens' }, r), 'Verify the door opens');
  assert.equal(purposeFrom({ project: 'x' }, r), null);
  assert.equal(purposeFrom(undefined, r), null);
  const max = r.get('testCopies.purposeMaxChars');
  const long = purposeFrom({ intent: 'word '.repeat(60) }, r);
  assert.ok(long.length <= max && long.endsWith('…'), long);
  const short = unfixedRegistry(['testCopies.purposeMaxChars']);
  short.useValues({ global: { 'testCopies.purposeMaxChars': 10 } });
  assert.equal(purposeFrom({ intent: 'Check the door opens' }, short), 'Check the…');
});
