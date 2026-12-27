// "Screen again" (the user 2026-12-18: "add a rescan button"): a waiting request
// whose screening failed (usage spent) or never ran is screened again with
// today's settings, and its verdict lands as if it had just come in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeUploads, addAccount, writePng, TARGET, MODEL } from './uploads-fakes.mjs';

globalThis.location ??= /** @type {*} */ ({ hash: '', pathname: '/', search: '' });
const U = await import('../dashboard/views/uploads.js');

/** A screening that is out of usage until `back()` is called, then answers clear. */
function flakyProvider() {
  const calls = [];
  let spent = true;
  return {
    name: 'fake', calls,
    back: () => { spent = false; },
    status: () => ({ found: true, detail: 'fake' }),
    async judge(call) {
      calls.push(call);
      if (spent) throw new Error('Codex could not answer: usage limit reached');
      return { verdict: 'clear', summary: 'fine', worstCase: 'none found', concerns: [], images: call.images.map((_f, i) => ({ image: i + 1, verdict: 'clear', reason: '' })) };
    },
  };
}

async function failed(values = {}) {
  const provider = flakyProvider();
  const u = await makeUploads({ provider, values: { global: { 'uploads.autoUpload.images': false, ...values } } });
  await addAccount(u);
  const r = await u.call('upload_images', { target_studio_id: TARGET, images: [{ file: writePng(u.dataDir, 'a.png') }, { file: writePng(u.dataDir, 'b.png') }], model: MODEL });
  await u.feature.service.settled();
  const id = r.data.request_id ?? 1;
  assert.equal(u.feature.api.get(id).review.state, 'error');
  return { u, id, provider };
}

test('a screening interrupted by restart waits for a person and can be screened again', async () => {
  const { u, id, provider } = await failed();
  const queue = u.feature.service.queue;
  queue.update(queue.get(id), { review: { state: 'running' } });
  provider.back();
  const again = await makeUploads({ dataDir: u.dataDir, provider, deps: { secrets: u.secrets } });
  const api = again.feature.api;
  assert.equal(api.needsYouCount(), 1);
  assert.equal(U.canRescreen(api.get(id)), true);
  assert.match(api.get(id).review.error, /restarted/);
  api.rescreen(id, again.hub);
  await again.feature.service.settled();
  assert.equal(api.get(id).state, 'completed');
});

test('a request whose screening failed is screened again on request, and its verdict lands on the card', async () => {
  const { u, id, provider } = await failed();
  provider.back();
  const out = u.feature.api.rescreen(id, u.hub);
  assert.equal(out.review.state, 'running');
  await u.feature.service.settled();
  const request = u.feature.api.get(id);
  assert.equal(request.review.state, 'done');
  assert.equal(request.review.verdict, 'clear');
  assert.equal(request.state, 'pending', 'images still wait for a person (uploads.autoUpload.images off)');
  assert.equal(provider.calls.length, 2);
  assert.ok(u.activity.list().some((e) => /screened again from the hub \(last time: .*usage limit/.test(e.message ?? e.summary ?? '')));
  assert.throws(() => u.feature.api.rescreen(id, u.hub), /can't be screened again: the screening already answered/, 'not a re-roll of an answer');
});

test('screening again that fails again says so again; a request that is not waiting, or screening off, is refused', async () => {
  const { u, id } = await failed();
  u.feature.api.rescreen(id, u.hub);
  await u.feature.service.settled();
  assert.equal(u.feature.api.get(id).review.state, 'error', 'still spent: not screened, a person decides');

  u.rules.useValues({ global: { 'uploads.autoUpload.images': false, 'screening.enabled': false } });
  assert.throws(() => u.feature.api.rescreen(id, u.hub), /screening is off/);
  u.rules.useValues({ global: { 'uploads.autoUpload.images': false } });

  u.feature.api.decline(id, { caller: u.hub.caller });
  assert.throws(() => u.feature.api.rescreen(id, u.hub), /it is denied, not waiting/);
  assert.throws(() => u.feature.api.rescreen(999, u.hub), /No request 999/);
});

test("a device screens again only where it may approve (devices.canApprove), as with Approve", async () => {
  const { u, id } = await failed();
  assert.throws(() => u.feature.api.rescreen(id, { caller: { device: 'mac' } }), /may not approve uploads|approve/i);
  assert.equal(u.feature.api.get(id).review.state, 'error', 'nothing ran');
});

test('the dashboard offers Screen again only on a waiting request the screening never answered for', () => {
  const r = (o) => ({ state: 'pending', ...o });
  assert.equal(U.canRescreen(r({ review: { state: 'error', error: 'usage limit reached' } })), true);
  assert.equal(U.canRescreen(r({ review: undefined })), true, 'never screened');
  assert.equal(U.canRescreen(r({ review: { state: 'running' } })), false);
  assert.equal(U.canRescreen(r({ review: { state: 'done', verdict: 'caution' } })), false);
  assert.equal(U.canRescreen(r({ review: { state: 'error' }, partRunning: true })), false);
  assert.equal(U.canRescreen({ state: 'denied', review: { state: 'error' } }), false);
});
