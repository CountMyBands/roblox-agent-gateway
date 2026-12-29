// "Review it myself" (UPLOADS_OWNER_REVIEW): a request the screening declined
// whole is reopened from the hub's History, same files, and approved over the
// screening only after the one confirm, as a Decision naming the hub's owner as decider.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeUploads, addAccount, writePng, fakeProvider, verdictsByLabel, TARGET, MODEL } from './uploads-fakes.mjs';
import { UPLOADS_OWNER_REVIEW_CONFIRM_TEXT } from '../src/constants/uploads.js';

const images = (dir, ...names) => names.map((n) => ({ file: writePng(dir, n) }));
const uploadsTo = (u) => u.roblox.calls.filter((c) => c.path === '/assets/v1/assets').length;

/** A request the screening declined. Its answer comes as soon as that is so; the wait is long, so a busy PC never gets "pending". */
async function declined(o = {}) {
  const u = await makeUploads({ provider: fakeProvider(verdictsByLabel({ 'x.png': 'violation', 'y.png': 'violation' }, 'prominent blood splatter')), ...o, deps: { approvalWaitMs: 30_000, ...o.deps } });
  await addAccount(u);
  const r = await u.call('upload_images', { target_studio_id: TARGET, images: images(u.dataDir, 'x.png', 'y.png'), model: MODEL });
  assert.equal(r.data.state, 'denied');
  return { u, id: r.data.request_id ?? 1 };
}

test('History marks a request the screening declined as reviewable; reopening puts it back in Waiting with its verdict in red, same files', async () => {
  const { u, id } = await declined();
  const listed = u.feature.api.list();
  assert.equal(listed.history.find((r) => r.id === id).ownerReviewable, true);
  const files = u.feature.api.get(id).files;
  const reopened = u.feature.api.reviewMyself(id, u.hub);
  assert.equal(reopened.state, 'pending');
  assert.deepEqual(reopened.files, files, 'no re-file: the same saved copies');
  assert.equal(reopened.ownerReview.verdict, 'violation');
  assert.equal(reopened.ownerReview.confirm, UPLOADS_OWNER_REVIEW_CONFIRM_TEXT);
  assert.equal(reopened.ownerReview.flagged.length, 2);
  assert.equal(reopened.banners[0].level, 'danger');
  assert.match(reopened.banners[0].text, /^The screening called this a violation and declined it: .* Reopened for review\.$/);
  assert.equal(u.feature.api.list().pending.length, 1);
  assert.ok(u.decisions().some((d) => d.constant === 'uploads.UPLOADS_OWNER_REVIEW' && d.action === 'other' && d.detail.decider === 'the hub'));
  assert.throws(() => u.feature.api.reviewMyself(id, u.hub), /can't be reopened: request #\d+ was not declined by the screening/, 'once only');
});

test("approving a reopened request needs the hub and the one confirm, then uploads every file and logs the hub's owner as the decider", async () => {
  const { u, id } = await declined();
  u.feature.api.reviewMyself(id, u.hub);
  await assert.rejects(u.feature.api.approve(id, { ...u.hub }), new RegExp(`^Error: ${UPLOADS_OWNER_REVIEW_CONFIRM_TEXT.replace(/[.?]/g, '\$&')}`));
  u.rules.useValues({ machines: { mac: { 'devices.canApprove': true } } });
  await assert.rejects(u.feature.api.approve(id, { caller: { device: 'mac' }, confirmOverride: true }), /'mac' may not review declined uploads/);
  assert.equal(uploadsTo(u), 0);
  const done = await u.feature.api.approve(id, { ...u.hub, confirmOverride: true });
  assert.equal(done.state, 'completed');
  assert.equal(uploadsTo(u), 2);
  const d = u.decisions().find((x) => x.constant === 'uploads.UPLOADS_OWNER_REVIEW' && x.action === 'approve');
  assert.match(d.summary, /^Upload request #\d+ approved on the hub, although the screening called it a violation$/);
  assert.equal(d.detail.decider, 'the hub');
});

test('declining a reopened request declines it as usual; it is not offered again', async () => {
  const { u, id } = await declined();
  u.feature.api.reviewMyself(id, u.hub);
  u.feature.api.decline(id, { ...u.hub, reason: 'not these' });
  const r = u.feature.api.list().history.find((x) => x.id === id);
  assert.equal(r.state, 'denied');
  assert.equal(r.ownerReviewable, undefined);
  assert.equal(uploadsTo(u), 0);
});

test('only the hub, or a device it gave devices.canReviewDeclined, reopens; a request a person declined, or one still pending, is never reopened', async () => {
  const { u, id } = await declined();
  assert.throws(() => u.feature.api.reviewMyself(id, { caller: { device: 'mac' } }), /'mac' may not review declined uploads/);
  assert.equal(u.feature.api.get(id).state, 'denied');
  u.rules.useValues({ machines: { mac: { 'devices.canReviewDeclined': true } } });
  assert.equal(u.feature.api.reviewMyself(id, { caller: { device: 'mac' } }).state, 'pending');
  await assert.rejects(u.feature.api.approve(id, { caller: { device: 'mac' }, confirmOverride: true }), /devices\.canApprove|approve/, 'approving also takes devices.canApprove');
  const caution = await makeUploads({ provider: fakeProvider(verdictsByLabel({ 'c.png': 'caution' })) });
  await addAccount(caution);
  const pending = await caution.call('upload_images', { target_studio_id: TARGET, images: images(caution.dataDir, 'c.png'), model: MODEL });
  assert.throws(() => caution.feature.api.reviewMyself(pending.data.request_id ?? 1, caution.hub), /was not declined by the screening/);
  caution.feature.api.decline(pending.data.request_id ?? 1, { ...caution.hub });
  assert.throws(() => caution.feature.api.reviewMyself(pending.data.request_id ?? 1, caution.hub), /was not declined by the screening/);
});

test('a reopened request still waiting when the gateway restarts can still be approved (its runner is rebuilt)', async () => {
  const { u, id } = await declined();
  u.feature.api.reviewMyself(id, u.hub);
  const again = await makeUploads({ dataDir: u.dataDir, roblox: u.roblox, deps: { secrets: u.secrets } });
  const done = await again.feature.api.approve(id, { ...again.hub, confirmOverride: true });
  assert.equal(done.state, 'completed', done.error ?? '');
  assert.equal(uploadsTo(again), 2);
});
