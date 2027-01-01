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
