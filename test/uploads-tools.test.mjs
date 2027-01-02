// The upload tools as agents call them, on a fake Studio (behind the real
// Router), a fake Roblox and a fake screening provider. v2 specs:
// test/assets.test.mjs, assets-partial-screening.test.mjs, upload-animations.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeUploads, addAccount, writePng, writeWav, fakeProvider, fakeRoblox, verdictsByLabel, TARGET, MODEL } from './uploads-fakes.mjs';
import { UPLOADS_MONETIZATION_EXISTING_NAME_PAGE_SIZE, UPLOADS_TEXT_ANIMATIONS_NO_APPROVAL, UPLOADS_SCREENED_OUT_PREFIX } from '../src/constants/uploads.js';
import { copies } from '../src/core/callAtWork.js';
import { createRobloxClient } from '../src/features/uploads/roblox.js';

const images = (dir, ...names) => names.map((n) => ({ file: writePng(dir, n) }));

test('the tool list: every v2 upload tool plus upload_animations and the wrapped open_cloud_invoke, read-only flags, rule-driven descriptions', async () => {
  const u = await makeUploads();
  const names = u.feature.tools.filter((t) => !t.hidden).map((t) => t.name);
  assert.deepEqual(names.sort(), ['asset_context', 'asset_request_status', 'cancel_asset_request', 'open_cloud_invoke', 'update_badges', 'update_game_passes', 'update_products', 'upload_animations', 'upload_audios', 'upload_badges', 'upload_game_passes', 'upload_images', 'upload_meshes', 'upload_models', 'upload_products'].sort());
  const ro = u.feature.tools.filter((t) => t.readOnly && !t.hidden).map((t) => t.name).sort();
  assert.deepEqual(ro, ['asset_context', 'asset_request_status']);
  const img = u.feature.tools.find((t) => t.name === 'upload_images');
  assert.match(img.description, /^Upload images \(max 8000x8000, 20 MB each\) as Image assets; they can't be updated later\. Opens ONE approval request \(max 50 entries\)/);
  assert.deepEqual(img.inputSchema.required, ['target_studio_id', 'model']);
  const anim = u.feature.tools.find((t) => t.name === 'upload_animations');
  assert.equal(anim.description, UPLOADS_TEXT_ANIMATIONS_NO_APPROVAL);
  u.rules.useValues({ global: { 'uploads.autoUpload.animations': false } });
  assert.match(anim.description, /once the user approves.*Opens ONE approval request/);
});

test('upload_videos (Alex, 2026-12-06: "I don\'t need anyone to upload videos, I do that manually"): never listed; a call gets one plain line and a Decision; nothing is filed', async () => {
  const u = await makeUploads();
  const videos = u.feature.tools.find((t) => t.name === 'upload_videos');
  assert.equal(videos.hidden, true);
  const r = await videos.handler({ target_studio_id: TARGET, videos: [{ file: 'x.mp4' }], model: MODEL });
  assert.equal(r.isError, true);
  assert.equal(r.content[0].text, 'Videos are uploaded by hand: the gateway does not upload them.');
  assert.ok(u.decisions().some((d) => d.constant === 'uploads.UPLOADS_VIDEOS_BY_HAND_TEXT' && d.action === 'refuse'));
  assert.deepEqual(u.feature.api.list().pending, [], 'no request filed');
});

test('a batch of images is one request, screened clear, uploaded at once under the place\'s creator with the stamp', async () => {
  const u = await makeUploads();
  await addAccount(u);
  const r = await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'rusty_shovel.png', 'GoldCoin.png'), description: 'Loot.', model: MODEL });
  assert.equal(r.isError, false);
  assert.equal(r.data.state, 'completed');
  assert.equal(r.data.decided_by, 'screening');
  assert.equal(r.data.creator, 'Group 999');
  assert.deepEqual(r.data.items.map((i) => i.name), ['Rusty Shovel', 'Gold Coin']);
  const posts = u.roblox.calls.filter((c) => c.path === '/assets/v1/assets');
  assert.equal(posts.length, 2);
  const sent = JSON.parse(posts[0].field('request'));
  assert.deepEqual(sent.creationContext, { creator: { groupId: '999' } });
  assert.equal(sent.description, `Loot.\n\nUploaded in an automation by ${MODEL}`);
  assert.equal(posts[0].headers['x-api-key'], 'KEY-GENERAL');
  assert.equal(u.provider.calls.length, 1, 'one screening call for two images');
  assert.ok(u.provider.calls[0].prompt.includes('THE STANDARDS'));
  const d = u.decisions().find((x) => x.action === 'approve');
  assert.equal(d.rule, 'uploads.autoUpload.images');
});

test('with clear-approval off it waits: STILL PENDING, then the dashboard approves and the agent polls the result', async () => {
  const u = await makeUploads({ values: { global: { 'uploads.autoUpload.images': false } } });
  await addAccount(u);
  const r = await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'a.png'), model: MODEL });
  assert.equal(r.data.state, 'pending');
  assert.equal(r.data.ok, null);
  assert.match(r.data.note, /^STILL PENDING: nothing has been sent to Roblox\. Call asset_request_status with request_id 1/);
  await u.feature.service.settled();
  const list = u.feature.api.list();
  assert.equal(list.pending.length, 1);
  assert.equal(list.needsYou, 1);
  assert.equal(list.pending[0].review.verdict, 'clear');
  assert.match(list.pending[0].batch[0].url, /^\/api\/uploads\/requests\/1\/file\?i=0$/);
  const preview = u.feature.api.file(1, 0);
  assert.ok(preview.path.includes(`${path.sep}snapshots${path.sep}`));
  assert.equal(preview.headers['X-Content-Type-Options'], 'nosniff');
  const waiting = u.call('asset_request_status', { request_id: 1 });
  const done = await u.feature.api.approve(1, u.hub);
  assert.equal(done.state, 'completed');
  assert.equal(done.approvedBy, 'hub');
  const polled = await waiting;
  assert.equal(polled.data.state, 'completed');
  assert.equal(polled.data.decided_by, 'user');
});

test('a request from another PC keeps its own copy: it waits for a person after the copy of the file is gone, and its result names the caller\'s path', async () => {
  const u = await makeUploads({ values: { global: { 'uploads.autoUpload.images': false } } });
  await addAccount(u);
  const [{ file }] = images(u.dataDir, 'a.png');
  copies.set(path.normalize(file), '/art/a.png'); // as callerFiles.js notes it
  try {
    const r = await u.call('upload_images', { target_studio_id: TARGET, images: [{ file, name: 'A' }], model: MODEL });
    assert.equal(r.data.state, 'pending');
    copies.clear();
    fs.rmSync(file);
    await u.feature.service.settled();
    const { id } = u.feature.api.list().pending[0];
    await u.feature.api.approve(id, u.hub);
    const done = await u.call('asset_request_status', { request_id: id });
    assert.equal(done.data.state, 'completed', JSON.stringify(done.data));
    assert.equal(done.data.items[0].asset, '/art/a.png');
    assert.ok(!JSON.stringify(done.data).includes(path.basename(path.dirname(file))), 'nothing names the copy');
  } finally { copies.clear(); }
});

test('every upload needs a published place in a named Studio; refusals come back as {ok: false, error}', async () => {
  const u = await makeUploads({ place: { placeId: 0, universeId: 0, creatorId: 0, creatorType: 'User', name: 'Unpublished' } });
  await addAccount(u);
  const missing = await u.call('upload_images', { images: images(u.dataDir, 'a.png'), model: MODEL });
  assert.equal(missing.isError, true);
  assert.match(missing.data.error, /^Every asset tool needs target_studio_id/);
  const unknownMachine = await u.call('upload_images', { target_studio_id: 'nope:1', images: images(u.dataDir, 'a.png'), model: MODEL });
  assert.match(unknownMachine.data.error, /Machine 'nope' is not enabled.*\(rule: Machine enabled\)/);
  const unpublished = await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'a.png'), model: MODEL });
  assert.match(unpublished.data.error, /this place is not published \(PlaceId is 0\)/);
  const noModel = await (await makeUploads()).call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'b.png') });
  assert.match(noModel.data.error, /'model' must be your own official model name/);
  assert.equal(u.feature.api.list().pending.length, 0, 'nothing was queued');
});

test('a batch is checked before it is queued: folders, names, duplicates, extensions, the 50-entry cap', async () => {
  const u = await makeUploads();
  await addAccount(u);
  const dir = path.join(u.dataDir, 'art');
  fs.mkdirSync(dir);
  writePng(dir, 'b_two.png'); writePng(dir, 'a_one.png'); fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
  const folder = await u.call('upload_images', { target_studio_id: TARGET, folder: dir, model: MODEL });
  assert.deepEqual(folder.data.items.map((i) => i.name), ['A One', 'B Two']);
  const twice = await u.call('upload_images', { target_studio_id: TARGET, images: [{ file: path.join(dir, 'a_one.png') }, { file: path.join(dir, 'a_one.png') }], model: MODEL });
  assert.match(twice.data.error, /listed twice in this batch/);
  const wrong = await u.call('upload_images', { target_studio_id: TARGET, images: [{ file: path.join(dir, 'notes.txt') }], model: MODEL });
  assert.match(wrong.data.error, /is not accepted for images/);
  const many = await u.call('upload_images', { target_studio_id: TARGET, images: Array.from({ length: 51 }, (_, i) => ({ file: `/x/${i}.png` })), model: MODEL });
  assert.match(many.data.error, /51 entries is too many for one approval; split it into batches of 50 or fewer/);
});

test('an image over a limit Roblox enforces blocks the request for everyone', async () => {
  const u = await makeUploads({ values: { global: { 'uploads.autoUpload.images': false } } });
  await addAccount(u);
  const big = writePng(u.dataDir, 'huge.png', 8001, 1, () => [1, 2, 3, 255]);
  const r = await u.call('upload_images', { target_studio_id: TARGET, images: [{ file: big }], model: MODEL });
  assert.equal(r.data.state, 'pending');
  const req = u.feature.api.get(1);
  assert.equal(req.blocked, true);
  assert.match(req.blockedReason, /exceeds the 8000x8000 image limit/);
  await assert.rejects(u.feature.api.approve(1, u.hub), /exceeds the 8000x8000 image limit/);
});

test('audio carries no image, so it goes straight through; with that rule off it waits for a person', async () => {
  const u = await makeUploads();
  await addAccount(u);
  const r = await u.call('upload_audios', { target_studio_id: TARGET, audios: [{ file: writeWav(u.dataDir, 'boom.wav') }], model: MODEL });
  assert.equal(r.data.state, 'completed');
  assert.equal(r.data.decided_by, 'no-images');
  assert.equal(u.provider.calls.length, 0, 'audio is never screened');
  assert.equal(u.decisions().at(-1).rule, 'uploads.autoUpload.audio');

  const off = await makeUploads({ values: { global: { 'uploads.autoUpload.audio': false } } });
  await addAccount(off);
  const waits = await off.call('upload_audios', { target_studio_id: TARGET, audios: [{ file: writeWav(off.dataDir, 'boom.wav') }], model: MODEL });
  assert.equal(waits.data.state, 'pending');
  assert.equal(off.feature.api.needsYouCount(), 1);
});

test('a few flagged images are left out and the rest upload; the result says PARTLY UPLOADED', async () => {
  const u = await makeUploads({ provider: fakeProvider(verdictsByLabel({ 'bad.png': 'violation' }, 'depicts a weapon')) });
  await addAccount(u);
  const r = await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'good1.png', 'bad.png', 'good2.png'), model: MODEL });
  assert.equal(r.data.state, 'completed');
  assert.equal(r.data.uploaded, 2);
  const bad = r.data.items.find((i) => i.name === 'Bad');
  assert.equal(bad.ok, false);
  assert.equal(bad.error, `${UPLOADS_SCREENED_OUT_PREFIX}depicts a weapon`);
  assert.match(r.data.note, /^PARTLY UPLOADED: 1 left out because the screening flagged them.*Every other entry went through and is permanent\./);
  assert.equal(u.roblox.calls.filter((c) => c.path === '/assets/v1/assets').length, 2);
  assert.deepEqual(u.decisions().map((d) => d.rule ?? d.constant), ['uploads.UPLOADS_AUTO_DECIDE_SPLIT_VIOLATIONS', 'uploads.autoUpload.images']);
});

test('every image flagged: the whole request is declined with each item\'s reason', async () => {
  const all = await makeUploads({ provider: fakeProvider(verdictsByLabel({ 'x.png': 'violation', 'y.png': 'violation' })) });
  await addAccount(all);
  const r = await all.call('upload_images', { target_studio_id: TARGET, images: images(all.dataDir, 'x.png', 'y.png'), model: MODEL });
  assert.equal(r.data.state, 'denied');
  assert.equal(r.data.decided_by, 'screening');
  assert.deepEqual(r.data.items.map((i) => i.error), ['screening: shows something bad', 'screening: shows something bad']);
  assert.match(r.data.note, /^Nothing was sent to Roblox\. .*Stop here: do not upload these items again on your own.*ask what they want/);
  assert.doesNotMatch(r.data.note, /without asking|yourself in a new request/, 'a decline never tells the agent to resubmit on its own (the user, 2026-12-08)');
  assert.equal(all.roblox.calls.filter((c) => c.path === '/assets/v1/assets').length, 0);
});

test('caution always goes to a person (UPLOADS_AUTO_DECIDE_CAUTION)', async () => {
  const u = await makeUploads({ provider: fakeProvider(verdictsByLabel({ 'c.png': 'caution' })) });
  await addAccount(u);
  assert.equal((await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'c.png'), model: MODEL })).data.state, 'pending');
});

test('a failed screening never declines: a person decides (SCREENING_ON_ERROR)', async () => {
  const u = await makeUploads({ provider: fakeProvider(() => { throw new Error('model overloaded'); }) });
  await addAccount(u);
  await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'a.png'), model: MODEL });
  await u.feature.service.settled();
  const req = u.feature.api.get(1);
  assert.equal(req.state, 'pending');
  assert.equal(req.review.state, 'error');
  assert.match(req.review.error, /model overloaded/);
  // Its own words are the agent's (Uploads shows only "Not screened: …"; the user 2026-12-15: "remove technical stuff").
  const status = await u.call('asset_request_status', { request_id: 1 });
  assert.match(String(status.data.screening_error), /model overloaded/);
});

test('the lock: an approval is recorded but nothing reaches Roblox; the launch flag cannot be undone', async () => {
  const u = await makeUploads({ values: { global: { 'uploads.locked': true } } });
  await addAccount(u);
  const r = await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'a.png'), model: MODEL });
  assert.equal(r.data.state, 'failed');
  assert.match(r.data.error, /^UPLOADS ARE LOCKED in the Assets settings.*\(rule: Lock all uploads\)$/);
  assert.equal(u.roblox.calls.filter((c) => c.path === '/assets/v1/assets').length, 0);
  const flag = await makeUploads({ deps: { argv: ['node', 'gw', '--lock-uploads'] } });
  await addAccount(flag);
  const f = await flag.call('upload_images', { target_studio_id: TARGET, images: images(flag.dataDir, 'a.png'), model: MODEL });
  assert.match(f.data.error, /UPLOADS ARE LOCKED by the --lock-uploads launch flag/);
  assert.equal(flag.feature.api.list().forcedLock, true);
});

test('cancel_asset_request withdraws a pending request with a reason; anything else is refused', async () => {
  const u = await makeUploads({ values: { global: { 'uploads.autoUpload.images': false } } });
  await addAccount(u);
  await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'a.png'), model: MODEL });
  assert.match((await u.call('cancel_asset_request', { request_id: 1 })).data.error, /needs a reason/);
  const waiting = u.call('asset_request_status', { request_id: 1 });
  const c = await u.call('cancel_asset_request', { request_id: 1, reason: 'user rejected it', model: MODEL });
  assert.equal(c.data.ok, true);
  assert.equal(c.data.state, 'cancelled');
  const seen = await waiting;
  assert.equal(seen.data.state, 'cancelled');
  assert.equal(seen.data.cancelled_by, `agent (${MODEL})`);
  const again = await u.call('cancel_asset_request', { request_id: 1, reason: 'again' });
  assert.equal(again.data.fault, 'yours', 'a request that already ended is the caller\'s to know, not a gateway failure');
  assert.match(again.data.error, /already cancelled/);
  assert.match((await u.call('cancel_asset_request', { request_id: 99, reason: 'x' })).data.error, /No request 99/);
});

test('an uploaded asset keeps its id and reference when the duplicate ledger cannot be written', async () => {
  const u = await makeUploads();
  await addAccount(u);
  fs.mkdirSync(u.feature.service.ledger.file);
  const { data } = await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'sky.png'), model: MODEL });
  assert.equal(data.state, 'completed');
  assert.equal(data.items[0].reference, 'rbxassetid://5000');
  assert.equal(data.items[0].ok, true);
  assert.ok(u.activity.list().some((e) => /5000.*ledger/.test(e.message)));
  assert.deepEqual((await u.call('asset_request_status', { request_id: data.request_id })).data.items, data.items);
});

for (const partial of [false, true]) test(`a ${partial ? 'partial' : 'completed'} upload answers with the asset ID even when both records fail`, async (t) => {
  const u = await makeUploads({ provider: fakeProvider(verdictsByLabel({ 'iffy.png': 'caution' })) });
  await addAccount(u);
  const { queue, ledger } = u.feature.service;
  t.mock.method(ledger, 'record', () => {
    t.mock.method(queue, 'save', () => { throw new Error('disk full'); });
    throw new Error('disk full');
  });
  const files = partial ? ['sky.png', 'iffy.png'] : ['sky.png'];
  const { data } = await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, ...files), model: MODEL });
  assert.equal(data.state, partial ? 'pending' : 'completed');
  assert.equal(data.items[0].reference, 'rbxassetid://5000');
  assert.match(data.warning, /Copy any asset IDs/);
  assert.ok(u.activity.list().some((e) => /history.*disk full/.test(e.message)));
  const polled = await u.call('asset_request_status', { request_id: data.request_id, wait: false });
  assert.deepEqual(polled.data.items, data.items);
  const again = await makeUploads({ dataDir: u.dataDir, deps: { secrets: u.secrets } });
  assert.equal(again.feature.service.queue.get(data.request_id).state, 'failed');
  assert.equal(again.roblox.calls.length, 0);
});

test('undecided requests expire after uploads.approvalExpiryHours, as a Decision', async () => {
  let now = Date.parse('2026-12-04T00:00:00Z');
  const u = await makeUploads({ now: () => now, values: { global: { 'uploads.autoUpload.images': false } } });
  await addAccount(u);
  await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'a.png'), model: MODEL });
  now += 23 * 3600_000;
  u.feature.service.sweep();
  assert.equal((await u.call('asset_request_status', { request_id: 1, wait: false })).data.state, 'pending', 'still within a day');
  now += 2 * 3600_000;
  u.feature.service.sweep();
  const r = await u.call('asset_request_status', { request_id: 1, wait: false });
  assert.equal(r.data.state, 'expired');
  assert.match(r.data.error, /Nobody decided within 24h/);
  const d = u.decisions().at(-1);
  assert.equal(d.rule, 'uploads.approvalExpiryHours');
  assert.equal(d.action, 'close');
});

test('uploads.approvalExpiryHours is read at each sweep: 2 h expires a request after 2 h, not a day (the user, 2026-12-08)', async () => {
  let now = Date.parse('2026-12-04T00:00:00Z');
  const u = await makeUploads({ now: () => now, values: { global: { 'uploads.autoUpload.images': false, 'uploads.approvalExpiryHours': 2 } } });
  await addAccount(u);
  await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'a.png'), model: MODEL });
  now += 1 * 3600_000;
  u.feature.service.sweep();
  assert.equal((await u.call('asset_request_status', { request_id: 1, wait: false })).data.state, 'pending');
  now += 1.5 * 3600_000;
  u.feature.service.sweep();
  const r = await u.call('asset_request_status', { request_id: 1, wait: false });
  assert.equal(r.data.state, 'expired');
  assert.match(r.data.error, /2h/);
  const d = u.decisions().at(-1);
  assert.deepEqual([d.rule, d.value, d.detail.ttlHours], ['uploads.approvalExpiryHours', 2, 2]);
});

test('meshes upload as models and are inserted under the parent; a bad parent is refused first; a failed insert keeps the upload', async () => {
  const u = await makeUploads();
  await addAccount(u);
  const mesh = path.join(u.dataDir, 'rock.fbx');
  fs.writeFileSync(mesh, 'fbx bytes');
  const r = await u.call('upload_meshes', { target_studio_id: TARGET, meshes: [{ file: mesh }], parent: 'game.Workspace.Props', model: MODEL });
  assert.equal(r.data.state, 'completed');
  assert.deepEqual(r.data.items[0].inserted, { ok: true, path: 'game.Workspace.Props.Rock', className: 'Model', meshParts: 2 });
  assert.equal(JSON.parse(u.roblox.calls.find((c) => c.path === '/assets/v1/assets').field('request')).assetType, 'Model');
  const bad = await u.call('upload_meshes', { target_studio_id: TARGET, meshes: [{ file: mesh }], parent: 'game.Nowhere', model: MODEL });
  assert.match(bad.data.error, /Cannot insert under 'game.Nowhere'/);
  u.studio.insertFails = true;
  const kept = await u.call('upload_meshes', { target_studio_id: TARGET, meshes: [{ file: mesh, name: 'Rock 2' }], model: MODEL });
  assert.equal(kept.data.items[0].ok, true);
  assert.equal(kept.data.items[0].inserted.ok, false);
  assert.match(kept.data.note, /1 uploaded but not inserted; .*Insert by id - do not upload again\./);
});

test('gamepasses: created on sale in the place\'s universe; icons wait for the screening; duplicates warned; edits read back', async () => {
  const u = await makeUploads();
  await addAccount(u);
  const r = await u.call('upload_game_passes', { target_studio_id: TARGET, game_passes: [{ name: 'VIP', price: 100 }, { name: 'Speed', price: 50 }], model: MODEL });
  assert.equal(r.data.state, 'completed');
  assert.equal(r.data.decided_by, 'no-images');
  assert.deepEqual(r.data.items.map((i) => [i.name, i.ok, i.price]), [['VIP', true, 100], ['Speed', true, 50]]);
  const post = u.roblox.calls.find((c) => /game-passes$/.test(c.path) && c.method === 'POST');
  assert.equal(post.path, '/game-passes/v1/universes/456/game-passes');
  assert.equal(post.field('isForSale'), 'true');
  const bad = await u.call('upload_game_passes', { target_studio_id: TARGET, game_passes: [{ name: 'X', price: 1.5 }], model: MODEL });
  assert.match(bad.data.error, /price must be a whole number of Robux/);
  const dup = await u.call('upload_game_passes', { target_studio_id: TARGET, game_passes: [{ name: 'A', price: 1 }, { name: 'a', price: 2 }], model: MODEL });
  assert.match(dup.data.error, /"a" appears twice in this batch/);

  const withIcon = await makeUploads({ values: { global: { 'uploads.autoUpload.icons': false } } });
  await addAccount(withIcon);
  withIcon.roblox.state.passes.push({ gamePassId: 1, name: 'VIP', price: 5 });
  const waits = await withIcon.call('upload_game_passes', { target_studio_id: TARGET, game_passes: [{ name: 'VIP', price: 10, icon: writePng(withIcon.dataDir, 'vip.png') }], model: MODEL });
  assert.equal(waits.data.state, 'pending');
  assert.match(withIcon.feature.api.get(1).banners[0].text, /A gamepass named "VIP" already exists/);

  const id = String(r.data.items[0].id);
  const edit = await u.call('update_game_passes', { target_studio_id: TARGET, game_passes: [{ game_pass_id: id, price: 150, is_for_sale: false }], model: MODEL });
  assert.equal(edit.data.state, 'completed');
  assert.equal(edit.data.items[0].price, 150);
  assert.equal(edit.data.items[0].is_for_sale, false);
  const patch = u.roblox.calls.find((c) => c.method === 'PATCH');
  assert.equal(patch.field('name'), undefined, 'only the fields given change');
});

test('uploads.monetization.createOnSale and uploads.badges.createActive off (the user, 2026-12-08): new passes and products start off sale, new badges inactive', async () => {
  const u = await makeUploads({ roblox: fakeRoblox({ quota: 5 }), values: { global: { 'uploads.monetization.createOnSale': false, 'uploads.badges.createActive': false } } });
  await addAccount(u);
  assert.equal((await u.call('upload_game_passes', { target_studio_id: TARGET, game_passes: [{ name: 'VIP', price: 100 }], model: MODEL })).data.state, 'completed');
  assert.equal((await u.call('upload_products', { target_studio_id: TARGET, products: [{ name: '100 Coins', price: 25 }], model: MODEL })).data.state, 'completed');
  assert.equal((await u.call('upload_badges', { target_studio_id: TARGET, badges: [{ name: 'One' }], model: MODEL })).data.state, 'completed');
  const posts = u.roblox.calls.filter((c) => c.method === 'POST');
  const pass = posts.find((c) => /game-passes$/.test(c.path));
  const product = posts.find((c) => /developer-products$/.test(c.path));
  const badge = posts.find((c) => /legacy-badges/.test(c.path));
  assert.deepEqual([pass?.field('isForSale'), product?.field('isForSale'), badge?.field('isActive')], ['false', 'false', 'false']);
  // Back on: read on each use.
  u.rules.useValues({});
  await u.call('upload_game_passes', { target_studio_id: TARGET, game_passes: [{ name: 'Speed', price: 50 }], model: MODEL });
  assert.equal(u.roblox.calls.filter((c) => c.method === 'POST' && /game-passes$/.test(c.path)).at(-1).field('isForSale'), 'true');
});

test('uploads.attribution (the user, 2026-12-08): the line sent is the setting\'s, with the model; empty sends the description alone', async () => {
  const u = await makeUploads({ values: { global: { 'uploads.attribution': 'Made by {model} (automated)' } } });
  await addAccount(u);
  await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'a.png'), description: 'Loot.', model: MODEL });
  const sent = () => JSON.parse(u.roblox.calls.filter((c) => c.path === '/assets/v1/assets').at(-1).field('request')).description;
  assert.equal(sent(), `Loot.\n\nMade by ${MODEL} (automated)`);
  u.rules.useValues({ global: { 'uploads.attribution': '' } });
  await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'b.png'), description: 'Loot.', model: MODEL });
  assert.equal(sent(), 'Loot.');
  assert.equal(u.rules.def('uploads.attribution').safetyRail, true, 'agents can never change it');
});

test('developer products need a price each and go straight through without icons', async () => {
  const u = await makeUploads();
  await addAccount(u);
  const r = await u.call('upload_products', { target_studio_id: TARGET, products: [{ name: '100 Coins', price: 25 }], model: MODEL });
  assert.equal(r.data.state, 'completed');
  assert.equal(r.data.items[0].id, '800');
  const missing = await u.call('upload_products', { target_studio_id: TARGET, products: [{ name: 'Free' }], model: MODEL });
  assert.match(missing.data.error, /needs a price/);
});

test('badges: counted against the free daily quota, blocked past it unless paid is set; icons use the cookie', async () => {
  const u = await makeUploads({ roblox: fakeRoblox({ quota: 1, price: 100 }), values: { global: { 'uploads.autoUpload.icons': true } } });
  await addAccount(u, { cookie: 'GOOD-COOKIE' });
  const blocked = await u.call('upload_badges', { target_studio_id: TARGET, badges: [{ name: 'One' }, { name: 'Two' }], model: MODEL });
  assert.equal(blocked.data.state, 'pending');
  const req = u.feature.api.get(1);
  assert.equal(req.blocked, true);
  assert.match(req.blockedReason, /Not enough free badge quota \(1 left, 2 requested\)/);
  const paid = await u.call('upload_badges', { target_studio_id: TARGET, badges: [{ name: 'Three', icon: writePng(u.dataDir, 'three.png') }, { name: 'Four' }], paid: 'user', model: MODEL });
  assert.equal(paid.data.state, 'completed');
  assert.deepEqual(paid.data.items.map((i) => i.cost), [0, 100]);
  assert.deepEqual(paid.data.items[0].icon, { ok: true, assetId: '4242' });
  const icon = u.roblox.calls.find((c) => c.host === 'publish.roblox.com');
  assert.equal(icon.headers.Cookie, '.ROBLOSECURITY=GOOD-COOKIE');
  assert.equal(icon.headers['X-CSRF-TOKEN'], 'TOKEN-1');
  const created = u.roblox.calls.filter((c) => c.method === 'POST' && /legacy-badges/.test(c.path));
  assert.equal(created[0].field('description'), `Three\n\nUploaded in an automation by ${MODEL}`);
  assert.equal(created[1].field('paymentSourceType'), '1');
});

for (const legacy of [false, true]) test(`restart restores ${legacy ? 'older' : 'current'} approvals for passes, products, badges, edits, animations and mesh insertion`, async () => {
  const values = { global: { 'uploads.autoUpload.passEdits': false, 'uploads.autoUpload.icons': false, 'uploads.autoUpload.animations': false, 'uploads.autoUpload.meshes': false } };
  const u = await makeUploads({ values, deps: { approvalWaitMs: 1 } });
  await addAccount(u, { cookie: 'GOOD-COOKIE' });
  const mesh = path.join(u.dataDir, 'rock.fbx');
  fs.writeFileSync(mesh, 'fbx bytes');
  const icon = writePng(u.dataDir, 'badge.png');
  const requests = [
    ['upload_products', { products: [{ name: 'Coins', price: 10 }] }],
    ['upload_game_passes', { game_passes: [{ name: 'Speed', price: 50 }] }],
    ['upload_badges', { badges: [{ name: 'One', icon }], paid: 'group' }],
    ['update_badges', { badges: [{ badge_id: '900', name: 'Two' }] }],
    ['update_game_passes', { game_passes: [{ game_pass_id: '700', price: 1500, is_for_sale: false }] }],
    ['upload_animations', { instance_paths: ['game.Workspace.Rig.AnimSaves.Walk'] }],
    ['upload_meshes', { meshes: [{ file: mesh }], parent: 'game.Workspace.Props' }],
  ];
  for (const [tool, args] of requests) {
    const { data } = await u.call(tool, { target_studio_id: TARGET, model: MODEL, ...args });
    assert.equal(data.state, 'pending', JSON.stringify(data));
  }
  await u.feature.service.settled();
  if (legacy) {
    const queue = u.feature.service.queue;
    for (const request of queue.pending()) {
      delete request.animation;
      delete request.insertParent;
      delete request.paid;
      if (request.tool === 'update_game_passes') {
        delete request.batch[0].price;
        delete request.batch[0].isForSale;
      }
    }
    queue.save();
  }
  const again = await makeUploads({ dataDir: u.dataDir, deps: { secrets: u.secrets } });
  assert.equal(again.feature.api.needsYouCount(), requests.length);
  assert.equal(again.roblox.calls.length, 0);
  const results = [];
  for (const { id } of again.feature.api.list().pending) {
    const done = await again.feature.api.approve(id, again.hub);
    assert.equal(done.state, 'completed', done.error);
    results.push(done.result.items[0]);
  }
  assert.equal(results[2].icon.assetId, '4242');
  assert.equal(results[3].name, 'Two');
  assert.equal(results[4].price, 1500);
  assert.equal(results[6].inserted.path, 'game.Workspace.Props.Rock');
});

test('badge edits are a batch with nothing to review, read back after moderation', async () => {
  const u = await makeUploads();
  await addAccount(u);
  u.roblox.state.badges.set('55', { id: '55', name: 'Old', description: 'd' });
  const r = await u.call('update_badges', { target_studio_id: TARGET, badges: [{ badge_id: '55', name: 'Recycled' }], model: MODEL });
  assert.equal(r.data.state, 'completed');
  assert.equal(r.data.items[0].name, 'Recycled');
  assert.match((await u.call('update_badges', { target_studio_id: TARGET, badges: [{ badge_id: 'x', name: 'n' }], model: MODEL })).data.error, /badge_id must be numeric/);
});

test("a user-owned place signed by a different user's key warns on the card and still goes ahead (UPLOADS_ALT_KEY_WARN_EXPERIENCE; alt keys: test/uploads-alt-key.test.mjs)", async () => {
  const u = await makeUploads({ place: { placeId: 1, universeId: 2, creatorId: 222, creatorType: 'User', name: 'Mine' } });
  await addAccount(u, { userId: '111' });
  const r = await u.call('upload_products', { target_studio_id: TARGET, products: [{ name: 'P', price: 1 }], model: MODEL });
  assert.equal(r.data.state, 'completed');
  assert.ok(u.feature.api.get(1).banners.some((b) => /The key's owner, Main, is not Someone, who owns Fake Game/.test(b.text)));
});

test('PNG edges are always bled before the request is made (UPLOADS_IMAGES_BLEED_ALPHA)', async () => {
  const transparent = (x) => (x ? [0, 0, 0, 0] : [255, 0, 0, 255]);
  const u = await makeUploads({ values: { global: { 'uploads.autoUpload.images': false } } });
  await addAccount(u);
  const file = writePng(u.dataDir, 'edge.png', 2, 1, transparent);
  await u.call('upload_images', { target_studio_id: TARGET, images: [{ file }], model: MODEL });
  const req = u.feature.api.get(1);
  assert.ok(req.banners.some((b) => /Transparent edges were bled on 1 of 1 PNG/.test(b.text)));
  assert.notEqual(fs.readFileSync(req.files[0]).toString('hex'), fs.readFileSync(file).toString('hex'), 'the snapshot is the bled copy');
});

test('a second upload of the same file warns on the card, never blocks (UPLOADS_LEDGER_DUPLICATE_CONTENT)', async () => {
  const u = await makeUploads();
  await addAccount(u);
  const file = writePng(u.dataDir, 'same.png');
  await u.call('upload_images', { target_studio_id: TARGET, images: [{ file }], model: MODEL });
  u.rules.useValues({ global: { 'uploads.autoUpload.images': false } });
  await u.call('upload_images', { target_studio_id: TARGET, images: [{ file }], model: MODEL });
  assert.match(u.feature.api.get(2).banners[0].text, /this exact file was already uploaded on .* as Image 5000/);
  assert.equal(u.feature.api.get(2).banners[0].level, 'warn');
  assert.notEqual(u.feature.api.get(2).blocked, true);
});

test('upload_animations runs in the Studio without approval by default; the rule puts it through the queue', async () => {
  const u = await makeUploads();
  const r = await u.call('upload_animations', { target_studio_id: TARGET, instance_paths: ['game.Workspace.Rig.AnimSaves.Walk', 'game.Workspace.Rig.AnimSaves.Run'] });
  assert.equal(r.data.ok, true);
  assert.equal(r.data.uploaded, 2);
  assert.equal(r.data.items[0].reference, 'rbxassetid://7000');
  assert.match(r.data.note, /^Use each reference as Animation.AnimationId/);
  const code = u.studio.log.at(-1).args.code;
  assert.match(code, /local DESCRIPTION = "Uploaded via Roblox Agent Gateway"/);
  assert.match(code, /local GROUP_ID = nil/);
  assert.match((await u.call('upload_animations', { target_studio_id: TARGET, instance_paths: [] })).data.error, /requires instance_paths/);
  assert.match((await u.call('upload_animations', { target_studio_id: TARGET, instance_paths: ['a'], group_id: 'abc' })).data.error, /group_id must be a numeric/);

  const gated = await makeUploads({ values: { global: { 'uploads.autoUpload.animations': false } } });
  const p = await gated.call('upload_animations', { target_studio_id: TARGET, instance_paths: ['game.Workspace.Rig.AnimSaves.Walk'], group_id: '42' });
  assert.equal(p.data.state, 'pending', 'no auto-approval even though it carries no image');
  assert.equal(gated.studio.log.filter((c) => String(c.args.code).includes('gateway:upload-animation')).length, 0, 'nothing uploaded yet (only the group check ran)');
  const done = await gated.feature.api.approve(1, gated.hub);
  assert.equal(done.state, 'completed');
  assert.match(gated.studio.log.at(-1).args.code, /local GROUP_ID = 42/);
  const status = await gated.call('asset_request_status', { request_id: 1, wait: false });
  assert.equal(status.data.items[0].ok, true);
});

// 2026-12-08: a game's animations play only when its owner (a group) owns them. group_id names any group; the
// Studio's signed-in account must be a member, checked before anything is uploaded or queued.
test('upload_animations group_id: the Studio account\'s membership is checked first (role and rank on the card and in the answer); a non-member is refused with nothing run or queued; dry_run uploads nothing', async () => {
  const PATHS = ['game.Workspace.Rig.AnimSaves.Walk', 'game.Workspace.Rig.AnimSaves.Run'];
  const creates = (u) => u.studio.log.filter((c) => String(c.args.code).includes('gateway:upload-animation')).length;
  const checks = (u) => u.studio.log.filter((c) => String(c.args.code).includes('gateway:animation-check'));

  // The check script uploads nothing, and the upload script checks membership again before CreateAssetAsync.
  const { LUAU_CHECK_ANIMATION, LUAU_CREATE_ANIMATION } = await import('../src/features/uploads/luau.js');
  assert.doesNotMatch(LUAU_CHECK_ANIMATION, /CreateAssetAsync/);
  assert.match(LUAU_CHECK_ANIMATION, /GroupService"\):GetGroupsAsync\(ACCOUNT\.userId\)/);
  const create = LUAU_CREATE_ANIMATION;
  assert.ok(create.indexOf('GetGroupsAsync') > 0 && create.indexOf('GetGroupsAsync') < create.indexOf('CreateAssetAsync(entry.instance'), 'membership is checked before any CreateAssetAsync');

  // Dry run: the check only, no upload, no request.
  const u = await makeUploads();
  const dry = await u.call('upload_animations', { target_studio_id: TARGET, instance_paths: PATHS, group_id: '42', dry_run: true });
  assert.equal(dry.data.ok, true);
  assert.equal(dry.data.dry_run, true);
  assert.equal(dry.data.uploaded, 0);
  assert.deepEqual([dry.data.creatorType, dry.data.creatorId], ['Group', 42]);
  assert.deepEqual(dry.data.account, { userId: 2001, group: { id: 42, name: 'Fake Group', role: 'Admin', rank: 254 } });
  assert.deepEqual(dry.data.items.map((i) => i.name), ['Walk', 'Run']);
  assert.equal(creates(u), 0, 'nothing uploaded');
  assert.equal(u.feature.api.list().pending.length + u.feature.api.list().history.length, 0, 'nothing queued');

  // Not a member: refused before any upload, auto or queued.
  const notMember = await u.call('upload_animations', { target_studio_id: TARGET, instance_paths: PATHS, group_id: '77' });
  assert.equal(notMember.data.ok, false);
  assert.match(notMember.data.error, /not a member of group 77, so it can't create assets for it; nothing was uploaded/);
  assert.equal(creates(u), 0);
  const gated = await makeUploads({ values: { global: { 'uploads.autoUpload.animations': false } } });
  const refused = await gated.call('upload_animations', { target_studio_id: TARGET, instance_paths: PATHS, group_id: '77' });
  assert.equal(refused.data.ok, false);
  assert.equal(gated.feature.api.list().pending.length + gated.feature.api.list().history.length, 0, 'no approval card for a non-member');

  // A member, through the approval queue: the card says who uploads, the check ran first, the upload only on approval.
  const p = await gated.call('upload_animations', { target_studio_id: TARGET, instance_paths: PATHS, group_id: '42' });
  assert.equal(p.data.state, 'pending');
  assert.equal(checks(gated).length, 2, 'one check per call, the refused one included');
  assert.equal(creates(gated), 0, 'nothing uploaded before approval');
  assert.equal(gated.feature.api.get(1).fields.find((f) => f.label === 'Uploads as').value, 'group 42 (as user 2001, Admin, rank 254)');
  await gated.feature.api.approve(1, gated.hub);
  assert.equal(creates(gated), 1);
  assert.match(gated.studio.log.at(-1).args.code, /local GROUP_ID = 42/);

  // No group, no dry run: no check, straight to the upload as before.
  const plain = await makeUploads();
  await plain.call('upload_animations', { target_studio_id: TARGET, instance_paths: PATHS });
  assert.equal(checks(plain).length, 0);
  assert.equal(creates(plain), 1);
});

test('asset_context says what an upload from this Studio would use, without any secret', async () => {
  const u = await makeUploads({ roblox: fakeRoblox({ quota: 3 }) });
  await addAccount(u, { key: 'KEY-SECRET-VALUE' });
  const r = await u.call('asset_context', { target_studio_id: TARGET });
  assert.equal(r.data.ok, true);
  assert.deepEqual(r.data.place, { placeId: 123, universeId: 456, game: 'Fake Game' });
  assert.equal(r.data.creator.label, 'Fake Group (group 999)');
  assert.equal(r.data.uploadsAs.image, 'a key on Main');
  assert.equal(r.data.accountUserId, undefined, "no one account's id: each kind says its own");
  assert.equal(r.data.openCloudKeys.image, true);
  assert.equal(r.data.freeBadgeQuotaToday, 3);
  assert.match(r.data.robloSecurityCookie, /^missing/);
  assert.doesNotMatch(JSON.stringify(r.data), /KEY-SECRET-VALUE/);
});

test('a request with every entry failing reports a failure with each item\'s error', async () => {
  const u = await makeUploads();
  await addAccount(u);
  u.roblox.state.failAssets.add('Nope');
  const r = await u.call('upload_images', { target_studio_id: TARGET, images: [{ file: writePng(u.dataDir, 'nope.png') }], model: MODEL });
  assert.equal(r.data.state, 'failed');
  assert.match(r.data.error, /^All 1 failed\. First error: HTTP 400 from \/assets\/v1\/assets: moderation rejected Nope/);
  assert.equal(r.data.items[0].ok, false);
});

test('G10: declining the rest through the API when the screening already left the others out declines the request (not a failed upload)', async () => {
  const u = await makeUploads({ provider: fakeProvider(verdictsByLabel({ 'bad.png': 'violation' }, 'depicts a weapon')), values: { global: { 'uploads.autoUpload.images': false } } });
  await addAccount(u);
  const r = await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'bad.png', 'ok.png'), model: MODEL });
  await u.feature.service.settled();
  const id = r.data.request_id;
  const before = u.feature.api.get(id);
  assert.equal(before.state, 'pending', JSON.stringify(r.data));
  assert.deepEqual((before.screenedOut || []).map((e) => e.index), [0], 'the screening left the flagged one out');
  const done = await u.feature.api.approve(id, { ...u.hub, declineImages: [1], reason: 'not this one either' });
  assert.equal(done.state, 'denied', `${done.state}: ${done.error ?? ''}`);
  assert.equal(u.roblox.calls.filter((c) => c.path === '/assets/v1/assets').length, 0, 'nothing sent');
});

test('G12: no text points at a Settings page that does not exist (no Accounts page yet), and the bleed banner offers no switch it lacks', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const files = [];
  const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'build') walk(p); } else if (/\.(m?js)$/.test(e.name)) files.push(p); } };
  walk(path.join(root, 'src'));
  walk(path.join(root, 'dashboard'));
  const stale = [/Settings\s*[>›]\s*Accounts/, /Accounts tab/, /Turn this off in Settings\s*[>›]\s*Uploads/];
  const hits = files.flatMap((f) => fs.readFileSync(f, 'utf8').split(/\r?\n/).map((line, i) => ({ f, i, line })).filter(({ line }) => stale.some((re) => re.test(line))));
  assert.deepEqual(hits.map(({ f, i }) => `${path.relative(root, f)}:${i + 1}`), [], 'when the Accounts page is built, point these texts at it and drop that pattern here');
});

test('each type has its own switch: audio off waits while video and images still go up', async () => {
  const u = await makeUploads({ values: { global: { 'uploads.autoUpload.audio': false } } });
  await addAccount(u);
  const audio = await u.call('upload_audios', { target_studio_id: TARGET, audios: [{ file: writeWav(u.dataDir, 'boom.wav') }], model: MODEL });
  assert.equal(audio.data.state, 'pending', 'audio waits for a person');
  const img = await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'a.png'), model: MODEL });
  assert.equal(img.data.ok, true, 'images still go up when the screening calls them clear');
  assert.equal(u.decisions().at(-1).rule, 'uploads.autoUpload.images');
});

test('icons and pass edits are separate: a pass with an icon waits, a price change goes up', async () => {
  const u = await makeUploads({ values: { global: { 'uploads.autoUpload.icons': false } } });
  await addAccount(u);
  const icon = await u.call('upload_game_passes', { target_studio_id: TARGET, game_passes: [{ name: 'VIP', price: 10, icon: writePng(u.dataDir, 'vip.png') }], model: MODEL });
  assert.equal(icon.data.state, 'pending', 'an icon waits with icons off');
  const edits = await makeUploads({ values: { global: { 'uploads.autoUpload.passEdits': false } } });
  await addAccount(edits);
  const plain = await edits.call('upload_game_passes', { target_studio_id: TARGET, game_passes: [{ name: 'VIP', price: 10 }], model: MODEL });
  assert.equal(plain.data.state, 'pending', 'no icon: a pass edit, waits with pass edits off');
});

test('the duplicate-name check reads every page of passes and products, not only the first (no total cap)', async () => {
  const SIZE = UPLOADS_MONETIZATION_EXISTING_NAME_PAGE_SIZE;
  const passes = Array.from({ length: SIZE * 2 + 5 }, (_, i) => ({ id: i + 1, name: `Pass ${i + 1}` }));
  const products = Array.from({ length: SIZE + 3 }, (_, i) => ({ productId: i + 1, name: `Product ${i + 1}` }));
  /** @type {string[]} */
  const asked = [];
  const json = (/** @type {*} */ body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const fetch = async (/** @type {*} */ url) => {
    const u = new URL(String(url));
    asked.push(u.pathname + u.search);
    if (u.host === 'games.roblox.com') {
      const at = Number(u.searchParams.get('cursor') ?? 0);
      const next = at + SIZE < passes.length ? String(at + SIZE) : null;
      return json({ data: passes.slice(at, at + SIZE), nextPageCursor: next });
    }
    // Products by page number (no token), the last page short.
    const n = Number(u.searchParams.get('pageNumber'));
    return json({ developerProducts: products.slice((n - 1) * SIZE, n * SIZE) });
  };
  const roblox = createRobloxClient({ fetch: /** @type {*} */ (fetch) });
  const gotPasses = await roblox.listGamePasses(7);
  assert.equal(gotPasses.length, passes.length);
  assert.equal(gotPasses.at(-1).name, `Pass ${passes.length}`);
  assert.equal(asked.filter((a) => a.includes('game-passes')).length, 3);
  const gotProducts = await roblox.listDeveloperProducts('KEY', 7);
  assert.deepEqual(gotProducts.map((p) => p.productId), products.map((p) => p.productId));

  // A server that ignores paging (the same page every time) or repeats a cursor never loops.
  const stuck = createRobloxClient({ fetch: /** @type {*} */ (async (/** @type {*} */ url) => (String(url).includes('games.roblox.com')
    ? json({ data: passes.slice(0, SIZE), nextPageCursor: 'same' })
    : json({ developerProducts: products.slice(0, SIZE) }))) });
  assert.equal((await stuck.listGamePasses(7)).length, SIZE);
  assert.equal((await stuck.listDeveloperProducts('KEY', 7)).length, SIZE);
});

test('the dashboard gets every kept request in History (no 80-row cut); list({history: 0}) leaves history out for callers that only count', async () => {
  // 85 decided requests already kept (more than the 80 the dashboard used to get).
  const N = 85;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-uploads-'));
  fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });
  const items = Array.from({ length: N }, (_, i) => ({ id: i + 1, tool: 'upload_images', state: 'cancelled', createdAt: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(), files: [], items: [] }));
  fs.writeFileSync(path.join(dataDir, 'uploads', 'requests.json'), JSON.stringify({ nextId: N + 1, items }));
  const u = await makeUploads({ dataDir });
  const all = u.feature.api.list();
  assert.equal(all.history.length, N);
  assert.equal(all.history[0].id, N, 'newest first');
  assert.deepEqual(u.feature.api.list({ history: 0 }).history, []);
  assert.equal(u.feature.api.list({ history: 3 }).history.length, 3);
  assert.equal((await u.feature.api.listWithSigners()).history.length, N);
});
