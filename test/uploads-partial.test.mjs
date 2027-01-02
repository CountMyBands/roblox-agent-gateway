// Partial upload (Alex, batch 8 + 2026-12-05): the images the screening calls
// clear go up at once, flagged and unscreened ones wait for a person, and the
// calling agent is told per image what happened and what it may do next.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeUploads, addAccount, writePng, fakeProvider, TARGET, MODEL } from './uploads-fakes.mjs';
import { concernIndex, flagOf } from '../src/features/uploads/screening.js';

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
  const u = await makeUploads({ provider: mixed, deps: { approvalWaitMs: 600_000 } });
  await addAccount(u);
  const started = Date.now();
  const r = await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'good1.png', 'iffy.png', 'good2.png'), model: MODEL });
  assert.ok(Date.now() - started < 60_000, 'answered as soon as the screening spoke, not after the whole wait');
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

test('a held request polled again waits instead of answering at once; re-upload + cancel keeps the early ones', async () => {
  const u = await makeUploads({ provider: mixed, deps: { approvalWaitMs: 300 } });
  await addAccount(u);
  await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'good1.png', 'iffy.png'), model: MODEL });
  const t0 = Date.now();
  const polled = await u.call('asset_request_status', { request_id: 1 });
  assert.ok(Date.now() - t0 >= 250, 'a poll on news the agent already has long-polls');
  assert.equal(polled.data.flagged, 1);

  const cancelled = await u.call('cancel_asset_request', { request_id: 1, reason: 'Fixed the knife; re-uploaded as a new request', model: MODEL });
  assert.equal(cancelled.data.ok, true);
  assert.equal(cancelled.data.items[0].id, polled.data.items[0].id);
  assert.match(cancelled.data.note, /^1 clear image\(s\) were already uploaded and are permanent/);
  const status = await u.call('asset_request_status', { request_id: 1, wait: false });
  assert.equal(status.data.state, 'cancelled');
  assert.deepEqual(status.data.items.map((i) => i.status), ['uploaded', 'flagged']);
  assert.equal(u.feature.api.list().pending.length, 0, 'off Alex\'s queue');
});

test('a violation is left out for good, a caution waits, clear goes; declining the rest keeps the uploaded one in the result', async () => {
  const u = await makeUploads({ provider: mixed, deps: { approvalWaitMs: 60_000 } });
  await addAccount(u);
  const r = await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'good1.png', 'bad.png', 'iffy.png'), model: MODEL });
  assert.equal(r.data.state, 'pending');
  const bad = r.data.items.find((i) => i.name === 'Bad');
  assert.deepEqual([bad.status, bad.left_out, bad.severity, bad.category, bad.reason], ['flagged', true, 'high', 'Violent Extremism', 'gang sign']);
  assert.equal(posts(u), 1);
  const declined = u.feature.api.decline(1, { ...u.hub, reason: 'not the knife' });
  assert.equal(declined.state, 'denied');
  const out = await u.call('asset_request_status', { request_id: 1 });
  assert.equal(out.data.items[0].ok, true, 'the clear one shows as uploaded, not declined');
  assert.match(out.data.note, /^1 clear image\(s\) were already uploaded and are permanent/);
});

test('approval after restart skips the clear images already uploaded', async () => {
  const u = await makeUploads({ provider: mixed });
  await addAccount(u);
  await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'good1.png', 'iffy.png'), model: MODEL });
  await u.feature.service.settled();
  const next = await makeUploads({ dataDir: u.dataDir, roblox: u.roblox, deps: { secrets: u.secrets } });
  const done = await next.feature.api.approve(1, next.hub);
  assert.deepEqual(done.result.items.map((item) => item.reference), ['rbxassetid://5000', 'rbxassetid://5001']);
  assert.equal(posts(next), 2);
});

test('the partial approval records only uploads Roblox confirmed', async () => {
  const u = await makeUploads({ provider: mixed });
  await addAccount(u);
  u.roblox.state.failAssets.add('Good1');
  await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'good1.png', 'iffy.png', 'good2.png'), model: MODEL });
  await u.feature.service.settled();
  const d = u.decisions().find((x) => x.action === 'approve');
  assert.match(d.summary, /Uploaded 1 of 3/);
  assert.deepEqual(d.detail.uploaded, [2]);
});

test('declining, cancelling and expiring the rest name the permanent upload, including on a later cancel', async () => {
  for (const state of ['denied', 'cancelled', 'expired']) {
    let now = Date.now();
    const u = await makeUploads({ provider: mixed, now: () => now });
    await addAccount(u);
    await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'good1.png', 'iffy.png'), model: MODEL });
    await u.feature.service.settled();
    const cancel = () => u.call('cancel_asset_request', { request_id: 1, reason: 'Changed plan', model: MODEL });
    if (state === 'denied') await u.feature.api.decline(1, u.hub);
    if (state === 'cancelled') await cancel();
    if (state === 'expired') { now += 25 * 3600_000; u.feature.service.sweep(); }
    const status = (await u.call('asset_request_status', { request_id: 1 })).data;
    assert.equal(status.state, state);
    assert.doesNotMatch(status.error ?? '', /untouched/);
    assert.match((await cancel()).data.error, /Already uploaded: Good1 \(5000\)/);
    assert.ok(u.activity.list().some((e) => /Already uploaded: Good1 \(5000\)/.test(e.summary ?? e.message)));
  }
});

test('with clear-approval off nothing goes early, but the agent still hears what was flagged', async () => {
  const u = await makeUploads({ provider: mixed, values: { global: { 'uploads.autoUpload.images': false } }, deps: { approvalWaitMs: 60_000 } });
  await addAccount(u);
  const r = await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'good1.png', 'iffy.png'), model: MODEL });
  assert.deepEqual(r.data.items.map((i) => [i.status, i.why ?? null]), [['waiting', 'a person approves it'], ['flagged', null]]);
  assert.equal(posts(u), 0);
});

test('the screening\'s concerns are pinned on files: severity and category per flagged image', () => {
  const request = { files: ['/s/0.png', '/s/1.png', '/s/2.png'], fileLabels: ['a.png', 'b.png', 'c.png'] };
  const chunk = ['/s/1.png', '/s/2.png'];
  assert.equal(concernIndex(request, chunk, { image: 'Image 2: c.png' }), 2);
  assert.equal(concernIndex(request, chunk, { image: 'b.png' }), 1);
  assert.equal(concernIndex(request, chunk, { image: 'the sky' }), null);
  const review = { state: 'done', images: [{ index: 1, verdict: 'caution', reason: 'r' }, { index: 2, verdict: 'clear', reason: '' }], concerns: [{ index: 1, area: 'A', severity: 'low' }, { index: 1, area: 'B', severity: 'high' }] };
  assert.deepEqual(flagOf(review, 1), { verdict: 'caution', reason: 'r', severity: 'high', category: 'B' });
  assert.equal(flagOf(review, 2), null);
  assert.equal(flagOf({ state: 'running' }, 1), null);
});
