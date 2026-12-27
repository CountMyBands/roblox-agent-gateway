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
import { PlaintextFileStore } from '../src/secrets/index.js';
import { makeUploads, addAccount, writePng, TARGET, MODEL } from './uploads-fakes.mjs';
import { AccountStore } from '../src/features/uploads/accounts.js';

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

test('a key signs only the slots it is in; a key in no slot signs nothing and never lands in a slot by itself (no Generic slot, Alex 2026-12-06)', async () => {
  const u = await makeUploads();
  const { account } = await u.feature.api.accounts.save({ label: 'A', key: { value: 'LOOSE' } }, u.hub);
  assert.deepEqual(account.keys[0].uses, [], 'a first key in no slot stays in none');
  await u.feature.api.accounts.save({ id: account.id, key: { value: 'PRODUCTS-ONLY', uses: ['product', 'openCloud'] } }, u.hub);
  const store = u.feature.service.accounts;
  assert.deepEqual(store.active().keys[1].uses, ['product'], 'the retired Generic use is dropped');
  assert.equal(await store.keyFor(store.active(), 'product'), 'PRODUCTS-ONLY');
  assert.equal(await store.keyFor(store.active(), 'image'), '', 'nothing falls through');
  assert.equal(await store.whyNoKey(store.active(), 'image'), "no key in the Keys tab's Images slot");
  await u.call('upload_products', { target_studio_id: TARGET, products: [{ name: 'P', price: 1 }], model: MODEL });
  assert.equal(u.roblox.calls.find((c) => /developer-products$/.test(c.path) && c.method === 'POST').headers['x-api-key'], 'PRODUCTS-ONLY');
});

test('accounts.json migration, once: the Place downloads key also fills Publish; retired marks are left as they are; a file already migrated is left alone', async () => {
  const u = await makeUploads();
  const dir = path.join(u.dataDir, 'uploads');
  const write = (o) => fs.writeFileSync(path.join(dir, 'accounts.json'), JSON.stringify(o));
  write({ activeId: 'a', accounts: [{ id: 'a', label: 'A', keys: [{ id: 'k1', label: 'bands', uses: ['audio', 'video', 'place', 'openCloud'] }, { id: 'k2', label: 'gen', uses: ['openCloud'] }] }] });
  let store = new AccountStore(dir, { secrets: u.secrets });
  assert.deepEqual(store.accounts[0].keys.map((k) => k.uses), [['audio', 'video', 'place', 'openCloud', 'publish'], ['openCloud']], 'the retired marks are not stripped on load (the user, 2026-12-08)');
  assert.equal(store.migrated.length, 1);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8'));
  assert.equal(saved.slotsVersion, 3);
  assert.deepEqual(saved.accounts[0].keys[0].uses, ['audio', 'video', 'place', 'openCloud', 'publish']);
  // Alex empties Publish afterwards: a restart doesn't put it back.
  write({ ...saved, accounts: [{ ...saved.accounts[0], keys: [{ ...saved.accounts[0].keys[0], uses: ['audio', 'place'] }, saved.accounts[0].keys[1]] }] });
  store = new AccountStore(dir, { secrets: u.secrets });
  assert.deepEqual(store.accounts[0].keys[0].uses, ['audio', 'place']);
  assert.deepEqual(store.migrated, []);
});

test('a damaged key record cannot crash startup during account migration', async () => {
  const { dataDir } = await makeUploads();
  const file = path.join(dataDir, 'uploads', 'accounts.json');
  const original = JSON.stringify({ accounts: [{ id: 'a', keys: [null] }] });
  fs.writeFileSync(file, original);
  const u = await makeUploads({ dataDir });
  await assert.rejects(addAccount(u), /accounts.json.*will not overwrite/);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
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

test('testing a cookie never returns it; a dead cookie is marked invalid', async () => {
  const u = await makeUploads();
  const { account } = await u.feature.api.accounts.save({ label: 'A', cookie: 'DEAD' }, u.hub);
  assert.equal(account.cookieValid, false);
  const checked = await u.feature.api.accounts.verify(account.id, u.hub);
  assert.equal(checked.ok, false);
  assert.doesNotMatch(JSON.stringify(checked), /DEAD/);
  await assert.rejects(u.feature.api.accounts.verify('nope', u.hub), /No such account/);
});

test('accounts change from the hub, or a device with devices.canManageKeys; any other is refused naming it', async () => {
  const u = await makeUploads({ values: { machines: { igloo: { 'devices.canApprove': true } } } });
  const device = { caller: { device: 'igloo' } };
  await assert.rejects(u.feature.api.accounts.save({ label: 'X' }, device), (e) => e instanceof RuleRefusal && e.decision.rule === 'devices.canManageKeys');
  await assert.rejects(u.feature.api.accounts.remove('x', device), RuleRefusal);
  // Viewing is fine from anywhere: there is nothing secret in it.
  assert.deepEqual((await u.feature.api.accounts.list()).accounts, []);
});

test('approve and decline: the hub always may; a device only with devices.canApprove; a nameless caller never', async () => {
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
  assert.deepEqual(refusals, ['devices.canApprove', 'devices.canApprove', 'uploads.UPLOADS_APPROVE_NEEDS_CALLER']);
});

test('the dashboard list: pending oldest first, history newest first, the needs-you count, events for the notification', async () => {
  const u = await makeUploads({ values: WAITS });
  const seen = [];
  u.feature.api.events.on('request', (e) => seen.push(e));
  await pending(u);
  await pending(u);
  await u.feature.api.approve(1, u.hub);
  const list = u.feature.api.list();
  assert.deepEqual(list.pending.map((r) => r.id), [2]);
  assert.deepEqual(list.history.map((r) => r.id), [1]);
  assert.equal(list.needsYou, 1);
  assert.equal(list.screening.provider, 'fake');
  assert.ok(seen.length >= 2);
  assert.deepEqual(seen[0].notify, { sound: true, bringToFront: false });
  // Views are copies: changing one cannot change the queue.
  list.pending[0].state = 'completed';
  assert.equal(u.feature.api.get(2).state, 'pending');
});

test('the plaintext file store (secrets.store = plaintextFile) works end to end, as v2 did', async () => {
  const dir = path.join(process.env.TEMP || '/tmp', `uploads-plain-${process.pid}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  const u = await makeUploads({ dataDir: dir, deps: { secrets: new PlaintextFileStore(dir) } });
  await addAccount(u, { key: 'PLAIN-KEY' });
  assert.match(fs.readFileSync(path.join(dir, 'secrets.json'), 'utf8'), /PLAIN-KEY/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'uploads', 'accounts.json'), 'utf8'), /PLAIN-KEY/);
  const r = await u.call('upload_products', { target_studio_id: TARGET, products: [{ name: 'P', price: 1 }], model: MODEL });
  assert.equal(r.data.state, 'completed');
});

test('requests and accounts survive a restart of the feature', async () => {
  const u = await makeUploads({ values: WAITS });
  await pending(u);
  const again = await makeUploads({ values: WAITS, dataDir: u.dataDir, deps: { secrets: u.secrets } });
  assert.equal(again.feature.api.list().pending.length, 1);
  assert.equal((await again.feature.api.accounts.list()).accounts.length, 1);
  // Approval still sends the reviewed snapshot and uses the current key.
  const r = await again.feature.api.approve(1, again.hub);
  assert.equal(r.state, 'completed');
  assert.equal(r.result.items[0].reference, 'rbxassetid://5000');
});

test('an unresumable request leaves Waiting with instructions to send it again', async () => {
  const u = await makeUploads({ values: WAITS });
  await pending(u);
  fs.unlinkSync(u.feature.api.get(1).files[0]);
  const again = await makeUploads({ dataDir: u.dataDir, deps: { secrets: u.secrets } });
  const { pending: waiting, history } = again.feature.api.list();
  assert.equal(waiting.length, 0);
  assert.match(history[0].result.items[0].error, /Send the remaining items again/);
  const status = await again.call('asset_request_status', { request_id: 1 });
  assert.match(status.data.error, /Send the remaining items again/);
  assert.doesNotMatch(JSON.stringify(status.data), /Approved/);
  assert.ok(again.activity.list().some((e) => /Send the remaining items again/.test(e.message)));
});
