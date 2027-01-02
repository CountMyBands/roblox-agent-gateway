// A request's life below the upload tools: it survives a restart, uploads the
// bytes that were reviewed, goes up in part when only some images are clear,
// and goes up over the screening's no only by the hub's own confirm
// (UPLOADS_OWNER_REVIEW). And the gate that keeps open_cloud_invoke from
// uploading around all that.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { RequestQueue } from '../src/features/uploads/requests.js';
import { createOpenCloudInvoke, gatedRefusal } from '../src/features/uploads/openCloud.js';
import { decode } from '../src/features/uploads/png.js';
import { chunkImageVerdicts, mergeChunks, screeningSplit } from '../src/features/uploads/screening.js';
import { probeFile } from '../src/features/uploads/media.js';
import { Activity } from '../src/core/activity.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { UPLOADS_OWNER_REVIEW_CONFIRM_TEXT, UPLOADS_RESTART_FAIL_IN_FLIGHT_TEXT } from '../src/constants/uploads.js';
import { makeUploads, addAccount, tmpDir, writePng, fakeProvider, verdictsByLabel, TARGET, MODEL } from './uploads-fakes.mjs';

const queue = (o = {}) => new RequestQueue({ dir: tmpDir(), ttlHours: () => 24, ...o });

test('requests survive a restart; one mid-upload is marked failed and never runs again', () => {
  const dir = tmpDir();
  const q = new RequestQueue({ dir, ttlHours: () => 24 });
  const a = q.create({ tool: 't' });
  const b = q.create({ tool: 't' });
  q.update(b, { state: 'running' });
  const again = new RequestQueue({ dir, ttlHours: () => 24 });
  assert.equal(again.get(a.id).state, 'pending');
  assert.equal(again.get(b.id).state, 'failed');
  assert.equal(again.get(b.id).error, UPLOADS_RESTART_FAIL_IN_FLIGHT_TEXT);
  assert.equal(again.nextId, 3);
});

test('snapshots: the bytes uploaded are the bytes reviewed', async () => {
  const dir = tmpDir();
  const file = writePng(dir, 'a.png');
  const probe = await probeFile(file, 'Image');
  const q = queue();
  let seen = null;
  const r = q.create({ tool: 't', files: [file], fileHashes: [probe.hash] }, async (_r, _p, media) => { seen = media[0]; return {}; });
  assert.notEqual(r.files[0], file, 'the request keeps its own copy');
  fs.writeFileSync(file, 'changed after review');
  await q.approve(r.id);
  assert.equal(r.state, 'completed');
  assert.deepEqual(decode(seen).width, 4);
  // A changed snapshot is refused.
  const r2 = q.create({ tool: 't', files: [writePng(dir, 'b.png')], fileHashes: [(await probeFile(path.join(dir, 'b.png'), 'Image')).hash] }, async () => ({}));
  fs.writeFileSync(r2.files[0], 'tampered');
  await q.approve(r2.id);
  assert.match(r2.error, /Saved media changed/);
  // A hash that does not match at creation is refused too.
  assert.throws(() => q.create({ tool: 't', files: [file], fileHashes: ['nope'] }), /Media changed/);
});

const twoChunks = { files: Array.from({ length: 14 }, (_, i) => `/s/${i}-img${i}.png`) };

test('per-image verdicts: trusted only when they add up, renumbered to file indexes, worst wins', () => {
  assert.equal(chunkImageVerdicts({ verdict: 'clear', images: [{ image: 1, verdict: 'clear' }] }, 2), null, 'one missing');
  assert.equal(chunkImageVerdicts({ verdict: 'violation', images: [{ image: 1, verdict: 'clear', reason: '' }] }, 1), null, 'no image accounts for the violation');
  const chunks = [twoChunks.files.slice(0, 12), twoChunks.files.slice(12)];
  const parts = [
    { verdict: 'clear', summary: 'a', worstCase: 'none found', concerns: [], images: chunks[0].map((_f, i) => ({ image: i + 1, verdict: 'clear', reason: '' })) },
    { verdict: 'violation', summary: 'b', worstCase: 'bad', concerns: [{ image: 'Image 2' }], images: [{ image: 1, verdict: 'clear', reason: '' }, { image: 2, verdict: 'violation', reason: 'a slur' }] },
  ];
  const merged = mergeChunks(twoChunks, chunks, parts);
  assert.equal(merged.verdict, 'violation');
  assert.match(merged.summary, /^Images 1-12: a Images 13-14: b$/);
  assert.equal(merged.images.find((x) => x.verdict === 'violation').index, 13);
  assert.equal(merged.images[13].label, 'img13.png');
  const split = screeningSplit({ state: 'done', ...merged });
  assert.deepEqual(split.flagged, [{ index: 13, label: 'img13.png', reason: 'a slur' }]);
  assert.equal(split.restVerdict, 'clear');
  assert.equal(screeningSplit({ state: 'done', verdict: 'violation', images: null }), null);
});

test('open_cloud_invoke: what the approval-queued tools cover is refused naming the tool, and never sent', async () => {
  const cases = [
    [{ method: 'POST', endpoint: '/assets/v1/assets', body: '{"request":{"assetType":"Audio"}}', files: [{ name: 'fileContent', path: '/a.mp3' }] }, /upload files.*Use upload_audios/],
    [{ method: 'POST', endpoint: '/assets/v1/assets', files: [{ name: 'fileContent', path: '/x.bin' }] }, /upload files.*upload_images, upload_audios/],
    [{ method: 'POST', endpoint: '/assets/v1/assets', body: { request: { assetType: 'Model' } } }, /create assets.*Use upload_models/],
    [{ method: 'PATCH', endpoint: '/assets/v1/assets/123?updateMask=description', body: '{}' }, /change an existing asset.*ask the user/],
    [{ method: 'POST', endpoint: '/cloud/v2/universes/1/developer-products', body: '{}' }, /create developer products.*Use upload_products/],
    [{ method: 'PATCH', endpoint: '/developer-products/v2/universes/1/developer-products/5', body: '{}' }, /change developer products.*Use update_products/],
    [{ method: 'POST', endpoint: '/game-passes/v1/universes/1/game-passes', body: '{}' }, /create game passes.*Use upload_game_passes/],
    [{ method: 'PATCH', endpoint: '/game-passes/v1/universes/1/game-passes/9', body: '{}' }, /change game passes.*Use update_game_passes/],
    [{ method: 'POST', endpoint: '/legacy-badges/v1/universes/1/badges', body: '{}' }, /create badges.*Use upload_badges/],
    [{ method: 'PATCH', endpoint: '/legacy-badges/v1/badges/7', body: '{}' }, /change badges.*Use update_badges/],
    [{ method: 'POST', endpoint: '/universes/v1/1/places/2/versions?versionType=Published', body: '{}' }, /create a place version \(publish\).*ask the user/],
  ];
  for (const [args, re] of cases) assert.match(gatedRefusal(args) ?? 'not refused', re, JSON.stringify(args));
  for (const ok of [
    { method: 'GET', endpoint: '/cloud/v2/universes/1/developer-products' },
    { method: 'GET', endpoint: '/assets/v1/operations/abc' },
    { method: 'PATCH', endpoint: '/cloud/v2/universes/1?updateMask=voiceChatEnabled', body: '{}' },
    { method: 'POST', endpoint: '/cloud/v2/universes/1/data-stores/d/entries', body: '{}' },
  ]) assert.equal(gatedRefusal(ok), null, JSON.stringify(ok));

  const activity = new Activity(createRegistry());
  const sent = [];
  const args = { target_studio_id: 'win:abc', method: 'POST', endpoint: '/legacy-badges/v1/universes/1/badges', body: '{}' };
  const r = await createOpenCloudInvoke({ activity }).tool.handler(args, { forward: async (...a) => { sent.push(a); return { content: [] }; } });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /upload_badges/);
  assert.equal(sent.length, 0, 'nothing left the gateway');
  assert.ok(activity.list().some((e) => e.constant === 'uploads.UPLOADS_OPEN_CLOUD_GATED' && e.action === 'refuse'));
});

const images = (dir, ...names) => names.map((n) => ({ file: writePng(dir, n) }));
const posts = (u) => u.roblox.calls.filter((c) => c.path === '/assets/v1/assets').length;

/** good*.png clear, iffy.png caution (with a concern), bad.png violation, the rest clear. */
const mixed = fakeProvider((call) => {
  const labels = call.prompt.match(/Image \d+: (.+)/g).map((l) => l.replace(/^Image \d+: /, ''));
  const verdictOf = (label) => (label === 'iffy.png' ? 'caution' : label === 'bad.png' ? 'violation' : 'clear');
  const imagesOut = labels.map((label, i) => ({ image: i + 1, verdict: verdictOf(label), reason: { 'iffy.png': 'a knife on the table', 'bad.png': 'gang sign' }[label] || '' }));
  const concerns = labels.flatMap((label, i) => (verdictOf(label) === 'clear' ? [] : [
    { image: `Image ${i + 1}: ${label}`, area: label === 'bad.png' ? 'Violent Extremism' : 'Weapons', detail: 'x', severity: label === 'bad.png' ? 'high' : 'medium' },
    { image: `Image ${i + 1}`, area: 'Other', detail: 'minor', severity: 'low' },
  ]));
  const worst = imagesOut.some((x) => x.verdict === 'violation') ? 'violation' : imagesOut.some((x) => x.verdict === 'caution') ? 'caution' : 'clear';
  return { verdict: worst, summary: 'mixed', worstCase: 'none found', concerns, images: imagesOut };
});

test('clear images upload at once, the caution one waits, and the call answers early with each image\'s status and the two choices', async () => {
  // The gateway's own wait, far longer than a test may take: it answers as soon as the screening spoke, or this hangs.
  const u = await makeUploads({ provider: mixed, deps: { approvalWaitMs: 3_600_000 } });
  await addAccount(u);
  const r = await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'good1.png', 'iffy.png', 'good2.png'), model: MODEL });
  assert.equal(r.data.state, 'pending');
  assert.equal(r.data.ok, null);
  assert.deepEqual([r.data.uploaded, r.data.flagged, r.data.waiting], [2, 1, 0]);
  assert.deepEqual(r.data.items.map((i) => i.status), ['uploaded', 'flagged', 'uploaded']);
  assert.match(r.data.items[0].reference, /^rbxassetid:\/\/\d+$/);
  assert.deepEqual(r.data.items[1], { name: 'Iffy', asset: r.data.items[1].asset, status: 'flagged', verdict: 'caution', severity: 'medium', category: 'Weapons', reason: 'a knife on the table' });
  assert.match(r.data.note, /^WAITING FOR A PERSON: 2 uploaded, 1 flagged; items\[\]\.status says which\./);
  assert.match(r.data.note, /Choose: wait for the person \(call asset_request_status with request_id 1;.*cancel_asset_request 1 so the person sees no duplicates/);
  assert.equal(posts(u), 2, 'only the clear ones went up');
  const d = u.decisions().find((x) => x.action === 'approve');
  assert.equal(d.rule, 'uploads.autoUpload.images');
  assert.match(d.summary, /Uploaded 2 of 3 from request #1 without asking.*1 waits for a person/);
  assert.equal(u.feature.api.needsYouCount(), 1, 'the rest still needs Alex');

  // Alex approves the rest: only the held one is sent, and the result lists all three in order.
  const done = await u.feature.api.approve(1, u.hub);
  assert.equal(done.state, 'completed');
  assert.equal(posts(u), 3, 'nothing uploaded twice');
  const after = await u.call('asset_request_status', { request_id: 1 });
  assert.deepEqual(after.data.items.map((i) => [i.name, i.ok]), [['Good1', true], ['Iffy', true], ['Good2', true]]);
  assert.equal(after.data.items[0].index, undefined, 'no internal index reaches the agent');
});

test('approval after restart skips the clear images already uploaded', async () => {
  const u = await makeUploads({ provider: mixed });
  await addAccount(u);
  await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'good1.png', 'iffy.png'), model: MODEL });
  const next = await makeUploads({ dataDir: u.dataDir, roblox: u.roblox, deps: { secrets: u.secrets } });
  const done = await next.feature.api.approve(1, next.hub);
  assert.deepEqual(done.result.items.map((item) => item.reference), ['rbxassetid://5000', 'rbxassetid://5001']);
  assert.equal(posts(next), 2);
});

test("a request the screening declined: a device without the permission neither reopens nor approves it, the hub approves only with the one confirm, and is logged as the decider", async () => {
  const u = await makeUploads({ provider: fakeProvider(verdictsByLabel({ 'x.png': 'violation', 'y.png': 'violation' }, 'prominent blood splatter')) });
  await addAccount(u);
  const r = await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'x.png', 'y.png'), model: MODEL });
  assert.equal(r.data.state, 'denied');
  const id = 1;
  assert.throws(() => u.feature.api.reviewMyself(id, { caller: { device: 'mac' } }), /'mac' may not review declined uploads/);
  assert.equal(u.feature.api.get(id).state, 'denied');
  u.feature.api.reviewMyself(id, u.hub);
  await assert.rejects(u.feature.api.approve(id, { ...u.hub }), new RegExp(`^Error: ${UPLOADS_OWNER_REVIEW_CONFIRM_TEXT.replace(/[.?]/g, '\\$&')}`));
  u.rules.useValues({ machines: { mac: { 'devices.canApprove': true } } });
  await assert.rejects(u.feature.api.approve(id, { caller: { device: 'mac' }, confirmOverride: true }), /'mac' may not review declined uploads/);
  assert.equal(posts(u), 0);
  const done = await u.feature.api.approve(id, { ...u.hub, confirmOverride: true });
  assert.equal(done.state, 'completed');
  assert.equal(posts(u), 2);
  const d = u.decisions().find((x) => x.constant === 'uploads.UPLOADS_OWNER_REVIEW' && x.action === 'approve');
  assert.match(d.summary, /^Upload request #\d+ approved on the hub, although the screening called it a violation$/);
  assert.equal(d.detail.decider, 'the hub');
});
