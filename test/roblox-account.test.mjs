// playtests.robloxAccount (the user 2026-12-12: MacBook's Studio signed into another Roblox account and its test copies
// ran there unnoticed): which account counts, the pick passing a machine over, and Devices showing it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { pickPlaytestMachines } from '../src/core/playtestPick.js';
import { machineProblems } from '../src/features/deviceHealth/index.js';
import { sameAccount } from '../src/features/signIn/index.js';

test('sameAccount: a user id matches the id, a name matches the @name in any case; empty matches anything', () => {
  assert.equal(sameAccount('', 'N1', '@a'), true);
  assert.equal(sameAccount('123', '123', 'Some (@a)'), true);
  assert.equal(sameAccount('123', '456', 'Some (@a)'), false);
  assert.equal(sameAccount('@Right', '1', 'Display (@right)'), true);
  assert.equal(sameAccount('right', '1', '@right'), true);
  assert.equal(sameAccount('right', '1', '@other'), false);
  assert.equal(sameAccount('right', '1', 'user 1'), false, 'a name never matches an account known only by id');
});

test('a machine whose Studio runs as another account is passed over with both names; the setting is a safety rail, empty by default', () => {
  const r = createRegistry();
  r.useValues({ machines: { mac: { 'playtests.allowed': true }, edu: { 'playtests.allowed': true } } });
  const up = (id, extra = {}) => ({ id, label: id, enabled: true, state: 'connected', ...extra });
  const p = pickPlaytestMachines({ rules: r, machines: [up('mac', { wrongAccount: { account: '@other', expected: 'right' } }), up('edu')], hub: null });
  assert.deepEqual(p.candidates, ['edu']);
  const skip = p.skipped.find((s) => s.machine === 'mac');
  assert.equal(skip.decision.rule, 'playtests.robloxAccount');
  assert.deepEqual([skip.decision.detail.account, skip.decision.detail.expected], ['@other', 'right']);
  const alone = pickPlaytestMachines({ rules: r, machines: [up('mac', { wrongAccount: { account: '@other', expected: 'right' } })], hub: null });
  assert.equal(alone.refusal.rule, 'playtests.robloxAccount');
  const rule = r.get('playtests.robloxAccount', { machine: 'mac' });
  assert.equal(rule, '');
});

test('Devices: a connected machine on the wrong account shows it with the recheck button; down, it does not', () => {
  const m = { id: 'mac', label: 'Mac', enabled: true, connected: true, wrongAccount: { account: '@other', expected: 'right' } };
  const [p] = machineProblems(m);
  assert.equal(p.reason, 'wrongAccount');
  assert.equal(p.fix, 'recheckSignIn');
  assert.match(p.text, /Mac is signed into @other, not right/);
  assert.ok(!machineProblems({ ...m, connected: false }).some((x) => x.reason === 'wrongAccount'));
});
