// open_cloud_invoke, wrapped (src/features/uploads/openCloud.js): the upload
// gate refuses what the approval-queued tools cover, in both modes, naming the
// tool; the Generic Open Cloud key signs calls itself (apis.roblox.com only,
// scopes checked, the key never in an answer or Activity); with no key the
// call goes to Studio as before. A fake fetch and a fake forward; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Router } from '../src/core/router.js';
import { createOpenCloudInvoke, gatedRefusal } from '../src/features/uploads/openCloud.js';
import { KEYS_INTROSPECT_URL } from '../src/constants/accounts.js';
import { mockMachine, startGateway } from './helpers.mjs';

const KEY = 'SECRET-KEY-VALUE-123';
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

test("every other call goes to Studio and signs with Studio's sign-in; a change is one Activity line naming who signed, never its body", async () => {
  const s = setup();
  const r = await s.call({ method: 'GET', endpoint: '/cloud/v2/universes/1', scopes: ['universe:read'] });
  assert.equal(s.forwards.length, 1);
  assert.equal(s.forwards[0].name, 'open_cloud_invoke');
  assert.deepEqual(s.forwards[0].args.scopes, ['universe:read']);
  assert.match(textOf(r), /from studio/);
  assert.equal(s.activity.list().filter((e) => e.type === 'open-cloud').length, 0, 'a read is not logged');
  await s.call({ method: 'PATCH', endpoint: '/cloud/v2/universes/1?updateMask=voiceChatEnabled', body: '{"voiceChatEnabled":true}' });
  const lines = s.activity.list().filter((e) => e.type === 'open-cloud');
  assert.equal(lines.length, 1);
  assert.equal(lines[0].message, "open_cloud_invoke PATCH /cloud/v2/universes/1: sent (Studio's sign-in)");
  assert.doesNotMatch(JSON.stringify(lines), /voiceChatEnabled/);
});

test('agents see Studio\'s own open_cloud_invoke with the gateway\'s note, routed to the wrapper', async () => {
  const rules = createRegistry();
  const backend = {
    id: 'win', label: 'win', enabled: true, remote: false, state: 'connected', generation: 1,
    tools: [{ name: 'open_cloud_invoke', description: 'Sends an authenticated request to Open Cloud.', inputSchema: { type: 'object', properties: { method: { type: 'string' }, endpoint: { type: 'string' } }, required: ['method', 'endpoint'] } }],
  };
  const router = new Router({ rules, activity: new Activity(rules), backends: /** @type {*} */ ([backend]) });
  const oc = createOpenCloudInvoke({ activity: new Activity(rules) });
  router.use({ tools: [oc.tool] });
  const listed = router.tools().find((t) => t.name === 'open_cloud_invoke');
  assert.match(listed.description, /^Sends an authenticated request to Open Cloud\.\nOn this gateway: uploads .* refused here/s);
  assert.deepEqual(Object.keys(listed.inputSchema.properties).sort(), ['endpoint', 'intent', 'method', 'target_studio_id']);
});

test("in the gateway: open_cloud_invoke always uses Studio's sign-in, whatever keys exist (no Generic slot, the user 2026-12-06)", async () => {
  const sent = [];
  const fetch = async (url, init) => {
    if (url === KEYS_INTROSPECT_URL) return new Response(JSON.stringify({ name: 'alt', enabled: true, expired: false, scopes: [{ name: 'universe', operations: ['read'] }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    sent.push({ url: String(url), key: init?.headers?.['x-api-key'] });
    return new Response('{"displayName":"Hollow"}', { status: 200 });
  };
  const g = await startGateway([mockMachine('win', { MOCK_OPEN_CLOUD: '1' })], { mode: 'full', deps: { fetch } });
  try {
    const call = () => g.call('open_cloud_invoke', { target_studio_id: 'win:alpha', intent: 'Read the universe', method: 'GET', endpoint: '/cloud/v2/universes/1', scopes: ['universe:read'] });
    assert.match(textOf(await call()), /from studio/);
    let r = await g.api('POST', '/keys', { label: 'Alt', value: KEY, uses: ['image', 'publish'] });
    assert.equal(r.status, 200, r.text);
    assert.equal((await g.api('POST', '/keys/uses/openCloud', { keyId: r.body.keys[0].id })).status, 400, 'the Generic slot is gone');
    assert.match(textOf(await call()), /from studio/, 'a key never signs it');
    assert.deepEqual(sent, []);
    assert.doesNotMatch(JSON.stringify(await g.activity()), new RegExp(KEY));
  } finally { await g.close(); }
});
