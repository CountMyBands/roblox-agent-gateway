// Partial upload (Alex, batch 8 + 2026-12-05): the images the screening calls
// clear go up at once, flagged and unscreened ones wait for a person, and the
// calling agent is told per image what happened and what it may do next.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeUploads, addAccount, writePng, fakeProvider, TARGET, MODEL } from './uploads-fakes.mjs';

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
  const u = await makeUploads({ provider: mixed, deps: { approvalWaitMs: 60_000 } });
  await addAccount(u);
  const started = Date.now();
  const r = await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'good1.png', 'iffy.png', 'good2.png'), model: MODEL });
  assert.ok(Date.now() - started < 10_000, 'answered as soon as the screening spoke, not after the whole wait');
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
  await u.feature.service.settled();
  const next = await makeUploads({ dataDir: u.dataDir, roblox: u.roblox, deps: { secrets: u.secrets } });
  const done = await next.feature.api.approve(1, next.hub);
  assert.deepEqual(done.result.items.map((item) => item.reference), ['rbxassetid://5000', 'rbxassetid://5001']);
  assert.equal(posts(next), 2);
});
