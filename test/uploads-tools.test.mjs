// The upload tools as agents call them, on a fake Studio (behind the real
// Router), a fake Roblox and a fake screening provider. v2 specs:
// test/assets.test.mjs, assets-partial-screening.test.mjs, upload-animations.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeUploads, addAccount, writePng, writeWav, fakeProvider, fakeRoblox, verdictsByLabel, TARGET, MODEL } from './uploads-fakes.mjs';
import { UPLOADS_SCREENED_OUT_PREFIX } from '../src/constants/uploads.js';
import { copies } from '../src/core/callAtWork.js';

const images = (dir, ...names) => names.map((n) => ({ file: writePng(dir, n) }));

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

test('a type whose switch is off waits: STILL PENDING, then the dashboard approves and the agent polls the result; each type has its own switch', async () => {
  const u = await makeUploads({ values: { global: { 'uploads.autoUpload.images': false } } });
  await addAccount(u);
  const r = await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'a.png'), model: MODEL });
  assert.equal(r.data.state, 'pending');
  assert.equal(r.data.ok, null);
  assert.match(r.data.note, /^STILL PENDING: nothing has been sent to Roblox\. Call asset_request_status with request_id 1/);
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

  u.rules.useValues({ global: { 'uploads.autoUpload.audio': false } });
  const audio = await u.call('upload_audios', { target_studio_id: TARGET, audios: [{ file: writeWav(u.dataDir, 'boom.wav') }], model: MODEL });
  assert.equal(audio.data.state, 'pending', 'audio, which nothing screens, waits for a person');
  const img = await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'b.png'), model: MODEL });
  assert.equal(img.data.state, 'completed', 'clear images go up again');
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

test('badges: counted against the free daily quota, blocked past it unless paid is set; icons use the cookie', async () => {
  const u = await makeUploads({ roblox: fakeRoblox({ quota: 1, price: 100 }), values: { global: { 'uploads.autoUpload.icons': true } } });
  await addAccount(u, { cookie: 'GOOD-COOKIE' });
  const blocked = await u.call('upload_badges', { target_studio_id: TARGET, badges: [{ name: 'One' }, { name: 'Two' }], model: MODEL });
  assert.equal(blocked.data.state, 'pending');
  const req = u.feature.api.get(1);
  assert.equal(req.blocked, true);
  assert.match(req.blockedReason, /Not enough free badge quota \(1 left, 2 requested\)/);
  await assert.rejects(u.feature.api.approve(1, u.hub), /Not enough free badge quota/, 'not even the hub approves it');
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
