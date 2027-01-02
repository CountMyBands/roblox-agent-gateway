// Accounts and the dashboard API: keys and cookies live only in the secret
// store, views never carry a secret, and who may approve, decline or change
// accounts. v2 specs: test/assets-accounts.test.mjs and the dashboard parts
// of test/assets.test.mjs; the per-device permission is new in v3
// (rule devices.canApprove).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { RuleRefusal } from '../src/rules/decision.js';
import { makeUploads, addAccount, writePng, TARGET, MODEL } from './uploads-fakes.mjs';

const pending = async (u) => {
  await addAccount(u);
  await u.call('upload_images', { target_studio_id: TARGET, images: [{ file: writePng(u.dataDir, 'a.png') }], model: MODEL });
  await u.feature.service.settled();
};
const WAITS = { global: { 'uploads.autoUpload.images': false } };

test('keys and cookies are stored only in the secret store; accounts.json and every view hold none', async () => {
  let now = Date.parse('2026-12-04T12:00:00Z');
  const u = await makeUploads({ now: () => now });
  const saved = await u.feature.api.accounts.save({ label: 'Main', userId: '"111"', cookie: "'GOOD-COOKIE'", key: { value: ' "KEY-ABC" ', uses: ['image', 'bogus'], label: 'Images key' } }, u.hub);
  const id = saved.account.id;
  assert.equal(await u.secrets.get(`uploads.account.${id}.cookie`), 'GOOD-COOKIE', 'pasted quotes stripped');
  const keyId = saved.account.keys[0].id;
  assert.equal(await u.secrets.get(`uploads.account.${id}.key.${keyId}`), 'KEY-ABC');
  const onDisk = fs.readFileSync(path.join(u.dataDir, 'uploads', 'accounts.json'), 'utf8');
  assert.doesNotMatch(onDisk, /GOOD-COOKIE|KEY-ABC/);
  assert.equal(saved.account.userId, '111');
  assert.deepEqual(saved.account.keys[0].uses, ['image']);
  // The cookie was checked with Roblox as it was saved.
  assert.equal(saved.account.cookieValid, true);
  assert.equal(saved.account.identity.name, 'tester');
  now += 2 * 24 * 3600_000;
  const view = await u.feature.api.accounts.list();
  const text = JSON.stringify(view);
  assert.doesNotMatch(text, /GOOD-COOKIE|KEY-ABC/);
  assert.equal(view.accounts[0].cookie.setAgo, 'set 2 days ago');
  assert.equal(view.accounts[0].keys[0].setAgo, 'set 2 days ago');
  assert.equal(view.accounts[0].keys[0].present, true);
  assert.equal(view.active.id, id, 'the first account becomes active');
  assert.ok(view.keyUses.some((k) => k.id === 'place' && k.label === 'Place downloads'));
  assert.equal(view.accounts[0].avatar, 'https://example.invalid/icon.png');
});

test('a blank secret keeps what is stored; a key can be relabelled or removed; removing an account removes its secrets', async () => {
  const u = await makeUploads();
  const { account } = await u.feature.api.accounts.save({ label: 'A', cookie: 'C1', key: { value: 'K1' } }, u.hub);
  const keyId = account.keys[0].id;
  await u.feature.api.accounts.save({ id: account.id, cookie: '', key: { id: keyId, value: '', label: 'renamed' } }, u.hub);
  assert.equal(await u.secrets.get(`uploads.account.${account.id}.cookie`), 'C1');
  assert.equal(await u.secrets.get(`uploads.account.${account.id}.key.${keyId}`), 'K1');
  const view = await u.feature.api.accounts.list();
  assert.equal(view.accounts[0].keys[0].label, 'renamed');
  await u.feature.api.accounts.save({ id: account.id, key: { id: keyId, remove: true } }, u.hub);
  assert.equal(await u.secrets.has(`uploads.account.${account.id}.key.${keyId}`), false);
  await u.feature.api.accounts.remove(account.id, u.hub);
  assert.deepEqual(await u.secrets.names(`uploads.account.${account.id}.`), []);
  assert.equal((await u.feature.api.accounts.list()).accounts.length, 0);
});

test('unreadable upload stores stay intact and report their own errors without stopping startup', async () => {
  const { dataDir } = await makeUploads();
  const files = ['accounts.json', 'requests.json', 'ledger.json'].map((name) => path.join(dataDir, 'uploads', name));
  for (const file of files) fs.writeFileSync(file, '{broken');
  const u = await makeUploads({ dataDir });
  const { queue, accounts, ledger } = u.feature.service;
  await assert.rejects(addAccount(u), /accounts.json.*will not overwrite/);
  assert.equal(accounts.active(), null);
  assert.deepEqual(await u.secrets.names(), []);
  assert.throws(() => queue.create({ tool: 'upload_images' }), /requests.json.*will not overwrite/);
  assert.deepEqual(queue.pending(), []);
  assert.throws(() => ledger.record('hash', { assetId: '42' }), /ledger.json.*will not overwrite/);
  for (const file of files) {
    assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
    assert.ok(u.activity.list().some((e) => e.message?.includes(file)));
  }
});

test('approve, decline and Screen again: the hub always may; a device only with devices.canApprove; a nameless caller never', async () => {
  const u = await makeUploads({ values: { ...WAITS, machines: { igloo: { 'devices.canApprove': true } } } });
  await pending(u);
  await pending(u);
  // A device without the permission (the default) is refused, as a Decision naming the rule.
  await assert.rejects(u.feature.api.approve(1, { caller: { device: 'agent' } }), (e) => {
    assert.ok(e instanceof RuleRefusal);
    assert.equal(e.decision.rule, 'devices.canApprove');
    assert.equal(e.message, "'agent' may not approve uploads: turn on \"Can approve uploads\" for it on the hub. (rule: Can approve uploads)");
    return true;
  });
  assert.throws(() => u.feature.api.decline(1, { caller: { device: 'agent' } }), RuleRefusal);
  assert.throws(() => u.feature.api.rescreen(1, { caller: { device: 'agent' } }), RuleRefusal);
  await assert.rejects(u.feature.api.approve(1, {}), (e) => e instanceof RuleRefusal && e.decision.constant === 'uploads.UPLOADS_APPROVE_NEEDS_CALLER');
  assert.equal(u.feature.api.get(1).state, 'pending', 'nothing was decided');
  // A device with the permission approves every upload.
  const approved = await u.feature.api.approve(1, { caller: { device: 'igloo' } });
  assert.equal(approved.state, 'completed');
  assert.equal(approved.approvedBy, 'igloo');
  // The hub declines; the agent reads the reason per item.
  const declined = u.feature.api.decline(2, { caller: { hub: true }, reason: 'wrong colour' });
  assert.equal(declined.state, 'denied');
  const r = await u.call('asset_request_status', { request_id: 2, wait: false });
  assert.equal(r.data.items[0].error, 'declined: wrong colour');
  assert.equal(r.data.deny_reason, 'wrong colour');
  const refusals = u.decisions().filter((d) => d.action === 'refuse').map((d) => d.rule ?? d.constant);
  assert.deepEqual(refusals, ['devices.canApprove', 'devices.canApprove', 'devices.canApprove', 'uploads.UPLOADS_APPROVE_NEEDS_CALLER']);
});
