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
import { createOpenCloudInvoke, endpointUrl, gatedRefusal, missingScopes } from '../src/features/uploads/openCloud.js';
import { KEYS_INTROSPECT_URL } from '../src/constants/accounts.js';
import { mockMachine, startGateway } from './helpers.mjs';

const KEY = 'SECRET-KEY-VALUE-123';
const textOf = (r) => r.content.map((c) => c.text).join('\n');

function setup({ key = null, status = 200, answer = '{"ok":true}', recheck } = {}) {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const fetches = [];
  const forwards = [];
  const fetch = async (url, init) => { fetches.push({ url: String(url), init }); return { status, text: async () => answer }; };
  const oc = createOpenCloudInvoke({ activity, fetch, now: () => Date.parse('2026-12-05T12:00:00Z') });
  if (key) oc.useKeys({ genericKey: async () => key, ...(recheck ? { recheck } : {}) });
  const forward = async (name, args) => { forwards.push({ name, args }); return { content: [{ type: 'text', text: '{"status":200,"body":"from studio"}' }] }; };
  const call = (args) => oc.tool.handler({ target_studio_id: 'win:abc', ...args }, { forward });
  return { activity, fetches, forwards, oc, call };
}

// As keys.genericKey() gives it: the last check's scopes and time beside the key.
const generic = (scopes = [{ name: 'universe', operations: ['read', 'write'] }], at = '2026-12-05T11:30:00Z') => ({ keyId: 'k1', label: 'my generic key', apiKey: KEY, scopes, at });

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

test('a gated call is refused in both modes and never sent: no key (Studio) and with the Generic key', async () => {
  for (const key of [null, generic()]) {
    const s = setup({ key });
    const r = await s.call({ method: 'POST', endpoint: '/legacy-badges/v1/universes/1/badges', body: '{}' });
    assert.equal(r.isError, true);
    assert.match(textOf(r), /upload_badges/);
    assert.equal(s.forwards.length + s.fetches.length, 0, 'nothing left the gateway');
    assert.ok(s.activity.list().some((e) => e.constant === 'uploads.UPLOADS_OPEN_CLOUD_GATED' && e.action === 'refuse'));
  }
});

test('no key in the Generic slot: the call goes to Studio exactly as before', async () => {
  const s = setup();
  const r = await s.call({ method: 'GET', endpoint: '/cloud/v2/universes/1', scopes: ['universe:read'] });
  assert.equal(s.forwards.length, 1);
  assert.equal(s.forwards[0].name, 'open_cloud_invoke');
  assert.deepEqual(s.forwards[0].args.scopes, ['universe:read']);
  assert.match(textOf(r), /from studio/);
  assert.equal(s.fetches.length, 0);
});

test('with the Generic key: sent to apis.roblox.com with x-api-key, no redirects, signed_with names the label and never the key', async () => {
  const s = setup({ key: generic(), answer: '{"name":"Hollow"}' });
  const r = await s.call({ method: 'PATCH', endpoint: '/cloud/v2/universes/1?updateMask=voiceChatEnabled', body: '{"voiceChatEnabled":true}', scopes: ['universe:write'] });
  assert.equal(r.isError, false);
  assert.equal(s.forwards.length, 0, 'Studio is not used');
  const [{ url, init }] = s.fetches;
  assert.equal(url, 'https://apis.roblox.com/cloud/v2/universes/1?updateMask=voiceChatEnabled');
  assert.equal(init.method, 'PATCH');
  assert.equal(init.headers['x-api-key'], KEY);
  assert.equal(init.redirect, 'manual');
  assert.equal(init.body, '{"voiceChatEnabled":true}');
  const value = JSON.parse(textOf(r));
  assert.deepEqual(value, { status: 200, body: '{"name":"Hollow"}', signed_with: "Generic Open Cloud key 'my generic key'" });
  assert.doesNotMatch(textOf(r), new RegExp(KEY));
  assert.doesNotMatch(JSON.stringify(s.activity.list()), new RegExp(KEY), 'the key is never in Activity');
  assert.ok(s.activity.list().some((e) => /PATCH \/cloud\/v2\/universes\/1: status 200 \(Generic Open Cloud key 'my generic key'\)/.test(e.message ?? '')), 'a write is logged');
});

test('a scope the key lacks is refused before sending, never sent through Studio; a stale check is redone first', async () => {
  const s = setup({ key: generic([{ name: 'universe', operations: ['read'] }]) });
  const r = await s.call({ method: 'PATCH', endpoint: '/cloud/v2/universes/1', body: '{}', scopes: ['universe:write'] });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /Generic Open Cloud key 'my generic key' can't do universe:write/);
  assert.equal(s.fetches.length + s.forwards.length, 0);
  assert.ok(s.activity.list().some((e) => e.constant === 'uploads.UPLOADS_OPEN_CLOUD_REFUSE_MISSING_SCOPES'));

  const rechecked = [];
  const stale = setup({ key: generic([], '2026-12-05T08:00:00Z'), recheck: async (id) => { rechecked.push(id); return { ok: true, at: '2026-12-05T12:00:00Z', scopes: [{ name: 'universe', operations: ['write'] }] }; } });
  const ok = await stale.call({ method: 'PATCH', endpoint: '/cloud/v2/universes/1', body: '{}', scopes: ['universe:write'] });
  assert.equal(ok.isError, false, textOf(ok));
  assert.deepEqual(rechecked, ['k1']);
  assert.deepEqual(missingScopes(['universe:write', 'asset:read', 'thing'], [{ name: 'universe', operations: ['write'] }, { name: 'thing', operations: [] }]), ['asset:read']);
});

test('the key only ever goes to apis.roblox.com', async () => {
  for (const bad of ['https://evil.example/x', '//evil.example/x', '/\\evil.example', 'cloud/v2/x', '/x@evil.example', '/a b']) {
    assert.ok('error' in endpointUrl(bad), bad);
  }
  assert.equal(endpointUrl('/cloud/v2/universes/1?x=1').url.href, 'https://apis.roblox.com/cloud/v2/universes/1?x=1');
  const s = setup({ key: generic() });
  const r = await s.call({ method: 'GET', endpoint: '//evil.example/steal' });
  assert.equal(r.isError, true);
  assert.equal(s.fetches.length, 0);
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

test('in the gateway: the Keys tab\'s Generic slot decides who signs, read on every call (Studio, then the key, then Studio again)', async () => {
  const sent = [];
  const fetch = async (url, init) => {
    if (url === KEYS_INTROSPECT_URL) return new Response(JSON.stringify({ name: 'alt', enabled: true, expired: false, scopes: [{ name: 'universe', operations: ['read'] }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    sent.push({ url: String(url), key: init?.headers?.['x-api-key'] });
    return new Response('{"displayName":"Hollow"}', { status: 200 });
  };
  const g = await startGateway([mockMachine('win', { MOCK_OPEN_CLOUD: '1' })], { mode: 'full', deps: { fetch } });
  try {
    const call = () => g.call('open_cloud_invoke', { target_studio_id: 'win:alpha', intent: 'Read the universe', method: 'GET', endpoint: '/cloud/v2/universes/1', scopes: ['universe:read'] });
    assert.match(textOf(await call()), /from studio/, 'an empty Generic slot keeps Studio\'s sign-in');
    let r = await g.api('POST', '/keys', { label: 'Alt', value: KEY, uses: [] });
    assert.equal(r.status, 200, r.text);
    r = await g.api('POST', '/keys/uses/openCloud', { keyId: r.body.keys[0].id });
    assert.equal(r.status, 200, r.text);
    const signed = await call();
    assert.equal(signed.isError, false, textOf(signed));
    assert.deepEqual(JSON.parse(textOf(signed)), { status: 200, body: '{"displayName":"Hollow"}', signed_with: "Generic Open Cloud key 'Alt'" });
    assert.deepEqual(sent, [{ url: 'https://apis.roblox.com/cloud/v2/universes/1', key: KEY }]);
    r = await g.api('POST', '/keys/uses/openCloud', { keyId: null });
    assert.equal(r.status, 200, r.text);
    assert.match(textOf(await call()), /from studio/, 'emptied again: back to Studio, no restart');
    assert.equal(sent.length, 1);
    assert.doesNotMatch(JSON.stringify(await g.activity()), new RegExp(KEY));
  } finally { await g.close(); }
});
