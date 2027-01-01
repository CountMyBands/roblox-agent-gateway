// open_cloud_invoke, wrapped (src/features/uploads/openCloud.js): the upload
// gate refuses what the approval-queued tools cover, in both modes, naming the
// tool; the Generic Open Cloud key signs calls itself (apis.roblox.com only,
// scopes checked, the key never in an answer or Activity); with no key the
// call goes to Studio as before. A fake fetch and a fake forward; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { createOpenCloudInvoke, gatedRefusal } from '../src/features/uploads/openCloud.js';

const textOf = (r) => r.content.map((c) => c.text).join('\n');

function setup() {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const forwards = [];
  const oc = createOpenCloudInvoke({ activity });
  const forward = async (name, args) => { forwards.push({ name, args }); return { content: [{ type: 'text', text: '{"status":200,"body":"from studio"}' }] }; };
  const call = (args) => oc.tool.handler({ target_studio_id: 'win:abc', ...args }, { forward });
  return { activity, forwards, oc, call };
}

test('the upload gate names the gateway tool for every shape the approval-queued tools cover', () => {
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
});

test('a gated call is refused and never sent', async () => {
  const s = setup();
  const r = await s.call({ method: 'POST', endpoint: '/legacy-badges/v1/universes/1/badges', body: '{}' });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /upload_badges/);
  assert.equal(s.forwards.length, 0, 'nothing left the gateway');
  assert.ok(s.activity.list().some((e) => e.constant === 'uploads.UPLOADS_OPEN_CLOUD_GATED' && e.action === 'refuse'));
});
