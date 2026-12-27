// Uploads signed by an alt account's key (orchestrator: "Alex wants an alt account's key used ... e.g. asset uploads"):
//   - the key the Keys tab resolves for the use signs, read when the card is read and again at approval;
//   - its owner (from the key's check with Open Cloud) is who an asset upload is created as when that is not the
//     user who owns the place (UPLOADS_ALT_KEY_CREATES_AS_OWNER); kinds the game can't use from another owner get a
//     "Use" grant at approval whenever the key may and uploads.altKey.grantUse is on (UPLOADS_ALT_KEY_GRANT_TYPES;
//     a setting since 2026-12-08, on by default), else the card's warning says the owner must grant it;
//   - passes and products only warn (UPLOADS_ALT_KEY_WARN_EXPERIENCE, Q3 = A);
//   - History records uploadedAs and grant.
// Fakes only: no key, Studio or Roblox call is real.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createKeys } from '../src/features/keys/index.js';
import { KEYS_INTROSPECT_URL, KEYS_STUDIO_SIGN_IN } from '../src/constants/accounts.js';
import { MODEL, TARGET, makeUploads, writePng, writeWav } from './uploads-fakes.mjs';

const MAIN = 'MAIN-KEY-VALUE';
const ALT = 'ALT-KEY-VALUE';
const SECOND = 'SECOND-KEY-VALUE';
const PLACE = { placeId: 1, universeId: 2, creatorId: 111, creatorType: 'User', name: 'Alexs Game' };
const ASSETS = [{ name: 'asset', operations: ['read', 'write'] }];
const GRANTS = { name: 'asset-permissions', operations: ['write'] };

/** Open Cloud's introspection, by key value: main is Alex's (111), alt is 333's. @param {{altScopes?: *[]}} [o] */
function introspection({ altScopes = ASSETS } = {}) {
  const owners = { [MAIN]: { name: 'main', authorizedUserId: 111, scopes: [...ASSETS, { name: 'developer-product', operations: ['write'] }] }, [ALT]: { name: 'alt', authorizedUserId: 333, scopes: altScopes }, [SECOND]: { name: 'second', authorizedUserId: 111, scopes: [...ASSETS, { name: 'legacy-asset', operations: ['manage'] }] } };
  return async (/** @type {string} */ url, /** @type {*} */ init) => {
    assert.equal(url, KEYS_INTROSPECT_URL);
    const body = owners[JSON.parse(init.body).apiKey];
    return new Response(JSON.stringify(body ? { ...body, enabled: true, expired: false } : {}), { status: body ? 200 : 401, headers: { 'content-type': 'application/json' } });
  };
}

/** Uploads + Keys on fakes: Alex's key in the video slot, the alt's key in the audio, image and product slots. @param {{altScopes?: *[], values?: *, deps?: *}} [o] */
async function setup(o = {}) {
  const u = await makeUploads({ place: PLACE, values: o.values ?? { global: { 'uploads.autoUpload.audio': false, 'uploads.autoUpload.images': false, 'uploads.autoUpload.passEdits': false } }, deps: o.deps ?? {} });
  // Roblox's user names, and its answer to a grant.
  u.roblox.routes.users = (/** @type {*} */ c) => (c.host === 'users.roblox.com' ? new Response(JSON.stringify({ id: 0, name: c.path.endsWith('/333') ? 'altguy' : 'alex', displayName: c.path.endsWith('/333') ? 'Alt Guy' : 'Alex' }), { headers: { 'content-type': 'application/json' } }) : null);
  u.roblox.routes.grant = (/** @type {*} */ c) => (c.path === '/asset-permissions-api/v1/assets/permissions' ? new Response(JSON.stringify({ successAssetIds: [] }), { headers: { 'content-type': 'application/json' } }) : null);
  const keys = createKeys({ uploads: u.feature, secrets: u.secrets, dataDir: path.join(u.dataDir, 'uploads'), activity: u.activity, fetch: introspection(o) });
  await keys.add({ label: 'Alex main', value: MAIN, uses: ['model'] }, u.hub.caller);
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

test('audio by an alt: a key without asset-permissions:write warns; one with it always grants the game Use at approval (no switch)', async () => {
  const without = await setup();
  await without.u.call('upload_audios', { target_studio_id: TARGET, audios: [{ file: writeWav(without.u.dataDir, 'boom.wav') }], model: MODEL });
  const w = await without.card(1);
  assert.deepEqual(w.grant, { needed: true, universeId: '2', experienceName: 'Fake Game', assetType: 'Audios', auto: false });
  assert.equal(w.warning, "Alt Guy will own it, so Fake Game can't use it until Alt Guy grants it on Creator Hub (its key lacks asset-permissions:write).");
  assert.ok(without.u.feature.api.get(1).banners.some((b) => b.text === w.warning), 'and as a banner on the card');
  await without.u.feature.api.approve(1, without.u.hub);
  assert.equal(without.grants().length, 0);

  const s = await setup({ altScopes: [...ASSETS, GRANTS] });
  assert.equal((await s.keys.list()).options, undefined, 'no switch');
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

test("uploads.altKey.grantUse off (the user, 2026-12-08): approving an alt's audio grants nothing, even with a key that may; the card says the owner must grant it", async () => {
  const s = await setup({ altScopes: [...ASSETS, GRANTS], values: { global: { 'uploads.autoUpload.audio': false, 'uploads.altKey.grantUse': false } } });
  await s.u.call('upload_audios', { target_studio_id: TARGET, audios: [{ file: writeWav(s.u.dataDir, 'boom.wav') }], model: MODEL });
  const c = await s.card(1);
  assert.equal(c.grant.auto, false);
  assert.equal(c.warning, "Alt Guy will own it, so Fake Game can't use it until Alt Guy grants it on Creator Hub (automatic grants are off in Settings).");
  await s.u.feature.api.approve(1, s.u.hub);
  assert.equal(s.grants().length, 0, 'no grant sent');
  assert.equal(s.u.feature.api.list().history[0].grant ?? null, null);
  // Turned back on, the next approval grants again: read on each use.
  s.u.rules.useValues({ global: { 'uploads.autoUpload.audio': false } });
  await s.u.call('upload_audios', { target_studio_id: TARGET, audios: [{ file: writeWav(s.u.dataDir, 'boom2.wav') }], model: MODEL });
  assert.equal((await s.card(2)).grant.auto, true);
  await s.u.feature.api.approve(2, s.u.hub);
  assert.equal(s.grants().length, 1);
});

test('a product signed by an alt warns on its card and still goes ahead (Q3 = A); a key swapped into the slot while it waits signs instead', async () => {
  const { u, keys, card } = await setup();
  await u.call('upload_products', { target_studio_id: TARGET, products: [{ name: 'P', price: 1 }], model: MODEL });
  const c = await card(1);
  assert.equal(c.creator.id, '111', 'made in the experience: its owner');
  assert.equal(c.warning, "The key's owner, Alt Guy, is not Alex, who owns Fake Game: Roblox refuses this unless Alt Guy has rights in that experience.");
  // Alex drags his own key into the product slot before approving: the card and the upload follow.
  const main = (await keys.list()).keys.find((/** @type {*} */ k) => k.label === 'Alex main');
  await keys.assign('product', main.id, u.hub.caller);
  const after = await card(1);
  assert.equal(after.signer.label, 'Alex main');
  assert.equal(after.warning, null);
  await u.feature.api.approve(1, u.hub);
  const created = u.roblox.calls.find((x) => /developer-products/.test(x.path) && x.method === 'POST');
  assert.equal(created.headers['x-api-key'], MAIN);
  assert.equal(u.feature.api.list().history[0].uploadedAs.keyLabel, 'Alex main');
});

test('a use with no key is refused at approval with why, and the card says so; nothing falls through to another key', async () => {
  const { u, keys, card } = await setup();
  await keys.assign('audio', null, u.hub.caller);
  await u.call('upload_audios', { target_studio_id: TARGET, audios: [{ file: writeWav(u.dataDir, 'boom.wav') }], model: MODEL });
  const c = await card(1);
  assert.equal(c.signer, null);
  assert.equal(c.warning, "no key in the Keys tab's Audio slot");
  const r = await u.feature.api.approve(1, u.hub);
  assert.equal(r.state, 'failed');
  assert.match(r.error, /no key in the Keys tab's Audio slot/);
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

  // The next upload for those slots refuses, naming why; no other key (Alex main) signs it instead.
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

test('a hold by hand refuses that key\'s uploads like a moderation hold, naming it as yours; nothing is sent and no other key signs', async () => {
  const { u, keys, assetCalls } = await setup();
  const alt = (await keys.list()).keys.find((k) => k.label === 'Alt key');
  await keys.hold(alt.id, 'testing', u.hub.caller);
  await u.call('upload_images', { target_studio_id: TARGET, images: [{ file: writePng(u.dataDir, 'a.png') }], model: MODEL });
  const refused = await u.feature.api.approve(1, u.hub);
  assert.equal(refused.state, 'failed', JSON.stringify(refused));
  assert.match(refused.error, /the key 'Alt key' is on hold \(put on hold in Keys: testing\)/);
  assert.equal(assetCalls().length, 0, 'nothing sent');
  await keys.clearHold(alt.id, u.hub.caller);
  assert.equal((await keys.resolve('image')).held, undefined);
});

test('KEYS_HOLD_MODERATED: noteError holds only on "User is moderated"', async () => {
  const { keys } = await setup();
  const main = (await keys.list()).keys.find((k) => k.label === 'Alex main');
  assert.equal(keys.noteError(main.id, 'HTTP 403 from /cloud/v2/x: User is moderated'), true);
  assert.equal(keys.noteError(main.id, 'HTTP 500: boom'), false, 'other errors hold nothing');
  assert.match((await keys.resolve('model')).held, /'Alex main' is moderated/);
});

test('TEST_COPIES_DOWNLOAD_FALLBACK_KEYS: downloadKeys gives the keys whose check grants legacy-asset:manage, never the skipped or a held one', async () => {
  const { keys } = await setup({ altScopes: [...ASSETS, { name: 'legacy-asset', operations: ['manage'] }] });
  const view = await keys.list();
  const main = view.keys.find((k) => k.label === 'Alex main');
  const alt = view.keys.find((k) => k.label === 'Alt key');
  assert.deepEqual((await keys.downloadKeys(main.id)).map((k) => [k.label, k.apiKey]), [['Alt key', ALT]], 'main lacks the scope; alt has it');
  assert.deepEqual(await keys.downloadKeys(alt.id), [], 'the skipped key (the Place downloads one) is never a fallback');
  keys.noteError(alt.id, 'HTTP 403: User is moderated');
  assert.deepEqual(await keys.downloadKeys(main.id), [], 'a held key is never a fallback');
});

test("Images on Studio's sign-in: still screened and approval-gated; at approval each approved file is served once at an unguessable loopback address and uploaded with Studio's upload_image, from a hub Studio only", async () => {
  const { u, keys, assetCalls } = await setup({ deps: { hubUrl: () => 'http://127.0.0.1:4999' } });
  await keys.assign('image', KEYS_STUDIO_SIGN_IN, u.hub.caller);
  const fetched = [];
  u.router.forward = async (name, args, o) => {
    assert.equal(name, 'upload_image');
    assert.equal(o.internal, true, 'an internal call: agents still never reach upload_image');
    const [url] = args.imagePaths;
    assert.match(url, /^http:\/\/127\.0\.0\.1:4999\/api\/uploads\/once\/[0-9a-f]{64}\.png$/);
    const token = url.split('/').pop();
    const first = u.feature.api.takeOnce(token);
    fetched.push(first?.bytes.length ?? 0, u.feature.api.takeOnce(token));
    return { content: [{ type: 'text', text: JSON.stringify({ [url]: 'rbxassetid://777' }) }] };
  };
  u.router.hubName = () => 'win';
  await u.call('upload_images', { target_studio_id: TARGET, images: [{ file: writePng(u.dataDir, 'a.png') }], model: MODEL });
  const c = await card(u, 1);
  assert.deepEqual([c.signer.label, c.signer.source, c.warning, c.grant], ["Studio's sign-in", 'studio', null, null]);
  assert.equal(fetched.length, 0, 'nothing is served before approval');
  const done = await u.feature.api.approve(1, u.hub);
  assert.equal(done.state, 'completed', JSON.stringify(done.error));
  assert.equal(done.result.items[0].id, '777');
  assert.ok(fetched[0] > 0, 'served once');
  assert.equal(fetched[1], null, 'and never again');
  assert.equal(assetCalls().length, 0, 'no key upload');
  assert.deepEqual(u.feature.api.list().history[0].uploadedAs, { userId: null, name: null, keyLabel: "Studio's sign-in", studio: true });

  // A Studio on another machine can't reach the hub's loopback: refused with why, on the card and at approval.
  u.router.hubName = () => 'agent';
  await u.call('upload_images', { target_studio_id: TARGET, images: [{ file: writePng(u.dataDir, 'b.png') }], model: MODEL });
  assert.match((await card(u, 2)).warning, /only a Studio on the hub PC \(agent\)/);
  const refused = await u.feature.api.approve(2, u.hub);
  assert.equal(refused.state, 'failed');
});

// ------------------------------------------------------------ a held key holds its account (KEYS_HELD_ACCOUNT_TEXT)

test('KEYS_HELD_ACCOUNT_TEXT: a held key holds the account behind it: another key of that account refuses, Place downloads never borrow it; other accounts go on; Clear hold lifts both', async () => {
  const { u, keys, assetCalls } = await setup();
  await keys.add({ label: 'Alex second', value: SECOND, uses: ['badge'] }, u.hub.caller);
  const main = (await keys.list()).keys.find((k) => k.label === 'Alex main');
  const second = (await keys.list()).keys.find((k) => k.label === 'Alex second');
  assert.deepEqual(await keys.heldUsers(), []);
  assert.equal((await keys.resolve('badge')).held, undefined);
  keys.noteError(main.id, 'HTTP 403: User is moderated');
  assert.deepEqual(keys.heldUsers(), [{ userId: '111', label: 'Alex main' }]);
  const r = await keys.resolve('badge');
  assert.equal(r.held, "the key 'Alex second''s account is Roblox user 111, the account behind the held key 'Alex main', so nothing goes up as it (by any key, Studio's sign-in or the cookie) until that key's hold is cleared in Keys (Clear hold)");
  assert.equal(r.heldBy, 'account');
  assert.deepEqual(await keys.downloadKeys(null), [], "the held account's other key is never a download fallback");
  assert.equal((await keys.resolve('image')).held, undefined, "the alt's own account is not held");
  await u.call('upload_images', { target_studio_id: TARGET, images: [{ file: writePng(u.dataDir, 'a.png') }], model: MODEL });
  assert.equal((await u.feature.api.approve(1, u.hub)).state, 'completed', 'another account still uploads');
  assert.equal(assetCalls().length, 1);
  await keys.clearHold(main.id, u.hub.caller);
  assert.equal((await keys.resolve('badge')).held, undefined);
  assert.deepEqual((await keys.downloadKeys(null)).map((k) => k.label), ['Alex second']);
  assert.ok(second);
});

test("KEYS_HELD_ACCOUNT_TEXT: Studio's sign-in never uploads as a held account: Animations refused before the upload (and inside the Studio's script), Images before upload_image; asset_context says which account each kind goes on", async () => {
  const { u, keys } = await setup({ deps: { hubUrl: () => 'http://127.0.0.1:4999' } });
  const PATHS = ['game.Workspace.Rig.AnimSaves.Walk'];
  const scripts = (tag) => u.studio.log.filter((c) => String(c.args.code).includes(tag));
  const alt = (await keys.list()).keys.find((k) => k.label === 'Alt key');
  u.studio.userId = 333;
  keys.noteError(alt.id, 'HTTP 403: User is moderated');

  // Animations (on Studio's sign-in by default): the check finds the held account; nothing is created.
  const refused = await u.call('upload_animations', { target_studio_id: TARGET, instance_paths: PATHS });
  assert.equal(refused.data.ok, false);
  assert.match(refused.data.error, /this Studio's signed-in account is Roblox user 333, the account behind the held key 'Alt key'.*nothing was uploaded/);
  assert.match(scripts('gateway:animation-check').at(-1).args.code, /local HELD = \{\["333"\] = "this Studio's signed-in account is Roblox user 333/);
  assert.equal(scripts('gateway:upload-animation').length, 0, 'no CreateAssetAsync ran');

  // asset_context: per kind, the key and its account, or the refusal; this Studio's account.
  const ctx = await u.call('asset_context', { target_studio_id: TARGET });
  assert.match(ctx.data.uploadsAs.animation, /^refused: this Studio's signed-in account is Roblox user 333/);
  assert.match(ctx.data.uploadsAs.audio, /^refused: the Roblox account behind the key 'Alt key' is moderated/);
  assert.match(ctx.data.uploadsAs.model, /^key 'Alex main' \(Roblox user 111/);
  assert.equal(ctx.data.uploadsAs.publish, 'nothing: no key in this slot');
  assert.deepEqual([ctx.data.openCloudKeys.model, ctx.data.openCloudKeys.audio], [true, false]);
  assert.equal(ctx.data.studioSignedInAs, '333');

  // Images on Studio's sign-in: refused at approval, before upload_image.
  await keys.assign('image', KEYS_STUDIO_SIGN_IN, u.hub.caller);
  let forwarded = 0;
  u.router.forward = async () => { forwarded += 1; return { content: [{ type: 'text', text: '{}' }] }; };
  u.router.hubName = () => 'win';
  await u.call('upload_images', { target_studio_id: TARGET, images: [{ file: writePng(u.dataDir, 'a.png') }], model: MODEL });
  const img = await u.feature.api.approve(1, u.hub);
  assert.equal(img.result.items[0].ok, false, JSON.stringify(img));
  assert.match(img.result.items[0].error, /this Studio's signed-in account is Roblox user 333/);
  assert.equal(forwarded, 0, 'upload_image never sent');

  // Signed in as another account: both go ahead, the upload script still carrying the held list.
  u.studio.userId = 2001;
  const ok = await u.call('upload_animations', { target_studio_id: TARGET, instance_paths: PATHS });
  assert.equal(ok.data.ok, true, JSON.stringify(ok.data));
  assert.match(scripts('gateway:upload-animation').at(-1).args.code, /local HELD = \{\["333"\]/);
  // The Studio switching to the held account between the check and the upload: its own script refuses.
  u.studio.userId = 333;
  const sneaky = await u.call('upload_animations', { target_studio_id: TARGET, instance_paths: PATHS, group_id: '42' });
  assert.equal(sneaky.data.ok, false);

  // Cleared: no holds, no extra check, as before.
  await keys.clearHold(alt.id, u.hub.caller);
  const before = scripts('gateway:animation-check').length;
  const after = await u.call('upload_animations', { target_studio_id: TARGET, instance_paths: PATHS });
  assert.equal(after.data.ok, true);
  assert.equal(scripts('gateway:animation-check').length, before, 'no hold: no check before a plain upload');
  assert.match(scripts('gateway:upload-animation').at(-1).args.code, /local HELD = \{\}/);
});

test("KEYS_HELD_ACCOUNT_TEXT: badge icons never go up with a held account's cookie", async () => {
  const { u, keys } = await setup({ values: { global: { 'uploads.autoUpload.icons': true } } });
  await keys.add({ label: 'Alex second', value: SECOND, uses: [] }, u.hub.caller);
  await keys.assign('badge', (await keys.list()).keys.find((k) => k.label === 'Alt key').id, u.hub.caller);
  const account = u.feature.service.accounts.active();
  await u.feature.api.accounts.save({ id: account.id, cookie: 'GOOD-COOKIE' }, u.hub);
  // The cookie is user 111's (the fake's own answer), whose key 'Alex main' is held.
  const names = u.roblox.routes.users;
  u.roblox.routes.users = (/** @type {*} */ c) => (c.path === '/v1/users/authenticated' ? null : names(c));
  keys.noteError((await keys.list()).keys.find((k) => k.label === 'Alex main').id, 'HTTP 403: User is moderated');
  const r = await u.call('upload_badges', { target_studio_id: TARGET, badges: [{ name: 'One', icon: writePng(u.dataDir, 'one.png') }], model: MODEL });
  const done = r.data.state === 'pending' ? await u.feature.api.approve(r.data.request_id ?? 1, u.hub) : r.data;
  assert.equal(done.state === 'failed' || done.ok === false, true, JSON.stringify(done));
  assert.match(JSON.stringify(done), /the \.ROBLOSECURITY cookie's account is Roblox user 111, the account behind the held key 'Alex main'/);
  assert.equal(u.roblox.calls.filter((c) => c.host === 'publish.roblox.com').length, 0, 'no icon sent');

  for (const response of [new Response(null, { status: 503 }), Response.json({})]) {
    u.roblox.routes.users = (c) => c.path === '/v1/users/authenticated' ? response : names(c);
    const next = await u.call('upload_badges', { target_studio_id: TARGET, badges: [{ name: 'Two', icon: writePng(u.dataDir, 'two.png') }], model: MODEL });
    const refused = next.data.state === 'pending' ? await u.feature.api.approve(next.data.request_id, u.hub) : next.data;
    assert.match(refused.error, /Could not verify .*cookie.*on hold/);
    assert.equal(u.roblox.state.badges.size, 0);
    assert.equal(u.roblox.calls.some((c) => c.host === 'publish.roblox.com'), false);
  }
});

/** @param {*} u @param {number} id */
async function card(u, id) { return (await u.feature.api.listWithSigners()).pending.find((/** @type {*} */ r) => r.id === id); }
