// Uploads signed by an alt account's key (orchestrator: "the user wants an alt account's key used ... e.g. asset uploads"):
//   - the key the Keys tab resolves for the use signs, read when the card is read and again at approval;
//   - its owner (from the key's check with Open Cloud) is who an asset upload is created as when that is not the
//     user who owns the place (UPLOADS_ALT_KEY_CREATES_AS_OWNER); kinds the game can't use from another owner get a
//     "Use" grant at approval only when the Keys tab's switch is on and the key may (UPLOADS_ALT_KEY_GRANT_TYPES),
//     else the card's warning says the owner must grant it;
//   - passes and products only warn (UPLOADS_ALT_KEY_WARN_EXPERIENCE, Q3 = A);
//   - History records uploadedAs and grant.
// Fakes only: no key, Studio or Roblox call is real.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createKeys } from '../src/features/keys/index.js';
import { KEYS_AUTO_GRANT_DEFAULT, KEYS_INTROSPECT_URL } from '../src/constants/accounts.js';
import { MODEL, TARGET, makeUploads, writePng, writeWav } from './uploads-fakes.mjs';

const MAIN = 'MAIN-KEY-VALUE';
const ALT = 'ALT-KEY-VALUE';
const PLACE = { placeId: 1, universeId: 2, creatorId: 111, creatorType: 'User', name: 'Alexs Game' };
const ASSETS = [{ name: 'asset', operations: ['read', 'write'] }];
const GRANTS = { name: 'asset-permissions', operations: ['write'] };

/** Open Cloud's introspection, by key value: main is the user's (111), alt is 333's. @param {{altScopes?: *[]}} [o] */
function introspection({ altScopes = ASSETS } = {}) {
  const owners = { [MAIN]: { name: 'main', authorizedUserId: 111, scopes: [...ASSETS, { name: 'developer-product', operations: ['write'] }] }, [ALT]: { name: 'alt', authorizedUserId: 333, scopes: altScopes } };
  return async (/** @type {string} */ url, /** @type {*} */ init) => {
    assert.equal(url, KEYS_INTROSPECT_URL);
    const body = owners[JSON.parse(init.body).apiKey];
    return new Response(JSON.stringify(body ? { ...body, enabled: true, expired: false } : {}), { status: body ? 200 : 401, headers: { 'content-type': 'application/json' } });
  };
}

/** Uploads + Keys on fakes: the user's key in the Generic slot, the alt's key in the audio, image and product slots. @param {{altScopes?: *[], values?: *}} [o] */
async function setup(o = {}) {
  const u = await makeUploads({ place: PLACE, values: o.values ?? { global: { 'uploads.autoUpload.audio': false, 'uploads.autoUpload.images': false, 'uploads.autoUpload.passEdits': false } } });
  // Roblox's user names, and its answer to a grant.
  u.roblox.routes.users = (/** @type {*} */ c) => (c.host === 'users.roblox.com' ? new Response(JSON.stringify({ id: 0, name: c.path.endsWith('/333') ? 'altguy' : 'alex', displayName: c.path.endsWith('/333') ? 'Alt Guy' : 'the user' }), { headers: { 'content-type': 'application/json' } }) : null);
  u.roblox.routes.grant = (/** @type {*} */ c) => (c.path === '/asset-permissions-api/v1/assets/permissions' ? new Response(JSON.stringify({ successAssetIds: [] }), { headers: { 'content-type': 'application/json' } }) : null);
  const keys = createKeys({ uploads: u.feature, secrets: u.secrets, dataDir: path.join(u.dataDir, 'uploads'), activity: u.activity, fetch: introspection(o) });
  await keys.add({ label: 'the user main', value: MAIN, uses: ['openCloud'] }, u.hub.caller);
  await keys.add({ label: 'Alt key', value: ALT, uses: ['audio', 'image', 'product'] }, u.hub.caller);
  const card = async (/** @type {number} */ id) => (await u.feature.api.listWithSigners()).pending.find((/** @type {*} */ r) => r.id === id);
  const assetCalls = () => u.roblox.calls.filter((c) => c.path === '/assets/v1/assets' && c.method === 'POST').map((c) => JSON.parse(c.field('request')));
  const grants = () => u.roblox.calls.filter((c) => c.path === '/asset-permissions-api/v1/assets/permissions');
  return { u, keys, card, assetCalls, grants };
}

test('an alt key in a slot signs; its asset is created as the alt; open-use kinds need no grant', async () => {
  const { u, card, assetCalls, grants } = await setup();
  await u.call('upload_images', { target_studio_id: TARGET, images: [{ file: writePng(u.dataDir, 'a.png') }], model: MODEL });
  const c = await card(1);
  assert.deepEqual(c.signer.owner, { userId: '333', name: 'Alt Guy' });
  assert.equal(c.signer.label, 'Alt key');
  assert.equal(c.signer.source, 'slot');
  assert.deepEqual(c.creator, { type: 'user', id: '333', name: 'Alt Guy' }, 'created as the alt');
  assert.equal(c.grant, null);
  assert.equal(c.warning, null);
  assert.ok(!JSON.stringify(c).includes(ALT), 'the card never carries the key');
  await u.feature.api.approve(1, u.hub);
  assert.deepEqual(assetCalls()[0].creationContext.creator, { userId: '333' });
  assert.equal(grants().length, 0);
  const done = u.feature.api.list().history[0];
  assert.deepEqual(done.uploadedAs, { userId: '333', name: 'Alt Guy', keyLabel: 'Alt key' });
  assert.equal(done.grant ?? null, null);
});

test('audio by an alt: with automatic grants turned off the card warns and nothing is granted', async () => {
  const { u, keys, card, grants } = await setup();
  await keys.setOptions({ autoGrant: false }, u.hub.caller);
  await u.call('upload_audios', { target_studio_id: TARGET, audios: [{ file: writeWav(u.dataDir, 'boom.wav') }], model: MODEL });
  const c = await card(1);
  assert.deepEqual(c.grant, { needed: true, universeId: '2', experienceName: 'Fake Game', assetType: 'Audios', auto: false });
  assert.equal(c.warning, "Alt Guy will own it, so Fake Game can't use it until Alt Guy grants it on Creator Hub (automatic grants are off in Keys).");
  assert.ok(u.feature.api.get(1).banners.some((b) => b.text === c.warning), 'and as a banner on the card');
  await u.feature.api.approve(1, u.hub);
  assert.equal(grants().length, 0);
  assert.equal(u.feature.api.list().history[0].grant ?? null, null);
});

test('audio by an alt with automatic grants on: a key without asset-permissions:write warns; one with it grants the game Use at approval', async () => {
  const without = await setup();
  await without.u.call('upload_audios', { target_studio_id: TARGET, audios: [{ file: writeWav(without.u.dataDir, 'boom.wav') }], model: MODEL });
  assert.match((await without.card(1)).warning, /\(its key lacks asset-permissions:write\)\.$/);

  const s = await setup({ altScopes: [...ASSETS, GRANTS] });
  assert.equal(KEYS_AUTO_GRANT_DEFAULT, true, "the user's answer 4 = A");
  assert.equal((await s.keys.list()).options.autoGrant, true, 'on by default');
  await assert.rejects(s.keys.setOptions({ autoGrant: 'yes' }, s.u.hub.caller), /true or false/);
  await s.u.call('upload_audios', { target_studio_id: TARGET, audios: [{ file: writeWav(s.u.dataDir, 'boom.wav') }], model: MODEL });
  const c = await s.card(1);
  assert.equal(c.grant.auto, true);
  assert.equal(c.grant.text, "Grants Fake Game use (can't be undone)", 'the card says what approving does');
  assert.equal(c.warning, null);
  await s.u.feature.api.approve(1, s.u.hub);
  const [grant] = s.grants();
  assert.equal(grant.method, 'PATCH');
  assert.equal(grant.headers['x-api-key'], ALT, 'signed by the alt, its owner');
  assert.deepEqual(JSON.parse(grant.text), { subjectType: 'Universe', subjectId: '2', action: 'Use', requests: [{ assetId: '5000', grantToDependencies: true }] });
  const done = s.u.feature.api.list().history[0];
  assert.deepEqual(done.grant, { universeId: '2', ok: true });
  assert.equal(done.result.items[0].grant.ok, true);
});

test('a switch someone used is kept across a restart; one never used follows the default, even if a key check wrote it off', async () => {
  // Each on its own hub: a restarted copy writes keys.json too, so two in one folder would race.
  const restart = (s) => createKeys({ uploads: s.u.feature, secrets: s.u.secrets, dataDir: path.join(s.u.dataDir, 'uploads'), activity: s.u.activity, fetch: introspection() });
  // Before: keys.json kept autoGrant false beside every key check, though nobody chose it.
  const never = await setup();
  fs.writeFileSync(path.join(never.u.dataDir, 'uploads', 'keys.json'), JSON.stringify({ checks: {}, options: { autoGrant: false } }));
  assert.equal(restart(never).autoGrant(), KEYS_AUTO_GRANT_DEFAULT, 'never chosen: the default');
  for (const choice of [false, true]) {
    const s = await setup();
    await s.keys.setOptions({ autoGrant: choice }, s.u.hub.caller);
    assert.equal(restart(s).autoGrant(), choice, `chosen ${choice ? 'on' : 'off'}: kept`);
  }
});

test('a product signed by an alt warns on its card and still goes ahead (Q3 = A); a key swapped into the slot while it waits signs instead', async () => {
  const { u, keys, card } = await setup();
  await u.call('upload_products', { target_studio_id: TARGET, products: [{ name: 'P', price: 1 }], model: MODEL });
  const c = await card(1);
  assert.equal(c.creator.id, '111', 'made in the experience: its owner');
  assert.equal(c.warning, "The key's owner, Alt Guy, is not the user, who owns Fake Game: Roblox refuses this unless Alt Guy has rights in that experience.");
  // the user drags his own key into the product slot before approving: the card and the upload follow.
  const main = (await keys.list()).keys.find((/** @type {*} */ k) => k.label === 'the user main');
  await keys.assign('product', main.id, u.hub.caller);
  const after = await card(1);
  assert.equal(after.signer.label, 'the user main');
  assert.equal(after.warning, null);
  await u.feature.api.approve(1, u.hub);
  const created = u.roblox.calls.find((x) => /developer-products/.test(x.path) && x.method === 'POST');
  assert.equal(created.headers['x-api-key'], MAIN);
  assert.equal(u.feature.api.list().history[0].uploadedAs.keyLabel, 'the user main');
});

test('a use with no key and a Generic key without its scopes is refused at approval with why, and the card says so', async () => {
  const { u, keys, card } = await setup();
  const alt = (await keys.list()).keys.find((/** @type {*} */ k) => k.label === 'Alt key');
  await keys.assign('audio', null, u.hub.caller);
  void alt;
  // The Generic key (the user's) has asset scopes, so it covers audio; take them away by emptying Generic too.
  const main = (await keys.list()).keys.find((/** @type {*} */ k) => k.label === 'the user main');
  await keys.assign('openCloud', null, u.hub.caller);
  void main;
  await u.call('upload_audios', { target_studio_id: TARGET, audios: [{ file: writeWav(u.dataDir, 'boom.wav') }], model: MODEL });
  const c = await card(1);
  assert.equal(c.signer, null);
  assert.match(c.warning, /no key in the audio slot, and the Generic Open Cloud slot is empty/);
  const r = await u.feature.api.approve(1, u.hub);
  assert.equal(r.state, 'failed');
  assert.match(r.error, /no key in the audio slot/);
});

test('KEYS_HOLD_MODERATED: a 403 "User is moderated" holds that key: the rest of the request is not sent, its slots refuse (never another key or Studio), open_cloud_invoke too, until a person clears the hold (never a check)', async () => {
  const { u, keys, assetCalls } = await setup();
  let moderated = false;
  const sent = () => assetCalls().length;
  // Roblox moderates the account at the second file (its call is already counted when the route runs).
  u.roblox.routes.moderated = (c) => (c.path === '/assets/v1/assets' && c.method === 'POST' && (moderated || (moderated = sent() === 2))
    ? new Response(JSON.stringify({ code: 'PERMISSION_DENIED', message: 'User is moderated' }), { status: 403, headers: { 'content-type': 'application/json' } }) : null);
  const files = ['a.png', 'b.png', 'c.png'].map((n) => ({ file: writePng(u.dataDir, n) }));
  await u.call('upload_images', { target_studio_id: TARGET, images: files, model: MODEL });
  const done = await u.feature.api.approve(1, u.hub);
  const items = done.result.items;
  assert.deepEqual(items.map((i) => i.ok), [true, false, false]);
  assert.match(items[1].error, /User is moderated/);
  assert.match(items[2].error, /^the Roblox account behind the key 'Alt key' is moderated, so nothing signs with it until its owner says the moderation is over and the hold is cleared on the key in Keys/);
  assert.equal(sent(), 2, 'the third was never sent');
  const view = await keys.list();
  const alt = view.keys.find((k) => k.label === 'Alt key');
  assert.equal(alt.status, 'moderated');
  assert.match(alt.held.reason, /User is moderated/);
  assert.deepEqual(['image', 'audio', 'product'].map((use) => view.slots.find((s) => s.use === use).status), ['moderated', 'moderated', 'moderated']);
  assert.ok(u.decisions().some((d) => d.constant === 'accounts.KEYS_HOLD_MODERATED' && d.action === 'hold'));

  // The next upload for those slots refuses, naming why; the Generic key (the user main) never signs it instead.
  u.roblox.routes.moderated = () => null;
  const before = sent();
  await u.call('upload_images', { target_studio_id: TARGET, images: [{ file: writePng(u.dataDir, 'd.png') }], model: MODEL });
  const refused = await u.feature.api.approve(2, u.hub);
  assert.equal(refused.state, 'failed', JSON.stringify(refused.error));
  assert.match(refused.error, /the Roblox account behind the key 'Alt key' is moderated/);
  assert.equal(sent(), before, 'nothing sent');

  // KEYS_HOLD_CLEARS_ON_CHECK off: Refresh succeeding (Roblox still accepts a banned account's key) keeps the hold.
  const refreshed = await keys.check(alt.id);
  assert.equal(refreshed.keys.find((k) => k.label === 'Alt key').status, 'moderated');
  // Clear hold: a person says it is over.
  const after = await keys.clearHold(alt.id, null);
  assert.equal(after.keys.find((k) => k.label === 'Alt key').held, null);
  assert.equal(after.slots.find((s) => s.use === 'image').status, 'ok');
});

test('KEYS_HOLD_MODERATED: a held Generic key refuses open_cloud_invoke, never falling back to Studio\'s sign-in', async () => {
  const { u, keys } = await setup();
  const main = (await keys.list()).keys.find((k) => k.label === 'the user main');
  assert.equal(keys.noteError(main.id, 'HTTP 403 from /cloud/v2/x: User is moderated'), true);
  assert.equal(keys.noteError(main.id, 'HTTP 500: boom'), false, 'other errors hold nothing');
  const g = await keys.genericKey();
  assert.match(g.held, /'the user main' is moderated/);
  assert.equal(g.apiKey, '');
});

test('TEST_COPIES_DOWNLOAD_FALLBACK_KEYS: downloadKeys gives the keys whose check grants legacy-asset:manage, never the skipped or a held one', async () => {
  const { keys } = await setup({ altScopes: [...ASSETS, { name: 'legacy-asset', operations: ['manage'] }] });
  const view = await keys.list();
  const main = view.keys.find((k) => k.label === 'the user main');
  const alt = view.keys.find((k) => k.label === 'Alt key');
  assert.deepEqual((await keys.downloadKeys(main.id)).map((k) => [k.label, k.apiKey]), [['Alt key', ALT]], 'main lacks the scope; alt has it');
  assert.deepEqual(await keys.downloadKeys(alt.id), [], 'the skipped key (the Place downloads one) is never a fallback');
  keys.noteError(alt.id, 'HTTP 403: User is moderated');
  assert.deepEqual(await keys.downloadKeys(main.id), [], 'a held key is never a fallback');
});
