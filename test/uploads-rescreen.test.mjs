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

test("a device screens again only where it may approve (devices.canApprove), as with Approve", async () => {
  const { u, id } = await failed();
  assert.throws(() => u.feature.api.rescreen(id, { caller: { device: 'mac' } }), /may not approve uploads|approve/i);
  assert.equal(u.feature.api.get(id).review.state, 'error', 'nothing ran');
});
